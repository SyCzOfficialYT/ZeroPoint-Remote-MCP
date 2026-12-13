import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function port() {
  const s=net.createServer();s.listen(0,'127.0.0.1');await once(s,'listening');
  const p=s.address().port;await new Promise(r=>s.close(r));return p;
}
test('gateway authenticates clients and devices, discovers and routes calls', {timeout:30000}, async t=>{
  const p=await port(), base='http://127.0.0.1:'+p;
  const clientToken='c'.repeat(64), deviceToken='d'.repeat(64);
  const child=spawn(process.execPath,['src/gateway.mjs'],{env:{...process.env,ZP_PUBLIC_URL:'https://mcp.example.com',ZP_BIND:'127.0.0.1',ZP_PORT:String(p),ZP_DEVICES:JSON.stringify({test:deviceToken}),ZP_CLIENT_TOKEN:clientToken,ZP_OAUTH_ISSUER:''},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
  t.after(()=>child.kill());
  let ready=false;
  for(let i=0;i<100;i++){try{ready=(await fetch(base+'/health')).ok;if(ready)break;}catch{}await sleep(100);}
  assert.ok(ready,logs);
  assert.equal((await fetch(base+'/mcp',{method:'POST'})).status,401);
  assert.equal((await fetch(base+'/api/status')).status,401);
  const dashboard=await fetch(base+'/');
  assert.equal(dashboard.status,200);
  assert.match(dashboard.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(await dashboard.text(),/Device control center/);
  const status=async()=>await (await fetch(base+'/api/status',{headers:{Authorization:'Bearer '+clientToken}})).json();
  assert.equal((await status()).devices[0].online,false);
  assert.equal((await fetch(base+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+deviceToken}})).status,401);
  const rejected=new WebSocket(base.replace('http:','ws:')+'/device',{headers:{Authorization:'Bearer '+clientToken,'X-ZeroPoint-Device':'test'}});
  const [err]=await once(rejected,'error');assert.match(err.message,/401/);
  const socket=new WebSocket(base.replace('http:','ws:')+'/device',{headers:{Authorization:'Bearer '+deviceToken,'X-ZeroPoint-Device':'test'}});
  t.after(()=>socket.terminate());await once(socket,'open');
  socket.on('message',raw=>{const f=JSON.parse(raw.toString());socket.send(JSON.stringify({type:'result',id:f.id,result:{content:[{type:'text',text:f.args.value}]}}));});
  socket.send(JSON.stringify({type:'hello',tools:[{name:'echo',description:'Mock device echo; no shell execution',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value']}}]}));
  const client=new Client({name:'integration-test',version:'1'});
  const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+clientToken}}});
  await client.connect(transport);t.after(()=>client.close());
  let tools;
  for(let i=0;i<20;i++){tools=(await client.listTools()).tools;if(tools.some(x=>x.name==='test__echo'))break;await sleep(100);}
  assert.ok(tools.some(x=>x.name==='test__echo'));
  const r=await client.callTool({name:'test__echo',arguments:{value:'verified'}});assert.equal(r.content[0].text,'verified');
  const snapshot=await status();assert.equal(snapshot.devices[0].online,true);assert.equal(snapshot.stats.calls,1);assert.equal(snapshot.monthlyQuota,null);
  const denied=await client.callTool({name:'test__not_allowed',arguments:{}});assert.equal(denied.isError,true);
  socket.close();await once(socket,'close');
  for(let i=0;i<20;i++){tools=(await client.listTools()).tools;if(!tools.some(x=>x.name==='test__echo'))break;await sleep(100);}
  assert.ok(!tools.some(x=>x.name==='test__echo'));
});
