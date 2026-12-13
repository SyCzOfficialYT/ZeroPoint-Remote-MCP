import { createWorkspace } from './workspace.mjs';
import { run } from './fixture-agent.mjs';

// Container deployment: mount only a dedicated workspace at /workspace.
if(!['readonly','write'].includes(process.env.ZP_WORKSPACE_MODE))throw Error('Explicit workspace mode required');
const backend=await createWorkspace('/workspace',{writable:process.env.ZP_WORKSPACE_MODE==='write'});
run(process.env,backend);
