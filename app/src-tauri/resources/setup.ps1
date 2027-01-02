# freeseries setup: installs the Microsoft-signed fxvad virtual audio device and names its endpoint.
# With -Cable it also installs VB-CABLE by VB-Audio (the virtual microphone), from their own unchanged package beside this
# script. Wherever VB-CABLE is, its two ends get names that say which one to pick, and its unused 16-channel input is hidden.
# Runs elevated, started by the app. Windows PowerShell 5.1 compatible (that is what every PC has).
#
#   -DryRun      check the package and report what would happen; needs no admin rights
#   -RenameOnly  skip the install, only (re)name the endpoint
#   -AddInstance install one more instance of the device even though one exists
#   -Channel     which channel that instance is for: its name is handed out before the others
#   -RemoveInstance  take the device of -Channel away again, and nothing else. The driver stays for the others
#   -Cable       install VB-CABLE too. That failing doesn't fail the rest: a line "cable problem: ..." says why
#   -CableOnly   nothing but VB-CABLE, and then it does count. One that is installed is repaired
#   -Known       "name=endpoint id;..." from when the names were right: an endpoint that lost its name gets that one back,
#                and one that isn't in the list (someone's own FxSound) is left alone
#
# Rollback: pnputil /remove-device "ROOT\MEDIA\000x", then pnputil /delete-driver <oemNN.inf> /uninstall
param(
    [Parameter(Mandatory = $true)][string]$Pkg,
    [Parameter(Mandatory = $true)][string]$Result,
    # One name per driver instance, handed out in this order to endpoints that don't have one yet.
    [string[]]$Names = @("FreeSeries", "FreeSeries Media", "FreeSeries Chat"),
    [switch]$DryRun,
    [switch]$RenameOnly,
    [switch]$AddInstance,
    [switch]$RemoveInstance,
    [switch]$Cable,
    [switch]$CableOnly,
    [ValidateSet("Media", "Chat")][string]$Channel = "Media",
    [string]$Known = ""
)
$ErrorActionPreference = 'Stop'
# Started from a PowerShell 7 window, the app hands its module folders on, and this PowerShell can't load those.
$env:PSModulePath = "$PSHOME\Modules"
# The app may hand over verbatim paths (\\?\C:\... or \\?\UNC\server\...), which Windows PowerShell's
# Join-Path rejects with "the value of argument 'drive' is NULL". Turn them back into ordinary paths.
function Plain([string]$path) {
    if ($path.StartsWith('\\?\UNC\')) { return '\\' + $path.Substring(8) }
    if ($path.StartsWith('\\?\')) { return $path.Substring(4) }
    return $path
}
$Pkg = Plain $Pkg
$Result = Plain $Result
# The main device comes first: until it is named, nothing else may take its place.
$Names = @($Names[0], "FreeSeries $Channel") + @($Names | Select-Object -Skip 1 | Where-Object { $_ -ne "FreeSeries $Channel" })
$log = New-Object System.Collections.Generic.List[string]
# First line is what the app reads; the rest is detail for the log. Written as it goes: one that dies says how far it came.
function Report([string]$status) { Set-Content -LiteralPath $Result -Value (@($status) + $log) -Encoding UTF8 }
function Say([string]$line) { # not Write-Output: inside a function that would be its answer
    $log.Add($line); Write-Host $line
    Report "FAILED: Setup stopped halfway. Restart Windows, then try again."
}
function Finish([string]$status) {
    Report $status
    if ($status -eq 'OK') { exit 0 } else { exit 1 }
}

$cableDriver = 'VB-Audio Virtual Cable'
# VB-Audio's package as they publish it. Another one here means someone changed it, and it is not run.
$cableZip = Join-Path (Plain $PSScriptRoot) 'vbcable\VBCABLE_Driver_Pack46.zip'
$cableHash = 'BC44E8974191A5A2427D6C979E2DAB08DBB09925F3F435DFA2F0BA3E45B6EB90'

function Get-Cable { Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains 'VBAudioVACWDM' } }
# Whether Windows shows both ends of the cable within that many seconds.
function Wait-Cable([int]$seconds) {
    for ($i = 0; ; $i++) {
        if ([Endpoint]::Has(1, $cableDriver) -and [Endpoint]::Has(0, $cableDriver)) { return $true }
        if ($i -ge $seconds) { return $false }
        Start-Sleep -Seconds 1
    }
}
# The app reads the line "cable: needs a restart" and offers one.
function Need-Restart { Say "cable: needs a restart"; return "VB-CABLE is installed and shows up after a restart. Choose Restart, not Shut down." }

# Installs VB-CABLE, or brings back one that is installed and not shown. Returns what is wrong, or nothing.
function Install-Cable {
    $there = @(Get-Cable)
    $shown = $there.Count -gt 0 -and (Wait-Cable 0)
    # On the Mic page it is asked for when it is shown and doesn't open, too.
    if ($shown -and -not $CableOnly) { Say "cable: already installed"; return }
    if ($DryRun) { Say "cable: would $(if ($there) { 'repair it' } else { "install $cableZip" })"; return }
    $at = Join-Path ([IO.Path]::GetTempPath()) "freeseries-cable-$([Guid]::NewGuid().ToString('N'))"
    try {
        # Windows likes to make a new device its default, and nothing speaks into this one yet.
        $before = [Endpoint]::Defaults()
        if ($there) {
            # From the gentlest to the last: switch on what is switched off, start the device again, install it again.
            $there | ForEach-Object { Say "cable: installed, shown: $shown, $($_.Status), $($_.Problem), $($_.InstanceId)" }
            $there | Where-Object { $_.Problem -eq 'CM_PROB_DISABLED' } | ForEach-Object { Enable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false; Say "cable: was switched off in Device Manager" }
            [Endpoint]::Show($cableDriver) | ForEach-Object { Say "cable: was switched off in the sound settings: $_" }
            if ($shown -or -not (Wait-Cable 5)) {
                foreach ($one in $there) { pnputil.exe /restart-device $one.InstanceId | Out-Null; Say "cable: started again -> $LASTEXITCODE" }
            }
            if (Wait-Cable 10) {
                Say "cable: shown"
                [Endpoint]::PutBack($before, $cableDriver) | ForEach-Object { Say "cable: $_" }
                return
            }
        }
        if ((Get-FileHash -LiteralPath $cableZip -Algorithm SHA256).Hash -ne $cableHash) { return "The VB-CABLE package that came with FreeSeries is damaged. Install FreeSeries again." }
        Expand-Archive -LiteralPath $cableZip -DestinationPath $at
        foreach ($one in $there) {
            pnputil.exe /remove-device $one.InstanceId | Out-Null
            $code = $LASTEXITCODE
            Say "cable: taken out to install it again -> $code"
            if ($code -ne 0) { return Need-Restart }
        }
        $setup = Join-Path $at 'VBCABLE_Setup_x64.exe'
        $run = Start-Process -FilePath $setup -ArgumentList '-i', '-h' -PassThru
        if (-not $run.WaitForExit(90000)) { $run.Kill(); return "VB-CABLE's installer didn't finish. Try again." }
        if (-not (Wait-Cable 20)) {
            $now = @(Get-Cable)
            $now | ForEach-Object { Say "cable: not shown, $($_.Status), $($_.Problem)" }
            if (-not $now) { return "VB-CABLE's installer ended without installing it. Try again." }
            return Need-Restart
        }
        Say "cable: installed"
        [Endpoint]::PutBack($before, $cableDriver) | ForEach-Object { Say "cable: $_" }
    } catch { return "VB-CABLE didn't install: $($_.Exception.Message)" }
    finally { Remove-Item -LiteralPath $at -Recurse -Force -ErrorAction SilentlyContinue }
}

Say "started"
try {
    foreach ($f in 'fxvad.sys', 'fxvadntamd64.cat') {
        $sig = Get-AuthenticodeSignature -LiteralPath (Join-Path $Pkg $f)
        if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Windows Hardware Compatibility Publisher') {
            Finish "FAILED: $f is not signed by Microsoft ($($sig.Status)). The download may be damaged."
        }
    }
    Say "driver package signatures verified"

    Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;

// Creates the Root\FXVAD devnode the same way Microsoft's `devcon install` does.
public static class RootDev {
  [StructLayout(LayoutKind.Sequential)] struct SP_DEVINFO_DATA { public uint cbSize; public Guid ClassGuid; public uint DevInst; public IntPtr Reserved; }
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool SetupDiGetINFClass(string inf, out Guid classGuid, StringBuilder className, uint size, out uint required);
  [DllImport("setupapi.dll", SetLastError=true)] static extern IntPtr SetupDiCreateDeviceInfoList(ref Guid classGuid, IntPtr hwnd);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool SetupDiCreateDeviceInfo(IntPtr set, string name, ref Guid classGuid, string desc, IntPtr hwnd, uint flags, ref SP_DEVINFO_DATA data);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool SetupDiSetDeviceRegistryProperty(IntPtr set, ref SP_DEVINFO_DATA data, uint prop, byte[] buf, uint size);
  [DllImport("setupapi.dll", SetLastError=true)] static extern bool SetupDiCallClassInstaller(uint fn, IntPtr set, ref SP_DEVINFO_DATA data);
  [DllImport("setupapi.dll", SetLastError=true)] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
  [DllImport("newdev.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool UpdateDriverForPlugAndPlayDevices(IntPtr hwnd, string hwid, string inf, uint flags, out bool reboot);
  const uint DICD_GENERATE_ID = 1, SPDRP_HARDWAREID = 1, DIF_REGISTERDEVICE = 0x19, DIF_REMOVE = 5, INSTALLFLAG_FORCE = 1;

  static Exception Fail(string step) { int code = Marshal.GetLastWin32Error(); return new Exception(step + " failed: 0x" + code.ToString("X8") + " " + new System.ComponentModel.Win32Exception(code).Message); }

  public static bool Install(string inf, string hwid) {
    Guid cls; uint req; var name = new StringBuilder(64);
    if (!SetupDiGetINFClass(inf, out cls, name, (uint)name.Capacity, out req)) throw Fail("SetupDiGetINFClass");
    IntPtr set = SetupDiCreateDeviceInfoList(ref cls, IntPtr.Zero);
    if (set == new IntPtr(-1)) throw Fail("SetupDiCreateDeviceInfoList");
    try {
      var data = new SP_DEVINFO_DATA(); data.cbSize = (uint)Marshal.SizeOf(typeof(SP_DEVINFO_DATA));
      if (!SetupDiCreateDeviceInfo(set, name.ToString(), ref cls, null, IntPtr.Zero, DICD_GENERATE_ID, ref data)) throw Fail("SetupDiCreateDeviceInfo");
      byte[] ids = Encoding.Unicode.GetBytes(hwid + "\0\0");
      if (!SetupDiSetDeviceRegistryProperty(set, ref data, SPDRP_HARDWAREID, ids, (uint)ids.Length)) throw Fail("SetupDiSetDeviceRegistryProperty");
      if (!SetupDiCallClassInstaller(DIF_REGISTERDEVICE, set, ref data)) throw Fail("DIF_REGISTERDEVICE");
      bool reboot;
      if (!UpdateDriverForPlugAndPlayDevices(IntPtr.Zero, hwid, inf, INSTALLFLAG_FORCE, out reboot)) {
        var e = Fail("UpdateDriverForPlugAndPlayDevices");
        SetupDiCallClassInstaller(DIF_REMOVE, set, ref data); // don't leave a driverless devnode behind
        throw e;
      }
      return reboot;
    } finally { SetupDiDestroyDeviceInfoList(set); }
  }
}

// Reads and writes the name Windows shows for an audio endpoint ("Speakers" in "Speakers (FxSound ...)").
public static class Endpoint {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { [PreserveSig] int GetCount(out int count); [PreserveSig] int Item(int index, out IMMDevice device); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, out IntPtr o); [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store); [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); }
  // Undocumented, what every "disable this audio device" tool uses; the method order is the vtable order.
  [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfigClient {}
  [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    [PreserveSig] int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string id, out IntPtr format);
    [PreserveSig] int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, int def, out IntPtr format);
    [PreserveSig] int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id);
    [PreserveSig] int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr endpoint, IntPtr mix);
    [PreserveSig] int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string id, int def, out long def2, out long min);
    [PreserveSig] int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr period);
    [PreserveSig] int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr mode);
    [PreserveSig] int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr mode);
    [PreserveSig] int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string id, bool fx, ref PropertyKey key, out PropVariant value);
    [PreserveSig] int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string id, bool fx, ref PropertyKey key, ref PropVariant value);
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
    [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string id, int visible);
  }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out int count); [PreserveSig] int GetAt(int index, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value); [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value); [PreserveSig] int Commit();
  }
  [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Sequential)] struct PropVariant { public ushort vt; ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }

  static PropertyKey Key(string fmtid, int pid) { return new PropertyKey { fmtid = new Guid(fmtid), pid = pid }; }
  static readonly PropertyKey DeviceDesc = Key("a45c254e-df1c-4efd-8020-67d146a850e0", 2);      // "Speakers"
  static readonly PropertyKey InterfaceName = Key("026e516e-b814-414b-83cd-856d6fef4822", 2);   // "FxSound Audio Enhancer"

  static string Read(IPropertyStore store, PropertyKey key) {
    PropVariant v; if (store.GetValue(ref key, out v) != 0 || v.vt != 31) return ""; // VT_LPWSTR
    return Marshal.PtrToStringUni(v.p) ?? "";
  }

  /// Gives every active render endpoint of `driver` one of `names`: endpoints that already carry
  /// one keep it, one that carries it in an older spelling ("freeseries Media") gets today's, and
  /// the others get the name `known` ("name=id") says they had, or else the first one still free. Once anything is known, an endpoint it doesn't say anything about keeps its own name. With `apply` off it only reports.
  /// (A bool rather than null names: PowerShell hands C# an empty string for $null, and an empty
  /// name is a valid rename.)
  /// `foreign`: ids that are never touched.
  public static string[] Rename(string driver, string[] names, string[] known, string[] foreign, bool apply) {
    foreach (var n in names) if (String.IsNullOrWhiteSpace(n)) throw new ArgumentException("an endpoint name cannot be empty");
    var done = new List<string>();
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDeviceCollection devices; Marshal.ThrowExceptionForHR(all.EnumAudioEndpoints(0, 1, out devices)); // eRender, ACTIVE
    int count; devices.GetCount(out count);
    var ours = new List<IMMDevice>(); var current = new List<string>();
    for (int i = 0; i < count; i++) {
      IMMDevice device; devices.Item(i, out device);
      IPropertyStore read; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out read)); // STGM_READ
      if (Read(read, InterfaceName).IndexOf(driver, StringComparison.OrdinalIgnoreCase) < 0) continue;
      string endpoint; Marshal.ThrowExceptionForHR(device.GetId(out endpoint));
      if (Array.Exists(foreign, f => String.Equals(f, endpoint, StringComparison.OrdinalIgnoreCase))) continue;
      ours.Add(device); current.Add(Read(read, DeviceDesc));
    }
    var free = new List<string>(names);
    foreach (var name in current) free.RemoveAll(n => String.Equals(n, name, StringComparison.OrdinalIgnoreCase));
    // First, so that no other endpoint is handed a name that belongs to one further down the list.
    var had = new string[ours.Count];
    for (int i = 0; i < ours.Count; i++) {
      if (Array.Exists(names, n => String.Equals(n, current[i], StringComparison.OrdinalIgnoreCase))) continue;
      string id; Marshal.ThrowExceptionForHR(ours[i].GetId(out id));
      had[i] = free.Find(n => Array.Exists(known, k => String.Equals(k, n + "=" + id, StringComparison.OrdinalIgnoreCase)));
      if (had[i] != null) free.Remove(had[i]);
    }
    for (int i = 0; i < ours.Count; i++) {
      string old = current[i];
      string newName = Array.Find(names, n => String.Equals(n, old, StringComparison.OrdinalIgnoreCase));
      if (newName == old) { done.Add("'" + old + "' (already named)"); continue; }
      if (newName == null) newName = had[i];
      if (newName == null) {
        if (known.Length > 0) { done.Add("'" + old + "' (not one of ours)"); continue; }
        if (free.Count == 0) { done.Add("'" + old + "' (no name left for it)"); continue; }
        newName = free[0]; free.RemoveAt(0);
      }
      if (!apply) { done.Add("'" + old + "' would become '" + newName + "'"); continue; }
      IPropertyStore write; Marshal.ThrowExceptionForHR(ours[i].OpenPropertyStore(2, out write)); // STGM_READWRITE
      var value = new PropVariant { vt = 31, p = Marshal.StringToCoTaskMemUni(newName) };
      try { var key = DeviceDesc; Marshal.ThrowExceptionForHR(write.SetValue(ref key, ref value)); Marshal.ThrowExceptionForHR(write.Commit()); }
      finally { Marshal.FreeCoTaskMem(value.p); }
      done.Add("'" + old + "' -> '" + newName + "'");
    }
    return done.ToArray();
  }

  /// "name=id" of every active render endpoint of `driver`.
  public static string[] List(string driver) {
    var found = new List<string>();
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDeviceCollection devices; Marshal.ThrowExceptionForHR(all.EnumAudioEndpoints(0, 1, out devices));
    int count; devices.GetCount(out count);
    for (int i = 0; i < count; i++) {
      IMMDevice device; devices.Item(i, out device);
      IPropertyStore read; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out read));
      if (Read(read, InterfaceName).IndexOf(driver, StringComparison.OrdinalIgnoreCase) < 0) continue;
      string id; Marshal.ThrowExceptionForHR(device.GetId(out id));
      found.Add(Read(read, DeviceDesc) + "=" + id);
    }
    return found.ToArray();
  }

  /// The cable's second input, which setup hides: "CABLE In 16ch", "CABLE In 16 Ch".
  static bool Unused(IMMDevice device) {
    IPropertyStore read; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out read));
    return Read(read, DeviceDesc).Replace(" ", "").IndexOf("16ch", StringComparison.OrdinalIgnoreCase) >= 0;
  }

  /// Switches on every endpoint of `driver` that is switched off in Windows' sound settings, and names them.
  public static string[] Show(string driver) {
    var done = new List<string>();
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    for (int flow = 0; flow < 2; flow++) {
      IMMDeviceCollection devices; Marshal.ThrowExceptionForHR(all.EnumAudioEndpoints(flow, 2, out devices)); // DISABLED
      int count; devices.GetCount(out count);
      for (int i = 0; i < count; i++) {
        IMMDevice device; devices.Item(i, out device);
        if (InterfaceOf(device).IndexOf(driver, StringComparison.OrdinalIgnoreCase) < 0 || Unused(device)) continue;
        string id; Marshal.ThrowExceptionForHR(device.GetId(out id));
        Marshal.ThrowExceptionForHR(((IPolicyConfig)new PolicyConfigClient()).SetEndpointVisibility(id, 1));
        done.Add(id);
      }
    }
    return done.ToArray();
  }

  /// Whether `driver` has an active endpoint (flow 0 render, 1 capture), the cable's unused one aside.
  public static bool Has(int flow, string driver) {
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDeviceCollection devices; Marshal.ThrowExceptionForHR(all.EnumAudioEndpoints(flow, 1, out devices));
    int count; devices.GetCount(out count);
    for (int i = 0; i < count; i++) {
      IMMDevice device; devices.Item(i, out device);
      if (InterfaceOf(device).IndexOf(driver, StringComparison.OrdinalIgnoreCase) >= 0 && !Unused(device)) return true;
    }
    return false;
  }

  static string InterfaceOf(IMMDevice device) {
    IPropertyStore read; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out read));
    return Read(read, InterfaceName);
  }

  /// The ids of Windows' default devices: three roles of what plays, then three of what records. Empty: there is none.
  public static string[] Defaults() {
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    var found = new string[6];
    for (int i = 0; i < 6; i++) {
      IMMDevice device; found[i] = "";
      if (all.GetDefaultAudioEndpoint(i / 3, i % 3, out device) == 0) device.GetId(out found[i]);
    }
    return found;
  }

  /// Every default that has moved onto a device of `driver` since `before` goes back.
  public static string[] PutBack(string[] before, string driver) {
    var done = new List<string>();
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    for (int i = 0; i < 6; i++) {
      IMMDevice now; string id;
      if (before[i] == "" || all.GetDefaultAudioEndpoint(i / 3, i % 3, out now) != 0) continue;
      now.GetId(out id);
      if (id == before[i] || InterfaceOf(now).IndexOf(driver, StringComparison.OrdinalIgnoreCase) < 0) continue;
      Marshal.ThrowExceptionForHR(((IPolicyConfig)new PolicyConfigClient()).SetDefaultEndpoint(before[i], i % 3));
      done.Add("Windows had made it a default device (" + i + "), put back");
    }
    return done.ToArray();
  }

  /// Whether `driver` has a render endpoint that is switched off in Windows' sound settings.
  public static bool SwitchedOff(string driver) {
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDeviceCollection devices; Marshal.ThrowExceptionForHR(all.EnumAudioEndpoints(0, 2, out devices)); // DISABLED
    int count; devices.GetCount(out count);
    for (int i = 0; i < count; i++) {
      IMMDevice device; devices.Item(i, out device);
      IPropertyStore read; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out read));
      if (Read(read, InterfaceName).IndexOf(driver, StringComparison.OrdinalIgnoreCase) >= 0) return true;
    }
    return false;
  }

  /// The active endpoint of `driver` (flow 0 render, 1 capture) whose name is one of `names`.
  static IMMDevice Find(int flow, string driver, string[] names, out string name) {
    var all = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDeviceCollection devices; Marshal.ThrowExceptionForHR(all.EnumAudioEndpoints(flow, 1, out devices));
    int count; devices.GetCount(out count);
    for (int i = 0; i < count; i++) {
      IMMDevice device; devices.Item(i, out device);
      IPropertyStore read; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out read));
      if (Read(read, InterfaceName).IndexOf(driver, StringComparison.OrdinalIgnoreCase) < 0) continue;
      name = Read(read, DeviceDesc);
      foreach (var n in names) if (String.Equals(name, n, StringComparison.OrdinalIgnoreCase)) return device;
    }
    name = null; return null;
  }

  /// Renames the one endpoint of `driver` called `from` to `to`.
  public static string Name(int flow, string driver, string from, string to, bool apply) {
    string current; var device = Find(flow, driver, new[] { from, to }, out current);
    if (device == null) return "no '" + from + "'";
    if (String.Equals(current, to, StringComparison.OrdinalIgnoreCase)) return "'" + to + "' (already named)";
    if (!apply) return "'" + from + "' would become '" + to + "'";
    IPropertyStore write; Marshal.ThrowExceptionForHR(device.OpenPropertyStore(2, out write));
    var value = new PropVariant { vt = 31, p = Marshal.StringToCoTaskMemUni(to) };
    try { var key = DeviceDesc; Marshal.ThrowExceptionForHR(write.SetValue(ref key, ref value)); Marshal.ThrowExceptionForHR(write.Commit()); }
    finally { Marshal.FreeCoTaskMem(value.p); }
    return "'" + from + "' -> '" + to + "'";
  }

  /// Disables the endpoint of `driver` called `name`: gone from every picker, back through the Sound control panel.
  public static string Hide(int flow, string driver, string name, bool apply) {
    string current; var device = Find(flow, driver, new[] { name }, out current);
    if (device == null) return "no '" + name + "' (absent or already hidden)";
    if (!apply) return "'" + name + "' would be hidden";
    string id; Marshal.ThrowExceptionForHR(device.GetId(out id));
    Marshal.ThrowExceptionForHR(((IPolicyConfig)new PolicyConfigClient()).SetEndpointVisibility(id, 0));
    return "'" + name + "' hidden";
  }
}
'@

    if ($RemoveInstance) {
        $name = "FreeSeries $Channel"
        $end = [Endpoint]::List('FxSound') | Where-Object { $_ -like "$name=*" } | Select-Object -First 1
        if (-not $end) { Say "${name}: not there"; Finish 'OK' }
        $parent = (Get-PnpDeviceProperty -InstanceId "SWD\MMDEVAPI\$($end.Substring($end.LastIndexOf('=') + 1))" -KeyName DEVPKEY_Device_Parent).Data
        # Only ever a device of this driver.
        if (-not (Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains 'Root\FXVAD' -and $_.InstanceId -eq $parent })) { Finish "FAILED: The $Channel channel's device wasn't found, so nothing was removed." }
        if ($DryRun) { Say "would remove $parent ($name)"; Finish 'OK' }
        # Windows remembers the name for the next device that gets this one's place, and that may be another channel.
        Say "endpoint: $([Endpoint]::Name(0, 'FxSound', $name, 'Removed channel', $true))"
        $said = pnputil.exe /remove-device $parent
        $code = $LASTEXITCODE
        Say "pnputil /remove-device $parent -> $code"
        if ($code -eq 3010) { Say "gone after a restart"; Finish 'OK' }
        if ($code -ne 0) {
            $said | ForEach-Object { Say "  $_" }
            Say "endpoint: $([Endpoint]::Name(0, 'FxSound', 'Removed channel', $name, $true))"
            Finish "FAILED: Windows wouldn't remove the $Channel channel's device. Restart the PC, then try again."
        }
        Finish 'OK'
    }

    # Someone who uses FxSound itself has the same driver. Its endpoint stays FxSound's: we add one of our own beside it.
    $foreign = @()
    $fxsound = Test-Path (Join-Path $env:ProgramFiles 'FxSound LLC')
    if ($fxsound) {
        $mine = @($Known -split ';')
        $foreign = @([Endpoint]::List('FxSound') | Where-Object { $_ -notlike 'FreeSeries*' } | ForEach-Object { $_.Substring($_.LastIndexOf('=') + 1) } | Where-Object { $id = $_; -not ($mine | Where-Object { $_ -like "*=$id" }) })
        Say "FxSound is installed; its own device is left alone: $($foreign.Count)"
        if ($foreign.Count -gt 0 -and -not ([Endpoint]::List('FxSound') | Where-Object { $_ -like 'FreeSeries=*' })) { $AddInstance = $true }
    }

    # Endpoints of ours that still have the driver's own name.
    function Nameless { [Endpoint]::List('FxSound') | Where-Object { $e = $_; $_ -notlike 'FreeSeries*' -and -not ($foreign | Where-Object { $e -like "*=$_" }) } }
    # One that Windows showed too late, after "Restart the PC", is the channel asked for now: it only needs its name. The
    # main device is named before any channel, so while that one has no name, the first of these is not a channel's.
    $waiting = @(Nameless).Count
    if (-not ([Endpoint]::List('FxSound') | Where-Object { $_ -like 'FreeSeries=*' })) { $waiting-- }

    $all = @(Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains 'Root\FXVAD' })
    $present = @($all | Where-Object { $_.Status -eq 'OK' })
    $switchedOff = $false
    if ($RenameOnly -or $CableOnly) {
        Say "install skipped"
    } elseif ($present.Count -gt 0 -and -not $AddInstance) {
        Say "driver already installed: $($present[0].InstanceId)"
    } elseif ($AddInstance -and $waiting -gt 0) {
        Say "the device is already installed and waits for its name"
    } elseif (-not $AddInstance -and -not $fxsound -and ($all | Where-Object { $_.Problem -eq 'CM_PROB_DISABLED' })) {
        # With FxSound on the PC it may well be FxSound's own that is switched off.
        Finish 'FAILED: The FreeSeries device is there but switched off. Enable it in Device Manager, where it is called FxSound Audio Enhancer.'
    } elseif ($DryRun) {
        Say "would install $(Join-Path $Pkg 'fxvad.inf') as Root\FXVAD"
    } else {
        try {
            Checkpoint-Computer -Description "before freeseries audio device" -RestorePointType DEVICE_DRIVER_INSTALL -ErrorAction Stop
            Say "restore point created"
        } catch { Say "restore point not created: $($_.Exception.Message)" }
        $reboot = [RootDev]::Install((Join-Path $Pkg 'fxvad.inf'), 'Root\FXVAD')
        Say "driver installed (reboot requested: $reboot)"
        # The audio service publishes the new endpoint when it gets to it: 2 seconds here, longer on a slow PC.
        for ($i = 0; $i -lt 20; $i++) {
            Start-Sleep -Seconds 1
            $free = @(Nameless)
            if ($free.Count -gt 0) { break }
        }
        if ($free.Count -eq 0) { Finish 'FAILED: The driver is installed, but Windows does not show the device yet. Restart the PC, then try again.' }
    }

    # The rename is a nicety: never let it turn a successful install into a failure.
    try {
        $renamed = [Endpoint]::Rename('FxSound', $Names, @($Known -split ';' | Where-Object { $_ }), [string[]]$foreign, (-not $DryRun))
        if ($renamed.Count -eq 0) { Say "no endpoint to name yet"; $unseen = -not $RenameOnly -and -not $CableOnly -and -not $DryRun } else { $renamed | ForEach-Object { Say "endpoint: $_" } }
    } catch { Say "endpoint not renamed: $($_.Exception.Message)" }

    # After our own device: that one matters more, and is there whatever happens here.
    if ($Cable -or $CableOnly) {
        $wrong = Install-Cable
        if ($wrong) { Say "cable problem: $wrong" }
    }

    # VB-CABLE's ends are named from the cable's point of view ("CABLE Input" is where sound goes in),
    # which reads backwards to everyone else. Ours say what to pick in Discord and what never to.
    try {
        Say "cable: $([Endpoint]::Name(1, $cableDriver, 'CABLE Output', 'FreeSeries Mic', (-not $DryRun)))"
        Say "cable: $([Endpoint]::Name(0, $cableDriver, 'CABLE Input', 'FreeSeries Mic Feed - do not pick', (-not $DryRun)))"
        Say "cable: $([Endpoint]::Hide(0, $cableDriver, 'CABLE In 16ch', (-not $DryRun)))"
    } catch { Say "cable not renamed: $($_.Exception.Message)" }

    # The driver is there and Windows lists no device of it that is on.
    if ($unseen -and [Endpoint]::SwitchedOff('FxSound')) { Finish 'FAILED: The FreeSeries device is there but switched off. In Windows Settings, open System, Sound, All sound devices, choose FreeSeries and press Allow.' }
    if ($unseen) { Finish 'FAILED: The driver is installed, but Windows does not show the device yet. Restart the PC, then try again.' }
    if ($CableOnly -and $wrong) { Finish "FAILED: $wrong" }
    Finish 'OK'
} catch {
    Finish "FAILED: $($_.Exception.Message)"
}
