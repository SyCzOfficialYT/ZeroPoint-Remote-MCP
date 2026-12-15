import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeSessions} from '../src/process-engine.mjs';
const get=r=>{assert.equal(r.isError,undefined,r.content?.[0]?.text);return JSON.parse(r.content[0].text)};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('native job stdin, output and completion',async()=>{
  const b=createNativeSessions(process.cwd());
  try{
    assert.equal((await b.execute('native_job_start',{executable:'node',args:[]})).isError,true);
    const j=get(await b.execute('native_job_start',{executable:process.execPath,args:['-e','process.stdin.on("data",b=>process.stdout.write(b));'],timeout_ms:5000}));
    get(await b.execute('native_job_write',{id:j.id,text:'native-session-ok',eof:true}));
    let r;for(let i=0;i<100;i++){r=get(await b.execute('native_job_read',{id:j.id,offset:0}));if(r.state!=='running')break;await wait(25);}
    assert.equal(r.code,0);assert.equal(r.output,'native-session-ok');
    const long=get(await b.execute('native_job_start',{executable:process.execPath,args:['-e','setTimeout(()=>{},60000)'],timeout_ms:60000}));
    assert.equal(get(await b.execute('native_job_stop',{id:long.id})).reason,'cancelled');
  }finally{b.close();}
});

test('native discovery and process inventory',async t=>{
 const b=createNativeSessions(process.cwd());t.after(()=>b.close());
 const c=await b.execute('native_capabilities',{});assert.notEqual(c.isError,true,JSON.stringify(c));
 assert.equal(JSON.parse(c.content[0].text).platform,process.platform);
 if(process.platform==='linux'){
   const r=await b.execute('system_process_list',{limit:1});assert.notEqual(r.isError,true,JSON.stringify(r));
   const result=JSON.parse(r.content[0].text);assert.ok(result.total>=1);assert.equal(result.processes.length,1);
 }
});

test('portable application script adapter executes a local fixture without inheriting agent secrets',async t=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const root=await mkdtemp(join(tmpdir(),'zp-app-'));const b=createNativeSessions(root);
 t.after(async()=>{b.close();await rm(root,{recursive:true,force:true});});
 const c=get(await b.execute('native_capabilities',{}));
 if(!c.adapters.python){t.skip('Python not installed');return;}
 await writeFile(join(root,'fixture.py'),'print("application-ok")');
 const j=get(await b.execute('application_script_start',{adapter:'python',script:'fixture.py',timeout_ms:5000}));
 let r;for(let i=0;i<100;i++){r=get(await b.execute('native_job_read',{id:j.id,offset:0}));if(r.state!=='running')break;await wait(25);}
 assert.equal(r.code,0);assert.match(r.output,/application-ok/);
 assert.equal((await b.execute('application_script_start',{adapter:'python',script:'../fixture.py'})).isError,true);
});

test('custom application adapter is extensible and uses only explicit workspace scripts',async t=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const root=await mkdtemp(join(tmpdir(),'zp-custom-'));
 const b=createNativeSessions(root,{applicationAdapters:{custom:{executable:process.execPath,args:['{script}'],extension:'.mjs'}}});
 t.after(async()=>{b.close();await rm(root,{recursive:true,force:true});});
 assert.equal(get(await b.execute('native_capabilities',{})).adapters.custom,true);
 await writeFile(join(root,'fixture.mjs'),'console.log("custom-adapter-ok")');
 const j=get(await b.execute('application_script_start',{adapter:'custom',script:'fixture.mjs',timeout_ms:5000}));
 let r;for(let i=0;i<100;i++){r=get(await b.execute('native_job_read',{id:j.id,offset:0}));if(r.state!=='running')break;await wait(25);}
 assert.equal(r.code,0);assert.match(r.output,/custom-adapter-ok/);
 assert.equal(get(await b.execute('native_job_status',{id:j.id})).state,'exited');
 assert.equal((await b.execute('application_script_start',{adapter:'custom',script:'missing.mjs'})).isError,true);
 assert.throws(()=>createNativeSessions(root,{applicationAdapters:{custom:{executable:'node',args:['{script}'],extension:'.mjs'}}}));
});

test('native completed job result survives agent restart without replay',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const root=await mkdtemp(join(tmpdir(),'zp-history-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const historyFile=join(root,'history.json'),b=createNativeSessions(root,{historyFile});
 const j=get(await b.execute('native_job_start',{executable:process.execPath,args:['-e','console.log("persisted-output")'],timeout_ms:5000}));
 let r;for(let i=0;i<100;i++){r=get(await b.execute('native_job_read',{id:j.id,offset:0}));if(r.state!=='running')break;await wait(25);}
 assert.equal(r.code,0);b.close();
 const recovered=createNativeSessions(root,{historyFile});t.after(()=>recovered.close());
 const result=get(await recovered.execute('native_job_read',{id:j.id,offset:0}));
 assert.equal(result.state,'exited');assert.equal(result.recovered,true);assert.match(result.output,/persisted-output/);
});

test('native process identity rejects stale identity and terminates only the selected fixture',async t=>{
 if(process.platform!=='linux'){t.skip('Linux pidfd reference test');return;}
 const {spawn}=await import('node:child_process'),b=createNativeSessions(process.cwd());
 const c=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});
 const ended=new Promise(r=>c.once('exit',(code,signal)=>r({code,signal})));
 t.after(()=>{if(c.exitCode===null&&c.signalCode===null)c.kill();b.close()});
 const p=get(await b.execute('system_process_info',{pid:c.pid}));
 assert.equal(p.pid,c.pid);assert.match(p.identity,/^[0-9]+$/);
 assert.equal((await b.execute('system_process_terminate',{pid:c.pid,identity:'0'})).isError,true);
 const own=get(await b.execute('system_process_info',{pid:process.pid}));
 assert.equal((await b.execute('system_process_terminate',{pid:process.pid,identity:own.identity})).isError,true);
 assert.equal(get(await b.execute('system_process_terminate',{pid:c.pid,identity:p.identity})).terminationRequested,true);
 assert.equal((await ended).signal,'SIGTERM');
});
