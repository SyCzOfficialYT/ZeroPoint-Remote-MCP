// Owner-local provisioning. The raw machine token is written only to a private client file.
import {randomBytes,createHash} from 'node:crypto';
import {readFile,lstat,writeFile,rename,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseEnv} from 'node:util';
import {createAccessPolicy} from '../src/access-policy.mjs';
import {secureUrl} from '../src/security.mjs';
export async function provisionService({gatewayFile,clientFile,id,tools,tenant,allowWrites=false}){
 const s=await lstat(gatewayFile);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>1024*1024||(process.platform!=='win32'&&(s.mode&0o077)!==0))throw Error('Private gateway configuration required');
 const raw=await readFile(gatewayFile,'utf8'),env=parseEnv(raw);
 const policy=JSON.parse(env.ZP_SERVICE_POLICY??'[]');
 if(!Array.isArray(policy)||policy.some(p=>p.id===id))throw Error('Service ID already exists or policy invalid');
 const token=randomBytes(32).toString('hex'),hash=createHash('sha256').update(token).digest('hex');
 const grant={id,sha256:hash,tools,...(tenant?{tenant}:{}),allowWrites};
 const next=JSON.stringify([...policy,grant]);
 createAccessPolicy(env.ZP_VIEWER_POLICY,env.ZP_OAUTH_OWNER_SUB,env.ZP_TENANT_POLICY,next);
 const url=secureUrl(env.ZP_PUBLIC_URL,'https:').origin+'/mcp';
 const line="ZP_SERVICE_POLICY='"+next+"'";
 const matches=raw.match(/^\s*ZP_SERVICE_POLICY\s*=.*$/gm)??[];
 if(matches.length>1)throw Error('Duplicate service policy');
 const updated=matches.length?raw.replace(/^\s*ZP_SERVICE_POLICY\s*=.*$/m,()=>line):raw.trimEnd()+'\n'+line+'\n';
 if(parseEnv(updated).ZP_SERVICE_POLICY!==next)throw Error('Service configuration encoding mismatch');
 const stamp=randomBytes(8).toString('hex'),backup=gatewayFile+'.service-backup-'+stamp,temp=gatewayFile+'.tmp-'+stamp;
 let created=false;
 try{
  await writeFile(backup,raw,{mode:0o600,flag:'wx'});
  await writeFile(temp,updated,{mode:0o600,flag:'wx'});
  await writeFile(clientFile,["ZP_EVE_MCP_URL="+url,"ZP_EVE_ACCESS_TOKEN="+token,"ZP_EVE_ALLOWED_TOOLS='"+JSON.stringify(tools)+"'","ZP_EVE_ALLOW_WRITES="+(allowWrites?'enabled':'disabled')].join('\n')+'\n',{mode:0o600,flag:'wx'});created=true;
  if(await readFile(gatewayFile,'utf8')!==raw)throw Error('Gateway configuration changed during provisioning');
  await rename(temp,gatewayFile);
 }catch(e){if(created)await unlink(clientFile).catch(()=>{});throw e}
 finally{await unlink(temp).catch(()=>{})}
 return {id,tools:tools.length,allowWrites,backup,clientFile};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [gatewayFile,clientFile,id,rawTools,mode='readonly',tenant]=process.argv.slice(2);
 if(!gatewayFile||!clientFile||!id||!rawTools||!['readonly','operator'].includes(mode))throw Error('Usage: node scripts/provision-service.mjs GATEWAY_ENV NEW_CLIENT_ENV ID TOOL,TOOL readonly|operator [TENANT]');
 console.log(JSON.stringify(await provisionService({gatewayFile,clientFile,id,tools:rawTools.split(','),tenant,allowWrites:mode==='operator'})));
}
