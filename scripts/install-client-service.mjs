import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {homedir,userInfo} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DEVICE_ID} from '../src/security.mjs';
const id=process.argv[2];
if(!DEVICE_ID.test(id||''))throw Error('Usage: node scripts/install-client-service.mjs DEVICE_ID');
if(process.platform!=='linux')throw Error('Linux systemd user service required');
const root=fileURLToPath(new URL('../',import.meta.url));
const config=resolve('.env.agent.'+id);
const [base,mode]=process.argv.slice(3);
if(base&&(!['portable','admin'].includes(mode)||!existsSync(resolve(base,'selected.json'))))throw Error('Prepared native installation required');
if(!base&&!existsSync(config))throw Error('Pair client first');
const agentArgs=base?[resolve(root,'scripts/native-update.mjs'),resolve(base),mode]:['--env-file='+config,resolve(root,'src/agent.mjs')];
const quote=s=>'"'+s.replace(/[%$"\\\r\n]/g,c=>{if(c==='%'||c==='$')return c+c;if(c==='"'||c==='\\')return '\\'+c;throw Error('Invalid path');})+'"';
const dir=join(homedir(),'.config/systemd/user');
mkdirSync(dir,{recursive:true,mode:0o700});
const name='zeropoint-client-'+id+'.service';
const unit=['[Unit]','Description=ZeroPoint paired client '+id,'[Service]','Type=simple','WorkingDirectory='+quote(root),'ExecStart='+[process.execPath,...agentArgs].map(quote).join(' '),'Restart=always','RestartSec=5','[Install]','WantedBy=default.target',''].join('\n');
const linger=spawnSync('loginctl',['enable-linger',userInfo().username],{stdio:'inherit'});
if(linger.status!==0)throw Error('Boot persistence requires loginctl enable-linger for this user');
writeFileSync(join(dir,name),unit,{mode:0o600,flag:'wx'});
for(const args of [['--user','daemon-reload'],['--user','enable','--now',name]]){
 const r=spawnSync('systemctl',args,{stdio:'inherit'});
 if(r.status!==0)throw Error('systemctl failed; inspect '+name);
}
console.log('Installed '+name+' for current user.');
