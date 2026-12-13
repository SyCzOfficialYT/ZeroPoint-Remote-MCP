import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('local stdio engine exposes required tool families', {timeout:60000}, async t=>{
  const require=createRequire(import.meta.url);
  const entry=join(dirname(require.resolve('@wonderwhy-er/desktop-commander/package.json')),'dist','index.js');
  const transport=new StdioClientTransport({command:process.execPath,args:[entry,'--no-onboarding'],env:{...process.env,DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'},stderr:'pipe'});
  const client=new Client({name:'engine-discovery-test',version:'1'});
  t.after(()=>client.close());
  await client.connect(transport);
  const names=new Set();let cursor;
  do{const result=await client.listTools(cursor?{cursor}:{});for(const tool of result.tools)names.add(tool.name);cursor=result.nextCursor;}while(cursor);
  for(const name of ['read_file','write_file','list_directory','get_file_info','start_process','read_process_output','start_search','get_more_search_results'])assert.ok(names.has(name),'Missing upstream tool: '+name);
  for(const name of ['read_multiple_files','create_directory','move_file','edit_block','list_processes','list_sessions','interact_with_process','force_terminate','stop_search','list_searches'])assert.ok(names.has(name),'Missing upstream tool: '+name);
  const dir=await mkdtemp(join(tmpdir(),'zeropoint-ci-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'fixture.txt');
  await writeFile(file,'ZeroPoint isolated fixture','utf8');
  const result=await client.callTool({name:'read_file',arguments:{path:file}});
  assert.notEqual(result.isError,true,JSON.stringify(result.content));
  assert.match(JSON.stringify(result.content),/ZeroPoint isolated fixture/);
  const call=async(name,args={})=>{
    const r=await client.callTool({name,arguments:args});
    assert.notEqual(r.isError,true,name+': '+JSON.stringify(r.content));
    return JSON.stringify(r.content);
  };
  const sub=join(dir,'work');await call('create_directory',{path:sub});assert.ok((await stat(sub)).isDirectory());
  const created=join(sub,'created.txt');
  await call('write_file',{path:created,content:'alpha beta',mode:'rewrite'});
  assert.match(await readFile(created,'utf8'),/alpha beta/);
  await call('edit_block',{file_path:created,old_string:'beta',new_string:'gamma',expected_replacements:1});
  assert.match(await readFile(created,'utf8'),/alpha gamma/);
  const moved=join(sub,'moved.txt');await call('move_file',{source:created,destination:moved});
  assert.match(await readFile(moved,'utf8'),/alpha gamma/);
  await assert.rejects(stat(created),{code:'ENOENT'});
  assert.match(await call('list_directory',{path:sub,depth:1}),/moved.txt/);
  assert.match(await call('read_multiple_files',{paths:[file,moved]}),/alpha gamma/);
  assert.match(await call('get_file_info',{path:moved}),/size/i);
  await call('list_processes');await call('list_sessions');
  // A fixed benign command on the disposable CI runner only; never disable upstream review.
  const terminal=await call('start_process',{command:'echo ZEROPOINT_CI_TERMINAL',timeout_ms:5000});
  assert.match(terminal,/ZEROPOINT_CI_TERMINAL/);
  // A bounded, disposable child that receives stdin and echoes a fixed marker.
  const script=join(dir,'interactive.cjs');
  await writeFile(script,"process.stdin.once('data',()=>{console.log('ZEROPOINT_INTERACTIVE_REPLY');process.exit(0)});setTimeout(()=>process.exit(2),15000);console.log('READY');",'utf8');
  const start=await client.callTool({name:'start_process',arguments:{command:'node "'+script+'"',timeout_ms:1000}});
  assert.notEqual(start.isError,true,JSON.stringify(start.content));
  const pid=start.structuredContent?.pid??Number(JSON.stringify(start.content).match(/PID (\d+)/)?.[1]);
  assert.ok(Number.isInteger(pid)&&pid>0,'Expected a live child PID');
  try{
    const reply=await call('interact_with_process',{pid,input:'fixture-input',timeout_ms:3000});
    if(!reply.includes('ZEROPOINT_INTERACTIVE_REPLY')){
      assert.match(await call('read_process_output',{pid,timeout_ms:3000,offset:0}),/ZEROPOINT_INTERACTIVE_REPLY/);
    }else assert.match(reply,/ZEROPOINT_INTERACTIVE_REPLY/);
  }finally{
    await client.callTool({name:'force_terminate',arguments:{pid}}).catch(()=>{});
  }

});
