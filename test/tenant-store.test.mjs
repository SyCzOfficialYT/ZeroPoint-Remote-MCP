import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TenantStore} from '../src/tenant-store.mjs';

test('tenant policy persists and rejects overlapping device assignments',t=>{
  const dir=mkdtempSync(join(tmpdir(),'zp-tenants-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'tenants.json');
  const options={ownerSubject:'owner'};
  const store=new TenantStore(file,options);
  const tenant={id:'maurice',devices:['maurice-pc'],members:[{subject:'maurice-sub',role:'operator'}]};
  store.replace([tenant]);
  assert.equal(store.policy.canSeeDevice('maurice-sub','maurice-pc'),true);
  assert.equal(store.policy.canSeeDevice('maurice-sub','h3x'),false);
  assert.equal(store.policy.canCall('maurice-sub','h3x__terminal_execute',{}),false);
  assert.equal(store.policy.canSeeDevice('owner','maurice-pc'),false);
  assert.equal(store.policy.canCall('owner','maurice-pc__terminal_execute',{}),false);
  assert.equal(store.policy.canCall('local-owner','maurice-pc__terminal_execute',{}),false);
  assert.equal(store.policy.canCall('owner','h3x__terminal_execute',{}),true);
  assert.equal(store.policy.canCall('maurice-sub','maurice-pc__terminal_execute',{}),true);
  assert.throws(()=>store.replace([tenant,{id:'other',devices:['maurice-pc'],members:[{subject:'other-sub',role:'operator'}]}]));
  assert.deepEqual(store.list(),[tenant]);
  assert.deepEqual(new TenantStore(file,options).list(),[tenant]);
});
