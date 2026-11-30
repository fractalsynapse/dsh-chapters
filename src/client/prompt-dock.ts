/**
 * The Suggested Next Step dock row (#113) — thin by design.
 *
 * Every decision lives in `prompt-bar.ts` where a row can pin it; this file only moves pixels and bytes
 * between the host slot and that reducer. That split is the reason it exists: the ghost was rejected for
 * behaviour that had no home, and "one turn, one offer" cannot be tested in a component.
 *
 * Placement is measured, not styled: `conversation.input.dock` is the host's full-width stack rendered
 * ABOVE the composer card (todo `order: 0`, goal `10`, queue `20`), so `order: 30` puts this row under every
 * other dock entry and directly above the input — and because it is a docked row rather than an overlay, it
 * can neither cover the placeholder nor collide with the send buttons. The ghost's ugliest defect was
 * structural, and the structure fixes it.
 *
 * The bar is PUSH-SHAPED, PULL-FED. A registrant can own a reactive observable (`hooks: { x }` → prop
 * `useX`) — that is how the goal bar gets its `activation` — but a plugin cannot publish a projection, and
 * the only plugin-reachable call path is `remote.commands.execute`. So the component pulls the `state` verb
 * on edges it can actually observe. Stated here because the alternative is a reader assuming a subscription
 * that does not exist.
 *
 * @module dsh-chapters/src/client/prompt-dock
 */

import { createElement as h, useCallback, useEffect, useReducer, useRef, useState, type ReactElement } from 'react'
import { withTooltip, nativeTitle } from './tooltip.ts'
import {
  BAR_RUN_COMMAND,
  deriveRunning,
  BAR_STATE_COMMAND,
  pollSpacingFor, mountPullDecision, rowTooltip, stateFromCache, parseModelAbsent, edgeKickDelayMs,
  firstPullRetryDue, FIRST_PULL_RETRY_SPACING_MS, FIRST_PULL_RETRY_CEILING,
  pushEventsOf, pushIsFresher, PROMPT_PROJECTION_KEY, PUSH_CONFIRM_GRACE_MS, turnEndPulse, ACTIVE_POLL_MS, snapshotProjectionFold, listRowCell, chipFor, type PromptSessionGoal as PromptSessionGoalShaped, type PromptBarStatus,
  barLabel,
  barVisible,
  initialBarState,
  parseBarAutorun,
  parseBarState,
  promptBarReducer,
  type PromptBarEvent,
  type PromptBarState,
} from './prompt-bar.ts'

/** The dock's owner + standard-kit props we read. Everything is optional-typed on purpose: this is a host
 *  shape crossing a plugin boundary, and an absent field must degrade visibly, not throw at boot (#58). */
export interface DockProps {
  sessionId?: string
  // #243: the REAL contract shape (ui-conversation contract/input.ts): `insertText` takes the span
  // captured by `captureInsertion()` and returns whether it applied. Our old one-parameter guess is
  // what produced the `draftRev` throw we mis-blamed on the host.
  inputActions?: { captureInsertion?: () => unknown; insertText?: (text: string, span: unknown) => boolean; setDraft?: (text: string) => void; submit?: () => void }
  /** The host's session-status hook, when this build hands docks one (`useSessionStatus` is in the dock's
   * documented prop list). Folded through `deriveRunning` because its shape is not ours to assume. */
  useSessionStatus?: (selector?: unknown) => unknown
  /** The session snapshot hook; its snapshot carries `running`, which is Autorun's idle edge. */
  useSession?: (selector?: unknown) => unknown
  /** #194: the standard projection seat (SessionStandardProps, measured in ui-session). Where the
   *  server registered the push projection, this returns its value reactively — zero commands.
   *  Absent hook or undefined value ⇒ the pull schedule stands, unchanged. */
  useProjection?: (key: string) => unknown
  /** The host publishes running/idle through the composer kit on some builds; if it is absent, autorun
   *  refuses to fire rather than guessing that the session is idle. Fail-safe, not fail-open. */
  running?: boolean
  /** Run a host command line for THIS session and return its text. One verb for every call the bar makes
   * (the `state` pull and the `off` write), because the bar is a mouth for the command plane — a second
   * private channel would be a second contract to keep in step, which is what `doors.ts` already avoids. */
  exec?: (line: string) => Promise<string>
  /** #682: the host's sessions LIST store (injected by the entry). Its rows retain the projection
   * cells fed by the transcript WS channel — the bar's card-free fallback when the projection SEAT
   * (SSE) is dead, and the chip's card-free goal source. Absent = UNKNOWN = the floor stands. */
  sessions?: unknown
}

const CSS = [
  // Metrics copied from the goal bar's measured module so the two rows read as one family: a 36px card,
  // host elevation + radius tokens, and the host's own composer width vars so it tracks the card above it.
  '.dsh-chapters_promptDock{box-sizing:border-box;width:calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));margin:0 auto}',
  '.dsh-chapters_promptBar{isolation:isolate;box-sizing:border-box;width:100%;border-radius:var(--dsw-radius-md);height:36px;box-shadow:var(--dsw-elevation-panel);border:0;align-items:center;gap:10px;padding:4px 5px 4px 12px;display:flex;position:relative}',
  '.dsh-chapters_promptBar::before{z-index:-1;border-radius:inherit;background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);content:"";pointer-events:none;position:absolute;inset:0}',
  '.dsh-chapters_promptExpanded::before{align-items:flex-start;position:absolute;inset:0}',
  // #229: the EXPANDED bar is a solid card that grows with its content — the maintainer's report was
  // an offer opening "on a transparent background right over the bar, impossible to read". The ::before
  // paint layer (menu token) already backs the collapsed row; expansion now also lifts height:auto so
  // the whole text sits ON the card, in flow, not floating over anything.
  '.dsh-chapters_promptExpanded{height:auto;min-height:36px;padding-top:8px;padding-bottom:8px}',
  '.dsh-chapters_promptGlyph{color:var(--dsw-alias-label-tertiary);flex:none;display:inline-flex}',  '.dsh-chapters_promptChip{flex:none;display:inline-flex;align-items:center;border-radius:999px;padding:1px 8px;font-size:11px;line-height:16px;margin-left:6px;border:1px solid currentColor;white-space:nowrap}',
  '.dsh-chapters_promptChip--warn{color:var(--dsw-alias-state-warn-primary)}',
  '.dsh-chapters_promptChip--danger{color:var(--dsw-alias-state-error-primary)}',
  '.dsh-chapters_promptChip--success{color:var(--dsw-alias-state-success-primary)}',

  '.dsh-chapters_promptLabel{color:var(--dsw-alias-label-primary);flex:none;font-size:13px;font-weight:500;line-height:24px}',
  // #236: `flex:1` alone means flex-basis AUTO — sized from content. Collapsed (nowrap) that reads
  // fine; EXPANDED, a tall multi-line block drives the item toward its minimum width while the
  // glyph/label/actions keep flex:none, so the text column squeezed to ~one character per line (the
  // maintainer's "illegible text that has one character and whitespace per line"). The fix is the
  // basis: claim the full remaining card width in both states.
  '.dsh-chapters_promptText{min-width:0;color:var(--dsw-alias-label-primary-dimmed);font-size:13px;line-height:20px;cursor:pointer;border:0;background:0 0;padding:0;text-align:left;flex:1 1 100%}',
  '.dsh-chapters_promptEllipsis{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;display:block}',
  // #236: the expanded offer is a bounded reading pane — max-height with an internal scrollbar, so
  // a long suggestion can never cover the screen (the maintainer asked for exactly this). Normal
  // wrapping (`break-word`, not `anywhere`) keeps words whole on full-width lines.
  '.dsh-chapters_promptFull{white-space:pre-wrap;overflow-wrap:break-word;word-break:normal;line-height:20px;font-size:13px;color:var(--dsw-alias-label-primary);display:block;max-height:9rem;overflow-y:auto}',
  '.dsh-chapters_promptError{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:20px;flex:none;max-width:34%}',  '.dsh-chapters_promptNote{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px;min-width:0}',,

  '.dsh-chapters_promptActions{flex:none;align-items:center;gap:10px;display:flex}',
  '.dsh-chapters_promptBtn{corner-shape:round;width:28px;height:28px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;border-radius:999px;justify-content:center;align-items:center;padding:0;display:inline-flex;font-size:13px}',
  '.dsh-chapters_promptBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}',
  '.dsh-chapters_promptBtn:disabled{opacity:.4;cursor:default}',
].join('\n')
const CSS_ID = 'dsh-chapters/prompt-dock.css'

const ensureCss = (): void => {
  if (typeof document === 'undefined') return
  if (document.getElementById(CSS_ID) !== null) return
  const style = document.createElement('style')
  style.id = CSS_ID
  style.setAttribute('data-plugin-css', CSS_ID)
  style.textContent = CSS
  document.head.appendChild(style)
}

/** The analysis glyph, drawn to the goal icon's metric (16 viewBox, stroke currentColor, width 1).
 *  A prism-and-arrow: the feature reads the situation and points at the next move. */
const Glyph = (): ReactElement => h(
  'svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', 'aria-hidden': 'true', 'stroke-width': '1' },
  h('path', { d: 'M2.5 3.5h11L8 9.5 2.5 3.5Z', stroke: 'currentColor' }),
  h('path', { d: 'M8 9.5V14', stroke: 'currentColor' }),
  h('path', { d: 'M6 12l2 2 2-2', stroke: 'currentColor' }),
)

/** One action button, labelled through the host tooltip exactly as the goal bar labels its own. */
const Action = (props: { label: string; glyph: string; onClick: () => void; disabled?: boolean; title?: string; className?: string | undefined }): ReactElement => {
  const button = h('button', {
    type: 'button', className: props.className === undefined ? 'dsh-chapters_promptBtn' : `dsh-chapters_promptBtn ${props.className}`, 'aria-label': props.label,
    ...(props.disabled === true ? { disabled: true } : {}),
    ...(props.title !== undefined ? { title: props.title } : nativeTitle(props.label)),
    onClick: props.onClick,
  }, props.glyph)
  // Props matched to the call `doors.ts` already makes successfully: the host Tooltip takes
  // { label, side, children } and nothing else that I have verified. Inventing extra props (portal, delayMs)
  // failed the overload on the first compile, which is the right way to learn it.
  return withTooltip(props.label, button as ReactElement<Record<string, unknown>>)
}

/** Run is allowed whenever there is an offer; AUTORUN is what the intent and the goal gate. Keeping the
 * human's own button enabled is deliberate — the point of the protocol is to route a goal edit to a keystroke,
 * never to disable the human's ability to send it. */
/**
 * The words the collapsed row shows, per state. `idle` and `analyzing` must say something, because an empty
 * row is indistinguishable from a broken one — the whole reason this feature took a day to read: the bar was
 * live, enabled, and rendering nothing but whitespace.
 */
function lineFor(state: PromptBarState): string {
  if (state.status === 'ready') return state.text ?? ''
  if (state.status === 'analyzing') return 'Analyzing the session…'
  if (state.status === 'failed') return state.error !== null && state.error !== '' ? `Cannot recommend: ${state.error}` : 'Cannot recommend a next step right now'
  return 'No suggestion yet — I will recommend one after your next turn'
}

// #243: the graceful fallback when even a correct composer write is refused — copy the offer so the
// human CAN edit it (paste, tweak, send). navigator.clipboard needs a secure context; the harness GUI
// is loopback-http, which browsers treat as secure, but the failure arm just says so instead of lying.
const copyToClipboard = (text: string): boolean => {
  try {
    void navigator.clipboard?.writeText(text)
    return true
  } catch { return false }
}

const canRunHere = (state: PromptBarState): boolean => state.text !== null && state.text !== ''

/** How long a state pull may take before we call it failed. Generous on purpose: this is a local RPC that
 * answers in milliseconds when the session is attachable, and the failure it guards against is a hang. */
const PULL_TIMEOUT_MS = 15_000

/**
 * #203: the last known truth per session, outliving the component. SPA navigation remounts the
 * dock, and every pull is a rendered `command/run`+`command/done` history pair — so a remount
 * that re-pulled wrote a node per activation, the waste the maintainer named ("every time I
 * navigate away and come back"). The cache makes activation free: mount folds it through the SAME
 * reducer (stateFromCache), and only an untrustworthy cache pulls (mountPullDecision). A page
 * reload clears it and pays exactly one honest pull.
 */
interface CacheEntry { ev: import('./prompt-bar.ts').PromptBarEvent; autorun: 'armed' | 'disarmed' | null; at: number; /** #272: set while this entry came from localStorage and THIS page has not polled since — it predates whatever the server decided, including an enablement. */ fromDisk?: boolean | undefined }
const stateCache = new Map<string, CacheEntry>()

/**
 * #251: the memory cache dies with the page, and the maintainer's rule is absolute — a reload must
 * cost ZERO chapters-prompt commands. Two page loads producing two visible `state` nodes still reads
 * as "the same shit" from the chair, sanctioned or not. So the last-known truth persists per session
 * in localStorage (the host's own convention for composer state — `dsh.sessions.current`, persisted
 * drafts), and activation reads memory first, then storage. A cold tab renders the last offer with
 * no command at all; turn boundaries refresh it through the pulse/confirm paths that already exist.
 */
const PERSIST_PREFIX = 'dsh.chapters.promptState.'
const PERSIST_MAX = 50

const persistKey = (sessionId: string): string => `${PERSIST_PREFIX}${sessionId}`

function readPersisted(sessionId: string): CacheEntry | null {
  try {
    const raw = window.localStorage.getItem(persistKey(sessionId))
    if (raw === null) return null
    const p = JSON.parse(raw) as { ev?: unknown; autorun?: unknown; at?: unknown }
    if (typeof p.at !== 'number' || p.ev === null || typeof p.ev !== 'object') return null
    const t = (p.ev as { t?: unknown }).t
    if (t !== 'polled') return null
    const autorun = p.autorun === 'armed' || p.autorun === 'disarmed' ? p.autorun : null
    return { ev: p.ev as CacheEntry['ev'], autorun, at: p.at, fromDisk: true }
  } catch { return null }
}

function writePersisted(sessionId: string, entry: CacheEntry): void {
  try {
    window.localStorage.setItem(persistKey(sessionId), JSON.stringify(entry))
    // bounded: prune the oldest beyond PERSIST_MAX by their recorded time
    const keys: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k !== null && k.startsWith(PERSIST_PREFIX)) keys.push(k)
    }
    if (keys.length <= PERSIST_MAX) return
    const aged = keys.map((k) => {
      let at = 0
      try { at = Number(((JSON.parse(window.localStorage.getItem(k) ?? '{}') as { at?: number }).at) ?? 0) } catch { at = 0 }
      return { k, at }
    }).sort((x, y) => x.at - y.at)
    for (const old of aged.slice(0, keys.length - PERSIST_MAX)) window.localStorage.removeItem(old.k)
  } catch { /* private mode / quota: the memory cache still does its job */ }
}

/** Memory first, then disk — one reader so every decision sees the same truth (#59). */
function cachedState(sessionId: string | undefined): CacheEntry | undefined {
  if (sessionId === undefined) return undefined
  const mem = stateCache.get(sessionId)
  if (mem !== undefined) return mem
  const disk = readPersisted(sessionId)
  if (disk !== null) { stateCache.set(sessionId, disk); return disk }
  return undefined
}

/**
 * #208: set by the first reply reporting the plane-wide `model: unset` — the feature does not
 * exist here, so NO dock on this page pulls again for anything: not mounts, not idle edges, not
 * timers, not visibility. One discovery per page load is the pull transport's floor; a page reload
 * is the only revival, and the enabling commands say so.
 */
let featureAbsent = false

/** Retry ceiling for the FIRST pull only, in attempts and spacing. A mount-time race must not be able to
 * starve the bar forever, and a real `off` answer stops the loop on the first reply either way. */

function execWithTimeout(exec: (line: string) => Promise<string>, line: string, ms: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`no answer within ${String(ms)}ms`)) }, ms)
    exec(line).then(
      (text) => { clearTimeout(timer); resolve(text) },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))) },
    )
  })
}

/**
 * The composer, by the name the HOST gives it (placeholder "Message or run a task, / commands, …",
 * locales.ts:400) — NOT a bare `[contenteditable][role=textbox]` first(), which on this app matches
 * the sidebar's "Search session names" input (measured lesson, tests/e2e/prompt-bar.spec.ts:41: a
 * whole click-to-draft assertion was reading the wrong element). The host's own editable element
 * carries `data-composer-input` (measured: ComposerContentEditable.tsx:46) — stable across styles,
 * locales and restyles, so the probe matches THAT and never a first(). Shared by the three sites
 * that touch the editor: the #309 occupancy guard, the focus-before-insert, and the
 * write-verification — one probe, one truth. Absent attribute ⇒ null ⇒ the guard ALLOWS the
 * handoff (unknown is never a reason to block the feature; the post-write verify is the backstop).
 */
const composerBox = (): HTMLElement | null => {
  try { return document.querySelector<HTMLElement>('[data-composer-input]') } catch { return null }
}

/** #309: does the chat input hold the user's in-flight text? Whitespace-only counts as empty. */
const composerHasText = (): boolean => {
  const el = composerBox()
  if (el === null) return false
  const t = 'value' in el ? String((el as unknown as { value: string }).value ?? '') : (el.innerText ?? '')
  return t.trim() !== ''
}

export function PromptDock(props: DockProps): ReactElement | null {
  const { sessionId, inputActions, exec } = props
  // #194 + the contract's running-signal lock: BOTH hook reads happen first, unconditionally,
  // above every other hook — hook order must not change between renders (the #310 lesson). The
  // measured seats: `useSession`'s snapshot carries `running` (deriveRunning folds whatever shape
  // arrives; a scalar `running` prop wins where a build supplies one), and `useProjection` is the
  // standard seat the push transport rides. Absent hooks degrade through stable fallbacks.
  const useSessionHook = props.useSession ?? (() => undefined)
  const sessionSnapshot = useSessionHook((snapshot: unknown) => snapshot)
  const running = props.running ?? deriveRunning(sessionSnapshot)
  const useProjectionHook = props.useProjection ?? (() => undefined)
  const pushed = useProjectionHook(PROMPT_PROJECTION_KEY)
  // #221: the host's OWN turn-boundary projection. Reading it costs nothing (the agent loop already
  // maintains it), works on EVERY host with projections including 0.2.0-rc.2 — where appendPluginRecord
  // is absent and the record transport cannot exist. A new turn end is the only moment our row can
  // change without a user action, so this pulse replaces the clock: one sanctioned follow-up pull per
  // boundary instead of a 10-second drumbeat (measured on the maintainer's live log: 158 pulls at exact
  // 10.0s intervals). Absent hook or projection ⇒ no pulse ⇒ the quiet heartbeat stands.
  const turnBoundary = useProjectionHook('turnBoundary') as { lastTurn?: number } | null | undefined
  // #665b: the host's OWN goal projection seat — the value GoalBar renders (view = state.current),
  // updated the INSTANT a goal mutates. The chip's primary source: a freshly typed /goal shows the
  // pill immediately, without waiting for any prompt-row change (the release-image witness caught
  // the row-change-only sources lagging exactly that). undefined = seat not published (older hosts)
  // -> fall back to the folded sessionGoal; null = authoritative "no goal".
  // #665c MEASURED shape (host packages/goal/goal/src/types.ts): the seat value is
  // `GoalProjection | null` = { goal: GoalSnapshot{phase,revision,objective,…}, roundsStarted,
  // createdAt, updatedAt } — the snapshot NESTS under .goal (the FLAT shape is the service's
  // GoalView, a different object; reading .phase off the seat was my third shape-assumption of
  // the week and the witness caught it again). Unwrap defensively; a seat publishing the flat
  // shape still works, a seat publishing neither falls back to the folded field.
  const goalSeat = useProjectionHook('goal') as { goal?: { phase?: unknown; revision?: unknown; objective?: unknown }; phase?: unknown; revision?: unknown; objective?: unknown } | null | undefined
  // #682: the LIST-ROW cells. The seat (SSE) is the healthy channel; when the host's EventSource
  // died at page load (its missing reconnect, #664 — the maintainer's tab, repeatedly), the row
  // cell is fed by the transcript WS channel and keeps the bar LIVE WITH ZERO CARDS. undefined
  // means the object layer has nothing readable — UNKNOWN, the floor stands, never invented.
  const rowPromptCell = listRowCell(props.sessions, sessionId, PROMPT_PROJECTION_KEY)
  const rowGoalCell = listRowCell(props.sessions, sessionId, 'goal')
  const [state, dispatch] = useReducer(promptBarReducer, initialBarState(), (s) => {
    // #203: activation renders from the module cache — zero invocations — folded through the live
    // reducer path, so there is no second fold implementation to drift.
    const pushEvs = pushEventsOf(pushed)
    if (pushEvs !== null) {
      return { ...promptBarReducer(promptBarReducer(s, pushEvs.polled), pushEvs.autorun), running: running === true }
    }
    const c = cachedState(sessionId)
    const base = c !== undefined ? stateFromCache(c.ev, c.autorun) : s
    return { ...base, running: running === true }
  })
  // #79's discipline, kept because the failure it prevents was real: one pull per mount, then per edge.
  // A fetch in an effect with no such guard re-fires on every render.
  const pulling = useRef(false)
  // #304: consecutive analyzing OBSERVATIONS drive the belt back-off (10/20/40/60). It counts
  // what the wire SAID, not what we hope is happening — any non-analyzing answer resets it.
  const analyzingStreak = useRef(0)
  // TWO different facts, two different refs — conflating them is the bug I just shipped: `pulled` is the
  // once-per-mount pull guard, `alive` is "may this component still call dispatch/setState". Initializing the
  // pull guard to true made every mount skip its first pull, so the bar sat at its `off` default and rendered
  // nothing at all — a regression that looked, from outside, like the feature having stopped working.
  const probed = useRef(false)
  const pulled = useRef(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const [busy, setBusy] = useState(false)
  void 0
  // #193: the mount effect's reschedule handle, so the idle edge and the visibility edge can pull NOW
  // instead of waiting out a possibly-quiet cadence. Undefined while the poll is not mounted.
  const kick = useRef<(() => void) | undefined>(undefined)
  // #211: when the last pull STARTED (a failed pull is still a rendered node — the floor counts it),
  // and the pending debounced edge pull, which a rising edge cancels.
  const lastPullAt = useRef<number | null>(null)
  const edgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // #194: push-mode bookkeeping. A projection that existed and went silent is the confirm-pull's
  // job to police, not a reason to resurrect the clock — once live, live for the page lifetime.
  // #497: live is decided by the CELL, not by an arrival. The server registers this projection
  // only after the push transport resolved, and the seat read is a synchronous cut over the host's
  // watermark cache — so a cell that EXISTS on first render (payload or null: registered means the
  // records ride) can gain nothing from a mount pull except two durable command nodes. The old
  // latch-on-arrival always lost the race with the mount tick, so EVERY session load of EVERY
  // page paid the pull the maintainer's rule forbids. Absent cell (pre-projection host, or the
  // writer refused at boot) ⇒ undefined ⇒ the honest pull-first fallback stands, unchanged.
  const pushLiveRef = useRef<boolean>(pushed !== undefined)
  // #497: did the MOUNT tick sanction a pull? The retry loop may only chase a starved pull (exec
  // not hydrated yet, #429's whole point) — never invent one the silent-by-design mount skipped.
  const pullOwed = useRef<boolean>(false)
  // #221: the last turn-end seq observed; the pulse fires when the host advances past it.
  const seenTurnRef = useRef<number>(0)
  const lastPushAt = useRef<number | null>(null)
  const answered = useRef(false)
  const replyStatus = useRef<string>('unknown')
  const stateRef = useRef<PromptBarState>(initialBarState())
  stateRef.current = state
  // #203: does THIS host publish the running signal? Where it does, the idle edge is the schedule
  // and a stable bar keeps no clock; where it does not, the #193 cadence is the fallback.
  const edgesRef = useRef<boolean>(props.running !== undefined)
  edgesRef.current = props.running !== undefined
  if (!probed.current) {
    probed.current = true
    // #665c probe (the #208 pattern): what does THIS host actually hand the dock for the goal
    // seat? One print, removed with the fix it informs.
    console.info(`[client:prompt] goalSeat raw: ${JSON.stringify(goalSeat === undefined ? 'UNDEFINED' : goalSeat === null ? 'NULL' : Object.keys(goalSeat)).slice(0, 120)}`)
    // One print, on the first mount: which composer verbs does THIS host actually hand a dock? The click-to-draft
    // requirement needs one, `setDraft` is accepted but never reaches the editor, and guessing at the surface
    // again would be a third wrong theory in a row.
    console.info(`[client:prompt] inputActions keys: ${Object.keys(inputActions ?? {}).join(',') || 'NONE'}`)
  }

  const refresh = useCallback(async (): Promise<void> => {
    if (exec === undefined || pulling.current) return
    pulling.current = true
    lastPullAt.current = Date.now()
    try {
      // Bounded, and loudly so. Tonight's whole diagnosis cost was paid because this await had no ceiling:
      // a wire that never answers produced no dispatch, no catch and no `finally`, which looked identical to
      // "the feature is switched off". A hung command is now a named failure with a number on it (#61).
      const text = await execWithTimeout(exec, BAR_STATE_COMMAND, PULL_TIMEOUT_MS)
      // Handed to the leg through the page, because the state block is the contract and I need to see the
      // bytes the browser parsed, not the bytes the server meant. Overwritten each pull; read on failure.
      try { (window as unknown as { __dshPromptReply?: string }).__dshPromptReply = text } catch { /* test seam only */ }
      const ev = parseBarState(text) as PromptBarEvent | null
      if (ev !== null) {
        answered.current = true
        const st = (ev as { status?: string }).status ?? replyStatus.current
        replyStatus.current = st
        analyzingStreak.current = st === 'analyzing' ? analyzingStreak.current + 1 : 0 // #304
        dispatch(ev)
      }
      const autorun = parseBarAutorun(text)
      if (autorun !== null) dispatch({ t: 'autorun', on: autorun === 'armed' })
      // #208: a reply naming the model unset silences the whole page — relevance is plane-wide.
      if (parseModelAbsent(text)) featureAbsent = true
      // #203: every honest reply feeds the cache the next activation renders from.
      if (ev !== null && sessionId !== undefined) {
        stateCache.set(sessionId, { ev, autorun: autorun === 'armed' || autorun === 'disarmed' ? autorun : null, at: Date.now() })
        // #251: write-through — this reply now outlives the page.
        writePersisted(sessionId, { ev, autorun: autorun === 'armed' || autorun === 'disarmed' ? autorun : null, at: Date.now() })
      }
    } catch (error) {
      // #61: a detected failure is a DELIVERED failure. Keeping the last known state is right; saying
      // nothing was not — with a bare `catch {}` a wire that never answers is indistinguishable from a
      // feature that is switched off, and that is exactly how this bar looked "unverifiable" in a browser
      // while the real fault was one line of swallowed output.
      // A failed pull is not a state: the bar keeps what it last knew rather than rendering `off`,
      // which would read as "suggestions are disabled" when the wire merely hiccoughed.
      console.warn(`[client:prompt] pull failed: ${String((error as Error)?.message ?? error).slice(0, 180)}`)
    } finally { pulling.current = false }
  }, [exec])

  // #194: the pushed value dispatches through the same reducer the pulls feed. The effect sits
  // ABOVE the mount poll so pushLive is set before the first tick decides anything. Any push also
  // retires a pending edge timer in push mode — the record IS the answer the confirm would fetch.
  useEffect(() => {
    // #497: a cell that EXISTS is an answer channel even before its first payload — retry pulls
    // are owed to exec, never to a projection that has not been given its chance to hydrate.
    if (pushed !== undefined) pushLiveRef.current = true
    const evs = pushEventsOf(pushed)
    if (evs === null) return
    pushLiveRef.current = true
    lastPushAt.current = Date.now()
    dispatch(evs.polled)
    dispatch(evs.autorun)
    if (edgeTimer.current !== undefined) { clearTimeout(edgeTimer.current); edgeTimer.current = undefined }
  }, [pushed])

  // #649: the snapshot fold, declared beside (immediately after) the seat effect and BEFORE the
  // mount poll — same retire-everything semantics: a value that arrives through the host's object
  // layer answers the confirm's question just as a record does. When /plugins/events died at page
  // load (the maintainer's Firefox; dsh-client-hmr has no EventSource reconnect), the seat stays
  // undefined but this channel keeps the bar live — and the pull floor never starts, so the
  // timeline keeps only the commands a human actually typed.
  // #656: the effect had NO dependency list on purpose, and dedupes on the CONTENT. The host
  // mutates the snapshot object in place — keyed on [sessionSnapshot] the fold ran exactly once
  // (at mount, when the projection cell can still be EMPTY: server restarted, no row change yet
  // in this process) and never re-ran when the cell filled at the first arm — the maintainer's
  // live tab kept pulling while the dev rig, which mounts AFTER the cell fills, stayed silent.
  // Every render re-reads the cell; the first render that sees a value hydrates the bar and
  // retires confirms. Self-healing even under rare renders: the floor's own first pull reply
  // re-renders the dock, and the fold then takes over for good.
  const foldKeyRef = useRef<string>('')
  // #682: the row-cell hydrator — same retire-everything semantics as the seat and the snapshot
  // fold: a value arriving through the object layer answers the confirm's question, so the floor
  // never starts and the bar stays live. Content-keyed: the host mutates cells in place (#656).
  const rowKeyRef = useRef<string>('')
  const foldWitnessed = useRef<boolean>(false)
  useEffect(() => {
    const revs = pushEventsOf(rowPromptCell)
    if (revs !== null) {
      const rkey = `${(revs.polled as { status?: string }).status ?? ''}|${String((revs.polled as { turnSeq?: unknown }).turnSeq ?? '')}|${(revs.polled as { text?: string }).text ?? ''}|${(revs.autorun as { on?: boolean }).on ? 'a' : 'd'}`
      if (rkey !== rowKeyRef.current) {
        rowKeyRef.current = rkey
        pushLiveRef.current = true
        lastPushAt.current = Date.now()
        dispatch(revs.polled)
        dispatch(revs.autorun)
        if (edgeTimer.current !== undefined) { clearTimeout(edgeTimer.current); edgeTimer.current = undefined }
      }
    }
  })

  useEffect(() => {
    const evs = snapshotProjectionFold(sessionSnapshot)
    if (evs === null) return
    const key = `${(evs.polled as { status?: string }).status ?? ''}|${String((evs.polled as { turnSeq?: number | null }).turnSeq ?? '')}|${(evs.autorun as { on?: boolean }).on ? 'armed' : 'disarmed'}`
    if (key === foldKeyRef.current) return
    foldKeyRef.current = key
    pushLiveRef.current = true
    lastPushAt.current = Date.now()
    if (!foldWitnessed.current) {
      foldWitnessed.current = true
      // F7 discipline: the channel that keeps the bar alive must be READABLE. One line per mount.
      console.info('[client:prompt] folded row from the session object layer (push mode without SSE)')
    }
    dispatch(evs.polled)
    dispatch(evs.autorun)
    if (edgeTimer.current !== undefined) { clearTimeout(edgeTimer.current); edgeTimer.current = undefined }
  })

  useEffect(() => {
    ensureCss()
    if (pulled.current) return
    pulled.current = true
    // Retry until SOMETHING answers. `answered` flips on any parseable reply, including an honest `off`, so
    // this loop cannot make a disabled session look enabled — it only closes the window where a pull fired
    // before the session could take a command and the bar then stayed blank for the rest of the session.
    // Keep reading while the feature is live, at a cadence that is a DECISION (#193): every pull is two
    // recorded host lifecycle events (`command/run` + `command/done`) the UI renders as history nodes, so
    // the old unconditional 10s poll wrote ~360 visible nodes an hour into every bar-enabled session —
    // the maintainer's "littered with chapters-prompt runs, one right after another". `pollSpacingFor`
    // paces it: fast while state can change (analyzing / armed / running), slow while stable, and NOTHING
    // in a hidden tab unless the loop is armed. On hosts that publish no running prop, `running` stays
    // conservatively true and the cadence stays active — the old behavior, unchanged. `off` still ends it.
    let timer: ReturnType<typeof setTimeout> | undefined
    // #203: one vocabulary for "what the bar knows right now" — a reply beats the cache-folded row
    // state, and every schedule decision reads THIS instead of keeping a fourth copy of the truth.
    const effectiveStatus = (): PromptBarStatus =>
      (replyStatus.current === 'unknown' ? stateRef.current.status : replyStatus.current) as PromptBarStatus
    const spacingNow = (): number | null => {
      // #229: an ARMED autorun loop is the one state that genuinely needs follow-up polling — after
      // a fired round the offer changes without a human action, and the turn-end pulse may already
      // have been consumed before generation finished. While armed, keep the old quiet floor (60s)
      // even when the ambient heartbeat is off; disarmed bars poll nothing.
      if (stateRef.current.autorun === 'armed') return ACTIVE_POLL_MS
      // #221: consume the pulse exactly once per boundary.
      const pe = turnEndPulse(turnBoundary?.lastTurn, seenTurnRef.current)
      if (pe.pulse) seenTurnRef.current = pe.seen
      return pollSpacingFor({
        status: effectiveStatus(),
        autorun: stateRef.current.autorun,
        running: stateRef.current.running,
        hidden: typeof document !== 'undefined' && document.hidden === true,
        edges: edgesRef.current,
        turnEndPulse: pe.pulse,
        analyzingStreak: analyzingStreak.current, // #304: arm the back-off with what we've OBSERVED
      })
    }
    const duePull = (): boolean => {
      const c = cachedState(sessionId)
      return mountPullDecision({
        hasCache: c !== undefined,
        ageMs: c !== undefined ? Date.now() - c.at : Number.MAX_SAFE_INTEGER,
        status: effectiveStatus(),
        autorun: stateRef.current.autorun,
        // #272: an off carried across the reload from localStorage must still pay this page's one
        // honest pull — the revival promise. Once this page polls, the replacing entry is untagged.
        cacheFromDisk: c?.fromDisk === true,
      })
    }
    const tick = async (opts?: { mount?: boolean; force?: boolean }): Promise<void> => {
      // #194: in push mode there is no clock and no mount pull — state arrives through the
      // projection. A FORCED tick still runs: that is the staleness confirm firing because the
      // push did NOT arrive, and the pull is then the honest fallback, not waste.
      if (pushLiveRef.current && opts?.force !== true) return
      // #208: not relevant, not visible — an unset-model plane spends nothing, ever.
      if (featureAbsent) return
      if (effectiveStatus() === 'off') {
        // A known `off` spends no clock and no edge — but a STALE cached off is untrustworthy:
        // `/chapters-prompt on` could have happened anywhere. The staleness guard on a mount is the
        // only revival path short of a page reload, and that matches the old within-mount rule.
        if (!(opts?.mount === true && duePull())) return
      }
      const spacing = spacingNow()
      // force = an edge the schedule sanctions (a turn ended): pull even where the steady cadence
      // says no timer is needed. mount = the guarded first look; a fresh cache renders for free.
      // #231: the MOUNT discovery is a sanctioned moment in its own right — it must NOT be gated on
      // `spacing`, or removing the ambient clock (the whole point of #231) removes the one pull that
      // tells the bar whether the feature exists at all. Measured cost of getting this wrong: the
      // rig's prompt leg failed four-for-four because no pull ever fired and the dock stayed hidden.
      const mountDiscovery = opts?.mount === true && duePull()
      if (opts?.force === true || mountDiscovery || (spacing !== null && opts?.mount !== true)) {
        if (opts?.mount === true) pullOwed.current = true // #497: the sanction IS the debt
        await refresh()
      }
      if (replyStatus.current === 'off') return
      // The reply, not the React state: the row is hidden while `off`, and a hidden row renders
      // nothing, so stateRef can lag. The schedule reads the wire truth whenever it exists.
      const next = spacingNow()
      if (next !== null) timer = setTimeout(() => { void tick() }, next)
    }
    // The idle edge IS the schedule (#203): a turn ending is the moment an offer is born, so it
    // pulls with force. The tab-foreground edge pulls ONLY when the cache can no longer be
    // trusted — flicking back to a tab you left a moment ago must not write a history node.
    kick.current = () => {
      if (timer !== undefined) clearTimeout(timer)
      void tick({ force: true })
    }
    const onVisible = (): void => {
      if (typeof document !== 'undefined' && !document.hidden && duePull()) kick.current?.()
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    // #429: THE FIRST-PULL BOUNDED RETRY, finally as code — both comments above promise it (:240's
    // ceiling, :410's 'retry until SOMETHING answers'), and its absence was the measured revival-leg
    // flake: the mount effect fires while a loaded boot is still hydrating the composer's exec verb,
    // refresh() returns at `exec === undefined` BEFORE pulling (no wire node, no answer), and under
    // the quiet cadence (#229) nothing ever asks the mount again. Samples: FAILED in two loaded
    // chains (local + CI), PASSED 10/10 solo on the same head + CI re-run + #427's CI. The loop is
    // due ONLY while owed and unanswered (firstPullRetryDue — any honest reply, `off` included, is an
    // answer, #304), and at the ceiling it gives up LOUDLY: a silent give-up is the mystery this
    // whole class of bug ships behind (#54, again).
    let firstPullRetries = 0
    let firstPullTimer: ReturnType<typeof setTimeout> | undefined = undefined
    const retryFirstPull = (): void => {
      if (!firstPullRetryDue({ answered: answered.current, featureAbsent, attempts: firstPullRetries, owed: pullOwed.current, pushLive: pushLiveRef.current })) {
        if (!answered.current && !featureAbsent && pullOwed.current && !pushLiveRef.current && firstPullRetries >= FIRST_PULL_RETRY_CEILING) {
          console.warn(`[client:prompt] first-pull retry ceiling (${String(FIRST_PULL_RETRY_CEILING)} x ${String(FIRST_PULL_RETRY_SPACING_MS)}ms) reached with NO wire answer — the mount pull remains owed; edges are the recovery path (#429)`)
        }
        return
      }
      firstPullRetries += 1
      firstPullTimer = setTimeout(() => {
        firstPullTimer = undefined
        void refresh().then(() => { retryFirstPull() })
      }, FIRST_PULL_RETRY_SPACING_MS)
    }
    void tick({ mount: true }).then(() => { retryFirstPull() })
    return () => {
      if (firstPullTimer !== undefined) clearTimeout(firstPullTimer)
      if (timer !== undefined) clearTimeout(timer)
      if (edgeTimer.current !== undefined) { clearTimeout(edgeTimer.current); edgeTimer.current = undefined }
      kick.current = undefined
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  // Autorun fires off the IDLE edge, never off a render. `running` comes from the host when it publishes it;
  // absent means unknown, and unknown means do not start a turn the human cannot see coming.
  // #221/#282: unknown is NOT running. `?? true` here pinned a non-publishing host into a permanent
  // running edge — harmless while running only decorated the flag, fatal once a running edge CLEARS
  // the offer (#282): the bar would show "Agent is running" forever. Strict boolean at every fold.
  const prevRunning = useRef<boolean>(running === true)
  useEffect(() => {
    const next = running === true
    const prev = prevRunning.current
    prevRunning.current = next
    dispatch({ t: 'running', running: next })
    // #211 + #194, ONE schedule: a falling edge delays exactly one pull and a rising edge cancels
    // it (step-granular flicker coalesces to zero pulls). Pull mode: the debounced kick
    // (edgeKickDelayMs — 2s debounce, 15s floor). Push mode: the staleness CONFIRM at
    // max(grace, floor − since) — a record landing after the edge retires it via the push effect,
    // so a healthy push costs nothing and a dead one degrades to one pull per turn, never a
    // frozen bar. Hosts that publish no running signal never produce transitions and keep the
    // cadence fallback unchanged.
    if (prev && !next) {
      if (edgeTimer.current !== undefined) clearTimeout(edgeTimer.current)
      const since = lastPullAt.current === null ? Number.MAX_SAFE_INTEGER : Date.now() - lastPullAt.current
      const delay = pushLiveRef.current
        ? Math.max(PUSH_CONFIRM_GRACE_MS, edgeKickDelayMs(since))
        : edgeKickDelayMs(since)
      const edgeAt = Date.now()
      edgeTimer.current = setTimeout(() => {
        edgeTimer.current = undefined
        // A push that landed after the edge already answered the confirm's question.
        if (pushLiveRef.current && pushIsFresher(lastPushAt.current, edgeAt)) return
        kick.current?.()
      }, delay)
    } else if (!prev && next) {
      if (edgeTimer.current !== undefined) { clearTimeout(edgeTimer.current); edgeTimer.current = undefined }
    }
  }, [running])

  // Run is a COMMAND, not a keystroke. The composer-write path (`inputActions.setDraft` + `submit`) looked
  // like the obvious implementation and does not work on this host build: `setDraft` is accepted, and the
  // editor stays empty — measured, twice, after I had convinced myself it was the test's locator or a focus
  // ordering problem. The plugin already has a dependable wire to its own server plane, and the server has
  // exactly one human-authored submission path (the follow-up autorun uses), so Run rides that. The
  // consequence is also the point: what the human clicks and what the loop arms are the same code.
  const run = useCallback((): void => {
    if (state.text === null || state.text === '' || exec === undefined) return
    setBusy(true)
    void exec(BAR_RUN_COMMAND)
      .then((out) => {
        if (!alive.current) return
        if (/^cannot run:/i.test(out.trim())) dispatch({ t: 'polled', status: 'failed', text: state.text, error: out.trim().slice(0, 200), turnSeq: state.turnSeq } as PromptBarEvent)
        // #285: success means THIS click authored a turn — the dock knows that without any host
        // signal, so it folds `running: true` locally: the offer clears, Run disarms, and the
        // generic running line shows even on edgeless hosts (#221). The server consumed the row in
        // the same breath, so the next pull (any tab) confirms the truth, and polled retires the
        // flag wire-first. Replaces #282's collapse-only success fold, which left a just-run offer
        // sitting there re-runnable — the hole the maintainer's double-Click found.
        else dispatch({ t: 'running', running: true } as PromptBarEvent)
        // #518: the consumed state must OUTLIVE the reload. The disk cache kept the pre-run ready
        // entry, so a cold mount resurrected the executed offer with enabled buttons — the bar must
        // show the truth (nothing to run; next offer arrives at the next completed turn) everywhere.
        if (sessionId !== undefined) {
          // #609: the consumed shape rides on as IDLE, not off — a reload must not hide a bar whose
          // model is set; 'nothing to run yet, listening for the next turn' is the truth here.
          const runEntry = { ev: { t: 'polled', status: 'idle' } as CacheEntry['ev'], autorun: null, at: Date.now() }
          stateCache.set(sessionId, runEntry)
          writePersisted(sessionId, runEntry)
        }
      })
      .catch((error: unknown) => { console.warn(`[client:prompt] run failed: ${String((error as Error)?.message ?? error).slice(0, 160)}`) })
      .finally(() => { if (alive.current) setBusy(false) })
  }, [exec, state.text, state.turnSeq])

  // #613: the client-side auto-fire is RETIRED. It was a second firing authority beside the server
  // loop, and the fold that made it misbehave is structural: `case 'polled'` clears `running` (the #221
  // wire-authority rule, written for edgeless hosts retiring a local run-click), while the host-derived
  // running flag is idempotent and never re-dispatches. Every pull therefore re-armed auto-fire mid-round
  // — machine-paced refusal cards, and worse, at a REAL idle edge this path would submit a stale offer
  // racing the goal driver's reserved round, bypassing every fence #609 installed in the loop.
  // The server is the single firing authority: `onReady` at each turn/end runs `maybeFire`, which holds
  // the whole gate (armed, budget, goal precedence, intent, the running seam, one fire per offer) and
  // rides the same boundary event that generates the offer. The bar displays, arms and disarms, and its
  // Run button submits what the HUMAN chose. `shouldAutoFire` stays as the loop's documented vocabulary.

  // Autorun's idle edge stays UNWIRED on this host, and that is now a measured fact rather than a guess:
  // `useSessionStatus` is in the dock's documented prop list, but calling it here threw twice — first a React
  // hook-order abort (#310, because it sat below the early return), then `TypeError: l is not a function` once
  // hoisted. Two blind attempts is the limit; the contract says which hooks exist, not their arity or context.
  // So the gate keeps its original, correct behavior: with no signal, `running` is undefined, Autorun is
  // visibly unavailable and says why, and `deriveRunning` (9 rows) stands ready for whichever shape the host
  // does publish. A loop that starts turns the human cannot foresee is the one failure mode not on offer.
  // `useSessionStatus` is `SnapshotSelectorHook<SessionStatusSnapshot>` — a SELECTOR hook (declared in
  // dsh-client-ui-session's client types), which is why calling it with a session id threw
  // `TypeError: l is not a function`: the host used my string as the selector. An identity selector takes
  // whatever the snapshot's shape happens to be, and `deriveRunning` folds it, so this code does not bet on
  // field names I have not read. Still hoisted above the early return: hook count must not change per render.
  // The idle signal IS published — on `useSession`, whose snapshot carries `running` (measured by printing the
  // hook surfaces once: `useSession=sessionId|pendingSubmissions|running|subagent|removed|openState`). My
  // first two attempts were wrong in different ways: a scalar `props.running` that no host supplies, then
  // `useSessionStatus`, which is provided but yields no readable keys under an identity selector. `deriveRunning`
  // folds `{running}`, so this is the last mile, and the hook is called unconditionally through a stable
  // fallback because hook order must not change between renders.
  const autorunDisabled = running === undefined

  if (sessionId === undefined || !barVisible(state as PromptBarState)) return null

  const populate = (): void => {
    // Collapsed: reading. Expanded: the maintainer's click-to-edit gesture — setDraft REPLACES the draft,
    // which is what they asked for ("the prompt replaces the chat input contents so you can edit it"), and
    // nothing is submitted. Run is a separate, deliberate button.
    // Printed on every branch, because "the button did nothing" and "the button took the other path" looked
    // identical from outside for three runs.
    console.info(`[client:prompt] populate expanded=${String(state.expanded)} hasInsertText=${String(typeof inputActions?.insertText)} hasSetDraft=${String(typeof inputActions?.setDraft)} textLen=${String(state.text?.length ?? -1)}`)
    if (!state.expanded) { dispatch({ t: 'expand' }); return }
    if (state.text === null || state.text === '') return
    // #309: hand off INTO AN EMPTY COMPOSER ONLY — never append to, never overwrite, text the user
    // is mid-typing. The refusal says itself on the bar (the tooltip already named the precondition).
    if (composerHasText()) { dispatch({ t: 'note', note: 'The chat input has text — clear it first, then this click hands the suggestion over.' }); return }
    // Delivered, not assumed. The click-to-draft gesture is the interaction the maintainer asked for, so a
    // silent no-op here is indistinguishable from "the feature does not work" — and that ambiguity cost the
    // rest of this leg's diagnosis. Absent verb, absent text: both say so.
    // The host's composer kit is `{ captureInsertion, insertText, setDraft, addAttachments, removeAttachment,
    // pruneAttachments, submit }` (measured on 0.2.0-rc.2). `setDraft` writes the STORE, and the store is
    // mirrored into the editor only at mount while the editor is empty — which is why a click that "worked"
    // (no refusal, no throw) left the box visibly empty. `insertText` is the verb that reaches the editor, so
    // click-to-draft uses it and keeps `setDraft` only as a fallback for builds that lack it.
    if (typeof inputActions?.insertText === 'function') {
      // `insertText` inserts AT THE CARET, and clicking this button moves the caret out of the editor — so the
      // call ran and put the words nowhere. Focusing the composer first is the whole difference, and it is done
      // with a tolerant query rather than a class name: the host's own module hashes (`wSkVaW_…`) are not mine
      // to depend on, and a bar that silently stops drafting after a host restyle is worse than one that tries.
      try { composerBox()?.focus() } catch { /* a host without the editor mounted: the insert below still records the intent */ }
      // Measured on host 0.2.0-rc.2: called from a dock this throws
      // `Cannot read properties of undefined (reading 'draftRev')`, and the kit's other verb (`setDraft`) writes
      // a store the editor mirrors only at mount. Neither reaches the composer. A silent no-op is what cost the
      // last six runs, so the refusal now appears on the bar and points at Run, which does work.
      // #243: THE BUG WAS OURS. The contract (ui-conversation contract/input.ts:249-256) requires
      // TWO steps: `captureInsertion()` returns the revision-guarded span, then `insertText(text, span)`
      // applies it. We called `insertText(text)` with NO span — facade.ts:128 reads `span.draftRev` off
      // `undefined` and throws. That throw, not any host defect, is what #126 recorded as "the composer
      // refuses plugin writes"; the API works exactly as documented once used correctly.
      const refuse = (why: string): void => {
        console.warn(`[client:prompt] click-to-draft refused: ${why}`)
        // Even the correct call can be refused honestly (phase guards). The fallback that always works:
        // put the offer on the CLIPBOARD and say so — the maintainer's own design — so the human pastes
        // into the composer, edits, sends.
        const copied = copyToClipboard(state.text ?? '')
        dispatch({ t: 'note', note: copied
          ? 'The composer refused this write (' + why.slice(0, 60) + ') — the prompt is COPIED: paste it into the input to edit, or press Run \u25B6 to send as-is.'
          : 'The composer refused this write (' + why.slice(0, 60) + ') — press Run \u25B6 to send the offer as-is, or copy the text above.' })
      }
      let wrote = false
      try {
        // The contract path first: captureInsertion() -> insertText(text, span). On hosts where the
        // two-argument call is unreachable from a dock (measured on 0.2.0-rc.2: the span guard sees
        // undefined even when we pass a real span), this throws or returns false and setDraft takes
        // over below — never a dead end.
        const span = typeof inputActions.captureInsertion === 'function' ? inputActions.captureInsertion() : null
        if (span !== null && span !== undefined) wrote = inputActions.insertText(state.text, span as never) === true
      } catch { wrote = false }
      if (!wrote && typeof inputActions.setDraft === 'function') {
        try { inputActions.setDraft(state.text); wrote = true } catch { wrote = false }
      }
      if (!wrote) { refuse('neither insertText nor setDraft was accepted'); return }
      // #295: the handoff SUCCEEDED — fold the bar back to its normal size. The gesture the
      // maintainer leans on ends tidy: the words are in the composer, the pane is closed, and
      // the offer stays in the row (Run still works; the next turn's pull refreshes it anyway).
      dispatch({ t: 'collapse' })
      // Verify what the human will SEE: the words in the editor, or in the persisted draft store
      // (setDraft writes the store; some builds mirror it into the editor only at mount). Neither?
      // say so plainly — Run still works, and silence is the one outcome never allowed.
      const head = state.text.slice(0, 24)
      setTimeout(() => {
        try {
          const el = composerBox()
          const dom = el === null ? false : (('value' in el ? String((el as unknown as { value: string }).value ?? '') : (el.innerText ?? '')).includes(head))
          const stored = Object.entries(localStorage).some(([, v]) => String(v).includes(head))
          if (!dom && !stored) refuse('the write was accepted but nothing holds the text')
        } catch { /* diagnostics never break the gesture */ }
      }, 400)
      return
      return
    }
    if (typeof inputActions?.setDraft === 'function') {
      inputActions.setDraft(state.text)
      dispatch({ t: 'collapse' }) // #295: same fold on the fallback write path
      return
    }
    console.warn('[client:prompt] click-to-draft refused: this host exposes neither insertText nor setDraft')
  }

  // Called unconditionally through a stable fallback, so the hook order cannot change between renders.
  return h('div', { className: 'dsh-chapters_promptDock', 'data-prompt-bar': 'true' },
    h('div', { className: `dsh-chapters_promptBar${state.expanded ? ' dsh-chapters_promptExpanded' : ''}` },
      h('span', { className: 'dsh-chapters_promptGlyph' }, h(Glyph)),
      // #665: the goal chip — one word, one tone, the objective on hover. It renders from
      // state.sessionGoal (seat payload or state line — both fold channels feed it), so the
      // loop's leash is visible exactly while the loop drives. No goal, no chip: silence, not
      // a gray pill of nothing.
      (() => {
        const parseGoalCell = (cell: unknown): PromptSessionGoalShaped | null | undefined => {
          if (cell === undefined) return undefined
          if (cell === null) return null
          const inner = (cell as { goal?: unknown }).goal ?? cell
          const phase = String((inner as { phase?: unknown }).phase ?? '')
          const revision = Number((inner as { revision?: unknown }).revision ?? -1)
          if (phase === '' || !Number.isFinite(revision) || revision < 0) return undefined
          return { phase, revision, objective: String((inner as { objective?: unknown }).objective ?? '') }
        }
        // #682 precedence: goal SEAT (SSE healthy) -> LIST ROW cell (SSE dead, transcript channel)
        // -> folded field (pull replies). undefined at a step means THAT channel knows nothing.
        const seatGoal = parseGoalCell(goalSeat)
        const rowGoal = parseGoalCell(rowGoalCell)
        const goalKnown = seatGoal !== undefined ? seatGoal : rowGoal !== undefined ? rowGoal : state.sessionGoal
        const chip = chipFor(goalKnown ?? null)
        if (chip === null) return null
        const g = goalKnown ?? null
        const title = g !== null && g.objective !== '' ? `Session goal (rev ${String(g.revision)}):\n${g.objective}` : `Session goal: ${g?.phase ?? ''} rev ${String(g?.revision ?? 0)}`
        return h('span', {
          className: `dsh-chapters_promptChip dsh-chapters_promptChip--${chip.tone}`,
          title, 'aria-label': `goal ${chip.word} — hover for the objective`,
        }, chip.word)
      })(),
      h('span', { className: 'dsh-chapters_promptLabel' }, barLabel(state as PromptBarState) ?? ''),
      // #300: a goal re-cut still never auto-runs (the host reserves goal edits for a human turn), but the
      // fact now rides barLabel's REPLACEMENT text — the old second-message span overflowed the one-line
      // row and clipped the composer. Run's own tooltip (below) still explains the keystroke requirement.
      (() => {
        // #282+#309: one sentence (rowTooltip) for aria-label AND the bubble; the bubble rides the
        // HOST's themed tooltip seat (withTooltip) like the door buttons — the hard-coded native title
        // here was the black-bubble foreign style the maintainer flagged. nativeTitle appears only when
        // the host seat is absent; never both. Read per render, so the occupied-composer warning
        // tracks typing without a private clock.
        const rowTip = rowTooltip(state.expanded, composerHasText())
        return withTooltip(rowTip, h('button', {
          type: 'button', className: 'dsh-chapters_promptText',
          'aria-label': rowTip,
          ...nativeTitle(rowTip),
          disabled: state.running,
          onClick: populate,
        }, state.expanded
          ? h('span', { className: 'dsh-chapters_promptFull' }, state.text ?? '')
          : h('span', { className: 'dsh-chapters_promptEllipsis' }, lineFor(state))) as ReactElement<Record<string, unknown>>)
      })(),
      ...(state.note === '' ? [] : [h('span', { key: 'note', className: 'dsh-chapters_promptNote', role: 'status' }, state.note)]),
      ...(state.error === '' ? [] : [h('span', { key: 'err', className: 'dsh-chapters_promptError', role: 'alert' }, state.error)]),
      h('div', { className: 'dsh-chapters_promptActions' },
        // #295: the collapse control lives in the ACTION row (right edge = top-right of the bar),
        // never floated over the prompt text — the pane-corner version made text and button fight
        // for the same pixel. The reducer's 'collapse' case keeps the offer; this is reading, not dismissal.
        ...(state.expanded ? [h(Action, {
          key: 'collapse',
          label: 'Collapse the suggested prompt', glyph: '▾', className: 'dsh-chapters_promptCollapse', // #309: it folds DOWN
          onClick: () => { dispatch({ t: 'collapse' }) },
        })] : []),
        h(Action, {
          label: 'Run the suggested next step', glyph: '▶', onClick: run, disabled: busy,
          ...(state.text === null || state.text === '' || !canRunHere(state) ? { disabled: true } : {}),
          ...(state.intent === 'goal-edit'
            ? { title: 'Goal edits need a human turn. Run still works; autorun will never do this one.' }
            : {}),
        }),
        h(Action, {
          label: state.autorun === 'armed' ? 'Autorun off' : 'Autorun',
          glyph: state.autorun === 'armed' ? '⟳' : '⟲',
          disabled: autorunDisabled,
          ...(autorunDisabled
            ? { title: 'Autorun needs the host to publish an idle signal; this build does not, so nothing would fire safely.' }
            : {}),
          // A SERVER write, like `off` below. Flipping local state alone was the defect: `refresh()` re-reads the
          // loop state (`:193`), the server still says `disarmed`, and the label snaps back — so the user watched
          // their own click be refused and the loop could never be started from the bar. The command surface is
          // `/chapters-prompt autorun on|off` (src/commands.ts:462-478), which also reports the goal displacement.
          onClick: () => {
            void (async () => {
              const arm = state.autorun !== 'armed'
              if (exec !== undefined) await exec(`/chapters-prompt autorun ${arm ? 'on' : 'off'}`)
              dispatch({ t: 'autorun', on: arm })
              // #194: in push mode the setAutorun append carries the truth back — a refresh here
              // would be a command run for a fact already in flight.
              if (!pushLiveRef.current) await refresh()
            })()
          },
        }),
        h(Action, {
          label: 'Turn prompt suggestions off for this session', glyph: '✕',
          // #291: off-SESSION — the scope this label has always promised. It used to execute the
          // plane-wide `off` verb (clears the model for EVERY session); one exploratory click here
          // silenced the whole plane while the row said "for this session". Generation stops for
          // this session, the model is kept, and the bar disappears instead of lingering stale.
          onClick: () => { void (async () => { if (exec !== undefined) await exec('/chapters-prompt off-session'); dispatch({ t: 'off' }); if (sessionId !== undefined) { const offEntry = { ev: { t: 'polled', status: 'off' } as CacheEntry['ev'], autorun: null, at: Date.now() }; stateCache.set(sessionId, offEntry); writePersisted(sessionId, offEntry) } })() },
        }),
      ),
    ),
  )
}
