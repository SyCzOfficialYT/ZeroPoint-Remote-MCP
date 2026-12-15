#!/usr/bin/env bash
# Independent local systemd timer entrypoint for an existing native admin install.
set -euo pipefail
umask 077
base="${ZP_ADMIN_BASE:-$HOME/.local/share/zeropoint/cachyos-admin}"
repo="${ZP_UPDATE_REPO:-$base/checkout}"
pin="$base/approved.json"
[[ -f "$pin" && ! -L "$pin" && -O "$pin" ]] || { echo '[SKIP] No approved release'; exit 0; }
[[ "$(stat -c %a "$pin")" == 600 ]] || exit 1
rev=$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1]));if(Object.keys(p).length!==1||!/^[a-f0-9]{40}$/.test(p.revision))process.exit(1);console.log(p.revision)' "$pin")
old=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).revision)' "$base/selected.json")
[[ "$rev" != "$old" ]] || { echo '[PASS] Approved release already active'; exit 0; }
failed="$base/failed-approved-revision"
[[ ! -f "$failed" || "$(cat "$failed")" != "$rev" ]] || { echo '[SKIP] Failed revision requires local review'; exit 0; }
git -C "$repo" fetch origin main
git -C "$repo" merge-base --is-ancestor "$old" "$rev"
git -C "$repo" merge-base --is-ancestor "$rev" origin/main
cd "$repo"
if ! bash "${ZP_UPGRADE_SCRIPT:-$repo/scripts/upgrade-admin.sh}" "$rev"; then
 printf '%s\n' "$rev" > "$failed"
 exit 1
fi
echo '[PASS] Approved update installed'
