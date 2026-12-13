import test from 'node:test';
import assert from 'node:assert/strict';
import { equalSecret,bearer,deviceSecrets,allowedTools,cleanTools,secureUrl,parseFrame,validToolArguments } from '../src/security.mjs';
test('credentials are exact and must be present',()=>{assert.equal(equalSecret('abc','abc'),true);assert.equal(equalSecret('abc','abd'),false);assert.equal(equalSecret(null,'abc'),false);assert.equal(bearer('Bearer token'),'token');assert.equal(bearer('Basic token'),'');});
test('enrollment rejects invalid IDs, short and duplicate tokens',()=>{assert.throws(()=>deviceSecrets('{}'));assert.throws(()=>deviceSecrets('{"h3x":"short"}'));assert.throws(()=>deviceSecrets(JSON.stringify({a:'x'.repeat(32),b:'x'.repeat(32)})));assert.throws(()=>deviceSecrets(JSON.stringify({'bad__id':'x'.repeat(32)})));assert.equal(deviceSecrets(JSON.stringify({h3x:'x'.repeat(32)})).size,1);});
test('tools require explicit opt-in',()=>{assert.throws(()=>allowedTools(''));const allow=allowedTools('read_file,list_directory');assert.equal(allow('read_file'),true);assert.equal(allow('start_process'),false);assert.equal(allowedTools('*')('start_process'),true);});
test('catalog rejects invalid and duplicate names',()=>{const t={name:'read_file',inputSchema:{type:'object'}};assert.equal(cleanTools([t]).size,1);assert.throws(()=>cleanTools([t,t]));assert.throws(()=>cleanTools([{...t,name:'invalid/name'}]));});
test('transport requires encrypted public endpoints',()=>{assert.throws(()=>secureUrl('ws://localhost/device','wss:'));assert.throws(()=>secureUrl('wss://user:pass@example.com/device','wss:'));assert.equal(secureUrl('wss://example.com/device','wss:').pathname,'/device');});
test('reject malformed protocol frames',()=>{assert.throws(()=>parseFrame(Buffer.from('[]')));assert.throws(()=>parseFrame(Buffer.from('{')));assert.equal(parseFrame(Buffer.from('{"type":"hello"}')).type,'hello');});

test('tool argument complexity is bounded before forwarding',()=>{
  assert.equal(validToolArguments({path:'fixture',content:[[1,'a'],[2,'b']]}),true);
  assert.equal(validToolArguments([]),false);
  assert.equal(validToolArguments({value:Infinity}),false);
  assert.equal(validToolArguments({items:Array(20001).fill(0)}),false);
  let nested={};for(let i=0;i<34;i++)nested={next:nested};
  assert.equal(validToolArguments(nested),false);
});
