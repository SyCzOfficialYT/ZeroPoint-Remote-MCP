import {readFile,lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {createAdminBackend} from './admin-engine.mjs';
import {run} from './fixture-agent.mjs';

const state=process.env.ZP_ADMIN_STATE_DIR?resolve(process.env.ZP_ADMIN_STATE_DIR):fileURLToPath(new URL('../',import.meta.url));
const stateInfo=await lstat(state);
if(!stateInfo.isDirectory()||stateInfo.isSymbolicLink())throw Error('Use a real private state directory');
if(process.platform!=='win32'&&process.env.ZP_ADMIN_STATE_DIR&&(stateInfo.mode&0o077)!==0)throw Error('Restrict state directory to owner (chmod 700)');
const path=join(state,'admin-policy.json');
const root=join(state,'workspace');
const info=await lstat(path);
if(!info.isFile()||info.isSymbolicLink()||info.size>32768)throw Error('Invalid local policy file');
if(process.platform!=='win32'&&(info.mode&0o077)!==0)throw Error('Restrict local policy to owner (chmod 600)');
const policy=JSON.parse(await readFile(path,'utf8'));
if(policy.jobHistory&&!process.env.ZP_ADMIN_STATE_DIR)throw Error('Explicit private state directory required for job history');
const backend=await createAdminBackend(root,policy,{historyPath:join(state,'job-history.json'),applicationAdapters:JSON.parse(process.env.ZP_APPLICATION_ADAPTERS??'{}')});
let relay;
function stop(){backend.close();relay?.stop()}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
console.log('ZeroPoint native administration agent; locally configured role '+(policy.role??'viewer'));
relay=run(process.env,backend);
