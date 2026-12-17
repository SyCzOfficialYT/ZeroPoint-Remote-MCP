import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function listen(s){s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;}
async function until(fn,label,ms=20000){const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return;}catch{}await sleep(100);}throw Error('Timed out: '+label);}
function run(file,env){
  const child=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
  return {child,logs:()=>logs};
}
async function stop(child){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=once(child,'exit');child.kill();await Promise.race([exited,sleep(5000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}
}
test('real agent over trusted WSS and HTTPS, local file read, allowlist and reconnect', {skip:process.platform!=='linux',timeout:90000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zp-wss-'));
  const children=[],sockets=new Set();let proxy,client,oldCAs;
  t.after(async()=>{if(client)await client.close();if(oldCAs)tls.setDefaultCACertificates(oldCAs);for(const child of children.reverse())await stop(child);for(const socket of sockets)socket.destroy();if(proxy)await new Promise(r=>proxy.close(r));rmSync(dir,{recursive:true,force:true});});
  const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  const reserved=net.createServer();const port=await listen(reserved);await new Promise(r=>reserved.close(r));
  const owner='a'.repeat(64),device='b'.repeat(64);
  proxy=tls.createServer({key:readFileSync(key),cert:readFileSync(cert)},socket=>{
    const upstream=net.connect(port,'127.0.0.1');sockets.add(socket);
    socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy());
    socket.on('close',()=>{sockets.delete(socket);upstream.destroy();});upstream.on('close',()=>socket.destroy());
    socket.pipe(upstream);upstream.pipe(socket);
  });
  const tlsPort=await listen(proxy);
  const gateway=run('src/gateway.mjs',{ZP_PUBLIC_URL:'https://127.0.0.1:'+tlsPort,ZP_BIND:'127.0.0.1',ZP_PORT:String(port),ZP_DEVICES:JSON.stringify({ci:device}),ZP_CLIENT_TOKEN:owner,ZP_ADMIN_TOKEN:'',ZP_ENROLLMENT_FILE:'',ZP_OAUTH_ISSUER:''});
  children.push(gateway.child);
  const localBase='http://127.0.0.1:'+port;
  await until(async()=> (await fetch(localBase+'/health')).ok,'gateway startup');
  const base='https://127.0.0.1:'+tlsPort;
  // Never disable TLS verification. The self-signed fixture must fail until explicitly trusted.
  assert.equal(typeof tls.setDefaultCACertificates,'function','TLS client test requires Node 24 (CI)');
  await assert.rejects(fetch(base+'/health'),e=>['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN'].includes(e.cause?.code));
  oldCAs=tls.getCACertificates('default');
  tls.setDefaultCACertificates([...oldCAs,readFileSync(cert,'utf8')]);
  assert.ok((await fetch(base+'/health')).ok);
  const status=async()=>await (await fetch(base+'/api/status',{headers:{Authorization:'Bearer '+owner}})).json();
  const workspace=join(dir,'workspace');mkdirSync(workspace);
  const agent=run('src/agent.mjs',{ZP_DEVICE_ID:'ci',ZP_DEVICE_TOKEN:device,ZP_GATEWAY:'wss://127.0.0.1:'+tlsPort+'/device',ZP_ALLOWED_TOOLS:'read_file,list_directory',ZP_PORTABLE_WORKSPACE:workspace,ZP_PORTABLE_MODE:'readonly',ZP_PORTABLE_DIAGNOSTICS:'disabled',NODE_EXTRA_CA_CERTS:cert});
  children.push(agent.child);
  try{
    await until(async()=> (await status()).devices[0].online,'agent connection',30000);
    client=new Client({name:'wss-ci',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+owner}}}));
    const names=(await client.listTools()).tools.map(x=>x.name);
    assert.ok(names.includes('ci__read_file'));assert.ok(!names.includes('ci__start_process'));assert.ok(!names.includes('ci__write_file'));
    const fixture=join(workspace,'fixture.txt');writeFileSync(fixture,'ZeroPoint WSS fixture');
    const read=async()=>{const r=await client.callTool({name:'ci__read_file',arguments:{path:'fixture.txt'}});assert.notEqual(r.isError,true);assert.match(JSON.stringify(r.content),/ZeroPoint WSS fixture/);};
    await read();
    const outside=await client.callTool({name:'ci__read_file',arguments:{path:'../cert.pem'}});
    assert.equal(outside.isError,true);
    const denied=await client.callTool({name:'ci__write_file',arguments:{path:'fixture.txt',content:'not allowed'}});assert.equal(denied.isError,true);
    assert.equal(readFileSync(fixture,'utf8'),'ZeroPoint WSS fixture');
    for(const socket of sockets)socket.destroy();
    await until(()=>agent.logs().includes('Device disconnected; reconnecting'),'agent notices disconnect');
    await until(async()=> (await status()).devices[0].online && (agent.logs().match(/ZeroPoint device agent connected/g)||[]).length>=2,'agent reconnect');
    await read();
    assert.equal(agent.child.exitCode,null);
  }catch(e){throw Error(e.message+'\nGateway: '+gateway.logs()+'\nAgent: '+agent.logs(),{cause:e});}
});
