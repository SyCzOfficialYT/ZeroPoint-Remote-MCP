import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const testPosix=(name,fn)=>test(name,{skip:process.platform==='win32'},fn);
const script=fileURLToPath(new URL('../scripts/asus-vpn-guard-router.sh',import.meta.url));
function fixture(scenario,mode){
  const dir=mkdtempSync(join(tmpdir(),'zp-vpn-guard-'));
  const mock=(name,body)=>writeFileSync(join(dir,name),'#!/bin/sh\n'+body+'\n',{mode:0o700});
  try {
    mock('nvram','if [ "$2" = wgs1_lanaccess ] && [ "$SCENARIO" = disabled ]; then echo 0; else echo 1; fi');
    mock('cat','echo 1');
    mock('ip', 'case "$*" in *"addr show dev wgs1") echo "inet 10.6.0.1/32 scope global";; *"addr show dev br0") echo "inet 192.168.50.1/24 scope global";; *"from 10.6.0.2"*) echo "dev br0 ";; *"from 192.168.50.173"*) echo "dev wgs1 ";; *) exit 1;; esac');
    mock('iptables', [
      'shift 2',
      'case "$*" in',
      '  "-C FORWARD -j WGSF") [ "$SCENARIO" != missing-hook ];;',
      '  "-C WGSF -i wgs1 -j ACCEPT") [ "$SCENARIO" = healthy ];;',
      '  "-C WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT") [ -f "$REPAIRED" ];;',
      '  "-S WGSF") printf "%s\\n" "-N WGSF" "-A WGSF -o wgs1 -j ACCEPT"; if [ "$SCENARIO" = unknown-policy ]; then printf "%s\\n" "-A WGSF -j DROP"; fi;;',
      '  "-A WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT") printf "%s\\n" "$*" >> "$REPAIRED";;',
      '  *) exit 2;;',
      'esac'
    ].join('\n'));
    const repaired=join(dir,'repair.log');
    const r=spawnSync('/bin/sh',[script,mode],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,SCENARIO:scenario,REPAIRED:repaired}});
    return {status:r.status,stdout:r.stdout,stderr:r.stderr,writes:existsSync(repaired)?readFileSync(repaired,'utf8').trim().split('\n'):[]};
  } finally {rmSync(dir,{recursive:true,force:true});}
}
testPosix('healthy firmware policy is never duplicated',()=>{
  const r=fixture('healthy','repair');assert.equal(r.status,0,r.stderr);assert.deepEqual(r.writes,[]);
});
testPosix('check mode reports missing rule without changing router',()=>{
  const r=fixture('missing','check');assert.equal(r.status,1);assert.deepEqual(r.writes,[]);
});
testPosix('repair mode restores only exact VPN-to-LAN rule',()=>{
  const r=fixture('missing','repair');assert.equal(r.status,0,r.stderr);
  assert.deepEqual(r.writes,['-A WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT']);
});
for(const scenario of ['disabled','unknown-policy','missing-hook']){
  testPosix('repair refuses '+scenario,()=>{
    const r=fixture(scenario,'repair');assert.equal(r.status,1);assert.deepEqual(r.writes,[]);
  });
}
