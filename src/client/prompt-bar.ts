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
export interface PromptSessionGoal { phase: string; revision: number; objective: string }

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

/** The status label. `failed` keeps the ready label so the error span is the delta, not a mystery row.
 * A goal-edit offer REPLACES the label text (#300): the row is one message tall, and the second-message
 * badge overflowed it and clipped the composer — so the protocol fact earns the slot or goes unsaid. */
export function barLabel(s: PromptBarState): string | null {
  // #282: running outranks everything shown — while the agent works, the bar says so and nothing
  // else. The wording is the §28 states-table row, kept identical (one predicate per decision, #59).
  if (s.running) return 'Agent is running — a fresh suggestion lands when the turn ends'
  // #620: the same sentence, now from the WIRE — the server supersedes the offer at turn/start, so the
  // bar tells the truth for turns started anywhere (goal rounds, other tabs), not only its own clicks.
  if (s.status === 'running') return 'Agent is running — a fresh suggestion lands when the turn ends'
  if (s.status === 'analyzing') return 'Analyzing situation…'
  if (s.intent === 'goal-edit' && (s.status === 'ready' || s.status === 'failed')) return 'Goal edit — run it yourself'
  if (s.status === 'ready' || s.status === 'failed') return 'Recommended Next Step'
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
 * #193: the pull cadence, as a decision instead of an interval constant. Every pull is two recorded
 * host lifecycle events (`command/run` + `command/done`) the UI renders as history nodes — cadence
 * IS the litter, so it belongs in this module with a row for every arm. Active = the state can
 * plausibly change on a short clock (generation in flight, an armed loop to fire, a turn running
 * that will end into an offer). Quiet = stable; one pull a minute is plenty for a state that only
 * changes at turn boundaries. Hidden-and-quiet = pull NOTHING (a background tab should write zero
 * history); hidden-and-active still pulls, because walking away from a running loop is the point of
 * autorun and pausing it silently would be the loop dying with nobody told.
 */
export const ACTIVE_POLL_MS = 10_000
/**
 * #229: the quiet heartbeat is CONFIG-GATED (`promptQuietHeartbeatSec`) and defaults to ZERO.
 * Measured on the maintainer's live log after 0.2.11 installed correctly (gaps exactly 60.0s): every
 * pull is two durable nodes — a host `command/run` + `command/done` pair — and the user's rule is
 * absolute: never repeated chapters-prompt executions. The sanctioned moments (mount discovery once
 * per page load, the turn-end pulse, visibility return with an untrusted cache, forced confirms)
 * remain; the ambient drumbeat does not exist unless configured. This module is client-safe (no node
 * builtins), so the wiring injects the config value at boot via `configureQuietHeartbeat`.
 */
export let QUIET_POLL_MS = 0
export function configureQuietHeartbeat(seconds: number | undefined): void {
  QUIET_POLL_MS = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.trunc(seconds * 1000) : 0
}

/**
 * #304: the analyzing belt backs off 10s → 20s → 40s → 60s (cap) while a generation is in
 * flight and nobody is armed. The first wait stays eager (short generations — every rig leg —
 * land in the old 10s rhythm); long and zombie generations stop paying 2 history nodes per
 * poll. The ARMED loop ignores the belt entirely: a stalled round is worse than any cadence.
 * streak counts consecutive analyzing OBSERVATIONS (undefined/0 = eager).
 */
function analyzingBeltMs(streak: number | undefined): number {
  const n = streak === undefined || streak < 1 ? 0 : Math.min(streak, 3)
  return n === 0 ? ACTIVE_POLL_MS : n === 1 ? 20_000 : n === 2 ? 40_000 : 60_000
}

/** #429: attempts the mount may make before it gives up LOUDLY. Sized to the measured window:
 * loaded boots hydrate the composer's exec verb AFTER the dock's first effect (the two chain-context
 * failures vs 12 solo passes at the same head); 8x2s outlasts that without approaching any ceiling
 * that matters, and each attempt is COST-FREE until exec exists (refresh() still early-returns with
 * zero wire nodes) — the paid pulls begin only when the wire can answer. */
export const FIRST_PULL_RETRY_CEILING = 8
export const FIRST_PULL_RETRY_SPACING_MS = 2_000

/**
 * THE ONE first-pull retry predicate (#429). The dock's mount pull no-ops silently while the host
 * has not yet handed `exec` — before #429 the retry lived only in two comments (the ceiling promise
 * above execWithTimeout, and 'retry until SOMETHING answers' in the mount effect) with no code
 * behind it, which is how the revival leg's mount pull could starve under boot load while solo
 * boots passed 10/10. The loop is due ONLY while no reply has arrived — any parseable answer, an
 * honest `off` included (#304's seam claim is THAT the wire answered, never that the feature is
 * on), the feature plane is present, and the ceiling has room.
 */
export function firstPullRetryDue(c: { answered: boolean, featureAbsent: boolean, attempts: number, owed: boolean, pushLive: boolean }): boolean {
  if (c.answered || c.featureAbsent) return false
  // #497 (third writer, finally named): the maintainer's reload pair at 2026-11-24T11:27:06Z was
  // NOT the mount tick — it was this retry. The mount tick correctly stayed silent (push mode),
  // but `answered` flips only on a WIRE reply, so the loop pulled `state` every 2s until exec
  // hydrated: a self-inflicted load-time pair on the exact hosts the #194 gate exists to protect.
  // Two truths the predicate now requires: the mount actually SANCTIONED a pull (owed) — silence
  // by design owes nothing — and the projection is NOT live (pushLive): a cell that answers is an
  // answer; retrying against it is the drumbeat the maintainer's rule forbids.
  if (c.pushLive || !c.owed) return false
  return c.attempts < FIRST_PULL_RETRY_CEILING
}

export function pollSpacingFor(s: { status: PromptBarStatus; autorun: PromptBarAutorun; running: boolean; hidden: boolean; edges: boolean; turnEndPulse?: boolean; analyzingStreak?: number | undefined }): number | null {
  // #203: where the host publishes the running signal, the idle EDGE is the schedule — a turn ending
  // pulls, the bar's own actions pull, and a stable disarmed bar keeps NO clock at all, because a
  // timer there could only re-read truth into rendered history nodes. Analyzing stays on the fast
  // belt (a generation completing fires no edge), and an armed loop keeps it too (a missed edge must
  // not stall autorun). Hosts that publish no running prop get the #193 cadence, unchanged.
  // #221: a turn-end pulse from the host projection deserves an immediate follow-up — the offer
  // was just born. Applies in BOTH modes; it is the sanctioned moment, not a clock.
  if (s.turnEndPulse === true) return ACTIVE_POLL_MS
  if (s.edges) {
    if (s.autorun === 'armed') return ACTIVE_POLL_MS
    if (s.status === 'analyzing') return analyzingBeltMs(s.analyzingStreak)
    return null
  }
  // #221: unknown-running is UNKNOWN, not running. The maintainer's live host (0.2.0-rc.2) publishes
  // no usable running signal to docks; `running` defaulted to true and pinned this bar into the FAST
  // clock forever — measured 158 state pulls at exact 10.0s intervals across one session's log, even
  // while idle. Only two states justify a fast clock: generation in flight (analyzing) and an armed
  // loop that must see offers promptly. A KNOWN running turn (edges=false hosts that do supply the
  // signal... which by definition have edges=true) never needed the clock either way. So: analyzing
  // or armed ⇒ fast; otherwise quiet, hidden-quiet ⇒ silent.
  const active = s.status === 'analyzing' || s.autorun === 'armed'
  if (!active && s.hidden) return null
  if (!active) return QUIET_POLL_MS > 0 ? QUIET_POLL_MS : null
  // #304: armed keeps the 10s; analyzing alone rides the back-off (the 158-pull lesson was
  // about FOREVER; a real 90s generation deserves 3 polls, not 9).
  if (s.autorun === 'armed') return ACTIVE_POLL_MS
  return analyzingBeltMs(s.analyzingStreak)
}

/**
 * #203: whether a freshly mounted bar pulls, or renders its cache and stays silent. The maintainer's
 * rule: generate or read AFTER THE TURN ENDS, never when you activate a session. So a mount pulls
 * only when the cache cannot be trusted — absent (first mount after a page load), stale (a turn
 * could have ended since; this guarded pull is what keeps Run honest, because clicking a stale
 * offer would submit the row's newer text while showing the old), mid-generation, or armed. A
 * cached `off` never pulls WITHIN THE PAGE THAT SAW IT: off is a human/config switch, and only an
 * explicit `on` revisits it. #272 makes the page the discriminator the mirror erased — an off
 * RESTORED from localStorage after a reload was never observed by this page, and the reload pull
 * is the revival promise the enabling commands make, so disk-restored off pays it.
 */
export function mountPullDecision(c: { hasCache: boolean; ageMs: number; status: PromptBarStatus; autorun: PromptBarAutorun; cacheFromDisk?: boolean | undefined }): boolean {
  if (!c.hasCache) return true
  // #208, the maintainer's rule — NOT RELEVANT, NOT VISIBLE: `off` is terminal for the page
  // lifetime. The #203 staleness-revival arm cost one visible history node per reactivation of a
  // known-off session, for a feature that is not on; revival is a page reload, and the commands
  // that re-enable (`model`, `on`) say so in their replies. #251 then persisted the cache to disk,
  // which silently un-wrote that sentence — every reload restored the veto. The `cacheFromDisk`
  // input restores it exactly: an off THIS page observed stays terminal; an off carried across a
  // reload pulls once, and the server's answer (off stays hidden; idle/ready renders) decides.
  if (c.status === 'off') return c.cacheFromDisk === true
  if (c.autorun === 'armed' || c.status === 'analyzing') return true
  // #229: with no heartbeat configured, staleness alone never pulls — a tab left open for ten
  // minutes must not resurrect the drumbeat through the mount path. Freshness returns via the
  // turn-end pulse, visibility edges, and the confirm arms, all of which are real events.
  return QUIET_POLL_MS > 0 && c.ageMs > QUIET_POLL_MS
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

/** The command the bar pulls. One string, so the client and the command plane cannot drift silently. */
export const BAR_STATE_COMMAND = '/chapters-prompt state'
/** The bar's Run button: the server submits the on-screen offer as the human's own turn. */
export const BAR_RUN_COMMAND = '/chapters-prompt run'

/**
 * Parse the `state` verb's `k: v` lines into a pull event.
 *
 * One output serving the human and the component is the design (see `docs/contract.md`); this function is
 * the cost of that choice, and it is kept honest: an unrecognised line is IGNORED, not guessed at, and a
 * payload that yields no `status` is `null` so the caller keeps its last state rather than inventing `off`
 * (which would hide a bar that is merely mid-reply). Indentation and the prompt's own lines are the reason
 * the prompt is collected separately from the scalar fields — it is the only multi-line value.
 */
export function parseBarState(text: string): PromptBarEvent | null {
  const lines = text.split('\n')
  const head = lines[0] ?? ''
  const statusWord = head.startsWith('suggested next step:') ? head.slice('suggested next step:'.length).trim() : ''
  const status = statusWord === 'off' ? 'off'
    : statusWord === 'idle' ? 'idle'
    : statusWord === 'running' ? 'running' // #620: the wire running state must parse, or pull-mode bars never see the supersede
    : statusWord === 'analyzing' ? 'analyzing'
    : statusWord === 'ready' ? 'ready'
    : statusWord === 'failed' ? 'failed'
    : null
  if (status === null) return null
  const scalars: Record<string, string> = {}
  const prompt: string[] = []
  let inPrompt = false
  for (const line of lines.slice(1)) {
    if (inPrompt) { prompt.push(line.replace(/^ {4}/, '')); continue }
    const m = /^ {2}([a-z][a-z-]*): ?(.*)$/.exec(line) // #665: hyphenated keys (session-goal)
    if (m === null) continue
    const key = m[1]!, value = m[2]!.trim()
    if (key === 'prompt') { inPrompt = true; continue }
    scalars[key] !== undefined ? (scalars[key] += ` ${value}`) : (scalars[key] = value)
  }
  // #229: the server's configured ambient heartbeat rides every state reply; learn it here so the
  // module-level gate matches the operator's setting before any schedule decision reads it.
  configureQuietHeartbeat(Number.parseInt((scalars['heartbeat'] ?? '').trim(), 10) || 0)
  const turnRaw = scalars['turn'] ?? ''
  const turnSeq = /^\d+$/.test(turnRaw) ? Number(turnRaw) : null
  const errorRaw = scalars['error'] ?? ''
  const intentWord = (scalars['intent'] ?? '').split(' ')[0] ?? ''
  // #665: machine line `session-goal: <phase> rev <n>` (or 'none'). Objective is NOT in the
  // state text (it can be multiline); pull-mode chips hover with phase+rev, push-mode with the
  // whole objective from the payload.
  const sgRaw = (scalars['session-goal'] ?? '').trim()
  const sgMatch = /^(\w+) rev (\d+)$/.exec(sgRaw)
  const sessionGoal: PromptSessionGoal | null | undefined = sgMatch === null
    ? (sgRaw === 'none' ? null : undefined)
    : { phase: sgMatch[1]!, revision: Number(sgMatch[2]), objective: '' }

  return {
    t: 'polled',
    intent: intentWord === 'goal-edit' ? 'goal-edit' : 'worker-step',
    status,
    ...(status === 'ready' ? { text: prompt.join('\n'), turnSeq } : {}),
    ...(status === 'failed' ? { error: errorRaw, turnSeq } : {}),
    ...(sessionGoal !== undefined ? { sessionGoal } : {}),
  }
}

/** The autorun flag, read from the same payload — the row is durable, the flag is not. */
export function parseBarAutorun(text: string): 'armed' | 'disarmed' | null {
  const m = /^ {2}autorun: (armed|disarmed)\b/m.exec(text)
  return m === null ? null : (m[1] as 'armed' | 'disarmed')
}

/**
 * Does the host say this session is busy right now?
 *
 * The dock's props are HOOKS (`useSessionStatus`, `useChat`, `useInput`, …) — documented in
 * docs/contract.md § "What a dock component is handed" — so a component that waits for a scalar
 * `props.running` waits forever, which is precisely why Autorun declared itself unavailable while the host
 * was publishing the signal one field away. Shapes differ across hosts and versions, so every form is folded
 * here, in one pure function, with `undefined` (unknown) kept distinct from `false` (idle): the loop refuses
 * to start a turn on an unknown, and that distinction is the whole safety property.
 */
/**
 * #665: the goal chip's display rule — ONE word, one tone, no layout risk (maintainer spec:
 * "advancing (yellow), paused (red), completed (green)"). The objective never enters the pill;
 * it lives in the hover title. blocked rides the danger tone with its own word — honesty over
 * vocabulary economy.
 */
export function chipFor(goal: PromptSessionGoal | null): { word: string; tone: 'warn' | 'danger' | 'success' } | null {
  if (goal === null) return null
  switch (goal.phase) {
    case 'active': return { word: 'advancing', tone: 'warn' }
    case 'paused': return { word: 'paused', tone: 'danger' }
    case 'blocked': return { word: 'blocked', tone: 'danger' }
    case 'complete': return { word: 'completed', tone: 'success' }
    default: return null
  }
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


/**
 * #208: the plane-wide relevance fact, read from the `state` block's own model line. `model: unset`
 * means the feature does not exist on this plane — one discovery reply carrying it silences EVERY
 * dock on the page (the pull transport cannot do better than one discovery; the push transport
 * (#194) removes even that). An unrecognised block is false, never a guess.
 */
export function parseModelAbsent(text: string): boolean {
  return /^\s*model:\s*unset\b/m.test(text)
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


/** The projection key, from the ONE module both planes share (#194 — never retyped per plane). */
export { PROMPT_PROJECTION_KEY } from '../prompt-keys.ts'
import { PROMPT_PROJECTION_KEY } from '../prompt-keys.ts'

/**
 * #218: a DEAD-PUSH HEARTBEAT, not a staleness confirm — 20s fired mid-turn before the turn's
 * record could exist (turns outlast 20s), which was confirm spam wearing a safety hat. 5 minutes:
 * during normal work a record arrives every turn and the push effect retires the pending timer, so
 * a healthy push NEVER fires it; only a push silent for a whole 5 minutes pulls once — a frozen
 * bar is the failure this bounds, and it is worth one node every 5 minutes, not one every 20
 * seconds.
 * within moments (the runner writes it BEFORE calling the model). If no push arrived this long
 * after the edge, the push is presumed dead and ONE confirm pull runs — a silently dead push
 * degrades to one pull per turn, never to a frozen bar.
 */
export const PUSH_CONFIRM_GRACE_MS = 300_000

/**
 * #211 — the edge kick's delay, measured on the maintainer's host the hard way: some hosts publish
 * `running` at STEP granularity (it flickers at every tool call and thinking block), and an
 * immediate kick per falling edge was a rendered `chapters-prompt` node per tool call — all waste,
 * because the server row changes ONLY at turn boundaries. So: a falling edge schedules its pull
 * after the debounce, a rising edge cancels it (step flicker coalesces to zero pulls), and the rate
 * floor bounds even a host that holds `running` low through long tool calls. A real turn end — a
 * falling edge with no rising edge after it — pulls exactly once.
 */
export const EDGE_DEBOUNCE_MS = 2_000
export const EDGE_FLOOR_MS = 15_000

export function edgeKickDelayMs(msSinceLastPull: number): number {
  return Math.max(EDGE_DEBOUNCE_MS, EDGE_FLOOR_MS - msSinceLastPull)
}


/**
 * #221: the turn-end pulse, derived from the host's own turn-boundary projection — no plugin
 * record API needed, so it works on 0.2.0 hosts (where appendPluginRecord is absent) exactly as
 * on newer ones. The host maintains a `turnBoundary` projection (the agent loop reads its
 * lastTurn for its own bookkeeping); reading what the host already folds costs zero writes and
 * delivers reactively through the same standard useProjection seat as any other projection.
 * Returns true when a NEW turn ended since the last observation; the dock calls it once per
 * render and stores the returned stamp back into `seen`.
 */
export function turnEndPulse(lastTurn: number | null | undefined, seen: number): { pulse: boolean, seen: number } {
  const cur = typeof lastTurn === 'number' && Number.isFinite(lastTurn) ? lastTurn : 0
  if (cur > seen) return { pulse: true, seen: cur }
  return { pulse: false, seen }
}
