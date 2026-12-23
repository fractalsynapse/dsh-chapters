/**
 * dsh-chapters — cordis entry point (host plane). The ONLY host-facing function
 * plugin; engine logic lives in engine.ts (mounted per preset realm), every
 * decision in the pure modules (docs/development.md § L0).
 *
 * Responsibilities:
 *  1. Make the `chapters` preset EXIST in the host's preset roster, and say loudly
 *     when it does not. Hosts before 0.2.0 are NOT supported: a preset is an
 *     `@deepseek-ai/dsh-agent-preset` declaration row, and this plugin registers
 *     that row at activation through the host's own `agentPresets.register()`
 *     (`src/preset.ts`). The old `$DSH_HOME/.agent-presets/` directory copy is
 *     gone — no 0.2.x host reads it, and shipping the row as a patch layer instead
 *     breaks the boot of every pre-0.1.7 host (measured; docs/contract.md).
 *  2. Open the dsh_chapters storage domain, register the OPERATOR command surface, the
 *     prompt bar, and the repair/restore doors (src/tools.ts adapts the pure cores).
 *     The MODEL surface — the seven `chapters_*` tools and the three continuation doors —
 *     mounts in-realm through `src/tools-row.ts` (#330): a host-plane tool registration
 *     rides every session's request whatever preset composes it.
 *  3. Witness/dev diagnostics.
 *
 * Protocol notes (each measured, docs/contract.md):
 *  - function plugin: named exports `name` / `inject` / `Config` / `apply`;
 *    NO default export (mixing forms makes the Loader discard the namespace).
 *  - Config uses schemastery (default import) — plain specs are for tool
 *    parameters, zod for domain records; never mix.
 */
import { writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, isAbsolute } from 'node:path'
import { hostname } from 'node:os'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { appendChapters, reserve } from './registry.ts'
import { acquireChapterStore, makeDomainStore, resolveStoreRoot} from './store.ts'
import type { ChapterRecord } from './archive.ts'
import { registerChaptersRepairRestore, type ToolsConfig } from './tools.ts'
import { CHAPTERS_PRESET_ID, inventoryEntry, unusableRows, type PresetRegistryLike } from './preset.ts'
import { registerHostCommands } from './commands.ts'
import { readDurableSession, wireSubagentAutoSave } from './auto-save.ts'
import { createEnrichWiring } from './enrich-wire.ts'
import {
  ENRICH_MAX_TOKENS_DEFAULT, RULES_MINING_SLICE_CHARS_DEFAULT, RULES_MINING_INPUT_CHARS_DEFAULT,
  RULES_MINING_MAX_TOKENS_DEFAULT, RULES_NEAR_DUPLICATE_THRESHOLD_DEFAULT,
} from './enrich.ts'
import { carryActivePlan, detectPlans } from './plans.ts'
import { buildRulesSection, collectMirrorRules } from './rules.ts'
import { createPromptSurface, promptChaptersForLineage, PROMPT_SETTING_KEY } from './prompt.ts'
import type { ModelsLlm } from './models-command.ts'
import { isSuggestedProducer, makePromptLoop, steeredPromptMessage, suggestPromptMessage } from './prompt-loop.ts'
import { formatRetrievalSummary } from './retrieval-stats.ts'
import { deliveredOffer, makePromptRoundRunner, reconcilePromptRow } from './prompt-runner.ts'
import { makeReloadSelfCheckListener, type ReloadCheckDeps } from './reload-check.ts'
import { registerPromptProjection, resolvePushWriter, promptRecordPayload, offerRecordIsRedundant, type PushWriter, type PromptPushPayload } from './prompt-push.ts'
import { classifyOffer, goalDirectiveOf, noSuggestion, readActiveGoal, type PromptBarAccess } from './prompt-state.ts'
import { rulesCommand, type RulesIo } from './rules-commands.ts'
import { ancestorSessionIds, captureMinedRules, makeHeaderParentReader, ruleAncestorSet } from './session-rules.ts'
import { configureDiagnostics, configureDiagnosticsCap, diagnosticNote, diagnosticStatusLine, diagnosticWarn } from './diag.ts'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { auxPromptMessage } from './aux-message.ts'
import { streamAuxText } from './llm-fold.ts'
import { createSyncScheduler, makeCollectionsReader, projectForCwd, readToken, DEFAULT_CLONE_DIR, type SyncScheduler } from './sync.ts'
import { removedGuard } from './removal.ts'
import { parseKnowledgeRemote, projectKeyForTarget, resolveProject } from './repo.ts'
import { providerKindFor, registerProvider } from './provider.ts'
import { createTreedxProvider } from './treedx/provider.ts'
import { arrivalTallyKey, foreignCompactionKey, type ForeignCompactionFact } from './engine.ts'

/** The cordis surface this entry touches; widened in later stages. */
interface HostCtx {
  logger?: { info?: (message: string) => void; warn?: (message: string) => void }
  get?: (name: string) => unknown
  /** Cordis event subscription — door 5 registers the subagent-end listener here. */
  on?: (name: string, fn: (info: never) => void) => unknown
  effect?: (fn: () => void, label?: string) => void
  agents?: unknown
  tools?: { register(def: unknown): () => void }
  sessionProjections?: {
    stateOf(session: unknown, key: string): unknown
    register?(definition: unknown): unknown
  }
  llm?: {
    resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<{ context?: { contextWindow?: number } } | undefined>
    stream?: (opts: unknown) => AsyncIterable<unknown>
    /** #173 catalog discovery — host-shaped: listProviders is SYNC (the host's own
     * list_subagent_models tool consumes it that way), listModels is the advisory catalog. */
    listProviders?: () => readonly { id: string; name: string }[]
    listModels?: (provider: string) => Promise<readonly { provider: string; id: string; name: string; description?: string }[]>
  }
}

export interface Config {
  /** @deprecated the preset is a declaration row now (`preset-chapters` in
   *  cordis.patch.yml); `disabled: true` on that row is the switch, and the engine
   *  threshold is `thresholdRatio` on its realm row. Accepted so an old profile patch
   *  keeps parsing — nothing reads it. */
  installChaptersPreset: boolean
  /** @deprecated see above; row config, not host config. */
  compactionThresholdRatio: number
  artifactStoreRoot: string
  chapterTokenTarget: number
  toolResultDeferFloorTokens: number
  continuationBudgetRatio: number
  fallbackPreset: string
  mergeThreshold: number
  /**
   * Door 5 (issue #47): archive a chapters-preset subagent's completed turns when
   * its run settles (`subagent/end`). Save-only — no session, no compaction,
   * enrichment queued never run. false = the listener never registers.
   */
  subagentAutoSave: boolean
  chapterLimit: number
  /** Past `chapterTokenTarget × this` a door refuses the archive (#59). ≥1; 2 by default. */
  chapterOversizeFactor: number
  /**
   * #61 loudness. How many warning TEXTS a door prints before switching to `…and M more`. The field
   * failure was delivery, not detection: 86 warnings — naming a hollow chapter and an unarchived
   * 0-4082 hole — reached a human as `(86 warning(s))`.
   */
  warningsDisplayCap: number
  /**
   * #61: token ceiling on the oversized-result candidate list `chapters_segment` returns. Measured at
   * 49,932 chars emitted while ALSO reporting `Omitted 275266 bytes`, ≈81K est tokens into a 32K-class
   * window — the model was asked to judge a list it never received.
   */
  segmentCandidateCapTokens: number
  /**
   * #61: where door/child failures are appended. Empty (the default) resolves to
   * `<store-root>/diagnostics.log`; the literal `off` disables the file sink, and
   * `DSH_CHAPTERS_ENGINE_ERRORS` overrides everything. Before this, unset meant NO TRACE ON DISK.
   */
  diagnosticsLog: string
  diagnosticsMaxBytes: number
  /** Plans (docs/plans-carriage.md § 7): verbatim plan chars shown in a chapter,
   * the tool-call-argument artifact floor (0 = off), and whether the notice
   * carries the `## Plans on this path` block. */
  planInlineChars: number
  callArgArtifactTokens: number
  plansInNotice: boolean
  /** #349: carry the parent session's goal into the child's continuation notice. */
  goalInNotice: boolean
  /** #349: budget in chars for the objective text inside that block. */
  goalNoticeChars: number
  /** #349 (maintainer decision): re-create an ACTIVE carried goal on the child via the goal service (the one authorized exception to the create_goal human gate — docs/architecture.md § The Goal Across a Renewal). */
  goalRearmOnCarry: boolean
  /** Teach the child its lookup verbs (read / chapters_artifact / chapters_search). */
  retrievalHints: boolean
  /** Seed plan mode into continuation children (plans-carriage § 10). */
  planSeedMode: boolean
  /** Carry the operative plan into every in-place checkpoint (§ 9). */
  plansInCheckpoint: boolean
  planCheckpointChars: number
  harnessId: string
  /** §12: the project's knowledge repo URL ('' = rely on /chapters-link). */
  knowledgeRemote: string
  /** §12: wins over the §2.3 derivation. */
  projectKeyOverride: string
  /** §12: coalesce window for post-archive pushes. */
  syncDebounceMs: number
  /** §12: default pack size for chapters_search. */
  searchDefaultMaxTokens: number
  /** P2 §12: enrichment kill switch (auto triggers live on the realm plane;
   * the host plane's queue is manual-only so nothing ever double-runs). */
  enrichmentEnabled: boolean
  /** 'provider/model' or '' = conversation/stored route (record §6). */
  enrichmentModel: string
  enrichmentIdleMs: number
  /** One auxiliary completion budget: annotation+mining and the conflicts report.
   * Must cover reasoning tokens, not just the visible JSON (record §6.1, #50). */
  enrichmentMaxTokens: number
  enrichmentBatchCap: number
  /** P2 §6.3 vocabulary pass (shadow by default). */
  vocabApply: boolean
  vocabCoMin: number
  vocabOverlapMin: number
  /** P3 §7.3: budget for the notice's core-rules section (refuse, never clip). */
  coreRulesBudgetTokens: number
  /** P3 §8: search bonus for effective-core rules (per-machine status). */
  rulesCoreBonus: number
  /** #50 §7.5: deterministic `ADD RULE:` capture into the local session tier. */
  sessionRulesEnabled: boolean
  /** #50 §7.5: the capture marker, matched at line start of human messages. */
  rulesMarkerPrefix: string
  /** #50 §7.4: per-tier count caps on rules rendered into a rebuilt head. */
  projectRulesDisplayCap: number
  /** #50 §7.4: session-tier display cap. */
  sessionRulesDisplayCap: number
  /** #50 §7.4: topic-overlap selection on; off ⇒ deterministic category→id order. */
  rulesRelevance: boolean
  /** #50 §7.5: mine standing orders during enrichment. Default ON — background
   * capture is the whole point; the verbatim-quote gate (not a click) is what
   * keeps a guess from steering a session. */
  rulesEnrichment: boolean
  /** #50 §7.5: per-chapter cap on mined rules. */
  rulesMinedPerChapter: number
  /** #50 §7.5: mined rules govern on arrival (default true); false holds them for review. */
  rulesAutoActivate: boolean
  /** #50 §7.5 / P1 #785: route for the dedicated mining call; '' or 'conversation' ⇒ conversation route. */
  rulesModel: string
  /** P1 #785: dedicated mining input bounds and completion budget (separate from annotation). */
  rulesMiningSliceChars: number
  rulesMiningInputChars: number
  rulesMiningMaxTokens: number
  /** P1 #785: deterministic token-set Jaccard threshold for mined-rule near duplicates. */
  rulesNearDuplicateThreshold: number
  /** #71 site §28: the model that DEFINES the next work. '' ⇒ the feature does
   * not exist; setting one (here or `/chapters-prompt model …`) IS the enable —
   * one knob, no second boolean that could drift against it. */
  promptModel: string
  /** #71: hard total budget on the assembled suggest input. */
  promptContextChars: number
  /** #71: cap on the recommendation itself; over-cap ⇒ retry once ⇒ refuse (never truncate). */
  promptMaxChars: number
  /** #188: share of the prompt model's context window the derived input budget takes. */
  promptContextRatio: number
  /** #229: seconds between ambient state pulls while the bar is idle — the heartbeat that produced a
   * durable command pair per tick (measured: exact 60.0s gaps on the maintainer's live log). Default
   * ZERO: no ambient clock exists; sanctioned moments (mount discovery, turn-end pulse, visibility)
   * remain. A nonzero value re-arms the heartbeat for hosts that want freshness over silence. */
  /** #113: how many turns an armed autorun may start before it stops and says so. Re-arming does NOT
   * refresh it, so arming cannot become an infinite loop; the budget is per process, like the flag. */
  promptMaxRounds: number
  /** #723: minimum seconds between PAIRING generations inside one running goal round
   *  (step-boundary re-derivation). Floor 30; the round's start always claims its own. */
  promptPairingMinIntervalSec: number
  /** #743: is the step-boundary cadence enabled at all? Default FALSE — each goal round is
   *  steered ONCE by the suggestion generated as the round opens (maintainer ruling
   *  2026-12-11, superseding #723's always-on cadence). `/chapters-prompt pairing on|off`
   *  overrides live; the interval knob above only means something while this is on. */
  promptStepPairing: boolean
  /** #497: push the birth 'idle' record at a session's first event? Default false — loads never write. */
  promptPushBirth: boolean
  /** #117: cap on the printed `/chapters-repair` report, so one dry-run cannot emit 300 KB into a 32K window. */
  repairReportMaxLines: number
  /** §15 amendment: transport policy — 'auto' dispatches on the remote
   * scheme (treedx+ → TreeDX, anything else → git); an explicit value must
   * match the scheme or the link refuses (never a silent fallback). */
  knowledgeProvider: 'auto' | 'git' | 'treedx'
  /** TreeDX transport tunables (record §12 register: no hardcoded numbers). */
  treedxFetchTimeoutMs: number
  treedxWorkspaceTtlSeconds: number
  treedxLeaseRetries: number
  treedxLeaseRetryDelayMs: number
  /** Optional CodeGraph integration: auto-detect the CLI on PATH and enrich
   *  signatures, search scoring, and enrichment input with structural code
   *  intelligence. The integration is invisible to the model — it makes
   *  chapters_search return better results, not a competing tool surface.
   *  false = hard off. */
  codegraphEnabled: boolean
  /** Add CodeGraph structural context to enrichment slices. */
  codegraphEnrich: boolean
  /** Per-symbol search score bonus for chapters with matching codegraphSymbols. */
  codegraphSearchBonus: number
}

export const Config = Schema.object({
  // The preset is how the engine reaches real sessions (preset realm mount);
  // turning this off means opting into manual preset authoring instead.
  // Accepted-then-ignored, deliberately: removing a key would make an old profile patch
  // fail to PARSE, and a bundle that will not mount is worse than a key that does nothing.
  installChaptersPreset: Schema.boolean().default(true),
  // The engine row of the registered preset (docs/host-compaction-seam.md). This is the
  // one row config that used to live in a preset YAML a human edited in the home; with
  // the row registered from code it belongs to THIS config, so a profile patch retunes it.
  compactionThresholdRatio: Schema.number().default(0.9),
  artifactStoreRoot: Schema.string().default('.dsh-chapters'),
  // #85: pool-mirror root for rules/knowledge reads that produce model-visible text.
  knowledgeMirrorDir: Schema.string().default('.dsh-knowledge'),
  // Lines of the chapter index a continuation notice lists. 0 = list every chapter (the historical behavior).
  // A small cap keeps the notice's SIZE settled, which is what makes a leg parked on the compaction boundary
  // reproducible as a tape; the omission is stated in the notice itself, never silent (#56).
  noticeIndexCap: Schema.number().step(1).min(0).default(6),
  // #87: the newest human turn carried verbatim into a relief summary, capped.
  openRequestCarryMaxChars: Schema.number().step(1).min(200).default(4000),
  // #78 A: survivability switch, default on (docs/host-compaction-seam.md).
  lastResortArtifact: Schema.boolean().default(true),
  chapterTokenTarget: Schema.number().default(8000),
  toolResultDeferFloorTokens: Schema.number().default(200),
  // Share of the window REMAINING after the header bound — never of the
  // whole window (docs/architecture.md § Budgets).
  continuationBudgetRatio: Schema.number().default(0.25),
  fallbackPreset: Schema.string().default('chapters'),
  // Topic-sequential composition (record §4.2) for the model-free fork path.
  mergeThreshold: Schema.number().default(0.3),
  subagentAutoSave: Schema.boolean().default(true),
  chapterLimit: Schema.number().default(8000),
  chapterOversizeFactor: Schema.number().default(2),
  warningsDisplayCap: Schema.number().default(6),
  segmentCandidateCapTokens: Schema.number().default(4000),
  diagnosticsLog: Schema.string().default(''),
  diagnosticsMaxBytes: Schema.number().step(1).min(0).default(8388608),
  // Plans (docs/plans-carriage.md § 7). A plan's full text is ALWAYS
  // artifact-backed, so planInlineChars is display economy and never a data
  // decision. callArgArtifactTokens defaults to 0 = OFF: turning it on changes
  // chapter bytes for sessions with large tool-call arguments (a `write` call
  // carries a whole file), which means model tapes must be re-recorded — so a
  // deployment opts in deliberately rather than by accident.
  planInlineChars: Schema.number().default(900),
  callArgArtifactTokens: Schema.number().default(0),
  // Renders zero bytes when the path holds no plans, so the default-on cost for
  // sessions that never enter plan mode is exactly nothing.
  plansInNotice: Schema.boolean().default(true),
  goalInNotice: Schema.boolean().default(true),
  goalNoticeChars: Schema.number().step(1).min(120).default(600),
  goalRearmOnCarry: Schema.boolean().default(true),
  retrievalHints: Schema.boolean().default(true),
  // Seeding is measured-safe (kernel accepts the two-event seed and the host's own
  // plan projection folds it to active) and it is what keeps the agent anchored to
  // the task across a continuation — so it ships ON, for continuations only.
  planSeedMode: Schema.boolean().default(true),
  plansInCheckpoint: Schema.boolean().default(true),
  planCheckpointChars: Schema.number().default(1600),
  // Per-machine identity for the knowledge repo (commit author + per-harness
  // token scoping, record §2.1). The hostname is the honest default; override
  // per machine when two sessions on one box must be told apart.
  harnessId: Schema.string().default(hostname()),
  // Knowledge repo (record §12): '' leaves linking to /chapters-link; a URL
  // auto-links every workspace on its first archive event.
  knowledgeRemote: Schema.string().default(''),
  projectKeyOverride: Schema.string().default(''),
  syncDebounceMs: Schema.number().default(30000),
  searchDefaultMaxTokens: Schema.number().default(400),
  enrichmentEnabled: Schema.boolean().default(true),
  enrichmentModel: Schema.string().default(''),
  enrichmentIdleMs: Schema.number().default(60000),
  enrichmentMaxTokens: Schema.number().default(ENRICH_MAX_TOKENS_DEFAULT),
  enrichmentBatchCap: Schema.number().default(5),
  vocabApply: Schema.boolean().default(false),
  vocabCoMin: Schema.number().default(3),
  vocabOverlapMin: Schema.number().default(0.5),
  coreRulesBudgetTokens: Schema.number().default(1200),
  rulesCoreBonus: Schema.number().default(0.15),
  // #50 §7.3–§7.5: the session tier + per-tier display caps. The three the
  // checkpoint also needs are mirrored into the engine row (docs/configuration).
  sessionRulesEnabled: Schema.boolean().default(true),
  rulesMarkerPrefix: Schema.string().default('ADD RULE:'),
  projectRulesDisplayCap: Schema.number().default(12),
  sessionRulesDisplayCap: Schema.number().default(12),
  rulesRelevance: Schema.boolean().default(true),
  rulesEnrichment: Schema.boolean().default(true),
  rulesMinedPerChapter: Schema.number().default(3),
  rulesAutoActivate: Schema.boolean().default(true),
  rulesModel: Schema.string().default(''),
  rulesMiningSliceChars: Schema.number().step(1).min(4000).max(32000).default(RULES_MINING_SLICE_CHARS_DEFAULT),
  rulesMiningInputChars: Schema.number().step(1).min(4000).default(RULES_MINING_INPUT_CHARS_DEFAULT),
  rulesMiningMaxTokens: Schema.number().step(1).min(400).default(RULES_MINING_MAX_TOKENS_DEFAULT),
  rulesNearDuplicateThreshold: Schema.number().min(0).max(1).default(RULES_NEAR_DUPLICATE_THRESHOLD_DEFAULT),
  // #71 prompt recommendations: the model IS the switch (empty ⇒ off); the two
  // caps bound the auxiliary call's input slice and its answer. The completion
  // rides the existing enrichmentMaxTokens budget — one auxiliary budget, now
  // three consumers (annotation, mined rules, recommendations).
  promptModel: Schema.string().default(''),
  // #188: the caps belong to the model. contextChars is now the NO-WINDOW FALLBACK — when the prompt
  // model is set through /chapters-prompt model, the budget derives from its real context window
  // (window × promptContextRatio at 4 chars/token); 32000 keeps a 32K-class model whole when no
  // window resolves. maxChars rises 240 → 4096: a cap that cannot carry a paragraph cannot carry an
  // instruction (the maintainer's number, 2026-10-30).
  promptContextChars: Schema.number().default(32000),
  promptMaxChars: Schema.number().default(4096),
  promptContextRatio: Schema.number().default(0.5),
  // #229: the ambient heartbeat is OFF by default — "never repeated chapters-prompt executions" is
  // the user's absolute rule, and every pull is two visible history nodes on every host so far.
  // #505: the cap is UNLIMITED by default (0) — the maintainer's rule: no round wall nobody can
  // raise at runtime. /chapters-prompt rounds <n|unlimited> overrides live; a positive config
  // value still means an operator asked for one.
  promptMaxRounds: Schema.number().default(0),
  // #723: step-boundary pairing cadence inside a long goal round. Default 120 s; a
  // smaller value is floored to 30 s by the reader so the knob cannot become a hammer.
  promptPairingMinIntervalSec: Schema.number().default(120),
  // #743: the cadence itself is OPT-IN — the default contract is one steer per round.
  promptStepPairing: Schema.boolean().default(false),
  // #497: the birth push (the #218 first-event 'idle' record) is OFF by default, because it
  // runs on every session LOAD in a fresh process and its dedup depends on reading the host
  // projection at boot — a path that fails exactly when generations shift, appending another
  // visible ready-record per visit. The maintainer's rule owns the design now: loads never
  // write. Set true only if the saved pull at first mount is worth the risk of reappearance.
  promptPushBirth: Schema.boolean().default(false),
  /** #117: how many lines a `/chapters-repair` report may print. The finding COUNT always leads; */
  repairReportMaxLines: Schema.number().default(60),
  // enum-style string (same register as `fallbackPreset`): 'auto' | 'git' |
  // 'treedx', validated at use — schemastery has no literal schema.
  knowledgeProvider: Schema.string().default('auto'),
  treedxFetchTimeoutMs: Schema.number().default(15000),
  treedxWorkspaceTtlSeconds: Schema.number().default(900),
  treedxLeaseRetries: Schema.number().default(3),
  treedxLeaseRetryDelayMs: Schema.number().default(1000),
  // CodeGraph integration: auto-detect by default. The CLI is probed lazily
  // at first use; if absent, every integration point is a silent no-op.
  codegraphEnabled: Schema.boolean().default(true),
  codegraphEnrich: Schema.boolean().default(true),
  codegraphSearchBonus: Schema.number().default(0.2),
}) as Schema<Config>

export const name = '@fractalsynapse/dsh-chapters'

export const inject = ['storageDomain', 'tools', 'agents', 'llm', 'sessionProjections']

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = join(HERE, '..')

/** Registrations this module owns for the life of the process. The registry hands back an
 *  unregister disposer, and holding it — never calling it — is the point: a disposer wired
 *  through `ctx.effect` runs when the apply fiber's activation completes, which un-registered
 *  the preset the instant it had been registered (measured: `register()` reported success
 *  while the roster came back without `chapters`). The same apply-fiber trap bit the storage
 *  domain in r35. */
const heldDisposers: Array<() => Promise<void>> = []

/**
 * #360 — the host-plane half of the engine-ownership witness. Prints what the realm engine recorded,
 * or the explicit "never observed" line: absence of a complaint must never read as evidence of health,
 * which is how the original foreign-engine week stayed invisible.
 */
/**
 * #351 — print the arrival floor actually in force, and what it deferred.
 *
 * The audit's point was that relief is invisible AND tunable only by guessing which of two similarly
 * named knobs matters. The realm records its effective value durably (`engine.arrival:<id>`, written
 * because host and realm are separate module instances -- the #360 idiom); this reads it back. With no
 * record yet the line says so plainly rather than staying silent, because silence here is indistinguishable
 * from "the feature is off", which is precisely the state #351 is about.
 */
function arrivalFloorLines(store: { sessions(): IterableIterator<[string, { chapters?: unknown[] }]>; getSetting(k: string): string | undefined }): string[] {
  const rows: string[] = []
  for (const [id] of store.sessions()) {
    const raw = store.getSetting(arrivalTallyKey(id))
    if (raw === undefined) continue
    try {
      const t = JSON.parse(raw) as { floorTokens: number, entered: number, stubbed: number, degraded?: boolean }
      rows.push(`  ${id}: floor ${String(t.floorTokens)} tok, ${String(t.stubbed)} result(s) deferred across ${String(t.entered)} arrival(s)${t.degraded === true ? ' [DEGRADED at least once]' : ''}`)
    } catch {
      rows.push(`  ${id}: arrival tally unreadable -- NOT evidence the floor is off`)
    }
  }
  const head = ['Arrival deferral (toolResultArtifactTokens -- ARRIVAL-time; distinct from toolResultDeferFloorTokens, which is ARCHIVE-time):']
  if (rows.length === 0) {
    return [...head, '  no session has recorded an arrival pass yet -- the floor in force is the realm row default (1,600 tok, derived as 5% of the smallest served window, #351)']
  }
  return [...head, ...rows]
}

function engineProvenanceLines(store: { sessions(): IterableIterator<[string, { chapters?: unknown[] }]>; getSetting(k: string): string | undefined }): string[] {
  const flagged: string[] = []
  let observed = 0
  for (const [id] of store.sessions()) {
    const raw = store.getSetting(foreignCompactionKey(id))
    if (raw === undefined) continue
    let fact: ForeignCompactionFact | undefined
    try { fact = JSON.parse(raw) as ForeignCompactionFact } catch { flagged.push(`  ${id}: unreadable provenance record — NOT evidence of health`); continue }
    if (fact === undefined) continue
    observed += 1
    flagged.push(`  ${id}: ${String(fact.foreign)} compaction(s) by another engine (${fact.providers || 'provider absent'}), ours: ${String(fact.ours)}`)
  }
  if (flagged.length === 0) {
    return observed === 0
      ? ['  compaction engine: no foreign-provider summary seen in any registered session',
        '    (absence is NOT proof — the witness only speaks when a chapters session compacts at all; /chapters-repair reads the logs directly)']
      : ['  compaction engine: ours on every session that recorded one']
  }
  return ['  compaction engine: FOREIGN ENGINE SEEN — this preset\'s sessions were compacted without the chapters archive:', ...flagged]
}

export async function apply(ctx: HostCtx, config: Config): Promise<void> {
  // #61: the diagnostics sink defaults ON. An operator who set `diagnosticsLog` in the profile gets
  // that path; `DSH_CHAPTERS_ENGINE_ERRORS` beats it; the literal `off` is the only silence. With
  // neither set, the FIRST door that touches a project resolves `<store-root>/diagnostics.log`
  // (ensureDiagnosticsDefault in tools/engine), which is why nothing is configured here yet — the
  // three SAIP compaction finalization failures left no trace precisely because the sink had to be
  // turned on before it could help.
  if (config.diagnosticsLog !== '') configureDiagnostics(config.diagnosticsLog)
  configureDiagnosticsCap(config.diagnosticsMaxBytes)

  // § Preset delivery lives in `src/preset.ts` — the `preset-chapters` declaration row in
  // this bundle's patch, NOT here. A row is visible (`dsh --dump-default-config`, the config
  // editor, `list_plugins`), overridable and disable-able from a profile patch, and its
  // registration's lifetime belongs to Cordis rather than to our `apply()` fiber. What stays
  // here is only the VERIFICATION: whether the roster ends up holding the preset at all
  // (below), because declaring it and having it usable are different facts.

  let domain: import('./store.ts').DomainLike | undefined
  try {
    const storageDomain = ctx.get?.('storageDomain') as
      { open: (s: unknown) => Promise<import('./store.ts').DomainLike>; get?: (n: string) => import('./store.ts').DomainLike | undefined } | undefined
    if (storageDomain === undefined) throw new Error('storageDomain absent')
    const handle = await acquireChapterStore(storageDomain)
    domain = handle.domain
    const store = handle.store
    // No close effect here: the facility's own disposer closes domains still
    // open at facility unmount (its documented teardown), and a close effect
    // on the apply fiber fires when THAT fiber is disposed — mid-run, which
    // closed the domain under later commands (r35 caught it). One opener, and
    // the closer is the facility's unmount, not our fiber.
    void handle.owner
    // §15 amendment: the TreeDX transport, configured and registered in THIS
    // module instance (host plane). The realm engine registers its own copy
    // (separate module instances under isolation) — same code, per-plane.
    registerProvider(createTreedxProvider({
      fetchTimeoutMs: config.treedxFetchTimeoutMs,
      workspaceTtlSeconds: config.treedxWorkspaceTtlSeconds,
      leaseRetries: config.treedxLeaseRetries,
      leaseRetryDelayMs: config.treedxLeaseRetryDelayMs,
    }))
    // P2: host-plane enrichment wiring — command surface + status only
    // (trigger forced manual; the realm engine owns auto drains).
    // The routed model of the last real tool-carrying session on this plane:
    // the host has no live agent, so without this a fork-only flow (never any
    // in-place compaction => realm never captures lastRoute) leaves
    // /chapters-enrich run with no route to call. Persisted immediately so
    // the realm's resolver sees it via the shared settings table too.
    let hostRoute: { provider: string, model: string } | null = null
    const enrich = createEnrichWiring({
      store,
      cwd: () => undefined,
      // #557: on this plane a legacy row locates itself through the registry's OWN project
      // records (bounded, sorted for determinism) — the ladder stamps the row from a resolved
      // read, never a guess.
      projectCwds: () => [...(store.projects?.() ?? new Map<string, { cwd?: string }>().entries())]
        .map(([, rec]) => rec?.cwd ?? '')
        .filter((c) => c !== '')
        .sort(),
      // #561: unlinked workspaces have no project record — the row's durable session header does.
      sessionCwdOf: async (sid) => (await readDurableSession((name) => { try { return ctx.get?.(name) } catch { return undefined } }, sid))?.header?.cwd ?? undefined,
      planeId: 'host', // #571 
      config: {
        enabled: config.enrichmentEnabled,
        model: config.enrichmentModel,
        trigger: 'manual',
        idleMs: config.enrichmentIdleMs,
        maxTokens: config.enrichmentMaxTokens,
        batchCap: config.enrichmentBatchCap,
        mineRules: config.rulesEnrichment,
        mineCap: config.rulesMinedPerChapter,
        rulesAutoActivate: config.rulesAutoActivate,
        rulesModel: config.rulesModel,
        rulesMiningSliceChars: config.rulesMiningSliceChars,
        rulesMiningInputChars: config.rulesMiningInputChars,
        rulesMiningMaxTokens: config.rulesMiningMaxTokens,
        rulesNearDuplicateThreshold: config.rulesNearDuplicateThreshold,
      },
      storeRoot: (cwd) => resolveStoreRoot(cwd, config.artifactStoreRoot),
      harnessId: config.harnessId,
      // §7.5 host-plane sink: `/chapters-enrich run` drains here, so a manual run
      // mines exactly like the realm's auto pass. Local files only — nothing is
      // armed on the scheduler, because session rules never travel (§7.5).
      onMinedRules: async ({ cwd, sessionId, chapterNumber, humanText, rules, max, autoActivate, nearDuplicateThreshold }) => {
        const parentOf = makeHeaderParentReader((name) => { try { return ctx.get?.(name) } catch { return undefined } })
        const walk = await ruleAncestorSet({
          seeds: [sessionId],
          registryAncestors: async (id) => await ancestorSessionIds(async (s) => await store.get(s), id),
          ...(parentOf !== undefined ? { parentOf } : {}),
        })
        const project = projectForCwd(store.projects(), cwd)
        const projectRuleBodies = project === undefined
          ? []
          : collectMirrorRules(join(cwd, DEFAULT_CLONE_DIR), project.projectKey, config.harnessId)
            .filter((r) => r.scope === 'project')
            .map((r) => r.body)
        const res = captureMinedRules({
          storeDir: resolveStoreRoot(cwd, config.artifactStoreRoot),
          harnessId: config.harnessId,
          sessionId,
          records: store.rules(),
          humanText,
          rules,
          maxPerChapter: max,
          chapterNumber,
          autoActivate,
          ancestorSessions: walk.ancestors,
          ancestryTruncated: walk.truncated,
          projectRuleBodies,
          nearDuplicateThreshold,
          warn: (message) => { ctx.logger?.warn?.(`dsh-chapters: ${message}`) },
        })
        return { written: res.ids.length, stated: res.stated, inferred: res.inferred, pending: res.pending, ids: res.ids, funnel: res.funnel }
      },
      fetch: async (prompt, route, opts) => {
        if (route === null) throw new Error('no enrichment route resolvable (set /chapters-enrich model … or run a turn first)')
        const llm = ctx.llm
        const auxStream = llm?.stream
        if (auxStream === undefined) throw new Error('llm.stream absent')
        // #583: same fold as the door (was the old two-liner with no failure probe at all).
        return await streamAuxText((req) => auxStream.call(llm, req as never), {
          provider: route.provider, model: route.model,
          messages: [auxPromptMessage(prompt)],
          maxTokens: opts?.maxTokens ?? config.enrichmentMaxTokens,
          purpose: 'compaction',
        })
      },
      conversationRoute: () => hostRoute,
      log: (m) => ctx.logger?.info?.(`dsh-chapters: ${m}`),
      warn: (m) => ctx.logger?.warn?.(`dsh-chapters: ${m}`),
    })
    // #71: prompt recommendations, host plane only (the web composer pulls;
    // headless sessions have no ghost and never pay the call). The route for a
    // bare model name rides the same last-seen route enrichment uses, with the
    // persisted route as fallback — a fork-only flow that never compacted in
    // place still has a provider to route through after one tool call.
    
    const prompt = createPromptSurface({
      getSetting: (k) => store.getSetting(k),
      putSetting: (k, v) => store.putSetting(k, v),
      deleteSetting: (k) => store.deleteSetting(k),
      // #188: the ANCESTOR PATH's chapters with plots, not the live row alone — a continuation
      // mid-goal inherits its lineage's trajectory. Bodies are read from the archive itself
      // (deterministic, zero model tokens); an unreadable body degrades to no plots, never to an
      // assembly failure.
      chaptersOf: async (session) => {
        const rows: { chapters: ChapterRecord[] }[] = []
        const seen = new Set<string>()
        let cur: string | null = session.id
        while (cur !== null && !seen.has(cur)) {
          seen.add(cur)
          const row = await store.get(cur)
          if (row === undefined) break
          rows.unshift(row)
          cur = row.parentSession
        }
        const cwd = session.cwd ?? ''
        return promptChaptersForLineage({
          rows,
          readBody: (rel) => {
            try { return readFileSync(isAbsolute(rel) ? rel : join(cwd, rel), 'utf8') } catch { return null }
          },
        })
      },
      // #188: the caps derive from the selected model's REAL window; null falls back to config loudly.
      resolveWindow: async (route) => {
        const info = await ctx.llm?.resolveModelInfo(route.provider, route.model).catch(() => undefined)
        return info?.context?.contextWindow ?? null
      },
      // #188: the standing orders a rebuilt head would render — the SAME builder and budget, so the
      // director and the worker can never operate under different rule sets. A degraded rules read
      // degrades the suggestion (empty section); it never fails the assembly.
      rulesOf: async (session) => {
        try {
          const cwd = session.cwd ?? ''
          if (cwd === '') return ''
          const project = projectForCwd(store.projects(), cwd)
          if (project === undefined) return ''
          const walk = await ruleAncestorSet({
            seeds: [session.id],
            registryAncestors: async (sid) => await ancestorSessionIds(async (x) => await store.get(x), sid),
          })
          const built = buildRulesSection(join(cwd, DEFAULT_CLONE_DIR), {
            projectKey: project.projectKey,
            harnessId: config.harnessId,
            budgetTokens: config.coreRulesBudgetTokens,
            storeDir: resolveStoreRoot(cwd, config.artifactStoreRoot),
            ancestorSessions: walk.ancestors,
          })
          if (built.kind === 'binding-refusal' || built.kind === 'collision' || built.kind === 'refusal') return built.reason
          return 'text' in built ? (built as { text: string }).text : ''
        } catch { return '' }
      },
      // #188: the operative plan via the SAME carry mechanism continuations seed with, budgeted at the
      // context cap — its own announced clip (which names the archive chapter citing the full text)
      // fires only if the plan alone would eat the entire budget.
      // #398: this used to read `(await store.get(id)).planDocs` — a field that exists only on
      // ChapterRecord rows (never on a SessionState), and even there as {seq,path,sha256}, not the
      // full-text PlanDoc carryActivePlan folds. The read was provably always empty, so the director
      // never saw a plan it claims to receive. Now: fold the durable log exactly as the engine's
      // checkpoint carry does (engine.ts), over the events the suggest surface already holds.
      planOf: async (session) => {
        try {
          return carryActivePlan(detectPlans(session.events).plans, { maxChars: config.promptContextChars }) ?? ''
        } catch { return '' }
      },
      config: {
        model: config.promptModel,
        maxRounds: config.promptMaxRounds, // #505
        stepPairing: config.promptStepPairing, // #743
        contextChars: config.promptContextChars,
        maxChars: config.promptMaxChars,
        contextRatio: config.promptContextRatio,
      },
      conversationRoute: () => {
        if (hostRoute !== null) return hostRoute
        const persisted = store.getSetting('enrichment.route') ?? ''
        const i = persisted.indexOf('/')
        return i > 0 ? { provider: persisted.slice(0, i), model: persisted.slice(i + 1) } : null
      },
      fetch: async (input, route) => {
        const llm = ctx.llm
        const auxStream = llm?.stream
        if (auxStream === undefined) throw new Error('llm.stream absent')
        // #583: ONE fold (llm-fold.ts) for every auxiliary call. The probe below used to slice
        // finish chunks to 120 chars BEFORE parsing, so a provider refusal with a longer message
        // arrived unparseable, folded to '', and printed 'the model returned no text' — evidence
        // destroyed at collection. A refusal now THROWS the host's own words into the plane row.
        return await streamAuxText((req) => auxStream.call(llm, req as never), {
          provider: route.provider, model: route.model,
          messages: [auxPromptMessage(input)],
          maxTokens: config.enrichmentMaxTokens,
          purpose: 'compaction',
        })
      },
      warn: (m) => ctx.logger?.warn?.(`dsh-chapters: ${m}`),
    })
    // #113: the Suggested Next Step bar's server-side state. ONE instance, built here, because it is the
    // only place that has the store, the model switch, and the live agents at once — and a loop that starts
    // real turns must not have two copies of "is it armed" to disagree about. `autorun` is process-local on
    // purpose: like the host goal driver's activation, it starts disarmed and cannot resurrect itself after a
    // restart, so an unattended loop is impossible by construction rather than by promise.
    // ONE path from "run this suggestion" to a human-authored turn. Autorun calls it from the idle edge; the
    // bar's Run calls it from the command plane. Two implementations of "run it" would be two behaviors, and
    // only one of them is the one the human clicks.
    const submitOffer = (sessionId: string, text: string, turnSeq: number | null): void => {
      const agents = ctx.agents as unknown as { get?: (id: string) => { followup?: (message: unknown) => unknown } }
      const agent = agents?.get?.(sessionId)
      if (agent?.followup === undefined) throw new Error(`no live agent for ${String(sessionId)}`)
      agent.followup(suggestPromptMessage(text, sessionId, turnSeq))
    }
    // #709: the steering lane. The host's OWN primitive — Agent.steer inserts at the RUNNING
    // turn's next step (agent-loop/src/agent.ts:183) — exactly the pairing the maintainer
    // ruled: the goal round starts the turn, the ready suggestion joins it, separated in the
    // timeline. A missing steer throws; the loop treats that dep as absent and warns ONCE.
    const submitSteer = (sessionId: string, text: string, turnSeq: number | null): void => {
      const agents = ctx.agents as unknown as { get?: (id: string) => { steer?: (message: unknown) => unknown } }
      const agent = agents?.get?.(sessionId)
      if (agent?.steer === undefined) throw new Error(`no steer lane for ${String(sessionId)}`)
      agent.steer(steeredPromptMessage(text, sessionId, turnSeq))
    }
    // #718: a delivered steer retires the row exactly like a supersede — the fired path never
    // needed this because its message STARTS a turn and turn/START clears the row; a steer
    // joins a running round, so no such event comes. Guarded on the same claim the steer used.
    const markOfferDelivered = (sessionId: string, turnSeq: number | null): void => {
      const prev = (ctx.agents as unknown as { get?: (id: string) => { session?: unknown } } | undefined)?.get?.(sessionId)?.session
      void store.mutate(sessionId, (row) => {
        const cur = row.promptSuggestion
        if (cur.status !== 'ready' || (turnSeq !== null && cur.turnSeq !== turnSeq)) return row
        return { ...row, promptSuggestion: { ...row.promptSuggestion, status: 'running' as const, turnSeq: null, text: '' } }
      }).then(() => { if (prev !== undefined) pushBar(prev, sessionId) }, () => undefined)
    }
    // #723: one helper for the live-agent running fact (the never-queue gate AND the
    // arming-race retry read it — two predicates for one fact was how seams drifted before).
    const agentRunning = (sessionId: string): boolean => {
      try {
        const agents = ctx.agents as unknown as { get?: (id: string) => { status?: string } } | undefined
        return agents?.get?.(sessionId)?.status === 'running'
      } catch { return false }
    }
    const promptLoop = makePromptLoop({
      followup: submitOffer,
      steer: submitSteer,
      offerDelivered: markOfferDelivered,
      // #505: override > config, resolved by the ONE predicate the verb and status share.
      maxRounds: () => prompt.roundsCap().cap,
      // The host's cooperative brake: `GoalService.disarm` stops the driver re-injecting rounds and changes
      // NOTHING durable ("without changing durable goal phase or revision"), so the objective stays
      // authoritative while exactly one loop — the one the human armed last — starts the next turn.
      // #609: the never-queue fence's fact, from the same live handle the host's own goal driver
      // uses (`agent.status`). No handle reads as NOT running: degraded, never falsely blocked.
      running: agentRunning,
      // #696: a refusal self-disarms the slot — push the bar record immediately so the goal
      // chip reads 'loop off' at the boundary second. The agents map carries the live session
      // object the mirror path needs (same extraction commands.ts uses for bar.setAutorun).
      onRefuse: (sessionId: string) => {
        try {
          const agents = ctx.agents as unknown as { get?: (id: string) => { session?: unknown; agent?: { session?: unknown } } | undefined } | undefined
          const a = agents?.get?.(sessionId)
          const sess = a?.session ?? a?.agent?.session
          if (sess !== undefined) pushBar(sess, sessionId)
        } catch { /* the mirror is a courtesy; the gate decision already stands */ }
      },
      // The goal signal comes from the SERVICE, never folded from the log: `activation` is process-local by
      // design (dsh-goal keeps it in a WeakMap), so the only honest read is the live GoalView. This is what
      // lets the loop know when the driver owns the next turn.
      goalSignal: (sessionId: string) => {
        try {
          const goals = (typeof ctx.get === 'function' ? ctx.get('goals') : undefined) as { get?: (agent: unknown) => { phase?: string; activation?: string; revision?: number } | undefined } | undefined
          const agents = ctx.agents as unknown as { get?: (id: string) => unknown } | undefined
          const agent = agents?.get?.(sessionId)
          if (goals === undefined || agent === undefined) {
            return null
          }
          const view = goals.get?.(agent)
          if (view === undefined || typeof view.revision !== 'number') {
            return null
          }
          const phase = view.phase === 'paused' ? 'paused' : view.phase === 'blocked' ? 'blocked' : view.phase === 'complete' ? 'complete' : 'active'
          return { phase, activation: view.activation === 'armed' ? 'armed' : 'disarmed', revision: view.revision }
        } catch { return null }
      },
      // #626 forensics (dev instance, 2026-11-29): the TAKING lines were REAL but INVISIBLE —
      // the loop's deps logged to ctx.logger.info, a channel this host does not surface,
      // while the runner's door lines use console.error with the [chapters-prompt] prefix.
      // The takeover announced itself into a dead sink; the maintainer read silence.
      // Mirror the runner's channel exactly (diagnosticNote + console.error).
      log: (m) => { diagnosticNote(ctx.logger, 'prompt:loop', m); console.error(`[chapters-prompt] ${m}`) },
      warn: (m) => { diagnosticNote(ctx.logger, 'prompt:loop', m); console.error(`[chapters-prompt] ${m}`) },
    })
    // A narrow, explicit view of the registry row for the bar. The surrounding `store` handle is loosely
    // typed here, and widening a host-facing type to make a call compile is the exact habit this repo has
    // been bitten by (#58) — so the two verbs the bar needs are named, not assumed.
    const promptRow = store as unknown as {
      get(sessionId: string): Promise<{ promptSuggestion?: typeof noSuggestion }>
      mutate(sessionId: string, fn: (row: never) => never): Promise<unknown>
    }
    // #304: a boot releasing the previous process's zombie claims. `analyzing` means "someone is
    // generating right now" — after a restart that someone is gone, and an unreleased claim strands
    // every dock in a polling loop behind a generation that no longer exists (measured: 10.0s pulls
    // for 12+ minutes, 2 history nodes each). The reservation rule, applied to the prompt row:
    // released, not burned. Only 'analyzing' moves; mutate re-reads live (#101).
    {
      let reclaimed = 0
      for (const [id, row] of store.sessions()) {
        if (row.promptSuggestion?.status === 'analyzing') {
          reclaimed += 1
          await promptRow.mutate(id, ((r: Record<string, unknown>) => reconcilePromptRow(r)) as never)
        }
      }
      if (reclaimed > 0) {
        diagnosticNote(ctx.logger, 'prompt:boot', `released ${String(reclaimed)} zombie analyzing claim(s)`)
        ctx.logger?.info?.(`dsh-chapters: released ${String(reclaimed)} zombie prompt claim(s) at boot`)
      }
    }

    // #194: the push transport. The writer resolves against the HOST's own module instance (the
    // probe-proven recipe — a plugin-side copy throws `Receiver must be an instance of class Session`
    // even at the identical version), and the projection is registered ONLY when the writer exists:
    // registration is the feature signal the client reads through its standard `useProjection` seat.
    // #768: the split kernel moved appendPluginRecord to dsh-session-store; the resolver tries both
    // published generations, and registration is awaited so the seat is ready before any record rides.
    let pushWriter: PushWriter | null = null
    let pushStateOf: ((session: unknown) => unknown) | undefined
    try {
      pushWriter = await resolvePushWriter({ log: (m) => { console.error(`[chapters-push] ${m}`); ctx.logger?.warn?.(`dsh-chapters: ${m}`) } })
      if (pushWriter !== null) {
        const reader = await registerPromptProjection(ctx.sessionProjections)
        if (reader !== null) {
          pushStateOf = reader.stateOf
          // stderr witness, same discipline as the turn/end door's armed line: ctx.logger.info never
          // reaches a boot log a probe can read, and "is push live?" is exactly the question a
          // failed proof must answer first (#194).
          console.error('[chapters-push] transport LIVE — the bar rides plugin records; zero command runs in steady state')
          ctx.logger?.info?.('dsh-chapters: prompt push transport LIVE — the bar rides plugin records; zero command runs in steady state')
        } else {
          pushWriter = null // no seat to fold records into; the bar has no transport (#658 deleted pull)
          console.error('[chapters-push] prompt push: projection registration unavailable — prompt bar unavailable (no pull fallback; #658)')
        }
      }
    } catch (error) {
      pushWriter = null
      console.error(`[chapters-push] prompt push: wiring failed (${String((error as Error)?.message ?? error).slice(0, 140)}) — prompt bar unavailable (no pull fallback; #658)`)
      ctx.logger?.warn?.(`dsh-chapters: prompt push wiring failed (${String((error as Error)?.message ?? error).slice(0, 140)}) — prompt bar unavailable (no pull fallback; #658)`)
    }
    // One serialized push per session: the fold is last-wins, so records must land in mutation
    // order — a ready that overtakes its own analyzing would show a stale offer as fresh.
    const pushChains = new Map<string, Promise<void>>()
    let pushSuppressed = 0
    // #218: sessions that already carry a birth record this process; a Set, not persistence.
    // #482 corrected the parenthetical: re-birthing an unchanged state was called 'harmless'
    // because the FOLD is last-wins — but every append is a visible timeline node, and the
    // maintainer's long-lived sessions showed the cost: a wall of identical ready records.
    // pushBar now compares against the projection's current state and suppresses restatements;
    // the Set stays as the cheap same-process guard for the first pass.
    const seenBirthSessions = new Set<string>()
    // #225: sessions whose first-boundary verdict has been printed (per process), and the total
    // boundaries sighted — the status command prints both. "No suggestion ever" must not be a
    // silence to interpret; it is a printed verdict per session at its first boundary.
    const promptVerdictSighted = new Set<string>()
    let promptBoundariesSighted = 0
    const pushBar = (session: unknown, sessionId: string): void => {
      if (pushWriter === null || session === undefined || session === null) return
      const writer = pushWriter
      const prev = pushChains.get(sessionId) ?? Promise.resolve()
      const next = prev.then(async () => {
        const row = (await promptRow.get(sessionId)).promptSuggestion ?? noSuggestion
        const live = promptLoop.statusOf(sessionId)
        const payload = promptRecordPayload({
          status: row.status, text: row.text, turnSeq: row.turnSeq, error: row.error,
          intent: row.intent, goalRevision: row.goalRevision, autorun: live.autorun, at: row.at,
          // #665: the goal the bar must be SEEN advancing. Same durable fold the generation uses
          // for the directive — one source for the objective, the MUST-advance rule, and the chip.
          // #697: the cell rides ONLY when a reader actually knows; key-missing is the three-
          // state UNKNOWN (the fold treats it as NO CHANGE), explicit null is the assertion
          // 'this session has no goal' and may only come from a reader that can see it.
          ...((() => {
            const g665 = readActiveGoal([...((session as { snapshotEvents?: () => readonly unknown[] }).snapshotEvents?.() ?? [])] as never[])
            const gSig = promptLoop.goalSignal(sessionId)
            if (gSig !== null)
              return { sessionGoal: { phase: gSig.phase, revision: gSig.revision, activation: gSig.activation, objective: g665 !== null ? g665.objective : '' } }
            if (g665 !== null) return { sessionGoal: { phase: g665.phase, revision: g665.revision, objective: g665.objective } }
            return {}
          })()),
        })
        // #482: an unchanged, unconsumed offer is a singleton on the human timeline. The
        // projection's CURRENT fold is the last record that ever rode — content-equal to it
        // means this append would restate, not inform; suppress it (row and fold stay true,
        // the durable log stays append-only — we simply never write the noise record).
        const cur = pushStateOf?.(session) as PromptPushPayload | null | undefined
        if (offerRecordIsRedundant(cur ?? null, payload)) { pushSuppressed++; return }
        writer.append(session, payload)
      }, () => undefined)
      pushChains.set(sessionId, next.then(() => undefined, () => undefined))
    }
    const promptBar: PromptBarAccess = {
      // #658: the quietHeartbeatSec knob is DELETED with the pull floor it once paced.
      read: async (sessionId: string) => {
        const status = (await promptRow.get(sessionId)).promptSuggestion ?? noSuggestion
        const live = promptLoop.statusOf(sessionId)
        return { ...status, ...live }
      },
      // #231: the row without the loop — cheap, pure, and the answer to almost every pull. The
      // maintainer's host pulled once a minute for hours; each of those hit the full read + mirror.
      peekRow: async (sessionId: string) => {
        const ps = (await promptRow.get(sessionId)).promptSuggestion
        if (ps === undefined || ps.status === 'off') return null
        const live = promptLoop.statusOf(sessionId)
        return { ...ps, ...live }
      },
      // #218: the state verb calls this after serving a pull — the answer becomes the record the
      // next mount reads from the projection. Pull-only surfaces never see it called (the caller
      // feature-checks), so it lives on the same object that owns the push queue.
      mirror: (sessionId: string, session: unknown): void => { pushBar(session, sessionId) },
      // #649 rider: ONE predicate for "what goal does this session have right now" — the loop's
      // live GoalView read, not a fold of the log and not a second copy of the truth.
      goalOf: (sessionId: string) => promptLoop.goalSignal(sessionId),
      // #113: Run is a command, not a keystroke. The offer is read from the row the bar is displaying and
      // injected as a human-authored follow-up — the same path autorun uses, so what the human clicks and what
      // the loop arms cannot be two different behaviors. `no live agent` is the honest failure and reaches the
      // bar as its reason.
      runNow: async (sessionId: string, session?: unknown) => {
        const st = await promptBar.read(sessionId)
        if (st.text === '' || st.status !== 'ready') return { ok: false, reason: 'there is no offer on screen to run' }
        // #289: a DELIVERED offer — one whose exact text already arrived as a later human turn — never
        // runs again: refused, and retired on the spot (run is a write verb, so unlike the state READ
        // this may heal the row). Covers rows consumed by a pre-#285 version, which is exactly what the
        // maintainer's row 4036 was: sent twice before the update, re-rendered forever after it.
        if (deliveredOffer(session, st)) {
          await promptRow.mutate(sessionId, ((row: Record<string, unknown>) => ({ ...row, promptSuggestion: { ...noSuggestion, status: 'idle' as const } })) as never)
          return { ok: false, reason: 'that offer was already sent as your own turn — the next completed turn brings a fresh one' }
        }
        submitOffer(sessionId, st.text, st.turnSeq)
        // #285: a successful run CONSUMES its offer, server-side, before anything else can re-read
        // it. `noSuggestion` is the runner's own resting vocabulary — and the `state` verb's resting
        // mapping (#113: off + configured model ⇒ idle) turns it into "enabled, next offer at the
        // next completed turn" on every pull, in every tab, on every cold mount. Without this write,
        // the maintainer's double-Run test reran the same step twice: the row kept offering what had
        // already happened. mutate, never a snapshot (the shared-row rule); push mirror rides the
        // next write — the clicking tab folds locally immediately (prompt-dock run()).
        await promptRow.mutate(sessionId, ((row: Record<string, unknown>) => ({ ...row, promptSuggestion: { ...noSuggestion, status: 'idle' as const } })) as never)
        // #518: consumption must ride the fold NOW. A mirror that "rides the next write" left the
        // executed offer rendered, with live buttons, on every reload — the maintainer's ghost bar.
        // This is a state CHANGE append (ready -> resting/off), exactly the mirror the off-button
        // and model-change paths already make in the same breath as their writes.
        if (session !== undefined) pushBar(session, sessionId)
        return { ok: true, text: st.text }
      },
      setAutorun: (sessionId: string, on: boolean, session?: unknown) => {
        const r = promptLoop.setArmed(sessionId, on)
        // #723 (arming-race fix, maintainer ruling): arming WITH a live offer is an order,
        // not a wish. In the no-goal path this already fires the on-screen offer; with a
        // goal driving, the ready-time steer can race arming by a second (measured live:
        // ready 01:22:17.377, armed 01:22:18.426 — the steer lost, the bar stranded).
        // Re-present the live row to the SAME gate immediately; its own guards (armed,
        // ready, revision, one-per-turnSeq steeredFor, never-queue) decide. No second
        // predicate, no direct steer here.
        if (on) void promptRow.get(sessionId).then((row) => {
          const st = row.promptSuggestion
          if (st === undefined || st.status !== 'ready' || st.text === '') return
          if (st.intent === 'goal-edit') return
          promptLoop.maybeFire(sessionId, st, promptLoop.goalSignal(sessionId))
        }, () => undefined)
        pushBar(session, sessionId)
        return r
      },
      disarmHuman: (sessionId: string, session?: unknown) => { promptLoop.disarmForHuman(sessionId); pushBar(session, sessionId) },
      // `off` stops generation for the session without touching the model, so back-on is one action; `on`
      // clears it and the NEXT completed turn offers again. Both write through mutate, never a snapshot.
      setOff: async (sessionId: string, session?: unknown) => {
        promptLoop.setArmed(sessionId, false)
        await promptRow.mutate(sessionId, ((row: Record<string, unknown>) => ({ ...row, promptSuggestion: noSuggestion })) as never)
        pushBar(session, sessionId)
      },
      // #225: the suggest verb's answer becomes the durable offer — same row shape the runner writes
      // (status ready, this turn's seq unknown for manual suggests ⇒ turnSeq null-safe via Date.now
      // identity), then the mirror makes it visible without any pull.
      setSuggested: async (sessionId: string, text: string, session?: unknown) => {
        promptLoop.setArmed(sessionId, false)
        await promptRow.mutate(sessionId, ((row: Record<string, unknown>) => ({ ...row, promptSuggestion: {
          // A manual suggest has no turn boundary of its own; `turnSeq: null` marks it as such — the
          // bar renders ready offers regardless, and autorun never fires on a null-turnSeq row (its
          // own gate refuses), so a human-requested suggestion can never start a turn by itself.
          status: 'ready', text: classifyOffer(text).text, turnSeq: null,
          error: '', at: new Date().toISOString(), intent: classifyOffer(text).intent, goalRevision: null,
        } })) as never)
        if (session !== undefined) pushBar(session, sessionId)
      },
      setOn: async (sessionId: string, session?: unknown) => {
        await promptRow.mutate(sessionId, ((row: Record<string, unknown>) => ({ ...row, promptSuggestion: { ...noSuggestion, status: 'idle' as const } })) as never)
        pushBar(session, sessionId)
      },
    }
    const scheduler = createScheduler(store, domain, config, undefined, (cwd, ok) => {
      enrich.rememberCwd(cwd)
      if (ok) enrich.queue.onSyncDone('afterPush')
    }, (m) => ctx.logger?.warn?.(m))
    // ONE assembly feeds both planes (#90 drift trap): the doors' ToolsConfig doubles as the
    // commands' SaveSessionConfig for /chapters-remove restore — a second literal would be a
    // second truth about thresholds.
    const toolsConfig: ToolsConfig = {
      artifactStoreRoot: config.artifactStoreRoot,
      chapterTokenTarget: config.chapterTokenTarget,
      repairReportMaxLines: config.repairReportMaxLines,
      toolResultDeferFloorTokens: config.toolResultDeferFloorTokens,
      continuationBudgetRatio: config.continuationBudgetRatio,
      fallbackPreset: config.fallbackPreset,
      mergeThreshold: config.mergeThreshold,
      chapterLimit: config.chapterLimit,
      chapterOversizeFactor: config.chapterOversizeFactor,
      warningsDisplayCap: config.warningsDisplayCap,
      segmentCandidateCapTokens: config.segmentCandidateCapTokens,
      planInlineChars: config.planInlineChars,
      callArgArtifactTokens: config.callArgArtifactTokens,
      plansInNotice: config.plansInNotice,
      goalInNotice: config.goalInNotice,
      goalNoticeChars: config.goalNoticeChars,
      goalRearmOnCarry: config.goalRearmOnCarry,
      retrievalHints: config.retrievalHints,
      planSeedMode: config.planSeedMode,
      searchMaxTokens: config.searchDefaultMaxTokens,
      harnessId: config.harnessId,
      coreRulesBudgetTokens: config.coreRulesBudgetTokens,
      rulesCoreBonus: config.rulesCoreBonus,
      // #50 §7.4 — the doors read the HOST plane; the compaction checkpoint reads
      // the realm row (same names, same defaults). There is no cross-plane channel
      // to inject host config into a preset row, so a profile that overrides a cap
      // sets it in both places; leaving one unset keeps the documented default.
      projectRulesDisplayCap: config.projectRulesDisplayCap,
      sessionRulesDisplayCap: config.sessionRulesDisplayCap,
      rulesRelevance: config.rulesRelevance,
      scheduler,
      noteRoute: (r) => {
        hostRoute = r
        void store.putSetting('enrichment.route', `${r.provider}/${r.model}`).catch(() => undefined)
      },
      enrich,
    }
    // #330: the seven tools and the three continuation doors mount IN-REALM
    // (src/tools-row.ts, row id `chapters-tools` in the bundle patch) — a host-plane
    // `ctx.tools.register` rides every session's request whatever preset composes,
    // which is how standard-preset agents started policing a context the plugin owns.
    // The host plane keeps only the operator doors: repair/restore must be reachable
    // from any session, including a broken chapters child that cannot compose its realm.
    registerChaptersRepairRestore(ctx as never, store, toolsConfig)
    registerHostCommands(ctx as never, domain, {
      artifactStoreRoot: config.artifactStoreRoot,
      subagentAutoSave: config.subagentAutoSave,
      harnessId: config.harnessId,
      projectKeyOverride: config.projectKeyOverride,
      // #255: /chapters-remove mutates through the plane's OWN store handle (one #59 section),
      // and its print arms share the repair report cap — one knob, not two.
      store,
      reportMaxLines: config.repairReportMaxLines,
      // #743: the state verb reports the SAME interval number the runner debounces on.
      promptPairingMinIntervalSec: config.promptPairingMinIntervalSec,
      save: toolsConfig,
      scheduler,
      enrich,
      // #173: discovery surface for the three model settings. The factory re-reads per
      // invocation — settings mutate underneath (that is what the setters are for) and the
      // catalog is a host verb, not a snapshot. `llm` is passed only when it really carries
      // all three catalog verbs: a partial host surface must render as the clean refusal the
      // pure core gives, never a TypeError mid-render.
      models: () => {
        const llm = ctx.llm
        const catalog = llm !== undefined
          && typeof llm.listProviders === 'function'
          && typeof llm.listModels === 'function'
          && typeof llm.resolveModelInfo === 'function'
          ? (llm as unknown as ModelsLlm)
          : undefined
        const setting = (key: string): string => { try { return store.getSetting(key) ?? '' } catch { return '' } }
        const enrichVal = setting('enrichment.model')
        const rulesVal = setting('rules.model')
        const promptVal = setting(PROMPT_SETTING_KEY)
        return {
          llm: catalog,
          current: {
            enrichment: enrichVal !== '' ? { value: enrichVal, source: 'settings' as const }
              : config.enrichmentModel !== '' ? { value: config.enrichmentModel, source: 'config' as const }
                : { value: setting('enrichment.route'), source: 'conversation-route' as const },
            rules: rulesVal !== '' ? { value: rulesVal, source: 'settings' as const }
              : config.rulesModel !== '' ? { value: config.rulesModel, source: 'config' as const }
                : { value: '', source: 'rides-enrichment' as const },
            prompt: promptVal !== '' ? { value: promptVal, source: 'settings' as const }
              : config.promptModel !== '' ? { value: config.promptModel, source: 'config' as const }
                : { value: '', source: 'off' as const },
          },
        }
      },
      prompt: Object.assign({ ...prompt, bar: promptBar }, {
        // #225: `/chapters-status` answers "why is there no suggestion?" without reading files.
        planeStatus: (): string[] => {
          const lines: string[] = []
          const { spec, source } = prompt.effective()
          lines.push(`Prompt plane: model ${spec !== '' ? `${spec} (${source})` : 'UNSET — the bar is absent (§28)'}`)
          lines.push(`  transport: ${pushWriter === null ? 'push UNAVAILABLE (host exposes no appendPluginRecord in dsh-session-store/dsh-session — suggestions persist but cannot reach the bar)' : 'push LIVE (plugin records; the bar rides the projection)'}`)
          // #482's own visibility: suppression must be countable, or 'no records' and
          // 'suppressed records' are the same silence. This is a diagnostic surface, not
          // the timeline — the human sees one offer where the wall used to be.
          if (pushWriter !== null) {
        lines.push(`  duplicate offer records suppressed: ${String(pushSuppressed)}`)
        lines.push(`  birth push at session load: ${config.promptPushBirth ? 'ON (per config)' : 'off — loads never write (#497)'}`)
      }
          lines.push(formatRetrievalSummary()) // #531: the maintainer's question, answerable without log archaeology
          lines.push(`  turn/end door: ${String(promptBoundariesSighted)} boundary event(s) sighted this process across ${String(promptVerdictSighted.size)} session(s)`)
          lines.push(...engineProvenanceLines(store))
          lines.push(...arrivalFloorLines(store))
          return lines
        },
        sessionRow: async (sessionId: string): Promise<string> => {
          try {
            const row = await store.get(sessionId)
            const ps = row.promptSuggestion
            if (ps === undefined) return '  this session: NO ROW YET — the runner never persisted a verdict (if the door sighted boundaries above, check server stderr for [chapters-prompt] lines)'
            return `  this session: status=${ps.status}, turn=${String(ps.turnSeq ?? '-')}${ps.error !== '' ? `, error=${ps.error.slice(0, 90)}` : ''}, at=${ps.at}`
          } catch (error) {
            return `  this session: row unreadable (${String((error as Error)?.message ?? error).slice(0, 80)})`
          }
        },
      }),
      rules: (cwd, args, sessionId) => rulesCommand({
        cwd: () => cwd,
        storeRoot: config.artifactStoreRoot,
        harnessId: config.harnessId,
        store,
        projectFor: (c) => projectForCwd(store.projects(), c),
        mirrorDir: (c) => join(c, DEFAULT_CLONE_DIR),
        syncNow: async (c) => { try { await scheduler.run(c, 'rules') } catch { /* status file records it */ } },
        now: () => new Date(),
        // #50 §7.5: the session tier activates by ancestry, so the surface needs
        // the tree the caller is sitting on. No sessionId ⇒ `active` reports the
        // session tier UNRESOLVED rather than guessing an empty path.
        // #52: the SAME walk every door renders with — registry links plus the host
        // header's delegation edge — so `active` can never describe a view the head
        // will not show. One walk, memoized: two answers about one ancestry is how
        // a surface starts disagreeing with itself.
        ...(sessionId !== undefined ? (() => {
          const parentOf = makeHeaderParentReader((name) => { try { return ctx.get?.(name) } catch { return undefined } })
          let once: Promise<{ ancestors: Set<string>; truncated: boolean }> | null = null
          const walk = async () => {
            if (once === null) {
              once = ruleAncestorSet({
                seeds: [sessionId],
                registryAncestors: async (id) => await ancestorSessionIds(async (s) => await store.get(s), id),
                ...(parentOf !== undefined ? { parentOf } : {}),
              })
            }
            return await once
          }
          return {
            ancestors: async () => (await walk()).ancestors,
            ancestryTruncated: async () => (await walk()).truncated,
          }
        })() : {}),
        // §7.3/§7.4: the SAME numbers the doors render with, so `active` can never
        // describe a view the head will not show.
        budgetTokens: config.coreRulesBudgetTokens,
        projectCap: config.projectRulesDisplayCap,
        sessionCap: config.sessionRulesDisplayCap,
        // §7.5: the review surface reads the same activation posture the ladder uses
        // (so `active` can say whether mined rules govern on arrival), and `model`
        // sets a dedicated mining model through the shared settings table.
        autoActivate: config.rulesAutoActivate,
        settings: {
          get: (k) => store.getSetting(k),
          put: async (k, v) => { await store.putSetting(k, v) },
        },
        reprocess: (n?: number) => enrich.reprocessAll(n),
        reprocessState: () => enrich.reprocessState(),
        // §7.7: ONE bounded call, report-only, reusing the conversation route (and
        // therefore the conversation's own cached prefix). An explicit exception to
        // zero-inference in the elicitedPlot family — never a mutation.
        ask: async (prompt) => {
          const route = hostRoute
          if (route === null) throw new Error('no conversation route yet — run a turn first')
          const llm = ctx.llm
          const auxStream = llm?.stream
          if (auxStream === undefined) throw new Error('llm.stream absent')
          // #583: same fold; a refused conflicts probe now says WHY instead of showing empty.
          return await streamAuxText((req) => auxStream.call(llm, req as never), {
            provider: route.provider, model: route.model,
            messages: [auxPromptMessage(prompt)],
            maxTokens: config.enrichmentMaxTokens,
            purpose: 'compaction',
          })
        },
      } satisfies RulesIo, args),
    })

    // Door 5 (issue #47): the fifth archive moment — subagent settlement. The
    // host publishes `subagent/end` for every settled child run (one-shot AND
    // each residency epoch of a continuable child); the wiring reads the live
    // child synchronously (end strictly precedes disposal — measured, spike #47)
    // with a durable sessionQuery fallback, gates on the header the HOST stamps
    // (`origin: subagent`, `agentPreset`), and archives through the SAME
    // saveSession core as /chapters-save. Enrichment is never run per child.
    // Save-only: creates no session, so the "no continuation-creating actions
    // mid-step" rule is not engaged; a settled child's turns are all completed
    // by construction, and the anchor is its last `turn/end`.
    // #341: the suggested-next-step door, the reload self-check and the subagent-settlement
    // archiver are THREE INDEPENDENT doors that happen to share a turn/log boundary. They used
    // to sit inside one `if (config.subagentAutoSave)` block, so turning archiving OFF also
    // silenced the prompt bar (while /chapters-prompt kept reporting ON) and removed the #319
    // seed-doom detector. Each door now carries its own switch: the prompt plane is gated by its
    // model spec being set (the model IS the enable), archiving by subagentAutoSave.
    // #113: one suggestion per completed turn, and a human prompt that suspends the loop. Registered
    // beside the other turn/end doors rather than as a new timing of our own (AGENTS: no second automatic
    // engine), and inert whenever the model is unset — the model IS the switch.
    const promptRunner = makePromptRoundRunner({
      enabled: () => prompt.effective().spec !== '',
      eligible: (session) => (session as { header?: { origin?: string } }).header?.origin !== 'subagent',
      store: store as unknown as Parameters<typeof makePromptRoundRunner>[0]['store'],
      // #194: every durable row write mirrors to the push transport (order serialized per session).
      pushRow: (session: unknown, sessionId: string) => { pushBar(session, sessionId) },
      generate: async (session, turnSeq, opts) => {
        // The live session object carries the events; this is the same read the archive door uses, and it
        // is payload-bearing. The GOAL is folded from those events so a suggestion cannot ignore the
        // purpose it is supposed to advance — the maintainer's rule that the two compose.
        void turnSeq
        const events = [...((session as { snapshotEvents?: () => readonly unknown[] }).snapshotEvents?.() ?? [])] as import('./types.ts').SessionEventLike[]
        const goal = readActiveGoal(events)
        const r = await prompt.suggest({
          id: session.id,
          // #188: the workspace the chapter paths resolve against — without it the lineage walk
          // cannot read chapter bodies, and the plots (the trajectory) would silently vanish.
          cwd: (session as { header?: { cwd?: string } }).header?.cwd ?? '',
          events,
          goalDirective: goalDirectiveOf(goal),
        }, opts?.fresh === true ? { fresh: true } : undefined)
        // Built as an object with ONLY the keys that hold a value: `exactOptionalPropertyTypes` is on, so
        // `quiet: undefined` is not the same as omitting `quiet`, and a spread that always writes the key
        // would not compile — which is the right outcome, because the runner branches on presence.
        if (r.ok) return { ok: true, text: r.text }
        return { ok: false, reason: r.reason ?? r.text, ...(r.quiet === undefined ? {} : { quiet: r.quiet }) }
      },
      onReady: (sessionId, state) => {
        // Fire only through the loop's own gate, against the LIVE goal signal: armed/idle/budget/one-per-offer
        // plus intent, driver precedence and revision staleness, all re-checked at the moment of firing.
        promptLoop.maybeFire(sessionId, state, promptLoop.goalSignal(sessionId))
      },
      // #583: a failed offer under ARMED autorun re-decides with the drain's own backoff ladder
      // (60s/3m/9m, then one loud STALLED line). Unarmed stays single-attempt: an unarmed bar is the
      // human's, and background retries there would be model calls nobody asked for.
      armed: (id: string) => promptLoop.statusOf(id).autorun === 'armed',
      // #709: start-vs-end generation trigger, from the ONE driving predicate.
      goalDriving: (id: string) => promptLoop.driving(id),
      // #723: step-boundary pairing cadence, floored at 30 s by the reader (a knob set to
      // 1 cannot turn the auxiliary plane into a hammer against the suggestion model).
      pairingIntervalMs: () => Math.max(30, config.promptPairingMinIntervalSec) * 1000,
      // #743: the cadence is OPT-IN — the default contract steers each round exactly once.
      // ONE predicate shared with the verb and the status (#505 pattern), never a second reading.
      stepPairing: () => prompt.stepPairing().enabled,
      setTimer: (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); return { cancel: () => { clearTimeout(t) } } },
      now: () => new Date().toISOString(),
      // THREE sinks, because every one of them has been the only surviving copy of an answer:
      //  - the diagnostics FILE (#352). Until now the prompt plane was the one subsystem with no durable
      //    trace: this repo's own diagnostics.log carried 21,138 realm lines and ZERO prompt lines, so
      //    "why did the bar do nothing" was answerable only by reading the source. AGENTS.md: a detected
      //    failure is delivered to the user or to a file.
      //  - stderr, because the rig's legs run in a throwaway home whose ctx.logger output is not retained
      //    and the boot's server log does keep stderr (#61).
      //  - ctx.logger, the profile's normal channel.
      // The file line keeps the `realm:`-shaped `where` tag so one grep finds every door.
      log: (m) => { diagnosticNote(ctx.logger, 'prompt:door', m); console.error(`[chapters-prompt] ${m}`) },
      warn: (m) => { diagnosticWarn(ctx.logger, 'prompt:door', m); console.error(`[chapters-prompt] WARN ${m}`) },
    })
    const reloadSelfCheck = makeReloadSelfCheckListener({
      store: store as unknown as ReloadCheckDeps['store'],
      warn: (m) => { diagnosticWarn(ctx.logger, 'prompt:reload-check', m); console.error(`[chapters-reload] ${m}`) },
    })
    try {
      ctx.on?.('session/event', ((session: { id?: string; header?: Record<string, unknown> }, event: { type?: string; data?: { source?: { kind?: string } } }) => {
        if (session?.id === undefined) return
        // #319 part 3: the reload self-check — one predicate over the child's own events at its
        // first turn/end; doomed shapes announce themselves NOW (stderr + registry fact) instead
        // of ambushing a restart. The factory owns all its failure; see src/reload-check.ts.
        reloadSelfCheck(session as { id?: string; snapshotEvents?: () => readonly import('./reload-check.ts').ReloadEvent[] }, event as { type?: string })
        // #532: "a human took the wheel" must mean a HUMAN typed — since #522 the loop's OWN fired
        // prompts are user-kind user/messages, and without this exclusion autorun disarmed itself
        // after its first fire. The id prefix is the producer identity; humans never mint it.
        // #743: the prefix check is the shared predicate now — the cache key and the director-input
        // cut ask the same question, and three inline copies are three drift chances (#59).
        if (event?.type === 'user/message' && event.data?.source?.kind === 'user'
          && !isSuggestedProducer((event.data ?? {}) as Record<string, unknown>)) promptBar.disarmHuman(session.id, session)
        // #743: round identity for the sameness gate — a new turn clears the loop's last-steered-text
        // memory, so the NEXT round is owed its own steer even when the directive text repeats.
        // Consumer pinned by the #743 row in prompt-goal-interplay.test.ts (the F12 standing gate:
        // a predicate without a wired consumer is documentation, not a gate).
        if (event?.type === 'turn/start') promptLoop.noteRound(session.id)
        // Sighted, not assumed. Whether this listener is invoked at all is the question that has been
        // unanswered for a day, and `ctx.logger` answers it only inside a home the rig deletes. stderr is
        // captured by the boot's server log, so the answer survives the leg (#61).
        if (event?.type === 'turn/end') console.error(`[chapters-prompt] turn/end sighted session=${String(session.id)} seq=${String((event as { seq?: number }).seq ?? '?')}`)
        if (event?.type === 'turn/end') promptBoundariesSighted += 1
        // #225: the re-enable path needs a witness too. The maintainer ran `/chapters-prompt model
        // …` at 18:16 and NO first-boundary line ever followed — meaning either no turn ended after
        // it in this process, or the setting did not reach the plane. One line per enable tells
        // which: `enable seen` with the effective spec immediately after the write.
        if (event?.type === 'user/message' && event.data?.source?.kind === 'command') {
          const argsV = String((event.data as { args?: unknown }).args ?? '')
          if (/^\s*model\s+\S/.test(argsV) || /^\s*suggest\b/.test(argsV)) {
            const specN = prompt.effective().spec
            console.error(`[chapters-prompt] enable/suggest command seen for ${String(session.id)}: model now ${specN !== '' ? specN : 'STILL UNSET(→ writes landed elsewhere)'}`)
          }
        }
        if (event?.type === 'turn/end' && !promptVerdictSighted.has(String(session.id))) {
          promptVerdictSighted.add(String(session.id))
          const specV = prompt.effective().spec
          const originV = (session as { header?: { origin?: string } }).header?.origin
          { const l = `first boundary for ${String(session.id)}: model=${specV !== '' ? specV : 'UNSET(→ skipped)'}, origin=${String(originV ?? '-')} (${originV === 'subagent' ? 'NOT eligible' : 'eligible'}), transport=${pushWriter === null ? 'UNAVAILABLE' : 'push-live'}`; diagnosticNote(ctx.logger, 'prompt:door', l); console.error(`[chapters-prompt] ${l}`) }
        }
        // #218 BIRTH RECORD: the first event of a session gets an `idle` record, so the bar's
        // first mount reads a PUSHED value and the discovery pull cannot happen — the maintainer
        // watched a chapters-prompt node land BEFORE their first message, and that node was the
        // discovery. Rows only change at turn/end, so a session born before its first turn has
        // nothing to say — `idle` is the whole truth — and saying it through the projection costs
        // zero commands forever.
        if (pushWriter !== null && !seenBirthSessions.has(session.id)) {
          seenBirthSessions.add(session.id)
          // #497: loads never write — the birth push is a saved pull at first mount, worth
          // nothing against a visible record on every revisit of an old session. The client's
          // own mount-time discovery read covers the state; the durable projection covers the
          // fold; nothing about correctness is lost by never appending this.
          if (config.promptPushBirth && prompt.effective().spec !== '') pushBar(session, session.id)
        }
        // #697: a goal mutation — the bar's Pause, /goal pause, completion — must reach the
        // bar at ONCE, not at the next boundary: mirror it into the push plane. The goal cell
        // is content in the dedup predicate, so a real flip appends and no-op churn stays a
        // singleton.
        if (event?.type === 'goal/change') {
          // The event OUTRUNS the bookkeeping: at this synchronous instant the GoalService
          // view may not be updated yet and snapshotEvents may not carry the record — a
          // mirror that reads too eagerly writes 'no goal' over a goal just created (found
          // live, 700dbg: signal NULL + fold none at creation, dev session 5e2ae619). A
          // short deferred re-read lands AFTER the host has applied the change; the dedup
          // predicate keeps no-op churn from ever reaching the timeline.
          const sidG = session.id
          setTimeout(() => { try { pushBar(session, sidG) } catch { /* the door re-pushes at the next boundary */ } }, 1500)
        }
        promptRunner(session as never, event as never)
      }) as never)
      console.error('[chapters-prompt] turn/end door armed')
      ctx.logger?.info?.('dsh-chapters: suggested-next-step door armed — one offer per completed turn when a prompt model is set (state: /chapters-prompt state)')
    } catch (error) {
      diagnosticWarn(ctx.logger, 'prompt:door', 'turn/end door registration REFUSED — no turn will offer a suggestion', error)
      ctx.logger?.warn?.(`dsh-chapters: suggested-next-step door registration REFUSED — no turn will offer a suggestion (${String((error as Error)?.message ?? error).slice(0, 160)})`)
    }

    // Door 5 (issue #47): the fifth archive moment — subagent settlement. Gated by
    // subagentAutoSave ALONE (#341): nothing above this line may depend on it.
    if (config.subagentAutoSave) {
      const autoSaveListener = wireSubagentAutoSave(ctx as never, store, {
        presetId: CHAPTERS_PRESET_ID,
        artifactStoreRoot: config.artifactStoreRoot,
        chapterTokenTarget: config.chapterTokenTarget,
        toolResultDeferFloorTokens: config.toolResultDeferFloorTokens,
        mergeThreshold: config.mergeThreshold,
        chapterLimit: config.chapterLimit,
        chapterOversizeFactor: config.chapterOversizeFactor,
        planInlineChars: config.planInlineChars,
        callArgArtifactTokens: config.callArgArtifactTokens,
        scheduler,
      })
      try {
        ctx.on?.('subagent/end', autoSaveListener as (info: never) => void)
        ctx.logger?.info?.('dsh-chapters: subagent auto-save armed — chapters-preset children archive at settlement (reported by /chapters-status)')
      } catch (error) {
        const message = `dsh-chapters: subagent auto-save registration REFUSED — settling subagents will NOT archive (${String((error as Error)?.message ?? error)})`
        ctx.logger?.warn?.(message)
        console.error(message)
      }
    }
  } catch (error) {
    // Tools are the whole user-facing surface short of the engine: a failure
    // here is loud, never a silently missing tool. Loud means the operator
    // actually sees it — the realm logger routes to boot stdout (r19/r35 twice
    // burned by a warn nobody could read; the DSH_CHAPTERS_ERRORS sink env is
    // the engine's precedent).
    const message = `dsh-chapters: tool/command registration FAILED (${String(error)})`
    ctx.logger?.warn?.(message)
    console.error(message)
  }

  // Honest status, because the settings surface reads "enabled and running" either way, and
  // "mounted" never meant "the preset exists". The row logs its own delivery line; this one
  // says what THIS plugin did, and the deferred roster check below says what the host has.
  const mountMsg = 'dsh-chapters: mounted (tools + commands registered; preset is the `preset-chapters` row)'
  ctx.logger?.info?.(mountMsg)

  // Optional CodeGraph integration: lazy probe at activation. The subprocess
  // service may not be mounted yet; resolveCodegraph caches the result so
  // subsequent calls are free. Failure → silent no-op at every integration point.
  if (config.codegraphEnabled !== false) {
    const subprocess = ctx.get?.('subprocess') as import('./codegraph.ts').SubprocessLike | undefined
    void import('./codegraph.ts').then(async (cg) => {
      const exe = await cg.resolveCodegraph(subprocess)
      ctx.logger?.info?.(`dsh-chapters: codegraph ${exe !== null ? 'found on PATH' : 'not found (integration inactive until installed)'}`)
    }).catch(() => { /* module load failure — integration stays off */ })
  }

  // File presence is NOT preset existence (§ Preset delivery): the roster is the only
  // evidence. It must be asked AFTER activation — the registry re-audits a mount by
  // awaiting the settled loader tree, and a caller "must not run inside a Host row's
  // own activation, which the settlement would wait on" — hence this deferred check,
  // which also catches a registration that mounted but could not activate. One check
  // per boot, reused by the dev witness.
  const marker = process.env.DSH_CHAPTERS_WITNESS
  let roster: Promise<RosterVerdict> | undefined
  const rosterCheck = (): Promise<RosterVerdict> =>
    roster ??= reportPresetRoster(ctx, CHAPTERS_PRESET_ID) // #353: was config.fallbackPreset — a CHILD-MOUNT knob. Setting it to another preset made this line certify that other preset and print an UNHEALTHY verdict naming the wrong id with the wrong remedy. The id we register is CHAPTERS_PRESET_ID, which the witness two lines away already uses.
  setTimeout(() => {
    void rosterCheck().then((verdict) => {
      if (marker !== undefined) void witness(ctx, marker, domain, verdict)
    })
  }, 500).unref?.()
}

/**
 * The §5 sync loop for the host plane. Auto-link (when `knowledgeRemote` is
 * configured) happens lazily inside resolveProject: a workspace's first
 * archive event finds a project record, so nothing network-shaped runs
 * before anything archives.
 */
/** The keys `createScheduler` reads. The host `Config` satisfies it, and so does the
 *  #330 realm row's narrower config (`src/tools-row.ts`) — one scheduler factory,
 *  two planes, one structural contract. */
export type SchedulerConfig = Pick<Config,
  'artifactStoreRoot' | 'knowledgeRemote' | 'knowledgeProvider' | 'projectKeyOverride'
  | 'syncDebounceMs' | 'vocabApply' | 'vocabCoMin' | 'vocabOverlapMin' | 'harnessId'>

export function createScheduler(
  store: import('./store.ts').RegistryStore,
  domain: import('./store.ts').DomainLike,
  config: SchedulerConfig,
  debounceOverride?: number,
  onSyncDone?: (cwd: string, ok: boolean) => void,
  warn?: (m: string) => void,
): SyncScheduler {
  return createSyncScheduler({
    storeRoot: config.artifactStoreRoot,
    cloneDir: DEFAULT_CLONE_DIR,
    debounceMs: debounceOverride ?? config.syncDebounceMs,
    vocab: { apply: config.vocabApply, coMin: config.vocabCoMin, overlapMin: config.vocabOverlapMin },
    ...(onSyncDone !== undefined ? { onSyncDone } : {}),
    resolveProject: (cwd) => {
      const found = projectForCwd(store.projects(), cwd)
      if (found !== undefined) return found
      if (config.knowledgeRemote === '') return undefined
      try {
        const target = parseKnowledgeRemote(config.knowledgeRemote)
        const kind = providerKindFor(target.kind, config.knowledgeProvider)
        const resolved = resolveProject(cwd,
          config.projectKeyOverride !== '' ? config.projectKeyOverride : undefined,
          config.knowledgeRemote)
        const rec = {
          // Identity via projectKeyForTarget: §2.3 canonicalization, plus the
          // treedx/ namespace for TreeDX targets (keyed per-machine-stable by
          // construction — that is the whole point of §2.3). The override wins
          // exactly as before.
          projectKey: config.projectKeyOverride !== '' ? resolved.projectKey : projectKeyForTarget(target),
          slug: target.treedx?.repoName ?? (resolved.remote ?? config.knowledgeRemote).split('/').pop()!.replace(/\.git$/, ''),
          remote: config.knowledgeRemote,
          kind,
          harnessId: config.harnessId,
          linkedAt: new Date().toISOString(),
          cwd,
        }
        domain.table('projects').put(rec.projectKey, rec)
        return rec
      } catch (error) {
        // A policy contradiction (knowledgeProvider vs the remote scheme) is
        // LOUD in the log but never throws into the archive path (§5.3 shape).
        warn?.(`dsh-chapters: knowledgeRemote auto-link refused: ${String((error as Error)?.message ?? error)}`)
        return undefined
      }
    },
    tokenFor: (cwd, projectKey) => readToken(cwd, config.artifactStoreRoot, projectKey), // joins via resolveStoreRoot internally (#33)
    // #256: the reader stamps this machine's harness id into regenerated removal facts.
    collectionsFor: makeCollectionsReader(store.sessions.bind(store), config.artifactStoreRoot, () => config.harnessId),
    // #255: rehydration must not resurrect removed chapters; the guard reads the stub rows.
    removedFor: () => removedGuard(store.sessions()),
  })
}

// ---------------------------------------------------------------- preset delivery

/**
 * Why delivery is a `register()` call and not a file, in one incident: hosts from
 * 0.1.7-alpha.1 stopped reading `$DSH_HOME/.agent-presets/` — a preset is an
 * `@deepseek-ai/dsh-agent-preset` declaration row — while the plugin kept copying,
 * kept logging that it had mounted, and the preset was simply GONE. That is worse
 * than a crash, because `resume` resolves the preset id recorded in the session's
 * own log and throws `agent-preset/not-found`, so every chapters session became
 * unopenable while its durable log sat there intact and uncorrupted.
 *
 * Shipping the row as a patch layer instead is what a reader will reach for, and it
 * is a boot-breaking choice on the hosts this plugin used to support: `dsh.bundle.patch`
 * as an array throws `ERR_INVALID_ARG_TYPE` at legacy `dsh-app-boot/lib/index.js:853`,
 * an unresolvable row aborts a legacy plugin tree, and `disabled: !!js` cannot gate the
 * row because the Loader evaluates `disabled` before any service is mounted (all three
 * measured). Support floor is 0.2.0 now, so the row is registered here through the
 * host's own `agentPresets.register()` — the same call its declaration-row plugin makes.
 */

/** What the host roster says about our preset. */
export type RosterVerdict =
  | { state: 'present'; broken?: string }
  | { state: 'absent'; rows: string[] }
  | { state: 'unknown'; error: string }

/** Ask the host which presets exist. Tolerates both shapes the service has
 *  offered: the bare row array (`list()`) and the remote envelope (`{presets}`). */
export async function readRosterVerdict(
  presets: { list?: () => Promise<unknown> } | undefined,
  presetId: string,
): Promise<RosterVerdict> {
  if (presets?.list === undefined) return { state: 'unknown', error: 'agentPresets service absent' }
  try {
    const raw = await presets.list()
    const rows = ((Array.isArray(raw) ? raw : (raw as { presets?: unknown[] } | undefined)?.presets) ?? []) as
      { id?: unknown; broken?: unknown }[]
    const mine = rows.find((r) => r?.id === presetId)
    if (mine === undefined) return { state: 'absent', rows: rows.map((r) => String(r?.id ?? '?')).sort() }
    const broken = mine.broken
    return typeof broken === 'string' && broken !== '' ? { state: 'present', broken } : { state: 'present' }
  } catch (error) {
    return { state: 'unknown', error: String((error as Error)?.message ?? error) }
  }
}

/**
 * The remedy for an absent preset. It is a configuration fact about someone else's tree —
 * a patch layer can be overridden or disabled by a profile we do not own — so the job is to
 * name where to look, never to retry behind the operator's back.
 */
export function rosterRemediation(presetId: string): string {
  return `the plugin ships "${presetId}" as the "preset-chapters" declaration row in its bundle patch `
    + '(cordis.patch.yml), which is a visible Loader entry: check that row in the plugin list, whether a '
    + 'profile patch disables or overrides it, and whether @fractalsynapse/dsh-chapters is in this profile\u2019s '
    + 'dsh.profile.bundles at all. If the row is present but this line says absent, the host is below the '
    + '0.2.0 support floor and cannot register preset rows.'
}

/** Deferred boot check: one truthful line about the preset, plus the verdict for the witness.
 * Exported so the four arms of that line are tested without booting a host — the line IS the
 * health signal a user reads, and an untested health signal is how the silent case survived. */
export async function reportPresetRoster(
  ctx: HostCtx,
  presetId: string,
): Promise<RosterVerdict> {
  const presets = ctx.get?.('agentPresets') as PresetRegistryLike | undefined
  const verdict = await readRosterVerdict(presets, presetId)
  // The roster says a preset is DECLARED; the inventory says whether its rows are ACTIVE.
  // A row can resolve and still never start, and that is invisible on the roster — so the
  // one line the operator reads carries both facts.
  const mounted = verdict.state === 'present' ? ' — ' + await describeMountedRows(presets, presetId) : ''
  const line = (message: string, warn: boolean): void => {
    if (warn) {
      ctx.logger?.warn?.(message)
      console.error(message)
    } else ctx.logger?.info?.(message)
  }
  if (verdict.state === 'present' && verdict.broken === undefined) {
    line(rosterHealthyLine(presetId, mounted), false)
  } else if (verdict.state === 'present') {
    line(`dsh-chapters: preset "${presetId}" is DECLARED BUT BROKEN — ${verdict.broken} — sessions choosing it will not compose. `
      + 'A preset row whose child plugin no longer resolves fails here; the plugin drops rows this host cannot import, '
      + `so this line means a package that resolves but will not activate — re-anchor the preset-chapters row against this host. Details: ${verdict.broken}`, true)
  } else if (verdict.state === 'absent') {
    line(`dsh-chapters: UNHEALTHY — preset "${presetId}" is NOT in the host roster (roster: ${verdict.rows.join(', ') || 'empty'}). `
      + `Every session whose log records it will refuse to open with agent-preset/not-found — the logs are intact; the composition is missing. `
      + `Remedy: ${rosterRemediation(presetId)}`, true)
  } else {
    line(`dsh-chapters: could not verify the preset roster (${verdict.error}) — treat chapter-form compaction as unconfirmed`, true)
  }
  return verdict
}

/**
 * The healthy boot line, in one place so the site can be TESTED against it (#355 docs audit).
 *
 * `operations/install.md` tells a user to compare their boot output with a quoted sample and treats any
 * difference as a named problem — which makes a drifted sample actively harmful. The line this plugin
 * prints carries a trailing clause (` — chapter-form compaction and continuations will compose`) and the
 * page showed the short form without it, so a correctly installed system looked wrong by the page's own
 * rule. The sample is now derived from this function by `tests/unit/roster-line-docs.test.ts`, so the two
 * cannot separate again — the same shape of fix as #351's recompute-the-table row: stop trusting that a
 * quoted string matches its source, and make a test fail when it does not.
 */
export const rosterHealthyLine = (presetId: string, mounted: string): string =>
  `dsh-chapters: preset "${presetId}" is in the host roster${mounted} — chapter-form compaction and continuations will compose`
/** One phrase describing what the host's inventory says about the preset's own rows.
 *  Never throws: an unavailable inventory must degrade the line, not the boot check. */
export async function describeMountedRows(presets: PresetRegistryLike | undefined, presetId: string): Promise<string> {
  try {
    const raw = await presets?.compositionInventory?.()
    const entry = inventoryEntry(raw, presetId)
    if (entry === undefined) return 'rows not reported by this host'
    const bad = unusableRows(entry)
    const total = (entry.rows ?? []).length
    return bad.length === 0
      ? `${total} mounted rows all active`
      : `${bad.length} of ${total} rows NOT active (${bad.join('; ')})`
  } catch (error) {
    return `rows unreadable (${String((error as Error)?.message ?? error)})`
  }
}

// ---------------------------------------------------------------- dev witness

async function witness(
  ctx: HostCtx,
  marker: string,
  preopened?: import('./store.ts').DomainLike,
  roster?: RosterVerdict,
): Promise<void> {
  const WITNESS_SESSION = 'dsh-chapters-witness'
  const out: Record<string, unknown> = { at: new Date().toISOString() }
  try {
    out.storageDomainPresent = ctx.get?.('storageDomain') !== undefined
    out.diagnostics = diagnosticStatusLine()
    // What this host's preset mechanism IS, and what the roster says about the
    // chapters preset. These two lines are the difference between "the preset files
    // are installed" (true, and meaningless on a declaration-row host) and "the
    // preset exists" — the only thing a session cares about.
    out.registryRegisters = typeof (ctx.get?.('agentPresets') as PresetRegistryLike | undefined)?.register === 'function'
    out.presetRoster = roster?.state ?? 'not-checked'
    out.presetRosterLine = await describeMountedRows(ctx.get?.('agentPresets') as PresetRegistryLike | undefined, CHAPTERS_PRESET_ID)
    // The roster says a preset is declared; the inventory says whether its rows are
    // actually active. A row that resolves but will not activate leaves the preset on
    // the menu and unusable, and only this distinction names it.
    const invRaw = await (ctx.get?.('agentPresets') as PresetRegistryLike | undefined)?.compositionInventory?.()?.catch?.(() => undefined)
    const inv = inventoryEntry(invRaw, CHAPTERS_PRESET_ID)
    if (inv !== undefined) {
      out.presetInventoryRows = (inv.rows ?? []).length
      out.presetUnusableRows = unusableRows(inv)
      if (inv.broken !== undefined) out.presetInventoryBroken = inv.broken
    }
    if (roster?.state === 'absent') out.presetRosterRows = roster.rows
    if (roster?.state === 'present' && roster.broken !== undefined) out.presetRosterBroken = roster.broken
    if (roster?.state === 'unknown') out.presetRosterError = roster.error
    const storageDomain = ctx.get?.('storageDomain') as { open: (s: unknown) => Promise<import('./store.ts').DomainLike>; get?: (n: string) => import('./store.ts').DomainLike | undefined }
    const store = preopened !== undefined ? makeDomainStore(preopened) : (await acquireChapterStore(storageDomain!)).store
    const prior = await store.get(WITNESS_SESSION)
    out.priorChapters = prior.chapters.length
    if (prior.chapters.length === 0) {
      const reserved = reserve(prior, 'witness@1', 1)
      const record: ChapterRecord = {
        number: reserved.numbers[0] ?? 1,
        path: `.dsh-chapters/${WITNESS_SESSION}/chapters/001-witness.md`,
        title: 'witness', summary: `first boot ${new Date().toISOString()}`,
        startSeq: 0, endSeq: 0, topics: [], messages: 0, sha256: '0'.repeat(64), estimatedTokens: 0, artifacts: [],
      }
      // #634: the witness row is re-PUT after creation — that is an update, so it
      // composes through mutate (the unguarded-put refusal would, and should, reject it).
      await store.mutate(WITNESS_SESSION, (row) => appendChapters(row, [record]))
    } else {
      await store.mutate(WITNESS_SESSION, (row) => ({ ...row, ...prior }))
    }
    out.storedChapters = (await store.get(WITNESS_SESSION)).chapters.length
  } catch (error) {
    out.error = String(error)
  }
  writeFileSync(marker, JSON.stringify(out, null, 2))
}
