import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT,exportJWK,createLocalJWKSet} from 'jose';
import {verifyAccessToken} from '../src/oauth.mjs';
import {createAccessPolicy} from '../src/access-policy.mjs';
import {universalCatalog,resolveUniversalTool} from '../src/universal-routing.mjs';
test('parallel signed tenant identities resolve identical tools only on their own devices',async()=>{
 const {privateKey,publicKey}=await generateKeyPair('RS256');
 const key=await exportJWK(publicKey);key.kid='fixture';
 const keys=createLocalJWKSet({keys:[key]});
 const access=createAccessPolicy(undefined,'owner',JSON.stringify([{id:'sycz',devices:['sycz-pc'],members:[{subject:'sycz-user',role:'operator'}]},{id:'maurice',devices:['maurice-pc'],members:[{subject:'maurice-user',role:'operator'}]}]));
 const policy={issuer:'https://auth.example.com',audience:'https://mcp.example.com/mcp',subjects:access.subjects,clientId:'chatgpt',tokenType:'Bearer'};
 const sign=sub=>new SignJWT({scope:'zeropoint:access',azp:'chatgpt',typ:'Bearer'}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setSubject(sub).setIssuer(policy.issuer).setAudience(policy.audience).setExpirationTime('5m').sign(privateKey);
 const tool={name:'echo',inputSchema:{type:'object'}};
 const live=new Map(['sycz-pc','maurice-pc'].map(id=>[id,{tools:new Map([['echo',tool]])}]));
 await Promise.all([['sycz-user','sycz-pc','maurice-pc'],['maurice-user','maurice-pc','sycz-pc']].map(async([sub,own,other])=>{
 const actor=await verifyAccessToken(await sign(sub),keys,policy);assert.equal(actor,sub);
 assert.deepEqual(universalCatalog(live,access,actor).get('echo').map(x=>x.id),[own]);
 assert.equal(resolveUniversalTool(live,access,actor,'echo',own).id,own);
 assert.equal(resolveUniversalTool(live,access,actor,'echo',other),null);
 }));
 assert.equal(await verifyAccessToken(await sign('unknown'),keys,policy),null);
});