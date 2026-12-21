/**
 * Door 5 — subagent settlement auto-save (issue #47).
 *
 * The host publishes a `subagent/end` lifecycle event for every settled child
 * run (one-shot AND each residency epoch of a continuable child). This module
 * turns each such settlement of a chapters-preset child into an archive through
 * the SHARED save core (src/save-core.ts) — the same pipeline `/chapters-save`
 * runs, never a second implementation.
 *
 * The seam facts this leans on are MEASURED, not assumed
 * (spikes/subagent-end/FINDINGS.md, host-subagent-seam drift rows):
 *   - `end` fires synchronously from a microtask attached at spawn, strictly
 *     BEFORE the run holder's dispose continuation → a SYNCHRONOUS snapshot
 *     inside the listener sees the live child's complete log and header.
 *   - the child header is durable kernel state (`childSessionMeta`):
 *     `origin: 'subagent'`, `parentSession`, `agentPreset`, `delegationDepth`.
 *     The gate reads the HEADER, never an event scan (a synthetic child can
 *     complete turns without ever carrying `agent-preset/selected` — measured).
 *   - fallback arm: `sessionQuery.listEvents` + `listSessions` headers are
 *     ambient-readable after disposal (not capability-gated) — used only when
 *     the live handle is gone at emit.
 *
 * Containment is the signature-listener discipline: the emitter catches listener
 * throws by contract, but we ALSO never let one lose knowledge silently — every
 * non-archive is either a quiet, expected skip (wrong preset, no completed turn)
 * or a LOUD warn (unreadable, save failed).
 */
import { CHAPTERS_PRESET_ID } from './preset.ts'
import { diagnosticWarn } from './diag.ts'
import { formatWarnings } from './warnings.ts'
import { isActiveChapter } from './registry.ts'
import { nextUnarchivedSeq } from './render.ts'
import { saveSession, type SaveSessionConfig } from './save-core.ts'
import { lineageOf, type SessionEventLike } from './types.ts'
import type { RegistryStore } from './store.ts'

/** What `subagent/end` carries — the published `SubagentRunEndInfo` subset we read. */
export interface SubagentEndInfoLike {
  /** The child agent's id — a durable session id for local (in-process) runs. */
  id?: string
  runId?: string
  provider?: string
  stopReason?: string
}

export interface AutoSaveChildHeader {
  id?: string
  cwd?: string
  parentSession?: string
  origin?: string
  agentPreset?: string
}

export interface AutoSaveChildView {
  events: SessionEventLike[]
  header: AutoSaveChildHeader
}

export interface AutoSaveDeps {
  /** The preset id a child must carry to be archived (CHAPTERS_PRESET_ID in production). */
  presetId: string
  /** Synchronous live read at emit time (host `agents.get(id)`); undefined when gone. */
  liveChild: (sessionId: string) => AutoSaveChildView | undefined
  /** Durable fallback when the live handle is gone; undefined when unreadable. */
  durableChild?: ((sessionId: string) => Promise<AutoSaveChildView | undefined>) | undefined
  /** The archive itself — saveSession in production, injected for containment tests. */
  save: (child: AutoSaveChildView) => Promise<{ archived: number; skipped: string | null; warnings: string[] }>
  warn: (message: string) => void
  /** Observability seam: what each settlement decided. Outcome vocabulary pinned by tests. */
  onSettled?: ((sessionId: string, outcome: string) => void) | undefined
}

const hasCompletedTurn = (events: readonly SessionEventLike[]): boolean =>
  events.some((e) => e.type === 'turn/end')

/**
 * The listener factory. Pure against injected reads — the real pipeline is wired
 * by `wireSubagentAutoSave` below, and both are covered by
 * tests/{unit,integration} rows. The callback itself is SYNCHRONOUS on the
 * snapshot (that is the race-avoidance), chained asynchronously per child.
 */
export function makeSubagentEndListener(deps: AutoSaveDeps): (info: SubagentEndInfoLike) => void {
  // Per-child promise chain: repeated settlements of the SAME child serialize
  // (the watermark makes the second save only see the first's records); distinct
  // children never queue against each other. Same pattern as the signature listener.
  const chains = new Map<string, Promise<void>>()
  return (info) => {
    try {
      const id = info?.id
      if (typeof id !== 'string' || id === '') {
        deps.warn('subagent auto-save: settlement event without a child session id — nothing archived')
        return
      }
      // --- synchronous snapshot NOW: `end` strictly precedes disposal (measured).
      let view: AutoSaveChildView | undefined
      try {
        view = deps.liveChild(id)
      } catch (error) {
        deps.warn(`subagent auto-save: live read failed for ${id}: ${String((error as Error)?.message ?? error)}`)
        view = undefined
      }
      const hadLiveHandle = view !== undefined
      const job = async (): Promise<void> => {
        let arm = 'live'
        if (view === undefined && deps.durableChild !== undefined) {
          try {
            view = await deps.durableChild(id)
            arm = 'durable'
          } catch (error) {
            deps.warn(`subagent auto-save: durable read failed for ${id}: ${String((error as Error)?.message ?? error)}`)
          }
        }
        if (view === undefined) {
          deps.warn(`subagent auto-save: child ${id} unreadable at settlement (live handle ${hadLiveHandle ? 'read failed' : 'gone'}${deps.durableChild === undefined ? ', no durable arm available' : ', durable read empty'}) — its knowledge was NOT archived`)
          deps.onSettled?.(id, 'skipped:unreadable')
          return
        }
        const suffix = arm === 'durable' ? '@durable' : ''
        // Gates, in the order the docs state. Expected skips are quiet: this fires
        // for EVERY subagent in the profile; a warn per non-chapters child would
        // bury the anomalies that need a human.
        if (view.header.origin !== 'subagent') {
          deps.onSettled?.(id, `skipped:origin${suffix}`)
          return
        }
        if (view.header.agentPreset !== deps.presetId) {
          deps.onSettled?.(id, `skipped:preset${suffix}`)
          return
        }
        if (!hasCompletedTurn(view.events)) {
          deps.onSettled?.(id, `skipped:no-completed-turn${suffix}`)
          return
        }
        try {
          const out = await deps.save(view)
          // #58: 'payloadless' is an anomaly, not an expected skip — the child settled with a
          // read that carried no bytes, so its knowledge is NOT archived. Loud, by the same
          // containment rule as 'unreadable'. 'nothing-new'/'no-completed-turn' stay quiet.
          if (out.skipped === 'payloadless') {
            deps.warn(`subagent auto-save: ${id} settled with an archive that rendered nothing — NOT archived (a payload-less read, not a short conversation): ${out.warnings.join('; ')}`)
          }
          deps.onSettled?.(id, out.skipped === null ? `saved${suffix}` : `skipped:${out.skipped}${suffix}`)
        } catch (error) {
          deps.warn(`subagent auto-save: archiving ${id} failed: ${String((error as Error)?.message ?? error)} — its knowledge was NOT archived`)
          deps.onSettled?.(id, `failed${suffix}`)
        }
      }
      const prev = chains.get(id)
      const next = prev === undefined ? job() : prev.then(job)
      chains.set(id, next)
      void next.catch(() => undefined).finally(() => { if (chains.get(id) === next) chains.delete(id) })
    } catch (error) {
      // never-break containment, twice: the emitter catches us, we catch ourselves.
      deps.warn(`subagent auto-save listener threw (contained): ${String((error as Error)?.message ?? error)}`)
    }
  }
}

// ------------------------------------------------------------------ wiring

/** The kernel Session surface the live read needs (structural). */
interface SessionLike {
  snapshotEvents(): readonly unknown[]
  header?: AutoSaveChildHeader
}

/** A minimal slice of the host ctx the wiring reads (structural, cordis-free). */
export interface AutoSaveCtx {
  get?(name: string): unknown
  logger?: { info?(m: string): void; warn?(m: string): void }
}

export interface AutoSaveWiring extends SaveSessionConfig {
  presetId: string
  /** §5 sync scheduler: every archive is a push point. */
  scheduler?: { schedule(cwd: string, reason: string): void } | undefined
}

/**
 * Bind the listener to the host-plane services: `agents` for the live read,
 * `sessionQuery` for the durable fallback, `saveSession` for the archive.
 * Returns the callback to register with `ctx.on('subagent/end', …)`.
 *
 * ENRICHMENT DELIBERATELY ABSENT: settlement never runs the annotator — a
 * ten-child fanout must not fire ten LLM drains; new chapters are pending work
 * for the idle/afterPush ladders exactly like a `/chapters-save` that skipped
 * the manual nudge. A test pins that nothing here calls runNow.
 */
/**
 * The ONE payload-bearing durable read (docs/contract.md § Durable reads, issue #58).
 *
 * Door 5 needs it because a continuable child is disposed before `subagent/end`; the repair door
 * (`/chapters-repair`, #60) needs the same thing because re-deriving a chapter is worthless if the read
 * returns metadata rows. Two copies of "read the log" is how 12 children were archived as empty shells
 * and the seam still looked alive: `listEvents` succeeds, returns 10 correctly-typed
 * `SessionEventRecord`s, and none of them has `data`. So this function is exported and pinned by a
 * source-shape row that fails if a door starts reading the log by hand again.
 */
export async function readDurableSession(
  get: (name: string) => unknown,
  sessionId: string,
  onError?: (message: string) => void,
): Promise<AutoSaveChildView | undefined> {
  const sq = get('sessionQuery') as {
    readSession?(id: string): Promise<{ session?: AutoSaveChildHeader; events?: SessionEventLike[] }>
  } | undefined
  if (sq?.readSession === undefined) return undefined
  // #101, measured live: the kernel can REFUSE a session (`stored session "ch-…" is corrupt: …`) even
  // though the bytes decode fine offline, because it validates against its own format rules. Left
  // uncaught, that one refusal propagated out of a per-session loop and cancelled an audit of 49
  // rows — one poison item stopping the rest, the same rule the finalize queue already obeys. So the
  // read is contained here, in the one helper both planes share, and the caller is handed the reason:
  // skipping must be reported, never silent (#61a).
  let read: { session?: AutoSaveChildHeader; events?: SessionEventLike[] }
  try {
    read = await sq.readSession(sessionId)
  } catch (error) {
    onError?.(String((error as Error)?.message ?? error).slice(0, 200))
    return undefined
  }
  const events = read?.events
  if (!Array.isArray(events) || events.length === 0) return undefined
  // The header rides the same observation as the bytes being archived — origin/agentPreset/cwd are
  // never inferred from a second scan (and never from the events, which is the r28 lesson).
  return { events, header: read.session ?? ({} as AutoSaveChildHeader) }
}

/**
 * The seventh archive moment (#61, Amendment A): **a rooted child that has never archived.**
 *
 * Door 5 is keyed on `origin: 'subagent'`. A `ch-*` continuation child is NOT a subagent — its header
 * says `origin: user` with a `parentSession` — so no moment was watching it at all. The field case was
 * `ch-dc3be3ab`: 2,363 events, 414 tool calls, 2 completed turns, `chapters: []`, `reservations: {}`.
 * Not a failed archive: one never attempted. Its knowledge sits in the log and is invisible to every
 * search on the machine, which is precisely what this plugin exists to prevent.
 *
 * This is the PURE gate — the listener below only does I/O, so the decision is testable (and reviewable)
 * without a host.
 */
export function shouldForceChildArchive(input: {
  header: { origin?: string; agentPreset?: string; parentSession?: string }
  /**
   * Lineage, from ANY of its three real sources — measured 2026-10-22, because the first version of
   * this gate asked the KERNEL HEADER and silently missed the field case: `ch-dc3be3ab` carries
   * `parentSession: NONE, origin: undefined`. Lineage lives in (a) the registry row, which
   * `chapters_continue` writes via `linkChild` at continue-core.ts:520, (b) the header, when the host
   * sets one, and (c) the id itself — `ch-${newId()}` is minted by continue-core.ts:501, so the prefix
   * is OUR OWN durable claim that this session is a continuation child. A row that never archived can
   * still carry the link, and a session with no row at all still carries the prefix.
   */
  lineageParent?: string | null | undefined
  chapterCount: number
  lastArchivedSeq: number
  anchor: number
  completedTurnsAboveWatermark: number
  minTurns: number
  enabled: boolean
}): { fire: boolean; reason: string } {
  if (!input.enabled) return { fire: false, reason: 'childAutoArchive is off in config' }
  if (input.header.agentPreset !== CHAPTERS_PRESET_ID) return { fire: false, reason: 'not a chapters-preset session' } // #353: the durable preset id had a second literal copy outside its single predicate
  // door 5 owns delegation; two doors on one child would double-write the same span
  if (input.header.origin === 'subagent') return { fire: false, reason: 'owned by subagent settlement (door 5)' }
  // Only a ROOTED child: a session with no parent anywhere is the user's own session, whose doors are
  // 1–3 (a human, a button, pressure) and which this plugin must not archive behind their back.
  const parent = input.header.parentSession ?? input.lineageParent ?? ''
  if (parent === undefined || parent === '') {
    return { fire: false, reason: 'no lineage (header, registry row, or ch- id) — a root session, doors 1–3 own it' }
  }
  if (input.anchor <= 0) return { fire: false, reason: 'no completed turn yet' }
  if (input.chapterCount === 0) {
    return { fire: true, reason: 'never archived — the hole #61 measured (2,363 events, chapters: [])' }
  }
  if (input.completedTurnsAboveWatermark < input.minTurns) {
    return { fire: false, reason: `${input.completedTurnsAboveWatermark} unarchived turn(s) < childAutoArchiveMinTurns=${input.minTurns}` }
  }
  return { fire: true, reason: `${input.completedTurnsAboveWatermark} completed turns past the watermark (seq ${input.lastArchivedSeq})` }
}

export interface ChildArchiveCtx {
  logger?: { warn?: (m: string) => void; info?: (m: string) => void }
}

export interface ChildArchiveDeps {
  ctx: ChildArchiveCtx
  /** A getter, not a value: the realm's store opens asynchronously and once (#61). */
  store: () => Promise<RegistryStore>
  wiring: AutoSaveWiring
  /** config `childAutoArchive`, default true — the operator can close this door. */
  enabled: boolean
  /** config `childAutoArchiveMinTurns`, default 4 — the lag that re-arms it after the first save. */
  minTurns: number
  onArchived?: (id: string, records: number) => void
}

/**
 * The listener. Save-only — creates NO session and compacts NO surface, so the "no
 * continuation-creating actions mid-step" rule is not engaged (the same reasoning that let door 5
 * exist). Fires only on `turn/end`, reads the LIVE session's own payload-bearing events, and is
 * watermark-idempotent: a re-run finds `nothing-new` and writes nothing.
 */
export function makeChildArchiveListener(deps: ChildArchiveDeps): (session: unknown, event: unknown) => void {
  const chains = new Map<string, Promise<void>>()
  const section = (id: string, job: () => Promise<void>, boundary: string): void => {
    const prev = chains.get(id) ?? Promise.resolve()
    const run = async (): Promise<void> => {
      try {
        await job()
      } catch (error) {
        diagnosticWarn(deps.ctx.logger as never, 'child-archive',
          `${boundary} section failed for ${id}: ${String((error as Error)?.message ?? error).slice(0, 160)}`)
      }
    }
    const next = prev.then(run, run)
    chains.set(id, next.then(() => undefined, () => undefined))
  }
  return (session, event) => {
    try {
      if ((event as { type?: string } | undefined)?.type !== 'turn/end') return
      const s = session as {
        id?: string
        header?: { origin?: string; agentPreset?: string; parentSession?: string; cwd?: string }
        snapshotEvents?: () => readonly SessionEventLike[]
      } | undefined
      const id = s?.id
      const header = s?.header
      const cwd = header?.cwd
      if (id === undefined || header === undefined || cwd === undefined || typeof s?.snapshotEvents !== 'function') return
      const events = [...(s.snapshotEvents())] as SessionEventLike[]
      const anchor = [...events].reverse().find((e) => e.type === 'turn/end')?.seq ?? -1
      section(id, async () => {
        // resolved ONCE per section: calling the getter twice would reopen the domain store inside a
        // live turn boundary.
        const store = await deps.store()
        const state0 = await store.get(id)
        // #396: the ONE watermark predicate. (This line used to hand-roll the max, seeded -1 —
        // equal in value, second in count, and exactly how #336's two derivations drifted.)
        const lastArchived = nextUnarchivedSeq(state0.chapters) - 1
        const completed = events.filter((e) => e.type === 'turn/end' && e.seq > lastArchived && e.seq <= anchor).length
        const gate = shouldForceChildArchive({
          header,
          lineageParent: (state0 as { parentSession?: string | null }).parentSession ?? (id.startsWith('ch-') ? 'continuation-id' : undefined),
          // #255: removed stubs are not knowledge either — the gate counts what IS knowledge,
          // through the ONE predicate (the watermark line above still reads ALL records by design).
          chapterCount: state0.chapters.filter(isActiveChapter).length,
          lastArchivedSeq: lastArchived,
          anchor,
          completedTurnsAboveWatermark: completed,
          minTurns: deps.minTurns,
          enabled: deps.enabled,
        })
        if (!gate.fire) return
        const out = await saveSession({
          events, sessionId: id, cwd, store, config: deps.wiring,
          subagentOf: lineageOf(header as never),
        })
        if (out.records.length > 0) {
          deps.ctx.logger?.info?.(`dsh-chapters: forced child archive ${id} (${out.records.length} chapter(s), seqs ${out.fromSeq}..${out.anchor}) — ${gate.reason}`)
          // enrichment QUEUED, never run inline: this fires inside a live turn boundary.
          deps.wiring.scheduler?.schedule(cwd, 'archive:save')
          deps.onArchived?.(id, out.records.length)
        } else if (out.skipped !== 'nothing-new') {
          // loud, per #61: a door that decided to archive and then did not must say why.
          diagnosticWarn(deps.ctx.logger as never, 'child-archive', `${id} forced archive produced nothing (${out.skipped ?? 'unknown'}); ${formatWarnings(out.warnings, 3)}`)
        }
      }, `turn/end seq ${String(anchor)}`)
    } catch (error) {
      diagnosticWarn(deps.ctx.logger as never, 'child-archive', `listener failed: ${String((error as Error)?.message ?? error)}`)
    }
  }
}

export function wireSubagentAutoSave(
  ctx: AutoSaveCtx,
  store: RegistryStore,
  wiring: AutoSaveWiring,
): (info: SubagentEndInfoLike) => void {
  const warn = (message: string): void => {
    // #54: the shared seam (logger warn + sink), not a second copy of the same three lines.
    diagnosticWarn(ctx.logger, 'auto-save', message)
  }
  const liveChild = (sessionId: string): AutoSaveChildView | undefined => {
    const agents = ctx.get?.('agents') as { get?(id: string): unknown } | undefined
    const handle = agents?.get?.(sessionId) as { agent?: { session?: SessionLike }; session?: SessionLike } | undefined
    const session = handle?.agent?.session ?? handle?.session
    if (session === undefined || typeof session.snapshotEvents !== 'function') return undefined
    return { events: [...session.snapshotEvents()] as SessionEventLike[], header: (session.header ?? {}) as AutoSaveChildHeader }
  }
  /**
   * The durable arm — and for a **continuable** child the ONLY arm, because the host disposes the
   * handle before it emits `subagent/end` (`host-subagent-seam.test.ts` F4). It must return
   * payload-bearing events, so it reads `sessionQuery.readSession` (cloned header +
   * `snapshotSessionEvent` events, one call) and **not** `listEvents`, whose `SessionEventRecord`
   * rows carry `seq`/`type`/`time`/`surface` and no `data` — the shape that archived 12 children
   * as empty shells (#58; `docs/contract.md` § Durable reads).
   */
  const durableChild = (sessionId: string): Promise<AutoSaveChildView | undefined> =>
    readDurableSession((name) => { try { return ctx.get?.(name) } catch { return undefined } }, sessionId)
  const save = async (child: AutoSaveChildView): Promise<{ archived: number; skipped: string | null; warnings: string[] }> => {
    const cwd = child.header.cwd
    if (cwd === undefined || cwd === '') throw new Error('subagent child session has no workspace cwd — nowhere reachable to write')
    const out = await saveSession({
      events: child.events,
      sessionId: child.header.id ?? '',
      cwd,
      store,
      config: wiring,
      subagentOf: lineageOf(child.header),
    })
    // Lineage: the child stays its OWN root, and that is deliberate (#47 decision, re-checked
    // under #58). Two candidate reasons to `linkChild` it to the parent were tested and both fail:
    // a subagent is never an ANCESTOR of anything the parent walks, so `buildIndex` would still
    // omit it from the parent's TOC; and `rootSession` is the STORE DIRECTORY (`archive.ts:110`,
    // `engine-core.ts:310`), so linking would silently re-home every child chapter into the
    // parent's tree. Cross-session reachability is search's job — `buildLocalCorpus` walks every
    // tree under the store root — and rule ancestry already reads the kernel header's parentSession
    // (`session-rules.ruleAncestorSet`), which the frontmatter records from the same source.
    if (out.skipped === null && out.records.length > 0 && cwd !== '') {
      wiring.scheduler?.schedule(cwd, 'archive:autoSave')
    }
    // #58: `writeArchive` already says "N event(s) rendered no output"; dropping that array was
    // why an entire door of empty archives ran for days with a clean log. Surface every warning.
    for (const w of out.warnings) warn(`subagent auto-save: ${child.header.id ?? '?'}: ${w}`)
    return { archived: out.records.length, skipped: out.skipped, warnings: out.warnings }
  }
  return makeSubagentEndListener({
    presetId: wiring.presetId,
    liveChild,
    durableChild,
    save,
    warn,
    onSettled: (id, outcome) => { ctx.logger?.info?.(`dsh-chapters: subagent ${id} settled → ${outcome}`) },
  })
}
