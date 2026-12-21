# Browser-session credential audit (removed by #777)

Audit date: 2026-12-21. Tracking issue: #778. Follow-up to #776/#777, which removed the
`spikes/` tree (and its tracked probe homes) from `staging`.

No secret values are reproduced here; each removed file held one
`client-connection/browser-session` `grant` record with a 43-character base64url secret.

## Files, history, and records

| Removed file | Introduced in published history | Same file on the unmerged feature branch |
| --- | --- | --- |
| `spikes/push-probe/addtest-home/.credentials.yaml` | `f1d078a` (2026-11-01, `feat: the push transport … (#194) (#217)`) | `b9e8628` |
| `spikes/push-probe/host/probe-home/.credentials.yaml` | `f1d078a` | `f443812` |
| `spikes/push-probe/live-home/.credentials.yaml` | `f1d078a` | `b9e8628` |

All three were removed from `staging` by `e20aacd` (#777). `origin/main` at `55e8d72` (the
0.2.84 release commit) still tracks the three files; they leave the main tree when the already
cleaned `staging` is next merged forward. The unmerged `origin/feature/194-push-transport`
branch still contains them at the earlier commits too.

Each file's record is structurally valid: key `client-connection/browser-session`, `kind: grant`,
payload `version: 1`, one random secret. There is no expiry, authority, or owner field on the
record.

## What the grant is

The Token plugin's browser authentication loads this record as the HMAC-SHA256 **signing
secret** for browser cookies (`examples/dsh/packages/host/authentication-token/src/browser-auth.ts`).
The secret is durable until the credential record is deleted or replaced; the host generates a
new random secret on next activation when the record is absent. `cookieMaxAgeDays` defaults to
**30 days** and is an absolute cookie lifetime. Device Hub logout revokes device/login
credentials and peers; it does not rotate a compromised root signing secret, so a leaked
signing secret requires deleting/replacing the credential record.

## Could any removed grant still be valid today?

**No grant is currently live against a running host.** The decisive check:

- The active profile root uses `~/.dsh/.credentials.yaml`. It has its own
  `client-connection/browser-session` and `client-remote-connection/browser-session` grants,
  and **neither matches any of the three removed secrets**.
- A comparison of 27 local `.credentials.yaml` files across `~/.dsh`, `~/.dsh-bkup`, the
  development homes, the e2e profile bases, the var e2e homes, and the current relevant project
  worktrees found matches only inside copies of the same three removed probe files (five on-disk
  copies per file: the current main checkout, `var/wt-clean`, `dsh-256`, `dsh-260`, and
  `resweep`). Those are duplicate tracked/checkout files, not credentials loaded by a live host.
- The dev stack was down and no `dsh-chapters-*` container was running. No running host was
  observed using the probe-home paths.
- Browser cookies minted when these homes were used (2026-10-31/11-01) would be past the
  default 30-day absolute lifetime by now; they cannot be renewed without a host using the
  same signing secret.

The secrets themselves do not expire. If someone boots a DSH host with one of these probe
homes, that host would load the old signing secret and could mint fresh cookies with it.
They are therefore **dead as live sessions but still compromised signing key material**.

### Rotation / invalidation action

No provider mutation was performed because no removed grant is live. Specifically, the active
`~/.dsh` secrets are distinct, so rotating the live host would only invalidate the maintainer's
working browser login for no benefit.

If a probe home is ever restored or a removed secret is suspected to be active: delete the
`client-connection/browser-session` record through the host credential provider (the credential
provider's `deleteRecord` / auth-provider path), restart the host so activation generates a new
secret, and treat the old secret as retired. Do not rely on a device logout alone.

## Is a history scrub warranted, and what would it cost?

**Recommendation at this time: no full history scrub.** The grants are not active against any
running host, and rotating the live credential is unnecessary. The higher-value, low-cost steps
are: ship the cleaned `staging` tree to `main` in the next normal release (removing the files
from the current main tree), delete the obsolete feature branch and stale worktrees that still
hold copies, and revisit the scrub only if one of these secrets is ever activated or project
policy requires erasing even dead key material from history.

If a scrub is later required, the cost is high:

- The introduction commit is `f1d078a` (2026-11-01). As of this audit, `f1d078a` has **749**
  descendants on `origin/main` and **765** on `origin/staging`; all of those commit hashes and
  all descendants would change.
- **297 refs** contain `f1d078a`, including **52 bare-semver tags, `0.2.33` through `0.2.84`**,
  plus the non-semver `v0.2.78` and hash-named tag. Published tags are immutable by project
  policy, and npm provenance/attestations and existing release records bind to the old commit
  identities; the same npm versions cannot be republished.
- It requires force-pushing rewritten `main`/`staging` and all branches, rewriting or deleting
  the old feature branch, updating or re-cloning every local clone and worktree, and handing
  every open PR/branch dependent on the old commits. Git/GitHub may retain unreachable objects
  and shared refs until support/cache pruning, so even a force-push is not an immediate complete
  erasure.
- A `git filter-repo` scrubs Git objects only; the five on-disk copies of each removed file in
  other worktrees and the current main checkout must be removed separately.

The published npm tarball is not affected: `package.json`'s `files` list contains `lib`,
`cordis.patch.yml`, `docs`, and `README.md`, not `spikes/`. The exposure is the GitHub source
tree/history (and local worktree copies).

## Non-actions recorded

- No history rewrite was performed.
- No live credential/provider rotation was performed (none of the removed grants matched the
  active homes).
- No secret values are recorded in this document or its commit.
