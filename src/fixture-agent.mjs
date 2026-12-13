// Standalone, read-only deployment probe. No upstream document or shell engine.
import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { DEVICE_ID, MAX_FRAME, secret, secureUrl, parseFrame } from './security.mjs';

export const tools = [
  {name:'probe_status',description:'Return the isolated ZeroPoint deployment probe status (not host-wide access).',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false}},
  {name:'read_fixture',description:'Read the single owner-provided text fixture inside the probe container.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false}}
];
const result=text=>({content:[{type:'text',text}]});
const failure=text=>({...result(text),isError:true});
export async function execute(name,args,root='/fixture'){
  if(!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).length) return failure('No arguments accepted');
  if(name==='probe_status') return result('ZeroPoint isolated read-only probe online');
  if(name!=='read_fixture') return failure('Unknown probe tool');
  try {
    const file=join(root,'hello.txt');
    const info=await lstat(file);
    if(!info.isFile() || info.isSymbolicLink() || info.size>16384) return failure('Invalid fixture');
    const data=await readFile(file);
    if(data.length>16384) return failure('Fixture too large');
    return result(data.toString('utf8'));
  } catch {return failure('Fixture unavailable');}
}
export function run(env=process.env, backend={tools,execute}, options={}){
  const socketFactory=options.socketFactory??((url,config)=>new WebSocket(url,config));
  const random=options.random??Math.random;
  const id=env.ZP_DEVICE_ID;
  if(!DEVICE_ID.test(id||'')) throw Error('Invalid device ID');
  const token=secret(env.ZP_DEVICE_TOKEN,'Device token');
  const endpoint=secureUrl(env.ZP_GATEWAY,'wss:');
  if(endpoint.pathname!=='/device') throw Error('Expected /device');
  let socket,timer,watchdog,stopped=false,delay=1000,active=0;
  const clearWatchdog=()=>{clearTimeout(watchdog);watchdog=undefined;};
  function armWatchdog(ws){clearWatchdog();watchdog=setTimeout(()=>{if(socket===ws&&!stopped){console.log('Gateway heartbeat expired');ws.terminate();}},55000);}
  function reconnectDelay(){const wait=Math.round(delay*(0.8+random()*0.4));delay=Math.min(delay*2,30000);return Math.min(wait,30000);}
  function connect(){
    if(stopped)return;
    const ws=socketFactory(endpoint,{headers:{Authorization:'Bearer '+token,'X-ZeroPoint-Device':id},maxPayload:MAX_FRAME,handshakeTimeout:10000,perMessageDeflate:false});
    socket=ws;
    ws.on('open',()=>{armWatchdog(ws);ws.send(JSON.stringify({type:'hello',tools:backend.tools}));console.log('ZeroPoint device agent connected');});
    ws.on('ping',()=>{if(socket===ws&&!stopped){delay=1000;armWatchdog(ws);}});
    ws.on('message',async raw=>{
      let f;
      try{f=parseFrame(raw);}catch{ws.close(1008,'Bad frame');return;}
      if(f.type!=='call'||typeof f.id!=='string'){ws.close(1008,'Bad request');return;}
      if(active>=4){if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'result',id:f.id,result:failure('Probe busy')}));return;}
      active++;
      try {
        const r=await backend.execute(f.name,f.args);
        let payload=JSON.stringify({type:'result',id:f.id,result:r});
        if(Buffer.byteLength(payload)>MAX_FRAME)payload=JSON.stringify({type:'result',id:f.id,result:failure('Result too large; request fewer files or smaller results')});
        if(ws.readyState===WebSocket.OPEN)ws.send(payload);
      }catch{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'result',id:f.id,result:failure('Local operation failed; verify state before retrying')}));}
      finally{active--;}
    });
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{if(socket!==ws)return;clearWatchdog();if(!stopped){const wait=reconnectDelay();console.log('Device disconnected; reconnecting in '+wait+' ms');timer=setTimeout(connect,wait);}});
  }
  function stop(){if(stopped)return;stopped=true;clearTimeout(timer);clearWatchdog();socket?.terminate();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  connect();
  return {stop};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)run();
