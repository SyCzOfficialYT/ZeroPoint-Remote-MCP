import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } from 'jose';
import { verifyOwnerToken } from '../src/oauth.mjs';
import { realmConfig } from '../scripts/identity-config.mjs';
test('JWT must have valid signature, issuer, audience, owner, scope, client and type',async()=>{
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const key=await exportJWK(publicKey);key.kid='test';key.alg='RS256';
  const jwks=createLocalJWKSet({keys:[key]});
  const p={issuer:'https://auth.example.com/realms/zeropoint',audience:'https://mcp.example.com/mcp',ownerSubject:'owner',clientId:'chatgpt',tokenType:'Bearer'};
  const claims={iss:p.issuer,aud:p.audience,sub:p.ownerSubject,scope:'openid zeropoint:access',azp:'chatgpt',typ:'Bearer',exp:Math.floor(Date.now()/1000)+300};
  const sign=(overrides={},signingKey=privateKey)=>new SignJWT({...claims,...overrides}).setProtectedHeader({alg:'RS256',kid:'test'}).sign(signingKey);
  assert.equal(await verifyOwnerToken(await sign(),jwks,p),'owner');
  for(const bad of [{iss:'https://wrong.example.com'},{aud:'wrong'},{sub:'other'},{scope:'openid'},{azp:'other'},{typ:'ID'},{exp:1}])assert.equal(await verifyOwnerToken(await sign(bad),jwks,p),null);
  const other=await generateKeyPair('RS256');
  assert.equal(await verifyOwnerToken(await sign({},other.privateKey),jwks,p),null);
  assert.equal(await verifyOwnerToken('malformed',jwks,p),null);
});
test('realm requires exact HTTPS redirect, PKCE, consent and no password grant',()=>{
  const r=realmConfig('https://mcp.example.com/mcp','chatgpt','https://example.com/callback');
  const c=r.clients[0];assert.equal(r.registrationAllowed,false);assert.equal(c.publicClient,false);assert.equal(c.directAccessGrantsEnabled,false);assert.equal(c.attributes['pkce.code.challenge.method'],'S256');assert.equal(c.consentRequired,true);
  assert.ok(c.defaultClientScopes.includes('basic'),'Keycloak basic scope supplies the stable subject claim');
  assert.ok(!c.defaultClientScopes.includes('profile'),'Avoid unnecessary profile claims');
  assert.equal(r.clientScopes[0].protocolMappers[0].config['included.custom.audience'],'https://mcp.example.com/mcp');
  assert.throws(()=>realmConfig('https://mcp.example.com/mcp','chatgpt','https://example.com/*'));
  assert.throws(()=>realmConfig('http://mcp.example.com/mcp','chatgpt','https://example.com/callback'));
});

test('realm session policy allows reconnect without disabling token rotation',()=>{
  const r=realmConfig('https://mcp.example.com/mcp','chatgpt','https://example.com/callback');
  assert.equal(r.accessTokenLifespan,900);
  assert.equal(r.ssoSessionIdleTimeout,604800);
  assert.equal(r.ssoSessionMaxLifespan,2592000);
  assert.equal(r.revokeRefreshToken,true);
  assert.equal(r.refreshTokenMaxReuse,0);
});
