// Independent pinned MCP client bundle, never copies local credential files.
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {installDeps} from './native-update.mjs';
const repoDefault=fileURLToPath(new URL('../',import.meta.url));
export async function prepareClient(revision,target,repo=repoDefault,{install=installDeps}={}){
 if(!/^[a-f0-9]{40}$/.test(revision)||execFileSync('git',['rev-parse','--verify',revision+'^{commit}'],{cwd:repo,encoding:'utf8'}).trim()!==revision)throw Error('Use an explicitly trusted full commit SHA');
 target=resolve(target);
 const paths=['src/security.mjs','scripts/eve-adapter.mjs','scripts/eve-zeropoint.py','scripts/eve-natural-plan.py','scripts/eve-work-route.py','scripts/eve-workflow.py','scripts/eve-application-catalog.py','scripts/admin-client.mjs','scripts/live-view.mjs','gateway/package.json','gateway/package-lock.json'];
 const blobs=paths.map(p=>[p.startsWith('gateway/')?p.slice(8):p,execFileSync('git',['show',revision+':'+p],{cwd:repo,maxBuffer:8*1024*1024})]);
 await mkdir(target,{mode:0o700});await mkdir(join(target,'src'),{mode:0o700});await mkdir(join(target,'scripts'),{mode:0o700});
 const hashes={};
 for(const [p,b] of blobs){await writeFile(join(target,p),b,{mode:0o600,flag:'wx'});hashes[p]=createHash('sha256').update(b).digest('hex')}
 await install(target);
 for(const [p,h] of Object.entries(hashes))if(createHash('sha256').update(await readFile(join(target,p))).digest('hex')!==h)throw Error('Client file changed: '+p);
 await writeFile(join(target,'RELEASE.json'),JSON.stringify({revision,files:hashes})+'\n',{mode:0o600,flag:'wx'});
 return {revision,target,files:paths.length};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [revision,target]=process.argv.slice(2);
 if(!target)throw Error('Usage: node scripts/prepare-client.mjs FULL_COMMIT NEW_DIRECTORY');
 console.log(JSON.stringify(await prepareClient(revision,target)));
}
