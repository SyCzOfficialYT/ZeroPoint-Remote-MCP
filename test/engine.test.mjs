import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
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
});
