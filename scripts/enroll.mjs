import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEVICE_ID, secureUrl, allowedTools } from '../src/security.mjs';
const [action,id,rawUrl,toolList='read_file,list_directory,get_file_info']=process.argv.slice(2);
if(!['add','revoke'].includes(action)||!DEVICE_ID.test(id||'')){
  console.error('Usage: node scripts/enroll.mjs add DEVICE_ID https://gateway.example.com [comma-separated-tools]\n       node scripts/enroll.mjs revoke DEVICE_ID');
  process.exit(1);
}
const config=resolve('.devices.local.json');
const map=existsSync(config)?JSON.parse(readFileSync(config,'utf8')):{};
if(!map||Array.isArray(map)||typeof map!=='object')throw Error('Invalid local device registry');
if(action==='add'){
  if(Object.hasOwn(map,id))throw Error('Device exists; revoke before enrolling again');
  const url=secureUrl(rawUrl,'https:');
  if(url.pathname!=='/')throw Error('Use the gateway origin without a path');
  allowedTools(toolList);
  const agentFile=resolve('.env.agent.'+id);
  if(existsSync(agentFile))throw Error('Agent config already exists; move it before enrolling again');
  const token=randomBytes(32).toString('hex');
  const body=['ZP_DEVICE_ID='+id,'ZP_DEVICE_TOKEN='+token,'ZP_GATEWAY=wss://'+url.host+'/device','ZP_ALLOWED_TOOLS='+toolList].join('\n')+'\n';
  writeFileSync(agentFile,body,{mode:0o600,flag:'wx'});
  map[id]=token;
  writeFileSync(config,JSON.stringify(map,null,2)+'\n',{mode:0o600});
  console.log('Created private agent configuration: '+agentFile);
}else{
  if(!Object.hasOwn(map,id))throw Error('Device is not enrolled');
  delete map[id];writeFileSync(config,JSON.stringify(map,null,2)+'\n',{mode:0o600});
  console.log('Device removed from local registry. Remove obsolete agent config manually.');
}
console.log('Update ZP_DEVICES in the gateway environment from .devices.local.json and restart gateway to apply. Never share this registry or commit it.');
