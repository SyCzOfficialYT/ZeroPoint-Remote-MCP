import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkspace } from '../src/workspace.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'zp-limits-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  return root;
}

async function call(ws, name, args = {}) {
  const response = await ws.execute(name,args);
  assert.ok(!response.isError, response.content[0].text);
  return JSON.parse(response.content[0].text);
}

test('limits are copied per workspace and reflected in validation and schemas', async t => {
  const root = await fixture(t);
  const limits = {maxFileBytes:4, maxPathLength:5, maxReadFiles:1, maxEdits:2, maxResults:1};
  const ws = await createWorkspace(root,{writable:true,limits});
  const normal = await createWorkspace(root,{limits:{}});
  limits.maxFileBytes = 10;
  const props = name => ws.tools.find(tool => tool.name === name).inputSchema.properties;
  assert.equal(props('read_multiple_files').paths.maxItems,1);
  assert.equal(props('apply_text_edits').edits.maxItems,2);
  assert.equal(props('read_file').path.maxLength,5);
  assert.equal((await call(ws,'workspace_info')).limits.maxFileBytes,4);
  assert.equal((await call(normal,'workspace_info')).maxFileBytes,262144);
  await call(ws,'write_file',{path:'a.txt',content:'éé'});
  await call(ws,'write_file',{path:'b.txt',content:'b'});
  assert.equal((await call(ws,'search_files',{query:'.txt'})).matches.length,1);
  assert.equal((await ws.execute('write_file',{path:'c.txt',content:'ééx'})).isError,true);
  assert.equal((await ws.execute('read_multiple_files',{paths:['a.txt','b.txt']})).isError,true);
  assert.equal((await ws.execute('write_file',{path:'ab.txt',content:'x'})).isError,true);
});

test('reject invalid, unknown and incompatible options', async t => {
  const root = await fixture(t);
  for (const limits of [null, [], {typo:2}, {maxVisits:0}, {maxResults:1.5},
    {maxEdits:'2'}, {searchTimeoutMs:2147483648}, {maxConcurrentSearches:3,searchHistory:2}])
    await assert.rejects(createWorkspace(root,{limits}), /limit|searchHistory/);
});

test('longer paths retain traversal and revision checks', async t => {
  const root = await fixture(t);
  const ws = await createWorkspace(root,{writable:true,limits:{maxSegments:30,maxPathLength:2048}});
  let path = 'd';
  for(let i=0;i<25;i++){
    await call(ws,'create_directory',{path});
    path += '/d';
  }
  await call(ws,'write_file',{path,content:'ok'});
  assert.equal((await ws.execute('replace_file',{path,content:'bad',expected_sha256:'0'.repeat(64)})).isError,true);
  assert.equal((await ws.execute('write_file',{path:'../outside',content:'bad'})).isError,true);
  const normal = await createWorkspace(root,{limits:{}});
  assert.equal((await normal.execute('read_file',{path})).isError,true);
});

test('worker honors larger file limit, separate result cap and foreground budget', async t => {
  const root = await fixture(t);
  await writeFile(join(root,'large.txt'),'needle\nneedle\n'+'x'.repeat(262144));
  const ws = await createWorkspace(root,{limits:{maxFileBytes:300000,maxWorkerResults:1,maxSearchBytes:32}});
  t.after(()=>ws.close());
  assert.ok(!(await ws.execute('read_file',{path:'large.txt'})).isError);
  const foreground = await call(ws,'search_text',{query:'needle'});
  assert.equal(foreground.matches.length,0);
  assert.equal(foreground.truncated,true);
  const {id} = await call(ws,'start_search',{path:'.',pattern:'needle',search_type:'content'});
  for(let i=0;i<500;i++){
    const page = await call(ws,'get_more_search_results',{id});
    if(page.state==='running'){await delay(20);continue;}
    assert.equal(page.state,'completed',page.error);
    assert.equal(page.results.length,1);
    assert.equal(page.truncated,true);
    return;
  }
  assert.fail('worker timeout');
});
