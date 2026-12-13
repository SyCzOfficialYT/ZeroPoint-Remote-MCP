#!/usr/bin/env bash
# Local recovery snapshot; never prints configuration or database contents.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root="$HOME/ZeroPoint/recovery-backups"
mkdir -p -m 700 "$root"
[[ -d "$root" && ! -L "$root" ]] || { echo "Invalid backup directory" >&2; exit 1; }
chmod 700 "$root"
stage=$(mktemp -d "$root/.partial.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
[[ -f .env && -f .env.auth ]] || { echo "Missing deployment configuration" >&2; exit 1; }
install -m 600 .env "$stage/gateway.env"
install -m 600 .env.auth "$stage/identity.env"
mkdir -m 700 "$stage/agents"
shopt -s nullglob
for f in .env.agent.*; do
  [[ -f "$f" && ! -L "$f" ]] || { echo "Invalid agent config" >&2; exit 1; }
  install -m 600 "$f" "$stage/agents/$f"
done
docker compose -p zeropoint-mcp exec -T gateway node --input-type=module -e '
import {readFileSync,existsSync} from "node:fs";
const out={};
for(const [key,file] of [["registry",process.env.ZP_ENROLLMENT_FILE],["metrics",process.env.ZP_METRICS_FILE]]){
  if(!file||!existsSync(file)){if(key==="registry")throw Error("Registry not found");continue;}
  out[key]=JSON.parse(readFileSync(file,"utf8"));
}
console.log(JSON.stringify(out));
' > "$stage/gateway-state.json"
docker compose -p zeropoint-auth --env-file .env.auth -f compose.auth.yaml \
    exec -T identity-db pg_dump -U keycloak -d keycloak -Fc > "$stage/keycloak.dump"
docker compose -p zeropoint-auth --env-file .env.auth -f compose.auth.yaml \
    exec -T identity-db pg_restore -l < "$stage/keycloak.dump" >/dev/null
git rev-parse HEAD > "$stage/source-revision.txt"
(
  cd "$stage"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
)
dest="$root/$(date -u +%Y%m%dT%H%M%SZ)-$(basename "$stage" | cut -d. -f3)"
mv -T -- "$stage" "$dest"
trap - EXIT
echo "[PASS] Local recovery snapshot: $dest"
echo "[INFO] Contains secrets; keep private and encrypt before off-host storage."
echo "[INFO] Archive inventory and checksums validated; actual restore not tested."
