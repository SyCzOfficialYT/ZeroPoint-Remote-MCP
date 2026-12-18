import test from 'node:test';
import assert from 'node:assert/strict';
import {KeycloakUsers} from '../src/keycloak-users.mjs';
function fixture(failReset=false){
 const calls=[];
 const users=new KeycloakUsers({issuer:'https://example.test/realms/zp',clientId:'test',clientSecret:'test-only',fetcher:async(url,opts)=>{
 calls.push({url,method:opts.method,body:opts.body});
 if(url.endsWith('/token'))return Response.json({access_token:'test-token'});
 if(opts.method==='POST')return new Response(null,{status:201,headers:{location:'https://example.test/admin/realms/zp/users/test-id'}});
 if(url.endsWith('/reset-password')&&failReset)return new Response(null,{status:500});
 return new Response(null,{status:204});
 }});
 return {users,calls};
}
test('create disabled identity, initialize temporary password, activate, remove',async()=>{
 const {users,calls}=fixture();
 const user=await users.create('maurice');
 assert.equal(user.subject,'test-id');
 assert.equal(JSON.parse(calls[1].body).enabled,false);
 await users.activate(user.subject,'test-password-123456');
 assert.equal(JSON.parse(calls[3].body).temporary,true);
 assert.equal(JSON.parse(calls[4].body).enabled,true);
 await users.remove(user.subject);
 assert.equal(calls.at(-1).method,'DELETE');
});
test('failed password reset never enables account',async()=>{
 const {users,calls}=fixture(true);
 await assert.rejects(users.activate('test-id','test-password-123456'));
 assert.equal(calls.length,2);
});
