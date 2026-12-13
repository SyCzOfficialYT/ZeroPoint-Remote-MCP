import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createProcessBackend } from '../src/process-engine.mjs';
test('fixed profiles, bounded sessions, input/output and termination',{timeout:15000},async t=>{
  const b=createProcessBackend();
  t.after(()=>b.close());
  function call(n,a={}){const r=b.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);}
  function deny(n,a){assert.equal(b.execute(n,a).isError,true);}
  async function done(id){for(let i=0;i<100;i++){const r=call('read_process_output',{session_id:id});if(r.state!=='running')return r;await sleep(50);}throw Error('Process did not finish');}
  assert.equal(call('process_profiles').profiles.length,3);
  assert.ok(call('runtime_info').platform);
  deny('start_process',{profile:'arbitrary'});
  deny('start_process',{profile:'diagnostic',command:'echo unexpected'});
  const d=call('start_process',{profile:'diagnostic'});
  const dr=await done(d.session_id);
  assert.equal(dr.exitCode,0);assert.match(dr.output,/"node"/);
  const x=call('start_process',{profile:'interactive'});
  deny('interact_with_process',{session_id:x.session_id,text:'x'.repeat(4097)});
  call('interact_with_process',{session_id:x.session_id,text:'ZeroPoint interactive fixture\n',close_stdin:true});
  const xr=await done(x.session_id);
  assert.equal(xr.output,'ZeroPoint interactive fixture\n');
  assert.equal(call('read_process_output',{session_id:x.session_id,offset:10}).output,xr.output.slice(10));
  deny('read_process_output',{session_id:x.session_id,offset:65536});
  const w=call('start_process',{profile:'wait'});
  const w2=call('start_process',{profile:'wait'});
  deny('start_process',{profile:'wait'});
  call('terminate_process',{session_id:w.session_id});
  call('terminate_process',{session_id:w2.session_id});
  assert.equal((await done(w.session_id)).state,'terminated');
  assert.equal((await done(w2.session_id)).state,'terminated');
  assert.equal(call('list_sessions').length,4);
  deny('terminate_process',{session_id:'00000000-0000-0000-0000-000000000000'});
});
