/**
 * chapters_segment / chapters_continue — tool adapters. Thin by policy: caller
 * resolution, port wiring, refusal mapping. The logic is continue-core.ts and
 * the pure modules; the shapes are the dsh-session-fork idiom (defineTool,
 * jsonOutput, exec.agent, ctx.tools.register), each cited in docs/contract.md.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { capReportLines, renderRefusalGroups, runRepair, restoreRepair } from './repair-run.ts'
import { formatWarnings } from './warnings.ts'
import { ensureDiagnosticsDefault } from './diag.ts'
import { REPAIR_CLASS_ALIASES, resolveRepairClasses } from './repair.ts'
import { readDurableSession } from './auto-save.ts'
import { findDurableLogDir, decodeDurableLog } from './durable-log.ts'
import { runRestoreHandler } from './restore.ts'
import { makeRestoreCommand } from './restore-command.ts'
import { continueFromRestored } from './continue-core.ts'
import * as path from 'node:path'
import { bumpRetrieval } from './retrieval-stats.ts'
import { candidateTotals, defersAtArchive, nextUnarchivedSeq, toolResultCandidates } from './render.ts'
import {detectPlans, type PlanIntent} from './plans.ts'
import { makeHeaderParentReader, queryTopics, renderRulesBlock } from './session-rules.ts'
import { rulesCommand } from './rules-commands.ts'
import { diagnosticWarn } from './diag.ts'
import { attachCreatedChild } from './attach.ts'
import { DEFAULT_CLONE_DIR } from './sync.ts'
import { lineageOf, type ChapterRange, type SessionEventLike, type ToolResultOverride } from './types.ts'
import { composeChapters } from './compose.ts'
import { projectForCwd } from './sync.ts'
import { deriveRanges, refusalResult, runContinue, runFork, type BudgetProbe, type ContinueConfig, type ContinuePorts } from './continue-core.ts'
import { saveSession } from './save-core.ts'
import { searchBoth, searchLocalStore } from './search.ts'
import { listSessionChapters } from './chapter-list.ts'
import { resolveArtifactPath, resolveArtifactWithMirror, buildToc, searchArtifact, readLines } from './artifact-query.ts'
import { makeArchiveFs, type DomainLike, type RegistryStore , resolveStoreRoot } from './store.ts'
import { appendMissingAccess } from './removal.ts'
import type { SessionState } from './registry.ts'

const jsonOutput = <T>(render: (value: T) => string) => ({
  schema: { type: 'json' } as const,
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: render(value as T) }],
})

/** The narrow slices of the host services the adapter uses (structural, cordis-free typing). */
export interface ToolsCtx {
  agents: {
    create(opts: Record<string, unknown>): Promise<{ agent: unknown; dispose?: () => Promise<void> | void }>
  }
  get?(name: string): unknown
  sessionProjections?: { stateOf(session: unknown, key: string): unknown }
  llm?: {
    resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<{ context?: { contextWindow?: number } } | undefined>
  }
  tools: { register(def: unknown): () => void }
  logger?: { info?(m: string): void; warn?(m: string): void }
}

interface CallerAgent {
  session: {
    id: string
    header: { cwd?: string }
    snapshotEvents?(): SessionEventLike[]
    eventAt?(seq: number): SessionEventLike | undefined
  }
  options: { provider?: string; model?: string; reasoningEffort?: string }
}

const CALLER_MISSING = { ok: false as const, reason: 'no calling agent: this tool runs only inside an agent session' }

/**
 * #330 — the shape of a budget receipt the MODEL may see: the size of the NOTICE the
 * plugin measured against its allowance, both properties of an artifact being written.
 * The admission inputs (`windowTokens`, `headerBoundTokens`) measure the live session —
 * a gauge the model cannot read for itself and would only learn to guess with — so they
 * are withheld here deliberately. The refusal REASON carries the same discipline (see
 * continue-core); human door text and the logs may carry the full probe.
 */
const noticeReceipt = (b: { usedTokens: number; allowanceTokens: number }): { usedTokens: number; allowanceTokens: number } =>
  ({ usedTokens: b.usedTokens, allowanceTokens: b.allowanceTokens })

function callerOf(exec: ToolRunContext): CallerAgent | typeof CALLER_MISSING {
  const agent = (exec as unknown as { agent?: CallerAgent }).agent
  return agent ?? CALLER_MISSING
}

export interface ToolsConfig extends ContinueConfig {
  /** #61: how many warning TEXTS a door prints before `…and M more`. */
  warningsDisplayCap?: number
  /** #61: token ceiling on `chapters_segment`'s candidate list (0 = uncapped). */
  segmentCandidateCapTokens?: number
  /** #117: cap on the printed `/chapters-repair` report lines. The finding COUNT always leads; this bounds
   * the detail so one dry-run cannot emit a 311 KB event larger than the archive's oversize ceiling. */
  repairReportMaxLines?: number
  /** Token budget for chapters_search result packing (record §8). */
  searchMaxTokens?: number
  /** The §5 sync scheduler: pull at fork, debounced push after archives. */
  scheduler?: import('./sync.ts').SyncScheduler
  /** P3: identity + budget for per-machine rule rendering. Absent harnessId
   * => the rules section is never composed (off, no magic default). */
  harnessId?: string
  coreRulesBudgetTokens?: number
  /** #50 §7.4: per-tier display caps on rules rendered into a rebuilt head.
   * Absent (a profile predating the keys) ⇒ no cap, i.e. the pre-#50 door
   * behavior — never a number invented here (no hardcoded tunables). */
  projectRulesDisplayCap?: number
  /** #50 §7.4: session-tier display cap. */
  sessionRulesDisplayCap?: number
  /** #50 §7.4: topic-overlap selection on; off ⇒ category→id order. */
  rulesRelevance?: boolean
  /** P3 §8: search bonus for effective-core rules on this machine. */
  rulesCoreBonus?: number
  /** The caller's routed model on every tool use — feeds the enrichment
   * resolver. The host plane has no live agent of its own; without this a
   * fork-only flow (no in-place compaction ever) never captures a route and
   * /chapters-enrich run has nothing to call. */
  noteRoute?: (route: { provider: string, model: string }) => void
  /** P2 enrichment surface for /chapters-save: trigger an immediate drain
   * after archiving so saved chapters are enriched promptly. */
  enrich?: { runNow(cwd?: string): Promise<{ processed: number; remaining: number }> }
}

/** Build the two tool definitions (registration is the caller's lifecycle). */
/** The shape the host's command service takes — two doors share it. */
export interface HostCommand {
  name: string
  description: string
  input: { hint: string }
  handler: (invocation: { agent: unknown; rawInput?: string; signal?: AbortSignal }) => Promise<{ kind: 'success'; text?: string } | { kind: 'error'; text: string }>
}

export function buildChaptersTools(
  ctx: ToolsCtx,
  store: RegistryStore,
  config: ToolsConfig,
): { segment: ReturnType<typeof defineTool>; chaptersContinue: ReturnType<typeof defineTool>; chaptersFork: ReturnType<typeof defineTool>; chaptersList: ReturnType<typeof defineTool>; chaptersSearch: ReturnType<typeof defineTool>; chaptersArtifact: ReturnType<typeof defineTool>; chaptersRulePropose: ReturnType<typeof defineTool>; chaptersRules: ReturnType<typeof defineTool>; forkCommand: HostCommand; continueCommand: HostCommand; saveCommand: HostCommand; repairCommand: HostCommand; restoreCommand: HostCommand } {

  // #52: the delegation edge for rule ancestry, read from whatever this plane can
  // reach (live handles, else the durable session query). undefined ⇒ the walk
  // follows registry edges only, and a block that truncated says so.
  const ruleParentOf = makeHeaderParentReader((name) => { try { return ctx.get?.(name) } catch { return undefined } })

  // #768: read the recorded preset through the owning domain service when the host offers it.
  // The old two-arg sessionProjections.stateOf(session, 'agentPreset') is deprecated upstream on
  // the split kernel; it stays as the fallback for older hosts and for contexts without the service.
  const callerPresetOf = (session: unknown): string | null => {
    let presets: { presetForSession?: (s: unknown) => string | null } | undefined
    try { presets = ctx.get?.('agentPresets') as { presetForSession?: (s: unknown) => string | null } | undefined } catch { presets = undefined }
    if (typeof presets?.presetForSession === 'function') {
      try { return presets.presetForSession(session) ?? null } catch { /* fall through to the legacy reader */ }
    }
    try { return (ctx.sessionProjections?.stateOf(session, 'agentPreset') as string | null | undefined) ?? null } catch { return null }
  }

  const portsFor = async (caller: CallerAgent): Promise<ContinuePorts> => {
    const cwd = caller.session.header.cwd ?? ''
    // #61: a door is touching this project's store, so THIS is where failures get written unless the
    // operator said otherwise. First door wins; `off` in the env still means no file at all.
    if (cwd !== '') ensureDiagnosticsDefault(path.join(cwd, config.artifactStoreRoot, 'diagnostics.log'))
    // every real tool use carries the caller's routed model — record it for
    // the enrichment resolver (the only route source the host plane can have)
    if (caller.options.provider !== undefined && caller.options.model !== undefined) {
      config.noteRoute?.({ provider: caller.options.provider, model: caller.options.model })
    }
    const presetId = callerPresetOf(caller.session)
    return {
      readCallerEvents: async () => [...(caller.session.snapshotEvents?.() ?? [])] as SessionEventLike[],
      getState: (sessionId) => store.get(sessionId),
      // #634: putState is the new-row contract (continue-core links fresh children).
      // If the state carries a rev, the caller read an existing row — enforce the CAS
      // instead of letting a stale whole-row write clobber live state (#59 class).
      putState: (sessionId, state) => store.put(sessionId, state, (state as { rev?: number }).rev),
      // `store.mutate` resolves with the written row; the port contract is fire-and-forget void, so the
      // value is deliberately dropped here rather than leaking a row into a tool result.
      mutateState: async (sessionId, fn) => { await store.mutate(sessionId, fn) },
      // #255: a TOC cite that failed integrity lands in the missing-access log with its referrer —
      // the operator's "should the referrer stay?" ledger. The verdict is minted once by
      // verifyChapter; this is delivery, not a second decision (#61).
      onIntegrity: (referrerSessionId, citedPath, verdict) => appendMissingAccess(
        resolveStoreRoot(cwd, config.artifactStoreRoot),
        [`${new Date().toISOString()} | dead-citation | referrer-session=${referrerSessionId} | cited=${citedPath} | verdict=${verdict}`],
      ),
      fs: () => {
        if (cwd === '') throw new Error('caller session has no workspace cwd — nowhere reachable for the read tool')
        return makeArchiveFs(cwd)
      },
      budgetProbe: async (): Promise<BudgetProbe> => {
        const { provider, model } = caller.options
        let windowTokens: number | null = null
        if (provider !== undefined && model !== undefined && ctx.llm?.resolveModelInfo !== undefined) {
          try {
            const info = await ctx.llm.resolveModelInfo(provider, model, new AbortController().signal)
            windowTokens = info?.context?.contextWindow ?? null
          } catch { windowTokens = null }
        }
        // Header bound: the last real request's billed input (usage) — an
        // UPPER bound on header+surface-at-that-time, so it over-counts the
        // header conservatively; refusals err toward the loud side.
        // #395: the host reports the usage arms DISJOINT — inputTokens is uncached
        // input only, and billed input = input + cacheRead + cacheWrite
        // (@deepseek-ai/dsh-llm TokenUsage contract). Reading two of three
        // under-counts on exactly the turns that extend the prompt cache.
        let headerBoundTokens: number | null = null
        const events = caller.session.snapshotEvents?.() ?? []
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const usage = (events[i]!.data as { usage?: { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } } | undefined)?.usage
          if (usage !== undefined) {
            headerBoundTokens = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
            break
          }
        }
        return { windowTokens, headerBoundTokens }
      },
      newId: () => randomUUID(),
      diagnostic: (where, message, error) => { diagnosticWarn(ctx.logger, where, message, error) },
      createChild: async ({ sessionId, noticeEvent, modeEvents, presetId: mountPreset, title, parentSessionId, goal }) => {
        const callerOptions = caller.options
        // The seed is contiguous from seq 0 and holds only STATE events this plugin authors
        // for the child (plan mode). Invariant 2 holds — nothing from the parent's log is
        // copied; a seeded `plan/mode` is a synthetic fact about the boundary, and the
        // kernel's own setup events still append after it (measured #338: with a seed,
        // plan/mode@0 → end-seed@1 → permission/sandbox/…; without one, end-seed@0).
        // #319 part 2 (invariant-2 amendment 2026-11-05): the SEED carries STATE events only.
        // A seeded user/message at surface[0] is what poisoned every continuation child against
        // the host's own cold-load validator (issue #314: the kernel records its first-request
        // header AFTER our notice, and its reader then refuses the log). The TOC notice is now
        // AUTHORED as the child's first turn — the position every loadable session has always
        // had for its first content: inside an open turn, after the kernel's own header.
        // #338: that move left `plan/mode` as seed[0] while it still carried seq 1, so the
        // kernel refused the child for every continuation from an active-plan session.
        const handle = await ctx.agents.create({
          sessionId,
          seed: [...modeEvents],
          inheritedEventCount: 0,
          // #397: the kernel header names the TRUE birth parent (maintainer amendment to contract
          // § Lineage: setting it for a child we actually birthed is durable lineage, not a fake
          // relationship; the never-fake prohibition stands for writers the seam does not own).
          meta: { cwd, isSeeded: false, parentSession: parentSessionId, ...(mountPreset !== undefined && mountPreset !== null ? { agentPreset: mountPreset } : {}) },
          ...(callerOptions.provider !== undefined ? { agentOptions: callerOptions } : {}),
          setup: async (agentCtx: unknown) => {
            const presets = ctx.get?.('agentPresets') as { mount?: (c: unknown, id: string) => Promise<unknown> } | undefined
            if (presets?.mount === undefined) throw new Error('agentPresets service absent — the child would be tool-less')
            await presets.mount(agentCtx, mountPreset)
          },
        })
        // #54: was an optional chain through a REQUIRED step, inside a catch that only
        // warned the profile logger. On host 0.2.x that turned a reshaped workspace API
        // into a silent no-op — durable child, missing from the sidebar, door reporting
        // success. attachCreatedChild verifies the user-visible fact (is it LISTED) and
        // returns words the door passes through to the user.
        const attach = await attachCreatedChild({
          workspaceRegistry: ctx.get?.('workspaceRegistry'),
          sessionQuery: ctx.get?.('sessionQuery'),
          // the surface the browser reads — a child missing here is invisible and unopenable
          sessionController: ctx.get?.('sessionController'),
          diagnostic: (where, message, error) => { diagnosticWarn(ctx.logger, where, message, error) },
          childId: sessionId,
          cwd,
        })
        // Title while the child is still live: sessionController.rename resolves
        // the agent, routes through the official session-title normalizer, and
        // appends the durable `session/title` event (r6: commands-execute was the
        // wrong registry; the service method is the one that sticks). A refusal
        // here is cosmetic — warn, never roll back a durable continuation.
        try {
          const controller = ctx.get?.('sessionController') as
            { rename?: (r: { sessionId: string; title: string }) => Promise<unknown> } | undefined
          if (controller?.rename !== undefined) await controller.rename({ sessionId, title })
          else ctx.logger?.warn?.('dsh-chapters: sessionController absent — child created without a title')
        } catch (error) {
          ctx.logger?.warn?.(`dsh-chapters: child title refused (${String(error)}); child remains untitled`)
        }
        // #319: author the TOC as the child's first turn — LOUD when the seam is absent. A
        // child that never receives its archive believes it has none; refusing an un-birth-able
        // child beats gifting the user a confidently confused session (#54's silent-fallback
        // lesson, aimed this time at authoring).
        // Dispose FIRST, author SECOND — the r3 law in a new place: while we hold the create
        // handle the child is "already owned by an active write handle", and a followup queued
        // into that grip never starts a turn (measured on the plans rig: a 9-event child with
        // zero user/messages — a silent unbirth, precisely what the loud-absence rule exists
        // to catch). The prompt loop's authoring pattern is get-after-release; birth follows it.
        await (handle as unknown as { dispose?: () => Promise<unknown> }).dispose?.()
        try {
          const nd = noticeEvent.data as { id?: string; source?: unknown; content?: unknown }
          const msg = {
            id: `${sessionId}-toc`,
            role: 'user',
            ...(nd.source !== undefined ? { source: nd.source } : {}),
            ...(nd.content !== undefined ? { content: nd.content } : {}),
          }
          const agents = ctx.agents as unknown as {
            get?: (id: string) => { followup?: (m: Record<string, unknown>) => unknown } | undefined
            resume?: (opts: Record<string, unknown>) => Promise<{ agent?: { followup?: (m: Record<string, unknown>) => unknown }; dispose?: () => Promise<unknown> } | undefined>
          }
          // A warm child answers the registry directly; a cold one needs the SDK's own rail:
          // resume -> author -> HOLD the lease (a disposed holder silently drops the queued
          // followup: measured, the child persisted 10 events and zero user messages), and
          // release only when its first turn/end lands or the safety window expires. The
          // browser can then take the session; a hold-race at worst shows the host's own
          // 'active write handle' once and the next attempt lands.
          const warm = agents.get?.(sessionId)
          const authorOf = (x: { followup?: unknown; agent?: { followup?: unknown } } | undefined | null): ((m: Record<string, unknown>) => unknown) | null => {
            if (x == null) return null
            const direct = typeof x.followup === 'function' ? x.followup as (m: Record<string, unknown>) => unknown : null
            const inner = typeof x.agent?.followup === 'function' ? x.agent.followup as (m: Record<string, unknown>) => unknown : null
            return direct ?? inner
          }
          let receiver: unknown = warm ?? null
          let fn = authorOf(warm)
          let lease: { dispose?: () => Promise<unknown> } | null = null
          if (fn === null) {
            if (typeof agents.resume !== 'function') throw new Error('no live agent and no agents.resume seam — cannot author the birth TOC on this host (#319)')
            lease = (await agents.resume({
              resumeSessionId: sessionId,
              ...(callerOptions.provider !== undefined ? { agentOptions: callerOptions } : {}),
              setup: async (agentCtx: unknown) => {
                const presets = ctx.get?.('agentPresets') as { mount?: (c: unknown, id: string) => Promise<unknown> } | undefined
                if (presets?.mount !== undefined) await presets.mount(agentCtx, mountPreset)
              },
            })) ?? null
            receiver = (lease as { agent?: unknown } | null)?.agent ?? lease
            fn = authorOf(lease as { followup?: unknown; agent?: { followup?: unknown } } | undefined | null)
          }
          if (fn === null) throw new Error(`no followup seam reachable for ${sessionId} (warm=${JSON.stringify(Object.keys((warm ?? {}) as object)).slice(0, 80)}, lease=${lease === null ? 'absent' : JSON.stringify(Object.keys(lease as object)).slice(0, 80)}) — refusing a child that would never see its TOC (#319)`)
          fn.call(receiver as object, msg)
          if (lease !== null) {
            const release = async (): Promise<void> => { try { await (lease as { dispose?: () => Promise<unknown> }).dispose?.() } catch { /* the lease is best-effort after authoring */ } }
            // LIFECYCLE, measured (the enrich leg, twice): the browser ATTACHES to the child
            // while its birth turn runs; disposing our lease at turn/end kills the agent out
            // from under that bound view — the composer never returns (420s/240s stalls).
            // Release-at-birth-starves the queued followup (10-event silent unbirth). There is
            // no safe mid-process release point for a handle the UI may be bound to — which is
            // exactly why the SDK server's sessions map holds its handles for the process
            // lifetime (server.ts getOrCreateSession; no release path at all). We mirror it:
            // the lease lives until the host process does. Cross-RESUME contention (r3) was
            // measured for handles over never-started sessions; a child that has run a turn is
            // the SDK's own case, and the reload leg proves the restart side clean.
            void release  // retained: no release point is safe while a view may be bound
          }
        } catch (error) {
          // The child EXISTS and is durable even if authoring fails — a half-born child still
          // has chapters cited by its own TOC-less state; refuse loudly, name the repair.
          throw new Error(`birth TOC authoring failed for ${sessionId}: ${String((error as Error)?.message ?? error)}`)
        }
        // #349 (maintainer decision 2026-11-19): the carried ACTIVE goal is re-created on the child
        // through the host's goal SERVICE — the direct-human gate lives on the create_goal TOOL, and
        // the decision authorized exactly this service-level step. Scope rules the plane obeys: the
        // core decided (goal is absent for paused/complete/config-off), the service is called AFTER
        // a settled birth, and every failure is a WARNING naming /goal resume — never a rollback,
        // never silence (the #54 law: a detected failure that isn't delivered is the same bug).
        const birthWarnings: string[] = [...(attach.warnings ?? [])]
        if (goal !== undefined) {
          // THE SERVICE RAIL, measured twice: the pinned host's cordis THROWS ('cannot get property
          // "goals" without inject') on a bare `ctx.goals` PROPERTY read — run4's sink proved it, and
          // the throw escaping this block turned an authorized carry into a 'child creation refused'
          // line for an already-born child. The repo's only proven accessor is ctx.get('goals')
          // (index.ts:669, the prompt plane's disarm/read rails) — and NOTHING in this block may
          // escape: the documented promise is warning-never-refusal, so resolution, the agent fetch
          // (get-after-release, the r3 law), and the create call all sit inside one try.
          try {
            const goalsSvc = (typeof ctx.get === 'function' ? ctx.get('goals') : undefined) as
              { create?: (agent: unknown, request: Record<string, unknown>) => unknown } | undefined
            if (goalsSvc?.create === undefined) {
              birthWarnings.push('goal re-arm skipped: no goals service reachable on this plane — the notice still carries the objective; a human can /goal resume in the child')
              diagnosticWarn(ctx.logger, 'door:continue', 'goal re-arm skipped — goals service absent', undefined)
            } else {
              const agent = (ctx.agents as unknown as { get?: (id: string) => unknown }).get?.(sessionId)
              if (agent === undefined) {
                birthWarnings.push('goal re-arm skipped: the fresh child agent is not reachable for the service call yet — a human can /goal resume in the child')
                diagnosticWarn(ctx.logger, 'door:continue', 'goal re-arm skipped — agent not live for the service yet', undefined)
              } else {
                goalsSvc.create(agent, { objective: goal.objective, ...(goal.maxGoalRounds !== undefined ? { maxGoalRounds: goal.maxGoalRounds } : {}) })
              }
            }
          } catch (error) {
            birthWarnings.push(`goal re-arm refused: ${String((error as Error)?.message ?? error)} — the notice carries the objective; a human can /goal resume in the child`)
            diagnosticWarn(ctx.logger, 'door:continue', 'goal re-arm refused by the host service', error)
          }
        }
        return { warnings: birthWarnings }
      },
      now: () => Date.now(),
    }
  }

  // ---------------------------------------------------------------- segment

  const chaptersSegment = defineTool({
    name: 'chapters_segment',
    description:
      'Facts for planning a chapter archive of THIS session: the completed-turn ceiling, which tool '
      + 'results will be cited as file references versus repeated inline, and the chapters already in '
      + 'the registry. Returns ranges for you to propose in chapters_continue — you never write chapter '
      + 'text; the plugin renders it from the log.',
    parameters: {},
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(_args: Record<string, never>, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      const events = caller.session.snapshotEvents?.() ?? []
      const lastTurnEnd = [...events].reverse().find((e) => e.type === 'turn/end')
      if (lastTurnEnd === undefined) return { ok: false, reason: 'no completed turn to archive yet' }
      const ceiling = lastTurnEnd.seq
      const below = events.filter((e) => e.seq <= ceiling)
      const callerState: SessionState = await store.get(caller.session.id)
      // Plans over the WHOLE log, with the ceiling as the archived/live split: a
      // submission below the ceiling can already hold its verdict above it (the
      // review is answered in the turn still open), and an approved plan must not
      // be re-reported as pending because the range filter hid the result
      // (docs/plans-carriage.md § 1).
      const planScan = detectPlans(events, { ceiling })
      const planRow = (p: (typeof planScan.plans)[number]) => ({
        seq: p.seq,
        title: p.title,
        status: p.status,
        resultSeq: p.resultSeq,
        outline: p.outline,
        verdict: p.verdict === null ? null : p.verdict.slice(0, 200),
      })
      return {
        ok: true,
        archiveCeiling: ceiling,
        eventCount: below.length,
        // Plans this session submitted and their verdicts as the log states them.
        // Facts only — the model still chooses ranges, and the plugin renders the
        // text (invariant 4). A plan's artifact path appears in the chapter after
        // chapters_continue writes it, never promised here.
        plans: planScan.plans.filter((p) => p.archived).map(planRow),
        // Above the ceiling: an unfinished turn, so NOTHING can archive it yet and
        // no artifact exists. Say so plainly rather than let the child guess.
        livePlans: planScan.plans.filter((p) => !p.archived).map(planRow),
        modeActive: planScan.modeActive,
        ...(planScan.plans.length === 0
          ? {}
          : { planHint: 'a submitted plan is a topic boundary: the chapter that carries it ENDS there, and its title becomes the chapter title' }),
        // fresh literals, not the ToolResultCandidate interface: anonymous
        // object types carry the implicit index signature JsonValue needs.
        // #61: the candidate list is CAPPED and says so — but #330 took the SIZE
        // NUMBERS out of it: per-result bytes/token estimates read to the model as a
        // fuel gauge, and the cap line's "KB withheld" was the same quantity the
        // caller cannot verify. The list says what is on it and what the archive will
        // reference by default; the plugin does the measuring.
        ...(() => {
          const range = { title: '', summary: '', startSeq: 0, endSeq: ceiling } as const
          const cap = config.segmentCandidateCapTokens ?? 4000
          const kept = cap > 0
            ? toolResultCandidates(below, range, cap)
            : toolResultCandidates(below, range)
          const totals = candidateTotals(below, range)
          const withheld = Math.max(0, totals.count - kept.length)
          const floor = config.toolResultDeferFloorTokens ?? 200
          return {
            // `deferred` is the SAME decision the renderer makes (one predicate,
            // defersAtArchive): this result's full text will be cited as a file path
            // in its chapter rather than repeated. An archive fact, not a session one.
            toolResults: kept.map((c) => ({ seq: c.seq, toolName: c.toolName, excerpt: c.excerpt, deferred: defersAtArchive(c.estimatedTokens, floor) })),
            toolResultsReport: `listing ${kept.length} of ${totals.count} tool results${withheld > 0 ? ` (${String(withheld)} smaller ones omitted by the cap${cap > 0 ? `, segmentCandidateCapTokens=${cap}` : ''})` : ''}`,
          }
        })(),
        existingChapters: callerState.chapters.map((c) => ({
          number: c.number, path: c.path, title: c.title, startSeq: c.startSeq, endSeq: c.endSeq,
        })),
      }
    },
  })

  // ---------------------------------------------------------------- continue

  const chaptersContinue = defineTool({
    name: 'chapters_continue',
    description:
      'Archive this conversation as verbatim Markdown chapters and open a NEW session that starts from their '
      + 'table of contents plus your handoff note. Supply event ranges (startSeq/endSeq) — never chapter text; '
      + 'the plugin renders bodies from the session log. This session is left untouched; the child can reload any '
      + 'chapter with read. Large tool results are cited as file references in the chapter by default; '
      + 'toolResultOverrides names the few you want repeated inline instead (the file is still written).',
    parameters: {
      title: { type: 'string', required: true, description: 'Name for the continued session.' },
      handoffNote: { type: 'string', required: true, description: 'State of play for the child: what was in progress, decisions held, the next step. It reaches the child whole, never clipped.' },
      chapters: {
        type: 'array',
        required: true,
        description: 'Ascending, non-overlapping ranges covering every event to archive (<= the archiveCeiling from chapters_segment).',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true, description: 'Chapter title (topic-named; it becomes the file slug).' },
            summary: { type: 'string', required: true, description: 'One-line TOC summary of what the chapter holds.' },
            startSeq: { type: 'integer', required: true, description: 'First durable event seq, inclusive.' },
            endSeq: { type: 'integer', required: true, description: 'Last durable event seq, inclusive.' },
          },
        },
      },
      toolResultOverrides: {
        type: 'array',
        description: 'Sparse exceptions to the defer-by-default rule: {seq, inline:true} keeps a large result inline in its chapter (the artifact is still written); {seq, inline:false} trims a small one.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            seq: { type: 'integer', required: true, description: 'The tool result event seq (from chapters_segment toolResults).' },
            inline: { type: 'boolean', required: true, description: 'Repeat this one result inline (true) or as a file reference (false), overriding the archive default for it.' },
          },
        },
      },
    },
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(
      args: {
        title: string
        handoffNote: string
        chapters: ChapterRange[]
        toolResultOverrides?: ToolResultOverride[]
      },
      exec: ToolRunContext,
    ) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      try {
        const ports = await portsFor(caller)
        const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
        if (cwd !== '' && config.scheduler !== undefined) {
          await config.scheduler.pullFor(cwd).catch(() => undefined) // §5.1: pull → archive → push
        }
        const line = projectLineFor(caller)
        const rs = await rulesSectionFor(caller, 'continue')
        if (rs.refusal !== undefined) return { ok: false as const, reason: rs.refusal }
        const result = await runContinue(ports, {
          callerSessionId: caller.session.id,
          callerPreset: callerPresetOf(caller.session),
          title: args.title,
          handoffNote: args.handoffNote,
          chapters: args.chapters,
          toolResultOverrides: args.toolResultOverrides ?? [],
          ...(line !== undefined ? { projectLine: line } : {}),
          ...(rs.section !== undefined ? { rulesSection: rs.section } : {}),
        }, { ...config, workspaceCwd: cwd })
        if (result.ok && cwd !== '') config.scheduler?.schedule(cwd, 'archive:continue')
        // conditional spreads: absent optionals must not surface as `undefined`
        // (not a JsonValue); the output schema validates the successful body.
        return {
          ok: true as const,
          ...(result.childSessionId !== undefined ? { childSessionId: result.childSessionId } : {}),
          ...(result.presetUsed !== undefined ? { presetUsed: result.presetUsed } : {}),
          ...(result.chapters !== undefined ? { chapters: result.chapters } : {}),
          ...(result.warnings !== undefined && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
          ...(result.budget !== undefined ? { budget: noticeReceipt(result.budget) } : {}),
        }
      } catch (error) {
        const refusal = refusalResult(error)
        if (refusal !== null) {
          return {
            ok: false as const,
            reason: refusal.reason ?? 'refused',
            ...(refusal.budget !== undefined ? { budget: noticeReceipt(refusal.budget) } : {}),
            ...(refusal.warnings !== undefined && refusal.warnings.length > 0 ? { warnings: refusal.warnings } : {}),
          }
        }
        return { ok: false, reason: `chapters_continue failed: ${(error as Error)?.stack ?? String(error)}`.slice(0, 800) }
      }
    },
  })

  // ---------------------------------------------------------------- fork

  const chaptersFork = defineTool({
    name: 'chapters_fork',
    description:
      'Open a SIBLING session citing the same chapter archive this one already has — nothing new is '
      + 'archived, no files written, no chapter numbers consumed. Use for trying a genuinely different '
      + 'approach while the current session keeps working. Your handoff note says what the sibling should do.',
    parameters: {
      title: { type: 'string', required: true, description: 'Name for the forked session.' },
      handoffNote: { type: 'string', required: true, description: 'What the sibling is for — it starts from the archive TOC plus this note.' },
    },
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(args: { title: string; handoffNote: string }, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      try {
        const ports = await portsFor(caller)
        const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
        if (cwd !== '' && config.scheduler !== undefined) {
          await config.scheduler.pullFor(cwd).catch(() => undefined)
        }
        const line = projectLineFor(caller)
        const rs = await rulesSectionFor(caller, 'branch')
        if (rs.refusal !== undefined) return { ok: false as const, reason: rs.refusal }
        const result = await runFork(ports, {
          callerSessionId: caller.session.id,
          callerPreset: callerPresetOf(caller.session),
          title: args.title,
          handoffNote: args.handoffNote,
          // A branch splits a NEW direction off the history: plans are cited, not
          // re-asserted, and plan mode is not inherited (decision 2026-10-10).
          intent: 'branch',
          ...(line !== undefined ? { projectLine: line } : {}),
          ...(rs.section !== undefined ? { rulesSection: rs.section } : {}),
        }, config)
        if (result.ok && cwd !== '') config.scheduler?.schedule(cwd, 'archive:fork')
        return {
          ok: true as const,
          ...(result.childSessionId !== undefined ? { childSessionId: result.childSessionId } : {}),
          ...(result.presetUsed !== undefined ? { presetUsed: result.presetUsed } : {}),
          ...(result.budget !== undefined ? { budget: noticeReceipt(result.budget) } : {}),
        }
      } catch (error) {
        const refusal = refusalResult(error)
        if (refusal !== null) {
          return { ok: false as const, reason: refusal.reason ?? 'refused', ...(refusal.budget !== undefined ? { budget: noticeReceipt(refusal.budget) } : {}) }
        }
        return { ok: false as const, reason: `chapters_fork failed: ${(error as Error)?.stack ?? String(error)}`.slice(0, 800) }
      }
    },
  })


  // ---------------------------------------------------------------- command

  // The palette/URL path for the fork BUTTON: same ports as the tools, ZERO
  // model involvement — deriveRanges is deterministic, so a click needs no
  // agent turn and no proposed ranges. `/chapters-fork [title]`: everything
  // up to the last completed turn is archived verbatim and a titled child
  // opens whose entire history is the cumulative TOC.
  /**
   * THE DETERMINISTIC DOOR (docs/plans-carriage.md § 15). A child can be created two
   * ways: the model calls `chapters_continue` (which needs it to chain segment→continue
   * and to author ranges — measured non-reliable on a small local model, attempt 5), or a
   * HUMAN pulls this lever and the plugin derives everything itself. `deriveRanges` and
   * `composeChapters` are deterministic, so a command needs no agent turn and no proposed
   * ranges — and crucially it freezes no machine-specific numbers into a tape, which is
   * what made the browser plane unable to cover continuations at all.
   *
   * One builder, two specs: `/chapters-fork` SPLITS the work (`intent: 'branch'` ⇒ the
   * child gets zero plan bytes) and `/chapters-continue` EXTENDS it (`intent: 'continue'`
   * ⇒ `## Active plan` and, while the session is still planning, the seeded `plan/mode`).
   * Archive semantics are identical by user decision: everything since the watermark.
   * Copy-pasting this body would be how the two doors drift apart; they cannot now.
   */
  interface DeterministicDoor {
    name: string
    intent: PlanIntent
    /** Words for the default title, the handoff note and the success text. */
    noun: string
    verb: string
    /** The task the child is handed when no plan carries one. */
    noDirective: string
  }

  const deterministicCommand = (door: DeterministicDoor) => ({
    name: door.name,
    description: door.intent === 'branch'
      ? 'Fork this conversation into a new session: archive everything so far into verbatim chapters and open a child whose history is the table of contents. Optional arguments (#221): a completed-turn message seq to fork FROM, then a title for the branch.'
      : 'Continue this conversation in a new session: archive everything so far into verbatim chapters and open a child that carries the same stream of work — its notice names the operative plan, if one is still standing. Optional arguments (#221): a completed-turn message seq to continue FROM, then a title for the continuation.',
    input: { hint: '[messageSeq] [title]' },
    async handler(invocation: { agent: unknown; rawInput?: string; signal?: AbortSignal }): Promise<{ kind: 'success'; text?: string } | { kind: 'error'; text: string }> {
      const agent = invocation.agent as CallerAgent
      if (agent?.session === undefined) return { kind: 'error' as const, text: `${door.name}: no session context for this invocation` }
      try {
        const ports = await portsFor(agent)
        const cwd0 = (agent.session as { header?: { cwd?: string } }).header?.cwd ?? ''
        if (cwd0 !== '' && config.scheduler !== undefined) {
          await config.scheduler.pullFor(cwd0).catch(() => undefined)
        }
        const events = await ports.readCallerEvents()
        // #221 ANCHORED DOORS: an optional numeric first argument selects the message to continue
        // FROM — the last completed turn at or before it. The maintainer clicked Continue on an
        // earlier assistant message and got end-of-session anyway; the affordance promised
        // "continue from here" and delivered "continue from the end". No argument keeps today's
        // behavior exactly (end of session). Parsing is strict: a non-numeric first token stays the
        // title, so `/chapters-continue my title` is untouched, and only a bare integer anchors.
        // Out-of-range anchors REFUSE with the numbers rather than silently archiving more or less.
        const trimmedRaw = (invocation.rawInput ?? '').trim()
        const anchorMatch = /^(\d+)\s*([\s\S]*)$/.exec(trimmedRaw)
        let requestedAnchor: number | null = null
        let titleRest = trimmedRaw
        if (anchorMatch !== null && anchorMatch[1] !== undefined) {
          requestedAnchor = Number(anchorMatch[1])
          titleRest = (anchorMatch[2] ?? '').trim()
        }
        const turnEnds = [...events].filter((e) => e.type === 'turn/end')
        let anchor: number | undefined
        if (requestedAnchor !== null) {
          const chosen = turnEnds.filter((e) => (e.seq ?? 0) <= requestedAnchor).at(-1)
          if (chosen === undefined) {
            const first = turnEnds[0]?.seq
            return { kind: 'error' as const, text: `${door.name}: seq ${String(requestedAnchor)} has no completed turn beneath it — the earliest turn boundary is ${String(first ?? '-')}; try again without the number to archive everything` }
          }
          anchor = chosen.seq
        } else {
          anchor = turnEnds.at(-1)?.seq
        }
        if (anchor === undefined) return { kind: 'error' as const, text: `${door.name}: nothing to archive yet — the conversation has no completed turn` }
        const parentTitle = [...events].reverse()
          .find((e) => e.type === 'session/title')?.data?.title as string | undefined
        const title = titleRest !== '' ? titleRest : `${parentTitle ?? `Chapters ${door.noun}`} \u2014 ${door.noun}`
        const rsCmd = await rulesSectionFor(agent, door.intent)
        if (rsCmd.refusal !== undefined) return { kind: 'error' as const, text: `${door.name} refused: ${rsCmd.refusal}` }
        const callerArgs = {
          callerSessionId: agent.session.id,
          callerPreset: callerPresetOf(agent.session),
          title,
          // THE intent, and the only place it is chosen for a human-pulled door.
          intent: door.intent,
          toolResultOverrides: [],
          ...(projectLineFor(agent) !== undefined ? { projectLine: projectLineFor(agent) as string } : {}),
          ...(rsCmd.section !== undefined ? { rulesSection: rsCmd.section } : {}),
        }
        // Archive watermark: compaction chapters (and prior forks) already carry
        // [.. lastArchived]. This segments ONLY what is newer — the store stays
        // append-only AND duplicate-free, and the child's TOC inherits every earlier
        // chapter through the ancestry walk. When nothing is newer, this degrades to a
        // pure citation fork: child created, archive cited, nothing written.
        // #396: ONE predicate. The door used to keep the retired two-clause form here
        // (reduce seeded at 0 + `lastArchived > 0 ? +1 : 0`), which disagreed with the
        // floor runContinue validates against whenever a committed chapter covered seq 0.
        const parentState = await ports.getState(agent.session.id)
        const fromSeq = nextUnarchivedSeq(parentState.chapters)
        const lastArchived = fromSeq - 1
        if (fromSeq > 0 && anchor <= lastArchived) {
          const forked = await runFork(ports, { ...callerArgs, handoffNote: `Archived through the Chapters ${door.noun}. Nothing had been said since the last archive, so this ${door.noun} cites the existing chapters unchanged. ${door.noDirective}` }, config)
          if (cwd0 !== '') config.scheduler?.schedule(cwd0, 'archive:fork-cite')
          return { kind: 'success' as const, text: `${door.verb} (nothing new to archive): ${door.noun} \u201C${title}\u201D is session ${forked.childSessionId ?? '(created)'} citing ${parentState.chapters.length} existing chapter(s). Switch from the sidebar.` }
        }
        // Topic-sequential composition (record §4.2): merge adjacent same-task
        // collections from the stored per-turn signatures. No signatures yet (a session
        // that predates the feature) → the legacy size-based segmentation, which is
        // exactly what deriveRanges is.
        const composed = composeChapters(events, fromSeq, anchor, parentState.collections, {
          mergeThreshold: config.mergeThreshold,
          chapterLimit: config.chapterLimit,
        })
        const chapters = composed.chapters.length > 0
          ? composed.chapters
          : deriveRanges(events, anchor, config.chapterTokenTarget, fromSeq).chapters
        const notes = composed.chapters.length > 0
          ? composed.notes
          : ['no stored turn signatures — legacy size-based segmentation']
        const handoffNote = `Archived through the Chapters ${door.noun}. The chapters listed above carry every prior word verbatim — reload any with the read tool on its path. ${door.noDirective}`
          + (notes.length > 0 ? `\n(Segmentation notes: ${notes.join('; ')})` : '')
        const result = await runContinue(ports, { ...callerArgs, handoffNote, chapters }, { ...config, workspaceCwd: cwd0 })
        if (result.ok && cwd0 !== '') config.scheduler?.schedule(cwd0, 'archive:fork')
        const budgetText = result.budget !== undefined ? `; TOC ~${result.budget.usedTokens} tokens, allowance ${result.budget.allowanceTokens}` : ''
        // #61: the archive happened; the caveats were in `result.warnings` and were NEVER printed here.
        const dWarn = formatWarnings(result.warnings ?? [], config.warningsDisplayCap ?? 6)
        return { kind: 'success' as const, text: `${door.verb}: ${chapters.length} new chapter(s) archived (watermark respected: seqs ${fromSeq}..${anchor}), ${door.noun} \u201C${title}\u201D is session ${result.childSessionId ?? '(created)'}${budgetText}. Switch to it from the sidebar — its first message is the table of contents.`
          + (dWarn === '' ? '' : `\n  warnings: ${dWarn}`) }
      } catch (error) {
        const refusal = refusalResult(error)
        if (refusal !== null) {
          const budget = refusal.budget !== undefined ? ` (notice ~${refusal.budget.usedTokens} > allowance ${refusal.budget.allowanceTokens})` : ''
          const rWarn = formatWarnings(refusal.warnings ?? [], config.warningsDisplayCap ?? 6)
          return { kind: 'error' as const, text: `${door.name} refused: ${refusal.reason ?? 'refused'}${budget}${rWarn === '' ? '' : `\n  warnings: ${rWarn}`}` }
        }
        return { kind: 'error' as const, text: `${door.name} failed: ${String((error as Error)?.message ?? error)}`.slice(0, 500) }
      }
    },
  })

  const forkCommand = deterministicCommand({
    name: 'chapters-fork',
    intent: 'branch',
    noun: 'branch',
    verb: 'Forked',
    // A branch SPLITS the work (decision 3): it inherits history, not an order.
    noDirective: 'No task was handed over with this fork: ask the user what this branch should work on.',
  })

  const continueCommand = deterministicCommand({
    name: 'chapters-continue',
    intent: 'continue',
    noun: 'continuation',
    verb: 'Continued',
    // A continuation EXTENDS the same stream. When a plan is operative the notice already
    // carries it as a directive, so this line only speaks for the plan-less case.
    noDirective: 'If the notice above names an active plan, that is your directive — read its full text before implementing and do NOT re-plan from recall. Otherwise ask the user what to carry on with.',
  })

  // ------------------------------------------------- /chapters-save (archive without child)

  /**
   * Archive-only door: the SHARED save core (src/save-core.ts) plus this door's
   * policies — human-readable refusal/success text, enrichment run-now (a human
   * asked, so a human waits for nothing else), sync scheduled. The same core is
   * what door 5 (subagent settlement) runs; a row pins that both doors archive
   * byte-identically (tests/integration/subagent-auto-save.test.ts).
   */
  const saveCommand: HostCommand = {
    name: 'chapters-save',
    description: 'Save completed turns as searchable chapters without creating a new session. Archives verbatim, updates the search index, and triggers enrichment. Idempotent — re-running saves only what has not yet been archived.',
    input: { hint: '(no arguments \u2014 archives the watermark tail; titles derive from the content)' },
    async handler(invocation: { agent: unknown; rawInput?: string; signal?: AbortSignal }): Promise<{ kind: 'success'; text?: string } | { kind: 'error'; text: string }> {
      const agent = invocation.agent as CallerAgent
      if (agent?.session === undefined) return { kind: 'error' as const, text: 'chapters-save: no session context for this invocation' }
      try {
        const ports = await portsFor(agent)
        const cwd0 = (agent.session as { header?: { cwd?: string } }).header?.cwd ?? ''
        const events = await ports.readCallerEvents()
        // Lineage from the durable header (issue #47): a child running under the
        // subagent seam saves through this same door and gets stamped identically.
        const out = await saveSession({
          events,
          sessionId: agent.session.id,
          cwd: cwd0,
          store,
          config: {
            artifactStoreRoot: config.artifactStoreRoot,
            chapterTokenTarget: config.chapterTokenTarget,
            toolResultDeferFloorTokens: config.toolResultDeferFloorTokens,
            mergeThreshold: config.mergeThreshold,
            chapterLimit: config.chapterLimit,
            chapterOversizeFactor: config.chapterOversizeFactor,
            ...(config.planInlineChars !== undefined ? { planInlineChars: config.planInlineChars } : {}),
            ...(config.callArgArtifactTokens !== undefined ? { callArgArtifactTokens: config.callArgArtifactTokens } : {}),
          },
          subagentOf: lineageOf((agent.session as { header?: { parentSession?: string } }).header),
        })
        if (out.skipped === 'no-completed-turn') {
          return { kind: 'error' as const, text: 'chapters-save: nothing to save yet — the conversation has no completed turn' }
        }
        if (out.skipped === 'nothing-new') {
          return { kind: 'success' as const, text: `Nothing to save: all ${out.priorChapters} chapter(s) already archived through seq ${out.lastArchived}. Content is searchable via chapters_search.` }
        }
        // #344: an EXHAUSTIVE refusal arm, not one `if` per known reason. `oversize` and `payloadless`
        // both fell through to the success line below, so the real run on eadc — `skipped='oversize'`,
        // `records=0` — printed "Saved: 0 chapter(s) archived … Enrichment queued." A refusal read as a
        // success, on the door whose whole job is to say what was archived. Handling the reason
        // generically means a NEW skip reason cannot silently inherit the success wording; that is how
        // this happened twice over, and a per-case list is how it happens a third time.
        if (out.skipped !== null && out.records.length === 0) {
          const why: Record<string, string> = {
            oversize: 'a chapter is too large to archive whole even after subdividing at every event boundary',
            payloadless: 'the event read carried shapes but no payloads, so nothing could be archived',
            'no-completed-turn': 'the conversation has no completed turn yet',
          }
          const detail = out.warnings.length > 0
            ? `\n  ${out.warnings.join('\n  ').slice(0, 900)}`
            : ''
          return {
            kind: 'error' as const,
            text: `chapters-save: NOTHING archived — refused (${why[out.skipped] ?? `reason: ${out.skipped}`}) for seqs ${out.fromSeq}..${out.anchor}.`
              + `\n  Ceiling: chapterTokenTarget ${String(config.chapterTokenTarget)} × chapterOversizeFactor ${String(config.chapterOversizeFactor ?? 2)}.`
              + ' Raise either knob, or archive the range with chapters_continue (model-chosen boundaries), which may cut inside a turn.'
              + detail
              + '\n  Nothing was reserved, so no chapter number was spent.',
          }
        }

        // Schedule enrichment asynchronously — do NOT await. Enrichment calls
        // the LLM per chapter and can exceed the command timeout. The idle and
        // afterPush triggers will pick up any remaining work.
        if (config.enrich !== undefined) {
          void config.enrich.runNow(cwd0 || undefined).catch(() => undefined)
        }

        // Schedule sync so saved chapters travel to the pool.
        if (cwd0 !== '') config.scheduler?.schedule(cwd0, 'archive:save')

        // #61: this used to be ` (86 warning(s))` — a COUNT that carried none of the 86 messages, six of
        // which named the hollow chapter and an unarchived 0-4082 hole. A count is not a message.
        const warnText = formatWarnings(out.warnings, config.warningsDisplayCap ?? 6)
        return { kind: 'success' as const, text: `Saved: ${out.records.length} chapter(s) archived (seqs ${out.fromSeq}..${out.anchor}).`
          + (warnText === '' ? '' : `\n  warnings: ${warnText}`)
          + ` Enrichment queued. Content is searchable via chapters_search from any session in this workspace.` }
      } catch (error) {
        return { kind: 'error' as const, text: `chapters-save failed: ${String((error as Error)?.message ?? error)}`.slice(0, 500) }
      }
    },
  }

  // ------------------------------------------------- knowledge project line

  // The notice carries the knowledge-project line (record §8) when a project
  // is linked for this workspace: the deepest project record whose recorded
  // cwd is a prefix of the caller's cwd.
  const projectLineFor = (agent: CallerAgent): string | undefined => {
    try {
      const cwd: string = (agent.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      const best = projectForCwd(store.projects(), cwd)
      if (best === undefined) return undefined
      return `Project: ${best.slug} \u00B7 ${best.projectKey}\nSearch past work with chapters_search (topic or keyword query; paths open with the read tool).`
    } catch {
      return undefined
    }
  }

  /**
   * §7.3/§7.6: the rules block for a head this door is about to build, through
   * the ONE renderer the compaction checkpoint also uses
   * (`session-rules.renderRulesBlock`) — a session must never see two rule sets
   * depending on which path rebuilt its head.
   *
   * `intent` is the whole semantic difference between the two doors, and it was
   * already the axis that decides plan bytes (docs/plans-carriage.md §§ 9–13): a
   * CONTINUATION extends the same stream of work, so it inherits the session
   * tier; a BRANCH splits a new direction, so it gets the project tier and ZERO
   * session bytes — a branch is not an order.
   */
  const rulesSectionFor = async (agent: CallerAgent, intent: 'continue' | 'branch'): Promise<{ section?: string; refusal?: string }> => {
    try {
      if (config.harnessId === undefined || config.coreRulesBudgetTokens === undefined) return {}
      const cwd: string = (agent.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      if (cwd === '') return {}
      const best = projectForCwd(store.projects(), cwd)
      // §7.8: a session with NO project resolves normally renders zero rule bytes —
      // and silence is exactly what this round exists to remove. But adding a
      // "nothing is linked" line to EVERY unlinked workspace's head would spend real
      // bytes on a warning most sessions do not need, so the line appears only when
      // the session tier IS governing the head: then "0 project rules" is a fact the
      // child must not misread as "the team approved nothing".
      if (best === undefined) {
        const orphan = await renderRulesBlock({
          mirrorDir: path.join(cwd, DEFAULT_CLONE_DIR),
          storeDir: resolveStoreRoot(cwd, config.artifactStoreRoot ?? '.dsh-chapters'),
          projectKey: '',
          harnessId: config.harnessId,
          budgetTokens: config.coreRulesBudgetTokens,
          relevance: config.rulesRelevance ?? true,
          includeSession: intent === 'continue',
          store,
          sessionId: agent.session.id,
          ...(ruleParentOf !== undefined ? { parentOf: ruleParentOf } : {}),
        })
        if (orphan.kind === 'collision') return { refusal: orphan.reason }
        if (orphan.kind !== 'ok' || orphan.shown.session === 0) return {}
        return { section: `0 project rules — this checkout resolves no knowledge project (${cwd}); your session rules below are local only. Link one with /chapters-link to inherit the team's.\n\n${orphan.kind === 'ok' ? orphan.text : ''}` }
      }
      const built = await renderRulesBlock({
        mirrorDir: path.join(cwd, DEFAULT_CLONE_DIR),
        storeDir: resolveStoreRoot(cwd, config.artifactStoreRoot ?? '.dsh-chapters'),
        projectKey: best.projectKey,
        harnessId: config.harnessId,
        budgetTokens: config.coreRulesBudgetTokens,
        ...(config.projectRulesDisplayCap !== undefined ? { projectCap: config.projectRulesDisplayCap } : {}),
        ...(config.sessionRulesDisplayCap !== undefined ? { sessionCap: config.sessionRulesDisplayCap } : {}),
        relevance: config.rulesRelevance ?? true,
        includeSession: intent === 'continue',
        store,
        sessionId: agent.session.id,
        ...(ruleParentOf !== undefined ? { parentOf: ruleParentOf } : {}),
      })
      if (built.kind === 'none') return {}
      if (built.kind === 'collision') return { refusal: built.reason }
      if (built.kind === 'binding-refusal') return { refusal: built.reason }
      if (built.kind === 'refusal') {
        const per = built.perRule.map((r) => `${r.id}=${r.tokens}`).join(', ')
        return { refusal: `core rules overflow their budget (${built.total} tokens > cap ${built.cap}; per rule: ${per}). Revoke or shrink with /chapters-rule — the notice never clips.` }
      }
      return { section: built.text }
    } catch {
      return {} // rules are additive; a broken mirror must not break continuation
    }
  }

  // ------------------------------------------------- knowledge search

  const chaptersList = defineTool({
    name: 'chapters_list',
    description:
      'List this session\u2019s archived chapters with their enriched metadata: number, title, summary, topics, '
      + 'seqRange, event/message count, token estimate, sha256, workspace-readable path and generation provenance. '
      + 'Read-only; no pool mirror required. Plan documents are not chapters.',
    parameters: {},
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(_args: Record<string, never>, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      const sessionId = String((caller.session as { id?: string }).id ?? '')
      const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      const storeRoot = resolveStoreRoot(cwd, config.artifactStoreRoot)
      let state: SessionState | undefined
      try { state = await store.get(sessionId) } catch { state = undefined }
      const listed = listSessionChapters(storeRoot, sessionId, {
        pathPrefix: config.artifactStoreRoot,
        ...(state !== undefined ? { state } : {}),
      })
      // Fresh literals (not the helper's interfaces) carry the implicit index
      // signature the host's JsonValue output schema needs.
      return {
        ok: true as const,
        sessionId: listed.sessionId,
        total: listed.total,
        chapters: listed.chapters.map((c) => ({
          number: c.number,
          title: c.title,
          summary: c.summary,
          topics: c.topics,
          ...(c.seqRange !== undefined ? { seqRange: c.seqRange } : {}),
          ...(c.events !== undefined ? { events: c.events } : {}),
          ...(c.messages !== undefined ? { messages: c.messages } : {}),
          ...(c.tokens !== undefined ? { tokens: c.tokens } : {}),
          ...(c.sha256 !== undefined ? { sha256: c.sha256 } : {}),
          path: c.path,
          ...(c.generated !== undefined ? { generated: c.generated } : {}),
        })),
        ...(listed.note !== undefined ? { note: listed.note } : {}),
      }
    },
  })

  // The mirror (clone) holds local + pulled files; the workspace store holds
  // this machine's archive. Search BOTH when a mirror exists so a weak pool hit
  // cannot hide a strong local chapter. One scorer ranks the merged set.
  const chaptersSearch = defineTool({
    name: 'chapters_search',
    description:
      'Search past sessions (indexed by topic/title/summary) across this machine\u2019s store and, when linked, '
      + 'the project pool mirror; both are searched and merged. For the current session\u2019s chapters use '
      + 'chapters_list. Pass a topic or keyword query; raise maxTokens to see more of the ranked list. '
      + 'Results are file paths readable with the read tool.',
    parameters: {
      query: { type: 'string', required: true, description: 'Topic or keyword query.' },
      maxTokens: { type: 'number', description: 'Cap on the returned list length (default 400; raise to page deeper).' },
    },
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(args: { query: string; maxTokens?: number }, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      bumpRetrieval(String((caller.session as { id?: string }).id ?? '?'), 'search') // #531: counted at the door itself
      const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      const cloneDir = path.join(cwd, DEFAULT_CLONE_DIR)
      const budget = args.maxTokens ?? config.searchMaxTokens ?? 400
      // Both doors share one scorer. Local chapters are always searched; the mirror
      // is searched when present and its hits are merged, never substituted for the
      // local archive. Notes still name the door(s), so "this machine only" is never
      // mistaken for "the whole project".
      const doorTail = (): string => {
        let linked = false
        try { linked = projectForCwd(store.projects(), cwd) !== undefined } catch { linked = false }
        return linked
          ? 'linked project has no pool mirror on disk yet — the sync loop pulls it; /chapters-status shows the last sync'
          : 'no pool mirror — link one with /chapters-link to reach other machines\u2019 work'
      }
      const localNote = (n: number): string => `searched this machine's store (${String(n)} indexed document(s); ${doorTail()})`
      const storeRoot = resolveStoreRoot(cwd, config.artifactStoreRoot)
      const localOpts = (): { rulesCoreBonus?: number; pathPrefix?: string } => ({
        ...(config.rulesCoreBonus !== undefined ? { rulesCoreBonus: config.rulesCoreBonus } : {}),
        pathPrefix: config.artifactStoreRoot,
      })
      if (!fs.existsSync(cloneDir)) {
        const local = searchLocalStore(storeRoot, args.query, budget, localOpts())
        return {
          ok: true as const,
          results: local.results.map((r) => ({ score: r.score, date: r.date, kind: r.kind, title: r.title, path: r.path, topics: r.topics })),
          total: local.total,
          shown: local.shown,
          line: local.line,
          budget: local.budget,
          ...(local.results.length > 0
            ? { note: localNote(local.documents) }
            : { note: local.documents === 0
              ? `nothing archived in this workspace yet — nothing to search (0 indexed documents; ${doorTail()})`
              : `no match in this machine's store (${String(local.documents)} indexed document(s) searched; ${doorTail()})` }),
        }
      }
      const both = searchBoth(cloneDir, storeRoot, args.query, budget, {
        ...(config.harnessId !== undefined ? { harnessId: config.harnessId } : {}),
        ...(config.rulesCoreBonus !== undefined ? { rulesCoreBonus: config.rulesCoreBonus } : {}),
        localPathPrefix: config.artifactStoreRoot,
      })
      const trimNote = both.total > both.shown
        ? `showing ${both.shown} of ${both.total} within ${both.budget.requested} tokens — raise maxTokens to see the rest`
        : undefined
      const doorNote = both.sources.poolMatches === 0 && both.sources.localMatches > 0
        ? `no pool match; found ${both.results.length} in this machine's store (${String(both.sources.localDocuments)} indexed document(s))`
        : both.sources.localMatches > 0 && both.sources.poolMatches > 0
          ? `searched this machine's store (${String(both.sources.localDocuments)} indexed document(s)) and the pool mirror; merged ${both.sources.localMatches} local and ${both.sources.poolMatches} pool match(es)`
          : both.sources.localMatches === 0 && both.sources.poolMatches === 0
            ? `nothing matched in the pool mirror or this machine's store (${String(both.sources.localDocuments)} local document(s) searched)`
            : undefined
      const note = [doorNote, trimNote].filter((part): part is string => part !== undefined).join('; ')
      return {
        ok: true as const,
        results: both.results.map((r) => ({ score: r.score, date: r.date, kind: r.kind, title: r.title, path: r.path, topics: r.topics })),
        total: both.total,
        shown: both.shown,
        ...(both.sources.localMatches > 0 ? { line: both.line } : {}),
        budget: both.budget,
        ...(note !== '' ? { note } : {}),
      }
    },
  })


  const chaptersArtifact = defineTool({
    name: 'chapters_artifact',
    description:
      'Query a stored artifact (a large tool result or arrival-stored document the archive keeps as a file) '
      + 'WITHOUT loading it whole: action "toc" = heading map with line numbers (structured/markdown files), '
      + '"search" = query (regex or phrase) → small matched blocks with line numbers, "read" = exact line range. '
      + 'path accepts the artifacts/… path or the bare sha256 from the reference line.',
    parameters: {
      path: { type: 'string', required: true, description: 'Artifact reference from the stub: artifacts/<xx>/<sha>.txt path or the 64-hex sha.' },
      action: { type: 'string', required: true, description: 'One of: toc | search | read.' },
      query: { type: 'string', description: 'Required for search: regex or literal phrase (case-insensitive).' },
      offset: { type: 'number', description: 'read: first line (1-based). Default 1.' },
      limit: { type: 'number', description: 'read: line count (hard cap 400).' },
      maxTokens: { type: 'number', description: 'search: how many matched blocks to return (default 400).' },
    },
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(args: { path: string; action: string; query?: string; offset?: number; limit?: number; maxTokens?: number }, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      bumpRetrieval(String((caller.session as { id?: string }).id ?? '?'), 'artifact') // #531
      const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      const storeDir = resolveStoreRoot(cwd, config.artifactStoreRoot ?? '.dsh-chapters')
      let abs: string | null
      try { abs = resolveArtifactWithMirror(storeDir, args.path, path.join(cwd, DEFAULT_CLONE_DIR)) }
      catch (error) { return { ok: false as const, error: String((error as Error)?.message ?? error) } }
      if (abs === null) return { ok: false as const, error: `no artifact at ${args.path} — searched the store root, every session tree under it (${storeDir}/*/artifacts/) and the knowledge mirror (${path.join(cwd, DEFAULT_CLONE_DIR)}/artifacts/<projectKey>/); the blob was never written here or its pool has not published/pulled it yet (/chapters-status shows the transport state)` }
      const text = fs.readFileSync(abs, 'utf8')
      const action = args.action.toLowerCase()
      if (action === 'toc') {
        const toc = buildToc(text)
        return { ok: true as const, action, path: args.path, bytes: fs.statSync(abs).size, headings: toc.entries.length, ...(toc.truncated ? { truncated: true } : {}), toc: toc.entries.map((e) => `${'  '.repeat(e.depth - 1)}L${e.line} ${'#'.repeat(e.depth)} ${e.title}`) }
      }
      if (action === 'search') {
        if (args.query === undefined || args.query.trim() === '') return { ok: false as const, error: 'search requires a non-empty query' }
        const pack = searchArtifact(text, args.query, { maxTokens: args.maxTokens ?? config.searchMaxTokens ?? 400 })
        return { ok: true as const, action, path: args.path, query: args.query, totalMatches: pack.total, returnedBlocks: pack.blocks.length, truncated: pack.truncated, ...(pack.remaining > 0 ? { remainingMatches: pack.remaining, note: 'narrow the query or raise maxTokens' } : {}), blocks: pack.blocks.map((b) => b.lines.join('\n')) }
      }
      if (action === 'read') {
        const r = readLines(text, args.offset ?? 1, args.limit ?? 200)
        return { ok: true as const, action, path: args.path, start: r.start, end: r.end, of: r.of, ...(r.end - r.start + 1 < (args.limit ?? 200) ? { note: 'file end reached' } : {}), lines: r.lines }
      }
      return { ok: false as const, error: `unknown action ${args.action} (use toc | search | read)` }
    },
  })


  // ---------------------------------------------------------------- P3 proposal tool

  const chaptersRulePropose = defineTool({
    name: 'chapters_rule_propose',
    description:
      'Propose a PROJECT RULE for shared review (record \u00A77): a durable, generalizable instruction '
      + 'learned from this work (conventions, invariants, pitfalls \u2014 not one-off facts). It enters as '
      + 'proposed: it changes NO session anywhere until a human approves it on their own machine.',
    parameters: {
      category: { type: 'string', required: true, description: 'Short slug, e.g. security, testing, style, deploy.' },
      text: { type: 'string', required: true, description: 'The rule, one imperative paragraph. A human reads exactly this.' },
    },
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(args: { category: string; text: string }, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      if (config.harnessId === undefined) return { ok: false, text: 'rules surface not configured (harnessId absent)' }
      try {
        const reply = await rulesCommand({
          cwd: () => cwd,
          storeRoot: config.artifactStoreRoot,
          harnessId: config.harnessId,
          store,
          projectFor: (c) => projectForCwd(store.projects(), c),
          mirrorDir: (c) => path.join(c, DEFAULT_CLONE_DIR),
          syncNow: async (c) => { config.scheduler?.schedule(c, 'archive:rules') },
          now: () => new Date(),
          sourceSession: caller.session.id,
        }, `add ${args.category} ${args.text}`)
        return { ok: reply.kind === 'success', text: reply.text }
      } catch (error) {
        return { ok: false, text: `chapters_rule_propose failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` }
      }
    },
  })

  // ------------------------------------------------- #50 §7.9: the assembly door
  //
  // The ONE rule verb a session is told to reach for. Capture and carriage are
  // invisible to the model (§7.9); this is the exception, because a tool an
  // instruction never names does not exist to a small model — and because the
  // head can only show a capped, relevance-selected subset, so "what actually
  // applies to THIS task" needs a door that answers with the text.

  const chaptersRules = defineTool({
    name: 'chapters_rules',
    description:
      'Assemble the rules that govern a task: the approved project tier plus this session tree\u2019s '
      + 'captured session rules, verbatim. Run it BEFORE starting a task. The answer '
      + 'names what it withheld, so "you are seeing all of them" is a fact rather than a guess.',
    parameters: {
      query: { type: 'string', required: true, description: 'What the session is about to do, in a sentence or two \u2014 it selects relevance.' },
      scope: { type: 'string', description: "'all' (default), 'project' to see only the shared tier a branch would inherit, or 'session' for only this session tree's rules." },
      category: { type: 'string', description: 'Optional exact category slug filter (case-insensitive).' },
      limit: { type: 'number', description: 'Optional positive whole-number per-tier display-cap override for this call; omitted uses the configured caps.' },
      maxTokens: { type: 'number', description: 'Cap on the returned rules text (default: the configured core-rules budget).' },
    },
    output: jsonOutput((value: unknown) => JSON.stringify(value, null, 1)),
    async execute(args: { query: string; scope?: string; category?: string; limit?: number; maxTokens?: number }, exec: ToolRunContext) {
      const caller = callerOf(exec)
      if ('reason' in caller) return { ...CALLER_MISSING }
      bumpRetrieval(String((caller.session as { id?: string }).id ?? '?'), 'rules') // #531
      if (config.harnessId === undefined || config.coreRulesBudgetTokens === undefined) {
        return { ok: false as const, error: 'rules surface not configured (harnessId/budget absent)' }
      }
      const scope = args.scope ?? 'all'
      if (scope !== 'all' && scope !== 'project' && scope !== 'session') {
        return { ok: false as const, error: `chapters_rules: scope must be all, project, or session (got ${String(args.scope)})` }
      }
      if (args.limit !== undefined && (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1)) {
        return { ok: false as const, error: 'chapters_rules: limit must be a positive whole number' }
      }
      const category = typeof args.category === 'string' ? args.category.trim().toLowerCase() : ''
      const projectCap = args.limit ?? config.projectRulesDisplayCap
      const sessionCap = args.limit ?? config.sessionRulesDisplayCap
      const cwd = (caller.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      const best = cwd === '' ? undefined : projectForCwd(store.projects(), cwd)
      try {
        const built = await renderRulesBlock({
          mirrorDir: path.join(cwd, DEFAULT_CLONE_DIR),
          storeDir: resolveStoreRoot(cwd, config.artifactStoreRoot ?? '.dsh-chapters'),
          projectKey: best?.projectKey ?? '',
          harnessId: config.harnessId,
          budgetTokens: args.maxTokens ?? config.coreRulesBudgetTokens,
          ...(projectCap !== undefined ? { projectCap } : {}),
          ...(sessionCap !== undefined ? { sessionCap } : {}),
          relevance: config.rulesRelevance ?? true,
          includeSession: scope !== 'project',
          includeProject: scope !== 'session',
          ...(category !== '' ? { category } : {}),
          // the QUERY selects here (that is the door's whole job), not the session's
          // own recent signatures — which is what a rebuilt head selects on
          topicsOverride: queryTopics(args.query),
          ...(ruleParentOf !== undefined ? { parentOf: ruleParentOf } : {}),
          store,
          sessionId: caller.session.id,
        })
        if (built.kind === 'refusal' || built.kind === 'binding-refusal' || built.kind === 'collision') return { ok: false as const, error: built.reason }
        if (built.kind === 'none') {
          // §7.8: "nothing applies" and "nothing is reachable" are different answers
          const filters = [
            ...(scope !== 'all' ? [`scope=${scope}`] : []),
            ...(category !== '' ? [`category=${category}`] : []),
          ]
          const filterNote = filters.length > 0 ? `no active rules match ${filters.join(' ')}` : ''
          const bindingNote = built.binding !== undefined && built.binding.excludedByFilter > 0
            ? `${String(built.binding.excludedByFilter)} active binding rule(s) excluded by the explicit scope/category filter`
            : ''
          return {
            ok: true as const, shown: { project: 0, session: 0 }, withheld: { project: 0, session: 0 }, text: '',
            note: [
              ...(filterNote !== '' ? [filterNote] : []),
              ...(bindingNote !== '' ? [bindingNote] : []),
              ...(best === undefined ? [`no knowledge project resolves for ${cwd} (/chapters-link)`] : []),
              ...(filterNote === '' && best !== undefined ? ['no active rules: approved project rules need a human approve ON THIS MACHINE (/chapters-rule list --all), and this session tree has captured none'] : []),
            ].join('; '),
          }
        }
        const capDesc = args.limit !== undefined
          ? `requested limit ${args.limit} per tier`
          : `configured display caps ${projectCap ?? 'unlimited'} project / ${sessionCap ?? 'unlimited'} session`
        const note = [
          built.withheld.project + built.withheld.session > 0
            ? `withheld ${built.withheld.project} project / ${built.withheld.session} session rule(s) over the effective cap (${capDesc}) \u2014 /chapters-rule active lists all, pin one to keep it in every head`
            : 'nothing withheld: this is the complete active set',
          ...(best === undefined ? ['no linked project for this cwd \u2014 the project tier is empty by construction (/chapters-link)'] : []),
          ...(category !== '' ? [`category filter: ${category}`] : []),
          ...(built.binding !== undefined && built.binding.excludedByFilter > 0
            ? [`${String(built.binding.excludedByFilter)} active binding rule(s) excluded by the explicit scope/category filter`]
            : []),
        ]
        return { ok: true as const, shown: built.shown, withheld: built.withheld, text: built.text, tokens: built.tokens, note: note.join('; ') }
      } catch (error) {
        return { ok: false as const, error: `chapters_rules failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` }
      }
    },
  })

  /**
   * `/chapters-repair` — the operator door of the repair engine (#60). Read-only unless `apply` is
   * named, and `apply` still cannot delete or rewrite anything: damage is SUPERSEDED under a new
   * number, bad files are COPIED to `.repair-quarantine/`, and every run is journalled so `restore`
   * can walk it backwards (docs/architecture.md § Repair).
   *
   * It repairs the sessions of THIS session's project — found by reading each registry row's durable
   * header through `readDurableSession`, the same payload-bearing seam door 5 uses (#58). Rows whose
   * log cannot be read are reported as unrecoverable rather than quietly skipped, because "nothing to
   * repair" and "cannot repair" are different sentences.
   */
  const repairCommand: HostCommand = {
    name: 'chapters-repair',
    description: 'Audit the archive against the durable log; repair what the registry lost. Read-only by default; never deletes, never rewrites a chapter body.',
    input: { hint: '[audit | dry-run | apply <all|hollow|gaps|citations|bookkeeping|files> | status | journal [id] | restore <journal-id>]' },
    async handler(invocation: { agent: unknown; rawInput?: string }): Promise<{ kind: 'success'; text?: string } | { kind: 'error'; text: string }> {
      const agent = invocation.agent as CallerAgent
      if (agent?.session === undefined) return { kind: 'error' as const, text: 'chapters-repair: no session context for this invocation' }
      const cwd0 = (agent.session as { header?: { cwd?: string } }).header?.cwd ?? ''
      if (cwd0 === '') return { kind: 'error' as const, text: 'chapters-repair: this session has no workspace cwd — no store to inspect' }
      const parts = (invocation.rawInput ?? '').trim().split(/\s+/).filter((x) => x.length > 0)
      const verb = parts[0] ?? 'audit'
      const get = (name: string): unknown => { try { return (ctx as { get?: (n: string) => unknown }).get?.(name) } catch { return undefined } }

      // targets: rows of this project, proven by their OWN durable header (never a path guess)
      const ids: string[] = []
      // #101: a session the kernel will not open is named and skipped, not fatal — and it is stated in
      // the output, because a repair that quietly omits sessions would report a healthy store it never
      // looked at.
      const unreadable: string[] = []
      const noteUnreadable = (id: string) => (m: string): void => { unreadable.push(`${id}: ${m}`) }
      for (const [id] of store.sessions()) {
        const view = await readDurableSession(get, id, noteUnreadable(id))
        if (view?.header.cwd !== undefined && path.resolve(view.header.cwd) === path.resolve(cwd0)) ids.push(id)
      }
      if (ids.length === 0) return { kind: 'error' as const, text: `chapters-repair: no session row under ${cwd0} has a readable durable log — nothing to audit` }
      // roots this registry claims, so sibling session trees are not reported as litter
      const roots = (await Promise.all(ids.map(async (id) => (await store.get(id)).rootSession))) as string[]

      if (verb === 'status' || verb === 'journal') {
        const lines: string[] = []
        for (const id of ids) {
          const st = await store.get(id)
          const dir = path.join(cwd0, config.artifactStoreRoot, st.rootSession, 'repairs')
          if (!fs.existsSync(dir)) continue
          for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
            const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { id: string; completedAt: number | null; findingsBefore: number; findingsAfter: number; entries: unknown[] }
            lines.push(`${j.id}  ${id.slice(0, 14)}…  ${j.completedAt === null ? 'UNFINISHED' : 'done'}  ${j.findingsBefore}→${j.findingsAfter} findings  ${j.entries.length} move(s)`)
          }
        }
        if (verb === 'journal' && parts[1] !== undefined) {
          const hit = lines.find((l) => l.startsWith(parts[1]!))
          return hit !== undefined ? { kind: 'success' as const, text: hit } : { kind: 'error' as const, text: `no journal ${parts[1]} in this project` }
        }
        return { kind: 'success' as const, text: lines.length > 0 ? lines.join('\n') : 'no repair journals yet in this project' }
      }

      if (verb === 'restore') {
        const jid = parts[1]
        if (jid === undefined) return { kind: 'error' as const, text: 'restore needs a journal id (see `/chapters-repair status`)' }
        const results: string[] = []
        const outcomes2: Array<{ undone: number }> = []
        for (const id of ids) {
          const r = await restoreRepair({ store, readLog: async (sid) => (await readDurableSession(get, sid))?.events ?? null, cwd: cwd0, config, log: () => {}, warn: (m) => results.push(`! ${m}`) }, jid, id)
          outcomes2.push(r)
          if (r.undone > 0 || r.problems.length > 0) results.push(`${id.slice(0, 14)}…: ${r.undone} undone${r.problems.length > 0 ? `; ${r.problems.join('; ')}` : ''}`)
        }
        const anyUndone = outcomes2.some((o) => o.undone > 0)
        return {
          kind: anyUndone ? 'success' as const : 'error' as const,
          text: results.length > 0 ? results.join('\n') : `journal ${jid} matched no session row here — files were NOT touched`,
        }
      }

      const dryRun = verb !== 'apply'
      // ONE resolver, shared with the offline script (src/repair.ts). An unknown name is a REFUSAL:
      // the first version fell through to `[which]`, matched nothing, and reported success while doing
      // nothing — the silent no-op is the defect class this issue exists to end (#60).
      const resolved = resolveRepairClasses((parts[1] ?? 'all').split(','))
      if (resolved.unknown.length > 0) {
        return { kind: 'error' as const, text: `chapters-repair: unknown class(es) ${resolved.unknown.join(', ')}\n  known: ${Object.keys(REPAIR_CLASS_ALIASES).join(', ')} — nothing was applied` }
      }
      const classes = resolved.classes
      const outcomes: string[] = []
      let actionable = 0
      for (const id of ids) {
        const view = await readDurableSession(get, id, noteUnreadable(id))
        if (view === undefined) continue
        const out = await runRepair(
          { store, readLog: async (sid) => (await readDurableSession(get, sid))?.events ?? null, cwd: cwd0, config, knownRoots: roots, log: (m) => outcomes.push(`+ ${m}`), warn: (m) => outcomes.push(`! ${m}`) },
          { sessionId: id, classes: dryRun ? 'all' : classes, dryRun },
        )
        actionable += out.findingsBefore.filter((f) => f.remedy !== 'report-only').length
        if (out.findingsBefore.length > 0 || out.applied.length > 0) {
          const by = out.findingsBefore.reduce<Record<string, number>>((m, f) => ({ ...m, [f.class]: (m[f.class] ?? 0) + 1 }), {})
          outcomes.push(`${id.slice(0, 14)}…: ${out.findingsBefore.length} finding(s) ${JSON.stringify(by)}${out.blindSpots.length > 0 ? ` blind to ${out.blindSpots.join(',')}` : ''}`)
          // #101: the same predicate the offline report uses, in one line per class. Un-grouped, this command
          // printed 21 identical `test-litter` refusals for each of 23 sessions and the operator could not see
          // the 372 findings that were actually actionable.
          for (const line of renderRefusalGroups(out.refused)) outcomes.push(`  ${line}`)
          if (!dryRun) outcomes.push(`  → ${out.applied.length} move(s) journalled ${out.journalId}; ${out.findingsAfter.length} finding(s) remain`)
        }
      }
      const head = dryRun
        ? `chapters-repair ${verb === 'audit' ? 'audit' : 'dry-run'} — ${ids.length} session(s): ${actionable} actionable finding(s). NOTHING WRITTEN.`
        : `chapters-repair applied to ${ids.length} session(s) — see the per-session counts below.`
      const tail = dryRun
        ? '\napply: /chapters-repair apply all   (supersede under a new number; copy bad files to .repair-quarantine/; journal everything)'
        : ''
      // The refusal lines lead the report: they are the reason the count below is not the whole story.
      const skipped = unreadable.length > 0
        ? [`${String(new Set(unreadable.map((l) => l.split(':')[0]!)).size)} session(s) could not be read and were NOT repaired:`,
           ...[...new Set(unreadable)].slice(0, 12).map((l) => `  ! ${l}`)]
        : []
      // #117: a dry-run over 23 sessions printed **2,796 findings** as one command result — 311 KB, an event
      // larger than the archive's whole oversize ceiling, which is how this session became un-compactable.
      // The AGENTS rule already said a tool caps and NAMES its output instead of dumping it into a 32K
      // window; the command predates its own discipline. So: the count always leads (it is the headline, not
      // a withheld number), the lines are bounded by `repairReportMaxLines`, and the cap says what to do
      // about the rest — a remedy, never a silent cut.
      const { shown, capLine } = capReportLines([...skipped, ...outcomes], config.repairReportMaxLines ?? 60)
      return { kind: 'success' as const, text: [head, ...shown, ...(capLine === '' ? [] : [capLine]), tail].join('\n') }
    },
  }

  
  const restoreCommand = makeRestoreCommand({ store, config, portsFor, runRepair })

return { segment: chaptersSegment, chaptersContinue, chaptersFork, chaptersList, chaptersSearch, chaptersArtifact, chaptersRulePropose, chaptersRules, forkCommand, continueCommand, saveCommand, repairCommand, restoreCommand }
}

/**
 * The realm-side registrar (#330): the eight `chapters_*` tools and the three
 * continuation door commands mount on the plane that requested them — ONLY the
 * `chapters-tools` row inside the preset composition calls this, from
 * `src/tools-row.ts`. The host plane never calls it: a tool registered on the host
 * plane rides EVERY session's request whatever preset composes (measured in the #319
 * e2e logs as `chapters_*` schemas inside `standard`-preset headers), which is the leak
 * #330 exists to close.
 */
export function registerChaptersTools(
  ctx: ToolsCtx,
  store: RegistryStore,
  config: ToolsConfig,
): () => void {
  const built = buildChaptersTools(ctx, store, config)
  const disposeSegment = ctx.tools.register(built.segment)
  const disposeContinue = ctx.tools.register(built.chaptersContinue)
  const disposeFork = ctx.tools.register(built.chaptersFork)
  const disposeList = ctx.tools.register(built.chaptersList)
  const disposeSearch = ctx.tools.register(built.chaptersSearch)
  const disposeArtifact = ctx.tools.register(built.chaptersArtifact)
  const disposeRulePropose = ctx.tools.register(built.chaptersRulePropose)
  const disposeRules = ctx.tools.register(built.chaptersRules)
  let disposeCommand: (() => void) | null = null
  // #353: `commands` is deliberately NOT in the realm row's `inject`, and cordis `ctx.get(name)` is
  // STRICT — it returns undefined unless the providing fiber is ACTIVE (cordis lib/index.js:763-769).
  // The branch below silently skipped door registration when that happened, while the row went on to
  // log "eight tools + three continuation doors, this realm only". A mount that did not happen must
  // not be reported as one that did (AGENTS: deliver detected failures).
  const commands = ctx.get?.('commands') as { register?: (def: unknown) => (() => void) | unknown } | undefined
  if (commands?.register === undefined) {
    const why = commands === undefined ? 'commands service absent from this context' : 'commands service has no register()'
    diagnosticWarn(ctx.logger, 'realm:tools:doors', `the three continuation door commands are NOT mounted — ${why}. The eight chapters_* tools work; nothing offers /chapters-continue, /chapters-fork or /chapters-save as a command.`)
  }
  if (commands?.register !== undefined) {
    try {
      // Keep EVERY disposer: a loop that overwrote `disposeCommand` would leak the
      // first registration and unregister only whichever door was added last.
      const commandDisposers: Array<() => void> = []
      for (const def of [built.forkCommand, built.continueCommand, built.saveCommand]) {
        const disposer = commands.register(def)
        if (typeof disposer === 'function') commandDisposers.push(disposer as () => void)
      }
      if (commandDisposers.length > 0) disposeCommand = () => { for (const d of commandDisposers) d() }
    } catch (error) {
      ctx.logger?.warn?.(`dsh-chapters: host command registration failed (${String(error)}); tools unaffected`)
    }
  }
  // Pre-existing comma operator here (`disposeArtifact(), disposeRulePropose()`) ran both,
  // so behaviour was right — but it reads as a typo and would silently break if anyone
  // reordered the line. Semicolons, since this is the unload path a test cannot cover.
  return () => { disposeSegment(); disposeContinue(); disposeFork(); disposeList(); disposeSearch();
    disposeArtifact(); disposeRulePropose(); disposeRules(); disposeCommand?.() }
}

/**
 * The host-side registrar (#330): `/chapters-repair` and `/chapters-restore` stay
 * operator-side so a broken chapters archive is fixable FROM ANY SESSION — a poisoned
 * chapters child may not compose its realm at all, and the restore door (#319) is the
 * documented way in. Command text is not a model prompt surface; these registrations
 * are human reach, not agent attention, which is the line #330 draws.
 */
export function registerChaptersRepairRestore(
  ctx: ToolsCtx,
  store: RegistryStore,
  config: ToolsConfig,
): () => void {
  const built = buildChaptersTools(ctx, store, config)
  const disposers: Array<() => void> = []
  const commands = ctx.get?.('commands') as { register?: (def: unknown) => (() => void) | unknown } | undefined
  if (commands?.register === undefined) {
    // #353: same silent-skip on the OPERATOR doors. These are the way into a broken child, so their
    // absence is the one thing the host plane must never claim it registered.
    diagnosticWarn(ctx.logger, 'host:tools:repair-restore', '/chapters-repair and /chapters-restore are NOT mounted — commands service unavailable on the host plane. A child that cannot compose its realm now has no documented way in.')
  }
  if (commands?.register !== undefined) {
    try {
      for (const def of [built.repairCommand, built.restoreCommand]) {
        const disposer = commands.register(def)
        if (typeof disposer === 'function') disposers.push(disposer as () => void)
      }
    } catch (error) {
      ctx.logger?.warn?.(`dsh-chapters: repair/restore command registration failed (${String(error)})`)
    }
  }
  return () => { for (const d of disposers) d() }
}
