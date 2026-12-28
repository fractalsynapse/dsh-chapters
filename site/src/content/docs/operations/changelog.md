---
title: "26. Changelog & release notes"
description: Every version, what it fixed, and the incidents that found them — written the way we'd want to read it.
lastUpdated: true
---

Releases publish automatically from a bare-semver tag. Since **#261** the publish authenticates with an npm org token held in the `Production` environment (before it: OIDC trusted publishing); every CI-published version carries a **provenance attestation** signed from the run's OIDC identity — with one stated exception: when a repeated attempt of the same commit re-submits an equivalent provenance entry, the transparency log answers 409 forever and npm aborts (`npm/cli#10078`); the workflow then republishes **without** attestation behind a loud run warning, never silently. The publish itself is gated on the full deterministic suite under the coverage gate; the tape-replay acceptance chain runs in CI on every push to `main`, so a release is always cut from a green acceptance run. The package name moved with the org: **`@fractalsynapse/dsh-chapters`** from 0.2.21 — `@treeseed/dsh-chapters` freezes at 0.2.16 and answers to `npm deprecate` pointing at the new scope. **The manual trigger rehearses (from 0.2.33, #386).** Releases can also be started from Actions → *Run workflow*, and until now that path took `dry_run` with `default: false` — so a maintainer clicking the obvious way to check the job still works **published to npm**, with a `Production` token and `--provenance`, and no way back: versions and tags are immutable. Publishing now takes a positive `publish` input **and** a `confirm_version` string that must equal `package.json.version`, so the default is the safe action and the destructive one needs two deliberate acts naming the number. The tag-push path is unchanged and still sufficient on its own (the tag is its own confirmation); a rewrite that had made the gate `inputs.publish == true` alone would have silently stopped tag releases ever publishing, so both paths are asserted — and the confirmation shell is *executed* in tests, not pattern-matched, because a gate you only read is a gate you have not tested.

**And one dead VERSION, distinct from the dead tags: 0.2.20** reached the registry via a manual `npm publish` from a stale working tree — manifest `0.2.20`, bundled `lib/version.js` still `0.2.18`. Versions, like tags, are forever; it is deprecated, and the release workflow now verifies every published tarball agrees with its tag before the run may pass, while `prepublishOnly: npm run build` makes the stale-tree failure mode unreachable locally. **Three dead tags, for the record: 0.2.17** (cut mid-migration; the old trusted-publisher binding 404'd it), **0.2.18** (token fix landed, the PUT became authorized — the transparency log then rejected its own earlier entry, which no re-run of the same commit escapes), and **0.2.19** (nothing reached the registry at all: a plain-scalar colon in the release workflow's own text poisoned GitHub's parse — zero jobs. The class is now gated: every CI run parses every workflow file as its first step, because a landmine that only explodes on a tag trigger costs one discovery per number). Pushed tags are immutable; each names its commit forever and the ship steps around them. 0.1.0, the one manual ship, predates attestation.

### 0.2.96 — 2026-12-28 · artifact-reference accuracy and repository hygiene (#865, #877)

Patch release combining accurate artifact reference descriptions with repository-hygiene automation.

- **Accurate artifact references.** The `chapters_artifact` tool description and its `path` parameter
  description now name all three accepted reference forms: a workspace-relative path, a store-relative
  `artifacts/…` path, and the bare sha256. The full 14-leg prompt corpus was re-recorded against the
  hosted provider, and the pre-merge audit removed tape entries that carried absolute workspace paths
  or recording-specific session/home identifiers. The prompt anchor is `43ce5a3f50c8cb53`; no live
  `.dsh-chapters` store migration is required. (#865)
- **Repository hygiene.** An allowlisted repository-hygiene workflow now removes only task-owned
  branches whose merged PR head is unchanged, preserves long-lived branches and active work, and
  cleans up superseded nightly-refresh handoffs. Release-hygiene labels and policy documentation
  accompany the workflow, with static and mock-API coverage. The workflow is registered from `main`
  via PR #879. (#877)

### 0.2.95 — 2026-12-27 · artifact previews, readable archive index and decline diagnostics (#861, #862, #867, #869)

Fix release combining artifact-access recovery and compaction archive truthfulness.

- **Bounded artifact previews and routable references.** An oversized result's arrival stub now
  carries a bounded preview of the first three non-empty lines and a workspace-relative path that
  ordinary `read`/`grep` can open, while preserving the content-addressed blob. The chapter
  inspection doors (`chapters_artifact`, `chapters_list`, `chapters_search`, `chapters_segment`,
  `chapters_rules`) are exempt from arrival stubbing, and `chapters_artifact` accepts the
  workspace-relative path, the store-relative `artifacts/…` path, or the bare sha256. (#861)
- **Readable archive index and coverage-safe finalization.** Compaction composition derives its
  span from the minimum through maximum reconstructed sequence, in ascending sequence order. Prior
  TOC bullets are filtered to chapter files that are actually readable from the workspace, and
  finalization absorbs leading and trailing shadowed sequences into the first and last planned
  chapter while still refusing an interior uncovered sequence. (#862)
- **Attributable decline diagnostics.** The engine's over-trigger `relief declined` diagnostics
  line now names the session, so a shared sink can attribute the refusal. (#867)
- **Coverage.** The `heavy` live leg is pressure-mechanics only; its end-marker fixture sits inside
  the read tool's capped third page, and healthy continuation after pressure is owned by the
  `compose` leg's `STILL-HERE` probe. The remaining tool-description wording and full prompt-corpus
  follow-up is tracked in #865. No live `.dsh-chapters` store migration is required.

### 0.2.94 — 2026-12-26 · goal-active prompt autorun, durable session Off, compact bar and recent-history director input (#848, #850, #852)

Feature release combining the compact Suggested Next Step bar, goal-active prompt autorun with
durable session Off, and the recent-history director input.

- **Goal-active prompt autorun.** With prompt suggestions enabled beside an active, started goal,
  the prompt loop is automatically authorized for the goal's rounds: the chapters pre-step override
  composes each goal round from the fresh suggestion with no Autorun click. The plugin never writes
  the goal's activation and the goal's own driver still starts the turns. While the goal drives, the
  dock hides **Run** and **Autorun** and keeps **Off**; the buttons return when the goal pauses,
  blocks, completes, stops or is cleared, and all controls are available with no goal. (#852)
- **Durable session Off.** The bar's Off and `/chapters-prompt off-session` record a durable
  session-scoped `promptOff` fact; prompt generation, the goal-round override and the automatic
  authorization stay off across goal rounds and plugin restarts over the same rows until
  `/chapters-prompt on` or setting a model for the session. The state readout reports an explicit
  Off as `off`, not `idle`. (#852)
- **Compact prompt bar.** The static ready label is removed, the running line is `Agent running…`,
  and with the right sidebar open the prompt fills the row between the status pill and the actions
  with no button overflow. (#850)
- **Recent-history director input.** Completed turns between the newest archived chapter and the
  newest human request are provided as their own protected recent-history block, and the
  provider-backed `prompt-history` journey records the thirteenth replay tape. (#848)
- **Coverage.** Live goal legs cover completed and blocked goals created through the model's
  `create_goal` tool returning Run and Autorun; an integration test restarts the plugin boot over
  serialized durable rows and verifies `promptOff` hydration and a goal-round start; the live-only
  J5 leg `prompt-goal-restart-live` kills and reboots the host with the session Off and a resumed
  goal, proving the hydrated Off keeps autorun disarmed. The goal+autorun class remains live-only;
  a deterministic rig leg remains the failure-review §4 follow-up. No live `.dsh-chapters` store
  migration is required.

### 0.2.93 — 2026-12-24 · human chapters-list and chapters-search commands (#841)

Feature release exposing the agent's chapter inventory and search payloads directly in the composer.

- **`/chapters-list`** prints the exact `chapters_list` payload for this session: active chapters with enriched frontmatter metadata — title, summary, topics, seqRange, events, messages, tokens, sha256, workspace-readable path and generation provenance. Plans stay excluded and chapter bodies are never printed.
- **`/chapters-search <query> [maxTokens]`** prints the exact `chapters_search` payload for this workspace, including merged local + pool-mirror results, totals, budget, packed `line` and the door/coverage `note`. The optional budget accepts `--max-tokens N` / `--maxTokens=N` aliases.
- Both host-plane commands share the agent tools' payload builder, so human and agent views cannot drift; command replies remain zero-context command flow nodes and can be copied into the composer when the information should enter context. No live `.dsh-chapters` store migration or destructive operation is performed.

### 0.2.92 — 2026-12-24 · goal-round pre-step override and host-matrix support (#829, #832)

Feature release carrying the goal-round pre-step takeover and the 0.4.0-alpha.1 host compatibility refresh.

- **Goal rounds are now taken over at `agent/pre-step`.** The chapters plugin intercepts the host goal-round-driver's claimed goal-sourced message, re-reads the live goal and per-session autorun state, and replaces only the claimed message's content — preserving its id, source and every other decision — with the exact serialized objective plus the generated directive. The old steer lane and its step-boundary pairing are removed; the prompt bar and goal-chip wording now describe the pre-step path. Generation is owned by the chapters `prompt.suggest` runner, and an override retires the consumed ready offer.
- **0.4.0-alpha.1 host support and refreshed matrix.** `ChaptersCompactionEngine` gates `compactionRetries` on the installed host's actual `BasicCompactionConfig` schema, removing it (top-level and per model policy) only when the host no longer declares it; older hosts keep it. Regression tests cover the 0.4 shape, and the support table and committed verdicts now include `0.3.0-rc.5` and `0.4.0-alpha.1` with all legs passing.
- Existing session logs containing legacy `[steer]` messages still load and replay; the compatibility cleanup remains tracked in #831. No live `.dsh-chapters` store migration or destructive operation is performed. Release evidence is recorded in `docs/verify.md`.

### 0.2.91 — 2026-12-23 · chapters_list and local-inclusive chapters_search (#819)

Feature release for agents working with the current session's archive and with local history alongside a linked pool.

- **New `chapters_list` tool** in the chapters preset: lists the current session's active archived chapters in numeric order with enriched title, summary, topics, sequence range, event/message count, token estimate, SHA-256, a workspace-readable chapter path, and generation provenance (model/time/plugin version). Plan documents and other sessions are excluded; an empty archive is a note, not an error. It is read-only, needs no pool mirror, and its paths open directly with the read tool.
- **`chapters_search` searches local + mirror results.** When a pool mirror exists and local chapters do too, both corpora are searched and merged with the shared scorer. A weak pool rule hit can no longer suppress a matching local chapter. Local paths carry the store root so they open from the workspace; chapter/plan copies present in both corpora are emitted once with the local copy preferred; the note names the doors searched. The unlinked, empty-store and no-match explanations remain distinct.
- The continuation notice names `chapters_list`; site tool/quickstart/architecture docs and the knowledge-repo contract are updated.
- Tool-surface, chapter-list, merged-search and integration regressions cover registration, metadata, session isolation, plan exclusion, pool-hit shadowing, paths, dedupe and notes. No live `.dsh-chapters` migration or destructive operation.

### 0.2.90 — 2026-12-23 · shared project-rule ratification (#803)

A feature release for teams that want a project rule approved once and applied across every session
and instance syncing the same Chapters knowledge pool. Local per-machine approval remains the
default; no live store migration is performed.

- **Opt-in shared pool policy** in `rules/<projectKey>/ratification-policy.json`
  (`projectRuleRatification: "shared"`), with a maintainer-list or CODEOWNERS authority gate.
- **Append-only ledger** `rules/<projectKey>/ratifications.jsonl`: immutable records bound to the
  rule id and content hash, explicit `supersedes` chains, revocation and re-ratification. Conflicts,
  malformed records, missing/mismatched rules and uncommitted or stale-upstream ledgers are reported
  as inactive diagnostics, never guessed.
- **Human-only verbs**: `/chapters-rule ratify <id> --advisory|--binding`,
  `revoke --shared <id>`, `except`/`unexcept` for machine-local advisory exceptions, and
  `override`/`unoverride` for policy-gated, expiring, audited local binding overrides. Local
  `approve`/`revoke` remain the local-mode path and return guidance in shared mode.
- **Effective-state visibility**: shared advisory/binding labels, local exception/override notices,
  conflict/hash/pending diagnostics, and binding protection in `chapters_rules`, `/chapters-rule
  active`, and rebuilt heads. Binding rules reserve display/token budget and produce a
  refused-with-numbers result rather than being capped or clipped; filters report excluded binding
  rules.
- Cross-machine approval and revocation travel through a real Git pool; pending mirror-only ledger
  and local curation facts survive a divergence rebuild.
- Design, implementation contract and site docs updated; verification rows S1–S7 are recorded in
  `docs/verify.md`.

### 0.2.89 — 2026-12-22 · P0 verification transcript and shared-ratification design docs (#784, #803)

Docs-only patch release. No runtime behavior changed and no migration was run.

- The remaining P0 verification for #784 is recorded in `docs/verify.md`: rule-ID collision listing,
  the `chapters_rules` ambiguous-active-set refusal, and the `/chapters-rule migrate-ids` dry-run,
  apply, idempotent rerun, and rollback journey in a disposable workspace store, including command
  outputs, artifact SHA-256s, and the migration journals.
- The opt-in shared project-rule ratification ledger design is recorded in
  `docs/knowledge-repo.md` (Amendment 2026-12-22, #803): append-only records bound to rule id and
  content hash, human maintainer/CODEOWNERS authority, pool/project scope, advisory/binding
  semantics, local exceptions/audited overrides, deterministic conflict and offline resolution,
  revocation, and the reserved binding budget/refused-with-numbers path. #803 remains open for
  implementation.

### 0.2.88 — 2026-12-22 · restart wakes the rule-mining queue (#801)

A forward patch for the restart gap found while testing 0.2.87. After a host restart an existing
Chapters session could keep pending chapters unmined until a compaction, a sync, or the manual
`/chapters-rule reprocess` path, because the enrichment queue was only armed by those callbacks.
The engine also used the last observed workspace in its mining sink instead of the chapter job's
own resolved workspace, which would have dropped rules from a startup drain.

- `EnrichQueue.start()` starts the queue at host start: afterPush/both drains immediately, idle
  arms the idle timer, disabled remains a no-op, and manual stays manual.
- `ChaptersCompactionEngine` starts the queue at construction and registers a `session/event`
  wake retry that records the active session; `#observeRoute` calls the same idempotent start.
- The mining sink now uses the chapter job's resolved `cwd`, falling back to the last observed
  workspace only when that cwd is absent.
- Named regression: `restart: engine construction wakes the enrichment queue and mines a pending
  session rule`. It drives the real engine and queue with a seeded pending chapter and no manual
  reprocess, compaction, archive or sync call.

### 0.2.87 — 2026-12-22 · active-session rule capture: your chapters mine first (#795)

A forward patch for the session-rule defect found on 0.2.86. A live Chapters session with
archived chapters could show no session rules while the global enrichment queue worked through
older pending chapters, because a chapter already annotated by the current model was not eligible
for rule mining without a mining receipt and the active session sat last in store order.

- The enrichment/rule-mining queue now considers the **active session's chapters first**; when no
  active session is known it falls back to newest-first session order. The batch cap and
  idempotency keys are unchanged.
- Rule mining is eligible independently of annotation freshness: a chapter with a current
  annotation but no current mining receipt is still mined. Fresh receipts still skip; changed
  chapter, model or prompt version re-mines. Plan directives are never mined.
- Mining progress keeps the queue chase alive even when the annotation half fails, so a bad
  annotation cannot starve the remaining chapters.
- The engine records the active session at compaction/checkpoint time for the queue.

Accepted on an own-session-shaped live proof: the actual four chapters of `session-57f3f89e-
efd0-4cfb-95d2-1fc9d3fab9e0`, a real hosted `qwen-token-plan/deepseek-v4.1-flash-1214` model and
an isolated copy of the live registry produced 12 active session rules, 4 mining receipts and a
rendered rules block with stated/inferred warrants, with the live store untouched. Regression
rows cover active-session priority over an older failing head, newest-first fallback,
annotated-without-receipt mining and idempotence, queue progress, and the real write-and-render
integration. Details remain in `docs/verify.md` and #795.

### 0.2.86 — 2026-12-22 · rules generation correctness, yield, and visibility (P0–P2) (#784, #785, #786)

Rules get a correctness pass, a dedicated mining call with receipts, and a readable,
human-approved promotion path.

**P0 — rule identity and capture scope (#784).** Session marker and mined-rule dedupe now
compares only against the target session's ancestor tree; project-tier body dedupe stays global,
and an unresolved or truncated ancestry walk falls back to own-session dedupe instead of
suppressing against an unseen tree. Rule numbers and ids accept arbitrary digit lengths; duplicate
ids are retained by collection and refused loudly on every single-id/read surface instead of a
last-write-wins Map overwrite. The human-only `/chapters-rule migrate-ids` operation is read-only
dry-run by default, journals apply, quarantines originals, writes unique successors, and verifies
hashes on rollback; project-scoped collisions and ambiguous curation facts are reported, never
rewritten. The annotation contract now matches Amendment 2026-10-21: inferred rules are allowed,
the quote is optional, and rules are labelled stated/inferred while activation remains
`rulesAutoActivate`'s policy.

**P1 — mining yield and quality (#785).** Rule mining is a dedicated bounded, idle-batched call
over a larger chapter slice; it uses the conversation route by default unless `rulesModel`
overrides it, and archival/fork critical paths stay zero-model-token. Annotation neither requests
nor parses rules. Per-chapter diagnostics report candidates → schema-valid → length/quote drops →
same/other-tree exact dedupe → same/other-tree near-duplicate suppression → written/capped.
Deterministic token-set Jaccard near-duplicate detection is tree-scoped like exact dedupe. Local
append-only receipts record the chapter hash, model, prompt version and funnel, so a fresh receipt
skips reprocess while changed chapter/model/prompt version re-mines. The mining prompt gains
durable/general-rule examples and an explicit `{"rules":[]}` empty answer.

**P2 — visibility and distribution (#786).** `chapters_rules` now accepts `scope`
(`all`/`project`/`session`), an exact `category`, and a per-tier `limit` override; shown/withheld
counts are computed over the filtered set and always announced, while the token budget still
refuses rather than clipping. The project category directory follows the selected scope and is
omitted under a category filter. Relevance is deterministic weighted category 4 / title 2 / body 1
with singular/plural normalization, pinned-first and category/id tie order. The human-only
`/chapters-rule promote <session-rule-id>` command creates a NEW proposed project rule with the
source body/category/title and preserved provenance, leaves the session rule untouched, is
idempotent for an identical project body, and never approves or activates the new rule; each machine
still approves separately. No model-visible tool auto-promotes.

Verified by the P0/P1/P2 named regression rows plus 15 edge coverage rows; full unit 1785 tests /
1784 pass / 0 fail / 1 todo, non-live integration 201/201, the 85/85/85 coverage gate, and
`corpus:check` after re-distilling the hosted tape legs for prompt anchor
`c4fdb3032399cb5b`. The live dev-instance journeys for P0/P1/P2 are recorded in `docs/verify.md`.
No destructive migration was run against the live `.dsh-chapters` store; its read-only dry-run
reports one colliding id (`dev2/1000`, 4,326 files, 4,325 would be renumbered) and created no
migration directory.

### 0.2.85 — 2026-12-21 · clean repository: probe residue and spikes removed; browser-session grants audited (#776, #778)

Repository hygiene and security follow-through, with **no user-visible behavior or model-facing
byte changes**. The entire `spikes/` tree was removed from tracking, including the three
`spikes/push-probe/.../.credentials.yaml` files that held browser-session HMAC signing secrets.
The tracked `test/` scratch directory, `.dsh/chapters/` fixture, one-off root patch/probe files,
the stale Playwright example spec and root config, the generated chip screenshot, and the dead
`bootstrap-dev-profile.sh --with-probe` option are gone. `.gitignore` now covers
`.credentials.yaml` and the removed local fixtures, and all non-spike references to the removed
probe records were updated.

The follow-up credential audit (`docs/security-credentials-audit.md`) found that the three
removed signing secrets are **not live** against any running host: the active `~/.dsh` has
distinct secrets, on-disk matches were only copies of the deleted probe files, and browser
cookies from 2026-10-31/11-01 are beyond the default 30-day lifetime. No provider rotation and no
history rewrite were performed. A full history rewrite is not recommended for these dead grants;
the measured cost is 749/765 later commits, 297 refs and 52 semver tags (0.2.33–0.2.84), plus
immutable npm provenance. `origin/main` still tracked the files at 0.2.84; this release removes
them from the current main tree. The stale `feature/194-push-transport` branch and worktrees still
carrying copies were also removed.

### 0.2.84 — 2026-12-21 · the bar returns on split-kernel hosts; boundary claims stop vanishing silently (#768, #766, #634)

On harness 0.3.0-rc.4 the Suggested Next Step bar stopped receiving records: the split kernel
moved `appendPluginRecord` from `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-store`,
the resolver still read only the types-only package, returned `null`, and skipped projection
registration. The resolver now tries `dsh-session-store` then `dsh-session`; the projection
registration is awaited and read through its returned handle; `agentPreset` server reads prefer
`agentPresets.presetForSession` with the old projection read as fallback. A new installed-host
seam test runs in the normal unit leg (so every matrix cell) and checks every runtime host
import, the real writer resolution, and a real `Session` record append; the host-matrix boot
probe now requires `[chapters-push] transport LIVE` on hosts that expose the API and returns
`fail-push` otherwise. Verified on a clean swapped 0.3.0-rc.4 tree: unit 1698 pass / 0 fail,
integration 198 pass / 0 fail, boot probe `promptPush: "live"`, and the full prompt-bar browser
journey (4 tests) recorded+strict-replayed green with `transport=push-live`.

The paired `turn/end` and following `turn/start` claims that vanished silently on 0.2.83 (#766)
were the #634 store section guard misclassifying a legitimate concurrent writer as re-entry: the
shared `inside` set refused any second `mutate` while the first section ran, and the prompt
runner's promise chain swallowed the rejection. Held sections now live in `AsyncLocalStorage`
keyed by domain and session; only a true nested call is refused, and independent writers queue
and re-read the row. The runner and child-archive section chains warn with the boundary
(`turn/end seq N`, `turn/start seq N`) and bounded error instead of swallowing; the old #634
singleton and put-refusal guarantees stand. Regression coverage includes a real-store
`turn/end` claim overlapping a held archive section. Also included since 0.2.83: the #743
journey test hardening (#760–#763, #765) and the #447 support-table refresh (#764).

### 0.2.83 — 2026-12-11 · pairing returns to once per round: the step cadence becomes opt-in and the same steer can never repeat (#743)

The cure for a thirteen-hour round became a drumbeat in real ones: your live SAIP session logged
THREE `[steer]` messages inside a single unfinished turn — two of them near-identical ("Run the
full test suite…", linked to issue #196, then to #403 two minutes later) — and the re-derivation
kept rewriting the bar every ~2 minutes after you disarmed autorun. Three mechanisms, all measured
from the durable log: the #723 step-boundary cadence re-steered on schedule as ruled; every
delivered steer counted as the "latest human message" in both the freshness cache and the
director's input, so the model re-issued its own advice back into the round; and the cadence never
consulted the armed switch at all. Your ruling (2026-12-11): default to once per turn. Now: each
goal round is steered exactly once, by the suggestion generated as the round opens; the repeated
cadence lives behind `promptStepPairing` (default OFF), runs only while the loop is armed, and a
suggestion identical to the round's last delivered steer is suppressed loudly instead of re-sent;
the plugin's own `[steer]`/`[auto]` messages are no longer read as human requests — not by the
cache key, not by the "Last turn" the suggesting model reads. Arming still acts on a waiting offer
at once (#723's race fix stands); the #700 absolutes are untouched. The journey now fails any
release that steers one round twice with the same directive or claims a cadence generation while
the loop is disarmed.

And the nightly host matrix finally measures the upstream kernel split instead of reddening on it
(#745). `0.2.3-alpha.4` rebuilt `@deepseek-ai/dsh-session` into a types-only package and moved the
concrete `Session` class to `dsh-session-store` — six nightlies red on `undefined.create` before the
four kernel drift guards were re-derived against the installed alpha.4 bytes (every invariant
SURVIVES: plan/mode seed admission, contiguity refusal, plain-seq nodes, the derive mapping — the
#661 vocabulary class, not a product break) and re-pinned through a dual-generation resolver:
monolithic for hosts ≤ 0.2.3-alpha.3, split for ≥ 0.2.3-alpha.4, honest SKIP when neither resolves.
Measured in isolated cells: `0.2.3-alpha.4` and `0.3.0-alpha.1` both `unit: pass 1680 / fail 0`,
rows RUN, not SKIP. Riding along: the refresh-handoff compare link (a literal `{owner}/{repo}` since
11/29) now names the real repository, and a red matrix leg echoes a bounded assertion excerpt to the
CI log — the next triage is a log read, not a registry-tarball probe.

### 0.2.82 — 2026-12-04 · long rounds stay paired: repeated fresh steers at step boundaries (#723)

Your live SAIP session exposed the pairing's blind spot with brutal precision: a round started,
its suggestion landed ready at 01:22:17.377, autorun armed one second later at 01:22:18.426 — the
steer lost the race, and the round then ran THIRTEEN HOURS in which step boundaries generated
nothing. One shot at the opening seconds was never the design you asked for. Now: while a goal
drives, every step boundary past a debounce interval (`promptPairingMinIntervalSec`, default 120,
floored to 30) re-derives a FRESH suggestion and steers it into the same running round — a
thirteen-hour round is thirteen hours of pairing — and arming the loop while an offer is waiting
acts on it through the same gate immediately, closing the one-second race. The #700 absolutes and
the boundary contract for goal-less turns are untouched; the journey now fails any release whose
three-minute round cannot show at least two steers inside it.

### 0.2.81 — 2026-12-03 · steered messages become normal timeline citizens (#718)

The pairing shipped live and worked — the maintainer's steering message was consumed at a step
boundary and the agent pivoted to the steered task within 20 seconds — but the row VANISHED from
the live timeline (and the bar kept the steered offer clickable). Both causes were ours, both
measured: every message the loop authors shared ONE id (`suggested-<sessionId>`, twelve rows under
it in the live log), and the host's live fold is id-keyed, so new messages relocated old nodes
instead of appearing; and a steer — unlike a fired offer — never triggered the supersede that
retires a row. Now: unique ids (`suggested-<session>-t<round>`, the #532 prefix untouched), and a
delivered steer retires its row through the same running state the fire path uses — never a failed
one. No new bar states, no special surfaces: steering is just a user message that stays put, which
was the entire ask. The journey now fails the release if any two authored rows share an id.

### 0.2.80 — 2026-12-02 · the pairing is ALWAYS on (#709): goal rounds get steered from their first breath

0.2.79 delivered the steering but bound it to the turn-END trigger — so the first round after
`/goal resume` ran unsupervised, which the maintainer rightly rejected: "of course we need to ALWAYS
steer... it is ok if there is delay in the steer prompt as long as it is up to date." The generation
trigger now follows the goal's driving state: **while a goal is active AND armed, the suggestion call
begins at the ROUND START** (row-claimed by turn ordinal, one generation per turn — never two across
a mid-round flip, never zero), otherwise it stays at the boundary as always. The halt rails are
untouched — a stopped goal never enters the start path, still halts the loop by itself with no press.
The bar's running label reads "a fresh suggestion arrives shortly", true under both triggers, unlike
the sentence this change retired.

### 0.2.79 — 2026-12-02 · the pairing restored as STEERING (#709)

You lived the consequence of #700's yield-only trade: with a goal armed, the director went quiet —
suggestions generated, never delivered, fixed rounds grinding alone. The maintainer's ruling replaced
both historical answers (#620's displacement, which fabricated your stop, and #700's yield, which
muted the pairing): **the goal round starts each turn, and the ready suggestion joins that same
running round as a separate `[steer]` message** — through the host's own `Agent.steer` lane
(`send(msg,'next-step')`, `agent-loop/src/agent.ts:183`). Two instructions, two lanes, one timeline;
no race, no takeover, and still — never — any plugin write to the goal's activation. `GOAL:` re-cuts
still wait for your keystroke, a revision-stale suggestion is dropped with a named line, a stopped
goal still halts the loop by itself (#697/#700 absolutes untouched). The journey now fails the release
unless the durable log shows `<goal_round>` first and `[steer]` inside the same round.

### 0.2.78 — 2026-12-02 · bar truth: the loop obeys the goal's STATE, the chip tells it, the plugin never writes activation (#697/#700)

Three releases answered the same symptom with more bookkeeping; this one removes the second
writer instead. The plugin NEVER touches the goal's activation — the #620 displacement
machinery (arm-time `GoalService.disarm`, boundary takeover, hand-back) is DELETED, superseding
#620, #684, #691 and #696 on this seam. The fire gate is now the goal's STATE at the boundary,
the measured host rule and nothing else: **active+armed → the loop YIELDS** (the goal driver
runs fixed rounds; the loop only offers; a yield line names every boundary), **goal present and
stopped → the loop HALTS by itself** (refuses loudly, disarms its own slot, mirrors the flip — no
human keystroke, ever), **no goal → the loop fires** as #113 designed. The chip follows the same
single predicate, and goal state outranks the slot's word: **goal-driven / goal stopped /
loop-driven (no goal) / loop off** — while a goal exists no loop word is renderable at all, the
exact lie from the maintainer's report ("It said loop-driven when I stopped it"). Activation now
rides the pushed record from the SAME live service read the gate consults — wire schema included
(the zod object had been silently stripping the cell; records right, pipe blind, found only by
clicking the real Pause button on the dev instance). A goal mutation mirrors into the bar at
once; the goal cell is content in the dedup predicate, so a Stop flip can never be deduped into
silence. Release-gated by a five-stage real-model journey that clicks the GoalBar's own controls
and judges the durable log — its transcript lives on #700. The failure-review entry is F16: a
fact with two writers cannot be patched by bookkeeping.

### 0.2.77 — 2026-12-01 · the chip tells the actor truth: 'loop-driven' vs 'loop off'

The maintainer's report after 0.2.76: the loop STILL advanced while the GoalBar read 'inactive' —
and the investigation found why no gate could ever fix that: the host's goal state is ONE bit
(`activation`) with TWO suitors. The human's stop button and the plugin's own #620 takeover
displacement (arming the loop disarms the goal driver so suggestions, not fixed rounds, drive the
boundaries) leave IDENTICAL durable state. Timing settled the corner: the driver checks
`drivable()` ~200 ms after `turn/end`; the suggestion resolves ~4.7 s later — a loop that does not
pre-disarm loses every boundary to the fixed rounds, which is the #620 mute ruling all over again.
The maintainer chose: **keep the displacement; make the surface we own honest.**

The goal chip now reads `loop-driven` (amber) while the autorun slot holds the boundaries and
`loop off` (gray, new `idle` tone) when the slot is disarmed — by the human's `autorun off` or by
the #691 gate after an observed goal-stop. Paused/blocked/completed keep their single words.
Hover carries the whole objective, its revision, and WHO drives. The refusal self-disarm mirrors
to the push record at the decision moment (`onRefuse` → `pushBar`), so the pill flips at the
boundary second, not at the next offer. GoalBar's ambiguous 'inactive' remains the upstream bug
(#663, unfixed, still worth filing). This is display truth, not a gate change — 0.2.75/76's actor
gate stands; no model-facing bytes moved (the corpus replayed the same tapes green).

Verification: chip matrix rows (six states, red-first), mirror-seam rows (call-once, no-echo on
ordinary fires, byte-pinned to the door's `pushBar` wiring), dock fold rows re-anchored to the
new call form; unit **1683/0**; dev-instance scripts updated to the new vocabulary (chip witness
verdict and journey pill check now assert `loop-driven`).

### 0.2.76 — 2026-12-01 · the rule the guard guards: #691's gate was re-wired THROUGH the predicate

Behavior of 0.2.75 is correct and unchanged — every #691 row (live refusal, actor transitions,
takeover survival) passes identically here. What changed is the shape the release verifier caught:
the 0.2.75 gate had INLINED the phase/activation test, leaving `goalAuthorizesAutorun` an import
with no caller — F12's exact defect, reintroduced three days after F15 was written, by the very fix
written in F15's name. The byte-pin row (#684's guard) demanded a caller that no longer matched and
failed at verification; the same class of miss is now pinned harder: the gate must call BOTH the
shared predicate and the shared phase rule (`goalPhaseAlive`), never re-type either — one predicate
per semantic decision, with the pin asserting the call, not the string.

Verification: unit 1682/0 identical behavior suite; red-first pin (the moved byte-pin failed
against 0.2.75's source before the rewiring passed); corpus untouched (no model-facing bytes);
tsc clean both planes.

### 0.2.75 — 2026-12-01 · the fire gate learns who flipped the switch: a human-stopped goal stops the loop

**#691, from the maintainer's live session.** The goal bar read 'inactive'; the loop kept
advancing anyway — thirty minutes of `[auto]` turns on a goal the human had stopped (durable
evidence: last driver round 18:32:55Z, turn/end 18:57:02Z, `[auto]` fired 18:57:08Z, manual
`autorun off` 19:26:51Z). The mechanism: the host's goal OFF-switch is *activation*, not phase —
`GoalService.disarm` acts without touching durable phase or revision, and GoalBar renders
active+disarmed as 'inactive' (upstream #663). #684's gate consulted the phase-only predicate,
so it was blind to exactly the switch the human uses.

But a naive fix would have broken the #620 ruling: **activation is one boolean shared by two
hands** — the human's play button AND the plugin's own takeover displacement (`setArmed`/
`takeoverAtBoundary` disarm the driver BY DESIGN, and the loop is meant to keep driving after
its own take). The shipped gate is an actor model per slot: the loop drives through a disarmed
signal only while it holds its own displacement claim, an ARMED sighting makes that claim stale
(whoever re-played it, not us), and the next disarmed signal without our hand in it is a human
STOP — refuse, name it (`the goal is active but DISARMED; autorun serves the goal, not the
clock`), and self-disarm the slot. #684's phase rule stays absolute: blocked/complete/unknown
outrank any actor bookkeeping. Tests-first rows: the live signal shape refuses, paused+disarmed
refuses, paused+armed and active+armed keep firing, takeover flows survive their own displacement,
and the armed→disarmed transition halts — that last row caught a real bug in the first cut of this
very fix (the stale-claim clearing). The old rows that PINNED the buggy behavior as spec (firing
on active/paused+disarmed) were flipped with a note naming why: the maintainer's symptom
contradicted the design, so the design was the bug (failure review F14's rule applied in anger).

Verification: unit 1681/0 on the exact candidate, corpus:check green un-re-distilled (no
model-facing bytes moved), CI jobs on the shipped range.

### 0.2.74 — 2026-12-01 · pull mode does not exist: the deletion the maintainer ordered, plus the rc.5 re-anchor

**The deletion (#658).** "I never want to hear pull mode mentioned again, because it doesn't
exist." 0.2.73 had made the pull floor UNREACHABLE on push-capable hosts; unreachable is not
absent, and the release carried a mechanism its own maintainer had ordered deleted — failure
review F13 records the pattern (an instruction's acceptance tested as behavior-equivalence when
it was a code-state demand, and speed outranking sequence — the oldest name in this ledger).
This release removes the plane: the dock's `refresh()`/`tick()`, the cadence and mount-discovery
pulls, the visibility kick, the bounded retry with its ceiling, the edge kicks, the staleness
confirms, the reply parser and every constant they read — client and server, including the
`promptQuietHeartbeatSec` config key. What crosses the wire now are the commands a HUMAN runs:
Run, the autorun toggle, off, and the typed `state` verb, which survives as a diagnostic with no
client code parsing its text. A host whose tab receives NEITHER the projection seat NOR the
sessions list store renders a visible error — "push transport unavailable" — because the ruling
is an error over a cover, and this time it is JSX. The definition of "gone" is executable before
the surgery was: `pull-mode-dead.test.ts` absence rows, a site-doc row pinning the transport
page to push-only language, and the dev-instance journey that reads the DURABLE LOG — zero state
runs across mount, goal, boundary, offer and reload, on real models, PASSing on the built
container (`dev/install/pull-free-journey.mts`).

**The re-anchor (#661).** The rig moves to host 0.2.2-rc.5 (the maintainer's live version) and
every drift gate paid out AS DESIGNED: eight unit rows and most tape legs went red at once, and
NOT ONE pinned product fact had inverted — emit renamed emitLifecycle, the foreground settle
moved packages into finishDisposal, ObservableSnapshot moved hosts into cordis-client-runner,
the onboarding dialog got reskinned, the zod instance forked. What broke was pins written as
PATHS and NAMES instead of invariants (ledger F14). The one that ate a campaign: rc.5
RE-RESOLVES the workspace registry when no default is named, silently moving every session —
and every workspace-relative journey byte — into `Documents/deepseek-harness/default-workspace`;
the boot now SEEDS the registry with the checkout, id and timestamps fixed for tape identity.
Session logs are located by id across the disposable home (children are bare-UUID dirs now);
subagent reports are read from the inbox-splice shape; the cold-open needles read the child's
own `session/title` events after the LLM rephrase. Each re-pin names the version and the
measurement in the row's comment. No invariant was weakened to pass a row.

**Rig fixes the campaign earned on its own merit:** `focusComposer` clicks the ELEMENT — its
geometry probe (`clicked: DIV .scrollArea`) named the real cause of the plans wall after two
wrong theories; the plans leg waits TWO durable receipts (plan/mode inactive + turn idleness)
before `/chapters-continue`; `listRecentSessionIds` sorts by log-file mtime (directory mtime
lied during a compaction storm, and the heavy session vanished from its own failure diagnostic);
the compose probe matches the JSON-escaped form the durable log actually stores; heavy's turn
band widened on MEASURED grounds (3,633 s, completed 8 s past the old cap) and its end-state
invariant accepts only the engine's own named floor decline, still gated far under the window.
`scripts/chain-replay.sh`: **12/12 legs ok, one boot each, model-free**, on this candidate.

**Open, stated:** the 0.2.73 acceptance line on #684 (blocked-goal refusal observed at a live
boundary) remains open until the maintainer's next live round — the watcher reports 0 pulls and
0 boundaries since arm; the SAIP session is idle by design.

### 0.2.73 — 2026-11-30 · the loop stops when the goal stops: the fire path finally consults it

**The fire gate (#684, failure review F12).** Your SAIP model blocked its own goal at 12:30:48 with
a durable reason — 11 of 14 acceptance boxes closed, the rest needing real R2 decisions — the loop
closing on a real judgment. The autorun loop kept firing `[auto]` turns anyway for the next hour.
The mechanism is the ledger's own blind spot, third time: the predicate `goalAuthorizesAutorun`
existed since #188, was tested, was named in the client's comments — and had ZERO callers in the
server's fire path. A predicate without a wired consumer is documentation, not a gate. Now
`maybeFire` consults it: a blocked or complete goal (or any unrecognized phase) ⇒ refuse, loudly,
and disarm the slot to match the bar — one predicate, both sides. Paused keeps firing: the human's
reversible hold. A byte-pin on the call site makes "the predicate exists but nothing asks it"
structurally impossible to ship again, and the standing rule is recorded: any PR adding a policy
predicate must name and pin its consumer in the same diff.

**The card-free fallback (#682/#683, list-store fold).** Your tab's projection seat dies whenever
the host's EventSource is interrupted at page load (upstream #664 — no reconnect). The plugin's
earlier rescue read the wrong object (the dock's snapshot is the STATUS snapshot; projection cells
live on the sessions LIST rows). The entry now hands the dock the list store, and the bar folds its
row from the row cell — the same transcript WS channel your timeline rides — so when the SSE dies,
the bar goes live-with-zero-cards instead of falling back to command polls. Executed on the release
candidate with `/plugins/events` blocked for the whole page: pill immediate, **zero state pulls**.

**What this release does NOT yet contain, stated plainly:** the pull-mode DELETION (#658) — the
floor code removed outright, degraded hosts showing an error instead of a quiet poll. It is next,
gated on the rig re-anchor (#661), whose corpus campaign is underway with honest per-leg findings
(rig plumbing drift, spec adaptation, one provider retry). The deletion is sequenced, not shelved.

### 0.2.72 — 2026-11-30 · the chip actually works: measured seat shape, and the rig gains its client plane

**Read this if you installed 0.2.71 for the chip:** the seat read shipped with a flat-shape
assumption (`goalSeat.phase`), but the host nests the snapshot — `{ goal: { phase, revision,
objective }, roundsStarted, … }` (measured in the host's own types; the flat shape is the
service's GoalView, a different object). The read got an empty string, `chipFor` correctly
rendered nothing for an unknown phase, and the pill stayed invisible on live hosts. 0.2.72
unwraps the measured shape, with a parse gate: an unparseable seat is UNKNOWN and falls back to
the folded field — never a blank pill, never an invented state.

**And the dev rig was found to have no UI plane at all — ever.** The container build's
`npm run build 2>/dev/null || npx tsc` silently produced a SERVER-only package (no
`lib/client.js`): tsdown's native deps were skipped by `--ignore-scripts`, the client bundler's
config was never copied in, and the verify step checked only the server entry. Every dev-instance
journey ran real server-side evidence (doors, records, takeover, `[auto]`, hand-back) while the
bar, the seat, and the chip could not exist on that box. The Dockerfile now builds both planes,
verifies both, and fails loudly; the chip DOM witness (console lines + DOM counts + immediacy +
layout, in `dev/install/`) is the standing gate that refutes "the UI plane exists" in one run.
Ledger: **F11**. Release-image witness on the fixed rig: dock mounted, `IMMEDIATE ON /goal:
true`, pill `advancing` (amber, 68×20 px in a 680×36 row, no overflow), hover carrying the whole
objective and revision.

**Leg honesty:** `prompt-bar.spec :80` waited 30 s on the wall-clock for the very offer the same
leg polls quiescently for 200 s elsewhere — the three "migrating" CI deaths on dock branches were
that clock, not weather. Converted; the next sweep proved it.

### 0.2.71 — 2026-11-30 · the chip goes immediate: it reads the host's own goal seat

**#665b (PR #670).** The release-image DOM witness taught the chip two facts the design had
missed. First, immediacy: both of 0.2.70's chip sources (push record, state machine line) update
only when the PROMPT ROW changes — a freshly typed `/goal` changes nothing in the row, so the pill
waited for the first boundary to appear. Second, meaning: the durable fold `readActiveGoal`
correctly returns null for a COMPLETED goal (a finished objective must not steer suggestions — the
witness model completed its one-turn task at seq 33 and the fold was right to hide), but the chip
needs the goal's STATUS, and only the host's own `useProjection('goal')` seat carries both — it is
the value GoalBar renders, updated the instant a goal mutates, complete included. The chip now
reads that seat FIRST; the folded field stays the fallback for hosts publishing no goal seat;
absent-vs-null keeps the honesty line (no seat = fall back, seat null = authoritatively no goal).
The pill now appears the moment you type `/goal`, and a completed goal can show its green
`completed` instead of silence.

CI note, recorded honestly: #670's tape sweep failed twice (prompt leg, then prompt+enrich) and
passed the third time; the branch ran 4/4 locally meanwhile, and the enrich leg — which contains
no dock code at all — failing in the same sweep is the contention signature, not a regression.
Three runs, two migrating legs, one green: weather.

### 0.2.70 — 2026-11-30 · the goal chip: the leash you can see

**#665 (PR #666), built to the maintainer's display spec.** While a goal is active, the prompt bar
carries a one-word pill in the host's own state tokens: **advancing** (amber) while the loop drives,
**paused** / **blocked** (red), **completed** (green). No objective text in the pill — space-safe by
design — and hovering it reveals the WHOLE objective with its revision: the pill is layout, the
title is the fact. No goal, no pill; an unrecognized phase renders nothing rather than a lie.

Why it exists: the takeover disarms the goal driver at every boundary (that is the mechanism), and
the host GoalBar renders a disarmed driver as "inactive" — so the mission looked abandoned exactly
while it was being pursued. The chip answers the drift worry in the only honest way: the same
`readActiveGoal` fold that injects the MUST-advance directive into every generation now also feeds
the pill — one source for the objective, the directive, and the display. The fact rides the two
channels the bar already listens to (push record + a machine `session-goal:` line in the state
reply), so the chip costs ZERO extra commands, and a missing line means NO CHANGE — old servers
never blank it. Terminal phases reuse the existing autorun-disarm rule: one predicate, no second
truth. The live goal leg asserts the pill end-to-end; upstream #663 asks the host to fix the label
itself.

### 0.2.69 — 2026-11-30 · the fold actually re-runs: the live tab's state cards end here

**The fold fix (#656, PR #657).** 0.2.68 shipped the object-layer fold, and your live tab kept
pulling anyway — the effect keyed on `[sessionSnapshot]`, but the host MUTATES that object in place
instead of handing a new reference. Your sequence exposed it: server restart → page load (the
projection cell is empty until the first row change in the new process) → the effect ran once, found
nothing, and its dependency never changed again → the 00:49 arm filled the cell and the fold simply
never noticed. The dev rig mounts sessions whose cell is already filled, so its single effect run
saw a value — the rig tested the mount ordering, not yours. The effect now has no deps: every render
re-reads the cell and dispatches only when the CONTENT (status|turnSeq|autorun) changes, deduped
through refs, with a once-per-mount console witness naming the channel. Self-healing by
construction: even the floor's own first pull reply re-renders the dock, and from that moment the
fold owns the bar and every scheduled confirm retires. The old `[sessionSnapshot]` dep is now a
NEGATIVE test assertion — its return would re-open this exact bug.

**CI honesty (#648, PR #655):** the post-publish verify window widened from 6 to ~26 minutes
(the registry tarball CDN lagged ~15 minutes during 0.2.67 and false-failed a good release), and
exhaustion now reports "PUBLISH SUCCEEDED, CDN lagging, re-run the job" instead of a fake
release-failure verdict.

**The no-polling rule (#658), stated straight:** the periodic/confirm machinery is now unreachable
on push-capable hosts — which is yours — and this is where the cards stop for you. Deleting the
floor CODE outright (so it can never regress on any host) has one honest prerequisite: the
acceptance rig pins host 0.2.0-rc.2, which has NO push transport at all, and its twelve legs
hydrate the bar exclusively through that floor. The sequence is: rig re-anchor to your host version
(0.2.2-rc.5, re-distilling the tape corpus), then the deletion with a source-scan guard that fails
any re-introduction. The rig testing a transport class production does not use is the same F10
disease this week has kept cutting open — the re-anchor cures both.

### 0.2.68 — 2026-11-30 · the timeline keeps only the commands you typed: the bar reads its row from the object layer

**The pull floor ends (#649, PRs #650/#651).** Your live console named it: `The connection to
http://127.0.0.1:3080/plugins/events was interrupted while the page was loading` — the harness's
plugin SSE (`dsh-client-hmr`, opened without an `onerror` handler or reconnect path) died during
page load and stayed dead, so the bar's projection seat never received anything and the dock fell
back to its honest-but-verbose floor: ~1 `chapters-prompt state` pull per minute, two command
cards each — 104 pulls through one long SAIP round while the SERVER's push transport wrote every
record correctly. The dev container never reproduced it because its browser survived the load.
The cure rides a channel that does not die: the host retains current projection values on the
session object layer (the same place #372 reads `agentPreset` and the transcript lives), and the
dock now folds `projectionValues.chaptersPrompt` from the session snapshot it already subscribes
to — the SAME reducer as the seat, so the two channels cannot disagree. Executed acceptance with
`/plugins/events` blocked for the whole page (the failure reproduced on demand): **2
chapters-prompt runs — both typed by the journey — zero state pulls, takeover and `[auto]` turns
intact.** Where a host retains nothing, the value is UNKNOWN and the floor stands, honestly.

**The state readout stopped lying by omission (#649 rider).** `goal: none` beside an active goal
read as "no goal exists" — it actually described the pending OFFER's revision binding. The line
now names both facts: `goal: no pending offer (session goal: active rev 22 armed)`.

**Known, upstream:** the harness should reconnect its plugin event stream after an interrupted
load; the plugin no longer depends on that channel's health, but every plugin's push surface
still does. Report-only for the maintainer's discretion.

### 0.2.67 — 2026-11-30 · the push transport works where the harness is installed the normal way

**The anchor bug (#643, every `npm install -g` host).** The push seam resolved
`@deepseek-ai/dsh-session` with `createRequire(process.argv[1])` — the RAW argv path. For a PATH
shim (`/usr/local/bin/dsh`) node's upward walk starts OUTSIDE the package tree and never reaches
`/usr/local/lib/node_modules`, so the module — present all along in the host's own nested closure —
"could not be found", the transport marked itself unavailable for the process, and the bar silently
degraded to the pull floor: `chapters-prompt state` command runs (two durable history nodes each)
where the promise says records ride the push channel and commands happen only when YOU run one.
Flat installs (a `~/node_modules/.bin/dsh` shape) coincidentally resolve, which is why the
maintainer's host pushed while our own dev rig ran pull-mode-only for the entire life of the
feature. The default anchor is now REALPATHED before resolving (injected test seam anchors stay
verbatim); the failure path is seam-tested, and the contract names the mechanism.

**The dev rig now runs the production transport class (#644).** The container's host version is
pinned in lockstep with the maintainer's live host (the `latest` ARG had silently frozen it two
releases back), and the boot log gained a witness line that is a gate, not trivia:
`prompt push transport LIVE`. Push-mode J1 on the fixed container: **2 chapters-prompt runs, both
user-typed; zero `state` pulls; `[auto]` turns drove the goal rounds.** The wrong first cure —
installing the bundle packages as global siblings, which duplicated every preset plugin and made
0.2.2-rc.5 refuse session create — is reverted and recorded (failure review **F10**: an
install-shape fix gets booted and journey-run before it is called a fix; claims about an
environment come from that environment's witnesses).

**Known and open:** the live host's mid-round `state` pulls predate this release's mechanism (the
live anchor already resolved) and are being chased on #643 — leading hypothesis: subagent-job edges
scheduling the +20 s staleness-confirm without a row-change push to cancel it; the full-elimination
path is folding the durable push records from the session snapshot the dock already subscribes to.

### 0.2.66 — 2026-11-29 · the takeover at the boundary second, a store that cannot be clobbered, and the rig bugs #617 really was

**Boundary-time takeover (#626, closes F4 of the failure review).**
0.2.65's takeover decided when the offer landed — ~4.7 s after `turn/end`, while the goal driver
queues its fixed round ~200 ms after the boundary. Decision after race: it lost every boundary it
was tried on (measured live, 06:25:07). The displacement now runs SYNCHRONOUSLY in the `turn/end`
listener, before generation starts: armed loop + driver-owned boundary ⇒ `GoalService.disarm` at
the boundary second, spoken in the log (`TAKING the boundary from the goal driver at turn end`),
and the host's own gates stand the driver down. The offer lands into the idle edge it pre-claimed.
**Proven on the dev instance with real models** — the release image's J1 transcript shows the whole
chain: takeover → goal-edit hold → `HANDING the boundary back` → fixed rounds resume → next clean
boundary fires `[auto]` turns. That run also earned two fixes: the loop's announcements were
writing to a logger channel the host does not surface (a working feature looked broken — F7), and a
`GOAL:`-edit hold after a takeover could leave the objective with no driver at all (F8) — holds
that follow a real take now re-arm the driver through its own `resume` door, loudly and once.

**Write-boundary ownership (#624, PR #625).** A suggestion's terminal write (ready/dropped) may
only land while its own claim still owns the row: a human send mid-generation supersedes, and the
late write now drops (`offer dropped … the running line stands`) instead of resurrecting a stale
offer onto a mid-turn bar.

**Store unity (#634, PR #635).** `makeDomainStore` returns ONE instance per domain and the
per-session section locks are keyed on the domain object process-wide — before this, every wrapper
carried its own "exclusive" map and two stale readers could both commit `rev 0→1`, silently
erasing the first (measured live: a door commit erased a boundary claim — the #59 incident class,
still reachable). `put` on an EXISTING row without the rev you read is now refused with the
numbers; `tools.putState` forwards its rev; witness updates compose through `mutate`. The
contract already stated the rule; the store now enforces it.

**#617 closed — it was never weather.** Three deterministic rig bugs, each with a regression row:
the host-lock tree silently skipped lifecycle scripts on npm>=11 (spawn helper missing → every
agent turn dies instantly with an empty upstream journal; `.npmrc` allow-list fixes clones and CI
alike); the rig's chapters patch row identified the plugin by `id` only, leaving `artifactStoreRoot`
replacement to the host's merge-order coin (archives landed workspace-relative while the spec polled
the port-home — the "archive vanished" flake); and a view-focus assertion compared a bare uuid with
a `session-` prefixed one — a cure that shipped its own flake (F9). With all three fixed the
twelve-leg tape chain swept fully green on CI for the first time (PR #635 head 317e432, repeated on
#638/#639/#625/#636).

**Also:** the dev instance (`dev/install`, #629/#630) runs the real harness with real credentials
and is the MANDATORY verification path in AGENTS.md (#631) — nothing user-visible ships without its
journey executed there; the failure review gained F7–F9 with their cures.

**What remains open, stated plainly:** #615 (heartbeat cards), the enrichment re-anchor cadence,
and live-provider acceptance of 0.2.66 on the maintainer's own loop — the next SAIP boundary must
arrive as `[auto]` with the takeover logged at the boundary second.

### 0.2.65 — 2026-11-29 · autorun drives the goal; the bar stops lying mid-round

**Takeover (#620).** The maintainer's ruling, after a measured night: an armed autorun loop beside an active goal had fired ZERO turns — the #545-era rule yielded every boundary to the goal driver's fixed re-injection, so the feature built to replace the goal's autorun was mute by construction. New precedence: **while autorun is armed, every idle boundary belongs to the suggestion loop.** The goal's fixed round is displaced at each takeover (`GoalService.disarm` — objective and revision durable and untouched); re-pressing the goal's play re-arms a continuation the loop displaces again. The goal's own fixed rounds return only when autorun is disarmed. Race safety is the host's own construction, read from the pinned source: `competingQueued` (the driver stands down once any next-turn message is queued) and `drivable()` reading the activation the seam clears. Never-queue holds absolutely: boundaries are taken only at idle.

**Supersede (#620).** The bar showed a clickable stale offer for hours because a goal-started turn never touched the row. Now `turn/start` flips a `ready` row to the wire `running` state — offer text cleared, the flip logged and pushed, the bar rendering "Agent is running — a fresh suggestion lands when the turn ends" for turns started by ANYONE, and Run answering honestly that there is no offer on screen. The stale-fire class the 15:02 incident opened with dies structurally.

**A shipped landmine, defused:** the durable row's zod schema (`store.ts`) never gained `idle` in 0.2.63 while the loop was already writing it — parse-on-load would have thrown on the first quiet-refusal row. Six-status round-trip now pinned.

**What remains open, stated plainly:** #617 (time-windowed enrich tape-leg flake), #615 (pull-mode heartbeat cards), the SAIP rule curation untouched since Oct 26, and the upstream scroll-anchor report, drafted, not filed. Live acceptance is the maintainer's next goal round: it must arrive as an `[auto]` suggestion turn.

### 0.2.64 — 2026-11-28 · one firing authority — the bar stops knocking

**The symptom (#613).** The maintainer's timeline filled with regular refusal cards: 'not firing — a turn is running. The loop never queues...'. Not human presses: every refusal trailed the bar's own `state` pull in the SAME second, at step edges. Mechanism: the client dock kept a second auto-fire path beside the server loop, and the reducer's #221 rule ('a polled answer ends the local running claim') cleared `running` on every poll while the host-derived flag — idempotent — never re-dispatched. Ready+armed+running:false at a mid-round poll ⇒ the bar submitted ⇒ the fence refused ⇒ a card. Repeat at pull cadence.

**Why retiring the client half is the only honest fix.** The fence caught every attempt — nothing queued, nothing stale fired — but the path itself was a hazard: at a REAL idle edge it would have submitted the stale on-screen offer against the goal driver's reserved round, bypassing every fence #609 installed, because the client path never consulted goal precedence, budget, or intent. The server loop (`onReady` -> `maybeFire`) holds the whole gate and rides the same boundary event that generates the offer. The bar now displays, arms, disarms, and runs only what the human clicks.

**Counter-hypothesis tested and refuted** (maintainer: 'maybe the AI model is calling it'): there is no chapters-prompt tool seat for the model — the calls carried the dock's command-stream ids and landed 1-10s after step transitions, never as tool/call events.

**What remains open, stated plainly:** #617 — the enrich tape leg failed twice inside a 21:50-22:40 UTC window on BOTH candidate and identical base code, passing outside it on both CI and (failingly) the local rig inside it; wall-clock-sensitive drain/lease/breaker math suspected; stack capture queued. #615 — pull-mode heartbeat `state` pulls render cards when the push projection is dead; the refusal cards are gone, the heartbeat cards are the next noise layer. Rule curation (`project=0` on SAIP since Oct 26 — two proposed rules await a maintainer keystroke) is recorded in the state file.

### 0.2.63 — 2026-11-28 · the loop never queues; the bar never hides itself

**Never queue (#609, the maintainer's 15:02 incident, event-mapped in the issue).** Arming the prompt loop fired the on-screen offer — 15 minutes stale — straight into the running goal turn. The host did what a host must do with a mid-turn injection: it **queued** it (the mystery queue card), consumed it, and the row retired as delivered — the bar vanished. Three honest components, one system defect: the loop fired before the turn completed. The fix makes the rule structural: `maybeFire` and the bar's Run both fence on the same live fact the host's own goal-round-driver uses (`agent.status`) — busy means hold, the offer stays on the bar, and the hold is *said* in the log. Fires happen at idle boundaries or not at all.

**Always visible (#609, the maintainer's rule: model set ⇒ bar visible).** The bar hid because *server writes* said `off` where the truth was `idle`. Now every implicit retirement — quiet refusal, delivered retirement, run consumption, boot reclaim of a zombie claim, turn-back-on, and the dock's own reload cache — persists `idle`: enabled and listening. Only the explicit `off` / `off-session` verbs hide it. #113's distinction became a contract.

**Docs:** the nightly refresh sweep (#608/#607) — host table and committed verdicts regenerated from the 2026-11-28 sweep.

**What remains open, stated plainly:** the upstream scroll-anchor report (#545 family) is drafted, not yet filed — filing is the maintainer's call; live confirmation of both #609 rules against the installed 0.2.63 is the maintainer's re-arm run; #605 (rig predicate) and #587 (release workflow) stay open.

### 0.2.62 — 2026-11-28 · a retraction and a repair, both learned from source

**The retraction (#599).** The command reply bar added in 0.2.60 is removed in full — trace-audited to zero across source and built artifacts, docs restated to the durable-log truth. It was designed from minified bundles and a misread constant (`SURFACE_EVENT_TYPES` is a model-context concept, not a UI filter), and it routed around the host's one uniform command-timeline mechanism instead of repairing the path that stopped rendering. The maintainer's words — *"there should be absolutely no trace left that it ever existed"* — are the standard this project now holds itself to, and AGENTS.md #597 makes it binding: read `examples/dsh` for the mechanism a change touches, take notes, THEN write code.

**The repair (#601).** The same source-first discipline found a real defect behind the maintainer's popup: `/compact` threw `Receiver must be an instance of class ChaptersCompactionEngine` — measured stack: the host's command-compact calls the compaction service through a cordis interface PROXY, ES private `#brands` check the actual instance and throw on a proxy receiver, our engine has 46 of them, and the host's own engine survives only because it uses zero. The fix is `src/proxy-safe.ts`: late-dispatch wrappers installed at construction — brands resolve on the real instance, prototype test doubles stay alive (a captured bind silently killed 22 engine tests in the first cut — now a pinned row), most-derived overrides win (a base re-install shadowed `compactIfNeeded` and resurrected the #140 headroom bug — now a pinned row), and the walk stops at the real `Service.prototype`. End-to-end proof on isolated trees of BOTH host versions: `/compact` went `kind=error → kind=success` in the session log, deterministically.

**What remains open, stated plainly:** #545 — chapters command rows invisible in a restarted+resumed timeline — is NOT closed by this release; the popup was the compact path, not the enrich-report path. The investigation continues from the host's conversation-assembly source, with the bar gone from the picture and the probes no longer polluted.

### 0.2.61 — 2026-11-27 · the reply row stops eating itself

The maintainer's live report was worth two bug reports and one lesson: *"For a second status showed but was way outside the timeline view … then I refreshed and it disappeared again."* Both halves were ours, and both were invisible to the rig:

**Self-suppression.** The row's suppression probe runs after React mounts the row — so the document already contains the row's own excerpt, and the first cut read its own echo as "the host rendered the card" and stood aside from itself. Every row, every host, flash then vanish. The rig's reload leg could not see this because its host renders REAL cards, making `suppressed=true` correct by accident. Only a card-less host — the maintainer's exact version — could grade it, and it graded honestly. The probe now subtracts the row's own text before searching: only what lies OUTSIDE the row can be the host's card. A regression row pins the live shape in both directions.

**Layout.** The row rendered as a bare inline-styled div inside a dock container that expects the prompt bar's measured geometry — hence "way outside the timeline view." The row now ships its own stylesheet, geometry copied from prompt-dock's measured rules (composer clearance, dock inset, radius/elevation tokens, backdrop menu paint, themed dismiss), self-contained so it renders as a proper card even when the bar never mounts.

The lesson, recorded where it can be found: a probe that reads the document must exclude its own output, and a feature whose grader is one specific host version must say so on the ticket until that version confirms it. 0.2.61's acceptance line is exactly that confirmation: the row appears WITH the last recorded reply at page load — before typing anything — and STAYS.

### 0.2.60 — 2026-11-27 · the reply you ran is on the screen — the invisible-command-card era ends plugin-side

**The command reply row.** Type `/chapters-enrich report` in any session — including one restarted and resumed, where the host's timeline refuses to re-render command events (the #545 cause, closed on the host's own `SURFACE_EVENT_TYPES` constant) — and the reply now appears in a compact row above the composer: the command line, the outcome color, an excerpt, click for the full text, × to dismiss, newest command replaces it. An in-flight command renders as running: the direct answer to "did it hang?", which is what the silence actually meant.

The design was MEASURED into shape by the reload leg, and the detours are on the record (#590's PR): the first cut read the host's session journal via `follow` — the wire delivered 27 records and zero command events, because the surface filter sits at the wire boundary, not only the projector. So the server records every reply to one settings row at answer time (excluding its own read command and the bar's state pulls — stated, not implicit), and the client pulls it through the exec channel the bar already owns, at human-driven moments only: mount, visibility return, composer submit with a bounded retry. Zero ambient pulls, zero model calls — #229's litter ban intact, and the pull is slash-shaped because the host silently treats a slashless exec as prose (measured).

Suppression proved itself in the rig: the pinned host DOES render command cards on rebuilt timelines, and the row correctly stepped aside. The live host filters them, and there the row is the only channel. So the acceptance grades the contract — after restart+resume, the reply is visible as card OR row, with a breadcrumb naming which — because grading my assumption about the channel would have pinned the rig's accident.

**The regression gates (#588/#589, maintainer directive: "strong regression tests for this problem going forward"):** a falsifiable both-way drift guard on the pinned host's fold constant — it fails when the host ADDS command events (fix landed: re-validate resume UX, retire the suppression) and when it REMOVES a message member; a durable round-trip stage in the reload journey; the FAQ entry that retires with the host fix. The meta-gates earned their keep on their own author twice during development (#455 skip roster, the e2e typecheck ratchet).

Suite 1846/0/1+; reload leg green on tape replay in CI's own chain; promptAnchor expectation unchanged — the new strings are dock/human-plane by construction.

### 0.2.59 — 2026-11-27 · when the provider speaks, the bar repeats it; when it stumbles, the loop rides out

The loop's failure is the most honest kind: everything worked, and one line said something false. SAIP resumed, hit its first real turn boundary at 08:07:42, and 262 milliseconds later the plane row declared "the model returned no text" — then the armed loop went silent forever. The maintainer asked the only question that mattered: *is the model down, or is that us?* The answer was both half-truths: probably a transient provider refusal (the session had streamed fine for fifty minutes and an empty answer does not arrive in a quarter second) — and entirely us that this was unknowable, from the record, forever.

**The fold was destroying evidence at collection.** The prompt door probed host `finish` chunks for error reasons — the #61 discipline — but sliced every chunk to 120 characters *before* parsing it. A provider refusal message is essentially always longer, so the JSON came unparseable, the probe skipped it ("truncated probe slice, not an error signal"), the fold returned empty text, and validation blamed the model. Meanwhile the enrichment and conflicts seams had no probe at all. Three folds, three failure behaviors — `src/llm-fold.ts` now holds the ONE fold all auxiliary calls share: full-length finish capture, the host's own words thrown into the plane row (`host llm.stream failed: 429 …`), and the sentence "the call completed with no text blocks" reserved for completions genuinely devoid of text.

**An armed loop no longer stalls on one stumble.** A failed offer with autorun armed re-decides on the drains' own ladder — 60s, 3m, 9m — each retry re-claiming against the live row (a newer boundary retires the chain; success clears it; disarming stops it). Exhaustion prints exactly one `OFFER STALLED` warning: the human learns what stopped and why, instead of discovering it by staring at a quiet bar. Unarmed stays single-attempt — background model calls nobody armed for are as wrong as a silent stall.

Eight new rows, including the exact live shape (a >120-char refusal surfacing intact through the published fold) and the executed ladder (4 calls total, then silence-after-stall, never silence-instead-of-stall). The release verifier for this version RUNS both proofs against the npm artifact, and was rehearsed against 0.2.58 to prove it fails there. The release's meaning, in one sentence: the next time this happens, the bar will say whose fault it was in the provider's own words, and the loop will have already tried again twice.

### 0.2.58 — 2026-11-27 · the week closes where it opened: the product's reports match the product

Three reporting truths, all surfaced by the maintainer reading a status line carefully:

**No more ghost gates.** The enrichment report advertised `verbatim-quote gated` — an authority rule the 2026-10-21 amendment explicitly removed ("the quote check CLASSIFIES, it does not authorize"). A status line selling a safety property the code withdrew is dangerous precisely because it is reassuring: an operator who believes the gate exists stops reviewing `inferred` warrants, the one class that needs eyes. The line now reads `warrants labelled stated/inferred; auto-activate on|review-first` — every word true, and the posture itself finally visible.

**No more phantom skips.** The heartbeat's recurring `enrichment skipped …: no reason given by the ladder` lines were never skips — the heal patch (#571) had inserted a log between `if (r.ok) done++` and its `else`, silently re-pairing the else onto the new condition, so every SUCCESS logged a bogus skip alongside its real receipt. The registry marks proved those chapters enriched correctly the whole time: the drain was healthier than its own log claimed. Fixed by re-pairing, and — the point of doing it with a gate — a new invariant test pins BOTH directions: successes may never log as skips, genuine unlabeled refusals still print the honest fallback. The missing gate this week kept exposing was "a pairing test for anything inserted near a branch"; now it exists where it belongs.

**The mining route as a printed fact.** `/chapters-enrich report` now says `mining qwen-token-plan/qwen3.8-max (dedicated)` or `mining rides annotation route` — the resolved route, from the same shared resolver the ladder uses, so the printed route and the used route cannot drift. And the instrument that makes the claim testable: **`/chapters-rule reprocess [n]`** — a human-only repair pump that re-runs RULE mining across every existing transcript chapter through the current route, annotations provably untouched (a row compares file bytes before/after), plan documents excluded, dedupe honored, sharing the drain lease, single-flight, and the backoff discipline. Works in unlinked workspaces on purpose: the repair verb for the exact case "the model setting changed and I want the corpus re-observed under the new one" — proof instead of trust.

Context, stated plainly because it is the record: all three findings came from the maintainer reading what the tool printed and refusing to accept it. Two of them were bugs I introduced this week and instrument-adjacent misreports I made myself (stale rig homes, a broken registry probe, the dangling else); each is on its issue with its root cause, and each shipped with the gate that would have caught it at authoring time. Suite 1807/0/1+, all three 5/5 CI on first pass.

### 0.2.57 — 2026-11-27 · a stuck drain, solved three ways: heal the stale receipts, lease the registry, back off the transient

The maintainer's enrichment run simply stopped processing. The measurement trail was longer than the bug hunt expected: 1,522 pending, but 354 of them were records whose FILES already carry the model's full annotation — writes that landed while the registry receipt never did. The cause was mine: two enrichment queues (the host-plane manual surface and the realm-plane boundary chase) both draining ONE per-home registry, with #565's single-flight enforced per-queue, not per-registry. The body-hash guard then did its job *correctly* — refusing to re-write files whose bytes moved past the stale declared hash — turning 354 stale receipts into a permanent queue-head blockage starving ~1,168 genuinely pending chapters behind them. And when the API began rate-limiting, the pump treated every failure as terminal.

**Heal (file is truth, receipt follows):** when a file's frontmatter already carries this model key's generated mark AND its declared body anchor still matches the parsed body (current or legacy form — the same two the sanctioned write accepts), the chapter is already enriched: the ladder resyncs the registry record — title, summary, topics, mark, whole-file hash — from the file, without a model call, and counts it done. When the anchor does NOT match, that is corruption, not staleness: no heal, no write, the loud refusal stands exactly as before. The two cases are separated by a check the product can already compute; the queue walks past the 354 and reaches everyone else.

**Lease (one pump per shared registry):** whoever starts a drain writes `{plane, at, token}` to the settings spine. The other queue defers its beats while the lease is fresh — boundary chases log `deferred: host holds the drain lease` instead of double-pumping — a crashed holder's lease goes stale after 20 minutes and is taken over LOUDLY, and release happens on both natural end and dispose. The manual surface refuses a concurrent drain with the holder named in the reply. The race that manufactured the 354 cannot recur.

**Backoff (maintainer: "maybe we have backoff retries so it doesn't just quit"):** a pass with zero processed but error-skipped items is TRANSIENT — the pump waits 60s, 3m, 9m (the same injected-timer shape the tests fire by hand) and re-enters; any success resets the streak; three exhausted retries end the drain with an explicit `TRANSIENT FAILURES PERSISTED — retry later` heartbeat instead of a silent stop. The stagnation circuit-breaker was refined to match: stagnation is a head that SURVIVED A SUCCESSFUL pass; retrying a head after a failed pass is precisely what backoff exists for.

Rows: lease contention between two queues on one settings map; transient-then-recovery draining the backlog whole; retries-exhausted ending loudly; the heal with no model call (record re-anchored, pending drops); corruption-not-healed (record untouched). Suite 1818/0/1 (1824), tsc clean, 5/5 CI on the first pass. The live acceptance is the maintainer's own command: `run` should name the 354 as resynced receipts and start eating the real backlog — with rate limits now visible as named retries.

### 0.2.56 — 2026-11-26 · enrichment run means run: the full-sweep rule becomes the command's contract

The maintainer read this morning's `processed 5 chapter(s); 2349 pending` and asked the obvious question — *are we only doing five at a time?* By #529's original design, yes: the manual surface was deliberately one capped batch, because a synchronous command cannot hold a browser session for an hour. The decision issued in response overrides the design where the design was wrong, and keeps what was right about it: `/chapters-enrich run` now **drains all pending** — chained passes of `enrichmentBatchCap` (the per-pass memory discipline stays; the stopping-after-one-pass behavior is gone), running in the background so the command returns the moment it starts. `run <n>` drains **exactly n** — the limit is threaded into the pass itself, so `run 7` is 5+2, never 5+5. Junk arguments refuse with the usage; the hint says `run [n]` while typing.

Safety grew the same shape the boundary chase earned, plus one new rule: a failing pass ends the pump (never hammer a broken model), a short or empty pass ends it naturally, `dispose` ends it, and a **second run while draining starts nothing** — single-flight, because two operators must never double-pump one local gateway. The new circuit-breaker came from an honest accident: a test fake whose pending list never depleted would have spun the pump forever against a model that "succeeds" but never converges; in production that shape is real (an annotation whose re-qualification key never settles), so a successful pass that leaves the SAME chapter at the head now stops the drain loudly instead of burning the machine.

Progress is observable, not inferred: `report` prints `FULL DRAIN RUNNING` and the live pending count, and the registry's `enrichment.state` heartbeat carries each pass. This release also closes the resume precondition — the SAIP experiment restarts on a fully enriched corpus, because search quality was worth the wait and this issue is why the backlog now has a finite end.

### 0.2.55 — 2026-11-26 · the last locator: unlinked workspaces heal through their own session headers

The 0.2.54 run proved the chain of this release week's fixes was not yet closed — with a *truthful* message. The maintainer ran `/chapters-enrich run` and got `processed 0 chapter(s); 2354 pending`, and the new refusal said exactly where it had looked: `absent under the row, process, and project roots`. That sentence was the finding: the registry's projects table names only LINKED pools, and dsh-chapters — knowledge-local, never pool-linked, the documented default posture — had never been offered as a root. Every legacy row at the queue head lived there. #557's discovery source had quietly presupposed the very linkage the product treats as optional.

The fix is the locator the product already trusts: each row's own durable **session header** carries its workspace cwd — the same authoritative record the restore and repair doors read. It joins the resolution order last, consulted only when the cheap roots miss (bounded; no extra reads on the happy path), and the stamp stays present-is-proof: the row heals from a resolved read, never a guess. The refusal now names all four sources tried, and a failed search still stamps nothing.

Why this matters beyond the queue: unlinked projects are the majority of real usage — every trial, every solo workspace, every machine before anyone types `/chapters-link`. A recovery path that only works on linked projects was a demo path. This is also the release where the week's reporting discipline visibly paid for itself: a truthful skip line turned a mystery (`is it stuck?`) into a diagnosis (`which roots did you try?`) into a shipped fix in one sitting.

Rows: the live unlinked shape (projects table empty, files under the header's workspace → the row heals AND stamps), the four-source refusal text, the #557 rows intact through the change. Suite 1807/0/1, tsc clean; the candidate's acceptance legs replayed green on the first pass.

### 0.2.54 — 2026-11-26 · the field caught what the fixtures could not: legacy registry rows now heal from the resolved read

The 0.2.53 fix (#550) taught the enrichment ladder to ask each row which workspace owns it. The live machine then answered: **none of the 67 registry rows carry that field.** Two writer paths had been skipping the stamp all along — the boot witness and one repair-run call — and pre-#348 rows were never backfilled; the maintainer's own `/chapters-enrich report` (still showing the phantom skip, `pending: 2354`) is what forced the registry read behind it. A reader-side fix over data nobody writes is a fix that never fires. My own unit rows had hand-written the field into fixtures and passed — the pattern: a fixture that fabricates a field must be paired with a row proving the PRODUCTION writer stamps it.

**Writers stamp, fully:** repair-run passes its workspace; the boot witness — a status-probe row that names a file which is deliberately never written — is now excluded from enrichment entirely (one predicate, listing AND counting; it had been generating a permanent phantom skip and inflating the pending backlog on every machine that ever booted).

**Legacy rows heal on first true contact:** the ladder resolves row → process → the registry's OWN project roots (bounded, sorted), and WHERE THE FILE EXISTS that root is the row's owner — stamped from the resolved read, so present-is-proof, never a guess. Every #348 consumer (repair, restore, removal, blob GC) inherits the attribution afterwards. A failed search stamps nothing and names the full search it performed.

Also on the ledger, same event: #545's classification was corrected honestly — the card-invisibility probe that "exonerated the plugin" had never reached a command-executing page state (its own `bodyChars: 541` said so); the retraction is on the issue, and the cards returned with this era's boots. A conclusion whose evidence cannot support it is not a finding, it is a liability.

Rows: the live 978f1856 shape end-to-end (unstamped row, process armed to the wrong workspace, file under a project root → enriched AND the row comes back stamped), nowhere-found refusal (no stamp), witness exclusion from processed AND pending, and the three #550 rows intact through the restructure. Suite 1805/0/1 (1811). Context: this is the second release the no-known-errors gate paid for — the first found the starvation, this one found that the starvation fix needed the registry to actually carry the map.

### 0.2.53 — 2026-11-26 · three reporting truths and a dead sweep honest — the release the maintainer's "no known errors" gate forced

After 0.2.52 shipped, the SAIP resume was gated: *"I don't want to run it again with known errors in the process, even if they are benign."* The gate found one error that was not benign, two that were reporting lies, and one alarm that was really two dead host builds. All four are closed here; the fifth item (#545's invisible command cards) was classified by execution as host-side — the same probe against 0.2.51 and 0.2.52 on 0.2.2-rc.5 behaved identically, exonerating the plugin by test, not by argument.

**Enrichment could never reach your other projects' chapters (#550).** The registry is one per HOME; the enrichment queue walks all of it; but the ladder resolved every chapter file against the process's last-armed workspace. The live proof sat in SAIP's own status line — `skipped 978f1856…#6: chapter file absent` — for a chapter file that exists, in the dsh-chapters workspace's tree. On any multi-project server (the normal shape of real use), #529's full-sweep rule silently only ever swept one workspace: other projects' pending chapters starved, forever, with a loud-but-misleading skip. The row now locates its own files (the #348 `cwd` field repair/restore/GC already honored); pre-#348 rows keep the process-cwd fallback; and when neither exists the skip names the real cause instead of a phantom absence.

**A separate pool repo is the design, not a drift (#546).** Linking a knowledge repo of its own (record §2.1) printed the same ⚠ as real key damage: `THIS CHECKOUT RESOLVES A DIFFERENT PROJECT KEY … rules approved elsewhere will NOT appear here` — about a configuration where nothing is stranded, because every governing path rides the bound pool key; the checkout's derived key was read by nothing but the warning itself. `identityVerdict` now splits three arms — match / pool-keyed (stated informationally, with the governance fact) / drift — and the alarm keeps its teeth for exactly what §7.8 was written for: the SAME remote canonicalizing to two keys, credential and scp forms still collapsing to one identity, tested.

**A working system must not self-report damage (#548).** The fresh-boot status line said `NO SINK AT ALL — (this is a bug, not a setting)` while the lazy "first door wins" sink was behaving exactly as designed — a self-diagnostic crying wolf on the healthy path, which is how real alarms (the #417 silence it was written for) get ignored. The line now states the pending default path and why it is empty, keeps the bug claim for the true absence (nowhere to derive), and keeps every explicit/off/refused arm.

**The nightly sweep declares host-broken builds — without stopping the probe (#553/#554).** Two published versions (0.2.2-alpha.2: preset mount crashes inside host code for ANY preset, `reading 'parent'`; 0.2.3-alpha.1: the server never boots) kept the nightly red — a true signal nobody acted on, which is how alarms die. They are now `known-host-broken` cells: still probed every night, still printed with their issue cite, and the declaration is falsifiable both ways — a declared-broken build that unexpectedly PASSES fails as `fail-drift` (host fixed: move the table), and any DIFFERENT failure class on a declared version stays loud.

Context: this is the release the process gate produced. None of the four fixes were visible from the feature side — they were visible from the reporting side, which is precisely the surface this project has kept paying to learn is part of the product.

### 0.2.52 — 2026-11-25 · the self-driving session audit, closed at the roots

The live SAIP run — first real self-driving session end-to-end — produced a defect list and this release kills every item at its mechanism, not its symptom. Verified against the maintainer's own durable log (`session-30472e9d`), not fixtures.

**Autorun survives its own first fire (#532).** The "a human took the wheel" disarm listener treated ANY user message as authorship — including the loop's own fired prompts, which 0.2.51 had just moved into the human lane. Result: autorun died at the first boundary, every run, silently. The listener now excludes the loop's `suggested-` producer ids; a typed prompt still disarms instantly. The two behaviors are separate rows: the self-fire keeps the loop armed, human input stops it.

**Enrichment chases its own backlog (#529).** Maintainer rule, verbatim: *"it runs enrichment on all non-enriched chapters whenever a new chapter is created (directly after if a model is set)."* Measured starvation: a model change mid-run left pending chapters for HOURS — one capped pass per sync, and the idle sweeper waits for idleness a busy session never provides. A full batch now schedules its own follow-up at fixed spacing until a pass comes back short; a failing pass STOPS the chase (a loop hammering a broken model is the defect class this week ended twice); dispose stops it. The test pump is sleep-free per the #456 ratchet.

**Chapters get titles from the goal, not part-numbers (#530).** Machine-prose spans archived as "Conversation span (part 4)" — unfindable. Precedence: plan title → first HUMAN line → goal objective → generic, with the goal arm only rescuing spans whose human lines are all machine prose, and the title screen kept separate from the body screen so a goal-derived title never whitelists machine text into the archive body.

**Retrieval counters in `/chapters-status` (#531).** "Is the agent actually consulting the archive?" was log archaeology. Now: per-session `chapters_search`/retrieval counters with withheld counts, printed on the status line — and the audit itself showed why zero counts needed explaining rather than assuming (no chapters existed yet at measurement time; hints ride continuation notices).

**No JS executes at config load anymore (#537).** Maintainer ruling: *"I don't like the idea of Javascript in YAML"* — and the same day, standard YAML tooling (PyYAML) refused our patch file over exactly that tag. The two `!!js` platform disables became `PLATFORM_ELIGIBLE` rows inside the existing drop-and-name predicate (#445), stated the same way (`tool-pwsh (platform linux)`), injectable platform (no Windows needed to test both), and a drift guard fails if `!!js` ever reappears in a VALUE position. Composed tool set per platform is byte-identical; only the mechanism moved.

**A retired host subpath can no longer break the preset (#526).** `tool-subagent-list-agents` sat as a STATIC patch row; harness 0.2.2-rc.5 retired that subpath, and the host loads static specifiers BEFORE any plugin code runs — pruning can't help what was already fatal. One unresolvable child row marks the whole preset `broken`: the support claim would have been false for every newer host until a user hit it. The row now lives in `VERSIONED_ROWS`, appended dynamically at registration, gated on the host's own exports map (`resolvableFromThisPackage` — the host answers for itself, we only obey), positioned inside its group so the delegation isolate context applies exactly as when it was static. The support-claim doctrine made executable: version-dependent rows leave the bytes, enter the code that runs after the host is inspectable.

**The affordances tell the truth now — and CI guards it (#540).** Maintainer: *"I have noticed missing command options on some commands over time."* Correct: `/chapters-prompt` advertised **three of ten** verbs in the text the harness shows while typing; `/chapters-save` carried the opposite defect — a hint promising `[messageSeq] [title]` its handler never parsed. Every command's hint now mirrors its handler exactly, and a new unit row fails BOTH directions (a parsed verb absent from its hint, an advertised slot nothing parses), so option drift becomes a red row instead of a maintainer noticing. The same pass re-verified all 30 documentation-site pages against shipped bytes — and caught the anchor rule itself over-measuring: human menu strings were moving the *promptAnchor*, punishing doc-truth edits as corpus staleness; the rule now hashes exactly the model-visible text (proven: parent-identical digests, four directional test rows).

**CI honesty: the #462 stall family got its mechanism.** The logs' `mem=` lines prove this account runs SELF-HOSTED capacity; two concurrent PR suites co-scheduled on one machine turned a timing-sensitive file red on two different heads at the same minute — green standalone, green unshared. The deterministic suite and the tape-replay acceptance job now carry cross-ref `concurrency` groups (queue, never cancel): a red caused by a neighbor is a verdict about nothing.

Context for what this completes: 0.2.51 moved fired prompts into the human lane; this release is everything the first real self-driving run exposed downstream of that (#529–#532), the two config/composition lies the maintainer's own eye caught (#537's JS-in-YAML, #540's missing options), and — with #526 — the first release where the harness-support-matrix claim is enforced by the composition code itself rather than by prose. Twelve tape legs replay against the re-anchored build; a label that lied about its own leg count got corrected by the suite that pins it.

### 0.2.51 — 2026-11-25 · the machine writes prompts on your behalf — visibly, in your lane

The first live self-driving session (SAIP, goal from a file, autorun armed) surfaced two display defects in one afternoon, and the maintainer settled the deeper one as policy.

**Fired prompts are now your messages, marked `[auto] `.** The loop's prompts had always been real conversation — kernel-admitted `user/message` events — but under a producer kind the host renders nowhere: the timeline showed an agent answering questions nobody asked. The maintainer's delegation is explicit (*"I am authorizing the agent to write prompts on my behalf and I don't want multiple ways to have to see prompts"*), so Run-clicked and autorun-fired prompts alike now ride the human lane, with provenance carried in the text: `[auto] ` prefixed at message construction only — the bar, the records, and dedup keep clean offer bytes. The trade is on the record: human-lane turns carry the host's goal-edit authority, so a fired turn can edit the goal; what still holds is the offer gate — a goal-re-cutting suggestion is never auto-fired, `kind: 'goal'` remains impersonation-proof by the host's own invariant companion, and a typed prompt still disarms the loop. The prompt-leg tape was re-recorded per corpus doctrine (model-facing bytes moved), and the leg's own title — *"Run submits the offer as a human-authored user turn"* — now matches the product.

**The ghost bar dies.** A consumed offer could survive reloads — the disk cache and the projection fold both kept the pre-run `ready` entry while the row was honestly consumed server-side — so an executed instruction sat in the bar with live Run/Autorun/Off buttons, reading exactly like a pending message. Consumption now mirrors into the fold in the same breath as the row write (like every other state-change mirror), and the Run path persists the consumed cache entry. A running prompt is shown, not steerable.

Two host-side display defects from the same session remain filed for the host team: the queue card that keeps a spliced message actionable (#520) and the timeline's silence on plugin-kind notices (#521 — now moot for this plugin's fired prompts, still real for any other).

### 0.2.50 — 2026-11-24 · no wall nobody can raise: autorun runs uncapped by default, and every model knob is a live control

**The 24 is dead — with its provenance on record.** The autorun round ceiling was born on 2026-10-26 with the door itself (#113), a config-only governor from the early-loop era. The maintainer's rule settled it: *no round cap unless we can set it dynamically.* Now: `promptMaxRounds` defaults to **0 = unlimited**, and `/chapters-prompt rounds <n | unlimited | show | clear>` sets the cap at runtime on the same settings spine as the model overrides — stored, plane-wide, survives restarts, and printed live in `/chapters-prompt state` with its source (`unlimited (default)`), never the file's stale number. One pure resolver feeds the loop, the verb and the status, so the three can never disagree. The brakes against a runaway are structural and untouched: one round per offer, a human prompt disarms instantly, `off` stops the door, and goal-bound runs answer to the goal's lifecycle (#188, unchanged). The tape legs — the same ones that vetoed a broader change yesterday — accepted the new default with the autorun journeys green.

**`/chapters-rule model <provider/model | clear>`: it worked all along, and that was the bug.** The rules-mining model had a runtime verb (tested since §7.5) that no surface advertised — not the command's own hint (nine verbs, `model` unlisted), not commands.md, not the patch. A runtime control nobody can discover is config by another name. The hint, both docs and the patch block now name it, and a wiring-truth row makes its disappearance a CI failure rather than a mystery. (Honesty note carried on #506: this issue was filed as "the verb doesn't exist" and self-corrected mid-implementation when the test suite showed the round-trip already worked — the visibility gap was real, the framing was not.)

Context for what this completes: three releases ago the duplicate-message hunt ended (0.2.49 sealed the last writer, verified in the maintainer's own reload); this one turns the suggestion loop's steering knobs fully runtime-side. The self-driving session the system was built for — goal in a file, Qwen-class models swapped live, autorun uncapped, every stop named out loud when it happens — now has no config walls left to hit.

### 0.2.49 — 2026-11-24 · the third writer, named by the maintainer's own log

0.2.48 closed two doors, and the maintainer still saw the pair. Their durable log ended the hypothesis era: mount at `11:26:43`, `command/run chapters-prompt ' state'` at **11:27:06** — 23 seconds later, which is not the mount tick (the cell latch and warm-cache decision had correctly silenced it). It was the **#429 first-pull retry**: its predicate asked only "answered? absent? attempts left?", and *answered* flipped only on a wire reply — never when the mount had **declined by design**, and never when the projection had already arrived. Every page boot therefore retried `state` every two seconds until the command channel finished hydrating, writing exactly one pair per load — on precisely the push hosts the whole gate existed to protect.

The retry now requires two truths before pulling: the mount tick **sanctioned** a pull and lost it to a hydrating exec (`owed` — #429's starvation case, pinned to retry exactly as before), and the projection is not live (`pushLive` — a registering cell is a channel; the latch moved from payload-arrival to cell-presence so late registration stops the chase). Predicate rows + wiring rows + bundle grep; the four-door inventory closes as **three sealed, one contracted**: a fresh browser profile still pays one discovery pull per session's first-ever load — the tape legs (`prompt`, `prompt-off-revival`) defended that pull by name when a broader gate tried to remove it, because without it a re-enabled bar never returns. That single sanctioned read is the price of revival; revisits are now structurally silent.

Two lessons stay in the record: the maintainer's log beat three rounds of my reasoning — read the artifact, not the model of it; and a guard added to fix one failure mode (the #429 flake) must be written against the rules the other guards already hold, or it silently re-opens their doors. Falsifiability for the future: a pair at ~0s is a mount decision, at ~+2s is the retry, any boot `plugin:dsh-chapters/prompt` record is the server door — the timestamp now names the mechanism on sight.

### 0.2.48 — 2026-11-24 · session loads never write — the duplicate timeline messages end

The maintainer's rule was absolute from the start ("never want to see repeated chapters-prompt executions in a session"), and 0.2.45's fix — while real — sealed the wrong door: it suppressed duplicate **records**, but what kept piling up was **commands**. The pasted evidence decoded cleanly: each session load mounted the bar, the bar pulled its state, and a pull on this host *is* a `chapters-prompt` execution — a `command/run` + `command/done` pair of durable timeline nodes rendering the status text verbatim. A gate meant to skip that pull in push mode latched on a payload **arriving** — always after the mount tick had already pulled. The gate could never fire when it mattered.

Two doors, both closed structurally:

**The server writes nothing at load.** `promptPushBirth` (default **false**) retires the #218 birth record — the first-event-per-process append that deduped by reading the host projection at boot, a read that can answer nothing exactly when generations shift. The discovery pull the client already owns covers the same state for free. New knob pinned across config-surface rows, the patch reference, the site table, and a printed line in `/chapters-prompt` status ("birth push at session load: off — loads never write") so the policy is visible where operators look.

**The client commands nothing at load.** Push-mode is now decided by the projection **cell existing** — the server registers it only when the push transport resolved, and the seat read is a synchronous cut over the host's watermark cache, so a present cell on first render already proves records ride. Absent cell (pre-projection hosts, refused writer) keeps the old pull-first fallback byte-for-byte, and the forced staleness confirm still pulls in both modes. A new wiring-truth row pins the seat-before-latch order in code-shaped lines, and the release verified the **built bundle**, not the source prose — the #429 lesson, kept.

Historical records in long-lived sessions stay in the log (the archive is append-only — invariant #1); the bar folds them to one current state, and no new load ever adds one. The projection `stateOf(session, key)` contract now has its own drift row against the pinned host's shipped types, so the next host reshuffle goes red in CI instead of silently restoring the wall.

Closes #497; #482 closes on the maintainer's reload showing zero new nodes.

### 0.2.47 — 2026-11-24 · the alarm learns the difference between bad news and a broken bell

Two flaws in the machine's own self-observation, both found by executing it, both now closed:

**The watchdog was barking at the truth.** Liveness demanded a nightly run with `conclusion == success` — but the support ledger legitimately contains two permanent reds (0.2.2-alpha.2 and 0.2.3-alpha.1, the host's own broken prereleases, quoted verbatim in their cells). No future honest cycle could ever satisfy that rule: the sentinel was scheduled to scream *forever* at a fleet working perfectly — which is how real alarms get ignored. ALIVE now means what it should: the pipeline **completed and its report stage produced**. Cell reds are version truths; a dead report or an unrun schedule is the system failure, and those still go red — with distinct, named messages, and three new unit rows pinning the semantics (honest-red → ALIVE, dead-report → DEAD, stale → DEAD).

**The handoff was seatless.** 0.2.46 shipped the fallback ("try the PR; if the org refuses, file an issue") — and the issue itself failed: the report job never had `issues: write`. The org's bot-PR block does *not* cover issues, so the design was right, the permission was missing. Added, pinned by a guard row. The proof ran the same day: cycle 45340030824's report job succeeded, and **issue #493 became the first handoff the machine ever filed** — title, branch, compare link, all of it; PR #494 is its human-instructed execution, and the refresh loop is now closed end-to-end with exactly one deliberate human seat (the merge to main — where policy wanted a person anyway).

Tooling-only release (0.2.43/0.2.46 precedent); the version constant is the only lib byte that moves.

### 0.2.46 — 2026-11-23 · the nightly learns to hand off like a colleague when the org says no

Tooling-only release (the 0.2.43 precedent). Two full cycles — one dispatched, one truly
scheduled — ran the matrix to the ledger everyone had been fighting for: 21 registry
versions, fresh workspace per cell, three real legs, **19 green**, the two reds being the
host's own broken prereleases with their causes quoted verbatim from CI receipts. And both
cycles then died at the SAME last step, for a reason no repository can fix: this org's
policy forbids GitHub Actions creating pull requests (409, `createPullRequest` — the repo
even declines to let the setting be attempted). The fix (#487) is the honest shape of an
unmovable wall: try the PR — and when policy refuses, file the **handoff issue** with the
compare link for the branch that always pushed fine, a run annotation marking the refusal,
and a guard row pinning the fallback exists. The loop stays machine-closed; one human click
moves from invisible-failure to recorded-handoff. From the next scheduled cycle on, `main`
carries this behavior, and the refresh arrives as an issue titled for exactly what to do
about it — or as a PR the moment org policy ever loosens, zero code changes required.

### 0.2.45 — 2026-11-23 · the timeline tells the truth once; the gate stops being a promise

**Your sessions, your complaint, the machine's answer (#482).** Long-lived sessions that get
referenced occasionally were accumulating wall after wall of identical `ready` prompt-suggestion
records in the human timeline — every process restart re-birthing an offer the fold was already
showing. #218's own comment called those duplicates "harmless", and it was half right: harmless
to the projection, not to the person scrolling 26,000 turns of someone's patience. The push
transport now asks the host's own projection what it ALREADY says, and an append that would
restate — same status, text, intent, autorun, goal, error — simply does not happen. `turnSeq`
and timestamps can no longer manufacture a timeline node; a genuinely different next step always
lands. The suppression counter rides `/chapters-status` so "nothing happened" and "we chose not
to repeat ourselves" are distinguishable facts, not shared silence.

**The gate is the machine now (#92).** Branch protection is live on `main`: five required
contexts (typecheck/coverage, preset-declaration, tape-replay acceptance, environment parity,
liveness sentinel), admins unblocked, the sentinel reporting on every event while watching only
on its timer (#244's precedent — a skipped job cannot satisfy a required check). "Ship first,
prove second" is structurally gone; the proof happens or the merge does not.

**Instrument, finished (#479, #480, #483/#484).** The compose-leg coverage predicate now runs
the measured-slowest-sibling ceiling and RETURNS THE UNCOVERED SEQ LIST when it waits, so a
stall quotes its own evidence. `fail-broken-preset` attributes by shape after probes settled
that 0.2.2-alpha.2 crashes on ANY preset — the host's own included — a host defect, said as
one. The nightly refresh exports `GH_TOKEN` (three orphan branches existed because
`git push` half-succeeded and `gh` did not; deleted, and a guard row pins the env now).

**And #456 grows its campaign tooling:** the compose journey's conversation now lives in the
scenario catalog byte-identically (zero-miss replay as proof), and `scripts/corpus-campaign.sh`
runs the #90 law: one build, distill all, paired replays, stamp only on double-green.

**Ledger honesty:** at this release the scheduled nightly has still not completed a green run —
every attempt predates the fixes it needed, and the sentinel says so. Tonight's cycle runs
against a `main` that finally contains the whole corrected machine; the first green refresh PR
will be the instrument certifying itself, which was always the point.

### 0.2.44 — 2026-11-22 · 0.2.3 support, settled the way everything else is now settled: by execution

**The host line the day was afraid of is now the line the machine certified.** 0.2.3-alpha.1
arrived on the registry, the nightly enumeration pulled it into the matrix unasked, and the
first cell's answer was a compiler line: the `@deepseek-ai/dsh-commands/brand` subpath — where
our engine typed its `CommandId` — had been retired. Fix: import from the package root, the
surface every version in the block re-exports (verified against the published tarballs of
0.2.0-rc.1, 0.2.2-rc.5 and 0.2.3 alike; PR #474). The same cell run then surfaced 0.2.3's
base engine constructing against a new `ctx.sessionProjections` service — 26 unit rows died
inside the HOST constructor, which is precisely the #180 drift-row contract ("fail the day the
host changes the surface out from under the code") firing in anger for the first time; the
test fakes grew a faithful null-state projection, shape-tolerant in both directions.

**The class, not just the instance, is now guarded:** `host-subpath-imports.test.ts` runs the
#445 export-map predicate over every host SUBPATH import in `src/` against the installed tree —
the pinned world outside matrix cells, the version-under-test inside them. The next retired
subpath names itself at guard time instead of dying anonymous at tsc.

**And the support table states the result as machines measured it** (flight 5, run
45073399861): 19 of 21 published versions green on unit + integration + compose. The two reds
are the host's own published prereleases — 0.2.2-alpha.2 (`impl.fiber` typo, #445) and
0.2.3-alpha.1 (app-boot importing exports its pinned loader cannot provide, #475) — each with
suites green and compose quoting the host defect verbatim. Meanwhile **0.2.3-alpha.2 shipped
mid-flight, was swept automatically, and went green on all three planes at first CI contact**:
0.2.3 support is not a claim in this release, it is a receipt.

### 0.2.43 — 2026-11-22 · the machine finished building itself: instrument proven on CI, and the support table is now CI-authored

**No product-behavior change** — this patch release exists so `main` carries the verified
machine. Since 0.2.42, four verification flights on GitHub Actions repaired the version-sweep
instrument one layer per flight, each defect printing its own cause: legs that had been one
`npm test` wearing two labels are now genuinely split unit/integration commands (#466); the
cell-skip roster grew as CI flights revealed the pinned-world guard rows it was missing, now
9 named skips across 4 files (#466/#468); the workflow `env:` literal-`$PWD` trap (a workflow
env value is not a shell — the compose leg shipped the string `$PWD` inside a browser path
until #468); and the compose legs now self-heal the gitignored home template a fresh runner
has never had (`ci-replay.sh` had carried that guard for six months — #469 taught the matrix
to do the same, verified in CI's exact shape).

**The support table shipped here was produced by CI, not transcribed from local runs**:
verification flight 4 (run 45005876213) enumerated 20 registry versions live, executed one
fresh workspace per cell with three real legs on GitHub runners, and the README rows plus
`matrix-verdicts/` receipts are that run's downloaded artifacts. **18/20 green on all three
planes** — every 0.2.2 from alpha.3 onward composes. Two reds stand as attributed facts:
0.2.2-alpha.2 (the host's own `impl.fiber` prerelease typo, upstream-fixed at alpha.3 — the
table quotes the boot's verbatim cause) and **0.2.3-alpha.1 — the machine's first automated
encounter with a version published the same morning**: the nightly enumeration absorbed it
without a human edit, the matrix gave it a full cell, and the compiler answered that
`dsh-commands/brand` was retired in 0.2.3. Filed as #470 with the export maps; the support
claim now includes versions it honestly refuses, and the nightly re-verifies all of it every
morning from tomorrow.

### 0.2.42 — 2026-11-22 · the 0.2.2 line composes — the drop-guard reads exports, and the table says so per version

**#445, the plugin-side half: fixed.** 0.2.2 retired the `./list-agents` subpath from
`@deepseek-ai/dsh-tool-subagent-control`'s exports map while leaving the package in place.
#437's keep/drop — retreated to package containment to kill the walk-up pollution — saw the
package and kept the row; Node itself refuses the subpath at activation, one dead child makes
the whole preset BROKEN, and every chapters session on 0.2.2 refused to compose. The guard
now decides subpaths from the HOST's own copy of `package.json` — read, never imported;
Node's exports-matching applied as a filesystem fact; keep-on-uncertainty (a wrong drop
silently deletes tools, the #57 class), drop-on-certainty, always named. Six versions flipped
red→green **by execution**: the full three-plane re-sweep at this candidate has every 0.2.2
version from alpha.3 through rc.5 composing, suites and all — 18/19 of the supported block
green on ALL planes, receipts committed in `matrix-verdicts/`.

**One version stays red, and it is not ours:** 0.2.2-alpha.2's registry reads `impl.fiber`
where cordis 4.x provides `impl.ctx.fiber` — a two-line host typo, fixed upstream in alpha.3
(byte-diffed evidence on #445; report filed with a deprecation ask). The table carries its
cause verbatim rather than hiding the version — an attributed red is the support claim
working, not failing.

**Range also carries:** the #462 record (one CI replay-leg timing stall, exonerated by
deterministic re-run + a static zero-flips proof, the ceiling decision parked on the
ticket), and #449's zod alignment absorbing overnight registry drift mid-sweep without a
human noticing (`aligned 4.6.7 → 4.6.6`, the host's own consensus pin).

### 0.2.41 — 2026-11-21 · the support claim becomes an executed fact — per version, both planes, with receipts

**Version support, executed rather than asserted (#443–#456).** The README's support table is
now the output of machines, not prose: every published harness version ≥ 0.2.0 gets the real
suites AND the compose probe run against it in a fresh per-version workspace (#447, #454), its
verdict JSON is committed under `matrix-verdicts/` and cross-checked against its table row by
a unit guard, its resolved lockfile is archived beside it, and a liveness sentinel in the
registered CI workflow reddens if the sweep nightly ever dies of silence (#455). The pipeline
got the audit it deserved and none wanted: as shipped it had never run, called a script that
never existed, and attributed real local sweeps to a CI run that could not have happened
(#451 — refs restored, `--source` stamps naming the executing plane, committed manifests AND
lockfile per cell). Two compile-boundary cures came out of the first live sweeps: nested-zod
instance alignment (#449) and a portable `Config` annotation at the schema's declaration
(#450). The support floor moved from prose to policy with data behind it — 0.1.* deprecated
by maintainer decision (#446), executed capability edge at 0.1.7-rc.2.

**What this release ships as supported state:** 0.2.0-rc.1 → 0.2.1-rc.5, twelve versions, green
on all three planes. **The entire 0.2.2 line — including the harness version the maintainer's
home app runs — is compose-RED and shipped as such**: the host retired the
`tool-subagent-control/list-agents` row (and its export subpath) at 0.2.2-alpha.2 while our
composition still carries it past the drop-guard; tracked as #445 with root-cause facts pinned
to shipped bytes. Seeing it red on every nightly is the point of the compose plane.

**Earlier range:** gateway-list verification reads the measured host shapes (#180, PR #435);
explore-dev made deterministic with claims moved to their owners (#222, PR #436); preset rows
kept or dropped by the HOST's own resolution tree — the central-home lineage leak that made a
7-tool session, closed (#437, PR #438); suggested next steps stop presenting archived history
as a to-do list — tense-aware labels (#317, PR #439); cross-machine removal tombstones, plus
the discovery that pool deletion was never actually wired (#256, PR #440); update verification
lives in the product — `/chapters-status` `Version:` is now the proof of what a server loaded,
no checkout script in any human-facing release step (#260, PR #441).

**Test doctrine, renewed (#456 Tier A + #452):** TOC, enrichment and suggestion legs are now
driven by targeted conversations about THIS project reading REAL repository files, with topic
variation making split correctness checkable by construction — boundaries computed from the
transcript's own measurements, attribution that must move when the conversation is reordered,
zero-bleed assertions, and mutation proofs. Fixed-sleep quiescence (the family behind a
parallel-load flake, #452) is retired at the root and ratcheted against return. Tier B —
re-distilling the tape corpora from the same scenario catalog and per-line e2e corpora — stays
open under #456.

**And this release is its own activation event:** GitHub registers scheduled workflows only
from the default branch, so the sweep nightly and the liveness sentinel start firing the
moment this tag lands. The first nightly after 0.2.41 is the morning the machine-regeneration
claim becomes literally true.

### 0.2.40 — 2026-11-19 · promises prose made kept as code — and a history rewritten, said plainly

**History-rewrite notice (this release's tags are new objects):** on 2026-11-19 the repository's
commit history from Nov 14–15 was rewritten to strip 33 `Co-Authored-By: Claude Fable 5` trailers that
agent sessions of that era wrote into commit messages — a vendor attribution that belongs to nobody's
configured model and nobody's authorization (full accounting: #433). The rewrite touched MESSAGE bytes
only; every branch tip was verified TREE-IDENTICAL before and after, so no file content changed
anywhere in history. Tags 0.2.33–0.2.39 and all branches were re-pointed; the published npm packages
are untouched, but their git provenance links now resolve through the moved tags, and GitHub may keep
serving the old objects by SHA until its network garbage-collects them (support request tracked in
#433). **Contributors: re-clone or `git fetch --prune --prune-tags` + reset — do NOT merge old local
history forward.** Guards against recurrence shipped in this same range (#434): attribution rules in
the project instructions, a machine-level commit-msg hook, and an explicit model pin in the tool
config.

Two closures, one theme: prose promises kept by measurement. **PRs #430 (#138), #431 (#429), #434 (#433 guards).**
 — and the seam that was never missing

Two closures, one theme: claims that read as done but were never wired, found by measurement. **PRs #430 (#138), #431 (#429).**

**#138 — the goal-budget seam: recorded as what EXISTS, not what was wished** (PR #430). The audit-era question — how can a deterministic journey bound goal rounds without a model — has a measured answer: `dsh-goal`'s service `create(agent, { objective, maxGoalRounds })` carries a budget with no model in the path (and it is the SAME seam #349's birth re-arm drives live, the child's durable `goal/change` carrying `cap 256` whole). What does NOT exist: a `/goal` command rounds-argument — `dsh-command-goal` passes the objective only, pinned by file:line in the contract as the host-side gap it is, not worked around with an invented second slash command. The mystery of attempt 3 is resolved by the same reading: budget `1` is not a bound, it is a disappearance — exhaustion lands the phase at `blocked` and the host GoalBar renders NOTHING for blocked/complete, so the armed-but-resting state the issue's title names is host-side behavior, now recorded where the next host bump gets re-checked. New rows pin OUR boundary: a rename of `maxGoalRounds` by any host version turns these red rather than silently re-arming children unbounded; absence carries as absence — no fabricated 256.

**#429 — the first-pull retry: a mechanism that existed only as two comments** (PR #431). The revival leg's empty seam failed in exactly two contexts — loaded chains, on both machines — while the same bytes passed 10/10 solo, on re-run, and at #427's CI. The sampling led to the mechanism: the dock mounts before a loaded boot finishes hydrating the composer's exec verb, `refresh()` early-returns with zero pull, and under the quiet cadence nothing ever re-asks — while BOTH a retry-ceiling comment and a 'retry until SOMETHING answers' comment described the missing loop. Shipped: ONE pure predicate (`firstPullRetryDue` — due only while the mount is still OWED a pull; any honest answer including a real `off` resolves the debt per #304, so the retry can never dress a disabled bar as enabled), 8×2s of bounded patience that is cost-free until the wire can answer, give-up LOUD at the ceiling, timer reclaimed on unmount, and a code-shaped wiring pin so prose and product cannot drift apart silently again. The empty-seam refusal stayed untouched — the fix earns the pass; the assertion never lowered. Measurement: leg 10/10 at the fix head AND the full twelve-leg chain green locally, CI acceptance green on runner hardware — the two failure contexts, passing together.

**Operator-visible:** no surface behavior changes for users; a bar that previously could starve blank on a slow boot now pays its owed pull within ~16s or says so loudly. Goal legs, budget claims, and the rest-state gap are now contract-documented with red-test protection at our seam. `promptAnchor` unchanged — seven releases.


### 0.2.39 — 2026-11-19 · the release that carried the objective across — goal, lineage, and a dock that knows what it can do

Three issues, one arc: yesterday a continuation child could not remember what its parent was FOR. Today it does, durably, and the UI stopped pretending otherwise. **PRs #425 (#397), #426 (#372), #427 (#349).**

**#397 — durable lineage at birth** (PR #425). `agents.create` now carries `meta.parentSession` on every child the plugin births: continue/fork name the caller, restore names the TARGET (explicitly in the port input, not closed over — the issue's precise point). Contract § Lineage was amended FIRST by maintainer decision: the never-fake prohibition stands for every other writer, the registry remains the authority for pre-amendment children, and auto-save's seventh-moment gate (already header-first since the 2026-10-22 field-shape measurement) now resolves from the kernel for every new child. Verified live two days later, in the child's own header bytes — see #349's runs.

**#372 — a dock that knows its own plane** (PR #426). The two realm-scoped door buttons rendered in EVERY session — in a non-chapters session they resolve to nothing, and the note was a generic "the branch call failed": dead buttons by design. The client now reads the host's OWN per-session fact (`projectionValues.agentPreset`, the field the host's preset seat computes — found in shipped bytes, not inferred): a RESOLVED foreign preset hides the rows entirely (before any wire call), an UNKNOWN projection keeps them and the click answers with a refusal that names the chapters preset realm. One predicate (`doorActionsVisibleFor`), one id source (new cordis-free `src/preset-id.ts` re-exported by preset.ts), and the command-plane table in the reference docs says which affordance lives where. The `preset-visibility-live` leg measured BOTH sides in the browser after six runs each killed one wrong premise: the popup-button anchor (the workspace chooser wore it first), the staging flow (the pick lands on the CURRENT draft; a follow-up New-session click clears it), the composer being a contenteditable DIV (a textarea wait can never end — it spent a full 40-minute budget proving that), the durable header vs the projection (create-time composition vs staged — upstream settles the same split at agent-preset-selection.e2e.ts:302, run5's `chapters` header on a standard-composed child is the artifact), accessible-name vs visible-text, and CI's own #81 authority guard catching a shortcut third argument (`deliveredByLog` — strict-rise needle counts over every session log in the port-keyed home).

**#349 — the goal crosses the renewal** (PR #427, the maintainer's authority decision implemented). The issue's conservative slice (notice-only, "only a human can re-arm", stated LOUDLY) shipped reserving plugin-authored creation for a maintainer call; the call came 2026-11-19: **re-arm at birth through the goal SERVICE**, scoped by the ONE predicate `goalRearmDecision` — ACTIVE unfinished goals carry (revision restarts, round cap rides, counts fresh); paused/blocked stay human-owned; completed/cleared never return; a host refusal or absent service is a DOOR WARNING naming `/goal resume` — warning-never-refusal, never silence. The parent's final `todo/write` snapshot is carried as a `## Task list` block (the list itself stays surface-local per its recorded decision — carried, not copied). `goalRearmOnCarry` (default on) restores byte-identical notice-only behavior if the authority model is ever revisited. The live proof is a five-run ledger: two runs tested STALE BUILD ARTIFACTS (the lesson from #421 re-learned the hard way — live-class claims verify the BUILT bytes; every record chain now greps its own symbols before booting), one run died on a per-test `openApp` that a fresh Playwright page never inherits (the helper's loud refusal was the #77 guard working; an earlier commit chasing a position theory was kept, then reverted by the next run's bytes — wrong theories are evidence too), one run surfaced the pinned cordis law `cannot get property "goals" without inject` (the service is reached ONLY via `ctx.get('goals')`, the pattern the prompt plane has used since #188 — and the throw escaping a `??` chain had turned a completed birth into a 'child creation refused' line, a wrong word over a true fact, now impossible: one try around everything). Final: **`3 passed (2.6m)`** with the child's durable `goal/change create` — rev 1, cap 256, objective whole — the re-armed TOC wording, the rendered goal strip, and ZERO fallback lines in the sink. The same child's header carried `parentSession`, closing #397's live verification in passing.

**Operator-visible:** continuations of goal-driven sessions keep driving; children born from this version carry durable kernel-header lineage; non-chapters sessions see honest absence instead of dead buttons. One new config knob: `goalRearmOnCarry`. **`promptAnchor` `b40304ee3e35a94f` unchanged** — six releases of zero agent-facing prompt-byte moves, machine-checked at stamp. The replay chain is TWELVE legs (compose debuted as corpus in 0.2.38; nothing new to replay here, the live-class legs measured in this range stay live by their own documented laws).


### 0.2.38 — 2026-11-19 · the release where compaction finally composed — and the corpus grew eyes

One product fix and one test asset, and the story is how five live records spent themselves to make
both claims honest. **PRs #423/#422 (#420, #421).**

**#421 — a shadowed span INTERSECTS a signature; it never has to contain it** (PR #422). Since the
composer shipped, real hosts had never once produced a multi-chapter checkpoint, and nothing said so:
live relief is incremental, every earlier pass CLIPS older turn signatures, and `composeChapters`'
`inSpan` demanded a signature's WHOLE seq range inside the shadowed span — one clipped seq
disqualified a finished topic forever. Result measured on the first live composed-discussion record:
six relief passes, all chapters-engine-served, every one a single chapter, **zero `reason=` lines** —
the composer RAN and merged, while every deterministic row stayed green because they store two
COMPLETE signatures in one span. The fix: intersect-and-clip participation (a clipped signature
contributes its in-span range under its own title; its archived head stays in the earlier chapter),
merge bounds clamped at `spanEnd`, the final bound as the union of completion witnesses with no
inverted close, and the semantics written down where they belong: **unfinished means UNSIGNED** —
signatures exist only at `turn/end`, so the in-flight turn has none to participate with. The
long-standing completeness row was rewritten as the documented contract change it is, and the red
rows were written from the live run's exact payload (committed as a fixture).

**#420 — the compose leg, C3's vehicle, now the corpus's eleventh replay member** (PRs #423+#422).
A live journey that discusses THIS project — topic turns read and summarize real docs, each storing a
`turn/end` signature and carrying a verbatim codeword — then a forced changelog-page crossing the
host cannot avoid, arithmetically, after both boundaries exist. The verdict is read from durable
bytes: a pass's shadowed set covered by ≥2 chapter rows (the SET truth — the first draft's
range-containment was a false positive that passed six legacy passes), a topic seam opening exactly
at the next codeword's turn, codeword-clean bodies, coverage invariant, post-relief health. **Record
five passed all of it live on the hosted remote** (`1 passed`, composed+aligned); the same tape then
replayed MODEL-FREE green (`1 passed`, 48.3 s, zero MISSes — #141's branch-walk did not bite), and it
is now tracked corpus (11 entries + PROVENANCE carrying the regime, the identity witness and the
five-run lesson chain) and a chain leg. C3 — "a real-host pressure compaction now COMPOSES" — closed
on both classes: **live observation and deterministic replay.** The geometry lesson is part of the
asset: at trigger 0.6 the host relieved MID-topic-2, the eager pass clipping the cold store
composition needs; 0.7 makes the first crossing arithmetically a two-whole-signature span.

**Operator-visible:** pressure relief on real hosts can now archive as multiple topic-aligned
chapters instead of one blob — same guarantees (nothing shadowed unarchived, contiguous coverage,
nothing unfinished archived), better index. No config defaults change; **`promptAnchor`
`b40304ee3e35a94f` still unchanged** — five releases of zero agent-facing prompt-byte moves,
machine-checked at stamp. CI's acceptance chain is ELEVEN replay legs: a future change that breaks
composition goes red in seconds, no LLM, no GPU — the maintainer's directive made mechanical: code
changes do not affect the tape; a code change that breaks the composed path affects the verdict.

### 0.2.37 — 2026-11-18 · the release that fixed the rig's route, believed a remote by proof, and stopped writing files named `undefined`

Two issues, both found by the same day's live chase, and each one's story is a check that needed its
own witness. **PRs #415/#416 (#414), #418 (#417).**

**#414 — the live/harness boot carries exactly ONE route answer** (PR #416). The seam that voided the
first C3 attempts: boot's live+harness branch replaced the `llm-pi-ai` provider block but left the
seed's `agent-default-model: provider: local` row standing — sessions composed a provider whose block
no longer existed, and every live leg died at `no credential for provider route "local"` fifteen
minutes into a marker wait, for a fact boot could have refused in milliseconds. `applyHarnessRoute`
now replaces OR appends the provider block (the tracked seed carries none), collapses the default rows
onto the harness route's own, and VERIFIES — one row, naming the route, whose block is present — with
boot refusing at startup by name. The first fix ran too EARLY and the lesson is in the history: the
preset-merge steps re-injected the stale row afterward, so the alignment is now the LAST transform
before the write, with a convergence regression row proving it cleans any re-injection. A second defect
surfaced while proving the fix: the #406 identity guard built probe URLs with
`new URL('/v1/models', base)` — which drops a PATH-PREFIXED base (`…/compatible-mode/v1`) to the
origin — so the guard had been REFUSING the working hosted remote over a 404 its own builder created.
`upstreamProbeUrl` now follows the tape proxy's own documented `/v1`-collision convention, and the
stale wiring pin fired exactly as designed when the shape moved. And the first heavy LIVE run —
passed, 58 compactions, 58/58 chapters-engine-served, zero foreign, #143's bound held — exposed the
ledger's last silent fallback: a mapped region with zero turn collections fell to legacy 58 times
printing NOTHING; that arm now logs `reason=no-collections` (sink-verified). The composer's non-firing
there is STRUCTURAL, not drift: signatures store at `turn/end` and heavy is deliberately single-turn —
C3's complete precondition (live AND multi-turn AND pressure-crossing) is finally written down, and
the claim stays open with its named vehicle.

**#417 — the diagnostics seam refuses stringified-missing values** (PR #418). A file literally named
`undefined` appeared in the repo root holding REAL composition-skip notes — detection losing the
evidence, the class the sink exists to end. Mechanism: `process.env.X = undefined` stores the literal
word, and two test finally-blocks restored the env with the unguarded `= prevSink` form while their
siblings had always used the guarded `delete`. The fix is both layers: the seam now treats the exact
whole values `undefined`/`null` (env OR configured path) as refusals — nothing written to disk, said
ONCE on stderr, and the status line names the refusal — while a legitimate relative sink still
receives lines (the over-refusal guard is a row, not a comment); the two poisoners got the guarded
form. Docs recorded the contract first (configuration.md, architecture.md).

**Operator-visible:** no user-facing defaults change; the plugin bytes move only inside `src/diag.ts`
(a refused sink that previously wrote a stray file now writes nothing and says so once). The rig's
live+harness mode refuses at startup instead of dying mid-marker-wait, and every compaction
composition fallback now names itself in the sink. `promptAnchor` unchanged — the agent-facing prompt
bytes are untouched, machine-checked at stamp.

### 0.2.36 — 2026-11-17 · the release that fixed yesterday's fix to reach the fix from last week

Three merged PRs, and the sequence between them is the content. Last week's held item was **#340** —
"suggestions are one turn behind", the user's own report: the bar's cache keyed on the last
`turn/end` seq alone, so a message sent after a boundary could not retire the offer, and the
director's "Last turn" block could START at kept narration (a subagent-settled notice, a `Continue`
relay) instead of the human's request — cutting the request out of its own input. Measured over real
sessions: **22 of 152 turns** on one project, 6 of 311 on another, 1 of 3 here. The fix is a pair,
because the two guarantees pull against each other: the key becomes *(last boundary, newest
human-authored turn)* — #113's one-stable-offer-per-turn survives, while anything you type retires
the offer — and the block starts at your last **typed** message, narration kept in the block, never
as its boundary.

Re-anchoring #340's gated `prompt` leg is where this release's other two commits came from. **0.2.35
had shipped a guard (#406) that refused the rig's own stub-path distill** — the live-alias incident
it was written for was real, but the guard demanded the pinned LIVE model id from every tape-writing
mode, and #56 policy runs `plans`/`prompt`/`prompt-revival` against the scripted stub
(`stub-plan-carriage`). **#409** makes the proof leg-kind aware: a marker exported on the same line
`distill-tapes.sh` already uses to pin the stub, honored only against a stub-CLASS endpoint (every
listed id `stub-`-prefixed; the stub's own `model` field is an echo and its provenance says so — the
witness uses the endpoint's own listed id), both mismatch directions still refusing, and — learned
by re-running the demo instead of trusting the first fix — the witness parses **SSE frames**, because
the stub streams unconditionally. **#411** closes the loop the incident really exposed: a green
RECORD is half a verdict. #340's own post-Run regeneration won at replay's instant cache but lost
the teardown race at record time — invisible to the recording itself. distill's per-leg verdict is
now `record+replay`, with exactly one bounded heal on new misses, a second replay that must pass,
and a refusal to heal a failing replay that carries **no** new MISS (that's a leg failure; healing
would paper a defect onto the tape). The committed corpus is the healed superset — a rule the demo
taught after the issue was filed, now pinned in the script header.

**Operator-visible:** the bar now answers the message you just sent, and a run-submitted offer
retires cleanly; the `prompt` leg's tape is re-anchored (15 entries, PROVENANCE regenerated by the
runner); no defaults change, and the agent-facing prompt bytes are untouched (`promptAnchor`
`b40304ee3e35a94f` unchanged since 0.2.34 — machine-checked across three releases).

### 0.2.35 — 2026-11-17 · the rig stopped trusting its endpoint by name (two items, one found mid-release)

A small cut with an unusually precise story. It was supposed to be the #340 freshness fix plus the #379
director cap; attempting #340's gated tape re-record instead measured a defect class the rig did not
know it had, and the release ships the guard for it. #368 itself moves to 0.2.36 by maintainer
decision — a scoping choice recorded on 2026-11-17, not a slip.

**#379 — the director's chapter block is now bounded** (PR #383, the third mechanism of #7). One
suggestion input arrived carrying **2 MB of old summaries** for a one-line answer; the chapter block the
director reads now takes a measured share of its input budget instead of everything the lineage holds.
The resync against post-0.2.34 staging also corrected the release notes' own held-claim: the failure
that made this PR a re-record candidate belonged to the pre-0.2.34 base — against current trunk its
ten-leg replay went **green with zero tape movement**, so the cap ships without a re-anchor.

**#406 — tape-writing modes prove the endpoint serves the pinned model before anything is recorded**
(PR #407). Found while re-recording: this box's vLLM lists **only** `qwen3-4b-instruct` yet silently
**answers any request named `qwen3.8-flash-next`** with it — an alias, not an error. Sessions ran, the
director's suggestions came back as the 4B's raw `think` traces passed through as content, two
prompt-bar specs failed, and fifteen contaminated tape entries were written before anything was caught
and everything was discarded (corpus verified untouched, `git status` empty). `record` and `heal` now
refuse **before boot** unless the endpoint lists the pinned id AND the chat response answers with the
same id in its own `model` field — the response witness is the whole point; `/v1/models` alone cannot
see the alias class. Live mode is out of scope by design (boot never resolves an upstream for it, so a
probe would test an endpoint live does not use), plain replay never probes (proven on CI runners with
no endpoint at all: the ten-leg chain passed with the guard present), `E2E_UPSTREAM_MODEL` remains a
deliberate remap that must itself pass the proof, and `RIG_MODEL_ID` became the single literal the
provider row and the bar route both interpolate.

**The class is the lesson:** the rig trusted a name where it should have trusted a witness. That is the
same shape this repo keeps finding — green checks whose claim is not connected to the thing they
certify — this time in the recording path rather than the product.

**Operator-visible effects:** nothing in the model-facing bytes changes; releases and tapes after this
one are cut by an endpoint that has to show its `model` field. **Held by decision, not oversight:**
#340 (#368) — its code passes 10 of 11 legs and every deterministic gate; its one remaining acceptance
item, the `prompt`-leg re-record, is now blocked behind a truly-serving `qwen3.8-flash-next` endpoint
(the distillation rig, or `E2E_UPSTREAM` at the real model), and the #406 guard is what makes that
blockade honest instead of silent.

### 0.2.34 — 2026-11-17 · the features that existed only in the stubs (the 2026-11-15 context-handling audit)

An external deep read of this plugin against the pinned harness and Cordis surfaces — `examples/dsh`,
`examples/cordis`, and the *installed* `@deepseek-ai/*` 0.2.0-rc.2 bundles as the authority — produced four
fixes whose shared shape is uglier than "a check that cannot fail": **a check that can never fail, because
its stub believes a host shape the host never sends.** The durable-storage layer came out of the audit
sound — append-only logs, reserve-before-write, read-back verification, lost-update sections all verified
against the installed domain facility — which is why the findings concentrate exactly where the plugin
touches the host's live objects:

- **#399, the headliner** (`fix/399`, PR #403): compaction's topic-sequential composer had **never run on
  a real host**. `reconstructShadowedSeqs` read `surface.nodes` as `{seq}[]` — the kernel publishes a plain
  NUMBER array — and captured `deriveEventMessage` into a bare call — the host method resolves projections
  through `this`. Nothing ever mapped, the function returned an unnamed `null`, and every pressure
  compaction archived ONE legacy mega-chapter while the L0 suite stayed green against a stub of the
  invented shape: the r28 lesson re-running inside the very file that documents r28. Now the mapping
  speaks the real shape, the fallback is a discriminated `{reason}` the engine always names (`no-match` is
  a WARN — the drift alarm that would have caught this in its first week), the composed checkpoint carries
  the plot the legacy arm carries, and a new row hands the composer a session built by the **installed
  kernel class** — the only stub that cannot lie. (The composed arm has never lived, so no committed tape
  can depend on it; verified: all 25 replayed durable logs contain **zero** compaction events, and the
  corpus `promptAnchor` is unchanged across the whole range. The first *live* observation of a composed
  checkpoint is the heavy leg's to make — `docs/verify.md` C3, open, named.)
- **#395** (PR #400): the continuation budget's header bound read two of the three DISJOINT usage arms —
  `TokenUsage` documents billed input as `input + cacheRead + cacheWrite`, and the omitted arm is exactly
  what a cache-extending turn pays. The bound claimed conservatism and was quietly over-generating
  admissions on the turns that grew the prompt cache.
- **#396** (PR #401): two watermark derivations still hand-rolled the form #336 retired, and the
  continuation notice's live-plan ceiling took an ancestry-wide max over per-session seq spaces — sessions
  restart event numbering at continuation, so a root's higher seqs could reclassify the caller's
  *pending-review* plan as archived and drop it from the child's notice in silence. One predicate
  everywhere now, and a source-scan gate (`one-predicate.test.ts`) fails CI on a fresh
  `reduce(…endSeq)` derivation.
- **#398** (PR #402): the prompt bar's `planOf` read `row.planDocs` — a field that exists only on chapter
  RECORDS, and even there without the full text the folder needs. The "active plan rides every suggestion"
  contract was dead wiring; it now folds `detectPlans(session.events)` exactly as the engine's checkpoint
  carry does, pinned by a wiring-truth scan that refuses to re-read the phantom field.

**Also in range from the 0.2.33 wave, landing after that tag:** #390 — a gate that checks every
`dsh-chapters:` line quoted in current docs against what the code can actually emit, with a negative
control after the first version of it lied; #391 — the parent goal now rides a child's notice as text, and
the notice says aloud that only a human can arm it (partial #349, which stays open); #392 — item Z became a
non-vacuous both-directions gate reading host shapes from the installed dist — the family #399 proves the
world needs; #394 — `release.yml` credited the bare-semver tag rule to protection that is not configured.

**Corrections made during the audit, recorded rather than edited away:** the audit initially claimed the
e2e plane "cannot compile, so no real-host coverage exists." Wrong gate model — `scripts/e2e-typecheck-ratchet.sh`
baselines 58 type errors by deliberate decision (#83) and CI enforces no-growth, while the replay chain
runs ten real-host legs regardless. The claim is withdrawn in `docs/project-state.md` next to the findings
it overstated, because this release's subject is precisely checks whose words outran their wiring.

**Operator-visible effects:** zero default changes; zero bytes move in any archived chapter or checkpoint
that existing tapes carry. Pressure compaction writes topic-split chapters from this version on (smaller,
more precisely cited files), each fallback prints its named reason, and a pending plan reaches continuation
children that previously lost one. **Not included:** #383 (#379 director-budget cap) and #368 (#340
suggestion freshness) — both open, held by maintainer decision for 0.2.35 with the `prompt`-leg re-record
that gates them.

### 0.2.33 — 2026-11-15 · the audit that kept finding green things that were not watching (#355)

**Twenty-two audit findings closed by twenty-four merged PRs (one finding took two PRs, and a docs defect turned up during the release work itself), from a deep read of this plugin's own claims, and the pattern underneath all of them:
a check that cannot fail, a signal that measures its own name, or a statement that outlived its truth.**
The 2026-11-14 audit (#334–#355, plus #358/#360/#362/#379) was written up as findings and worked one
branch at a time; every item below was reproduced against real bytes before it was changed, and most
produced a number that contradicted what the code or the docs asserted.

**Bytes that were silently not archived.** A shadowed tool result was archived as arrival's ~500-byte
*stub*, with the real payload discarded before the model could ever ask for it — and the chapter's hash
covered the stub, so every integrity check agreed with the truncated file (#334, **932,462 chars** across
three sessions; now **0**). `isError` was read off the content block, where the host has never put it:
across 505 real results the flag appeared on `data.message` **13 times and on a block 0 times**, so the
reader returned false for every failure in every log — and `plans.ts` feeds the **plan verdict** from it,
meaning a failed `exit_plan_mode` was classified `failed` only because prose regexes happened to match the
error text (#345). A human message quoting `<system-reminder>` had **2,518 of its own 5,061 characters**
deleted and the loss labelled `project state, not conversation` (#347). The deterministic doors — save,
fork, settlement, forced-child — refused any multi-event chapter over the ceiling, which for real sessions
was the **opening turn every time** (2 of 3 on eadc, 55 of 153 on platfolio, 32 of 308 on arcnexus), and
the door then printed **"Saved: 0 chapter(s) archived … Enrichment queued."** (#344: subdivision in every
door, packed by size; **0 refused** on all three logs).

**Two health checks that could never fire.** The preset-row witness compared a **number** (`fiberState`) to
a **string** (`'active'`), so it printed `all active` under every condition — including the week two
`chapters`-preset sessions were compacted entirely by the host's basic engine (6 and 8 summaries, provider
`qwen-token-plan`, zero `dsh-chapters`, no TOC, no store), while the one place that reads summary
provenance answered by `continue` (#339, #360: numeric state, plus an ownership witness that counts, warns
and prints through the durable store because host and realm are separate module instances).

**Context relief that was configured off.** The arrival floor defaulted to **8,000 tokens** while the host
caps a result near 12.5K, so 3 of 505 and 14 of 5,262 results deferred — the plugin added TOC, rules and
notice **cost** with no relief. It is now **derived**: 5% of the smallest window the preset serves
(32,768 × 0.05 = **1,600**), one constant feeding the schema, the fallback and the defaults, with
`/chapters-status` printing the floor actually in force (#351). **Operators: this changes a default you can feel** — results previously kept inline are now stubbed above 1,600 tokens, with every payload still archived whole and answerable through `chapters_artifact`. The director's input was separately
**9,482 ms per turn boundary** — 507 lineage rows over 56 distinct paths, each duplicate re-reading its
file, and the drop search re-assembling the whole candidate per attempt (#350 → 136 ms, then **#379's block
cap → 0.29 ms**), with the chapter block uncapped so the newest human turn sat at ~1 char in 2,000,000.

**Quietness itself was the defect.** The prompt plane wrote nothing durable: 21,138 `realm:*` diagnostic
lines and **zero** prompt lines, which is why "suggestions are one turn behind" needed a full audit to
diagnose (#352). And the suite lied on this toolchain: the door runner awaited a `setTimeout` handle it had
just `.unref()`'d, so **22 rows were cancelled behind a `# fail 0` summary** — the entire #77
adoption/roster/verification path was untested-and-passing (#358; the suite now reports **0 cancelled**).

**Truthfulness of the record.** A log line asserted "seven tools + three continuation doors" when the strict
`commands` service was absent and no doors had mounted (#353). `docs/contract.md` named a row module with
no default export — a re-anchor written from it would abort the preset (#353). Five engine keys were
destructured but never declared, arriving only via undocumented unknown-key pass-through; four host keys
parsed and did nothing; two documented defaults were stale (4000/240 against 32000/4096); and the config
reference claimed to be complete with 19 keys missing (#354). `toolResultIsError`'s own test was named
*"which is where the host puts it"* while its fixture fabricated that shape (#345). Coverage of the 35 real
event types is now a table with reasons, and an unlisted type still warns (#346) — including the finding
that `agent/inbox/spliced`, the biggest apparent gap at ~2 MB, is **658/659 a duplicate** of a
`user/message` and must never be rendered. Registry rows carry their workspace, where 1,431 of 3,623 paths
(39%) were unresolvable from registry bytes alone (#348), and artifact citations became paths `read` can
open or the line names `chapters_artifact` (#348c).

**The release machinery was audited too.** The release workflow's manual trigger shipped `dry_run: default: false`, so Actions → *Run workflow* **published** unless someone remembered the box — and versions here are immutable, with the ledger already in this page (0.2.17/18/19, and 0.2.20 whose bundled `lib/version.js` still said 0.2.18). Publishing now takes a positive `publish` input plus a `confirm_version` that must equal `package.json.version`, while the tag-push path stays sufficient on its own (the tag is its own confirmation). The disjunction is load-bearing: rewriting the gate to `inputs.publish == true` alone would have meant tag pushes never publish at all, since `inputs` is empty there — a green suite over a dead release path. `tests/unit/release-gate.test.ts` extracts the workflow's own shell and RUNS it across five input combinations rather than pattern-matching the YAML (#386).

**A page that could condemn a healthy install (#388).** `operations/install.md` shows the two healthy boot lines and tells the reader that anything other than the above is a named problem — which makes a quoted sample a contract, not decoration. The roster line had gained a trailing clause the page still omitted, so a **correctly installed system failed the page's own test.** The line now has one definition (`rosterHealthyLine()`) and a test composes the documented sample from it, byte for byte — with a mutation check that re-truncating it fails the build. The general corpus sweep is deliberately NOT shipped as a gate yet (#389): its first version reported a clean zero-findings because eleven of 45 message templates are generic wrappers like `dsh-chapters: ${m}` that match anything — a detector that cannot fail, caught only because it credited the wrong file with a match. #389 requires a planted negative control before such a gate may be trusted.

**Corpus and gates.** #362's anchor hashed comment prose, so a docs-only edit demanded a re-record while a
real prompt change could slip past; the anchor is now structural, with a comment-blind drift guard and a
stamp-equality assertion that refuses to pass on a vacuous `'' === ''`.

**Included deficits, named rather than buried.** The archive #334 repairs is the archive from now on:
sessions whose arrival shadowing fired before this release still hold stubs for those payloads (#334's
report is the inventory). The #336 watermark and #337 path-collision damage stays **report-only** —
remediation is an operator decision under the deletion exception, and the per-workspace `cwd` from #348 is
what makes it possible to decide. The #340 freshness fix and #379's block cap are built, green on every
check except the tape chain, and **held for one `prompt`-leg re-record** rather than merged around a stale
corpus. (#351's arrival floor was expected to need the same re-anchor; all ten legs came back green, so it IS in this release -- see the operator note below.) #335 (arguments
artifact-backed by default, as the docs already promise) awaits the maintainer's call. #372 needs a
browser rig to verify and was left unbuilt rather than shipped as unobserved wiring.
**A correction to this paragraph as first written:** it claimed *"#349 and #372 need a browser rig to verify and were left
unbuilt."* Wrong twice, and wrong in the way this release exists to catch. #349 does not need a browser rig
— that was a mislabel I had already corrected elsewhere but never propagated here, because a comment in one
place is not a fix to the fact. And #349 was not left unbuilt: its conservative fallback (carry the parent
goal into the child's notice, and state that only a human can arm it) merged to `staging` AFTER this
candidate was cut, so it is absent from 0.2.33 and present in 0.2.34 — which is a scope fact, not the same
thing as "unbuilt". What #349 still needs is a **live host plus a real model call** for its behavioural
acceptance, and a maintainer decision on plugin-authored goal creation. `docs/project-state.md` already said
all of this correctly, so the two shipped records disagreed with each other until this edit.

**What is verified.** All 24 merged PRs in this range passed all four checks — including the ten
tape-replay legs — **at their own heads** before merging. Measured **at this candidate tree**, not carried
from any earlier base: `npm run typecheck` clean · unit **1,404 tests / 1,403 pass / 0 fail / 0
cancelled** · integration **189 pass / 5 fail** (all five are `treedx-live`, which FAILS rather than skips
when its service is down, and it is unreachable here) · `corpus:check` agrees with the build
(`lib=3674369893be9447`, `promptAnchor=b40304ee3e35a94f`).

**And the gate this candidate had to earn has been earned:** `acceptance — ten tape-replay legs` and the
coverage-gated job are both **PASS on this PR's own run** (`ci.yml` triggers on `push: [main]` and
`pull_request`; staging deliberately has no push CI, so the candidate's PR run is the release gate). That
sentence was written as "not claimed here, pending" when the paragraph was first drafted; it is stated as
observed now, and the earlier wording was itself the failure mode this release is named for — an evidence
line that stayed true to its author's memory after the measurement had moved. Two figures in that paragraph
were stale for the same reason: the unit count (1,388 → **1,404**, since #388's rows landed) and the build
identity (`5af18648cc3aba29` → **`3674369893be9447`**, changed by that same PR's code). Both were re-measured
on this tree before being written down, which is the correction, not the error, worth recording.

Real-log measures quoted above were re-run at the merged heads, not carried over from the branch that first
produced them.

### 0.2.32 — 2026-11-14 · the archive is chapters-only, and nobody reads gauges (#330)

**The tools went where the user pointed.** The seven `chapters_*` tools and the three continuation doors were registered on the HOST plane, and a host-plane tool rides every session's request whatever preset composes it — the #319 diagnostics' own logs showed the whole archive vocabulary sitting inside `standard`-preset prompts, uninvited. They now mount through a `chapters-tools` row inside the preset composition (`src/tools-row.ts`), the same seam the host's own tool rows use: other presets lose the tools AND the doors (maintainer ruling — an agent that did not choose the archive should not police one), while the operator doors that must reach a broken archive from anywhere (`/chapters-repair`, `/chapters-restore`, #319's way in) stay host-side, where a command line is human reach and not model attention.

**The agent never measures its own context — now a gate, not a style.** A model has no gauge for its own window; every number we showed it taught guessing, and agents announced almost-full windows while most of the window was free. Out of the model-visible surface: `budgetHint`, per-result `bytes`/`estimatedTokens` (the deferral fact is one boolean now, computed by the SAME predicate the renderer uses), the arrival stub's `≈ N tok … NOT elsewhere in this context` (it names the file and the verbs), every TOC bullet's `(N est tokens)` (message counts only), and the window arithmetic inside refusal reasons — a refusal still refuses with numbers, but they size the NOTICE the plugin is writing against its allowance, never the model's window. `tests/unit/no-pressure-language.test.ts` reads the shipped prompt-anchor surface plus the runtime-composed templates and fails the build if the gauges return; it caught two of its own omissions at first run.

**What the path measured on the way** (each fact now gated where the next re-anchor needs it): the eager realm acquire raced the host's domain open — the storage facility reserves a name before it commits it, and `acquireChapterStore` now adopts across that window instead of coming back `DECLARED BUT BROKEN` (rows on all arms); the enrich leg's annotate prompt embeds the session's async-renamed title, so record and replay diverged by construction — the proxy masks that line with the HOSTPORT/MSGCOUNT family, and the deeper fix stays open in #331. The corpus re-anchored on the exact bytes: eleven replay legs green, locally and on CI, each under its own boot, stamped at `promptAnchor d3757708405049ee`.

### 0.2.31 — 2026-11-07 · children are born loadable: the birth itself is the fix (#319 part 2)

**The third guarantee the chair demanded is now structural, not procedural.** A continuation child is
created with a STATE-only seed — no content event can occupy surface[0] any more — and its TOC arrives
**as the child's first authored turn**, exactly where every loadable session's first content has always
sat: inside an open turn, after the kernel's own recorded header. The #314 writer/validator deadlock is
structurally impossible for children born on this release, and the proof is a replayed journey, not a
claim: CI run 42346969885 turned the whole eleven-leg acceptance green **including the `reload` leg** —
a child that ran real turns, whose host was reaped and relaunched, cold-loads and renders its history
on a fresh process, opened by identity, asserted.

**What the release path measured along the way** (each fact now folded or documented where the next
host re-anchor will need it): the registry-built host serializes `body.messages` as pre-encoded strings
while linked builds send objects — a wire-shape fold; the harness namespace rides the continuation notice
in TWO spellings (`[dev2/001]` and the `rules/<uuid>/dev2/001-…md` hint path) — RULENS-BLIND, per the
TZ law that one fact must be blind to every spelling; a journal captures only what FIRED, so child-turn
entries exist only when the recording run awaited the round-trip. The birth notice carries its first-turn
discipline line (acknowledge briefly, wait for the human, no unprompted tool work) — and the budget gates
now measure the BUILT event, not a pre-append draft. The lease law, measured twice on the enrich leg:
no mid-process release point is safe for a handle a browser view may bind to, so the birth lease mirrors
the SDK server's sessions map and lives with the process. Children that are still unopenable from before
this release stay covered by the self-check and `/chapters-restore` (#320, #321); in-place healing of
those three sessions remains the upstream option (d) it was.

### 0.2.30 — 2026-11-05 · silent traps end: the reload self-check speaks, and /chapters-restore opens what the host can't (#319)

**Two of the three guarantees the chair demanded after the #314 corruption saga, shipped.** Every continuation child now checks its own event stream against a transcription of the host's fold rule at its FIRST completed turn — and when the check predicts the host's cold load would refuse the log, it says so the moment it becomes true: one stderr+logger warning naming the offending seq, the consequence (this session will NOT reopen after a restart) and the action (continue or restore first), plus one registry fact surfaced by /chapters-status. The transcription is not trusted on faith: its unit row runs the SAME fixtures through the host's own exported validator and asserts agreement both directions — if the vendor rule moves, CI reddens. And the door for sessions the host can no longer open exists: `/chapters-restore <id> [dry-run|apply]` decodes the durable log raw (the host's loader is the refusing party, so the repair path bypasses it — the same frame-per-flush technique the repair CLI proved on the maintainer's real bytes), re-derives the archive through the same runRepair core, and creates a continuation through the same single birth site every door shares. Dry-run is the default; ids are never guessed; foreign-project targets are refused with both paths named; the budget gate refuses with numbers and points at the root-continuation alternative. Measured before shipping: all four of the maintainer's corrupted children decode clean (589/2,923/62/3,278 events, zero skipped), and the predicate predicted the poison at exactly the four measured seqs — 16, 11, 14, 17. The invariant amendment (children born with an EMPTY seed — part 2, the last guarantee) is documented in AGENTS and site §5 ahead of its code, gated by the reload leg that ships in this release: today it skips loudly for want of a tape; when recorded, it fails as the bug is expected to fail; when part 2 lands, its unexpected pass reddens CI until the annotation retires. The vendor's two-line option-(d) relaxation remains the only path that reopens the ORIGINAL four sessions as themselves — packet with impossibility proof delivered.
### 0.2.29 — 2026-11-05 · the tripwire for the seeded-child load deadlock (#314)

**The corrupt-session saga's shipped artifact is a guard, not a behavior change — and that is the honest shape of a fix whose real home is in the host.** The maintainer's four `ch-` children were refused by the host's own v4 validator: the engine records the first-request header as a mid-surface `system/message`, and `foldSurface` admits that event only as the protected first head — writer and validator, both host code, deadlock every plugin-seeded child against its next restart. The durable logs were byte-perfect; the knowledge re-derived (29 chapters for the newest child, 647 for the never-watched one, journalled and reversible). What this release ships: a **drift row that runs the host's own reader** (`assertReleasedV4Relationships`, devDependency at the live line) with our production notice bytes — EVIDENCE pins today's exact refusal, CONTROL proves the fixture real, and a `todo` WISH row is green ONLY when the host adopts the first-`system/message`-as-head relaxation (its option (d), proven on all four real logs in a throwaway patch, 4/4 re-validating with the healthy parent unchanged). The day that host change lands, this suite announces it from both directions and the sessions reopen with no migration. `docs/contract.md` carries the full measured rule, the two overloaded-error gotchas, and the flip procedure.
### 0.2.28 — 2026-11-05 · hand-off into an empty composer; tooltips of the app's own

**The chair's live-use triple, closed as one polish.** The click-to-edit hand-off now fires **only when the chat input is empty** — type mid-sentence and the bar refuses visibly: the tooltip changes to name the precondition (*clear the existing prompt first*), the click says so on the bar instead of appending, and the journey leg counts the prompt's head in the real DOM to prove it arrives **exactly once** (#309). The row's tooltip rides the host's own themed tooltip seat (`withTooltip`/`nativeTitle`: host bubble where present, native only where absent, never both), so the bar looks like the app it lives in, and the collapse glyph folds **down** (▾) the way the gesture moves. Two probe lessons are recorded with the fix because both were measured, not guessed: the composer must be identified by the host's own `data-composer-input` attribute — never `first()` over a shared selector, the trap our own spec comment documents and the production code walked into anyway — and a replay of an unbuilt dock proves nothing (#215's stale-copy lesson, repeated against this machine and ended by a `grep -c` ritual).

### 0.2.27 — 2026-11-05 · the boot that releases dead claims; the belt that stops asking

**The spam that ended the saga was a claim whose generation had died.** The boundary fired, the row was marked `analyzing`, the server restarted mid-generation — and the durable claim outlived the process that owned it, so every bar on the plane polled a question that would never be answered: seventeen history-node pairs a turn, ten seconds apart, measured in the maintainer's own session log. The fix applies the reservation rule to the prompt row — **boot releases claims it cannot own** (`analyzing` alone → resting with a null turnSeq, `ready`/`failed` byte-untouched, the pass logged by count). And because cadence IS the litter (#193's own doctrine), the `analyzing` belt **backs off 10/20/40/60s**: eager for the first wait so short generations never notice, three pulls instead of twelve for slow ones — and the armed loop keeps its flat 10s by design, because a stalled round is worse than any cadence. An integration row runs the boot loop over the real store machinery; every rig leg-boot keeps exercising the no-op path on every push. The diagnosis trail is kept because the first theory (per-step edge kicks) was wrong — the timestamps showed a metronome behind a zombie, not a pulse.

### 0.2.26 — 2026-11-04 · the goal-edit fact in its one allowed slot; GOAL: needs a goal

**From one question — "why is that message in my bar?" — a two-layer fix.** The badge beside the label was a second message in a row built for one: it overflowed top and bottom and clipped the composer. A goal-edit offer now REPLACES the label text — `Goal edit — run it yourself` — and the second message (span, CSS, all) is deleted with a pin forbidding its return. And the badge was showing at all because the model stamped `GOAL:` on an ordinary step whose prose merely *sounded* like a purpose ending; the prefix is now legal only when the session's goal block names an ACTIVE goal, with the live mis-stamp ("…to close out this release cycle", no goal) quoted inside the generation rule as the forbidden shape. Tapes honored up front (both aux-carrying legs re-distilled, three prompt-family legs green, stamp on the replay), and the protocol suite's own literal-integrity guard caught a stray backtick in the new sentence before the build could.

### 0.2.25 — 2026-11-04 · the bar's interaction polish, and the rig grows eyes### 0.2.25 — 2026-11-04 · the bar's interaction polish, and the rig grows eyes

**Two changes, both from using the feature for real.** #295: the collapse control moved out of the expanded reading pane (where it overlaid the prompt text — "clicking one clicks the other") into the bar's own action row, and a successful send-to-composer now folds the bar back to one line in the same gesture — while a *refused* handoff deliberately stays open so its explanation is readable. #276: the acceptance chain gains a tenth model-free leg, `prompt-revival`, which manufactures #272's exact state — a stale persisted `off` mirror over a `ready` row — reloads, and requires both the visible bar and the dock's wire-answer receipt. The rig's structural blind spot (every boot starts with empty localStorage, so the persisted-off class could never be browser-tested) is closed: the leg reddens with the veto's own symptom if that class ever returns, proven by mutation. Its trail — including the missing `openApp()` that wasted two records and the machine's real inotify exhaustion — is recorded in the PR rather than smoothed over, per house rule.

### 0.2.24 — 2026-11-04 · a run retires its offer; the ✕ finally means "this session"### 0.2.24 — 2026-11-04 · a run retires its offer; the ✕ finally means "this session"

**Two lessons from the maintainer's hands-on testing, shipped together.** #289: an offer whose exact words later arrived as a human turn HAS RUN — it is never served again. The durable row is the truth, and a row that keeps offering a step that already happened is a bar lying by omission; the state read now renders delivered offers resting and `runNow` refuses-and-retires them, all decided by byte-exact comparison against the log — no model call, no similarity guess. #291: the bar's ✕ said "for this session" while executing the plane-wide `off` verb — one exploratory click cleared `prompt.model` for EVERY session, and the resulting silence (door healthy, skipping by its own named guard) took a forensic settings-row comparison across two verified reads to unmask. The dock now runs a purpose-built `off-session` (model untouched — asserted as an invariant), and the plane-wide `off` says PLANE-WIDE in its own reply. Scope honesty is a contract, not a caption: labels, replies, and verbs must agree, because users trust the label.

### 0.2.23 — 2026-11-03 · suggestions must be FORWARD; the bar learns to fold and to wait

**The offer names a step that has not begun — never a mirror of in-flight work.** #279: the live-quality check that confirmed #273's addressee fix caught a residual failure mode on its own worst case — a mid-task session got back a restatement of the task ("Create the #273 echo-adjacency issue and run the pre-change sampler" — the issue was filed; the sampler was running). Reproduced n=2, then the rule grew a FORWARD clause with the mid-task remedy (the step *after* the task lands — its verification, its follow-up — or a different line of work the state plainly calls for) and the reproduced failure pinned verbatim inside it, the #273 counter-example untouched. The prompt leg's tape was re-distilled as planned this time (the aux request embeds the rule text — the lesson was paid for once), both prompt legs replayed model-free green, and the post-change live sampler answered three sessions with three not-yet-begun steps. One cost stated: the input floor grows with every pinned counter-example (worst-case session at 3,579 of 4,000 chars); the drop-ladder absorbs it and a rule-compression pass is the natural companion if it keeps climbing.

**Also in this release: the first chair-driven polish of the bar (#282).** Tooltips name the click per state (expand while collapsed, send-to-composer while expanded); the expanded pane gains a corner collapse control that folds without losing the offer; and **a turn start — Run, autorun, or your own prompt — clears the stale offer and shows "Agent is running"**, because acting on an obsolete suggestion is how a bar lies. Landing it exposed that three render-folds treated an *absent* running signal as running (`running ?? true`, benign while the flag was decorative) — fatal under clear-on-run for non-publishing hosts; every fold is now strict (`running === true`, #221's doctrine extended), and a source-pinned row forbids the loose form's return. The §28 composer-handoff caveat is superseded by measurement: the maintainer's live use and the rig's fresh draft dump both confirm the write reaches the composer.

**And the double-Click finding (#285): a successful `Run` now consumes its offer.** The maintainer's test — hitting Run twice on one suggestion, producing two identical turns — exposed that the run command submitted without retiring: the durable row kept `status: ready`, so every pull re-served a step that had already run. #282's running-edge clear could not cover this host (0.2.0-rc.2 publishes no running signal to docks, #221), so the fix is deterministic at three layers: `runNow` mutates the row to the resting vocabulary the moment it submits (server truth for every tab and mount), the clicking dock folds the running line locally (the click authored the turn — knowledge, not a signal guess), and every polled answer retires that flag (wire supreme — an edgeless host can never be stranded in "Agent is running"). The self-proving test: click Run twice; the second click has nothing left to run.

### 0.2.22 — 2026-11-03 · the bar revives; suggestions speak to the worker

**Two fixes to the Suggested Next Step bar, one in its transport, one in its voice.** #272: the bar could mount, see its composer verbs, and then stay silent *forever* — a pre-enable `off` reply, persisted to localStorage by #251, kept vetoing the mount pull that #208's own comment promised a page reload would revive. The veto now distinguishes an off the page OBSERVED (still terminal, per #208) from an off carried across a reload from disk (pays exactly one revival pull — the sentence the file always promised). Every link of the causal chain was measured before the one-line decision changed; the rig cannot catch this class because no Playwright boot ever has a dirty localStorage, and [#276](https://github.com/fractalsynapse/dsh-chapters/issues/276) closes that leg-gap at the browser layer. #273: the maintainer's rule, encoded verbatim — whatever the bar suggests may contain anything, but it must be a message the WORKER MODEL can act on; the worker-actionability test sits in the generation rules next to the live failure that proved the old wording gameable. The prompt leg's tape was re-distilled as the rules changed (CI's own `MISS` caught a claim this release-line has learned to distrust), and the full nine-leg chain replays green on it.

### 0.2.21 — 2026-11-03 · `/chapters-remove`: bad bytes leave the memory — and the home is `fractalsynapse`

The failure this ships against is human and precise: a prompt meant for another project, typed into
this project's session. The contaminated turns archive, and from that boundary on **every** derived
surface — TOC notices, index shards, `chapters_search`, enrichment — carries the wrong project's
context. Repair (#60) supersedes damage and keeps the bytes; nothing before this release could
remove contamination for real. The maintainer's decision moved the guidance with the feature: the
store is append-only **toward damage**, and the one sanctioned deletion is operator removal of
**bad data**. *Bad bytes leave the memory; the log is what lets you admit you were wrong.*

`/chapters-remove` (operator-only, dry-run by default — the human made the mistake, the human pulls
the trigger): `list` shows exactly the TOC a child would be seeded with, ids included; `find`
searches the pool (or the local store when unlinked) and maps hits to removable ids; the dry-run
prints the deletion set by file and byte plus the dangling report — surviving chapters that still
cite the doomed file, the operator's "does the referrer stay?" list; `apply` journals under
`<tree>/removals/` **before** the first unlink, deletes chapter + orphaned artifacts + plan docs
from store AND mirror (shared content-addressed blobs survive — orphan math), flips the registry
record to a `status: 'removed'` stub that holds the watermark so no auto-archive moment can
re-capture the poisoned span, and pushes through the plane scheduler; `report` reads the
missing-access ledger; `restore <journal-id>` RE-DERIVES the span from the durable log through the
same save core every door uses — a new number, byte-identical content, `repairs[].class =
operator-restore`. The durable log is never touched; already-seeded child TOCs keep their recorded
text (their dead citations are reported, not rewritten); git history of the pool may retain bytes —
accepted, in the maintainer's words. Scope limit stated rather than hidden: v1 is single-machine
correct — #256 carries cross-machine tombstones.

Two defects surfaced by building it, both fixed here. **`docs/architecture.md` had been truncated
to a 20-byte self-referential stub** by commit `638c3bc` (#76) eleven days earlier — every AGENTS.md
pointer into it had been pointing at nothing; restored from `4d08eef`. And the index's stale-shard
cleanup compared bare slugs against `*.md` filenames — matched nothing — so every *unchanged* sync
pass **deleted all topic shards**, while manifest pruning never flipped `changed` and a shrinking
corpus rebuilt nothing. One filename-correct sweep now runs on both branches, and pruning is a
change. The registry's zod schema, meanwhile, was silently STRIPPING `status`, `supersededBy` and
`repairs` on parse — repair provenance rode that hole; all four fields round-trip now and a
source-shape gate (`one-predicate.test.ts`) makes a second status predicate anywhere in `src/` a
red build.

The prompt-byte anchor moved by exactly ONE token — the new command catalog `description` — and no
recorded request byte changed: tape prefixes carry messages, not command text. The nine-leg
acceptance chain replayed green on the untouched corpus and the stamp was re-taken on that
measurement; zero re-records. Deterministic: 1,431 rows, both typechecks, the coverage gate cleared at 85.04% branches.

### 0.2.16 — 2026-11-02 · a page reload costs zero chapters-prompt commands

The drumbeat was already gone — the maintainer's own live log: 5 pulls in 8 hours, every one tied to something real (turn-end confirms, mount discovery after reloads). But their rule is absolute and they chose the strictest policy by name: **two reloads producing two visible `state` nodes still reads as the same problem from the chair.** The last-known state lived only in memory; now it persists per session in localStorage (`dsh.chapters.promptState.<id>` — the host's own namespacing convention), written through by every honest reply and by the off button. A cold tab renders the last offer with ZERO commands. Reads are shape-validated, bounded to the newest 50 sessions, and silent-fallback on private-mode/quota failure; freshness semantics are unchanged — turn boundaries still refresh through the pulse paths that exist. First-ever visit to a session still discovers once: nothing invents state from nothing.

### 0.2.15 — 2026-11-02 · clicking the prompt now fills the composer; suggestions direct the model

**The draftRev story, finally true.** For six runs we carried a note blaming "the host" for refusing plugin writes to the composer. Bisection inside the rig's own browser settled it: `captureInsertion()` returns a complete span, yet `insertText(text, span)` still reads `span.draftRev` off `undefined` one line later when called from a dock on this build — the second argument does not survive the slot-prop bridge (and our very first attempt had passed no span at all). The gesture now tries the contract call, falls back to `setDraft` (one argument, reachable), and verifies the words actually landed — in the editor or the persisted store — before claiming anything. The acceptance leg's own dump shows the composer holding the offer after two clicks: **edit-before-send works end-to-end**. When both attempts honestly fail, the offer goes to the CLIPBOARD with a note saying so — paste, edit, send. Silence remains the forbidden outcome.

**Suggestions speak to the model, not to you** (#243, the maintainer's product correction): *"we can direct the model, not get a second opinion on what we need to do as a user."* The reply rule now demands a directive the human would type ('run the tests', 'fix the flake in X first') and forbids advice to the user ('you should consider…'). Model-facing bytes changed, so the prompt leg's tape was re-recorded per the corpus rule — replay green against the fresh recording.

### 0.2.14 — 2026-11-01 · enabling lights the bar; `suggest` puts its answer ON the bar

The maintainer turned prompt suggestions back on (18:16) and nothing appeared — correct per schedule, terrible per experience: with the ambient clock gone by default (0.2.12), no pull existed to carry the news until a page reload. And `/chapters-prompt suggest` was still printing a fenced block asking a human to copy the offer into the composer by hand — an affordance dead since the ghost chip was removed. Both command paths now act instead of advise:

- **`model <spec>` writes the row + mirrors the record for the calling session** — the bar appears immediately where push exists; pull hosts converge at their next mount.
- **`suggest` lands its answer on the bar** through the same row+mirror path the turn-end runner uses (`turnSeq: null` marks a manual suggestion — the loop's own gate refuses to fire on it, so Run stays the only way an offer becomes a turn). The reply quotes the first line and names where it landed.

Rows pin both paths; the fence-contract row rewritten for the new shape. Plane 1,373/1,373; nine-leg acceptance green on PR #240.

### 0.2.13 — 2026-11-01 · the expanded prompt card reads like a card

The maintainer, on 0.2.12 with suggestions back on: clicking a generated prompt displayed *"illegible text that has one character and whitespace per line."* The bug was six releases old and lived in our own CSS: the bar is a flex row and the text button carried `flex:1` — whose basis computes to AUTO, sized from content. Collapsed (single line) that reads fine; **expanded**, the tall multi-line block squeezed toward its minimum width while glyph/label/actions held their ground, and aggressive word-shredding finished the job. One character per line, exactly as reported.

Now the expanded offer spans the full card width with normal wrapping, caps at 9rem with an internal scrollbar (their requested shape: *"maximum height… with a scrollbar so it does not cover the entire screen"*), and sits on the opaque menu-token background like the goal bar's family. The collapsed row keeps the full text as hover title — reading without expanding. Injecting into the chat input remains blocked by the host's own defect (#126/#162: programmatic composer writes throw `draftRev` identically on 0.2.0-rc.2 and 0.2.1); Run submits the offer directly, which works today. A DOM-shape row pins all three rules so no future restyle can re-squeeze the card.

### 0.2.12 — 2026-11-01 · the ambient clock is gone — zero repeated chapters-prompt executions by default

The seventh attempt, and this time the maintainer's own live log named the culprit: after 0.2.11 installed correctly (parity clean), the pull gaps moved from exact 10.0s to **exact 60.0s**. My #221 "quiet heartbeat" WAS the drumbeat they stepped away from and came back to. Six attempts had re-PACED the clock; none removed it. Their rule is now the shipped default: **never repeated chapters-prompt executions in a session.**

- **No ambient clock by default:** `QUIET_POLL_MS` ships at zero, config-gated by `promptQuietHeartbeatSec` (default 0). The value rides every state reply (`heartbeat: Ns`) so the client schedule IS the server setting. Staleness alone never pulls. What remains are sanctioned moments only: mount discovery once per page load, the turn-end pulse, visibility edges, forced confirms, and an active cadence ONLY while autorun is armed — the one state where offers change without a human action. A simulation row proves zero ambient pulls/hour where the old code did 60.
- **Mount discovery decoupled from the schedule:** removing the clock had also removed the one pull that tells the bar the feature exists — the rig's prompt leg caught it four-for-four before release. Discovery is now a first-class sanction, pinned by a source-shape row so no future cadence edit can silently re-gate it behind a timer.
- **The expanded recommendation renders as an opaque card** that grows with its content (their report: an offer on "a transparent background right over the bar, impossible to read"); the collapsed row carries the full text as hover title, the goal bar's own pattern. Second click drafts into the composer via the existing verified path.
- **Anchored doors ride along (#221):** `/chapters-continue [messageSeq]` archives through the clicked message's turn; the button resolves its messageId through the new `/chapters-anchor` RPC; out-of-range anchors refuse with numbers.

Host note for anyone who WANTS a freshness heartbeat: set `promptQuietHeartbeatSec` in the plugin config — it must be asked for now, never assumed.

### 0.2.11 — 2026-11-01 · the silence speaks; and environments match or the build says so

**Why no suggestion ever arrived (#225):** the maintainer's live system settled it from disk — 349 completed turns in one session's log, and the plugin registry held **zero rows**: the runner never persisted a verdict, not even the claim that precedes a model call. Every gate that could explain that (model unset, eligibility, an exception at the boundary) logged through channels nobody reads on a long-lived host. Now: the door prints its **first-boundary verdict per session on stderr** — model, origin, transport, named at the moment it first sees `turn/end` — and `/chapters-status` gained a **prompt-plane block**: effective model + source, push-vs-pull transport, boundaries sighted this process, and THIS session's last persisted row. "Why is there no suggestion?" is one command wide, answered by facts instead of archaeology. The root cause stays open under #225 with the candidate list narrowed by these witnesses.

**Environment parity as a standing check (#228):** the order — test and development environments must ALWAYS match the local one — was bought with an incident: two harnesses run on the maintainer's box (their GUI: a root-owned long-lived server; this dev session: restarted per change), and the plugin copy the first loads lagged ~ten releases, so fixes proven in one environment read as failures in the other. `scripts/check-env-parity.mjs` reports repo version / rig pin / live host trees / every installed profile copy and **exits nonzero on drift** (mutation-checked); CI runs it as a named job; AGENTS.md makes it part of shipping any fix a human is living with. Restarting servers on an old copy is the release, not an afterthought.

### 0.2.10 — 2026-11-01 · the pull floor stops drumming; doors anchor at the clicked message

Measured on the maintainer's live system from disk: one session's log held **158 `chapters-prompt` state pulls at exact 10.0-second
intervals** across 349 turns — including while idle. The cause was a conservative default with no brake: hosts that publish no usable
`running` signal (the pinned 0.2.0-rc.2 among them) left `running ?? true` pinning the bar into its FAST clock forever. Every earlier
pacing fix keyed off turn edges that never fire on such hosts, and the push transport cannot cover them either (`appendPluginRecord`
is absent below 0.2.1). Now: unknown-running is unknown, not running — the fast clock serves only real work (generation in flight or
an armed loop), and the host's own `turnBoundary` projection supplies a turn-end pulse that costs nothing and works everywhere
projections do. One sanctioned follow-up per completed turn; a schedule-simulation row proves ≤61 pulls an hour where the old code
did 360.

**Doors anchor at the message you clicked (#221):** `/chapters-continue [messageSeq] [title]` archives through the last completed turn
at or before that seq — clicking Continue on an earlier assistant message finally means what it says. The button resolves the clicked
row's messageId to its durable seq through a plugin-private RPC; out-of-range anchors refuse with the numbers; title-only invocations
are byte-identical to before. Resolution failure falls back to end-of-session behavior, never to a guess.

**The parity rule (#221):** the rig matched host *versions* but never counted pulls over a long session or clicked a non-final
message — both shapes are standing guards now. The corpus re-stamped for the changed door hints; eight legs replay green, and the
one leg that failed was proved failing on the pre-change baseline and filed separately (#222), not carried silently.

### 0.2.9 — 2026-10-31 · ZERO chapters-prompt nodes on hosts 0.2.1+

The maintainer's report, verbatim: *"10 chapters-prompt calls in a row after I submitted my first instruction — I think they even
appeared before the original message. chapters-prompt isn't even on. Our testing should have caught this."* It did not, and the reason
is now a recorded fact: the acceptance rig pins host 0.2.0-rc.2 while the maintainer runs 0.2.1-rc.5, and every one of these noise
sources lives in the delta. The fix is structural, not pacing: **the bar stops issuing commands entirely** where the host allows.

**The push transport, completed (#194 + #218):** on hosts with `appendPluginRecord` (0.2.1+ — server-side PROVEN live by the spike),
the bar's state rides durable plugin records + a host projection, the same mechanism the goal bar uses. The projection carries REAL
zod schemas now — the duck-typed `{parse}` shapes were an unverified risk on the client wire validation path, the one hop this
transport exists to provide.

**Birth records:** the session/event listener appends an `idle` record on a session's first event — a new chat's first mount reads
a PUSHED value, and the "before the original message" discovery node cannot happen.

**The state mirror:** the state verb, after serving a pull, mirrors its answer into a record (the caller's live session is in the
invocation) — discovery pulls self-extinguish: the first pull on an old session writes the record every later mount reads from the
projection.

**A 5-minute dead-push heartbeat, not a 20s confirm:** a 20s confirm fired mid-turn before the turn's record could exist (turns
outlast 20s) — confirm spam wearing a safety hat. 5 minutes: a healthy push cancels it every turn; only a push silent for a whole
5 minutes pulls once.

Pull mode (0.2.0 hosts, or a writer-dead 0.2.1) keeps the debounced+floored floor from 0.2.8, unchanged. The rig's move to the
maintainer's host version is the immediate follow-up — the spike has the install, the three schema differences are measured, and
the corpus re-record is the gate's decision, not ours.

### 0.2.8 — 2026-10-31 · the dock stops talking over itself

Three live reports from the maintainer's upgraded host, each measured to its mechanism before any code moved:

**The spam (#211).** "We are getting a chapters-prompt command call after every tool call and thinking. This is REALLY
BAD!!!" — with the paste to prove it: a wall of `suggested next step: idle` state nodes between their messages. Their
host publishes the `running` signal at **step** granularity (every tool call, every thinking block flickers it), and
the 0.2.5 idle-edge kick pulled on every flicker — each pull a rendered history node, all of it waste, because the
server's suggestion row changes ONLY at turn boundaries. The kick is now **debounced and rate-floored**: a falling
edge schedules its pull 2s out (15s floor since the last pull — a failed pull counts, it is still a node) and a rising
edge cancels it. Step flicker coalesces to zero pulls; a real turn end pulls exactly once. Hosts that publish no
signal keep the documented cadence fallback.

**The tooltips (#210).** "The hoverover tooltips are covered by the main chat input container." The goal bar — same
dock strip, same seat — renders its tooltips `portal side="bottom" delayMs={500}` and is not covered; ours omitted
`portal` because the 0.1.5-era compile-time types rejected it at the overload while the runtime host always accepted
it. The recipe is now one pinned function, field for field the goal bar's, with a native-`title` fallback where the
seat is absent.

**The margin (#212).** "The steered prompt I just entered went under the prompt bar a little bit." The dock width now
matches the goal bar's module term for term — including the two side-clearance insets we omitted — so the card sits in
the strip's standard band.

And **#208**, already on staging: an unset-model plane costs **one discovery pull per page load, total**, and a known
`off` is terminal — not relevant, not visible. Revival is a page reload, and the enabling commands say so.

### 0.2.7 — 2026-10-30 · activating a session costs zero command runs

`0.2.5` paced the bar's poll; the maintainer's next report named the louder half: *"every time I navigate away from a
session and come back another `chapters-prompt` command runs… It should generate or run after the turn ends, not when
you activate a session."* The mechanism was the remount: the dock component remounts on every SPA navigation, and its
mount effect pulled `/chapters-prompt state` unconditionally — one rendered history-node pair per activation, however
recently the same truth had been read. (For precision: activation never *generated* — generation is the server runner
at `turn/end` — but a read that lands as a visible node per navigation was the litter.)

That sentence is now the literal schedule, as pure tested decisions in the module that holds every bar decision:

- **A module-level per-session cache** survives navigation; mounting renders from it with **zero invocations**, folded
  through the same reducer the live path uses. A page reload pays exactly one honest pull.
- **A mount pulls only when the cache cannot be trusted**: absent, older than the quiet interval (the staleness guard
  is what keeps Run honest — clicking a stale offer would submit the row's newer text while showing the old),
  `analyzing`, or `armed`. A fresh cached `off` renders hidden for free; a stale one is revisitable, so
  `/chapters-prompt on` remains discoverable without a reload.
- **Where the host publishes the running edge, a stable disarmed bar keeps no clock at all** — the idle edge IS the
  schedule (a turn ending is the moment an offer is born), and the bar's own actions are their own invocations.
  Analyzing and armed keep the 10s belt: a generation completing fires no edge, and a missed edge must not stall a
  loop. Hosts without the signal keep the `0.2.5` cadence unchanged — the fallback is automatic.
- The Off button writes the cache (a remount never resurrects a dismissed bar), and every honest reply feeds it.

The steady-state ledger on an edge-published host: **navigate = 0 runs · return after >60s = 1 guarded pull · turn
ends = 1 pull · Run/Autorun/Off = their own commands.** Both bar legs replayed green in Chromium on the new schedule;
the staleness guard is mutation-checked. This is the pull transport's correct end state; #194 (push transport, host
0.2.1+) retires even the guarded pulls when adopted.

### 0.2.6 — 2026-10-30 · the objective rides whole

A one-line correctness patch, found by auditing our own shipped claims against the code. `0.2.4` documented the goal
directive as carrying the objective **whole** — and `goalDirectiveOf` was still slicing it at 600 characters. Real
objectives exceed that (this repo's own long-running session operated under a ~1,200-char one), so the suggestion
director was steering against **half an objective**: the exact silent-truncation class the zero-truncation invariant
exists to forbid, hiding in the one protected block that never faces the drop ladder.

The fix is the deletion of the slice. Size remains the assembly's job and it already does it: the goal block is
protected, and a protected set that cannot fit **refuses with the numbers** — a refusal the bar shows, never a
directive quietly cut in half. Red-first row: a ~1,280-char objective must appear verbatim and complete; it fails on
the slice and passes on its removal. The goal-free branch of the directive is byte-identical, so no tape moved —
proven by the `prompt` leg replaying green, not assumed.

### 0.2.5 — 2026-10-30 · the bar stops littering your history

A patch with one job. After `0.2.4` the maintainer found session history "littered with multiple `chapters-prompt`
runs, one right after another" — and the mechanism was measured, not guessed: the Suggested Next Step bar talks to its
server through `remote.commands.execute('/chapters-prompt state')`, and the host records **every** command execution as
a `command/run` + `command/done` lifecycle pair that the web UI renders as a history node (`recordInput: false` hides
only the args; no quiet-invocation mode exists on that wire). The bar's unconditional 10-second keep-poll was therefore
writing ~360 visible nodes an hour into every bar-enabled session. The command was never "back" — the bar IS the
surface; its transport was just audible.

**The cadence is now a decision, not an interval** — a pure function in the module that holds every other bar decision,
with a row per arm and a mutation check behind it:

- **10s only while state can plausibly change**: a generation is `analyzing`, autorun is `armed`, or the host says a
  turn is `running`,
- **60s while stable** — an offer on screen changes only at the next turn boundary,
- **zero pulls in a hidden tab** while quiet — a background session writes no history at all — but an **armed** loop
  never pauses for a hidden tab, because walking away from a running loop is the point of autorun,
- **the idle edge pulls immediately** (a turn ending is exactly when a new offer is born), and so does the tab
  returning to the foreground — freshness where it matters *improved* while volume dropped ~6×,
- hosts that publish no running signal keep the old 10s behavior, unchanged.

The structural fix is filed and host-gated (#194): the host's push transport (`appendPluginRecord` + projections) makes
the steady state produce **zero** command executions — measured absent from the pinned host `0.2.0-rc.2` and present in
`0.2.1-rc.2`, so it waits on a host-pin bump with feature detection and pull fallback. The contract's old "0.2.x-only"
claim is corrected to 0.2.1+ with the tag evidence in this release's docs.

Corpus note: client-only — the prompt anchor did not move (`18d634dc4172a389`), the lib digest is identical to 0.2.4's,
and the nine-leg acceptance re-ran green on the fix (one `enrich` boot-ceiling flake on the first pass, proven a runner
flake by a green local replay and a green rerun).

### 0.2.4 — 2026-10-30 · the suggestion director stopped flying blind

`0.2.3` shipped the operating surfaces; this patch makes the model behind the Suggested Next Step bar actually
competent to lead — the maintainer's verdict on the old input was that the feature was "pretty much useless", and the
fix is #188 in full:

**The director reads the session's memory now.** The suggestion input became: the goal directive with the objective
WHOLE (the old 600-character slice was itself a truncation), the active plan, the core rules — rendered by the same
builder a rebuilt head uses, so director and worker can never serve under different rule sets — every chapter on the
**ancestor path** as title + **detailed** summary + **every plot line** (extracted deterministically from the archived
bytes, zero model tokens), and the last turn whole. A continuation mid-goal inherits its lineage instead of an empty
history; an ignorant director leading a stupid worker was the failure mode, and history is the cure.

**Zero truncation is an invariant.** The 500-character per-message slices are gone — a sliced message is a
hallucination invite. Over budget, the OLDEST chapter drops first, announced in the input itself, until the history
fits; the protected set never slices, and when it alone cannot fit the suggestion **refuses with the numbers** rather
than sending a starved assembly. Enrichment's output clamp went loud in the same spirit (` …[truncated]`, inside the
cap), and its summaries are now contracts: decisions, findings, state changes, open threads — the summary IS a
chapter's guidance value for this reader.

**The caps follow the model.** `promptMaxChars` 240 → **4096** (a cap that cannot carry a paragraph cannot carry an
instruction). The context budget derives from the selected model's REAL window — `contextWindow × promptContextRatio
(default 0.5) × 4 chars/token`: a 32K model and a 1M model get budgets 30× apart from one rule — and
`/chapters-prompt model <id> [maxChars] [contextChars]` pins explicit numbers beside the model, with
`/chapters-prompt state` reporting every effective value **and its source**.

**The budget never cuts off a goal.** `promptMaxRounds` governs open-ended iteration only; while a goal is active or
paused the pursuit is bounded by the goal's lifecycle, and `blocked` now disarms autorun exactly like `complete` —
server and client stop together, mutation-checked on both planes.

Corpus note: the prompt-byte anchor did **not** move (no command or tool description changed), so only the two legs
whose aux bytes changed — `prompt` (new assembly) and `enrich` (detailed-summary contract) — were re-recorded, green
on the real provider, and the full nine-leg chain replayed `SF=0` locally and on CI's blocking acceptance job.

### 0.2.3 — 2026-10-30 · the model settings became usable: discover them, read what they govern, and watch all three work

A small release with one theme — the three model-driven activities (enrichment, rules mining, prompt suggestions)
went from *configurable* to *operable*, and the pipeline that guards them stopped having corners.

**`/chapters-models` (#173).** The three keys all take `provider/model` routes and nothing in the product said which
identifiers this host accepts. Now: providers → advertised models as paste-ready ids → one exact route's context
window and reasoning efforts, with each key's current value and its setter in the footer. Two honesty rules it never
drops: catalog membership is advisory (the host routes unlisted ids; an empty catalog means "no selection offered",
not "nothing works"), and unadvertised capabilities are reported absent, never guessed. It is also the first feature
to move the prompt-byte anchor — `corpus:check` refused at build time exactly as #157 designed, and the nine-leg
corpus was re-recorded against the new bytes rather than smuggled past the gate.

**`/chapters-rule view <id>` (#174).** `list` shows titles — the first sentence cut at 60 characters — so a mined rule
could never be read on the command surface, and `approve` asked for a verdict on unseen text. `view` renders one rule
completely: full body, identity, this machine's effective status, pin, and the session-tier warrant (`active`,
held-for-`REVIEW`, and `basis: stated` vs `inferred` — with the caveat that an inferred rule is the model's, never
yours). A registry-only rule whose file hasn't synced says so instead of rendering an empty body.

**All three activities verified live (#175).** A new live-class leg runs against the real provider and asserts durable
artifacts: a mined rule with an honest `stated` basis (the quote gate checked the model's quote against human bytes
only), enrichment frontmatter written by a real completion with the verbatim body byte-identical, `view` reading the
mined rule back in full through the durable log, and a `/chapters-models`-printed identifier surviving the round trip
into the enrichment setter. The leg is excluded from the model-free acceptance chain by design, and every claim says
which class covers it.

**The suite corpus stopped racing the machine (#178).** Its journey's turn count had been a function of model latency:
the spec's fork click cut live tool-rounds mid-flight, so recordings held dangling `tool_calls` tails (audit: 5 of 17
entries) that instant replay then outran — CI's msg-5/15/17 misses, each fixed layer revealing the next. The opening
turn is now single-round by construction, two matcher folds landed from CI's own miss-dump bytes (embedded
runtime/time-context injection residue, and an elapsed-duration fold that ate `assistant:` segments inside plot-note
excerpts), and time-context snapshots joined the presence-volatile drops. **The acceptance job is blocking again** —
#92 made it advisory "until its evidence landed"; the evidence landed, and the interim's cost was measured: a poisoned
corpus failed acceptance while the run-level conclusion still read `success`.

### 0.2.2 — 2026-10-29 · the stable channel gets relief back, and the release line learns to check itself

The stable of the `0.2.2-dev` line: everything in `0.2.2-dev.2` — relief restored for models under 65,536 tokens (the
`headroomTokens` realm fix) and compile deps equal to the pinned runtime — plus sixteen commits that made the pipeline
*verify* what it had been trusting. It publishes when the maintainer tags `0.2.2` on `main` (npm trusted publishing; the
tag must equal `package.json` — `0.2.2-dev.1` is the permanent record of what happens when it does not), and `latest`
then moves off `0.2.1`.

**The relief note speaks now (#152, #153).** The note a compaction pass leaves on the surface carries per-pass numbers —
shadowed nodes, tokens removed, what remains — and its `window` comes from the adapter rather than a config key that
never existed, so a note cannot state a context size that is not true.

**The corpus anchor measures the only bytes that matter (#156, #157).** `CORPUS_HOST` pins a digest of the
model-facing prompt bytes, `npm run corpus:check` runs in CI's blocking job, and a prompt drift fails the build instead
of silently invalidating nine tape legs. The build digest still moves for non-prompt changes — the advisory says so —
but only the prompt anchor gates.

**A live mechanism is bound by its invariants, never a tally (#154, #155).** The `heavy` leg asserts what relief must
do — shadowing decisions, surface state, the note's content — with its count demoted to a runaway guard. It is
live-class, so the model-free acceptance job names nine legs, not ten (#149), and every claim says which class covers it.

**A dead boot explains itself (#165, #166).** A rig boot that misses its announce window now fails with the child's own
log tail attached — and names an exhausted inotify watch budget when that is the cause — instead of a bare timeout that
reads like a plugin defect. The message is bounded, and the boot URL, which carries a session token, is never copied
into logs or CI annotations again.

**The docs retract what was wrong (#162, #163, #164, #142).** The composer draft refusal is recorded as measured —
identical on both host runtimes, `draftRev` living in `ui-commands` and not `ui-conversation`, a host bump *not* the path
to #126; `coverage:e2e` states what it can promise (a report, not a verdict; its ceilings stay untouched); and the
workflow gains the rule that a decision needing the human goes through `ask_user_question`, because a question in prose
never blocked a running goal.

### 0.2.2-dev.2 — 2026-10-28 · relief came back for 32K models, and a dead tag taught the release line a rule

Published on npm as `@treeseed/dsh-chapters@0.2.2-dev.2` (dist-tag `dev.2`; `latest` still `0.2.1`, correctly, because a
prerelease must not claim the default channel).

**The defect this fixes was a product failure, not a pipeline one.** `dsh-compaction-basic@0.2.0-rc.2` validates
`contextWindow − reservedCompletionTokens − headroomTokens` for each routed target and throws
`TargetPressureConfigError` when it is ≤ 0. Its default `headroomTokens` is 65,536 — a reservation sized for a routed
summarize call, which this plugin's engine never makes, because `summarize()` is overridden and deterministic. Our realm
never bounded it, so **every model under 65,536 tokens got relief as an exception instead of compaction** — and 32K is
this project's own stated hardware. The realm now sets `headroomTokens: 8192`, and a fixable configuration is reported as
a note on the diagnostics sink with an abstention rather than escaping as a crash, while provider failures still
propagate. Seven rows reproduced the throw the moment the repo began type-checking against the host it actually boots.

**Why nobody had seen it for two host minors:** the repo's `@deepseek-ai/*` devDependencies sat at `^0.1.5-rc.2` while the
e2e rig boots `0.2.0-rc.2`. Both halves are fixed together, because they are one delivery — the `0.1.5-rc.2` tarball
contains no `headroomTokens` key at all, so a realm that set it against the old types would simply fail config
validation. Guards now make the drift loud: compile deps must equal the lock's pin exactly (and the *installed* copy must
match too), and four one-off auxiliary `llm.stream` call sites stopped carrying `source.kind: 'plugin'`, which session
format v4 retired and host 0.2.x refuses at row admission.

**The release rule this branch earned.** `0.2.2-dev.1` is a **dead tag**: its bump commit moved `package.json` only, while
a row pins `PLUGIN_VERSION === pkg.version`, so the publish blocker failed it. A pushed tag is never moved or deleted, so
`dev.1` stays in place unreleased and `dev.2` supersedes it — and every version bump now moves `package.json`,
`src/version.ts`, and the lockfile's two version fields in a single commit. Catching that also required
merging `main` back into `staging` (the previous release had squashed in, leaving the branches divergent), which is why
the release line is verified to have `main` as an ancestor before a tag is pushed.

**What is deliberately not claimed.** The `heavy` leg — one turn outgrowing the window, relief converging in bounded
passes — is now a **live-provider** leg rather than a tape leg: six captures of one commit produced 5, 7, 12, 23 and 24
recorded requests, because once relief auto-continues the session the child does work the spec never asked for, so the
count belongs to the run. The model-free acceptance set is nine legs, all green. And that live leg currently **fails its
own bound**: 38 compaction passes where the leg asserts ≤ 30, on a pinned 32K window. So this release ships *"relief
neither throws nor crashes on a 32K window"*; it does **not** ship a browser-level claim that relief *converges* there.
That is tracked as #143, whose first criterion is per-pass numbers, and the bound is not being raised to make it green.

### 0.2.1 — 2026-10-24 · published; recorded here for completeness

On npm as `@treeseed/dsh-chapters@0.2.1` (`latest`). Follows 0.2.0 on the host-0.2.x line; the release records for the
behaviour it carries are the 0.2.0 entry below and the concepts pages it points to. This entry exists because the site is
the release record and had none for it — a gap found while writing the 0.2.2-dev.2 note.

### 0.2.0 — 2026-10-24 · the host-0.2.x line begins; declaration rows and format v4

First release on the `0.2.x` host line: preset **declaration rows** become the supported way a plugin ships its
composition, and session **format v4** retires the bare `kind: 'plugin'` message wrapper — a continuation notice must use
a producer-owned kind such as `plugin:dsh-chapters` or the host refuses it at row admission. Both facts were measured
before they were written down, and the drift rows in `tests/unit/host-seed-contract.test.ts` and
`tests/unit/preset-declaration.test.ts` are what keep them honest after a host upgrade. Published on npm as
`@treeseed/dsh-chapters@0.2.0`.

### 0.1.18 — 2026-10 · the preset became a row you can see, like the host's own

0.1.17 made the preset exist again; it did that by *registering* a declaration row from inside the
plugin's startup. That fixed the bug and left a smell: a preset nobody can see is a preset nobody can
manage. It was absent from the plugin list and the config editor, could not be disabled from a profile
patch, and the one thing that should be configuration — the composition itself — was TypeScript.

- **The preset is now a declaration row in our own bundle patch**: `preset-chapters`, in
  `cordis.patch.yml`, carrying the same `config` shape as `@deepseek-ai/dsh-agent-preset` rows
  (`id`/`name`/`description`/`order`/`plugins`). Like the host's `preset-standard` / `preset-ptc` it is
  a visible Loader entry — inspectable, overridable from your profile patch, disable-able with
  `disabled: true`.
- **Its row module is ours** (`@treeseed/dsh-chapters/preset`), mirroring the host's plugin line for
  line (`inject: ['agentPresets']`, `static [EntryGroup.key] = true` so child `!!js` expressions are
  preserved until the child that owns them activates, and `[Service.init]` **yielding** the registry
  disposer so Cordis owns the registration's lifetime), plus one addition: rows this host cannot
  import are dropped and named. Why not the host package directly is measured in the repo's
  `docs/contract.md`: an unresolvable row aborts the plugin tree of a host predating declaration rows,
  and `dsh.bundle.patch` as an array will not even parse past one — so the row rides the single string
  layer we already ship.
- **The lifetime lesson, because it is the subtle one**: registering from `apply()` and handing the
  disposer to `ctx.effect` *un-registered the preset the moment activation finished* — measured as
  `register()` reporting success while the roster came back without `chapters`. A row's own init is the
  only place with the right lifetime. (Same family as r35's apply-fiber trap on the storage domain.)
- **The boot line now says whether the ROWS are active**, not just whether the preset is declared:
  `preset "chapters" is in the host roster — 30 mounted rows all active`. Declared-and-unusable was the
  failure mode this release shipped into on the first try, and one line distinguishes them.
- `installChaptersPreset` and `compactionThresholdRatio` became **accepted-and-inert**, with the reason
  in the patch header: deleting a config key can make an existing profile patch fail to *parse*, and a
  bundle that will not mount is worse than a key that does nothing. The engine threshold is
  `thresholdRatio` on the preset's own realm row now, retuned where the host retunes its presets.
- **Verified by real boots of the packed artifact on three hosts**: 0.2.0-rc.2 → present, 30 rows all
  active, `dsh-tool-schedule` dropped (unpublished at that release); 0.2.1-alpha.4 → present, 31 rows,
  nothing dropped; 0.1.5-rc.1 (pre-floor) → **boots**, logs `this host cannot register preset
  declaration rows (before 0.2.0)`, tools keep working. And the drift gate grew to 16 rows, each
  confirmed to fail on the mutation it guards — ralph re-disabled, an extra pruner key, `toolFilter`
  restored, `{{cwd}}` restored, the durable id renamed.

### 0.1.17 — 2026-10 · the preset had to be *created*, not merely installed — and the old delivery broke the old host

Reported by a user: the plugin is installed, enabled, and running, and the `chapters` preset is simply not
there. Sessions that had chosen it refused to **open** (`agent-preset/not-found`) while their logs and
chapters sat intact — so the archive looked corrupted when what was missing was composition. Nothing
crashed to say so: the plugin boots, its tools register, Settings says "enabled and running".

- **Why it happened.** Hosts from 0.1.7-alpha.1 stopped reading `$DSH_HOME/.agent-presets/` — a preset is
  now an `@deepseek-ai/dsh-agent-preset` *declaration row*. Our boot-time copy kept "succeeding", writing
  files no host reads, and reporting itself as installed. That is the defect this release closes.
- **The obvious fix is a boot-breaking one, and it was measured before being refused.** Shipping that row
  as a bundle patch layer means `dsh.bundle.patch` becomes an array, and on every host before 0.1.7 that
  array throws `ERR_INVALID_ARG_TYPE` while the profile is being read — the harness never starts. Putting
  the row in the layer a legacy host *does* read aborts that boot too (`Cannot find package
  '@deepseek-ai/dsh-agent-preset'`), and it cannot be capability-gated with `disabled: !!js`, because the
  Loader evaluates `disabled` before any service is mounted, so the row is disabled on the new host as
  well. The pinned test host (`0.1.5-rc.1`, frozen for tape bytes) hit all three.
- **What ships instead.** The plugin registers the `chapters` row itself at activation, through the host's
  own `agentPresets.register()` — the same call the host's declaration-row plugin makes. A host with no
  `register()` gets the legacy directory copy, unchanged. The mechanism is chosen by the service's shape,
  never by a version string, so one artifact serves the current release and the upcoming one.
- **Rows this host cannot import are dropped and named, not mounted.** One unresolvable row makes the
  *whole* preset `broken` (`mountPreset` throws), which is the same user-visible failure as a missing
  preset — and that is exactly what a static copy of the newer host's plugin list does on the current
  stable release: `@deepseek-ai/dsh-tool-schedule` is not published at `0.2.0-rc.2` at all. The mount line
  now says `delivery: registered the chapters preset (1 row(s) this host cannot resolve, dropped)`.
- **A disposer that must not be an effect.** `register()` hands back an unregister function; wiring it
  through `ctx.effect` un-registers the preset the instant our activation finishes — measured as
  `register()` reporting success while the roster came back *without* `chapters`. The same apply-fiber trap
  bit the storage domain in r35; it is held instead of called.
- **Health is the roster, asked after activation, and now it is loud.** `present` / `DECLARED BUT BROKEN` /
  `NOT in the host roster` (with the other ids) / `could not verify`, each in the warn channel, because a
  warn nobody could read is what made the original hours-long. The dev witness additionally reports the
  host's own `compositionInventory()` rows, which distinguish *declared* from *actually active*.
- **Verified on both mechanisms with real boots**, not by reasoning: on `0.2.0-rc.2` the witness reports
  `roster: present`, `inventoryRows: 28`, `unusableRows: []`; on `0.1.5-rc.1` it reports `registers:
  false`, `roster: present` with `.agent-presets/chapters/` restored by the copy.
- **The drift gate now RUNS here instead of skipping.** `tests/unit/preset-declaration.test.ts` is 13 rows
  over `src/preset.ts` (100% coverage): the composition's shape; the id as durable state; that
  `dsh.bundle.patch` is still a **string** (a pinned row against the boot-breaking array, because the next
  person will be tempted by the declarative route); every module resolving against the installed host;
  our list differing from the host's own standard list *only* by the four declared deltas; no
  `{{variable}}` the installed host does not register; the persona suffix still matching the plot-echo
  guard **by behaviour**; and every registration and roster arm classified.
- Also documented: the **workspace directory-picker modal crash** — a host packaging bug this plugin cannot
  fix, reproduced, named in the log (`slot entry crashed in 'sidebar.workspaces.directoryFlow'`, React
  error #130), with the two steps that unblock a user ([§4](/operations/install/)).

### 0.1.8 — 2026-10 · a plan's heading stops being allowed to be unbounded

Found by reading 0.1.7's own carriage for what a hostile input does to it: a plan whose `# heading` is a
4 KB paragraph was printed **in full** in every chapter that carries the plan *and* again in every child
notice built from that path — unbounded, and un-costed until the budget gate refused the continuation.

- `PLAN_TITLE_MAX` (120 chars, `src/plans.ts`): the **display** title is bounded; the artifact keeps the
  heading whole, which is the same distinction `planInlineChars` draws for the body. Closed ATX headings
  (`# Title #`) lose their trailing hashes in the title only, never in the bytes. Two unit rows pin both.
- Same class, one scale down: the outline line is now a bounded **index** — twelve headings at 60 chars
  each, with a trailing `+more (chapters_artifact 'toc' lists every heading)` when entries are dropped. An
  outline that silently stops listing would be the exact lie this store exists to avoid, so shortening is
  always announced, and the complete map is one query away. Four unit rows pin the cap, the note, and the
  no-note-when-under-cap case.
- The `plans` tape's PROVENANCE.md now records the two live re-record attempts that failed — the local
  model container reported *healthy* and dropped the stream mid-turn, once after 15 minutes with no tool
  call and no tape entries — so the next person checks with a real ~17K-header completion instead of
  `/v1/models`, which answers even when the server cannot finish a turn.
- Browser-plane ledger for the eight-project chain (`npm run coverage:e2e`): 79.92 / 64.64 / 76.28 —
  reported, not tuned; the ≥85 gate is the deterministic one.

### 0.1.16 — 2026-10 · a half-deleted preset can no longer fail silently forever

Reported from a real installation: after an accidental uninstall/reinstall of the harness, the
`chapters` preset had "disappeared", existing chapter sessions looked **corrupted**, and the settings panel
still said the plugin was enabled and running.

The cause was one line of over-trust. The preset ships as **two** files — `preset.yml`, and
`agent.cordis.yml`, the one that actually names the chapter engine realm row — but the never-clobber guard
checked for `preset.yml` **alone**. So a partially wiped home produced a preset directory that passed the
guard on every boot forever: nothing was ever repaired, sessions choosing the preset failed to *compose*
(their logs and archives were untouched — the break was in composition, which is exactly why it looked
like data corruption), and the plugin still logged that it had mounted. Three separate wrongs in one
mechanism: undetectable, unrepairable, and actively reporting health.

- **Completeness is now measured against the shipped file set**, not a single filename — so a preset gains
  a third file and stays covered.
- **The repair is additive.** Missing shipped files are restored; any file the user already has is left
  byte-for-byte alone, so a hand-tuned preset survives. Restoring a file that is absent is not clobbering
  a file that exists.
- **The result is returned, not just logged** (`installed / repaired / complete / failed / no-source`), the
  mount line carries it, and `failed` logs **UNHEALTHY** — because a plugin whose only compaction engine
  did not install is not healthy, and "enabled and running" cost someone hours of debugging.
- **The witness diagnostic got the same fix**, since it carried the identical one-file blindness: it now
  reports `presetComplete` and `presetMissing`.
- The installer is now **testable** — it used to resolve its own paths into the developer's real
  `~/.dsh`. Seven rows over temp directories cover the incident itself, user-edit preservation, nested
  preset files, a destination that cannot be created, and a source that would install a broken preset.

Immediate recovery for anyone in this state: stop the harness, `mv ~/.dsh/.agent-presets/chapters
~/.dsh/.agent-presets/chapters.bak`, start again — the fresh copy lands and, because nothing in the session
logs or the archive was rewritten, the sessions that name the preset compose again. Diff your tuning back
from the `.bak` if you had any. This release makes that recovery automatic for future partial wipes.

### 0.1.15 — 2026-10 · the documentation site can no longer name a version that does not exist

No behaviour changed in the plugin; what changed is that the **site can no longer tell you to install
something stale**, and it turned out to be doing exactly that.

- **A real bug, found while removing hand-typed versions**: the version the homepage displayed had a
  build-time fallback that resolved `package.json` from inside the bundler and landed on
  `site/package.json`. With the npm registry unreachable, the site printed **`dsh-chapters@0.0.1`** — a
  version that has never existed. The fallback is gone: `site/src/data/plugin-version.mjs` reads the repo
  manifest and validates it by package *name* before trusting it, and the build makes **no network
  request at all**, so it is hermetic and offline-safe (proven by rebuilding with every proxy pointed at a
  dead port).
- **Instructions now say `@latest`, everywhere a human is told what to run** — an instruction that cannot
  go stale beats one that needs editing after every release. The only place that *names* the current
  release is the homepage, interpolated from the manifest, which the release pipeline already pins
  (tag must equal `package.json` version).
- **A guard refuses regression**: `site/scripts/check-stale-versions.mjs` runs first in the site build and
  fails on a pinned install command or a "latest is X" claim outside the changelog. Negative-tested — a
  probe page produces exit 1, the real tree produces 0.
- Numbers with no dynamic need were **removed rather than pinned**: `bare (0.1.3)`, `(since 0.1.3)`,
  `464 tests`, `7 segments`. The changelog, field study, security and archive-anatomy pages keep their
  literal numbers on purpose — they are records of what was true on a date, not instructions.
- Pages were brought in line with what actually ships: **one deterministic door with two intents** (the
  fork and continue buttons are the same builder, archive-identical by test), all six commands, the
  findability door in `chapters_search` answering from the workspace store and naming which door answered,
  `kind: plan` documents searchable as plans, the `## Finding things` notice block, and the tool
  `chapters_fork` finally distinguished from the command `/chapters-fork`.
- Install documentation now states **the path that works** (npm inside the profile, then restart) and notes
  honestly that `dsh plugin add` has never been observed working in this environment — citing only the
  recorded pnpm-forwarder fact, with no diagnosis and no claimed fix, because nobody reproduced it.

### 0.1.14 — 2026-10 · a door the user cannot see is a door they will not trust

Caught in real use, not in a test: a user ran `/chapters-continue`, the plugin archived 17 chapters and
created the child — correctly, and registered in the workspace index — and they reported "I don't see a
new session." Nothing had failed. The fork button had always driven the UI to the child it created; the
continuation had **no button at all**, so its only feedback was a session id inside command text, and
the sidebar list was never refreshed. A deterministic door whose result is invisible is a door nobody
pulls twice.

- **New: a 'Continue with chapters' action in the assistant row**, beside the fork button, doing the same
  thing the fork button does for its own intent.
- The fix is a table plus **one** runner (`src/client/doors.ts`): `makeForker` generalised over
  command/noun/label, both rows registered from `DOOR_ACTIONS`, `src/client/index.ts` reduced to thin
  chrome. This codebase has been bitten repeatedly by two implementations drifting apart, so the test
  suite now refuses a second runner body outright — and the change is **net −75 lines** while adding a
  feature.
- The title regex was the only branch-specific piece (`BRANCH_TITLE`) and is now noun-derived; the
  child-id pattern already parses both doors' reply shapes, verified against the server templates rather
  than assumed, with a drift pin that reads `src/tools.ts` so client parsing cannot silently fall out of
  step with server wording.
- Honest limit, stated rather than papered: the browser journey proves **both buttons render and the
  fork one still clicks through**. Nothing yet *clicks* Continue — doing that inside the fork project
  would spawn a second child and break that spec's child-count assertion, so it needs its own boot and
  tape (the standing "one journey, one boot" lesson). It is recorded as an open row, not claimed.
- Also learned: `tsconfig.json` excludes `src/client/`, so `npm run typecheck` has never typechecked the
  client plane. A strict one-off `tsc` over `src/client/*.ts` was run for this change and is clean, but
  the gap is real and pre-existing.

Ledger: 616 rows, 5 failing and exactly those 5 are the TreeDX live rows (container down by request),
coverage gate satisfied (97.7 / 86.31 / 93.46 / 97.7); `plans`, `fork` and `suite` browser projects
replayed green.

### 0.1.13 — 2026-10 · the continuation gets a door a human can pull

Live attempt 5 settled it, with two findings that pointed at the same place:

- a **tape cannot carry a model-authored range** — the recorded `chapters_continue` said `endSeq: 30` and
  the runner's own ceiling was 29, so `validateRanges` refused it *correctly*; no pin fixes a number
  frozen in a recording;
- and a small local model **will not reliably chain two tool calls** — live, it called `chapters_segment`
  and then answered in prose. Asking it harder is not a fix.

The cure was already in the codebase. `/chapters-fork` derives everything itself — no model turn, no
proposed ranges — but it was hard-wired to `intent: 'branch'`, and a branch by design asserts **nothing**
about plans. So every property of the *continuation* shape could only be proven through the model's door,
which is exactly the door that cannot be tested repeatably.

- **New: `/chapters-continue [title]`** — the same deterministic door with the continuation intent.
  Archive semantics are identical by decision (everything since the watermark); what differs is that the
  child extends the same stream, so its notice carries `## Active plan` with the verdict, chapter, blob and
  `kind: plan` document — and if the session is still planning, the child is really *in* plan mode (seeded
  with its own `plan/mode` fact). Both doors come from **one builder**, and a test pins that the two doors
  **archive identically** (same ranges, titles and plan facts) so the factoring cannot drift into two
  implementations. The tool stays for the model's own use; it is simply no longer the only way to prove
  what a continuation carries.
- **The continuation leg is back in the acceptance chain**, replayed on every push with no GPU and no
  frozen numbers — asserted from the child's durable log, without the UI switching to it. The browser plane
  now covers **both intents**, which is where the fork-vs-continue decision actually lives.
- Fixed a latent trap found on the way: the command loop overwrote `disposeCommand`, which would have
  leaked the first registration and unregistered only the last; and a pre-existing comma operator in the
  disposer list (`disposeArtifact(), disposeRulePropose()`) — behaviour was right, the reading was a trap.
- Measured, not assumed: from attempt 5's own log, the turn containing a plan submission does **not** end
  until the review is answered (`turn/end` at 41, after the verdict at 21). So a session whose only turn is
  pending has no archive ceiling and `/chapters-continue` refuses with its first guard. The seeded case is
  reachable in a browser only once an earlier turn closed — which needs a second distilled session. It is
  pinned deterministically (seed `['user/message','plan/mode']`, the live-and-un-stored wording) and is
  **not yet observed in a browser**, stated as the remaining piece rather than claimed.

### 0.1.12 — 2026-10 · an index nobody can reach is not an index

The request was not "add search" but *"make sure a new session can find the plans, rules and other
important details when it's asked."* Auditing that sentence found the index itself was sound and the
**access path** was not, in two separate ways. Both are now closed, tested, and recorded as an amendment
to the knowledge record.

- **Search answers at home now.** With no pool linked, `chapters_search` returned `[]` plus "go link a
  remote" — while every chapter, every `kind: plan` document and every rule sat in the workspace store.
  It now reads that store through **the same scorer** the mirror uses (`rankEntries`), falls back to it
  when the pool has no match, **names the door it answered from** (so "this machine only" is never read
  as "the whole project"), and separates *nothing matched* from *nothing archived here* — two facts with
  two different next actions. Deferred blobs are deliberately **not** indexed: they answer to
  `chapters_artifact`, and a second index is what the design record forbids.
- **A child is told the verbs.** The notice taught `read` and nothing else, so `chapters_search` and
  `chapters_artifact` — installed, pointed at nothing — effectively did not exist for a small model. The
  notice gains a three-line `## Finding things`, including the one thing a session cannot infer: that
  plans are searchable **as plans** (`kind: plan`) and that rules arrive from other machines.
  `retrievalHints` (default on) is the switch; off, the notice is byte-identical to the previous shape.
- **A kernel-drift gate for the seeded continuation.** Seeding `plan/mode` depends on two host facts: the
  type is known, and it is not surface-eligible. Those are now read from the **kernel's own exported
  predicates** (`KNOWN_SESSION_EVENT_TYPES`, `isSurfaceEligibleType`, `isAppendSurfaceEvent`), not
  reimplemented — so a host upgrade that would leave a continuation silently *ungated* shows up as a red
  row naming the intent that moved.
- **Two pinned rows were amended, not deleted.** They asserted the old `no mirror ⇒ honest empty`
  contract and failed loudly — the only reason this entry can claim the flaw was found. The diff carries
  the reason, because a silently-passing expectation is how a feature ships broken and green. One of them
  also caught a genuine wording bug in the new answer: a project that *is* linked but not yet pulled was
  being told to link one.
- Measured, not assumed: no committed tape prefix contains a seeded notice (checked entry-by-entry across
  all eight projects), so the notice change costs no re-record and the chain replays green. That is
  coverage luck — no journey yet makes a *continuation child speak* — and it is recorded as an open row
  rather than quietly rounded up to a claim.

### 0.1.11 — 2026-10 · the plans journey cannot ask the model anything

0.1.10 pinned the threshold and still went red on hosted CI — with the new annotations making the cause
unambiguous: the miss was the **plot-elicitation** request again, i.e. the engine had decided to compact
mid-journey on the runner no matter what the threshold said. Tuning a threshold to beat a token count I
cannot observe is not a fix; **removing the machinery is**. The acceptance boot now takes a per-project
pin (`E2E_NO_AUX_MODEL=1`) that writes `auto: false` and `elicitedPlot: false` into the engine row of the
throwaway profile, so for this journey:

- pressure compaction is not registered at all — no threshold, and no runner's header size, can make it
  fire;
- the plot-elicitation call that produced the two missed requests **cannot be issued** — which is the
  difference between "unlikely on this machine" and "impossible on any machine";
- and the spec still asserts `compaction/*` is absent, so if someone re-enables the machinery under a
  journey that depends on its absence, the test says so locally, in words.

The pin is additive and per-project: every other journey keeps the 32K/15K stress regime and its
compaction behaviour, because for those the point *is* compaction. Verified: the plans project replays
green with the pin, the eight-project chain passes, and a boot with both rows patched starts cleanly (the
base config accepts them — an unknown key would fail the boot loudly, not silently).

### 0.1.10 — 2026-10 · a tape that only passes on the machine that made it stops being acceptable

0.1.9 shipped with a red hosted acceptance chain: `[plans]` missed a tape entry that replayed green on
every local run. The annotations finally said why — the miss was a **plot-elicitation** request, meaning
the runner had crossed `0.9 × the pinned 32K window` and compacted mid-journey while this machine never
did. Two truths follow, and both are now enforced:

- **The plans journey pins its own precondition.** Its threshold is `0.99`, so pressure compaction cannot
  interrupt it on any hardware; and the spec now *asserts* that nothing compacted
  (`compaction/*` events = 0, with the reason written where the assertion lives). If a future change makes
  pressure arrive mid-journey, the journey fails locally, in words — not as an unmatchable request on
  someone else's machine. The tape was re-distilled under the pin; the eight-project chain replays green.
- **The acceptance chain reports like the gate.** `scripts/ci-replay.sh` tees the run and, on failure,
  emits `::error::` annotations naming the failing project and tests, the tail of the proxy's tape-miss
  journal (the prefixes it compared), and the tail of `var/e2e-engine-errors.log` — the engine's own
  diagnostics, which every boot already writes. Before this, a red chain left a maintainer with
  "Process completed with exit code 1" and a 5 MB artifact behind a token; that cost three CI cycles on
  0.1.9 and it is not a cost worth repeating.

No plugin behaviour changed in this release; what changed is the guarantee that the acceptance plane
means the same thing everywhere it runs.

### 0.1.9 — 2026-10 · plans become directives the agent keeps, searches, and never overwrites

The four deferred questions about plan carriage came back answered, and the answer that
changed the design was a distinction: **a continuation extends the same stream of work, a fork
splits one off.** Everything below follows from taking that seriously.

- **Plan mode now survives a continuation.** A child created by `chapters_continue` from a session
  that was still planning is seeded with its own `plan/mode {active:true}` event, so it genuinely IS
  in plan mode — gated, not merely told. This was measured before it was built: the installed kernel
  accepts a two-event seed in the exact production header shape (`0:user/message → 1:plan/mode →
  2:session/end-seed`, log-only, surface unchanged), and the host's own plan projection folds it to
  `active: true` where the one-event control does not. It is deliberately NOT seeded for a branch,
  and NOT seeded after an approval — approving a plan exits plan mode, so that child's job is to
  implement, not to keep planning. `planSeedMode` (default on) is the switch.
- **The notice reads the intent.** A continuation gets `## Active plan` — the operative directive, its
  verdict, its chapter, its artifact and its document — plus `## Previous plans on this path`, explicitly
  marked as history rather than orders. A branch gets **zero bytes**: its plans are already in the chapters
  the table of contents cites.
- **A plan is now a document of a third kind.** Each submission is written as `kind: plan` beside its
  chapter (`plan-NNN-<slug>.md`), carrying its status, the chapter that cites it, and the blob sha of the
  same bytes. It sits in `chapters/` on purpose: the pool transport, the mirror rehydrate and the corpus
  index pick it up unchanged, so `chapters_search` answers *"what did we plan about X"* with the plan
  itself rather than the transcript that happens to quote it. Its numbering has its own registry counter,
  so a plan can never consume a chapter number or reorder the TOC, and superseding never overwrites: the
  v1 document stays, with its history intact.
- **Directives are never paraphrased.** The enrichment ladder skips `kind: plan` documents — the guard
  reads the file's own frontmatter, so renaming cannot disarm it. A summary of an order is the drift this
  store exists to prevent.
- **The operative plan is carried into every compaction checkpoint**, the way the plot is, bounded and
  with the truncation announced — because shadowing can hide the chapter that holds it, and a directive
  that survives only in a file the agent may never open is a directive it drifts from. Session-wide,
  newest-first: "what am I building" is not a property of the region being condensed.
- **One named exception to the injection screen.** The harness's own *"The user switched this session to
  plan mode."* is archived verbatim — it is a fact about this session, not another project's private
  instruction file. Matched by plugin AND form, so it cannot widen by accident; instruction files, runtime
  snapshots and skill catalogs still screen, and the strict predicate that drives topic signatures and the
  `(N msgs)` counts is untouched on purpose.
- **The browser journey now has two legs**, because a distinction that is only described is not tested:
  one session plans, approves, then (1) *continues* via `chapters_segment` → `chapters_continue` — that
  child's single seeded message carries `## Active plan`, the plan's document path, and deliberately **no
  seeded gate**, since approving a plan exits plan mode and gating that child would block the work it was
  told to do; then (2) *branches* via the fork button — that child carries **no** directive section at all
  while still citing the archive. The scripted upstream reads the ceiling from the real tool's own result
  rather than from a hard-coded number, so the ranges are the tool's.
- Ledger: **582 deterministic rows, zero skips**, 98.05 / 86.44 / 93.67 against the ≥85 gate; verify.md
  rows P12–P17; the knowledge record carries the corpus amendment (`Amendment 2026-10-10 — plans are
  documents of a third kind`), and the design record its §§ 9–13.
- And one lesson worth its own line, because it is the reason the acceptance layer exists: distilling the
  journey caught a bug in **our own test reader** — session logs are JSONL, so a payload's quotes arrive
  escaped and a regex over the raw line silently never matches. An assertion that cannot match is worse
  than one that fails: it looks like a pass. The spec now parses the event before asserting on it.

### 0.1.7 — 2026-10 · the plans journey joins the acceptance chain, and the browser corrects three beliefs

0.1.6 shipped session-plan carriage with the browser plane written but never executed. It executes now, as
**the eighth project in the tape-replay chain** (`tests/e2e/plans.spec.ts`, project `plans`, ~13 s in
replay): `/plan <message>` → a real `exit_plan_mode` tool call → the host's plan-review card opened and
answered by a real click → fork → the child's single seeded event calling the plan out, with the plan's
full bytes on disk. The eight-project chain passes end to end (`CHAIN_EXIT=0`, 9 tests) on committed tapes,
no LLM present.

**Provenance, stated plainly:** the box's local model server dropped the stream mid-journey
(`turn/end` `code:"TRANSPORT"`), so this tape was distilled through `tests/e2e/stub-model.ts` — a scripted
OpenAI-compatible upstream whose SSE shape is copied form-for-form from recorded llama.cpp traffic. What
that proves is everything on our side of the seam in a real browser against the real review channel; what
it does NOT prove is a model choosing to plan. `tests/fixtures/model-tape/plans/PROVENANCE.md` says so in
the directory itself (the recorded `model` field names the request's route, so it cannot carry
provenance) and carries the command that retires the stub.

**What running it corrected** — the reason the layer exists, and every one of these was a belief the
deterministic plane had encoded:

- approving a plan **exits** plan mode, so a chapter's folded `planMode:` after an approval is `inactive`,
  not `active`; both flips print and the fold takes the last logged value. The archived chapter was right,
  my assertion wrong.
- the toolbar chip is an **exit-only** control (`plan.pending ? !plan.active : plan.active`); the entry door
  is the `/plan` command. Worth a 40-minute timeout to learn.
- the review question is a **region's accessible name**, not matchable element text — `text=…` hangs,
  `getByRole('region', …)` finds it.
- a seeded event read back out of the zstd log is **JSON-escaped**: parse the event and assert on its
  text, never on the raw line.
- a scripted upstream that string-matches its own message array **lies confidently** — `exit_plan_mode`
  and `approved` both appear in the system prompt, so the first version never opened a review. The honest
  signal is the transcript's shape (a `role:'tool'` message exists only once a tool has run); the stub's
  turn policy now has its own rows (`tests/unit/stub-model.test.ts`), because a wrong stub records a tape
  of a session that never planned.
- acceptance assertions are scoped to **the session tree the run created** — scanning the whole store lets
  a previous run satisfy the next one.

Also in this ship: the plan blob's publication leg is pinned (a chapter's plan must be planned for the
pool, not just written locally), the site's anatomy page states the mode-fold truth instead of guessing it,
and a red deterministic gate now annotates its own diagnosis (`scripts/ci-gate.sh`, since the 0.1.6 run
that failed with nothing readable left behind). Deterministic ledger: **557 rows, zero skips**, coverage
98.11 / 86.44 / 93.8 against the ≥85 gate.

### 0.1.6 — 2026-10 · session plans survive the continuation

A plan submitted through DSH's plan mode lived in the archive as the first 400 characters of a tool-call
line, and a created child cannot inherit plan mode — so the continuation of a planned session either
implemented something nobody approved or re-planned from recall. Now the plan is a first-class citizen of
the archive (design record: `docs/plans-carriage.md` in the repo).

- **Every plan's full text is artifact-backed, always.** A chapter carries a `## Plans in this chapter`
  block AFTER the verbatim transcript — verdict, outline, bounded head (`planInlineChars`, default 900),
  and the content-addressed path — and the bytes are queryable with `chapters_artifact` `toc | search |
  read`, the same recursive drill-down that serves oversized results. The chapter's frontmatter declares
  `plans: [seq:status:sha8]` and the folded `planMode:`; the registry record carries the structured facts.
- **Six statuses, read the way the host writes them.** `approved` (`{approved:true}`), `rejected` (the
  "keep planning" feedback survives), `dismissed` (the user took the wheel), `pending` (no verdict event —
  printed as never-approved, and the notice tells the child not to implement it), `superseded` (same H1,
  later submission), `failed` (the review never opened — not a human verdict, so not labelled as one).
  Redelivered results keep the LAST copy. `plan/mode` events stopped being silently-unrendered holes.
- **The child's notice calls the operative plan out** under `## Plans on this path`, cited to its chapter
  and its artifact, with superseded drafts listed chronologically underneath. A plan whose review is still
  open sits in an unfinished turn — above the archive ceiling, in no chapter, in no artifact — and is
  carried marked `NOT ARCHIVED — parent log seq N` rather than dropped.
- **A plan is a chapter boundary.** Both segmenters close the chapter that carries a submission at the
  next turn boundary, and the plan's own H1 titles it. `chapters_segment` returns `plans`, `livePlans` and
  `modeActive` so the model places ranges on facts instead of guessing what the review said.
- **Nothing is exempted from the meter.** The block is counted by the same `preflight` as the rest of the
  notice, and over-budget still refuses with numbers. The economy is carriage, not blindness.
- **Tape-neutral by construction:** every piece above renders ZERO bytes for a path with no plans —
  verified, not assumed: the seven-segment replay chain passed unchanged (no re-record), and no fixture
  contains an `exit_plan_mode` turn. New knob `callArgArtifactTokens` therefore ships OFF (0) because
  turning it on *would* change chapter bytes for sessions with large `write` arguments.
- **Fixed on the way, and it was never about plans:** a chapter's `artifacts/aa/<sha>.txt` citation could
  not be resolved by `chapters_artifact` when the blob sat in the ancestry tree (where `writeArchive`
  writes) rather than at the store root (where arrival stubs write) — so every deferred result since 0.1.0
  pointed at a path its own reader could not open. The resolver now searches store root → session trees →
  pool mirror, and the refusal text names all three.
- **Ship note, kept honest:** the `0.1.6` tag published (Release job green — it runs the same
  deterministic gate) and Pages deployed, while the parallel `CI` job on that commit went red at
  `coverage:ci` with no surviving diagnosis: stdout only, the summary step skipped on failure, the one
  artifact behind a token. Every local reproduction of the pushed SHA — a fresh `git clone` + `npm ci`,
  TreeDX env removed so the live rows skip exactly as they do on the runner — came back
  544 pass / 5 skip / exit 0, and the very next commit `50453c9` is green on both hosted jobs. So the
  0.1.6 red run was a flake we could not name, and the pipeline got fixed for that instead:
  `scripts/ci-gate.sh` annotates metrics, tallies and failing tests, and the summary now always runs.
- Tests: 80 new rows across `plans`, `render-plans`, `continue-plans`, `plans-segmentation`,
  `plans-tools`, `plans-engine`, `log-shape` (unit) and `plans-carriage` (integration, real fs + real
  registry + the `chapters_artifact` retrieval loop), verify.md rows P1–P11. The browser journey is
  written (`tests/e2e/plans.spec.ts`, project `plans-dev`) and self-skips without a live model — it awaits
  its tape on the GPU box.

### 0.1.5 — 2026-10 · the store heals: sync rehydrates deleted chapters from the pool

A user deleting the workspace's `.dsh-chapters/` (a natural instinct when testing a re-link) exposed a real hole: the registry and continuation TOCs keep citing store paths, the pool keeps every byte, but nothing flowed back — 56 of 57 chapter references dangling silently, and `read` on an archived chapter would simply miss. Worse, migrating to a *new* pool sources from the store, so relinking after such a wipe published nothing while looking idle.

- **`runSync` rehydrates before it publishes**: the freshly cloned mirror's `chapters/<projectKey>/…` and `artifacts/<projectKey>/…` are copied back into any *absent* store paths (present files are never overwritten — the store stays ground truth; other projects' prefixes are out of scope; idempotent).
- **The recovery is loud**: `rehydrated N file(s) from the pool into the store` lands in `/chapters-status` steps.
- Tests: direct rehydrate semantics (fill / no-overwrite / key-scope / idempotence) + a runSync-after-store-wipe integration proving the steps line and byte return.

### 0.1.4 — 2026-10 · the shared-pool audit fixes: artifacts travel, results dedupe

Found by a real 12-session run against a linked git pool (parent + 10 sub-agents at two depths, plus a search probe): the pool was **publishing zero artifact blobs**. The cause was a layout disagreement — the arrival stubber writes content-addressed blobs to the store **root** (`artifacts/aa/<sha>.txt`), while the publisher scanned a per-session path that never existed. Every pool chapter's `⟦see artifacts/…⟧` reference dangled on other machines.

- **Publisher** now walks the store-root artifacts directory into `artifacts/<projectKey>/…` (legacy per-session layouts still plan; rel collisions dedupe — one blob, one entry).
- **`chapters_artifact` reads the pool**: a local store miss falls back to the linked workspace's mirror, so a teammate's deferred 40K-line log is retrievable with the same toc/search/read windows. Misses name both roots searched and point at `/chapters-status` — the loud-not-silent contract, extended to the cross-machine leg.
- **Renderer dedupes host redeliveries**: the host can emit two `tool/result` events for one callId (measured: 25 in that run — read ×17, web_fetch ×2, chapters_artifact ×3); chapters now archive keep-last, so verbatim bodies never bloat with the same text twice.
- Same run's good news, for the record: **26/26 checkpoints carried genuine plots** (0.1.3's elicitation budget in production), the dead-link → relink degrade/rebuild path worked end to end, and cross-session search returned ranked hits minutes after the first publish.

### 0.1.3 — 2026-09 · plot elicitation goes loud and gets a real budget

- `extractPlot` fixed after the first real-world multi-agent run exposed **8 of 9 checkpoints inheriting the persona instruction's own quoted `'PLOT:'` text** as the "plot" (the substring scan scraped the prompt; non-null garbage then *suppressed* the bounded elicited fallback — the mechanism designed for exactly that case). Contract-shaped now: marker must start a line, system-role messages never yield a plot, template echoes rejected.
- Elicit budget 220 → **600** tokens (reasoning tokens compete with content; reproduced live at 155/220 for a *short* excerpt), and every refusal path — no-route, malformed reply, throw — now logs **why** to the `DSH_CHAPTERS_ENGINE_ERRORS` diagnostics sink. Loud-not-silent, in the last silent spot.
- Regression tests pin the verbatim corrupted frames from the wild, not paraphrases of them.

### 0.1.1 / 0.1.2 — 2026-09 · the first real runs' harvest

- `@treeseed/dsh-chapters` joins its npm org scope; plugin identity, bundle patch, and preset engine row move with it (measured: the host resolves by package name; the client bundle self-registers a build-time id — both now scoped).
- **Push of an unborn mirror is an honest no-op**, not `local-only` (a pristine-store link to an empty remote reported blame-worthy transport for having nothing to send).
- Elicit excerpt screens host-injections — machine-independent plot requests.
- Release pipeline switched to OIDC trusted publishing (no deploy tokens) with provenance on every version.

### 0.1.0 — 2026-09 · first release

The full platform: zero-token deterministic compaction, citation continuations with cumulative TOCs, arrival-time artifacting, the knowledge pool (git + TreeDX transports), enrichment ladder, per-machine rules ledger, the fork button, and an acceptance suite that replays browser journeys from committed model tapes with zero LLM calls in CI. 450→464 deterministic tests, the ≥85% all-axes coverage gate held from day one (today: 97.98% statements / 85.61% branch / 93.62% functions). (Shipped manually before trusted publishing was wired — the one version without a provenance attestation.)

> **On naming.** The package was `dsh-chapter-fork` once — and "fork" in DSH means *copy the parent's history*, the one operation this plugin must never perform. It now names the artifact instead; the reasoning, including the candidates that lost, is in the repo's architecture record.
