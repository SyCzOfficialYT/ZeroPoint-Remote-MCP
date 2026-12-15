// Prepare an independent native install from a locally trusted commit and paired credential file.
import {readFile,lstat,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseEnv} from 'node:util';
import {stageAdmin,selectAdmin} from './stage-admin.mjs';
import {installDeps} from './native-update.mjs';
import {DEVICE_ID,secureUrl,secret} from '../src/security.mjs';
const repoDefault=fileURLToPath(new URL('../',import.meta.url));
export async function bootstrap({base,revision,mode,config,policy,repo=repoDefault,install=installDeps}){
 base=resolve(base);
 if(!['portable','admin'].includes(mode))throw Error('Choose portable or admin');
 const s=await lstat(config);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>32768||(process.platform!=='win32'&&(s.mode&0o077)!==0))throw Error('Private paired configuration required');
 const env=parseEnv(await readFile(config,'utf8'));
 if(!DEVICE_ID.test(env.ZP_DEVICE_ID||''))throw Error('Invalid device ID');
 secret(env.ZP_DEVICE_TOKEN,'Device token');
 if(secureUrl(env.ZP_GATEWAY,'wss:').pathname!=='/device')throw Error('Expected /device');
 // Copy only the native agent settings, not unrelated credentials or state overrides.
 const keys=['ZP_DEVICE_ID','ZP_DEVICE_TOKEN','ZP_GATEWAY','ZP_PORTABLE_MODE','ZP_PORTABLE_DIAGNOSTICS','ZP_PORTABLE_TERMINAL','ZP_APPLICATION_ADAPTERS'];
 const lines=[];
 for(const k of keys)if(env[k]!==undefined){
  if(/[\r\n\0]/.test(env[k]))throw Error('Multiline settings unsupported');
  const value=env[k],q=value.includes("'")?'"':"'";
  if(value.includes(q))throw Error('Configuration cannot be encoded without ambiguity');
  const line=k+'='+q+value+q;if(parseEnv(line)[k]!==value)throw Error('Configuration encoding mismatch');lines.push(line);
 }
 if(mode==='portable'&&env.ZP_PORTABLE_TERMINAL==='enabled'&&env.ZP_PORTABLE_MODE!=='write')throw Error('Native terminal requires local write mode');
 let localPolicy={role:'viewer'};
 if(mode==='admin'&&policy){
  const ps=await lstat(policy);if(!ps.isFile()||ps.isSymbolicLink()||ps.size>32768)throw Error('Invalid policy file');
  localPolicy=JSON.parse(await readFile(policy,'utf8'));
 }
 await mkdir(base,{mode:0o700});
 const dir=join(base,'release-'+revision),state=join(base,'state');
 await mkdir(state,{mode:0o700});await mkdir(join(state,'workspace'),{mode:0o700});
 await stageAdmin(revision,dir,repo);await install(dir);
 if(mode==='admin'){const {normalizePolicy}=await import(pathToFileURL(join(dir,'src','admin-engine.mjs')));normalizePolicy(localPolicy);}
 await writeFile(join(state,'.env'),lines.join('\n')+'\n',{mode:0o600,flag:'wx'});
 if(mode==='admin')await writeFile(join(state,'admin-policy.json'),JSON.stringify(localPolicy,null,2)+'\n',{mode:0o600,flag:'wx'});
 await selectAdmin(revision,dir,join(base,'selected.json'),repo);
 await writeFile(join(base,'approved.json'),JSON.stringify({revision})+'\n',{mode:0o600,flag:'wx'});
 return {base,revision,mode,prepared:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [base,revision,mode,config,policy]=process.argv.slice(2);
 if(!base||!revision||!mode||!config)throw Error('Usage: node scripts/bootstrap-native.mjs NEW_BASE FULL_COMMIT portable|admin PRIVATE_AGENT_ENV [LOCAL_ADMIN_POLICY]');
 console.log(JSON.stringify(await bootstrap({base,revision,mode,config,policy})));
 console.log('Start: node scripts/native-update.mjs PRIVATE_BASE '+mode);
}
