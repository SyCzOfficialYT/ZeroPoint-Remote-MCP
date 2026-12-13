import { createProcessBackend } from './process-engine.mjs';
import { run } from './fixture-agent.mjs';
if(process.env.ZP_PROCESS_MODE!=='diagnostic')throw Error('Explicit diagnostic profile required');
const backend=createProcessBackend();
process.once('SIGINT',()=>backend.close());
process.once('SIGTERM',()=>backend.close());
run(process.env,backend);
