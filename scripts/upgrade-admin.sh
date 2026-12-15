#!/usr/bin/env bash
# Local, pinned upgrade with rollback, run outside the agent being restarted.
set -euo pipefail
umask 077
rev=$1
[[ "$rev" =~ ^[a-f0-9]{40}$ ]]
repo=$(git rev-parse --show-toplevel)
base="${ZP_ADMIN_BASE:-$HOME/.local/share/zeropoint/cachyos-admin}"
release="$base/release-$rev"
stager="${ZP_STAGER:-$base/checkout/scripts/stage-admin.mjs}"
unit="${ZP_ADMIN_UNIT:-zeropoint-native-admin.service}"
export XDG_RUNTIME_DIR=/run/user/$(id -u)
export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
exec 9>"$base/upgrade.lock"
flock -n 9
git -C "$repo" merge-base --is-ancestor "$rev" origin/main
if [[ ! -d "$release" ]]; then node "$stager" stage "$rev" "$release"; fi
node "$stager" verify "$rev" "$release"
(cd "$release"; npm ci --omit=dev --ignore-scripts --no-audit --no-fund; npm audit --omit=dev --audit-level=high)
node --input-type=module - "$release" "$base/state/admin-policy.json" <<'JS'
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
const [release,p]=process.argv.slice(2);
const {normalizePolicy}=await import(pathToFileURL(release+'/src/admin-engine.mjs'));
normalizePolicy(JSON.parse(readFileSync(p,'utf8')));
JS
backup=$(mktemp "$base/selected.rollback.XXXXXXXX")
cp -- "$base/selected.json" "$backup"
changed=0
rollback(){
  if [[ "$changed" == 1 ]]; then
    cp -- "$backup" "$base/selected.restore"
    chmod 600 "$base/selected.restore"
    mv -f -- "$base/selected.restore" "$base/selected.json"
    systemctl --user restart "$unit" || true
    echo "[ROLLBACK] Previous release restored"
  fi
}
trap rollback EXIT
node "$stager" select "$rev" "$release" "$base/selected.json"
changed=1
systemctl --user restart "$unit"
for i in {1..15}; do
  if systemctl --user is-active --quiet "$unit"; then
    invocation=$(systemctl --user show "$unit" -p InvocationID --value)
    if [[ -n "$invocation" ]] && journalctl --user "_SYSTEMD_INVOCATION_ID=$invocation" -o cat --no-pager | grep -q 'ZeroPoint device agent connected'; then
      changed=0
      echo "[PASS] Release $rev active and gateway connected"
      exit 0
    fi
  fi
  sleep 1
done
echo '[FAIL] No new gateway handshake; restoring previous release' >&2
exit 1
