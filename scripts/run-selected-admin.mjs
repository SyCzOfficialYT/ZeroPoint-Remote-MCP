// Launch only a locally selected and verified release; state survives release selection.
import {spawn} from 'node:child_process';
import {readFile,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {verifyAdmin} from './stage-admin.mjs';
const [pointer,stateArg]=process.argv.slice(2);
if(!pointer||!stateArg)throw Error('Usage: run-selected-admin.mjs POINTER_JSON PRIVATE_STATE_DIRECTORY');
const state=resolve(stateArg);
async function privatePath(p,directory=false){
  const s=await lstat(p);
  if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile())||(!directory&&s.nlink!==1)||(process.platform!=='win32'&&(s.mode&0o077)!==0))throw Error('Private local path required');
}
await privatePath(pointer);
await privatePath(state,true);
await privatePath(join(state,'workspace'),true);
await privatePath(join(state,'.env'));
await privatePath(join(state,'admin-policy.json'));
const selected=JSON.parse(await readFile(pointer,'utf8'));
await verifyAdmin(selected.revision,selected.directory);
const child=spawn(process.execPath,['--env-file='+join(state,'.env'),join(selected.directory,'src/admin-agent.mjs')],{
  shell:false,cwd:selected.directory,stdio:'inherit',env:{...process.env,ZP_ADMIN_STATE_DIR:state}
});
const stop=()=>child.kill('SIGTERM');
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
child.once('error',()=>{console.error('Selected release could not start');process.exitCode=1});
child.once('close',code=>{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.exitCode=code??1});
