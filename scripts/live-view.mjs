// P064/P072 local, read-only browser preview. No public bind, no embedded MCP credentials.
import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {connectAdmin,callJson} from './admin-client.mjs';
import {DEVICE_ID} from '../src/security.mjs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const check=(x,m)=>{if(!x)throw Error(m)};
const PNG=Buffer.from('89504e470d0a1a0a','hex');
export async function collectLiveFrame(client,device,{desktop=false}={}){
  check(DEVICE_ID.test(device||''),'Invalid device ID');
  const metrics=await callJson(client,device+'__telemetry',{});
  let image=null;
  if(desktop){
    const r=await client.callTool({name:device+'__desktop_snapshot',arguments:{}});
    const img=r?.content?.[0];
    check(!r.isError&&img?.type==='image'&&img.mimeType==='image/png'&&typeof img.data==='string'&&img.data.length<=Math.ceil(4*1024*1024/3)*4,'Invalid desktop frame');
    image=Buffer.from(img.data,'base64');
    check(image.length<=4*1024*1024&&image.subarray(0,8).equals(PNG),'Invalid PNG');
  }
  return {metrics,image,time:new Date().toISOString()};
}
export async function assertLiveCapabilities(client,device,desktop){
  check(DEVICE_ID.test(device||''),'Invalid device ID');
  const tools=new Map((await client.listTools()).tools.map(t=>[t.name,t]));
  for(const name of ['telemetry',...(desktop?['desktop_snapshot']:[])]){
    const t=tools.get(device+'__'+name);
    check(t?.annotations?.readOnlyHint===true&&t?.annotations?.destructiveHint===false,'Read-only monitor tool unavailable');
  }
}
const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ZeroPoint Live</title><style>body{background:#0b111c;color:#e5e7eb;font:16px system-ui;margin:32px}h1{font-size:24px}#state{color:#93c5fd}section{border:1px solid #293446;padding:20px;border-radius:12px;margin:16px 0}img{max-width:100%;height:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere}#frame[hidden]{display:none}</style><h1>ZeroPoint Live</h1><p id="state">Connecting...</p><section><h2>Telemetry</h2><pre id="metrics"></pre></section><section id="frame" hidden><h2>Desktop preview</h2><img id="image" alt="Latest authorized desktop snapshot"></section><script>const stream=new EventSource("/stream");stream.onmessage=e=>{const v=JSON.parse(e.data);document.getElementById("state").textContent=v.error?"Offline / stale: "+v.error:"Last sample: "+v.time;document.getElementById("metrics").textContent=JSON.stringify(v.metrics,null,2);const f=document.getElementById("frame"),img=document.getElementById("image");if(v.desktop&&v.image){img.src="data:image/png;base64,"+v.image;f.hidden=false}else{img.removeAttribute("src");f.hidden=true}};stream.onerror=()=>{document.getElementById("state").textContent="Connection unavailable; reconnecting";document.getElementById("image").removeAttribute("src");document.getElementById("frame").hidden=true};window.addEventListener("pagehide",()=>stream.close());</script></html>';
export async function startLiveView({client,device,desktop=false,password,port=18970}){
  check(typeof password==='string'&&password.length>=20&&password.length<=256,'Set a strong local viewer password');
  check(Number.isInteger(port)&&port>=1024&&port<=65535,'Invalid local port');
  await assertLiveCapabilities(client,device,desktop);
  let frame=null,error='Waiting for first sample',stopped=false,timer;
  const subscribers=new Set();
  function broadcast(){
    const payload={time:frame?.time??null,metrics:frame?.metrics??null,error,desktop:!!frame?.image,image:frame?.image?.toString('base64')??null};
    const msg='data: '+JSON.stringify(payload)+'\n\n';
    for(const res of subscribers){
      if(res.destroyed||res.writableLength>8*1024*1024){subscribers.delete(res);res.destroy();continue}
      res.write(msg);
    }
  }
  async function poll(){
    try{frame=await collectLiveFrame(client,device,{desktop:desktop&&subscribers.size>0});error=null}
    catch{error='MCP sample unavailable';frame=null}
    finally{if(!stopped){broadcast();timer=setTimeout(poll,1000)}}
  }
  const expected=Buffer.from('Basic '+Buffer.from('viewer:'+password).toString('base64'));
  const server=http.createServer((req,res)=>{
    const supplied=Buffer.from(req.headers.authorization??'');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    if(req.headers.host!=='127.0.0.1:'+port||req.method!=='GET'||(req.headers.origin&&req.headers.origin!=='http://127.0.0.1:'+port)){res.writeHead(403);return res.end()}
    if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){res.writeHead(401,{'WWW-Authenticate':'Basic realm="ZeroPoint local viewer"'});return res.end()}
    if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(page)}
    if(req.url==='/stream'){
      if(subscribers.size>=4){res.writeHead(429);return res.end()}
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive','X-Accel-Buffering':'no'});
      res.flushHeaders();res.write(': connected\n\n');subscribers.add(res);
      res.on('close',()=>{subscribers.delete(res);if(!subscribers.size&&frame)frame.image=null});
      return;
    }
    if(req.url==='/state'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({time:frame?.time??null,metrics:frame?.metrics??null,error,desktop:!!frame?.image}))}
    if(req.url==='/frame.png'&&frame?.image){res.writeHead(200,{'Content-Type':'image/png'});return res.end(frame.image)}
    res.writeHead(404);res.end();
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)});
  void poll();
  return {close(){stopped=true;clearTimeout(timer);frame=null;for(const res of subscribers)res.destroy();subscribers.clear();server.close();server.closeAllConnections?.()}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  let client,view;
  try{
    client=await connectAdmin(process.env.ZP_ADMIN_MCP_URL,process.env.ZP_ADMIN_ACCESS_TOKEN);
    const port=Number(process.env.ZP_LIVE_PORT??18970);
    view=await startLiveView({client,device:process.argv[2],desktop:process.env.ZP_LIVE_DESKTOP==='enabled',password:process.env.ZP_VIEW_PASSWORD,port});
    const stop=async()=>{view.close();await client.close().catch(()=>{})};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
    console.log('Local read-only live viewer: http://127.0.0.1:'+port+' (user viewer; locally configured password)');
  }catch{view?.close();await client?.close().catch(()=>{});console.error('Live viewer failed; verify local settings and approved monitor tools');process.exitCode=1}
}
