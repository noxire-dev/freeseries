# A CI machine has no sound output. VB-CABLE, downloaded from its maker, stands in for the headphones; run.ps1 gives it
# another name. CI only.
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw "This installs a driver. It only runs on a CI machine." }
Set-Service Audiosrv -StartupType Automatic
Start-Service AudioEndpointBuilder, Audiosrv
$at = Join-Path $env:RUNNER_TEMP 'cable'
Invoke-WebRequest 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip' -OutFile "$at.zip"
Expand-Archive "$at.zip" $at
# Its maker's certificate is trusted first, or Windows asks a question nobody is there to answer.
$cat = Get-ChildItem $at -Filter *.cat | Select-Object -First 1
$cert = Join-Path $env:RUNNER_TEMP 'cable.cer'
[IO.File]::WriteAllBytes($cert, (Get-AuthenticodeSignature $cat.FullName).SignerCertificate.Export('Cert'))
Import-Certificate $cert -CertStoreLocation Cert:\LocalMachine\TrustedPublisher | Out-Null
$setup = Start-Process (Join-Path $at 'VBCABLE_Setup_x64.exe') -ArgumentList '-i', '-h' -PassThru
if (-not $setup.WaitForExit(90000)) { $setup.Kill(); Write-Host "its installer never ended" }
Restart-Service Audiosrv -Force
Start-Sleep 3
Get-CimInstance Win32_SoundDevice | Format-Table Name, Status
