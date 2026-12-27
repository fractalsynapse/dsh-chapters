# Failure Review — the Suggested Next Step arc (0.2.62 → 0.2.65), 2026-11-28/29

**Status: OPEN RECORD. This file is the authority on why four consecutive releases each
shipped a serious defect, and what procedure now binds every future release.**

Maintainer directive (2026-11-29, live loop stopped): *"Go through every failure you have
caused with your haphazard release and development strategy… write that to a prominent file
in docs… add the important information to AGENTS.md… make it a skill. We absolutely cannot
ship a product to the public with this performance."*

Read this file **before** designing any behavior that races the host, **before** cutting any
release, and **immediately** when a maintainer reports a symptom. The enforced procedure
lives in [.dsh/skills/failure-review/SKILL.md](../.dsh/skills/failure-review/SKILL.md);
the distilled rules are in `AGENTS.md` § Failure Review.

---

## 1. The ledger

Every entry: symptom → measured evidence → direct cause → why the design allowed it →
why the test system missed it → fix → proof status. Timings are from the durable event log
(session-30472e9d), not recollection.

### F1 — #609: queued injections and the disappearing bar (shipped in 0.2.62, reported 15:02)

- **Symptom.** The maintainer pressed goal play, then the bar's ▶; the bar vanished, a
  queue card appeared, and a 15-minute-stale directive ran mid-turn.
- **Evidence.** `15:02:13` goal resume → `15:02:15` arm + Run of the 14:47-era offer →
  splice `target: next-turn` **behind the running goal turn** → `already pending` errors →
  mid-step consumption → delivered-retirement wrote `off` → bar gone.
- **Direct cause.** No running-gate on either fire path; implicit retirements wrote `off`
  (hidden) instead of `idle` (visible).
- **Design-level cause.** The one-engine invariant lived **in a comment** ("Displace, do
  not defer. One loop owns the next turn") and nothing enforced it at the moment of firing.
  #289's retirement rule and #512's immediate-arm-fire design were each locally defensible
  and jointly produced the failure. No one ran the maintainer's actual three-click flow
  against the shipped build before publishing.
- **Why tests missed it.** Unit rows tested predicates in isolation at zero latency; the
  tape projects never combined a live goal round with an armed prompt loop.
- **Fix.** 0.2.63: `agent.status` fence on both fire paths; `idle` everywhere implicit; only
  explicit off verbs hide the bar. Executed verify-0263 (17/17) against the tarball; 0.2.64
  rehearsal reproduced the old failure, proving the check discriminates.
- **Proof status.** FIXED and live-confirmed (the 04:27-era refusals prove the fence holds).

### F2 — #613: the client-side second firing authority (shipped in 0.2.63, measured overnight)

- **Symptom.** Regular `chapters-prompt: not firing — a turn is running…` cards all over the
  human timeline — machine-paced, nobody pressing anything.
- **Evidence.** Every refused `run` landed 1–10 s after a `step/end→step/start` pair and in
  the SAME second as the bar's own `state` pull, on the dock's command stream (14 refusals,
  0 queue events — the fence held). The maintainer's counter-hypothesis (model calling a
  tool) was tested and refuted: no chapters-prompt tool seat exists.
- **Direct cause.** `baseBarReducer case 'polled'` folded `running: false` on every poll —
  the #221 wire-authority rule written for hosts with NO idle signal — while the host-derived
  running flag fold was idempotent and never re-dispatched. On rc.5, which DOES publish the
  signal, the poll fold silently destroyed it and re-armed the client auto-fire each cycle.
- **Design-level cause.** Two writers of one decision (fire-or-not): the server loop and a
  client mirror, kept in step by a reducer rule whose precondition (edgeless host) no longer
  held. The #609 release added the server fence WITHOUT auditing which other component was
  knocking on it — the audit that found this shipped a release later.
- **Why tests missed it.** The dock's running-fold had unit rows for the edgeless shape;
  no test paired a READY+ARMED state with a polled event arriving mid-round.
- **Fix.** 0.2.64: client auto-fire deleted entirely; the server loop is the single firing
  authority; regression row asserts no client call survives.
- **Proof status.** FIXED; live-confirmed (04:28+ shows no paired refusals post-install).

### F3 — #620-A: yield-forever precedence — autorun mute beside an active goal (shipped in 0.2.63, kept in 0.2.64)

- **Symptom.** The maintainer armed autorun expecting it to replace the goal's fixed
  re-injection with fresh directives (the promise in our own concepts doc). It fired **zero**
  turns in 8.5 hours. *"If autorun doesn't drive the goal turns tell me WHAT IS IT GOOD FOR."*
- **Evidence.** 19:53:33 ARMED → five boundaries (00:40…04:19) each produced a fixed
  `goal_round` and zero `[auto]` turns; the sole exception (04:27:06) fired only because the
  goal was manually paused seconds earlier. The loop's own state read confirmed:
  `autorun: armed (0 round(s) started this process)`.
- **Direct cause.** `maybeFire` held every fire while `goal.phase==='active' &&
  goal.activation==='armed'`; a goal-play re-press (the documented user flow when the bar
  confuses) re-armed the driver, and the loop yielded silently and forever.
- **Design-level cause.** A local rule (#545's race avoidance) was promoted to precedence
  over the feature's stated purpose, and then **defended as "by design"** to the maintainer
  twice ("last-armed wins") instead of recognized as a product bug. The concepts doc
  contradicted the code and nobody reconciled them until the user exploded.
- **Why tests missed it.** The interplay rows pinned the yield behavior itself — a wrong
  contract, tested faithfully. No acceptance journey executed "goal play + autorun on,
  watch the next round" end-to-end, although a live session was available for hours.
- **Fix.** 0.2.65: takeover — an armed loop re-displaces the driver at boundaries and fires.
- **Proof status.** **NOT PROVEN.** 0.2.65's first real boundary FAILED live (see F4). The
  fix exists; the effect does not yet.

### F4 — #626: the takeover placed where it could not win (shipped in 0.2.65, falsified live 06:25)

- **Symptom.** After 0.2.65, the first post-install boundary still arrived as the fixed
  goal_round; the armed loop again started nothing. Watcher verdict: TAKEOVER FAILED.
- **Evidence.** `06:25:07.327` turn/end → `06:25:07.527` **driver injects (+200 ms)** →
  `06:25:07.529` turn/start → `06:25:12.009` **our offer lands (+4.7 s, model latency)** →
  `06:25:12.160` supersede flips the row. The takeover branch in `maybeFire` runs only at
  the ready write — five seconds after the boundary was decided. Dead code by timing.
- **Direct cause.** The decision point was attached to the advice, not the event. The race
  numbers were known (driver commits on status-idle, ~200 ms; generation costs ~5 s) and the
  design ignored them anyway.
- **Design-level cause.** The unit tests for #620 called `maybeFire` with an already-complete
  state and an instantly-available signal: they proved the predicate, not the ordering. A
  race fix verified without a race is not verified.
- **Why tests missed it.** Same as F3: no goal+autorun journey; the tape [prompt] project
  runs no goal at all.
- **Fix (designed, #626).** Displace synchronously in the **turn/end handler**, before the
  runner even starts generating: the host driver's own gates (`drivable()` reads activation;
  `readyToDrive`/`readyAfterCheckpoint` re-check; `competingQueued` stands it down when a
  next-turn message lands first) then leave the boundary idle, and the loop fires ~5 s later
  into a session no one else claimed. The ready-time branch stays only as fallback for
  mid-generation re-arms.
- **Proof status.** UNIMPLEMENTED/UNRELEASED at the time of writing. Until a live boundary
  shows `[auto]` replacing the goal_round, autorun-driving is unproven. **Nothing else ships
  ahead of this.**

### F5 — #624: the unguarded row write (found by audit, not yet released)

- **What.** `turn/start` supersede clears the row, but the runner's terminal `write()`
  replaces it unconditionally: any plane move between claim and write (off-command, external
  writer) resurrects a stale offer over the newer truth. The per-session `section()` chain
  hides this today — by scheduling accident, not construction.
- **How found.** Post-release audit after F4 — which is exactly the audit that SHOULD have
  run before 0.2.65 and would also have found F3/F4. Same class as F2: fix one writer of a
  shared fact, ship, discover the others later.
- **Proof status.** Fix + tests green locally (1847/0), PR #625 open, CI green on a re-run
  after one load-flake leg (#617 class). HELD — no release until #626 lands and this record
  is accepted.

### F6 — Process failures during the same window (each a near-miss or a healed defect)

- **0.2.64 main→staging sync skipped**, discovered while preparing 0.2.65 (healed in the
  0.2.65 prepare chain). The ritual has a sync step; it was executed from memory, not list.
- **A tag push was attempted before CI/merge state was confirmed** during a degraded-tools
  window; verified post-hoc as harmless, but the order violation is on record.
- **Claims made from garbled tool output** during that window (verifier "passes" narrated
  before the file could be read). Every such claim was re-executed from clean output before
  this file; anything not re-executed must be treated as unverified. (This is why the
  skill requires pasting the actual output into the issue.)
- **The 15:02 diagnosis took three passes** (first blamed displacement failure; the
  corrected event map showed displacement worked and the fire timing was the bug). The
  corrections are preserved on the issue — good practice; the bad part is shipping
  corrections while the acceptance journey that would have produced the right first answer
  was available all day.

### F0 — The antecedent pattern: #590 → #599 (0.2.60 → 0.2.62)

The dock reply-row bar was built and shipped on a bundle-reading of the host, retracted
two releases later, after the AGENTS efficiency rule (read `examples/dsh` source first) was
adopted. The Suggested-Next-Step arc repeated the same disease with new organs: parallel
authority (F2), promise drift (F3), timing-blindness (F4). Reading source was the rule;
**auditing authority against the host's real event timeline is the missing rule this record
adds.**

---

### F7 — invisible takeover: the fix worked and logged into a dead sink (0.2.66 candidate, dev instance 2026-11-29 14:4xZ)

J1 run 3 (real models, dev instance): the boundary takeover DID displace the driver — the live
GoalView flipped `armed→disarmed` at the boundary and never re-armed; an `[auto]` suggestion turn
drove the next round. And `docker logs` showed NOTHING: the loop's `deps.log` writes
`ctx.logger.info`, a channel this host does not surface, while every readable `[chapters-prompt]`
line goes through `console.error`. The unit rows passed because they capture `deps.log` directly —
the TESTS read the channel the PRODUCTION host discards. Root pattern of this whole review, one
layer down: **a feature whose only witness is a sink nobody reads is unverified no matter how many
lines it writes.** Cure applied: the loop deps mirror the runner's channel; the regression row is a
byte-pin **with a negative control** (same assertions must fail against the previous head); the
standing J1 assertion checks the visible log, not the callback.

### F8 — the correct hold orphaned the goal (0.2.66 candidate, J1 run 2)

Run 2: takeover displaced the driver at the boundary; the fresh suggestion classified `GOAL:`-edit,
which #113 rightly holds for the human keystroke. Both rules correct, outcome wrong: disarmed
driver + held offer = the objective had no driver at all, silently. Two independently-defensible
owners handed the truth to NOBODY — the ledger's own shape (two writers, one fact) reappearing as
two non-firers. Cure (#639): `slot.boundaryTaken` records a real take; a goal-edit hold that
follows one HANDS THE BOUNDARY BACK through the host's own `GoalService.resume(agent, {id,
revision})` door — never a raw activation poke, never for a goal the human stopped, one-shot (a
fire clears the flag). Spoken loudly. Three loop rows pin exactly the take/never-took/spent cases.

### F9 — the cure shipped its own flake (#635 helper, CI reload/rules/fork legs 2026-11-29)

The renamed-row click hardening added a state assertion comparing `currentSessionId()` (raw
localStorage, `session-` prefixed) with the adopted `sid` (normalized bare uuid by the candidate
scan) — mixed shapes, so `===` could never match whenever the adoption path ran; the 20 s poll
became a NEW deterministic leg-killer on three CI legs. Discovered honestly because the failure
dumped both ids (the #61 evidence rule earning its keep AGAIN). Cure (#638): prefix-insensitive
compare. Pattern: **a state-goal assertion must normalize its identifiers with the same function
on both sides** — rig ids have two shapes by design (log paths want the bare form, app state keeps
the prefix).

### F10 — the dev rig silently tested the FALLBACK transport for the whole life of the push feature (#643, discovered 2026-11-29 19:3xZ)

The product promise (maintainer, absolute): with push transport live, `chapters-prompt` command runs
happen only when a user runs one. The dev instance's container installed ONLY `@deepseek-ai/dsh`
globally; the host manifest keeps `dsh-session` in devDependencies (npm -g skips those) and the
registry's bundle `latest` tags are placeholders. Worse, the resolution seam anchored
`createRequire(process.argv[1])` at the RAW PATH shim — the walk from `/usr/local/bin` never reaches
`/usr/local/lib/node_modules`, so `transport=pull` became permanent container state while the module
sat unused in the host's own 1.6 GB nested closure. The maintainer's flat `~/node_modules/.bin/dsh`
shape coincidentally resolves, so LIVE worked and the rig never did: every push-mode journey was
actually a pull-floor journey, and when the live session still showed mid-round `state` pulls, I
"explained" them by asserting the maintainer's host was missing the module — probed at the WRONG
DIRECTORY (profile node_modules instead of the harness install), pattern-matched the container's
error onto the live box, and defended the theory while the durable log I had printed myself
(65 `plugin:dsh-chapters/prompt` records) sat in the transcript disproving it. The maintainer
found my error by reading their own Settings screen.

Cures shipped together: the realpath of the default anchor with seam anchors verbatim (the actual
cure — the module was always in the host's nested closure); `transport LIVE` confirmed in the
container log; the version pin (the `latest` ARG had frozen the build cache at 0.2.1-rc.2 while live
ran 0.2.2-rc.5); and the J1 journey re-executed in genuine push mode with a pull COUNT as the
assertion — result: **2 chapters-prompt runs, both user-typed; zero `state` pulls; 14 push records;
`[auto]` turns driving the rounds**. My own first "cure" — installing dsh-base/dsh-web-app as global
siblings — was WRONG and got reverted the same hour: the loader saw a second copy of every preset
plugin and 0.2.2-rc.5 refused session create (`agent-preset/invalid: prompt section "tool:bash" is
already registered`), which the push-mode J1 run caught at its New-session step. Two lessons, one
ledger line: **the dev environment must run the same transport class as production**, and **an
install-shape "fix" gets booted and journey-run before it is called a fix** — the refusal was
findable in ten minutes of `docker compose up` plus one click, exactly as it was found. Claims about
an environment get made from that environment's witnesses — never from a sibling's error message.

### F11 — the dev rig had NO client plane at all, for its entire life (#671, found by the chip witness 2026-11-30)

The chip DOM witness found the dock unmounted in the dev container; the installed package had no
`lib/client.js`. Three compounding silences in the Dockerfile: `npm ci --ignore-scripts` broke
tsdown's native deps; `npm run build 2>/dev/null || npx tsc` swallowed the failure and produced a
SERVER-ONLY compile as a "successful" build; the verify step checked `lib/index.js` alone (and
`tsdown.client.config.ts` was never even copied in). Consequence: every UI-plane claim ever made
from the dev instance — bar rendering, seat delivery, chip, dock interactions — was UNVERIFIED by
that box, while its server-plane evidence (doors armed, push records, takeover, `[auto]` turns,
hand-back) was real. The maintainer's live install comes from the registry tarball, which DOES
carry client.js (the verifier read it) — so the bar always worked there and never here. This is
F10's disease at a new layer: the rig tested a strictly lesser artifact than production, and the
build's silent fallback made the lesser artifact look green.

Cures shipped: scripts allowed in the builder (the apt toolchain exists for exactly these native
deps; the lockfile is the trust boundary), client configs copied, no `||` fallback, BOTH entries
verified with a message naming the silent-absence class, and the chip witness (now capturing all
`[client:*]` console lines + DOM counts) is the standing gate that refutes "the UI plane exists"
in ten seconds instead of one release cycle.

Same probe, second hazard: the container's rw repo mount (#629, by design) ran agent turns as
ROOT — one rewrote `.git/index` (breaking git for the host user) and reverted a working-tree edit
mid-release. The dev-platform record must say plainly: **bring the dev stack down before release
work in the mounted checkout**, and the rw mount means the agent can touch the very tree the
release is built from.

And the third finding of the same sweep: `prompt-bar.spec :80`'s 30 s wall-clock for the Run
button — while the SAME leg owns a 200 s quiescence poll for the identical fact (waitForOffer) —
was the deterministic CI killer behind three "migrating" dock-branch failures. Converted, not
re-rolled: the failure review's own cure, applied to the last clock-time expect in that file.

### F12 — a predicate with zero callers: the fire path never consulted the goal, and autorun drove an hour with no authority (#684, live 2026-11-30)

The SAIP model blocked its own goal at 12:30:48 with a durable, substantive reason (11/14 boxes
closed; the remaining 3 need real R2 decisions) — the loop closing on a real judgment. The autorun
loop kept firing `[auto]` turns anyway: 12:31, 12:42, 12:48, still landing at 13:52, driving the
session with no authorized objective. The mechanism is the ledger rule's own blind spot: the
predicate `goalAuthorizesAutorun` EXISTS in prompt-state.ts (written in the #188/#304 era), the
client reducer's comment NAMES the rule ("a loop still firing offers at a blocked goal is the
autorun that outlived its purpose"), unit rows exercise the predicate — and the SERVER fire path
never called it. Zero callers. The rule was true in every place except the one that acts.

This is failure-review pattern #1 (two components, one truth) wearing new clothes: the client knew
the goal was blocked, the display disarmed, and the server kept firing — a mirror that can disagree
is a bug, and here the mirror was right while the engine was deaf. It also refines pattern #2
(writers/readers ledger): enumerating readers must include the readers a rule NEEDS, not just the
ones that exist — a predicate without a wired consumer is documentation, not a gate.

Cure shipped (#684, 0.2.73): `maybeFire` gates on the predicate itself — blocked/complete (or any
unknown phase) ⇒ refuse, LOUDLY (`NOT firing — the goal is blocked; autorun serves the goal, not
the clock`), and disarm the slot to match the client's rule: one predicate, both sides, first real
caller. Paused keeps firing (deliberate, reversible hold, matching #188). Regression rows: behavior
rows for blocked/complete/paused/active AND a byte-pin on the call site — so "the predicate exists"
can never again be mistaken for "the rule is in effect." Standing gate extracted: any PR adding a
policy predicate must name and pin its consumer in the same diff.

### F13 — a fold made the pull unreachable, and unreachable is not absent (#658, 2026-12-01)

The maintainer's instruction was a DELETE: pull mode must not exist in the next release.
0.2.73 shipped the list-store fold instead — after which a healthy tab never pulls — and
declared the sequence done. The whole pull plane shipped with it: refresh(), tick(), the
cadence and mount-discovery pulls, the retry loop, the edge kicks, the staleness confirms,
the parser, the config knob. Behaviorally unreachable; structurally alive. Two failures in
one commit: the instruction's ACCEPTANCE was tested as behavior-equivalence when it was a
code-state demand, and shipping again outranked the ordered sequence (tests → delete → green
→ release) the same way 0.2.63–65 outran J1 — the fourth rep of the oldest pattern here.

Cure (#658): test-first — guard rows in tests/unit/pull-mode-dead.test.ts are the executable
definition of "gone", written BEFORE the surgery; the dev-instance journey
(dev/install/pull-free-journey.mts) proves the pull-free system on real models from the
DURABLE LOG (zero state runs across mount, goal, boundary, offer, reload). Then the deletion:
vocabulary removed from client and server, the degraded error face replacing the silent wait
(an error over a cover, in JSX), and the verifier gained ABSENCE checks with a discrimination
rehearsal — 10 hits on the 0.2.73 client, 0 on the candidate. Standing gate: any issue named
delete/remove is accepted by absence rows and a verifier absence check, never by a behavior
test; a fold that makes a mechanism unreachable does not close it.

### F14 — the drift gates paid out as designed: specs had encoded WHERE the host keeps things (#661)

The rc.2→rc.5 re-anchor lit eight unit rows and most tape legs at once, and NOT ONE pinned
product fact had inverted. What broke was vocabulary and location: emit( → emitLifecycle(,
settleForegroundRun → finishDisposal (different package), observer.settle( → the emission
itself, dsh-client-store deleted with ObservableSnapshot moving to dsh-cordis-client-runner,
the onboarding dialog reskinned (no Configure-later button anymore), sessions filed under the
host default-workspace slug instead of the rig workspace, and zod living twice in one tree
(root floated 4.6.7 while the rc.5 host nests 4.6.6 — the compiler vouching for a copy the
runtime does not use: #128's class, now in the dependency graph). Every red row was a pin
written as a path or an identifier rather than as an invariant.

Cure (binding for every future host bump): when a drift row fires, FIRST re-derive the
invariant against the installed bytes (this campaign: settle-before-dispose and
dispose-before-end both SURVIVED rc.5, re-measured line by line), THEN re-pin the name in the
row's comment with the version and the measurement; never weaken the invariant to pass. Specs
that locate host artifacts locate by ID across the disposable home (allSessionDirs), never by
a computed host path. And before touching ANY assertion on a red leg, discriminate
spec-drift-vs-product-drift with one instrumented run or a dev-instance repro of the same
prompt — the arrival leg's prunes=0 was a stale marker in its OWN verdict sibling
(chip-witness still grepped 'square of 7' after #670 changed the objective) one cheap write
away from being called a product failure.

### F16 — a fact with two writers cannot be patched by bookkeeping (#697/#700, 2026-12-01)

Three consecutive releases answered the same maintainer symptom — *the loop advanced while the
GoalBar read 'inactive'* — by adding intelligence beside the bug: 0.2.75 tracked the goal's phase,
0.2.76 added an ACTOR ledger (who flipped the bit last), 0.2.77 moved the truth into the chip's
wording. Each passed its own tests; each still lost the maintainer's session, because all three
kept the plugin's `GoalService.disarm` (the #620 displacement) alive. One boolean, two hands: the
actor model was not a fix for the two-writers pattern, it WAS the two-writers pattern — a second
component reasoning about a fact the first component kept overwriting. The maintainer's ruling cut
it at the root: *the plugin never writes the goal's activation* — displacement, takeover and
hand-back deleted outright (#700), the fire gate reduced to the goal's STATE (`goalDriverOwnsTheTurn`,
the measured host rule: active+armed yields, present-else halts, none drives), and the chip word
follows the same single predicate so bar and gate agree by construction. Two bindings came with it:
a chip that can render a loop word while a goal exists is a bug regardless of who is right (the
maintainer's 'it should have said loop off' settled the priority: goal state outranks slot state),
and NO RELEASE without the button-journey transcript — `dev/install/goal-stop-journey.mts` clicks
the REAL Pause on the dev instance and judges the durable log, because mocked rows had now
defended this seam three times in a row. Speed was the other accomplice: three same-day releases
each shipped before running the maintainer's own journey — correctness gates first, per the rule
this ledger exists to enforce.

### F15 — the gate that consulted the right object but the wrong dimension: phase said 'active', the human said 'stop' (#691, 2026-12-01)

Three days after #684 closed the blocked-goal hole, the maintainer came back to a session that had
been advancing for half an hour while the GoalBar read **'inactive'** — and the fix they had
ordered for exactly this class (#684: *autorun serves the goal, not the clock*) was in the shipped
bytes. The mechanism looked like F12's recurrence — a gate consulting a partial truth — but it was
one layer subtler: the host encodes a goal's life in TWO fields, and `GoalService.disarm` — the
switch the GoalBar's stop button throws — changes *neither durable phase nor revision*. #684's
gate asked the only question the durable log answers (`phase === 'active'`), and the field that
held the human's intent (`activation`, process-local, WeakMap-held, invisible to the journal) sat
unread — although the module ALREADY contained the two-field rule (`goalDriverOwnsTheTurn`, used
to YIELD to the driver) and the GoalSignal ALREADY carried the field. One boolean, two actors: the
same disarmed state also means *the loop's own takeover displaced the driver* — the #620 ruling —
so a naive `phase && armed` gate would halt the flow it exists to serve.

What this adds to the ledger:

1. **Writers/readers rule, third dimension.** Enumerating writers of a mutable fact is not enough;
   a field written by more than one ACTOR must be read with the actor tracked. The shipped fix is
   an actor model per slot (the loop owns a disarm it caused; an armed sighting stales the claim;
   the next disarmed is a human stop → refuse, name it, self-disarm).
2. **Tests that pin the bug pass green.** Two rows asserted fire-on-disarmed as SPEC ('the driver
   not armed is the same ordinary fire') — a green suite that ENCODED the defect. Flipping them
   was part of the fix; the flipped rows carry the live timestamps that forced them. When a
   maintainer symptom contradicts a green assertion, audit what the assertion was written to
   defend, not just what the source does.
3. **The first cut of the fix was wrong and a test caught it before it shipped.** The
   armed→disarmed transition row (human re-plays, then stops) failed against my own initial gate —
   the stale-claim clearing was missing. Test-first paid for itself inside one sitting.

Durable evidence of the incident: session 30472e9d, last `<goal_round>` 18:32:55Z, turn/end
18:57:02Z, `[auto]` 18:57:08Z on the disarmed goal, manual `autorun off` 19:26:51Z. Release:
0.2.75, no model-facing bytes moved (the corpus replayed the same tapes green).

### F17 — selection order built a compaction plan that did not cover the host's span (#862, found 2026-12-26)

A host `shadowedSeqs` list is in surface order, not ascending sequence order. The compaction plan
took `seqs[0]` as its span start, so when the list led with the new checkpoint's higher sequence and
then carried older retained sequences, the plan began above the host's minimum. Finalization
correctly rejected it (`buildFinalizedChapters: manifest [...] does not cover shadowed [...] —
reconstruction drift`), and the retry queue kept failing; the checkpoint TOC still cited chapters
that were never written. Diagnostics recorded the same mismatch across multiple compactions. The
cure (#862) sorts the reconstructed sequences, absorbs leading/trailing shadowed sequences at
finalize while still refusing interior gaps, and filters prior TOC bullets to readable files.
Evidence: a live summary event's `shadowedSeqs` began `[62964, 62220, 62222, ...]` (minimum 62220,
maximum 64822) while the composed manifest began at 62964.

## 2. Cross-cutting root causes

1. **RC1 — Split fact ownership.** Every defect here is two components holding one truth:
   line row (runner, commands, client cache), running flag (client fold, server seam, host
   driver), fire authority (server loop, client auto-fire), turn precedence (goal driver,
   prompt loop). Fixes touched one writer; the fact's other writers shipped unchanged.
2. **RC2 — Time-blind verification.** All four live failures are ordering/latency failures
   at millisecond scale (+200 ms driver vs +4.7 s generation; same-second poll folds;
   mid-turn writes). Every gate used — unit rows, byte verifiers, function-level executed
   checks — collapses time to zero. A predicate tested with instant signals cannot fail a
   race it would lose in production.
3. **RC3 — Promise drift defended as design.** The site doc states what the feature is for;
   the code contradicted it; symptom reports were answered with mechanism instead of
   judgment. "Working as designed" is admissible only when the design implements the promise.
4. **RC4 — Verification theater.** Checks were selected because they pass cleanly (byte
   greps, fake-store function calls) rather than because they can fail. Discrimination
   rehearsal exists in the ritual and helped — but rehearsal proves the CHECK works, not that
   the FEATURE works. Only the journey proves the feature.
5. **RC5 — Audit sequencing inverted.** The writers/readers audit and the promise-check run
   post-release (or post-incident). Three of six findings would have been caught pre-ship.
6. **RC6 — Ritual compression under anger.** Fast consecutive releases to answer symptoms
   produced new surface area per release; every rush became the next incident. Speed was
   the feature being optimized instead of correctness.

---

## 3. The cures (binding procedure)

### 3.1 Journey-before-ship (kills RC3/RC4 — the central rule)

No release of a behavior with a user-visible contract ships until **the maintainer's stated
workflow is executed end-to-end against the candidate** — live session or a rig boot of the
tarball — and the verbatim transcript (event sequences, log lines) is posted on the release
issue. For this product the standing journey set:

| Journey | Steps | Must observe |
| --- | --- | --- |
| J1 goal+autorun (current contract: #829/#852) | prompt suggestions enabled → goal play → let one round end (no Autorun click) | the goal's own round runs with the pre-step `<goal_round>` composed from the fresh suggestion, NOT the host's fixed goal prompt; `/chapters-prompt state` reports `autorun: armed`; **Run**/**Autorun** are hidden and **Off** remains; the goal stays active+armed; pausing/completing returns the buttons |
| J2 poll-during-round | armed loop, long turn, watch timeline | zero machine-paced refusal cards; zero queue cards |
| J3 stale-offer | let an offer age past a turn start | row is `running`; Run answers "no offer on screen" |
| J4 mid-generation move-on | generation in flight, then `off` | row stays `off`; late write drops, logged |
| J5 restart | kill server at any of the above | rows re-load and parse; no zombie `analyzing`; bar truth restored |

**Amended 2026-12-25 (#829/#852).** The original J1 row (goal play → arm autorun → the next turn
is an `[auto]` suggestion, with a boundary takeover) described the pre-#697/#829 product and is
retained in the record as the incident history; #697/#700 made the goal's driver own the round,
#829 made composition happen in the goal round's pre-step (no `[auto]` turn, nothing displaced),
and #852 made the arming automatic when prompt suggestions are enabled beside an active+armed
goal (Run/Autorun hidden, only Off; buttons return when the goal stops). J1 was never executable
in the tape rig because a goal's round count is machine latency (#138); the live-only
`prompt-goal-live` spec is now the journey vehicle (excluded from the replay corpus by its own
guard), and its pre-#852 displacement test must be rewritten to this contract as part of #852.
Creating a deterministic rig leg remains the § 4 follow-up; live evidence is mandatory before
shipping a behavior whose journey only that class can execute.

**Amended 2026-12-26 (#852).** J5's prompt-Off boundary now has its own live-only process leg:
`tests/e2e/prompt-goal-restart-live.spec.ts` (project `prompt-goal-restart-live`, port 41748).
It switches the session Off, starts a goal and verifies the active+armed goal leaves effective
`autorun` disarmed, pauses only to make the process handoff clean, kills and reboots the host over
the same home, then resumes the goal and requires the hydrated Off to keep `autorun` disarmed,
the goal round to carry the host fixed prompt, and no suggestion generation. The leg owns its boot,
is excluded from `scripts/chain-replay.sh` and the model-free CI acceptance chain, and leaves the
deterministic goal+autorun rig-leg follow-up in § 4 open.

### 3.2 The writers/readers ledger (kills RC1)

Any PR that changes a mutable fact (row field, flag, precedence) must carry in its body:

- every writer of the fact (grep the field and the status union across `src/` INCLUDING
  `src/client/`), every reader, and what this change does to each;
- for client mirrors: either the mirror defers to the server (preferred — #613's lesson) or
  the PR proves the folds agree under interleaving, not just individually.

A fix that covers less than all writers is labeled PARTIAL on the issue, with the remainder
filed the same day — not discovered by the user next week.

### 3.3 Timeline tests (kills RC2)

Ordering/race behavior is tested by DRIVING THE EVENT TIMELINE with the measured deltas:
`turn/end` → +200 ms (driver path) → +4.7 s (generation resolution) → supersede. Where the
rig cannot model it (host listeners are the timer), the candidate gets the journey (3.1) and
the issue keeps an "unproven until live" box. Unit tests that call a decision function with
pre-resolved inputs CANNOT close an ordering defect — do not cite them as if they could.

### 3.4 Promise citation (kills RC3)

Every behavior-change issue quotes the site-doc sentence the behavior must satisfy, or
records that the promise is NEW (docs-first amendment in the same PR). When the maintainer's
report contradicts a defense of "by design", the design is a candidate bug, not the report.

### 3.5 Readable-output rule (kills F6-class process failures)

No claim of "green", "merged", "published" or "verified" without the actual tool output in
hand — a garbled or truncated read means RE-RUN the check, not narrate it. Release ritual in
strict order: candidate CI green → merge → fetch → verify tree → tag → publish wait →
tarball verifier (with discrimination rehearsal) → main→staging sync → close with outputs.

### 3.6 Symptom = acceptance failure (kills the response pattern)

When the maintainer reports a live symptom: (1) build the event map from the durable log
BEFORE proposing cause; (2) reproduce on the installed artifact; (3) only then design;
(4) the fix's acceptance includes the ORIGINAL symptom's journey (J-table) plus the writers
ledger. Answers that explain why the user's expectation is architecturally mis-served must
carry a fix plan in the same message.

---

## 4. Open obligations at the time of writing (all block further shipping)

1. **#626** — boundary-time displacement: implement, timeline-test (3.3), merge, release
   0.2.66 **with #624**, then the J1 live journey IS the release acceptance; if the next
   boundary is not an `[auto]` turn, the release failed and reverts to analysis.
2. **#625/#624** — held PR: merge on green; ships only inside the 0.2.66 ritual.
3. **#617** — the load-flake windows ([enrich] and [prompt] legs both observed): convert the
   timed `expect.poll` waits to quiescence-observed form (the #452 idiom the #456 ratchet
   enforces). Until then, every tape-leg failure needs the single-variable local repro before
   ANY verdict (this was done correctly for #614/#625 — keep doing it).
4. **New rig leg:** goal+autorun as a thirteenth tape project, so J1 runs in CI forever after.
5. Unproven-carryover: F1's live "bar never vanishes behind a queue card" and F3/F4's
   replacement journey were confirmed only on 0.2.63/64-era behavior; re-run J1/J2/J3 after
   0.2.66 installs.
6. Outside this arc but owed: upstream scroll-anchor report (drafted, not filed), SAIP rule
   curation decision, #615 heartbeat-card noise.

**Addendum 2026-12-01 — obligations current as of the 0.2.74 gate (supersedes the 0.2.66
list above; items 1–2 shipped, 3 stands as practice, 4–6 carried):**
1. **#658** — pull-mode deletion: unit rows green, tape legs re-distilled on 0.2.2-rc.5,
   pull-free journey + chip witness green on the dev instance (done 2026-12-01), verifier
   absence checks rehearsed (done) → then 0.2.74 ships. No release before ALL of it.
2. **#661** — re-anchor: drift rows re-pinned (done), the twelve legs re-recorded, the
   corpus-anchor record moved by DATA (host=0.2.2-rc.5 only when every leg re-distills green).
3. Live acceptance for 0.2.73/74: blocked-goal refusal at a real boundary + pull count on
   the maintainer's session (watcher armed 2026-12-01, /tmp/live73-accept.out).
4. Upstream: #664 (EventSource reconnect) and #663 (GoalBar label) await the maintainer's
   filing decision; SAIP rule curation stands.


## 5. The numbers (single source of timing facts used above)

- Goal driver injects at status-idle: **~200 ms** after `turn/end` (06:25:07.327→.527).
- Suggestion generation to `ready`: **~4.3–4.7 s** (06:25:07.709 analyzing → 12.009 ready).
- Bar poll cadence on the live mount: **~10–110 s** between state pulls; same-second run
  knock during the #613 window.
- SAIP goal round lengths: 45–95 minutes; overnight boundaries 00:40/02:05/02:47/03:23/04:19/06:25 UTC.
- Load-flake windows observed: CI+local 2026-11-28 21:50–22:40 UTC ([enrich]); CI 2026-11-29
  05:41–05:57 UTC ([prompt] with local 4/4 green at 06:30).

---

*Corrections to this file are made by adding dated entries, never by deleting evidence —
the same rule the durable log follows (invariant #1). Cross-references: issues #609, #613,
#614, #616, #617, #618, #620, #621, #622, #623, #624, #625, #626; releases 0.2.62–0.2.65.*
