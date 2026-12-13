// Client-side device transfer. No direct device-to-device trust or network connection.
import {createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {secureUrl,DEVICE_ID} from '../src/security.mjs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const MAX=4*1024*1024,CHUNK=48*1024;
const check=(x,m)=>{if(!x)throw Error(m)};
const sha=b=>createHash('sha256').update(b).digest('hex');
const validName=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(x);
export async function connectAdmin(url,token){
  const u=secureUrl(url,'https:');
  check(u.pathname==='/mcp'&&typeof token==='string'&&token.length>=32&&!/\s/.test(token),'Valid MCP URL and access token required');
  const client=new Client({name:'zeropoint-admin-client',version:'0.1.0'});
  try{await client.connect(new StreamableHTTPClientTransport(u,{requestInit:{headers:{Authorization:'Bearer '+token}}}));return client}
  catch(e){await client.close().catch(()=>{});throw e}
}
export async function callJson(client,name,args){
  const r=await client.callTool({name,arguments:args});
  check(!r.isError&&Array.isArray(r.content)&&r.content.length===1&&r.content[0].type==='text','Tool failed: '+name);
  return JSON.parse(r.content[0].text);
}
export async function transferFile(client,{source,target,filename,destination=filename}){
  check(DEVICE_ID.test(source||'')&&DEVICE_ID.test(target||'')&&source!==target&&validName(filename)&&validName(destination),'Invalid device or filename');
  const tools=new Map((await client.listTools()).tools.map(t=>[t.name,t]));
  for(const [id,n,ro] of [[source,'binary_info',true],[source,'download_chunk',true],[target,'upload_begin',false],[target,'upload_chunk',false],[target,'upload_finish',false],[target,'upload_cancel',false],[target,'binary_info',true]]){
    const t=tools.get(id+'__'+n);check(t?.annotations?.readOnlyHint===ro,'Transfer capability missing: '+id+'__'+n);
  }
  const src=await callJson(client,source+'__binary_info',{filename});
  check(Number.isInteger(src.bytes)&&src.bytes>=0&&src.bytes<=MAX&&typeof src.sha256==='string'&&/^[a-f0-9]{64}$/.test(src.sha256),'Invalid source metadata');
  const chunks=[];let offset=0;
  while(offset<src.bytes){
    const r=await callJson(client,source+'__download_chunk',{filename,offset,expected_sha256:src.sha256});
    check(typeof r.base64==='string'&&r.base64.length<=65536,'Invalid source chunk');
    const b=Buffer.from(r.base64,'base64');
    check(b.length>0&&b.length<=CHUNK&&b.toString('base64')===r.base64&&r.nextOffset===offset+b.length&&r.nextOffset<=src.bytes&&r.eof===(r.nextOffset===src.bytes),'Invalid chunk sequence');
    chunks.push(b);offset=r.nextOffset;
  }
  const data=Buffer.concat(chunks);check(data.length===src.bytes&&sha(data)===src.sha256,'Source checksum mismatch');
  const u=await callJson(client,target+'__upload_begin',{filename:destination,bytes:data.length,sha256:src.sha256});
  check(typeof u.id==='string'&&/^[a-f0-9]{32}$/.test(u.id)&&u.chunkBytes===CHUNK,'Invalid transfer session');
  let finishing=false;
  try{
    for(let i=0;i<data.length;i+=CHUNK){
      const b=data.subarray(i,i+CHUNK);
      const r=await callJson(client,target+'__upload_chunk',{id:u.id,offset:i,base64:b.toString('base64')});
      check(r.nextOffset===i+b.length,'Invalid destination offset');
    }
    finishing=true;
    const final=await callJson(client,target+'__upload_finish',{id:u.id});
    check(final.sha256===src.sha256&&final.bytes===src.bytes,'Invalid final transfer result');
    const verified=await callJson(client,target+'__binary_info',{filename:destination});
    check(verified.sha256===src.sha256&&verified.bytes===src.bytes,'Destination verification failed');
    return {source,target,filename,destination,bytes:src.bytes,sha256:src.sha256,verified:true};
  }catch(e){
    if(!finishing)await callJson(client,target+'__upload_cancel',{id:u.id}).catch(()=>{});
    if(finishing)throw Error('Transfer outcome may be unknown; inspect destination before retrying');
    throw e;
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [action,source,target,filename,destination]=process.argv.slice(2);
  if(action!=='transfer')throw Error('Usage: admin-client.mjs transfer SOURCE_DEVICE TARGET_DEVICE FILENAME [DESTINATION]');
  let c;
  try{c=await connectAdmin(process.env.ZP_ADMIN_MCP_URL,process.env.ZP_ADMIN_ACCESS_TOKEN);console.log(JSON.stringify(await transferFile(c,{source,target,filename,destination})))}
  catch(e){console.error('Transfer failed; inspect approved source and destination state before retrying');process.exitCode=1}
  finally{await c?.close().catch(()=>{})}
}
