import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readApproved,applyApproved} from '../scripts/native-update.mjs';
test('approval is exact, private and does not accept a branch name',async t=>{
 const base=await mkdtemp(join(tmpdir(),'zp-update-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const p=join(base,'approved.json'),revision='a'.repeat(40);
 await writeFile(p,JSON.stringify({revision}),{mode:0o600});
 assert.equal(await readApproved(base),revision);
 await writeFile(p,JSON.stringify({revision:'main'}));await assert.rejects(readApproved(base));
 if(process.platform!=='win32'){await writeFile(p,JSON.stringify({revision}));await chmod(p,0o644);await assert.rejects(readApproved(base));}
});
test('failed update reactivates prior release and prevents repeated activation',async t=>{
 const base=await mkdtemp(join(tmpdir(),'zp-rollback-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const previous={revision:'a'.repeat(40)},candidate={revision:'b'.repeat(40)};
 const stage=async()=>({changed:true,previous,candidate}),calls=[];
 await assert.rejects(applyApproved(base,base,async r=>{calls.push(r.revision);if(r===candidate)throw Error('fixture failure')},{stage}),/previous release activated/);
 assert.deepEqual(calls,[candidate.revision,previous.revision]);
 const result=await applyApproved(base,base,async()=>assert.fail('replayed'),{stage});
 assert.equal(result.blocked,true);
});

test('bootstrap portable release preserves only matching native config, refuses overwrite',async t=>{
 const {bootstrap}=await import('../scripts/bootstrap-native.mjs');
 const {execFileSync}=await import('node:child_process');
 const {readFile}=await import('node:fs/promises');
 const {parseEnv}=await import('node:util');
 const base=await mkdtemp(join(tmpdir(),'zp-bootstrap-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const config=join(base,'fixture.env'),target=join(base,'install');
 await writeFile(config,'ZP_DEVICE_ID=fixture\nZP_DEVICE_TOKEN='+ 'a'.repeat(64)+'\nZP_GATEWAY=wss://example.test/device\nUNRELATED_SECRET=not-copied\nZP_APPLICATION_ADAPTERS=\'{ "fixture": {"executable":"/usr/bin/node","args":["{script}"],"extension":".mjs"}}\'\n',{mode:0o600});
 const opts={base:target,revision,mode:'portable',config,install:()=>{}};
 assert.equal((await bootstrap(opts)).revision,revision);
 const env=parseEnv(await readFile(join(target,'state','.env'),'utf8'));
 assert.equal(env.ZP_DEVICE_ID,'fixture');assert.equal(env.UNRELATED_SECRET,undefined);assert.equal(JSON.parse(env.ZP_APPLICATION_ADAPTERS).fixture.extension,'.mjs');
 await assert.rejects(bootstrap(opts));
});
