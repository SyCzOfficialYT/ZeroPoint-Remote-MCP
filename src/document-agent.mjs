import { createDocumentBackend } from './document-engine.mjs';
import { run } from './fixture-agent.mjs';
if(!['readonly','write'].includes(process.env.ZP_DOCUMENT_MODE))throw Error('Explicit document mode required');
run(process.env,createDocumentBackend({writable:process.env.ZP_DOCUMENT_MODE==='write'}));
