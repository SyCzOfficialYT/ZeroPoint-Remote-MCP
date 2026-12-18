param(
 [Parameter(Mandatory=$true)][string]$Directory,
 [Parameter(Mandatory=$true)][ValidatePattern('^dev-[a-f0-9]{18}$')][string]$DeviceId,
 [ValidateSet('portable','admin')][string]$Mode='portable'
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $Directory).Path
$node=(Get-Command node.exe -ErrorAction Stop).Source
$config=Join-Path $root '.env'
$agent=Join-Path $root ('src\'+$Mode+'-agent.mjs')
foreach($p in @($config,$agent)){
 if(-not (Test-Path -LiteralPath $p -PathType Leaf)){throw "Missing file: $p"}
}
$name="ZeroPoint-$DeviceId"
if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw 'Task already exists'}
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute $node -Argument ('--env-file="{0}" "{1}"' -f $config,$agent) -WorkingDirectory $root
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host "Agent task registered: $name"
