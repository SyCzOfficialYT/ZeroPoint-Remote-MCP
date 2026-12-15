// Create a fresh native bundle; never overwrite an existing installation.
import {spawnSync} from 'node:child_process';
import {copyFile,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const [targetArg,mode='portable',flag]=process.argv.slice(2);
if(!targetArg||!['portable','admin'].includes(mode)||!['linux','win32','android'].includes(process.platform)||(flag!==undefined&&flag!=='--prepare-only'))throw Error('Usage: node scripts/install-universal.mjs NEW_DIRECTORY [portable|admin] [--prepare-only]');
const [major,minor]=process.versions.node.split('.').map(Number);
if(major<22||(major===22&&minor<12))throw Error('Node.js >=22.12 required');
const repo=fileURLToPath(new URL('../',import.meta.url)),target=resolve(targetArg);
function run(exe,args,opts={}){
 const r=spawnSync(exe,args,{stdio:'inherit',...opts});
 if(r.error||r.status!==0)throw Error('Local command failed: '+exe);
}
run(process.execPath,[join(repo,'scripts','prepare-native.mjs'),target]);
if(mode==='admin'){
 const files=['src/admin-engine.mjs','src/admin-agent.mjs','admin-policy.example.json'];
 let sums=await readFile(join(target,'SHA256SUMS'),'utf8');
 for(const p of files){await copyFile(join(repo,p),join(target,p));sums+=createHash('sha256').update(await readFile(join(target,p))).digest('hex')+'  '+p+String.fromCharCode(10);}
 await writeFile(join(target,'SHA256SUMS'),sums);
}
if(flag!=='--prepare-only'){
 const win=process.platform==='win32',npm=win?'npm.cmd':'npm';
 run(npm,['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:target,shell:win});
 run(npm,['audit','--omit=dev','--audit-level=high'],{cwd:target,shell:win});
}
console.log(JSON.stringify({platform:process.platform,arch:process.arch,mode,prepared:true,dependenciesInstalled:flag!=='--prepare-only',directory:target}));
console.log('Use an existing enrolled device configuration or pair locally. No credentials copied.');
console.log('Launch: node --env-file=PATH_TO_PRIVATE_CONFIG src/'+(mode==='admin'?'admin-agent':'portable-agent')+'.mjs');
