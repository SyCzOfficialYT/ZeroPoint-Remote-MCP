import { universalCatalog, resolveUniversalTool } from './universal-routing.mjs';
import http from 'node:http';
import { Metrics } from './metrics.mjs';
import { Enrollment } from './enrollment.mjs';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { createRemoteJWKSet } from 'jose';
import { verifyAccessToken } from './oauth.mjs';
import { createAccessPolicy } from './access-policy.mjs';
import { TenantRegistry } from './tenant-registry.mjs';
import { KeycloakUsers } from './keycloak-users.mjs';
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
const selfEnrollmentFile=env.ZP_TENANT_FILE?env.ZP_TENANT_FILE+'.pending':null;
const selfEnrollmentPending=new Map(selfEnrollmentFile&&existsSync(selfEnrollmentFile)?JSON.parse(readFileSync(selfEnrollmentFile,'utf8')):[]);
function saveSelfEnrollment(){
  if(!selfEnrollmentFile)return;
  const tmp=selfEnrollmentFile+'.'+randomBytes(8).toString('hex')+'.tmp';
  writeFileSync(tmp,JSON.stringify([...selfEnrollmentPending]),{mode:0o600,flag:'wx'});
  renameSync(tmp,selfEnrollmentFile);
}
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
const tenantRegistry=env.ZP_TENANT_FILE?new TenantRegistry(env.ZP_TENANT_FILE,{ownerSubject,viewers:env.ZP_VIEWER_POLICY,services:env.ZP_SERVICE_POLICY,initial:env.ZP_TENANT_POLICY||'[]'}):null;
const provisioning=env.ZP_PROVISION_CLIENT_ID&&env.ZP_PROVISION_CLIENT_SECRET?new KeycloakUsers({issuer,clientId:env.ZP_PROVISION_CLIENT_ID,clientSecret:env.ZP_PROVISION_CLIENT_SECRET}):null;
let access=tenantRegistry?tenantRegistry.policy():createAccessPolicy(env.ZP_VIEWER_POLICY,ownerSubject,env.ZP_TENANT_POLICY,env.ZP_SERVICE_POLICY);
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
const dashboard = readFileSync(new URL('../web/index.html',import.meta.url));
function deviceStatus(){return [...devices.keys(),...(enrollment?.devices.keys()||[])].map(id=>({id,managed:!!enrollment?.devices.has(id),online:live.has(id),tools:live.get(id)?.tools.size||0,pending:live.get(id)?.pending.size||0,lastSeen:lastSeen.get(id)||null}));}
const log = (event, fields = {}) => console.log(JSON.stringify({time:new Date().toISOString(),event,...fields}));
const reply = (res, code, body) => { res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };
const errorResult = text => ({isError:true,content:[{type:'text',text}]});
async function authorize(req) {
  const token = bearer(req.headers.authorization);
  if (staticToken && equalSecret(token, staticToken)) return 'local-owner';
  const service=access.authenticateService(token);if(service)return service;
  if (!jwks || !token) return null;
  const policy={issuer,audience,subjects:access.subjects,clientId:env.ZP_OAUTH_CLIENT_ID,tokenType:env.ZP_OAUTH_TOKEN_TYPE};
  const actor=await verifyAccessToken(token,jwks,policy);
  if(actor)return actor;
  const path=new URL(req.url,'http://localhost').pathname;
  if(env.ZP_DASHBOARD_CLIENT_ID&&(path==='/api/status'||path.startsWith('/api/enrollment/')))return verifyAccessToken(token,jwks,{...policy,clientId:env.ZP_DASHBOARD_CLIENT_ID});
  return null;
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
    if(!internal)metrics.update('call');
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
  if(!access.sameDeviceTenant(id,indicator))return errorResult('Host indicator not authorized');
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
    if(!access.canCall(actor,id+'__'+name,live.get(id)?.tools.get(name))||!access.sameDeviceTenant(id,indicator))return errorResult('Tool authorization changed');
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
  ].filter(t=>access.canCall(actor,t.name,t)).concat(
    [...universalCatalog(live,access,actor)].filter(([name])=>!name.includes('__')&&!['list_paired_devices','ping_device'].includes(name)).map(([name,entries])=>({
      name,description:'Execute '+name+' on an authorized device. Use list_paired_devices to select a device.',
      inputSchema:{type:'object',properties:{device_id:{type:'string',enum:entries.map(e=>e.id)},arguments:{type:'object',additionalProperties:true}},required:['device_id','arguments'],additionalProperties:false}
    }))
  )}));
  server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    if (params.name === 'list_paired_devices' && !access.canListDevices(actor)) return errorResult('Tool not authorized');
    if (params.name === 'list_paired_devices') return {content:[{type:'text',text:JSON.stringify(deviceStatus().filter(d=>access.canSeeDevice(actor,d.id)))}]};
    if(params.name==='ping_device'){
      if(!access.canListDevices(actor))return errorResult('Tool not authorized');
      const id=params.arguments?.device_id;
      if(typeof id!=='string'||!access.canSeeDevice(actor,id)||!registered(id))return errorResult('Unknown enrolled device');
      return {content:[{type:'text',text:JSON.stringify(statusOf(id))}]};
    }
    if (!params.name.includes('__')) {
      const args=params.arguments;
      if (!args || Object.keys(args).some(k=>!['device_id','arguments'].includes(k)) || !args.arguments || typeof args.arguments!=='object' || Array.isArray(args.arguments)) return errorResult('Invalid routing arguments');
      const target=resolveUniversalTool(live,access,actor,params.name,args.device_id);
      if(!target)return errorResult('Tool not authorized or unavailable');
      return await invoke(target.id,target.name,args.arguments,actor);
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
    if(req.method==='GET'&&path==='/api/dashboard/oauth'){
      if(!issuer||!env.ZP_DASHBOARD_CLIENT_ID)return reply(res,200,{enabled:false});
      return reply(res,200,{enabled:true,issuer,clientId:env.ZP_DASHBOARD_CLIENT_ID});
    }
    if (req.method === 'GET' && path === '/health') return reply(res,200,{status:'ok'});
    if (req.method === 'GET' && issuer && (path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-protected-resource'))
      return reply(res,200,{resource,authorization_servers:[issuer],scopes_supported:[scope],bearer_methods_supported:['header']});
    if(req.method==='GET' && path==='/'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"+(issuer&&env.ZP_DASHBOARD_CLIENT_ID?' '+new URL(issuer).origin:'')+"; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});return res.end(dashboard);
    }
    if(path==='/api/tenants/devices'){
      if(!tenantRegistry)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(!adminToken||!equalSecret(bearer(req.headers.authorization),adminToken))return reply(res,403,{error:'forbidden'});
      if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
      let body;try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(!body||typeof body.tenant!=='string'||typeof body.id!=='string'||!DEVICE_ID.test(body.id))return reply(res,400,{error:'invalid_device'});
      if(registered(body.id))return reply(res,409,{error:'device_already_registered'});
      try{
        access=tenantRegistry.assign(body.tenant,body.id);
        return reply(res,201,{tenant:body.tenant,id:body.id});
      }catch{return reply(res,409,{error:'invalid_or_duplicate_assignment'});}
    }
    if(path==='/api/tenants'){
      if(!tenantRegistry)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(!adminToken||!equalSecret(bearer(req.headers.authorization),adminToken))return reply(res,403,{error:'forbidden'});
      if(req.method==='GET')return reply(res,200,{tenants:tenantRegistry.list()});
      if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
      let body;try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(!body||typeof body.id!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(body.id))return reply(res,400,{error:'invalid_tenant'});
      if(tenantRegistry.list().some(t=>t.id===body.id))return reply(res,409,{error:'duplicate_tenant'});
      let created=null,added=false;
      try{
        if(body.subject===undefined){
          if(!provisioning)return reply(res,503,{error:'provisioning_disabled'});
          created=await provisioning.create(body.id);
          body.subject=created.subject;
        }
        if(typeof body.subject!=='string')return reply(res,400,{error:'invalid_subject'});
        access=tenantRegistry.add({id:body.id,devices:[],members:[{subject:body.subject,role:'operator'}]});
        added=true;
        if(created){
          const temporaryPassword=randomBytes(24).toString('base64url');
          await provisioning.activate(created.subject,temporaryPassword);
          res.setHeader('Cache-Control','no-store');
          return reply(res,201,{id:body.id,temporaryPassword});
        }
        return reply(res,201,{id:body.id});
      }catch{
        if(created){
          try{
            if(added)access=tenantRegistry.replace(tenantRegistry.list().filter(t=>t.id!==body.id||!t.members.some(m=>m.subject===created.subject)));
            await provisioning.remove(created.subject);
          }catch{log('identity_rollback_failed',{tenant:body.id});return reply(res,500,{error:'identity_rollback_failed'});}
        }
        return reply(res,created?502:409,{error:created?'identity_activation_failed':'invalid_or_duplicate_tenant'});
      }
    }
    if(path.startsWith('/api/enrollment/')){
      if(!enrollment)return reply(res,404,{error:'disabled'});
      if(req.headers.origin&&req.headers.origin!==publicUrl)return reply(res,403,{error:'invalid_origin'});
      if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
      const isRedeem=path==='/api/enrollment/redeem';
      const enrollmentAdmin=equalSecret(bearer(req.headers.authorization),adminToken);
      const enrollmentActor=!isRedeem&&!enrollmentAdmin?await authorize(req):null;
      if(!isRedeem&&!enrollmentAdmin&&!enrollmentActor)return reply(res,401,{error:'unauthorized'});
      let body;try{body=await smallJson(req);}catch{return reply(res,400,{error:'invalid_json'});}
      if(!body||typeof body!=='object'||Array.isArray(body)||(path!=='/api/enrollment/self'&&(typeof body.id!=='string'||!DEVICE_ID.test(body.id))))return reply(res,400,{error:'invalid_device'});
      if(path==='/api/enrollment/self'){
        const tenant=access.tenantForOperator(enrollmentActor);
        if(!tenant||!tenantRegistry)return reply(res,403,{error:'forbidden'});
        const id='dev-'+randomBytes(9).toString('hex');
        if(registered(id))return reply(res,409,{error:'device_unavailable'});
        try{
          selfEnrollmentPending.set(id,{tenant,expires:Date.now()+300000});
          try{saveSelfEnrollment();}catch(e){selfEnrollmentPending.delete(id);throw e;}
          access=tenantRegistry.assign(tenant,id);
          try{const issued=enrollment.issue(id);return reply(res,201,issued);}
          catch{
            const next=tenantRegistry.list();
            next.find(t=>t.id===tenant).devices=next.find(t=>t.id===tenant).devices.filter(d=>d!==id);
            access=tenantRegistry.replace(next);
            throw Error('Enrollment failed');
          }
        }catch{return reply(res,409,{error:'device_enrollment_failed'});}
      }
      if(!isRedeem&&!enrollmentAdmin&&!access.canEnroll(enrollmentActor,body.id))return reply(res,403,{error:'forbidden'});
      if(isRedeem){
        const result=enrollment.redeem(body.id,body.code);
        if(!result)return reply(res,403,{error:'invalid_or_expired_code'});
        selfEnrollmentPending.delete(body.id);try{saveSelfEnrollment();}catch{log('enrollment_cleanup_failed',{device:body.id});}
        log('device_enrolled',{device:body.id});
        return reply(res,200,result);
      }
      if(path==='/api/enrollment/issue'){
        try{return reply(res,200,enrollment.issue(body.id));}catch{return reply(res,409,{error:'device_unavailable'});}
      }
      if(path==='/api/enrollment/revoke'){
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
    const actor = path==='/api/status'&&isAdmin?'owner-admin':await authorize(req);
    if (!actor) {res.setHeader('WWW-Authenticate','Bearer'+(issuer?' resource_metadata="'+publicUrl+'/.well-known/oauth-protected-resource/mcp"':''));return reply(res,401,{error:'unauthorized'});}
    if(path==='/api/status'){
      if(!isAdmin&&!access.canListDevices(actor))return reply(res,403,{error:'forbidden'});
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      return reply(res,200,{version:'0.9.0-rc.1',uptimeSeconds:Math.floor((Date.now()-startedAt)/1000),devices:deviceStatus().filter(d=>access.canSeeDevice(isAdmin?'local-owner':actor,d.id)),stats:isAdmin||access.isOwner(actor)?stats:undefined,metricsPersistent:isAdmin||access.isOwner(actor)?!!env.ZP_METRICS_FILE:undefined,monthlyQuota:null,canManage:isAdmin,canSelfEnroll:!!enrollment&&!!tenantRegistry&&!!access.tenantForOperator(actor)});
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
          if(!p.internal)metrics.update(f.result?.isError||!Array.isArray(f.result?.content)?'error':'success');lastSeen.set(id,new Date().toISOString());
          log('tool_result',{device:id,request:f.id,error:!!f.result?.isError});
        } else ws.close(1008,'Invalid message');
      } catch {ws.close(1008,'Invalid frame');}
    });
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{clearTimeout(handshake);disconnect(id,d);log('device_offline',{device:id});});
  });
});
const cleanupEnrollment=setInterval(()=>{
  for(const [id,p] of selfEnrollmentPending){
    if(registered(id)){selfEnrollmentPending.delete(id);try{saveSelfEnrollment();}catch{log('enrollment_cleanup_failed',{device:id});}continue;}
    if(p.expires>Date.now()||[...enrollment.pending.values()].some(v=>v.id===id&&v.expires>Date.now()))continue;
    try{
      const next=tenantRegistry.list(),entry=next.find(t=>t.id===p.tenant);
      if(entry?.devices.includes(id)){entry.devices=entry.devices.filter(d=>d!==id);access=tenantRegistry.replace(next);}
      selfEnrollmentPending.delete(id);saveSelfEnrollment();
    }catch{log('enrollment_cleanup_failed',{device:id});}
  }
},30000);
cleanupEnrollment.unref();
const heartbeat=setInterval(()=>{for(const d of live.values()){if(!d.alive){d.ws.terminate();continue;}d.alive=false;d.ws.ping();}},20000);
heartbeat.unref();
server.requestTimeout=120000;
server.listen(Number(env.ZP_PORT||8787),env.ZP_BIND||'127.0.0.1',()=>log('gateway_ready',{resource}));
