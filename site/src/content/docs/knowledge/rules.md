---
title: "13. Rules & governance"
description: Two tiers of durable agent steering — team-approved project rules that survive every checkout, and session rules captured from what you actually type.
lastUpdated: true
---

> **Status.** Both tiers ship. The *project* tier has been running since P3; the *session* tier is
> [#50](https://github.com/fractalsynapse/dsh-chapters/issues/50), with the mining posture settled by
> [Amendment 2026-10-21](https://github.com/fractalsynapse/dsh-chapters/blob/main/docs/knowledge-repo.md).
> Two things are honestly unverified: no live model has mined a real chapter yet (so how often an
> inference is *right* is unmeasured), and the browser-plane acceptance is blocked on a host-lock
> move — see `docs/backlog.md`. Neither changes what this page describes.

Rules are short, category-tagged instructions — "check the archive before starting", "always run the
tape replay before tagging" — the steering wheel for agent behavior on a project. They are **chapters
of a different kind**: the same file format, the same write-once store, the same index, the same
search. There is no second rules system to keep in sync.

## The problem the tiers solve

A rule you type into a chat request is real conversation — it is in the durable log — but it is not
*carried*. When the head of a session gets rebuilt, the plugin re-states the working plot and the
active plan into the new head, and it did not re-state rules. So rules faded: at a compaction, and at
every continuation unless someone had deliberately promoted them. Two tiers, one for each direction
that pain comes from:

| | **Project rules** | **Session rules** |
|---|---|---|
| Who writes them | a person, with `/chapters-rule add` (or an agent proposing) | captured for you — the `ADD RULE:` marker, optionally the model |
| Who they bind | this machine, after a human here approves | your session tree — and any subagent delegated from it |
| Where they live | the shared pool (git or TreeDX) | the local store — **never staged to the pool** |
| Reach a branch (`chapters_fork`) | yes | no — a branch is a new direction, not an order |
| Reach a continuation / compaction | yes | yes |

## Project rules

1. **Propose** — `/chapters-rule add <category> "<text>"` (or the model's own
   `chapters_rule_propose` tool). The file is **write-once**: proposed rules are never edited in
   place; you amend with a new id. Proposed rules bind *nothing*.
2. **Review** — `/chapters-rule list [--proposed|--all|--category <c>]`.
3. **Approve** — `/chapters-rule approve <id>` — and this is the load-bearing word.

### Approval is a per-machine curation fact, never a shared rewrite

The single design decision that makes team memory survivable: **approval never rewrites a shared
file**. It is recorded as a machine-local curation fact keyed by your `harnessId` — the same principle
as shadow-by-default vocabulary, and its opposite is every "team prompt" system that turns one
person's `git push` into instructions *everywhere*. On your machine you approve the rules that bind
your agents; a teammate decides their own; nobody governs the other by committing text. `revoke` is
the same fact withdrawn.

### Optional: approve once for the whole team {#shared-ratification}

The per-machine approval boundary above is the default and remains the safe behavior for untrusted or
disconnected machines. A project pool can opt into **shared ratification** when the team wants one
human decision to bind every session and instance that syncs that pool. The opt-in is the committed
pool file `rules/<projectKey>/ratification-policy.json`
(`projectRuleRatification: "shared"`); in local mode the ledger is ignored and every existing
approval behavior is unchanged.

Shared records are append-only JSON Lines in `rules/<projectKey>/ratifications.jsonl`, bound to the
rule id and content hash and authored by a human through `/chapters-rule ratify` or
`/chapters-rule revoke --shared`. There is no model-visible ratification tool. The pool policy names
the authority gate — a maintainer `approvers` list or a committed CODEOWNERS file on a protected
branch — and records only take effect when the policy/ledger are committed on that branch. Records
without valid authority, a matching rule hash, or a single terminal decision are reported inactive,
never guessed; concurrent records resolve only by an explicit human supersession.

An **advisory** shared rule can be locally excepted with `/chapters-rule except <id> --reason ...`
(and cleared with `unexcept`). A **binding** shared rule cannot be locally revoked; if the pool policy
sets `allowLocalOverride: true`, a human may record a bounded, audited local override with
`/chapters-rule override <id> --until <ISO> --reason ...` (cleared with `unoverride`). Both are
machine-local facts and are surfaced in `/chapters-rule active`, `chapters_rules`, and the rebuilt
head. Binding rules receive reserved display/token budget; if they cannot fit, the head returns a
refused-with-numbers diagnostic instead of silently capping or clipping them.

### They already carry across your checkouts

Project rules are keyed by `projectKey`, which is derived from the repository's **remote URL**, not
from a directory path. So five clones of one repo on one machine see one rule set, and every
teammate's clone sees the same rule *files* — only the approval status stays per-machine. No global
tier is needed for that, and none was built: a namespace that spans different projects would put one
team's rules in another team's prompts.

What *can* go wrong is identity silently disagreeing — a checkout with no readable remote falls back
to a path-derived key and gets a private rule set, a checkout whose first remote is a fork derives a
different key, a pool linked through TreeDX keys on the pool location rather than your remote, and a
fresh clone that has not been linked or synced has no rules at all. Those four are reported, not
inferred: the head states `0 project rules — this checkout resolves no knowledge project
(<cwd>); your session rules below are local only. Link one with /chapters-link to inherit the
team's.` (that form appears when session rules govern an unlinked head), and `/chapters-status`
reports `projectKeySource`. Ungoverned must never look like governed. #546 sharpened what the
IDENTITY line treats as drift: a pool bound to its OWN repository (the knowledge repo is not the
code repo — the documented §2.1 design) reports `pool-keyed … rides this bound key`, because the
explicit link is the identity everywhere it governs; the ⚠ alarm fires only for what it was written
for — the SAME remote resolving to two different keys (fork listed first, stale link, canonicalization
damage).

## Session rules

### Capture, at two deliberate speeds

- **`ADD RULE: <text>`** at the start of a line in one of your own messages becomes an active
  session rule immediately, with **zero model tokens** — a deterministic parse on the same turn
  boundary the topic signatures use. The rule body is your sentence, verbatim — with the one
  exception every written text shares: credential redaction (`⟦redacted:credential sha256=…⟧`)
- **Model capture** runs as its own bounded, idle-batched call (`rulesEnrichment`, on by default)
  over a larger chapter slice; it is not part of the annotation completion. Since #529 the enrichment
  queue runs the whole backlog after every archive moment (not on idle alone). **The route it uses is
  a printed fact** — `/chapters-enrich report` names the resolved mining route (the conversation
  route unless `rules.model` overrides it), and `/chapters-rule reprocess [n]` (#578) re-runs rule
  mining ALONE across every existing chapter — the human repair verb for "the model setting changed
  and I want the corpus re-observed", never touching annotations. Exact and near-duplicate checks
  are scoped to the target session's activation tree (project-tier dedupe stays global), and
  per-chapter mining receipts (chapter hash + model + prompt version) make reprocessing idempotent.
  The queue is **active-session first**: the chapters of the session you are using are considered
  before unrelated older backlog, with newest sessions first when no active session is known. A
  chapter already annotated by the current model is still eligible when it has no current mining
  receipt, so updating the plugin backfills session rules for chapters already in the archive — no
  project approval and no manual `/chapters-rule reprocess` needed. A restarted host starts the
  queue at engine construction (and retries on the first session event); a failing chapter is
  reported and does not starve the active session or the rest of the batch.
  It runs *after* a chapter is archived, so a mined rule arrives at the next boundary, not mid-turn —
  the local model server is single-slot and per-turn work would queue against your own conversation.
  **A mined rule governs your session tree as soon as it is written.** It does
  not need to have been said by you first; that was an earlier design and it was dropped, because
  a rule you already stated is a rule you could have written with `ADD RULE:` — the point of asking
  a model to look is that it may see a standing order nobody has articulated. If you would rather
  review before trusting, one setting does that: `rulesAutoActivate: false`, and every mined rule
  then waits, inert, for `approve`.

### What you see, so inference can't hide

Every mined rule is labelled and cited, in the head itself: `stated by you, mined from ch.7` when
one of your sentences backs it, `inferred from ch.7 — nobody said it` when the model's judgement is
the only source. And an agent carrying session rules is told to **name by id the rules that actually
shaped its reply** — say "none" if none applied. That is where a wrong inference surfaces: not blocked
in advance by a test the model could satisfy by quoting badly, but caught at the moment it acts, by
you, who can revoke it in one command.

Two caps bound the damage regardless: at most 3 mined rules per chapter, and a per-tier display
cap on how many rules any head shows (with the withheld count announced, so you always know the
ceiling is what limited it, not the store running dry). The `chapters_rules` door can request a
different per-tier `limit` for one call, filter by `scope` or `category`, and always reports what it
withheld — including when nothing was withheld.

### Duplicate ids fail loudly, and the operator migration is journaled

A rule id is `<harness>/<number>`, and the number is not limited to three digits (`001`…`999`, then
`1000`, `12345`, …). Two distinct rule files resolving to one id are a collision, never a
last-write-wins map: `chapters_rules` and a rebuilt head refuse the ambiguous set, `view`, `approve`,
`revoke` and `pin` refuse the ambiguous id, and `/chapters-rule list` shows every colliding row plus
a `RULE ID COLLISION` error. The human-only `/chapters-rule migrate-ids` dry-run prints the planned
renumbering without writing anything; `apply` quarantines every original, writes a fresh-numbered
successor, and journals each step; `rollback <migration-id>` verifies hashes before restoring the
original bytes. Project/shared-pool collisions are reported but never rewritten by this local
migration.

### Ancestry crosses the delegation edge

A rule you set in a session also governs the work that session delegates. Rule ancestry walks BOTH
lineage edges — the continuation chain the plugin keeps, and the harness header's delegation parent —
transitively and **read-only**, so a subagent inherits its delegator's standing orders without the
archive's lineage bookkeeping changing shape. The walk only goes upward: a subagent's rules never
steer the session that delegated it, and the parent keeps the authority to revoke what the child
picked up. Where an ancestry walk hits its bound (the cap exists — 64 sessions), the bound is
stated where you can read it: `/chapters-rule active` prints `LINEAGE TRUNCATED: …` rather than a
set that looks complete. The rebuilt head renders the selected rules without its own truncation
line today — a stated gap, not a silent one, because `active` is the audit surface for exactly
this.

### Carried at the moments the head is rebuilt

Session rules ride into a continuation notice and into an in-place compaction checkpoint, next to the
plot and the active plan; a fork carries project rules only. They are **not** injected into every
request, which is a measured choice rather than a stylistic one: the global system prompt is off
limits by invariant 3, and on local hardware replacing a block at the head of the prompt reuses no
cache at all — a ruleset that churns mid-session would be a cache-wipe machine on exactly the
hardware this project is for. Between rebuilds your original wording is still in the context; what it
could not survive was the rebuild, and that is what is fixed.

### Kept inside the budget, visibly

Automatic capture means the active set grows on its own, so "render everything" stops being
affordable. Selection has three classes: **pinned** rules (a human pins them; always rendered —
ground rules are old, and any topical or recency ranking evicts them first), **relevance-selected**
  rules (a deterministic weighted selector of its own — pinned first, then category match 4, title
  match 2, body match 1, then category and id; `search.rankEntries` scores the corpus, `selectRules`
  picks the head, and a test row
fails if a THIRD rule-picker appears), and **index-only** rules shown as a one-line category
entry with a path (the category index is built from project-tier rules; withheld session rules
get the count line). Per-tier counts are configurable, and anything the caps drop is
**announced with numbers** — `N more project rule(s) active but not shown — /chapters-rule
active lists them, pin one to keep it here`.
Selection that could silently drop the load-bearing rule would just rebuild the original bug inside
the fix. The token ceiling keeps the old doctrine: over budget it refuses with per-rule numbers, it
never clips.

### The surfaces

```
/chapters-rule add <category> "<text>"      # PROJECT tier, write-once proposal — the reply teaches ADD RULE:
/chapters-rule promote <session-rule-id>    # P2: create a NEW proposed PROJECT rule from a session rule; approve per machine
/chapters-rule list [--all|--proposed|--category <c>|--scope project|session]
/chapters-rule view <id>                    # ONE rule completely: full text, status, basis (#174 — approve deserves a reading surface)
/chapters-rule active                       # exactly what a rebuilt head will show, + withheld counts + mining posture + lineage-bound notes
/chapters-rule approve <id> | revoke <id>   # per-machine curation facts, never a shared rewrite
/chapters-rule ratify <id> --advisory|--binding [--reason <text>]  # opt-in pool-wide human approval
/chapters-rule revoke --shared <id> [--reason <text>]                # opt-in pool-wide human revocation
/chapters-rule except <id> --reason <text> | unexcept <id>           # machine-local advisory exception
/chapters-rule override <id> --until <ISO> --reason <text> | unoverride <id>  # audited local binding override (policy-gated)
/chapters-rule pin <id> | unpin <id>        # the always-rendered class (human-set only)
/chapters-rule model [<provider/model> | clear]   # #506/#510: dedicated mining route at runtime — bare `model` SHOWS it; /chapters-models lists its current value with the other model keys
/chapters-rule conflicts                    # contradictory pairs with ids — one bounded call, report-only
```

### Promotion stays a human act

Nothing about the softer posture changed the boundary that matters: a session rule never overrides a
project rule, and a session rule never becomes one on its own. Promotion is you typing
`/chapters-rule promote <session-rule-id>`: it writes a NEW proposed project rule with the source
body/category/title and preserved provenance, leaves the session file untouched, and does not
approve it. Approval is still you typing `/chapters-rule approve <new-id>` on each machine. A model
may govern the session tree it is working in — it may not govern your team.

## Conflicts

Two live tiers means two sources of "must", and a small model handles a contradiction badly. The
rule is stated to the model in the block itself: **project rules are the team's order; session rules
refine and add; a session rule never overrides a project rule.** `/chapters-rule conflicts` reads the
assembled set and reports contradictory pairs with ids — one bounded model call, report-only, never an
edit (the enrichment pass does NOT flag pairs today — `conflicts` is the only contradiction
surface, and the page says so rather than implying the ladder double-checks). Your two options on a conflict are to
promote a fix to the project rule or revoke the session rule; nothing resolves itself.

## What the agent sees

Deliberately little. Capture, activation, budgeting and carriage happen without the model doing
anything — no bookkeeping it can get wrong, no command it has to remember. The one behavior that
*is* encouraged, in every rebuilt head, is to **look the rules up before starting a task**:
`chapters_rules` with the task description returns the text of the rules that actually apply; it can
also narrow by `scope` (`all` / `project` / `session`), exact `category`, and a per-tier `limit`,
while always naming withheld counts. That is the only rule verb a session is asked to reach for,
because a tool an instruction never names does not exist to a small model.

## Search tie-in

Rules your *own* machine has core-approved get a small rank bonus in search (`rulesCoreBonus`) —
computed per machine at query time, never baked into the shared index shards — so retrieval is tuned
to each machine's governance state without any shared ranking.

Continue: [Enrichment ladder](/knowledge/enrichment/).
