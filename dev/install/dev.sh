#!/usr/bin/env bash
# dev.sh — the daily loop for the dsh-chapters development instance (#629).
# Real models from YOUR config and credentials; no local model server exists.
#
#   ./dev.sh up      start web UI + SDK API (needs QWEN_TOKEN_PLAN_API_KEY in env)
#   ./dev.sh url     print UI URL + login token (from the container log)
#   ./dev.sh token   print the gateway token (persisted, mode 600)
#   ./dev.sh proof   external-app roundtrip against your real model (exit 0 = PASS)
#   ./dev.sh test <args...>   run the repo test chain in dsh-test (live env passed)
#   ./dev.sh logs [svc]       follow logs (default: both services)
#   ./dev.sh down             stop; add -v via `docker compose down -v` to purge
set -euo pipefail
cd "$(dirname "$0")"

need_key() {
  if [ -z "${QWEN_TOKEN_PLAN_API_KEY:-}" ] && [ ! -f /user-config-marker 2>/dev/null ]; then
    echo "dev.sh: QWEN_TOKEN_PLAN_API_KEY is not in your environment." >&2
    echo "dev.sh: the instance would boot on template config with NO reachable model." >&2
    echo "dev.sh: export it (it lives in ~/.bashrc on this machine) and retry." >&2
    exit 1
  fi
}

case "${1:-up}" in
  up)
    need_key
    docker compose up -d
    echo ""
    echo "web UI:  http://localhost:${DSH_PORT:-3081}   (./dev.sh url prints the token)"
    echo "API:     ws://localhost:${GATEWAY_PORT:-8765} (token: ./dev.sh token)"
    echo "proof:   ./dev.sh proof"
    ;;
  url)
    TOKEN_LINE="$(docker logs dsh-chapters-dev 2>&1 | grep -oE 'http://127.0.0.1:3080/\?token=[A-Za-z0-9_-]+' | tail -1)"
    if [ -z "$TOKEN_LINE" ]; then echo "no boot token yet — is dsh-chapters-dev up? (docker compose ps)"; exit 1; fi
    echo "${TOKEN_LINE/127.0.0.1:3080/localhost:${DSH_PORT:-3081}}"
    ;;
  token)
    docker exec dsh-chapters-sdk cat /dsh-home/gateway.token
    ;;
  proof)
    GATEWAY_TOKEN="$(docker exec dsh-chapters-sdk cat /dsh-home/gateway.token)" exec node external-proof.mjs
    ;;
  test)
    shift
    need_key
    docker compose run --rm --profile test dsh-test "$@"
    ;;
  logs)
    if [ $# -gt 1 ]; then docker compose logs -f "$2"; else docker compose logs -f dsh-web dsh-agent-api; fi
    ;;
  down)
    docker compose down
    ;;
  *)
    echo "usage: ./dev.sh [up|url|token|proof|test <cmd>|logs [svc]|down]" >&2
    exit 1
    ;;
esac
