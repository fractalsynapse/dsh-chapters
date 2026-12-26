/**
 * Autorun: the suggestion loop that starts the next real turn (#113).
 *
 * This is the piece that makes the feature a loop rather than a widget, and it is deliberately built out of
 * the host goal driver's own observed semantics:
 *   - the flag is **process-local** and starts disarmed, so a restart cannot resurrect a loop
 *     (`dsh-goal-round-driver` disarms every agent on mount; a manual re-arm is an explicit human act);
 *   - #852: beside a live ACTIVE+ARMED goal with prompt suggestions enabled for the session, the
 *     effective flag is automatically armed — the goal already drives multiple rounds, so enabling
 *     the suggestions is the authorization for the chapters pre-step override to compose each
 *     round. This is derived from the live goal and never writes the goal's activation;
 *   - the next turn is started with the agent's own `followup`, which is how the goal round chains turns —
 *     no timers, no private queue, nothing that can drift from the agent's real idle state;
 *   - a human message clears the MANUAL flag. The host's driver only defers in that case; here the
 *     human said "stop" for the standing switch. While a goal still drives, #852's automatic
 *     authorization remains until the goal stops or the session's suggestions are switched Off.
 *
 * The authored message carries our producer kind and its own form, so it is captured as conversation by
 * `isSessionStateNarration` yet can never be mistaken for a human turn — the host's goal tool decides
 * "direct human turn" by `source.kind === 'user'`, so authoring as `user` would hand this loop authority to
 * pause and resume goals. It also never uses `source.kind: 'goal'`: an invariant companion deep-equals every
 * goal-sourced message against the host's own template, so impersonating it is a loud failure by design.
 */
import { assertKernelAcceptedUserMessage } from './notice.ts'
import { goalDriverOwnsTheTurn, type GoalSignal } from './prompt-state.ts'
import type { PromptSuggestionState } from './prompt-state.ts'

export type AutorunFlag = 'armed' | 'disarmed'

export interface PromptLoopDeps {
  /** live-session authoring: the runner supplies the agent handle it was given at the turn boundary.
   *  #718: the third argument is the boundary seq the offer was claimed under — it makes the
   *  authored message UNIQUE per round (id-keyed live folds need that). */
  followup: (sessionId: string, text: string, turnSeq: number | null) => void
  /** counts only FIRED rounds, so a suggestion nobody armed never spends the budget. */
  maxRounds: () => number
  /**
   * #852: are prompt suggestions enabled for this session right now? The defining model is set
   * AND the session has not been switched off by the bar's Off. Together with a live
   * active+armed goal (`goalSignal` + `goalDriverOwnsTheTurn`) this is the automatic
   * authorization: an active, started goal already drives multiple turns, so enabling the
   * suggestions is treated as consent for the chapters pre-step override to compose each of
   * its rounds. Optional: absent means no automatic arm (older wiring/tests keep the manual
   * loop exactly as it was).
   */
  promptEnabled?: (sessionId: string) => boolean
  /** The LIVE goal signal for a session, from the goal service. Optional: absent means "no goal read", and
   * the loop then behaves as if there is no goal — never as if a goal is armed. */
  goalSignal?: (sessionId: string) => GoalSignal | null
  /** #696: the gate refused and self-disarmed — mirror the slot to the push record
   *  so the CHIP flips at the boundary second, not at the next offer. */
  onRefuse?: (sessionId: string) => void
  /**
   * #609: is a turn RUNNING for this session right now? The host's own goal-round-driver fences its
   * injections on `agent.status === 'idle'`; the prompt loop owes the human the same fence, from the
   * same fact. Firing into a running turn makes the host QUEUE the injection — a stale directive
   * landing mid-step, the maintainer's 15:02 incident. The loop never queues: armed firing waits
   * for the idle edge, and manual run refuses while busy. Absent seam (no agent handle) reads as
   * NOT running — degraded, never falsely blocked; the runner only reaches here at boundaries.
   */
  running?: (sessionId: string) => boolean
  now?: () => string
  log?: (message: string) => void
  warn?: (message: string) => void
}

export interface PromptLoop {
  /** The EFFECTIVE flag (#852): manual armed OR the active+armed goal authorization while
   *  prompt suggestions are enabled. The pre-step override and the pushed record read this;
   *  the firing path still only starts turns when there is no goal. */
  statusOf(sessionId: string): { autorun: AutorunFlag; fired: number }
  /** The human's `/chapters-prompt autorun on|off`. It sets the manual flag and fires nothing by itself.
   *  It never writes or displaces the goal's activation (#697/#852); with a goal active+armed the
   *  effective state is armed regardless, and the goal driver keeps starting the rounds. Returns the
   *  effective flag, not just the manual bit. */
  setArmed(sessionId: string, on: boolean): { autorun: AutorunFlag; fired: number }
  /** A human took the wheel: disarm now, keep the offer visible, and say why. */
  disarmForHuman(sessionId: string): AutorunFlag
  /** Called after the runner persisted a `ready` offer. Fires at most one turn per offer. */
  /**
   * `goal` is the LIVE goal signal from the service, or null when there is no goal. Passing it in rather than
   * reading a cached copy is the point: activation is process-local and changes under us (a human pause, a
   * goal edit), and a loop that starts turns must decide against the current fact.
   */
  maybeFire(sessionId: string, state: PromptSuggestionState, goal?: GoalSignal | null): boolean
  /** `agent/created` and mount parity with the host driver: nothing arrives armed. */
  reset(sessionId: string): void
  /** The live goal signal, exposed so the door can pass it at the moment of firing (never a cached copy). */
  goalSignal(sessionId: string): GoalSignal | null
  /** #709: is a goal DRIVING right now — active AND armed, the one predicate the fire
   *  gate uses. The runner's generation trigger (start vs end) reads THIS, never a
   *  phase-only guess: a deactivated/paused goal must not enter the start-generate
   *  path, and the halt branch in maybeFire stays the sole authority on stopping. */
  driving(sessionId: string): boolean
}

export function makePromptLoop(deps: PromptLoopDeps): PromptLoop {
  interface Slot { armed: AutorunFlag; fired: number; firedFor: number | null }
  const slots = new Map<string, Slot>()
  const slot = (id: string): Slot => {
    let s = slots.get(id)
    if (s === undefined) { s = { armed: 'disarmed', fired: 0, firedFor: null }; slots.set(id, s) }
    return s
  }
  const note = (m: string): void => { deps.log?.(m) }
  // #852: the automatic arm is a live derivation, never a stored flag. A goal that is paused,
  // blocked, completed, stopped or cleared stops satisfying it the second the live signal says so;
  // a session Off stops it through promptEnabled. The plugin still writes no goal activation.
  const autoArmed = (id: string): boolean => {
    if (deps.promptEnabled?.(id) !== true) return false
    const goal = deps.goalSignal?.(id) ?? null
    return goal !== null && goalDriverOwnsTheTurn(goal)
  }
  const armedNow = (id: string): boolean => slot(id).armed === 'armed' || autoArmed(id)

  return {
    statusOf: (id) => {
      const s = slot(id)
      const auto = s.armed !== 'armed' && autoArmed(id)
      return { autorun: auto ? 'armed' : s.armed, fired: s.fired }
    },

    setArmed(id, on) {
      const s = slot(id)
      s.armed = on ? 'armed' : 'disarmed'
      const effective = armedNow(id)
      // #697: arming NEVER touches the goal driver — no displacement, no actor claim.
      // Arming mid-offer is allowed to fire for the offer already on screen: the human said "keep going
      // from here", and making them wait for the next turn boundary is the difference between a loop and a
      // poller. Re-arming does NOT reset the budget — that is what stops it being an infinite bypass.
      if (on) {
        note(`prompt: autorun armed for ${id} — with a goal ACTIVE+ARMED the goal rounds start the turns and the chapters pre-step override composes each round's prompt from the fresh suggestion (#829/#852); with no goal it starts the turns itself; a stopped goal halts it at the next boundary (#697)`)
      } else if (effective) {
        note(`prompt: autorun manual switch disarmed for ${id}, but the goal is active+armed and prompt suggestions are enabled — the automatic authorization keeps the goal rounds composed (#852)`)
      } else {
        note(`prompt: autorun disarmed for ${id} (${String(s.fired)} round(s) spent of ${(() => { const c = deps.maxRounds(); return c > 0 ? String(c) : '∞' })()})`)
      }
      return { autorun: effective ? 'armed' : 'disarmed', fired: s.fired }
    },

    disarmForHuman(id) {
      const s = slot(id)
      if (s.armed === 'armed') {
        s.armed = 'disarmed'
        note(`prompt: autorun disarmed for ${id} — a human prompt took the wheel`)
      }
      // #852: the manual switch is cleared; a live active+armed goal's automatic authorization
      // remains until the goal stops or the session's suggestions are switched Off.
      return armedNow(id) ? 'armed' : 'disarmed'
    },


    maybeFire(id, state, goal = null) {
      const s = slot(id)
      if (s.armed !== 'armed' || state.status !== 'ready' || state.text === '') return false
      // #697/#700 (BAR TRUTH — maintainer ruling 2026-12-01) plus #829 (PRE-STEP PROMPT
      // OVERRIDE): a PRESENT goal governs the loop ABSOLUTELY, by STATE, never by history,
      // and the plugin NEVER writes the goal's activation:
      //   goal active + armed → the host driver starts the round and the chapters pre-step
      //                          override composes that round's prompt from the generated
      //                          directive; this loop neither starts the turn nor delivers
      //                          into it (the old steer lane is gone)
      //   goal present, else  → the loop HALTS: refuse, self-disarm, mirror the flip at once
      //   no goal             → the #113 suggestion loop below (the loop starts the turns)
      // `goalDriverOwnsTheTurn` stays the ONE predicate (the measured host rule: dsh-goal
      // queues a round only at active+armed), so paused/blocked/complete all halt.
      if (goal !== null) {
        if (goalDriverOwnsTheTurn(goal)) return false
        s.armed = 'disarmed'
        deps.onRefuse?.(id)
        deps.log?.(`prompt: NOT firing for ${id} — the goal is stopped (${goal.phase}/${goal.activation ?? 'unknown'}); the loop halts with the goal, no human keystroke needed (#697)`)
        return false
      }
      // #609, the never-queue fence: a running turn would receive this as a QUEUED injection — the
      // loop does not do that. The offer stays ready; the next idle boundary re-decides.
      if (deps.running !== undefined && deps.running(id) === true) {
        deps.log?.(`prompt: NOT firing for ${id} — a turn is running; the loop never queues (offer stays on the bar, fires at the next idle boundary)`)
        return false
      }
      // #113, the authority boundary the host drew: `GOAL:` offers RE-CUT the standing objective, and
      // dsh-tool-goal gates that on a direct human turn (`source.kind === 'user'` in the open turn). Our
      // autorun message is plugin-authored, so running it would either be refused mid-turn or — if we
      // faked the kind — escalate the loop into authority it was never given. Hold it for the keystroke
      // and SAY so, rather than trying.
      if (state.intent === 'goal-edit') {
        // #697: no hand-back — the loop never took the boundary by disarming; a
        // goal-edit offer simply waits for the human, as #113 always required.
        deps.log?.(`prompt: NOT auto-run for ${id} — this step re-cuts the goal, which needs your keystroke (Run)`)
        return false
      }
      // #697: with a goal active+armed this site is unreachable (the gate yields above);
      // no displacement ever happens here.
      if (state.turnSeq === null) return false
      if (s.firedFor === state.turnSeq) return false // one turn per offer, never a retry storm
      // #188: the round budget is a governor for open-ended iteration, not a guillotine for a goal.
      // While a goal exists (active OR paused — paused may resume), the pursuit is bounded by the
      // GOAL's lifecycle: max_goal_rounds where the driver runs, complete/blocked/cleared where this
      // loop displaced it. The suggestion budget must never cut the pursuit off before the objective.
      // No goal, or a goal that reached a terminal phase: the budget applies exactly as before.
      // #697: reaching here means goal === null (every present-goal path returned at the gate),
      // so the round budget always applies — the goal-bounded suspension branch is gone with the
      // displacement design it served.
      const cap = deps.maxRounds()
      if (cap > 0 && s.fired >= cap) { // #505: cap <= 0 is UNLIMITED by contract
        s.armed = 'disarmed'
        deps.warn?.(`prompt: autorun stopped for ${id} after ${String(cap)} rounds (promptMaxRounds) — re-arm to continue`)
        return false
      }
      s.fired += 1
      s.firedFor = state.turnSeq
      // #697: no takeover state to clear
      deps.followup(id, state.text, state.turnSeq)
      note(`prompt: autorun fired round ${String(s.fired)} of ${cap > 0 ? String(cap) : '∞'} for ${id} (turn ${String(state.turnSeq)})`)
      return true
    },

    goalSignal: (id) => (deps.goalSignal === undefined ? null : deps.goalSignal(id)),

    driving(id) {
      const g = deps.goalSignal === undefined ? null : deps.goalSignal(id)
      return g !== null && goalDriverOwnsTheTurn(g)
    },

    reset(id) {
      slots.set(id, { armed: 'disarmed', fired: 0, firedFor: null })
    },
  }
}

/**
 * The message the loop puts into the conversation, as kernel-admitted `user/message` data: the
 * principal's own lane, with provenance carried IN the text.
 *
 * #522 — the maintainer's delegation decision, superseding #113's producer-kind design (verbatim:
 * "I am authorizing the agent to write prompts on my behalf and I don't want multiple ways to have
 * to see prompts" / "We can have a prefix or something that denotes if it is an autogenerated
 * prompt"). The old lane was legal but second-class: the host renders `plugin:`-kind user messages
 * nowhere, and that invisibility produced three UI defects in one day (#518 ghost, #520 phantom
 * queue card, #521 undetectable driver). The human lane renders everywhere, first-class, with no
 * special handling anywhere — and the `[auto] ` marker keeps the record honest in the four places
 * that matter (timeline, model context, transcript, archive) rather than one field the host hides.
 *
 * The trade, recorded not buried: user-kind turns carry the host's goal-edit authority
 * (`dsh-tool-goal` gates re-cuts on exactly this kind), so inside an autorun-fired turn the agent
 * may now edit the goal without a fresh keystroke gate. Accepted deliberately — the delegation IS
 * the product. What still holds: goal-edit OFFERS never auto-fire (that gate is about which text,
 * not this field); a human-typed prompt still disarms the loop; `firedFor` stays one round per
 * offer. Audit survives plugin-side: every fire is counted in the row and printed by
 * `/chapters-prompt state`. `kind: 'goal'` remains forbidden for turns this loop authors; the
 * pre-step override replaces the host's own goal-round message content and preserves its source.
 *
 * `assertKernelAcceptedUserMessage` stays: `'user'` is in the pinned ACCEPTED_SOURCE_KINDS
 * vocabulary (notice.ts:54) and the aux path's `createUserMessage` is the precedent; the drift
 * gate against the kernel's own rules is the point of the call, not a formality.
 */
export const AUTO_PREFIX = '[auto] '
// #532: the fired prompt's producer identity, exported because the HUMAN-TYPED listener must be
// able to tell our own user-lane messages apart from a human taking the wheel. Humans never mint
// this prefix; #522 moved the kind to 'user' for visibility, and this constant is what keeps the
// authority semantics honest: visible as conversation, invisible as authorization.
export const SUGGESTED_ID_PREFIX = 'suggested-'

/**
 * #743: the producer identity as ONE PREDICATE. Three readers need "is this a message the
 * plugin authored, not a human keystroke": the suggest cache's human-seq key, the director
 * input's last-human cut (#340), and the disarm listener (#532, previously an inline prefix
 * check). Three inline checks are three drift chances (#59); humans never mint the prefix.
 */
export function isSuggestedProducer(data: Record<string, unknown>): boolean {
  return String(data.id ?? '').startsWith(SUGGESTED_ID_PREFIX)
}

export function suggestPromptMessage(text: string, id: string, turnSeq: number | null): Record<string, unknown> {
  // The marker is applied HERE and only here: the offer text stays clean in the bar, the records,
  // and dedup — the timeline is the only surface that learns it was machine-authored. Idempotent:
  // a row that somehow carries the marker already never doubles it.
  const marked = text.startsWith(AUTO_PREFIX) ? text : `${AUTO_PREFIX}${text}`
  const data = {
    // #718: unique per message so id-keyed live folds never relocate an older node.
    id: `${SUGGESTED_ID_PREFIX}${id}-t${String(turnSeq ?? Date.now())}`,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: marked }],
  }
  assertKernelAcceptedUserMessage({ type: 'user/message', seq: 0, data } as never)
  return data
}
