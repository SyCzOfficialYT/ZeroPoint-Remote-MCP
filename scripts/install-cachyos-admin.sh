#!/usr/bin/env bash
# Install the locally accepted native candidate as a new, independent agent.
# Run as the intended non-root user from the existing repository. No existing agent is replaced.
set -euo pipefail
umask 077
revision=f69b98e146ba5a6efc192b092a2bbf918fc3c821
device=cachyos-admin
origin=https://mcp.rohnsolutions.synology.me
enrollment_mode=${1:---manual-enroll}
[[ "$#" -le 1 && ( "$enrollment_mode" == --manual-enroll || "$enrollment_mode" == --local-enroll ) ]] || { echo "Usage: install-cachyos-admin.sh [--local-enroll|--manual-enroll]" >&2; exit 1; }
[[ "$(id -u)" != 0 ]] || { echo "Run as the intended non-root user, not sudo." >&2; exit 1; }
[[ "$(uname -s)" == Linux ]] || { echo "Linux required." >&2; exit 1; }
repo=$(git rev-parse --show-toplevel)
[[ "$(git -C "$repo" rev-parse --verify "$revision^{commit}")" == "$revision" ]]
node_bin=$(command -v node)
[[ "$node_bin" = /* && -x "$node_bin" ]]
"$node_bin" -e 'const [major,minor]=process.versions.node.split(".").map(Number);if(major<22||(major===22&&minor<12))throw Error("Node >=22.12.0 required")'
command -v npm >/dev/null
systemctl --user show-environment >/dev/null
base="$HOME/.local/share/zeropoint/cachyos-admin"
checkout="$base/checkout"
release="$base/release-$revision"
state="$base/state"
pointer="$base/selected.json"
unit_dir="$HOME/.config/systemd/user"
unit="$unit_dir/zeropoint-native-admin.service"
for p in "$base" "$checkout" "$release" "$state" "$pointer" "$unit_dir" "$unit" "$node_bin"; do
  [[ "$p" =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "Unsupported local path: $p" >&2; exit 1; }
done
if systemctl --user is-active --quiet zeropoint-native-admin.service; then
  echo "Native admin service already active; no changes made."
  exit 0
fi
# All state is outside the tool workspace. Never reuse another device's credentials.
private_dir() {
  local p=$1
  [[ ! -L "$p" ]] || { echo "Refusing symbolic-link directory: $p" >&2; exit 1; }
  mkdir -p -- "$p"
  [[ -d "$p" && -O "$p" ]]
  chmod 700 -- "$p"
}
private_dir "$base"
private_dir "$state"
private_dir "$state/workspace"
if [[ ! -e "$checkout" && ! -L "$checkout" ]]; then
  git -C "$repo" worktree add --detach "$checkout" "$revision"
fi
[[ ! -L "$checkout" && "$(git -C "$checkout" rev-parse HEAD)" == "$revision" ]]
git -C "$checkout" diff --quiet
git -C "$checkout" diff --cached --quiet
if [[ ! -e "$release" && ! -L "$release" ]]; then
  node "$checkout/scripts/stage-admin.mjs" stage "$revision" "$release"
fi
node "$checkout/scripts/stage-admin.mjs" verify "$revision" "$release"
# Install only the locked native dependencies, not the legacy root package.
if [[ ! -e "$release/.native-deps-ready" ]]; then
  (cd "$release" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm audit --omit=dev --audit-level=high)
  (set -o noclobber; printf '%s\n' "$revision" > "$release/.native-deps-ready")
fi
[[ -d "$release/node_modules" && ! -L "$release/node_modules" ]]
# Audit again when resuming an interrupted setup.
(cd "$release" && npm audit --omit=dev --audit-level=high)
if [[ ! -e "$state/admin-policy.json" && ! -L "$state/admin-policy.json" ]]; then
  (set -o noclobber; cat > "$state/admin-policy.json" <<'JSON'
{
  "role": "operator",
  "diagnostics": true,
  "desktop": false,
  "gpu": true,
  "terminal": true,
  "sudoProfiles": false,
  "profileJobs": true,
  "jobHistory": true,
  "containers": [],
  "units": [],
  "profiles": [
    {"id":"whoami","executable":"/usr/bin/id","args":["-un"]},
    {"id":"kernel","executable":"/usr/bin/uname","args":["-sr"]},
    {"id":"uptime","executable":"/usr/bin/uptime","args":[]},
    {"id":"echo-stdin","executable":"/usr/bin/cat","args":[],"interactive":true,"timeoutMs":60000}
  ]
}
JSON
  )
fi
[[ -f "$state/admin-policy.json" && ! -L "$state/admin-policy.json" && -O "$state/admin-policy.json" ]]
chmod 600 "$state/admin-policy.json"
# Check the actual local policy before requesting an enrollment.
node --input-type=module - "$release" "$state/admin-policy.json" <<'JS'
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const [release,policy]=process.argv.slice(2);
const {normalizePolicy}=await import(pathToFileURL(join(release,'src/admin-engine.mjs')));
normalizePolicy(JSON.parse(await readFile(policy,'utf8')));
console.log('Native policy validation passed');
JS
if [[ ! -e "$state/.env" && ! -L "$state/.env" ]]; then
  # The existing pairing helper writes a new device-specific file in its cwd.
  # Read the single-use code locally, never from chat or command arguments.
  if [[ ! -e "$state/.env.agent.$device" && ! -L "$state/.env.agent.$device" ]]; then
    if [[ "$enrollment_mode" == --local-enroll ]]; then
      # Authorize only through the existing owner-only local gateway config.
      # No browser credentials, OTP or enrollment code are printed or stored.
      "$node_bin" --input-type=module - "$repo/.env" "$state" "$device" "$origin" <<'LOCAL_ENROLL'
import {lstatSync, readFileSync, writeFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {join} from 'node:path';
const [config,state,id,origin]=process.argv.slice(2);
const info=lstatSync(config);
if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)!==0)
  throw Error('Local gateway .env must be a private owner-only regular file');
const admin=parseEnv(readFileSync(config,'utf8')).ZP_ADMIN_TOKEN;
if(!/^[a-f0-9]{64}$/.test(admin||'')) throw Error('Local gateway admin credential is unavailable');
const file=join(state,'.env.agent.'+id);
const tokenPattern=/^[a-f0-9]{64}$/;
async function request(action,body,auth){
  const r=await fetch('http://127.0.0.1:8787/api/enrollment/'+action,{
    method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+admin}:{})},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)
  });
  if(!r.ok) throw Error('Local enrollment '+action+' failed: HTTP '+r.status);
  return r.json();
}
const issued=await request('issue',{id},true);
if(issued.id!==id||!tokenPattern.test(issued.code||''))throw Error('Unexpected enrollment response');
const paired=await request('redeem',{id,code:issued.code},false);
if(paired.id!==id||!tokenPattern.test(paired.token||''))throw Error('Unexpected device credential response');
try{
  writeFileSync(file,[
    'ZP_DEVICE_ID='+id,'ZP_DEVICE_TOKEN='+paired.token,
    'ZP_GATEWAY=wss://'+new URL(origin).host+'/device',
    'ZP_ALLOWED_TOOLS=admin_info,telemetry'
  ].join('\n')+'\n',{mode:0o600,flag:'wx'});
}catch(e){
  console.error('Device was enrolled but credential publication failed; inspect this new device before retrying.');
  throw e;
}
console.log('Local owner-authorized enrollment completed; device credential stored privately.');
LOCAL_ENROLL
    else
      printf '\nOpen %s and issue a new pairing code for %s.\n' "$origin" "$device"
      (cd "$state" && node "$checkout/scripts/pair.mjs" "$origin" "$device" admin_info,telemetry </dev/tty)
    fi
  fi
  [[ -f "$state/.env.agent.$device" && ! -L "$state/.env.agent.$device" && -O "$state/.env.agent.$device" ]]
  # Atomic create-only publication of the new device configuration.
  ln -- "$state/.env.agent.$device" "$state/.env"
  rm -- "$state/.env.agent.$device"
fi
[[ -f "$state/.env" && ! -L "$state/.env" && -O "$state/.env" ]]
chmod 600 "$state/.env"
# Validate identifiers without printing credentials.
env -u ZP_DEVICE_ID -u ZP_DEVICE_TOKEN -u ZP_GATEWAY "$node_bin" --env-file="$state/.env" -e 'if(process.env.ZP_DEVICE_ID!=="cachyos-admin"||process.env.ZP_GATEWAY!=="wss://mcp.rohnsolutions.synology.me/device"||!/^[a-f0-9]{64}$/.test(process.env.ZP_DEVICE_TOKEN||""))throw Error("Unexpected device pairing configuration")'
node "$checkout/scripts/stage-admin.mjs" select "$revision" "$release" "$pointer"
# New unit only; do not edit or restart any existing service.
mkdir -p "$unit_dir"
[[ ! -L "$unit_dir" ]]
tmp=$(mktemp "$base/unit.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp" <<UNIT
[Unit]
Description=ZeroPoint native CachyOS admin agent
After=network.target

[Service]
Type=simple
ExecStart=$node_bin $checkout/scripts/run-selected-admin.mjs $pointer $state
WorkingDirectory=$checkout
Restart=always
RestartSec=5
TimeoutStopSec=30
UMask=0077
UnsetEnvironment=ZP_DEVICE_ID ZP_DEVICE_TOKEN ZP_GATEWAY ZP_ADMIN_STATE_DIR

[Install]
WantedBy=default.target
UNIT
if [[ -e "$unit" || -L "$unit" ]]; then
  [[ ! -L "$unit" ]] && cmp -s "$tmp" "$unit" || { echo "Existing unit differs; refusing overwrite." >&2; exit 1; }
else
  (set -o noclobber; cat "$tmp" > "$unit")
fi
# Register desktop-session synchronization without replacing existing files.
sync_dir="$HOME/.local/bin"
autostart_dir="$HOME/.config/autostart"
mkdir -p "$sync_dir" "$autostart_dir"
[[ ! -L "$sync_dir" && ! -L "$autostart_dir" ]]
sync="$sync_dir/zeropoint-session-sync"
entry="$autostart_dir/zeropoint-session-sync.desktop"
if [[ ! -e "$sync" && ! -L "$sync" ]]; then
  (set -o noclobber; cat "$repo/scripts/zeropoint-session-sync.sh" > "$sync")
  chmod 700 "$sync"
fi
if [[ ! -e "$entry" && ! -L "$entry" ]]; then
  (set -o noclobber; printf '[Desktop Entry]\nType=Application\nName=ZeroPoint Session Sync\nExec=%s\nTerminal=false\n' "$sync" > "$entry")
fi
systemctl --user daemon-reload
loginctl enable-linger "$(id -un)"
systemctl --user enable --now zeropoint-native-admin.service
sleep 2
systemctl --user is-active zeropoint-native-admin.service
printf 'User service enabled; linger=%s\n' "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || echo unknown)"
echo "Native agent started. Verify cachyos-admin online and discover tools in the existing ZeroPoint MCP."
echo "Sudo remains disabled until specific local commands are explicitly authorized."
echo "Existing agents, gateway, router and other systems were not changed."
