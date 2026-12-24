# Knowledge Repository Design Record

The governing design for the **git-based shared knowledge pool**: multiple DSH harness instances,
on multiple machines, feeding and searching one private per-project repository of past
conversations — chapters, artifacts, a topic index, and rules — while keeping every individual
session's context small. Written to *govern*: implementation plans derive from this file, and
amendments are human decisions recorded in git history (see **Amendments** below).

Status: **agreed 2026-09-17, pre-implementation.** Phased build in §13.

## 0. What this is, and what it is not

**What it is:** the plugin's existing artifacts (chapters, deferred tool results, the TOC
continuation mechanic) become the contents of a private repository per project, synced across
every harness the user connects to it — over **pluggable transport**: a git repo (§3, the
default) or a TreeDX service (`treedx+…`, Amendment 2026-09-21, transport). Compaction and forking remain the
*knowledge generators*; the repo is the *transport and the shared corpus*. Agents gain one
new capability: search and load of past work across their own and other machines' sessions,
plus a bounded set of
human-approved rules to live by.

**What it is not:**

- Not a general vector store or embedding search. Scoring is deterministic and inspectable (§8).
- Not a system-prompt injection channel. Rules enter context only through the continuation
  notice (§7) — per-continuation, budgeted, append-only — never as a contributed header section
  (invariant 3, `AGENTS.md`).
- Not a rewrite of what shipped. The MVP loop (engine, registry, TOC continuation, fork button)
  is the foundation this record extends; §1 lists the invariants that must survive the extension.
- Not real-time collaboration. Sync points are deliberate (§5); the repo is a pool, not a shared
  live document.

## 1. Invariants the extension must not erode

Carried from `AGENTS.md` and this project's measured history, restated because the knowledge
layer tempts each one:

1. **The compaction/fork critical path stays zero-model-token.** Model enrichment is strictly
   post-archive, async, optional (§6). A fork must remain instant even when the model is down,
   busy, or slow — the deterministic path is the product; enrichment is garnish.
2. **Refuse with numbers, never truncate.** Applies to the rules core set rendered into the
   notice (§7) and to search output packing (§8): over budget → refuse/explain with the
   measured numbers, or the user curates; silent clipping is banned.
3. **The local store is append-only.** Chapters are never renumbered, rewritten, or
   re-chaptered after archive. Composition must be right at archive time (§4); enrichment can
   relabel, never re-chapter.
4. **Model proposes, plugin commits — extended.** The model proposes topics, summaries, and
   rule text. The plugin owns the canonical vocabulary, the index, and rule status (§6, §7).
   The model never writes to the repo directly; the plugin is the only writer.
5. **Per-machine write namespaces.** Two machines never write the same file. Zero merge
   conflicts by construction, not by hope (§3.3).
6. **Budget the added context, never the corpus.** Continuation notices stay O(1) in corpus
   size (§7.3). The corpus grows without bound; the head it pays does not.
7. **Verbatim stays verbatim** except the redaction carve-out (§9) — and the carve-out is
   credentials-only, marked, and deterministic.

## 2. The knowledge repository

### 2.1 One private repo per project, user-created

The user creates a private repository per project and registers it with
`/chapters-link` (four modes, live): **no args** shows the upstream + mirror state,
**a local path** binds a directory upstream, **a URL + token** binds a network git
upstream, **`treedx+<url>/<repo>` + token** binds a TreeDX service (managed repository
resolved-or-created by the link itself — the explicit human act; §15.1).
Profile config (`knowledgeRemote`) supplies the same URL as a lazy default; it never
creates anything by itself. A personal cross-project repo is the *user's* choice of an
additional project entry, not a built-in mode.

Per-harness credentials are **scoped, revocable tokens limited to that repository** —
deliberately better than SSH deploy keys: revocable, per-repo, no shell access.
**Credentials are mandatory for network upstreams** (loopback exempt, so local test
forges work) and **never needed for local-path upstreams**. Storage is under the DSH
home — `<DSH_HOME>/dsh-chapters/credentials/<projectKey>`, 0600 — never the project
tree: the workspace is the agent's reading room and only the plugin touches the token
(a same-uid hygiene boundary, not a cryptographic one; the hard guarantee is that no
code path ever echoes it into a context).

Why per-project: natural secret boundary (§9), natural permission boundary, and the
`projectKey` (§2.3) is what keeps a small model's session from wading into a foreign corpus by
accident.

### 2.2 Repository layout

```
<knowledge-repo>/
  project.yml                  # projectKey, slug, created-by, created-at  (plugin-maintained)
  chapters/
    <projectKey>/
      <sessionId>/
        <chapter-file>.md      # frontmatter + verbatim body (today's format, §2.4)
  artifacts/
    <projectKey>/
      <sha256-prefix>/<sha256> # deferred tool results, content-addressed (today's format)
  collections/
    <projectKey>/
      <sessionId>.jsonl        # per-turn signatures, one line per completed turn (§4.1)
  index/                       # LAYER 2 — derived, plugin-built, do not hand-edit (§10.2)
    <topic-shard>.md           # one shard per canonical topic, alphabetical
    manifest.json              # build manifest: file hash → last processed state (§10.2)
  edits/
    <harness-id>/
      curation.jsonl           # LAYER 1 — per-machine editable index facts (§10.1)
  rules/
    <projectKey>/
      <rule-file>.md           # rules-as-chapters: kind: rule (§7)
  topics/
    vocabulary.json            # plugin-owned canonical vocabulary + aliases (§6.3)
```

Machine-specific and derived state lives in machine-namespaced or manifest-tracked files (§10);
human-meaningful content (chapters, rules, vocabulary) is globally readable and git-diffable so
the user can see what any harness decided and revert it.

### 2.3 `projectKey`: UUIDv5 over the normalized remote

The key must be **identical on every machine** for the same project — that is the whole point,
since local paths differ (`/Users/adrian/repo` vs `/home/adrian/Projects/repo`).

Canonicalization, exact:

1. Take the project's git remote URL (`origin`, first if several).
2. Lowercase.
3. Normalize form: strip `https://` and `ssh://` schemes; convert `git@host:org/repo` →
   `host/org/repo`; strip trailing `/` and `.git`.
4. **Keep the host.** Two hosts, same path = different projects.
5. `projectKey = UUIDv5(NAMESPACE_OID, canonical-string)` — standards-based, deterministic,
   name-derived; the same canonical string always yields the same key, anywhere.

Fallbacks, all recorded in `project.yml` and the notice so they are visible:

- **Non-git workspace:** UUIDv5 over the absolute path, flagged `path-derived` (unstable across
  machines — the notice says so).
- **User override:** a `projectKey:` line in config wins, for monorepo subdirectories and
  multi-remote situations.

### 2.4 Chapter frontmatter (extended)

Today's frontmatter (title, summary, ranges, sha, …) gains:

```yaml
projectKey: 1c3f…          # §2.3 — every chapter carries its project
kind: chapter              # chapter | rule (§7)
harnessId: adrian-mbp      # writing machine, human-readable
topics: [auth, middleware] # deterministic signature topics at archive time (§4);
                           # model-enrichment may later add semantic topics
generated:                 # provenance per field class (user-confirmed, §6)
  title:   {by: deterministic}
  summary: {by: model, model: qwen3.8-flash-next, at: 2026-09-17T…}   # or {by: deterministic}
  topics:  {by: deterministic}
```

Provenance is load-bearing: it is what makes the emergent vocabulary auditable and enrichment
re-runnable (§6).

## 3. Storage vs transport

### 3.1 The store stays in the workspace; the clone is a mirror

Chapters must remain reachable by the existing `read` tool — a property proven load-bearing in
the r22 read-back test, and one the agent sandbox may gate for outside-workspace paths.
Therefore:

- **Storage** stays exactly where it is: `.dsh-chapters/<rootSessionId>/…` in the workspace.
- **Transport** is a git clone in the same workspace: `.dsh-knowledge/` (hidden; the plugin
  writes/updates a gitignore hint in the project on first sync so the project's own repo
  ignores it).
- Sync = copy-out (store → clone, commit, push) and copy-in (clone → store, new files only).
  The clone is *transport*, never the read path's source of truth for the live session.

Failure domains stay separate: a broken remote never breaks compaction/fork (sync is
best-effort, §5.3), and a broken clone never corrupts the store.

### 3.2 Git client: pure-JS SDK, not the executable

**Decision (user-directed):** no dependency on a `git` binary. A pure-JS client
(isomorphic-git-class) over **HTTPS** — which is what makes the scoped-token credential model
of §2.1 possible. Logged risks: pure-JS fetch/push is slower than native git (mitigation: the
knowledge repo is small relative to source repos; lazy-clone on first use); the repo grows a
dependency to own. Fallback, config-gated and documented: the CLI, for hosts where the SDK
chokes. SSH-only remotes are a known gap in this decision (HTTPS tokens are the supported path).

**Local-path upstreams bypass HTTP entirely** (`/chapters-link <path>`, added with the
P1 close-out): the pool is a directory (bare repo created on first sync if absent) and
transfer is isomorphic-git's own pack layer — `packObjects` fed an **explicitly computed
reachability closure** (commits → trees → blobs; packObjects packs exactly what it is
given, measured) written straight into the target's `objects/pack/` and `indexPack`ed,
then refs moved under the same ff-only rule. Zero network, zero credentials, still zero
git-binary. Two machines converging through one shared path — including a real fork
resolved by mirror rebuild — is covered by `tests/integration/sync-local-upstream.test.ts`.

**§3.1/§3.2 are the git provider's rules.** Since the 2026-09-21 transport amendment the transport behind them
is one implementation of a six-verb seam (`src/provider.ts`); the TreeDX service provider
keeps §3.1's store/mirror split verbatim (the mirror is provider-materialized content, not a
clone) and §5.2's rebuild-on-divergence verbatim. The per-verb mapping, failure classes, and
mirror state file are specified in [docs/provider.md](provider.md); API facts and the
[LIVE-GATED] list were in the removed TreeDX probe record (Git history; `spikes/` removed in #776).

### 3.3 The no-conflict rule

Two machines never write the same file:

- `chapters/`, `artifacts/`, `collections/` are partitioned by **sessionId** (UUID — collision-free)
  under the project key; a session belongs to exactly one machine.
- `edits/<harness-id>/` is partitioned by **harness id** — one writer per file, ever.
- `index/`, `topics/vocabulary.json`, `project.yml` are **plugin-derived, single-consumer
  writes**: built by the syncing machine from append-only inputs. If a pull ever finds a
  divergent derived file, the plugin **rebuilds it locally and commits the rebuild** — never
  merge-resolves it (§10.2). Merge conflicts are structurally impossible for content and
  structurally repaired for derived state.

## 4. Chapter composition: topic-sequential, deterministic

The user requirement: **consecutive message collections that reference the same task merge into
one chapter; a chapter splits only when the task changes or the chapter outgrows a configured
limit.** This replaces size-only splitting as the primary axis and is the load-bearing new
algorithm of the whole record.

### 4.1 Collection and signature

- **Collection = one completed turn**: the user message(s) of the turn, its assistant
  messages, and its `turn/end`. (The "user + first + last assistant" slice is the *enrichment
  input*, §6.1; composition works on the whole collection.)
- **At `turn/end`, synchronously** (millisecond-scale, no queue), the plugin extracts the
  collection's **deterministic signature** and appends one line to
  `collections/<projectKey>/<sessionId>.jsonl`:

```json
{"seqs":[41,42,43,44,45],"paths":["src/auth/middleware.ts","src/auth/token.ts"],
 "commands":["npm test","git diff"],"terms":["auth","refresh","jwt","middleware"],
 "size":1830,"by":"deterministic","at":"2026-09-17T…"}
```

  - `paths`: file paths mentioned in tool calls/results (highest-signal source in coding
    sessions).
  - `commands`: command/argv tokens, normalized.
  - `terms`: stopword-filtered keyword frequency, top-N.
  - `size`: estimated tokens (cross-machine heuristic — fine for composition, not for
    display; the TOC shows message counts, not tokens, §7.3, because tokenization is not
    comparable across models).

  Because the signature is computed *when the turn completes*, **no compaction or fork ever
  needs unprocessed material**: every completed collection is already signed, and an
  unfinished collection (the in-flight turn) is never in scope — the host compacts at
  `agent/pre-step` only, never mid-step (measured r13/r17), and its retained tail always
  contains the current turn. This is the answer to "compaction can happen at any step."

### 4.2 Composition (at archive time)

When a compaction or fork archives a span of completed collections, chapters are composed by a
**greedy sequential merge**, deterministic and O(collections in span):

1. Open chapter 1 at collection 1; accumulate its running signature (union, with
   per-collection weighting).
2. For each next collection: **merge** if
   `overlap(collection, running) ≥ τ` **or** `primaryMatch(collection, running)` — **and**
   `chapterSize < chapterLimit` — otherwise **close the chapter and open a new one**
   at this collection.
3. `overlap` is a normalized term overlap: shared paths (heavy weight — same file is
   near-probably same task), shared command families, shared terms, over the union.
   `τ` (merge threshold) and `chapterLimit` are config (§12), both in the same
   "no hardcoded tunables" register as `chapterTokenTarget`.
4. `primaryMatch`: the first path of either running member (`paths[0]` — the file a
   turn is *about*, by causal order of touch) names the same file as the incoming
   collection's primary, with a spelling tolerance (`src/render` = `src/render.ts`).
   **Amendment r28 (2026-09-18, measured live):** the first real topic test — five
   research turns on this repo — showed overlap ALONE never reaches τ for legitimate
   same-topic pairs: real turns touch 5–6 files, one shared path dilutes in a union
   of ~10 (measured 0.077 vs τ 0.3), while cross-topic pairs score 0.0–0.02. The
   intent of rule 3's "same file is near-probably same task" is thus carried
   explicitly: a shared primary is a first-class merge signal, not a diluted weight.
   τ and the size cap are unchanged; every decision still logs the rule that fired.

Boundary, measured live (r29/r36): the host's pressure selection ends at
tool-pair balance points, blind to turn boundaries — shallow repairs slice
collections, and the completeness guard then correctly falls back to legacy
single-chapter fragments. Topic-sequential composition therefore governs the
turn-aligned archive moments (fork/continue, where the span is anchored at a
`turn/end`); the engine wiring (r29) is the opportunistic upgrade for deep
selections (first breach of a heavily-over window), never a fragment
regression. If engine-path merges ever need to be reliable under steady
pressure, the fix is cross-chapter collection stitching in the index (P2),
not selection tuning.

Honest quality bar: strong for coding sessions (files and commands leave loud signatures),
degrading to time/size splitting for pure-prose conversations — never worse than today's
behavior, never blocking.

**Amendment 2026-10-22 (#61, item 6) — a delegate's report to its parent IS conversation.** The
injection screen (H1) drops host-injected `user/message` events, and it was right to drop the project's
instruction files. But the same rule was also dropping two shapes the harness produces *about this
session's own work*:

| source (measured on 0.2.x logs) | content | was | now |
|---|---|---|---|
| `{ kind: 'agent-message', form: 'relay' }` | "Agent <id> sent a message: Both Starlight documentation files have been written…" | screened | **archived** |
| `{ kind: 'subagent-settled', form: 'notice' }` | "Background subagent <id> finished and will do no further work…" | screened | **archived** |
| `{ kind: 'agent-instructions', form: 'instructions' }` | a project's workspace instruction file | screened | **still screened** |

Measured cost of the old rule in the first `chapters`-preset project: **44 markers, 248,150 chars ≈ 62K
est tokens** of delegated results thrown away, including an 18,253-char spike report — so the work that
crossed the delegation edge was lost through **both** doors built to capture it (the parent's archive
dropped the report; the child's settlement had already archived its own bytes, so the parent's chapter
recorded a delegation with no outcome).

Still named by **producer AND form**, exactly like the `plan-mode` precedent it joins — the list cannot
widen by accident into the general plugin-source exemption, and an instruction file arriving with some
other form still screens. `isHumanAuthored` stays strict on purpose: the topic-signature layer keeps
ignoring these, because the r28 lesson (injected text moves chapter boundaries) is unchanged, and a
2 KB report is exactly the kind of text that would drag a signature toward `docs/…` filenames.

### 4.3 The completeness guard

Chapters include **only collections with a `turn/end`** inside the span. If a compaction
boundary ever lands mid-collection (the manual-`/compact` edge case — the automatic path
cannot produce one, §4.1), the composition clamps to the last completed collection and the
TOC notes the clamp. The unfinished collection stays in the live context, per the user
requirement, and composes at the next archive.

**Amendment 2026-10-22 (#59, measured in the first real `chapters`-preset project).** This guard is
one-directional: it keeps unfinished work OUT, and says nothing about what may silently fail to come
IN. Composing from collections alone means a completed turn that never got a signature vanishes — not
truncated, not deferred, **absent from every chapter and from every index**, with no warning. That is
what happened: `session-2edf9694` had 32 `turn/end` events and 31 collections, and the 203-event span
between chapters 27 and 28 — a complete turn including the maintainer's "I consider it foundational to
the project" hosting brief and its implementation — exists in no chapter in any tree, and the three
verbatim phrases from it match zero files in the store.

The guard is therefore **bidirectional** now:

1. Nothing unfinished is archived (the rule as written above).
2. **Nothing finished is dropped.** The composed ranges must cover `[spanStart..spanEnd]`
   contiguously; an unsigned but *completed* span is absorbed into its neighbouring chapter (a
   wider range, never a re-titled one), and every door asserts the coverage before writing,
   refusing with the exact seqs rather than proceeding. The claim a chapter makes is
   "everything in this range is here", so a hole is a false statement, not a small one.
3. A door may not treat "no collection covered it" as "incomplete turn": completeness is a
   `turn/end` fact, read from the log, not inferred from the presence of a signature — a lost
   signature is a registry defect (see docs/architecture.md § The row is shared), and the note the
   composer used to emit claimed the opposite while dropping completed work.

`coverage()` (`src/archive.ts`) existed for exactly this and was called in one door, for a warning
that got counted and thrown away. The same rule now covers model-submitted ranges:
`validateRanges` refuses a **gap**, not only an overlap — AGENTS.md already said "a gap silently
drops it"; the check did not exist.

### 4.4 Consequence: composition is archive-time-only

Because chapters are append-only (invariant 3), the merge threshold must be right *when the
archive happens*. The per-collection signature is stored with provenance (§4.1) precisely so
any merge or split is **inspectable after the fact** — and so `τ` can be tuned for future
archives without pretending to rewrite old ones. Enrichment (§6) may later *relabel* a
chapter's topics but may never re-chapter it.

## 5. The sync loop

### 5.1 Points

| Event | Action |
|---|---|
| New chapters-preset session created | **pull** (fresh corpus before the first turn; §5.2 ordering) |
| Fork (button or command) | **pull → compose/archive → push** |
| Compaction finalization | **push** (debounced — see 5.2) |
| Idle (debounce expired after the last archive) | **push** |
| Pull failure / push failure | log, surface via `/chapters-status`, **never fail the archive** |
| `/chapters-link <path>` | binds a directory upstream (bare repo materialized on first sync); no credentials |

Compaction and fork are simultaneously push points *and* the right refresh points — the loop
is pull → archive new span → push, so a fork point always sees a current index.

### 5.2 Ordering and serialization

- A **per-repo writer lock** serializes (a) store transactions (reserve → write → commit) and
  (b) clone operations. A pull never lands mid-archive-write and a push never ships a
  half-committed store.
- Push = `copy-out → commit → fetch → if diverged: rebase-apply (append-only ⇒ fast-forward
  safe) → push`, with bounded retry. All git calls run with no TTY prompt (
  `GIT_TERMINAL_PROMPT=0` equivalent in the SDK), hard timeouts, and network treated as
  best-effort.
  **Implementation note (r35, via §15):** divergence is resolved by REBUILDING the mirror,
  not rebasing it — `remove → fresh clone → re-publish from the store → push`. Same
  semantics (the local backlog reaches the remote without force; append-only content merges
  trivially), fewer moving parts, and no rebase primitive needed (isomorphic-git 1.42 has
  none). The rebuild is safe only because the mirror is transport (§3.1) — the workspace
  store is the truth it re-publishes from. Diverged-vs-network is a machine-readable
  failure CODE, not prose matching: a network error's message once contained the word
  "diverge" and falsely triggered this path (caught by the real-HTTP test).
- Debounce: consecutive archive events within the configured window coalesce into one push.
  The triggers live in both planes: the host plugin pulls before, and schedules after,
  fork/continue archives; the realm engine schedules after compaction finalization and
  pulls at each session's first `turn/start` (the "new session" refresh point, read
  process-scoped). The file lock is what makes the two schedulers safe side by side.

### 5.3 Failure semantics

Remote down, token revoked, clone corrupted — each degrades to *local-only mode*: the store
keeps working, pending sync accumulates, `/chapters-status` says so with numbers. Nothing in
the conversation path waits on the network.

## 6. Model enrichment: async, provenance-tagged, re-runnable

### 6.1 The pass

For each archived chapter, one structured call whose input is the cheap slice the user
specified — **the user request(s) plus first and last assistant message**, each capped, plus
the first ~200 tokens of the chapter body for grounding — and whose output is validated JSON:

```json
{"title": "…one sentence…", "summary": "…short…", "topics": ["…up to 10…"]}
```

- **Validation before commit:** schema-check; on failure, retry once; on second failure, keep
  the deterministic values (title from the existing derivation, excerpt-labeled summary,
  signature topics). A slow or failing model never blocks or blanks a chapter.
- **Thinking models:** the pass runs at low reasoning effort and tight `maxTokens`; on the
  local server this is the only model work this feature ever forces, and it is batched,
  below.
- **Topics are proposals:** they enter the chapter's frontmatter only through the
  canonicalizer (§6.3) — unknown labels pass as `unvetted`.
- **What proves it live (#175):** the tape-backed `enrich` leg asserts the plumbing on canned
  completions. `tests/e2e/model-activities-live.spec.ts` runs the same journey against the real
  provider, where a REAL completion writes the `generated:` frontmatter (verbatim body preserved),
  and the mining half asserts the durable rule file itself (§7.5). Live-class: excluded from the
  model-free acceptance job by design, and the exclusion is stated wherever the claim is made.

### 6.2 When it runs: idle-batched, never per-turn

**Measured constraint (r29-era):** the local server is **single-slot**
(`maxConcurrent: 1`). Per-turn model work would queue against the user's own conversation
turns. Therefore:

- **Per turn:** deterministic signature only (§4.1) — free, synchronous, no model.
- **Model enrichment:** batched at natural idle points — after a compaction/fork push
  completes, or on an idle debounce — processing *archived* chapters only. It can be
  disabled per-harness in config; a harness on a contended machine can run
  signatures-only and still contribute a fully functional corpus.
- **Re-runnable:** a command re-annotates a chapter (or the whole project) with a newer model
  or corrected vocabulary, overwriting only the model-owned fields (frontmatter provenance
  records each overwrite). The verbatim body is never touched.

### 6.3 Self-bootstrapping vocabulary (no seed list, no hand-editing)

Per the user requirement, the vocabulary is **plugin-owned and emergent** — the user neither
authors a seed list nor edits files:

1. **First runs:** no canonical vocabulary. Topic labels are raw deterministic candidates;
   enrichment topics enter flagged `unvetted`.
2. **Merge signals**, watched by the plugin against its own corpus:
   - two labels **co-occur** in the same chapter repeatedly;
   - two labels share **high normalized token overlap** across chapters;
   - **alias patterns** (substring/singular-plural: `auth` ⊂ `authentication`).
   Past threshold, the plugin writes a **curation entry** into `edits/<harness-id>/`
   (Layer 1, §10.1): `author: plugin`, `reason: <signal + counts>`, `merge: {from, to}`.
3. The derived index and `topics/vocabulary.json` reflect curation entries on the next build;
   the vocabulary file stays **diffable and git-revertable** — the user can see every
   decision the plugin made, and undo one, without ever having to make one.
4. Escape hatch (P3, optional): `/chapters-topic merge <a> <b>` — the same curation entry,
   human-authored.

Provenance in frontmatter (§2.4) is what makes all of this auditable: any label on any
chapter traces to a deterministic pass, a specific model run, or a specific curation entry.

## 7. Rules: chapters of a different kind

### 7.1 Model

Rules reuse the chapter machinery end-to-end — same file format, registry, budget preflight,
search, and sync. Frontmatter: `kind: rule`, plus `category`, `status`, and provenance.
**Rules are another form of chapter to search when needed** (user's framing, adopted); the
plugin's modularity is what makes this nearly free — the chapter code paths are parameterized
by `kind`, not duplicated.

**Two scopes, one store, one format** (Amendment 2026-10-20, §15). Session rules are *not* a
second subsystem: they are `kind: rule` files in the same `rules/<harness>/` tree, with the same
write-once immutability, the same `list` surface, the same search index. What differs is **how
they get authored and how they become active**:

| Tier | Authored by | Activation | Transport | Carried by |
|---|---|---|---|---|
| **project** | `/chapters-rule add`, `chapters_rule_propose` (agent) | human `approve` → per-machine curation fact (§7.2) | synced to the pool | continue **and** fork |
| **session** | `ADD RULE:` marker (deterministic), enrichment (optional) | **derived** (§7.5) — no fact, no approval | local only; never staged (§7.5) | continue only — dropped by fork (§7.6) |

Extra frontmatter on every rule file: `scope: project | session` (absent ⇒ `project`, so every
pre-existing record keeps working byte-identically), `session: <sessionId>` (session tier only),
`derivedFrom: human | marker | model`, `pinned: true` (§7.4). Same `category`, `status`,
`sha256`, provenance chain as before.

**Identity.** A rule id is `<harnessId>/<canonical number>`, where the canonical number is the
positive decimal integer zero-padded to minimum width 3 (`001`…`999`, then `1000`, `12345`, … —
numbers are unbounded). The file stem uses the same canonical token. Parsing accepts arbitrary
digit lengths and canonicalizes them; a duplicate canonical id is a loud collision, never a
last-write-wins map. Amendment 2026-12-21 (§15) owns the exact grammar, collision behavior and
the operator migration for existing collided files.

**Why the split is safe.** A rule that only ever governs one machine's session tree is not shared
state, so §11.3's blast-radius argument does not apply to it — and the per-machine approval
boundary of §7.2 is left exactly as the 2026-09-20 amendment set it. Cross-checkout carry of
*project* rules needed no new mechanism: `projectKey` is UUIDv5 over the canonicalized remote
(§2.3) and `harnessId` defaults to the hostname, so several checkouts of one repository already
resolve to one rule namespace on one machine. §7.8 is about making the cases where that identity
*diverges* loud, not about building propagation.

### 7.2 Lifecycle: proposed → core, approved in-session *(the project tier)*

This section governs `scope: project` — the shared, team-visible tier. The session tier's
activation is derived and needs no approval (§7.5).

- **Proposal:** a user command (`/chapters-rule add <category> <text>`) or an agent's async
  derivation from a completed session (P3, always `status: proposed`, provenance-tagged with
  the source session).
- **Review/approve:** entirely in-session DSH commands — the user never leaves the session,
  and **command output never enters the context window** (verified 2026-09-17: command results
  persist as `command/run` / `command/done` event types — a distinct type, not
  user/assistant/tool — which are neither prefilled to the model nor priced by the compaction
  engine; 24 such pairs observed in the r29 session's durable log from the e2e suite):
  - `/chapters-rule list` (`--proposed`, `--category <name>`) — table: id, status, category,
    one-line text, provenance.
  - `/chapters-rule view <id>` — ONE rule in full: the complete body (untruncated — `list` shows only
    the creation-time title, the first sentence cut at 60 chars), identity, this machine's effective
    status, pin, and for session rules `active`/`reviewOnly`/`basis` (stated vs inferred). A rule that
    cannot be read cannot be approved; added 2026-10-29 at the maintainer's direction (#174).
  - `/chapters-rule approve <id>` — `proposed → core`.
  - `/chapters-rule revoke <id>` — core back to the file, out of the notice.
- **`core` is the only tier that renders into the continuation notice** (§7.3).
  **Amended 2026-09-20 (§15):** `approve` does not rewrite the rule file — it appends a
  `rule-status` curation fact to the APPROVING machine's own `edits/<harness>/curation.jsonl`.
  Effective status is per-machine (file otherwise `proposed`); a rule affects no other
  machine's notice until that machine's human approves. Reason: authorship partition — a
  shared-file status would let any machine rewrite another's authored bytes, which r37
  showed is exactly where transport bugs live. The human
  in the loop is the one who types `approve`; the git diff of the rule file is the audit
  trail. This is the trust boundary for shared state (§11.3).

### 7.3 The rules block: what a rebuilt head shows

One builder renders the rules block (`buildRulesSection`), and **both** places a head is rebuilt
use it — the continuation notice and the in-place compaction checkpoint (§7.6). The block is O(1)
in corpus size (§1 invariant 6) and, on an empty or unlinked corpus, renders **zero bytes**
(`kind: 'none'` → nothing at the call site): load-bearing for the tape corpus, which contains no
rules block anywhere (§13 P3).

Contents (all O(1), §1 invariant 6):

- **Active rules, verbatim,** selected by the three classes of §7.4 — pinned, then
  relevance-selected, then index-only. Project tier and session tier render under their own
  headers so the model can tell whose order it is reading.
- **A withheld line — mandatory.** When the caps drop anything, the block says so with numbers:
  `9 project rules active, 4 shown — /chapters-rule list`. Selection by relevance is legitimate
  (§7.4); *silent* selection is the exact failure this feature exists to remove, because a rule
  the human believes is active and is not, is worse than a rule that was never captured.
- **The token ceiling stays refuse-don't-truncate:** if the selected set exceeds
  `coreRulesBudgetTokens`, the builder returns `refusal` with per-rule token numbers, the caller
  omits the block rather than clipping (§1.2), and the refusal is reported — never swallowed.
  Omission stays non-blocking: rules are additive, and a broken mirror or an overflowing ruleset
  must not stop a continuation or a compaction.
- **Precedence line** (§7.7): session rules refine and add; they never override a project rule.
- **Per-rule warrant** (§7.5, amended 2026-10-21): a session rule renders with how it was
  established — `you said this` (marker), `stated by you, mined from ch.N`, or `inferred from ch.N
  — nobody said it`. Inference is allowed to govern, but never anonymously.
- **The speak-up line**, present only when a block carries session rules: the agent names by id
  which of them shaped its reply, or says none did. A project-only block keeps its exact pre-#50
  bytes (verify.md R0 pins that), so nothing is spent where nothing is inferred.
- **Rules category index:** category names + one-line essence + paths, with the instruction
  *load a rule category when this session's topics overlap a category* — i.e., the agent
  reads the full category from the repo when (and only when) relevant.
- **Search instructions** for the chapters index (one paragraph, pointing at
  `chapters_search` and the shard paths).
- **`Project: <slug> · <projectKey>` — prominently near the top** (user requirement): the
  agent always knows which corpus it is in and where searches point.
- The existing sections (chapters list with single-sentence title, short summary, file link,
  **message count** — not token count, since tokenization is not comparable across models —
  and parent/fork links) unchanged.

### 7.4 Topic-matched selection (raised from the old P3b sketch)

The record deferred "topic-matched auto-inclusion" because always-render-everything does not scale
against an O(1) head. With automatic capture the corpus of *active* rules now grows on its own, so
selection moves from garnish to requirement, and it is built here on machinery that already existed
purely for pull-based search.

Three render classes, in this order, under `projectRulesDisplayCap` / `sessionRulesDisplayCap`
(count) and `coreRulesBudgetTokens` (tokens):

1. **Pinned** (`pinned: true`, human-set via `/chapters-rule pin`) — always rendered, first.
   Ground rules are *old* by definition, so any scheme that ranks by recency or topicality evicts
   them first; the pinned class is the floor that keeps that from being a surprise.
2. **Relevance-selected** — `rules.selectRules`, the ONE selector for what a head shows:
   pinned first, then topicality against a term bag, then the pre-#50 category→id order. The term
   bag is the archived span's stored turn signatures for a rebuilt head and the task query for
   the `chapters_rules` door — both paths share the selector, so the head and the door can never
   disagree about what applies. `search.rankEntries` stays the *corpus* scorer (§8): ranking an
   unbounded archive against a query and selecting a bounded set for one head are different jobs,
   and this round kept one implementation of each rather than bending a rebuilt head to read index
   shards. What is forbidden is a **third** rule-picker living in a door or a checkpoint — a
   source-shape row fails if either stops calling the shared builder.
3. **Index-only** — everything else: category + one-line essence + path, loadable. The corpus
   grows without bound; the head does not.

`rulesRelevance: false` falls back to the pre-existing deterministic order (category, then id),
which is what the tapes were distilled against.

**Determinism is a requirement, not a preference.** Selection must be a pure function of (rule
files, stored topic signatures, caps, query) — no wall-clock timestamps, no map-iteration or
filesystem-readdir order — or two machines disagree about what the agent was told *and* every
replay prefix becomes unstable. Ranked-by-recency was rejected partly for this reason: recency
reads the clock.

### 7.5 Session rules: capture and derived activation

Two capture paths, deliberately different speeds (this is §6.2's single-slot constraint applied to
rules, not a new policy):

- **Marker — deterministic, instant, zero model tokens (§1 invariant 1).** A line in a
  *human-authored* message beginning `ADD RULE:` (§12 `rulesMarkerPrefix`) becomes an active
  session rule at the existing `turn/end` listener — the same one the topic signatures collect on
  (r35j). It is not a new archive door (§12 of `docs/architecture.md`: five moments, extended in
  place, never copied). The rule body is the human's own words, verbatim.
- **Mining — dedicated idle-batched call, `rulesEnrichment` default ON.** Since #785 (P1) mining is
  its own bounded call over a larger chapter slice, with its own route and output budget; the
  annotation completion neither asks for nor parses a `rules` field. The call validates the
  `{"rules":[...]}` answer before commit, writes its own rule files (never chapter prose), and
  records per-chapter funnel counters and a local chapter-mining receipt (chapter body hash + model
  + prompt version) so reprocessing is idempotent. Exact and deterministic near-duplicate checks
  follow the target activation tree; the per-chapter written cap is applied after the screens.
  **What decides whether a mined rule governs is POLICY, not evidence** (Amendment 2026-10-21).
  `rulesAutoActivate` defaults ON: a rule the model inferred from context applies to the session
  tree the moment it is written. With it off, every mined rule is written `reviewOnly: true` and
  stays inert until this machine's `approve` fact says core — activation still rides a curation
  fact, so the write-once file is never rewritten (§1.3).
  **Live proof (#175):** `model-activities-live.spec.ts` puts an explicit standing order in the
  journey's only human message, drains enrichment against the real provider, and asserts the mined
  rule FILE — `scope: session`, `derivedFrom: model`, and the `basis` warrant (`stated`/`inferred`,
  decided by the quote check below; an inferred warrant must render with its "the model
  wrote this" caveat) — then reads the rule back in full through `/chapters-rule view`. Unit rows
  pin the gate; this leg pins the journey, against a real completion.
  **The quote check survives, demoted to a label.** Matching the chapter's human bytes verbatim
  classifies a rule `stated`; not matching classifies it `inferred`; the label is rendered *beside
  the rule text, with the chapter it came from*, and it drives nothing. Assistant prose is not
  admissible even as a label — a "quote" found only in the model's own restatement is `inferred`.
  Why it stopped being a gate is the amendment's subject: requiring a human to have already said it
  makes the tier redundant with the deterministic marker, and the premise of the tier is that the
  human may not know the rule yet.
  Measured before shipping, on three real chapters at the session model (§13 P3c, verify.md R5): 9
  rules captured, 6 stated / 3 inferred, every inference confined to the chapter that had no human
  text at all, and the model's self-declared `basis` less accurate than the check. The hosted route
  counts reasoning tokens, so the dedicated call has its own `rulesMiningMaxTokens` budget instead
  of sharing the annotation's.

  Three properties worth stating: mining runs **independently of the annotation** (and before the
  hash-guarded write), so a failed or refused annotation does not remove the standing orders; the
  route is the conversation route unless `rulesModel` (`/chapters-rule model`) overrides it, and it
  is its own bounded call even with no override; and the agent must **name the session rules it
  applied** in its reply (§7.3) — which is where a wrong inference becomes visible to the only party
  who can revoke it. That is the §1.4 division — model proposes, plugin commits — with the
  activation gate moved to machine-local, where a wrong guess costs one session and not a team's
  corpus.

**Activation is derived, never a curation fact.** A session rule is active iff `scope: session` ∧
its `session` is on the current session's ancestor path ∧ it is not revoked. No
`rule-status` entry is written for it: `edits/<harness>/curation.jsonl` travels in the pool, and
machine-local activation volume does not belong in a file reserved for human status decisions —
nor should it, since another machine reads only its own harness directory and would see nothing.
`revoke` on a session rule writes the one exception: a local fact, because the store is write-once
(§1.3) and a delete would be a rewrite.

**Transport exclusion happens at one point.** `planStoreToRepo` is the single store→repo path
mapper (`rules/<harness>/*.md → rules/<projectKey>/<harness>/*.md`), so it is the single place that
skips `scope: session`. No provider verb, no sync-loop edit, no second filter — proven over the
git integration *and* the TreeDX stub, because §5's exit criterion is transport-grade or it is
nothing. Session bytes therefore never become another machine's `proposed` noise, which is what
keeps §7.2's "stop re-reviewing a growing list" goal intact for teammates.

**Loss is expected and re-derivable.** The store root is gitignored inside a re-clonable directory
(`docs/architecture.md § Storage`), so deleting a checkout destroys its session rules with
everything else in it. The marker half re-derives deterministically by replaying the parser over
the durable log (invariant 1 is what makes that possible); the enrichment half re-derives by
re-running the pass. The correct description of that event is "the ruleset was rebuilt", never
"sessions were corrupted".

**Capture dedupe is tree-scoped** (Amendment 2026-12-21, #784). A session-scoped candidate is
compared only against session rules whose session is the target's own session or an ancestor in
the activation tree, plus project-scoped rules in the same project corpus (whose body dedupe
stays global). An identical body in an unrelated session tree never suppresses capture for the
target, because that rule could not activate for it. If the ancestry walk fails or truncates,
capture falls back to own-session dedupe and says so; it never guesses an ancestor match.

### 7.6 Carriage: where rules reach the model

Rules are delivered at the moments the head is rebuilt, plus on demand — **not** per request:

| Door | What renders | Mechanism |
|---|---|---|
| Continuation notice | project + session | `rulesSection` at the four door call sites (tools) — already shipped for project |
| Fork / branch notice | project only | the same `intent` axis that already decides plan bytes (§9–13 of `docs/plans-carriage.md`): `branch` ⇒ zero session bytes |
| In-place checkpoint | project + session | `rulesCarry`, the third lead section in `planSummarize`, beside `planCarry` and `plot` — both the composed and legacy paths |
| On demand | assembled set | `chapters_rules` tool (§8): verbatim text within budget + the withheld line |

**Why not "bundled with every request".** Two measured reasons, not stylistic. (a) Invariant 3:
the system prompt is process-global and `systemPrompt` is excluded from our injection list on
purpose — a per-session block cannot ride it, and the append-as-section precedent (`dsh-session-fork`)
was reviewed and rejected here. (b) Cache: on llama.cpp, the target hardware, a head-position
replacement reuses **nothing** (E3, r23/r28: `cacheReuse 0`), so a ruleset that churns mid-session
is a cache-wipe machine. Between rebuilds the human's original bytes are still live in the surface
anyway — they only genuinely die when the surface is replaced, and that is where they are now
re-stated. Plans arrived at the same conclusion for the same reason.

Empty set ⇒ the checkpoint carries zero rule bytes, which is what protects every already-committed
plot-carrying checkpoint (`src/engine-core.ts` records exactly that hazard).

### 7.7 Precedence and conflicts

Two live tiers means two sources of "must", and a small model degrades badly on a contradiction,
so precedence is stated in the block rather than left to the reader:

- **Project rules are the team's order. Session rules refine and add; they never override.**
- A session rule that conflicts with an active project rule is *rendered and flagged*, not
  resolved silently — the human's options are to promote a fix to the project rule or revoke the
  session rule.
- **`/chapters-rule conflicts`** spends one bounded `ctx.llm` stream call over the assembled set,
  reusing the conversation's own system prompt as the cache-friendly prefix (`docs/contract.md`),
  and returns a **report** of contradictory pairs with rule ids. Like `elicitedPlot`, this is an
  explicit, config-gated exception to zero-inference. It is never a mutation: rules are write-once
  (§1.3) and the only sanctioned change is a curation fact. Enrichment may flag the same pairs in
  its own pass; neither path edits a rule.
- Command output never enters the context window (§7.2 verified), so reviewing conflicts costs a
  human no session tokens.

### 7.8 Identity must fail loudly

The design goal "project rules carry across my checkouts of this repo" holds because identity is
remote-derived (§2.3). Where it does *not* hold, silence is the bug — ungoverned must never look
like governed:

| Divergence | Consequence | What the plugin must say |
|---|---|---|
| No readable remote ⇒ `path-derived` key | that checkout has a **private** rule namespace | `0 project rules — this checkout resolves project <key> from path <cwd>; link it with /chapters-link` |
| No `origin`, another remote listed first | key derives from the fork ⇒ a forked pool | report the remote string actually used |
| Linked via TreeDX rather than git | key is the **pool location** (`treedx/<host>/<repo>`), not the workspace remote | report `projectKeySource` so git/treedx keyed checkouts are visibly different projects |
| Fresh checkout, unlinked or not yet synced | no project ⇒ no rules at all | same explicit zero line, plus `/chapters-status` sync state |

`projectKeySource` (`override | remote | path-derived`) rides **`/chapters-status`** as an
`Identity:` line — naming the source AND where it came from (remote string / override / literal
path) — and the divergence branch is its own warning: `⚠ THIS CHECKOUT RESOLVES A DIFFERENT
PROJECT KEY … rules and chapters approved elsewhere will NOT appear here`. `/chapters-link`'s view
reports the same fact. The continuation head carries the zero-rules statement **only when the
session tier is governing that head**: bolting an "unlinked" line onto every unlinked workspace's
notice would spend real bytes on a warning most sessions do not need, while a head that already
carries local rules is exactly where a silent zero gets misread as "the team approved nothing".
`/chapters-rule active` prints the tier counts on demand, and `chapters_rules` names a missing
project in its note. A session-scoped archive depends on none of this — which is why an unlinked
checkout still gets its own rules.

### 7.9 Command surface, and what the agent is told

**Principle: the machinery is invisible; the query is encouraged.** Capture, activation, budgeting
and carriage happen without the agent doing anything — no tool it must remember to call, no
command it must issue, no bookkeeping it can get wrong. What it *is* told, in every rebuilt head,
is to **look the rules up before starting a task**: `chapters_rules` with the task description,
named in the notice's `## Finding things` block (§8). Everything else about rules reaches it as
prose it simply reads.

| Surface | Tier | Notes |
|---|---|---|
| `/chapters-rule add <category> <text>` | project | unchanged — the only human door that writes shared rule bytes |
| `/chapters-rule list [--scope project\|session] [--proposed] [--category <c>]` | both | table: id, scope, status, category, one-line text, provenance, source seq |
| `/chapters-rule active` | both | **exactly what is or will be rendered**, with the withheld count and why — the command that makes §7.3's honesty checkable |
| `/chapters-rule approve / revoke <id>` | project (approve) · both (revoke) | per-machine curation facts (§7.2, §15 2026-09-20) |
| `/chapters-rule pin / unpin <id>` | both | the §7.4 always-shown class; **human-set only** — an auto-pinned rule is an ungoverned always-shown rule |
| `/chapters-rule conflicts [--model <pin>]` | both | report-only (§7.7) |
| `chapters_rule_propose` (tool) | project | agent-facing, stays `proposed` and machine-inert until a human approves — unchanged contract, do not widen |
| `chapters_rules` (tool) | both | the assembly door: verbatim selected set within budget + the withheld line |

Encouragement lives in the **notice**, deliberately: notice prose costs nothing against the tape
corpus (measured 2026-10-11 — no committed tape prefix contains a seeded notice), while a persona
or tool-description edit forces a re-record of every affected project (§13). A new tool or tool
parameter does change the header, so this feature's schema edits are sequenced into **one**
re-record rather than scattered across several.


## 8. Search: `chapters_search`

### 8.1 Contract

```
chapters_search { query: string, maxTokens?: number, topic?: string, crossProject?: boolean }
→ { matches: [...], shown: n, total: m, budget: {requested, used, remaining} }
```

- `maxTokens` is **the agent's request** (user requirement: the model knows its own window;
  the plugin measures and packs to it, the same way the continuation budget preflight does).
  Default: small (config), overridable upward by the agent.
- **Deterministic scorer** (no model, reproducible, transparent):
  - term hits on **topic (×2 weight), title, summary, category** (rules: category + text);
  - **recency** boost: exponential decay on chapter date;
  - small bonus for `kind: rule, status: core`.
- **Output lines:** `score | date | kind | title | path (topics: …)` — packed until
  `maxTokens` is spent, most-relevant first; the response reports `total` so the agent can
  re-request with a larger `maxTokens` to page (transparent, no hidden truncation).
- **`topic: <name>`** reads an entire index shard (a bounded, alphabetical file).
- **Default filter: the caller's `projectKey`** — cross-project search is an explicit
  `crossProject: true`, so a small-model session never wanders into a foreign corpus by
  accident.
- **Zero new trust surface:** every `path` returned is a plain file the existing `read` tool
  opens (chapters in `.dsh-chapters/`, shards in `.dsh-knowledge/index/`). The search tool
  adds a scorer and a formatter; it adds no new way to read.

**`chapters_rules` — the head's selector, assembled (§7.4, §7.9).** One door whose output is *the
text of the rules that apply to this task*, verbatim, within budget, plus the per-tier counts it
withheld. It calls `renderRulesBlock` — the renderer the continuation notice and the compaction
checkpoint also use — and nothing else; a rule-picker living in a door or a checkpoint is forbidden
by the same argument that made `exit_plan_mode` and `chapters_continue` share one builder. §7.4
keeps `rankEntries` (corpus ranking) and `selectRules` (head selection) as one implementation of
each genuinely different job.

- **It reads both corpora, which is where the trap is.** Project rules come from the pool mirror
  under `rules/<projectKey>/<harness>/`; session rules live in the **workspace store** under
  `rules/<harness>/` and are never staged (§7.5), so they carry no `projectKey` path prefix. The
  `projectKey` prefix filter above must therefore not be the only scope for the session tier, or
  session rules become invisible to the very door whose job is to find them — a silent zero, the
  failure class §7.8 exists to eliminate. Scoping for session rules is by the ancestor-path
  activation predicate instead, never by path prefix.
- **It is the encouraged step, not a required one.** Capture and carriage never depend on it
  (§7.9); the notice names it in `## Finding things` as the thing to run before starting a task.

## 9. Redaction: minimal, deterministic, marked

User position, adopted: **credentials only, deterministic patterns only, everything else
byte-identical** — the character of the conversation is historical value and stays intact.

- **Patterns (deterministic):** `AKIA…` (AWS), `sk-…` (OpenAI-shape), `ghp_/gho_/
  github_pat_`, JWT `eyJ…` shape, `Authorization: Bearer …`, `token=…` in URLs, PEM private
  key blocks. Deliberately conservative; new patterns are config additions, not magic.
- **Marker format:** `⟦redacted:credential sha256=8f3a1c2b⟧` — (a) obviously not a real value
  to any model reading the chapter, (b) **deterministic per secret** (same secret → same
  marker, so diffs and cross-chapter greps stay stable), (c) leaks nothing but a prefix hash,
  which is also what lets a user ask "which secrets touched my sessions" without exposing
  them.
- **Applied once, at the archive chokepoint** — render → redact → write — covering chapters
  *and* artifacts, so a value is redacted at the moment it leaves the session log, wherever it
  appears.
- **Honest limit:** pattern-based redaction is a speed bump, not a guarantee. The doc that
  ships with the repo (and the notice) says the corpus is **plaintext memory**: per-project,
  private, user-created, with a known-small redaction carve-out.

## 10. The two-layer index

### 10.1 Layer 1 — editable, per-machine, append-only

`edits/<harness-id>/curation.jsonl` — one JSON line per index fact, **one writer per file,
ever** (§3.3), zero conflicts by construction:

```json
{"type":"topic-alias","from":"auth","to":"authentication","author":"plugin",
 "reason":"co-occurrence in 14 chapters","session":"…","at":"…"}
{"type":"group","chapters":["…a","…b"],"label":"jwt-refresh-work","author":"user","at":"…"}
{"type":"weight","topic":"auth","weight":2,"author":"user","at":"…"}
```

Fact types: `topic-alias` (merge/rename), `topic-pin`, `group` (sibling chapters that
belong together — the semantic grouping that composition cannot do alone), `weight`,
`note`, and the two rule facts (§7.2, §7.4): `rule-status` — per-machine approve/revoke,
the 2026-09-20 amendment's whole mechanism — and `rule-pin`, the always-rendered class,
which rides a fact for the same reason status does: a rule file is write-once and the
append-only rule has no exceptions. Authors are `plugin` or `user` (user entries via commands, P3). This is the
"improve over time" layer: curation accumulates as facts, and the derived index reflects
them — performance improves without anyone hand-editing, and every fact is inspectable and
revertable in git.

### 10.2 Layer 2 — compressed, derived, incremental

`index/<topic-shard>.md` — one shard per canonical topic (alphabetical segmentation:
bounded files, and writes from different chapters usually touch different shards). Shard
content: a header line (topic, count, last-updated) then one line per chapter:
`date | title | path | (kind) | recency-hint`.

**Build is incremental** (user requirement: generation time must not scale with the corpus):
`manifest.json` records, per input file, the content hash last processed. A build touches
only (a) new chapters/artifacts/collections and (b) new curation entries since the last
build — O(delta). Because inputs are append-only, "changed" ≈ "new" in practice.

**Full rebuild stays possible** (deterministic from the tree) as the *recovery* path — a
machine with a lost manifest regenerates, and any machine can repair a divergent derived
file by rebuild-and-commit rather than merge-resolving (§3.3). Incremental is the fast path;
rebuild is the repair path.

## 11. Trust and security

### 11.1 Credentials

Scoped, revocable, per-repo, per-harness (§2.1). No SSH. A compromised harness exposes at
most one repo token, revocable in one click.

### 11.2 Data exposure

The corpus is plaintext memory (chapters are verbatim by design). Mitigations are the
boundaries, not illusion: per-project repos, private, user-created; redaction carve-out
(§9); per-harness namespacing so one machine's sessions are always attributable.

### 11.3 The blast-radius rule

Everything in the corpus that a *model* can influence and that other machines will *follow*
needs a human gate:

- **Chapters:** low blast radius — evidence, provenance-tagged, attributable. No gate.
- **Topics/vocabulary:** medium — affects search, not behavior. Plugin-autonomous with
  git-visible curation entries (§6.3).
- **Rules:** high — they are prompts by another name, shared across machines. **Human
  `approve` is mandatory** (§7.2). A proposed rule that is never approved affects nothing.
- **Session rules** (§15 amendment 2026-10-20) are the deliberate exception, and the exception is
  *narrowed by scope, not by gate*: machine-local, never staged to the pool (§7.5), permanently
  active for one session tree, and visible/reversible with one command (`active`, `revoke`).
  Blast radius is that tree. What keeps it honest is structural, not evidentiary (§7.5, amended
  2026-10-21): machine-local scope and never staged, a per-chapter cap of 3 plus per-tier display
  caps, the warrant rendered beside every rule with its chapter, the agent naming which rules it
  applied, one-command `active`/`revoke` review, `rulesAutoActivate` for anyone who wants
  review-before-trust, and a session rule never overriding a project rule (§7.7). What is *not*
  permitted is a session rule migrating into the shared tier on its own — promotion is a human act,
  exactly as approval is.

Git history + provenance makes every tier auditable and every mistake revertible.

## 12. Configuration surface

No hardcoded tunables (existing hard rule). New config, all with defaults documented in
`dev/` templates:

| Key | Meaning | Default |
|---|---|---|
| `knowledgeRemote` | the project's repo URL (or `/chapters-link`) | none (local-only) |
| `projectKeyOverride` | wins over §2.3 derivation | none |
| `mergeThreshold` (τ) | collection-merge overlap, §4.2 | tuned in P1 |
| `chapterLimit` | max chapter size (tokens, heuristic) before forced split | 8000 (today's `chapterTokenTarget`) |
| `coreRulesBudgetTokens` | cap on the notice's core-rules section | refused-with-numbers on overflow |
| `syncDebounceMs` | coalesce window for pushes | 30000 |
| `toolResultArtifactTokens` | arrival-time artifacting floor (architecture.md amendment 2026-09-19): tool results at/above this many estimated tokens are stored as artifacts and reference-stubbed BEFORE the next request composes — the blob never enters any prompt | 8000 |
| `elicitedPlot` | when a compaction region holds no model-authored `PLOT:` note, spend ONE bounded stream call (≤8K chars in, ≤220 tokens out) to mint the working plot carried into the checkpoint; the approved, config-killed exception to zero-inference | true |
| `enrichment.enabled` / `.model` | per-harness enrichment toggle + model pin (built flat: `enrichmentEnabled`, `enrichmentModel`) | enabled, conversation model |
| `enrichmentMaxTokens` | One auxiliary completion budget (annotation + conflicts). Must cover **reasoning** tokens, not just the visible answer. The route measured here ignores `max_tokens`, so this is headroom for strict providers, not a live limit. No call site keeps a literal; mining has its own budget | 4000 |
| `enrichment.trigger` / `.idleMs` / `.batchCap` | P2 queue policy seam (built: `enrichmentTrigger/enrichmentIdleMs/enrichmentBatchCap`); realm owns auto, host plane is manual-only; `/chapters-enrich model` overrides durably | both / 60000 / 5 |
| `vocabulary.*` | built flat: `vocabApply` (false = **shadow**: candidates reported in the sync status line, nothing written), `vocabCoMin` (3), `vocabOverlapMin` (0.5); applied merges land as §10.1 `topic-alias` facts under `edits/<harness>/`; `topics/vocabulary.json` derived | shadow / 3 / 0.5 |
| `coreRulesBudgetTokens` | P3 §7.3 cap on the notice's core-rules block; overflow refuses with per-rule numbers | 1200 |
| `sessionRulesEnabled` | §7.5: the deterministic `ADD RULE:` capture path (zero model tokens) | true |
| `rulesMarkerPrefix` | §7.5 capture marker; matched at line start of **human-authored** messages only | `ADD RULE:` |
| `rulesEnrichment` | §7.5 model-derived capture: runs as the dedicated idle-batched mining call (§6.2), never per-turn; off disables model mining while marker capture stays on | true |
| `rulesAutoActivate` | §7.5 (amended 2026-10-21): may a mined rule govern on arrival? It **may**, by default — inferring what nobody said is the tier's purpose. Off ⇒ mined rules are `reviewOnly` and inert until `approve` | true |
| `rulesModel` | §7.5: route for the dedicated mining call. `''` or `'conversation'` ⇒ the conversation route; `'provider/model'` (or a bare model on the conversation provider) ⇒ that route. Runtime override `/chapters-rule model` (settings key `rules.model`) | `''` |
| `rulesMinedPerChapter` | §7.5 cap on mined rules per chapter — the cap counts rules **written**, not candidates examined, so a duplicate cannot eat a chapter's budget | 3 |
| `rulesMiningSliceChars` / `rulesMiningInputChars` | §7.5 dedicated mining input bounds: chapter body slice / total input characters; truncation is explicit and recorded; separate from the annotation slice | 16000 / 24000 |
| `rulesMiningMaxTokens` | §7.5 dedicated mining completion budget, separate from the annotation budget; must cover **reasoning** tokens (measured mining usage 1.1K–3.2K per chapter) | 4000 |
| `rulesNearDuplicateThreshold` | §7.5 deterministic token-set Jaccard threshold for mined-rule near duplicates; similarity `>=` the threshold suppresses a write in the target scope | 0.8 |
| `projectRulesDisplayCap` / `sessionRulesDisplayCap` | §7.4 per-tier count caps on rules **rendered** into a rebuilt head; anything dropped is announced by count, never silently | 12 / 12 |
| `rulesRelevance` | §7.4 relevance selection on; off ⇒ deterministic category→id order (the order tapes were distilled against) | true |
| — | §7.7 `/chapters-rule conflicts` has **no key of its own**: one bounded stream call on the conversation route the session already has (so it rides that route's cached prefix), report-only. No route yet ⇒ the verb refuses honestly. A gate of its own was rejected: a human types the verb, so `elicitedPlot`'s reason for a switch does not apply | — |
| `rulesCoreBonus` | P3 §8 query-time rank bonus for rules effective-core on this machine (never baked into shared shards) | 0.15 |
| `redaction.patterns` | additive to the built-in list (§9) | built-ins |
| `search.defaultMaxTokens` | default pack size for `chapters_search` | small, config |
| `knowledgeProvider` | transport policy (Amendment 2026-09-21, transport): `auto` dispatches on the remote scheme; an explicit `git`/`treedx` must match it — contradictions refuse, nothing falls back into a wrong pool | auto |
| `treedxFetchTimeoutMs` / `treedxWorkspaceTtlSeconds` / `treedxLeaseRetries` / `treedxLeaseRetryDelayMs` | TreeDX transport tunables (provider.md); lease retries bound the one-writable-lease-per-branch contention window | 15000 / 900 / 3 / 1000 |

## 13. Phasing (each phase independently useful)

**P1 — Transport + deterministic corpus (zero new inference).**
Clone/sync loop (§3, §5); `projectKey` (§2.3); per-turn signatures at `turn/end` (§4.1);
topic-sequential composition replacing size-only splitting (§4.2–4.4) for the fork path
first (compaction spans use the same composer); derived sharded index + incremental manifest
(§10.2); `chapters_search` (§8); redaction at the archive chokepoint (§9); notice v2 —
`Project:` line, message counts, search instructions (§7.3).
*Exit criterion: two machines, one repo; a fork on machine A sees machine B's chapters via
search; sync failure degrades to local-only without breaking the fork.*

**P2 — Model enrichment + emergent vocabulary.**
Idle-batched enrichment pass (§6.1–6.2) with validation/fallback; provenance frontmatter
final; self-bootstrapping vocabulary + curation entries (§6.3); Layer 1 edit types finalized.
*Exit criterion: enriching a corpus is idempotent and re-runnable; vocabulary merges are
git-visible and revertible; disabling enrichment leaves a fully working corpus.*

**P2 STATUS (2026-09-20): BUILT.** The ladder (slice → validate → retry-once → keep
deterministic; `src/enrich.ts`), queue with the pluggable trigger seam (`both`/60s defaults,
realm owns auto, host is manual + `/chapters-enrich run|model|report`), provenance chains +
the body-hash-guarded frontmatter write as the ONLY sanctioned chapter mutation
(`enrich-store.ts`), the vocabulary canonicalizer shadow-by-default with applied merges as
git-visible `topic-alias` entries + derived `topics/vocabulary.json` (`vocabulary.ts` in the
sync pass), and index-level fragment stitching (pure read-view `stitchFragments` — adjacent
legacy fragments cohere into one search entry citing all members, nothing merged on disk).
Idempotent re-run / kill-switch parity / never-blank failure: unit + integration; the `enrich`
e2e project replays the whole ladder through the model tape. CLOSED 2026-09-20: two-machine grade proven (two-machine-enrich test — which caught and fixed r37, a commit-invisible-modification bug in the transport), and the four-project replay chain is green with zero misses.

**P3 — Rules.**
Rules-as-chapters (`kind: rule`); the in-session command family `/chapters-rule
list|add|approve|revoke` (§7.2 — command output verified context-free); core-rules section +
category index in the notice (§7.3); agent-side rule proposals (async, always `proposed`);
`/chapters-topic` escape hatch; topic-matched selection (§7.4 — deferred as P3b in this draft,
built later under P3c, not by design but by sequencing).
*Exit criterion: a rule proposed by a machine affects no other machine until a human types
`approve`; the core set overflows by refusing with numbers, never clipping.*

**P3 STATUS (2026-09-20): BUILT.** `src/rules.ts` (write-once proposed files, per-machine
status resolution, budgeted section with refuse-with-numbers) + `rules-commands.ts`
(`/chapters-rule add|list|approve|revoke`, host plane) + `chapters_rule_propose` tool +
notice seam (`assembleNotice` rulesSection — byte-identical ABSENT, golden-tested so the
tape corpus is untouched by construction) + transport (rules tree publishes; commit is
attempted even at copied===0 so fact-only passes travel — the change that made approvals
shareable) + scorer (category 1.5, rule bodies, per-machine core bonus at query time).
Exit-criterion tests: unit ('machine B sees nothing core'), transport-grade (three machines
over a real pool), e2e (`rules` project: UI add → approve → fork → the child's own log
carries the rule verbatim). §7.4 selection was left unbuilt in that round by design — the corpus
of active rules did not yet grow on its own.

**P3c — Two-tier rules (issue #50): BUILT, both capture speeds (2026-10-20).** §7.1's `scope`/`session`/
`derivedFrom`/`pinned` frontmatter (absent `scope` ⇒ `project`, so every pre-existing rule record
keeps working byte-identically); `ADD RULE:` capture at the existing `turn/end` listener;
`rulesEnrichment` capture (§7.5's second speed; governed on arrival by default per
Amendment 2026-10-21, the quote demoted to a rendered warrant); session-scope exclusion in
`planStoreToRepo`; the three render classes and per-tier caps in `buildRulesSection`; the third
checkpoint lead section; `intent` filtering at the four door sites; `chapters_rules`; the
`active`/`pin`/`conflicts` verbs; and §7.8's loud-identity lines.
*Exit criteria (each must be a red row before it is a fact):* an in-place compaction renders active
rules verbatim into the checkpoint; `chapters_continue` carries project **+ session** while
`chapters_fork` carries project only; `ADD RULE:` yields an active rule at **zero** model tokens;
no session rule file appears in the pool over **either** provider; an unlinked or `path-derived`
checkout says it rendered zero rules; the empty set still renders byte-identical ABSENT; selection
is byte-stable across two machines with the same inputs.
Build status, honestly split (each ✅ is a red-then-green row, not an intention):
✅ `scope`/`session`/`derivedFrom`/`pinned` frontmatter with absent-means-`project` byte-compat;
✅ tier-aware `buildRulesSection` with pinned→relevance→category/id selection, per-tier caps and the
announced withheld count; ✅ `ADD RULE:` capture at the existing `turn/end` listener (zero model
tokens); ✅ the one `planStoreToRepo` exclusion over **both** providers; ✅ `rulesCarry` as the third
checkpoint lead section on both paths; ✅ `intent` filtering at the doors through one
`renderRulesBlock`, with a source-shape row forbidding a door-local picker; ✅ `chapters_rules`;
✅ `active`/`pin`/`unpin`/`--scope`/`conflicts` and revoke-on-session; ✅ §7.8 identity lines at
`/chapters-status` and `/chapters-link`. ❌ the §6.1 `rules: []` enrichment field and its quote gate.
❌ the browser plane: `npm run test:e2e:replay` **refuses by name** on the pinned host (it predates
preset declaration rows — `tests/e2e/boot.ts:130`), so the `rules` journey and the R-rows over a
live model are unverified, and the new tool schema is a standing re-record owed the moment
`dev/dsh-host-lock` moves to 0.2.x. Sequencing then stays as planned: **one** whole-project
re-record, never a series of per-spec ones (the 2026-09-23 lesson: a tape records the context it was
distilled in).

## 14. Open risks (honest register)

| Risk | State |
|---|---|
| Pure-JS git SDK performance at repo scale; SSH-only remotes | accepted (user-directed); CLI fallback config-gated |
| Deterministic topic quality on pure-prose (non-code) sessions | degrades to today's time/size behavior; enrichment improves recall later |
| Pattern redaction is a speed bump, not a guarantee | documented in-repo; patterns are config-extensible |
| Single-slot model server contention | enrichment is idle-batched and per-harness disableable; signatures are model-free |
| Cross-model topic vocabulary drift | canonicalizer + provenance + re-run (§6.3) — mitigated by design, observed in practice at P2 |
| `mergeThreshold` mis-tune at archive time (composition is archive-time-only, §4.4) | signatures are stored with provenance; tune for future archives, inspect past ones |
| TreeDX service down or token expired (Amendment 2026-09-21, transport) | same §5.3 degradation (offline mirror, deferred push, auth re-link surfaced with numbers); no corpus loss |
| TreeDX corpus pull is per-file (`paths/list` + `files/read`): N+1 requests at large pools | acceptable at per-project corpus sizes (the record's own scaling premise); snapshot/`context` APIs are the Phase-F optimization |
| P3c: a model-captured rule encodes a **mis-generalization** permanently for the session tree ("never run two GPU suites at once" → "never run tests concurrently") | narrowed by the verbatim-quote activation gate (§7.5), by scope (local, never the shared tier), and by one-command visibility (`active`, `revoke`); the residual risk is a wrong rule you did not look at — which is why the count is capped and the withheld line is mandatory |
| P3c: relevance selection **ranks out the load-bearing rule**, reintroducing "lost in the noise" inside the fix for it | the pinned class is never subject to selection (§7.4); the withheld count renders even when nothing is selected |
| P3c: a new tool/param changes every replay prefix | one whole-project re-record, sequenced deliberately; notice prose stays free (measured 2026-10-11) |
| P3c: per-checkout identity divergence silently forks a project's rule namespace (§7.8) | stated, not assumed: `projectKeySource` reported in the zero-rules line, `active`, and `/chapters-status` |

## 15. Amendments

This record governs implementation. An amendment is a **human decision** — discussed,
accepted, and edited in with a commit message stating the reason — because the record's value
is that every architectural fact in it was chosen, not generated. Machine-derived knowledge
lives in the *corpus* (chapters, curation entries, vocabulary with provenance); machine
opinions about *this document* do not.

### Amendment 2026-09-21 — transport is pluggable; git is one provider

Accepted with the human-approved provider-plugin plan. §3.1/§3.2 stand as the git
provider's rules; they are now one implementation behind a seam
(`src/provider.ts`, contract in [provider.md](provider.md)). The six transport verbs
`runSync` already injected (`GitDriver`) define the provider interface; a second
implementation, `kind: 'treedx'`, transports the same mirror layout over TreeDX's
no-clone HTTP API (`src/treedx/`), selected by the `treedx+<url>/<repo>` remote
scheme (`/chapters-link mode 4`; §12 keys `knowledgeProvider`, `treedx*`). What the
amendment changes in the record, precisely:

- §3.1 holds unchanged: the store is truth, the mirror is transport — in TreeDX
  mode the mirror is a provider-materialized plain directory instead of a clone.
  Search, rules, index build, notice assembly, and the `read` path see no
  difference.
- §5.2's divergence rule generalizes: any head movement detected at pull or commit
  routes through the same rebuild-the-mirror-from-the-store path. Never a merge.
- §2.3's identity rule extends: TreeDX keys derive from the canonical
  `host[:port]/repo` string under a `treedx/` namespace prefix, so a service at a
  git-colliding URL is never the same pool.
- §11.3's blast-radius gate is provider-independent: per-machine rule approval is
  a local curation fact — no server, federated or otherwise, can pre-approve.
- §5.3's degradation semantics are identical, plus one auth class (a rejected
  token surfaces a re-link instruction; it never enters the conversation path).

The TreeDX backend's API-level facts (and what remains [LIVE-GATED] pending a real
container) were pinned in the removed TreeDX probe record (Git history);
transport-grade proof runs over the stub service (`treedx-{provider,sync,link}.test.ts`)
and the live exit criterion over `treedx-live.test.ts` when `scripts/treedx-local.sh`
brings the service up.

### Amendment 2026-09-21 — host-injected context is not conversation
Accepted with the same plan (the human directive: the knowledge layer must not
depend on any project's instruction files — every target project ships its own,
unpredictably). The archive guarantee restates: **every byte of the CONVERSATION
remains retrievable** in chapters or artifacts; host-injected context — project
instruction files (`agent-instructions` events and the `instructions from:`
reminder form), the runtime-context snapshot, the skill catalog, and this plugin's
own TOC notice — is re-derivable project state and is EXCLUDED at the render
chokepoint (`src/injections.ts`), each omission leaving a countable marker.
`stats.messages` counts conversation only, so TOC `(N msgs)` stays honest. The
durable session log is untouched by this (invariant: append-only) — originals live
in the parent session; the screen is archive-time bytes, applied before redaction
(§9) at the same chokepoint. The signature layer has applied the same predicate
since r28; the two now share one implementation so they can never drift. The
model-tape masking rule (AGENTS-BLIND, 2026-09-20) is the test-side half of the
same position: development artifacts, never product facts.

### Amendment 2026-09-20 — rule approval is a per-machine curation fact

Accepted as the P3 plan's single decision point (human-approved with the plan). §7.2's
file-status rewrite replaced by `rule-status` facts in each machine's own edits file
(see §7.2 note for the reason). Everything else in §7 stands.

### Amendment 2026-10-10 — plans are documents of a third kind

Human decision, recorded here because it widens the corpus: besides transcript chapters and curated
rules, a workspace's shared knowledge now also carries **plan documents** — one file per
`exit_plan_mode` submission, `kind: plan`, written into `chapters/` so the §4 transport, the §5
mirror and the §6 index carry and rank them with no special casing.

Rules of the amendment, all enforced by tests (verify.md P12–P14):

- **A plan document's body is the plan, byte for byte.** It is never a summary of one, and the
  enrichment ladder (§6.4) refuses to annotate it: a directive is approved text, and paraphrasing
  an order is the drift the whole store exists to prevent. The guard reads the file's own
  `kind: plan` frontmatter, so renaming cannot disarm it.
- **Superseding never overwrites.** A revised plan is a new document; the earlier one keeps its
  bytes and its status changes only in the sense that the newest submission is operative. Within
  their classes the append-only rules stand; the one sanctioned deletion is operator removal of bad
  chapters (#255), which takes a removed chapter's plan documents and orphaned artifacts with it.
- **Numbering is its own** (`nextPlanNumber`, registry-allocated under a distinct attempt key,
  never a directory scan), so a plan never consumes a chapter number, never reorders the TOC, and
  never collides with a concurrent sibling. Files are `plan-<NNN>-<slug>.md` precisely so a listing
  cannot read as two chapters claiming the same number.
- **Redaction is unchanged and applies identically** (§9): the chokepoint runs over plan text on the
  way to both the blob and the document, so a credential pasted into a plan never reaches the pool.
  The one asymmetry a reader should know: a plan is *deliberately* a human-facing directive, so it
  keeps its own `sha256` (the blob's hash, identical bytes) plus `bodySha256` (the §2.2 anchor
  convention) — two handles, one purpose each, provably the same content.
- **Host-injected context is still not conversation** — but with the one named exception recorded in
  `docs/plans-carriage.md` § 13: the harness's own `plugin: plan-mode / form: notice` mode-flip
  sentence is session state worth keeping, so it archives verbatim. Instruction files, runtime
  snapshots and skill catalogs screen exactly as before, and the topic-signature layer (§4.1)
  keeps the strict predicate so injected text cannot move a chapter boundary.

Design detail and measurements: `docs/plans-carriage.md` §§ 9–13.

### Amendment 2026-10-11 — the index answers at home, and the child is told the verbs

Human directive: *"make sure everything is indexed correctly so that a new session can find the
plans, rules, and other important details when it is asked."* Auditing that claim found the index was
sound and the **access path was not**, in two specific ways — both now closed and pinned:

1. **`chapters_search` required a pool mirror.** With nothing linked it returned an empty list and a
   suggestion to go link a remote — while every chapter, every `kind: plan` document and every rule sat
   in the workspace store, indexable. Search now has two doors over **one shared scorer**
   (`rankEntries`): the materialized mirror when a project is linked, and `buildLocalCorpus` over the
   store when it is not. Deliberate details:
   - **artifacts are not indexed** (they answer to `chapters_artifact`; a blob indexed twice is a second
     index, which §6 forbids);
   - **the door is named in the answer** — "searched this machine's store (N indexed document(s); no pool
     mirror …)" — because a session must never read *this machine only* as *the whole project*;
   - **"nothing matched" and "nothing here" are different results** (`empty` + `documents`), since they
     imply different next actions;
   - if the pool yields nothing, the local store is consulted before answering empty.
2. **The continuation notice taught only `read`.** A child was told chapters exist and how to open one;
   it was never told `chapters_search` or `chapters_artifact` exist. An installed tool that is never
   mentioned is a tool a small model will not reach for, so the notice gains a three-line
   `## Finding things` block naming all three verbs, plus the one fact a child cannot infer — that plans
   are searchable **as plans** (`kind: plan`) and rules arrive from other machines. `retrievalHints`
   (default on) is the switch; off, the notice is byte-identical to the previous shape.

Measured, not assumed: no committed tape contains a seeded notice anywhere in its prefixes (checked
entry-by-entry across the corpus), so the notice change costs no re-record — and the eight-project chain
replays green with it. That is luck of coverage rather than design: no current journey makes a
*continuation child* speak, which is why the child-facing prose is now covered by golden rows here plus
the live-model leg, and why a child that answers a question in a browser is on the open list.

Also landed: **the kernel-drift gate** (`tests/unit/host-seed-contract.test.ts`) — the seeded
`plan/mode` continuation depends on the host knowing that type and treating it as log-only, read from the
kernel's own exported predicates (`KNOWN_SESSION_EVENT_TYPES`, `isSurfaceEligibleType`,
`isAppendSurfaceEvent`) rather than reimplemented, so a kernel change surfaces as a red row instead of a
child that silently stops being gated.

### Amendment 2026-10-20 — rules become two tiers: project (shared, approved) and session (local, derived)

Human directive, in the round that planned it: *"I end up giving the AI agent a bunch of rules
embedded in my requests… these rules just get lost in the noise."* Auditing where they actually get
lost found one concrete hole, not a vague one: the in-place checkpoint composes
`leadSections = [planSection, plotSection]` (`src/engine-core.ts`). **A plan survives a compaction
and a plot survives a compaction; a rule does not.** That, plus a rule set that only ever reaches a
child through the continuation notice with no relevance selection, is the whole motivation.

Six decisions, each narrowing a temptation the discussion produced:

1. **Two tiers, one store** (§7.1). Session rules are `kind: rule` files in the same tree with
   `scope: session` — same numbering, same write-once immutability, same `list`, same index. Absent
   `scope` means `project`, so every rule record on disk before this amendment keeps working with
   unchanged bytes. There is no second rules subsystem to drift.
2. **The global tier was not built, because it already existed.** The request was "carry across my
   checkouts of this repository", and `projectKey` is UUIDv5 over the *canonicalized remote* (§2.3)
   with `harnessId` defaulting to the hostname — so several checkouts of one repo already resolve to
   one rule namespace on one machine. The work became making the four ways that identity silently
   diverges say so (§7.8) instead of inventing a third namespace with a much larger blast radius.
3. **Session activation is derived, never a curation fact** (§7.5). Active iff `scope: session` ∧
   its session is on the current ancestor path ∧ not revoked. `edits/<harness>/curation.jsonl` is
   reserved for human status decisions *and it travels in the pool* — machine-local activation volume
   does not belong there. The 2026-09-20 amendment (approval is a per-machine fact, never a file
   rewrite) is **not** relaxed: it still governs every byte of the shared tier.
4. **Model-captured rules may auto-activate, and only on a verbatim quote** (§7.5, behind
   `rulesEnrichment`, default off — *decided and specified; the P3c build shipped the marker path
   first, so this half is still ahead of the code*). The rejected framing was "the model writes its own governing
   rules with no human gate"; the accepted one is that the machine-local, one-command-reversible,
   never-staged scope makes the blast radius one session tree — so the gate moves from *who clicks*
   to *what the rule is derived from*. An inferred rule with no human sentence behind it waits in
   `list --proposed`. And capture stays off the critical path entirely: the `ADD RULE:` marker is
   deterministic and costs zero model tokens (invariant 1), while the model pass rides §6.2's idle
   batch, because the local server is single-slot and per-turn work queues against the user's own
   turns.
5. **Rules are carried at the moments the head is rebuilt, never injected per request** (§7.6).
   Two measured reasons, not taste: invariant 3 (the system prompt is process-global and
   `systemPrompt` is excluded from our injections on purpose), and the llama.cpp number from
   E3/r23-r28 — a head-position replacement reuses **nothing** (`cacheReuse 0`), so a ruleset that
   churns mid-session is a cache-wipe machine on exactly the target hardware. Between rebuilds the
   human's own bytes are still in the surface; they die only when the surface is replaced, which is
   where they are now re-stated. `chapters_continue` carries both tiers, `chapters_fork` carries
   project only — the *same* `intent` axis that already decides plan bytes (`docs/plans-carriage.md`
   §§ 9–13), not a new distinction.
6. **§7.4 selection is raised from "P3b later" to required, with a floor.** Automatic capture means
   the active set now grows without a human noticing, so always-render-everything stops being
   affordable: pinned (human-set, always) → relevance-selected (the existing `search.rankEntries`,
   never a second ranker) → index-only. Per-tier count caps are **announced**, because selection
   that can silently drop the load-bearing rule would rebuild the original bug inside the fix —
   and a cap that *truncates* would violate §1.2, so the token ceiling still refuses with numbers
   and the count ceiling selects with a visible count. Selection must be a pure function of stored
   inputs (no clock, no readdir order) or two machines disagree about what the agent was told and
   the tape corpus cannot be stable.

Also recorded as accepted consequences: session-scope exclusion happens at the one store→repo mapper
(`planStoreToRepo`) and is proven over **both** providers; a session rule never overrides a project
rule, and conflicts are reported (`/chapters-rule conflicts`, one bounded stream call in the
`elicitedPlot` family) rather than resolved (§7.7); losing a checkout loses its session rules, which
is *re-derivation*, not corruption (§7.5, and the storage warning in `AGENTS.md`); and the agent-
facing surface stays minimal by decision — capture and carriage are invisible to the model, and the
one thing it is told to do is **look the rules up before starting a task** (§7.9), because a tool an
instruction never names does not exist to a small model.

Specification: §7.1 and §7.3–§7.9. Build status and exit criteria: §13 P3c (specified, not yet
built at the time of this amendment — this entry is the decision record, not a claim of behavior).

### Amendment 2026-10-21 (b) — rules reach agents, and agents reach rules (#52)

Two user decisions in the same review round, both about the gap between "the rule exists" and
"the agent in front of the work is told about it".

**1. The preset persona is the instruction channel.** Nothing told a brand-new session, or a delegated
subagent, to use `chapters_rules` / `chapters_search`: a plugin must not contribute a system-prompt
section (§1.3 / invariant 3), and the continuation notice only exists for continuation children. The
sanctioned per-composition channel is the preset's OWN persona row — `@deepseek-ai/dsh-persona`,
prefix/suffix — the mechanism already carrying the `PLOT:` discipline. The shipped suffix now adds a
short "Chapters memory and rules" section: run `chapters_rules` with the task description before a
task and NAME the rules you followed (or say none); for earlier work, decisions, or bug history run
`chapters_search` FIRST instead of re-reading files or asking the human; `chapters_artifact` holds the
oversized bytes; and a delegated child is covered by the same rules and the same archive. It is
per-preset, so a session on `standard` sees none of it. Two couplings are pinned by behaviour, not
comment: the suffix must remain matched by the plot template-echo guard (else every session inherits
its own instruction as a "plot"), and no new prompt variable may appear (`{{model}}` only — an
unregistered variable throws at assembly and kills every turn of every chapters session).

**2. Rule ancestry crosses the delegation edge.** The registry is the sole authority on continuation
lineage and deliberately ignores the kernel header's `parentSession` — correct for numbering and the
TOC, and it left a whole session shape with ZERO rules: a delegated subagent was an unrelated root by
that view. So `session-rules.ruleAncestorSet` walks BOTH edges (registry `parentSession` ∪ header
`parentSession`) transitively, READ-ONLY, writing nothing, and still only UPWARD — a child's
inferences never govern the session that delegated them. Bounded (64 expansions) and loud when the
cap bites (`lineage walk hit its cap…` inside the block, `LINEAGE TRUNCATED:` in `/chapters-rule
active`); an unreadable header contributes no edge rather than breaking a turn. One walk, one builder:
every door, the checkpoint and the surface call `ruleAncestorSet`, and an anti-drift row fails if a
plane computes ancestry by hand again — hand-built ancestry is precisely how the gap appeared.

Consequence, recorded before anyone is surprised by it: this changes a PRODUCT PROMPT (the persona
suffix) and adds a tool, so the browser-plane tapes owe one whole-project re-distill when the host
lock moves to 0.2.x — one re-record pays both debts. Until that runs, no claim about browser-plane
rule carriage is verified.

### Amendment 2026-10-21 — a mined rule is governed by POLICY, not by proof that a human said it

Human directive, one day after the previous entry and against the feature as built: *"I don't like
your approach of making mined rules governing if it appears verbatim in my own words… we need to
assume that the human may not know, which is why they may be using AI in the first place."* The
verbatim-quote gate built under §7.5 is **removed as a condition on activation**.

What was wrong was a category error, and it is worth stating plainly because it is the kind of
error this project keeps making: the gate confused **where a rule came from** with **whether it is
allowed to govern**. Requiring a human sentence behind every mined rule meant the model could only
ever re-state what had already been said — which is exactly what the deterministic `ADD RULE:`
marker does better, because there you know precisely what you got. A tier that can only confirm the
known is not inference; it is a paraphrase of the marker with extra latency. And the honest failure
mode it was built to prevent — the model inventing a rule the human never sanctioned — is the same
failure mode it was built to *cause*: the useful case is the standing order nobody has articulated
yet, and the value of asking a model to look is precisely that it may see one.

**What replaces it.** Four things, all structural — and the reason all four are needed is that
evidence is no longer one of them:

1. `rulesAutoActivate` (default **on**) is the single switch. Off ⇒ every mined rule is written
   `reviewOnly: true` and stays inert until this machine approves it. Review-before-trust is a
   posture a team can choose; it is no longer the default posture.
2. The quote check survives, **demoted to a label**: `stated` (a human sentence backs it) vs
   `inferred` (the model judged it, nobody said it). It renders beside the rule text *with the
   chapter it came from*, in the head, so no inferred rule can govern anonymously. Assistant prose
   stays inadmissible even as a label — a "quote" found only in the model's restatement is
   `inferred`, not `stated`.
3. The agent must **name by id the session rules that shaped its reply** (§7.3's speak-up line),
   or say none did. This is the mechanism the human asked for instead of a gate, and it is better:
   a wrong inference becomes visible at the moment it acts, to the only party who can revoke it,
   rather than being prevented in advance by a test the model can satisfy by quoting badly.
4. The caps stay: 3 mined rules per chapter (counting rules **written**), per-tier display caps
   with the withheld count announced, machine-local scope, never staged to the pool, `revoke` one
   command away.

Two things deliberately **not** relaxed: a session rule never overrides a project rule (§7.7), and
a session rule never becomes a project rule without a human (`promote`/`add`) — promotion is still a human
act. The tier's warrant for governing itself got broader; its warrant for governing *anyone else*
did not change at all.

**Honest limits, recorded at the time of writing.** No live model has mined a real chapter yet (the
dev box's GPU driver was unreachable), so how often a 4B produces a *correct* inference — versus a
confident wrong one that now governs by default — is unmeasured. The default is a bet on the
visibility mechanisms above, and `docs/verify.md` R5 marks the quality half unverified. Anyone
revisiting this should look at the ratio of `stated` to `inferred` on real archives first; if
inferences are wrong more often than a human catches them in replies, the fix is
`rulesAutoActivate: false`, not a new gate.

Implementation: `src/rules.ts` (`basis`/`chapter`/`reviewOnly`, `sessionRuleActive`),
`src/session-rules.ts` (`captureMinedRules` policy + classification), `src/enrich-wire.ts`
(`rulesAutoActivate`, `rulesModel`, dedicated mining call), `src/rules-commands.ts` (`model` verb,
`active` posture). Reversal pinned by a test row, not just described: *"THE REVERSAL, PINNED: an
inferred rule governs on arrival — no human said it."*

### Amendment 2026-12-21 — P0 rules identity and capture scope (#784)

Accepted with the P0 rules-generation correctness plan. The trigger was a measured local store
(`.dsh-chapters/rules/dev2`: 5,250 files, 4,251 named `1000-*`, 5,250 files resolving to only
1,000 ids) and two independent losses: session capture deduped against rules in session trees
that could never activate for the target, and rule identity assumed a three-digit number. This
amendment defines the corrected contract. Code lands separately under #784; this entry is the
docs-first contract.

**Capture tree.** For a session id S, `tree(S)` is `{S} ∪ ancestors(S)` using the SAME
`ruleAncestorSet` walk that activation uses: registry `parentSession` edges (our continuation
lineage) ∪ host-header `parentSession` edges (delegation), transitively, read-only, bounded by
`RULE_LINEAGE_MAX_EXPANSIONS`, root-first. It is a set of session ids; it is not a directory, a
harness namespace or a project. Activation keeps using the resolved ancestor subset exactly as
today (including its truncation flag). For capture dedupe, an unresolved or truncated walk is not
evidence of an ancestor match: capture falls back to S-only body dedupe and reports a diagnostic
naming the failure. It may write a harmless duplicate of an unseen ancestor, but it never
suppresses against an unresolved or unrelated tree.

**Body dedupe follows activation, not storage.** Normalized body comparison is the existing
lowercasing/whitespace collapse; status, pin, review and warrant facts are not inputs to dedupe.
For a capture targeting session S:

| Existing rule | Scope / location | Effect on capture for S |
|---|---|---|
| same normalized body | `scope: session`, `session ∈ tree(S)` (same or ancestor) | dedupes; no new file |
| same normalized body | `scope: session`, `session ∉ tree(S)` | does NOT suppress; write a new session rule for S |
| same normalized body | `scope: project`, same project corpus | dedupes globally (project-rule dedupe stays global) |
| no match | — | write a new session rule for S |

Both capture paths (the deterministic marker and enrichment/mined rules) use this one predicate.
A project-scoped candidate dedupes only against project-scoped rules of the same project, globally;
session rules never suppress project capture. Project-tier body dedupe remains global and is not
narrowed by session ancestry. A session candidate's existing-rule check covers session rules in
the local store (all harness partitions) whose session is in `tree(S)`, plus project-scoped rules
in the same project corpus on this machine (local store/registry and, where available, the linked
mirror).

Why: a rule in an unrelated session tree cannot activate for S (`sessionRuleActive` requires
`session ∈ tree(S)`), so letting it suppress capture silently discards a rule S could use. A rule
already in an ancestor tree is already active for S and must still dedupe. Self-only is the safe
fallback: it may allow a harmless duplicate of an ancestor rule, but it never suppresses a usable
rule.

**Number and ID grammar.** A rule number is a positive decimal integer `n >= 1`, represented
canonically by `String(n).padStart(3, '0')`: `001`…`999`, then `1000`, `12345`, … (minimum width
3, no upper digit ceiling). A rule id is `<harnessId>/<canonical number>`; a rule file stem is
`<canonical number>-<slug>.md`. Parsing accepts any non-empty ASCII digit string in an id tail or
filename prefix, rejects zero and non-decimal input, requires a safe positive integer, and
canonicalizes to the form above (so `10` and `010` both resolve to canonical `010`; canonical
tokens are what files and ids contain). `nextRuleNumber` scans ALL digit lengths in both the
registry records and the on-disk rule files for that harness and returns `max + 1`; there is no
three-digit wrap or reuse. All id parsing and command resolution (`add`, `list`, `view`, `approve`,
`revoke`, `pin`, `active`, migration) uses this grammar, not a `\d{3}` assumption.

**Annotation-path mining contract.** The default annotation pass carries the same inferred-rule
contract as the dedicated mining call (Amendment 2026-10-21): `rules` remains optional, a rule
carries `text`, optional `category`, optional `quote` and optional `basis` (`stated|inferred`), and
the model may infer durable, generalizable standing orders from the chapter even when no human
sentence states one. The parser must accept a rule with no quote; the quote check still CLASSIFIES
the rendered warrant and `rulesAutoActivate` still decides authority. A malformed `rules` value
still never costs the chapter its annotation. Because the annotation call shares its output budget
with title/summary/topics, P1 moves mining to its own bounded call; P0 corrects the contract so the
default path no longer embeds the overturned quote gate.

**Duplicate IDs fail loudly.** A duplicate id exists when two or more distinct rule files (or
distinct registry records with different paths) in the same collection scope resolve to one
canonical `<harness>/<number>`. A mirror copy and its local registry record for the same authored
rule are one resource, not a duplicate. Collection retains every entry; no `Map` keyed by id may
silently overwrite one with another. On collision:

- emit a `rule-id-collision` diagnostic naming the canonical id and every colliding path;
- `/chapters-rule list` shows every colliding row (with path) and returns an error reply whose
  text includes a `RULE ID COLLISION` block naming all paths — it never collapses to one row;
- `view`, `approve`, `revoke`, `pin` and any single-id operation refuse the ambiguous id with an
  error naming every candidate path; they never choose one;
- `chapters_rules` and the rebuilt-head rules block refuse to render when a colliding id is in
  the active candidate set (before display caps/selection), returning a named refusal with the
  ids and paths; collisions outside the active candidate set do not block the head, but
  collection/diagnostics/list still report them. Rules stay additive and non-fatal to
  continuation, like the over-budget refusal;
- existing curation facts keyed by a collided id remain ambiguous and are not guessed at.

**Operator migration for existing collided session rules.** The migration is a human-only operator
operation (no model-visible tool, no auto-run). It targets machine-local `scope: session` files
under `<storeRoot>/rules/**`; the shared mirror is never edited, and a collision group containing
a project-scoped file causes apply to refuse with a loud report (project collisions travel through
the shared pool and need their own decision). The observed `1000-*` files are in this local scope.
It does not run against the maintainer's live store without an explicit operator invocation.

- **Plan.** Group local session rules by canonical id. Within a group, the survivor is the
  lexicographically smallest stored relative path, untouched. Every other file gets a fresh
  canonical number in its harness namespace: allocate from one past the maximum number found in
  the local store and registry records for that harness (all digit lengths), in deterministic
  relative-path order, never reusing a number. A successor is a newly authored rule file with the
  new number/path and the same parsed metadata (including file status, scope, session, provenance,
  warrant, pins and chapter) and byte-identical body; the original write-once file is never
  rewritten in place. Existing numbers not in collision groups are untouched.
- **Dry-run (default).** Read-only: prints collision groups, survivor, every old→new id/path
  mapping, ambiguous curation facts, out-of-scope groups and counts; writes no files, creates no
  migration directory and no journal. It reports an error only on scan/allocation failure (a CLI
  entry point exits non-zero). Apply requires the explicit `apply` verb.
- **Apply and journal.** A migration directory
  `<storeRoot>/rule-migrations/<migrationId>/` holds `journal.jsonl` (append-only JSON Lines,
  `v: 1`) and `quarantine/<original relative path>`. Journal paths are store-root-relative POSIX
  paths; every `sha256` field is the lowercase SHA-256 hex of the exact bytes named. Each event is
  appended and flushed before the next mutation. Minimum events:
  - `migration-start` — `migrationId`, `at`, `storeRoot`, counts planned;
  - `item-intent` — `fromId`, `fromPath`, `toId`, `toPath`, `quarantinePath`,
    `originalSha256`, `successorSha256`, `bodySha256` (written before the first file mutation);
  - `item-quarantined` — `quarantinePath`, verified `sha256`;
  - `item-written` — `toPath`, verified `sha256`;
  - `item-done` — `fromPath` unlinked;
  - `warning` — e.g. ambiguous curation fact or skipped out-of-scope group;
  - `migration-end` — `status: complete | failed`, counts, first failure if any.
  Per item the order is: append `item-intent` → copy the original byte-for-byte to quarantine and
  verify hash → append `item-quarantined` → create the successor with `flag: wx` and verify
  successor hash → append `item-written` → unlink the original only after both copies verify →
  append `item-done`. Any failure stops the run and leaves a journal for rollback; it never
  continues silently. An item with only an intent/quarantine record and no successor leaves its
  original active and is a no-op for rollback cleanup. Apply refuses while another apply lock or an
  incomplete journal exists; with no collision remaining it is an idempotent no-op. If a collided
  id has `rule-status` or `rule-pin` facts, dry-run reports them; apply refuses unless the
  operator explicitly acknowledges ambiguity, in which case facts stay keyed to the survivor id,
  successors receive none, and every fact is journaled as a warning.
- **Rollback.** `rollback <migrationId>` reads the journal in reverse item order. It verifies every
  recorded hash before touching anything: a successor whose bytes changed is refused, never
  deleted or overwritten; an original path holding different bytes is refused, never overwritten.
  For a verified item it moves the successor into the migration directory's `rolled-back/`
  (preserving bytes) and restores the original from quarantine to its original path, verifying
  the original hash; if the original is already present with the recorded hash it is left alone.
  It appends `rollback-start`, `rollback-item-done`, `rollback-refused` (if any) and
  `rollback-end`; quarantine evidence is retained. Rollback is idempotent and restores the
  pre-migration active-store bytes, never a modified write-once record.

**Regression rows (exact names to add in implementation).**

- `session marker capture — identical body in an unrelated session tree still captures`
- `session marker capture — identical body in the same session tree dedupes`
- `session marker capture — identical body in an ancestor session tree dedupes`
- `mined session capture — identical body in an unrelated session tree still captures`
- `mined session capture — identical body in the same session tree dedupes`
- `mined session capture — identical body in an ancestor session tree dedupes`
- `session capture — project-scoped body dedupe remains global across session trees`
- `session capture — unresolved or truncated ancestry dedupes only against the own session`
- `rule numbering — four-digit numbers allocate and parse without reuse`
- `rule numbering — five-digit numbers allocate and parse without reuse`
- `rule id parsing — four- and five-digit ids canonicalize in command resolution`
- `rule id collision — collection reports the id and all paths without overwriting`
- `rule id collision — /chapters-rule list shows every colliding row and a collision error`
- `rule id collision — view/approve/revoke/pin refuse an ambiguous id`
- `rule id collision — chapters_rules and the rebuilt head refuse the ambiguous set`
- `rule id migration — dry-run is read-only and prints the complete renumber plan`
- `rule id migration — apply quarantines originals, writes unique successors, and journals every step`
- `rule id migration — apply is idempotent when no collision remains`
- `rule id migration — rollback restores original bytes and verifies successor hashes`
- `rule id migration — rollback refuses changed successors and preserves evidence`
- `rule id migration — ambiguous curation facts and project-scoped collisions refuse apply`
- `annotation mining contract — prompt allows inference and an optional quote`
- `annotation mining contract — a quote-less inferred rule parses and is labelled inferred`

**Implementation surfaces and writers/readers ledger.** `src/session-rules.ts` owns numbering,
marker/mined capture and their dedupe predicate; `src/rules.ts` owns collectors, canonical ids,
session activation and the one rules-block builder; `src/rules-commands.ts` owns `add`, `list`,
`view`, `approve`, `revoke`, `pin`, `active` and the known-rule merge; `src/tools.ts` owns the
`chapters_rules` door; `src/engine.ts` and `src/index.ts` own the capture wiring and rebuilt-head
renders; a new migration module/operator verb owns plan/apply/rollback. `src/client/` holds no
rule-id cache, so no client mirror is expected to change. The implementation PR carries the full
writers/readers ledger for these facts, including any additional reader found by grep.

### Amendment 2026-12-22 — P1 rules-generation quality: dedicated mining, funnel counters, near-duplicate receipts, and prompt examples (#785)

This is the docs-first contract for #785. Behavior lands separately under that issue. It builds on
#784's P0 contract: tree-scoped capture dedupe, unbounded rule ids, loud collisions, and safe
capture are the baseline. Where this amendment and pre-#784 text disagree, #784 wins; the mining
arrangement below replaces the mining-inside-annotation arrangement in §7.5.

**Mining call boundary.**

- The default annotation completion no longer asks for or parses a `rules` field. The annotation
  contract is title/summary/topics (plus its existing optional fields). A `rules` array volunteered
  by a legacy or misbehaving annotation response is ignored: the dedicated mining call is the one
  writer of mined rules.
- When `rulesEnrichment` is true, every eligible archived chapter gets its own bounded mining call
  through the §6.2 idle batch: one call per chapter per drain, subject to the existing batch cap,
  never per-turn. A failed or refused annotation does not remove the chapter's mining call, and a
  successful mining call is not rolled back by a later annotation failure.
- The route is the conversation route when `rulesModel` is empty or `'conversation'`. An explicit
  `'provider/model'` (or a bare model on the conversation provider) overrides it. An unresolvable
  route is a warning and a failed mining attempt: it writes no rules and no receipt, and the
  annotation is unaffected.
- Input is bounded and explicit: the chapter's verbatim body slice (up to
  `rulesMiningSliceChars`, default 16,000 characters, minimum 4,000, maximum 32,000), the last up
  to four human requests (1,200 characters each), and the final assistant message (1,200
  characters). The total input cap is `rulesMiningInputChars` (default 24,000 characters); any cap
  hit is marked in the input with `…[input truncated]`. The call carries no global system prompt,
  no live-session injections, and no tools.
- The output is the `{"rules":[...]}` object described below, with its own
  `rulesMiningMaxTokens` completion budget (default 4,000). It is never shared with the
  annotation/conflicts budget. The number of rules **written** per chapter remains
  `rulesMinedPerChapter` (default 3); the cap is applied after every dedupe/screen, so skipped
  candidates do not consume it.
- `rulesEnrichment: false` disables all model mining and receipts; the deterministic `ADD RULE:`
  marker path still works. `rulesAutoActivate`, `rulesModel`, quote classification
  (`stated`/`inferred`), redaction, and the rule-file/hash guards keep their P0 meanings.

**Prompt contract.**

The mining prompt carries `RULES_MINING_PROMPT_VERSION = 'rules-mine-v1'`. Any change to the
instructions, examples, or output schema bumps this version. The prompt must:

- ask for durable, generalizable standing orders and explicitly reject one-off task details and
  chapter restatements;
- include worked examples of durable/general rules that SHOULD be emitted, for example:
  - "When a command fails because a required credential is missing, stop and report the missing
    credential; never invent a placeholder token." (durable safety rule)
  - "Run the focused test suite for the touched area before claiming a change works." (durable
    process rule)
- include worked examples of chapter details that MUST NOT be emitted, for example:
  - "The user asked to rename one test file in this task." (one-off task detail)
  - "The model chose the variable name `foo` in this chapter." (chapter detail)
- include an explicit empty answer: when no durable, generalizable rule is supported by the
  chapter, return exactly `{"rules":[]}`. An empty answer is valid and expected; do not pad to the
  cap and do not emit a rule merely because text is available;
- keep `quote` optional: a short verbatim human phrase when available, otherwise empty, never
  fabricated; `basis` is `stated` when a human sentence backs the rule and `inferred` otherwise;
  `category` is a short slug; at most three rules.

A quote is a warrant label, not a gate (Amendment 2026-10-21). A rule with no quote parses and is
labelled `inferred`; the absence of a quote never drops a candidate.

**Near-duplicate detection.**

Exact normalized-body dedupe stays first and keeps #784's tree-scoped scope. After it, each
surviving candidate is compared against existing rules in the same target scope (session rules in
the target's activation tree plus project rules in the same project corpus). The comparison is
deterministic and makes no model call:

- `tokens(s)` is the set of lowercase ASCII alphanumeric tokens of length greater than two from the
  rule body, after whitespace collapse; no stemming, no stopword list, no locale-dependent case
  folding;
- similarity is Jaccard overlap `|A ∩ B| / |A ∪ B|` (0 for an empty token set), and a candidate is
  a near-duplicate when similarity is `>= rulesNearDuplicateThreshold` (default 0.8);
- a near-duplicate in the target scope is suppressed; a match only in an unrelated session tree is
  counted but does not suppress (the P0 tree rule). Project-rule matches suppress according to
  #784's project-tier scope;
- when several existing rules match, the suppression result is a boolean; any matching ids named
  in diagnostics are sorted, never filesystem- or map-order dependent.

Near-duplicate screening runs after exact dedupe and before the written cap. Marker capture is
unchanged; this screen applies to mined candidates only.

**Chapter-mining receipts.**

Receipts are local, append-only JSON Lines at
`<storeRoot>/rule-mining/<harnessId>/receipts.jsonl` (never staged to the pool, never synced,
never model-visible). One line is appended after a completed mining attempt:

```json
{"v":1,"at":"<UTC ISO-8601>","harnessId":"<id>","session":"<session id>","chapter":3,
 "chapterSha256":"<sha256 of the verbatim chapter body bytes>","model":"<provider/model>",
 "promptVersion":"rules-mine-v1","status":"complete",
 "funnel":{"candidates":2,"schemaValid":2,"droppedLength":0,"droppedQuote":0,
           "dedupedSameTree":0,"dedupedOtherTree":0,"nearDuplicateSameTree":0,
           "nearDuplicateOtherTree":0,"written":2,"capped":0},
 "written":["dev2/1001","dev2/1002"]}
```

- `chapterSha256` is the lowercase SHA-256 of the chapter's exact verbatim body bytes, not the
  frontmatter or generated metadata. `model` is the resolved `provider/model`; `promptVersion` is
  the constant above.
- Before a call, the latest receipt for `(harnessId, session, chapter)` is read. If it is
  `complete` and matches the same `chapterSha256`, `model`, and `promptVersion` (and the chapter is
  still active), the call is skipped and the diagnostic says `receipt=hit`. A changed chapter,
  model, or prompt version re-mines and appends a new receipt; earlier lines are retained.
- A valid empty answer (`{"rules":[]}`) is a completed call and writes a receipt with zero written.
  Malformed output/JSON, an unresolvable route, or a failed model/capture attempt writes no
  `complete` receipt, so a later attempt can retry. A receipt proves mining, not annotation;
  annotation keeps its own provenance/idempotence.
- Receipts are inspectable on disk and in the diagnostic sink. They never enter a rule head, notice,
  continuation, or any model-visible prompt.

**Per-chapter funnel counters.**

Each completed call produces one bounded diagnostic line and the same object in the receipt:

```
rule-mining <session>#<chapter>: receipt=new candidates=N schema-valid=N
  dropped-length=N dropped-quote=N deduped-same-tree=N deduped-other-tree=N
  near-duplicate-same-tree=N near-duplicate-other-tree=N written=N capped=N
```

`receipt=hit` reports a skipped call without re-counting it. Counters mean:

| Counter | Meaning |
|---|---|
| `candidates` | raw entries in the model's `rules` array (0 for a valid empty answer) |
| `schemaValid` | entries that are objects with a string `text`; the rest are schema-invalid and are `candidates - schemaValid` |
| `droppedLength` | schema-valid entries whose text is shorter than `RULE_TEXT_MIN` or longer than `RULE_TEXT_CAP * 3` (within that bound, an over-cap text is clamped, not dropped) |
| `droppedQuote` | schema-valid entries whose present `quote` has a non-string type; an absent or empty quote never drops |
| `dedupedSameTree` | exact normalized-body matches in the target scope; skipped |
| `dedupedOtherTree` | exact matches only in unrelated session trees; counted but not skipped (P0 tree scope) |
| `nearDuplicateSameTree` | near-duplicate matches in the target scope; skipped |
| `nearDuplicateOtherTree` | near-duplicate matches only in unrelated session trees; counted but not skipped |
| `written` | rule files created (after the cap) |
| `capped` | surviving, unique candidates not written because `rulesMinedPerChapter` was reached |

Exact screening precedes near-duplicate screening; a candidate that matches exactly is not
re-counted as near-duplicate in the same target scope. The other-tree counters are observability
for #784's "do not suppress against an unrelated tree" rule, not drops. The diagnostic line is
human-facing only and never part of the model-visible context. A `/chapters-status` aggregate may
summarize them with a withheld count, but per-chapter counters must remain available in the
receipts/log for diagnosis.

**Regression rows (exact names to add in implementation).**

- `rule mining — dedicated call is used by default and annotation rules are ignored`
- `rule mining — empty rulesModel and conversation use the conversation route; an explicit route overrides it`
- `rule mining — the dedicated call is idle-batched and never per-turn`
- `rule mining — the dedicated slice and budgets are bounded and separate from annotation`
- `rule mining funnel — counters distinguish no candidates, schema-invalid, length/quote drops, exact dedupe, near-duplicate, and cap`
- `rule mining funnel — other-tree matches are counted but do not suppress (P0 tree scope)`
- `rule mining — near-duplicate detection suppresses same-tree paraphrases and allows other-tree paraphrases`
- `rule mining — near-duplicate threshold and token normalization are deterministic and pinned`
- `rule mining — a receipt records chapter hash, model, prompt version, and funnel counters`
- `rule mining — a fresh receipt skips the call; a changed chapter, model, or prompt version re-mines`
- `rule mining — a valid empty answer writes a receipt; malformed output writes none`
- `rule mining — receipts are local and never enter the sync plan or model context`
- `rule mining — prompt examples separate durable/general rules from one-off task details`
- `rule mining — the prompt requires an explicit empty answer when nothing durable applies`
- `rule mining — the prompt version constant changes when the prompt changes`
- `rule mining — a dedicated mining failure does not block or roll back annotation`

**Implementation surfaces and writers/readers ledger.** `src/enrich.ts` owns the mining prompt,
version constant, parser, slice/input bounds, token normalization and funnel; `src/enrich-wire.ts`
owns the dedicated call, route selection, receipt read/append, near-duplicate handoff and
diagnostics; `src/session-rules.ts` owns capture and the shared exact/near dedupe scope;
`src/rules.ts` owns the body tokenizer/scope reader the predicate reuses; `src/index.ts` and
`src/engine.ts` expose the new config fields, config→wiring plumbing and status; `src/rules-commands.ts`
updates the `/chapters-rule model` help/status text for the changed `rulesModel` meaning. The
writers/readers ledger in the implementation PR must cover every reader of `rulesModel`, mining
receipts, funnel counters, and the changed annotation contract. No client cache or client mirror is
expected to change.

**Verification when behavior lands.** Add the named rows to the focused unit suites and record them
in `docs/verify.md` with the candidate, toolchain and observed output. Run the exact-candidate
typecheck/build, the focused rule/enrichment suites, and an applicable real-model dev-instance
journey showing a dedicated mining call, funnel output, a fresh-receipt skip, and near-duplicate
suppression. Until that evidence exists, P1 behavior is not verified.

### Amendment 2026-12-22 — P2 rules visibility and distribution (#786)

This is the docs-first contract for #786. Behavior lands separately under that issue. It builds on
the P0 and P1 contracts: per-machine approval facts, tree-scoped capture and display remain the
baseline. P2 changes the reading surface and adds an explicit human promotion path; it does not
change capture or mining.

**`chapters_rules` scope, category, and limit.**

- `scope` is `'all'` (default), `'project'`, or `'session'`; any other value is refused with an
  error naming the three allowed values. `project` renders only approved-core project rules;
  `session` renders only the activating session tier; `all` renders both, in the existing project-
  then-session order.
- `category` is an optional case-insensitive exact slug match against the parsed rule category
  (trim whitespace and lowercase before comparing; no substring matching). It applies to both
  tiers after activation and scope, before relevance ranking and caps. `shown` and `withheld` are
  computed over the filtered candidate set.
- `limit` is an optional positive whole number of rules **per tier** for this call. Omitted, it
  uses the configured `projectRulesDisplayCap` / `sessionRulesDisplayCap`. Supplied, it overrides
  both tiers' display caps; zero, negative, fractional, or non-numeric values are refused by name.
  A large limit is never silently clamped; the existing token ceiling still refuses rather than
  clipping, and reports its per-rule token counts.
- Every successful response retains `shown` and `withheld` per tier. The note always says
  `nothing withheld: this is the complete active set` when both counts are zero and names both
  withheld counts otherwise, including when filters or `limit` were supplied. When no rule matches
  a filter/scope, the note names the active scope and category rather than claiming the tier is
  empty.
- The project category directory is included only when the scope includes project AND no `category`
  filter is supplied. `scope: 'session'` omits it (session rules are local directives, not a repo
  category index); a category-filtered response omits it to avoid advertising unselected
  categories.
- The query still feeds relevance; the returned rules are selected from the filtered active set,
  and the existing pinned-first rule is preserved.

**Relevance scoring.**

`selectRules` keeps pinned rules first, then ranks by a deterministic weighted match over the
lowercased query terms:

- query terms are lowercased ASCII alphanumeric tokens of length greater than two, deduplicated;
  a trailing `s` on a term of length greater than three is reduced for comparison on both the query
  and rule-side terms (singular/plural normalization);
- each distinct query term contributes 4 when it matches the rule category, 2 when it matches the
  title, and 1 when it matches the body; the sources are compared as token sets, so a term matching
  category and body contributes both;
- ties keep the existing category ascending, then canonical id ascending order; selection is a pure
  function of rules and topics (no clock, filesystem, or map iteration order).

The weights are fixed in the contract so two machines rank for the same task identically.

**Human-approved promotion of a session rule.**

- A new host-plane operator verb, `/chapters-rule promote <session-rule-id>`, is the deliberate
  promotion path. It is human-typed (no model-visible tool invokes it) and exists in addition to
  the existing `/chapters-rule approve`, which does not promote session rules.
- The id must resolve to exactly one existing row whose scope is `session`; unknown ids, colliding
  ids, and non-session ids are refused with the existing id/collision diagnostics. The source may be
  active or held for review; promotion never changes its active state.
- Promotion creates a NEW project-tier rule file in the local store with a fresh canonical id and
  number (allocated past both tiers' used numbers), `status: proposed`, the source rule's exact body,
  category and title, and preserved provenance fields (`sourceSession`, `derivedFrom`, `basis`,
  `chapter`, `authoredAt`). The source session-rule file is left untouched (write-once). The new
  file is recorded in the local rule registry and synced through the normal project-rule path; it is
  never staged through a session-tier write.
- Promotion never writes a `core` status fact and never activates the project rule. A machine,
  including the promoting machine, still runs `/chapters-rule approve <new-id>` for that rule to
  enter its approved core set. Other machines approve independently after sync.
- If a project-tier rule in the same project corpus already has the same normalized body
  (lowercase + collapsed whitespace), promotion is idempotent: it creates no new file and returns
  that existing project rule's id (or refuses by id collision if that body is itself ambiguous).
  Existing session rules never satisfy this project-tier lookup.
- The model-visible `chapters_rule_propose` tool remains a proposal writer only; P2 adds no
  model-visible auto-promotion, and a session rule is never promoted by mining, approval of the
  session rule, or any background path.

**Regression rows (exact names to add in implementation).**

- `chapters_rules — scope project/session/all filters the rendered tiers`
- `chapters_rules — category filter applies to both tiers and withholds over the filtered set`
- `chapters_rules — limit overrides per-tier caps and still announces withheld counts`
- `chapters_rules — invalid scope or limit is refused by name`
- `chapters_rules — category directory follows scope and is omitted under a category filter`
- `chapters_rules — token budget still refuses rather than clips when limit is high`
- `rules relevance — category and title matches outrank body-only matches`
- `rules relevance — singular/plural normalization is deterministic and pinned`
- `rules relevance — pinned rules remain first and ties keep category/id order`
- `rule promotion — promote creates a new proposed project rule and leaves the session rule untouched`
- `rule promotion — promote preserves source session, category, body, and provenance`
- `rule promotion — promote never approves or activates the new project rule`
- `rule promotion — promote refuses unknown/colliding ids and non-session rules`
- `rule promotion — promote is idempotent for an identical existing project rule`
- `rule promotion — no model-visible tool auto-promotes a session rule`

**Implementation surfaces and writers/readers ledger.** `src/rules.ts` owns scope/category
filtering, the weighted relevance scorer, cap/withheld accounting and section rendering;
`src/session-rules.ts` passes the new options through the shared `renderRulesBlock`; `src/tools.ts`
owns the `scope`/`category`/`limit` argument validation and `chapters_rules` response notes;
`src/rules-commands.ts` owns `promote`, the project-rule file/record write, idempotence lookup and
the changed approve refusal text; `src/index.ts` exposes the host command surface. No new config
key is required (the per-call limit is an argument). The implementation PR carries the
writers/readers ledger for rule rows, relevance selection, cap/withheld counts and promotion.

**Verification when behavior lands.** Add the named rows to the focused suites; update the site
command/rule references; run the exact-candidate typecheck/build and focused + full unit and
integration checks; record the deterministic evidence and an applicable dev-instance journey in
`docs/verify.md`. Until then P2 behavior is not verified.

### Amendment 2026-12-22 — a chapters session must get session rules: active-session priority and annotation-independent mining (#795)

Accepted from the maintainer's live defect report on 0.2.86: this Chapters session
(`session-57f3f89e-efd0-4cfb-95d2-1fc9d3fab9e0`) has four archived chapters and had zero active
session rules. The store carried 3,320 annotation-pending chapters across 36 sessions; the current
session was last in registry iteration and 3,316 pending chapters preceded it. The enrichment queue
walked insertion order (`store.sessions()`), and rule mining ran only inside the annotation ladder:
an already-annotated chapter without a mining receipt was never selected. The queue's last state
was a failing chapter (`enrichment skipped …: error`). The tests that shipped P1 proved an isolated
mining call; they did not prove that a real Chapters session with chapters receives session rules.

**The contract now.**

- **Active session first.** The enrichment/rule-mining queue considers the active session's
  chapters before unrelated pending work. When no active session is known, sessions are considered
  newest first (reverse insertion order), so a just-used session cannot sit under a long historical
  backlog. This changes order only; the batch cap and idempotency keys stay.
- **Mining is independent of annotation freshness.** A chapter that needs rule mining because it
  has no current mining receipt is eligible even when its annotation is already current for the
  configured model. A fresh receipt still skips the call; changed chapter/model/prompt-version
  inputs re-mine. Rule mining remains a separate bounded call, never joined to annotation output.
- **Failure does not starve the rest.** A failing or skipped chapter is reported, and the queue
  continues to process distinct eligible chapters. A queue pass that makes mining progress schedules
  the next pass even when the annotation half did not complete, so an annotation failure cannot
  prevent session rules from landing. A broken route still stops the chase boundedly.
- **Acceptance is live and session-shaped.** A Chapters session with archived chapters must obtain
  active session-tier rules automatically — no project approval and no manual `/chapters-rule
  reprocess` — and they must be visible through `chapters_rules(scope=session)` and the rebuilt
  head. This must be proven on a real Chapters session/rig with older pending work and a failing
  chapter present, not only by an isolated unit fake. The live own-session-shaped acceptance is
  recorded in `docs/verify.md`; project-rule approval is not required for session rules.
- **No store rewrite.** The fix does not migrate, renumber, or destructively edit the live
  `.dsh-chapters` store; mining writes only ordinary session-rule files and receipts.

Implementation surfaces: `src/enrich-wire.ts` (pending eligibility, active-session/newest-first
ordering, receipt index, mining progress), `src/enrich-queue.ts` (chase on mining progress),
`src/engine.ts` (last-session identity), with focused unit rows and a canonical Chapters-session
acceptance check. The existing P1 receipt-, dedupe-, and prompt-version semantics are unchanged.

### Amendment 2026-12-22 — a host restart must wake the enrichment queue (#801)

The 0.2.87 field check found that a restarted host still left existing chapters unmined. The
queue was armed only by `onSyncDone` after a successful sync or by `noteActivity` inside
`#observeRoute`, and `#observeRoute` only runs from `compactIfNeeded`/`compactNow`. A restart
with an existing session and no new archive/sync/compaction callback therefore never armed the
queue; the constructor did not start it and no `session/event` woke it. A startup drain also
would have lost its rules because the engine's `onMinedRules` used `this.lastCwd` (unset until
`#observeRoute`) instead of the resolved chapter cwd.

**The contract now.**

- Construction of the chapters compaction engine starts the enrichment queue through a
  `start()` wake: afterPush/both drains immediately, idle arms the idle timer, and manual stays
  manual. `enrichmentEnabled: false` remains a pure no-op.
- The engine registers a `session/event` wakeup listener. The first event records the active
  session (for priority) and retries the startup wake if construction wiring was not ready; it
  never runs per-event model calls.
- The mining sink uses the chapter job's resolved `cwd` (falling back to the last observed cwd
  only when absent), so a rule mined by the startup drain lands in the correct workspace store.
- The named regression test `restart: engine construction wakes the enrichment queue and mines a pending session rule`
  constructs a fresh engine with a pending chapter and asserts the rule and receipt land without
  any manual reprocess or compaction/sync callback.
- The no-destructive-migration constraint is unchanged. The live session's earlier manually
  mined rules are not touched; this is a trigger fix, not a store rewrite.

Implementation surfaces: `src/enrich-queue.ts` (`start()`), `src/engine.ts` (construction wake,
session-event retry, resolved cwd in the mining sink), with focused unit tests and the site
rules reference updated.

### Amendment 2026-12-22 — shared project-rule ratification: opt-in pool-approved policy (#803)

**Status: design accepted and implemented under #803.** The design below defines the opt-in
mechanism; the implementation contract later in this amendment records how it is encoded.
Local mode remains the default and the per-machine approval boundary (§7.2, §11.3) is unchanged.
No store migration was performed.

The project tier already syncs rule files, but approval is a machine-local curation fact: each
machine's human approves independently. That is the right default for untrusted or disconnected
machines, but it does not let an architect approve a project rule once for the whole team. This
design adds a shared **ratification ledger** for teams that opt into pool-approved policy.

#### Opt-in and pool scope

- Shared ratification is off by default. A project pool opts in through a documented pool-level
  policy setting (`projectRuleRatification: shared`; default `local`). In `local` mode the current
  per-machine behavior and ledger-ignoring behavior are unchanged.
- The ledger belongs to exactly one shared project pool, identified by the pool's existing
  `projectKey` and canonical remote. All sessions and instances syncing that pool see the same
  ledger. Records never travel across projects, and session-tier rules are never ratifiable.
- If a pool is shared across teams, environments or customers, its ratification is shared by all
  of them. Separate policy domains require separate pools; there is no implicit per-harness or
  per-environment sub-scope in a shared record.
- In `shared` mode, project-tier activation comes from the shared ledger, not from local
  `rule-status: core` approval facts. Existing local approval facts remain local data for audit
  and are reported as legacy/local facts; they do not silently become shared approvals. Returning
  a pool to `local` mode restores the existing local behavior without rewriting either store.
  Session rules and their activation are unchanged.

#### Append-only ledger records

The ledger is a single append-only JSONL file in the project pool (proposed path:
`rules/<projectKey>/ratifications.jsonl`). Rule files remain write-once; a record never edits or
deletes a rule file.

Each immutable record carries at least:

- `v`: record schema version (`1`);
- `recordId`: SHA-256 of the canonical JSON of the record's other fields, so changing any field
  changes the record identity;
- `projectKey`: the pool whose policy is being ratified;
- `ruleId`: the full `<harnessId>/<number>` id of a project-tier rule;
- `ruleSha256`: the canonical content hash of that rule (the same provenance hash the rule writer
  binds); an approval applies only while both id and hash match;
- `decision`: `ratify` or `revoke`;
- `mode`: `advisory` or `binding` (required on `ratify`, never inferred);
- `supersedes`: the record ids this record explicitly replaces (empty for a first ratification);
- `approver`: the human identity recorded by the pool's authority mechanism (provider account,
  commit author/signature and merge identity as available);
- `authority`: the authority mechanism and evidence used (for example `codeowners` plus the
  protected-branch merge commit);
- `at`: an informational UTC timestamp, never used to order or resolve records;
- `reason`: a short human rationale.

Records are append-only. A merge that would delete, reorder or rewrite an existing record is
invalid; the reader reports a malformed ledger rather than inventing an order.

#### Human approver authority

- Ratification and shared revocation are human-only commands. The proposed shared verbs are
  `/chapters-rule ratify <rule-id> --advisory|--binding [--reason ...]` and
  `/chapters-rule revoke --shared <rule-id> [--reason ...]`. There is no model-visible tool for
  either; `chapters_rule_propose` and `/chapters-rule promote` remain proposal writers only.
- Authority is the **pool/repository's** authority: a protected branch plus CODEOWNERS or the
  provider's maintainer-review equivalent for a Git pool, or the provider's equivalent owner
  control for a non-Git pool. A machine `harnessId` alone is never authority.
- A record is effective only when it is present in the pool's authoritative history and its
  authority metadata can be checked. A record created on a local branch or awaiting review is
  reported as pending/unratified until merged. If the pool has no configured authority gate, the
  reader reports shared approval as unverified/ineffective rather than trusting the record.
- The plugin records the approver and authority evidence, but the repository's protected-branch
  review is the human gate. An agent can never approve, ratify or revoke a shared record.

#### Advisory and binding semantics

- **Advisory**: a valid ratification makes the project rule effective as `core` on every machine
  in the pool by default. A machine's human may record a **local exception** (proposed human-only
  verb `/chapters-rule except <rule-id> --reason ...`); the exception applies only to that machine,
  is never uploaded as a shared record, and is surfaced in `chapters_rules`, `/chapters-rule
  active` and the rebuilt head as locally excepted. The rule is still governed by the normal
  relevance/display/token selection for advisory rules.
- **Binding**: a valid ratification makes the project rule effective as `core` on every machine in
  the pool. A normal local `revoke` or local exception cannot remove a binding rule. A binding
  rule may be locally suppressed only through an **audited override** (proposed human-only verb
  `/chapters-rule override <rule-id> --reason ... --until <time>`), and only when the project pool
  policy explicitly sets `allowLocalOverride: true` for binding rules; that setting defaults to
  `false`. An audit record is machine-local, must carry a reason and a bounded expiry, is surfaced
  in the head/status as an active override, and never modifies the shared ledger or another
  machine. Expired overrides remain recorded but inert.
- Local exceptions and overrides bind to the ratification `recordId`, rule id and content hash.
  They cannot revoke shared ratification and remain local facts. Changing advisory/binding mode
  requires a new shared ratification record.
- Session rules continue to refine and add, but never override a project rule (§7.7). A local
  exception/override affects only the machine's project-tier view; it does not make a session rule
  project policy.

#### Effective state, conflicts and offline sync

- Effective state is derived from the append-only records using `supersedes`, not timestamps:
  a rule has an effective ratification only when exactly one terminal `ratify` record remains
  (no later record supersedes it), its `ruleSha256` matches the current rule content, and its rule
  file exists as a project rule. `supersedes` forms a directed graph; multiple terminal records
  or a cycle are a **conflict**, and an unknown/invalid superseded record is a malformed-ledger
  diagnostic.
- Conflicting terminal records (for example two offline ratifications or a concurrent ratify and
  revoke) leave the rule **unresolved and inactive**; the head and `/chapters-rule active` name
  every conflicting record id and rule id. They never silently choose the newest timestamp or the
  last synced record. A human resolves the conflict by appending a new `ratify`/`revoke` record
  whose `supersedes` lists all conflicting terminal records.
- Offline a machine uses only its last synced ledger snapshot. It reports the snapshot's pool
  revision/age as a staleness diagnostic, does not infer unseen records, and does not turn local
  exceptions/overrides into shared approvals. When sync resumes it recomputes the terminal state
  deterministically from the merged ledger; any merge conflict is reported as above rather than
  resolved by last-writer-wins.
- A rule whose content hash does not match a ratification is inactive under that record and is
  reported as hash-mismatched. Because rule files are write-once, a changed rule needs a new rule
  id and a new ratification; existing records are never rewritten.

#### Revocation

A shared revocation is an appended `revoke` record that supersedes the active `ratify` record for
the same rule id. It is human-only and authority-gated like ratification. Once merged and synced,
the rule leaves the effective project `core` set on every machine in the pool; the rule file and
ledger history remain intact. Re-activation requires a new human `ratify` record superseding the
revocation. Local exceptions/overrides tied to the revoked `recordId` become inert; no local or
session approval can reactivate a revoked project rule on its own.

#### Reserved display/token budget and refused-with-numbers

Binding rules are team policy and must not disappear because of relevance ranking or a normal
display cap:

- The shared-mode head builder reserves project-tier display slots and token budget for **all
  active binding project rules** before selecting pinned, advisory project and session rules.
  Binding rules are ordered by category and canonical id; ordinary relevance/pinned selection
  never drops them. Advisory and session rules use the remaining slots/token budget with the
  existing withheld counts.
- If the active binding set exceeds the configured project display cap (`projectRulesDisplayCap`)
  or the rules token budget (`coreRulesBudgetTokens`), the builder returns a
  **binding-rules refusal** carrying every binding rule's id, category, token cost, total and the
  configured cap/budget. It never silently caps, truncates or omits a binding rule. The refusal is
  a loud operator-facing/warning path, not a normal withheld count; the project must raise the
  limits or revoke/supersede a binding rule.
- `/chapters-rule active` and `chapters_rules` must expose binding status, local overrides and
  exceptions, and the same refusal/conflict diagnostics. Explicit `scope`/`category` queries may
  narrow what is returned, but must state how many active binding rules the filter excluded; a
  default cap or relevance score can never hide one silently.

#### Local-mode compatibility and non-goals

- Local mode remains the default and keeps the existing per-machine approval semantics, including
  `/chapters-rule approve` and local curation facts. Shared mode is explicit, opt-in, and does not
  rewrite rule files, local curation facts or live stores; no migration is performed automatically.
- This design does not share session rules, does not permit model-authored ratification, does not
  add automatic promotion of session rules, and does not change the existing precedence of
  project rules over session rules.
- Implementation and tests are explicitly out of scope for this docs-only amendment. A later
  issue must add cross-machine synced-approval, revocation, conflict/offline, authority, legacy
  local-fact and binding-budget/refusal tests before shared mode can ship.

#### Implementation contract (2026-12-22, #803)

The accepted design above is implemented with the following concrete encodings. Local mode is
unchanged; shared mode is opt-in.

**Pool policy.** `rules/<projectKey>/ratification-policy.json` in the project mirror/pool is the
policy object. `projectRuleRatification` is `shared` or `local` (default `local`); `allowLocalOverride`
defaults to `false`. Shared mode requires an `authority` object:

```json
{
  "v": 1,
  "projectRuleRatification": "shared",
  "allowLocalOverride": false,
  "authority": {
    "mechanism": "maintainer",
    "branch": "main",
    "approvers": ["Name <email@example.com>"]
  }
}
```

`mechanism` is `maintainer` (the recorded approver must match an `approvers` entry) or `codeowners`
(require a committed `codeownersPath`, default `CODEOWNERS`, in the pool; the repository's protected
branch review remains the authority gate). The implementation verifies that the mirror is a Git
checkout, is on `authority.branch`, has a clean committed ledger, and — when an upstream ref exists —
that the ledger's last commit is reachable from that upstream ref. Missing Git/authority evidence,
an uncommitted ledger, or an unauthorized approver leaves shared records effective only as
**pending/unverified/inactive**, never as policy. A non-Git pool reports unverified; the provider
owner-control equivalent is not approximated by a machine `harnessId`.

**Ledger and local facts.** The shared ledger is `rules/<projectKey>/ratifications.jsonl`. A record's
`recordId` is the lowercase SHA-256 of the canonical JSON of all other fields, with keys sorted
recursively. `supersedes` references records of the same rule; a new record supersedes every current
terminal record for that rule (empty when none). Local exceptions/overrides are append-only curation
facts in `edits/<harness>/curation.jsonl`:

- `rule-exception` / `rule-exception-clear` — advisory local exception keyed by `rule`, `recordId`
  and `ruleSha256`, with a human reason and time;
- `rule-override` / `rule-override-clear` — binding audited override keyed the same way, with a
  reason, `at`, and a boundary `until`.

Only an active fact matching the current terminal ratification id and rule hash has effect. Mode and
record changes make older local facts inert; no local fact is automatically migrated or uploaded as a
shared record.

**Human commands.** The shared verbs are human-only and never exposed as model tools:

- `/chapters-rule ratify <rule-id> --advisory|--binding [--reason <text>]` — appends a shared record
  for an existing project-tier rule; then runs the normal sync attempt and reports whether the record
  is now effective or pending merge.
- `/chapters-rule revoke --shared <rule-id> [--reason <text>]` — requires a terminal ratification and
  appends a revocation superseding it.
- `/chapters-rule except <rule-id> --reason <text>` and `/chapters-rule unexcept <rule-id>` — local
  advisory exception lifecycle; refused for binding rules.
- `/chapters-rule override <rule-id> --until <ISO-8601> --reason <text>` and
  `/chapters-rule unoverride <rule-id>` — local binding override lifecycle, refused unless the pool
  policy sets `allowLocalOverride: true`.
- In shared mode, project-tier `approve`/`revoke` do not activate a rule and return guidance to the
  shared verbs; local-mode `approve`/`revoke` continue to write the existing curation facts. Session
  rules remain local and unratifiable.

**Effective state and display.** In shared mode a project rule is active only from a single terminal
`ratify` record with a matching hash and valid authority; local file status and local `approve`
facts are retained but reported as legacy/local and do not activate it. `revoke` records, conflicts,
malformed records, missing rules and hash mismatches are named diagnostics, not guessed winners.
Advisory exceptions and binding overrides are reported by `/chapters-rule active`, `chapters_rules`,
and the rebuilt head; binding rule lines are labelled `binding`, advisory shared lines `advisory`.
The head builder returns `kind: 'binding-refusal'` with every active binding rule's id, category,
token cost and total against the configured display cap or token budget. It never silently caps,
truncates or omits a binding rule. Explicit scope/category filtering reports how many active binding
rules the filter excluded. In `shared` mode a shared active binding set reserves project slots and
tokens before pinned/advisory/session selection; local mode and pools without shared mode keep the
existing selection and byte shapes.

No rule file is rewritten, no local fact or rule is deleted, and no migration is performed.


### Amendment 2026-12-23 — current-session chapter listing and local-inclusive search (#819)

Human directive: *"We should implement a chapters_list that displays the information you printed out
for the session chapters that is available for the agent. And we should ensure that chapters_search
is actually working as intended. It was not my intention for you to have to run bash commands to read
the chapters."*

Two agent-discovery defects were measured in the 0.2.90 session. First, no model tool listed the
current session's archived chapters with their enriched metadata; reporting the four chapters
required shell `ls`/`read`. Second, `chapters_search` chose the pool mirror whenever one existed and
only fell back to the local store when the pool produced no hits. A weak pool rule hit therefore
suppressed a strong local chapter hit — including the current session's chapters. The local result
paths were also store-relative rather than openable from the workspace.

#### `chapters_list`

`chapters_list` is a read-only chapters-preset tool with no required arguments. It resolves the
caller's session id, reads that session's chapter archive (no pool mirror required), and returns
the active chapters in numeric order. Each response includes the available enriched metadata from
the chapter file: number, title, summary, topics, sequence range, event count (and message count
when the registry has it), token estimate, SHA-256, a workspace-openable path, and generation
provenance (`generated` title/summary/topics entries with model/time/plugin version) when present.
Plan documents (`kind: plan`) are not chapters and are not listed. The result carries the session
id and count; an empty archive returns an empty array with an explanatory note, not an error.
Other sessions' archives are never searched.

The tool is additive: it reads the same chapter files and frontmatter the archive already writes.
It does not create, rewrite, migrate or sync anything.

#### Local-inclusive `chapters_search`

When a pool mirror exists, `chapters_search` searches **both** the local store and the mirror and
ranks the merged result set with the one shared scorer. A pool hit cannot suppress local chapters.
The local store is always searched; the mirror is searched when it exists. Results are merged by
score with deterministic path tie-breaking. A chapter or plan document present in both corpora is
emitted once, with the local copy preferred; other kinds are not collapsed by title. Local result
paths carry the configured store root (`.dsh-chapters/…` when relative), so a hit opens directly
with the read tool. The result note names the doors searched and the local document count when both
doors are in play; it preserves the existing no-mirror, empty-store and pool-miss explanations.
This supersedes the pool-hit-shadowing fallback described in Amendment 2026-10-11.

No new durable schema, transport, approval or migration is introduced. The existing local corpus
scanner and shared ranker remain the only readers/scorers.

### Amendment 2026-12-24 — human mirrors for `chapters_list` and `chapters_search` (#841)

Human directive: *"We should add chapters-list and chapters-search as human executable commands and
they should display all metadata in the frontmatter, including summary, and any other useful metrics
(not the chapter content itself). These commands should display exactly what the chapters_list and
chapters_search commands do so we can see what an agent would see or even add the information to the
context window ourselves to ensure it is represented."*

The host plane now registers `/chapters-list` and `/chapters-search <query> [maxTokens]` as
read-only human commands. They share one payload builder with the agent tools and print the same
one-space pretty-printed JSON: `/chapters-list` returns the calling session's active chapter
inventory (`ok`, `sessionId`, `total`, `chapters` with number, title, summary, topics, seqRange,
events, messages, tokens, sha256, workspace-readable path and generation provenance, plus the
empty-session note); `/chapters-search` returns the workspace search payload (`results` with score,
date, kind, title, topics and workspace-readable path, `total`, `shown`, `budget`, optional `line`,
and the door/coverage note, or the tool's empty/unmatched note). The optional `maxTokens` argument
has the same default and effect as the tool.

Neither command emits chapter or rule body content. Command replies remain command flow nodes with
zero automatic model-context cost; a human who wants the information represented can copy the exact
JSON into the composer. No new durable schema, approval or migration is introduced, and the agent
tool contracts above are unchanged.

---

*Cross-references: invariants and the four invariants — `AGENTS.md`; budget math —
`docs/contract.md` (continuation budget) and `docs/architecture.md` (storage); the engine
seam the composer hooks into — `docs/host-compaction-seam.md`; measured claims cited as
`rNN` — the removed probe record (Git history).*
