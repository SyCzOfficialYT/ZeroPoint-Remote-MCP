import {spawnSync} from 'node:child_process';
import {mkdir,writeFile,access} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
const [targetArg,id,mode='portable']=process.argv.slice(2);
if(!['portable','admin'].includes(mode)||process.platform!=='linux'||!targetArg||!/^dev-[a-f0-9]{18}$/.test(id??''))throw Error('Usage: node scripts/autostart-linux.mjs INSTALL_DIRECTORY DEVICE_ID');
const target=resolve(targetArg),config=join(target,'.env'),agent=join(target,'src',mode==='admin'?'admin-agent.mjs':'portable-agent.mjs');
await access(config);await access(agent);
const quote=s=>'"'+s.replace(/[%]/g,'%%').replace(/[$]/g,'$$$$').replace(/["\\]/g,'\\$&')+'"';
for(const p of [target,process.execPath])if(/[\r\n\x00]/.test(p))throw Error('Invalid path');
const dir=join(homedir(),'.config','systemd','user'),name='zeropoint-'+id+'.service';
await mkdir(dir,{recursive:true,mode:0o700});
await writeFile(join(dir,name),['[Unit]','Description=ZeroPoint Remote Agent '+id,'[Service]','Type=simple','WorkingDirectory='+quote(target),'ExecStart='+[process.execPath,'--env-file='+config,agent].map(quote).join(' '),'Restart=on-failure','RestartSec=5','[Install]','WantedBy=default.target',''].join('\n'),{flag:'wx',mode:0o600});
for(const args of [['--user','daemon-reload'],['--user','enable','--now',name]]){
 const r=spawnSync('systemctl',args,{stdio:'inherit'});
 if(r.error||r.status!==0)throw Error('systemd setup failed; inspect '+name);
}
console.log('Agent enabled for user login.');
