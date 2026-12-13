import {readFile,lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createAdminBackend} from './admin-engine.mjs';
import {run} from './fixture-agent.mjs';

const path=fileURLToPath(new URL('../admin-policy.json',import.meta.url));
const root=fileURLToPath(new URL('../workspace/',import.meta.url));
const info=await lstat(path);
if(!info.isFile()||info.isSymbolicLink()||info.size>32768)throw Error('Invalid local policy file');
if(process.platform!=='win32'&&(info.mode&0o077)!==0)throw Error('Restrict local policy to owner (chmod 600)');
const policy=JSON.parse(await readFile(path,'utf8'));
const backend=await createAdminBackend(root,policy);
let relay;
function stop(){backend.close();relay?.stop()}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
console.log('ZeroPoint native administration agent; locally configured role '+(policy.role??'viewer'));
relay=run(process.env,backend);
