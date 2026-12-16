# Restore only non-secret path variables deliberately removed from the profile environment.
$env:LOCALAPPDATA=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$env:USERPROFILE=Split-Path (Split-Path $env:LOCALAPPDATA -Parent) -Parent
$ErrorActionPreference='Stop'
$Host.UI.RawUI.WindowTitle='EVE Guided Desktop Runner'
$base='http://127.0.0.1:18765/api/desktop/'
$exe='C:\Program Files\Adobe\Adobe Premiere Pro 2025\Adobe Premiere Pro.exe'
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class EveDesktop { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e); }'
function Request-Eve($route,$data){
 Invoke-RestMethod -Uri ($base+$route) -Method Post -ContentType 'application/json' -Body ($data|ConvertTo-Json -Compress) -TimeoutSec 5
}
function Update-Eve($id,$step,$detail){
 $detail=[string]$detail
 if($detail.Length -gt 500){$detail=$detail.Substring(0,500)}
 Write-Host ('['+(Get-Date -Format HH:mm:ss)+'] '+$step+' | '+$detail)
 $r=Request-Eve 'update' @{job_id=$id;step=$step;detail=$detail}
 if(!$r.ok){throw 'Core did not acknowledge step'}
}
function Find-Premiere {
 @(Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $exe -and $_.MainWindowHandle -ne 0})|Select-Object -First 1
}
function Show-Premiere($id,$openProject=$false){
 if(!(Test-Path -LiteralPath $exe)){throw 'Premiere Pro 2025 ist nicht installiert.'}
 $p=Find-Premiere
 $alreadyOpen=[bool]$p
 if(!$p){
  $existing=Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $exe}
  if($existing){Update-Eve $id 'waiting' 'Premiere laeuft bereits; warte auf das Hauptfenster.'}
  else{Update-Eve $id 'waiting' 'Premiere ist noch nicht geoeffnet; starte die Anwendung.';Start-Process -FilePath $exe|Out-Null}
  $until=(Get-Date).AddSeconds(75)
  while(!$p -and (Get-Date) -lt $until){Start-Sleep -Milliseconds 1000;$p=Find-Premiere}
 }
 if(!$p){throw 'Kein sichtbares Premiere-Pro-2025-Fenster gefunden.'}
 $h=[IntPtr]$p.MainWindowHandle
 $note=if($alreadyOpen){'Premiere ist bereits geoeffnet; kein Neustart.'}else{'Premiere wurde gestartet.'}
 Update-Eve $id 'focus' ($note+' PID '+$p.Id+'.')
 if([EveDesktop]::GetForegroundWindow() -ne $h){
  if([EveDesktop]::IsIconic($h)){[void][EveDesktop]::ShowWindowAsync($h,9)}
  $shell=New-Object -ComObject WScript.Shell
  [void]$shell.AppActivate($p.Id)
  [void][EveDesktop]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 500
 }
 if([EveDesktop]::GetForegroundWindow() -ne $h){
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $targets=@()
  $root=[Windows.Automation.AutomationElement]::RootElement
  foreach($bar in $root.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)){
   if($bar.Current.ClassName -notmatch '^Shell_.*TrayWnd$'){continue}
   $targets+=@($bar.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)|Where-Object {$_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $_.Current.Name -match '^Adobe Premiere Pro 2025(?: - .*)?$' -and !$_.Current.IsOffscreen -and $_.Current.IsEnabled})
  }
  if($targets.Count -eq 1){
   $a=$targets[0];$r=$a.Current.BoundingRectangle
   $x=[int]($r.X+$r.Width/2);$y=[int]($r.Y+$r.Height/2)
   $at=[Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
   if($at.Current.Name -eq $a.Current.Name -and $r.Width -gt 0 -and $r.Height -gt 0){
    [void][EveDesktop]::SetCursorPos($x,$y)
    [EveDesktop]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
    [EveDesktop]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    Start-Sleep -Milliseconds 800
   }
  }
 }
 $p.Refresh();$h=[IntPtr]$p.MainWindowHandle
 if([EveDesktop]::GetForegroundWindow() -ne $h){throw ($note+' Fenster nicht im Vordergrund; keine weiteren Aktionen ausgefuehrt.')}
 Update-Eve $id 'inspect' 'Vorhandenes Premiere-Fenster ist nachweislich im Vordergrund.'
 $title=$p.MainWindowTitle
 if([string]::IsNullOrWhiteSpace($title)){throw 'Fenstertitel nicht lesbar.'}
 if($openProject){Open-EveProject $id $p;return}
 Update-Eve $id 'done' ($note+' Fenster: '+$title+'. Timeline und Schnitt noch nicht verifiziert.')
}

function Open-EveProject($id,$p){
 $project=Join-Path $env:USERPROFILE 'Documents\Adobe\Premiere Pro\14.0\EVE1.0.prproj'
 if(!(Test-Path -LiteralPath $project -PathType Leaf)){throw 'EVE1.0.prproj fehlt.'}
 $p.Refresh()
 if($p.MainWindowTitle -match 'EVE1\.0'){Update-Eve $id 'done' 'EVE1.0 ist bereits geladen; kein erneutes Oeffnen.';return}
 $h=[IntPtr]$p.MainWindowHandle
 if([EveDesktop]::GetForegroundWindow() -ne $h){throw 'Premiere nicht im Vordergrund; keine Tastatureingabe.'}
 Update-Eve $id 'inspect' 'EVE1.0 wurde gefunden. Oeffne den vorhandenen Projektstand.'
 Add-Type -AssemblyName UIAutomationClient
 Add-Type -AssemblyName UIAutomationTypes
 $shell=New-Object -ComObject WScript.Shell
 $shell.SendKeys('^o')
 $until=(Get-Date).AddSeconds(8);$dialog=$null
 while((Get-Date) -lt $until -and !$dialog){
  Start-Sleep -Milliseconds 300
  $fg=[EveDesktop]::GetForegroundWindow()
  if($fg -ne [IntPtr]::Zero){
   $w=[Windows.Automation.AutomationElement]::FromHandle($fg)
   if($w.Current.ProcessId -eq $p.Id -and $w.Current.Name -match '^(Open|Open Project|.ffnen|Projekt .ffnen)$'){$dialog=$w}
  }
 }
 if(!$dialog){throw 'Projekt-Oeffnen-Dialog nicht eindeutig erkannt; keine blinde Eingabe.'}
 $controls=$dialog.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
 $edit=$controls|Where-Object {$_.Current.ControlType -eq [Windows.Automation.ControlType]::Edit -and ($_.Current.AutomationId -eq '1148' -or $_.Current.Name -match '^Dateiname:?$|^File name:?$') -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen}|Select-Object -First 1
 $btn=$controls|Where-Object {$_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $_.Current.Name -match '^(.ffnen|Open)$' -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen}|Select-Object -First 1
 if(!$edit -or !$btn){throw 'Dateiname oder Oeffnen-Schaltflaeche nicht eindeutig erkannt.'}
 $edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($project)
 $btn.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
 $until=(Get-Date).AddSeconds(25)
 while((Get-Date) -lt $until){
  Start-Sleep -Milliseconds 800
  $p.Refresh()
  if($p.MainWindowTitle -match 'EVE1\.0' -and [EveDesktop]::GetForegroundWindow() -eq [IntPtr]$p.MainWindowHandle){
   Update-Eve $id 'done' ('EVE1.0 im Fenstertitel bestaetigt: '+$p.MainWindowTitle+'. Keine Schnittaenderungen.')
   return
  }
  $fg=[EveDesktop]::GetForegroundWindow()
  if($fg -ne [IntPtr]::Zero -and $fg -ne [IntPtr]$p.MainWindowHandle){
   $w=[Windows.Automation.AutomationElement]::FromHandle($fg)
   if($w.Current.ProcessId -eq $p.Id -and $w.Current.Name -match 'Konvert|Convert|Speichern|Save|Upgrade|Link Media|Medien verkn.pfen'){
    throw ('Premiere wartet auf Entscheidung: '+$w.Current.Name+'. Kein Dialog bestaetigt.')
   }
  }
 }
 throw 'Projekt geladen nicht bestaetigt. Keine weiteren Aktionen.'
}

function Inspect-Engine($id){
 $root=Join-Path $env:USERPROFILE 'Downloads\foxhound'
 $manifest=Join-Path $root 'Cargo.toml'
 if(!(Test-Path -LiteralPath $manifest)){throw 'Der vollstaendige VIctory Workspace fehlt.'}
 Update-Eve $id 'waiting' ('VIctory Workspace: '+$root+'. Nur Quellcode-Diagnose; kein Spielstart.')
 $cargo=(Get-Command cargo.exe -ErrorAction Stop).Source
 $dir=Join-Path $env:LOCALAPPDATA 'EVE\work'
 $stdout=Join-Path $dir ('engine-'+$id+'.stdout.log')
 $stderr=Join-Path $dir ('engine-'+$id+'.stderr.log')
 Update-Eve $id 'focus' 'cargo metadata --offline --no-deps --format-version 1'
 $p=Start-Process -FilePath $cargo -ArgumentList @('metadata','--offline','--no-deps','--format-version','1') -WorkingDirectory $root -RedirectStandardOutput $stdout -RedirectStandardError $stderr -NoNewWindow -PassThru
 $null=$p.Handle
 if(!$p.WaitForExit(25000)){Stop-Process -Id $p.Id -ErrorAction SilentlyContinue;throw 'Cargo-Metadaten nach 25 Sekunden abgebrochen.'}
 $exit=$p.ExitCode
 if($null -eq $exit){throw 'Cargo Exit-Code nicht verfuegbar.'}
 Update-Eve $id 'inspect' ('Cargo beendet. Exit-Code '+$exit+'. Ausgabe wird ausgewertet.')
 if($exit -ne 0){
  $lines=@(Get-Content -LiteralPath $stderr -ErrorAction SilentlyContinue)
  $missing=$lines|Where-Object {$_ -match 'failed to (read|load manifest for dependency)'}|Select-Object -First 1
  $reason=if($missing){$missing.Trim()}else{'Cargo-Metadaten fehlgeschlagen; siehe lokales Protokoll.'}
  throw ('VIctory Workspace nicht vollstaendig. Exit '+$exit+'. '+$reason)
 }
 $m=Get-Content -LiteralPath $stdout -Raw|ConvertFrom-Json
 if(!$m.workspace_root){throw 'Cargo-Ausgabe enthaelt keinen Workspace.'}
 $proof=& python (Join-Path $dir 'eve-inventory-verify.py') $root $stdout
 if($LASTEXITCODE -ne 0 -or ('inventory.v1:'+$proof).Length -gt 500){throw 'Unabhaengige Inventarpruefung fehlgeschlagen.'}
 Update-Eve $id 'inspect' ('inventory.v1:'+$proof)
 Update-Eve $id 'done' ('Cargo-Metadaten erfolgreich. '+$m.packages.Count+' Pakete erkannt. Kein Spiel gestartet, keine Quelldateien geaendert.')
}

# EVE_ENGINE_CANDIDATE_V1
. (Join-Path $env:LOCALAPPDATA 'EVE\work\eve-engine-candidate.ps1')
function Work-Engine($id){
 $root=Join-Path $env:USERPROFILE 'Downloads\foxhound'
 $dir=Join-Path $env:LOCALAPPDATA 'EVE\work'
 if(!(Test-Path -LiteralPath (Join-Path $root 'Cargo.toml'))){throw 'VIctory Workspace fehlt.'}
 $cargo=(Get-Command cargo.exe -ErrorAction Stop).Source
 $git=(Get-Command git.exe -ErrorAction Stop).Source
 $report=Join-Path $dir ('victory-work-'+$id+'.md')
 $meta=Join-Path $dir ('victory-work-'+$id+'.metadata.json')
 $err=Join-Path $dir ('victory-work-'+$id+'.metadata.err')
 $fmtout=Join-Path $dir ('victory-work-'+$id+'.format.log')
 $fmterr=Join-Path $dir ('victory-work-'+$id+'.format.err')
 Update-Eve $id 'waiting' 'Pruefe Git-Arbeitsbaum und Cargo-Workspace.'
 $before=@(& $git -C $root status --porcelain)
 if($LASTEXITCODE -ne 0){throw 'Git-Status fehlgeschlagen.'}
 $p=Start-Process -FilePath $cargo -ArgumentList @('metadata','--offline','--no-deps','--format-version','1') -WorkingDirectory $root -RedirectStandardOutput $meta -RedirectStandardError $err -NoNewWindow -PassThru
 $null=$p.Handle
 if(!$p.WaitForExit(25000)){Stop-Process -Id $p.Id -ErrorAction SilentlyContinue;throw 'Cargo-Metadaten Timeout.'}
 if($p.ExitCode -ne 0){throw ('Cargo-Metadaten fehlgeschlagen: Exit '+$p.ExitCode)}
 $m=Get-Content -LiteralPath $meta -Raw|ConvertFrom-Json
 if(!$m.workspace_root){throw 'Cargo-Ausgabe ungueltig.'}
 Update-Eve $id 'focus' 'Fuehre cargo fmt --all -- --check aus. Keine Quellcodeaenderung, kein Spielstart.'
 $p=Start-Process -FilePath $cargo -ArgumentList @('fmt','--all','--','--check') -WorkingDirectory $root -RedirectStandardOutput $fmtout -RedirectStandardError $fmterr -NoNewWindow -PassThru
 $null=$p.Handle
 if(!$p.WaitForExit(40000)){Stop-Process -Id $p.Id -ErrorAction SilentlyContinue;$fmt='Timeout'}else{$fmt=[string]$p.ExitCode}
 Update-Eve $id 'inspect' ('Erstelle Arbeitsbericht aus '+$m.packages.Count+' Cargo-Paketen und Formatpruefung (Exit '+$fmt+').')
 $head=(& $git -C $root rev-parse --short HEAD)
 $after=@(& $git -C $root status --porcelain)
 $unchanged=(@($before) -join "`n") -eq (@($after) -join "`n")
 $lines=@('# VIctory – Engineering-Arbeitsbericht','','Erstellt: '+(Get-Date -Format 'yyyy-MM-dd HH:mm:ss'),'Workspace: '+$root,'Git HEAD: '+$head,'','## Verifizierte Ergebnisse','Cargo metadata: Exit 0','Cargo fmt --all -- --check: '+$fmt,'Git-Status vor/nach unveraendert: '+$unchanged,'','## Paketuebersicht','')
 foreach($pkg in $m.packages|Sort-Object name){
  $deps=@($pkg.dependencies|Where-Object {$_.path -and $_.name -match '^victory'}|ForEach-Object name|Sort-Object -Unique)
  $lines+=('- '+$pkg.name+' '+$pkg.version+' | interne Abhaengigkeiten: '+($deps -join ', '))
 }
 $lines+=@('','## Naechster Schritt')
 if($fmt -eq '0'){$lines+='Formatpruefung bestanden. Naechster sinnvoller Schritt: gezielte Compile- und Testpruefung.'}
 elseif($fmt -eq 'Timeout'){$lines+='Formatpruefung nicht abgeschlossen. Laufzeit und Toolchain zuerst pruefen.'}
 else{$lines+='Formatpruefung fehlgeschlagen. Protokolle pruefen, bevor Quellcode geaendert wird.'}
 $lines+=@('','Keine Engine-Quelldateien bearbeitet. Kein Spiel gestartet.','Format-Log: '+$fmtout,'Format-Fehlerlog: '+$fmterr)
 [IO.File]::WriteAllLines($report,[string[]]$lines,[Text.UTF8Encoding]::new($false))
 if(!(Test-Path -LiteralPath $report) -or (Get-Item -LiteralPath $report).Length -lt 100){throw 'Arbeitsbericht nicht verifiziert.'}
 if(!$unchanged){throw 'Git-Status hat sich waehrend der Pruefung veraendert. Bericht gespeichert.'}
 $candidate=New-EveEngineCandidate $root $id $fmt
 $finalStatus=@(& $git -C $root status --porcelain)
 if((@($before) -join "`n") -ne (@($finalStatus) -join "`n")){throw 'Git-Status hat sich geaendert; Original nicht uebernommen.'}
 Update-Eve $id 'done' ('Arbeitsbericht erstellt: '+$m.packages.Count+' Pakete, Formatpruefung Exit '+$fmt+'. '+$candidate+'. Kein Spielstart; keine Aenderung am Original.')
}



function New-EmptyDesktopTxt($id,$name){
 if($name -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.[tT][xX][tT]$' -or $name -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])\.txt$'){throw 'Invalid TXT filename.'}
 $folder=[Environment]::GetFolderPath('Desktop')
 if([string]::IsNullOrWhiteSpace($folder) -or !(Test-Path -LiteralPath $folder -PathType Container)){throw 'Desktop unavailable.'}
 $path=Join-Path $folder $name
 Update-Eve $id 'focus' ('Erstelle leere TXT-Datei: '+$name)
 $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$stream.Flush($true)}finally{$stream.Dispose()}
 Update-Eve $id 'inspect' 'Datei wird erneut gelesen und gehasht.'
 $item=Get-Item -LiteralPath $path -ErrorAction Stop
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -ne 0){throw 'File readback mismatch.'}
 $sha=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
 if($sha -ne 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'){throw 'File hash mismatch.'}
 $receipt=@{kind='empty_txt_created';name=$name;bytes=0;sha256=$sha;path=$item.FullName}|ConvertTo-Json -Compress
 Update-Eve $id 'done' $receipt
}

$job=Request-Eve 'claim' @{}
if(!$job.job_id){Write-Output 'ZEROPOINT_IDLE';exit 0}
$id=$job.job_id
try{
 switch($job.command){
 'document.empty_txt' {New-EmptyDesktopTxt $id $job.task}
 'engine.inspect' {Inspect-Engine $id}
 'engine.work' {Work-Engine $id}
 'premiere.project' {Show-Premiere $id $true}
 'premiere.show' {Show-Premiere $id}
 default {throw 'No registered ZeroPoint desktop action'}
 }
 Write-Output 'ZEROPOINT_DONE'
}catch{try{Update-Eve $id 'failed' $_.Exception.Message}catch{};Write-Error $_;exit 1}
