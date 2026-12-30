# Takes the audio devices away again. Started elevated by the uninstaller, for the boxes that were ticked there.
# Windows PowerShell 5.1 compatible.
#
#   -Device  the FreeSeries devices: every one, or with FxSound on the PC only those that carry our name
#   -Cable   VB-CABLE, with its own uninstaller
#   -DryRun  only say what would go; needs no admin rights
#   -Result  a file for the outcome: its first character is the exit code, the rest what happened
#
# Exit code: 0 done, 2 done after a restart of Windows, 1 something stayed.
param([switch]$Device, [switch]$Cable, [switch]$DryRun, [string]$Result = "")
$ErrorActionPreference = 'Stop'
# The uninstaller is a 32-bit program and gets the 32-bit PowerShell, which has no pnputil.
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
    $again = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
    foreach ($name in 'Device', 'Cable', 'DryRun') { if ($PSBoundParameters[$name]) { $again += "-$name" } }
    if ($Result) { $again += '-Result', $Result }
    & "$env:WINDIR\sysnative\WindowsPowerShell\v1.0\powershell.exe" @again
    exit $LASTEXITCODE
}
$env:PSModulePath = "$PSHOME\Modules"
$log = New-Object System.Collections.Generic.List[string]
function Say([string]$line) { $log.Add($line); Write-Host $line }
$stayed = $false
$restart = $false

function Drivers([string]$hardware) { @(Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains $hardware }) }
function Pnputil {
    $said = & pnputil.exe @args
    Say "pnputil $args -> $LASTEXITCODE"
    if ($LASTEXITCODE -eq 3010) { $script:restart = $true } elseif ($LASTEXITCODE -ne 0) { $script:stayed = $true; $said | ForEach-Object { Say "  $_" } }
}

if ($Device) {
    try {
        $all = Drivers 'Root\FXVAD'
        $fxsound = Test-Path (Join-Path $env:ProgramFiles 'FxSound LLC')
        $ours = $all
        if ($fxsound) {
            $named = @(Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -like 'FreeSeries*(*FxSound*' } |
                ForEach-Object { (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName DEVPKEY_Device_Parent).Data })
            $ours = @($all | Where-Object { $named -contains $_.InstanceId })
        }
        # Before the devices go: afterwards nothing says which package they had.
        $packages = @($ours | ForEach-Object { (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName DEVPKEY_Device_DriverInfPath).Data } | Where-Object { $_ -match '^oem\d+\.inf$' } | Sort-Object -Unique)
        foreach ($one in $ours) { if ($DryRun) { Say "would remove $($one.InstanceId)" } else { Pnputil /remove-device $one.InstanceId } }
        # FxSound's own device needs the same driver.
        if ($ours.Count -eq $all.Count -and -not $fxsound) {
            foreach ($package in $packages) { if ($DryRun) { Say "would delete $package" } else { Pnputil /delete-driver $package } }
        }
        Say "FreeSeries devices: $($ours.Count) of $($all.Count)"
    } catch { $stayed = $true; Say "the FreeSeries device stays: $($_.Exception.Message)" }
}

if ($Cable) {
    $at = $null
    try {
        if ((Drivers 'VBAudioVACWDM').Count -eq 0) { Say "VB-CABLE: not there" }
        else {
            $setup = Join-Path $env:ProgramFiles 'VB\CABLE\VBCABLE_Setup_x64.exe'
            if (-not (Test-Path -LiteralPath $setup)) {
                $at = Join-Path ([IO.Path]::GetTempPath()) "freeseries-cable-$([Guid]::NewGuid().ToString('N'))"
                Expand-Archive -LiteralPath (Join-Path $PSScriptRoot 'vbcable\VBCABLE_Driver_Pack46.zip') -DestinationPath $at
                $setup = Join-Path $at 'VBCABLE_Setup_x64.exe'
            }
            $sig = Get-AuthenticodeSignature -LiteralPath $setup
            if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Vincent') { throw "$setup is not signed by VB-Audio" }
            if ($DryRun) { Say "would run $setup -u -h" }
            else {
                $run = Start-Process -FilePath $setup -ArgumentList '-u', '-h' -PassThru
                if (-not $run.WaitForExit(90000)) { $run.Kill(); throw "its uninstaller didn't finish" }
                for ($i = 0; $i -lt 10 -and (Drivers 'VBAudioVACWDM').Count -gt 0; $i++) { Start-Sleep -Seconds 1 }
                if ((Drivers 'VBAudioVACWDM').Count -gt 0) { $restart = $true }
                Say "VB-CABLE: removed (restart needed: $restart)"
            }
        }
    } catch { $stayed = $true; Say "VB-CABLE stays: $($_.Exception.Message)" }
    finally { if ($at) { Remove-Item -LiteralPath $at -Recurse -Force -ErrorAction SilentlyContinue } }
}

$code = if ($stayed) { 1 } elseif ($restart) { 2 } else { 0 }
# ASCII, so the first byte is the code.
if ($Result) { Set-Content -LiteralPath $Result -Value (@("$code") + $log) -Encoding ASCII }
exit $code
