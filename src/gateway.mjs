import http from 'node:http';
import { Metrics } from './metrics.mjs';
import { Enrollment } from './enrollment.mjs';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { createRemoteJWKSet } from 'jose';
import { verifyAccessToken } from './oauth.mjs';
import { createAccessPolicy } from './access-policy.mjs';
import { createIdentityProvisioner } from './identity-provisioner.mjs';
import { TenantStore } from './tenant-store.mjs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { MAX_FRAME, DEVICE_ID, secret, equalSecret, bearer, secureUrl, deviceSecrets, parseFrame, cleanTools, validToolArguments } from './security.mjs';

const env = process.env;
const publicUrl = secureUrl(env.ZP_PUBLIC_URL, 'https:').origin;
const resource = publicUrl + '/mcp';
const devices = deviceSecrets(env.ZP_DEVICES, !!env.ZP_ENROLLMENT_FILE);
const adminToken = env.ZP_ADMIN_TOKEN ? secret(env.ZP_ADMIN_TOKEN,'Admin token') : null;
if (!!adminToken !== !!env.ZP_ENROLLMENT_FILE) throw Error('Configure both ZP_ADMIN_TOKEN and ZP_ENROLLMENT_FILE');
if(adminToken && [...devices.values()].includes(adminToken))throw Error('Admin and device tokens must differ');
const enrollment=adminToken ? new Enrollment(env.ZP_ENROLLMENT_FILE,devices) : null;
const registered=id=>devices.has(id)||!!enrollment?.devices.has(id);
const deviceAuth=(id,token)=>devices.has(id)?equalSecret(token,devices.get(id)):!!enrollment?.accepts(id,token);
const staticToken = env.ZP_CLIENT_TOKEN ? secret(env.ZP_CLIENT_TOKEN, 'Client token') : null;
if (staticToken && ([...devices.values()].includes(staticToken)||equalSecret(staticToken,adminToken))) throw new Error('Client and device tokens must differ');
const issuer = env.ZP_OAUTH_ISSUER;
const audience = env.ZP_OAUTH_AUDIENCE || resource;
const jwks = issuer ? createRemoteJWKSet(secureUrl(env.ZP_OAUTH_JWKS, 'https:')) : null;
const ownerSubject = env.ZP_OAUTH_OWNER_SUB;
if (issuer) {
  secureUrl(issuer, 'https:');
  if (!ownerSubject) throw new Error('ZP_OAUTH_OWNER_SUB must identify the authorized owner');
}
if (!staticToken && !issuer) throw new Error('Configure client authentication');
const identityProvisioner=env.ZP_IDENTITY_CLIENT_SECRET?createIdentityProvisioner({origin:env.ZP_IDENTITY_ORIGIN,realm:env.ZP_IDENTITY_REALM,clientId:env.ZP_IDENTITY_CLIENT_ID,clientSecret:env.ZP_IDENTITY_CLIENT_SECRET}):null;
const tenantStore=env.ZP_TENANT_FILE ? new TenantStore(env.ZP_TENANT_FILE,{ownerSubject,viewers:env.ZP_VIEWER_POLICY,services:env.ZP_SERVICE_POLICY,initial:env.ZP_TENANT_POLICY||'[]'}) : null;
const staticAccess=createAccessPolicy(env.ZP_VIEWER_POLICY,ownerSubject,env.ZP_TENANT_POLICY,env.ZP_SERVICE_POLICY);
const access=new Proxy({}, {get(_target,key){return (tenantStore?.policy||staticAccess)[key];}});
if([staticToken,adminToken,...devices.values()].some(t=>access.authenticateService(t)))throw Error("Service credentials must be distinct");
const scope = 'zeropoint:access';
// Explicit host grouping, controlled only by the gateway operator. Never inferred from device names.
export function parseVisualHosts(value){
  const raw=JSON.parse(value??'{}');
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length>32)throw Error('Invalid visual host mapping');
  const map=new Map(Object.entries(raw));
  for(const [id,indicator] of map){
    if(!DEVICE_ID.test(id)||typeof indicator!=='string'||!DEVICE_ID.test(indicator)||id===indicator||map.has(indicator))throw Error('Invalid visual host mapping');
  }
  return map;
}
const visualHosts=parseVisualHosts(env.ZP_VISUAL_HOSTS);
const live = new Map();
const lastSeen = new Map();
const startedAt = Date.now();
const statusOf=id=>{const d=live.get(id);return {id,online:!!d&&d.ws.readyState===WebSocket.OPEN,tools:d?.tools.size||0,lastSeen:lastSeen.get(id)||null};};
const metrics = new Metrics(env.ZP_METRICS_FILE || null,()=>log('metrics_persistence_failed'));
const stats = metrics.data;
const deviceMetrics=new Map();
const deviceMetricsDir=env.ZP_METRICS_FILE?env.ZP_METRICS_FILE+'.devices':null;
if(deviceMetricsDir)mkdirSync(deviceMetricsDir,{recursive:true,mode:0o700});
function resetDeviceMetrics(id){
  if(!DEVICE_ID.test(id))throw Error('Invalid device ID');
  if(deviceMetricsDir)rmSync(join(deviceMetricsDir,id+'.json'),{force:true});
  deviceMetrics.delete(id);
}
function metricFor(id){
  if(!deviceMetrics.has(id))deviceMetrics.set(id,new Metrics(deviceMetricsDir?join(deviceMetricsDir,id+'.json'):null,()=>log('device_metrics_persistence_failed',{device:id})));
  return deviceMetrics.get(id);
}
function visibleStats(actor){
  const total={calls:0,results:0,errors:0};
  for(const {id} of deviceStatus())if(access.canSeeDevice(actor,id)){
    const m=metricFor(id);for(const k of Object.keys(total))total[k]+=m.data[k];
  }
  return total;
}
const dashboard = readFileSync(new URL('../web/index.html',import.meta.url));
function deviceStatus(){return [...devices.keys(),...(enrollment?.devices.keys()||[])].map(id=>({id,managed:!!enrollment?.devices.has(id),online:live.has(id),tools:live.get(id)?.tools.size||0,pending:live.get(id)?.pending.size||0,lastSeen:lastSeen.get(id)||null}));}
const log = (event, fields = {}) => console.log(JSON.stringify({time:new Date().toISOString(),event,...fields}));
const reply = (res, code, body) => { res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };
const errorResult = text => ({isError:true,content:[{type:'text',text}]});
async function authorize(req, dashboardOnly=false) {
  const token = bearer(req.headers.authorization);
  if (!dashboardOnly && staticToken && equalSecret(token, staticToken)) return 'local-owner';
  const service=dashboardOnly?null:access.authenticateService(token);if(service)return service;
  if (!jwks || !token) return null;
  return verifyAccessToken(token,jwks,{issuer,audience,subjects:access.subjects,clientId:dashboardOnly?'zeropoint-dashboard':env.ZP_OAUTH_CLIENT_ID,tokenType:env.ZP_OAUTH_TOKEN_TYPE});
}
function disconnect(id, device) {
  if (live.get(id) === device) {live.delete(id);lastSeen.set(id,new Date().toISOString());}
  for (const [key, p] of device.pending) { clearTimeout(p.timer); p.resolve(errorResult('Device disconnected; outcome may be unknown. Do not retry mutations blindly.')); device.pending.delete(key); }
}
function relayCall(id, name, args, actor, internal=false) {
  if(!validToolArguments(args))return errorResult('Tool arguments exceed safe structure limits');
  const d = live.get(id);
  if (!d || d.ws.readyState !== WebSocket.OPEN || !d.tools.has(name)) return errorResult('Device/tool unavailable; refresh tool list');
  if (d.pending.size >= 16) return errorResult('Device busy; concurrency safeguard reached');
  return new Promise(resolve => {
    const key = randomUUID();
    const timer = setTimeout(() => {
      d.pending.delete(key); resolve(errorResult('Request timed out; execution may still be running. Inspect before retrying.'));
    }, 90000);
    d.pending.set(key, {resolve,timer,internal});
    if(!internal){metrics.update('call');metricFor(id).update('call');}
    log(internal?'visual_indicator_call':'tool_call',{actor,device:id,tool:name,request:key});
    try {
      const frame = JSON.stringify({type:'call',id:key,name,args});
      if (Buffer.byteLength(frame) > MAX_FRAME) throw new Error('Too large');
      d.ws.send(frame, err => {
        if (err && d.pending.delete(key)) { clearTimeout(timer); resolve(errorResult('Transport failed; outcome may be unknown')); }
      });
    } catch { d.pending.delete(key); clearTimeout(timer); resolve(errorResult('Unable to send request')); }
  });
}
// Internal relay calls are restricted to these two fixed operations on a configured indicator.
async function indicatorCall(indicator,operation,args){
  if(![...visualHosts.values()].includes(indicator)||!['visual_session_begin','visual_session_end'].includes(operation))throw Error('Invalid internal indicator operation');
  return relayCall(indicator,operation,args,'gateway-visual-indicator',true);
}
// Only passive metadata calls of the built-in satellite agents skip the lease.
const passiveHostCalls=new Set(['probe_status','runtime_info','workspace_info','process_profiles','list_sessions']);
async function invoke(id,name,args,actor){
  if(!validToolArguments(args))return errorResult('Tool arguments exceed safe structure limits');
  const d=live.get(id);
  if(!access.canCall(actor,id+'__'+name,d?.tools.get(name)))return errorResult('Tool not authorized');
  if(!d||d.ws.readyState!==WebSocket.OPEN||!d.tools.has(name))return errorResult('Device/tool unavailable; refresh tool list');
  const indicator=visualHosts.get(id);
  if(!indicator||passiveHostCalls.has(name))return relayCall(id,name,args,actor);
  const started=await indicatorCall(indicator,'visual_session_begin',{duration_ms:150000});
  let lease;
  try{
    if(started.isError||started.content?.length!==1||started.content[0].type!=='text')throw Error('Indicator unavailable');
    lease=JSON.parse(started.content[0].text);
    if(!/^[a-f0-9]{32}$/.test(lease.id)||lease.active!==true)throw Error('Indicator did not confirm');
  }catch{return errorResult('Host access indicator unavailable; target operation not executed');}
  const release=()=>indicatorCall(indicator,'visual_session_end',{id:lease.id}).catch(()=>{});
  // A process agent's fixed diagnostic profiles have a 30-second execution bound.
  // Keep the lease conservatively until that bound has elapsed; no privileged status polling.
  let deferred=false;
  try{
    const result=await relayCall(id,name,args,actor);
    if(result?.isError&&result.content?.some(c=>/timed out|disconnected|Transport failed|outcome may be unknown/i.test(c.text??''))){
      deferred=true; // uncertain outcome: lease expires instead of prematurely hiding the indicator
    }else if(name==='start_process'&&!result?.isError){
      deferred=true;const timer=setTimeout(()=>{void release();},35000);timer.unref();
    }
    return result;
  }finally{if(!deferred)await release();}
}
async function smallJson(req){let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;if(bytes>4096)throw Error('Request too large');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());}
function makeMcp(actor) {
  const server = new Server({name:'zeropoint-remote-mcp',version:'0.9.0-rc.1'}, {capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema, async () => ({tools:[
    {name:'list_paired_devices',description:'List explicitly enrolled devices and online state',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false}},
    {name:'ping_device',description:'Check the current relay connection for an enrolled device; does not execute a command.',inputSchema:{type:'object',properties:{device_id:{type:'string'}},required:['device_id'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false}},
    ...[...live].flatMap(([id,d]) => [...d.tools.values()].map(t => ({...t,name:id+'__'+t.name,description:'['+id+'] '+t.description})))
  ].filter(t=>access.canCall(actor,t.name,t))}));
  server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    if (params.name === 'list_paired_devices' && !access.canListDevices(actor)) return errorResult('Tool not authorized');
    if (params.name === 'list_paired_devices') return {content:[{type:'text',text:JSON.stringify(deviceStatus().filter(d=>access.canSeeDevice(actor,d.id)))}]};
    if(params.name==='ping_device'){
      if(!access.canListDevices(actor))return errorResult('Tool not authorized');
      const id=params.arguments?.device_id;
      if(typeof id!=='string'||!access.canSeeDevice(actor,id)||!registered(id))return errorResult('Unknown enrolled device');
      return {content:[{type:'text',text:JSON.stringify(statusOf(id))}]};
    }
    const split = params.name.indexOf('__');
    if (split < 1) return errorResult('Unknown tool');
    return await invoke(params.name.slice(0,split),params.name.slice(split+2),params.arguments||{},actor);
  });
  return server;
}
const server = http.createServer(async (req,res) => {
  try {
    const path = new URL(req.url,'http://localhost').pathname;
    if (req.method === 'GET' && path === '/health') return reply(res,200,{status:'ok'});
    if (req.method === 'GET' && issuer && (path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-protected-resource'))
      return reply(res,200,{resource,authorization_servers:[issuer],scopes_supported:[scope],bearer_methods_supported:['header']});
    if(req.method==='GET' && path==='/api/dashboard/config'){
      return reply(res,200,{issuer:issuer||null,clientId:'zeropoint-dashboard',redirectUri:publicUrl+'/',scope:'openid zeropoint:access'});
    }
    if(req.method==='GET' && path==='/'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' "+(issuer?new URL(issuer).origin:"")+"; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});return res.end(dashboard);
    }
    if(path==='/api/identity/activate'){
      if(!identityProvisioner||!tenantStore)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(!adminToken||!equalSecret(bearer(req.headers.authorization),adminToken))return reply(res,401,{error:'unauthorized'});
      if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
      let body;try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(typeof body?.subject!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(body.subject)||typeof body.password!=='string'||body.password.length<16||body.password.length>128)return reply(res,400,{error:'invalid_activation'});
      const tenant=tenantStore.list().find(t=>t.id===body.tenant&&t.members.some(m=>m.subject===body.subject));
      if(!tenant)return reply(res,409,{error:'tenant_assignment_required'});
      try{const user=await identityProvisioner.activate(body.subject,body.password);log('tenant_identity_activated');return reply(res,200,{user});}
      catch{return reply(res,502,{error:'activation_failed_or_uncertain'});}
    }
    if(path==='/api/identity/users'){
      if(!identityProvisioner||!tenantStore)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(!adminToken||!equalSecret(bearer(req.headers.authorization),adminToken))return reply(res,401,{error:'unauthorized'});
      if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
      let body;try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(typeof body?.username!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,63}$/.test(body.username))return reply(res,400,{error:'invalid_username'});
      const automatic=body.tenant!==undefined||body.device!==undefined;
      const available=()=>!registered(body.device)&&!tenantStore.list().some(t=>t.id===body.tenant||t.devices.includes(body.device));
      if(automatic&&(!/^[a-z][a-z0-9-]{0,47}$/.test(body.tenant||'')||!DEVICE_ID.test(body.device||'')||!available()))return reply(res,409,{error:'invalid_or_unavailable_assignment'});
      try{
        const user=await identityProvisioner.create(body.username);
        log('identity_created_disabled');
        if(!automatic)return reply(res,201,{user});
        if(!available())return reply(res,409,{error:'assignment_changed',user});
        try{
          const tenant={id:body.tenant,devices:[body.device],members:[{subject:user.subject,role:'operator'}]};
          tenantStore.replace([...tenantStore.list(),tenant]);
          if(enrollment)for(const [key,p] of enrollment.pending)if(p.id===body.device)enrollment.pending.delete(key);
          return reply(res,201,{user,tenant});
        }catch{return reply(res,409,{error:'assignment_failed',user});}
      }
      catch{return reply(res,502,{error:'identity_creation_failed_or_uncertain'});}
    }
    if(path==='/api/tenants'){
      if(!tenantStore)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(!adminToken||!equalSecret(bearer(req.headers.authorization),adminToken))return reply(res,401,{error:'unauthorized'});
      if(req.method==='GET')return reply(res,200,{tenants:tenantStore.list()});
      if(req.method!=='PUT')return reply(res,405,{error:'method_not_allowed'});
      let body;
      try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(!body||!Array.isArray(body.tenants))return reply(res,400,{error:'invalid_tenants'});
      // Do not assign existing owner devices or transfer enrolled devices between tenants.
      const previous=new Map(tenantStore.list().flatMap(t=>t.devices.map(id=>[id,t.id])));
      for(const t of body.tenants){
        if(!t||!Array.isArray(t.devices))return reply(res,400,{error:'invalid_tenants'});
        for(const id of t.devices){
          if(registered(id)&&previous.get(id)!==t.id)return reply(res,409,{error:'registered_device_assignment'});
        }
      }
      // Registered tenant devices must be revoked before removing their assignment.
      for(const [id,tenant] of previous){
        if(registered(id)&&!body.tenants.some(t=>t.id===tenant&&t.devices.includes(id)))return reply(res,409,{error:'revoke_device_first'});
      }
      try{
        const tenants=tenantStore.replace(body.tenants);
        const next=new Map(tenants.flatMap(t=>t.devices.map(id=>[id,t.id])));
        // Invalidate pending enrollment codes when device ownership changes.
        if(enrollment)for(const [key,p] of enrollment.pending){
          if(previous.get(p.id)!==next.get(p.id))enrollment.pending.delete(key);
        }
        log('tenant_policy_updated');return reply(res,200,{tenants});
      }
      catch{return reply(res,400,{error:'tenant_policy_rejected'});}
    }
    if(path.startsWith('/api/enrollment/')){
      if(!enrollment)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
      const isRedeem=path==='/api/enrollment/redeem';
      const enrollmentAdmin=!!adminToken&&equalSecret(bearer(req.headers.authorization),adminToken);
      const enrollmentActor=!isRedeem&&!enrollmentAdmin?await authorize(req,true):null;
      if(!isRedeem&&!enrollmentAdmin&&!enrollmentActor)return reply(res,401,{error:'unauthorized'});
      let body;try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(!body||typeof body.id!=='string'||!DEVICE_ID.test(body.id))return reply(res,400,{error:'invalid_device'});
      if(isRedeem){
        const result=enrollment.redeem(body.id,body.code);
        if(!result)return reply(res,403,{error:'invalid_or_expired_code'});
        log('device_enrolled',{device:body.id});
        return reply(res,200,result);
      }
      let previousAssignments=null;
      if(!enrollmentAdmin){
        if(path==='/api/enrollment/issue'&&!registered(body.id)){
          const entries=tenantStore?.list()||[];
          const own=entries.filter(t=>t.members.some(m=>m.subject===enrollmentActor&&m.role==='operator'));
          if(own.length===1&&!entries.some(t=>t.devices.includes(body.id))){
            previousAssignments=structuredClone(entries);
            own[0].devices.push(body.id);
            try{tenantStore.replace(entries);}catch{return reply(res,409,{error:'assignment_failed'});}
          }
        }
        const assigned=tenantStore?.list().find(t=>t.devices.includes(body.id)&&t.members.some(m=>m.subject===enrollmentActor&&m.role==='operator'));
        if(!assigned)return reply(res,403,{error:'forbidden'});
        body.tenant=assigned.id;
      }
      if(path==='/api/enrollment/issue'){
        const tenant=tenantStore?.list().find(t=>t.devices.includes(body.id))?.id??null;
        if((body.tenant??null)!==tenant)return reply(res,409,{error:'tenant_assignment_mismatch'});
        try{return reply(res,200,{...enrollment.issue(body.id),tenant});}catch{if(previousAssignments)tenantStore.replace(previousAssignments);return reply(res,409,{error:'device_unavailable'});}
      }
      if(path==='/api/enrollment/revoke'){
        if(typeof body.id!=='string'||!DEVICE_ID.test(body.id))return reply(res,400,{error:'invalid_device'});
        if(enrollment.devices.has(body.id))resetDeviceMetrics(body.id);
        const removed=enrollment.revoke(body.id);
        const d=live.get(body.id);
        if(removed&&d){disconnect(body.id,d);d.ws.terminate();}
        if(removed)log('device_revoked',{device:body.id});
        return reply(res,200,{removed});
      }
      return reply(res,404,{error:'not_found'});
    }
    if (path !== '/mcp' && path !== '/api/status') return reply(res,404,{error:'not_found'});
    // No browser cross-origin access; non-browser MCP clients need no Origin.
    if (req.headers.origin && req.headers.origin !== publicUrl) return reply(res,403,{error:'invalid_origin'});
    const isAdmin=!!adminToken&&equalSecret(bearer(req.headers.authorization),adminToken);
    const actor = path==='/api/status'&&isAdmin?'owner-admin':(await authorize(req) || (path==='/api/status'?await authorize(req,true):null));
    if (!actor) {res.setHeader('WWW-Authenticate','Bearer'+(issuer?' resource_metadata="'+publicUrl+'/.well-known/oauth-protected-resource/mcp"':''));return reply(res,401,{error:'unauthorized'});}
    if(path==='/api/status'){
      if(!isAdmin&&!access.canListDevices(actor))return reply(res,403,{error:'forbidden'});
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const ownTenants=tenantStore?.list().filter(t=>t.members.some(m=>m.subject===actor&&m.role==='operator'))||[];
      return reply(res,200,{enrollableDevices:ownTenants.flatMap(t=>t.devices).filter(id=>!registered(id)),canEnroll:isAdmin||ownTenants.length>0,version:'0.9.0-rc.1',uptimeSeconds:Math.floor((Date.now()-startedAt)/1000),devices:isAdmin?deviceStatus():deviceStatus().filter(d=>access.canSeeDevice(actor,d.id)),stats:isAdmin?stats:visibleStats(actor),metricsPersistent:!!env.ZP_METRICS_FILE,monthlyQuota:null,canManage:isAdmin});
    }
    if (req.method !== 'POST') {res.setHeader('Allow','POST');return reply(res,405,{error:'method_not_allowed'});}
    let bytes=0; const chunks=[];
    for await (const chunk of req) { bytes+=chunk.length; if(bytes>MAX_FRAME) {reply(res,413,{error:'too_large'});return;} chunks.push(chunk); }
    let body;
    try {body=JSON.parse(Buffer.concat(chunks).toString());} catch {return reply(res,400,{error:'invalid_json'});}
    const mcp=makeMcp(actor);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.on('close',()=>{void mcp.close().catch(()=>{});});
    await mcp.connect(transport);
    await transport.handleRequest(req,res,body);
  } catch (e) {log('http_error',{message:String(e.message)});if(!res.headersSent)reply(res,500,{error:'internal_error'});else res.end();}
});
const wss = new WebSocketServer({noServer:true,maxPayload:MAX_FRAME,perMessageDeflate:false});
server.on('upgrade',(req,socket,head)=>{
  let path; try { path = new URL(req.url,'http://localhost').pathname; } catch { socket.destroy(); return; }
  const id = req.headers['x-zeropoint-device'];
  if(path !== '/device' || typeof id !== 'string' || !DEVICE_ID.test(id) ||
     !registered(id) || !deviceAuth(id,bearer(req.headers.authorization))) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return;
  }
  wss.handleUpgrade(req,socket,head,ws=>{
    const authenticatedToken=bearer(req.headers.authorization);
    const d={ws,tools:new Map(),pending:new Map(),alive:true,ready:false};
    const handshake=setTimeout(()=>ws.close(1008,'Catalog required'),10000);
    ws.on('pong',()=>{d.alive=true;if(live.get(id)===d)lastSeen.set(id,new Date().toISOString());});
    ws.on('message',raw=>{
      try {
        const f=parseFrame(raw);
        if(f.type==='hello'&&!d.ready) {
          if(!deviceAuth(id,authenticatedToken)){ws.terminate();return;}
          d.tools=cleanTools(f.tools);d.ready=true;clearTimeout(handshake);
          const old=live.get(id);if(old){disconnect(id,old);old.ws.close(1000,'Replaced by new connection');}
          live.set(id,d);lastSeen.set(id,new Date().toISOString());log('device_online',{device:id,tools:d.tools.size});
        } else if(f.type==='result'&&d.ready) {
          const p=d.pending.get(f.id);if(!p)return;
          d.pending.delete(f.id);clearTimeout(p.timer);
          p.resolve(f.result && Array.isArray(f.result.content) ? f.result : errorResult('Invalid device response'));
          if(!p.internal){const outcome=f.result?.isError||!Array.isArray(f.result?.content)?'error':'success';metrics.update(outcome);metricFor(id).update(outcome);}lastSeen.set(id,new Date().toISOString());
          log('tool_result',{device:id,request:f.id,error:!!f.result?.isError});
        } else ws.close(1008,'Invalid message');
      } catch {ws.close(1008,'Invalid frame');}
    });
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{clearTimeout(handshake);disconnect(id,d);log('device_offline',{device:id});});
  });
});
const heartbeat=setInterval(()=>{for(const d of live.values()){if(!d.alive){d.ws.terminate();continue;}d.alive=false;d.ws.ping();}},20000);
heartbeat.unref();
server.requestTimeout=120000;
server.listen(Number(env.ZP_PORT||8787),env.ZP_BIND||'127.0.0.1',()=>log('gateway_ready',{resource}));
