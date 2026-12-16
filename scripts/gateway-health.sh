#!/usr/bin/env bash
set -euo pipefail
code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/mcp)
[[ "$code" == 401 || "$code" == 405 ]]
