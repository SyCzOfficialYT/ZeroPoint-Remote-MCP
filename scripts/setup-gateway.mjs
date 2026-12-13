import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { secureUrl } from '../src/security.mjs';

export function gatewayConfig(rawOrigin,mode='docker'){
  const url=secureUrl(rawOrigin,'https:');
  if(url.pathname!=='/')throw Error('Use an HTTPS origin without a path');
  if(!['docker','native'].includes(mode))throw Error('Choose docker or native');
  const admin=randomBytes(32).toString('hex'),client=randomBytes(32).toString('hex');
  const state=mode==='docker'?'/app/state':'.state';
  return [
    'ZP_PUBLIC_URL='+url.origin,
    'ZP_BIND=127.0.0.1',
    'ZP_PORT=8787',
    'ZP_DEVICES={}',
    'ZP_CLIENT_TOKEN='+client,
    'ZP_ADMIN_TOKEN='+admin,
    'ZP_ENROLLMENT_FILE='+state+'/registry.json',
    'ZP_METRICS_FILE='+state+'/metrics.json',
    ''
  ].join('\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [origin,mode='docker']=process.argv.slice(2);
  if(!origin)throw Error('Usage: node scripts/setup-gateway.mjs https://YOUR-HOST [docker|native]');
  if(existsSync('.env'))throw Error('Refusing to overwrite existing .env');
  const config=gatewayConfig(origin,mode);
  if(mode==='native')mkdirSync('.state',{recursive:true,mode:0o700});
  writeFileSync('.env',config,{mode:0o600,flag:'wx'});
  console.log('Created private .env with separate client and administrator tokens. No credentials printed.');
  console.log('Review TLS reverse proxy and identity-provider configuration before exposing this gateway.');
}
