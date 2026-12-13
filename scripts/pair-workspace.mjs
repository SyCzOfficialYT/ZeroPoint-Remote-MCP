import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { DEVICE_ID, secureUrl, secret } from '../src/security.mjs';

const [id,origin,mode='readonly']=process.argv.slice(2);
assert.ok(DEVICE_ID.test(id||''),'Invalid device ID');
assert.ok(['readonly','write'].includes(mode),'Choose readonly or write');
const url=secureUrl(origin,'https:');
assert.equal(url.pathname,'/');
const file='.env.agent.'+id;
assert.ok(!existsSync(file),'Agent config already exists');
const admin=secret(process.env.ZP_ADMIN_TOKEN,'Admin token');
const base='http://127.0.0.1:8787';
async function request(action,body,authenticate=true){
  return fetch(base+'/api/enrollment/'+action,{method:'POST',
    headers:{'Content-Type':'application/json',...(authenticate?{Authorization:'Bearer '+admin}:{})},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
}
const issued=await request('issue',{id});
assert.equal(issued.status,200,'Pairing issue failed');
const {code}=await issued.json();
let redeemed=false;
try{
  const response=await request('redeem',{id,code},false);
  assert.equal(response.status,200,'Pairing redemption failed');
  redeemed=true;
  const data=await response.json();
  assert.equal(data.id,id);
  assert.match(data.token,/^[a-f0-9]{64}$/);
  writeFileSync(file,[
    'ZP_DEVICE_ID='+id,'ZP_DEVICE_TOKEN='+data.token,
    'ZP_GATEWAY=wss://'+url.host+'/device','ZP_WORKSPACE_MODE='+mode
  ].join('\n')+'\n',{mode:0o600,flag:'wx'});
  console.log('Workspace agent paired; credentials stored locally. Mode: '+mode);
}catch(e){
  if(redeemed) await request('revoke',{id}).catch(()=>{});
  throw e;
}
