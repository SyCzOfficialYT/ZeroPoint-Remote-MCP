import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardClient,provisioningClient} from '../scripts/identity-config.mjs';
test('dashboard uses exact origin and PKCE without client secret',()=>{
 const c=dashboardClient('https://mcp.example.com/mcp');
 assert.equal(c.publicClient,true);assert.equal(c.standardFlowEnabled,true);assert.equal(c.directAccessGrantsEnabled,false);assert.equal(c.attributes['pkce.code.challenge.method'],'S256');assert.deepEqual(c.redirectUris,['https://mcp.example.com/']);assert.deepEqual(c.webOrigins,['https://mcp.example.com']);assert.throws(()=>dashboardClient('http://mcp.example.com/mcp'));
});
test('provisioning client has no interactive grants',()=>{
 const c=provisioningClient();assert.equal(c.publicClient,false);assert.equal(c.serviceAccountsEnabled,true);assert.equal(c.standardFlowEnabled,false);assert.equal(c.directAccessGrantsEnabled,false);assert.equal(c.fullScopeAllowed,false);assert.deepEqual(c.redirectUris,[]);assert.throws(()=>provisioningClient('*'));
});