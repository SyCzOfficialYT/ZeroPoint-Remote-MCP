// Native document round trips and revision-checked edits run in the dedicated documents CI
// container (scripts/document-acceptance.mjs and test/document-edits.py).
// Keep the portable search acceptance here, without third-party parser dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPortableBackend} from '../src/portable-agent.mjs';
test('native filename and content searches discover distinct fixture pages',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'zp-docs-search-'));
  const b=await createPortableBackend(dir);
  t.after(async()=>{b.close();await rm(dir,{recursive:true,force:true});});
  await writeFile(join(dir,'zp-first.txt'),'unique-fixture-marker\n');
  await writeFile(join(dir,'zp-second.txt'),'unique-fixture-marker\n');
  const call=async(n,a={})=>{const r=await b.execute(n,a);assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);};
  for(const [search_type,pattern] of [['files','zp-'],['content','unique-fixture-marker']]){
    const {id}=await call('start_search',{path:'.',pattern,search_type,context_lines:0});
    try{
      let first;
      for(let i=0;i<100;i++){first=await call('get_more_search_results',{id,offset:0,length:1});if(first.state!=='running')break;await sleep(50);}
      assert.equal(first.state,'completed');assert.equal(first.count,2);
      const second=await call('get_more_search_results',{id,offset:1,length:1});
      assert.equal(first.results.length,1);assert.equal(second.results.length,1);
      const actual=new Set([first.results[0].path,second.results[0].path]);
      assert.deepEqual(actual,new Set(['zp-first.txt','zp-second.txt']));
      await call('list_searches');
    }finally{await call('stop_search',{id});}
  }
});
