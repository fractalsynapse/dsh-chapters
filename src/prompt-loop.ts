/**
 * Autorun: the suggestion loop that starts the next real turn (#113).
 *
 * This is the piece that makes the feature a loop rather than a widget, and it is deliberately built out of
 * the host goal driver's own observed semantics:
 *   - the flag is **process-local** and starts disarmed, so a restart cannot resurrect a loop
 *     (`dsh-goal-round-driver` disarms every agent on mount; a re-arm is an explicit human act);
 *   - the next turn is started with the agent's own `followup`, which is how the goal round chains turns —
 *     no timers, no private queue, nothing that can drift from the agent's real idle state;
 *   - a human message **disarms** it. The host's driver only defers in that case; here the human said
 *     "stop", because the maintainer's rule is that autorun runs "until the user stops it".
 *
 * The authored message carries our producer kind and its own form, so it is captured as conversation by
 * `isSessionStateNarration` yet can never be mistaken for a human turn — the host's goal tool decides
 * "direct human turn" by `source.kind === 'user'`, so authoring as `user` would hand this loop authority to
 * pause and resume goals. It also never uses `source.kind: 'goal'`: an invariant companion deep-equals every
 * goal-sourced message against the host's own template, so impersonating it is a loud failure by design.
 */
import { assertKernelAcceptedUserMessage } from './notice.ts'
import { goalDriverOwnsTheTurn, goalAuthorizesAutorun, goalPhaseAlive, type GoalSignal } from './prompt-state.ts'
import type { PromptSuggestionState } from './prompt-state.ts'

export type AutorunFlag = 'armed' | 'disarmed'

export interface PromptLoopDeps {
  /**
   * Stop the goal driver re-injecting its own round while KEEPING the goal durable and unchanged
   * (`GoalService.disarm` — "without changing durable goal phase or revision"). Optional: if the seam is
   * absent the loop falls back to yielding the turn, so a missing host verb degrades safely instead of
   * starting two turns at one boundary.
   */
  displaceGoal?: (sessionId: string) => boolean
  /**
   * #626 hand-back: undo a takeover the LOOP took. When the boundary was displaced but
   * the fresh suggestion turns out to be a `GOAL:` edit, the offer is held for the human
   * keystroke (#113 authority rule) — and an armed loop that displaced the driver AND
   * holds the offer leaves the objective with NO driver at all (measured on the dev
   * instance, J1 run 2: disarmed driver + held goal-edit = goal orphaned mid-objective).
   * This re-arms the host driver through its own `resume` door. Called ONLY for a
   * boundary this loop actually took; a goal the human stopped stays stopped.
   */
  restoreGoal?: (sessionId: string) => boolean
  /** live-session authoring: the runner supplies the agent handle it was given at the turn boundary. */
  followup: (sessionId: string, text: string) => void
  /** counts only FIRED rounds, so a suggestion nobody armed never spends the budget. */
  maxRounds: () => number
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
  statusOf(sessionId: string): { autorun: AutorunFlag; fired: number }
  /** The human's `/chapters-prompt autorun on|off`. Arming does not fire anything by itself. */
  /**
   * The human's `/chapters-prompt autorun on|off`. Arming fires nothing by itself — but it DOES displace the
   * goal's continuation, per the spec: prompt autorun "can either introduce or REPLACE the autorun by the
   * goal if it is running". My first pass yielded to an armed goal instead, which made the two features
   * mutually exclusive — with a goal armed, a director's autorun would have quietly done nothing.
   */
  setArmed(sessionId: string, on: boolean): { autorun: AutorunFlag; fired: number; displaced: boolean }
  /** A human took the wheel: disarm now, keep the offer visible, and say why. */
  disarmForHuman(sessionId: string): AutorunFlag
  /**
   * #626: the boundary-time takeover. Called SYNCHRONOUSLY at the `turn/end`
   * event — before generation starts and long before the offer lands (~+4.7 s,
   * measured). The host goal driver queues its fixed round ~+200 ms after the
   * boundary (status-idle trigger), so the ready-time branch in `maybeFire`
   * arrives AFTER the race was decided: 0.2.65 lost every boundary that way
   * (live falsification 06:25:07, issue #626). When the loop is armed and the
   * driver owns the boundary, this re-asserts the displacement NOW: the driver's
   * own gates (`drivable()` reads activation; `readyToDrive` yields to a queued
   * next-turn message) then stand it down, and `maybeFire` fires the fresh
   * directive into an idle edge when it lands. Returns whether a takeover was
   * taken (armed + owner); no goal/no arm/no owner ⇒ untouched.
   */
  takeoverAtBoundary: (sessionId: string, goal: GoalSignal | null) => boolean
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
}

export function makePromptLoop(deps: PromptLoopDeps): PromptLoop {
  interface Slot { armed: AutorunFlag; fired: number; firedFor: number | null; boundaryTaken: boolean; displacedByLoop: boolean; sawArmed: boolean }
  const slots = new Map<string, Slot>()
  const slot = (id: string): Slot => {
    let s = slots.get(id)
    if (s === undefined) { s = { armed: 'disarmed', fired: 0, firedFor: null, boundaryTaken: false, displacedByLoop: false, sawArmed: false }; slots.set(id, s) }
    return s
  }
  const note = (m: string): void => { deps.log?.(m) }

  return {
    statusOf: (id) => { const s = slot(id); return { autorun: s.armed, fired: s.fired } },

    setArmed(id, on) {
      const s = slot(id)
      s.armed = on ? 'armed' : 'disarmed'
      // Displace, do not defer. One loop owns the next turn: whichever the human armed last.
      let displaced = false
      if (on && deps.displaceGoal !== undefined) {
        try { displaced = deps.displaceGoal(id) === true } catch (error) {
          deps.warn?.(`prompt: could not disarm the goal driver for ${id}: ${String((error as Error)?.message ?? error).slice(0, 120)}`)
        }
        // #691: remember the ACTOR. 'inactive' on the GoalBar means activation-disarmed; that
        // one boolean is shared by two hands — the human's play button and our own displacement
        // here / at takeover. The loop drives through ITS OWN disarm (that is the #620 ruling);
        // it stops when the HUMAN disarms: the observable form of a human stop is the
        // armed→disarmed transition this slot did not cause.
        if (displaced === true) { s.displacedByLoop = true; s.sawArmed = false }
      }
      // Arming mid-offer is allowed to fire for the offer already on screen: the human said "keep going
      // from here", and making them wait for the next turn boundary is the difference between a loop and a
      // poller. Re-arming does NOT reset the budget — that is what stops it being an infinite bypass.
      note(on
        ? `prompt: autorun armed for ${id} — ${displaced
            ? "goal continuation DISARMED (objective unchanged); the suggestion loop drives the worker"
            : 'the goal keeps its fixed round for THIS boundary; autorun takes the next one and replaces it (#620)'}`
        : `prompt: autorun disarmed for ${id} (${String(s.fired)} round(s) spent of ${(() => { const c = deps.maxRounds(); return c > 0 ? String(c) : '∞' })()})`)
      return { autorun: s.armed, fired: s.fired, displaced }
    },

    disarmForHuman(id) {
      const s = slot(id)
      if (s.armed === 'disarmed') return s.armed
      s.armed = 'disarmed'
      note(`prompt: autorun disarmed for ${id} — a human prompt took the wheel`)
      return s.armed
    },

    takeoverAtBoundary(id, goal) {
      const s = slot(id)
      if (s.armed !== 'armed') return false
      if (!goalDriverOwnsTheTurn(goal)) return false
      let taken = false
      if (deps.displaceGoal !== undefined) {
        try { taken = deps.displaceGoal(id) === true } catch (error: unknown) {
          deps.warn?.(`prompt: boundary takeover could not disarm the goal driver for ${id}: ${String((error as Error)?.message ?? error)}`)
        }
      }
      // The take is RECORDED: if the offer born of this boundary turns out to be a
      // GOAL: edit (held for the keystroke), maybeFire hands the boundary back (#626).
      s.boundaryTaken = taken
      if (taken === true) { s.displacedByLoop = true; s.sawArmed = false } // #691: same actor bookkeeping
      // Spoken at the boundary second, so the log answers "who owns this turn"
      // with a timestamp, not a guess (#61: deliver what you know).
      deps.log?.(`prompt: TAKING the boundary from the goal driver at turn end for ${id} — the fixed round stands down BEFORE it can queue; the fresh directive lands with the offer (${taken
        ? 'goal continuation disarmed; the objective is unchanged'
        : 'displacement seam unavailable — the queued suggestion will still win the edge by the host driver competing-prompt fence'})`)
      return true
    },

    maybeFire(id, state, goal = null) {
      const s = slot(id)
      if (s.armed !== 'armed' || state.status !== 'ready' || state.text === '') return false
      // #684 (F12): the goal gate — the predicate that existed since #188 with ZERO callers finally
      // asked at the one place that acts. A blocked or complete goal (or any phase we do not
      // recognize) authorizes NOTHING: refuse, SPEAK, and disarm the slot to match the bar's own
      // rule — one predicate, both sides. Paused keeps firing: the human's reversible hold, exactly
      // as the client reducer treats it. A loop firing offers at a dead objective is the autorun
      // that outlived its purpose; the maintainer's live loop did it for an hour. Never again from
      // this path.
      // #684 (F12): the goal gate — the predicate that existed since #188 with ZERO callers is
      // finally asked at the one place that acts. #691: the gate now covers ACTIVATION too — the
      // host's disarm changes neither phase nor revision (the GoalBar's 'inactive' = active +
      // disarmed), so the phase-only form advanced goals the human switched off (live: 30 min of
      // [auto] turns, maintainer stopped it by hand). The paused-EXCEPTION here is GONE: paused
      // rides the predicate (armed keeps firing, #188), and no call-site exception may ever again
      // outrank the switch a human flipped.
      // #691 boundary of the rule: activation has TWO actors. A human stop ('inactive') must
      // halt the loop; OUR OWN takeover disarm (displaceGoal, #626) must not halt the flow it
      // just started — s.boundaryTaken marks exactly that window, cleared when an offer fires.
      if (goal !== null) {
        // #691 actor model: an ARMED sighting disproves our displacement claim (the human
        // re-played); the next disarmed sighting without our hand in it is a human STOP.
        // #684's phase rule stays ABSOLUTE: blocked/complete/unknown refuse even when the loop
        // displaced — a dead objective outranks any actor bookkeeping.
        if (goal.activation === 'armed') {
          // An ARMED sighting makes our displacement claim STALE — whoever re-played it, not us.
          // A disarmed signal AFTER this one is a human stop, and the loop halts on it.
          s.sawArmed = true
          s.displacedByLoop = false
        }
        // #691b (F12): the decision delegates to the shared predicates — the zero-caller
        // regression the 0.2.75 first cut reintroduced is pinned away by the byte-pin row.
        const loopOwn = goalPhaseAlive(goal) && goal.activation !== 'armed' && s.displacedByLoop === true
        if (!goalAuthorizesAutorun(goal) && !loopOwn) {
          s.armed = 'disarmed'
          s.displacedByLoop = false
          deps.onRefuse?.(id) // #696: the mirror seam — 'loop off' on the chip NOW, not eventually
          const why = goalPhaseAlive(goal) ? goal.phase + ' but DISARMED' : goal.phase
          deps.log?.(`prompt: NOT firing for ${id} — the goal is ${why}; autorun serves the goal, not the clock`)
          return false
        }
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
        // #626 hand-back: a GOAL: step waits for the human — but if THIS loop displaced
        // the driver at this very boundary, holding without a hand-back orphans the
        // objective (no driver armed, no fire coming). Undo exactly our own take.
        if (s.boundaryTaken) {
          s.boundaryTaken = false
          let rearmed = false
          if (deps.restoreGoal !== undefined) {
            try { rearmed = deps.restoreGoal(id) === true } catch (error: unknown) {
              deps.warn?.(`prompt: hand-back could not re-arm the goal driver for ${id}: ${String((error as Error)?.message ?? error)}`)
            }
          }
          deps.log?.(`prompt: HANDING the boundary back to the goal driver for ${id} — the fresh step re-cuts the goal and waits for your keystroke, so the fixed round stands again (${rearmed
            ? 'goal driver re-armed; objective unchanged'
            : 're-arm seam unavailable — press goal play to resume the rounds'})`)
        }
        deps.log?.(`prompt: NOT auto-run for ${id} — this step re-cuts the goal, which needs your keystroke (Run)`)
        return false
      }
      // #620 maintainer ruling: an ARMED loop DRIVES — it does not defer. The old rule yielded every
      // boundary to the goal driver while its activation was armed, so armed autorun + active goal
      // meant ZERO fires: the feature mute by construction (measured overnight: armed since 19:53, five
      // boundaries generated, five fixed driver rounds injected, no loop turn until the GOAL was paused).
      // Takeover instead: re-assert the displacement (GoalService.disarm — durable goal unchanged) and
      // take the boundary. The host coordinates the race itself: goal-round-driver skips its round when
      // a next-turn message is already queued (`competingQueued`), and its `drivable()` gate reads the
      // activation this seam clears — so a human goal-play re-arm is re-displaced at the next boundary,
      // never silently deferred to again.
      if (goalDriverOwnsTheTurn(goal)) {
        let taken = false
        if (deps.displaceGoal !== undefined) {
          try { taken = deps.displaceGoal(id) === true } catch (error: unknown) {
            deps.warn?.(`prompt: takeover could not disarm the goal driver for ${id}: ${String((error as Error)?.message ?? error)}`)
          }
        }
        deps.log?.(`prompt: TAKING the next turn from the goal driver for ${id} — autorun replaces the fixed round with this fresh directive (${taken
          ? 'goal continuation disarmed; the objective is unchanged'
          : 'displacement seam unavailable — the queued suggestion still wins the boundary by the host driver own competing-prompt fence'})`)
      }
      // A goal edit invalidates the offer made against the previous revision: do not push last cycle's
      // directive into an objective the human just re-cut.
      if (goal !== null && state.goalRevision !== null && goal.revision !== state.goalRevision) {
        deps.log?.(`prompt: dropping a stale offer for ${id} (generated against revision ${String(state.goalRevision)}, goal is now ${String(goal.revision)})`)
        return false
      }
      if (state.turnSeq === null) return false
      if (s.firedFor === state.turnSeq) return false // one turn per offer, never a retry storm
      // #188: the round budget is a governor for open-ended iteration, not a guillotine for a goal.
      // While a goal exists (active OR paused — paused may resume), the pursuit is bounded by the
      // GOAL's lifecycle: max_goal_rounds where the driver runs, complete/blocked/cleared where this
      // loop displaced it. The suggestion budget must never cut the pursuit off before the objective.
      // No goal, or a goal that reached a terminal phase: the budget applies exactly as before.
      const goalBoundsIt = goal !== null && (goal.phase === 'active' || goal.phase === 'paused')
      const cap = deps.maxRounds()
      if (!goalBoundsIt && cap > 0 && s.fired >= cap) { // #505: cap <= 0 is UNLIMITED by contract
        s.armed = 'disarmed'
        deps.warn?.(`prompt: autorun stopped for ${id} after ${String(cap)} rounds (promptMaxRounds) — re-arm to continue`)
        return false
      }
      s.fired += 1
      s.firedFor = state.turnSeq
      s.boundaryTaken = false // the taken boundary was driven by the take; nothing to hand back
      deps.followup(id, state.text)
      note(`prompt: autorun fired round ${String(s.fired)} of ${cap > 0 ? String(cap) : '∞'} for ${id} (turn ${String(state.turnSeq)})`)
      return true
    },

    goalSignal: (id) => (deps.goalSignal === undefined ? null : deps.goalSignal(id)),

    reset(id) {
      slots.set(id, { armed: 'disarmed', fired: 0, firedFor: null, boundaryTaken: false, displacedByLoop: false, sawArmed: false })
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
 * `/chapters-prompt state`. `kind: 'goal'` remains forbidden — the invariant companion
 * deep-equals goal-sourced messages against the host template; impersonating the GOAL system was
 * never on the table and still is not.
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

export function suggestPromptMessage(text: string, id: string): Record<string, unknown> {
  // The marker is applied HERE and only here: the offer text stays clean in the bar, the records,
  // and dedup — the timeline is the only surface that learns it was machine-authored. Idempotent:
  // a row that somehow carries the marker already never doubles it.
  const marked = text.startsWith(AUTO_PREFIX) ? text : `${AUTO_PREFIX}${text}`
  const data = {
    id: `${SUGGESTED_ID_PREFIX}${id}`,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: marked }],
  }
  assertKernelAcceptedUserMessage({ type: 'user/message', seq: 0, data } as never)
  return data
}
