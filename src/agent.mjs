// Default native launcher: the local mode and explicit tool allowlist are independent controls.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPortableBackend } from './portable-agent.mjs';
import { run } from './fixture-agent.mjs';
import { allowedTools, cleanTools, validToolArguments } from './security.mjs';

export async function createDefaultAgentBackend(env=process.env){
  const permitted=allowedTools(env.ZP_ALLOWED_TOOLS);
  if(!env.ZP_PORTABLE_WORKSPACE)throw Error('Set ZP_PORTABLE_WORKSPACE to a dedicated local directory');
  const mode=env.ZP_PORTABLE_MODE??'readonly',diagnostics=env.ZP_PORTABLE_DIAGNOSTICS??'disabled';
  if(!['enabled','disabled'].includes(diagnostics))throw Error('Invalid diagnostic setting');
  const backend=await createPortableBackend(resolve(env.ZP_PORTABLE_WORKSPACE),{mode,diagnostics:diagnostics==='enabled'});
  const catalog=cleanTools(backend.tools.filter(t=>permitted(t.name)));
  if(!catalog.size){backend.close();throw Error('No permitted native tools available; review the local allowlist');}
  const fail=text=>({isError:true,content:[{type:'text',text}]});
  return {tools:[...catalog.values()],async execute(name,args){
    if(!catalog.has(name))return fail('Tool not allowed on this device');
    if(!validToolArguments(args))return fail('Invalid tool arguments');
    return backend.execute(name,args);
  },close:()=>backend.close()};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const backend=await createDefaultAgentBackend();
  try{
    run(process.env,backend);
    process.once('SIGINT',()=>backend.close());
    process.once('SIGTERM',()=>backend.close());
    console.log('ZeroPoint native scoped agent ('+backend.tools.length+' permitted tools)');
  }catch(e){backend.close();throw e;}
}
