#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
image=zeropoint-mcp-gateway:latest
container=zeropoint-mcp-gateway-1
docker image inspect "$image" >/dev/null
docker inspect "$container" --format '{{.State.Running}}' | grep -qx true
docker compose -p zeropoint-mcp -f compose.yaml -f compose.production.yaml config --quiet
curl -sS --max-time 5 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/mcp | grep -Eq '^(401|405)$'
printf '%s\n' 'PASS: image, running gateway, compose configuration and HTTP endpoint. No restart performed.'
