#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "Install Node.js >=22.12 and npm from your trusted OS package source first." >&2; exit 1
fi
node -e 'const [m,n]=process.versions.node.split(".").map(Number);if(m<22||(m===22&&n<12))process.exit(1)' || { echo "Node.js >=22.12 required." >&2; exit 1; }
if [[ $# != 1 || ! "$1" =~ ^[a-z][a-z0-9-]{0,23}$ ]]; then
  echo "Usage: bash scripts/start-agent.sh DEVICE_ID" >&2; exit 1
fi
config=".env.agent.$1"
[[ -f "$config" && ! -L "$config" ]] || { echo "Missing private agent configuration: $config" >&2; exit 1; }
chmod 600 "$config"
if [[ ! -d node_modules/@wonderwhy-er/desktop-commander ]]; then
  npm install --ignore-scripts --no-audit --no-fund
fi
echo "Starting visible ZeroPoint agent for $1; Ctrl+C disconnects."
exec node --env-file="$config" src/agent.mjs
