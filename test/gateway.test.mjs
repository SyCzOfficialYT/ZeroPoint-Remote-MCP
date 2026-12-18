import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const clientToken='c'.repeat(64), deviceToken='d'.repeat(64), adminToken='a'.repeat(64), serviceToken='e'.repeat(64);
  const dir=mkdtempSync(join(tmpdir(),'zp-gateway-'));
  const child=spawn(process.execPath,['src/gateway.mjs'],{env:{...process.env,ZP_PUBLIC_URL:'https://mcp.example.com',ZP_BIND:'127.0.0.1',ZP_PORT:String(p),ZP_DEVICES:JSON.stringify({test:deviceToken}),ZP_CLIENT_TOKEN:clientToken,ZP_SERVICE_POLICY:JSON.stringify([{id:'eve-fixture',sha256:createHash('sha256').update(serviceToken).digest('hex'),tools:['test__echo']}]),ZP_OAUTH_ISSUER:'',ZP_ADMIN_TOKEN:adminToken,ZP_ENROLLMENT_FILE:join(dir,'registry.json')},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
  t.after(async()=>{if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}rmSync(dir,{recursive:true,force:true});});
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
  socket.send(JSON.stringify({type:'hello',tools:[{name:'echo',description:'Mock device echo; no shell execution',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value']}}]}));
  const client=new Client({name:'integration-test',version:'1'});
  const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+clientToken}}});
  await client.connect(transport);t.after(()=>client.close());
  let tools;
  for(let i=0;i<20;i++){tools=(await client.listTools()).tools;if(tools.some(x=>x.name==='test__echo'))break;await sleep(100);}
  assert.ok(tools.some(x=>x.name==='test__echo'));
  const ping=await client.callTool({name:'ping_device',arguments:{device_id:'test'}});assert.equal(JSON.parse(ping.content[0].text).online,true);
  assert.equal((await client.callTool({name:'ping_device',arguments:{device_id:'unknown'}})).isError,true);
  const r=await client.callTool({name:'test__echo',arguments:{value:'verified'}});assert.equal(r.content[0].text,'verified');
  const scoped=new Client({name:'service-test',version:'1'});
  await scoped.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+serviceToken}}}));t.after(()=>scoped.close());
  assert.deepEqual((await scoped.listTools()).tools.map(t=>t.name).sort(),['echo','test__echo']);
  assert.equal((await scoped.callTool({name:'test__echo',arguments:{value:'service'}})).content[0].text,'service');
  assert.equal((await scoped.callTool({name:'list_paired_devices',arguments:{}})).isError,true);
  assert.equal((await fetch(base+'/api/status',{headers:{Authorization:'Bearer '+serviceToken}})).status,403);
  const alias=await client.callTool({name:'echo',arguments:{device_id:'test',arguments:{value:'universal'}}});assert.equal(alias.content[0].text,'universal');
  const snapshot=await status();assert.equal(snapshot.devices[0].online,true);assert.equal(snapshot.stats.calls,3);assert.equal(snapshot.monthlyQuota,null);
  const denied=await client.callTool({name:'test__not_allowed',arguments:{}});assert.equal(denied.isError,true);
  socket.close();await once(socket,'close');
  for(let i=0;i<20;i++){tools=(await client.listTools()).tools;if(!tools.some(x=>x.name==='test__echo'))break;await sleep(100);}
  assert.ok(!tools.some(x=>x.name==='test__echo'));
  const manage=(action,body,token)=>fetch(base+'/api/enrollment/'+action,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await manage('issue',{id:'managed'},clientToken)).status,401);
  assert.equal((await fetch(base+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+adminToken}})).status,401);
  const issued=await (await manage('issue',{id:'managed'},adminToken)).json();assert.ok(issued.code);
  const redeemed=await (await manage('redeem',{id:'managed',code:issued.code},'')).json();assert.ok(redeemed.token);
  assert.equal((await manage('redeem',{id:'managed',code:issued.code},'')).status,403);
  const managed=new WebSocket(base.replace('http:','ws:')+'/device',{headers:{Authorization:'Bearer '+redeemed.token,'X-ZeroPoint-Device':'managed'}});
  t.after(()=>managed.terminate());await once(managed,'open');managed.send(JSON.stringify({type:'hello',tools:[{name:'echo',inputSchema:{type:'object'}}]}));
  for(let i=0;i<20;i++){if((await status()).devices.some(d=>d.id==='managed'&&d.online))break;await sleep(100);}
  assert.ok((await status()).devices.some(d=>d.id==='managed'&&d.online));
  const closed=once(managed,'close');assert.equal((await (await manage('revoke',{id:'managed'},adminToken)).json()).removed,true);await closed;
  assert.ok(!(await status()).devices.some(d=>d.id==='managed'));
  const retry=new WebSocket(base.replace('http:','ws:')+'/device',{headers:{Authorization:'Bearer '+redeemed.token,'X-ZeroPoint-Device':'managed'}});
  const [revoked]=await once(retry,'error');assert.match(revoked.message,/401/);
});

test('host indicator wraps mapped device calls without broadening caller permissions',{timeout:30000},async t=>{
 const p=await port(),base='http://127.0.0.1:'+p;
 const owner='a'.repeat(64),targetToken='b'.repeat(64),indicatorToken='c'.repeat(64),service='d'.repeat(64);
 const child=spawn(process.execPath,['src/gateway.mjs'],{env:{...process.env,ZP_PUBLIC_URL:'https://mcp.example.com',ZP_BIND:'127.0.0.1',ZP_PORT:String(p),ZP_DEVICES:JSON.stringify({target:targetToken,desktop:indicatorToken}),ZP_CLIENT_TOKEN:owner,ZP_SERVICE_POLICY:JSON.stringify([{id:'scoped',sha256:createHash('sha256').update(service).digest('hex'),tools:['target__echo','target__probe_status']}]),ZP_OAUTH_ISSUER:'',ZP_ADMIN_TOKEN:'',ZP_ENROLLMENT_FILE:'',ZP_VISUAL_HOSTS:JSON.stringify({target:'desktop'})},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 t.after(async()=>{if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}});
 for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok)break;}catch{}await sleep(100);}
 const events=[];let failIndicator=false;
 const connect=async(id,token,tools,respond)=>{
  const ws=new WebSocket(base.replace('http:','ws:')+'/device',{headers:{Authorization:'Bearer '+token,'X-ZeroPoint-Device':id}});
  t.after(()=>ws.terminate());await once(ws,'open');
  ws.on('message',raw=>{const f=JSON.parse(raw.toString());events.push(f.name);ws.send(JSON.stringify({type:'result',id:f.id,result:respond(f)}));});
  ws.send(JSON.stringify({type:'hello',tools}));return ws;
 };
 const schema={type:'object',properties:{},additionalProperties:false};
 const result=v=>({content:[{type:'text',text:JSON.stringify(v)}]});
 const indicator=await connect('desktop',indicatorToken,[{name:'visual_session_begin',inputSchema:{type:'object',properties:{duration_ms:{type:'integer'}},required:['duration_ms']}},{name:'visual_session_end',inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id']}}],f=>failIndicator?{isError:true,content:[{type:'text',text:'not visible'}]}:result(f.name.endsWith('begin')?{id:'1'.repeat(32),active:true}:{released:true}));
 await connect('target',targetToken,[{name:'probe_status',description:'status',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:schema},{name:'echo',description:'fixture',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:schema}],()=>result({ok:true}));
 const client=new Client({name:'scoped-visual-test',version:'1'});
 await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+service}}}));t.after(()=>client.close());
 for(let i=0;i<30;i++){if((await client.listTools()).tools.some(x=>x.name==='target__echo'))break;await sleep(100);}
 assert.deepEqual((await client.listTools()).tools.map(x=>x.name).sort(),['echo','probe_status','target__echo','target__probe_status']);
 assert.equal((await client.callTool({name:'desktop__visual_session_begin',arguments:{duration_ms:150000}})).isError,true);
 assert.deepEqual(events,[]);
 assert.equal((await client.callTool({name:'target__probe_status',arguments:{}})).isError,undefined);
 assert.deepEqual(events,['probe_status']);events.length=0;
 const r=await client.callTool({name:'target__echo',arguments:{}});
 assert.equal(r.isError,undefined,logs);assert.deepEqual(events,['visual_session_begin','echo','visual_session_end']);
 failIndicator=true;events.length=0;
 assert.equal((await client.callTool({name:'target__echo',arguments:{}})).isError,true);
 assert.deepEqual(events,['visual_session_begin']);
});
