---
name: failure-review
description: Use before designing any behavior that races the host, before releasing any version, and immediately whenever a maintainer reports a live symptom. Enforces the docs/failure-review.md procedure: journey-before-ship, writers/readers ledger, event-timeline tests, promise citation, readable-output claims.
---

# Execute the failure review

The record is [docs/failure-review.md](../../docs/failure-review.md) — the root-cause ledger of
0.2.62→0.2.65, where four releases each shipped a serious Suggested-Next-Step defect. This skill
turns that record into procedure. Read the record's § 2 (cross-cutting causes) and § 3 (cures)
before applying; cite section numbers in what you produce.

## Trigger A — designing behavior that touches a shared fact or races the host

1. Name the FACT (row field, flag, precedence, firing authority).
2. Enumerate EVERY writer and reader: grep the field name, the status union, the flag — across
   `src/` AND `src/client/`. List them in the issue before coding. A mirror (client copy of a
   server truth) must DEFER to the server or prove fold-agreement under interleaving (#613).
3. If the behavior competes with a host component (goal-round-driver, host compaction, status
   dispatch), read the host source under `examples/dsh` and record the ACTUAL decision timings
   (when each side acts after the event). #626 shipped a decision 4.7 s into a race decided at
   +200 ms because this step was skipped after the numbers were already known.
4. Quote the site-doc promise the behavior implements
   (`site/src/content/docs/concepts/…`). If the code and the promise disagree, one of them is a
   bug — the promise wins until the maintainer says otherwise (#620).

## Trigger B — any release (any version, any urgency)

1. **Journey before ship.** Run the user-visible contract end-to-end against the exact
   candidate artifact: the J1–J5 table in docs/failure-review.md § 3.1, plus the journey the
   release itself promises. Live session or rig boot of the built package; paste the event
   sequence or log lines into the release issue. No journey executable = explicit
   "unproven until live" acceptance box on the issue and in the changelog (#599, #620 lessons).
2. **Timeline test for ordering fixes.** A fix whose defect was ordering is verified by driving
   the ordered events with the measured latencies (turn/end → +200 ms driver → +4.7 s offer →
   supersede), not by calling the decision function with pre-resolved state. If the harness
   cannot model it, it is Trigger B.1 territory: live proof.
3. **Writers ledger in the PR body.** From Trigger A.2, current for the final diff. Partial
   coverage says PARTIAL + same-day follow-up issue (#613, #624 lessons).
4. **Ritual in strict order**, each step's output read cleanly before the next:
   candidate CI green → merge → fetch → verify tree → tag → publish wait → executed tarball
   verifier with a discrimination rehearsal against the previous version → main→staging sync →
   close issues with the real outputs. A skipped step is a defect, not a shortcut (#613's sync
   miss, tag-before-confirm lessons).
5. **Readable-output rule.** Any tool result that is garbled, truncated or contradictory is
   RE-RUN, never narrated into claims. Claims cite command output, not memory.

## Trigger C — a maintainer reports a live symptom

1. Treat the report as an acceptance failure, not a question. Build the event map from the
   durable log FIRST (timestamps, seqs, sources); reproduce against the installed artifact;
   only then state the cause. Correct any earlier wrong diagnosis ON THE ISSUE with the map
   attached (#609 took three passes; the map made it one).
2. Check the fact's other writers before declaring the fix complete (Trigger A.2) — the same
   class of defect usually has siblings (#609→#613→#624 were one class, discovered one release
   apart).
3. The reply to the maintainer states: what happened (with numbers), what ships it (issue +
   PR), and what proof closes it (which journey, observed where). "Working as designed" is
   forbidden unless the design matches the quoted promise.
4. Speed yields: do not cut a rush release to answer anger. Three rush releases produced the
   next three incidents.

## Closure

Any deviation from this procedure during the work is recorded on the issue the same day, with
the reason and the risk it created. The failure-review file gains a dated entry when an
incident's ledger (§ 1) changes or a new class appears — evidence is appended, never deleted.
