#!/usr/bin/env bash
# Docker entrypoint for the dsh-chapters-dev service image.
#
# Roles (DSH_ROLE env):
#   web      — DSH Web UI on ${DSH_HOST}:${DSH_PORT}
#   gateway  — SDK API gateway: WebSocket↔stdio relay serving `dsh --profile
#              sdk` children to external callers (#25, #629)
#
# Configuration model (#629 — the needs-evolution rewrite):
#   PRIORITY 1 — the USER'S LIVE CONFIG: compose bind-mounts the live profile's
#     cordis.patch.yml read-only at /user-config/cordis.patch.yml. When present,
#     it becomes the profile patch VERBATIM — exact provider list, models, UI
#     settings, marketplace rows. Container necessities ride a separate
#     `--patch` overlay (launcher layers apply AFTER cordis.patch.yml — measured
#     order in profile.ts: bundles → patch → overlays).
#   PRIORITY 2 — template mode: no mount => compose the built-in dev template
#     (real providers only; qwen-token-plan marketplace).
#   THERE IS NO LOCAL MODEL SERVER (#629): vLLM was removed from this repo.
#     Real model services with the user's credentials are the whole point; keys
#     travel ONLY by environment (apiKeyEnv rows), never files, never logs.
#
# Measured history preserved: a profile-dir settings.yaml is read by NOTHING on
# host 0.2.x (#25) — config rides patch layers only.

set -euo pipefail

ROLE="${DSH_ROLE:-web}"
SDK_PROFILE_NAME="${DSH_SDK_PROFILE:-sdk}"
USER_CONFIG="${DSH_USER_CONFIG:-/user-config/cordis.patch.yml}"

# ── Defaults ───────────────────────────────────────────────────────────────────
LLM_CONTEXT_WINDOW="${LLM_CONTEXT_WINDOW:-1000000}"
LLM_MAX_TOKENS="${LLM_MAX_TOKENS:-131072}"
QWEN_TOKEN_PLAN_API_KEY="${QWEN_TOKEN_PLAN_API_KEY:-}"
TINYFISH_API_KEY="${TINYFISH_API_KEY:-}"
# Default provider route for template mode / the status line. The marketplace
# auth rides QWEN_TOKEN_PLAN_API_KEY via apiKeyEnv — proven live (#629).
LLM_PROVIDER="${LLM_PROVIDER:-qwen-token-plan}"
LLM_MODEL="${LLM_MODEL:-qwen3.8-flash}"   # the live host's default agent model
DSH_PORT="${DSH_PORT:-3080}"
# 0.2.x refuses to bind 0.0.0.0 (remote-code-execution safety, startup.js): bind
# loopback INSIDE; published port mappings land on eth0 — a container-local
# socat forwarder bridges them for the web role, and the gateway binds wildcard
# deliberately (namespaced; host exposure stays loopback-published).
DSH_HOST="${DSH_HOST:-127.0.0.1}"
DSH_PROXY_ENABLED="${DSH_PROXY_ENABLED:-1}"
DSH_PROXY_PORT="${DSH_PROXY_PORT:-3090}"
GATEWAY_PORT="${GATEWAY_PORT:-8765}"
GATEWAY_TOKEN="${GATEWAY_TOKEN:-}"
GATEWAY_API_KEYS="${GATEWAY_API_KEYS:-}"
GATEWAY_IDLE_MS="${GATEWAY_IDLE_MS:-1800000}"
GATEWAY_INIT_TIMEOUT_MS="${GATEWAY_INIT_TIMEOUT_MS:-30000}"
# Hosted-archive durability (#33): absolute chapter-store root for non-web
# profiles. /workspace is the repo bind mount (#629) — archives land where the
# developer sees them, gitignored per repo policy.
DSH_CHAPTERS_STORE_ROOT="${DSH_CHAPTERS_STORE_ROOT:-/workspace/.dsh-chapters}"

# ── Seed the credentials document ─────────────────────────────────────────────
# credentials-local refuses world-readable credential files; the image ships
# none, so seed a mode-600 stub. API keys arrive ONLY through env (apiKeyEnv).
CREDENTIALS_FILE="$DSH_HOME/.credentials.yaml"
# #629: with the user's live credentials mounted (read-only), adopt them — that
# is how marketplace GRANT records reach the dev instance, exactly as instructed.
# Structure copied, mode forced 600, contents NEVER logged. Without a mount, the
# empty stub below keeps credentials-local happy (env apiKeyEnv routes still work).
USER_CREDENTIALS="${DSH_USER_CREDENTIALS_FILE:-/user-config/.credentials.yaml}"
if [ -f "$USER_CREDENTIALS" ]; then
  umask 077
  cp "$USER_CREDENTIALS" "$CREDENTIALS_FILE"
  chmod 600 "$CREDENTIALS_FILE"
  echo "[entrypoint] credentials: USER DOCUMENT adopted (mode 600, contents not logged)"
elif [ ! -f "$CREDENTIALS_FILE" ]; then
  echo "[entrypoint] seeding $CREDENTIALS_FILE (mode 600, empty)"
  umask 077
  printf 'version: 1\nrefs: {}\n' > "$CREDENTIALS_FILE"
  chmod 600 "$CREDENTIALS_FILE"
fi

# ── Repair zero-byte profile manifests ────────────────────────────────────────
# An empty manifest is never valid (JSON.parse crash-loop, #19): delete it and
# let app-boot re-initialize. Real bytes (user edits) are left alone.
for p in "$DSH_HOME/profiles"/*/package.json; do
  [ -e "$p" ] || continue
  if [ ! -s "$p" ]; then
    echo "[entrypoint] removing zero-byte profile manifest $p; dsh will re-initialize it"
    rm -f "$p"
  fi
done

# ── Container-necessity overlay rows (#629) ───────────────────────────────────
# These are OURS, never the user's: preset selection, host-scope mounts the sdk
# profile lacks (measured live: without them the chapters preset is DECLARED BUT
# BROKEN in sdk children), and the hosted chapter-store root. Web-app bundle
# already mounts the last two; the subagent rows stay sdk-only (double-mount
# risk), the registry row is universal.
compose_overlay() {
  local profile_dir="$1" out="$2"
  {
    echo "# container overlay — generated by the entrypoint $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    cat <<'REGROW'
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  config:
    default: standard
    selectedDefault: chapters
REGROW
    if ! grep -q "dsh-web-app" "$profile_dir/package.json" 2>/dev/null; then
      cat <<'SETROW'
- insert:
    - id: subagent-model-selection-settings
      name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
- insert:
    - id: workspace-changes
      name: '@deepseek-ai/dsh-workspace-changes'
SETROW
      printf -- "- id: '@fractalsynapse/dsh-chapters'\n  name: '@fractalsynapse/dsh-chapters'\n  config:\n    artifactStoreRoot: %s\n" "$DSH_CHAPTERS_STORE_ROOT"
    fi
  } > "$out"
}

# ── Profile config assembly: USER MOUNT FIRST, else template ──────────────────
# Mount mode copies the user's LIVE patch into the profile dir (the mount is
# read-only; dsh reads the profile file, and a copy keeps boot independent of a
# live-system edit mid-startup). Template mode composes the dev patch, real
# providers only, keeping the shipped template's marketplace row verbatim and
# stripping its vLLM-era llm rows if any survive (#629 removal).
prepare_profile_config() {
  local profile_dir="$1" template="$2"
  mkdir -p "$profile_dir"
  if [ -f "$USER_CONFIG" ]; then
    cp "$USER_CONFIG" "$profile_dir/cordis.patch.yml"
    echo "[entrypoint] profile $(basename "$profile_dir"): USER CONFIG mounted (verbatim, read-only source)"
  else
    {
      echo "# dev template patch composed by the entrypoint at $(date -u +%Y-%m-%dT%H:%M:%SZ) — no live config mounted."
      echo "# real providers only (#629): the template's qwen-token-plan marketplace rows ride whole."
      cat "$template"
      cat <<DEFAULTROW
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: ${LLM_PROVIDER}
    model: ${LLM_MODEL}
    reasoningEffort: medium
DEFAULTROW
    } > "$profile_dir/cordis.patch.yml.tmp"
    mv "$profile_dir/cordis.patch.yml.tmp" "$profile_dir/cordis.patch.yml"
    echo "[entrypoint] profile $(basename "$profile_dir"): dev TEMPLATE (provider $LLM_PROVIDER, model $LLM_MODEL) — mount $USER_CONFIG for live parity"
  fi
  compose_overlay "$profile_dir" "$profile_dir/container-overlay.yml"
}

export QWEN_TOKEN_PLAN_API_KEY
export TINYFISH_API_KEY

case "$ROLE" in
  web)
    PROFILE_DIR="$DSH_HOME/profiles/web"
    prepare_profile_config "$PROFILE_DIR" /app/profile-cordis.patch.yml
    # #629 reachability: dsh binds loopback (host RC-safety) but published ports
    # arrive on eth0 — a container-local forwarder bridges published→loopback.
    if [ "$DSH_PROXY_ENABLED" = "1" ]; then
      socat TCP-LISTEN:"$DSH_PROXY_PORT",fork,reuseaddr "TCP:127.0.0.1:$DSH_PORT" &
      echo "[entrypoint] port forward: 0.0.0.0:${DSH_PROXY_PORT} -> 127.0.0.1:${DSH_PORT}"
    fi
    echo "[entrypoint] Starting DSH Web UI on ${DSH_HOST}:${DSH_PORT} (profile web)"
    echo "[entrypoint] Token plan: $( [ -n "$QWEN_TOKEN_PLAN_API_KEY" ] && echo configured || echo NOT-SET )" # NEVER echo key bytes (#629 leak fix)
    # Launcher form measured on the installed 0.2.2-rc.5 bin: `dsh --profile web
    # --patch <overlay> --host --port` parses (--patch AFTER a bare `dsh web`
    # with trailing options hit "unknown option" in the field; the canonical
    # usage line is `dsh [--profile] <name> [options]`). Overlay applies after
    # the profile layer; --no-open because a container has no browser.
    exec dsh --profile web --patch "$PROFILE_DIR/container-overlay.yml" --host "$DSH_HOST" --port "$DSH_PORT" --no-open
    ;;

  gateway)
    PROFILE_DIR="$DSH_HOME/profiles/$SDK_PROFILE_NAME"
    prepare_profile_config "$PROFILE_DIR" /app/profile-sdk-cordis.patch.yml
    if [ -z "$GATEWAY_TOKEN" ] && [ -f "$DSH_HOME/gateway.token" ]; then
      GATEWAY_TOKEN="$(cat "$DSH_HOME/gateway.token")"
      echo "[entrypoint] gateway token reused from $DSH_HOME/gateway.token"
    elif [ -z "$GATEWAY_TOKEN" ]; then
      GATEWAY_TOKEN="$(head -c 24 /dev/urandom | base64 | tr -d '/+=')"
      umask 077
      printf '%s\n' "$GATEWAY_TOKEN" > "$DSH_HOME/gateway.token"
      echo "[entrypoint] GATEWAY_TOKEN was empty — generated and persisted to $DSH_HOME/gateway.token (mode 600)."
      echo "[entrypoint] consumers: read the file (docker exec ... cat /dsh-home/gateway.token) or pin GATEWAY_TOKEN in the environment."
    fi
    export GATEWAY_PORT GATEWAY_TOKEN GATEWAY_API_KEYS GATEWAY_IDLE_MS GATEWAY_INIT_TIMEOUT_MS
    # wildcard bind INSIDE the namespaced net; host exposure is loopback-published.
    export DSH_GATEWAY_BIND="${DSH_GATEWAY_BIND:-0.0.0.0}"
    export DSH_SDK_PROFILE="$SDK_PROFILE_NAME"
    # the overlay rides every child spawn (#629: gateway passes DSH_PROFILE_PATCH)
    export DSH_PROFILE_PATCH="$PROFILE_DIR/container-overlay.yml"
    echo "[entrypoint] Starting SDK API gateway on ${DSH_GATEWAY_BIND}:${GATEWAY_PORT} (profile $SDK_PROFILE_NAME)"
    echo "[entrypoint] Token plan: $( [ -n "$QWEN_TOKEN_PLAN_API_KEY" ] && echo configured || echo NOT-SET ) | model: $LLM_PROVIDER/$LLM_MODEL" # never echo key bytes
    exec node /gateway/gateway.mjs
    ;;

  *)
    echo "[entrypoint] unknown DSH_ROLE '$ROLE' (expected: web | gateway)" >&2
    exit 1
    ;;
esac
