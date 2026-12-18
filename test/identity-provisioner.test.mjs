import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentityProvisioner} from '../src/identity-provisioner.mjs';
test('disabled creation and temporary password activation',async()=>{
 const calls=[];
 const replies=[new Response(JSON.stringify({access_token:'test'})),new Response(null,{status:201,headers:{location:'https://identity.example/admin/realms/zeropoint/users/abc-123'}}),new Response(JSON.stringify({access_token:'test'})),new Response(JSON.stringify({enabled:false})),new Response(null,{status:204}),new Response(null,{status:204})];
 const p=createIdentityProvisioner({origin:'https://identity.example',realm:'zeropoint',clientId:'test',clientSecret:'test',fetcher:async(url,options)=>{calls.push({url:String(url),...options});return replies.shift();}});
 assert.deepEqual(await p.create('maurice'),{username:'maurice',subject:'abc-123',enabled:false});
 assert.deepEqual(JSON.parse(calls[1].body),{username:'maurice',enabled:false});
 assert.deepEqual(await p.activate('abc-123','Temporary-test-123!'),{subject:'abc-123',enabled:true});
 assert.equal(JSON.parse(calls[4].body).temporary,true);
 assert.deepEqual(JSON.parse(calls[5].body),{enabled:true});
 assert.equal(replies.length,0);
});
test('invalid input rejected without network access',async()=>{
 const p=createIdentityProvisioner({origin:'https://identity.example',realm:'zeropoint',clientId:'test',clientSecret:'test',fetcher:()=>{throw Error('unexpected network');}});
 await assert.rejects(p.create('../bad'),/Invalid username/);
 await assert.rejects(p.activate('abc','short'),/Invalid activation/);
});
