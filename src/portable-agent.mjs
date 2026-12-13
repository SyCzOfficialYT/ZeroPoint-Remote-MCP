// P061: portable native agent. Dedicated local workspace, no general shell.
import { createWorkspace } from './workspace.mjs';
import { createProcessBackend } from './process-engine.mjs';
import { run } from './fixture-agent.mjs';
import { platform, arch } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export async function createPortableBackend(root,{mode='readonly',diagnostics=false}={}){
  if(!['readonly','write'].includes(mode))throw Error('Invalid portable workspace mode');
  if(typeof diagnostics!=='boolean')throw Error('Invalid diagnostic setting');
  const workspace=await createWorkspace(root,{writable:mode==='write'});
  const processBackend=diagnostics?createProcessBackend():null;
  const info={name:'portable_info',description:'Describe this native portable agent and its explicitly enabled features.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
  const processTools=(processBackend?.tools??[]).map(t=>({...t,
    description:t.name==='start_process'?'Start a fixed diagnostic profile under the local agent account. No arbitrary commands.':
      t.name==='runtime_info'?'Show local runtime platform and OS-reported memory.':t.description}));
  const tools=[info,...workspace.tools,...processTools];
  const files=new Set(workspace.tools.map(t=>t.name));
  const processes=new Set(processTools.map(t=>t.name));
  const fail=text=>({isError:true,content:[{type:'text',text}]});
  return {tools,async execute(name,args){
    if(name==='portable_info'){
      if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)return fail('No arguments accepted');
      return {content:[{type:'text',text:JSON.stringify({engine:'0.5',platform:platform(),arch:arch(),node:process.version,mode,diagnostics,scope:'dedicated workspace; local account, not container isolation'})}]};
    }
    if(files.has(name))return workspace.execute(name,args);
    if(processes.has(name))return processBackend.execute(name,args);
    return fail('Tool unavailable');
  },close(){processBackend?.close();}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const mode=process.env.ZP_PORTABLE_MODE??'readonly';
  const diagnostics=process.env.ZP_PORTABLE_DIAGNOSTICS??'disabled';
  if(!['enabled','disabled'].includes(diagnostics))throw Error('Invalid diagnostic setting');
  const root=fileURLToPath(new URL('../workspace/',import.meta.url));
  const backend=await createPortableBackend(root,{mode,diagnostics:diagnostics==='enabled'});
  process.once('SIGINT',()=>backend.close());
  process.once('SIGTERM',()=>backend.close());
  console.log('ZeroPoint portable agent: '+mode+', diagnostics '+diagnostics);
  run(process.env,backend);
}
