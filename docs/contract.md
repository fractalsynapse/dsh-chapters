# DSH Plugin Contract

Verified against `examples/deepseek-harness` and the reference plugins. Every claim here cites a file
so it can be re-checked after an upgrade. **Nothing in this file is inferred.**

## Three Schema Systems

Conflating these is the top time-waster in this project.

| Declaring | Format | Import |
|---|---|---|
| Plugin `Config` | `Schema.object({...})` | `import Schema from '@deepseek-ai/schemastery'` — **default** |
| Tool `parameters` | plain declarative spec (`ParameterSchemaSpec`) | none; `defineTool` from `@deepseek-ai/dsh-tools` |
| Storage-domain records | zod | `import { z } from 'zod'` |

Plain objects are *required* for tool parameters and *rejected* for plugin config.

`import { z } from '@deepseek-ai/schemastery'` **does not exist** — 0 occurrences upstream versus 128
default imports. Copying the named form fails to build.

## Config

Shape copied from `examples/dsh-compact/src/index.ts:15,26-37`.

```ts
import Schema from '@deepseek-ai/schemastery'

export interface Config {
  continuationBudgetRatio: number
  chapterTokenTarget: number
  toolResultDeferFloorTokens: number
  artifactStoreRoot: string
  tocBulletBudgetTokens: number
  pressureSuggestionRatio: number
}

// Per-model, mirroring the host's `modelPolicies[]` — do NOT invent a flat project-wide ratio.
export const Config: Schema<Config> = Schema.object({
  compactAtRatio: Schema.number().default(0.90),               // host thresholdRatio, ours defaults higher
  continuationBudgetRatio: Schema.number().default(0.25),      // of the window REMAINING after the header
  chapterTokenTarget: Schema.number().default(8000),
  toolResultDeferFloorTokens: Schema.number().default(200),    // a floor, not the policy — see below
  artifactStoreRoot: Schema.string().default('.dsh-chapters'),
  tocBulletBudgetTokens: Schema.number().default(2000),
  pressureSuggestionRatio: Schema.number().default(0.75),
})
```

These are **defaults overridable per model**, matching the host's own `modelPolicies: z.array(modelPolicy)`
(`compaction-basic/src/index.ts:113`) — some models have huge windows, some have 32K, and one flat number
serves neither. Resolve the window with `ctx.llm.resolveModelInfo()` and keep our own keys alongside the
host's rather than shadowing them. Three notes on the defaults, so nobody trusts them as settled:

- `continuationBudgetRatio` is a share of **(window − system prompt tokens)**, never of the whole window.
  See `docs/architecture.md § Budgets`. Measure the header once per process generation and cache it.
- `toolResultDeferFloorTokens` is **a floor, not the policy.** The keep/defer decision belongs to the model
  (`toolResultOverrides` below); the floor exists only so trivial results stay inline without being
  itemized, keeping the chapter's narrative readable and the exception list sparse. The number is a guess
  to calibrate in Phase 1 — too high and meaningful short outputs get deferred, too low and chapters bloat.
- **One exception since 2026-09-19:** `toolResultArtifactTokens` IS a policy — a hard band for results too
  large to be reasoning context at all (see architecture.md's arrival-time amendment). It intercepts at
  the tail node before the next request composes (the pruner's mid-history rewrite is NOT this); the
  model still judges everything below the floor, at archive time, exactly as before. Queries go through
  `chapters_artifact` (toc | search | read), which is read-only and store-contained by construction.
- There is deliberately **no maximum.** Deferral is a judgement with a size floor; over-sized output is
  caught by the continuation budget and by the chapter split signal, both of which refuse or report rather
  than silently clip.

Note `forkThresholdRatio` from earlier drafts is renamed to `pressureSuggestionRatio`: with the reordered
plan it gates a *suggestion*, not an action.

## Entry Point

```ts
export const name = 'dsh-chapters'          // must match package.json and cordis.patch.yml
export const inject = [/* service names */]
export const Config: Schema<Config> = …
export function apply(ctx: Context, config: Config) { … }
```

## Services (`inject`)

`dsh-session-fork/src/index.ts:161` shows the full menu: `commands`, `storageDomain`, `sessions`,
`sessionPersistence`, `sessionQuery`, `agents`, `tokenMeter`, `llm`, `sessionController`, `connection`,
`tools`, `systemPrompt`.

Ours, minimal and honest:

```ts
export const inject = [
  'sessions', 'sessionPersistence', 'sessionQuery', 'storageDomain',
  'agents', 'tokenMeter', 'llm', 'tools',
]
```

- `agents` — `ctx.agents.create`, the continuation primitive. **The load-bearing one.**
- `storageDomain` — chain registry.
- `sessionQuery` — `observeSession` for the calling agent's own log and preset projection, plus the
  durable reads for **other** sessions (see § Durable reads — the verbs are not interchangeable).
- `tokenMeter` — pressure math and the continuation budget preflight.
- **`systemPrompt` is excluded on purpose** (invariant 3).
- Add `commands` at the UI/CLI trigger phase; `connection` / `sessionController` only if a create path
  turns out to need the client RPC round-trip.

Declare only what you use — `dsh-compact` gets by on `inject = ["commands"]`.

## Durable reads — `sessionQuery` verbs are NOT interchangeable

Measured 2026-10-22 against host `0.2.0-rc.2` while root-causing #58. The rule this section exists to
enforce: **measure a host verb's payload *shape*, not its presence.** The (removed) subagent-end probe's
finding 5 recorded `{count, types}` from `listEvents`, saw 10 plausible event types, wrote "returned the
full durable log", and the whole of door 5 was built on that. The types were real; the payloads were not
there at all.

| verb | returns | safe as an archive input? |
|---|---|---|
| `listEvents(sessionId)` | `SessionEventRecord[]` = `{sessionId, seq, type, time, surface}` — **no `data`** | **No.** Types and seqs only: a metadata index. |
| `readSession(sessionId)` | `{session: structuredClone(header), inheritedEventCount, events: snapshotSessionEvent(e)[]}` | **Yes**, and it carries the header too — one call, so no `listSessions()` scan. |
| `readSurface(sessionId)` | cloned header + `currentSurfaceEvents` (folded surface, snapshot-detached) | Yes for surface work; it is *folded*, so it is not the whole log. |
| `filterEvents(sessionId, filters)` | semantic event documents | No — search documents, not events. |

File:line (host install, `/home/adrian/node_modules/@deepseek-ai/dsh-session-query/`):
`lib/index.js:1141` `async listEvents(sessionId) { return eventRecords(sessionId, (await this._corpus.load(sessionId)).events) }`
→ `:845-847` `eventRecords` → `analyzeEventLog(sessionId, events).records`, built at `:966-973` as
`records: events.map((event) => ({ sessionId, seq: event.seq, type: event.type, time: event.time, surface: … }))`.
Published type: `lib/types/types.d.ts:43-54` (`interface SessionEventRecord` — the doc comment says
*"Lightweight metadata for one event"*, which is the sentence the spike skipped).
`lib/index.js:1079-1087` `readSession` → `events: loaded.events.map(snapshotSessionEvent)`;
`snapshotSessionEvent = adoptSessionEvent(structuredClone(event))` at
`@deepseek-ai/dsh-session/lib/index.js:1106-1108`, i.e. a **validated, payload-bearing** clone.

Read the header, never infer it: `readSession().session` is the kernel's own `SessionHeader` clone, so
`origin` / `parentSession` / `agentPreset` / `cwd` come from the same observation as the bytes being
archived — which is what door 5's gate needs (#58). The header is *recorded* on the child's own row
(`subagent`/`parentSession` frontmatter), not used to re-link the tree — see docs/architecture.md
§ The archive moments for why `linkChild` was measured and rejected.

And the host's own teardown ordering, which decides **which** arm runs:
`@deepseek-ai/dsh-subagent/lib/index.js:1240-1250` (continuable) — `flushFinalState` →
`await activation.handle.dispose()` → `resident.delete(childId)` → `observer.settle(failure)`, and
`settle` is what emits `subagent/end` (`:317-324`). `observeRun` (one-shot, `:296-306`) emits earlier,
before disposal. So a continuable child's live handle is **always** gone at settlement: the durable arm
is the only arm for it, and the fast path is the only arm for one-shot children. Both must be tested;
one measurement of one mode is what #58 is.

`SessionEventLike.data` is therefore **required** in `src/types.ts` (was optional). Optionality is the
reason a `listEvents` record passed as `SessionEventLike[]` type-checked, and the renderer's
`ev.data ?? {}` then made a hollow chapter legal instead of failing to compile.

## Tools

`defineTool` at `packages/core/tools/src/schema.ts:545`:
`defineTool<const S extends ParameterSchemaSpec, const O extends ValueSchemaSpec>(...)`.

**`output` is mandatory** on every `ToolDefinition` — the `O` — and needs `{ schema, render }`. Idiom
from `dsh-session-fork/src/tools.ts:110-121`:

```ts
function jsonOutput<T>(schema: ValueSchemaSpec) {
  return { schema, render: (_args: unknown, value: T) => [{ type: 'text', text: JSON.stringify(value) }] }
}
```

Definitions (names pending the rename decision — see `docs/architecture.md § Naming`):

```ts
const chaptersContinue = defineTool({
  name: 'chapters_continue',
  description:
    'Archive this conversation as Markdown chapters and open a new session that starts from their '
    + 'table of contents. This session is left untouched. Supply event ranges, not text.',
  parameters: {
    title:       { type: 'string', required: true, description: 'Name for the continued session.' },
    handoffNote: { type: 'string', required: true, description: 'State of play: what was in progress, decisions held, next step. It reaches the child whole — never clipped.' },
    chapters: {
      type: 'array', required: true,
      description: 'Ranges ascending by startSeq, non-overlapping, all <= archiveCeiling, covering every event below the ceiling.',
    },
  },
  output: jsonOutput(CHAPTERS_CONTINUE_RESULT),
  async execute(args, exec) {
    // caller agent from `exec`; refuse cleanly when absent
  },
})
```

Register **in-realm** (#330, 0.2.32): the eight chapters tools and the three continuation door commands
(`/chapters-fork`, `/chapters-continue`, `/chapters-save`) mount through a `chapters-tools` row
(`@fractalsynapse/dsh-chapters/tools-row`) inside the `preset-chapters` composition — the same seam the host's
own `dsh-tool-fs` and `dsh-tool-subagent` rows use — and the host plane registers none of them.
`/chapters-repair` and `/chapters-restore` stay on the host plane: they are operator surfaces that must
reach a broken chapters archive from any session, and human command text is not model-visible. The measured
host fact that forced the move: a tool registered on the **host plane** rides EVERY session's request
whatever preset it composes (the #319 diagnostics found the `chapters_*` schemas in `agentPreset: "standard"`
headers while the chapters persona suffix was absent). The old call-site precedent
(`dsh-session-fork/src/index.ts:786`, host-side `ctx.tools.register`) predates that measurement and is NOT
the model for per-preset tools.

Prose rule (#330, per AGENTS § The Model Never Measures Its Context): a tool/parameter description
is agent-visible text in every session that mounts it — it states what the tool does to the archive,
never a quantity about the model's own context. No `description` may name the model's context window,
its fill, or token estimates of the live session; `scripts/prompt-anchor.mjs` treats these literals as
prompt bytes, and `tests/unit/no-pressure-language.test.ts` refuses pressure vocabulary in them.

## LLM Calls

Segmentation and summaries go through **`ctx.llm.stream()`** — the concrete method, not `ctx.llm`
generically. Window sizes via `ctx.llm.resolveModelInfo(provider, model, signal)`.

The cache-friendly pattern — a stream call reusing the conversation's own system prompt as its prefix —
is at `packages/compaction/compaction-basic/src/index.ts:225,290`. Copy that for segmentation so the
pass is served from cache.

## Session Creation

**Never** `ctx.sessions.fork(...)`. *(Corrected by Phase 0 measurement — an earlier draft of this file
claimed the method was client-only. It is not.)* `ctx.sessions` does expose `fork`, `_forkSeed` and
`_resolveForkSource` host-side; calling `fork` from a plugin is refused:

> `session fork is owned by session-controller; ambient plugin access is denied`

So the prohibition holds for a better reason than we stated: the copy-the-log path is capability-gated
away from plugins, and the kernel handler seeds with
`commands.ts:260` → `seed: source.events.slice(0, cut)` (invariant 2). Do not go looking for a way
through the gate — `agents.create` is the sanctioned seam.

Ours — `seed` is optional per `packages/core/agent/src/index.ts:95`
(`readonly seed?: readonly SessionEvent[]`); the multi-event and one-event seed contracts are measured
in the removed probe record (Git history; `spikes/` was removed in #776). **Phase 0b rewrote this call**:
`agents.create`
composes NO preset — `meta.agentPreset` is a durable label only (r15: child first request 974 tokens,
`tools: 0`, a tool-less agent that cannot `read` its own chapters). Composition goes through the `setup`
callback exactly as session-controller's `composeAgent` does it
(`api/session-controller/src/agent.ts:377-390`; the service itself says so at
`preset/agent-presets/src/index.ts:221`):

```ts
ctx.agents.create({
  sessionId: newId,
  // #319 part 2: the TOC notice is AUTHORED as the child's first turn, never seeded. The seed
  // carries synthetic STATE events only — today `plan/mode`, and only for an eligible
  // continuation — so the normal seed is EMPTY. The kernel admits `seed[i]` only when
  // `seed[i].seq === i` ("seed must be contiguous from 0", dsh-session lib/index.js:1330), so a
  // lone state event is seq **0**, not seq 1. Invariant 2 constrains what the seed may contain
  // (nothing from the parent's log), not how many events it holds.
  seed: [...modeEvents],                       // contiguous from seq 0, or empty
  inheritedEventCount: 0,
  meta: { cwd: parentCwd, agentPreset: presetId },
  agentOptions: ctx.get('agentDefaultModel').currentSelection(),
  setup: async (agentCtx) => { await ctx.get('agentPresets').mount(agentCtx, presetId) },
})
// then attach to the parent's workspace (r6 lesson: unattached sessions list nowhere)
```

Without `agentOptions` every turn dies pre-provider (`{{model}}` no value, r10); without `setup` the
child has no tools (r15); with both, r16 measured the real composed head: 13,315 tokens / 27 tools.
Carry over from `dsh-session-fork`: `src/vendor/fork.ts` (`forkWorkspace`, `composeAgent`,
`readSessionState`) already follows this shape. `branch.ts:10-14` warns that kernel `SessionStore.fork`
yields fiber-scoped sessions evicted from the sidebar — `agents.create` is the only durable, listed,
resumable route. *(Phase 0 confirmed: durable, listed, resumable, byte-identical across a kill.)*

Keep `anchoredBoundaryOf` (`vendor/fork.ts:213`) with its role changed: it yields the **archive ceiling**
(`boundarySeq`, `cut`) for *what to render*, never for seeding.

Notice event shape — built and vocabulary-pinned by `src/notice.ts` (+ `test/notice.test.ts`, + the
v4 admission rows in `tests/unit/host-seed-contract.test.ts`): one `user/message`, `surfaceOp: 'append'`,
at `seq = 0`, `source { kind: 'plugin:dsh-chapters', form: 'snapshot', sections: [{ name: 'chapters:toc', text }] }`
— **producer-owned kind, no `plugin` field**. Session format v4 (host 0.2.x, measured 2026-10-18 on
`0.2.0-rc.2`) retired the bare `kind: 'plugin'` wrapper: persistence-row admission refuses it with
`format v4 message requires a producer-owned source kind`
(`@deepseek-ai/dsh-session-format-v3-to-v4` `lib/index.js:126`; also
`dsh-session-persistence-jsonl/lib/worker.cjs:10902`). The v3→v4 migration's own
`rewritePluginSource` does exactly what we now emit: "kind is the producer's own kind and whose
`plugin` field is dropped". Continuity validation in `Session.create`
requires the seq to be the next contiguous seed position (rejection message measured in r5).

## Compaction Engine Integration (Phase 0b)

The subclass seam, with everything measured by rounds 12-17 (sources: the installed
`@deepseek-ai/dsh-compaction-basic@0.1.5-rc.2`; same tree in `examples/deepseek-harness`):

- `class X extends BasicCompactionEngine` (`export default` it; the loader mounts class plugins directly)
  and override `protected summarize(input, agent, signal?)` — the **sole** customization hook; `compactRegion`,
  `compactIfNeeded`, `compactNow` stay inherited. Subclassing inherits `static inject
  = ['llm','tokenMeter','sessions']` — extend it or `ctx.agents` throws *cannot get property "agents" without
  inject* (r12 crash).
- Deterministic summaries use the unmarked `SummaryResult` branch: `{ summary, provider, model }` with
  **no `llmStreamCall`** — the union explicitly admits "template, remote, or other summarizer"
  (`compaction-basic/src/summarizer.ts:100-106`); the durable `compaction/summary` schema matches
  (`compaction/src/types.ts`). Omit `usage` — its absence is the zero-token record (r12 verified).
- `summarize()` gets content, not seqs: `SummarizationInput = { tools?, messages }` where messages are the
  system head (when present) + the region's derived messages (`region.ts:545`). Correlate chapter files
  to ranges **post-commit** from `CompactionResult.shadowedSeqs` / the `compaction/summary` event — and
  remember the manual path calls `compactSurfaceRegion` directly (`index.ts:382`), so overriding
  `compactRegion` sees only the automatic paths.
- The kernel enforces the transaction: `compaction/start` lock, `SurfaceChangedError` → `changed`,
  shrink floor `framed ≥ priced` → refuse (`code='summary'`, r12), replacement `user/message` carries
  `source { kind: 'plugin', plugin: 'compact', compactionId }` — a NEW vocabulary member to pin against
  (our notices use `plugin: 'dsh-chapters'`; the checkpoint's is the host's own).
- Config: `retainRatio ∈ (0, 1]` (rc.2 validates; boot dies), `retainTokens ≥ 0`, `retainRatio <
  thresholdRatio`, `modelPolicies[]` per exact target, `auto` default true. Mounting shape per
  `docs/host-compaction-seam.md`: OUR row goes inside a preset's `cordis:group` realm
  (`isolate: { compaction: true }`), where `ctx.get('toolResultPruner')` also resolves in-realm —
  the standard preset deliberately mounts basic + command-compact + pruner as one group.
- Cross-copy identity rules (we ship our own `0.1.5-rc.2` deps; the host runs its copies):
  `ctx.get('compaction')` returns the host's receiver proxy — property reads work, `=== this` never
  (r12); duplicate provision of `compaction` on one plane fails boot loudly (r14); a host-plane
  `command-compact` does not classify OUR `ManualCompactionError` (different class objects) — put the
  command in our own realm rows or ship our command (r12 §J).

### Mounting shape, measured (stages 0-3)

- Realm rows resolve **subpath exports**: `name: dsh-chapters/engine` →
  `exports["./engine"]` (r18). Host-plane mounting is the wrong shape (double-fire
  with preset realms; the kernel's duplicate guard is same-plane only).
- The loader passes row config to constructors **unstripped**, and the base's
  `resolveConfig` **rejects unknown keys at runtime** (`BasicCompactionConfig:
  unknown key "artifactStoreRoot"`, r18) — peel engine-specific keys in the
  subclass constructor before `super(ctx, baseConfig)`.
- Preset delivery: the plugin registers the `chapters` declaration row at activation
  (`src/preset.ts` -> `ctx.get('agentPresets').register(...)`). The old copy of
  `presets/chapters/` into `$DSH_HOME/.agent-presets/` is GONE with the 0.2.0 support
  floor; the section "Presets are declaration rows" records why the row is not a shipped
  patch layer (`!!js` evaluates `disabled` before services mount, and an array
  `dsh.bundle.patch` throws on a pre-0.1.7 host). Related: profile `!!js` reaches
  `dshHomePath`/`process` but NOT `require` (r20 boot-killer).
- `ctx.logger` output is invisible to headless `dsh web` (r19); engine failures
  mirror to `$DSH_CHAPTERS_ENGINE_ERRORS` when set. Engine finalization runs on
  BOTH the success and rejection paths of `compactIfNeeded`/`compactNow` — the
  retry loop can commit then throw, and success-path-only finalization strands
  committed records (measured: 3 plans / 1 finalized / no errors).
- `@deepseek-ai/dsh-home-paths` exports `dshHomePath(...segments)` — the sanctioned
  way to reach `$DSH_HOME` from plugin code (host rc.2 line).

### Preset row health: what the boot line can and cannot say (#339, documented late — #361 shipped it without this)

The plugin registers `preset-chapters` as a declaration row, then asks the **host's own roster** whether the
preset actually exists, and asks the **preset registry's composition inventory** how its mounted rows are
doing. Those are three different facts and the line states the third only when the first two allow it.

| line (exact) | meaning |
| --- | --- |
| `preset "chapters" registered as a declaration row` | the row was accepted by this host |
| `preset "chapters" is in the host roster — N mounted rows all active — chapter-form compaction and continuations will compose` | present, and every mounted row reports a usable state |
| `preset "chapters" is DECLARED BUT BROKEN — …` | the row resolves but a child will not activate; sessions choosing it will not compose |
| `UNHEALTHY — preset "chapters" is NOT in the host roster (roster: …)` | the composition is missing: existing sessions refuse to open with `agent-preset/not-found` while their logs stay intact |
| `could not verify the preset roster (…)` | the check itself failed; **treat chapter-form compaction as unconfirmed** — this is not a pass |

**`N mounted rows all active` is a claim, and until #361 it could not be false.** `unusableRows` compared
cordis' `fiberState` — a **number** — against the string `'active'`, so every row looked healthy under every
condition, including the week two `chapters` sessions were being compacted by a foreign engine. The number is
read as a number now. Treat the sentence as evidence: it can say `K of N rows NOT active (…)` when it means
it, and `rows not reported by this host` / `rows unreadable (…)` when the inventory is unavailable — which is
**not** the same as "all active", and is printed as its own phrase so a reader cannot conflate them.

Two consequences worth stating because they are the failure modes this line exists to prevent:

- **Presence is not activation, and activation is not usefulness.** A preset can be in the roster with every
  row active and still be served by another engine's compaction; the ownership witness (#360,
  `realm:engine:provenance` plus the `/chapters-status` provenance lines) is the check for *that*, and no
  boot line substitutes for it.
- **A degraded check never prints the healthy wording.** Missing inventory, an exception, or a non-numeric
  state each produce their own text. The reason is #339 exactly: a check that falls back to the success
  string is worse than no check, because it is read and believed.

This section was written twelve rounds after #361 changed the behaviour, which is a missed
documentation-first step: the code change shipped with tests and no contract, and the only place the
behaviour was described was the install page's sample output — a sample that, at the time, was itself the
symptom. Recorded here so the omission is closed rather than inherited, and noted in #355's process findings.

## Goal budgets without the model — the seam, and the two things it does NOT include (#138, measured against the pinned host bytes 2026-11-19)

The question #138 asked is how a deterministic journey can bound goal rounds when a round is itself
a turn and every turn ends (so the count at any click moment is machine latency). The measured answer:

- **The seam exists, service-level**: `dsh-goal`'s `create(agent, { objective, maxGoalRounds })`
  carries the budget directly — no model involved. Our plugin uses it at birth (`#349` re-arm:
  `goalRearmDecision` → `ctx.get('goals').create(agent, { objective, maxGoalRounds })`; the live
  witness is the continuation child whose durable `goal/change` row carries `cap 256`, and the
  deterministic witness is the tools row pinning the cap on the captured call).
- **The `/goal` COMMAND does not have it**: `dsh-command-goal` calls `ctx.goals.create(invocation.agent,
  { objective })` — full stop (`lib/index.js:131,138`). A rounds argument on the slash command is a
  host-side feature; recording it here is the whole of what our side can ship.
- **`maxGoalRounds: 1` via a config pin is not a bound, it is a disappearance**: exhaustion puts the
  phase at `blocked`, and the host GoalBar renders NOTHING for blocked/complete
  (`GoalBar.tsx:85-86`) — the armed-but-resting state #138's title names does not exist host-side.
  Budget 2 is the smallest count that can be *observed* at all (one round executes, the strip still
  shows phase `active` between rounds), and "between" is where the race lives, so no tape may depend
  on it — which is why every goal claim in this repo runs live-only under a wall-clock bound
  (`prompt-goal-live`), never against a tape. The acceptance that "an armed goal has no rest state"
  stands as a host-side gap, recorded, not ours to fix.

## Lineage: Kernel Fields We Must Not Lean On

`SessionHeader` (`packages/core/session/src/types.ts:93-122`) carries `version`, `id`, `createdAt`,
`cwd`, `parentSession`, `isSeeded`, `origin`, `delegationDepth` — and **no system prompt or tool
schemas**.

- `isSeeded` means "contains a fork-inherited event prefix"; our one-event synthetic seed is not that.
- `parentSession` is documented upstream as *seed lineage*. **DSH amendment (maintainer decision
  2026-11-19, #397): our birth seam sets it to the TRUE parent on every child it creates** —
  `chapters_continue`/`chapters_fork` name the caller session; `chapters-restore` names the TARGET it
  was born from. The relationship is real, so naming it in the kernel header is durable lineage the
  child can read without our registry. The prohibition stands for every other writer: never claim a
  parent that did not birth you.
- The storage-domain registry REMAINS the ancestry authority for children born before the amendment
  (they carry no header field), and the seventh archive moment reads header-first with registry
  fallback (`shouldForceChildArchive`). A header-parented child may appear differently in the web
  UI's branch graph (host-scope, unmeasured here); the chain/manifest view stays this plugin's job.
- The header being composed per request from the preset plus plugin contributions is *why* invariant 3
  holds, and why cache validity is per-process-generation: a restart or config edit recomposes it for
  everyone.

## Storage Domain Registry

Precedent verbatim: `examples/dsh-session-fork/src/store.ts:36-43`.

```ts
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

const chapterRecord = z.object({
  id: z.string(),                     // `${authorSession}/${n}`
  authorSession: z.string(),          // keying by creator, not by a linear chain
  path: z.string(),
  startSeq: z.number().int().nonnegative(),
  endSeq: z.number().int().nonnegative(),
  sha256: z.string(),                 // integrity: verified before citing
  tokens: z.number().int().nonnegative(),
  summary: z.string(),
  createdAt: z.string(),
})

const sessionState = z.object({
  parentSession: z.string().nullable(),
  rootSession: z.string(),
  nextChapterNumber: z.number().int().nonnegative(),
  chapters: z.array(chapterRecord),
})

export const chapterDomainSpec = defineDomain({
  name: 'dsh_chapters',
  version: 0,
  tables: { sessions: domainTable<string, SessionState>(sessionState) },
})
```

Open with `ctx.storageDomain.open(spec)` → `table(name).get/put/entries/size`. `put` reaches backend
durability before resolving, so a resolved save survives restart. Backend is JSON under
`~/.dsh/storages`.

## Chapter File Format: Markdown + Frontmatter, Not XML

Decision with reasoning in `docs/architecture.md § File Format`. Short form: `.md` with YAML frontmatter.

```markdown
---
chapter: "003-database-schema"
title: "Database Schema"
session: 01HTZ6Q8K3
root: 01HTAB12CD7
seqRange: [184, 231]
sha256: 6d59…
tokens: 7420
generatedAt: 2026-09-15T17:22:04Z
artifacts: 2
---

# Database Schema

**User:** Let's design the user table…
```

Frontmatter carries every machine-queriable fact a parser would want. The body stays token-dense prose.
The `read` tool returns both; the harness's own skill loader uses this same frontmatter-plus-body idiom,
so it is an established convention here. **Do not convert chapters to XML** — see
`docs/architecture.md § File Format` for the full rationale and the one case that would reopen it.

## Packaging

`cordis.patch.yml` is required for the bundle to mount — a one-entry list that `insert`s the package by
name (compare `examples/dsh-session-fork/cordis.patch.yml`). Its `name` must match `package.json`. In
`package.json` the patch appears in **three** places:

```jsonc
"main": "lib/index.js",
"exports": { ".": {…}, "./cordis.patch.yml": "./cordis.patch.yml", "./package.json": "./package.json" },
"files": ["lib", "cordis.patch.yml"],
"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
```

Entry `apply(ctx, config)`. Build with `tsc -p tsconfig.json` and **build before installing**. A client
UI (later phase) additionally needs `dsh.client` and a `tsdown.client.config.ts` — see
`dsh-session-fork/package.json` for the shape.

### An armed goal has no rest state — measured, with the lines that prove it

Verified while trying to make a goal-bearing tape leg deterministic (#138). The round driver gates on
`phase === 'active' && activation === 'armed'` plus agent idleness
(`@deepseek-ai/dsh-goal-round-driver` `src/index.ts:105-117`), and a round is itself a turn — so every round ends, and
the next is scheduled. There is no moment in which an armed goal is also at rest:

- **spending the budget ends the goal.** At `:182-188`, `roundsStarted >= maxGoalRounds` calls
  `ctx.goals.block(agent, ref, { code: 'round-limit', message: 'Goal reached its configured limit of N rounds.' })`.
- **the strip then disappears.** `@deepseek-ai/dsh-client-ui-goal` `GoalBar.tsx:85-86`: *"Loading, absent, and complete
  goals have no strip at all"*, and the guard excludes blocked/complete. So the control a test wants to observe
  (`Pause goal` → `Resume goal`) is not rendered in the state the budget produces.
- **the per-goal budget is a plugin argument, not a user one.** `ctx.goals.create(agent, { objective, maxGoalRounds })`
  (`@deepseek-ai/dsh-goal` `src/index.ts:303`, `types.ts:28-30`) — the human `/goal` command passes no budget
  (`dsh-command-goal` usage is `goal <objective>, /goal clear`; `command-goal/src/index.ts:150` calls `create` without
  one), so the default 256 applies.

Consequences for this repo, both measured: a goal-bearing tape leg agrees with a runner only while the runner's latency
happens to reproduce the capture's round count (staging's `prompt` leg failed twice on docs-only pushes:
`MISS tape=prompt entries=23 storedCandidates: []`, runs 40697174778 / 40706037817); and bounding the budget to 1 makes
the goal vanish before a leg can act on it (17-entry tape, `Round: 1/`, no second round, `the host goal bar appears once
a goal exists`). Upstream's own test fixture takes the third path — create then `ctx.goals.disarm(agent)`, noting
*"An armed goal makes the shipped goal-round-driver start a round at idle, racing the test driver's disposal"* — which
is the disarmed state, not the armed one a displacement claim needs.

What is needed to test this in a tape: a way to open an **armed** goal whose driver will not fire until released, or a
non-terminal exhausted state that still renders the control (#138). Until then the goal/suggestion interplay is
verified live under a wall-clock bound (`tests/e2e/prompt-goal-live.spec.ts`), not by the model-free acceptance job.

### A profile patch may not re-declare a host plugin's row — measured on 0.2.0-rc.2

`profiles/web/cordis.patch.yml` layers by row `id`, and the rig relies on that for its **own** rows
(`preset-chapters`, `agent-preset-registry`, `llm-pi-ai`, `agent-default-model`, `llm-gate`,
`fetch-timeouts`). Copying that trick onto a row that belongs to the installed bundle is not neutral. Three variants,
each run against an unchanged spec and corpus so the only variable was the patch:

| profile patch | result |
|---|---|
| `- id: goal` + `config: { defaultMaxGoalRounds: 1 }` | the `goal` plugin stops working: `/goal` creates no goal, so `[data-goal-bar]` never renders |
| `- id: goal` with **no** config | every test passes, but the boot issues a request no tape has: `MISS tape=prompt entries=23 messages=1 closest=0000.json` — at the FIRST message, before any goal exists |
| no `goal` row in the profile patch | clean run (`5 passed`, rc 0) |

Read it as: duplicating a host row changes the mounted plugin set (extra registration → an extra request), and adding a
`config:` block to that duplicate replaces the base row rather than merging into it, taking the plugin's real config
surface with it. So the patch is a way to configure **rows you own**, not a way to reach into a host plugin's settings.
The concrete consequence: `@deepseek-ai/dsh-goal` does export
`config = z.object({ defaultMaxGoalRounds: z.number().default(256) })` and `resolveCreateGoal(request,
defaultMaxGoalRounds)` honors it, but no boot can pin it from the profile — which is why goal-round bounding is a host
ask (#138) and not a rig bug to fix.

### Presets are declaration rows now (host ≥ 0.1.7-alpha.1) — measured, with the incident

**Capability edges as EXECUTED by the host matrix (#443, sweep 2026-11-20, per-version isolated
installs, strict compose = durable header `agentPreset="chapters"`):** 0.1.6-alpha.1 cannot boot
the rig profile at all (legacy tree abort — `fail-boot`); 0.1.6-alpha.2 boots and the plugin's own
`unsupported` line fires, sessions never compose (`fail-unsupported`); 0.1.7-rc.2 COMPOSES — the
capability floor in this section's heading is real, and the SUPPORT floor (0.2.0) is a policy
choice, now with data; every published 0.2.0-rc.1 → 0.2.1-rc.5 composes (12/12 pass); the whole
**0.2.2 series (alpha.2 → rc.5) is RED** — alpha.2 inside the host's own registration
(`Cannot read properties of undefined (reading 'parent')`), alpha.3 onward
`tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started`.
Both causes and the compose symptom (the #437 `new-session click never set dsh.sessions.current`)
are attributed verbatim in the record at `docs/verify.md`; tracked in the follow-up issue (#445).
**Dated correction (2026-12-12, #745): that sentence is the 2026-11-20 sweep's measurement, and it
stood for two days.** The post-#445 re-runs (verify.md, 2026-11-22, Flights 4–5) compose
**0.2.2-alpha.3 → rc.5 GREEN**; only alpha.2 stays red (the host's own `impl.fiber` prerelease typo,
#445/#553 — a declared-dead pin, tolerated at run level since #731). Every receipt since — including
the Dec 11 nightly's 0.2.2-rc.4/rc.5 cells (unit + integration + compose) — keeps them green. The
standing truth is the README `<!-- versions -->` table and the `matrix-verdicts/` receipts, refreshed
nightly; this paragraph is the Nov 20 measurement preserved as history, not the support claim.
**Maintainer decision 2026-11-20 (#446): the support floor stays 0.2.0 and 0.1.* is DEPRECATED**
(the project started on it; the matrix evidence that 0.1.7-rc.2 technically composes is kept as
history, not as a support claim). Cells below 0.2.0 are controls for one-off runs only — the
nightly block is 0.2.0 and up, one source: `SUPPORT_FLOOR` in `tests/e2e/host-matrix-support.ts`.

A user preset used to be a directory `$DSH_HOME/.agent-presets/<id>/` holding `preset.yml` +
`agent.cordis.yml`. The host's own migration note is blunt: *"Nothing reads that directory any more."*
(`@deepseek-ai/dsh-agent-preset/skills/editing-cordis-compositions/SKILL.md`). A preset is now an
`@deepseek-ai/dsh-agent-preset` **declaration row** (`config: {id, name?, description?, order, plugins}`;
`dsh-agent-preset/lib/index.js:13-20`) carried by a patch layer, and `AgentPresetRegistry.register()` is
fed only by such rows (`dsh-agent-preset-registry/lib/index.js:470`, installed 0.2.0-rc.2). Nothing
crashes when a plugin misses this: the bundle boots, its tools register, Settings says "enabled and
running", the preset is simply absent — and a session's preset id is **durable state** (`resumeObserved()`
→ `presets.resolve(id)`, `dsh-api-session-controller/lib/index.js:404`, `:364`; `resolve()` throws
`agent-preset/not-found`, `dsh-agent-preset-registry/lib/index.js:596`), so every chapters session refuses
to OPEN while its log sits there intact.

**This bundle DOES ship the row — in its one existing patch layer, with our own row module.**
`cordis.patch.yml` ends with `- insert: [{id: preset-chapters, name: '@fractalsynapse/dsh-chapters/preset',
config: <the preset definition>}]`, so the preset is an ordinary Loader entry: visible in the plugin
list and `dsh --dump-default-config`, overridable or disable-able from a profile patch, positioned by
`config.order`. The row module (`src/preset.ts`) mirrors `@deepseek-ai/dsh-agent-preset`'s plugin line
for line and adds the pruning described below. Why not the host package directly, measured on the
0.1.5-rc.1 closure and on 0.2.0-rc.2:

- `dsh.bundle.patch` as an **array** (what a second layer requires) dies at profile load on a pre-0.1.7
  host: `TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received an
  instance of Array` (`dsh-app-boot/lib/index.js:853`, `join(packageDir, declared)`). Array support and
  declaration rows arrive in the SAME release, 0.1.7-alpha.1 — so one layer, still a string, is both
  enough and the only boot-safe shape.
- a row naming `@deepseek-ai/dsh-agent-preset` in ANY layer a legacy host reads aborts its plugin tree:
  `plugin tree failed to load: … failed to import loader entry … Cannot find package` (the package is
  first published at 0.1.7-alpha.1). A row naming our own module resolves wherever our package runs.
- **`disabled: !!js` cannot capability-gate a root row**: the Loader evaluates `disabled` before services
  are mounted (`cordis-plugin-loader/lib/index.js:348` → `with (ctx) { eval(expr) }`), so
  `get('agentPresets')?.register === undefined` is true on the MODERN host too and the row never
  registers — measured (`preset-v2 … failed to import`, roster without it, while the same row with
  `disabled: !!js false` registered normally). Bare `get(...)` also throws there; only `ctx` is bound.
- and the row must be *ours* anyway for the reason below: it is the one place that can drop a child the
  host cannot load before the mount is attempted.

Three consequences of reading the registry rather than the filesystem:

- **A row that does not resolve is dropped, never mounted.** `mountPreset` throws if ANY enabled row failed
  (`dsh-agent-preset-registry/lib/index.js:272`), the registry stores it as `record.broken` (`:541`), and
  `retain()` then refuses with `agent-preset/invalid` (`:651`) — so one stale row makes the whole preset
  unusable, which is the same user-visible failure as a missing preset. Measured on 0.2.0-rc.2 with a row
  for `@deepseek-ai/dsh-tool-schedule` (published only from 0.2.1-alpha.1):
  `preset "chapters" is DECLARED BUT BROKEN — tool-schedule …: never started`. `pruneResolvableRows`
  (`src/preset.ts`) drops such rows and NAMES them in the mount line; `resolvableFromThisPackage` is the
  probe, asked with the row's full specifier so a lost subpath export is caught too.
- **A held disposer, not an effect.** `register()` returns an unregister disposer, and wiring it through
  `ctx.effect` un-registers the preset the moment our activation finishes — measured: `register()`
  succeeded while the roster came back WITHOUT `chapters`. The same apply-fiber trap bit the storage
  domain in r35. The disposer is held in a module array instead.
- **The roster is the health check, and it must be asked after activation.** The registry re-audits a mount
  by awaiting the settled loader tree (`:562`), and its doc says callers "must not run inside a Host row's
  own activation, which the settlement would wait on". So `reportPresetRoster()` runs deferred, and
  `compositionInventory()` rows say which mounted rows are actually `active` — `broken` alone hides a row
  that resolved but never started.

Rows are renamed and dropped between host versions, so re-anchor `src/preset.ts` against the installed
host's own `@deepseek-ai/dsh-web-app/presets/standard.patch.yml` after an upgrade. Measured drift across
the five published versions (rc.1, rc.2, alpha.1, alpha.2, alpha.4): alpha.1 ADDS `dsh-time-context` +
`dsh-tool-schedule` + `toolFilter.deny[schedule_*]`; alpha.2 DROPS the persona `suffix` (with its
`{{cwd}}`), `backgroundMode`, and the other subagent-provider rows (named in `cordis.patch.yml`, which stays the source of truth for what the host actually ships); alpha.4 rewrites the plan-mode
sentence, drops `toolFilter`, adds `dsh-plugin-market`. rc.1 and rc.2 are byte-identical.
`tests/unit/preset-declaration.test.ts` is what turns the next rename into a red row instead of a broken
user session — and it pins that `dsh.bundle.patch` is still a string.

- **Prompt variables are a closed set, and violating them throws per turn, not at boot.** `dsh-agent-loop`
  registers `provider`/`model`/`cwd` through 0.2.0-rc.2 (`lib/index.js:1564-1566`) and only `provider` and
  `model` from 0.2.1-alpha.2 (`:1591-1592`); `interpolate()` rejects any other reference with `prompt
  variable "{{x}}" has no value for this assembly` (`dsh-system-prompt/lib/index.js:171`). There is no
  `{{cwd}}` worth writing: `dsh-working-directory` (host plane) already prints `Current working directory:
  "…"` into the runtime context. This is what broke every new chapters session immediately AFTER the
  delivery fix above — the preset composed fine, the legacy `persona.suffix` interpolated `{{cwd}}`, and
  assembly threw on every turn. Pinned by the `{{variable}}` row of the test.
- **Some host plugins reject unknown config keys**, so a preset row's config is not free-form:
  `dsh-compaction-tool-result-pruner`, `dsh-compaction-basic` and `dsh-plan-mode` throw on any key they do
  not know (`PlanModeConfig has unknown key(s) …`); `dsh-tool-subagent` and `dsh-tool-ralph` are plain zod
  objects that strip them. Keep exactly `{thresholdChars, headChars, tailChars}` on the pruner and exactly
  `{section}` on plan mode.
- **Persona wording is load-bearing for the engine.** `src/engine-core.ts`'s `PLOT_TEMPLATE_ECHO` suppresses
  a "plot" that is really our own instruction quoted back (the 2026-09-25 audit: eight checkpoints of a
  real run inherited boilerplate, and because the result was non-null the bounded elicited fallback never
  ran). It matches phrases inside the suffix, so reword the suffix and the guard in the same change — the
  gate asserts that coupling by behaviour, not by copying the regex.

## Trigger Constraints

Two different actions, two different timings — Phase 0b measured the seam so this split is now factual,
not stylistic:

- **In-place compaction** (the engine's job) fires at the base's own timings, which we inherit:
  `agent/pre-step` pressure and `agent/request-error` overflow recovery
  (`compaction-basic/src/index.ts:144,176`). Pre-step is BETWEEN steps, never mid-request; the pressure
  loop is retry-bounded and its failures are caught, warned, and the turn continues (r13 watched it).
  An earlier draft called `agent/pre-step` "mid-turn, breaks the in-flight request" — the shipped design
  contradicts that reading; the harness itself compacts there, replay-safely. One structural limit worth
  remembering: `compactIfNeeded` needs a durable routed request, so the FIRST step of a fresh session can
  never compact (index.ts:260, measured r13).
- **Session creation** (`chapters_continue`, `chapters_fork`) fires at `turn/end` boundaries only — an
  archive ceiling is a completed `turn/end` by construction, and an in-flight exchange belongs to the
  handoff note, never a mid-turn cut.
- Manual is MVP. The button path cannot supply model-authored titles or ranges, so segmentation must be
  a plain function callable **without an agent turn** — build that seam in Phase 1, not Phase 5, or the
  UI and automatic paths both force a rewrite.

> **SUPERSEDED as a surface by § "Suggested Next Step bar" below** (#113, chip removed in #114). The facts in
> this section stay authoritative and are the reason the replacement is a docked row: the overlay geometry,
> the non-writable placeholder, and `inputActions.setDraft`/`submit` were all measured here first. Reviving an
> overlay must answer all four defects #113 recorded, with measurements.

## Composer Ghost Layer — measured host facts (#71, verified 2026-10-21 against `examples/dsh` @ 0.2.1-rc.2; runtime pin 0.2.0-rc.2, compile deps still 0.1.5-rc.2)

The prompt-recommendation feature renders a ghost layer in the composer. What the host does
and does not let a plugin do, with anchors:

- **The placeholder text is NOT plugin-writable.** `placeholderText` is computed inside the
  host's `InputBar.tsx:363-372` (`packages/client/ui-conversation/src/client/skeleton/`): an
  owner prop (passed only by the host's own `ConversationContent`) ?? offline/disabled/steer
  states ?? `useProjection('plan')` swap ?? locale defaults. Every string is locale-owned
  (`client/locales.ts`, enforced upstream by `verify-client-ui-i18n`); no config key, slot,
  projection input, or service feeds a plugin value into that chain. Plan mode swaps it from
  host code (`InputBar.tsx:67-68`) — mechanism precedent, not an extension point.
- **The composer overlay slot is the hole.** `'conversation.input.overlay'` — "floating
  entries rendered inside the resident composer card", `{ kind: 'list'; scope: 'session' }`
  (`contract/slots.ts:271-272`), rendered at `InputBar.tsx:404` inside
  `[data-composer-overlay]`. The shipped slash-menu occupies it
  (`ui-input-trigger/src/client/index.ts:65`) — registering there is a proven path, and
  `slots.inject(name, …)` waits for the declaration, same as our assistant-actions door rows.
- **Standard session props give the composer machine.** Session-scope slot entries receive
  `useConversation` / `useInput` / `inputActions` (`contract/slots.ts:329-336`); `InputActions`
  carries `setDraft(text)` ("replace the whole draft with plain text"), `insertText`,
  `persistDraft`, `submit` (`contract/input.ts:263-291`), and `InputState.draft` is the
  published draft text (`contract/input.ts`, `InputState`). `useProjection` is on
  `SessionStandardProps` (`ui-session/src/client/index.ts:166-173`) for the 0.2.x push upgrade.
- **ArrowRight is free.** The composer keymap registers `KEY_ARROW_UP/DOWN`, `KEY_TAB`,
  `KEY_ESCAPE`, `KEY_SPACE`, `KEY_ENTER` at `COMMAND_PRIORITY_CRITICAL`
  (`input/editor/keymap.ts:104-140`); `grep ArrowRight` over `ui-conversation/src/client` is
  empty on both 0.1.5 and the 0.2.1 checkout. `ComposerKeyboard` itself is
  "InputBar-exclusive … never across a plugin boundary" (`contract/draft-editor.ts:54-58`),
  so the plugin's accept gesture attaches a capture-phase `keydown` listener at the DOM level
  while its ghost is visible — fail-open: if the host ever claims the key or reshapes the DOM,
  the click-to-accept path still works and nothing else breaks.
- **Host→client pull channel: `remote.commands.execute(sessionId, line, [])`**, the exact wire
  the door buttons ride (`src/client/doors.ts`, Playwright-verified; result arm
  `{value.result.kind/text}`). New **wire events are NOT available to plugins**: the forwarded
  allowlist is app-owned ("the one home of this application's forwarded-Host-event allowlist",
  `packages/api/remotes/src/remote-events.ts:24`).
  **Every execution is recorded** (measured, `packages/interaction/commands/src/index.ts:365-385`):
  `command/run` + `command/done` lifecycle events, log-only (never model surface) but rendered as
  history nodes by the web UI; `recordInput: false` (definition flag, `index.ts:71-75`) suppresses
  only the `args` payload, NOT the node pair. There is no quiet-invocation mode — a polling client
  on this wire writes visible history every pull, which is why the bar's cadence is a tested
  decision (#193) and the push swap (#194) is the structural fix.
- **Push transport is 0.2.1+ (measured 2026-10-30, #193 — this line said "0.2.x-only" and was
  wrong):** `appendPluginRecord` has **zero occurrences** at tag `dsh-v0.2.0-rc.2`
  (`packages/core/session/src/index.ts`) and is present at `dsh-v0.2.1-rc.2` (`:492`). The pinned
  rig host (0.2.0-rc.2) therefore CANNOT serve the push swap; #194 gates on a host-pin bump plus
  feature detection with pull fallback. `appendPluginRecord(session, 'plugin:<name>', data)`
  (`packages/core/session/src/index.ts:492`, grammar/types at `types.ts:525-543`, reader
  `pluginRecordOf` at `index.ts:508`): durable, append-only, "never enters the model-visible
  surface", retained by fork/resume, skipped by unknown readers. The `verify-plugin-record-callers`
  gate is a **source-tree policy inside the dsh repo** ("rejects any other production caller
  *in this repository*") — it does not and cannot gate an external plugin, and the `plugin:`
  grammar is precisely the external-plugin carrier. `PluginRecordMap` is declaration-merged
  (`export interface PluginRecordMap {}`, `types.ts:533`); a `ProjectionDefinition` registered
  on `ctx.sessionProjections` (the plan/goal pattern; our host plane ALREADY injects
  `sessionProjections`) folds committed events to client-pushed values. Both APIs are absent
  from our installed `@deepseek-ai/dsh-session@0.1.5-rc.2` (grep-verified on `lib/types`),
  which is why #71 ships the PULL transport; the push swap is the backlog item, and it needs
  the compile-time `@deepseek-ai/*` closure moved to 0.2.x alongside the runtime pin.

## Client Sessions Service: which verbs exist (measured 0.2.0-rc.2, #77)

The client service injected as `sessions` (`dsh-api-session-controller/lib/types/client/sessions/
service.js`) is a **session store and lifecycle**, not a navigator. Its verbs are
`create / fork / using / retain / retainInfo / release / refresh / projectList / binding /
handleSessionAdded / handleSessionRemoved / handleSessionActivity / …`. There is **no
`sessions.open`** — a guard written as `if (typeof sessions.open !== 'function') return false`
fails silently on every call, which is exactly how the chapters door spent three evenings looking
like a client that refused to catalogue a plugin-created child.

The navigation verb lives on the workspace service (`dsh-client-ui-workspace/lib/client.js`):

```js
openSession(target) { this.replaceMain(target, this.lifetime.signal, "reveal"); }
```

and the host's own fork affordance uses it — `dsh-client-ui-chat/lib/client.js`, right after its
fork RPC resolves: `.then((childId) => { ctx.uiWorkspace.openSession(childId); })`. So a plugin
that must move the visible session injects **`uiWorkspace`** and calls `openSession(sessionId)`;
`sessions.*` cannot do it. `sessions.using/retain` materialize a scope for a session the client
addresses; they do not change what is displayed.

Two corollaries, both bought once:
- A client capability you assume is a client capability you must assert at the decision point —
  `src/client/doors.ts` now prints which verbs were actually present when it decided
  (`+c/+u/+o/+w`), because a note that blames the user's client for the plugin's own missing port
  sends the next reader down the wrong path.
- An injected port that is optional and stops being wired fails as a symptom, not as an error:
  `tests/unit/client-doors.test.ts` has a row that fails if `src/client/index.ts` drops
  `uiWorkspace` from `inject` or stops passing it.

## The two session LIST surfaces, measured (#180, host 0.2.0-rc.2)

Two services list sessions, they return **different shapes**, and neither is a bare array:

- **Gateway (what the browser renders and `open()`s against)** — `ctx.get('sessionController')`
  resolves the host's `SessionController` (`@deepseek-ai/dsh-api-session-controller`, declared in
  `lib/types/index.d.ts` as `list(_request: SessionListRequest, signal): Promise<SessionListValue>`).
  `SessionListValue` is an **object envelope**: `{ items: readonly SessionSummary[] }`
  (`lib/types/types.d.ts`), and each summary row carries **`sessionId`** (plus `updatedAt`,
  `running`, `blank`, `parentSessionId?`, …) — not `header.id`.
- **Client roster (what `doors.ts` reads)** — `ISessions.list` is **not callable at all**: it is an
  `ObservableSnapshot<SessionListState>` property (`lib/types/client/contract/sessions.d.ts`) read
  via `list.getSnapshot() → { ids: SessionId[], byId: Record<SessionId, SessionSummary>, phase, … }`
  (`lib/types/client/sessions/service.d.ts`).

The #180 defect: `src/attach.ts` called `sc.list()` and piped the result straight into `.map`.
The call itself succeeds — `list` *is* a function on the gateway service — but it resolves to the
`{items}` envelope, a truthy non-array, so `?? []` does not catch it and `.map` throws. The catch
converted it to `gatewayListed: undefined`, which is why the browser-visibility verification —
the exact fact the 0.2.x door hunt needed — has been unreadable on the real host since it shipped.
The unit fixtures at the time pinned an *imagined* array shape, which is how the row the issue
calls "the row that should have existed" never existed: a fixture is only evidence when it was
measured. The normalizer in `attach.ts` now accepts, in order: a bare array of rows, the
`{items: rows}` envelope, and an `ObservableSnapshot` (`list` or its call result exposing
`getSnapshot` → `{ids}` or `{byId}`); anything else is `gatewayListed: undefined` **with the
received shape named in the warning**, never a TypeError path and never silence.

## Which lineage resolves a plugin's rows — measured (#437)

There are THREE resolution contexts, and only one decides whether a preset child row can
activate. Measured on the rig machine the day a live DSH self-update published
`@deepseek-ai/dsh-tool-schedule` (absent at the pinned host 0.2.0-rc.2) into `~/node_modules`:

- **The plugin's own lineage** — `import.meta.resolve` from `lib/*.js`. The rig profile
  SYMLINKS the plugin into the repo checkout, so this walk goes repo `node_modules` →
  `~/node_modules`. It resolves packages the host has never shipped: the pre-#437 drop-guard
  asked exactly this, kept the row, and the host then reported `DECLARED BUT BROKEN —
  tool-schedule: never started` and every chapters session refused to compose.
- **The host tree** — the first `node_modules` ancestor segment of `process.argv[1]` (the npm
  `.bin/dsh` shim or `node_modules/dsh/bin/*`). Rows are imported by the HOST, so containment
  (`<tree>/@scope/<package>`) is the only keep/drop predicate that cannot be polluted — every
  filesystem walk-up from any path under `$HOME` reaches the pollution itself. This is
  `makeHostAwareResolver` in `src/preset.ts`; when the entry has no probeable tree (compiled
  single-file hosts) it falls back to the plugin lineage rather than mass-dropping rows.
- **Dev checks against the pinned host** must require through `dev/dsh-host-lock/package.json`
  first (`createRequire(new URL('../../dev/dsh-host-lock/package.json', …))`), or list the rig
  tree ahead of the PATH probe — `preset-declaration` and `host-plan-card-shape` both did their
  first-look the other way and turned red the moment HOME updated. `tape-proxy-window.test.ts`
  was already pin-first; it is the pattern.

The rig boot itself is NOT polluted the same way: `boot.ts` keeps the home under `os.tmpdir`
because Node walks up from the PROFILE directory — but the symlinked plugin drags the host
process's realpath back into the repo lineage regardless. Isolation of the HOME is not isolation
of the resolution ancestry.

## `ContinuePorts.mutateState` — the row write seam (#101)

`ContinuePorts` exposes **both** `getState`/`putState` and `mutateState(sessionId, fn)`, and the split is
load-bearing, not historical:

- `getState` is for **reads** (ancestor walks, root resolution) and for nothing else.
- `putState` survives only for **brand-new rows** — a child row that no other writer can hold yet
  (`linkChild(freshSession(childId), …)` at `continue-core.ts:527`). Since **#634** the rule is enforced
  by the store itself: `makeDomainStore` returns ONE instance per domain (the per-session section lock
  was per-copy before, and two stale readers both committed `rev 0→1` — measured erasing a live
  boundary claim), and `put` without `expectedRev` on an EXISTING row throws with the numbers instead
  of silently last. `putState` now forwards the rev its state carries, so a tool that read an existing
  row is CAS-checked like every other door.
- **Every write to an EXISTING row goes through `mutateState`**, because `store.put` replaces the whole
  value: a `getState`→`putState` pair loses any commit another door made in between. The chapter allocator
  (`reserve`, `reservePlan`) runs *after* hundreds of fs writes, and the commit runs after `agents.create`
  plus the artifact work — both are windows. AGENTS records the incident class: an enrichment put at
  04:53:52.841 rewound a compaction commit from 04:53:50.915, deleting its manifest, reservation,
  `finalized` entry and chapter record while its 960 KB file survived on disk. Files present + records
  gone is the signature, and `chapters-repair` then looks like a phantom-maker.
- **Concurrent sections queue; only nested re-entry refuses (#766).** `store.mutate` guards the same
  domain/session with an async-context-aware held-section marker. A second door arriving while the first
  section is running waits its turn and then re-reads the row; it is never mistaken for a nested call.
  The refusal is reserved for a mutation called from inside the held section in the same async execution,
  because that call would wait on its own gate. The prompt runner's boundary claim and a concurrent
  archive/enrichment write are both legitimate concurrent writers and must both land in revision order.

`fn` must apply its change to the row it is handed and may not return a captured snapshot — a
`mutate(id, () => snapshot)` is a stale `put` with better branding (fixed once already in `repair-run.ts`
for the hollow-payload supersede).

## Birth authoring — the child's first turn (measured 2026-11-07, host 0.2.0-rc.2, #319 part 2)

The empty-seed child gets its TOC by AUTHORING, and the seams are these, measured on the rig:
`agents.create` returns a minimal handle (no `followup`); `ctx.agents.get(id)` answers ONLY
while an agent is warm; `agents.resume` takes ONE object — `{ resumeSessionId, agentOptions?,
setup? }` — and its handle wraps the callable agent at `handle.agent` (installed dsh-agent
`lib/index.js:1499` destructures `{sessionId, resumeSessionId, ...rest}`; `followup` is a
prototype method of the agent-loop's `ReactLoopAgent`, `runtime-types.ts:222`). The lease
lifecycle has no safe mid-process release point for a handle a browser view may be bound to:
dispose-at-authoring starves the queued turn (a durable child with ZERO user messages — the
silent unbirth), dispose-at-turn-end kills the agent under the view the UI already attached
(composer never returns; 240s and 420s stalls measured). The SDK server's own `prompt()`
holds `handle` in its sessions map for the process lifetime with no release path
(`packages/sdk/server/src/server.ts` `getOrCreateSession`); the plugin mirrors it. A host
without any seam that can author answers LOUD — a refusal naming both registries — never a
child that silently missed its archive.

## Suggested Next Step bar

> **Host fact, measured 2026-10-28 (the draft gesture's limit, and where it actually lives).** The composer surface a
> dock receives carries `captureInsertion, insertText, setDraft, persistDraft, addAttachments, removeAttachment,
> pruneAttachments, submit` — every verb is present and callable — and a programmatic write still throws
> `Cannot read properties of undefined (reading 'draftRev')` with the composer text left empty. Reproduced identically
> on host `0.2.0-rc.2` and `0.2.1-rc.4` (`var/e2e-prompt-draft-dump.json`, `LEG=prompt MODE=record`), which is the
> evidence behind #126 staying a host ask: **`draftRev` is not referenced anywhere in `ui-conversation/src`** in either
> tag — the identifier lives in `ui-commands/src/client/popup.ts` — so the write path's missing revision object is not
> the module whose `setDraft` implementation changed between those versions. Do not infer a fix from that module's diff;
> the source read looked convincing and the browser said otherwise. The shipped client therefore refuses visibly and
> keeps Run as the working gesture (`docs/verify.md`'s "delivered, not assumed").


**What a dock component is handed (measured from the host's own contract table,
`dsh-cordis-client-runner/lib/client.js`, entry `key: "conversation.input.dock"`).** It is a `list` region,
`scope: session`. Register options are `id` (required), `order` (optional, ascending, default 0), and `label`.
The component's props are **hooks**, not scalars: `useSessions`, `useSessionStatus`, `useSessionRetainInfo`,
`useWorkspaces`, `useChat`, `useConversation`, `useInput`, `inputActions`, `useSession`, `sessionId`,
`useProjection`, `useTrajectory`. Shipped occupants: `todo` (order 0), `goal` (10), `queue` (20).

Why this is written down: the bar's Autorun gate was written against a **scalar** `props.running` that no host
version supplies, so Autorun reported itself unavailable on a host that exposes the very signal through
`useSessionStatus`/`useChat`. Reading the contract table beats remembering a prop name. `inputActions` here is
`{ captureInsertion, insertText, setDraft, addAttachments, removeAttachment, pruneAttachments, submit }`, and
the composer-write limitation in #126 is measured against that same kit.

**The running signal has seats, and the scalar is only one of them (measured 2026-10-31, #194).**
`SessionSnapshot.running: boolean` (`packages/api/session-controller/src/client/contract/snapshot.ts:69-73`)
arrives through the dock's standard prop `useSession` — a `MaybeSnapshotSelectorHook<SessionSnapshot>`
(`useSession((s) => s.running)`), the same seat `ui-session` documents in `SessionStandardProps`.
Some builds ALSO hand a scalar `running` prop. The shipped dock declared both hook channels
(`useSessionStatus?`, `useSession?`) and consumed only the scalar — so on a hook-only host the #193
idle edge never fired and the cadence silently degraded to the conservative 10s-active fallback
(`props.running ?? true`). Resolution order, locked here: scalar `running` → `useSession((s) =>
s.running)` → unknown (conservative true, legacy cadence). Conditional invocation of an optional
hook prop is deliberate: the prop face is fixed per host build, so hook order is stable across
renders within any one deployment, which is the invariant React actually keeps.

**Push transport (interface lock, #194 — probe-verified on host 0.2.1-rc.5; the probe record was removed
with `spikes/` in #776; split-kernel re-anchor #768, measured 2026-12-21 on 0.3.0-rc.4).**
Where the host has `appendPluginRecord` (introduced at 0.2.1-alpha.2; absent from 0.2.0-rc.1/rc.2 and
0.2.1-alpha.1 — measured in the host-matrix trees), the bar's state rides a plugin record and a
projection, and the steady state costs ZERO command runs:

- Record type: `plugin:dsh-chapters/prompt`. Payload = the bar's durable facts, versioned:
  `{ v: 1, status, text, turnSeq, error, intent, goalRevision, autorun, at }`.
- Append sites: every durable row write — the runner's `analyzing`/`ready`/`failed`/quiet-`off`
  transitions (it holds the live session) and the bar-access mutations (`setAutorun`, `setOff`,
  `setOn`, `runNow`'s consumption), which gain an optional live-session parameter for the purpose.
  `runNow` also refuses a DELIVERED offer (#289): text equal to a later human-authored turn means
  it already ran; the refusal retires the row (a write verb may heal) and the `state` READ renders
  such an offer resting without mutating anything.
- The function comes ONLY from the host's own module instance — resolution from the anchor
  `createRequire(process.argv[1])` tries the split-kernel home first (`@deepseek-ai/dsh-session-store`,
  which owns `appendPluginRecord` and the `Session` class from 0.2.3-alpha.4 through 0.3.0-rc.4), then
  the monolithic home (`@deepseek-ai/dsh-session`, which owns both through 0.2.3-alpha.3). On the split
  generation `@deepseek-ai/dsh-session` still resolves but is types-only, so trying that package alone
  yields `null` and leaves the bar dark: the measured 0.2.83 failure on 0.3.0-rc.4 (#768). The plugin's
  OWN copy at the IDENTICAL version throws `Receiver must be an instance of class Session` against a
  host session (measured), and a bare import from a `link:` install resolves by realpath into the
  source tree — on a dev machine, into a DIFFERENT host checkout than the running server. No plugin
  dependency is declared for it; detection is `typeof appendPluginRecord === 'function'`, one try
  behind try/catch, and any failure marks push unavailable for the process. Since **#643** the
  DEFAULT anchor is REALPATHED first: a PATH shim (`/usr/local/bin/dsh`, every `npm i -g`) sits
  outside the package tree and its raw walk misses the host's OWN nested closure — the dev container
  ran pull-mode-only for the entire life of the push feature because of exactly this.
- Projection: key `chaptersPrompt`, registered ONLY when the writer resolved — registration is the
  feature signal. Registration is AWAITED (both generations return an awaitable handle, and
  0.3.0-rc.4 may perform asynchronous work before the unit is ready) and state reads go through the
  handle's `stateOf(session)`; the older `projections.stateOf(session, key)` remains a fallback when a
  host returns no handle. `apply` folds records last-wins; `wire.view` passes the payload through.
- Client: the dock reads the standard prop `useProjection('chaptersPrompt')`, the session snapshot
  fold, and the sessions list-row projection cell. A live value renders through the SAME reducer
  (one fold path). Since **#658** there is no pull fallback: `undefined` means the bar has no state,
  and when the push seam is unavailable the client's degraded face or `/chapters-prompt state` names
  the missing transport rather than silently waiting or claiming a pull channel.
- Records are `ignorable: true` with an unknown `plugin:` type — skipped by readers, rendered by
  nothing; the projection value travels the host's own push channel. Verbs, state block, and the
  host-projection transport above are the contract; hosts without the push seam (0.2.0-rc.1/rc.2,
  0.2.1-alpha.1) cannot offer the Suggested Next Step bar.

**Verbs (interface lock, #113).** `/chapters-prompt` accepts `model …|clear`, `off`, `on`, `state`, `autorun on|off`,
and **`run`** — submit the offer currently on screen as a **human-authored user turn**, through the same follow-up
path autorun uses (`agent.followup(suggestPromptMessage(…))`). Run goes through the command plane rather than the
composer's `inputActions.setDraft` because a dock cannot rely on writing the host editor: measured, `setDraft` is
accepted and the composer still reads empty, and the goal bar's own `setDraft` is plain React state, not a
composer write. A plugin's only dependable wire to its own server plane is the command — which is why the bar is
push-shaped and pull-fed.

**The dock's status hook is a SELECTOR hook (measured, 2026-10-27).** `useSessionStatus` is declared
`SnapshotSelectorHook<SessionStatusSnapshot>` in `dsh-client-ui-session`'s client types, so it is called as
`useSessionStatus(selector)` — passing a session id hands the host a string where it wants a function and it
fails `TypeError: l is not a function`. Two consequences for anyone wiring the bar: the call must be hoisted
above the component's early `return null` (a hook below that guard changes the hook count and React aborts the
whole slot, `#310`), and the snapshot's field names are not ours to assume — the dock folds it through
`deriveRunning`, which maps `boolean`, status words, `{status|state|phase}`, and `{running}`, and returns
**`undefined` for anything unrecognized**, because `undefined` (unknown) and `false` (idle) are different
safety answers: unknown must never start a turn.

**State vocabulary (interface lock, #113).** `/chapters-prompt state` reports one of:
`off` — switched off by the human (a stored override), or no defining model is configured, so the bar renders
nothing; `idle` — **enabled and awaiting its first recommendation** (no completed turn yet); `analyzing` — a
generation is in flight for the current turn; `ready` — an offer is on screen with `text`; `failed` — the
generation could not run, with the reason. `idle` exists because collapsing "nothing yet" into `off` made a
working feature indistinguishable from a disabled one: measured in the rig, the bar replied
`suggested next step: off` while the profile row read `model: qwen-token-plan/qwen3.8-flash (config)`.
The bar stays hidden on `off` only, and re-reads while the state is `idle`/`analyzing`/`ready`.
 — interface lock (#113, builds on the measured goal-bar facts above)

A composer dock row that, once per **completed turn**, generates a fresh prompt suggestion and offers
**Run · Autorun · Off**. Modelled on the goal bar because the goal bar is tested and already fits — and the
mechanical parallel is exact: *a goal re-injects the same directive every turn until the model stops; a
suggestion re-derives a new directive every turn until the human stops it.*

**Measured anchors for every claim below are in the section above** (dock slot, ordering, anatomy, hiding
rules, `hooks:` observables, `remote.commands.execute` as the only plugin-reachable call path).

### State, and who owns it

| field | owner | values |
|---|---|---|
| `status` | server, persisted per session | `off` \| `analyzing` \| `ready` \| `failed` |
| `text` | server | the suggestion, verbatim, never truncated (`promptMaxChars` is a **refusal** cap) |
| `turnSeq` | server | the `turn/end` seq the suggestion was generated **for** — the identity of an offer |
| `autorun` | **server, process-local** (exactly like the goal's `activation`) | `armed` \| `disarmed` — the **effective** state: manual armed OR the automatic authorization of #852 (prompt suggestions enabled for this session and a live active+armed goal) |
| `promptOff` | server, persisted per session (row field) | `true` \| absent — the durable session-scoped **Off** (#852); it stops generation/composition for that session across goal rounds and across a plugin restart, and is cleared by `/chapters-prompt on` or setting a model for the session |
| `expanded` | client, per-mount | `false` collapsed one line · `true` full text shown |

The durable pair (`status`, `turnSeq`) is the server's one-generation-per-turn key; the process-local pair
(`autorun`, `expanded`) is never persisted — same split the goal bar uses between `goal.phase` and
`activation`.

**Correction, found while wiring the loop and kept visible because the first version of this table was
wrong.** `autorun` is *not* client-local: the whole point of the feature is that a suggestion drives the
next real turn, and a turn is started host-side (`agent.followup`), so the flag has to live where the loop
does. It is **server-side process-local state**, disarmed on mount and on `agent/created`, re-armed only by
an explicit human action through the command **or by the automatic #852 authorization** (prompt suggestions
enabled and a live active+armed goal) — the host goal driver's `WeakMap` semantics copied on purpose,
including the safety property: **a manual arm cannot resurrect itself after a restart**, and the automatic
authorization itself lives only in the live goal's process-local activation. `expanded` stays purely
client-local, because only a browser cares.

### Dock placement
`conversation.input.dock`, `order: 30` — after todo `0`, goal `10`, queue `20` (ascending sort), so it sits
**under all other dock entries and directly above the composer card**, which is what "right above the chat
input" means in this host. It is a docked row, never an overlay, so it cannot cover the placeholder.

### Label and visibility (two fields decide both, as with the goal)
- `analyzing` → **`Analyzing situation…`**
- `ready` → **the offer itself, no status label** — the prompt is the state; the static
  `Recommended Next Step` label was removed (#850), so the prompt text takes the whole row between
  the left status pill and the right-hand actions.
- `failed` → **no status label** *plus* an error span (`role="alert"`) naming the reason and code — a
  detected failure must be a delivered failure (#61); nothing is silently blank.
- `running` (local overlay or wire) → **`Agent running…`** — the shortened one-line status (#850).
- `goal-edit` (ready/failed) → **`Goal edit — run it yourself`** in the label slot, in place of the
  ordinary no-label state.
- `off`, or a **quiet** refusal (nothing to recommend yet) → renders **nothing**. A refusal is not an error,
  and shouting it was defect #2 of the removed ghost.
- Also renders nothing while the session zone is absent, and keeps a just-turned-off guard so it cannot
  flicker back before the server state catches up (the goal's `clearedGoalId` trick).

The label span is rendered ONLY when a label exists (#850): an empty span still spent a flex gap and
kept the prompt away from the left status pill. The prompt text (`flex:1 1 100%`, `min-width:0`) fills
the remaining width, the action group is `flex:none`, and the label — when present — shrinks with an
ellipsis rather than pushing the buttons past the bar's right edge. Measured with the right sidebar
open on a 1024px viewport: every action stays inside the bar and the prompt spans pill → actions.

### Interactions
1. **Click the prompt (collapsed)** → expand; full text shown in the same strip.
2. **Click the prompt (expanded)** → `inputActions.setDraft(text)`: the draft is *replaced*, editable, and
   nothing is sent. No `Edit`-button fallback unless a browser pass proves the click is captured by the host
   editor — and if so the fallback is the goal's inline swap, which is already the house pattern.
3. **Run** → `setDraft(text)` then `submit()`, in that order, so what goes out is visible in the composer
   first and lands in the durable log as an ordinary **human** message.
4. **Autorun / Autorun off** → toggles the process-local manual `armed`/`disarmed` while no goal is
   driving. While effectively armed with no goal, after each completed turn the bar pulls, and on `ready`
   performs the Run path by itself. With a live active+armed goal and prompt suggestions enabled, the
   effective state is automatically armed (#852), **Run** and **Autorun** are hidden, and only **Off**
   remains (plus the prompt's reading control); the goal's rounds start the turns and the pre-step
   override composes each round's prompt (#829). When the goal is paused, blocked, completed, stopped or
   cleared, the buttons are shown again. A typed human prompt clears the manual switch; it does not
   revoke the automatic authorization while the goal is still driving.
5. **Off** → server `status: 'off'` plus the durable session row field `promptOff: true` (#852);
   generation and the goal-round composition stop for this session across its goal rounds and turns and
   across a plugin restart, the row disappears / stays hidden, and the configured model is kept so turning
   it back on is one action (`/chapters-prompt on`, or set a model for the session).

### Goal composition (per the maintainer's spec, which corrects my first plan)
Autorun **runs alongside** an active goal — it does not stand aside. The suggested prompt is always generated
*with the goal in view*: the server reads the newest `goal/change` from the session and feeds the live
objective into the recommendation, with the directive that the next step must advance an active goal.
**When the goal completes (or is cleared/paused out of `active`), autorun disarms itself** — the suggestion
loop yields the stage back to the human at the moment the purpose it was serving is finished, and **Run** /
**Autorun** return. **While the goal is active and its own driver is armed, enabling prompt suggestions for
the session is the authorization for the chapters loop (#852):** no Autorun click is needed, the pre-step
override composes each goal round's prompt from the fresh suggestion, and the bar keeps only **Off**; the
plugin never writes the goal's activation. A human prompt clears the manual Autorun switch, while
generation continues on later turn boundaries; the goal's automatic authorization continues while it drives.

### Enabling
`promptModel` remains the single switch (empty ⇒ no bar, no calls, no cost) — the model *is* the enable.
`promptAutorunDefault` (bool, **false**) decides only whether a fresh session starts armed; nothing autoruns
that a human did not opt into. Once a session has prompt suggestions enabled, a started goal authorizes the
loop's round composition without a separate switch (#852); the session's **Off** is the per-session
revocation and the model switch is the plane-wide one.

### Where the goal's loop actually lives, and what that changes for us (measured 2026-10-25)

The second probe corrected two things I had assumed, and one thing I had written:

- **The goal loop has no timer.** `dsh-goal-round-driver` chains turns off `agent/status === "idle"` and
  `goal/changed`, coalesced into one serialized task per agent, and starts the next turn with
  `agent.followup(createUserMessage({…, source:{kind:'goal', goalId, revision, round}}))`. It stops **silently**
  unless `phase === "active" && activation === "armed"`.
- **`activation` is process-local and starts disarmed.** On mount the driver disarms every agent, and
  `agent/created` disarms new ones; only a human `ctx.goals.resume` re-arms. A loop cannot survive a restart
  on its own.
- **A plugin may read the goal through the host, not just the log**: `ctx.get('goals').get(agent)` → `GoalView`
  (adds `roundsStarted` + `activation`), or `ctx.sessionProjections.stateOf(session, 'goal')`. `readActiveGoal`
  remains for log-only paths (repair, distill, tests).
- **Trap that governs our authorship**: two invariant companions re-fold the goal stream and
  `deepEqual`-check every `source.kind:'goal'` message against the package-owned `<goal_round>` template. So
  **we never author as `goal`** — impersonating that kind is a loud invariant failure by design.

**Decision this forces (and the one I'm making, since it is a semantics choice, not a style one).** Run and
Autorun are different acts and must not share a mechanism:

| control | mechanism | durable effect | survives a closed tab? |
|---|---|---|---|
| **Run** (a button the human pressed) | client `setDraft` + `submit` | an ordinary **human** `user/message` (`source.kind:'user'`) | no — and correctly so |
| **Autorun** (a loop the human opted into) | server-side `agent.followup(...)` with our **own** producer kind `plugin:dsh-chapters` | a plugin-authored message, screened like a notice, never counted as human input | the loop itself is process-local and **disarms on restart**, mirroring the goal |

That split is what makes it goal-shaped *and* honest: the suggestion reaches the model with the session's full
tool capability (it is a real turn, not a browser trick), while nothing we generate can masquerade as the
human typing it. Autorun defaulting off, and being off after any restart, is a safety property inherited from
the goal driver rather than a limitation to apologize for.

### Goal ↔ suggestion authority and precedence — measured 2026-10-25, host 0.2.0-rc.2

Read this before touching either loop. The two features start turns, and the host reserves *some* turns for
humans. Facts, with anchors in `dsh-tool-goal/lib/index.js`:

- **`hasDirectHumanInput(ctx, execution)`** = the agent is a runtime root **and** the open turn contains
  `user/message` with `data.source.kind === 'user'` (:49-52). **`requireDirectHuman`** (:62-65) gates goal
  `create`/`edit`/`pause`/`resume` — a model cannot re-cut a goal without a human turn in progress.
- **`isMatchingGoalRound`** (:54-56) additionally grants *completion* authority to the exact admitted goal
  round (`source.kind === 'goal'` with matching `goalId/revision/round`), so the worker may close the goal it
  was handed — but not re-author it.

Consequences for this plugin, in order of how much they matter:

1. **A `Run`n suggestion is a human turn, so it CAN re-cut the goal.** The composer's `setDraft`+`submit`
   produces `source.kind: 'user'`. This is the director path the maintainer is building: the big model writes
   *"edit the goal to X, because step 2 of the plan showed Y"*, the human presses Run, and the worker now has
   authority to edit the goal. Nothing about our authorship needs to change for this to work.
2. **An autorun suggestion is NOT a human turn, so it MUST NOT try to edit the goal.** Our loop authors under
   `plugin:dsh-chapters` (see above: faking `kind:'user'` here would be a privilege escalation — it would hand
   an automated loop the authority the host deliberately reserves). So the host's refusal is the correct
   behaviour, and the feature must respect it rather than route around it.
3. **Therefore an offer carries an intent, and intent decides whether autorun may act on it.** The suggestion
   model prefixes its answer: `GOAL:` = this step changes the standing objective → **never auto-run**; the bar
   holds it for the human's keystroke, its label slot reading `Goal edit — run it yourself` (ordinary ready
   offers carry no label — the static `Recommended Next Step` text was removed, #850; one message per row —
   the beside-label badge overflowed it, #300). The prefix is
   legal only while an active goal governs the session: with none, the model must not use it (#300's
   mis-stamp: "…to close out this release cycle" with `goalRevision: null`). Anything else = a worker step → auto-run is allowed.
   The prefix is stripped before the prompt reaches the composer or the followup, so the worker never sees
   protocol scaffolding.
4. **Exactly one thing may start a turn at a boundary.** The host goal driver queues a round on
   `agent/status === 'idle'` when `phase === 'active' && activation === 'armed'`. If our loop also followed
   up, the session would start two turns per idle edge — a race against the driver's own reservation fence.
   So when the service reports the goal `active` **and** `armed`, the suggestion loop **yields**: it keeps
   generating offers (that is the director's eye on the work) and runs none of them. It runs again when the
   goal is `paused`, `blocked`, `complete`, disarmed, or absent.
   Activation is process-local and reachable only through the service (`ctx.get('goals').get(agent)` →
   `GoalView.activation`), never from the log — that read is the point, not a convenience.
5. **A goal edit invalidates the offer made under the old revision.** `revision` bumps exactly +1 per
   accepted mutation, so the loop compares the revision it generated against and refuses to run a stale one
   instead of pushing last cycle's directive into a re-cut objective.

This is the shape of the pair: the **goal** is the thing the human owns and re-cuts, the **suggestion** is the
thing the director model re-derives every turn. Autorun drives the worker; the keystroke drives the objective.

### Displacement, not yielding — the maintainer's rule for two autoruns in one session (2026-10-25)

My first pass had the suggestion loop **yield** whenever a goal was `active`+`armed`. That was wrong against
the spec: *"the autorun for the suggested prompt … can either introduce or **replace** the autorun by the goal
if it is running."* Yielding made the two features mutually exclusive, which is the opposite of built for each
other — with a goal armed, a director's autorun would have quietly done nothing at all.

The rule now: **arming prompt autorun displaces the goal's continuation, and the suggestion carries the goal.**
- Mechanism: `GoalService.disarm(agent)` (`dsh-goal/lib/index.js:622-627`) — *"without changing durable goal
  phase or revision"*, a later human-authorized `resume` records the new activation edge. That is precisely a
  cooperative brake: the objective stays authoritative in the log, the driver simply stops re-injecting it, so
  **exactly one loop starts a turn** at each boundary, and it is whichever the human armed last.
- The goal is not lost by being disarmed: every suggestion is generated *from* `goal/change` (objective +
  revision) and the directive still says the next step must advance it. The director's words replace the host's
  repeated round; the objective is unchanged.
- If `disarm` is unavailable (no `goals` service on this host) arming still succeeds, and the loop yields the
  turn — so a missing seam degrades to the safe behaviour rather than double-firing.
- Re-arming the goal (`/goal resume`, or the bar's next human Run of a `GOAL:` step) is a human act, matching
  the host's own rule that a model may not resume a paused goal (`GOAL_TOOL_RESUME_PAUSED`).

### The director's input assembly is bounded work, and dedupes by path (#350)

The suggestion director is assembled at a turn boundary **on the host's event loop**, so its cost is not a
detail: measured at real project scale (800 chapters / 36 MB) the pre-#350 code took **9,482 ms** for one
input. Three causes were identified; two are fixed, and the third is named here so it is not mistaken for
gone.

1. **Duplicate lineage rows.** `promptChaptersForLineage` concatenated every ancestor row with no
   dedupe, while the registry holds rows carrying copies of their parent's entries — measured 391 identical
   number+path records, and a lineage call returning 507 rows for **56 distinct paths**. Each duplicate also
   re-read its file, so 419 bodies / ~19 MB were read synchronously per boundary, and up to 43% of the
   director's chapter block was the same text twice. Now deduped by **path**, the same key the TOC
   accumulation uses (`engine-core.ts:214`), with one body read per distinct file. Path and not number
   because numbers legitimately repeat across roots — a `number`-keyed dedupe would drop real chapters.
2. **A quadratic drop search.** Over budget, the oldest chapter is dropped until the input fits; the loop
   re-assembled the *entire* candidate string for every drop value. Since dropping only shortens the input,
   `assemble(d).length` is non-increasing and the first fit is findable in `O(log n)` probes — `firstFitDrop`.
   Measured after the change: **136 ms** at the same scale, a 70× reduction.
   Two things this must not paper over. (a) The binary search is exact **only** for a non-increasing length
   function; that precondition is asserted by a row that measures the real assembly across 120 chapters, and
   a runtime neighbour check falls back to the linear scan if it is ever violated — worst case is the old
   behaviour, never a wrong answer. (b) The remaining 136 ms is dominated by constructing tens of megabytes
   of string **once**, which the budget makes inevitable — see 3.
3. **Still open: the budget itself.** `resolvePromptLimits` derives `contextChars = floor(window ×
   promptContextRatio × 4)`, so a 1M-token route yields ~2,000,000 chars ≈ 500K tokens of auxiliary input
   per turn, and the chapter block dominates so thoroughly that the newest turn is about one character in
   two million — the third mechanism behind "suggestions are not about my last message" (#7). Bounding the
   chapter block as a *share* of the budget (with a floor share guaranteed to the newest turn) is the fix
   that removes the megabytes, not the milliseconds-squared, and it is a policy change to the director's
   input, so it is tracked separately rather than folded into a performance PR.

**Acceptance note, updated after #379 landed the cap:** #350 asked for "< 50 ms at 800 chapters / 36 MB".
#350 alone delivered 136 ms; the same fixture measured **0.29 ms** once the chapter block was bounded
(#379), because the remaining cost was constructing a document the cap now prevents. Both numbers are kept
here rather than overwritten — the second only means anything against the first.

### The chapter block is bounded, and the bound is not a recency ratio (#379)

The director's budget was `contextChars = floor(window × promptContextRatio × 4)`, so a 1M-token route
allowed ~2,000,000 characters of auxiliary input to produce one sentence, with the newest human turn at
roughly one character in two million — #7's third mechanism, the other two being #340 and #343.

`buildSuggestInput` now caps the chapter block at **both** a share of the budget
(`DEFAULT_CHAPTERS_SHARE`, 25%) and an absolute ceiling (`DEFAULT_CHAPTERS_CAP_CHARS`, 200,000 chars
≈ 50K tokens). The joint constraint stays monotone in `drop`, so the #350 search still applies unchanged.

**Why an absolute ceiling and not a share of the document.** My first attempt bounded history *relative to
the protected content*, which is the only frame in which "not crowded out" looks structural — and it
measured the result: **the director's entire input collapsed to 2 KB.** The protected set is mostly fixed
reply rules, so "25% of everything else" allowed about one chapter line: a perfect recency ratio obtained
by deleting the context the director exists to weigh. The regression is now pinned by a row asserting the
input still shows a real trajectory, so a future tightening that trades content for a ratio fails loudly.

Recency is instead protected by what genuinely protects it: the last turn enters **whole and is never
sliced** (#188), every drop is **announced in the input**, and the block cannot exceed either bound.

**What is NOT done:** the share and ceiling are documented constants threaded as a parameter, not yet
profile config keys. Surfacing them needs the #354 discipline (declare on the row, validate, print in
`/chapters-status` which values are in force) — a knob nobody can see is how #354 drifted for months.
Tracked on #379; the cap itself is enforced today.

Tape status: this changes the director's **request bytes** by design — one of the two items (with #340)
that genuinely need the `prompt`-leg re-anchor before merging.

### The director sees unarchived completed turns as their own recent-history block (#848)

Between the chapter block and `## Last turn`, `buildSuggestInput` now renders a protected
`## Recent history (completed turns since the newest chapter, oldest first)` block. Its range is the
session's own log from `nextUnarchivedSeq(sessionRow.chapters)` — the SAME predicate the archive
doors use, so removed stubs still hold the watermark — through the last `turn/end` strictly before
`lastHumanTurnSeq(events)`. Completed turns only: an in-flight turn before a spliced human message
is not included. The entries go through `tailFromEvents`, the same screen the last-turn block uses:
text-bearing human/assistant messages only, host-injected context dropped, reminder spans stripped,
plugin-authored suggestions rendered under their
`Earlier suggestion (plugin-authored, ALREADY DELIVERED — never re-issue it)` label and never
treated as the human cut point.

The block is omitted when empty. A session with no human-authored message takes the pre-existing
whole-tail fallback in `lastTurnFromEvents`, so no duplicate is emitted. It joins the protected set
(goal, plan, rules, last turn): the drop ladder still drops oldest chapters first, and a protected
set that cannot fit refuses with the measured numbers instead of slicing. The no-reissue instruction
sentence is included when either the last-turn block or the recent-history block carries
plugin-authored suggestions.

Why: chapters stop at the last archive moment, and the archive doors a root session reaches are
continue, fork, save, compaction finalize and repair. Turns completed since that moment but before
the newest human request were in neither block — invisible to the director and unrecoverable by it
(no tools). The recent-history block closes that gap without changing when chapters are written or
widening the archive lag. A session whose newest human message has no completed turn before it (the
single-turn sessions in the recorded `prompt` corpus) produces no block, so those canonical bytes
stay unchanged; a session that does produce one is new director request bytes by design and needs a
real prompt-leg re-record, never a hand edit.

## Seeded-continuation load deadlock — the fold rule vs the header recorder (measured 2026-11-05, #314)

The native-V4 relationships validator (`@deepseek-ai/dsh-session-format-v3-to-v4`, entered as
`assertReleasedV4Relationships(artifact, knownEventTypes)`, which runs
`assertV4LifecycleRelationships` → `foldSurface`) admits a `system/message` ONLY as the
**protected first surface head**: a mid-surface occurrence throws
`system/message requires a protected first surface head` **before any `surfaceOp` is consulted**
(installed bundle `lib/index.js:599`), and the sole exemption is a *replacement* shadowing exactly
one existing `protectedHead`. The validator tracks the head BY SEQ and healthy sessions' heads
legitimately migrate to mid-surface positions (measured on loadable logs: seq 79, 112, 488, 2697)
— the prohibition bites only at ADOPTION.

Our continuation seed is `user/message@0, surfaceOp:'append'` — a surface node before any head.
The kernel's own first-request header recorder then writes `system/message`
(`{turn, step, message{role:'system', source:{kind:'system-prompt'}, id}}`, `surfaceOp:'append'`)
inside the open step — and from that moment the session log fails its own load validation forever:
the GUI refuses to reopen the child after a restart ("stored session is corrupt … gateway/internal").
Row admission (`assertV4RowAdmission`) accepts the shape and the kernel records it without complaint:
the deadlock is writer-versus-validator, host-internal. Measured on the maintainer's box: 4/4 seeded
children carry the mid-surface event at their first real request; all four logs are byte-perfect and
ALL FOUR re-validate cleanly once the first `system/message` is allowed to adopt the head regardless
of position (resolution option (d)) — the corruption is fully reversible with a two-line host change.

Two gotchas for anyone probing this API: `assertV4MessageSources` throws the DIFFERENT rule's
message (`format v4 message requires a producer-owned source kind`) for a missing
`system/message.message.id` — the string is overloaded; and `system/message` may only fold while
its turn/step are OPEN, or `does not match an open turn and step` fires first.

Drift guard: `tests/unit/host-seed-load-deadlock.test.ts` pins the deadlock against the installed
host — evidence row (the throw), a healthy-shape control, and a **wish row marked `failing: true`**
asserting the load succeeds. When a host release lands option (d) the wish row passes unexpectedly
and turns the suite RED: that is the signal to flip the marker and re-verify the pins here.
