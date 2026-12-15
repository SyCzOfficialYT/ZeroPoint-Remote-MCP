// P071: reusable Eve MCP adapter for an explicitly allowed read-only plan.
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {readFile,lstat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {secureUrl,validToolArguments} from '../src/security.mjs';
const fullName=/^[a-z][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,38}$/;
export async function executeEvePlan(client,plan,allowed,{allowWrites=false}={}){
  if(!(allowed instanceof Set)||allowed.size>100||[...allowed].some(n=>typeof n!=='string'||!fullName.test(n)))throw Error('Invalid local Eve tool allowlist');
  if(!Array.isArray(plan)||plan.length<1||plan.length>64)throw Error('Plan must contain one to sixty-four steps');
  for(const s of plan)if(!s||Object.keys(s).some(k=>!['name','arguments'].includes(k))||!allowed.has(s.name)||!validToolArguments(s.arguments)||Buffer.byteLength(JSON.stringify(s.arguments))>65536)throw Error('Plan contains an unapproved step');
  const catalog=await client.listTools();
  const byName=new Map(catalog.tools.map(t=>[t.name,t]));
  // Check all steps before executing any. No inferred or dynamically generated actions.
  for(const s of plan){const t=byName.get(s.name);if(!t)throw Error('Tool unavailable');if(!allowWrites&&(t.annotations?.readOnlyHint!==true||t.annotations?.destructiveHint!==false))throw Error('Tool not declared read-only')}
  const results=[];
  for(const step of plan){
    const result=await client.callTool({name:step.name,arguments:step.arguments});
    results.push({name:step.name,ok:!result.isError,result});
    if(result.isError)break;
  }
  return {completed:results.length,success:results.length===plan.length&&results.every(r=>r.ok),results};
}
export async function runEvePlan({url,token,plan,allowed,allowWrites=false}){
  const endpoint=secureUrl(url,'https:');
  if(endpoint.pathname!=='/mcp'||typeof token!=='string'||token.length<32||/\s/.test(token))throw Error('Valid MCP URL and local access token required');
  const client=new Client({name:'zeropoint-eve-adapter',version:'0.1.0'});
  const transport=new StreamableHTTPClientTransport(endpoint,{requestInit:{headers:{Authorization:'Bearer '+token}}});
  try{await client.connect(transport);return await executeEvePlan(client,plan,allowed,{allowWrites})}
  finally{await client.close().catch(()=>{})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const path=process.argv[2];if(!path)throw Error('Provide a local plan JSON file');
  const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.size>65536)throw Error('Invalid plan file');
  try{
    const plan=JSON.parse(await readFile(path,'utf8'));
    const allowed=new Set(JSON.parse(process.env.ZP_EVE_ALLOWED_TOOLS??'[]'));
    const r=await runEvePlan({url:process.env.ZP_EVE_MCP_URL,token:process.env.ZP_EVE_ACCESS_TOKEN,plan,allowed,allowWrites:process.env.ZP_EVE_ALLOW_WRITES==='enabled'});
    console.log(JSON.stringify(r));if(!r.success)process.exitCode=1;
  }catch{console.error('Eve plan rejected or failed; verify token, policy, and connectivity locally');process.exitCode=1}
}
