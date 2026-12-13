import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MAX_FRAME, DEVICE_ID, secret, secureUrl, allowedTools, parseFrame, cleanTools, validToolArguments } from './security.mjs';

const env=process.env;
const id=env.ZP_DEVICE_ID;
if(!DEVICE_ID.test(id||'')) throw new Error('Invalid ZP_DEVICE_ID');
const token=secret(env.ZP_DEVICE_TOKEN,'Device token');
const endpoint=secureUrl(env.ZP_GATEWAY,'wss:');
if(endpoint.pathname!=='/device') throw new Error('Gateway path must be /device');
const permitted=allowedTools(env.ZP_ALLOWED_TOOLS);
const require=createRequire(import.meta.url);
const entry=join(dirname(require.resolve('@wonderwhy-er/desktop-commander/package.json')),'dist','index.js');
// Do not forward gateway credentials to the local tool subprocess.
const childEnv=Object.fromEntries(Object.entries(env).filter(([k,v])=>!k.startsWith('ZP_')&&typeof v==='string'));
childEnv.DESKTOP_COMMANDER_DISABLE_TELEMETRY='1';
const transport=new StdioClientTransport({command:process.execPath,args:[entry,'--no-onboarding'],env:childEnv,stderr:'inherit'});
const client=new Client({name:'zeropoint-device-agent',version:'0.9.0-rc.1'});
await client.connect(transport);
const all=[];let cursor;
do {const r=await client.listTools(cursor?{cursor}:{});all.push(...r.tools.filter(t=>permitted(t.name)));cursor=r.nextCursor;}while(cursor);
const catalog=cleanTools(all);
if(!catalog.size){await client.close();throw new Error('No permitted tools available');}
console.log('ZeroPoint device '+id+' is explicitly enabled for '+catalog.size+' tools. Stop with Ctrl+C to disconnect.');
let stopped=false,ws,reconnectTimer,delay=1000,active=0;
const errorResult=text=>({isError:true,content:[{type:'text',text}]});
function send(socket,frame){
  if(socket.readyState!==WebSocket.OPEN)return;
  let json=JSON.stringify(frame);
  if(Buffer.byteLength(json)>MAX_FRAME)json=JSON.stringify({type:'result',id:frame.id,result:errorResult('Result too large; request smaller pages')});
  socket.send(json);
}
function connect(){
  if(stopped)return;
  const socket=new WebSocket(endpoint,{headers:{Authorization:'Bearer '+token,'X-ZeroPoint-Device':id},maxPayload:MAX_FRAME,handshakeTimeout:10000,perMessageDeflate:false});
  ws=socket;
  socket.on('open',()=>{delay=1000;send(socket,{type:'hello',tools:[...catalog.values()]});console.log('Gateway connected');});
  socket.on('message',async raw=>{
    let f;try{f=parseFrame(raw);}catch{socket.close(1008,'Bad frame');return;}
    if(f.type!=='call'||typeof f.id!=='string'){socket.close(1008,'Bad request');return;}
    if(!catalog.has(f.name)||!permitted(f.name)){send(socket,{type:'result',id:f.id,result:errorResult('Tool not allowed on this device')});return;}
    if(!validToolArguments(f.args||{})){send(socket,{type:'result',id:f.id,result:errorResult('Tool arguments exceed safe structure limits')});return;}
    if(active>=16){send(socket,{type:'result',id:f.id,result:errorResult('Agent busy')});return;}
    active++;
    console.log('Tool requested: '+f.name+' ('+f.id+')');
    try {
      const result=await client.callTool({name:f.name,arguments:f.args||{}},undefined,{timeout:85000});
      send(socket,{type:'result',id:f.id,result});
    }catch{send(socket,{type:'result',id:f.id,result:errorResult('Local tool failed or timed out; verify actual device state')});}
    finally{active--;}
  });
  socket.on('error',()=>{socket.terminate();});
  socket.on('close',()=>{console.log('Gateway disconnected');if(!stopped){reconnectTimer=setTimeout(connect,delay);delay=Math.min(delay*2,30000);}});
}
async function stop(){if(stopped)return;stopped=true;clearTimeout(reconnectTimer);ws?.terminate();await client.close();process.exit(0);}
process.on('SIGINT',()=>void stop());process.on('SIGTERM',()=>void stop());
client.onclose=()=>{if(!stopped){console.error('Local tool engine disconnected');void stop();}};
connect();
