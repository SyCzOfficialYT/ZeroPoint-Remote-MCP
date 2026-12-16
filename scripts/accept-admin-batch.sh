#!/usr/bin/env bash
# One-shot P062-P072 acceptance; no deployment, pairing, credentials, or live host mounts.
set -euo pipefail
umask 077
root=$(git rev-parse --show-toplevel)
rev=${1:-$(git rev-parse HEAD)}
[[ "$rev" =~ ^[0-9a-f]{40}$ ]]
[[ "$(git -C "$root" rev-parse --verify "$rev^{commit}")" == "$rev" ]]
work=$(mktemp -d)
tag="zeropoint-admin-acceptance:${rev:0:12}-$$"
built=0
cleanup() {
  # Only remove the container created by this invocation, including after a timeout.
  if [[ -s "$work/container.cid" ]]; then
    local cid
    cid=$(cat "$work/container.cid")
    if [[ "$cid" =~ ^[0-9a-f]{64}$ ]]; then docker rm -f "$cid" >/dev/null 2>&1 || true; fi
  fi
  if [[ "$built" == 1 ]]; then docker image rm "$tag" >/dev/null 2>&1 || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
mkdir "$work/source"
git -C "$root" archive "$rev" | tar -xf - -C "$work/source"
echo "=== P070: trusted release staging, selection, integrity and rollback ==="
node --input-type=module - "$root" "$rev" "$work" <<'JS'
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {appendFile,readFile} from 'node:fs/promises';
const [repo,rev,work]=process.argv.slice(2);
const {stageAdmin,verifyAdmin,selectAdmin}=await import(pathToFileURL(join(work,'source/scripts/stage-admin.mjs')));
const a=join(work,'release-a'),b=join(work,'release-b'),pointer=join(work,'selected.json');
await stageAdmin(rev,a,repo);
await stageAdmin(rev,b,repo);
await selectAdmin(rev,a,pointer,repo);
await selectAdmin(rev,b,pointer,repo);
await selectAdmin(rev,a,pointer,repo);
assert.equal(JSON.parse(await readFile(pointer,'utf8')).directory,a);
await appendFile(join(b,'src/admin-engine.mjs'),'\n// tamper fixture');
await assert.rejects(verifyAdmin(rev,b,repo));
await assert.rejects(selectAdmin(rev,b,pointer,repo));
assert.equal(JSON.parse(await readFile(pointer,'utf8')).directory,a);
await assert.rejects(stageAdmin(rev,a,repo));
console.log('[PASS] P070 trusted staging, selection, rollback and tamper rejection');
JS
echo "=== Native source syntax and dependency audit ==="
for file in "$work/source/src/"*.mjs "$work/source/scripts/admin-client.mjs" "$work/source/scripts/dev-profiles.mjs" "$work/source/test/admin-batch.test.mjs"; do
  node --check "$file"
done
npm --prefix "$work/source/gateway" audit --omit=dev --audit-level=high
echo "[PASS] Native minimal dependency audit"
echo "=== Native admin and isolated X11 acceptance ==="
# Classic Docker builders ignore Dockerfile-specific ignore files. Mirror the
# test allowlist into the root of this disposable, tracked-only build context.
# Never modify the checkout's production .dockerignore.
cp -- "$work/source/Dockerfile.admin-test.dockerignore" "$work/source/.dockerignore"
cmp -- "$work/source/Dockerfile.admin-test.dockerignore" "$work/source/.dockerignore"
echo "[PASS] Acceptance build context compatible with classic Docker and BuildKit"
docker build -f "$work/source/Dockerfile.admin-test" -t "$tag" "$work/source"
built=1
echo "=== Starting bounded runtime tests (180s overall, 60s per test) ==="
# The private test container builds the mandatory Qt indicator in tmpdir() at runtime.
# Docker tmpfs mounts default to noexec unless explicit; permit execution here only.
# Keep network isolation, read-only root, nosuid/nodev, no-new-privileges and no capabilities.
if timeout --signal=TERM --kill-after=10s 180s docker run --rm --init \
  --cidfile "$work/container.cid" --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --memory 768m --pids-limit 128 \
  --tmpfs /tmp:rw,exec,nosuid,nodev,size=64m,mode=1777 \
  "$tag" xvfb-run -a -e /dev/stderr -s "-screen 0 1280x1024x24 -noreset -nolisten tcp" node --test --test-timeout=60000 test/admin-batch.test.mjs; then
  echo "[PASS] Bounded runtime tests exited successfully"
else
  status=$?
  echo "[FAIL] Native runtime tests exited with status $status (124 indicates timeout)." >&2
  if [[ -s "$work/container.cid" ]]; then
    cid=$(cat "$work/container.cid")
    if [[ "$cid" =~ ^[0-9a-f]{64}$ ]]; then
      docker logs --tail 100 "$cid" >&2 || true
    fi
  fi
  exit "$status"
fi
echo "[PASS] Native admin and development candidate acceptance"
echo "[INFO] Real Docker/systemd targets and Eve service were not touched. Host deployment remains separate."
