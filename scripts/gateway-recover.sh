#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec 9>"${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/zeropoint-recovery.lock"
flock -n 9 || exit 0
if docker inspect zeropoint-mcp-gateway-1 --format '{{.State.Running}}' 2>/dev/null | grep -qx true; then
  if scripts/gateway-health.sh; then exit 0; fi
  sleep 10
  if scripts/gateway-health.sh; then exit 0; fi
  docker restart zeropoint-mcp-gateway-1 >/dev/null
  sleep 15
  if scripts/gateway-health.sh; then exit 0; fi
  scripts/gateway-rollback.sh --restore
  exit $?
fi
docker image inspect zeropoint-mcp-gateway:latest >/dev/null
docker compose -p zeropoint-mcp -f compose.yaml -f compose.production.yaml config --quiet
docker compose -p zeropoint-mcp -f compose.yaml -f compose.production.yaml up -d --no-build --no-recreate gateway
