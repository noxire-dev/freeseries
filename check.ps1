# The one check command: engine tests, UI checks, type check and build, shell tests. Exit 1 on the first failure.
# Cargo and npm, so it is a script and not a package.json entry. Touches no audio device.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path app/node_modules)) { Write-Host 'check: run `npm ci` in app/ first'; exit 1 }

function Invoke-Step($dir, $command) {
    Write-Host "== $dir> $command"
    Push-Location $dir
    try { Invoke-Expression $command; if ($LASTEXITCODE -ne 0) { Write-Host "check FAILED: $dir> $command"; exit 1 } }
    finally { Pop-Location }
}

Invoke-Step . 'cargo test --quiet'
Invoke-Step app 'npm run check'
Invoke-Step app 'npm run build'
Invoke-Step app/src-tauri 'cargo test --quiet --lib'
Write-Host 'check passed'
