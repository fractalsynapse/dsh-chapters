---
title: "17. Configuration"
description: Every knob, which plane it lives on, and the one rule that ties them together.
lastUpdated: true
---

No hardcoded tunables anywhere the harness can configure them. The table below is the complete host-plane list (the `config` schema in `src/index.ts`); the comment header of the shipped `cordis.patch.yml` (inside `node_modules/@fractalsynapse/dsh-chapters/`) mirrors the schema and is the in-repo reference, but this page is kept current with the code.

**Two planes.** `config` (below) is the *host plane* — your profile's plugin entry. It registers nothing model-visible (0.2.32, #330). The realm plane is the set of rows **inside** the `chapters` agent-preset (the `preset-chapters` declaration row at the foot of the bundle's `cordis.patch.yml`, mounted by `src/preset.ts`): the compaction *engine* row — which owns `thresholdRatio`, `retainRatio/retainTokens`, `maxTokens`, `compactionRetries/maxOverflowRetries`, `summarizationProvider/summarizationModel` (legacy override), `enrichmentTrigger` (`afterPush|idle|both|manual`), `elicitedPlot`, and `toolResultArtifactTokens` — and the `chapters-tools` row, which mounts the seven `chapters_*` tools and the three continuation door commands for chapters-preset sessions only. Shared names behave per plane — a profile overriding a shared tunable sets it in both places; design record §12.

The `#50` rule keys below are declared on the **host plane** only; the three the compaction checkpoint
also needs (`projectRulesDisplayCap`, `sessionRulesDisplayCap`, `rulesRelevance`) are *mirrored* into
the engine's `chaptersConfig` the way `elicitedPlot` and `enrichmentEnabled` already are — one
declaration read by both planes, so a head rebuilt by either path selects the same rules.

| Key | Default | Meaning |
|---|---|---|
| `harnessId` | hostname | this machine's identity: commit author, curation partition, rule authorship |
| `knowledgeRemote` | `''` | pre-bind an upstream (else `/chapters-link`) |
| `knowledgeMirrorDir` | `.dsh-knowledge` | pool-mirror directory per workspace — where the rules/knowledge reads that produce model-visible text look (#85) |
| `knowledgeProvider` | `auto` | transport policy: `auto` dispatches on the remote scheme (`treedx+` → TreeDX, else git); an explicit `git`/`treedx` must match the scheme or the link refuses |
| `codegraphEnabled` | true | CodeGraph integration: when the CLI is reachable it enriches chapters and boosts search; probed lazily, and an absent CLI is a no-op at every integration point |
| `codegraphEnrich` | true | use CodeGraph facts during the enrichment pass specifically |
| `codegraphSearchBonus` | 0.2 | ranking bonus (`search.rankEntries`) for search hits CodeGraph reports as structurally related |
| `projectKeyOverride` | `''` | wins over the remote-derived project key |
| `syncDebounceMs` | 30000 | coalesce window for post-archive pushes |
| `repairReportMaxLines` | 60 | #117: cap on printed `/chapters-repair` report lines — the finding COUNT always leads; this bounds only the listing |
| `treedxFetchTimeoutMs` / `treedxWorkspaceTtlSeconds` / `treedxLeaseRetries` / `treedxLeaseRetryDelayMs` | 15000 / 900 / 3 / 1000 | TreeDX transport tunables (fetch timeout, workspace TTL, lease retry count and delay) |
| `enrichmentEnabled` | true | **false makes the whole P2 ladder a pure no-op** — corpus stays fully working |
| `enrichmentModel` | `''` (conversation route) | the annotator override |
| `enrichmentMaxTokens` | 4000 | one auxiliary completion budget (annotation and the conflicts report). It has to cover **reasoning** tokens, not just the visible answer. The route used here ignores `max_tokens`, so this is headroom for providers that don't rather than a live limit; mining has its own budget |
| `enrichmentIdleMs` / `enrichmentBatchCap` | 60000 / 5 | the idle sweeper's quiet period — now a FALLBACK, not the main path — / chapters per PASS. Since #529 every archive moment drains the WHOLE backlog in capped passes: a full batch schedules its own follow-up 5 s later until a pass comes back short; a failing pass stops the chase (per PASS is also what a manual /chapters-enrich run chains through — since #565 a run drains ALL pending across passes, or `run <n>` for a user-set limit) |
| `vocabApply` | false | shadow (default) vs git-visible topic curation |
| `vocabCoMin` / `vocabOverlapMin` | 3 / 0.5 | trust thresholds for emergent vocabulary |
| `coreRulesBudgetTokens` | 1200 | the CORE RULES block in notices — **refuses with numbers, never clips** |
| `rulesCoreBonus` | 0.15 | per-machine rank bonus for core-approved rules |
| `sessionRulesEnabled` | true | deterministic `ADD RULE:` capture into the local session tier — zero model tokens, never staged to the pool |
| `rulesMinedPerChapter` | 3 | cap on mined rules per chapter; the cap counts rules **written**, so a duplicate cannot consume a chapter's budget, and 3 is the ceiling on what any one archived chapter can teach the session |
| `rulesMarkerPrefix` | `ADD RULE:` | the capture marker; matched at line start in **human-authored** messages only, so prose that merely mentions it is not a rule |
| `rulesEnrichment` | true | model-derived capture: a dedicated idle-batched mining call mines standing orders from each archived chapter — it runs at every archive moment (chasing its backlog, #529), never mid-turn, and never inside the annotation completion |
| `rulesAutoActivate` | true | whether a mined rule governs on arrival. It does by default — inferring what nobody said is the tier's purpose ([#50, Amendment 2026-10-21](https://github.com/fractalsynapse/dsh-chapters/blob/main/docs/knowledge-repo.md)). Off ⇒ mined rules are written `reviewOnly` and stay inert until you `approve` |
| `rulesModel` | `''` | route for the **dedicated mining call**: `''` or `conversation` uses the conversation route; `'provider/model'` (or a bare model on the conversation provider) overrides it. Runtime: `/chapters-rule model p/m` |
| `rulesMiningSliceChars` / `rulesMiningInputChars` | 16000 / 24000 | dedicated mining input bounds: chapter body slice / total input characters. Truncation is explicit; separate from the annotation slice |
| `rulesMiningMaxTokens` | 4000 | dedicated mining completion budget, separate from `enrichmentMaxTokens`; it must cover **reasoning** tokens (measured mining usage 1.1K–3.2K per chapter) |
| `rulesNearDuplicateThreshold` | 0.8 | deterministic body-token Jaccard threshold for mined-rule near duplicates; similarity at or above it suppresses a write in the target scope |
| `projectRulesDisplayCap` / `sessionRulesDisplayCap` | 12 / 12 | per-tier count caps on rules rendered into a rebuilt head — anything dropped is **announced by count**, never silently clipped |
| `rulesRelevance` | true | topic-overlap selection on (`search.rankEntries`, the same scorer as `chapters_search`); off ⇒ deterministic category→id order |
| `promptModel` | `''` | the model that **defines** the next work ([§28](/concepts/prompt-recommendations/)). Empty ⇒ the feature does not exist — zero calls, zero surface. Setting it (here, or at runtime with `/chapters-prompt model p/m`) **is** the enable: one knob, no second boolean to drift |
| `promptPushBirth` | false | whether a session's first event in a process appends the projection's `idle` record so the bar mounts from a push instead of one discovery pull (#218). **Default false is policy**: loading a session writes nothing to the timeline — every per-visit duplicate of #482/#497 rode this one path. Flip to `true` only where one saved pull matters more than that history. Not a feature enable: `promptModel` remains the single switch for the whole door |
| `goalInNotice` | true | carry the active goal into a continuation child's notice (the `## Goal` block); off removes the block, everything else byte-identical |
| `promptContextChars` | derived | budget for the suggestion input; **model-derived by default** — `contextWindow × promptContextRatio` at 4 chars/token when the prompt model is set via `/chapters-prompt model`, this key is the fallback when no window resolves, and the command stores an explicit pair beside the model when given numbers (#188) |
| `promptContextRatio` | 0.5 | share of the model's context window the derived budget takes — one rule, budgets 30× apart between a 32K and a 1M model |
| `promptMaxChars` | 4096 | cap on the recommendation (raised from 240 by #188 — a cap that cannot carry a paragraph cannot carry an instruction; settable beside the model). An over-cap answer is retried **once** with the cap restated, then refused — never truncated |
| `promptMaxRounds` | 0 | autorun ceiling for **goal-less** runs only — a run bounded by a goal answers to the goal's lifecycle, never this number (#188). **0 = unlimited, the shipped default since #505**: the loop's brakes are structural (one round per offer, human displacement, `off`). Runtime: `/chapters-prompt rounds <n \| unlimited \| show>` — the stored override beats this row and is what `/chapters-prompt state` prints |
| — | — | all three model keys take a `provider/model` route — `/chapters-models` lists the exact identifiers this host accepts, their context windows, and each key's current value (#173) |
| — | — | `/chapters-rule conflicts` has **no key of its own**: it runs one bounded stream call on the conversation route the session already has, **report-only**, never edits a rule. No route ⇒ the verb refuses honestly |
| `continuationBudgetRatio` | 0.25 | TOC + note share of the window *remaining after the header* |
| `chapterTokenTarget` / `chapterLimit` | 8000 / 8000 | soft per-chapter size / hard split |
| `mergeThreshold` | 0.3 | turn→chapter topic-merge τ (archive-time only) |
| `chapterOversizeFactor` | 2 | how far a chapter may run past `chapterTokenTarget` before the hard split (`chapterLimit`) cuts it |
| `lastResortArtifact` | true | #78 survivability: at the engine's last resort an oversized payload is artifact-backed with a stub rather than clipped — the seam switch (docs/host-compaction-seam.md) |
| `openRequestCarryMaxChars` | 4000 | #87: the newest human turn carried VERBATIM into a relief summary, capped at this many characters |
| `subagentAutoSave` | true | archive a subagent's completed turns into searchable chapters when its run settles (every settlement of a continuable child; the watermark makes repeats save only what is new). Save-only — creates no session, compacts nothing; enrichment is queued, never run per child. `false` unregisters the behavior entirely |
| `planInlineChars` | 900 | verbatim plan characters printed in a chapter's Plans block — the plan's **full** text is always an artifact, so this is display economy, never a data decision (`0` = pointer only) |
| `plansInNotice` | true | carry the plan block into a child's notice; renders **zero bytes** when the path holds no plan, so tape neutrality is the default |
| `goalNoticeChars` | 600 | the DISPLAY budget for the objective inside a carried `## Goal` block — the length is stated when it cuts, and the instruction lines are never cut (a truncated permission notice is worse than none) |
| `goalRearmOnCarry` | true | #349 (maintainer decision 2026-11-19): at a continuation birth, re-create an **ACTIVE** carried goal on the child through the host's goal service — the one authorized exception to the create_goal direct-human gate, scoped by `goalRearmDecision` (paused/blocked/complete/cleared never re-arm) and loud on every refusal. `false` restores the notice-only wording, byte-identical to the pre-decision notice |
| `planSeedMode` | true | seed `plan/mode {active:true}` into a **continuation** child when the archived span was still in plan mode, so the gate survives the boundary (measured: kernel accepts the two-event seed, the host's own projection folds it). Never for a branch, never after an approval — approving a plan exits plan mode |
| `plansInCheckpoint` | true | carry the operative plan into every in-place compaction checkpoint, the way the plot is carried — because shadowing can hide the chapter that holds it |
| `planCheckpointChars` | 1600 | how much plan text a checkpoint carries; the archive keeps all of it, and a truncated carry says so in the text |
| `retrievalHints` | true | put `## Finding things` in the child's notice — the three lookup verbs (`read`, `chapters_artifact`, `chapters_search`). Off ⇒ the notice is byte-identical to the pre-hint shape |
| `callArgArtifactTokens` | 0 (off) | above this, a tool-call *argument* is artifact-backed and the inline text is a bounded head. Off by default on purpose: switching it on changes chapter bytes wherever a `write` carried a whole file, which means your model tapes need re-recording |
| `toolResultDeferFloorTokens` | 200 | **archive-time** inline/defer floor: what a chapter keeps inline. Not the arrival floor below — similar names, two different decisions, and only the printed effective value (#351) tells you which one you just changed. Keep it **above** your chunk size: below it, stubs hide compaction and thresholds silently stop firing — measured |
| `toolResultArtifactTokens` *(realm row)* | **1600** (was 8000) | **arrival-time** floor: a tool result entering context is stubbed above this many estimated tokens and written to the artifact store instead. 8000 made the feature inert — the host caps a result near 50,000 chars ≈ 12.5K tokens, so only results already pinned at that ceiling qualified (measured: 3 of 505 and 14 of 5,262 deferred, 0.6% / 0.3%). Now **derived as 5% of the smallest window this preset serves** (32,768 × 0.05). Recomputed from committed size data: at 1600 → eadc 12/505 deferring 35% of result tokens, arcnexus 53/5,262 → 26%, platfolio 12/4,398 → 5%; at 1000 → 41/54%, 139/36%, 61/12%. A few percent of results for a quarter to a third of their bytes, and nothing is lost: every deferred payload is archived whole and answered by `chapters_artifact`. `/chapters-status` prints the floor in force and the number deferred per session (#351). |
| `artifactStoreRoot` | `.dsh-chapters` | workspace store (must be `read`-reachable) |
| `diagnosticsMaxBytes` | 8388608 | rotation size of the diagnostics sink (8 MiB) before it recycles |
| `noticeIndexCap` | 6 | **realm-row key, INERT in the host `config:` block (#354)** — it is declared in the host schema so a profile patch parses, but no host-plane code reads it and the shipped `chapters-engine` row omits it, so setting it under plugin `config:` changes nothing. Set it on the row to retune. What it does there: how many chapter lines the continuation notice lists — **the newest `cap`** (#342; before that it kept the oldest, so from chapter 7 on no checkpoint ever cited the chapter it had just written, while the overflow line claimed the omitted ones were the older ones). `0` lists every one. Past the cap the notice says so and points at `chapters_search`, and the listed lines keep their true numbers. Bounded size is what #56 needed: measured 287->335 bytes from 7 to 400 chapters (digits only) against 244->16,761 uncapped |
| `installChaptersPreset` | true | **inert since 0.1.18** — the preset is the `preset-chapters` row in the bundle patch; `disabled: true` on that row is the switch. Still accepted so an older profile patch parses |
| `compactionThresholdRatio` | 0.9 | **inert since 0.1.18** — it is `thresholdRatio` on the preset's `chapters-engine` row now (see [§17](/reference/configuration/) notes on the realm plane) |
| `fallbackPreset` | `chapters` | mounted for children when the caller's preset can't be resolved |
| `searchDefaultMaxTokens` | 400 | `chapters_search` result-packing budget |

## Loudness (issue #61)

Three keys decide how loudly failures speak. All host plane. (They sat inside the main table once; the table is the schema list, so they live here now.)

| key | default | what it changes |
|---|---|---|
| `diagnosticsLog` | unset → `<store-root>/diagnostics.log` | where refusals, deferred finalizations and door failures are appended. `DSH_CHAPTERS_ENGINE_ERRORS` overrides it; the literal `off` disables file logging (the profile logger still gets them). A value that is a stringified missing (`undefined`/`null` as the whole path) is refused as a sink and says so once — the plugin never writes a file named `undefined` into the working directory (#417). Before this, an unset variable meant **no trace on disk** — and three real compaction failures left none. |
| `warningsDisplayCap` | 6 | how many warning TEXTS a door prints before switching to `…and M more`. Counts alone hid 86 warnings across six saves, including the one that named a hollow chapter. |
| `segmentCandidateCapTokens` | 4000 | the ceiling on the oversized-result candidate list `chapters_segment` returns. Ranked by size, and the response always names what was withheld. The cap bounds the **total** and keeps every candidate that still fits — one oversized result never truncates the list (#343: the scan stopped at the first item that did not fit, and since results are ranked largest-first that was almost always item #2, so real sessions were offered exactly **1** candidate out of hundreds). |

Read the row values, change what you own, restart to reload. Next: [18. The continuation notice, annotated](/reference/notice/).
