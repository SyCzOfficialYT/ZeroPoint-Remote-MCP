// Locally approved release automation. Never tracks an unapproved remote branch tip.
import {spawn,execFileSync} from 'node:child_process';
import {readFile,lstat,mkdir,writeFile,rename,unlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {stageAdmin,verifyAdmin,selectAdmin} from './stage-admin.mjs';
const repoDefault=fileURLToPath(new URL('../',import.meta.url));
const sha=/^[a-f0-9]{40}$/;
const check=(x,m)=>{if(!x)throw Error(m)};
async function privatePath(p,dir=false){
 const s=await lstat(p);check(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size<=32768)&&(process.platform==='win32'||(s.mode&0o077)===0),'Expected a private local path: '+p);return s;
}
async function atomic(p,value){
 const tmp=p+'.'+randomUUID()+'.tmp';
 try{await writeFile(tmp,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});await rename(tmp,p)}
 finally{await unlink(tmp).catch(()=>{})}
}
export async function readApproved(base){
 const p=join(base,'approved.json');await privatePath(p);
 const x=JSON.parse(await readFile(p,'utf8'));
 check(x&&Object.keys(x).every(k=>k==='revision')&&sha.test(x.revision),'Expected approved full commit SHA');
 return x.revision;
}
export async function currentRelease(base,repo=repoDefault){
 const p=join(base,'selected.json');await privatePath(p);const x=JSON.parse(await readFile(p,'utf8'));
 check(sha.test(x.revision)&&resolve(x.directory)===join(resolve(base),'release-'+x.revision),'Invalid selected release path');
 await verifyAdmin(x.revision,x.directory,repo);return x;
}
function git(repo,args){return execFileSync('git',args,{cwd:repo,stdio:['ignore','pipe','pipe'],encoding:'utf8'}).trim()}
export async function stageApproved(base,repo=repoDefault,{install=installDeps}={}){
 const previous=await currentRelease(base,repo),revision=await readApproved(base);
 if(previous.revision===revision)return {changed:false,previous};
 try{const p=join(base,'failed-update.json');await privatePath(p);if(JSON.parse(await readFile(p,'utf8')).revision===revision)return {changed:false,blocked:true,previous}}catch(e){if(e.code!=='ENOENT')throw e}
 git(repo,['fetch','origin','main']);
 git(repo,['merge-base','--is-ancestor',revision,'origin/main']);
 git(repo,['merge-base','--is-ancestor',previous.revision,revision]);
 const dir=join(base,'release-'+revision);
 try{await lstat(dir)}catch(e){if(e.code!=='ENOENT')throw e;await stageAdmin(revision,dir,repo)}
 await verifyAdmin(revision,dir,repo);await install(dir);
 return {changed:true,previous,candidate:{revision,directory:dir}};
}
export function installDeps(dir){
 const win=process.platform==='win32';
 for(const args of [['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],['audit','--omit=dev','--audit-level=high']]){
  execFileSync(win?'npm.cmd':'npm',args,{cwd:dir,shell:win,stdio:'inherit',timeout:180000});
 }
}
// Keep rollback separate from staging; never replay a failed update automatically.
export async function applyApproved(base,repo,activate,{stage=stageApproved}={}){
 const lock=join(base,'update.lockdir');await mkdir(lock,{mode:0o700});
 try{
  const result=await stage(base,repo);
  if(!result.changed)return {changed:false,blocked:result.blocked===true,revision:result.previous.revision};
  const {candidate,previous}=result,failed=join(base,'failed-update.json');
  try{await privatePath(failed);if(JSON.parse(await readFile(failed,'utf8')).revision===candidate.revision)return {changed:false,blocked:true,revision:candidate.revision}}catch(e){if(e.code!=='ENOENT')throw e}
  try{
   await activate(candidate);
   await selectAdmin(candidate.revision,candidate.directory,join(base,'selected.json'),repo);
   return {changed:true,revision:candidate.revision};
  }catch(e){
   try{await atomic(failed,{revision:candidate.revision,at:new Date().toISOString()})}finally{await activate(previous)}
   throw Error('Candidate failed; previous release activated');
  }
 }finally{await (await import('node:fs/promises')).rmdir(lock)}
}
// Generic foreground supervisor for Linux, Windows and Android. Use an OS supervisor
// to keep this process running. Config and workspace are outside version directories.
export async function supervise(baseArg,mode='portable',repo=repoDefault){
 const base=resolve(baseArg),state=join(base,'state');
 check(['portable','admin'].includes(mode),'Invalid mode');
 await privatePath(base,true);await privatePath(state,true);await privatePath(join(state,'.env'));await privatePath(join(state,'workspace'),true);
 if(mode==='admin')await privatePath(join(state,'admin-policy.json'));
 let child=null,stopping=false,active=null;
 const stopChild=async()=>{if(!child)return;const c=child;child=null;if(c.exitCode!==null||c.signalCode!==null)return;await new Promise(r=>{const timer=setTimeout(()=>c.kill('SIGKILL'),5000);c.once('close',()=>{clearTimeout(timer);r()});c.kill('SIGTERM')})};
 const activate=async release=>{
  await verifyAdmin(release.revision,release.directory,repo);await stopChild();
  if(stopping)throw Error('Supervisor stopping');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('ZP_')));
  Object.assign(env,{ZP_ADMIN_STATE_DIR:state,ZP_PORTABLE_WORKSPACE:join(state,'workspace'),ZP_PORTABLE_HISTORY_FILE:join(state,'native-job-history.json')});
  const c=spawn(process.execPath,['--env-file='+join(state,'.env'),join(release.directory,'src',mode+'-agent.mjs')],{cwd:release.directory,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  child=c;
  await new Promise((ok,fail)=>{
   let ready=false,buffer='';const timer=setTimeout(()=>fail(Error('Relay connection deadline')),30000);
   const clear=()=>clearTimeout(timer);
   c.stdout.on('data',b=>{process.stdout.write(b);buffer=(buffer+b.toString()).slice(-8192);if(!ready&&buffer.includes('ZeroPoint device agent connected')){ready=true;clear();ok()}});
   c.stderr.on('data',b=>process.stderr.write(b));
   c.once('error',e=>{clear();fail(e)});
   c.once('close',()=>{clear();if(!ready)fail(Error('Agent exited before connection'))});
  });
  active=release;
 };
 const stop=()=>{stopping=true;void stopChild()};
 process.once('SIGINT',stop);process.once('SIGTERM',stop);
 try{
  await activate(await currentRelease(base,repo));
  while(!stopping){
   try{await applyApproved(base,repo,activate)}catch(e){console.error('Update check: '+e.message)}
   if(!stopping&&(!child||child.exitCode!==null||child.signalCode!==null))await activate(active);
   for(let i=0;i<60&&!stopping;i++)await new Promise(r=>setTimeout(r,1000));
  }
 }finally{await stopChild();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [base,mode='portable']=process.argv.slice(2);
 if(!base)throw Error('Usage: node scripts/native-update.mjs PRIVATE_BASE [portable|admin]');
 await supervise(base,mode);
}
