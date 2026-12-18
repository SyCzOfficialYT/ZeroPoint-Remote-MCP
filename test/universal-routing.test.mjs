import test from 'node:test';
import assert from 'node:assert/strict';
import {universalCatalog,resolveUniversalTool} from '../src/universal-routing.mjs';
import {createAccessPolicy} from '../src/access-policy.mjs';
const tool={name:'terminal_execute',annotations:{readOnlyHint:false}};
const live=new Map(['sycz-pc','maurice-pc'].map(id=>[id,{tools:new Map([[tool.name,tool]])}]));
const access=createAccessPolicy(null,'owner',JSON.stringify([{id:'sycz',devices:['sycz-pc'],members:[{subject:'sycz-user',role:'operator'}]},{id:'maurice',devices:['maurice-pc'],members:[{subject:'maurice-user',role:'operator'}]}]));
test('same universal tool name for both tenants',()=>{
 for(const [actor,id] of [['sycz-user','sycz-pc'],['maurice-user','maurice-pc']]){
  const catalog=universalCatalog(live,access,actor);
  assert.deepEqual([...catalog.keys()],['terminal_execute']);
  assert.deepEqual(catalog.get('terminal_execute').map(x=>x.id),[id]);
  assert.equal(resolveUniversalTool(live,access,actor,'terminal_execute',id).id,id);
 }
});
test('cross-tenant and unknown actor dispatch rejected',()=>{
 assert.equal(resolveUniversalTool(live,access,'maurice-user','terminal_execute','sycz-pc'),null);
 assert.equal(resolveUniversalTool(live,access,'sycz-user','terminal_execute','maurice-pc'),null);
 assert.equal(resolveUniversalTool(live,access,'unknown','terminal_execute','sycz-pc'),null);
});
