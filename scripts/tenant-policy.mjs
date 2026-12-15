// Owner-local configuration management; never provisions identities or reassigns devices silently.
import {readFile,lstat,writeFile,rename,unlink} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createAccessPolicy} from '../src/access-policy.mjs';
export async function planTenantPolicy(gatewayFile,tenantFile,{apply=false}={}){
 const s=await lstat(gatewayFile),t=await lstat(tenantFile);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>1024*1024||(process.platform!=='win32'&&(s.mode&0o077)!==0)||!t.isFile()||t.isSymbolicLink()||t.size>262144)throw Error('Use private gateway config and regular tenant JSON file');
 const original=await readFile(gatewayFile,'utf8'),env=parseEnv(original);
 const policy=JSON.parse(await readFile(tenantFile,'utf8'));
 if(!Array.isArray(policy))throw Error('Expected tenant array');
 const value=JSON.stringify(policy);
 createAccessPolicy(env.ZP_VIEWER_POLICY,env.ZP_OAUTH_OWNER_SUB,value,env.ZP_SERVICE_POLICY);
 if(value.includes("'"))throw Error('Unsupported character in policy');
 const line="ZP_TENANT_POLICY='"+value+"'",rx=/^[ \t]*ZP_TENANT_POLICY[ \t]*=.*$/gm;
 const matches=original.match(rx)??[];if(matches.length>1)throw Error('Duplicate tenant policy');
 const next=matches.length?original.replace(rx,()=>line):original.trimEnd()+'\n'+line+'\n';
 if(parseEnv(next).ZP_TENANT_POLICY!==value)throw Error('Policy encoding mismatch');
 const old=JSON.parse(env.ZP_TENANT_POLICY??'[]');
 const changes={before:old.map(x=>({id:x.id,devices:x.devices.length,members:x.members.length})),after:policy.map(x=>({id:x.id,devices:x.devices.length,members:x.members.length})),applied:false};
 if(!apply)return changes;
 const suffix=randomUUID(),backup=gatewayFile+'.tenant-backup-'+suffix,tmp=gatewayFile+'.tmp-'+suffix;
 try{
  await writeFile(backup,original,{mode:0o600,flag:'wx'});
  await writeFile(tmp,next,{mode:0o600,flag:'wx'});
  if(await readFile(gatewayFile,'utf8')!==original)throw Error('Concurrent configuration change');
  await rename(tmp,gatewayFile);
 }finally{await unlink(tmp).catch(()=>{})}
 return {...changes,applied:true,backup,restartRequired:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [gateway,policy,mode='--check']=process.argv.slice(2);
 if(!gateway||!policy||!['--check','--apply'].includes(mode))throw Error('Usage: tenant-policy.mjs GATEWAY_ENV TENANT_JSON [--check|--apply]');
 console.log(JSON.stringify(await planTenantPolicy(gateway,policy,{apply:mode==='--apply'}),null,2));
}
