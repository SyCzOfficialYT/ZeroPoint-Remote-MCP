import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DEVICE_ID} from '../src/security.mjs';
const id=process.argv[2];
if(process.platform!=='win32'||!DEVICE_ID.test(id||''))throw Error('Usage on Windows: node scripts/install-client-windows.mjs DEVICE_ID');
const root=fileURLToPath(new URL('../',import.meta.url));
const config=resolve('.env.agent.'+id);
if(!existsSync(config))throw Error('Pair client first');
const ps=s=>"'"+s.replace(/'/g,"''")+"'";
const arg=s=>'"'+s.replace(/"/g,'\\"')+'"';
const command=[
 '$ErrorActionPreference="Stop"',
 '$name='+ps('ZeroPoint Client '+id),
 '$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
 'if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw "Task already exists"}',
 '$action=New-ScheduledTaskAction -Execute '+ps(process.execPath)+' -Argument '+ps(arg('--env-file='+config)+' '+arg(resolve(root,'src/agent.mjs')))+' -WorkingDirectory '+ps(root),
 '$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user',
 '$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
 '$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)',
 'Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null',
 'Start-ScheduledTask -TaskName $name'
].join('; ');
const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{stdio:'inherit'});
if(r.status!==0)throw Error('Scheduled task installation failed');
console.log('Installed current-user logon task.');
