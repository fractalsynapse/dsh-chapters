# DSH Chapters — Development Instance (real models, your config)

One command brings up the harness WITH YOUR MODEL SERVICES AND YOUR CREDENTIALS:
a Web UI for real-UX testing and an SDK API gateway for other applications — no
local model server, no fakes, no separate config to keep in sync. The design was
set by the failure review (`docs/failure-review.md`): claims about UI/UX behavior
must be testable against the real thing, on demand.

## What changed (#629, maintainer directive)

| Was | Now |
| --- | --- |
| vLLM (Qwen3-4B-AWQ) was the default; GPU was a boot dependency | vLLM **removed from this repo** entirely. Real providers (`qwen-token-plan` marketplace) are the only model route. SAIP runs its own inference stack independently. |
| Container config was a bespoke template that drifted from the live host | Your **live profile patch** (`~/.dsh/profiles/web/cordis.patch.yml`) is bind-mounted READ-ONLY and used verbatim. Container necessities ride a separate `--patch` overlay — your file is never rewritten. |
| Two compose files, token pinning by hand, `docker exec` gymnastics to reach anything | `./dev.sh up` — web UI + API gateway, loopback-published ports (3081/8765), generated+persisted gateway token, `./dev.sh proof` for the external roundtrip |
| Secrets referenced in comments/env defaults (`sk-local`) | Keys travel ONLY via environment passthrough. Never files, never logs, never committed. The entrypoint refuses to echo key bytes (pinned by test). |
| Test workspace was an empty container dir | Live web sessions run in **this repo** (mounted rw at /workspace): chapters/goals/enrichment do real work on the real codebase. Gateway-hosted children get their OWN volume workspace — two registries must never share one chapter store. |

## Quick start

```bash
cd dev/install
./dev.sh up            # refuses to boot without QWEN_TOKEN_PLAN_API_KEY in your env
./dev.sh url           # UI address incl. the login token
./dev.sh proof         # external-app real-model roundtrip through the API (exit 0 = PASS)
./dev.sh test npm run test:e2e:replay    # deterministic CI legs
./dev.sh logs          # follow both services
./dev.sh down
```

Requirements: Docker + Compose v2 (validated on Docker 29 / Compose v5.6), Node ≥ 22 on the
host for `external-proof.mjs` (it uses the global `WebSocket`), your provider key exported
(already in `~/.bashrc` on the dev box). No GPU, no model downloads.

### How your config reaches the container

`compose.yml` mounts:

```
${DSH_USER_CONFIG_HOST:-~/.dsh/profiles/web/cordis.patch.yml} -> /user-config/cordis.patch.yml (ro)
```

The entrypoint copies it into each profile as `cordis.patch.yml` **verbatim** (providers,
models, UI settings, marketplace rows — exactly what the live host runs), and writes
container necessities (preset registry selection, sdk host-scope mounts, hosted-store root)
into `container-overlay.yml`, applied via the launcher's `--patch` flag — measured load
order: bundles → cordis.patch.yml → `--patch` overlays, so the overlay only adds what the
profiles need and never restates your rows. With NO mount present (clean checkout, CI),
the built-in dev template composes instead: qwen-token-plan marketplace + env defaults.

Credential flow: `QWEN_TOKEN_PLAN_API_KEY` / `TINYFISH_API_KEY` pass from your shell into
the container environment and reach the providers through their `apiKeyEnv` rows. This was
proven live: initialize + prompt + real `qwen3.8-flash` answer through the gateway with
nothing but the env passthrough — no credentials file needed.

### Hooking other applications into the harness API

The gateway is the external surface: one WebSocket, newline-delimited JSON-RPC, token via
the `dsh-auth.<token>` subprotocol; each connection spawns its own `dsh --profile sdk`
child carrying the chapters preset (and `--patch` overlay, #629).

```bash
./dev.sh token                                   # the generated token (persisted mode 600)
GATEWAY_TOKEN=... node dev/install/external-proof.mjs   # the proof, from the host
```

From your own TypeScript/JS application: vendor `dev/install/sdk-gateway/connector.ts`
(HarnessClient-shaped `connectToGateway(...).run()`; guides: `sdk-gateway/CONNECTOR.md`,
`sdk-gateway/CONSUMER.md`, measured wire analysis in `sdk-service-analysis.md`). The
protocol is raw stdio relay — any method the host adds later passes through untouched.

Measured event shapes (2026-01, this proof): `session.event` notifications nest the event
under `params.event` (`{sessionId, event:{seq,type,data}}`); assistant text is at
`event.data.message.content[]` (block array); idle is a separate `session.status`
notification carrying `sessionId`.

## Running the repo's tests

```bash
docker compose run --rm dsh-test npm run test:unit          # deterministic
docker compose run --rm dsh-test npm run test:e2e:replay    # tape legs, no LLM
docker compose run --rm dsh-test npm run test:e2e:live      # REAL models, your keys
LEG=suite MODE=live bash scripts/e2e-one.sh                 # one live leg, host-run
```

Live legs are NON-deterministic by design and never substitute for the replay gate:
replay keeps CI honest, live keeps reality honest (failure-review §3). When a live leg
fails, follow the single-variable discipline: re-run alone, capture, then judge.

## Troubleshooting (measured history — do not relearn these)

**Published port resets connections (`curl: Recv failure: Connection reset by peer`).**
Host 0.2.x refuses `--host 0.0.0.0` (RCU safety) and Docker's published traffic arrives on
the container's eth0 — a loopback-only bind there means RST. Both fixed since #629: the web
role runs a container-local socat forwarder (`0.0.0.0:3090 → 127.0.0.1:3080`, and the
mapping publishes that on host loopback), the gateway binds wildcard INSIDE the namespace
and publishes loopback OUTSIDE. If you see this again, the image predates #629: rebuild.

**A local proxy intercepts Docker's published ports.** Observed on this box (2026-10-17):
host-side connections to published ports reset even for unrelated listeners. The forwarder
path above resolves it for the web UI; verify with `docker exec dsh-chapters-dev
curl -s http://127.0.0.1:3090/` vs the host curl, and check `env | grep -i proxy`.

**`too many arguments ... web`.** Old image (`dsh --profile web web` form). Rebuild:
`docker compose build dsh-web`.

**Gateway child dies before answering.** `dsh --profile sdk` is stdio-only BY DESIGN
(no port, no HTTP): if a child exits, read `docker logs dsh-chapters-sdk` — child stderr is
relayed there. A stale child can hold boot resources: `docker restart dsh-chapters-sdk`.

**Empty profile `package.json` crash-loop.** The entrypoint deletes zero-byte manifests so
app-boot re-initializes (#19); if it recurs, the image build is ancient.

## Rig gotchas measured the hard way

- **The container needs the BUNDLE layer, not just the host binary.** `@deepseek-ai/dsh` keeps
  `@deepseek-ai/dsh-session` in devDependencies (skipped by `npm -g`), and the registry's `latest`
  tag for the bundle packages is a placeholder. Without `dsh-base`/`dsh-web-app` installed globally
  at the host version, the web UI boots fine but the prompt push transport cannot resolve
  (`Cannot find module '@deepseek-ai/dsh-session'`) and the bar silently degrades to the pull floor —
  the dev instance then tests the fallback, never the promise (issue #643, 2026-11-29). The boot log
  line `prompt push transport LIVE` is the witness; `transport=pull` in a boundary line means the
  bundle layer is missing.

- **npm >= 11 blocks lifecycle scripts by default.** `dev/dsh-host-lock/.npmrc` allow-lists the five
  packages whose scripts the host tree NEEDS (subprocess spawn helper, native bindings). A clone that
  drops it boots, serves the UI, and dies every agent turn with an instant no-assistant response —
  the upstream proxy journal stays EMPTY, which reads like a network bug and is not. If a leg fails
  on one machine but passes on another, run `npm install-scripts ls` inside `dev/dsh-host-lock` FIRST.
- **Fresh scratch worktrees are not proven rigs.** A worktree whose `var/` lacks the anchor/pin state
  the distill flow wrote can derive ambient model ids instead of fixture ids (observed:
  `qwen3.8-flash-next` where the main rig writes the fixture name); its e2e results are UNTRUSTED
  until proven (issue #617 notes, 2026-11-29). Run authoritative legs from the main checkout or CI.

## Uninstall

```bash
./dev/install/uninstall.sh                    # native path: remove plugins from web profile
./dev/install/uninstall.sh --full             # also remove the DSH host install
docker compose -f dev/install/compose.yml down -v   # purge dev containers + volumes
```

## CodeGraph integration

`@jiangzhenguo/dsh-codegraph` is mounted in both profiles (web + sdk). It registers
`codegraph_*` tools (structural search, symbol resolution) backed by the project index,
and its `codegraph_context` injections ride turns as a plugin-kinded user message.
Integration facts come from the upstream source under `examples/` — read it before
touching anything codegraph-shaped (AGENTS efficiency rule).

## SDK architecture reference

The full measured analysis (why stdio-only, how HarnessClient spawns, session
persistence via `session/resume`, auth internals): `sdk-service-analysis.md` and
`sdk-embedding-analysis.md` in this directory. The durable facts survived the #629
rewrite; the vLLM-era tuning notes around them were removed, not forgotten — this
table's history lives in the git log for issues #25/#27/#31/#32/#33/#37/#629.
