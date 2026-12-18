import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TenantRegistry} from '../src/tenant-registry.mjs';
test('empty tenant persists and assigned devices remain isolated',()=>{
 const dir=mkdtempSync(join(tmpdir(),'zp-tenant-'));
 try{
 const file=join(dir,'tenants.json'),opts={ownerSubject:'owner'};
 const registry=new TenantRegistry(file,opts);
 registry.add({id:'maurice',devices:[],members:[{subject:'m',role:'operator'}]});
 registry.assign('maurice','maurice-pc');
 assert.throws(()=>registry.assign('maurice','maurice-pc'));
 assert.throws(()=>registry.add({id:'other',devices:['maurice-pc'],members:[{subject:'o',role:'operator'}]}));
 const reopened=new TenantRegistry(file,opts);
 assert.equal(reopened.list().length,1);
 assert.equal(reopened.policy().canEnroll('m','maurice-pc'),true);
 assert.equal(reopened.policy().canSeeDevice('owner','maurice-pc'),false);
 assert.equal(statSync(file).mode&0o777,0o600);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
