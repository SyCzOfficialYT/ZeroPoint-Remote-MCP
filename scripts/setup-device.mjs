import {spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {copyFile,chmod} from 'node:fs/promises';
import {homedir} from 'node:os';
const [origin,id,targetArg,mode='portable']=process.argv.slice(2);
if(!['portable','admin'].includes(mode)||!['win32','linux'].includes(process.platform)||!origin||!/^dev-[a-f0-9]{18}$/.test(id??''))throw Error('Usage: node scripts/setup-device.mjs HTTPS_GATEWAY DEVICE_ID [NEW_DIRECTORY]');
const url=new URL(origin);
if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('HTTPS gateway origin required');
const repo=fileURLToPath(new URL('../',import.meta.url));
const target=resolve(targetArg??join(homedir(),'zeropoint-'+id));
function run(script,args){
 const result=spawnSync(process.execPath,[join(repo,'scripts',script),...args],{stdio:'inherit'});
 if(result.error||result.status!==0)throw Error('Setup failed at '+script);
}
run('install-universal.mjs',[target,mode]);
if(mode==='admin'){
 const policy=join(target,'admin-policy.json');
 await copyFile(join(target,'admin-policy.example.json'),policy);
 await chmod(policy,0o600);
}
run('pair-native.mjs',[url.origin,id,target]);
if(process.platform==='linux'){
 run('autostart-linux.mjs',[target,id,mode]);
}else{
 const result=spawnSync('powershell.exe',['-NoProfile','-File',join(repo,'scripts','autostart-windows.ps1'),'-Directory',target,'-DeviceId',id,'-Mode',mode],{stdio:'inherit'});
 if(result.error||result.status!==0)throw Error('Windows autostart failed; pairing configuration retained');
}
console.log('Installation, pairing and autostart configured.');
console.log('Start agent with:');
console.log(JSON.stringify([process.execPath,'--env-file='+join(target,'.env'),join(target,'src',mode==='admin'?'admin-agent.mjs':'portable-agent.mjs')]));
