#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker image inspect zeropoint-mcp-gateway:known-good >/dev/null
docker compose -p zeropoint-mcp -f compose.yaml -f compose.rollback.yaml config --quiet
if [[ ${1:-} == --check ]]; then exit 0; fi
[[ ${1:-} == --restore ]] || exit 2
docker compose -p zeropoint-mcp -f compose.yaml -f compose.rollback.yaml up -d --no-build gateway
