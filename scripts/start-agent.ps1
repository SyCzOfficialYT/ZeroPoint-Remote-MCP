param([Parameter(Mandatory=$true)][ValidatePattern('^[a-z][a-z0-9-]{0,23}$')][string]$DeviceId)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'Install Node.js >=22.12 and npm from a trusted source first.'
    }
    & node.exe -e 'const [m,n]=process.versions.node.split(".").map(Number);if(m<22||(m===22&&n<12))process.exit(1)'
    if ($LASTEXITCODE -ne 0) { throw 'Node.js >=22.12 required.' }
    $config = ".env.agent.$DeviceId"
    if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { throw "Missing private agent configuration: $config" }
    if ((Get-Item -LiteralPath $config).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Agent config must not be a reparse point.' }
    if (-not (Test-Path -LiteralPath 'node_modules/@wonderwhy-er/desktop-commander')) {
        & npm.cmd install --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    }
    Write-Host "Starting visible ZeroPoint agent for $DeviceId; Ctrl+C disconnects."
    & node.exe "--env-file=$config" src/agent.mjs
    if ($LASTEXITCODE -ne 0) { throw "Agent exited with code $LASTEXITCODE" }
} finally { Pop-Location }
