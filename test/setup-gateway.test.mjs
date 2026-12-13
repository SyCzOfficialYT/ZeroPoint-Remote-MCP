import test from 'node:test';
import assert from 'node:assert/strict';
import { gatewayConfig } from '../scripts/setup-gateway.mjs';
test('gateway setup generates distinct credentials, managed enrollment and persistent counters',()=>{
  const text=gatewayConfig('https://mcp.example.com','docker');
  const config=Object.fromEntries(text.trim().split('\n').map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1)];}));
  assert.match(config.ZP_ADMIN_TOKEN,/^[a-f0-9]{64}$/);assert.match(config.ZP_CLIENT_TOKEN,/^[a-f0-9]{64}$/);
  assert.notEqual(config.ZP_ADMIN_TOKEN,config.ZP_CLIENT_TOKEN);
  assert.equal(config.ZP_DEVICES,'{}');assert.equal(config.ZP_BIND,'127.0.0.1');
  assert.equal(config.ZP_ENROLLMENT_FILE,'/app/state/registry.json');
  assert.equal(config.ZP_METRICS_FILE,'/app/state/metrics.json');
  assert.match(gatewayConfig('https://mcp.example.com','native'),/ZP_ENROLLMENT_FILE=\.state\/registry.json/);
  assert.throws(()=>gatewayConfig('http://mcp.example.com'));assert.throws(()=>gatewayConfig('https://mcp.example.com/path'));
  assert.throws(()=>gatewayConfig('https://mcp.example.com','other'));
});
