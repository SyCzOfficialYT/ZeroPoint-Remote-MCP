import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DEVICE_ID} from '../src/security.mjs';
const id=process.argv[2];
if(process.platform!=='win32'||!DEVICE_ID.test(id||''))throw Error('Usage on Windows: node scripts/install-client-windows.mjs DEVICE_ID');
const root=fileURLToPath(new URL('../',import.meta.url));
const config=resolve('.env.agent.'+id);
const [base,mode]=process.argv.slice(3);
if(base&&(!['portable','admin'].includes(mode)||!existsSync(resolve(base,'selected.json'))))throw Error('Prepared native installation required');
if(!base&&!existsSync(config))throw Error('Pair client first');
const agentArgs=base?[resolve(root,'scripts/native-update.mjs'),resolve(base),mode]:['--env-file='+config,resolve(root,'src/agent.mjs')];
const ps=s=>"'"+s.replace(/'/g,"''")+"'";
const arg=s=>'"'+s.replace(/"/g,'\\"')+'"';
const command=[
 '$ErrorActionPreference="Stop"',
 '$name='+ps('ZeroPoint Client '+id),
 '$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
 'if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw "Task already exists"}',
 '$action=New-ScheduledTaskAction -Execute '+ps(process.execPath)+' -Argument '+ps(agentArgs.map(arg).join(' '))+' -WorkingDirectory '+ps(root),
 '$trigger=New-ScheduledTaskTrigger -AtStartup',
 '$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited',
 '$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)',
 'Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null',
 'Start-ScheduledTask -TaskName $name'
].join('; ');
const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{stdio:'inherit'});
if(r.status!==0)throw Error('Scheduled task installation failed');
console.log('Installed background startup task (no interactive login required).');
