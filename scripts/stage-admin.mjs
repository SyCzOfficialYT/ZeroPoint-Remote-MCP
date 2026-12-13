// P070: stage and verify a release from an explicitly trusted, full Git commit.
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile,readFile,lstat,rename,unlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
const files=['src/fixture-agent.mjs','src/security.mjs','src/workspace.mjs','src/process-engine.mjs','src/portable-agent.mjs','src/admin-engine.mjs','src/admin-agent.mjs','gateway/package.json','gateway/package-lock.json','admin-policy.example.json'];
const installedName=p=>p.startsWith('gateway/')?p.slice(8):p;
const hash=b=>createHash('sha256').update(b).digest('hex');
const repository=fileURLToPath(new URL('../',import.meta.url));
function gitFile(repo,revision,path){return execFileSync('git',['show',revision+':'+path],{cwd:repo,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']})}
function trustedRevision(revision,repo){
  if(typeof revision!=='string'||!/^[a-f0-9]{40}$/.test(revision))throw Error('Use an explicitly trusted full Git commit SHA');
  const resolved=execFileSync('git',['rev-parse','--verify',revision+'^{commit}'],{cwd:repo,encoding:'utf8'}).trim();
  if(resolved!==revision)throw Error('Revision mismatch');
}
export async function stageAdmin(revision,target,repo=repository){
  trustedRevision(revision,repo);
  // Read trusted blobs before making a new directory. No checkout or deployment mutation.
  const blobs=files.map(p=>[installedName(p),gitFile(repo,revision,p)]);
  await mkdir(target,{mode:0o700});
  await mkdir(join(target,'src'),{mode:0o700});
  await mkdir(join(target,'workspace'),{mode:0o700});
  for(const [path,b] of blobs)await writeFile(join(target,path),b,{flag:'wx',mode:0o600});
  await writeFile(join(target,'RELEASE.json'),JSON.stringify({revision,files:Object.fromEntries(blobs.map(([p,b])=>[p,hash(b)]))},null,2)+'\n',{flag:'wx',mode:0o600});
  await writeFile(join(target,'.gitignore'),'.env\n.env.*\nadmin-policy.json\nworkspace/\nnode_modules/\n',{flag:'wx',mode:0o600});
  return verifyAdmin(revision,target,repo);
}
export async function verifyAdmin(revision,target,repo=repository){
  trustedRevision(revision,repo);
  for(const p of [target,join(target,'src')]){const s=await lstat(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe release directory')}
  const release=JSON.parse(await readFile(join(target,'RELEASE.json'),'utf8'));
  if(release.revision!==revision||Object.keys(release.files).length!==files.length)throw Error('Invalid release manifest');
  for(const source of files){
    const p=installedName(source),local=join(target,p),s=await lstat(local);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8*1024*1024)throw Error('Unsafe release file');
    const expected=hash(gitFile(repo,revision,source));
    if(hash(await readFile(local))!==expected||release.files[p]!==expected)throw Error('Release integrity failed: '+p);
  }
  return {revision,verifiedFiles:files.length};
}
// Local selection only, not a remote update endpoint. Previous release directories remain intact.
export async function selectAdmin(revision,target,selection,repo=repository){
  const verified=await verifyAdmin(revision,target,repo);
  const selected={...verified,directory:resolve(target)};
  const temp=selection+'.'+randomBytes(8).toString('hex')+'.tmp';
  try{await writeFile(temp,JSON.stringify(selected)+'\n',{flag:'wx',mode:0o600});await rename(temp,selection)}
  finally{await unlink(temp).catch(()=>{})}
  return selected;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [action,revision,target,selection]=process.argv.slice(2);
  if(!['stage','verify','select'].includes(action)||!target||(action==='select'&&!selection))throw Error('Usage: node scripts/stage-admin.mjs stage|verify FULL_COMMIT DIRECTORY; select FULL_COMMIT DIRECTORY POINTER');
  console.log(JSON.stringify(action==='select'?await selectAdmin(revision,resolve(target),resolve(selection)):await (action==='stage'?stageAdmin:verifyAdmin)(revision,resolve(target))));
}
