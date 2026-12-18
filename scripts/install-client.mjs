import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {spawnSync} from 'node:child_process';
import {mkdirSync,appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEVICE_ID,secureUrl} from '../src/security.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const rl=createInterface({input:stdin,output:stdout});
let gateway,id,workspace;
try{
 gateway=secureUrl((await rl.question('Gateway HTTPS URL: ')).trim(),'https:');
 if(gateway.pathname!=='/')throw Error('Use gateway origin only');
 id=(await rl.question('Device ID from administrator: ')).trim();
 if(!DEVICE_ID.test(id))throw Error('Invalid device ID');
 workspace=resolve((await rl.question('Dedicated workspace [./zeropoint-workspace]: ')).trim()||'zeropoint-workspace');
 if(/[\r\n"\\]/.test(workspace))throw Error('Unsupported workspace path');
}finally{rl.close();}
mkdirSync(workspace,{recursive:true,mode:0o700});
const pair=spawnSync(process.execPath,[resolve(root,'scripts/pair.mjs'),gateway.origin,id],{stdio:'inherit'});
if(pair.status!==0)throw Error('Pairing failed');
const config=resolve('.env.agent.'+id);
appendFileSync(config,'ZP_PORTABLE_WORKSPACE="'+workspace+'"\n');
console.log('Client paired. Starting read-only workspace agent. Ctrl+C stops it.');
const agent=spawnSync(process.execPath,['--env-file='+config,resolve(root,'src/agent.mjs')],{stdio:'inherit',cwd:root});
process.exitCode=agent.status??1;
