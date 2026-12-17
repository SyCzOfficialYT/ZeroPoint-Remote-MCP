import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDefaultAgentBackend } from '../src/agent.mjs';

test('native default launcher requires workspace and intersects permissions with local mode',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'zp-native-ci-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'workspace');await mkdir(root);await writeFile(join(root,'fixture.txt'),'ZeroPoint isolated fixture');
  await writeFile(join(dir,'outside.txt'),'outside');
  await assert.rejects(createDefaultAgentBackend({ZP_ALLOWED_TOOLS:'read_file'}),/ZP_PORTABLE_WORKSPACE/);
  const env={ZP_PORTABLE_WORKSPACE:root,ZP_ALLOWED_TOOLS:'read_file,write_file,start_process'};
  const ro=await createDefaultAgentBackend(env);t.after(()=>ro.close());
  assert.deepEqual(ro.tools.map(t=>t.name),['read_file']);
  assert.match((await ro.execute('read_file',{path:'fixture.txt'})).content[0].text,/ZeroPoint isolated fixture/);
  assert.equal((await ro.execute('read_file',{path:'../outside.txt'})).isError,true);
  assert.equal((await ro.execute('write_file',{path:'new.txt',content:'x'})).isError,true);
  assert.equal((await ro.execute('start_process',{profile:'diagnostic'})).isError,true);
  await assert.rejects(createDefaultAgentBackend({...env,ZP_ALLOWED_TOOLS:'edit_block'}),/No permitted native tools/);
  const b=await createDefaultAgentBackend({...env,ZP_ALLOWED_TOOLS:'*',ZP_PORTABLE_MODE:'write',ZP_PORTABLE_DIAGNOSTICS:'enabled'});t.after(()=>b.close());
  const call=async(n,a={})=>{const r=await b.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);};
  for(const n of ['read_file','write_file','list_directory','get_file_info','read_multiple_files','create_directory','move_text_file','replace_file','start_search','get_more_search_results','stop_search','list_searches','start_process','read_process_output','interact_with_process','terminate_process','list_sessions'])assert.ok(b.tools.some(t=>t.name===n),n);
  await call('create_directory',{path:'work'});
  const first=await call('write_file',{path:'work/created.txt',content:'alpha beta'});
  const edit=await call('replace_file',{path:'work/created.txt',content:'alpha gamma',expected_sha256:first.sha256});
  await call('move_text_file',{path:'work/created.txt',destination:'work/moved.txt',expected_sha256:edit.sha256});
  assert.equal(await readFile(join(root,'work/moved.txt'),'utf8'),'alpha gamma');
  assert.equal((await b.execute('write_file',{path:'work/moved.txt',content:'overwrite'})).isError,true);
  assert.equal((await b.execute('start_process',{profile:'arbitrary'})).isError,true);
  const proc=await call('start_process',{profile:'interactive'});
  await call('interact_with_process',{session_id:proc.session_id,text:'ZEROPOINT_INTERACTIVE_REPLY\n',close_stdin:true});
  for(let i=0;i<100;i++){const r=await call('read_process_output',{session_id:proc.session_id});if(r.state!=='running'){assert.equal(r.exitCode,0);assert.match(r.output,/ZEROPOINT_INTERACTIVE_REPLY/);return;}await sleep(50);}
  assert.fail('Interactive fixture did not finish');
});
