---
name: dsh-release
description: Use for DSH Chapters issue branches, staging integration, release candidates, production hotfix preparation, or release verification.
---

# Deliver DSH Chapters changes

Follow the [project instructions](../../../AGENTS.md),
[Scaffold release workflow](../release-workflow/SKILL.md) and
[DSH verification](../dsh-verification/SKILL.md). Use the actual GitHub settings
and CI workflows for the candidate. This skill defines DSH conventions within
the user's authority.

## Feature and fix work

Adopt or create the issue with observable acceptance before editing. Start an
issue-numbered branch from the verified latest origin/staging. Keep commits
conventional, imperative and issue-linked. Resolve conflicts on the work branch.
Before opening or merging the PR, verify the intended base and update the work
branch from staging when needed. Refresh affected evidence after changes.

Open the PR to staging with an issue-linked title, scope, acceptance checklist
and actual testing evidence. Use a non-closing issue reference on staging.
Keep acceptance boxes accurate and cross-link the issue and PR. Record material
progress, decisions and blockers on the issue and update the PR with observed
CI results. Keep test and review feedback tied to the current candidate.
Integrate by squash when authorized and all applicable acceptance, checks and
review gates pass. Verify the merge on the fetched target and clean up only the
task-owned branch after checking for later work, open PRs and worktree use.

## Production release

Prepare an authorized candidate from staging to main. Include the version changes
in the reviewed candidate before merge, keeping the manifest, lock root and
plugin version source in agreement. Derive notes and any issue closure references
from the actual previous-release-to-candidate range. List unfinished criteria and
included deficits. Confirm closure eligibility and verified forge behavior.

When opening the release PR from `staging` to `main`, use closing keywords
(`Closes #N`) for every issue that release completes. Use non-closing `Refs #N`
for the release issue and for any issue whose acceptance still needs installed
or live proof. GitHub only auto-closes issues when a closing reference merges
into the default branch; PRs to `staging` must keep using non-closing refs.
Label the release issue and release PR `release`, and label issues left open for
live or installed proof `needs-live-proof`. Label nightly refresh handoffs
`nightly-refresh`. Task-owned branches and superseded nightly branches are
removed by the repository-hygiene workflow; never delete `main`, `staging`,
`gh-pages`, an active PR head, or the rolling nightly branch manually.

Require current CI and relevant installed or live proof as defined by the claims.
Agents never approve PRs. Agents may merge to staging or main only with express
permission from the maintainer, after giving the maintainer the chance to review
the relevant PRs. When a merge to main is needed for debugging or testing
integration work, agents may merge without requiring a review, subject to that
express permission. Agents must never merge to main or cut a tag without express
permission from the maintainer. The maintainer retains production release and
emergency hotfix authority. For an explicitly authorized emergency hotfix, prepare
an isolated branch from main, use the applicable reviewed fast gate and record the
staging reconciliation step. Urgency alone provides no exception. Sync the resulting
main change back to staging under the maintainer's authority.

Use bare semantic versions, with major for breaking changes, minor for features
and patch for fixes, docs or chores. Development prereleases use the established `-dev.N`
suffix. The tag must match the package version and point to the
verified main commit. Pushed tags are immutable: never delete, move or reuse one.
A failed or incorrect published identity gets a new version, with the old one
recorded as superseded or failed. A tag that has remained local may be corrected
before publication.

Verify the authorized tag-triggered release and the actual registry tarball.
Distinguish build, publish, tarball availability, installed proof and the user's
loaded process. Verify environment parity for the intended host — the product's
`/chapters-status` `Version:` line is the proof of what a server actually loaded,
and the repo-bundled parity script stays a CI-only gate (#260: no human-facing
release step runs a checkout script) — then report any drift and the authorized
install or restart needed to deliver the fix.
