$ErrorActionPreference='Stop'
$report=[ordered]@{sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;timestamp=(Get-Date).ToString('o');os=(Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,LastBootUpTime);services=@(Get-Service | Select-Object Name,Status,StartType);processors=@(Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors)}
$report | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 (Join-Path $PSScriptRoot 'system-report.json')
