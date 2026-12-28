# Verification

The checklist in `AGENTS.md` is short because it only lists what matters. This is how to actually
perform each check, with the numbers to record.

## Test Strategy First

Decide the harness in Phase 0, before Phase 1 code. Both reference plugins test their own way:
`dsh-compact` uses vitest (`vitest.config.ts`, `test/`, `e2e/`), `dsh-session-fork` uses `bun test`
with `tests/`.

The point of choosing early: several core guarantees are *pure functions* and must be unit-tested, not
hand-verified on a live profile every time.

| Unit-testable without a running harness | Why it must be automated |
|---|---|
| Range validation (ascending, non-overlapping, coverage ≤ ceiling) | A silent gap drops archived history forever |
| Chapter renderer: event slice → Markdown, including fence-escaping and artifact deferral | Deterministic input/output; the only cheap way to catch a renderer truncating at an embedded ```` ``` ```` |
| `anchoredBoundaryOf` → archive ceiling | Vendored kernel logic; drift is invisible until a chain is corrupted |
| TOC assembly from a fixture registry (flat, chronological, back-links) | Proves the DAG flattening without a live session |
| Preflight budget math and refusal message | The "never truncate" guarantee is one `if` away from being lost |

Kernel-dependent behaviour (durable create, sidebar listing, cache behaviour) cannot be unit-tested and
needs the live procedure below.

## Live Procedure

Install for every step, after building:

```bash
tsc -p tsconfig.json
dsh plugin --profile web add "link:$(pwd)"
# restart: Ctrl-C, then `dsh web`, then refresh the page
```

A restart recomposes every session's header, which resets cache state profile-wide. **All cache
measurements are only meaningful within one process generation** — record the generation (restart) with
the numbers, or the measurement is unreproducible.

### The Gate Checks

**G1 — The child is smaller than the parent.** *The* regression test for the seeding mistake.
Record the first-request `usage` of both. Expected: child ≈ system prompt + TOC + note, and **materially
below** the parent's. A child near the parent's size means it was seeded from the log — invariant 2
violated. Every other check can pass while this one fails silently, so check it first.

**G2 — The parent's cache is undisturbed.** Continue the parent; record `usage.cacheReadTokens` on the
step before the continuation and the step after. Expected: both high, no drop.

**G3 — The child builds a stable cache.** Send two messages in the child; `cacheReadTokens` should be
near-zero on the first and high on the second.

Steps 4, 7, 8 of the `AGENTS.md` list are G1–G3. They are the whole point of the design.

### Bound a mechanism by its invariants, never by a tally (#143)

A live leg that waits on a model-driven turn must assert what the mechanism **promises**, not what one run happened to
count. Measured proof, 2026-10-28, one commit and one realm (`heavy`, 32K window, `thresholdRatio: 0.45`, nothing
arrival-deferred): two live runs produced **8** and **38** `compaction/summary` events. The assertion was `passes ≤ 30`,
so the leg could go red with nothing broken — a red test that carries no information is worse than no test, because it
teaches the next reader to ignore it.

**Assert instead:**

1. **Progress per step** — every pass shadows at least one node. A zero-removal pass is the infinite loop any ceiling
   exists to catch, and it is the actual bug class.
2. **Monotonicity** — no node is shadowed twice; the shadowed set strictly grows. This is what rules out relief
   circling instead of converging.
3. **Post-condition** — relief leaves the surface under the realm's trigger. Read it from the engine's own decision
   note (`surface=… tok`, `window=…`, `ratio=…`, `shadowed=`, `shadowedTok=`, `nodes=`), which is durable bytes written
   **during** the run, not a parser's guess afterwards.

A count may stay as **runaway protection**, commented as such (`PASS_CEILING = 60`, ≈2× the worst observed) and never
cited as the claim. Two related traps this surfaced: (a) a row whose assertion lives in a branch the harness never
reaches passes while asserting nothing — the unit plane cannot produce a real commit, because the base engine returns a
result only for a live `Session`, so pin such claims in the leg or on a pure function that is genuinely called; and
(b) a field printed from a config key the realm does not carry reads `?` forever — measure the shape you *read*
(#153's `window=?`).

### A quoted sample is a contract (#389)

When a page shows output and tells the reader to compare against it — `operations/install.md` does exactly
this, and adds that anything else is a named problem — the quoted string stops being prose and becomes an
interface. It then has two failure modes, and the second is worse: the code changes and the sample goes
stale (a correct install looks broken, which happened for the roster line's trailing clause, fixed in #388),
or **the check built to catch that cannot fail.**

So the standing rule, and `tests/unit/doc-line-contract.test.ts` enforces all of it:

- **Derive, or compare to the derived value.** The strongest form is what #388 did — export the function
  that builds the line and have the test compose the documented sample from it. A general matcher is a
  backstop, not a substitute.
- **Whole-line anchored, always.** Prefix matching structurally cannot see truncation, which is the exact
  defect class.
- **Exclude vacuous patterns and say so out loud.** `dsh-chapters: ${m}` is a log wrapper, not a message;
  as a matcher it accepts every line. The first version of this audit reported a clean zero-findings that
  way, and the tell was a match attributed to the wrong file — a suspicious *attribution*, not a suspicious
  count. The gate asserts the excluded set is non-empty and prints it on every run.
- **Plant the failure.** The gate must reject a fabricated line AND accept the real one; without both, a
  zero means nothing.
- **Discover the corpus, do not list it.** A hand-written list of ten pages here contained two paths that
  never existed, and its own completeness check caught that — walking the tree found 37 real pages instead.
  A list narrows silently whenever anyone renames something.
- **Exclude history on purpose.** Changelog, project-state and backlog quote what older builds printed.
  "Fixing" them would erase the record, which is why they are filtered by an explicit pattern rather than
  omitted by silence.

Honest scope note: measured across those 37 current-state pages there are exactly **two** quoted
`dsh-chapters:` lines today, both in `install.md`, both matching. The value of the gate is prospective —
it is cheap insurance that the next quoted sample cannot drift the way this one did, and it is only trusted
because it demonstrably rejects a line that was never emitted.

### Host-shaped readers are checked against the installed dist (#355 item Z)

AGENTS has the rule — *"Inspect actual host payload fields and use fixtures of the real shape"* — and this
release proved the rule right and the enforcement missing: a fixture hand-written in the shape the code
*expected* passes against a reader that cannot work on real bytes. Three separate findings were that bug
(#339's `fiberState` stubs, #345's block-level `isError`, #355's item Z list), and every fix so far was
case-by-case. The mechanical form of the rule is now `tests/unit/host-shape-contract.test.ts`, which parses
the **installed** packages and asserts both directions:

- **What the host declares.** `@deepseek-ai/dsh-llm`'s `ToolResultMessage` carries `isError?: boolean` at
  **message** level, and the type surface contains **no block-level `isError` at all** — the fact that made
  the old reader return false for 13 of 13 real failures. `cordis`'s `FiberState` is a **numeric
  `const enum`** (`PENDING=0 … ACTIVE=2 … UNLOADING=5`), which is why comparing it to `'active'` is always
  false — the #339 defect.
- **What our code does with it.** `src/log-shape.ts` must read the message-level field; `src/preset.ts` must
  not compare `fiberState` to a string literal. A reader that silently stops matching the declared shape
  fails here rather than in production.

Every assertion is **non-vacuous by construction**: the test requires the interface it searched for to have
been found (`throw` if absent), so a renamed type or a moved declaration fails the run instead of quietly
producing an empty match set — the failure mode that made this release's first version of the corpus gate
report a false all-clear. Versions are printed on each run, so a dependency bump shows up as changed facts
rather than a green suite.

What this does **not** claim: that every fixture is dist-derived. It pins the two host shapes this audit
actually got wrong, and the mechanism by which new ones can be added. The residual gap (a fixture for some
other host field, unverified) stays open on #355 item Z rather than being ticked by the existence of this
file.

### Correctness Checks

| # | Check | Procedure | Passes when |
|---|---|---|---|
| 1 | Installs | `dsh plugin --profile web add "link:$(pwd)"` | no error; note that `add` alone does not activate |
| 2 | Tools listed | restart, open an agent session | `chapters_segment` and `chapters_continue` in the tool list |
| 3 | Files written | run a continuation on a 2-topic conversation | chapter files exist under `<store-root>/<root>/chapters/` |
| 4 | **G1** | see above | child first request materially smaller |
| 5 | TOC is the first message | open the child | its entire content is the TOC notice; nothing inherited |
| 6 | Durable and listed | restart `dsh web` | child still in the sidebar, still resumable |
| 7 | **G2** | see above | parent `cacheReadTokens` unchanged |
| 8 | **G3** | see above | child cache builds on turn 2 |
| 9 | Reachability | in the child, ask it to `read` a bullet path | returns real archived text. A **reachability** test, not file-existence — pass `ls` first to see the difference |
| 10 | Artifact deferral | archive a turn with a large tool result; mark it `inline: false`, then `read` the reference path | artifact written and path resolves; identical results stored once; **and** the same result is still written when inlined (deferral is a copy decision, not a data decision) |
| 11 | Cumulative TOC | a second continuation | first fork's chapters still listed, by ancestry walk |
| 12 | Sibling branches | continue an ancestor twice | two correct, non-colliding TOCs, each listing only its own ancestor path |
| 13 | Registry survives restart | restart, continue again | ancestry and next number resume; no reset to `001` |
| 14 | Atomicity | kill `dsh web` mid-continuation, restart, retry the same call | no orphan citation, no duplicate numbers, no TOC pointing at a missing file |
| 15 | Range validation | hand it overlapping ranges and a deliberate gap | refused with the offending range named — not silently archived wrong |
| 16 | Preflight refusal | force a note large enough to blow the budget | refused **before** any session is created, with token numbers; **no truncation** |
| 17 | Tamper detection | edit a chapter body on disk, then continue | `⚠ modified since archived` surfaced from the stored hash, not silent trust |
| 18 | `ctx.fs` absent | run in a configuration without the fs provider | clean refusal with an actionable message, not a crash |
| 19 | Turn boundary | attempt a continuation with an open turn | ceiling lands on a completed `turn/end`; the in-flight exchange is carried by the handoff note, not by a mid-turn cut |
| 20 | First-turn behaviour | open a fresh child, wait | confirm whether it acknowledges its own TOC (open question 2). If it does, the notice needs a stay-silent instruction |

### Evidence Map (as of probe round 26/26b, 2026-09-17)

Checks 1-19 were executed mechanically on the `.dshdev2` scratch profile
(the removed probe rounds/results; `spikes/` was removed in #776): 18 of 20 PASS with durable evidence — including
[15] overlap refusals naming the range, [16] budget refusals carrying numbers, [17] a tampered chapter
surfacing `⚠ modified since archived` inside a real child's notice, [14] an idempotent retry reusing
numbers `[1, 2]` with no duplicate chapters, [13] registry state read back across a process kill, [6]
continuation children AND fork siblings resuming across boots, [19]/[20] turn-boundary refusal and
creation-schedules-no-turn. [7][8][9] (cache gates) point at r11/r22/r23 evidence; [10] boot-level rests
on its L0 tests plus the citation-rule test; [18] is N/A because the store uses node:fs by design.
**Genuinely human-only:** sidebar/visual resume in a browser, `/compact` observed in a live UI, the
readability judgment of TOC prose and chapter bodies — plus optionally following one real 40KB tool
result into an artifact.

## Knowledge Layer — P1 Checklist (record §13)

| # | Check | Passes when | Evidence |
|---|---|---|---|
| K1 | Project identity | same repo URL, different spellings → one key; non-git cwd degrades honestly; local-path upstreams key off the resolved path | unit `repo.test.ts` (10) + `sync-local-upstream.test.ts` |
| K2 | Redaction at the chokepoint | a secret-bearing transcript never lands in a chapter or artifact, same secret → same marker | unit `redact.test.ts` + render chokepoint test; FINDINGS-era |
| K3 | Turn signatures, live | a completed real turn yields a signature with paths/terms from HUMAN content only | **live probe r35j (K5b)** + L0 `engine-adapter.test.ts` (real Session shape) |
| K4 | Topic-sequential composition | same-topic adjacent turns merge into one chapter; topic changes split; size cap splits | **live r36: merge proven (score 0.171 < τ, shared primary)**; L0 compose/anchor tests |
| K5 | Index | shards deterministic; incremental manifest gates commits; rebuild-from-empty == incremental | unit `indexing.test.ts` (7) |
| K6 | Search | topic>title>summary ranking, budget packing with total-vs-shown honesty, project scoping | unit `search.test.ts`; live r35j (K7: finds through a LOCAL-ONLY mirror) |
| K7 | Commands context-free | `/chapters-link` (4 modes: view / path / git-URL+token / `treedx+`URL+token), `/chapters-status` render as flow nodes; the model's context is unchanged | durable: `command/run`+`command/done` lifecycle events, no model/usage around them (e2e plane); r35j K2/K8; treedx modes: `link-treedx.test.ts` |
| K8 | Sync loop, success path | two machines over a REAL git smart-HTTP remote: publish → remote carries layout+index → clone sees it → search crosses | integration `sync-remote.test.ts` + **e2e `knowledge.spec.ts` — suite green 2026-09-18 (4/4, twice — also after the credential-move + three-mode link)**: browser composer link pushes to a live git-http-backend remote, status reaches 'synced', the child TOC carries the Project line + (N msgs), the debounced push lands `collections/`, and machine B searches A's chapters |
| K9 | Sync loop, degradation | remote down ⇒ local-only mode (mirror+index current, status names it); recovery rebuilds and pushes | `sync-remote.test.ts` degradation arc; **live r35j: link to unreachable remote, search still works, status 'local-only'** |
| K10 | Triggers fire | push scheduled after each archive (debounced); pull on first turn + pre-fork | **proven by K8's e2e run**: `collections/` reached the remote with no manual sync between fork and poll; L0 `scheduler.test.ts` + first-turn tests |
| K11 | Notice v2 | `Project:` line + per-chapter `(N msgs)`; legacy records never render a fake zero | r35j (K6, K6b); `notice.test.ts` |

Human-only rows (unchanged): sidebar visual resume, `/compact` observed in a live UI, TOC/chapter
readability judgment.

## Knowledge Transport Providers (record §15, Amendments 2026-09-21)

| # | Check | Passes when | Evidence |
|---|---|---|---|
| T1 | Seam preserves git behavior | provider selection defaults 'git' for every pre-existing record; all K1–K10 evidence still green after the refactor | full suite (276→285) with zero git-mode changes; `provider.test.ts` selection + migration rows |
| T2 | TreeDX publish/clone/search | machine A syncs (create→workspace→commit), B clones via the provider and `chapters_search` finds A's chapter through the materialized mirror | `treedx-sync.test.ts` (transport grade, stub) + **`treedx-live.test.ts` PROVEN against the real dev-auth container 2026-09-21** (born-head clone, publish→clone→search crossing, bad-token auth detail, head advance/lease reuse, binary blob round-trip) |
| T3 | Divergence & lease classes | moved head + staged work ⇒ `diverged` ⇒ rebuild-from-store republishes BOTH contributions; busy lease ⇒ bounded retry ⇒ `rejected` ⇒ pull-and-retry; failed push CLOSES its workspace (leases survive ttl otherwise — measured) | `treedx-provider.test.ts` (all three), `treedx-sync.test.ts` (rebuild converge) |
| T4 | Degradation with numbers | service down / token bad ⇒ `local-only` (offline mirror still publishes, commits, indexes, searches); `auth` detail carries the re-link instruction, never the token | `treedx-sync.test.ts` offline row; `treedx-provider.test.ts` auth row (token-sentinel absence) |
| T5 | Oversized refusal | a UTF-8 file above the service limit ⇒ refuse with the number, never truncate | `treedx-provider.test.ts` 1 MiB-413 row |
| T6 | Identity namespaces | `treedx+host/repo` key ≠ a git remote's key for the same canonical string (one pool per transport); stable across spellings (`/api/v1`, trailing slash, case) | `provider.test.ts` identity rows |
| T7 | Commands surface | `/chapters-link treedx+…` resolve-or-creates the managed repo, stores the token 0600 under the DSH home, records kind+repoId; view/status print provider + head | `link-treedx.test.ts` (5) |
| T8 | Dead-mirror self-heal | a pre-existing non-empty mirror dir (stale test residue, moved tree, abandoned pool) moves aside as `.stale-<ts>` and the clone proceeds — the old hard refusal made every later sync of an affected workspace a permanent deadlock (the r39 e2e class) | unit `sync.test.ts` self-heal row; `treedx-provider.test.ts` clone row (both providers); e2e boots now run dirty-free |
| T9 | Body-hash anchor round-trips | the frontmatter anchor hashes EXACTLY what `parseChapterFile` returns as the body (the writer appends `'\n'`; hashing bare `bodyText` made every real chapter look tampered to the enrich guard, which silently refused — host logger). Sanctioned writes preserve body bytes and re-anchor the registry's whole-file hash | unit `enrich-store.test.ts`/`enrich-wire.test.ts`; **the enrich e2e passed 2026-09-23 — the first time the ladder ever wrote through the real UI** |
| T10 | Host-plane enrichment route | `/chapters-enrich run` resolves a route from the last real tool-bearing session (`noteRoute` persists `enrichment.route`; the host has no live agent) — without it, a fork-only flow could never enrich | `enrich-wire.test.ts` + the passing enrich e2e |
| T11 | Git-plane auth honesty | a rejected credential (401/403) classifies as `auth`, never `network` — clone/pull/push carry it and the degrade-to-local-only status says `credentials rejected … re-link with /chapters-link`, not the unreachable-ghost (the TreeDX live lesson applied to git) | `git-auth-classification.test.ts` (5) over a REAL smart-HTTP remote with a token gate; classifier unit rows included |
| T12 | Corpus listing is complete | `paths/list` paginates (limit 100, base64 offset cursor) — `corpusPaths` follows `nextCursor` to the end; a second machine materializes EVERY file past a page boundary | `treedx-sync.test.ts` pagination row (150 files over the paginating stub); the live container (>100 paths) proves it at the real service |
| T13 | The human entry surface | `/chapters-link` all four modes incl. refusals (no-token non-loopback, junk target), `/chapters-status` renders each fact ONCE (a duplicate-`Provider:` line was caught here), `/chapters-enrich` verbs, legacy workspace-token migration to the DSH home (0600, old file deleted) | `link-git-commands.test.ts` (11), `token-migration.test.ts` (4) |
| COV | Both coverage ledgers are statement-grade and run | `npm run coverage:ci` — the GATED deterministic ledger (c8 over all unit+integration, `--check-coverage` at 85% statements/branches/functions/lines; enforced in hosted CI, which is GREEN end to end 2026-09-25) — currently **98.11% stmts / 86.44% branch / 93.8% funcs @ 549 tests, zero skips with the TreeDX container up** (the plans-carriage work added 80 rows and RAISED branch coverage from the 85.61% this row used to quote). `npm run coverage:e2e` — seven-project replay under E2E_COVERAGE=1; boots run lib/*.js with REAL source maps (tsconfig `sourceMap`) remapped by c8/v8-to-istanbul; first ledger **80% stmts / 62% branches / 74% funcs** — it corrected the earlier line-range estimate honestly (tools.ts 99% lines → 72% statements). The 2026-09-23 audit then closed most of that gap at the DETERMINISTIC plane: the engine's construction/listeners/degraded-summarize/plot-elicit/finalize-guard paths (`engine-lifecycle.test.ts` — real cordis `Context()`, real base engine, injected llm/tokenMeter fakes: engine.ts 40→91% stmts), every tool wrapper's success/refusal/missing-caller surface (`tools-surface` + `tools-branches` + `tools-deep-branches`), the TreeDX error taxonomy via one-shot stub faults (`treedx-provider-branches`) and parser-shape drift via injected `fetchImpl` (`treedx-parser-branches`), the local-path git transport arms (`gitops-branches`), host-command error arms (`host-command-branches`), and the pure planners (vocabulary/enrich/indexing/search/arrival/archive — `rules-vocab-branches`, `enrich-planner-branches`, `indexing-branches`, `notice-search-rules-branches`, `render-archive-ladder-branches`, `pure-branches`). It also caught one REAL bug on the way: `canonicalizeRemote` carried embedded `user:token@` credentials into the project key (pasting a remote with and without creds forked the pool — now stripped, pinned in `pure-branches.test.ts`). Gotchas pinned in the script header: c8 filters include/exclude BEFORE remapping (`--include=src/**` against lib-path profiles zeroes the report). Neither ledger alone is the claim; the e2e one makes index/render-in-browser paths that no deterministic test can see accountable |
| H1 | Corpus carries no project instructions | host-injected context (instruction files, runtime snapshot, skill catalog, our own TOC notice — event-level AND `<system-reminder>` spans inside human messages) renders as a countable `⟦omitted:host-injected …⟧` marker, never bytes; conversation survives verbatim and byte-identical | unit `injections.test.ts` (15) + `render.test.ts` rows; integration `corpus-hygiene.test.ts` (archive→sync→remote→pull→search sentinel-absence, and legacy-store-publishes-unchanged anti-migration guard); e2e stays AGENTS-BLIND (tape masking) |


## Plans Carriage (docs/plans-carriage.md, implemented 2026-10-09)

A session plan is one `tool/call` for `exit_plan_mode` whose `arguments.plan` carries the whole
markdown, answered by a `tool/result` that carries the human verdict. There is no plan document in
the log, so EVERY row below is about reading those two events the same way in three places — the
renderer, the segmentation tool, and the child's notice.

| # | Check | Passes when | Evidence |
|---|---|---|---|
| P1 | Verdict classification is right for every host shape | approved (`{approved:true}` / the fixed render text), rejected ("keep planning" + feedback), dismissed (takeover text), `failed` (the review never opened: no channel, service reloaded, outside plan mode, no `#` heading), pending (NO result event) — and a `superseded` rule that only fires for a same-title later submission | unit `plans.test.ts` (23) over fixtures copied from `@deepseek-ai/dsh-plan-mode/lib/index.js:230-289`; the pairing primitives are pinned separately in `log-shape.test.ts` (7) |
| P2 | `pending` is never printable as approval | a plan with no result renders "NO RESULT: the review was never answered"; the notice adds "do NOT implement it", and the word `approved` appears nowhere in that row | unit `plans.test.ts` + `render-plans.test.ts` + `continue-plans.test.ts`; integration notice assertion |
| P3 | Full plan bytes are retrievable | archive → the artifact file EXISTS on disk → its bytes equal the submitted plan (modulo the § 9 redaction chokepoint) → `chapters_artifact` `toc` lists the plan's own headings with line numbers and `search` reaches a phrase by SHA alone | integration `plans-carriage.test.ts` (4, real `node:fs` + real registry domain); unit `render-plans.test.ts`, `plans-engine.test.ts` (engine path parity: the same block from `buildFinalizedChapter(s)`) |
| P4 | `plan/mode` is not a silent hole | the event renders as a `mode` line, folds last-value-wins into `planMode:` frontmatter/record, and stays OUT of `unrenderedSeqs` — while an unnamed event type STILL lands there | unit `render-plans.test.ts` + `plans-engine.test.ts`; the pre-existing `render.test.ts` `mystery/event` row is unchanged |
| P5 | The plans block is MEASURED, never exempted | with the block on, the same archive REFUSES at a budget where the block-off variant passes; refusal carries both numbers | unit `continue-plans.test.ts` (the paired-measurement row); `preflight` untouched (`src/continue-core.ts:147-161`) |
| P6 | A plan above the ceiling is carried and named | `chapters_segment` returns `livePlans` (seq > `archiveCeiling`) and `modeActive`; the notice prints `NOT ARCHIVED — parent log seq N only`, and promises no artifact for bytes the store does not hold | unit `plans-tools.test.ts` (4) + `continue-plans.test.ts`; integration `plans-carriage.test.ts` (the open-review row) |
| P7 | Plan bodies obey the injection screen | a `<system-reminder>` span inside a plan is removed (countable marker upstream), while a plan that QUOTES `AGENTS.md` in prose survives verbatim — and credential patterns are redacted in BOTH the printed head and the stored blob | unit `plans.test.ts` + `render-plans.test.ts` (H1 family) |
| P8 | A plan-less path is byte-identical to pre-feature | no `## Plans in this chapter` block, no `plans:`/`planMode:` frontmatter lines, no `## Plans` in the notice, and `chapters_segment` emits no `planHint` — the whole feature is conditional on there being a plan | unit `render-plans.test.ts`, `continue-plans.test.ts`, `plans-segmentation.test.ts`, `plans-tools.test.ts`; integration `plans-carriage.test.ts` |
| P9 | Both carriage paths agree | the CONTINUATION path (`chapters_continue`) and the ENGINE path (in-place `summarize`/finalize) render the same block and the same record facts, including a verdict that lands past a composed chapter boundary — which is why `renderChapter` scans the whole event list, not its own range | unit `plans-engine.test.ts` (5) + `render-plans.test.ts`; zod round-trip of `plans`/`planMode` through the registry in `plans-engine.test.ts`, legacy rows gaining nothing |
| P10 | Artifact citations resolve wherever they were written | a chapter's `artifacts/aa/<sha>.txt` reference resolves whether the blob sits at the STORE ROOT (arrival stubs) or inside the ANCESTRY TREE (`<store>/<root>/artifacts/…`, where `writeArchive` puts deferred results and every plan) — before this fix the second form was unreadable through `chapters_artifact`, which is what "every byte remains retrievable" actually promised | `artifact-query.test.ts` rows + integration `plans-carriage.test.ts` (`resolveArtifactWithMirror` over the real tree) |
| P11 | The browser plane runs in the chain | `/plan <message>` → a real `exit_plan_mode` call → the host's review card opened and answered by a real CLICK → fork; asserts the submission's bytes are the artifact's bytes (or provably only-redacted), `planMode: inactive` from the fold, a `kind: plan` document on disk, and that the BRANCH child carries **no** `## Active plan` and no call-out while still citing the archive; plus a guard that no `compaction/*` entered the journey | `tests/e2e/plans.spec.ts` = chain project `plans` (13 s replay, no LLM; 3-entry tape). **Scope, learned at cost:** the continuation leg was REMOVED from this journey because a tape freezes the model's tool ARGUMENTS — my scripted upstream derived `chapters_continue` ranges from the ceiling the live segment tool reported while distilling (30 here), and the runner's session lands at 29, so `validateRanges` refused the stale input (correctly). A journey whose recorded request embeds a machine-specific seq cannot be hardware-neutral. Continuation semantics — `## Active plan`, `## Previous plans`, the seeded `plan/mode`, the checkpoint carry — are covered by the deterministic plane (`continue-plans`, `plans-engine`, `plan-documents`, the § 10 kernel probe) and the in-place path by the heavy/arrival/enrich/fanout journeys. Tape provenance: scripted upstream, see `tests/fixtures/model-tape/plans/PROVENANCE.md` |

| P23 | **Retired in 0.1.17 with the legacy copy** (support floor 0.2.0): `installChaptersPreset` and `presets/chapters/` are deleted, so there is no installed file set to half-delete. The key is ACCEPTED-and-inert since 0.1.18 — removing it would make an existing profile patch fail to parse, and a bundle that will not mount is worse than a key that does nothing | see P24 |
| P24 | The preset is a **visible declaration row**, and the row composes on every host in range | `preset-chapters` is inserted by our own `cordis.patch.yml` with the preset definition in its `config`, mounted by `@fractalsynapse/dsh-chapters/preset` (`src/preset.ts`) — the visible Loader entry the host's own presets are, overridable and `disabled`-able from a profile patch, with the registration's lifetime yielded to Cordis (an `apply()`-scoped disposer un-registered it: measured as `register()` succeeding with the roster WITHOUT `chapters`). Rows the host cannot import are dropped and NAMED, because one unresolvable child makes the whole preset `broken` | 15 rows in `preset-declaration.test.ts`, **each verified to fail on the mutation it guards** (ralph re-disabled, an unknown pruner key, `toolFilter` restored, `{{cwd}}` restored, the durable id renamed) — plus real boots of the packed tarball on 0.2.0-rc.2 (`roster: present`, `inventoryRows: 28`, `unusableRows: []`, tool-schedule pruned), 0.2.1-alpha.4 (`registered`, `inventoryRows: 29`, nothing pruned) and 0.1.5-rc.1 (boots; the row says the host cannot register rows) |
| P21 | The continuation has a **human-pulled door**, and the two doors cannot drift | `/chapters-continue` = `deterministicCommand({intent:'continue'})`, the same builder as `/chapters-fork`; only name/verbs/intent/no-directive prose differ; archive semantics identical (everything since the watermark). CLIENT SIDE, same discipline: the assistant row registers both doors from ONE runner (`src/client/doors.ts` `makeDoorRunner` + a two-row `DOOR_ACTIONS` table) — a composer-only continue left the user with a created child and no affordance | unit `continue-command.test.ts` (7 rows) incl. the **no-drift row**: same events in ⇒ same ranges, titles and plan facts out of both doors; the no-plan case, the refusal naming its own door, and approved ⇒ NOT seeded vs still-planning ⇒ seeded `['user/message','plan/mode']`. Unit `client-doors.test.ts` (7 rows) pins the two client rows (distinct id/order/label/command, the fork label frozen for the specs), that ONE child-id regex parses BOTH door wordings, that both rows fire their own command through the same body, and — by reading the server's own templates — that the reply wording the client parses is still what `deterministicCommand` emits. Browser: project `fork` asserts BOTH buttons render |
| P22 | The continuation shape is covered **in the browser**, on every push | the leg that a tape could not carry (§ 15) is back, driven by the command — no model request, no frozen `endSeq`; asserted from the child's durable log without switching the UI: `## Active plan`, the operative plan by title with its real verdict, `plan document:` and `chapters_artifact` citations, `## Finding things`, no seeded gate after approval, exactly one synthetic notice (invariant 2) | `tests/e2e/plans.spec.ts` project `plans` — replays in ~14 s with no LLM/GPU, eight-project chain green |
| P18 | Search answers **without a pool linked** — the findability audit | `buildLocalCorpus` walks the workspace store (chapters, `kind: plan` documents, rules) and answers through the SAME scorer as the mirror door (`rankEntries`), so ranking cannot drift between doors; artifacts are deliberately not indexed (they answer to `chapters_artifact`); the answer names its door ("searched this machine's store, N docs, no pool mirror") so a session never reads *this machine only* as *the whole project*; "nothing matched" (`documents>0`) is distinguished from "nothing here" (`empty`); a pool miss falls back to the local store before answering empty | unit `local-corpus.test.ts` (5) + integration `find-without-a-pool.test.ts` through the real tool wrapper — the empty answer used to be born in the wrapper, not the pure function |
| P19 | A child is TOLD the lookup verbs | the notice gains a three-line `## Finding things` naming `read` (chapters), `chapters_artifact` (deferred blobs, path or bare sha) and `chapters_search` (everything else), plus the one fact a model cannot infer — that plans are searchable **as plans** (`kind: plan`) and rules arrive from other machines; `retrievalHints` (default on) off ⇒ the notice is byte-identical to the previous shape | unit rows in `find-without-a-pool.test.ts` (on/off goldens); measured that NO committed tape prefix contains a seeded notice, so the change costs no re-record, and the eight-project chain replays green |
| P20 | Kernel-drift gate on the seeded continuation | the seed depends on two host facts: `plan/mode` is a KNOWN event type and is NOT surface-eligible. Read from the kernel's OWN exported predicates (`KNOWN_SESSION_EVENT_TYPES`, `isSurfaceEligibleType`, `isAppendSurfaceEvent`, `adoptSessionEvent`) rather than reimplemented, so the gate fails on a change of kernel INTENT, not on refactoring. Without it, a host upgrade turns a gated child into an ungated one with every existing test still green | unit `host-seed-contract.test.ts` (4 rows, 0 skips against the pinned host; skips loudly naming the missing package if the host is absent) |
| P12 | A plan is queryable AS a plan | each submission becomes its own `kind: plan` document in the same tree, so pool transport, mirror rehydrate and the corpus index carry it unchanged; `loadCorpus` keeps the file's own kind instead of flattening it to the directory's; `chapters_search` answers a plan query with the plan | unit `plan-documents.test.ts` (5) + integration row in `plans-carriage.test.ts` (asserts the published path, the indexed kind and the search hit) |
| P13 | Plan numbering never touches chapter numbering | plans allocate through their own registry counter (`nextPlanNumber` / `reservePlan`, attempt-keyed, idempotent under retry); a chapter number is never consumed, and names come from the registry rather than a directory scan so siblings cannot collide | unit `plan-documents.test.ts` (counters, retry reuse, writer-without-plan-allocation stays additive) |
| P14 | A directive is never annotated, and superseding never overwrites | enrichment skips any document whose own frontmatter says `kind: plan` (a rename cannot disarm it); a revised plan leaves the earlier document's bytes intact and both stand in the store | unit `enrich-plan-documents.test.ts` (3) + integration evolution row |
| P15 | Plan mode survives a continuation only when it should | seeded `plan/mode` ONLY for `intent: 'continue'` while the fold says active (measured: kernel accepts the two-event seed, host projection folds it to `active:true`, one-event control does not); never for a branch, never after an approval — because approving a plan EXITS plan mode | unit `continue-plans.test.ts` (four rows: seed shape, approved-no-seed, branch-no-seed, `planSeedMode:false`) against the installed-kernel probe recorded in docs/plans-carriage.md § 10 |
| P16 | The notice reads the intent, not just the log | continuation → `## Active plan` + `## Previous plans on this path` (marked history); branch → zero bytes, plans live in the cited chapters and as documents; the mode statement is either "the directive above is live" or "this child starts OUTSIDE plan mode", never both | unit `plans.test.ts` (seeded/unseeded/branch rows) |
| P17 | The one injection-screen exception is named, not open-ended | `kind:'plugin' + plugin:'plan-mode' + form:'notice'` archives verbatim; any other plugin notice, snapshot or instruction shape still screens; `isHumanAuthored` (which drives topic signatures and `(N msgs)`) is unchanged | unit `injections.test.ts` (two rows, incl. wrong-form and wrong-plugin negatives) |
## Repair (#60) — recovering an archive from the durable log

| # | Claim | Procedure | Status 2026-10-22 |
|---|---|---|---|
| R1 | The auditor finds the measured damage | `node scripts/chapters-repair.mjs --home <lab> --project <cwd> --cwd-override <lab-tree>` on a COPY of SAIP's live registry + store + 26 session logs | **PASS** — 436 findings: hollow 5, empty-artifact 335, never-archived-span 19, unregistered-file 73, ghost manifest 2, stuck reservation 2. Matches the manual audit exactly. |
| R2 | A repair re-derives lost knowledge | apply, then grep for three phrases that previously matched 0 files | **PASS** — span 5265-5467 (the "foundational to the project" hosting brief) is now in `chapters/030-hosting-…-plan-1.md`; 719 moves across 3 passes |
| R3 | Repair converges (idempotent) | run apply again; the third pass must move 0 | **PASS** — pass 3 = 0 moves; audit falls 436 → 3 findings |
| R4 | What it will NOT do | 3 files remain: two `015-*.md` claiming one number. Re-registering needs a new number = renumbering a chapter → refused, with the reason printed | **PASS** — residue is a human decision, reported as such, not silently "fixed" |
| R5 | Nothing is deleted or rewritten | after a full apply, the husk files still exist (copied to `.repair-quarantine/`), the registry keeps every record (append-only), and the log's md5 is unchanged | **PASS** |
| R6 | The run is reversible | `restoreRepair` walks the journal backwards; new files return from quarantine | **PASS** — `tests/integration/repair-apply.test.ts` |
| R7 | Dry-run is genuinely read-only | registry bytes and directory listing identical before/after | **PASS** — pinned by a row |
| R8 | LIVE application | `~/.dsh` is read-only to the agent sandbox (EROFS), so SAIP and this repo have NOT been repaired for real | **BLOCKED on the user**: run `node scripts/chapters-repair.mjs --project /home/adrian/Projects/saip --apply all --yes` yourself, or approve the sandbox |

Known limitation, stated rather than hidden: an audit through `ctx.fs` cannot list a directory, so it
reports `blindSpots: ['orphan-file','test-litter']`; the offline script has `readdir` and sees them.

## Removal (#255) — deleting bad chapters for real

The wrong-project-prompt case: bytes that should not be in this project's memory leave the store and the
mirror, while the registry stub holds the watermark and the durable log stays complete (invariant 1).
Every row below was written before the implementation (docs-first), then flipped with the named proof.
Rows verified 2026-11-02 on the branch `feature/255-chapter-removal`; deterministic suites only — no
browser or model leg is claimed here (M11 records the tape-stability check).

| # | Claim | Procedure | Status 2026-11-02 |
|---|---|---|---|
| M1 | A `removed` stub holds the watermark | archive-tail after removing the newest chapter: the next save starts ABOVE the removed `endSeq`, never re-capturing it | **PASS** — `tests/unit/registry.test.ts` ('archiveWatermark counts removed stubs'); the three reduce sites read ALL records by construction, no tombstone filter added anywhere |
| M2 | The one predicate excludes it everywhere | TOC (`collectEntries`), index build, enrichment candidates, plan rows all omit `removed`; grep finds no second status list | **PASS** — `registry.test.ts` rows + gate `tests/unit/one-predicate.test.ts` (compares against tombstones outside registry.ts fail the build); `enrich-wire.ts` swept to the predicate, old inline shape now pinned absent in `repair.test.ts` |
| M3 | Shared blobs survive | two records name one artifact sha; remove one ⇒ blob on disk, the other chapter still verifies | **PASS** — `removal.test.ts` orphan-math row + `commands-removal.test.ts` apply row (shared blob present after apply) |
| M4 | Orphaned blobs and plan docs die with the chapter | deletion set lists file + artifacts + planDocs; bytes match the dry-run exactly | **PASS** — `removal.test.ts` (owned blob + planDoc in set), `commands-removal.test.ts` (dry-run set == apply set) |
| M5 | Journal precedes deletion | fail the journal write ⇒ zero unlinks, record unmutated; partial unlink ⇒ journal names exactly what went | **PASS** — `removal.test.ts` rows 'a journal that cannot be written' (file-where-dir-goes ⇒ zero unlinks) and 'failing second unlink is journalled as partial' (directory-at-blob-path ⇒ status partial, problems in journal) |
| M6 | The mirror publishes the deletion and never rehydrates it | clone paths unlinked before sync pass; commit shows `git rm`; `rehydrateStoreFromMirror` restores 0 for stub-owned names | **PASS** — guard rows in `tests/integration/sync.test.ts`; clone unlink in `removal.test.ts`/`commands-removal.test.ts`. The `git rm` line itself follows from `stageAllAndCommit`'s workdir-vs-HEAD diff (established #60 behavior); no new live-push leg was added in v1 |
| M7 | Index and search go clean | `buildIndexInClone` shard + `chapters_search` after removal omit the chapter; TOC of a NEW continuation omits it | **PASS** — `sync.test.ts` dead-topic-shard sweep row (+ the pre-existing slug-vs-filename cleanup bug it exposed, fixed and pinned); `buildIndex` stub row; search reads corpus files, which are gone |
| M8 | Dangling citations are reported and logged | removal output prints referrers; `<tree>/removals/missing-access.log` gains the lines; a later dead-citation miss appends too | **PASS** — dangling rows in `removal.test.ts` + `commands-removal.test.ts` (dry-run prints referrer list; report reads ledger); structured relay pinned in `continue.test.ts` (`onIntegrity` modified + missing arms), plane append wired in tools.ts ports |
| M9 | Restore re-derives byte-identically, under a NEW number | journal → restore: file renders from the log, sha matches the journal's, old number stays spent; a zero-message span refuses | **PASS** — `tests/integration/removal-restore.test.ts` (5 rows: identity, unrecoverable, idempotent, renders-nothing, ledger) |
| M10 | Ids cannot cross projects or guess | unknown id ⇒ near candidates; ambiguous pool path ⇒ refusal; foreign store-root path ⇒ refusal; dry-run is default | **PASS** — `removal.test.ts` resolve rows (bare basename across two sessions refuses; pool path disambiguates) + `commands-removal.test.ts` foreign-tree and unknown-verb refusals; NOTHING-WRITTEN asserted byte-intact |
| M11 | No recorded request byte changed | token-level anchor diff + the acceptance job replaying the UNTOUCHED corpus | **PASS with a correction, stated honestly**: the prompt-byte anchor DID move (`710e0052829e2b50 → ffbcad76bc71008c`) — token diff names exactly one added literal, the `/chapters-remove` command `description`, human catalog text. Tape prefixes serialize messages only: no recorded request carries it (grep across the corpus: zero), and the acceptance job replayed **9/9 legs green on this commit** (run 41561341047). Per docs/development.md rule 1 the stamp was re-taken on that green replay (`lib=bb2ddb1808e3f568`). Zero re-records; the earlier "no model-visible byte" wording in this row was wrong before measurement and is superseded by it. |

## Two-Tier Rules — SPEC (record §7.1, §7.3–§7.9; issue #50)

Rows **R1–R10 verified 2026-10-20** except **R-e2e**, which this host cannot run (see the last row
and §13 P3c). Each row below was written docs-first and then proven to fail on the mutation it
guards — the mutation runs are named per row so a future reader can repeat them. The P3 rows above
stay the shipped-behavior record; these extend it with the session tier.

| # | Claim | Status | How it is witnessed (and the mutation that proves it) |
|---|---|---|---|
| R0 | The empty tier still renders **zero bytes**, and the pre-#50 option shape renders **byte-identically** to the previous builder | ✅ verified | The golden literal was captured by running **HEAD's** `buildRulesSection` over the same fixture and diffing it against the new one (text-equal, kind-equal, only the non-rendered `withheld` field added). On the checkpoint path an empty set asserts neither header nor announcement appears |
| R1 | A rule survives an in-place compaction | ✅ verified | `rules-checkpoint.test.ts` drives the **REAL realm engine** through `summarize()` and reads the text that would be prefilled next: project rule + session rule verbatim, project before session (positional precedence); a parent's rule rides the child's checkpoint (R1b — the tier binds the TREE); over budget the omission is announced. Mutation: dropping `rulesSection` from `leadSections` breaks 3 of 4 rows |
| R2 | `chapters_continue` carries both tiers; `chapters_fork` carries project and **zero session bytes** | ✅ verified | `rules-doors.test.ts` asserts the asymmetry through the shared renderer, and a **source-shape row** fails if `tools.ts` or `engine.ts` calls `buildRulesSection` directly — two rule-pickers would drift apart invisibly (the same argument that pins `rankEntries` and `doors.ts`) |
| R3 | `ADD RULE:` is deterministic and free | ✅ verified | `session-rules.test.ts` (8 rows): line-start-only, minimum length, dedupe; the two injection screens (`isHumanAuthored`, `stripReminderSpans`) each with a positive and a negative; assistant-restatement never captures (the amplification path); idempotent across repeated turn/ends; numbers honor registry **and** disk; §9 credential screen; listener containment (disabled / missing cwd / throwing store). The module holds no `ctx.llm` reference at all |
| R4 | Session rules never reach the shared pool, on **either** provider | ✅ verified | `rules-transport.test.ts`: a real git pool (A stages project only, B pulls and never sees the session file, A still renders it locally — exclusion ≠ invisibility) and the TreeDX stub's commit tree. Mutation: deleting the single `isSessionRuleFile` skip reddens both |
| R5 | Mined rules are governed by **policy**, not by proof that a human said them, and each one carries its **warrant** (§7.5, Amendment 2026-10-21) | ✅ verified | `rules-mining.test.ts` (20 rows): `rules` is OPTIONAL so the old three-field answer still validates; bounds (≤3 **written** per chapter, sub-minimum dropped, a garbage `rules` value cannot cost the annotation); the quote check is a LABEL — `stated` when the chapter's human bytes contain it, `inferred` when they don't, and BOTH govern under the default `rulesAutoActivate: true`; the row named "THE REVERSAL, PINNED" asserts exactly that, and the rendered head shows `inferred from ch.N — nobody said it` beside the text with the agent required to name the rules it applied; `autoActivate: false` writes `reviewOnly: true` and renders NOTHING until `approve` (a curation fact — the write-once file is byte-compared unchanged); assistant prose is inadmissible even as a label; ladder rows prove human-bytes-only evidence, mining before the hash-guarded write, `rulesEnrichment: false` logging the drop, an unwired plane WARNING, a throwing sink not losing the annotation, and `rulesModel` making a second call on its own route whose answer replaces the annotation pass's; `/chapters-rule active` prints the posture and the inferred count. Mutations: predicate ignoring `reviewOnly` → 2 rows; `autoActivate` ignored → 2; `rulesModel` ignored → 2; basis classification collapsed → 1 |
| R6 | Selection is deterministic and announced | ✅ verified | Shuffled input order yields byte-identical selection; two identical runs render identical text; the withheld line appears exactly when `shown < active`, and its ABSENCE is asserted when no cap is set. `active`/`chapters_rules` return the counts even when nothing was withheld, so "you are seeing all of it" is a fact |
| R7 | Nothing was silently clipped anywhere the budget bites | ✅ verified | Token ceiling still returns `refusal` with per-rule numbers and now counts **both** tiers; the checkpoint announces the omission instead of squeezing; the door path still refuses the continuation with numbers (§1.2) |
| R8 | Ungoverned never looks like governed | ✅ verified | `/chapters-status` prints an `Identity:` line with the divergence warning — and this repo's own non-git test workspace hit that branch during verification, which is the honest evidence the warning is not theoretical; `chapters_rules` answers "no linked project" separately from "nothing approved on this machine" separately from "nothing captured this session"; the head states the zero-project tier only when session rules are actually governing it |
| R10 | Every chapters session — fresh, continued, or DELEGATED — is told to use `chapters_rules` and `chapters_search` | persona row parsed from the shipped patch: the suffix names both tools, names delegation, keeps the `PLOT:` discipline, adds no unregistered prompt variable, and remains matched by the plot template-echo guard. Verified by mutation — dropping `chapters_rules` from the suffix reddens the row |
| R11 | Rule ancestry crosses the delegation edge, and every door uses the ONE walk | `tests/unit/rules-lineage.test.ts` (8 rows: header-only parent, transitive mixed edges, one-way direction, cycle termination, the 64-expansion cap with its loud flag, unknown session, throwing reader, anti-drift). Verified by mutation: disabling the header edge reddens 4 rows |
| R9 | A conflict is reported, never resolved | ✅ verified | `conflicts` wrote no file (directory listing asserted unchanged), the prompt explicitly forbids rewriting, and with no conversation route the verb refuses rather than half-answering |
| R10 | Losing a checkout is re-derivation, not corruption | 🟡 partial | `parseRuleMarkers` is deterministic over message text and capture dedupes against disk, so a replay fills gaps without duplicating — but the **end-to-end wipe-and-replay row is not written**. The mining half is now re-derivable by re-running the ladder, and capture dedupes against disk, so a replay fills gaps rather than duplicating. |
| R-e2e | The browser plane: a live model, the `rules` journey, the new tool in the header | ❌ cannot run on this host | `npm run test:e2e:replay` **refuses by name** (`tests/e2e/boot.ts:130`: the pinned host predates preset declaration rows). The re-record this feature owes is queued with the `dev/dsh-host-lock` move in `docs/backlog.md` — stated, not skipped silently |

**First live witness (2026-10-21, `npm run mining:probe`).** Three real archived chapters of this repo,
mined by `qwen3.8-flash` — the model that powers live sessions here — through the shipped code paths
(`buildMineInput` → `parseMinedRules` → `quoteIsHuman` → `captureMinedRules`), local :8080 down so the
token-plan hosted route was used. Nine rules captured (the 3-per-chapter cap bound every chapter),
**6 stated / 3 inferred**, and all three inferences came from the one chapter with ZERO human bytes —
a subagent chapter — which is exactly what the classification should do. The model's own `basis` claim
was the weaker signal: chapters 2 and 3 each declared only 1 stated rule, while the plugin's check
found 3/3 quotes genuinely present in the human text. So the label is earned from evidence, not from
the model's say-so, and the head rendered all nine in 479 tokens with nothing withheld at a cap of 12.
On quality: none of the nine was wrong or unsafe; the three inferences were arguably the most
transferable ("verify decisive architectural claims in shipped code before treating them as settled").
n = 3 chapters on one repo's own history is not proof, but it is no longer nothing.

**A cost finding, stated twice because the first version was wrong.** The probe reported completion
usage of 969–3237 tokens against a 700-token request. The inference I drew — that the annotation
ceiling was truncating mining — was **wrong**: a direct test of the same route with a 64-token cap
still produced 113 tokens with `finish_reason: stop`, and usage itemizes
`completion_tokens_details.reasoning_tokens`. `max_tokens` is advisory on this provider, not
enforced, and reasoning counts toward completion usage. So nothing was truncating; what was true is
that the ceiling had no business being a literal at three call sites (900/900/600) sized for
pre-mining answers. It is now `enrichmentMaxTokens`, default **4000** — above the observed 3.2K —
because a *strict* provider would enforce it, and one that itemizes reasoning deserves a budget that
covers the thinking. The lesson stays worth recording: a usage number is not evidence about a
mechanism until the mechanism is tested directly.

**Inference QUALITY had no witness when the posture was set; the first data is below and it is thin.** The mechanisms are proven against fixtures; nothing here can say how often a small model infers a *correct* standing order, now that inferences govern by default. That is the open risk of the 2026-10-21 decision, and the measured first step is cheap: point the enrichment route at a reachable model, run `/chapters-enrich run` over real archives, then read the `stated` vs `inferred` ratio in `/chapters-rule list --scope session`. If inferences are wrong more often than a human catches them in replies, the answer is `rulesAutoActivate: false` — not a new evidence gate (the amendment records why the gate was the wrong instrument). The box's GPU driver was unreachable when this landed (`nvidia-smi` cannot talk to it), so no vLLM boot and no real mining pass ran.

**Two environmental facts, learned the hard way on 2026-10-20 and worth repeating.** (1) The
deterministic suites need **Node ≥ 24** (`package.json` engines); on Node 22 every test file fails
with `ERR_NO_TYPESCRIPT`/unknown-extension, which looks exactly like a broken change and is not one.
(2) Under `npm run coverage:ci`'s parallel load the real-HTTP-git files
(`git-auth-classification`, `sync-remote`) intermittently failed with an EPIPE blamed on their
`before` hook. It was **recorded as a box-level flake and left alone — which was the wrong call**: the
"prove it predates my diff" step was right, and stopping there was not. The cause was real and is now
fixed in the rig: the test git server wrote each request body into a CGI child's `stdin` with **no
error listener**, so a child that had already exited raised an async EPIPE with no handler, which the
runner reported as uncaughtException after the test ended. Guards now sit on the child's three
streams and on both request/response objects ([tests/integration/http-git-server.ts](http-git-server.ts));
three consecutive combined runs since then are 800 pass / 0 fail. Lesson for the next agent, in the
repo's own style: a pre-existing failure is still a failure.
Ledger on this branch: **93.16% statements / 85.53% branches / 90.01% functions** — the gate holds.

## Rules Identity and Capture Scope — P0 (#784)

**SPEC rows.** These are the deterministic acceptance rows for Amendment 2026-12-21 (record §15).
Live host/dev-instance journey evidence for the new operator verb is a separate claim and is not
asserted by this table.

| Row | Claim | Status | Evidence |
|---|---|---|---|
| P0-1 | Marker and mined session capture dedupe only against the target's activation tree (self/ancestor), while project-tier body dedupe stays global | ✅ deterministic | `session-rules.test.ts` rows *session marker capture — identical body in an unrelated/same/ancestor session tree*; `rules-mining.test.ts` rows *mined session capture — identical body in an unrelated/same/ancestor session tree* and *session capture — project-scoped body dedupe remains global across session trees* |
| P0-2 | An unresolved or truncated ancestry walk falls back to own-session dedupe and reports it; it never suppresses against an unseen tree | ✅ deterministic | `session-rules.test.ts` *session capture — unresolved or truncated ancestry dedupes only against the own session* |
| P0-3 | Rule numbers and ids accept arbitrary digit lengths and canonicalize (no 3-digit ceiling), including command resolution and allocation | ✅ deterministic | `session-rules.test.ts` *rule numbering — four-digit / five-digit numbers allocate and parse without reuse*; `rules-commands.test.ts` *rule id parsing — four- and five-digit ids canonicalize in command resolution* |
| P0-4 | Duplicate ids are retained by collection and fail loudly on every single-id/read surface; no Map overwrite | ✅ deterministic | `rules.test.ts` *rule id collision — collection reports the id and all paths without overwriting*; `rules-commands.test.ts` *list shows every colliding row and a collision error* and *view/approve/revoke/pin refuse an ambiguous id*; `rules-doors.test.ts` *chapters_rules and the rebuilt head refuse the ambiguous set* |
| P0-5 | The local session-rule migration is dry-runnable/read-only, journals apply, quarantines originals, writes unique successors, is idempotent, and rolls back only verified hashes; ambiguous facts and project-scoped collisions refuse apply | ✅ deterministic + live-store dry-run + disposable-store journey | `rule-migration.test.ts` (seven rows); a read-only plan over this workspace's live `.dsh-chapters` reported 4,257 colliding `1000-*` files, 4,256 files to renumber (`dev2/1001`…`dev2/5256`), 0 out-of-scope collisions, 0 ambiguous facts, and created no migration directory; the disposable-store apply/rerun/rollback journey is recorded below |
| P0-6 | The default annotation mining contract matches Amendment 2026-10-21: inference allowed, quote optional, quote check classifies and `rulesAutoActivate` authorizes | ✅ deterministic | `rules-mining.test.ts` *annotation mining contract — prompt allows inference and an optional quote* and *a quote-less inferred rule parses and is labelled inferred*; existing quote/reversal rows remain green |
| P0-7 | Candidate checks and relevant suites | ✅ observed with stated limits | `npm run typecheck`, `typecheck:client`, `build` green; unit suite 1740 tests / 1739 pass / 0 fail / 1 todo; non-live integration 201/201 pass; full `npm test` 1940/1945 executed pass, 5 failures are `treedx-live.test.ts` because the configured TreeDX at `127.0.0.1:4000` is unreachable; `typecheck:e2e` remains red in untouched e2e files; `corpus:check` passes with its build-stamp advisory |
| P0-8 | Live host/browser journey for the P0 user-visible surfaces, in a disposable workspace store and without touching the live `.dsh-chapters` store | ✅ live dev instance (real model) | Session `session-0e8e1995-0ad1-40ee-bd75-4c91d6fac45c` in a second dev-image web container on `127.0.0.1:3082` with `/workspace` bound to `var/p0-web-workspace`; provider `qwen-token-plan` / `qwen3.8-flash`; transcript and file-state hashes below |

**Live dev-instance journey (2026-12-21, candidate `342acc6`).**

- Image: `dsh-chapters-dev:latest` rebuilt from candidate `342acc6` with `DSH_HOST_VERSION=0.2.2-rc.5`
  (the maintained pin; the checked-in `dev/install/.env` still carries the stale `0.2.1-rc.2` value and
  was overridden for the build). `./dev.sh proof` passed on this image: `initialize OK`, `prompt
  accepted, streaming…`, `proof: PASS — … one roundtrip`.
- Workspace: a second web container from the same dev image, same entrypoint, live profile patch and
  credentials, with `/workspace` bound to the scratch directory `var/p0-web-workspace`. The live
  `.dsh-chapters` store was not read or written by this journey. The browser journey ran through the
  dev web UI; the SDK gateway path does not dispatch custom plugin slash commands on host 0.2.2-rc.5
  (`session/query` recognizes built-in commands only).
- The workspace's session was created through the UI with one real model turn and recorded
  `agentPreset: "chapters"`. Two colliding session rules (`dev2/1000`, same session) were then seeded
  into the disposable store. `/chapters-link /workspace/kb-pool.git` returned
  `Linked to local upstream /workspace/kb-pool.git` and `Sync: synced`.
- Collision listing and refusal:
  - `/chapters-rule list --scope session` returned `[error]` with both rows and
    `RULE ID COLLISION — 1 id(s) resolve to multiple files (no rule was overwritten)`.
  - `/chapters-rule view dev2/1000` returned `[error] rule id collision for dev2/1000: … — refusing to
    choose one; run /chapters-rule migrate-ids (dry-run first) or repair the duplicate files`.
  - A model prompt to call `chapters_rules` recorded `tool/call` name `chapters_rules` and the tool
    result `{"ok":false,"error":"rule id collision: dev2/1000 -> rules/dev2/1000-deploy-beta-collided-rule.md | rules/dev2/1000-general-alpha-collided-rule.md — no rule was selected or overwritten; …"}`.
- Migration journey:
  - `/chapters-rule migrate-ids` (dry-run) reported `1 collided id(s); 1 session file(s) would be
    renumbered by migration 20261222T033516902Z-0e00d3a2`, survivor
    `rules/dev2/1000-deploy-beta-collided-rule.md`, and `rules/dev2/1000-general-alpha-collided-rule.md
    -> rules/dev2/1001-general-alpha-collided-rule.md (dev2/1001)`. Rule bytes were unchanged.
  - `/chapters-rule migrate-ids apply` reported `migrate-ids apply complete: 1 rule file(s) renumbered,
    migration 20261222T033518426Z-2514330e, journal … — originals quarantined`. After apply the store
    held the unchanged survivor (`1000-deploy…`, sha256 `eb36af674d6c`), the new successor
    (`1001-general…`, `b3806900e8d6`), the quarantined original (`1000-general…`, `6f5b61276cd1`), and
    the journal.
  - Re-running `/chapters-rule migrate-ids apply` returned `migrate-ids apply: no duplicate rule ids
    remain — no-op`.
  - `/chapters-rule migrate-ids rollback 20261222T033518426Z-2514330e` returned `1 item(s) restored —
    original bytes preserved, journal retained`. The original `1000-general…` returned with sha256
    `6f5b61276cd1`; the `1001-general…` bytes moved to `rolled-back/`; the survivor was unchanged.
  - `/chapters-rule list --scope session` again returned the collision error with both `dev2/1000`
    rows, proving rollback restored the user-visible state.

All P0 user-visible surfaces behaved as specified on the live dev instance; no P0 defect was found.
The live workspace store remains unmigrated; only the read-only dry-run plan reported in P0-5 has
examined it.

After the journey the focused suites (`rules.test.ts`, `rules-commands.test.ts`, `rules-doors.test.ts`,
`rule-migration.test.ts`, `rules-mining.test.ts`, `session-rules.test.ts`) were rerun: 93 tests / 93
passed / 0 failed; `npm run typecheck` exited 0; `git diff --check` was clean.

**P0 verification completion — disposable-store command/artifact transcript (2026-12-22, staging `4a026b0`).**

This re-ran the remaining P0 user-visible verification against a disposable workspace store. The
workspace was created under `var/p0-784-verify-2026-12-22T23-10-34-772Z/workspace`; the live
workspace `.dsh-chapters` store was not passed to any function, read, or written. The run started
with two colliding session rule files (`hD/1000`), exercised `/chapters-rule list --scope session`
and the `chapters_rules` tool refusal over the ambiguous active set, then ran
`/chapters-rule migrate-ids` dry-run, apply, idempotent re-run, and rollback. The full transcript,
command outputs, artifact SHA-256s, and migration journal are below. Apply quarantined the original,
wrote a unique successor, the idempotent re-run was a no-op, and rollback restored the original
bytes while retaining the journal. Focused P0 suites were rerun in the same candidate:
`165 tests / 165 pass / 0 fail` (`rule-migration.test.ts`, `rule-migration-edge.test.ts`,
`rules.test.ts`, `rules-commands.test.ts`, `rules-doors.test.ts`, `rules-edge-coverage.test.ts`,
`session-rules.test.ts`, `rules-mining.test.ts`, `rules-lineage.test.ts`, `rules-checkpoint.test.ts`,
`rules-vocab-branches.test.ts`, `rules-transport.test.ts`, `session-rule-backlog.test.ts`);
`npm run typecheck` and `git diff --check` exited 0. No defect was found; no source behavior changed
in this verification increment.

```text
DISPOSABLE_WORKSPACE=/home/adrian/Projects/dsh-chapters/var/p0-784-verify-2026-12-22T23-10-34-772Z/workspace
LIVE_STORE_REFERENCED=false
--- setup: two collided session rules (hD/1000) for sess-d
seeded .dsh-chapters/rules/hD/1000-general-first.md sha256=8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f
seeded .dsh-chapters/rules/hD/1000-deploy-second.md sha256=182dd924c6f35b3474118a3cee66ef537803ff23d81cb1fa029a311994eb57d6
$ /chapters-rule list --scope session
[error] id           scope    status     pin   category       title
hD/1000      session  inactive       deploy         Second collided rule — rules/hD/1000-deploy-second.md
hD/1000      session  inactive       general        First collided rule — rules/hD/1000-general-first.md

RULE ID COLLISION — 1 id(s) resolve to multiple files (no rule was overwritten):
- hD/1000: rules/hD/1000-deploy-second.md | rules/hD/1000-general-first.md
$ chapters_rules {"query":"verify the collided active set"}
{
 "ok": false,
 "error": "rule id collision: hD/1000 -> rules/hD/1000-deploy-second.md | rules/hD/1000-general-first.md — no rule was selected or overwritten; run /chapters-rule migrate-ids (dry-run first) or repair the duplicate files."
}
--- artifacts (before dry-run)
dir        .dsh-chapters/
dir        .dsh-chapters/rules/
dir        .dsh-chapters/rules/hD/
182dd924c6f35b3474118a3cee66ef537803ff23d81cb1fa029a311994eb57d6  .dsh-chapters/rules/hD/1000-deploy-second.md
8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f  .dsh-chapters/rules/hD/1000-general-first.md
dir        .dsh-knowledge/
$ /chapters-rule migrate-ids
[success] rule id migration dry-run — read-only, no files written
1 collided id(s); 1 session file(s) would be renumbered by migration 20261222T000000000Z-9e148b3e
- hD/1000 — survivor rules/hD/1000-deploy-second.md; files: rules/hD/1000-deploy-second.md | rules/hD/1000-general-first.md
  rules/hD/1000-general-first.md -> rules/hD/1001-general-first-collided-rule.md (hD/1001)
journal would live at /home/adrian/Projects/dsh-chapters/var/p0-784-verify-2026-12-22T23-10-34-772Z/workspace/.dsh-chapters/rule-migrations/20261222T000000000Z-9e148b3e/journal.jsonl
--- artifacts (after dry-run)
dir        .dsh-chapters/
dir        .dsh-chapters/rules/
dir        .dsh-chapters/rules/hD/
182dd924c6f35b3474118a3cee66ef537803ff23d81cb1fa029a311994eb57d6  .dsh-chapters/rules/hD/1000-deploy-second.md
8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f  .dsh-chapters/rules/hD/1000-general-first.md
dir        .dsh-knowledge/
$ /chapters-rule migrate-ids apply
[success] migrate-ids apply complete: 1 rule file(s) renumbered, migration 20261222T000000000Z-491194b0, journal /home/adrian/Projects/dsh-chapters/var/p0-784-verify-2026-12-22T23-10-34-772Z/workspace/.dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/journal.jsonl — originals quarantined; run rollback 20261222T000000000Z-491194b0 to reverse
PARSED_MIGRATION_ID=20261222T000000000Z-491194b0
--- artifacts (after apply)
dir        .dsh-chapters/
dir        .dsh-chapters/rule-migrations/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/
c8036fd5a713a8ec5a50ada3680a468c9c4e490815f444fbc2f864569eaa4cc0  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/journal.jsonl
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/
8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md
dir        .dsh-chapters/rules/
dir        .dsh-chapters/rules/hD/
182dd924c6f35b3474118a3cee66ef537803ff23d81cb1fa029a311994eb57d6  .dsh-chapters/rules/hD/1000-deploy-second.md
f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903  .dsh-chapters/rules/hD/1001-general-first-collided-rule.md
dir        .dsh-knowledge/
--- migration journal (full, after apply)
{"v":1,"event":"migration-start","at":"2026-12-22T00:00:00.000Z","migrationId":"20261222T000000000Z-491194b0","storeRoot":"/home/adrian/Projects/dsh-chapters/var/p0-784-verify-2026-12-22T23-10-34-772Z/workspace/.dsh-chapters","counts":{"collisions":1,"items":1}}
{"v":1,"event":"item-intent","at":"2026-12-22T00:00:00.000Z","fromId":"hD/1000","fromPath":"rules/hD/1000-general-first.md","toId":"hD/1001","toPath":"rules/hD/1001-general-first-collided-rule.md","quarantinePath":"rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md","originalSha256":"8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f","successorSha256":"f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903","bodySha256":"bd86f567d016fb1d6b9870cd87b34479be247f5d89f52840fdfd6aa1c4544473"}
{"v":1,"event":"item-quarantined","at":"2026-12-22T00:00:00.000Z","quarantinePath":"rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md","sha256":"8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f"}
{"v":1,"event":"item-written","at":"2026-12-22T00:00:00.000Z","toPath":"rules/hD/1001-general-first-collided-rule.md","sha256":"f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903"}
{"v":1,"event":"item-done","at":"2026-12-22T00:00:00.000Z","fromPath":"rules/hD/1000-general-first.md"}
{"v":1,"event":"migration-end","at":"2026-12-22T00:00:00.000Z","status":"complete","applied":1}
$ /chapters-rule list --scope session
[success] id           scope    status     pin   category       title
hD/1000      session  inactive       deploy         Second collided rule
hD/1001      session  inactive       general        First collided rule
$ /chapters-rule migrate-ids apply
[success] migrate-ids apply: no duplicate rule ids remain — no-op
--- artifacts (after idempotent rerun)
dir        .dsh-chapters/
dir        .dsh-chapters/rule-migrations/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/
c8036fd5a713a8ec5a50ada3680a468c9c4e490815f444fbc2f864569eaa4cc0  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/journal.jsonl
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/
8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md
dir        .dsh-chapters/rules/
dir        .dsh-chapters/rules/hD/
182dd924c6f35b3474118a3cee66ef537803ff23d81cb1fa029a311994eb57d6  .dsh-chapters/rules/hD/1000-deploy-second.md
f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903  .dsh-chapters/rules/hD/1001-general-first-collided-rule.md
dir        .dsh-knowledge/
$ /chapters-rule migrate-ids rollback 20261222T000000000Z-491194b0
[success] migrate-ids rollback 20261222T000000000Z-491194b0: 1 item(s) restored — original bytes preserved, journal retained
--- artifacts (after rollback)
dir        .dsh-chapters/
dir        .dsh-chapters/rule-migrations/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/
ab8e5ede964c4c643367bc2e81a0112d4c1e5fe3d85134a55a62e0af600e5041  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/journal.jsonl
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/
8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/rolled-back/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/rolled-back/rules/
dir        .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/rolled-back/rules/hD/
f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903  .dsh-chapters/rule-migrations/20261222T000000000Z-491194b0/rolled-back/rules/hD/1001-general-first-collided-rule.md
dir        .dsh-chapters/rules/
dir        .dsh-chapters/rules/hD/
182dd924c6f35b3474118a3cee66ef537803ff23d81cb1fa029a311994eb57d6  .dsh-chapters/rules/hD/1000-deploy-second.md
8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f  .dsh-chapters/rules/hD/1000-general-first.md
dir        .dsh-knowledge/
--- migration journal (full, after rollback)
{"v":1,"event":"migration-start","at":"2026-12-22T00:00:00.000Z","migrationId":"20261222T000000000Z-491194b0","storeRoot":"/home/adrian/Projects/dsh-chapters/var/p0-784-verify-2026-12-22T23-10-34-772Z/workspace/.dsh-chapters","counts":{"collisions":1,"items":1}}
{"v":1,"event":"item-intent","at":"2026-12-22T00:00:00.000Z","fromId":"hD/1000","fromPath":"rules/hD/1000-general-first.md","toId":"hD/1001","toPath":"rules/hD/1001-general-first-collided-rule.md","quarantinePath":"rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md","originalSha256":"8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f","successorSha256":"f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903","bodySha256":"bd86f567d016fb1d6b9870cd87b34479be247f5d89f52840fdfd6aa1c4544473"}
{"v":1,"event":"item-quarantined","at":"2026-12-22T00:00:00.000Z","quarantinePath":"rule-migrations/20261222T000000000Z-491194b0/quarantine/rules/hD/1000-general-first.md","sha256":"8de70c7c61aca58c225a9f6f06085257c67843890cd3e0e226b60ce0ebc0869f"}
{"v":1,"event":"item-written","at":"2026-12-22T00:00:00.000Z","toPath":"rules/hD/1001-general-first-collided-rule.md","sha256":"f85c438fef41579c80a22f4f3d949671f9463461f965ece8d5ba3896e7463903"}
{"v":1,"event":"item-done","at":"2026-12-22T00:00:00.000Z","fromPath":"rules/hD/1000-general-first.md"}
{"v":1,"event":"migration-end","at":"2026-12-22T00:00:00.000Z","status":"complete","applied":1}
{"v":1,"event":"rollback-start","at":"2026-12-22T00:00:00.000Z","migrationId":"20261222T000000000Z-491194b0"}
{"v":1,"event":"rollback-item-done","at":"2026-12-22T00:00:00.000Z","fromPath":"rules/hD/1000-general-first.md","toPath":"rules/hD/1001-general-first-collided-rule.md"}
{"v":1,"event":"rollback-end","at":"2026-12-22T00:00:00.000Z","status":"complete","restored":1}
$ /chapters-rule list --scope session
[error] id           scope    status     pin   category       title
hD/1000      session  inactive       deploy         Second collided rule — rules/hD/1000-deploy-second.md
hD/1000      session  inactive       general        First collided rule — rules/hD/1000-general-first.md

RULE ID COLLISION — 1 id(s) resolve to multiple files (no rule was overwritten):
- hD/1000: rules/hD/1000-deploy-second.md | rules/hD/1000-general-first.md
$ chapters_rules {"query":"verify the restored collided active set"}
{
 "ok": false,
 "error": "rule id collision: hD/1000 -> rules/hD/1000-deploy-second.md | rules/hD/1000-general-first.md — no rule was selected or overwritten; run /chapters-rule migrate-ids (dry-run first) or repair the duplicate files."
}
--- verification result
dry-run kind=success expected=success
apply first/rerun kind=success/success
rollback kind=success
migrationId=20261222T000000000Z-491194b0
```

## Rules Generation — P1 (#785)

Candidate: `a6f27f1` (P1 implementation). The P1 contract is the Amendment 2026-12-22 in
`docs/knowledge-repo.md`; the 16 named regression rows are implemented in
`tests/unit/rules-mining.test.ts`.

| Row | Claim | Status | Evidence |
|---|---|---|---|
| P1-1 | Mining is a dedicated bounded idle-batched call; annotation neither asks for nor parses rules; default route is conversation unless `rulesModel` overrides | ✅ deterministic | `rule mining — dedicated call is used by default and annotation rules are ignored`; `rule mining — empty rulesModel and conversation use the conversation route; an explicit route overrides it`; `rule mining — the dedicated call is idle-batched and never per-turn` |
| P1-2 | The dedicated slice and completion budget are larger than the annotation slice, bounded, and separately configurable | ✅ deterministic | `rule mining — the dedicated slice and budgets are bounded and separate from annotation`; host/realm schemas declare `rulesMiningSliceChars`, `rulesMiningInputChars`, `rulesMiningMaxTokens`, `rulesNearDuplicateThreshold` |
| P1-3 | Per-chapter funnel counters distinguish no candidates, schema-invalid, length/quote drops, exact dedupe, other-tree matches, near-duplicates, written, and cap | ✅ deterministic + live | `rule mining funnel — counters distinguish no candidates, schema-invalid, length/quote drops, exact dedupe, near-duplicate, and cap`; `rule mining funnel — other-tree matches are counted but do not suppress (P0 tree scope)` |
| P1-4 | Near-duplicate detection is deterministic token-set Jaccard, scoped like exact dedupe, and suppresses same-tree/project paraphrases while allowing other-tree ones | ✅ deterministic + live | `rule mining — near-duplicate detection suppresses same-tree paraphrases and allows other-tree paraphrases`; `rule mining — near-duplicate threshold and token normalization are deterministic and pinned` |
| P1-5 | Local append-only chapter-mining receipts record chapter body hash, model, prompt version, and funnel; a fresh receipt skips the call and changed chapter/model/prompt version re-mines | ✅ deterministic + live | `rule mining — a receipt records chapter hash, model, prompt version, and funnel counters`; `rule mining — a fresh receipt skips the call; a changed chapter, model, or prompt version re-mines`; `rule mining — a valid empty answer writes a receipt; malformed output writes none`; `rule mining — receipts are local and never enter the sync plan or model context` |
| P1-6 | Mining prompt has durable/general positive examples, rejected one-off examples, and an explicit `{"rules":[]}` empty answer; prompt version is carried and recorded | ✅ deterministic | `rule mining — prompt examples separate durable/general rules from one-off task details`; `rule mining — the prompt requires an explicit empty answer when nothing durable applies`; `rule mining — the prompt version constant changes when the prompt changes`; `rule mining — a dedicated mining failure does not block or roll back annotation` |
| P1-7 | Candidate checks | ✅ observed | Focused rule/mining suites: 107 tests / 107 pass / 0 fail. Full unit suite: 1754 tests / 1753 pass / 0 fail / 1 todo. Integration suite excluding the unreachable TreeDX-live file: 201/201 pass. `npm run typecheck`, `typecheck:client`, `build`, and `corpus:check` exit 0; `git diff --check` clean. |
| P1-8 | Live dev-instance journey | ✅ live dev instance (real model) | Candidate `a6f27f1` image rebuilt with host `0.2.2-rc.5`; disposable web container (`127.0.0.1:3082`, `/workspace` = scratch `var/p1-web-workspace`), model `qwen-token-plan/deepseek-v4.1-flash-1214`, session `session-85fd56e9-7844-48f4-8318-1009f32e24f3` |

**Live P1 journey.** `/chapters-save` archived one chapter (`Saved: 1 chapter(s) archived (seqs 0..20)`).
`/chapters-enrich run` drained it; the first receipt was recorded with
`model: "qwen-token-plan/deepseek-v4.1-flash-1214"`, `promptVersion: "rules-mine-v1"`, and funnel
`candidates=2, schemaValid=2, droppedLength=0, droppedQuote=0, dedupedSameTree=0, dedupedOtherTree=0,
nearDuplicateSameTree=0, nearDuplicateOtherTree=0, written=2, capped=0`, writing
`a1d572d3d29d/001` and `a1d572d3d29d/002`.

`/chapters-rule reprocess` was deferred twice while the host enrichment drain held the lease, then
started. Its state closed with `rules.reprocess ended: 1 chapter(s) mined, 0 rule(s) written, 0
deduped/capped, 1 skipped`, and the receipt file still held one line — the fresh receipt skipped the
call. For the near-duplicate leg, one mined rule was replaced in the disposable store with a close
paraphrase, the original file and receipt were removed, and reprocess ran again. The new receipt had
`nearDuplicateSameTree=1, written=1`, with written id `a1d572d3d29d/1000`; the funnel caught the
paraphrase rather than accumulating it. The live store was not used or modified.

Remaining P1 scope note: automatic idle-batch processing still follows the existing annotation-pending
queue; chapters annotated before P1 need the explicit `/chapters-rule reprocess` repair to receive
mining and receipts (or a fresh annotation-model change). The dedicated offer/call itself is
independent and runs before annotation whenever the ladder processes a chapter.

## Rules Generation — P2 (#786)

Candidate: `5254ab8` (P2 implementation), corpus re-record `5ec82c2`, edge coverage `e01942d`, and
verified stack head `8531baf`; docs-first contract `aea8075`. The P2 contract is the Amendment
2026-12-22 in `docs/knowledge-repo.md`; the 15 named regression rows are implemented in
`tests/unit/rules.test.ts`, `tests/unit/rules-doors.test.ts`, and `tests/unit/rules-commands.test.ts`,
with 15 additional edge rows in `tests/unit/rule-migration-edge.test.ts` and
`tests/unit/rules-edge-coverage.test.ts`.

| Row | Claim | Status | Evidence |
|---|---|---|---|
| P2-1 | `chapters_rules` filters by `scope` and exact `category`, overrides per-tier display caps with `limit`, and always reports the filtered shown/withheld counts | ✅ deterministic + live | `chapters_rules — scope project/session/all filters the rendered tiers`; `chapters_rules — category filter applies to both tiers and withholds over the filtered set`; `chapters_rules — limit overrides per-tier caps and still announces withheld counts`; `chapters_rules — invalid scope or limit is refused by name`; `chapters_rules — token budget still refuses rather than clips when limit is high` |
| P2-2 | Category-directory visibility follows the selected scope and is omitted under a category filter | ✅ deterministic | `chapters_rules — category directory follows scope and is omitted under a category filter` |
| P2-3 | Relevance is deterministic weighted category 4 / title 2 / body 1 with singular/plural normalization, pinned-first and category/id tie order | ✅ deterministic | `rules relevance — category and title matches outrank body-only matches`; `rules relevance — singular/plural normalization is deterministic and pinned`; `rules relevance — pinned rules remain first and ties keep category/id order` |
| P2-4 | `/chapters-rule promote` creates a NEW proposed project rule preserving body/category/title/provenance, leaves the session rule untouched, and is idempotent for an identical project body | ✅ deterministic + live | `rule promotion — promote creates a new proposed project rule and leaves the session rule untouched`; `rule promotion — promote preserves source session, category, body, and provenance`; `rule promotion — promote is idempotent for an identical existing project rule`; `rule promotion — allocate past mirror project numbers that have no local record yet` |
| P2-5 | Promotion never approves or activates the new project rule; per-machine approve remains a separate fact | ✅ deterministic + live | `rule promotion — promote never approves or activates the new project rule`; `rule promotion — promote refuses unknown/colliding ids and non-session rules`; live command/result evidence below |
| P2-6 | No model-visible tool auto-promotes a session rule | ✅ deterministic | `rule promotion — no model-visible tool auto-promotes a session rule` (`src/tools.ts` exposes no promotion verb; `chapters_rule_propose` still calls the proposal/add path) |
| P2-7 | Candidate checks | ✅ deterministic + CI | Focused P2 suites 63/63 and the 15 edge rows pass; full unit suite 1785 tests / 1784 pass / 0 fail / 1 todo; integration excluding the unreachable TreeDX-live file 201/201; `npm run typecheck`, `npm run typecheck:client`, and `npm run build` exit 0; `git diff --check` clean. The corpus was re-distilled and stamped (`lib=08de5986e9bab1a4`, `promptAnchor=c4fdb3032399cb5b`); `npm run corpus:check` exits 0. GitHub CI run `50992992206` is green on all jobs, including `typecheck · build · unit + integration` and `acceptance — tape-replay legs, no LLM` (9m29s). |
| P2-8 | Live dev-instance journey | ✅ live dev instance (real model) | Candidate `5254ab8` image `dsh-chapters-dev:p2`, disposable container `dsh-p2-web` (`127.0.0.1:3082`), scratch workspace `var/p2-web-workspace`, host `0.2.2-rc.5`, model `qwen-token-plan/deepseek-v4.1-flash-1214`, session `session-2b04322a-2e7f-45f3-8332-55675985c7c3`; the live workspace store was not used or modified. |

**Live P2 journey.** The disposable session linked a local pool (`/chapters-link ./kb.git`, project key
`6d0d42e1-5abe-5826-993e-ebf87d7fcd22`, harness `e0c523dd33a7`) and seeded three session rules plus
five project rules (one proposed, four core) through the disposable workspace. Durable events:

- `command/done` seq 6 for `/chapters-rule list --scope session` showed `e0c523dd33a7/101`, `102`,
  and `103` as active session rules.
- `command/done` seq 8 for `/chapters-rule promote e0c523dd33a7/101` replied `promoted session rule
  e0c523dd33a7/101 to PROJECT rule e0c523dd33a7/206 (proposed, category testing)` and named the
  per-machine approve command. The new file `206-testing-session-test-matrix.md` carried
  `status: proposed`, `derivedFrom: marker`, the original `sourceSession` and `authoredAt`; the
  source session rule was untouched; no core fact existed for `e0c523dd33a7/206` before approval.
- `command/done` seq 10 for `/chapters-rule approve e0c523dd33a7/206` replied `CORE on THIS machine`;
  the local `curation.jsonl` then held
  `{"type":"rule-status","rule":"e0c523dd33a7/206","status":"core",...}`.
- A real-model turn called `chapters_rules` with
  `{"query":"focused test suite","scope":"session","category":"testing","limit":5}` (events 25–27);
  the tool returned `shown: {project: 0, session: 1}` and `withheld: {project: 0, session: 0}` and
  the model answered `shown: project 0, session 1; withheld: project 0, session 0`.
- A second real-model turn called `chapters_rules` with
  `{"query":"test","scope":"all","limit":1}` (events 38–40); the tool returned
  `shown: {project: 1, session: 1}`, `withheld: {project: 4, session: 2}`, and the rendered block
  announced `4 more project rule(s) active but not shown` and `2 more session rule(s) active but not
  shown`. This shows both the per-call cap override and the mandatory withheld announcement.

**Corpus re-record.** After the `chapters_rules` parameter descriptions moved `promptAnchor`
(`627d8f99fabfca8e` → `c4fdb3032399cb5b`), the hosted-route tape legs were re-distilled with
`E2E_UPSTREAM_MODEL=qwen3.8-flash`: `suite` 3, `heavy` 9, `arrival` 5, `enrich` 7, `fanout` 18,
`rules` 3, `fork` 3, `plans` 5, `prompt-off` 2, `reload` 4, `compose` 18 entries. The `prompt` and
`prompt-revival` legs kept their recorded tapes: their request bytes do not carry the changed
parameter text and CI acceptance replayed both green with them. Local record of those two
`promptModel` boots is blocked by a pre-existing host prompt-push receiver-instance error
(`Receiver must be an instance of class Session`), not by P2; no other P2 corpus leg is left
unverified. `npm run corpus:stamp` wrote the new anchor and `npm run corpus:check` passes.

**Final plan measurement (P0→P2).** Generation funnel from the P1 real-model journey: 1 chapter,
2 candidates, 2 schema-valid, 0 dropped for length/quote, 0 exact dedupes, 0 near-duplicate
suppressions, 2 written, 0 capped; receipt `rules-mine-v1` under
`qwen-token-plan/deepseek-v4.1-flash-1214`; the reprocess rerun skipped the fresh receipt, and a
deliberate near-duplicate rerun recorded `nearDuplicateSameTree=1, written=1`. Dedupe outcomes:
same-tree/project exact and near matches suppress, other-tree matches do not (P0/P1 rows); ID
uniqueness: four-digit parsing, duplicate-id refusal and journaled migration covered by P0 rows,
with P2 promotion allocating past local and mirror numbers; a fresh read-only dry-run over this
workspace's live `.dsh-chapters` on the P2 head reported 1 colliding id (`dev2/1000`) across 4,326
files, 4,325 files that would be renumbered, 0 out-of-scope collisions, 0 ambiguous facts, and no
migration directory created (migration was not applied). Visible-rule coverage: P2 live tool
journeys above (1/1 shown with 4/2 withheld at `limit:1`; session test rule 101 rendered and the
promoted/approved project rule 206 became core). P0/P1 CI was also refreshed with the shared edge
coverage rows and their enrich tape re-records: P0 run `50992797751` and P1 run `50992936407` are
green on typecheck/coverage and acceptance, as is P2 run `50992992206` (all green before this
docs-only verification update).

## The Cache Metric, Before You Trust a Number

`usage.inputTokens` is the **uncached delta** and `usage.cacheReadTokens` is the cached prefix, so:

```
totalPrompt = inputTokens + cacheReadTokens
hitRate     = cacheReadTokens / totalPrompt          // NOT cacheRead / input
```

Dividing by the delta yields nonsense like 1721% — which these notes actually did before it was caught.
For "the parent's cache is undisturbed" (G2), assert **`cacheReadTokens` does not collapse**. Do *not*
assert that hit percentage stays flat: it falls innocently every time the prompt grows past a cache-block
boundary while the prefix is fully retained. Measured steady state on this harness: 396,800 cached + 822
uncached, **99.79%**.

## Engine-Path Checks (Phase 0b delta)

For the `ChaptersCompactionEngine` path (in-place compaction, no new session). Rounds 12/13/17 already
proved the *mechanism* offline (durable records, zero usage, realm dispatch — see the removed probe
record § Phase 0b, Git history); these are the product-level checks
that still need a running chapter engine:

| # | Check | Passes when |
|---|---|---|
| E1 | Zero-inference summarization | the `compaction/summary` event carries **no `usage` field** and no provider call appears in the round (proved with a stub at r12/r13; must re-prove with the real TOC `summarize()`) |
| E2 | Archive honesty after automatic compaction | every `shadowedSeq` of a landed compaction resolves (via durable log + `sourceEventSeqs`) into a written chapter file whose hash matches the registry |
| E3 | Header cache across a compaction — **CLOSED by r23 (measured, per-machine)** | cloud: `cacheReadTokens` held at **7,424 on both post-replacement turns** while uncached refill fell 13,658 → ~7,000. Local llama.cpp (r28-era probes): reuses NOTHING across a head replacement (0 cached) but steady-state turns cost only the new content. **Never quote one machine's number for the other.** |
| E2E-TAPE | Acceptance without the GPU | `test:e2e:replay` serves every model turn from `var/model-tape/<project>` (isolated per boot) (proxy smoke: exact + prefix hit, loud 503 miss with journal). Usage fields ride the tape, so the token meter and compaction thresholds fire at identical steps under replay. Tapes are committed test DATA under `tests/fixtures/model-tape/` (the rest of `var/` stays ignored) — CI replays them via `scripts/ci-replay.sh` with no local model; regenerate via `test:e2e:record` (local GPU) when PRODUCT prompts change. The local model remains the distiller and ultimate witness. STATUS 2026-09-23: pipeline current (escape/whitespace classes, volatile rules incl. HOSTPORT-BLIND + derived-count collapses for `(N est tokens)` and host-injected char counts, tool bytes matched out); SEVEN-project replay chain (suite, fanout, heavy, arrival, enrich, rules, fork). Doc edits are ALWAYS free (user decision 2026-10-01, no exceptions): the tapes stand in for ANOTHER project — injected doc bytes are masked from matching, and compaction summaries that paraphrase doc prose ride the tape as recorded model output, so no doc edit ever requires a re-record. The e2e is the integration witness that the deterministic layers cannot replace — it found two real product bugs (the enrich body-hash anchor mismatch and the missing host-plane route) that had been invisible behind the host logger |
| E9 | P2 enrichment + vocabulary, two-machine grade | `node --test tests/integration/two-machine-enrich.test.ts` + `--project=enrich` tape replay | **green 2026-09-20** — enriched frontmatter/provenance cross the pool byte-exact; B honors A’s aliases and dedupes its own vocab pass; caught+fixed r37 (modifications invisible to commits). Four-project replay chain green, 0 misses |
| CACHE | **Cache hit rates rise over time; nothing poisons the prefix silently** | Three nets, all born of the 2026-09-25 machine deep-dive (user report: "hit rates FALL over time"). The decoded truth — timeline first, because the first attribution got it wrong twice: a parent session's provider cacheRead rode 11,386→29,656 (hit .997) for seven warm requests, then COLLAPSED to a pinned 9,613 at request seq 78 — BEFORE any compaction event (those land at seq 105). Cause: KV-CAPACITY EVICTION — parent + three fan-out children + a live agent session sharing one 65,536-token llama.cpp pool (total_slots 1 per /props); prefix lookup kept doing exactly its job, returning the shared 9,613-token header for every divergent chain. The engine's pressure compaction then fired CORRECTLY at the meter's number (~66,700 ≥ 0.9×64,000) — the meter is provider baseline + 4-chars/token estimate of content added since the last request, so its trigger point is invisible in provider usage numbers (29,656 looked early; it was not). After the children quiesced the parent RE-WARMED (req 121: read 21,969, hit .97). **Deterministic net 1**: `tape-prefix-stability.test.ts` — every mid-chain tape request must extend its predecessor byte-for-byte (only the two documented replacement points may break a chain); message mutation mid-session — the general cache-poison class — fails this ledger with the offending entry; all seven projects pass. **Deterministic net 2**: `context-hygiene.test.ts` — no context-window literal may ship in src/ or presets/, no preset may pin a window key: the threshold math (floor(configured window × ratio)) can only follow adapter config. **Physical net** (opt-in, live): `npm run test:e2e:cache` serial — asserts the warm curve (no collapse <50% of best cacheRead, ≥50% of prompt growth landing cached, final hit ≥0.90, no compaction in-window; full ledger on failure; first run: 0%→99.7% monotonic). `E2E_CACHE_CONCURRENCY=N` adds N-1 live tenant chains firing per round — VALIDATED at CONCUR=3 (17.6 min): the probe chain still finished hit 0.997 with zero tenant errors, while the interleaved tenants showed the textbook capacity signature the user's log had (cacheRead pinned at 9,617, hit ~0.50 when their turns alternated on the single slot, recovering to 0.998 the moment they got two contiguous turns). Proves the collapse is capacity/interleaving, not the plugin: the same server, same slot, a chain left alone still warms to .997; pass measures this server holding N warm chains, pinned-header/queue-starvation measures the capacity cliff; run it while your own agent sessions are few, and read the ledger SHAPE (collapse-and-stay vs flat-pin vs dip-and-recover) before believing any single attribution | Host-capacity epilogue (2026-09-26, measured on the dev box): single-slot llama.cpp pins interleaved chains to the shared-prefix LCP (9,617 tokens in every experiment); unified KV (--kv-unified, auto slots) crashed b10920 on hybrid-GDN models (Qwen3-Next class; llama.cpp #23210/#21401) — RETESTED WINNING on b11176 (2026-09-27): contention probe CONCUR=3 passed, every chain at 0.997-0.998 with tails restoring one turn after a collision, zero crashes; keep auto slots (1), never force N_PARALLEL>1, re-run scripts/prefix-swap-test.mjs + the contention probe after any image upgrade — one trap measured: LLAMA_ARG_CTX_CHECKPOINTS=0 looks like a saving (upstream invalidates them for the recurrent layers) but on b10920 it deletes ALL cross-request prefix reuse (cached_tokens flat 0); keep the default 32 |
| E2E | The fork BUTTON, browser journey | **green (2026-09-19, 7 specs / three projects — suite@0.75-of-32K + heavy@0.5-floor-off + arrival@0.9-floor-500 — on port-keyed throwaway homes)**: specs CREATE their sessions through the UI ('New session' + one real Local-model turn; turn-complete = the session's OWN `turn/end` in its own log — the global registry count false-passed twice and was retired). Fixture-free by design after the R29-era rows aged out of the 90-session sidebar. The suite also caught the 'Internal Testing Notice' focus trap and the re-link origin bug (see FINDINGS). |
| E10 | P3 rules lifecycle (record §7) | unit (status resolution, budget refusal, golden absent-notice bytes) + transport (three machines over a real pool) + e2e `rules` project replay | proposed everywhere by default; per-machine core facts; verbatim in the child's OWN log after UI approve; overflow refuses with per-rule numbers — **green 2026-09-20 at unit/transport grade** (three machines over a real pool; exit criterion covered); the `rules` browser scenario parked out of the default chain pending the r39 diagnosis — evidence-preservation first |
| E2E-EDGE | Oversized turn handled gracefully | **green in the heavy project (captures 5.3–13.2m; run 11: 5 crossings, 27.8m; 6.0m suite pass)**: one browser turn reads 700KB range-by-range and crosses the threshold 5×: every mid-turn compaction commits (provider `dsh-chapters`, zero usage), every shadowed seq is chapter-covered, the pre-compaction marker survives in the transcript, the turn completes, and the follow-up turn answers — fork row reappears after settle (observed). The model's plan erosion under heavy trims is the fork's motivation; FINDINGS records it. |
| E4 | Pruner composition | with `tool-result-pruner` mounted in the realm, a chapter covering a pruned result still renders the ORIGINAL text (follow `sourceEventSeqs` backwards), plus the model's inline override where requested |
| E5 | Shrink-floor refusal is loud | a region too small to yield a smaller framed TOC fails with `ManualCompactionError code='summary'` and changes no surface (r12 behavior; keep as regression) |
| E6 | Automatic timing inherits the host's |
| E7 | Arrival-time artifacting (architecture amendment) | **green 2026-09-19 (9.3m)**: 373KB book / one read → exactly 1 arrival prune at the tail; model answers buried token + chapter count via 5 `chapters_artifact` calls; ZERO compaction events at production 0.9; blob fingerprint in no `request/*` event; cache table in FINDINGS shows prefix intact (cacheRead monotonically 15.7K→24.5K) |
| E8 | Plot carriage across in-place checkpoints | forward path live (persona discipline — suiteB oversized run carries `PLOT:` blocks through 7 compactions); render→extract round trip pinned in unit (`carried plot survives the checkpoint round-trip`); elicited fallback unit-pinned (capped input/output, degrades to null) — fires only when the agent writes no note | compaction lands at `agent/pre-step`, bracketed `compaction/start.turn` = open turn number (r13/r17 `turn: 2`); never mid-request, never mid-step |

## Door 5 — Subagent Settlement (#47; read contract corrected by #58)

The settlement door is the only archive that runs with nobody watching, so its checks are about **payload**,
not about plumbing. Every row here was verified to fail on the mutation it guards.

| # | Check | How to verify |
|---|---|---|
| S1 | The durable read is payload-bearing | `tests/unit/host-durable-read.test.ts` reads the **host's own published types** and asserts `SessionEventRecord` has no `data` key while `readSession`/`snapshotSessionEvent` yields one. This is a kernel-drift gate: a host rename must turn it red, not re-create husks. Cross-check by hand: `zstd -dc ~/.dsh/sessions/<slug>/<id>/session.v4.jsonl.zstd \| head -20` for a settled child — the real log has `data.name`, `data.arguments`, `data.message.content`; a hollow chapter has none of them. |
| S2 | Both arms, both modes | A **one-shot** child settles with a live handle (`snapshotEvents()`); a **continuable** child is disposed *before* `subagent/end` (`dsh-subagent/lib/index.js:1240-1250`) so only the durable arm runs. Integration rows cover each arm × each mode, and one covers **depth 2** (a continuation child that delegates — `d57b4710`'s parent is `ch-dc3be3ab` in the SAIP field data). |
| S3 | No archive that rendered nothing | Feed the real `data`-less record shape to `saveSession` and assert: skipped `payloadless`, **no file written**, **no chapter number reserved**, `nextChapterNumber` unchanged. Then the converse pair: the same span read through `readSession` archives with `stats.messages > 0`. |
| S4 | The watermark is never poisoned | After a S3 refusal, a later settle of the same child still archives (i.e. `max(endSeq)` did not advance). This is the property that makes the defect recoverable instead of permanent. |
| S5 | Warnings survive the door | `writeArchive` emits `N event(s) rendered no output` for a low-content chapter; assert door 5 logs it (via the injected `warn`/sink), not returns-and-drops. |
| S6 | Lineage recorded, tree NOT re-homed | After a settle the child's own row/frontmatter carry `subagent` + `parentSession` from the durable header, and the child keeps its OWN tree: `rootSession` is unchanged and its chapter paths still resolve. **AMENDED 2026-10-22 (#58):** this row originally demanded `linkChild` onto the parent's path. Measured against the code, that buys no reach (`buildIndex` walks ancestors only) and re-homes files already written under the child's root, so the door does not link; the row now pins the absence, and `subagent-auto-save.test.ts` ("lineage by design") holds both halves. |
| S7 | Fanout containment | A 10-child fanout schedules sync 10× and runs enrichment **0** times (`runNow` never per settlement) and no child blocks another (per-child promise chains). |
| S8 | Field census (human, one-time) | `SELECT` the store: no chapter may have `messages === 0` with `events > 0`. The recovery half of this defect is #60; measure **before/after counts** there, and quote them as a repair result, never as a passing test. |

**Anti-pattern that created this section:** a stub that returns *your* type instead of the host's.
`tests/integration/subagent-auto-save.test.ts` once faked `listEvents: async () => durable` with full
events and passed against a host verb that returns metadata. If a test proves a door works while the
production arm returns a different shape, the test is the bug.

## Bug Reports

Cache and context behaviour are the plugin's core promise, so a report must include:

- parent session id, child session id, root session id, store directory, archive ceiling
- chapter paths written, and any artifact references
- `usage.cacheReadTokens` for the parent's steps immediately before and after, plus the child's first two
  steps — **and the process generation (which restart) each was taken in**
- **first-request token counts for both sessions** — the single most diagnostic number, since a silently
  re-seeded child is the most damaging regression
- the ranges supplied and the refusal text, if a preflight rejected the attempt

## The first real-remote push (manual, one-time per project)

The sync loop is integration-tested against a fake driver that models the git
semantics it relies on; the wire protocol itself is isomorphic-git's (https only
— isomorphic-git 1.42 registers no `file://` transport, verified against its
transport registry). The first push against a real remote is therefore a
**manual, one-time step per project**:

1. Create a **private** empty repo (record §2.1: per-project, user-created) and a
   scoped token for it (fine-grained PAT limited to that repo).
2. In a Chapters session: `/chapters-link https://… <token>`.
   The token is stored 0600 at `.dsh-chapters/.git-auth/<projectKey>`.
3. The command reports the sync steps; on `push rejected`, re-run
   `/chapters-link` (pull-retry) or wait for the next archive event.

If isomorphic-git ever chokes on a specific forge's smart-HTTP, the documented
fallback is a CLI driver (the `GitDriver` seam in `src/gitops.ts` exists for
exactly this swap) — the loop's logic is driver-agnostic by design.

## Prompt recommendations (#71) — SPEC + verification rows

Interface: site §28 (`concepts/prompt-recommendations`); host facts in `docs/contract.md`
§ Composer Ghost Layer. Off by default — **the effective model string non-empty IS the
enable**; there is deliberately no second boolean.

Deterministic rows (each must be proven to fail on the mutation it guards):

| Row | Pins |
|---|---|
| enable derivation | `effectiveModel = setting('prompt.model') ?? config.promptModel`; empty or unset ⇒ OFF, and a stored empty override beats a non-empty config (`off` verb) |
| input assembly | chapter summaries first, then the live tail; total ≤ `promptContextChars`; host-injected spans defused BEFORE the cap; deterministic order (same input ⇒ same bytes) |
| answer validation | trim → reject empty → reject > `promptMaxChars` → ONE retry with the cap restated → refuse with the measured length. Never truncate |
| cache & watermark | one entry per session keyed by the last completed `turn/end` seq; fresh hit ⇒ zero llm calls; new turn ⇒ recompute on next ask; in-flight dedup shares one promise |
| command arms | `model` show/set/clear texts, `off`, `suggest` refusals (off / no route / not computable / model failure) each name their remedy |
| status line | `/chapters-status` prints ON with the model + source, or OFF — both states, linked store or not |
| client pure logic | `shouldShowGhost` matrix: enabled ∧ !running ∧ draft==='' ∧ hasText ∧ !suppressed/boundary; accept ⇒ setDraft; typing ⇒ hidden; Esc ⇒ suppressed until the boundary moves |
| client anti-dup | `src/client/index.ts` contains no `commands.execute` for the ghost either — the wire body lives in `src/client/prompt-ghost.ts` ONE time, mirroring the door-runner rule (tests/unit/client-doors.test.ts pattern) |
| honesty | a suggestion never reaches a chapter file, the notice, the pool, or any model request: an archived session that used the feature contains zero recommendation bytes |

Manual browser procedure (browser-plane claim stays **gated by #56** — the corpus must be
re-anchored before replay can vouch for it):

1. `/chapters-prompt model local/qwen3.8-flash` (or a cloud route) ⇒ expect "…enables the feature".
2. Finish a turn, idle with an empty draft ⇒ the ghost line appears dimmed inside the
   composer card, labeled with the model; the host placeholder is HIDDEN beneath it (draft
   empty ⇒ host placeholder visible — our layer renders over it; if both are readable at
   once, that is a styling bug).
3. Type one character ⇒ ghost gone instantly; delete it ⇒ ghost back (while not accepted).
4. Click into the editor, press Right-arrow ⇒ suggestion lands as real draft text, cursor
   at its end; nothing sends. Enter sends as a normal human message — then verify in the
   log that the message is plain human-authored.
5. Esc on a fresh ghost ⇒ hidden for this turn; send any turn ⇒ boundary moves, a new offer
   may come.
6. `/chapters-prompt off` ⇒ ghost never reappears in this or later sessions, `suggest`
   refuses; `/chapters-status` says OFF.
7. Kill the model route (wrong provider) ⇒ ghost hidden, refusal only in command output, no banner.

**Distilled, observed, AND replay-verified 2026-10-22** (`prompt-suggestion.spec.ts`, project `prompt`,
port 41739): the scripted-upstream record run PASSED in a real browser on host 0.2.0-rc.2 — chip visible
with the suggestion, hidden by one typed character, re-shown on an emptied draft, Escape dismissed
boundary 1, the next boundary re-armed, ArrowRight accepted into the draft via the host's own
`InputActions.setDraft`, Enter sent it, and the log held the human message with zero persona bytes.
A true `E2E_MODEL=replay` run then passed with ALL SIX requests served from tape and zero misses
(corpus gate lifted for that check ALONE and restored byte-identical — the committed gate still
refuses the chain until #56 re-anchors the other eight; `tests/fixtures/model-tape/prompt/PROVENANCE.md`). The distill ALSO caught a rig bug worth remembering: `localModelUp` answered "no upstream" while a
healthy stub ran on the `E2E_UPSTREAM` port — the guard probed :8080 for any LOCAL base, the same
silent-skip family #54 fixed for remotes. A ROW had pinned that behavior ("loopback is answered on
:8080, not by E2E_UPSTREAM") — and the row was measured WRONG in use, twice, by this very journey
refusing to run against a live stub. Per the house rule (change obsolete behavior with its tests):
the row now pins probe-the-actual-base for local upstreams, plus a dead-local-port NO arm, with the
reason in its comment. The guard lying by REFUSING is the same disease as lying by nodding.

## Release gate — field checks, because green tests shipped a broken product twice

Every item below is the shape of a defect that reached `main` or was found in the field (SAIP,
issues #58–#61, #77–#82) **while the suite was green**. They are not more unit tests: several of
this week's bugs had rows passing correctly around them. The gate is that a human or an agent
observes the affordance working on a real project, and that every new instrument is shown to be
capable of failing.

Run on a scratch clone of a real project (not this repo), at the pinned host and pinned window.

1. **A continuation opens, not just a continuation created.** Fork (button or `chapters_continue`),
   then require: the app's current session IS the child (read `dsh.sessions.current`, or the door's
   own note — it now refuses to claim a switch it cannot verify), the child is in the sidebar, and
   the state survives a reload. *Why: #77 — three evenings of "the client refuses to catalogue
   plugin-created children" were a door calling `sessions.open`, a verb that does not exist
   (`docs/contract.md` § Client Sessions Service). Green throughout, because no test read the id.*
2. **The realm is mounted, not declared.** One session header must read `agentPreset: "chapters"`,
   and the sink must show at least one `compactIfNeeded entered` line. *Why: the preset pin sat on
   a retired row id (`agent-presets` → `agent-preset-registry`) and every acceptance boot ran the
   standard realm for two days — zero `compaction/*` events in 15 logs, while leg verdicts looked
   like product failures (#56, #78). "Declared" was asserted; "invoked" never was.*
3. **Context relief actually happens, with numbers.** Force one oversized read at the pinned
   window; require `compaction/*` events (or an arrival stub pair) in the durable log, then that the
   NEXT turn answers a plain question. *Why: #78's decline is now reported with
   `surface=/trigger=/window=/ratio=`, and a session that survives but answers a stale transcript
   token is exactly what `oversized-turn.spec` caught — after #81, the wrong answer had been the rig
   sending the instruction twice.*
4. **A command reaches the human.** Run `/chapters-status` and check BOTH the durable
   `command/done` AND the screen; today the screen half fails and that is #80, not a flake. A
   delivered-but-invisible result is a feature the operator cannot use (#61a, #67).
5. **A disabled feature is quiet in the durable log.** On a boot without `promptModel`,
   `countGhostCommandRuns(log)` must be ≤ 1 (one capability probe per mount). *Why: #79 measured 4–26
   `chapters-prompt` command pairs per session — a "once per mount" effect depending on `[props]`,
   writing into the transcript this plugin archives, with the OFF test passing because it only
   looked at the chip.*
6. **The rig's pins reach the realm.** The boot's own `cordis.patch.yml` must carry this project's
   `thresholdRatio` and arrival floor on the `chapters-engine` row. *Why: `Pins` were collected and
   applied to nothing for a whole release cycle (leg headers claimed 0.5 while realm defaults
   ran).*
7. **The corpus is one behavior.** `CORPUS_HOST`'s `host` equals the pin, and every project's
   `recordedAgainst` names the same code generation. If any leg was recorded before a rig-behavior
   change (send timing, window enforcement), re-record it: a mixed corpus passes for the wrong
   reason (#56, #81, #82).
8. **A boot may read only tracked state.** List every file the e2e home is seeded from and prove each is
   in `git ls-files` — a gitignored path in that chain makes the corpus a recording of one laptop.
   *Why: #89, three layers deep. First the matcher folded no workspace root (CI's `/home/runner/…` vs
   the recorded `/home/adrian/…`); then `spawn('dsh')` took PATH and got a **linked dev build** whose
   version string matched the pin; and even with the pinned tarball booted by absolute path, CI sent a
   2-message first request against a 6-message tape — because `boot.ts` copied
   `.dshdev-local/settings.yaml` (gitignored) with the provider route and `contextWindow: 32000`. Each
   layer looked like the end of the story; the tape diff (`E2E_TAPE_DIFF` / `E2E_MISS_DUMP`) is what
   said otherwise every time. Reproduce across machines before believing a green local chain.*

9. **Instrumentation must be shown to be capable of failing.** For every gate this week added, name
   the mutation that reddens it — the hygiene guard, the roster predicate, the report helper, the
   window rows and the bounded-scroll row all have one. *Why: three bugs this week lived in code
   written to observe the fourth — `\bpending\b` missing an escaped newline, `ids.size > 0`
   disabling every #77 candidate, a helper resolving logs against an import-time home so a gate
   could never pass, and an unbounded `scrollIntoViewIfNeeded` that hung a leg for 17 minutes. Each
   looked like a product failure. **An unexercised assertion is a rumor of an assertion.**

## Refusal output is grouped by class, with the remainder counted (#101)

`/chapters-repair` prints **one line per refusal class per session** via `renderRefusalGroups`
(`src/repair-run.ts`) — the count, up to three named examples, and `N more of the same class` when items
were withheld. Un-grouped, the command printed 21 identical `test-litter` refusals across 23 sessions:
483 repeated lines that made 372 actionable findings unreadable in the maintainer's run, while the offline
runner had already been aggregating. Aggregation is presentation only — every item survives in
`groupRefusals`'s output, and a class with a single refusal prints plainly, with no `×1` ceremony.

If you add a refusal class, its line must carry the class name before the first `': '`: that is the grouping
key, and a class that does not follow it will not aggregate (it will not be hidden, just alone).

## One unreadable session must not stop a repair (#101)

The kernel refuses to open a session log it considers invalid — measured 2026-10-24 when
`/chapters-repair dry-run` died with `stored session "ch-dc3be3ab…" is corrupt: …` while that log
decoded cleanly offline (2,924 lines, zero unparseable). The command's per-session read was
unprotected, so ONE rejected session aborted the whole audit and NOTHING was repaired, including the
48 rows that were readable. The offline runner already tolerated this; the in-host command did not.

The rule, for both planes: a session whose durable log cannot be read is reported by id, with the
kernel's reason, and skipped. The run still finishes, the output still says which sessions were not
repaired, and the exit is not a silent success — `chapters-repair` must never let one poison item
cancel the rest (the same rule that governs the finalize queue and the registry row).

## Bringing a store up to spec, at any time (`/chapters-repair`, offline runner)

The repair runner is **safe to run whenever**, from any machine, with no host and no model:

```bash
node scripts/chapters-repair.mjs --project <cwd>                      # audit only — writes nothing
node scripts/chapters-repair.mjs --project <cwd> --apply all --yes --until-clean
node scripts/chapters-repair.mjs --list                               # what the registry holds
node scripts/chapters-repair.mjs --restore <journal-id> --session <id> --yes   # walk one run backwards
```

What it fixes, and why it can be run twice: a single pass does NOT always reach the fixed point, measured
2026-10-24 on SAIP (1,180 moves → 130 more → 0). Rows that share a `rootSession` tree each need their own
registration, and a registration can expose a class the next pass handles. `--until-clean` repeats until a
pass applies 0 moves (max 6), so one command is the whole job. Each pass backs the registry up beside
itself, writes atomically, and journals every file move under `<tree>/repairs/*.json`. Nothing is ever
deleted: quarantine is a COPY, and the loser of a twin keeps its bytes.

**A nonzero refusal count is the expected terminal state, not a failure.** Some findings refuse on purpose,
because fixing them would silently demote knowledge or rewrite an archive:

- `unregistered-file: number N is already carried by another record — a lost-update twin` (#59). Two files
  claiming one number; choosing a winner is a human call.
- `test-litter: the store holds a second root …` — directories another rig wrote into this store. Inspect
  before removing; repair will not guess.
- `empty-artifact: chapter K cites the 0-byte blob …` — the fingerprint of a real historical defect: results
  deferred before the arrival shape was read correctly (fixed on this release). The chapter bodies are
  intact; the blobs never captured content, and repair cannot invent it.
- `tampered-file` — report-only by design: a record hash that disagrees with the file means the operator
  decides which is truth.

Field numbers from 2026-10-24 (both stores, 0.2.0 installed): SAIP **1,441 registrations across 3 passes**,
terminal state 3 refused (#59 twins); this repo **1,097 moves in one pass**, terminal state 634 refused, of
which 483 `test-litter` and 143 `empty-artifact`. Registry backups sit at
`$DSH_HOME/storages/dsh_chapters.json.pre-repair-*.bak` for either run to be undone.

## The Suggested Next Step bar — delivery-layer verification

| # | Claim | How it is verified | Result |
|---|---|---|---|
| B1 | A `persisted off` cannot strand the bar across a reload (#272/#276) | Browser leg `tests/e2e/prompt-off-revival.spec.ts`, its own boot (`prompt-revival`, port 41743 — measured reason in rig-pins: as the fifth session on the prompt boot it destabilized new-session creation for every spec): carry a session to a ready offer, seed a stale `off` mirror via `addInitScript` so it pre-dates all app JS, reload, and require (a) the bar visible and (b) the dock's `__dshPromptReply` seam showing the wire answered `suggested next step: …` — a veto never pulls, so an empty seam or missing bar fails the leg | **PASS** — recorded on the scripted stub (3 entries, own boot 41743), `prompt`+`prompt-off`+`prompt-revival` replay green model-free each under its own boot; mutation-proof: restoring the pre-#272 `off`-veto reddens EXACTLY this leg (`expect(locator).toBeVisible` — the veto never pulls), the canonical runner restores green. Local record needs `CHOKIDAR_USEPOLLING=1` on this box: 128 inotify instances are machine-exhausted (real ENOSPC, unrelated to the leg; CI runners never hit it) |
| B2 | A completed turn since the latest archive reaches the director, and the bar's offer reflects it (#848) | Browser leg `tests/e2e/prompt-history.spec.ts`, its own boot (`prompt-history`, port 41747), recorded against the REAL provider (hosted `qwen3.8-flash`, not the scripted stub): turn 1 archived with `/chapters-save`, turn 2 completed unarchived, turn 3 asks for the verification codeword only turn 2 holds. Durable checks: archive endSeq < turn-2 seq < turn-2 turn/end < turn-3 seq. Recorded director request: `## Recent history` block carries `PELICAN-7` and neither the archived marker nor the newest request; the last-turn block does not carry the codeword. Bar check: the displayed offer names `PELICAN-7` | **PASS (local record+replay, 7 entries; #411 gate)** — the record ran on the hosted provider and the immediate strict replay was green, zero new misses; the leg is in `package.json`'s `test:e2e` chain and `scripts/chain-replay.sh` (port 41747 in the pin table). CI acceptance on the PR is the remaining external reading. This checkout needs the host lock's own resolver (a nearer `@deepseek-ai/dsh-session-store` shim, gitignored) for the bar to render locally; CI's clean install resolves the host's `dsh-session` directly |

## The compaction composer on the real host's shape (#399, measured 2026-11-16)

| # | Claim | Class | How it is verified | Result |
|---|---|---|---|---|
| C1 | `reconstructShadowedSeqs` maps the summarize region against the ACTUAL host surface shape (plain-seq nodes, bound `deriveEventMessage`) | deterministic + pinned-host replay | `tests/unit/host-composer-shape.test.ts` row 1 hands the composer a session built by the INSTALLED `dsh-session` class (`Session.create`, RUN/SKIP-guarded); row 2 pins the host `.d.ts` source text; `tests/unit/engine-core.test.ts` fakes now wear the host shape (unbound `derive` throws); `engine-lifecycle` drives the real `summarize()` over two stored topics and demands a ≥2-chapter manifest + carried plot | **PASS** — red before the fix (proven at the test commit), green after; full deterministic ledger 1,627/1,633 with only the five credential-gated `live:` TreeDX rows non-passing |
| C2 | Activating the composed path churns NO committed tape | pinned-host tape replay | Full chain: `E2E_MODEL=replay bash scripts/ci-replay.sh` (11 legs, own boot each); durable-log sweep: all 25 session logs in the run's homes grepped for `compaction/summary` | **PASS** — chain green; **zero** compaction events exist in ANY replayed durable log (the compaction-heavy `heavy` project is the live class, never replayed), so no recorded bytes can depend on the composer; `npm run corpus:check`: corpus matches the build (promptAnchor unchanged); e2e typecheck ratchet 58=58 |
| C3 | A real-host pressure compaction now COMPOSES (multi-chapter checkpoints converging on the 32K window) | live provider | The `heavy` live leg (its bound is #143's open row, and it was already failing its own bound BEFORE this change) | **OPEN — attempted 2026-11-17 from this box, VOIDED before the provider, measured and recorded in #414.** Two runs (real-window and pinned-32K) died at `turn/end: no credential for provider route "local"` — live+harness mode has no route translator (the translator is the tape proxy, and live runs without one), while the session route stays pinned to `local/qwen3.8-flash-next`. Durable logs: zero tool calls, zero compaction events, zero hosted tokens. Worse, tracked-mode live HERE would silently observe the ALIASING 4B box (#406's own class, live edition) — the live class is not merely unavailable here, it is UNTRUSTED here. C3’s later same-day session then reached the provider for real — with #414’s route alignment and the proxy-side URL fix (PR #416), `LEG=heavy MODE=record E2E_PROVIDER=harness` ran the hosted `qwen3.8-flash` through the translating proxy (identity guard-proven, pinned 32K): **the journey PASSED live — 58 compactions, ALL chapters-engine-served (0 foreign), 58 chapter files, 16.2 min, #143’s bound held under composed-era code.** C3’s own claim was still NOT discharged, for a structural reason the run made precise: signatures are stored at `turn/end`, `heavy` is deliberately a SINGLE-turn journey, and the composer cannot fire there by design — all 126 manifests fell to legacy. That exposure found and closed the ledger’s last silent arm: `mapped-region + zero-collections` printed NOTHING for 58 straight falls; it now logs `reason=no-collections` (sink-verified row, #416). The multi-turn candidate `suite` recorded live too: clean (4 passed, 1.8m) but its live trajectory never crossed the trigger — trajectory, not turn count, decides. **C3’s complete precondition is finally known: a live journey BOTH multi-turn AND pressure-crossing** — the distillation box reproducing the recorded suite/heavy trajectories under the composer, or a purpose-built leg (own issue, own tape). What today DID retire, classed live: engine ownership under real traffic (58/58 ours), relief convergence inside #143’s bound, and every fallback now naming itself. **2026-11-19: C3's precondition MET — the answer arrived from live bytes.** The compose leg (#420: two doc-discussion topic turns storing signatures, then a forced changelog-page crossing at 0.6 of the pinned 32K) recorded live on the hosted remote: six relief passes, ALL chapters-engine-served, the composer RUNNING (zero reason= lines in sink or server log) — and archiving every pass as ONE chapter. The mechanism is pinned to the line: src/compose.ts inSpan demands WHOLE containment of a signature's seq range in the shadowed span, and live relief is incremental — earlier passes clip older signatures forever (measured: topic-1 sig 0..28 vs span 25..66 excluded wholesale; only topic-2's whole signature survived, so one chapter [25,66] absorbed topic-1's tail bytes). Deterministic rows cannot see this: they store two COMPLETE signatures in one span — the #399 disease one layer deeper. Filed with the full payload as #421 (intersect-and-clip fix, red-from-these-bytes acceptance). **CLOSED 2026-11-19 — PASS, live AND replayed.** #421 landed (intersect-and-clip; the geometry was
corrected twice more by measurement — the host relieves the moment it can, so 0.6 clipped cold
stores and 0.7 makes the FIRST crossing a two-whole-signature span — and the stale-`lib` process
defect surfaced, after which live-class claims verify the BUILT artifact, not just src). The compose
leg re-recorded live on the hosted remote: `1 passed` (1.8m) with `composedPass=true` (a pass's
shadowed set covered by two chapter rows, per-pass SET truth) and `aligned=true` (topic-2's chapter
opens exactly at u2; bodies codeword-clean; the archive titles are the discussion's own sentences) —
the claim's first live-provider observation, three relief passes, all chapters-engine-served. The
same tape then replayed MODEL-FREE green: `1 passed` (48.3s), zero MISSes — #141's branch-walk did
not bite; the byte-exact tape reproduces the local relief decisions. The tape is tracked corpus with
PROVENANCE (11 entries) and the leg is a chain member: composition is pinned against every future
code change, verified from the discussion itself — the corpus gap the maintainer named, closed. |

## Host-version matrix sweeps (#443, 2026-11-20)

Command: `bash scripts/host-matrix.sh [--versions=…] [--below=…]`; per-cell artifacts
`var/host-matrix-results.jsonl`, boot logs `var/e2e-server-<419xx>.log`; candidate trees
`var/host-matrix/<version>/` (isolated npm installs; the rig pin and the central app untouched).
Compose = strict: new session, durable header `agentPreset="chapters"`.

| version | verdict | attributed cause |
|---|---|---|
| 0.1.6-alpha.1 | fail-boot | the rig profile's declaration-row syntax aborts the legacy plugin tree — below the capability floor |
| 0.1.6-alpha.2 | fail-unsupported | boots; the plugin's own loud line: host cannot register preset declaration rows; sessions never compose |
| 0.1.7-rc.2 | **pass** | declaration rows exist since 0.1.7-alpha.1; composed with `chapters` — capability floor REAL, support floor (0.2.0) is policy |
| 0.2.0-rc.1 … 0.2.0-rc.2 | pass ×2 | composed |
| 0.2.1-alpha.1 … 0.2.1-rc.5 | pass ×10 | composed — the whole 0.2.1 series, including both #150 candidates (rc.4) |
| 0.2.2-alpha.2 | fail-broken-preset | host-internal registration crash: `Cannot read properties of undefined (reading 'parent')` — sessions choosing chapters refuse |
| 0.2.2-alpha.3, rc.1 … rc.5 | fail-broken-preset ×6 | `tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started` — one preset child the 0.2.2 line cannot activate |

**Support boundary executed, not prose:** every published 0.2.0 → 0.2.1 composes; the ENTIRE
0.2.2 series does not, with two distinct named causes (the first changed internals, the second
changed a child row's activatability). The maintainer's home app is 0.2.2-rc.5 — this is why the
matrix exists, found on its first day. Follow-up issue tracks the 0.2.2 incompatibility; the
0.1.7-rc.2 pass reopens the support-floor question as a DECISION with data. Negative controls
proven live (acceptance 2): the below-floor cells go red for their own named reasons, and the
0.2.2 cells carry the #437 compose symptom text verbatim. CI: `host-matrix.yml` (daily 04:17 UTC
+ dispatch), artifacts `host-matrix-results`.

**DECIDED SAME DAY (#446, maintainer directive):** 0.1.* is DEPRECATED — the project started on
it — so the nightly enumerates 0.2.0 and up ONLY; the three 0.1.x rows above stand as the
pre-decision measurement that located the capability edge (they stay: records are records), and
`--below=` remains for one-off controls. The support floor's single source is now `SUPPORT_FLOOR`
in the matrix support module, asserted by a unit row (`no default list includes a 0.1 version`).

## Version-sweep real-legs plane — provenance correction and re-run (#447/#449/#451, 2026-11-20)

The 19/19 green table merged via #448 was generated by a LOCAL sweep, not by CI, although its
stamp claimed the workflow. Verified during #451: the verdict artifacts exist and are real —
`/tmp/sweep-results/result-*.json` (19 files, 14:33:56→15:22:33 UTC, sequential, each
`verdict: pass`, legs `pass 1725 / fail 0 / todo 1` twice) driven by `/tmp/run-sweep.sh` with
log `/tmp/sweep-full.log` (ends `SWEEP_ALL_DONE`), executed in `/tmp/verify-447-448` whose
`scripts/matrix-run.mts` and `src/engine.ts` diff BYTE-IDENTICAL against the merged staging
tip `afa6c9f` — so the verdicts test the fixed code path (zod alignment + portable Config
annotation), and the start of the sweep (14:33:56Z) postdates the Config fix (14:29:42Z) and
the zod cells fix (13:22–13:28Z). What was false was the PLANE attribution and the nightly:
`gh workflow list` shows `host-matrix.yml` was never registered (GitHub schedules only default-
branch workflows), and as committed the file called `scripts/de-de-de.mjs` — a path mangled out
of existence by the find/replace pass that also renamed its `name`/`concurrency`/`var/` strings
— so it could not have run even if registered. Fixed in #451: workflow refs restored and guarded
by `tests/unit/host-matrix-workflow.test.ts` (script refs resolve, no mangle tokens, `mkdir -p
var` ordering, and a BEHAVIOUR row running the real report generator); `matrix-run.mts --report`
now stamps the executing plane via `--source=`, defaulting to "local". Nightly goes live the day
a release carries the workflow to `main` (maintainer release authority).

**CORRECTED THE SAME NIGHT (#451, isolation re-sweep):** the paragraph above stands on the
workflow-plane facts, but its opening verdict — "the 19/19 verdicts themselves are REAL" —
needed the isolation test this section's own fix made possible, and the test says the truth is
narrower: **the executions were real; the verdicts were protocol-bound.** The morning's 19/19
and the first re-sweep's 11/19 were both produced by SEQUENTIAL cells in one reused workspace,
where `swap()` reset the committed `package.json` but not the committed `package-lock.json` —
a cell's resolution could inherit its neighbour's (proved live: 0.2.1-alpha.3 with an inherited
lock died TS2379 with no nested zod detected; in a fresh workspace the #449 alignment fired,
`aligned root zod 4.6.7 -> 4.4.3`, and it compiled). Fixed in `92ed63a` (cells restore the
committed lock; the runner's reproducibility note now states it) and re-swept under a
CI-faithful protocol: **one fresh workspace per version** (pristine manifests, root
`node_modules` removed between cells, `dev/dsh-host-lock` installed as CI installs it).
Result: **19/19 pass, both legs `pass 1731 / fail 0 / todo 1` per version**, artifacts
`/tmp/sweep-results-451b/result-*.json` (21:25 UTC), README table regenerated from exactly
those files with `--source` naming the protocol. Four cells initially redshelled a single row
under four-stream parallel load — the fixed-120ms-quiesce flake, isolated to #452 and
re-run green in a single stream; the failing row is listed there, not papered here.
The registry enumeration was unchanged by the re-run (same 19 versions as the morning list).

## The test-weakness program (#454/#455/#456 Tier A + #452, 2026-11-20, PR #457→staging)

Release-blocking test fixes from the gap audit the maintainer endorsed:

- **#454 compose leg VERIFIED end-to-end** (not just wired): `matrix-run --legs=compose
  --version=0.2.1-alpha.1` on a fresh self-isolated cell → `[compose] PASS (41s) — pass —
  composed with no loud preset failure`, verdict JSON `{verdict:"pass",
  legs:[{leg:"compose", ok:true}]}` — the README renders `compose:✅` beside `unit:✅
  integration:✅`. Cells now self-isolate: committed manifest + committed lock + empty
  node_modules per version (CI fresh-checkout semantics as the tool's contract, not the
  operator's hygiene — the #451 contamination class closes at the source).
- **#455 receipts**: refresh PR commits `matrix-verdicts/` (initialized with the 19 #451
  isolated-sweep verdicts); `matrix-verdicts-consistency.test.ts` cross-checks every
  committed receipt against its README row (non-vacuous at 19 files). Resolved lockfiles
  archive beside verdicts; `--enumerated=` names unverified registry versions instead of
  omitting them; `nightly-liveness.mjs` (5-state unit-tested) rides the REGISTERED ci.yml
  timer so a dead sweep is yesterday's red check; the DSH_MATRIX_VERSION skip roster is
  frozen (2 named rows, announced reasons).
- **#456 Tier A (targeted-conversation doctrine)**: `tests/scenarios/
  targeted-conversations.ts` scripts conversations about THIS PROJECT that read REAL repo
  files (existence-checked at import) with DECLARED topic boundaries;
  `toc-targeted-conversation.test.ts` drives deriveRanges with the cut target COMPUTED from
  the transcript's own measurements and asserts splits land at topic changes nowhere else,
  topic attribution with zero bleed, a no-drift control, and a MUTATION row (reordered
  topics move the attribution — expectations are properties of the input). Enrichment
  inputs carry each chapter's own subject; the suggestion tail + rule ranking follow the
  LAST topic. Tier B (re-distilling the pinned-world tapes from this catalog, per-line
  corpora) stays open under #456.
- **#452**: all 13 quiescence sites in subagent-auto-save converted to artifact predicates
  (named timeout failures) or loop-flushes for silence assertions; 11/11 green; the
  bare-sleep RATCHET (test-hygiene) freezes the remaining 25 legacy sites per file,
  shrink-only, predicate-loop idiom sanctioned, `// negative-window:` annotation required
  for deliberate silence waits, mutation fixture proves the scanner bites.

Suite at the branch head: **1750 pass / 0 fail / 1 todo** (1756 tests). Compose legs for the
remaining 18 versions run the first time the wired workflow executes (locally reproducible
with `--legs=compose`); this entry records the leg's mechanism verified on a real host, not a
19/19 compose table — that table is the nightly's to fill.


## Three-plane RC sweep for 0.2.41 (2026-11-21, candidate base 78b0f52)

Every published ≥ 0.2.0 re-verified with the FULL wired protocol at the release-candidate
base: one fresh workspace per version, committed manifests+lockfile+empty node_modules,
legs `unit+integration+compose`, sequential boots. **12/19 pass all three planes** (0.2.0-rc.1
→ 0.2.1-rc.5). **0.2.2 line: 7/7 suite-green, compose FAIL** — every one attributed,
`fail-broken-preset — rows this host cannot activate:
@deepseek-ai/dsh-tool-subagent-control/list-agents` (0.2.2-alpha.2 additionally carries the
host-internal 'parent' crash); this is #445 rendered by #454's instrument, now visible in the
shipped table rather than remembered in prose. Receipts: `matrix-verdicts/` (replaced at this
table), resolved lockfiles archived beside each verdict.

Operational incident, recorded as taught: the FIRST pass lost ten cells at 12:13Z when the
/tmp tmpfs exhausted its 1,048,576-inode pool (bytes at 17% — the fresh-workspace protocol
is inode-hungry). Three cells self-recorded `untestable` with npm's dying words; seven
crashed pre-write. None shipped: the rerun on ext4 settled all ten, and docs/development.md
gained the rule (`untestable` never rides a release table). The compose leg's first real
multi-line run also proved its attribution text rides verdict JSONs verbatim on both outcomes.

## Post-#445 three-plane table (2026-11-22, base ddc841b, receipts in matrix-verdicts/)

Full registry sweep re-executed at the release-candidate base with the export-map keep/drop
merged: **18/19 versions green on ALL THREE planes** — suites AND compose — including every
0.2.2 version except **0.2.2-alpha.2, which stands attributed-red**: its registry reads
`impl.fiber` where cordis 4.x provides `impl.ctx.fiber` (host-side two-line typo, fixed
upstream in alpha.3 — byte-diffed evidence on #445, host-bug report at
var/evidence/445-host-bug-alpha2.md). The compose column flipped 6 versions red→green by
EXECUTION, not extrapolation; alpha.2's detail line carries the host crash text verbatim,
exactly as the attribution doctrine requires. Registry drift during the run was again
absorbed by the #449 alignment (rc.5: `aligned root zod 4.6.7 -> 4.6.6`, host's own pin).
The compose-leg timing stall seen once on CI (#462) did not recur in any of the 19 legs.

## The table goes CI-authored (#455/#454, 2026-11-22, run 45005876213)

Verification flight 4 — dispatched `--ref staging` after the instrument repairs (#466 leg-split + roster, #468 workflow-env expression, #469 compose home self-heal) — executed the whole matrix ON GITHUB RUNNERS: 20 versions enumerated from the live registry, one fresh workspace per cell, three real legs. Result: **18/20 green on all three planes by CI's own hand**; the two reds are attributed facts, not instrument states:

- `0.2.2-alpha.2` — compose `fail-broken-preset` carrying the host's `impl.fiber` prerelease typo verbatim (fixed upstream at alpha.3; #445's evidence).
- `0.2.3-alpha.1` — published the very morning of the flight, pulled into the matrix by the enumeration with no human list edit (the #455 re-basing claim, first live proof), and died at COMPILE naming its own cause: `src/engine.ts(25,32): error TS2307: Cannot find module '@deepseek-ai/dsh-commands/brand'` — the 0.2.3 host folded the `./brand` subpath (verified: 0.2.2-rc.5 exports map has it; 0.2.3-alpha.1's does not). Filed as **#470** with the maps; type-level forward drift, the runtime twin of #445's row story.

This table and the receipts in `matrix-verdicts/` are the run's artifacts — download, no re-execution; the README↔receipts guard verifies against them. The nightly cron on `main` now refreshes exactly this way; 0.2.43 releases instrument + CI-authored state together.

## Flight 5: 0.2.3 support settled by CI (#470/#475, 2026-11-22, run 45073399861)

Post-#474 staging, the full matrix re-flew on CI with one new fact: the host published
**0.2.3-alpha.2** mid-flight, the enumeration absorbed it, and it executed green on all
three planes on first contact — 0.2.3 support is real, CI-taken, receipted. The two
standing reds are the host's own broken prereleases, each with suites green and compose
naming the host defect verbatim (alpha.2 of 0.2.2: the impl.fiber typo; alpha.1 of 0.2.3:
the app-boot/loader selector skew, #475 — upstream report updated: fixed by 0.2.3-alpha.2).
Table + 21 receipts shipped from CI artifacts only.

## The December nightly waves: two self-inflicted reds, then a real host rebuild (#726, #731, #745, 2026-11-29 → 2026-12-12)

The nightly went red every night from 2026-11-25 through 2026-12-11. Three successive causes,
only the last one the host's doing — recorded together because the streak's shape (weeks of red)
was mostly amplification, not drift:

**Wave 1 — dead pins sank whole runs (#731, Nov 25–Dec 4).** The two #553 declared-dead builds
(`0.2.2-alpha.2` fail-broken-preset, `0.2.3-alpha.1` fail-boot) exit their legs red BY DECLARATION,
and a red job reddened the run: 20/22 pins passing still concluded `failure`. Cured by #732/#733
(`DEAD_BUILDS` + `continue-on-error` + README annotation). Proof: Dec 5 dispatch run 47478317009
and scheduled run 47524912304 both concluded **success** while both dead-pin jobs still recorded
job-level failure — exactly the accepted shape.

**Wave 2 — one row missing its skip option reddened ALL pins (#726, Nov 29–Dec 4).**
`tests/unit/host-subagent-seam.test.ts:76` (the #661 teardown re-anchor, commit bbf60b6) named the
row `SKIP —` when `subagent.text === undefined` but omitted the `{ skip: skip(subagent) }` option
its three sibling rows pass — so on every pin whose installed set lacks `@deepseek-ai/dsh-subagent`
the body's `assert.ok(subagent.text !== undefined)` FAILED: the 12/04 nightly read **22/22 verdicts
red, all on this one row** (`unit FAIL — pass 1664 / fail 1`). A single-line test defect wore the
night's red for ~5 nights. Cured 2ddc752/25783b7/15b0f29 (Dec 4). Lesson pinned: an honest SKIP is
an option object, not a name.

**Wave 3 — a live-pin regression: the kernel package split (#745, Dec 6–11, the signal the nightly
exists for).** `@deepseek-ai/dsh-session@0.2.3-alpha.4` (published 2026-12-05T14:21Z — 27 minutes
after the last green nightly started; registry: 74→61 files, 652,833→392,132 unpacked bytes) was
rebuilt into a types + pure-functions package: "This package provides no service: the Session Store
plugin provides `ctx.sessions`". `Session` became a TYPE-only export; the concrete class moved to
`@deepseek-ai/dsh-session-store` (`Session.fromData(data, { mode })`) over `@deepseek-ai/dsh-session-data`
(`ArraySessionData`), with seed validation via `checkSessionLog` (stayed in dsh-session). Neither new
package was ever published at 0.2.2-rc.5 (registry-verified), so repo pin and hermetic rig lock are
untouched; matrix cells ≥ alpha.4 install the split generation transitively (swap() always adds the
`@deepseek-ai/dsh` meta at the cell version, matrix-run.mts:230). `0.3.0-alpha.1` (published
2026-12-11T14:07Z) carries the same shape and joined the Dec 11 run. Nightlies Dec 6→11: live pins
red on the unit leg `pass 1666 / fail 4` — the four kernel drift guards (#338 admission + control,
#399 real-class shape + source-text pins); integration AND compose green on both, so the plugin's
production reads (types + the pure functions that stayed: `KNOWN_SESSION_EVENT_TYPES`,
`isSurfaceEligibleType`) were never broken.

**Invariants re-derived before re-pinning (F14, measured 2026-12-12 against installed alpha.4 bytes
in an isolated probe tree):** plan/mode seed admitted at seq 0 with the kernel's own marker appended
(log length 2, `surface.nodes` empty, KNOWN/surface-eligible unchanged); non-contiguous seed refused
with the SAME message (`seed event at index 0 has seq 1 (expected 0); seed must be contiguous from
0`); `surface.nodes` plain numbers (`[1,3]`, `node.seq === undefined`); `deriveEventMessage(eventAt(seq))`
maps 2 of 2. The `.d.ts` text pins relocated, never changed: `deriveEventMessage(event: SessionEvent):
Message | null;` and the `@deprecated` `eventAt`/`snapshotEvents` markers moved `index.d.ts` (rc.5:
:378, :216–232) → `session.d.ts` (alpha.4: :193, :52–68); `readonly nodes: readonly SessionSeq[]`
(surface.d.ts :120→:125) and `export type SessionSeq = BrandedNumber` (types.d.ts :14→:15) never moved.
**Vocabulary and location moved; no product fact inverted — the #661 class.** Re-anchor:
`tests/unit/installed-kernel.ts` resolves BOTH generations (monolithic `Session.create` first, split
`fromData` chain second; neither resolving keeps the honest SKIP-in-name), the four rows re-pin
through it, and the text row matches per declaration file (never a joined corpus).

**Collateral fixes shipped with #745:** the refresh-rail handoff issues carried a LITERAL
`https://github.com/{owner}/{repo}/compare/...` link — `gh issue create` does not template its body —
so every handoff since Nov 29 (#737–#742) shipped a dead link while the bot-PR block (#484) kept
main's table frozen at the Dec 5 sweep; now `${{ github.repository }}`. And a red unit leg echoed only
row NAMES (`matrix-run.mts`): the assertion text was captured and discarded, which is why this triage
needed a registry-tarball probe instead of one log read; a failing leg now echoes a bounded
failing-tests excerpt to the run log.

**Open policy question (maintainer):** `0.3.0-alpha.1` opens a new host minor line. `SUPPORT_FLOOR`
(0.2.0) and the #446 deprecation ruling speak only about 0.1.x/0.2.0 — no recorded decision on what a
0.3.x line means for the support claim. Until ruled, the enumeration keeps testing everything ≥ the
floor, as it did on Dec 11.

**Wave 4 — the support table was green over a dead prompt bar (#768, measured 2026-12-21).**
The 0.3.0-rc.4 matrix cell reported unit/integration/compose green, and a clean local re-run of the
same swap reproduced `unit: pass 1691 / fail 0`, `integration: pass 198 / fail 0` — while the
maintainer's live 0.2.83 session on 0.3.0-rc.4 generated suggestions into the plugin store and
never delivered one to the bar. Root cause: the split kernel moved `appendPluginRecord` out of
`@deepseek-ai/dsh-session` into `@deepseek-ai/dsh-session-store`, but `resolvePushWriter` still
resolved only the types-only package, returned `null`, skipped projection registration, and
`pushBar` returned early; the pull fallback deleted in #658 left no channel. Live evidence from
`session-cd372e57`: storage `promptSuggestion` ready `turnSeq 16788` at `05:49:13.324Z`, last
durable `plugin:dsh-chapters/prompt` record seq 16713 at `05:19:43.643Z`.
The missing gate is now mandatory in the normal unit leg: an installed-host seam check resolves
the real host module tree (no injected require/import seams), exercises the plugin's actual
`resolvePushWriter` against the resolved generation, commits a plugin record into a real `Session`
from that same generation, and guards every runtime host-package export the plugin imports.
It runs in every matrix cell (with an explicit skip only for hosts that predate the API), so a
future host line that moves or renames the seam fails the unit leg before the README can call it
supported. The compose/boot leg also requires the plugin's own `[chapters-push] transport LIVE`
witness in the boot log on every host that exposes `appendPluginRecord` (>= 0.2.1-alpha.2); a host
that composes a chapters session but cannot register the prompt projection now returns
`fail-push` instead of `pass`. Status/client messaging also must not claim the deleted pull
transport when push is unavailable.

**Verified after the #768 correction (2026-12-21, before release):** a clean swapped host tree at
0.3.0-rc.4 (a temporary worktree whose package family was re-resolved by the matrix swap; removed
after verification) ran unit
`tests 1711 / pass 1698 / fail 0 / skipped 12 / todo 1` and integration
`tests 203 / pass 198 / fail 0 / skipped 5`; the pinned 0.2.2-rc.5 world ran unit
`tests 1711 / pass 1710 / fail 0`. Running the new seam test against the pre-fix 0.2.83 candidate
in the 0.3.0-rc.4 tree failed with the live root-cause line
`appendPluginRecord is absent (.../dsh-session/lib/index.js) — pull transport stands`; with the
fix it passes. The boot probe on 0.3.0-rc.4 returned `promptPush: "live"` with
`[chapters-push] transport LIVE` in the server log (and the older boundary cells 0.2.0-rc.2,
0.2.1-alpha.1, 0.2.1-alpha.2 and 0.2.2-rc.5 all composed; the first two predate the push seam,
the last two carry it). The full browser prompt-bar journey (`prompt-bar.spec.ts`, 4 tests) was
recorded with the scripted stub and strict-replayed against the 0.3.0-rc.4 host with zero
`MISS tape=prompt` — the server log showed `transport=push-live` and `prompt: recommended next
step ready`. That recording was made in a scratch worktree and is not committed; the committed prompt corpus stays
anchored to the pin (0.2.2-rc.5), so this #768 browser proof does not reconfigure the corpus.

**Wave 5 — concurrent store sections and delivered boundary rejections (#766/#634, measured 2026-12-21).**
The 0.2.83 goal-stop journey's vanished `turn/end` + `turn/start` claims were reproduced at the store
seam: with one `store.mutate('S', async …)` holding the section for 30 ms, an unrelated second
`store.mutate` issued 5 ms later rejected with
`mutate: re-entered the registry section for S — compose the mutations in one fn`. The old shared
`inside` Set could not tell a true nested call from a second legitimate writer; the prompt runner's
section chain parked that rejection as `then(() => undefined, () => undefined)`, so no claim row and
no log line appeared. Held sections are now tracked in `AsyncLocalStorage` keyed by domain and
session, with the token marked inactive on release; independent callers queue and re-read the row,
and only a true nested call is refused. The prompt-runner and child-archive section chains catch job
rejections and warn with the boundary (`turn/end seq N`, `turn/start seq N`) and bounded reason.
Regression rows: concurrent queue vs nested refusal and non-sticky async context
(`tests/unit/store.test.ts`), both boundary warnings (`tests/unit/prompt-runner.test.ts`), the sibling
child-archive warning (`tests/unit/child-archive-and-screen.test.ts`), and the reported event timeline
through the real store lock (`tests/unit/prompt-runner-store-contention.test.ts`: a held 30 ms archive
section overlaps a `turn/end` claim, which still lands with one generation). On the release candidate
`release/0.2.84` (staging + PR #769 + PR #770): local unit `tests 1717 / pass 1716 / fail 0 / todo 1`;
integration `tests 206 / pass 201 / fail 5` (the known live TreeDX rows); typecheck/build clean; PR
#770 CI all green including the 9m15s acceptance tape chain. #634's earlier singleton and
put-refusal guarantees remain in place; this wave supplies the missing concurrent-writer row and
closes the false re-entry class. The live dev-instance journey for this candidate is recorded on the
release issue (#771). Release-candidate checks at `ec8c1a9`: candidate CI all green including the
9m32s acceptance tape chain; `scripts/host-matrix.mts --versions=0.3.0-rc.4` composed `pass` with
`promptPush: "live"`; the dev image rebuilt from candidate source (host 0.2.2-rc.5) and
`./dev.sh proof` PASS; and the live `goal-stop-journey.mts` run 2 (session `781803ca-b6b`) passed
all stages — `STEERED` at the first goal round, stage 7's exactly-one-steer/zero-cadence check
(pairing claim seq 275) and stage 8a/b/c, `UNIQUE IDS: 16 authored rows, all distinct`, `PULLS: 0 —
GOAL-STOP JOURNEY: PASS`. Attempt 1 (session `f8e269a5-395`) failed stage 2 because the suggest
model prefixed a worker suggestion with `GOAL:`; the plugin correctly held it as `goal-edit`, no
claim vanished and no section rejection was logged. The stack was restarted and attempt 2 passed;
both the failure and the passing transcript are recorded on #771.

**0.2.85 cleanup release (2026-12-21).** Forward release from the cleaned `staging` tree
(`b100c4a`, carrying #777 and the #778 audit) to `main`. No product behavior or model-facing
bytes changed: `promptAnchor` stayed `627d8f99fabfca8e` while the build hash moved to
`44a93ec55e06f87d`; the latest live proof remains the 0.2.84 goal-stop journey on #771.
Local unit `tests 1717 / pass 1716 / fail 0 / todo 1`; integration
`tests 206 / pass 201 / fail 5` (the known live TreeDX rows); typecheck/build clean.
The release removes the three spike `.credentials.yaml` files from `origin/main` and the
published tarball; the dead-grant audit and scrub assessment are in
[security-credentials-audit.md](security-credentials-audit.md). Release evidence (CI, tarball
verifier, removed worktrees and feature branch) is recorded on #780.

**0.2.86 rules-generation release (2026-12-22).** Forward release from `staging` after merging
P0 #787, P1 #788, and P2 #789 to `main`. The three version carriers move together to `0.2.86`
(`package.json`, `package-lock.json` root/packages[""], `src/version.ts`); the changelog covers
`0.2.85 → 0.2.86`. Model-facing bytes are unchanged by the version bump: `promptAnchor` stays
`c4fdb3032399cb5b` while the build hash moves to `14aa7dff9ac88f61`. The P0/P1/P2 sections above
carry the release evidence: full unit 1785 tests / 1784 pass / 0 fail / 1 todo, non-live
integration 201/201, coverage gate green, `corpus:check` green (with the build-stamp advisory),
and the live P0/P1/P2 dev-instance journeys. The live `.dsh-chapters` store remains unmigrated;
the fresh read-only dry-run found one colliding id (`dev2/1000`, 4,326 files, 4,325 would
renumber) and created no migration directory. Release CI, tarball verification and publication
evidence are recorded on #790.

## Required acceptance — a Chapters session must produce session rules (#795)

The P1 unit and isolated live rows proved the mining call and its receipts. The 0.2.86 release
still failed on a real Chapters session with archived chapters (`session-57f3f89e-efd0-4cfb-95d2-
1fc9d3fab9e0`): four chapters on disk, zero active session rules, no mining receipts, and a
3,320-chapter global annotation-pending backlog with the active session last in iteration order.
The required acceptance is therefore **session-shaped**, not just a call-shaped unit check:

- [x] A real Chapters session with archived chapters obtains active session-tier rules
      automatically without project approval and without a manual `/chapters-rule reprocess`.
- [x] With older pending chapters and a failing chapter present, the active session is processed
      first and its rules still land; the failure is reported without starving the rest.
- [x] A chapter already annotated by the current model but lacking a current mining receipt is
      still mined, and the resulting receipt is local and idempotent.
- [x] The resulting rules are visible and active through the same builder behind
      `chapters_rules(scope=session)` and the rebuilt head, with `stated`/`inferred` provenance
      and chapter citations.
- [x] The acceptance was run in a real live session shape (the actual `session-57f3…` chapter
      files, real provider model, isolated store copy), not only an isolated unit fixture; its
      exact counts are recorded below.
- [x] No destructive migration or renumbering was run against the live `.dsh-chapters` store.

**Candidate acceptance evidence (2026-12-22, issue #795).** The fixed candidate was exercised
against a temporary copy of the live registry and the actual `session-57f3f89e-efd0-4cfb-95d2-
1fc9d3fab9e0` chapter files: 78 sessions, **3,839 pending** chapters under the new
annotation-or-mining eligibility, with the active session at index 77 (last). The run used the
real hosted route `qwen-token-plan/deepseek-v4.1-flash-1214` for both the mining and annotation
completions (11 completions, 0 warnings), processed the active session's four chapters first, and
wrote **12 session rules** (`dev2/001`–`dev2/012`, 3 per chapter), **4 local mining receipts**,
and an active `buildRulesSection` result (`kind: ok`) carrying `inferred from ch.1/ch.2` and
`stated by you, mined from ch.3/ch.4` labels. The evidence file is
`var/795-own-session-evidence.json` in the run workspace; the live store was not written. Unit
regression rows cover active-session priority over an older failing head, newest-first fallback
when no active session is known, annotated-without-receipt eligibility, idempotent receipts, and
queue chase on mining progress; the integration row writes the real session-rule file and renders
it through `buildRulesSection`. Full deterministic checks: unit `1789 tests / 1788 pass / 0 fail /
1 todo`; non-live integration `202 / 202`; typecheck/client/build clean; `corpus:check` passes
(lib `dd919b91045838a6`, promptAnchor `c4fdb3032399cb5b` unchanged; build-stamp advisory only).

**Residual verification gaps.** The installed live host still runs the released `0.2.86` binary,
so this session's own `chapters_rules(scope=session)` remains empty until a fix release is
installed and the host restarted; the proof above is the fixed candidate on an isolated copy, not
the running 0.2.86 process. A live browser acceptance row
(`tests/e2e/model-activities-live.spec.ts`) is added for automatic session-rule capture, but it
could not execute in this workspace because the e2e boot's ambient route resolved `local` without
`LOCAL_API_KEY` (the direct live proof above used the real provider route instead).

**0.2.87 session-rule fix release (2026-12-22).** Forward patch from `staging` (`8c95c98`,
PR #796) to `main`: active-session priority in the enrichment/rule-mining queue, annotation-
independent mining eligibility, mining-progress chase, and active-session capture. Version
carriers move together to `0.2.87`; model-facing bytes are unchanged (`promptAnchor
c4fdb3032399cb5b`, build hash `ac58abefcaada8c6`). The acceptance evidence above remains the
basis: actual `session-57f3…` chapters on an isolated copy, real hosted
`qwen-token-plan/deepseek-v4.1-flash-1214`, 4 receipts, 12 active session rules, and a rendered
rules block. The live `.dsh-chapters` store remains unmigrated; release CI, tarball verification
and publication evidence are recorded on #797.

## Required acceptance — a restart must wake the enrichment queue (#801)

The 0.2.87 field check showed a restarted host with existing chapters still had no session rules
until a manual reprocess. The queue was only armed from compaction/sync callbacks, and the engine
did not start it at construction. The acceptance is:

- [x] A fresh engine construction with a pending chapter triggers the enrichment queue and mines
      the chapter without any manual reprocess, compaction, archive or sync callback.
- [x] The mining sink writes the rule using the chapter job's resolved workspace, not an unset
      last-observed cwd.
- [x] The named regression test
      `restart: engine construction wakes the enrichment queue and mines a pending session rule`
      exercises the real engine and queue, and passes with the focused rule-generation suites.
- [x] The site documentation says a restart starts/wakes the queue; no migration is performed.

**Candidate evidence (2026-12-22, issue #801).** `src/enrich-queue.ts` now exposes `start()`:
afterPush/both drains immediately, idle arms its timer, disabled remains a no-op and manual stays
manual. `ChaptersCompactionEngine` calls it at construction and registers a `session/event`
wakeup listener that records the active session and retries the startup wake; `#observeRoute`
also calls the same idempotent start. The engine's mining sink now uses the chapter job's resolved
`cwd` (falling back to `lastCwd` only when absent). The named row constructs a fresh engine with
one pending chapter seeded in the storage table and asserts the real queue writes the session rule
and mining receipt — no manual `/chapters-rule reprocess`, compaction, archive or sync was called.
Focused rule-generation unit suites: `162 tests / 162 pass / 0 fail`. Full unit:
`1791 tests / 1790 pass / 0 fail / 1 todo`; non-live integration `202 / 202`; typecheck, client
typecheck and build pass; `corpus:check` passes with the build-stamp advisory (lib
`7278996b0acf5986`, promptAnchor `c4fdb3032399cb5b` unchanged). The live `.dsh-chapters` store was
not rewritten and no migration was run.

**0.2.88 restart-wake release (2026-12-22).** Forward patch from `staging` (`abc4ca9`, PR #802)
to `main`: `EnrichQueue.start()` at engine construction, session-event wake retry, and the
resolved-cwd mining sink from #801. Version carriers move together to `0.2.88`; model-facing
bytes are unchanged (`promptAnchor c4fdb3032399cb5b`, build hash `77d0973e1516cd9e`). The #801
acceptance above and its named regression remain the evidence: a fresh engine with a pending
chapter mines its rule without manual reprocess or compaction/sync. The separate shared-rule
ratification design PR #804 is not part of this release. The live `.dsh-chapters` store remains
unmigrated; release CI, tarball verification and publication evidence are recorded on #805.

**0.2.89 docs-only release (2026-12-22).** Forward patch from `staging` (`6d86885`) to `main`,
carrying the remaining P0 verification transcript from #784/#809 and the opt-in shared project-rule
ratification design amendment from #803/#804. No runtime behavior changed and no live
`.dsh-chapters` migration was run. Version carriers move together to `0.2.89`; model-facing bytes
are unchanged (`promptAnchor c4fdb3032399cb5b`, build hash `0af3da50c312e4e7`). The P0 evidence is
the disposable-store transcript above; #803 remains open for implementation. Release CI, tarball
verification, publication and post-release sync evidence are recorded on #810.

## Shared Project-Rule Ratification — #803

**Implementation evidence (2026-12-22, branch `feat/803-shared-rule-ratification`).** The design
amendment and implementation contract are in `docs/knowledge-repo.md` (Amendment 2026-12-22); local
mode remains the default. No live `.dsh-chapters` migration was run and no model-visible ratification
tool exists.

| Row | Claim | Status | Evidence |
|---|---|---|---|
| S1 | Opt-in is pool policy; local mode keeps per-machine approval and ignores a shared ledger | ✅ deterministic | `shared-ratification.test.ts` *local mode keeps the per-machine approval path and ignores a shared ledger*; existing local-mode rule suites remain green |
| S2 | Human `ratify`/`revoke --shared` append hash-bound records; revocation and re-ratification resolve through `supersedes` | ✅ deterministic + cross-machine | `shared-ratification.test.ts` *an append-only human record makes a project rule core and a matching revocation removes it*, *ratify is human-only, records the mode/reason, and syncs the ledger*; `shared-ratification-sync.test.ts` *approval and revocation propagate through the pool across machines* |
| S3 | Authority requires maintainer list or CODEOWNERS; pending/unverified records are inactive and reported | ✅ deterministic | `shared-ratification.test.ts` *approver authority is required for activation and records without a matching rule are diagnostics*, *codeowners authority requires the committed CODEOWNERS file*, *a human command refuses an approver outside the pool authority list*, *malformed, conflicting, hash-mismatched and pending records are reported and never guessed* |
| S4 | Advisory local exceptions and binding audited overrides are machine-local, surfaced, and expiry-aware | ✅ deterministic | `shared-ratification.test.ts` *a local exception is advisory-only, machine-local and surfaced; a binding rule needs an allowed audited override*, *an expired binding override is recorded but inert*, *binding overrides refuse when the pool did not allow them; local approve/revoke cannot bypass shared mode* |
| S5 | Conflicting, malformed, missing/hash-mismatched, pending and unverified records never activate by guess | ✅ deterministic | `shared-ratification.test.ts` *malformed, conflicting, hash-mismatched and pending records are reported and never guessed*; head diagnostic rows assert the named conflict output |
| S6 | Binding rules reserve display/token budget, are labelled/visible, and produce refused-with-numbers instead of capping; explicit filters report exclusions | ✅ deterministic | `shared-ratification.test.ts` *binding rules reserve display/token budget and refuse with numbers instead of capping*, *chapters_rules labels binding rules, reports filtered binding exclusions and refuses a binding cap* |
| S7 | Focused suites and candidate checks | ✅ observed | `shared-ratification.test.ts`: 17/17 pass; cross-machine integration: 1/1 pass; focused rule suites: 189/189 pass; full unit: 1808 tests / 1807 pass / 0 fail / 1 todo; non-live integration: 203/203 pass; `npm run typecheck`, `typecheck:client`, `build`, `corpus:check` exit 0; `git diff --check` clean. Build hash `516103c3d5ff3e4d`; `promptAnchor c4fdb3032399cb5b` unchanged (build-stamp advisory only). |

The cross-machine row uses a real Git pool: machine A's human `ratify` is synced, machine B sees
the rule as `core`/`binding` with no local approve; A's shared revoke syncs and B sees it revoked.
The sync path also preserves an uncommitted/mirror-only ledger and local curation facts across a
mirror rebuild after remote divergence, so a human record is not silently lost before it merges.

**0.2.90 shared project-rule ratification release (2026-12-23).** Forward feature release from
`staging` (`ae12067`, PR #814) to `main`: the opt-in shared ratification ledger from #803, including
human-only commands, maintainer/CODEOWNERS authority checks, advisory/binding states, local
exceptions/overrides, deterministic conflict/hash/pending diagnostics, binding budget refusal, and
mirror rebuild preservation. Local per-machine approval remains the default; no live `.dsh-chapters`
migration was run. Version carriers move together to `0.2.90`; build hash
`3f33c44ad762f637`, `promptAnchor c4fdb3032399cb5b` unchanged. The S1–S7 verification above is the
behavior evidence; release CI, tarball verification, publication and post-release sync evidence are
recorded on #815.

## Agent Chapter Discovery — #819

**Implementation evidence (2026-12-23, branch `fix/819-chapter-discovery`).** The docs-first contract
is committed at `8bfec9e` (`docs(#819)`); implementation is `bb7ef78`. No live `.dsh-chapters`
migration or destructive operation was run.

| Row | Claim | Status | Evidence |
|---|---|---|---|
| N1 | `chapters_list` is a chapters-preset tool, read-only and independent of a pool mirror | ✅ deterministic | `tools-plane-isolation.test.ts` registers the eight-tool surface; `find-without-a-pool.test.ts` *chapters_list returns the current session chapters with enriched metadata and a readable path*; `chapter-list.test.ts` |
| N2 | It returns the current session's active chapters in numeric order with enriched title, summary, topics, seqRange, event/message count, token estimate, sha256, read path and generation provenance; plans and other sessions are excluded; empty is a note, not an error | ✅ deterministic | `chapter-list.test.ts` (3 rows) and the named integration row above; records with a superseded chapter filter it and contribute message counts |
| N3 | With a pool mirror present, `chapters_search` searches the local store too and a weak pool rule cannot suppress a local chapter | ✅ deterministic | `search-merged.test.ts` *chapters_search searches the local store even when the pool mirror has a matching rule*; `find-without-a-pool.test.ts` *chapters_search keeps a local chapter when a linked mirror has a matching rule*; source ranking uses one `rankEntries` |
| N4 | Local result paths are workspace-openable; local and mirror chapter/plan copies emit once with local preferred; the note names the door(s) and preserves empty/no-match explanations | ✅ deterministic | `search-merged.test.ts` dedupe/blank rows, `tools-surface.test.ts` merged-search row, `find-without-a-pool.test.ts` empty/no-match row; local paths carry `.dsh-chapters/…` |
| N5 | Focused, full, coverage and build checks | ✅ observed | focused suite: 104/104 pass; full unit: 1814 tests / 1813 pass / 0 fail / 1 todo; non-live integration: 205/205 pass; coverage: statements 92.15%, branches 85.14% (gate 85%), functions 88.17%, lines 92.15%; `typecheck`, `typecheck:client`, `build`, `client build`, `docs:build`, `git diff --check` exit 0. The coverage command exits nonzero only for the five configured-but-unreachable external TreeDX live tests. |
| N6 | Model-facing tool surface and corpus | ✅ re-recorded | Tool addition moved `promptAnchor c4fdb3032399cb5b -> d23dad742e1621b3`; `suite`, `heavy`, `arrival`, `enrich`, `fanout`, `rules`, `fork`, `plans`, `prompt-off` and `reload` were re-recorded with the harness provider and each record+replay was green in CI (run `51330968503` also passed `prompt` and `prompt-revival`). The re-recorded `compose` tape passed local record+replay but missed in CI's tracked-local replay; its pre-change tape was restored and replays green locally with this build. The prompt-bar legs could not render their dock on this workstation before or after the tool change (no tape MISS), which is why their existing tapes were retained; CI passed them. `npm run corpus:stamp` recorded `lib=155e954519792ffd`, `promptAnchor=d23dad742e1621b3`; `npm run corpus:check` passes. |

**0.2.91 chapters_list and local-inclusive search release (2026-12-23).** Forward feature release from
`staging` (`4d62ae4`, PR #821) to `main`: the current-session `chapters_list` tool and the
local-inclusive, merged `chapters_search` from #819. Version carriers move together to `0.2.91`;
`promptAnchor d23dad742e1621b3` is unchanged from the tool-bearing 0.2.90 corpus, and the build hash
moved to `fa384ed275c07d5c` (version-only build change). The N1–N6 behavior evidence above is the
feature evidence; no live `.dsh-chapters` migration was run.

**Installed candidate proof (pre-publish, 2026-12-23).** `npm pack` produced
`fractalsynapse-dsh-chapters-0.2.91.tgz` with SHA-512 integrity
`sha512-RUIpewYIBdzCT9qmB+nYgEyBGNasR8khNFuEY8DtAVT5ogj+SUw3mRrA1YX953sbWsJDVdNydId4U8Tjl5hqPQ==`.
It was installed with `dsh plugin add` into a disposable web profile under
`DSH_HOME=/tmp/dsh-0.2.91-webhome` (installed package `0.2.91`; provider route
`qwen-token-plan/deepseek-v4.1-flash-1214`; disposable workspace under the same scratch home, never
the live store).

The real browser session `session-d06cd2f6-3df8-4744-8ad1-03ddd7539096` received a seeded active chapter
(and a plan document to exclude) plus a weak pool rule. The model called, in order,
`chapters_list`, `read` and `chapters_search` — no bash call. Observed durable results:

- `chapters_list` returned `total: 1`, title `Renderer local shadow chapter`, `seqRange: [1, 2]`,
  `events: 4`, `tokens: 64`, the SHA-256, generation provenance (`test-installed-release`, 0.2.91) and
  path `.dsh-chapters/session-d06cd2f6-3df8-4744-8ad1-03ddd7539096/chapters/001-renderer-local-shadow.md`.
  The plan file (`Plan not listed by chapters_list`) was not listed.
- `read` on that exact path succeeded; its result named the absolute workspace path and returned the
  chapter body (`Chapter body: local renderer evidence that must be findable.`).
- `chapters_search` for `renderer local shadow` returned the local chapter (score 11) and the pool rule
  `Shadow pool rule` (score 3), with note `searched this machine's store (2 indexed document(s)) and the
  pool mirror; merged 1 local and 1 pool match(es)` — the weak pool hit no longer shadows the local
  match, and the doors are reported.

Published-registry identity and the installed-from-registry proof follow below.


**0.2.91 publication and installed-from-registry proof (2026-12-23).** Release PR #824 merged to
`main` as `951dc0e`; annotated tag `0.2.91` (`7c10c6b9774b884e64dc3bb61a33aae3743b4fbd`, pointing to
`951dc0e68fde38c33b064b537a25b68b45c62a12`) triggered release workflow `51406296748`, which
completed `success` through pack preview, publish, bundle verification and `shipped`. Registry
identity: `@fractalsynapse/dsh-chapters@0.2.91`,
`https://registry.npmjs.org/@fractalsynapse/dsh-chapters/-/dsh-chapters-0.2.91.tgz`, integrity
`sha512-ciTWmwY/+KJiFUfc5wwXDwbkl4qnic5i4e57/Tbhfj1vpRJlcus/KMdIB+zkbV0MR0EhchxezUmCh32VhOZRuw==`
(SHA-256 `3845541fae2a6b8e3e70eb05a058268fa560740de828ff0ecc492157b54d995e`). The pre-publish
local `npm pack` identity in the candidate paragraph above is a different tarball (`RUI…`); the
registry integrity above is the authoritative published identity and was re-fetched with `npm pack
@fractalsynapse/dsh-chapters@0.2.91`.

The published package was installed with `dsh plugin --profile web add @fractalsynapse/dsh-chapters@0.2.91`
into a fresh scratch web profile under `DSH_HOME=/tmp/dsh-0.2.91-webhome` (installed package version
`0.2.91`; `dsh --version 0.3.0-rc.4`; provider route `qwen-token-plan/deepseek-v4.1-flash-1214`).
The disposable workspace was `/tmp/dsh-0.2.91-webhome/Documents/deepseek-harness/default-workspace`; no
live `.dsh-chapters` store was read or written. A real browser session
`session-c8d4cd87-d5f4-491f-9c2d-22321371125d` received one seeded active chapter and one plan file,
plus a weak pool rule. The model called `chapters_list`, `read`, and `chapters_search` in that order
with no bash call. Durable tool results:

- `chapters_list` (`{}`) returned `total: 1` and the active chapter `Renderer local shadow chapter`
  with `seqRange: [1, 2]`, `events: 4`, `tokens: 64`, SHA-256
  `120e9c08bde8240c6fb036cca0635a369af97fab13c49f90f55b65cdf915a5b4`, generation provenance
  (`test-installed-release`, plugin `0.2.91`) and path
  `.dsh-chapters/session-c8d4cd87-d5f4-491f-9c2d-22321371125d/chapters/001-renderer-local-shadow.md`.
  The plan file (`Plan not listed by chapters_list`) was not listed.
- `read` on that returned path succeeded, named the absolute workspace path, and returned the
  chapter body (`Chapter body: local renderer evidence that must be findable.`).
- `chapters_search` (`query: "renderer local shadow"`) returned the local chapter (score 11) and the
  weak pool rule `Shadow pool rule` (score 3) with note `searched this machine's store (2 indexed
  document(s)) and the pool mirror; merged 1 local and 1 pool match(es)`. The local chapter was the
  first result at the same path; the weak pool hit did not shadow it and the doors were named.

Main→staging sync PR #825 merged to `staging` as `b992e91`; its CI run `51408260854` was green.

**0.2.92 goal-round pre-step override and host-matrix support candidate (2026-12-24).** Forward feature
release from `staging` (`50f0c5c`, PR #830) to `main`: the chapters-side `agent/pre-step` goal-round
override and steer-path removal from #829, plus the 0.4.0-alpha.1 host compaction-config support and
matrix refresh from #832/PR #834. Version carriers move together to `0.2.92`; `promptAnchor
d23dad742e1621b3` is unchanged, and the build hash moved to `0cbe63035160f731` (version-only build
change). The #829 live goal/autorun journey and the #832 host-matrix sweep are the feature evidence;
no live `.dsh-chapters` store migration was run.

Release-prep checks on this candidate: full unit `1816 tests / 1815 pass / 0 fail / 1 todo` (`#314`);
full integration `210 tests / 205 pass / 0 fail / 5 skipped` (TreeDX-live not configured);
`typecheck` and `typecheck:client` clean; e2e typecheck ratchet `58/58` baseline errors;
`build`, `docs:build`, `corpus:check` and `git diff --check` pass. Publication, tag `0.2.92`,
installed-release proof and the main→staging sync remain maintainer-owned.

**0.2.93 human chapters-list and chapters-search commands candidate (2026-12-24).** Forward feature
release from `staging` (`270e9eb`, PR #842) to `main`: the host-plane `/chapters-list` and
`/chapters-search <query> [maxTokens]` commands, which print the exact `chapters_list` and
`chapters_search` agent payloads through one shared payload builder (`src/chapter-query.ts`).
Human output includes the enriched frontmatter metadata and summary with no chapter content; the
integration rows prove exact payload equality with both agent tools, maxTokens handling, error
arms and empty-note parity. Version carriers move together to `0.2.93`; `promptAnchor
d23dad742e1621b3` is unchanged, and the build hash moved to `3cd13e21bfe119f8`. No live
`.dsh-chapters` store migration was run.

Release-prep checks on this candidate: full unit+integration `2031 tests / 2025 pass / 0 fail /
5 skipped` (TreeDX-live not configured) / `1 todo` (`#314`); `typecheck` and `typecheck:client`
clean; `build`, `docs:build`, `corpus:check` (with the refreshed stamp) and `git diff --check`
pass. Publication, tag `0.2.93`, installed-release proof and the main→staging sync remain
maintainer-owned.

**0.2.94 / #852 J5 prompt-Off process restart candidate (2026-12-26).** Branch
`feat/852-goal-auto-autorun`, test commit `1cd90c1` on product bytes `e2bb7ae`; branch build
`lib=425ec71edbf2a7b7`, `promptAnchor d23dad742e1621b3` unchanged. The live-only
`prompt-goal-restart-live` project (port 41748, own boot) starts with prompt suggestions
available, switches the session Off, starts a goal and observes active+armed with effective
`autorun: disarmed`, pauses only for a clean process handoff, kills and reboots the host over the
same home, resumes the goal, and requires the hydrated Off to keep `autorun: disarmed`, the goal
round to carry the host fixed prompt, and no suggestion generation or bar. Live run
(`LEG=prompt-goal-restart-live MODE=live E2E_PROVIDER=harness
E2E_AMBIENT_PROFILE=var/live-ambient-min.yml bash scripts/e2e-one.sh`): `1 passed (56.8s)` on the
pinned host `0.2.2-rc.5` and route `qwen-token-plan/deepseek-v4.1-flash-1214`. The J5 leg owns
its boot and is absent from the model-free acceptance chain by design; no product regression was
exposed.

CI-equivalent checks on the same candidate: `bash scripts/ci-gate.sh` with the TreeDX-live rows
unconfigured (the CI condition; the local `var/treedx-dev.env` names an unbooted service) →
`2044 tests / 2038 pass / 0 fail / 5 skipped / 1 todo` (`#314`); coverage 92.19 statements, 85.08
branches, 88.44 functions, 92.19 lines; `typecheck`, `typecheck:client`, e2e typecheck ratchet
58/58, `build`, `corpus:check` (advisory lib digest change only) and `git diff --check` pass.
`bash scripts/ci-replay.sh` with the pinned host on PATH → all 12 committed-tape legs green
(no LLM). A regression spot-check of the existing live `prompt-goal-live` leg was `5/6` on the
full run: `clearing the goal leaves the bar offering a suggestion on the next turn` timed out
waiting for the next offer while the model turn was still running; the same test passed when
re-run alone through the rig runner (`3.7m`). No product bytes changed in that spot-check.

**0.2.94 prompt bar auto-arm, durable session Off, compact labels and recent-history director input release candidate (2026-12-26).** Release candidate from `staging` (`5bcf45a`) plus the release-artifacts commit; range `0.2.93 → 0.2.94`: #851 compact bar (merged `9f3d11b`), #853 goal-active auto-arm, durable session Off and process-level J5 coverage (merged `36fecaa`), #857 e2e port collision fix (merged `039cf37`) and #849 recent-history director input plus the provider-backed `prompt-history` tape, the thirteenth replay leg (merged `5bcf45a`). Version carriers agree at `0.2.94`; `promptAnchor d23dad742e1621b3` is unchanged; the refreshed stamp is `lib=7bbea33fa45dc42e`, `gitSha=5bcf45a`. The J5 process leg `prompt-goal-restart-live` (own boot, port 41748) passed 1/1 (56.8s) on the feature candidate; the prompt-history leg replayed in the merged acceptance job. The goal+autorun class remains live-only; its deterministic rig leg remains the failure-review §4 follow-up. No live `.dsh-chapters` store migration is required.

Release-prep checks on this candidate: `bash scripts/ci-gate.sh` with TreeDX-live rows unconfigured → `2058 tests / 2052 pass / 0 fail / 5 skipped / 1 todo` (`#314`); coverage 92.18 statements, 85.12 branches, 88.46 functions, 92.18 lines; `typecheck`, `typecheck:client`, e2e typecheck ratchet 58/58, `build`, `docs:build`, `corpus:check` (with the refreshed stamp) and `git diff --check` pass. Merged feature CI was green on the recorded heads: #851 run 51877595875, #853 run 51971727572, #857 run 51973423165, #849 run 51975027718. The live `prompt-goal-live` repeat was 5/6 with one transient model-turn timeout that passed alone; a clean final-candidate J1/J5 rerun and its transcript remain on #854. Publication, tag `0.2.94`, installed-release proof, the main→staging sync and the merge to main remain maintainer-owned.

**0.2.95 artifact previews, readable archive index and decline diagnostics release candidate (2026-12-27).** Release candidate from `staging` (`67e0245`) plus the release-artifacts commit; range `0.2.94 → 0.2.95`: #861 artifact previews and routable references (PR #863, merged `b8c3231`), #862 archive-index filtering and coverage-safe finalization (PR #864, merged `ff9bf06`), #867 attributable decline diagnostics (PR #868, merged `812e7df`) and #869 pressure-only heavy plus its marker fixture (PR #870 `da6af7f`, PR #871 `67e0245`), plus the post-0.2.94 `main → staging` sync (#866, `1a22403`). Version carriers agree at `0.2.95`; `promptAnchor d23dad742e1621b3` is unchanged; the refreshed stamp is `lib=90405be1f87c1875`, `gitSha=67e0245e`.

Staging CI [run 52061612769](https://github.com/fractalsynapse/dsh-chapters/actions/runs/52061612769) is green on `67e0245` (all five jobs). Fresh provider-backed evidence: `arrival` live `1 passed (35.8s)` (pinned host `0.2.2-rc.5`, route `qwen-token-plan/deepseek-v4.1-flash-1214`; the durable stub carries the bounded preview and workspace-relative path) and `heavy` pressure-only live `1 passed (34.2s)` (same host/route, pinned 32K window, arrival floor 1,000,000; passes=2, shadowed 4 then 1). The heavy leg is pressure-only since #869; healthy continuation is owned by `compose`'s `STILL-HERE` probe. #865 remains the open tool-description and corpus follow-up. No live `.dsh-chapters` store migration is required.

Release-prep checks on this candidate: `typecheck`, `typecheck:client`, `build`, `docs:build`, `corpus:check` (with the refreshed stamp) and `git diff --check` pass; the release-prep PR CI remains open. Publication, tag `0.2.95`, installed-release proof, the main→staging sync and the merge to main remain maintainer-owned.

**0.2.96 repository-hygiene automation and artifact-reference accuracy release candidate (2026-12-28).** Release candidate from `staging` (`bc3f63e2`); range `0.2.95 → 0.2.96`: #865 artifact-reference description accuracy and the full prompt-corpus re-record (PR #881, merged `bc3f63e2`), and #877 repository-hygiene automation (PR #878, merged `194c0ad5`; main registration PR #879, `3573c6ab`; sync PR #880). Version carriers agree at `0.2.96`; `promptAnchor 43ce5a3f50c8cb53` is unchanged; the refreshed stamp is `lib=d1512e20ca1e6ae2`, `gitSha=bc3f63e2`.

Staging CI [run 52235000334](https://github.com/fractalsynapse/dsh-chapters/actions/runs/52235000334) is green on `bc3f63e2` (all five jobs). Release-prep checks on this candidate: `bash scripts/ci-gate.sh` with TreeDX-live rows unconfigured → `2069 tests / 2063 pass / 0 fail / 5 skipped / 1 todo`; coverage 92.21 statements, 85.1 branches, 88.55 functions, 92.21 lines; `typecheck`, `typecheck:client`, `build`, `docs:build`, `corpus:check` and the 13-leg strict tape replay (all 13 legs green) pass. The 0.2.95 live-profile install remains pending on #872. Publication, tag `0.2.96`, installed-release proof, the main→staging sync and the merge to main remain maintainer-owned.
