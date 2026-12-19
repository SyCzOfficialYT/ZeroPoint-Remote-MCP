import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {spawnSync} from 'node:child_process';
import {mkdirSync,appendFileSync,existsSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DEVICE_ID,secureUrl} from '../src/security.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const version=process.versions.node.split('.').map(Number);
if(version[0]<22||(version[0]===22&&version[1]<12))throw Error('Node.js 22.12 or newer required');
if(!existsSync(resolve(root,'node_modules/ws/package.json'))){
 const npm=process.platform==='win32'?'npm.cmd':'npm';
 const deps=spawnSync(npm,['ci','--omit=dev','--ignore-scripts'],{cwd:root,stdio:'inherit',shell:process.platform==='win32'});
 if(deps.status!==0)throw Error('Dependency installation failed');
}
const rl=createInterface({input:stdin,output:stdout});
let gateway,id,workspace,autostart=false,mode,revision,policy,base,generatedPolicy;
try{
 gateway=secureUrl((await rl.question('Gateway HTTPS URL: ')).trim(),'https:');
 if(gateway.pathname!=='/')throw Error('Use gateway origin only');
 id=(await rl.question('Device ID from administrator: ')).trim();
 if(!DEVICE_ID.test(id))throw Error('Invalid device ID');
 mode=(await rl.question('Agent mode [admin (recommended)/native/workspace]: ')).trim()||'admin';
 if(!['workspace','native','admin'].includes(mode))throw Error('Invalid mode');
 if(mode!=='workspace'){
  const head=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});
  const current=head.status===0?head.stdout.trim():'';
  const selected=(await rl.question('Reviewed Git commit'+(current?' ['+current+']':'')+': ')).trim();
  revision=selected||current;
  if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Full commit required');
  const suggested=join(homedir(),'.zeropoint',id);
  base=resolve((await rl.question('New private installation directory ['+suggested+']: ')).trim()||suggested);
  if(existsSync(base))throw Error('Installation directory already exists');
  if(mode==='admin'){
   policy=(await rl.question('Local admin policy JSON (blank = guided setup): ')).trim();
   if(policy)policy=resolve(policy);
   else {
    const consent=(await rl.question('Allow remote full host terminal access as this local account? Type YES to enable: ')).trim()==='YES';
    const desktop=consent&&['linux','win32'].includes(process.platform)&&(process.platform==='win32'||!!(process.env.DISPLAY||process.env.WAYLAND_DISPLAY));
    generatedPolicy=consent?{role:'operator',diagnostics:true,desktop,gpu:true,profiles:[],containers:[],units:[],profileJobs:true,terminal:true,sudoProfiles:false,unrestrictedTerminal:true,jobHistory:true}:{role:'viewer'};
   }
  }
 }else{
 workspace=resolve((await rl.question('Dedicated workspace [./zeropoint-workspace]: ')).trim()||'zeropoint-workspace');
 if(/[\r\n"]/.test(workspace))throw Error('Unsupported workspace path');
 }
 if(['linux','win32','android'].includes(process.platform))autostart=!/^(n|no|nein)$/i.test((await rl.question('Run as background service at startup? [Y/n]: ')).trim());
}finally{rl.close();}
if(mode==='workspace')mkdirSync(workspace,{recursive:true,mode:0o700});
const pair=spawnSync(process.execPath,[resolve(root,'scripts/pair.mjs'),gateway.origin,id],{stdio:'inherit'});
if(pair.status!==0)throw Error('Pairing failed');
const config=resolve('.env.agent.'+id);
if(mode!=='workspace'){
 const nativeMode=mode==='admin'?'admin':'portable';
 const args=[resolve(root,'scripts/bootstrap-native.mjs'),base,revision,nativeMode,config];
 let temp;
 let result;
 try {
  if(generatedPolicy){temp=mkdtempSync(join(tmpdir(),'zp-policy-'));policy=join(temp,'policy.json');writeFileSync(policy,JSON.stringify(generatedPolicy),{mode:0o600,flag:'wx'});}
  if(policy)args.push(policy);
  result=spawnSync(process.execPath,args,{stdio:'inherit'});
 } finally {if(temp)rmSync(temp,{recursive:true,force:true});}
 if(result.status!==0)throw Error('Paired, but native bootstrap failed');
 if(autostart){
  const script=process.platform==='win32'?'install-client-windows.mjs':process.platform==='android'?'install-client-android.mjs':'install-client-service.mjs';
  const service=spawnSync(process.execPath,[resolve(root,'scripts',script),id,base,nativeMode],{stdio:'inherit'});
  if(service.status!==0)throw Error('Native installation prepared, but autostart failed');
  process.exit(0);
 }
 const agent=spawnSync(process.execPath,[resolve(root,'scripts/native-update.mjs'),base,nativeMode],{stdio:'inherit'});
 process.exit(agent.status??1);
}
appendFileSync(config,'ZP_PORTABLE_WORKSPACE="'+workspace+'"\n');
if(autostart){
 const script=process.platform==='win32'?'install-client-windows.mjs':process.platform==='android'?'install-client-android.mjs':'install-client-service.mjs';
 const service=spawnSync(process.execPath,[resolve(root,'scripts',script),id],{stdio:'inherit'});
 if(service.status!==0)throw Error('Paired successfully, but autostart setup failed');
 console.log('Client paired and automatic start configured.');
 process.exit(0);
}
console.log('Client paired. Starting read-only workspace agent. Ctrl+C stops it.');
const agent=spawnSync(process.execPath,['--env-file='+config,resolve(root,'src/agent.mjs')],{stdio:'inherit',cwd:root});
process.exitCode=agent.status??1;
