import { secureUrl } from '../src/security.mjs';
const origin=secureUrl(process.env.ZP_PUBLIC_URL,'https:').origin;
const token=process.env.ZP_ADMIN_TOKEN||process.env.ZP_CLIENT_TOKEN;
async function request(path,auth=false){
  const r=await fetch(origin+path,{headers:auth&&token?{Authorization:'Bearer '+token}:{},redirect:'error',signal:AbortSignal.timeout(10000)});
  return r;
}
const health=await request('/health');if(!health.ok)throw Error('HTTPS gateway health check failed: HTTP '+health.status);
const denied=await request('/api/status');if(denied.status!==401)throw Error('Unauthenticated status must be rejected');
console.log('PASS: HTTPS health and unauthorized-access rejection');
if(token){
  const status=await request('/api/status',true);if(!status.ok)throw Error('Authenticated status check failed: HTTP '+status.status);
  const data=await status.json();if(data.monthlyQuota!==null)throw Error('Unexpected usage quota');
  console.log('PASS: authenticated status, '+data.devices.length+' enrolled device(s), '+data.devices.filter(d=>d.online).length+' online');
}else console.log('SKIP: authenticated status (no local token configured)');
if(process.env.ZP_OAUTH_ISSUER){
  const r=await request('/.well-known/oauth-protected-resource/mcp');
  if(!r.ok)throw Error('OAuth resource metadata unavailable');
  const data=await r.json();
  if(data.resource!==origin+'/mcp'||!data.authorization_servers.includes(process.env.ZP_OAUTH_ISSUER))throw Error('OAuth resource metadata mismatch');
  console.log('PASS: OAuth resource discovery');
}
console.log('Preflight only: does not prove live ChatGPT authorization or remote tool execution.');
