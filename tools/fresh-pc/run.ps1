# Does a stranger get from the installer to a working FreeSeries, and from an old version to the new one?
# Installs, clicks through setup, updates and uninstalls the REAL app on this machine, driver included. For a throwaway
# PC only: `.github/workflows/build.yml` runs it on a fresh one. It refuses to run anywhere else.
#
#   -Old   the installer to start from. Its version asks http://127.0.0.1:8123/latest.json for updates.
#   -New   the installer of this build, with its .sig beside it
param([Parameter(Mandatory)][string]$Old, [Parameter(Mandatory)][string]$New, [Parameter(Mandatory)][string]$Version, [string]$Out = "fresh-pc")
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw "This installs a driver and takes over the Windows sound. It only runs on a CI machine." }
New-Item -ItemType Directory -Force $Out | Out-Null
$exe = "$env:LOCALAPPDATA\FreeSeries\freeseries-app.exe"

Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class Sound {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class E {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IE { [PreserveSig] int Enum(int flow, int mask, out IC c); [PreserveSig] int Default(int flow, int role, out ID d); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IC { [PreserveSig] int Count(out int n); [PreserveSig] int Item(int i, out ID d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ID { [PreserveSig] int Activate(ref Guid g, int c, IntPtr p, out IntPtr o); [PreserveSig] int Store(int access, out IS s); [PreserveSig] int Id([MarshalAs(UnmanagedType.LPWStr)] out string id); }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IS { [PreserveSig] int Count(out int n); [PreserveSig] int At(int i, out K k); [PreserveSig] int Get(ref K k, out V v); [PreserveSig] int Set(ref K k, ref V v); [PreserveSig] int Commit(); }
  [StructLayout(LayoutKind.Sequential)] struct K { public Guid f; public int p; }
  [StructLayout(LayoutKind.Sequential)] struct V { public ushort t; ushort a, b, c; public IntPtr p, q; }
  static string Name(ID d) { IS s; d.Store(0, out s); var k = new K { f = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), p = 14 }; V v; s.Get(ref k, out v); return v.t == 31 ? Marshal.PtrToStringUni(v.p) : ""; }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IVol { [PreserveSig] int Reg(IntPtr c); [PreserveSig] int Unreg(IntPtr c); [PreserveSig] int Channels(out int n); [PreserveSig] int SetDb(float db, IntPtr g); [PreserveSig] int SetScalar(float s, IntPtr g); [PreserveSig] int GetDb(out float db); }
  static IVol Volume(string name) {
    IC c; ((IE)new E()).Enum(0, 1, out c); int n; c.Count(out n);
    for (int i = 0; i < n; i++) { ID d; c.Item(i, out d); string id; d.Id(out id); if (id != name && !Name(d).StartsWith(name)) continue; var g = typeof(IVol).GUID; IntPtr p; Marshal.ThrowExceptionForHR(d.Activate(ref g, 23, IntPtr.Zero, out p)); return (IVol)Marshal.GetObjectForIUnknown(p); }
    throw new Exception("no output called " + name);
  }
  /// The volume in dB of the output with that id, or the first whose name starts with that.
  public static float Db(string name) { float db; Marshal.ThrowExceptionForHR(Volume(name).GetDb(out db)); return db; }
  public static void SetDb(string name, float db) { Marshal.ThrowExceptionForHR(Volume(name).SetDb(db, IntPtr.Zero)); }
  public static string DefaultId() { ID d; string id = ""; if (((IE)new E()).Default(0, 0, out d) == 0) d.Id(out id); return id; }
  public static string[] Levels() { IC c; ((IE)new E()).Enum(0, 1, out c); int n; c.Count(out n); var r = new List<string>(); for (int i = 0; i < n; i++) { ID d; c.Item(i, out d); string id; d.Id(out id); r.Add(Name(d) + " at " + Db(id) + " dB"); } return r.ToArray(); }
  public static string DefaultOutput() { ID d; return ((IE)new E()).Default(0, 0, out d) == 0 ? Name(d) : "(none)"; }
  public static string[] Outputs() { IC c; ((IE)new E()).Enum(0, 1, out c); int n; c.Count(out n); var r = new List<string>(); for (int i = 0; i < n; i++) { ID d; c.Item(i, out d); r.Add(Name(d)); } return r.ToArray(); }
}
'@
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Wizard {
  delegate bool Each(IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr w);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr w, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);
  static string Text(IntPtr w) { var s = new StringBuilder(2000); GetWindowText(w, s, 2000); return s.ToString(); }
  /// What the installer shows now, and a press on its Next / I Agree / Install / Finish / OK, once that can be pressed.
  public static string Next(int process) {
    IntPtr window = IntPtr.Zero;
    EnumWindows((w, l) => { int pid; GetWindowThreadProcessId(w, out pid); if (pid == process && IsWindowVisible(w) && IsWindowEnabled(w) && Text(w) != "") { window = w; return false; } return true; }, IntPtr.Zero);
    int id = GetDlgItem(window, 1) == IntPtr.Zero ? 2 : 1; // the OK of a box with nothing else has the number of Cancel
    var button = GetDlgItem(window, id);
    if (window == IntPtr.Zero || button == IntPtr.Zero || !IsWindowEnabled(button)) return "";
    var all = new StringBuilder();
    EnumChildWindows(window, (w, l) => { if (IsWindowVisible(w) && Text(w) != "") all.Append(Text(w)).Append(" | "); return true; }, IntPtr.Zero);
    PostMessage(window, 0x111, (IntPtr)id, button);
    return all.ToString();
  }
}
'@
function Check([string]$what, [scriptblock]$test) {
    for ($i = 0; $i -lt 60; $i++) { if (& $test) { Write-Host "ok   $what"; return }; Start-Sleep -Milliseconds 500 }
    throw "FAILED: $what. Default: $([Sound]::DefaultOutput()). Outputs: $([Sound]::Levels() -join '; ')"
}

# The CI machine has no speakers. A VB-CABLE (installed by the workflow) stands in, under another name, because FreeSeries
# knows a cable when it sees one and wouldn't offer it.
# Windows' audio API refuses to rename a driver; an administrator may set the values, and nothing more, in the registry.
$outputs = 'SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render'
$driverName, $deviceName = '{b3f8fa53-0004-438e-9003-51a46e139bfc},6', '{a45c254e-df1c-4efd-8020-67d146a850e0},2'
foreach ($id in [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($outputs).GetSubKeyNames()) {
    if ([Microsoft.Win32.Registry]::GetValue("HKEY_LOCAL_MACHINE\$outputs\$id\Properties", $driverName, '') -ne 'VB-Audio Virtual Cable') { continue }
    $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("$outputs\$id\Properties", 'ReadWriteSubTree', 'SetValue')
    $driverName, $deviceName | ForEach-Object { $key.SetValue($_, 'Test Speakers') }
    $key.Close()
}
# No restart of the audio service: it would write the driver's own name back.
Check "there is something to listen on" { [Sound]::DefaultOutput() -eq 'Test Speakers (Test Speakers)' }
$speakers = [Sound]::DefaultId() # the cable's 16-channel twin has the same name

# So the page inside the app can be driven like the browser preview is.
$policy = 'HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item -Force $policy | Out-Null
Set-ItemProperty $policy 'freeseries-app.exe' '--remote-debugging-port=9333'

try {
    Start-Process $Old -ArgumentList '/S' -Wait
    if (-not (Test-Path $exe)) { throw "the installer left no $exe" }
    Start-Process $exe
    node "$PSScriptRoot/drive.mjs" setup $Out
    if ($LASTEXITCODE) {
        # What the app doesn't see: the script's own output, and whether the virus scanner stopped it.
        $scripts = "$env:LOCALAPPDATA\FreeSeries\resources"
        powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$scripts\setup.ps1" -Pkg "$scripts\fxvad" -Result "$env:RUNNER_TEMP\dry.txt" -DryRun -Cable 2>&1 | Out-Host
        Get-MpThreatDetection -ErrorAction SilentlyContinue | Format-List ThreatID, Resources, ProcessName | Out-Host
        Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error', '.NET Runtime', 'Windows Error Reporting' } -MaxEvents 5 -ErrorAction SilentlyContinue | Format-List TimeCreated, Message | Out-Host
        throw "setup failed"
    }
    Check "Windows plays into FreeSeries" { [Sound]::DefaultOutput() -like 'FreeSeries (*' }

    # The old version finds the new one, downloads it, checks the signature and installs it.
    $feed = Join-Path $env:RUNNER_TEMP feed
    New-Item -ItemType Directory -Force $feed | Out-Null
    Copy-Item $New (Join-Path $feed 'setup.exe')
    @{ version = $Version; platforms = @{ 'windows-x86_64' = @{ signature = (Get-Content "$New.sig" -Raw); url = 'http://127.0.0.1:8123/setup.exe' } } } | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $feed 'latest.json')
    $server = Start-Process python -ArgumentList '-m', 'http.server', '8123', '--bind', '127.0.0.1', '--directory', $feed -PassThru -WindowStyle Hidden
    # On a slow machine the app's own look, 20 s after its start, came before the server was up.
    Check "the new version is on offer" { try { (Invoke-WebRequest 'http://127.0.0.1:8123/latest.json' -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }
    node "$PSScriptRoot/drive.mjs" update $Out $Version
    if ($LASTEXITCODE) { throw "the update failed" }
    Stop-Process -InputObject $server
    Check "Windows plays into FreeSeries again" { [Sound]::DefaultOutput() -like 'FreeSeries (*' }

    # A silent install over an app that plays closes it and starts nothing: the sound must not stay with a device nobody
    # listens to. A second one, over an app that isn't running, changes nothing.
    foreach ($over in 'the app that plays', 'one that is closed') {
        $installer = Start-Process $Old -ArgumentList '/S' -PassThru
        if (-not $installer.WaitForExit(120000)) { $installer.Kill(); throw "FAILED: a silent install over $over never ended" }
        Check "a silent install over $over leaves the sound on the speakers" { [Sound]::DefaultOutput() -match 'Test Speakers' }
        Check "and starts nothing" { -not (Get-Process freeseries-app -ErrorAction SilentlyContinue) }
    }

    # Someone downloads the new installer and clicks through it, over an old version that is playing.
    Start-Process $exe
    Check "the old version plays" { [Sound]::DefaultOutput() -like 'FreeSeries (*' }
    $installer = Start-Process $New -PassThru
    for ($i = 0; $i -lt 180 -and -not $installer.HasExited; $i++) {
        $page = [Wizard]::Next($installer.Id)
        if ($page) { Write-Host "     installer: $page" }
        if ($page -match 'Uninstall before|older version|kill') { $installer.Kill(); throw "FAILED: the installer says something that scares people off" }
        Start-Sleep -Milliseconds 700
    }
    if (-not $installer.HasExited) { throw "FAILED: the installer never finished" }
    node "$PSScriptRoot/drive.mjs" upgraded $Out $Version
    if ($LASTEXITCODE) { throw "installing over the old version failed" }
    Check "and Windows plays into it" { [Sound]::DefaultOutput() -like 'FreeSeries (*' }

    # A channel can be taken away again while sound plays, and the next one is called what it should be.
    node "$PSScriptRoot/drive.mjs" channels $Out
    if ($LASTEXITCODE) { throw "adding and removing channels failed" }
    Check "Chat is there and Media is gone" { $o = [Sound]::Outputs(); ($o -match '^FreeSeries Chat \(') -and -not ($o -match '^FreeSeries Media') }
    Check "and Windows still plays into FreeSeries" { [Sound]::DefaultOutput() -like 'FreeSeries (*' }

    # Ended the hard way, the sound goes back by itself, as loud as it was heard; and so it does when the app is uninstalled while it plays.
    [Sound]::SetDb($speakers, -3); [Sound]::SetDb('FreeSeries (', -20)
    Get-CimInstance Win32_Process -Filter "Name='freeseries-app.exe'" | Where-Object CommandLine -notmatch 'watchdog' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Check "a crash gives the sound back" { [Sound]::DefaultOutput() -match 'Test Speakers' }
    Check "at the level it was heard at" { [Math]::Abs([Sound]::Db($speakers) + 23) -lt 1 }
    Start-Process $exe
    Check "and the next start takes it again" { [Sound]::DefaultOutput() -like 'FreeSeries (*' }
    Check "and gives the speakers their own volume back" { [Math]::Abs([Sound]::Db($speakers) + 3) -lt 1 -and [Math]::Abs([Sound]::Db('FreeSeries (') + 20) -lt 1 }
    Start-Process "$env:LOCALAPPDATA\FreeSeries\uninstall.exe" -ArgumentList '/S' -Wait
    Check "uninstalling gives the sound back" { [Sound]::DefaultOutput() -match 'Test Speakers' }
    Check "at the level it was heard at, too" { [Math]::Abs([Sound]::Db($speakers) + 23) -lt 1 }
    Check "and removes the app" { -not (Test-Path $exe) }

    # Uninstalled by hand, the boxes for the audio devices are ticked, and the devices go. The speakers of this PC are a
    # VB-CABLE in disguise, so they go as well: this comes last.
    function Drivers([string]$hardware) { @(Get-PnpDevice | Where-Object { $_.HardwareID -contains $hardware }).Count }
    Start-Process $New -ArgumentList '/S' -Wait
    $home_ = "$env:LOCALAPPDATA\FreeSeries"
    $uninstaller = Start-Process "$home_\uninstall.exe" -ArgumentList "_?=$home_" -PassThru # in place, or it goes on as another process
    $seen = ''
    for ($i = 0; $i -lt 240 -and -not $uninstaller.HasExited; $i++) {
        $page = [Wizard]::Next($uninstaller.Id)
        if ($page) { Write-Host "     uninstaller: $page"; $seen += $page }
        Start-Sleep -Milliseconds 700
    }
    if (-not $uninstaller.HasExited) { $uninstaller.Kill(); throw "FAILED: the uninstaller never finished" }
    if ($seen -notmatch 'Remove VB-CABLE' -or $seen -notmatch 'Remove the FreeSeries audio device') { throw "FAILED: the uninstaller doesn't offer to remove the devices" }
    if ($seen -match 'stays on this PC') { throw "FAILED: the uninstaller left a device" }
    Check "the FreeSeries devices are gone" { (Drivers 'Root\FXVAD') -eq 0 }
    Check "and so is VB-CABLE" { (Drivers 'VBAudioVACWDM') -eq 0 }

    # And a PC with neither gets both from one press on Install.
    Remove-Item "$env:APPDATA\dev.freeseries.app", "$env:LOCALAPPDATA\dev.freeseries.app" -Recurse -Force -ErrorAction SilentlyContinue
    Start-Process $New -ArgumentList '/S' -Wait
    Start-Process $exe
    node "$PSScriptRoot/drive.mjs" cable $Out
    if ($LASTEXITCODE) { throw "setup with the microphone failed" }
    Check "the virtual microphone is there under our name" { [Sound]::Outputs() -match '^FreeSeries Mic Feed' }
    Check "and Windows doesn't play into it" { [Sound]::DefaultOutput() -notmatch 'Mic Feed' }

    # Installed and not shown: what Repair on the Mic page does about it.
    $scripts = "$env:LOCALAPPDATA\FreeSeries\resources"
    function Repair([string]$how) {
        Check "the cable is gone: $how" { -not ([Sound]::Outputs() -match '^FreeSeries Mic Feed') }
        powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$scripts\setup.ps1" -Pkg "$scripts\fxvad" -Result "$env:RUNNER_TEMP\repair.txt" -CableOnly | Out-Host
        if ((Get-Content "$env:RUNNER_TEMP\repair.txt" -TotalCount 1) -ne 'OK') { throw "FAILED: the cable was not repaired: $how" }
        Check "and repaired" { [Sound]::Outputs() -match '^FreeSeries Mic Feed' }
    }
    Get-PnpDevice | Where-Object { $_.HardwareID -contains 'VBAudioVACWDM' } | Disable-PnpDevice -Confirm:$false
    Repair 'switched off in Device Manager'
    # With the script's own code for it, which is C# for Windows PowerShell.
    $off = "`$t = Get-Content -Raw '$scripts\setup.ps1'; Add-Type -TypeDefinition ([regex]::Match(`$t, `"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@`").Groups[1].Value); [Endpoint]::Hide(0, 'VB-Audio Virtual Cable', 'FreeSeries Mic Feed - do not pick', `$true); [Endpoint]::Hide(1, 'VB-Audio Virtual Cable', 'FreeSeries Mic', `$true)"
    Set-Content "$env:RUNNER_TEMP\off.ps1" $off
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:RUNNER_TEMP\off.ps1" | Out-Host
    Repair 'switched off in the sound settings'
} finally {
    Get-ChildItem "$env:LOCALAPPDATA\dev.freeseries.app\logs" -ErrorAction SilentlyContinue | Copy-Item -Destination $Out
    Write-Host "--- outputs: $([Sound]::Outputs() -join '; '); default: $([Sound]::DefaultOutput())"
    Get-ChildItem $Out -Filter *.log | ForEach-Object { Write-Host "--- $($_.Name)"; Get-Content $_ -Tail 80 }
}
