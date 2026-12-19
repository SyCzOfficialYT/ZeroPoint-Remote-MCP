import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createAdminBackend,normalizePolicy,runFixed} from '../src/admin-engine.mjs';
import {createAccessPolicy} from '../src/access-policy.mjs';
import {executeEvePlan} from '../scripts/eve-adapter.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=','base64');
const parse=r=>{assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text)};
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'zp-admin-'));t.after(()=>rm(root,{recursive:true,force:true}));return root}
test('P062-P068/P072: native admin policy, file edits, transfer, telemetry and local adapters',async t=>{
  const root=await fixture(t);const calls=[];
  await writeFile(join(root,'fixture.txt'),'hello world');
  const runner=async (exe,args,opts)=>{
    calls.push({exe,args,opts});
    return {code:0,signal:null,stdout:opts.binary?png:'fixture output',stderr:''};
  };
  const b=await createAdminBackend(root,{role:'operator',diagnostics:true,desktop:true,gpu:true,
    containers:['zp-fixture'],units:['zp-fixture.service'],profiles:[{id:'safe',executable:process.execPath,args:['-e','console.log("fixture")']}]},{runner});
  t.after(()=>b.close());
  const call=async(n,a={})=>parse(await b.execute(n,a));
  const deny=async(n,a={})=>assert.equal((await b.execute(n,a)).isError,true,n);
  assert.equal((await call('admin_info')).role,'operator');
  assert.equal((await call('telemetry')).cores>0,true);
  assert.ok((await call('monitor_history',{limit:2})).samples.length>0);
  assert.equal((await call('command_profiles')).profiles[0],'safe');
  assert.equal((await call('run_profile',{profile:'safe'})).code,0);
  await deny('run_profile',{profile:'unknown'});
  await deny('run_profile',{profile:'safe',command:'unexpected'});
  assert.equal((await call('edit_text',{path:'fixture.txt',find:'world',replacement:'ZeroPoint',expected_sha256:sha('hello world')})).bytes,15);
  assert.equal(await readFile(join(root,'fixture.txt'),'utf8'),'hello ZeroPoint');
  await deny('edit_text',{path:'fixture.txt',find:'ZeroPoint',replacement:'changed',expected_sha256:sha('hello world')});
  await call('copy_file',{filename:'fixture.txt',destination:'copy.txt',expected_sha256:sha('hello ZeroPoint')});
  await deny('copy_file',{filename:'fixture.txt',destination:'copy.txt',expected_sha256:sha('hello ZeroPoint')});
  const data=Buffer.alloc(50000,173);
  const u=await call('upload_begin',{filename:'data.bin',bytes:data.length,sha256:sha(data)});
  await deny('upload_chunk',{id:u.id,offset:1,base64:data.subarray(0,1).toString('base64')});
  await call('upload_chunk',{id:u.id,offset:0,base64:data.subarray(0,49152).toString('base64')});
  await deny('upload_finish',{id:u.id});
  await call('upload_chunk',{id:u.id,offset:49152,base64:data.subarray(49152).toString('base64')});
  assert.equal((await call('upload_finish',{id:u.id})).sha256,sha(data));
  assert.deepEqual(await readFile(join(root,'data.bin')),data);
  const first=await call('download_chunk',{filename:'data.bin',offset:0,expected_sha256:sha(data)});
  const last=await call('download_chunk',{filename:'data.bin',offset:first.nextOffset,expected_sha256:sha(data)});
  assert.equal(last.eof,true);
  assert.deepEqual(Buffer.concat([Buffer.from(first.base64,'base64'),Buffer.from(last.base64,'base64')]),data);
  await deny('download_chunk',{filename:'data.bin',offset:0,expected_sha256:'0'.repeat(64)});
  await deny('binary_info',{filename:'../data.bin'});
  await call('docker_status',{container:'zp-fixture'});
  await call('docker_logs',{container:'zp-fixture',lines:5});
  await call('docker_action',{container:'zp-fixture',action:'restart'});
  await deny('docker_action',{container:'unapproved',action:'stop'});
  await deny('docker_action',{container:'zp-fixture',action:'exec'});
  await call('service_status',{unit:'zp-fixture.service'});
  await call('service_action',{unit:'zp-fixture.service',action:'restart'});
  await deny('service_action',{unit:'other.service',action:'stop'});
  assert.ok(calls.some(c=>c.exe==='docker'&&c.args.join(' ')==='restart zp-fixture'));
  assert.ok(calls.some(c=>c.exe==='systemctl'&&c.args.join(' ')==='--no-ask-password restart zp-fixture.service'));
  assert.equal(typeof (await call('gpu_info')).available,'boolean');
  if(process.platform==='linux'){
    const snap=await b.execute('desktop_snapshot',{});
    assert.equal(snap.content[0].mimeType,'image/png');
    await call('desktop_capture',{filename:'capture.png'});
    await call('desktop_click',{x:10,y:20});
    await call('desktop_move',{x:30,y:40});
    await call('desktop_type',{text:'literal text'});
    await call('desktop_key',{key:'Tab'});
    await deny('desktop_key',{key:'Super_L'});
    await deny('desktop_capture',{filename:'../capture.png'});
  }
  assert.throws(()=>normalizePolicy({role:'admin'}));
  const viewer=await createAdminBackend(root,{role:'viewer',diagnostics:true,desktop:true,containers:['zp-fixture']},{runner});
  t.after(()=>viewer.close());
  assert.ok(viewer.tools.every(x=>x.annotations.readOnlyHint));
  assert.equal((await viewer.execute('docker_action',{container:'zp-fixture',action:'stop'})).isError,true);
  assert.equal((await viewer.execute('upload_begin',{filename:'x',bytes:0,sha256:sha('')})).isError,true);
});
test('P062 fixed child runs without inherited agent credentials',async()=>{
  const result=await runFixed(process.execPath,['-e','console.log(JSON.stringify({ok:true,token:!!process.env.ZP_DEVICE_TOKEN}))']);
  assert.equal(result.code,0);assert.deepEqual(JSON.parse(result.stdout),{ok:true,token:false});
});
test('P069 exact-subject viewer grant is enforced at discovery and call predicate',()=>{
  const p=createAccessPolicy(JSON.stringify([{subject:'eve-viewer',tools:['admin-fixture__telemetry','admin-fixture__docker_action']}]),'owner');
  const ro={annotations:{readOnlyHint:true,destructiveHint:false}};
  const rw={annotations:{readOnlyHint:false,destructiveHint:true}};
  assert.equal(p.canCall('owner','x',rw),false);
  assert.equal(p.canCall('owner','admin-fixture__docker_action',rw),true);
  assert.equal(p.canCall('eve-viewer','admin-fixture__telemetry',ro),true);
  assert.equal(p.canCall('eve-viewer','admin-fixture__docker_action',rw),false);
  assert.equal(p.canCall('eve-viewer','another__telemetry',ro),false);
  assert.equal(p.canCall('eve-viewer','list_paired_devices',ro),false);
  assert.equal(p.canCall('unknown','admin-fixture__telemetry',ro),false);
  assert.throws(()=>createAccessPolicy(JSON.stringify([{subject:'local-owner',tools:[]}]),'owner'));
});
test('P071 Eve validates complete read-only plan before execution and stops on failure',async()=>{
  const t={name:'admin-fixture__telemetry',annotations:{readOnlyHint:true,destructiveHint:false}};
  const rw={name:'admin-fixture__docker_action',annotations:{readOnlyHint:false,destructiveHint:true}};
  let calls=0;
  const client={listTools:async()=>({tools:[t,rw]}),callTool:async()=>{calls++;return {content:[{type:'text',text:'fixture'}]}}};
  const allowed=new Set([t.name,rw.name]);
  await assert.rejects(executeEvePlan(client,[{name:t.name,arguments:{}},{name:rw.name,arguments:{}}],allowed));
  assert.equal(calls,0);
  const r=await executeEvePlan(client,[{name:t.name,arguments:{}}],allowed);
  assert.equal(r.success,true);assert.equal(calls,1);
});
test('P064/P065 actual isolated X11 capture and pointer input',{skip:process.env.ZP_TEST_X11!=='1'},async t=>{
  const root=await fixture(t);
  const b=await createAdminBackend(root,{role:'operator',desktop:true});
  t.after(()=>b.close());
  const snap=await b.execute('desktop_snapshot',{});
  assert.equal(snap.content[0].type,'image',JSON.stringify(snap));
  assert.ok(Buffer.from(snap.content[0].data,'base64').subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')));
  const result=parse(await b.execute('desktop_move',{x:40,y:50}));
  assert.equal(result.code,0,result.stderr);
  const actual=await runFixed('xdotool',['getmouselocation'],{desktop:true});
  assert.match(actual.stdout,/x:40 y:50/);
  assert.equal(parse(await b.execute('desktop_click',{x:40,y:50})).code,0);
});

test('P069 signed viewer tokens require issuer, audience, scope, client and exact subject',async()=>{
  const {generateKeyPair,SignJWT}=await import('jose');
  const {verifyAccessToken}=await import('../src/oauth.mjs');
  const {privateKey,publicKey}=await generateKeyPair('ES256');
  const policy={issuer:'https://identity.example',audience:'https://gateway.example/mcp',subjects:['owner','viewer'],clientId:'client',tokenType:'Bearer'};
  const issue=(subject,scope='zeropoint:access')=>new SignJWT({scope,azp:'client',typ:'Bearer'}).setProtectedHeader({alg:'ES256'}).setIssuer(policy.issuer).setAudience(policy.audience).setSubject(subject).setExpirationTime('5m').sign(privateKey);
  assert.equal(await verifyAccessToken(await issue('viewer'),publicKey,policy),'viewer');
  assert.equal(await verifyAccessToken(await issue('unknown'),publicKey,policy),null);
  assert.equal(await verifyAccessToken(await issue('viewer','other'),publicKey,policy),null);
});

test('P068 actual binary transfer between two distinct native fixture backends',async t=>{
  const {transferFile}=await import('../scripts/admin-client.mjs');
  const a=await fixture(t),b=await fixture(t);
  const bytes=Buffer.alloc(50000,91);
  await writeFile(join(a,'transfer.bin'),bytes);
  const src=await createAdminBackend(a),dst=await createAdminBackend(b,{role:'operator'});
  t.after(()=>{src.close();dst.close()});
  const devices={'source':src,'target':dst};
  const client={listTools:async()=>({tools:Object.entries(devices).flatMap(([id,d])=>d.tools.map(x=>({...x,name:id+'__'+x.name})))}),
    callTool:async({name,arguments:a})=>{const [id,n]=name.split('__');return devices[id].execute(n,a)}};
  const result=await transferFile(client,{source:'source',target:'target',filename:'transfer.bin',destination:'copied.bin'});
  assert.equal(result.verified,true);
  assert.deepEqual(await readFile(join(b,'copied.bin')),bytes);
  await assert.rejects(transferFile(client,{source:'source',target:'target',filename:'transfer.bin',destination:'copied.bin'}));
  assert.deepEqual(await readFile(join(b,'copied.bin')),bytes);
});

test('P064/P072 live preview validates read-only capabilities and PNG frames',async()=>{
  const {collectLiveFrame,assertLiveCapabilities}=await import('../scripts/live-view.mjs');
  const annotations={readOnlyHint:true,destructiveHint:false};
  const client={listTools:async()=>({tools:[{name:'fixture__telemetry',annotations},{name:'fixture__desktop_snapshot',annotations}]}),
    callTool:async({name})=>name.endsWith('__telemetry')?{content:[{type:'text',text:JSON.stringify({cpuPercent:12})}]}:{content:[{type:'image',mimeType:'image/png',data:png.toString('base64')}]}};
  await assertLiveCapabilities(client,'fixture',true);
  const a=await collectLiveFrame(client,'fixture',{desktop:true});
  assert.equal(a.metrics.cpuPercent,12);assert.deepEqual(a.image,png);
  const b=await collectLiveFrame(client,'fixture');
  assert.equal(b.image,null);
  await assert.rejects(assertLiveCapabilities(client,'unapproved',true));
});
test('P062 actual locally configured profile execution',async t=>{
  const root=await fixture(t);
  const b=await createAdminBackend(root,{role:'operator',profiles:[{id:'fixture',executable:process.execPath,args:['-e','console.log("real-profile-fixture")']}]});
  t.after(()=>b.close());
  const r=parse(await b.execute('run_profile',{profile:'fixture'}));
  assert.equal(r.code,0);assert.equal(r.stdout.trim(),'real-profile-fixture');
});

test('P073 opt-in native Linux jobs: actual output, concurrency, cancellation and timeout',{skip:process.platform!=='linux'},async t=>{
  const root=await fixture(t);
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const profiles=[
    {id:'build-fixture',executable:process.execPath,args:['-e','console.log("build-start");setTimeout(()=>console.log("build-done"),150)'],timeoutMs:5000},
    {id:'wait-fixture',executable:process.execPath,args:['-e','console.log("waiting");setInterval(()=>{},1000)'],timeoutMs:5000},
    {id:'timeout-fixture',executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],timeoutMs:1000}
  ];
  const b=await createAdminBackend(root,{role:'operator',profileJobs:true,profiles});
  t.after(()=>b.close());
  const call=async(n,a={})=>parse(await b.execute(n,a));
  const deny=async(n,a={})=>assert.equal((await b.execute(n,a)).isError,true,n);
  const until=async(id,predicate)=>{
    for(let i=0;i<200;i++){
      const r=await call('read_profile_job',{id});
      if(predicate(r))return r;
      await pause(25);
    }
    assert.fail('Job did not reach expected state: '+id);
  };
  await deny('start_profile_job',{profile:'unknown'});
  await deny('start_profile_job',{profile:'build-fixture',args:['unexpected']});
  const first=await call('start_profile_job',{profile:'build-fixture'});
  const second=await call('start_profile_job',{profile:'wait-fixture'});
  await deny('start_profile_job',{profile:'wait-fixture'});
  assert.equal((await call('list_profile_jobs')).jobs.length,2);
  assert.ok((await call('telemetry')).cores>0);
  const completed=await until(first.id,r=>r.state==='succeeded');
  assert.equal(completed.exitCode,0);
  assert.match(completed.output,/build-start[\s\S]*build-done/);
  assert.equal(Buffer.from(completed.base64,'base64').toString('utf8'),completed.output);
  const page=await call('read_profile_job',{id:first.id,offset:completed.nextOffset});
  assert.equal(page.output,'');assert.equal(page.complete,true);
  await until(second.id,r=>r.output.includes('waiting'));
  assert.equal((await call('cancel_profile_job',{id:second.id})).state,'cancelling');
  assert.equal((await until(second.id,r=>r.state==='cancelled')).complete,true);
  const expired=await call('start_profile_job',{profile:'timeout-fixture'});
  assert.equal((await until(expired.id,r=>r.state==='timed_out')).complete,true);
  await deny('read_profile_job',{id:first.id,offset:99999});
  const disabled=await createAdminBackend(root,{role:'operator',profiles});
  t.after(()=>disabled.close());
  assert.equal(disabled.tools.some(x=>x.name==='start_profile_job'),false);
  const viewer=await createAdminBackend(root,{role:'viewer',profileJobs:true,profiles});
  t.after(()=>viewer.close());
  assert.equal(viewer.tools.some(x=>x.name==='start_profile_job'),false);
  assert.throws(()=>normalizePolicy({profiles:[{...profiles[0],timeoutMs:0}]}));
});

test('P074 scoped source pagination, verified nested copies and atomic multi-edit rollback',async t=>{
  const {createWorkspace}=await import('../src/workspace.mjs');
  const root=await fixture(t);
  const w=await createWorkspace(root,{writable:true});
  const call=async(n,a={})=>parse(await w.execute(n,a));
  const deny=async(n,a={})=>assert.equal((await w.execute(n,a)).isError,true,n);
  await call('create_directory',{path:'src'});
  const original='\uFEFFfn main() {\r\n    let count = 1;\r\n    println!("old");\r\n}\r\n';
  const file=await call('write_file',{path:'src/main.rs',content:original});
  const range=await call('read_text_range',{path:'src/main.rs',start_line:2,line_count:2});
  assert.equal(range.startLine,2);assert.equal(range.endLine,3);assert.equal(range.totalLines,5);
  assert.equal(range.nextLine,4);assert.equal(range.sha256,file.sha256);
  assert.equal(range.content,'    let count = 1;\r\n    println!("old");\r');
  const copy=await call('copy_text_file',{path:'src/main.rs',destination:'src/backup.rs',expected_sha256:file.sha256});
  assert.equal(copy.sha256,file.sha256);
  assert.deepEqual(await readFile(join(root,'src','backup.rs')),Buffer.from(original));
  await deny('copy_text_file',{path:'src/main.rs',destination:'src/backup.rs',expected_sha256:file.sha256});
  await deny('copy_text_file',{path:'src/main.rs',destination:'../escape.rs',expected_sha256:file.sha256});
  await deny('apply_text_edits',{path:'src/main.rs',expected_sha256:file.sha256,edits:[{find:'count = 1',replacement:'count = 2'},{find:'missing',replacement:'x'}]});
  assert.deepEqual(await readFile(join(root,'src','main.rs')),Buffer.from(original));
  const changed=await call('apply_text_edits',{path:'src/main.rs',expected_sha256:file.sha256,edits:[{find:'count = 1',replacement:'count = 2'},{find:'"old"',replacement:'"new"'}]});
  assert.equal(changed.editsApplied,2);
  assert.equal(changed.sha256,sha(original.replace('count = 1','count = 2').replace('"old"','"new"')));
  await deny('apply_text_edits',{path:'src/main.rs',expected_sha256:file.sha256,edits:[{find:'count = 2',replacement:'count = 3'}]});
  await deny('apply_text_edits',{path:'src/main.rs',expected_sha256:changed.sha256,edits:[{find:'count',replacement:'x',unexpected:true}]});
  await deny('read_text_range',{path:'src/main.rs',start_line:99});
  const ro=await createWorkspace(root);
  assert.equal(ro.tools.some(t=>t.name==='apply_text_edits'),false);
  assert.equal((await ro.execute('copy_text_file',{path:'src/main.rs',destination:'copy.rs',expected_sha256:changed.sha256})).isError,true);
  const wide=await call('write_file',{path:'wide.txt',content:'x'.repeat(65537)});
  assert.equal(wide.bytes,65537);
  await deny('read_text_range',{path:'wide.txt',start_line:1});
  await call('write_file',{path:'many.txt',content:'a'.repeat(40000)+'\n'+'b'.repeat(40000)});
  const page=await call('read_text_range',{path:'many.txt',start_line:1,line_count:2});
  assert.equal(page.endLine,1);assert.equal(page.nextLine,2);
});

test('Terminal: exact argv, explicit sudo policy and no password forwarding',{skip:process.platform!=='linux'},async t=>{
  const root=await fixture(t),calls=[];
  const profiles=[
    {id:'ordinary',executable:process.execPath,args:['-e','console.log("terminal-fixture")']},
    {id:'elevated',executable:'/usr/bin/id',args:['-u'],sudo:true}
  ];
  assert.throws(()=>normalizePolicy({profiles}));
  assert.throws(()=>normalizePolicy({sudoProfiles:true}));
  const policy={role:'operator',terminal:true,sudoProfiles:true,profileJobs:true,profiles};
  const b=await createAdminBackend(root,policy,{runner:async(exe,args,opts)=>{
    calls.push({exe,args,opts});
    return {code:0,signal:null,stdout:'fixture',stderr:''};
  }});
  t.after(()=>b.close());
  const call=async(n,a={})=>parse(await b.execute(n,a));
  const deny=async(n,a={})=>assert.equal((await b.execute(n,a)).isError,true,n);
  const ordinary={executable:process.execPath,args:profiles[0].args,sudo:false};
  const elevated={executable:'/usr/bin/id',args:['-u'],sudo:true};
  assert.equal((await call('terminal_commands')).commands.length,2);
  assert.equal((await call('terminal_execute',ordinary)).sudo,false);
  assert.equal((await call('terminal_execute',elevated)).sudo,true);
  assert.deepEqual(calls[0].args,ordinary.args);
  assert.equal(calls[1].exe,'/usr/bin/sudo');
  assert.deepEqual(calls[1].args,['-n','-k','--','/usr/bin/id','-u']);
  await deny('terminal_execute',{...elevated,args:['-g']});
  await deny('terminal_execute',{...elevated,sudo:false});
  await deny('terminal_execute',{...ordinary,sudo:true});
  await deny('terminal_execute',{...elevated,password:'invalid-fixture'});
  await deny('run_profile',{profile:'elevated'});
  await deny('start_profile_job',{profile:'elevated'});
  assert.equal(calls.length,2);
  assert.deepEqual((await call('command_profiles')).profiles,['ordinary']);
  const actual=await createAdminBackend(root,{role:'operator',terminal:true,profiles:[profiles[0]]});
  t.after(()=>actual.close());
  const result=parse(await actual.execute('terminal_execute',ordinary));
  assert.equal(result.code,0);assert.equal(result.stdout.trim(),'terminal-fixture');
  const viewer=await createAdminBackend(root,{...policy,role:'viewer'});
  t.after(()=>viewer.close());
  assert.equal(viewer.tools.some(x=>x.name==='terminal_execute'),false);
  const disabled=await createAdminBackend(root,{role:'operator',profiles:[profiles[0]]});
  t.after(()=>disabled.close());
  assert.equal(disabled.tools.some(x=>x.name==='terminal_execute'),false);
});

test('P075 disk-backed artifact transfer exceeds legacy 4 MiB limit and verifies bytes',async t=>{
  const root=await fixture(t),b=await createAdminBackend(root,{role:'operator'});
  t.after(()=>b.close());
  const call=async(n,a={})=>parse(await b.execute(n,a));
  const deny=async(n,a={})=>assert.equal((await b.execute(n,a)).isError,true,n);
  const bytes=Buffer.alloc(5*1024*1024+17,137);bytes[bytes.length-1]=61;
  const u=await call('stream_upload_begin',{filename:'large.bin',bytes:bytes.length,sha256:sha(bytes)});
  await deny('stream_upload_chunk',{id:u.id,offset:1,base64:'YQ=='});
  await deny('stream_upload_finish',{id:u.id});
  for(let offset=0;offset<bytes.length;offset+=u.chunkBytes){
    const chunk=bytes.subarray(offset,offset+u.chunkBytes);
    assert.equal((await call('stream_upload_chunk',{id:u.id,offset,base64:chunk.toString('base64')})).nextOffset,offset+chunk.length);
  }
  assert.equal((await call('stream_upload_finish',{id:u.id})).verified,true);
  assert.deepEqual(await readFile(join(root,'large.bin')),bytes);
  await deny('stream_upload_begin',{filename:'large.bin',bytes:0,sha256:sha('')});
  await deny('stream_upload_begin',{filename:'../bad.bin',bytes:0,sha256:sha('')});
  await deny('stream_upload_begin',{filename:'huge.bin',bytes:128*1024*1024+1,sha256:sha('')});
  const d=await call('stream_download_begin',{filename:'large.bin'});
  assert.equal(d.sha256,sha(bytes));
  const out=[];let offset=0;
  while(offset<d.bytes){
    const r=await call('stream_download_chunk',{id:d.id,offset});
    out.push(Buffer.from(r.base64,'base64'));offset=r.nextOffset;
    assert.equal(r.eof,offset===d.bytes);
  }
  assert.deepEqual(Buffer.concat(out),bytes);
  await deny('stream_download_chunk',{id:d.id,offset});
  const bad=await call('stream_upload_begin',{filename:'bad.bin',bytes:1,sha256:sha('b')});
  await call('stream_upload_chunk',{id:bad.id,offset:0,base64:'YQ=='});
  await deny('stream_upload_finish',{id:bad.id});
  await assert.rejects(readFile(join(root,'bad.bin')),e=>e.code==='ENOENT');
  const cancel=await call('stream_upload_begin',{filename:'cancel.bin',bytes:0,sha256:sha('')});
  await call('stream_upload_cancel',{id:cancel.id});
  await assert.rejects(readFile(join(root,'cancel.bin')),e=>e.code==='ENOENT');
  const changing=await call('stream_download_begin',{filename:'large.bin'});
  await writeFile(join(root,'large.bin'),'changed');
  await deny('stream_download_chunk',{id:changing.id,offset:0});
  const empty=await call('stream_upload_begin',{filename:'empty.bin',bytes:0,sha256:sha('')});
  await call('stream_upload_finish',{id:empty.id});
  const emptyRead=await call('stream_download_begin',{filename:'empty.bin'});
  assert.equal((await call('stream_download_chunk',{id:emptyRead.id,offset:0})).eof,true);
  const viewer=await createAdminBackend(root);t.after(()=>viewer.close());
  assert.equal(viewer.tools.some(x=>x.name==='stream_upload_begin'),false);
  assert.equal(viewer.tools.some(x=>x.name==='stream_download_begin'),true);
});

test('P075 large transfer client streams real artifacts across distinct local backends',async t=>{
  const {transferLargeFile}=await import('../scripts/admin-client.mjs');
  const a=await fixture(t),b=await fixture(t);
  const bytes=Buffer.alloc(5*1024*1024+5,213);
  await writeFile(join(a,'payload.bin'),bytes);
  const src=await createAdminBackend(a),dst=await createAdminBackend(b,{role:'operator'});
  t.after(async()=>{await src.close();await dst.close()});
  const devices={source:src,target:dst};
  const all=Object.entries(devices).flatMap(([id,backend])=>backend.tools.map(x=>({...x,name:id+'__'+x.name})));
  const client={listTools:async({cursor}={})=>cursor?{tools:all.slice(10)}:{tools:all.slice(0,10),nextCursor:'rest'},
    callTool:async({name,arguments:a})=>{const [id,n]=name.split('__');return devices[id].execute(n,a)}};
  const result=await transferLargeFile(client,{source:'source',target:'target',filename:'payload.bin',destination:'output.bin'});
  assert.equal(result.verified,true);assert.equal(result.sha256,sha(bytes));
  assert.deepEqual(await readFile(join(b,'output.bin')),bytes);
  await assert.rejects(transferLargeFile(client,{source:'source',target:'target',filename:'payload.bin',destination:'output.bin'}));
  await writeFile(join(a,'empty.bin'),'');
  assert.equal((await transferLargeFile(client,{source:'source',target:'target',filename:'empty.bin'})).bytes,0);
  assert.equal((await readFile(join(b,'empty.bin'))).length,0);
});

test('Native interactive job input, EOF and larger bounded build logs',{skip:process.platform!=='linux'},async t=>{
  const root=await fixture(t);
  const profiles=[
    {id:'echo',executable:process.execPath,args:['-e','process.stdin.pipe(process.stdout)'],interactive:true,timeoutMs:5000},
    {id:'log',executable:process.execPath,args:['-e','process.stdout.write("x".repeat(300000))'],maxOutputBytes:512*1024,timeoutMs:5000}
  ];
  const b=await createAdminBackend(root,{role:'operator',profileJobs:true,profiles});
  t.after(()=>b.close());
  const call=async(n,a={})=>parse(await b.execute(n,a));
  const deny=async(n,a={})=>assert.equal((await b.execute(n,a)).isError,true,n);
  const until=async(id,p)=>{for(let i=0;i<200;i++){const r=await call('read_profile_job',{id});if(p(r))return r;await new Promise(r=>setTimeout(r,25))}assert.fail('Job did not finish')};
  const e=await call('start_profile_job',{profile:'echo'});
  assert.equal(e.interactive,true);
  await call('write_profile_job',{id:e.id,text:'hello\n'});
  const input=await call('write_profile_job',{id:e.id,text:'world',close_stdin:true});
  assert.equal(input.stdinClosed,true);
  await deny('write_profile_job',{id:e.id,text:'late'});
  assert.equal((await until(e.id,r=>r.state==='succeeded')).output,'hello\nworld');
  const log=await call('start_profile_job',{profile:'log'});
  await deny('write_profile_job',{id:log.id,text:'no'});
  const finished=await until(log.id,r=>r.state==='succeeded');
  assert.equal(finished.bytes,300000);
  let offset=0,bytes=0;
  while(offset<finished.bytes){const page=await call('read_profile_job',{id:log.id,offset});bytes+=Buffer.from(page.base64,'base64').length;offset=page.nextOffset}
  assert.equal(bytes,300000);
  assert.throws(()=>normalizePolicy({terminal:true,sudoProfiles:true,profiles:[{...profiles[0],sudo:true}]}));
  assert.throws(()=>normalizePolicy({profiles:[{...profiles[1],maxOutputBytes:99999999}]}));
});

test('Private persistent job metadata recovers completed and interrupted jobs without replay',{skip:process.platform!=='linux'},async t=>{
  const {mkdir}=await import('node:fs/promises');
  const state=await fixture(t),root=join(state,'workspace'),historyPath=join(state,'history.json');
  await mkdir(root,{mode:0o700});
  const profile={id:'fixture',executable:process.execPath,args:['-e','console.log("not-persisted")'],timeoutMs:5000};
  const policy={role:'operator',profileJobs:true,jobHistory:true,profiles:[profile]};
  await assert.rejects(createAdminBackend(root,policy,{historyPath:join(root,'history.json')}));
  const b=await createAdminBackend(root,policy,{historyPath});
  t.after(()=>b.close());
  const call=async(n,a={})=>parse(await b.execute(n,a));
  const job=await call('start_profile_job',{profile:'fixture'});
  let saved;
  for(let i=0;i<200;i++){
    saved=JSON.parse(await readFile(historyPath,'utf8'));
    if(saved.jobs[0]?.state==='succeeded')break;
    await new Promise(r=>setTimeout(r,25));
  }
  assert.equal(saved.jobs[0].state,'succeeded');
  assert.equal(saved.jobs[0].id,job.id);
  assert.equal(JSON.stringify(saved).includes('not-persisted'),false);
  assert.equal((await call('list_profile_jobs')).historyEnabled,true);
  await b.close();
  const interrupted={...saved.jobs[0],id:'f'.repeat(32),state:'running',finishedAt:null,exitCode:null};
  await writeFile(historyPath,JSON.stringify({version:1,jobs:[saved.jobs[0],interrupted]}));
  const restored=await createAdminBackend(root,policy,{historyPath});
  t.after(()=>restored.close());
  const list=parse(await restored.execute('list_profile_jobs',{}));
  assert.equal(list.jobs.length,2);
  assert.equal(list.jobs[0].state,'succeeded');
  assert.equal(list.jobs[1].state,'interrupted');
  assert.equal(list.jobs[1].recovered,true);
  assert.equal(list.jobs[0].previousBytes,saved.jobs[0].bytes);
  const old=parse(await restored.execute('read_profile_job',{id:job.id}));
  assert.equal(old.output,'');assert.equal(old.outputPersisted,false);
  assert.equal(JSON.parse(await readFile(historyPath,'utf8')).jobs[1].state,'interrupted');
});

test('Project-local development profiles, orchestration, and failure gating',{skip:process.platform!=='linux'},async t=>{
  const {mkdir}=await import('node:fs/promises');
  const {developmentProfiles}=await import('../scripts/dev-profiles.mjs');
  const {runDevelopmentPlan}=await import('../scripts/admin-client.mjs');
  const root=await fixture(t);await mkdir(join(root,'project'));
  const fragment=developmentProfiles({cargo:'/usr/bin/cargo',git:'/usr/bin/git',project:'project'});
  assert.equal(fragment.profiles.length,8);
  assert.equal(fragment.profiles.every(p=>p.cwd==='project'),true);
  assert.deepEqual(fragment.profiles[0].args,['check','--locked','--offline']);
  assert.doesNotThrow(()=>normalizePolicy({role:'operator',...fragment}));
  assert.throws(()=>developmentProfiles({cargo:'/usr/bin/cargo',project:'../outside'}));
  const profiles=[
    {id:'check',executable:process.execPath,args:['-e','console.log(process.cwd())'],cwd:'project',timeoutMs:5000},
    {id:'test',executable:process.execPath,args:['-e','console.log("test fixture")'],cwd:'project',timeoutMs:5000},
    {id:'fail',executable:process.execPath,args:['-e','process.exit(7)'],timeoutMs:5000}
  ];
  const b=await createAdminBackend(root,{role:'operator',profileJobs:true,profiles});
  t.after(()=>b.close());
  const client={listTools:async()=>({tools:b.tools.map(x=>({...x,name:'fixture__'+x.name}))}),callTool:async({name,arguments:a})=>b.execute(name.split('__')[1],a)};
  const allowed=new Set(profiles.map(p=>p.id));
  const run=stages=>runDevelopmentPlan(client,{device:'fixture',stages,allowed,maxWaitMs:15000,pollMs:100});
  await assert.rejects(run([['unknown']]));
  const pass=await run([['check','test'],['test']]);
  assert.equal(pass.success,true);
  assert.equal(pass.completed.length,2);
  assert.match(pass.completed[0].jobs[0].outputTail,/\/project/);
  const fail=await run([['fail'],['check']]);
  assert.equal(fail.success,false);assert.equal(fail.completed.length,1);
  assert.equal(fail.completed[0].jobs[0].exitCode,7);
  const linkPath=join(root,'alias');await symlink(join(root,'project'),linkPath);
  const c=await createAdminBackend(root,{role:'operator',profiles:[{...profiles[0],cwd:'alias'}]});
  t.after(()=>c.close());
  assert.equal((await c.execute('run_profile',{profile:'check'})).isError,true);
  assert.throws(()=>normalizePolicy({terminal:true,sudoProfiles:true,profiles:[{id:'sudo',executable:'/usr/bin/id',args:['-u'],sudo:true,cwd:'project'}]}));
});

test('tenant access isolates discovery and invocation, isolates owner devices and denies overlap',()=>{
 const t=[{id:'alice-team',devices:['alice-pc'],members:[{subject:'alice',role:'operator'},{subject:'alice-ro',role:'viewer'}]},{id:'bob-team',devices:['bob-pc'],members:[{subject:'bob',role:'operator'}]}];
 const p=createAccessPolicy(undefined,'owner',JSON.stringify(t));
 const ro={annotations:{readOnlyHint:true,destructiveHint:false}},rw={annotations:{readOnlyHint:false,destructiveHint:true}};
 assert.equal(p.canSeeDevice('alice','alice-pc'),true);assert.equal(p.canSeeDevice('alice','bob-pc'),false);
 assert.equal(p.canCall('alice','alice-pc__write_file',rw),true);assert.equal(p.canCall('alice','bob-pc__read_file',ro),false);
 assert.equal(p.canCall('alice-ro','alice-pc__write_file',rw),false);assert.equal(p.canCall('alice-ro','alice-pc__read_file',ro),true);
 assert.equal(p.canCall('owner','bob-pc__write_file',rw),false);assert.equal(p.canSeeDevice('owner','bob-pc'),false);assert.equal(p.canCall('owner','owner-pc__write_file',rw),true);assert.equal(p.canCall('unknown','bob-pc__read_file',ro),false);
 assert.equal(p.canListDevices('alice'),true);assert.equal(p.canListDevices('unknown'),false);
 assert.throws(()=>createAccessPolicy(undefined,'owner',JSON.stringify([...t,{id:'duplicate',devices:['bob-pc'],members:[{subject:'other',role:'operator'}]}])));
 assert.throws(()=>createAccessPolicy(JSON.stringify([{subject:'legacy',tools:['bob-pc__read_file']}]),'owner',JSON.stringify(t)));
});

test('desktop extended adapters dispatch bounded Linux controls and release the drag button',async t=>{
 if(process.platform!=='linux'){t.skip('Linux mock');return;}
 const root=await fixture(t),calls=[];
 const b=await createAdminBackend(root,{role:'operator',desktop:true},{runner:async(exe,args,opts)=>{calls.push([exe,args]);return {code:0,stdout:opts.binary?png:'fixture',stderr:''}}});
 t.after(()=>b.close());
 const f=parse(await b.execute('desktop_frame_info',{}));assert.equal(f.width,1);assert.equal(f.height,1);
 assert.equal(parse(await b.execute('desktop_drag',{x:1,y:2,to_x:3,to_y:4})).code,0);
 assert.ok(calls.some(([exe,args])=>exe==='xdotool'&&args[0]==='mouseup'));
 assert.equal(parse(await b.execute('desktop_scroll',{steps:-2})).code,0);
 assert.equal(parse(await b.execute('desktop_key_chord',{keys:['Control_L','c']})).code,0);
 assert.equal((await b.execute('desktop_key_chord',{keys:['unsupported']})).isError,true);
});

test('service principals are scoped to exact tools and tenant, never global admin',async()=>{
 const token='f'.repeat(64),hash=createHash('sha256').update(token).digest('hex');
 const tenant=[{id:'one',devices:['dev-one'],members:[{subject:'alice',role:'operator'}]},{id:'two',devices:['dev-two'],members:[{subject:'bob',role:'operator'}]}];
 const entry={id:'eve',sha256:hash,tenant:'one',tools:['dev-one__read_file','dev-one__write_file']};
 const p=createAccessPolicy(undefined,'owner',JSON.stringify(tenant),JSON.stringify([entry]));
 assert.equal(p.authenticateService(token),'service:eve');assert.equal(p.authenticateService('0'.repeat(64)),null);
 const ro={annotations:{readOnlyHint:true,destructiveHint:false}},rw={annotations:{readOnlyHint:false,destructiveHint:true}};
 assert.equal(p.canCall('service:eve','dev-one__read_file',ro),true);
 assert.equal(p.canCall('service:eve','dev-one__write_file',rw),false);
 assert.equal(p.canCall('service:eve','dev-two__read_file',ro),false);
 assert.equal(p.canListDevices('service:eve'),false);assert.equal(p.isOwner('service:eve'),false);
 assert.ok(!p.subjects.includes('service:eve'));
 assert.throws(()=>createAccessPolicy(undefined,'owner',JSON.stringify(tenant),JSON.stringify([{...entry,tools:['dev-two__read_file']}])));
});
test('Eve does not treat nonzero exit codes or pending jobs as completed work',async()=>{
 const n='fixture__native_job_start',allowed=new Set([n]),catalog={tools:[{name:n,annotations:{readOnlyHint:false,destructiveHint:true}}]};
 for(const value of [{state:'running',id:'fixture'},{code:7,state:'failed'}]){
  const client={listTools:async()=>catalog,callTool:async()=>({content:[{type:'text',text:JSON.stringify(value)}]})};
  const r=await executeEvePlan(client,[{name:n,arguments:{}}],allowed,{allowWrites:true});
  assert.equal(r.success,false);assert.equal(r.pending,value.state==='running');
 }
});

test('Terminal: exact per-argument boundary and NUL rejection',{skip:process.platform!=='linux'},async t=>{
  const root=await fixture(t),seen=[];
  const b=await createAdminBackend(root,{role:'operator',terminal:true,unrestrictedTerminal:true},{
    runner:async(exe,args)=>{seen.push(args);return {code:0,signal:null,stdout:'',stderr:''}}
  });
  t.after(()=>b.close());
  const run=args=>b.execute('terminal_execute',{executable:process.execPath,args,sudo:false});
  const arg='x'.repeat(10000);
  assert.equal(parse(await run([arg])).code,0);
  for(const args of [[arg+'x'],['a\0b'],Array(33).fill('a')])assert.equal((await run(args)).isError,true);
  assert.deepEqual(seen,[[arg]]);
});
