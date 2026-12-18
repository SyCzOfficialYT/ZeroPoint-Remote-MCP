import {writeFile,access} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
const [origin,id,target]=process.argv.slice(2);
if(!origin||!target||!/^dev-[a-f0-9]{18}$/.test(id??''))throw Error('Usage: node scripts/pair-native.mjs HTTPS_GATEWAY DEVICE_ID INSTALL_DIRECTORY');
const url=new URL(origin);
if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('HTTPS gateway origin required');
const directory=resolve(target),config=join(directory,'.env');
await access(join(directory,'src','portable-agent.mjs'));
try{await access(config);throw Error('Existing configuration');}catch(e){if(e.code!=='ENOENT')throw e;}
const rl=createInterface({input:stdin,output:stdout});
let code;try{code=(await rl.question('One-time enrollment code: ')).trim();}finally{rl.close();}
if(!/^[a-f0-9]{64}$/.test(code))throw Error('Invalid enrollment code');
const response=await fetch(new URL('/api/enrollment/redeem',url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,code}),redirect:'error',signal:AbortSignal.timeout(15000)});
if(!response.ok)throw Error('Enrollment failed: HTTP '+response.status);
const result=await response.json();
if(result.id!==id||!/^[a-f0-9]{64}$/.test(result.token??''))throw Error('Invalid enrollment response');
await writeFile(config,['ZP_DEVICE_ID='+id,'ZP_DEVICE_TOKEN='+result.token,'ZP_GATEWAY=wss://'+url.host+'/device'].join('\n')+'\n',{mode:0o600,flag:'wx'});
console.log('Device paired. Configuration saved locally.');
