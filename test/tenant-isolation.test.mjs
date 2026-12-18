import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccessPolicy} from '../src/access-policy.mjs';
const p=createAccessPolicy(null,'owner',JSON.stringify([{id:'one',devices:['h3x'],members:[{subject:'alice',role:'operator'}]},{id:'two',devices:['rias'],members:[{subject:'bob',role:'operator'}]}]));
for(const [actor,own,other] of [['alice','h3x','rias'],['bob','rias','h3x']]) test('tenant isolation: '+actor,()=>{assert(p.canSeeDevice(actor,own));assert(!p.canSeeDevice(actor,other));assert(p.canCall(actor,own+'__terminal_execute',{}));assert(!p.canCall(actor,other+'__terminal_execute',{}));});
test('unknown subject denied',()=>{assert(!p.canSeeDevice('unknown','h3x'));assert(!p.canCall('unknown','h3x__terminal_execute',{}));});

test('tenant lookup is explicit',()=>{assert.equal(p.tenantOfDevice('h3x'),'one');assert.equal(p.tenantOfSubject('bob'),'two');assert.equal(p.tenantOfDevice('unknown'),null);assert.equal(p.tenantOfSubject('owner'),null);});
test('new tenant starts without device access',()=>{const q=createAccessPolicy(null,'owner',JSON.stringify([{id:'new',devices:[],members:[{subject:'new-user',role:'operator'}]}]));assert.equal(q.tenantOfSubject('new-user'),'new');assert(!q.canSeeDevice('new-user','h3x'));assert(!q.canCall('new-user','h3x__terminal_execute',{}));});
