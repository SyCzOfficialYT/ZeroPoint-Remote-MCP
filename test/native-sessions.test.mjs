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
