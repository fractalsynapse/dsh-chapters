/**
 * The push transport (#194): the bar's state as a durable plugin record + a projection fold.
 *
 * Probe-verified on host 0.2.1-rc.5 (the removed push-probe record — four real boots):
 *  - `appendPluginRecord` commits `ignorable: true` records; unknown `plugin:` types are skipped by
 *    readers and rendered by nothing, so the steady state writes ZERO history nodes.
 *  - The function MUST come from the host's own module instance: the plugin's own copy at the
 *    IDENTICAL version throws `Receiver must be an instance of class Session` against a host
 *    session, and a bare import from a `link:` install resolves by realpath into the source tree
 *    (on a dev machine: a different host checkout than the running server). Hence the host-anchored
 *    createRequire recipe below, one try behind try/catch, failure = pull fallback for the process.
 *  - The projection is registered ONLY when the writer resolved — registration is the feature
 *    signal the client reads through the standard `useProjection` seat (undefined ⇒ pull schedule).
 */
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { z } from 'zod'

/** The record grammar: lowercase segments, each starting with a letter or digit (host grammar). */
export const PROMPT_RECORD_TYPE = 'plugin:dsh-chapters/prompt'

/** Projection key — shared with the client through ONE module (src/prompt-keys.ts), never retyped. */
export { PROMPT_PROJECTION_KEY } from './prompt-keys.ts'
import { PROMPT_PROJECTION_KEY } from './prompt-keys.ts'

/** The bar's durable facts, versioned. `v` rides along so a future shape never folds into a lie. */
export interface PromptPushPayload {
  v: 1
  status: 'off' | 'idle' | 'running' | 'analyzing' | 'ready' | 'failed'
  text: string
  turnSeq: number | null
  error: string
  intent: 'worker-step' | 'goal-edit'
  goalRevision: number | null
  autorun: 'armed' | 'disarmed'
  at: string
  /** #665: the session goal at push time, folded from the durable events. The bar's chip renders
   * from this so the loop's leash is VISIBLE while it drives (the host GoalBar reads the driver's
   * activation as 'inactive' at exactly that moment — upstream #663). Absent on old records:
   * the fold treats undefined as NO CHANGE, never as 'no goal'. */
  sessionGoal?: { phase: string; revision: number; objective: string; activation?: 'armed' | 'disarmed' } | null
}

export function promptRecordPayload(facts: Omit<PromptPushPayload, 'v'>): PromptPushPayload {
  return { v: 1, ...facts }
}

/**
 * #482 — the dedup predicate: is appending `next` a RESTATEMENT of what the projection
 * already says (`prev`)? Content fields decide; presentation metadata does not.
 *
 * The contract from the issue: an unchanged, unconsumed offer is a SINGLETON in the human
 * timeline. The bar itself is indifferent — the fold is last-wins — but every append is a
 * visible timeline node, and a long-lived session re-visited after each restart used to
 * re-birth an identical `ready` record per process (#218's own comment called this
 * 'harmless' from the fold's view; the maintainer's timeline is the human's view, and it is
 * not harmless there). The birth comment's 'a log write for nothing' IS the bug, seen from
 * the wrong side of the glass.
 *
 * Compared: status, text, intent, autorun, goalRevision, error, sessionGoal (#697) — the fields that change what
 * the offer MEANS. Ignored: turnSeq and at — restating the same suggestion at a newer turn is
 * exactly the pile-up the contract forbids; a genuinely different next step differs by text.
 * Never redundant against: nothing (null prev — the first record always rides) and unknown
 * shapes (defensive; a record we cannot read is not evidence that a record is duplicate).
 */
export function offerRecordIsRedundant(prev: PromptPushPayload | null | undefined, next: PromptPushPayload): boolean {
  if (prev === null || prev === undefined) return false
  if (typeof prev.status !== 'string' || prev.v !== 1) return false
  return prev.status === next.status
    && prev.text === next.text
    && prev.intent === next.intent
    && prev.autorun === next.autorun
    && prev.goalRevision === next.goalRevision
    && prev.error === next.error
    // #697: the goal CELL became content the moment the chip started telling bar truth — a
    // Pause click changes only it. Suppressing that append would keep the bar lying
    // 'goal-driven' after the human stopped the goal: the exact reported defect, from the
    // dedup side. A legacy record (cell undefined) vs a record that carries one is NOT a
    // restatement either — the first cell is new information.
    && sameGoalCell(prev.sessionGoal, next.sessionGoal)
}

/** One goal cell equals another, field by field, `undefined` (channel knows nothing) kept
 *  distinct from `null` (authoritatively no goal) — the #682 three-state rule. */
function sameGoalCell(a: PromptPushPayload['sessionGoal'], b: PromptPushPayload['sessionGoal']): boolean {
  if (a === undefined && b === undefined) return true
  if (a === undefined || b === undefined) return false
  if (a === null || b === null) return a === b
  return a.phase === b.phase && a.activation === b.activation && a.revision === b.revision && a.objective === b.objective
}

/** Projection fold: ours last-wins (each record carries the WHOLE state), anything else is not ours. */
export function foldPromptRecord(state: PromptPushPayload | null, event: { type?: unknown; data?: unknown } | null | undefined): PromptPushPayload | null {
  if (event === null || event === undefined) return state
  if (event.type !== PROMPT_RECORD_TYPE) return state
  const d = event.data as Partial<PromptPushPayload> | undefined
  if (d === undefined || d === null || d.v !== 1 || typeof d.status !== 'string') return state
  return d as PromptPushPayload
}

/**
 * The projection definition, duck-typed schemas included (the probe measured that the host's
 * register accepts `{parse}` shapes; zod is not required and would be a second schema system here).
 * Kept a value builder so the wiring can register it only when the writer resolved.
 */
const promptPayloadSchema = z.object({
  v: z.literal(1),
  status: z.enum(['off', 'idle', 'running', 'analyzing', 'ready', 'failed']), // #620 (and the #609 idle this had silently missed — client wire validation)
  text: z.string(),
  turnSeq: z.number().nullable(),
  error: z.string(),
  intent: z.enum(['worker-step', 'goal-edit']),
  goalRevision: z.number().nullable(),
  autorun: z.enum(['armed', 'disarmed']),
  at: z.string(),
  // #697: THE field the chip needs. A zod object STRIPS unknown keys — the payload type and
  // the writer carried sessionGoal, every record on disk kept it, and the wire schema quietly
  // deleted it before the client fold ever saw it (dev sessions 03ea1a86/2dcf0cc4: records
  // with `active/armed`, projection value with no key, chip frozen silent). Two sources of
  // one shape (#59): the type AND the schema must be edited together. The byte-pin test rows
  // keep that honest.
  sessionGoal: z.object({
    phase: z.string(),
    revision: z.number(),
    objective: z.string(),
    activation: z.enum(['armed', 'disarmed']).optional(),
  }).nullable().optional(),
})

/**
 * #218: REAL zod schemas, like the goal projection — the duck-typed `{parse}` shapes passed the
 * server-side fold (the probe measured `stateOf` working) but the CLIENT delivery validates
 * through `wire.viewSchema`, and an object that is not a real schema can fail that validation
 * silently — killing the one hop this transport exists to provide. Same shape as the goal
 * definition: stateSchema, init, apply, wire, stateVersion.
 */
export function promptProjectionDefinition(): unknown {
  return {
    key: PROMPT_PROJECTION_KEY,
    stateSchema: promptPayloadSchema.nullable(),
    init: (): PromptPushPayload | null => null,
    apply: (state: PromptPushPayload | null, event: unknown) => foldPromptRecord(state, event as { type?: unknown; data?: unknown }),
    wire: { viewSchema: promptPayloadSchema.nullable(), view: (s: PromptPushPayload | null) => s },
    stateVersion: 3, // #697: the value shape gained sessionGoal — bump so folds re-derive
  }
}

export interface PushWriter {
  append(session: unknown, payload: PromptPushPayload): boolean
}

/**
 * The host packages that have published `appendPluginRecord`, newest kernel generation first.
 * - `@deepseek-ai/dsh-session-store`: split kernel (>= 0.2.3-alpha.4, including 0.3.0-rc.4).
 *   `@deepseek-ai/dsh-session` is types-only there and resolves without the export.
 * - `@deepseek-ai/dsh-session`: monolithic kernel (<= 0.2.3-alpha.3, including 0.2.2-rc.5).
 */
export const HOST_RECORD_PACKAGES = ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session'] as const

/**
 * Resolve the host's own `appendPluginRecord`, or nothing. The anchor is the host binary
 * (`process.argv[1]`), NOT this module's resolution scope — the probe measured every alternative
 * failing (own copy: foreign class; bare import: realpath into the source tree). Injectable seams
 * for tests; a production call passes nothing and reads the process.
 */
export async function resolvePushWriter(seams?: {
  anchor?: string
  requireFn?: (anchor: string) => { resolve(spec: string): string }
  /** #643: seam for the realpath step (default `realpathSync`); a throwing impl must leave the raw anchor. */
  realpathFn?: (p: string) => string
  importFn?: (resolved: string) => Promise<Record<string, unknown>>
  log?: (message: string) => void
}): Promise<PushWriter | null> {
  // #643: the anchor is REALPATHED before resolving. A PATH shim
  // (`/usr/local/bin/dsh` -> `../lib/node_modules/@deepseek-ai/dsh/lib/bin.js`, the shape of EVERY
  // `npm install -g`) sits OUTSIDE the package tree, and node's upward walk from the shim's own
  // directory never reaches `/usr/local/lib/node_modules` — so the push transport "could not
  // resolve" `@deepseek-ai/dsh-session` while the module sat in the host's OWN nested closure
  // (measured in the dev container; the maintainer's flat `~/node_modules/.bin/dsh` walk happens
  // to reach the siblings, which is why live worked and the rig never did). Realpath lands the
  // anchor inside the tree; flat installs resolve the same siblings either way. An injected
  // `seams.anchor` (tests) is used verbatim — the seam is the test's own witness.
  const rawAnchor = seams?.anchor ?? process.argv[1] ?? process.execPath
  let anchor = rawAnchor
  if (seams?.anchor === undefined) {
    try { anchor = seams?.realpathFn === undefined ? realpathSync(rawAnchor) : seams.realpathFn(rawAnchor) }
    catch { /* keep the raw path — the walk below fails loudly, as before */ }
  }
  try {
    const req = (seams?.requireFn ?? ((a: string) => createRequire(a) as unknown as { resolve(spec: string): string }))(anchor)
    const importModule = seams?.importFn ?? ((r: string) => import(r) as Promise<Record<string, unknown>>)
    let resolvedAny = false
    let lastError: unknown
    for (const spec of HOST_RECORD_PACKAGES) {
      let resolved: string
      try {
        resolved = req.resolve(spec)
      } catch (error) {
        lastError = error
        continue
      }
      resolvedAny = true
      let mod: Record<string, unknown>
      try {
        mod = await importModule(resolved)
      } catch (error) {
        lastError = error
        seams?.log?.(`prompt push: ${spec} resolved but import failed (${String((error as Error)?.message ?? error).slice(0, 140)}) — continuing to the next host package`)
        continue
      }
      const fn = mod.appendPluginRecord ?? (mod.default as Record<string, unknown> | undefined)?.appendPluginRecord
      if (typeof fn !== 'function') {
        seams?.log?.(`prompt push: ${spec} resolved but appendPluginRecord is absent (${resolved}) — continuing to the next host package`)
        continue
      }
      const append = fn as (session: unknown, type: string, data: unknown) => number
      return {
        append(session, payload) {
          try {
            append(session, PROMPT_RECORD_TYPE, payload)
            return true
          } catch (error) {
            // A failed append is a degraded push, never a crashed bar: the row write already happened,
            // the suggestion stays durable in the plugin store, and the reason is logged (#61).
            seams?.log?.(`prompt push: append failed (${String((error as Error)?.message ?? error).slice(0, 140)}) — the suggestion cannot reach the bar`)
            return false
          }
        }
      }
    }
    if (!resolvedAny) {
      seams?.log?.(`prompt push: unavailable on this host (${String((lastError as Error)?.message ?? lastError).slice(0, 140)}) — prompt bar unavailable (no pull fallback; #658)`)
    } else {
      seams?.log?.(`prompt push: unavailable on this host — appendPluginRecord was not found in ${HOST_RECORD_PACKAGES.join(' or ')} — prompt bar unavailable`)
    }
    return null
  } catch (error) {
    seams?.log?.(`prompt push: unavailable on this host (${String((error as Error)?.message ?? error).slice(0, 140)}) — prompt bar unavailable (no pull fallback; #658)`)
    return null
  }
}

/**
 * Register the prompt projection and return its state reader. Both kernel generations return an
 * awaitable registration handle (0.2.2-rc.5 and 0.3.0-rc.4 measured); awaiting it is required
 * before publishing consumers, and the handle's `stateOf(session)` is the current read path.
 * Older hosts that return no handle keep the deprecated two-argument service read as fallback.
 * Null means no projection seat accepted the registration.
 */
export interface PromptProjectionReader {
  stateOf(session: unknown): unknown
}

export async function registerPromptProjection(projections: {
  register?: (definition: unknown) => unknown
  stateOf?: (session: unknown, key: string) => unknown
} | undefined): Promise<PromptProjectionReader | null> {
  if (projections === undefined || typeof projections.register !== 'function') return null
  const handle = await Promise.resolve(projections.register(promptProjectionDefinition())) as
    { stateOf?: unknown } | null | undefined
  if (handle !== null && handle !== undefined && (typeof handle === 'object' || typeof handle === 'function')
    && typeof (handle as { stateOf?: unknown }).stateOf === 'function') {
    const read = (handle as { stateOf: (session: unknown) => unknown }).stateOf
    return { stateOf: (session) => read.call(handle, session) }
  }
  if (typeof projections.stateOf === 'function') {
    const read = projections.stateOf
    return { stateOf: (session) => read.call(projections, session, PROMPT_PROJECTION_KEY) }
  }
  return null
}
