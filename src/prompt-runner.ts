/**
 * The Suggested Next Step runner: one generation per completed turn (#113).
 *
 * Modelled on `makeChildArchiveListener` on purpose — that is the door this repo already trusts for
 * "fire at the turn boundary, read the live session, be watermark-idempotent, never let one failure take
 * the chain down". Per-session work is serialized on a promise chain so two turn/end events cannot
 * interleave a read-analyze-write against the same row, which is the #59 class of bug in a new costume.
 *
 * What it persists is the bar's contract from `docs/contract.md`: `analyzing` is written BEFORE the model is
 * called, so a pull during the call shows the human honest progress instead of a stale offer; the outcome
 * then replaces it. A quiet refusal (`nothing to recommend yet`) is `off`, not `failed` — silence and
 * failure are different states, and collapsing them was defect #2 of the removed ghost.
 */
import type { SessionEventLike } from './types.ts'
import { isHumanAuthored, stripReminderSpans } from './injections.ts'
import { classifyOffer, noSuggestion, type PromptSuggestionState } from './prompt-state.ts'
import type { SessionState } from './registry.ts'

/**
 * #289: was this offer ALREADY SENT? Deterministic, model-free, durable-log-only: the row's offer
 * text, normalized, equal to a HUMAN-authored `user/message` that arrived AFTER the offer was born.
 * The exact case is the whole rule — fuzzy similarity would invent retirements, and a suggestion
 * the human rewrote into their own words is a NEW instruction, not this offer running. Narration is
 * excluded by `isHumanAuthored` (the ONE predicate, #59): the bar's authored autorun message, goal
 * rounds, and host injections are not the human sending it. Reminder spans are stripped before
 * comparing, because the host wraps a real keystroke in them.
 *
 * Who retired what: #285 made a successful Run consume its offer; this covers offers the human sent
 * outside Run (typed, or Run on a version that predated consumption — the maintainer's row 4036,
 * sent twice pre-update and re-rendered forever after it). Read together, an offer that ran cannot
 * be served again from ANY surface, even if the boundary door is dead.
 */
export function deliveredOffer(session: unknown, offer: PromptSuggestionState): boolean {
  if (offer.status !== 'ready' || offer.text === '') return false
  const s = session as { events?: readonly SessionEventLike[]; snapshotEvents?: () => readonly SessionEventLike[]; header?: Record<string, unknown> } | undefined
  const events = Array.isArray(s?.events) ? s?.events : (typeof s?.snapshotEvents === 'function' ? s.snapshotEvents() : undefined)
  if (!Array.isArray(events)) return false
  const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()
  const want = norm(offer.text)
  if (want === '') return false
  const bornAt = offer.turnSeq ?? Number.NEGATIVE_INFINITY
  for (const ev of events) {
    if (ev.type !== 'user/message') continue
    if (typeof ev.seq === 'number' && ev.seq <= bornAt) continue
    const data = (ev.data ?? {}) as Record<string, unknown>
    if (!isHumanAuthored(data)) continue
    const message = (data.message ?? data) as Record<string, unknown>
    const blocks = Array.isArray(message.content) ? message.content as { type?: string; text?: string }[] : []
    const text = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('')
    if (norm(stripReminderSpans(text).text) === want) return true
  }
  return false
}

export interface GenerateOutcome {
  ok: boolean
  text?: string
  /** #113: the goal revision this offer was generated against (null = no goal). A later edit bumps it, and
   * an outstanding offer made under the OLD revision must not run — that is how a re-cut objective interrupts
   * the loop instead of being bulldozed by last cycle's directive. */
  goalRevision?: number | null
  /** Present when !ok && !quiet: what actually went wrong. */
  reason?: string
  /** True for "there is nothing to recommend yet" — stored as `off`, never as an error. */
  quiet?: boolean
}

export interface PromptRunnerDeps {
  /** The model IS the switch: false ⇒ the door is inert and writes nothing at all. */
  enabled: () => boolean
  /** Session eligibility: root, interactive, preset-mounted. Headless children never pay the call. */
  eligible: (session: { id: string; header?: Record<string, unknown> }) => boolean
  store: { mutate(sessionId: string, fn: (state: SessionState) => SessionState): Promise<unknown> }
  /** #743: `opts.fresh` marks the cadence re-derivation's ask — the surface skips its cache READ
   *  (a re-derive is by definition generated after the round's latest steps). */
  generate: (session: { id: string; header?: Record<string, unknown> }, turnSeq: number, opts?: { fresh?: boolean }) => Promise<GenerateOutcome>
  /**
   * Called after a `ready` offer is durably written, with the state as written. The autorun loop rides this
   * rather than polling the row: firing on a persisted offer is what makes "the offer the human would have
   * seen" and "the offer that ran" the same fact, and a loop that fires from its own memory can outrun the
   * row it is supposed to be showing.
   */
  onReady?: (sessionId: string, state: PromptSuggestionState) => void
  /** #194: mirror every durable row write to the push transport. The wiring owns payload assembly
   * and ordering; the runner only reports (session, id) at each write. Failures here must never
   * affect the round — the pull schedule and its staleness confirm cover a dead push. */
  pushRow?: (session: unknown, sessionId: string) => void
  now: () => string
  log?: (message: string) => void
  warn?: (message: string) => void
  /** #583: is this session's autorun ARMED right now? A failed offer re-decides ONLY while the human's
   *  loop is armed — an unarmed plane never pays a call nobody asked for. Read live, never snapshotted:
   *  disarming mid-backoff must stop the chain (one predicate per decision, #59). */
  armed?: ((sessionId: string) => boolean) | undefined
  /** #709: is a goal DRIVING right now (active AND armed) — the runner's generation
   *  trigger (turn-start while driving, turn-end otherwise) reads this single
   *  predicate, wired to the loop's `driving`, never a phase-only re-typing. */
  goalDriving?: ((sessionId: string) => boolean) | undefined
  /** #723: minimum ms between PAIRING generations inside one running round (step
   *  boundaries re-derive fresh steers for rounds that outlive their first suggestion). */
  pairingIntervalMs?: (() => number) | undefined
  /** #743: is the step-boundary cadence ENABLED? Default OFF (absent dep reads as off) — each
   *  goal round is steered once by its round-start suggestion (maintainer ruling 2026-12-11,
   *  superseding #723's always-on cadence). One predicate, shared with the verb and status (#505). */
  stepPairing?: (() => boolean) | undefined
  /** #723: injectable epoch clock for the pairing interval (tests); defaults to Date.now. */
  clock?: (() => number) | undefined
  /** #583: injectable timer for the re-decide backoff (tests arm a fake queue; the wiring uses setTimeout). */
  setTimer?: ((fn: () => void, ms: number) => { cancel(): void }) | undefined
}

/**
 * #304: release a ZOMBIE claim at boot. `analyzing` means "a process is generating right now" —
 * but a restart kills the generator and the durable row keeps the claim, so the dock's belt
 * polls forever behind a generation that no longer exists (measured: a 10.0s-per-pull storm,
 * 2 history nodes each, for a zombie that outlived its own process by 12 minutes). The reclaim
 * is the reservation rule — released, not burned — applied to the prompt row: only `analyzing`
 * moves, and only to the runner's own resting vocabulary; every other state stands untouched.
 * Returns the SAME object when there is nothing to reclaim, so the caller writes nothing
 * without a change.
 */
export function reconcilePromptRow<T extends { promptSuggestion?: PromptSuggestionState }>(row: T): T {
  if (row.promptSuggestion !== undefined && row.promptSuggestion.status === 'analyzing') {
    return { ...row, promptSuggestion: { ...noSuggestion, status: 'idle' as const } } // #609: reclaimed = enabled-and-waiting, not switched-off
  }
  return row
}

export function makePromptRoundRunner(deps: PromptRunnerDeps): (session: { id: string; header?: Record<string, unknown> }, event: unknown) => void {
  const chains = new Map<string, Promise<void>>()
  const section = (id: string, job: () => Promise<void>, boundary: string): void => {
    const prev = chains.get(id) ?? Promise.resolve()
    const run = async (): Promise<void> => {
      try {
        await job()
      } catch (error) {
        deps.warn?.(`prompt: ${boundary} section failed for ${id}: ${String((error as Error)?.message ?? error).slice(0, 160)}`)
      }
    }
    const next = prev.then(run, run)
    chains.set(id, next.then(() => undefined, () => undefined))
  }
  // #624: terminal writes carry the boundary that OWNS them. A write lands only while the row is
  // still `analyzing` for that same turnSeq — if anything moved the plane on (a turn started, a
  // command write), the generation result is stale by definition and DROPS rather than clobbering.
  // The runner's section() chain serialises this within one session today; the guard is what keeps
  // it true when anything else ever writes, and it makes the running line unbreakable.
  const write = async (id: string, next: PromptSuggestionState, ownerTurn?: number): Promise<boolean> => {
    let landed = false
    await deps.store.mutate(id, (row) => {
      if (ownerTurn !== undefined) {
        const cur = row.promptSuggestion ?? noSuggestion
        if (cur.status !== 'analyzing' || cur.turnSeq !== ownerTurn) return row
      }
      landed = true
      return { ...row, promptSuggestion: next }
    })
    return landed
  }

  // #583: a failed offer must not silently stall an ARMED loop — the maintainer's rule for every
  // pump is that transient failures ride out with bounded backoff, they do not make it quit. Three
  // re-decides at 60s/3m/9m (the drain's own schedule), then one loud STALLED line so the human
  // knows exactly what stopped and why. Unarmed: single attempt, exactly as before — a human owns
  // an unarmed bar, and retries there would be model calls nobody asked for.
  const RETRY_DELAYS_MS = [60_000, 180_000, 540_000]
  const retryState = new Map<string, { turnSeq: number; attempt: number; timer?: { cancel(): void } }>()
  // #723: last pairing-claim instant per session (turn/start AND step boundaries share
  // one cadence clock, so a round's opening claim naturally defers the first re-derive).
  const lastPairingAt = new Map<string, number>()
  const scheduleRetry = (session: { id: string; header?: Record<string, unknown> }, turnSeq: number): void => {
    const id = session.id
    if (deps.setTimer === undefined) return
    if (deps.armed?.(id) !== true) return
    const st = retryState.get(id) ?? { turnSeq, attempt: 0 }
    if (st.turnSeq !== turnSeq) return // a newer boundary owns the plane
    if (st.attempt >= RETRY_DELAYS_MS.length) {
      deps.warn?.(`prompt: ${id} OFFER STALLED — the model call failed ${String(RETRY_DELAYS_MS.length)} re-decides (60s/3m/9m); autorun stays armed but waits for a human turn`)
      retryState.delete(id)
      return
    }
    // explicit ladder: the array's indexed read is `number | undefined` under noUncheckedIndexedAccess,
    // and a stall must never be reachable by an arithmetic slip in the schedule itself.
    const waitMs = st.attempt === 0 ? 60_000 : st.attempt === 1 ? 180_000 : 540_000
    st.attempt += 1
    retryState.set(id, st)
    deps.log?.(`prompt: offer failed for ${id} — autorun armed, re-decide ${String(st.attempt)}/${String(RETRY_DELAYS_MS.length)} in ${String(Math.round(waitMs / 1000))}s`)
    st.timer = deps.setTimer(() => {
      section(id, async () => {
        // Re-claim only while this retry still OWNS the plane: the live row decides, not memory.
        let fresh = false
        await deps.store.mutate(id, (row) => {
          const cur = row.promptSuggestion ?? noSuggestion
          if (cur.turnSeq !== turnSeq) return row
          fresh = true
          return { ...row, promptSuggestion: { ...noSuggestion, status: 'analyzing', turnSeq, at: deps.now() } }
        })
        if (!fresh) {
          retryState.delete(id)
          deps.log?.(`prompt: retry dropped for ${id} — a newer turn owns the plane`)
          return
        }
        deps.pushRow?.(session, id)
        await runAttempt(session, turnSeq)
      }, `retry turn ${String(turnSeq)}`)
    }, waitMs)
  }
  const runAttempt = async (session: { id: string; header?: Record<string, unknown> }, turnSeq: number, fresh?: boolean): Promise<void> => {
    const id = session.id
    try {
      const out = await deps.generate(session, turnSeq, fresh === true ? { fresh: true } : undefined)
      if (out.ok && typeof out.text === 'string' && out.text !== '') {
        // Classified HERE, at the moment of authorship: intent is a property of the durable offer, so the
        // bar, the `state` verb and the loop read the same fact instead of re-parsing the text three ways
        // (one predicate per decision, #59). The `GOAL:` prefix is stripped — the worker must never be
        // handed protocol scaffolding as if it were the human's own words.
        const offer = classifyOffer(out.text)
        const ready: PromptSuggestionState = {
      status: 'ready', text: offer.text, turnSeq, error: '', at: deps.now(),
      intent: offer.intent, goalRevision: out.goalRevision ?? null,
        }
        const landed = await write(id, ready, turnSeq)
        retryState.delete(id) // boundary resolved (or dropped) — no re-decides outstanding
        if (!landed) {
          deps.log?.(`prompt: offer dropped for ${id} — the plane moved on while it was being generated; the running line stands (#624)`)
          deps.pushRow?.(session, id)
          return
        }
        deps.pushRow?.(session, id)
        deps.log?.(`prompt: recommended next step ready for ${id} (turn ${String(turnSeq)}, ${offer.intent})`)
        deps.onReady?.(id, ready)
        return
      }
      if (out.quiet === true) {
        // #609: 'nothing to recommend' is IDLE, not off — the feature is enabled and waiting.
        // Maintainer rule: with a defining model the bar is ALWAYS visible; off-vs-idle is the
        // difference between 'switched off' and 'listening' (#113's principle, now enforced).
        await write(id, { ...noSuggestion, status: 'idle', turnSeq: null }, turnSeq)
        deps.pushRow?.(session, id)
        deps.log?.(`prompt: nothing to recommend for ${id} — bar stays silent`)
        return
      }
      await write(id, { ...noSuggestion, status: 'failed', turnSeq, error: out.reason ?? 'the suggestion call returned nothing', at: deps.now() }, turnSeq)
      deps.pushRow?.(session, id)
      deps.warn?.(`prompt: generation failed for ${id}: ${out.reason ?? 'unknown'}`)
      scheduleRetry(session, turnSeq)
    } catch (error) {
      // A failed generation is a DELIVERED failure (#61): the bar shows it, it does not vanish.
      const message = String((error as Error)?.message ?? error).slice(0, 200)
      await write(id, { ...noSuggestion, status: 'failed', turnSeq, error: message, at: deps.now() }, turnSeq).catch(() => undefined)
      deps.pushRow?.(session, id)
      deps.warn?.(`prompt: generation threw for ${id}: ${message}`)
      scheduleRetry(session, turnSeq)
    }
  }

  return (session, event) => {
    try {
      const ev = event as { type?: string; seq?: number; data?: unknown } | undefined
      // #620: SUPERSEDE at turn start. A ready offer is a directive for the NEXT turn; the moment any
      // turn starts — goal round, human keystroke, another tab — it is last cycle's advice. The row
      // flips to the wire `running` state (offer cleared), the bar shows the sentence the human
      // expects ("a fresh suggestion lands when the turn ends"), and the run verb answers honestly:
      // there is no offer on screen. The stale-run class the 15:02 incident opened with dies here:
      // a directive stops being clickable the instant a new turn begins.
      if (ev?.type === 'turn/start') {
        if (!deps.enabled()) return
        if (!deps.eligible(session)) return
        const sid = session.id
        const ordinal = typeof (ev.data as { turn?: unknown } | undefined)?.turn === 'number' ? (ev.data as { turn: number }).turn : null
        // #709 (maintainer ruling 2026-12-02): WHILE A GOAL IS DRIVING, the generation
        // belongs to the round's START, not its end — every round must get a fresh steer
        // a few seconds in, the first round after a resume included. "Driving" is
        // goalSignal + goalDriverOwnsTheTurn (phase active AND armed) — a goal that is
        // paused, deactivated, blocked or complete is NOT driving: no start-generation,
        // and the halt gate in the loop stays the only authority. The claim lives in the
        // row (promptGenTurn === ordinal), so start and end can never both answer a turn,
        // whichever way the goal flips in between.
        const driving = deps.goalDriving?.(sid) === true
        section(sid, async () => {
          if (driving && ordinal !== null) {
            if (typeof ev.seq !== 'number') return
            const startSeq = ev.seq
            let claim = false
            await deps.store.mutate(sid, (row) => {
              if (row.promptGenTurn === ordinal) return row // this turn is answered already
              claim = true
              return {
                ...row,
                promptGenTurn: ordinal,
                promptSuggestion: { ...noSuggestion, status: 'analyzing', turnSeq: startSeq, at: deps.now() },
              }
            })
            if (claim) {
              lastPairingAt.set(sid, (deps.clock ?? (() => Date.now()))())
              deps.log?.(`prompt: pairing generation begins at round start for ${sid} (turn ${String(ordinal)}) — fresh as of the round opening, it will steer this round (#709)`)
              deps.pushRow?.(session, sid)
              await runAttempt(session, startSeq)
            }
            return
          }
          let superseded = false
          await deps.store.mutate(sid, (row) => {
            const cur = row.promptSuggestion ?? noSuggestion
            // #624: an in-flight generation belongs to the boundary that just died too — the epoch
            // ends here, and its terminal write (ownership-guarded) will drop against this row.
            if (cur.status !== 'ready' && cur.status !== 'analyzing') return row
            superseded = true
            return { ...row, promptSuggestion: { ...noSuggestion, status: 'running', turnSeq: null, at: deps.now() } }
          })
          if (superseded) {
            deps.log?.(`prompt: offer superseded for ${sid} — a turn started; the bar waits for the boundary`)
            deps.pushRow?.(session, sid)
          }
        }, `turn/start${typeof ev.seq === 'number' ? ` seq ${String(ev.seq)}` : ''}`)
        return
      }
      // #723 (maintainer ruling 2026-12-04), made OPT-IN by #743 (maintainer ruling 2026-12-11:
      // the DEFAULT is one steer per round — the live SAIP session showed the always-on cadence
      // re-steering near-identical advice every ~2 minutes inside one unfinished turn). At every
      // STEP boundary of a RUNNING goal-driven round, IF the cadence is enabled AND the human's
      // loop is armed (#723's own ruling text said "and autorun armed"; the shipped handler never
      // consulted it — claims kept landing after the maintainer disarmed at 21:32:09), IF the
      // pairing interval elapsed and nothing is in flight, re-derive a FRESH suggestion
      // (cache-read bypassed — freshness as of the round's latest steps is the point) and let it
      // steer the same round through the loop's existing gates (one-per-turnSeq AND the #743
      // sameness gate: identical advice is suppressed loudly, never re-sent).
      if (ev?.type === 'step/end' && typeof ev.seq === 'number') {
        if (!deps.enabled() || !deps.eligible(session)) return
        const sid = session.id
        if (deps.goalDriving?.(sid) !== true) return
        if (deps.stepPairing?.() !== true) return
        if (deps.armed?.(sid) !== true) return
        const interval = deps.pairingIntervalMs?.() ?? 120_000
        const nowMs = (deps.clock ?? (() => Date.now()))()
        const prev = lastPairingAt.get(sid) ?? 0
        if (nowMs - prev < interval) return
        const stepSeq = ev.seq
        section(sid, async () => {
          let claim = false
          await deps.store.mutate(sid, (row) => {
            const cur = row.promptSuggestion ?? noSuggestion
            if (cur.status === 'analyzing') return row // one generation in flight, never stacked
            claim = true
            return { ...row, promptSuggestion: { ...noSuggestion, status: 'analyzing', turnSeq: stepSeq, at: deps.now() } }
          })
          if (!claim) return
          lastPairingAt.set(sid, nowMs)
          deps.log?.(`prompt: pairing re-derives at the step boundary for ${sid} (turn ${String(stepSeq)}) — a fresh steer is due for the running round (#723, opt-in per #743)`)
          deps.pushRow?.(session, sid)
          await runAttempt(session, stepSeq, true)
        }, `step/end seq ${String(stepSeq)}`)
        return
      }
      if (ev?.type !== 'turn/end' || typeof ev.seq !== 'number') return
      // Each early return NAMED, because "the bar never updates" has three different causes and only one of
      // them is a switch the human set. Silent guards are how tonight took a day.
      if (!deps.enabled()) { deps.log?.('prompt: not enabled (no defining model) — round skipped'); return }
      if (!deps.eligible(session)) { deps.log?.(`prompt: session ${String(session.id)} not eligible — round skipped`); return }
      const id = session.id
      const turnSeq = ev.seq
      const endOrdinal = typeof (ev.data as { turn?: unknown } | undefined)?.turn === 'number' ? (ev.data as { turn: number }).turn : null
      section(id, async () => {
        // Claim the turn inside the mutate: the row is the only place "have I already done this turn?" can
        // be answered after a restart, and the decision must see the LIVE row, not a snapshot.
        let claimed = false
        let startClaimed = false
        let offerAtSkip: PromptSuggestionState | undefined
        await deps.store.mutate(id, (row) => {
          // #709: this very turn was generation-claimed at its START (the goal was driving
          // then) — one generation per turn, no second model call for the same round,
          // however the goal state moved in between.
          if (endOrdinal !== null && row.promptGenTurn === endOrdinal) {
            claimed = false
            startClaimed = true
            offerAtSkip = row.promptSuggestion
            return row
          }
          const cur = row.promptSuggestion ?? noSuggestion
          const inFlightForThisTurn = cur.turnSeq === turnSeq && (cur.status === 'analyzing' || cur.status === 'ready' || cur.status === 'failed')
          if (inFlightForThisTurn) { claimed = false; return row }
          claimed = true
          // #709: the end path does NOT write promptGenTurn — only the driving START claims
          // an ordinal. End reads it (above) to skip a turn start already generated, and
          // otherwise dedups by turnSeq exactly as before. Writing it here would make a
          // repeated ordinal (two turns both reading turn 1, or a re-delivered boundary) look
          // start-claimed and silently skip a generation that is owed.
          return { ...row, promptSuggestion: { ...noSuggestion, status: 'analyzing', turnSeq, at: deps.now() } }
        })
        if (startClaimed) {
          deps.log?.(`prompt: turn ${String(endOrdinal ?? turnSeq)} was generated at its start (goal driving, #709) — no second call at the boundary`)
          // #700 keeps its voice HERE: a host-initiated pause ABORTS the running round, and
          // this boundary of a start-claimed turn is the edge where the loop must re-see the
          // goal. Skipping the CALL must not skip the DECISION — hand the live offer back to
          // the loop's gate, which alone decides: goal still driving → nothing repeats (the
          // steer dedup holds); goal stopped → the halt speaks, disarms and mirrors as the
          // ruling demands. No new timing, no second model call, one predicate.
          if (offerAtSkip !== undefined && offerAtSkip.status === 'ready' && offerAtSkip.text !== '') deps.onReady?.(id, offerAtSkip)
          return
        }
        if (!claimed) { deps.log?.(`prompt: turn ${String(turnSeq)} already claimed for ${id}`); return }
        // #583: a newer boundary owns the plane — cancel any re-decide chain from the old turn.
        const prior = retryState.get(id)
        if (prior?.timer !== undefined) prior.timer.cancel()
        retryState.delete(id)
        deps.pushRow?.(session, id)
        await runAttempt(session, turnSeq)
      }, `turn/end seq ${String(turnSeq)}`)
    } catch (error) {
      deps.warn?.(`prompt: turn listener failed: ${String((error as Error)?.message ?? error).slice(0, 160)}`)
    }
  }
}
