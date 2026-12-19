import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import { decodeJwt } from 'jose';
import { realmConfig } from './identity-config.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Test-only, disposable identity installation. Never point this script at a real realm.
if(process.env.GITHUB_ACTIONS!=='true'||process.platform!=='linux')throw Error('This fixture is only for disposable Linux GitHub Actions runners');
const dir=mkdtempSync(join(tmpdir(),'zp-auth-ci-'));
const envFile='.env.auth.ci',realmDir='identity/local';
if(existsSync(envFile)||existsSync(realmDir))throw Error('Refusing to overwrite an existing identity configuration');
const origin='https://127.0.0.1:18443',resource='https://mcp.example.invalid/mcp',callback='https://client.example.invalid/callback';
const issuer=origin+'/realms/zeropoint',clientId='zp-ci-client';
const rand=()=>randomBytes(32).toString('hex');
function availableTestImage(){
  // Source tags are not proof that a corresponding container has been published.
  // Use a pinned release containing Keycloak #50999's refresh-rotation fix; never silently fall back to an affected release.
  for(const tag of ['26.8.3']){
    const image='quay.io/keycloak/keycloak:'+tag;
    try{execFileSync('docker',['manifest','inspect',image],{stdio:'ignore',timeout:30000});console.log('CI identity image: '+image);return image;}catch{}
  }
  throw Error('No approved Keycloak test image is available in the registry');
}
const owner=randomUUID(),member=randomUUID(),password=rand(),clientSecret=rand();
const dockerArgs=['compose','--env-file',envFile,'-f','compose.auth.yaml','-p','zp-auth-ci'];
const compose=(...args)=>execFileSync('docker',[...dockerArgs,...args],{stdio:'inherit'});
let proxy,gateway,client,oldCAs,created=false;
const socks=new Set();
async function until(fn,label,ms=120000){
  const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return;}catch{}await sleep(1000);}throw Error('Timed out: '+label);
}
const cookies=new Map();
async function request(url,params={}){
  const dest=new URL(url,origin);
  assert.equal(dest.origin,origin,'Never send test login credentials outside the local identity origin');
  const headers=new Headers(params.headers||{});
  if(cookies.size)headers.set('Cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const r=await fetch(dest,{...params,headers,redirect:'manual',signal:AbortSignal.timeout(15000)});
  for(const entry of r.headers.getSetCookie()){
    const pair=entry.split(';',1)[0],i=pair.indexOf('=');
    if(i>0){const k=pair.slice(0,i),v=pair.slice(i+1);if(v)cookies.set(k,v);else cookies.delete(k);}
  }
  return r;
}
const unescapeHtml=s=>s.replace(/&amp;|&#38;|&#x26;/gi,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'");
function attr(tag,name){return unescapeHtml(tag.match(new RegExp('(?:^|\\s)'+name+'="([^"]*)"','i'))?.[1]||'');}
function form(html,kind){
  const forms=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)];
  for(const m of forms){
    const tag=m[0].match(/^<form\b[^>]*>/i)[0];
    const isLogin=attr(tag,'id')==='kc-form-login';
    const isConsent=/name="accept"/i.test(m[0])&&/name="code"/i.test(m[0]);
    if((kind==='login'&&!isLogin)||(kind==='consent'&&!isConsent))continue;
    const values=new URLSearchParams();
    for(const input of m[0].matchAll(/<input\b[^>]*>/gi)){
      const n=attr(input[0],'name');if(n&&attr(input[0],'type')==='hidden')values.set(n,attr(input[0],'value'));
    }
    const action=attr(tag,'action');assert.ok(action,'Missing form action');return {action,values};
  }
  return null;
}
async function follow(r){
  for(let n=0;n<12&&r.status>=300&&r.status<400;n++){
    const location=r.headers.get('location');assert.ok(location,'Redirect missing location');
    const dest=new URL(location,r.url);
    if(dest.origin===new URL(callback).origin){assert.equal(dest.pathname,new URL(callback).pathname);return {callback:dest};}
    r=await request(dest);
  }
  return {response:r};
}
async function submit(f){return follow(await request(f.action,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:f.values}));}
async function stopChild(c){if(!c||c.exitCode!==null||c.signalCode!==null)return;const done=once(c,'exit');c.kill();await Promise.race([done,sleep(5000)]);if(c.exitCode===null&&c.signalCode===null){c.kill('SIGKILL');await done;}}
try{
  const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  oldCAs=tls.getCACertificates('default');tls.setDefaultCACertificates([...oldCAs,readFileSync(cert,'utf8')]);
  const realm=realmConfig(resource,clientId,callback,false);
  realm.clients[0].secret=clientSecret;
  realm.users=[{id:owner,username:'ci-owner',enabled:true,email:'ci-owner@example.invalid',emailVerified:true,firstName:'CI',lastName:'Owner',credentials:[{type:'password',value:password,temporary:false}]}];
  realm.users.push({...realm.users[0],id:member,username:"ci-member",email:"ci-member@example.invalid"});
  mkdirSync(realmDir,{recursive:true});created=true;
  writeFileSync(realmDir+'/zeropoint-realm.json',JSON.stringify(realm),{flag:'wx',mode:0o644});
  writeFileSync(envFile,['ZP_ID_TEST_PORT=18890','ZP_POSTGRES_IMAGE=postgres:17','ZP_KEYCLOAK_IMAGE='+availableTestImage(),'ZP_ID_ORIGIN='+origin,'ZP_ID_DB_PASSWORD='+rand(),'ZP_ID_ADMIN_USERNAME=ci-bootstrap','ZP_ID_ADMIN_PASSWORD='+rand()].join('\n')+'\n',{flag:'wx',mode:0o600});
  proxy=https.createServer({key:readFileSync(key),cert:readFileSync(cert)},(req,res)=>{
    const headers={...req.headers,host:'127.0.0.1:18443','x-forwarded-host':'127.0.0.1:18443','x-forwarded-port':'18443','x-forwarded-proto':'https','x-forwarded-for':'127.0.0.1'};
    delete headers.forwarded;
    const upstream=http.request({hostname:'127.0.0.1',port:18890,path:req.url,method:req.method,headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);
  });
  proxy.on('connection',s=>{socks.add(s);s.on('close',()=>socks.delete(s));});
  proxy.listen(18443,'127.0.0.1');await once(proxy,'listening');
  compose('up','-d');
  let discovery;
  await until(async()=>{const r=await request(issuer+'/.well-known/openid-configuration');if(!r.ok)return false;discovery=await r.json();return true;},'Keycloak realm discovery',180000);
  assert.equal(discovery.issuer,issuer);assert.ok(discovery.code_challenge_methods_supported.includes('S256'));
  async function loginAs(username,subject){
  cookies.clear();
  const verifier=randomBytes(48).toString('base64url'),state=rand();
  const auth=new URL(discovery.authorization_endpoint);
  auth.search=new URLSearchParams({client_id:clientId,redirect_uri:callback,response_type:'code',scope:'openid zeropoint:access',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
  const initial=await follow(await request(auth));
  assert.ok(initial.response&&initial.response.ok,'Login page missing');
  const login=form(await initial.response.text(),'login');assert.ok(login,'Expected Keycloak login form');
  login.values.set('username',username);login.values.set('password',password);login.values.set('login','Log in');
  let result=await submit(login);
  assert.ok(result.response&&result.response.ok,'Expected consent page after login');
  const consent=form(await result.response.text(),'consent');assert.ok(consent,'Expected explicit consent form');
  consent.values.set('accept','Yes');result=await submit(consent);
  assert.ok(result.callback,'Expected exact client callback');assert.equal(result.callback.searchParams.get('state'),state);
  const code=result.callback.searchParams.get('code');assert.ok(code,'Authorization code missing');
  const exchange=()=>request(discovery.token_endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Authorization:'Basic '+Buffer.from(clientId+':'+clientSecret).toString('base64')},body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:callback,code_verifier:verifier})});
  const tokenResponse=await exchange();assert.equal(tokenResponse.status,200,'PKCE exchange failed');
  const token=await tokenResponse.json();assert.ok(token.access_token);const claims=decodeJwt(token.access_token);
  assert.equal(claims.sub,subject);assert.equal(claims.iss,issuer);assert.ok([claims.aud].flat().includes(resource));
  return {token,exchange};
  }
  const {token,exchange}=await loginAs("ci-owner",owner);
  const {token:memberToken}=await loginAs("ci-member",member);
  assert.equal(token.expires_in,900,'Configured access token lifetime');
  assert.ok(token.refresh_token,'Refresh token missing');
  const refresh=(refreshToken)=>request(discovery.token_endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Authorization:'Basic '+Buffer.from(clientId+':'+clientSecret).toString('base64')},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken})});
  const firstRefresh=await refresh(token.refresh_token);
  assert.equal(firstRefresh.status,200,'Refresh must work without interactive login: '+(firstRefresh.ok?'ok':(await firstRefresh.clone().json()).error));
  const refreshed=await firstRefresh.json();
  assert.ok(refreshed.access_token&&refreshed.refresh_token);
  assert.notEqual(refreshed.refresh_token,token.refresh_token,'Refresh token must rotate');
  const secondRefresh=await refresh(refreshed.refresh_token);
  assert.equal(secondRefresh.status,200,'The rotated refresh token must remain usable: '+(secondRefresh.ok?'ok':(await secondRefresh.clone().json()).error));
  const latest=await secondRefresh.json();
  assert.ok(latest.access_token&&latest.refresh_token);
  gateway=spawn(process.execPath,['src/gateway.mjs'],{env:{...process.env,NODE_EXTRA_CA_CERTS:cert,ZP_PUBLIC_URL:'https://mcp.example.invalid',ZP_BIND:'127.0.0.1',ZP_PORT:'18787',ZP_DEVICES:JSON.stringify({ci:rand(),memberdev:rand()}),ZP_TENANT_POLICY:JSON.stringify([{id:"member",devices:["memberdev"],members:[{subject:member,role:"operator"}]}]),ZP_CLIENT_TOKEN:'',ZP_ADMIN_TOKEN:'',ZP_ENROLLMENT_FILE:'',ZP_METRICS_FILE:'',ZP_OAUTH_ISSUER:issuer,ZP_OAUTH_JWKS:discovery.jwks_uri,ZP_OAUTH_AUDIENCE:resource,ZP_OAUTH_OWNER_SUB:owner,ZP_OAUTH_CLIENT_ID:clientId,ZP_OAUTH_TOKEN_TYPE:'Bearer'},stdio:['ignore','pipe','pipe']});
  gateway.stdout.resume();gateway.stderr.resume();
  const base='http://127.0.0.1:18787';
  await until(async()=> (await fetch(base+'/health')).ok,'gateway startup',15000);
  assert.equal((await fetch(base+'/api/status')).status,401);
  assert.equal((await fetch(base+'/api/status',{headers:{Authorization:'Bearer invalid'}})).status,401);
  const good=await fetch(base+'/api/status',{headers:{Authorization:'Bearer '+latest.access_token}});
  assert.equal(good.status,200,'Gateway must accept a real Keycloak token');
  assert.deepEqual((await good.json()).devices.map(d=>d.id),["ci"]);
  const memberStatus=await fetch(base+"/api/status",{headers:{Authorization:"Bearer "+memberToken.access_token}});
  assert.equal(memberStatus.status,200);
  assert.deepEqual((await memberStatus.json()).devices.map(d=>d.id),["memberdev"]);
  client=new Client({name:'keycloak-ci',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+latest.access_token}}}));
  assert.ok((await client.listTools()).tools.some(t=>t.name==='list_paired_devices'));
  const memberClient=new Client({name:'keycloak-member-ci',version:'1'});
  try{
    await memberClient.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+memberToken.access_token}}}));
    for(const [c,own,other] of [[client,'ci','memberdev'],[memberClient,'memberdev','ci']]){
      const listed=await c.callTool({name:'list_paired_devices',arguments:{}});
      assert.deepEqual(JSON.parse(listed.content[0].text).map(d=>d.id),[own]);
      assert.equal((await c.callTool({name:'ping_device',arguments:{device_id:other}})).isError,true);
      assert.notEqual((await c.callTool({name:'ping_device',arguments:{device_id:own}})).isError,true);
    }
  }finally{await memberClient.close();}
  assert.equal((await refresh(token.refresh_token)).status,400,'Old refresh token replay must fail');
  assert.equal((await exchange()).status,400,'Authorization code replay must fail');
  console.log('Real Keycloak authorization, consent, S256 PKCE, token rotation, refresh, replay rejection and MCP gateway authentication passed.');
}finally{
  if(client)await client.close();await stopChild(gateway);
  for(const s of socks)s.destroy();if(proxy)await new Promise(r=>proxy.close(r));
  if(oldCAs)tls.setDefaultCACertificates(oldCAs);
  if(created){try{compose('down','-v','--remove-orphans');}finally{rmSync(realmDir,{recursive:true,force:true});rmSync(envFile,{force:true});}}
  rmSync(dir,{recursive:true,force:true});
}
