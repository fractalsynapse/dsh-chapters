/**
 * The Suggested Next Step bar — every decision the row makes, kept out of React (#113).
 *
 * Deliberately shaped like the goal bar, because that implementation is tested, already fits, and gets the
 * split right: the **durable** facts (`status`, `text`, `turnSeq` — the server's one-generation-per-turn
 * identity) versus the **process-local** intent (`autorun`, `expanded` — the goal's `activation` in
 * everything but name). Nothing transient is persisted, and nothing persisted is guessed here.
 *
 * The failures the maintainer rejected are all decision bugs, not rendering bugs: firing while a turn is
 * running, shouting a refusal that should have been silence, an autorun that outlives the purpose that
 * justified it. Each has a row in `tests/unit/prompt-bar.test.ts`.
 */

export type PromptBarStatus = 'off' | 'idle' | 'running' | 'analyzing' | 'ready' | 'failed'
export type PromptBarAutorun = 'armed' | 'disarmed'
/** Mirrors the host's `GoalPhase` vocabulary (`dsh-goal` types) so goal composition needs no translation. */
export type GoalPhaseView = 'none' | 'active' | 'paused' | 'blocked' | 'complete'

export interface PromptBarState {
  status: PromptBarStatus
  /** The offer, verbatim. Never truncated — an over-cap answer is refused upstream. */
  text: string | null
  /** #113: what kind of step the server classified this as. `goal-edit` is held for the human's keystroke,
   * because goal edits require a direct human turn in the host and an autorun message is not one. */
  intent: 'worker-step' | 'goal-edit'
  /** The `turn/end` seq this offer belongs to; its identity, not a timestamp. */
  turnSeq: number | null
  /** Set only with `status: 'failed'`; rendered as `role="alert"` (#61: delivered, not swallowed). */
  error: string | null
  /** Why an action did not happen, on the bar's face (#113). Empty when there is nothing to explain. */
  note: string
  autorun: PromptBarAutorun
  expanded: boolean
  running: boolean
  goalPhase: GoalPhaseView
  /** #665: null = no goal known; the chip renders only from this. */
  sessionGoal: PromptSessionGoal | null
  /** The offer a human dismissed or interrupted. A NEW `turnSeq` clears it; this one stays hidden. */
  hiddenTurnSeq: number | null
  /** Live goal facts, when the caller can read them (the goal driver owns the next turn when active+armed). */
  goal: { phase: string; activation: string; revision: number } | null
}

/** #665: the session goal as the bar knows it — phase/revision always (state line), objective
 * when the push payload carries it (pull-mode tooltips fall back to phase+rev). */
export interface PromptSessionGoal { phase: string; revision: number; objective: string;
  /** #697: process-local on the host — it rides ONLY the pushed record (server service read).
   *  Absent = this channel does not know, which the chip renders as silence, never a guess. */
  activation?: 'armed' | 'disarmed' }

export type PromptBarEvent =
  | { t: 'polled', status: PromptBarStatus, text?: string | null, turnSeq?: number | null, error?: string | null, intent?: 'worker-step' | 'goal-edit' , sessionGoal?: PromptSessionGoal | null }
  | { t: 'expand' } | { t: 'collapse' }
  /** Why an action did not happen, on the bar's own face (#113). Cleared when a new offer lands. */
  | { t: 'note'; note: string }
  | { t: 'autorun', on: boolean }
  | { t: 'human/prompt' }
  | { t: 'off' }
  | { t: 'goal', phase: GoalPhaseView }
  | { t: 'running', running: boolean }

export function initialBarState(autorun: PromptBarAutorun = 'disarmed'): PromptBarState {
  return { status: 'off', text: null, turnSeq: null, error: null, note: '', intent: 'worker-step', goalPhase: 'none', goal: null, autorun, expanded: false, running: false, hiddenTurnSeq: null , sessionGoal: null}
}

export function promptBarReducer(state: PromptBarState, ev: PromptBarEvent): PromptBarState {
  if (ev.t === 'note') return { ...state, note: ev.note }
  const next = baseBarReducer(state, ev)
  // A note is about the gesture that just failed, so a NEW offer retires it. A poll that repeats the same
  // offer (the bar re-reads every few seconds) does not — otherwise the explanation would blink out before
  // the human could read it.
  return ev.t === 'polled' && (next.turnSeq !== state.turnSeq || next.text !== state.text) ? { ...next, note: '' } : next
}

function baseBarReducer(state: PromptBarState, ev: PromptBarEvent): PromptBarState {
  switch (ev.t) {
    case 'polled': {
      // #665: the goal fact merges FIRST (both channels carry it: the seat payload and the state
      // line), so every branch below renders against the current goal. The phase rule is the SAME
      // one case 'goal' applies — autorun disarms at terminal phases; one predicate, one place.
      if (ev.sessionGoal !== undefined) {
        const g = ev.sessionGoal
        state = { ...state, sessionGoal: g, ...(g === null ? {} : { goalPhase: g.phase as GoalPhaseView }) }
        if (g !== null && (g.phase === 'complete' || g.phase === 'blocked')) state = { ...state, autorun: 'disarmed' }
      }
      // #285: the wire is the supreme authority on `running`. A local run-click folds `running: true`
      // honestly (the click authored the turn), but on hosts with no running edge (#221) nothing else
      // would ever retire that line — so any polled answer, whatever it carries, ends the local claim.
      // Wire-first, then the local fold: the order the #208/#221 lineage has always kept.
      if (ev.status === 'off') return { ...state, status: 'off', text: null, turnSeq: null, error: null, expanded: false, autorun: 'disarmed', running: false }
      // A fresh generation invalidates the previous offer: acting on a stale one is how a bar lies.
      if (ev.status === 'analyzing') return { ...state, status: 'analyzing', text: null, error: null, running: false }
      return {
        ...state,
        running: false,
        status: ev.status,
        text: ev.status === 'ready' ? (ev.text ?? null) : null,
        intent: ev.status === 'ready' ? (ev.intent ?? 'worker-step') : 'worker-step',
        turnSeq: ev.turnSeq ?? state.turnSeq,
        error: ev.status === 'failed' ? (ev.error ?? 'the suggestion call failed') : null,
      }
    }
    case 'expand': return { ...state, expanded: true }
    // Collapsing is a reading action. It keeps the offer — only a human prompt or `Off` dismisses it.
    case 'collapse': return { ...state, expanded: false }
    case 'autorun': return { ...state, autorun: ev.on ? 'armed' : 'disarmed' }
    // #282: a turn start makes every on-screen offer obsolete — Run could fire a stale step and the
    // human would watch the agent act on last cycle's question. The rising edge clears the offer,
    // collapses, and hands the row to the generic running line (barLabel/barVisible); the falling
    // edge shows nothing new — the post-turn pull lands the fresh state through the normal path.
    // Idempotent on repeats: same flag in, SAME object out — a re-delivered edge must not become
    // render-loop fuel. Unknown running folds as FALSE at the source (#221: unknown is not running).
    case 'running': {
      if (ev.running === state.running) return state
      return ev.running
        ? { ...state, running: true, text: null, error: null, expanded: false }
        : { ...state, running: false }
    }
    case 'human/prompt':
      // The human took the wheel: yield the loop, and drop the offer that was on screen. Generation itself
      // continues on the NEXT turn boundary — suspension is not disable.
      return { ...state, autorun: 'disarmed', hiddenTurnSeq: state.turnSeq, expanded: false }
    case 'off': return { ...state, status: 'off', text: null, turnSeq: null, error: null, expanded: false, autorun: 'disarmed' }
    case 'goal':
      // Per spec: autorun runs ALONGSIDE an active goal and disarms itself when the goal completes — the
      // suggestion loop exists to serve the session's purpose, and stops when that purpose stops.
      // #188: blocked joins complete — both planes stop together when the goal reaches a terminal
      // phase; a loop still firing offers at a blocked goal is the autorun that outlived its purpose.
      return { ...state, goalPhase: ev.phase, autorun: ev.phase === 'complete' || ev.phase === 'blocked' ? 'disarmed' : state.autorun }
  }
  // Exhaustive fallback: a new event without a case must return the state unchanged rather than
  // compile into `undefined` and blank the bar.
  return state
}

/** The status label. Ordinary `ready`/`failed` states carry NO label (#850): the prompt is the state,
 * the failed state's error span is its delta, and the label slot (and its flex gap) must not spend the
 * row's scarce width. A goal-edit offer keeps the label slot (#300): the row is one message tall, and
 * the second-message badge overflowed it and clipped the composer — so the protocol fact earns the
 * slot or goes unsaid. */
export function barLabel(s: PromptBarState): string | null {
  // #282: running outranks everything shown — while the agent works, the bar says so and nothing
  // else. The wording is the §28 states-table row, kept identical (one predicate per decision, #59).
  if (s.running) return 'Agent running…'
  // #620: the same sentence, now from the WIRE — the server supersedes the offer at turn/start, so the
  // bar tells the truth for turns started anywhere (goal rounds, other tabs), not only its own clicks.
  if (s.status === 'running') return 'Agent running…'
  if (s.status === 'analyzing') return 'Analyzing situation…'
  if (s.intent === 'goal-edit' && (s.status === 'ready' || s.status === 'failed')) return 'Goal edit — run it yourself'
  return null
}

/**
 * #309: the row button's one sentence, as a pure function of what the click would DO —
 * collapsed invites the reading; expanded-into-an-empty-composer invites the handoff;
 * expanded-with-the-user-typing names the precondition instead of lying about the gesture.
 * One predicate per decision (#59): aria-label and the tooltip render this same string.
 */
export function rowTooltip(expanded: boolean, composerHasText: boolean): string {
  if (!expanded) return 'Click to expand the full suggested prompt'
  return composerHasText ? 'Clear existing prompt to send this prompt to chat input'
    : 'Click to send this prompt to the chat input for editing'
}






/**
 * #203: fold a cached wire event back into row state through the SAME reducer the live path uses —
 * one fold, no second implementation to drift (the #59 rule).
 */
export function stateFromCache(ev: PromptBarEvent, autorun: PromptBarAutorun | null): PromptBarState {
  const folded = promptBarReducer(initialBarState(), ev)
  return autorun === null ? folded : promptBarReducer(folded, { t: 'autorun', on: autorun === 'armed' })
}

export function barVisible(s: PromptBarState): boolean {
  // Only `off` hides the row. `idle` is enabled-and-waiting, and showing it is the difference between
  // "the feature is live, nothing to say yet" and silence that reads as disabled (#113).
  if (s.status === 'off') return false
  // #282: the running line shows even with cleared text — the ready-empty rule below would otherwise
  // hide the bar exactly when it has the most important thing to say. `off` stays the first gate (#208).
  if (s.running) return true
  if (s.status === 'ready' && (s.text === null || s.text === '')) return false
  // The goal bar's `clearedGoalId` guard, in our terms: don't flicker back the offer just dismissed.
  if (s.hiddenTurnSeq !== null && s.hiddenTurnSeq === s.turnSeq) return false
  return true
}

/** May the bar submit its own offer? Armed, present, idle, not dismissed, and still serving a purpose. */
export function shouldAutoFire(s: PromptBarState): boolean {
  if (s.status !== 'ready') return false
  if (s.text === null || s.text === '') return false
  // #113: a goal re-cut needs a human turn (dsh-tool-goal's requireDirectHuman) — held for the keystroke.
  // The old driver-precedence stop is GONE (#620, maintainer ruling): an armed loop takes the boundary
  // from a goal whose fixed round would otherwise mute the feature. The host fence makes it safe —
  // goal-round-driver skips its own round once a next-turn message is queued (competingQueued) and its
  // drivable() reads the activation the loop's displacement seam clears. Mirrors maybeFire.
  if (s.intent === 'goal-edit') return false
  if (s.autorun !== 'armed') return false
  if (s.running) return false
  if (s.goalPhase === 'complete' || s.goalPhase === 'blocked') return false
  if (s.hiddenTurnSeq !== null && s.hiddenTurnSeq === s.turnSeq) return false
  return true
}


/** The autorun flag, read from the same payload — the row is durable, the flag is not. */
export function parseBarAutorun(text: string): 'armed' | 'disarmed' | null {
  const m = /^ {2}autorun: (armed|disarmed)\b/m.exec(text)
  return m === null ? null : (m[1] as 'armed' | 'disarmed')
}

/**
 * #665 → #696 → #697/#700 (bar truth FINAL): the goal chip's one word, and the ruling that
 * settled it — "It said loop-driven when I stopped it." With a goal PRESENT the word belongs
 * to the GOAL, never to the slot: goal state outranks slot state, and neither loop word is
 * renderable while a goal exists. The active-phase split mirrors the server's gate predicate
 * (`goalDriverOwnsTheTurn`: active+armed) so chip and gate agree by construction — the same
 * fact, one rule, two surfaces (#59). The loop words ride the no-goal case only, where the
 * slot IS the whole truth. Unknown activation (old record, no service read) renders silence:
 * never a guessed word. Tone follows meaning, not actor: driving=warn, stopped/danger-side=danger,
 * completed=success, disarmed-and-idle=idle.
 */
export function chipFor(goal: PromptSessionGoal | null, loopArmed: boolean): { word: string; tone: 'warn' | 'danger' | 'success' | 'idle' } | null {
  if (goal === null) return loopArmed ? { word: 'loop-driven', tone: 'warn' } : { word: 'loop off', tone: 'idle' }
  switch (goal.phase) {
    // #697: armed+active → the DRIVER turns the boundaries (the loop only offers; the slot's
    // own bit cannot upgrade this word — that upgrade was the lie). disarmed → the human
    // stopped the goal and the loop halted with it at the next boundary.
    case 'active':
      if (goal.activation === 'armed') return { word: 'goal-driven', tone: 'warn' }
      if (goal.activation === 'disarmed') return { word: 'goal stopped', tone: 'danger' }
      return null
    case 'paused': return { word: 'paused', tone: 'danger' }
    case 'blocked': return { word: 'blocked', tone: 'danger' }
    case 'complete': return { word: 'completed', tone: 'success' }
    default: return null
  }
}

/**
 * #852: the client-side mirror of the server's `goalDriverOwnsTheTurn` — the ONE predicate
 * that hides Run/Autorun while a goal drives. It is a display consequence of the goal's
 * state, never a firing decision: the server keeps the live goal read as the authority.
 * Unknown activation is not guessed (the buttons stay visible, fail-safe).
 */
export function goalDrivesTurn(goal: PromptSessionGoal | null | undefined): boolean {
  return goal !== null && goal !== undefined && goal.phase === 'active' && goal.activation === 'armed'
}

function parseGoalCell(cell: unknown): PromptSessionGoal | null | undefined {
  if (cell === undefined) return undefined
  if (cell === null) return null
  const inner = (cell as { goal?: unknown }).goal ?? cell
  const phase = String((inner as { phase?: unknown }).phase ?? '')
  const revision = Number((inner as { revision?: unknown }).revision ?? -1)
  if (phase === '' || !Number.isFinite(revision) || revision < 0) return undefined
  const activation = (inner as { activation?: unknown }).activation
  return { phase, revision, objective: String((inner as { objective?: unknown }).objective ?? ''),
    ...(activation === 'armed' || activation === 'disarmed' ? { activation } : {}) }
}

/**
 * #682/#697: resolve the goal the bar may render from its three sources — goal seat (SSE
 * healthy) → LIST ROW cell (SSE dead, transcript channel) → folded field (pull replies).
 * `undefined` at a step means that channel knows nothing. Seats and row cells omit the
 * process-local activation, so when the chosen source lacks it, it is borrowed from the
 * pushed record ONLY while phase+revision agree (a stale cell must never lend its
 * activation across a re-cut). Exported so the chip and the #852 button-hiding gate read
 * the SAME resolved goal.
 */
export function resolveSessionGoal(
  seat: unknown,
  rowCell: unknown,
  folded: PromptSessionGoal | null | undefined,
): PromptSessionGoal | null | undefined {
  const seatGoal = parseGoalCell(seat)
  const rowGoal = parseGoalCell(rowCell)
  const baseGoal = seatGoal !== undefined ? seatGoal : rowGoal !== undefined ? rowGoal : folded
  return baseGoal !== null && baseGoal !== undefined && baseGoal.activation === undefined
    && folded !== null && folded !== undefined && folded.revision === baseGoal.revision
    && folded.phase === baseGoal.phase
    ? { ...baseGoal, ...(folded.activation === undefined ? {} : { activation: folded.activation }) }
    : baseGoal
}

export function deriveRunning(status: unknown): boolean | undefined {
  if (status === undefined || status === null) return undefined
  if (typeof status === 'boolean') return status
  if (typeof status === 'string') {
    if (/^(running|streaming|busy|active)$/i.test(status)) return true
    if (/^(idle|done|stopped|finished|ready|waiting)$/i.test(status)) return false
    return undefined
  }
  if (typeof status === 'object') {
    const s = status as { status?: unknown, state?: unknown, running?: unknown, phase?: unknown }
    if (s.running !== undefined) return typeof s.running === 'boolean' ? s.running : undefined
    return deriveRunning(s.status ?? s.state ?? s.phase)
  }
  return undefined
}



// ---------------------------------------------------------------- #194: the push half

/** The pushed payload, as the client reads it from the standard `useProjection` seat. */
export interface PromptPushView {
  v: number
  status: PromptBarStatus
  text: string
  turnSeq: number | null
  error: string
  intent: 'worker-step' | 'goal-edit'
  autorun: 'armed' | 'disarmed'
}

/**
 * #682: the LIST-ROW projection cell — the object layer the transcript itself rides.
 * The dock's `useSession` snapshot is the session STATUS snapshot (it carries `running`);
 * the retained projection values live on the sessions LIST rows (`byId[sessionId]
 * .projectionValues` — the measured #372 agentPreset shape, read in production by preset
 * visibility). #649's fold read the status snapshot and therefore NOTHING, on every host;
 * the rig's surviving SSE masked it because the seat carried pushLive. Unreadable =
 * undefined = UNKNOWN (the floor stands), never invented.
 */
export function listRowCell(sessions: unknown, sessionId: string | undefined, key: string): unknown {
  if (sessions === undefined || sessionId === undefined || sessionId === '') return undefined
  try {
    const snap = (sessions as { list?: { getSnapshot?: () => unknown } }).list?.getSnapshot?.() as
      { byId?: Record<string, { projectionValues?: Record<string, unknown> }> } | undefined
    return snap?.byId?.[sessionId]?.projectionValues?.[key]
  } catch { return undefined }
}

/**
 * #649: the session OBJECT-LAYER fold. The host retains current projection values per session row
 * (`session?.projectionValues?.agentPreset` is the measured shape this plugin already reads at
 * doors.ts — same channel that keeps the transcript live). When the `/plugins/events` SSE dies at
 * page load (maintainer's Firefox console: "connection to /plugins/events was interrupted while
 * the page was loading", and dsh-client-hmr opens its EventSource with no onerror/reconnect), the
 * projection SEAT stays undefined and the pull floor starts printing cards. The snapshot channel
 * survives that — so the dock folds `projectionValues.chaptersPrompt` through the SAME reducer the
 * seat feeds. undefined means NOT READABLE: the floor stands, honestly (never invented).
 */
export function snapshotProjectionFold(snapshot: unknown): { polled: PromptBarEvent; autorun: PromptBarEvent } | null {
  if (snapshot === null || typeof snapshot !== 'object') return null
  const pv = (snapshot as { projectionValues?: Record<string, unknown> }).projectionValues
  if (pv === undefined || typeof pv !== 'object') return null
  return pushEventsOf(pv[PROMPT_PROJECTION_KEY])
}

/**
 * A pushed payload becomes the SAME events the pull path dispatches — one fold, one reducer, no
 * second implementation to drift (#59). Null when the payload is not ours or not trustworthy: an
 * unrecognised push is ignored, never guessed at, and the pull schedule underneath keeps running
 * until a payload this function accepts actually arrives.
 */
export function pushEventsOf(payload: unknown): { polled: PromptBarEvent; autorun: PromptBarEvent } | null {
  if (payload === null || payload === undefined || typeof payload !== 'object') return null
  const p = payload as Partial<PromptPushView>
  if (p.v !== 1 || typeof p.status !== 'string') return null
  // text is a ready-state fact, not a payload gate: an analyzing push without text is honest
  // progress, and rejecting it would blind the bar to the very transition it exists to show.
  const status = p.status as PromptBarStatus
  if (status !== 'off' && status !== 'idle' && status !== 'running' && status !== 'analyzing' && status !== 'ready' && status !== 'failed') return null
  return {
    polled: {
      t: 'polled', status,
      // #665: undefined on legacy records = NO CHANGE (a fold of an old record must not blank the chip).
      ...((p as { sessionGoal?: PromptSessionGoal | null }).sessionGoal === undefined ? {} : { sessionGoal: (p as { sessionGoal?: PromptSessionGoal | null }).sessionGoal }),
      ...(status === 'ready' ? { text: typeof p.text === 'string' ? p.text : '', turnSeq: p.turnSeq ?? null, intent: p.intent ?? 'worker-step' } : {}),
      ...(status === 'failed' ? { error: p.error ?? 'the suggestion call failed' } : {}),
    },
    autorun: { t: 'autorun', on: p.autorun === 'armed' },
  }
}

/**
 * The running signal's resolution order (scalar prop → `useSession` snapshot via `deriveRunning` →
 * unknown) lives in the dock as `props.running ?? deriveRunning(sessionSnapshot)` — ONE expression,
 * pinned by a source-scan row, folded by the deriveRunning rows that already cover every shape.
 * A second pure helper for the same decision would be exactly the drift #59 forbids; the draft of
 * #194 shipped one and this comment is its headstone.
 */

/** The staleness-confirm's one question: did a push arrive after the edge that scheduled it? */
export function pushIsFresher(lastPushAt: number | null, edgeAt: number): boolean {
  return lastPushAt !== null && lastPushAt > edgeAt
}


import { PROMPT_PROJECTION_KEY } from '../prompt-keys.ts'
export { PROMPT_PROJECTION_KEY }

/** #658: Run is a HUMAN action — the one command the bar may issue on a click, alongside the
 * autorun toggle and the off switch. The distinction the maintainer drew: commands a user runs
 * stay; commands a timer runs do not exist. */
export const BAR_RUN_COMMAND = '/chapters-prompt run'

