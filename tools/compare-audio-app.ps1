<#
Measures what SteelSeries Sonar or FreeSeries costs: added sound delay, added mic delay, CPU, memory, disk.
Runs on plain Windows 10/11. Installs nothing, changes no settings, sends nothing anywhere.

  powershell -ExecutionPolicy Bypass -File .\compare-audio-app.ps1

Takes about 3 minutes. It asks which headphones and which mic you use, plays a quiet hiss, and asks you
to talk for 10 seconds. The voice is only compared in memory, never saved. The result is a text file
next to this script. It holds the PC model details and the numbers, no user or computer name.

  -App Sonar|FreeSeries   when both are running
  -SkipMic                leave the mic out
  -SelfTest               check the maths only, opens no audio device

How the delay is measured: the hiss is played into the app's virtual device, and recorded where Windows
hands it to the real headphones. The same is then done without the app in between. The difference is what
the app adds. Not included: the headset's own radio or Bluetooth delay, which is the same either way.
#>
param([ValidateSet('Auto', 'Sonar', 'FreeSeries')][string]$App = 'Auto', [switch]$SkipMic, [switch]$SelfTest)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace AudioCompare {
[StructLayout(LayoutKind.Sequential)] public struct PropKey { public Guid fmt; public int pid; }
[StructLayout(LayoutKind.Sequential)] public struct PropVar { public ushort vt; public ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }

[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropertyStore { [PreserveSig] int GetCount(out int n); [PreserveSig] int GetAt(int i, out PropKey k); [PreserveSig] int GetValue(ref PropKey k, out PropVar v); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
  [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore s);
  [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceCollection { [PreserveSig] int GetCount(out int n); [PreserveSig] int Item(int i, out IMMDevice d); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection c);
  [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d);
  [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice d);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] public class MMDeviceEnumerator { }
[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioClient {
  [PreserveSig] int Initialize(int mode, uint flags, long duration, long period, IntPtr format, IntPtr session);
  [PreserveSig] int GetBufferSize(out uint n);
  [PreserveSig] int GetStreamLatency(out long t);
  [PreserveSig] int GetCurrentPadding(out uint n);
  [PreserveSig] int IsFormatSupported(int mode, IntPtr f, out IntPtr closest);
  [PreserveSig] int GetMixFormat(out IntPtr f);
  [PreserveSig] int GetDevicePeriod(out long normal, out long min);
  [PreserveSig] int Start();
  [PreserveSig] int Stop();
  [PreserveSig] int Reset();
  [PreserveSig] int SetEventHandle(IntPtr h);
  [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}
[ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioRenderClient { [PreserveSig] int GetBuffer(uint n, out IntPtr p); [PreserveSig] int ReleaseBuffer(uint n, uint flags); }
[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioCaptureClient {
  [PreserveSig] int GetBuffer(out IntPtr p, out uint n, out uint flags, out ulong pos, out ulong qpc);
  [PreserveSig] int ReleaseBuffer(uint n);
  [PreserveSig] int GetNextPacketSize(out uint n);
}
[ComImport, Guid("CD63314F-3FBA-4a1b-812C-EF96358728E7"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioClock { [PreserveSig] int GetFrequency(out ulong f); [PreserveSig] int GetPosition(out ulong pos, out ulong qpc); }

public class Device { public string Id; public string Name; }
public class Delay { public double Ms; public double Confidence; public string Warning = ""; }

/// One audio stream on its own thread. Time is seconds on the Windows performance counter.
public abstract class Stream {
  public double Rate; public List<float> Mono = new List<float>(); public string Trouble = "";
  protected string id; protected volatile bool stop; protected Exception error; Thread thread;
  protected ManualResetEvent running = new ManualResetEvent(false);
  protected abstract void Run();
  public void Begin() {
    thread = new Thread(delegate() { try { Run(); } catch (Exception e) { error = e; } running.Set(); });
    thread.SetApartmentState(ApartmentState.MTA); thread.IsBackground = true; thread.Priority = ThreadPriority.Highest; thread.Start();
    if (!running.WaitOne(8000)) throw new Exception("the audio device did not start");
    if (error != null) throw new Exception(error.Message);
  }
  public void End() { stop = true; thread.Join(4000); if (error != null) throw new Exception(error.Message); }
  protected static void Check(int hr, string what) { if (hr < 0) throw new Exception(what + " failed (0x" + hr.ToString("X8") + ")"); }
  protected IAudioClient Open(uint flags, out int channels) {
    IMMDevice device; object o; IntPtr f; Guid iid = typeof(IAudioClient).GUID;
    Check(((IMMDeviceEnumerator)new MMDeviceEnumerator()).GetDevice(id, out device), "finding the device");
    Check(device.Activate(ref iid, 23, IntPtr.Zero, out o), "opening the device");
    IAudioClient client = (IAudioClient)o;
    Check(client.GetMixFormat(out f), "reading the format");
    channels = Marshal.ReadInt16(f, 2); Rate = Marshal.ReadInt32(f, 4);
    if (Marshal.ReadInt16(f, 14) != 32) throw new Exception("the device's format is not 32-bit float");
    Check(client.Initialize(0, flags, 1000000, 0, f, IntPtr.Zero), "starting the device");
    Marshal.FreeCoTaskMem(f);
    return client;
  }
  protected static T Service<T>(IAudioClient c) { object o; Guid iid = typeof(T).GUID; Check(c.GetService(ref iid, out o), "asking for " + typeof(T).Name); return (T)o; }
  public static double Median(List<double> x) { List<double> s = new List<double>(x); s.Sort(); return s[s.Count / 2]; }
}

/// Plays quiet white noise and remembers it, with the time each sample is due.
public class Player : Stream {
  List<double> zero = new List<double>(); // when sample 0 would have played, according to each look at the clock
  public Player(string id) { this.id = id; }
  public void ForgetClock() { lock (zero) zero.Clear(); }
  public double Start() {
    lock (zero) {
      if (zero.Count < 10) throw new Exception("the playback clock gave no times");
      if (zero.Max() - zero.Min() > 0.004) Trouble = "playback clock moved " + ((zero.Max() - zero.Min()) * 1000).ToString("0") + " ms";
      return Median(zero);
    }
  }
  protected override void Run() {
    int channels; IAudioClient client = Open(0, out channels);
    IAudioRenderClient writer = Service<IAudioRenderClient>(client); IAudioClock clock = Service<IAudioClock>(client);
    uint size, padding; ulong freq, pos, qpc; IntPtr p;
    Check(client.GetBufferSize(out size), "buffer size"); Check(clock.GetFrequency(out freq), "clock");
    uint seed = 0x2545F491; bool started = false;
    while (!stop) {
      Check(client.GetCurrentPadding(out padding), "playing");
      uint n = size - padding;
      if (n > 0) {
        Check(writer.GetBuffer(n, out p), "playing");
        float[] data = new float[n * channels], mono = new float[n];
        for (int i = 0; i < n; i++) {
          seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5;
          mono[i] = (float)(seed / (double)uint.MaxValue - 0.5) * 0.03f;
          for (int c = 0; c < Math.Min(channels, 2); c++) data[i * channels + c] = mono[i]; // front left and right only
        }
        Marshal.Copy(data, 0, p, data.Length);
        Check(writer.ReleaseBuffer(n, 0), "playing");
        lock (Mono) Mono.AddRange(mono);
      }
      if (!started) { Check(client.Start(), "playing"); started = true; running.Set(); }
      if (clock.GetPosition(out pos, out qpc) == 0 && pos > 0) lock (zero) zero.Add(qpc / 1e7 - pos / (double)freq);
      Thread.Sleep(5);
    }
    client.Stop();
  }
}

/// Records a microphone, or with loopback what an output is given to play.
public class Recorder : Stream {
  bool loopback; List<double> zero = new List<double>(); int jumps;
  public Recorder(string id, bool loopback) { this.id = id; this.loopback = loopback; }
  public double Start() {
    if (zero.Count == 0) throw new Exception("no sound arrived");
    if (jumps > 0) Trouble = jumps + " gaps in the recording";
    return Median(zero);
  }
  protected override void Run() {
    int channels; IAudioClient client = Open(loopback ? 0x00020000u : 0u, out channels);
    IAudioCaptureClient reader = Service<IAudioCaptureClient>(client);
    Check(client.Start(), "recording"); running.Set();
    while (!stop) {
      uint n; Check(reader.GetNextPacketSize(out n), "recording");
      if (n == 0) { Thread.Sleep(3); continue; }
      IntPtr p; uint flags; ulong pos, qpc;
      Check(reader.GetBuffer(out p, out n, out flags, out pos, out qpc), "recording");
      float[] data = new float[n * channels];
      if ((flags & 2) == 0) Marshal.Copy(p, data, 0, data.Length);
      Check(reader.ReleaseBuffer(n), "recording");
      if ((flags & 4) == 0) {
        double z = qpc / 1e7 - Mono.Count / Rate;
        if (zero.Count > 0 && z - zero[0] > 0.005) { // nothing came for a while: keep the later sound in its place
          Mono.AddRange(new float[(int)((z - zero[0]) * Rate)]); jumps++;
          z = qpc / 1e7 - Mono.Count / Rate;
        }
        zero.Add(z);
      }
      for (int i = 0; i < n; i++) { float s = 0; for (int c = 0; c < Math.Min(channels, 2); c++) s += data[i * channels + c]; Mono.Add(s); }
    }
    client.Stop();
  }
}

public static class Tool {
  const double Grid = 48000;

  static T Mta<T>(Func<T> f) {
    T r = default(T); Exception error = null;
    Thread t = new Thread(delegate() { try { r = f(); } catch (Exception e) { error = e; } });
    t.SetApartmentState(ApartmentState.MTA); t.Start(); t.Join();
    if (error != null) throw new Exception(error.Message);
    return r;
  }
  /// Active devices: outputs, or inputs.
  public static Device[] Devices(bool inputs) {
    return Mta<Device[]>(delegate() {
      IMMDeviceCollection all; int n; List<Device> found = new List<Device>();
      ((IMMDeviceEnumerator)new MMDeviceEnumerator()).EnumAudioEndpoints(inputs ? 1 : 0, 1, out all); all.GetCount(out n);
      for (int i = 0; i < n; i++) {
        IMMDevice d; IPropertyStore s; PropVar v; Device x = new Device();
        all.Item(i, out d); d.GetId(out x.Id); d.OpenPropertyStore(0, out s);
        PropKey name = new PropKey(); name.fmt = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"); name.pid = 14;
        s.GetValue(ref name, out v); x.Name = v.vt == 31 ? Marshal.PtrToStringUni(v.p) : "?";
        found.Add(x);
      }
      return found.ToArray();
    });
  }

  public static Delay Output(string into, string outOf, double settle, double seconds) {
    Player player = new Player(into); Recorder heard = new Recorder(outOf, true);
    player.Begin();
    try {
      Thread.Sleep((int)(settle * 1000)); player.ForgetClock();
      heard.Begin(); Thread.Sleep((int)(seconds * 1000)); heard.End();
    } finally { player.End(); }
    double b = heard.Start(), a = player.Start(), from = b - 1;
    int length = (int)((seconds + 1) * Grid);
    Delay d = Find(Place(player.Mono, a, player.Rate, from, length), Place(heard.Mono, b, heard.Rate, from, length), -0.1, 0.8, false);
    d.Warning = (player.Trouble + " " + heard.Trouble).Trim();
    return d;
  }

  public static Delay Mic(string real, string cleaned, double seconds) {
    Recorder a = new Recorder(real, false), b = new Recorder(cleaned, false);
    a.Begin(); try { b.Begin(); Thread.Sleep((int)(seconds * 1000)); b.End(); } finally { a.End(); }
    double sa = a.Start(), sb = b.Start(), from = Math.Min(sa, sb); int length = (int)((seconds + 1) * Grid);
    Delay d = Find(Place(a.Mono, sa, a.Rate, from, length), Place(b.Mono, sb, b.Rate, from, length), -0.05, 1, true);
    d.Warning = (a.Trouble + " " + b.Trouble).Trim();
    return d;
  }

  /// Puts a recording on a common timeline: 48000 steps a second from the time "from".
  static double[] Place(List<float> x, double start, double rate, double from, int length) {
    double[] y = new double[length];
    for (int i = 0; i < length; i++) {
      double at = (from + i / Grid - start) * rate; int k = (int)Math.Floor(at);
      if (k >= 0 && k + 1 < x.Count) y[i] = x[k] + (x[k + 1] - x[k]) * (at - k);
    }
    return y;
  }

  /// How much later b is than a: the shift at which they match best. "voice" evens out the pitch of speech first.
  public static Delay Find(double[] a, double[] b, double min, double max, bool voice) {
    int n = 1; while (n < a.Length + (max + 0.2) * Grid) n <<= 1;
    double[] ar = new double[n], ai = new double[n], br = new double[n], bi = new double[n];
    Array.Copy(a, ar, a.Length); Array.Copy(b, br, b.Length);
    Fft(ar, ai, false); Fft(br, bi, false);
    for (int i = 0; i < n; i++) {
      double re = ar[i] * br[i] + ai[i] * bi[i], im = ar[i] * bi[i] - ai[i] * br[i], w = 1;
      if (voice) {
        double hz = Math.Min(i, n - i) * Grid / n, size = Math.Sqrt(re * re + im * im);
        w = hz < 100 || hz > 7000 || size == 0 ? 0 : Math.Pow(size, -0.7);
      }
      ar[i] = re * w; ai[i] = im * w;
    }
    Fft(ar, ai, true);
    int best = 0; double top = 0, other = 0; int lo = (int)(min * Grid), hi = (int)(max * Grid);
    for (int l = lo; l <= hi; l++) { double v = Math.Abs(ar[(l + n) % n]); if (v > top) { top = v; best = l; } }
    int near = (int)((voice ? 0.015 : 0.003) * Grid);
    for (int l = lo; l <= hi; l++) if (Math.Abs(l - best) > near) other = Math.Max(other, Math.Abs(ar[(l + n) % n]));
    Delay d = new Delay(); d.Ms = best / Grid * 1000; d.Confidence = top == 0 ? 0 : top / Math.Max(other, 1e-300); return d;
  }

  static void Fft(double[] re, double[] im, bool back) {
    int n = re.Length;
    for (int i = 1, j = 0; i < n; i++) {
      int bit = n >> 1; for (; (j & bit) != 0; bit >>= 1) j ^= bit; j ^= bit;
      if (i < j) { double t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    double[] c = new double[n / 2], s = new double[n / 2];
    for (int i = 0; i < n / 2; i++) { c[i] = Math.Cos(2 * Math.PI * i / n); s[i] = (back ? 1 : -1) * Math.Sin(2 * Math.PI * i / n); }
    for (int len = 2; len <= n; len <<= 1) for (int i = 0; i < n; i += len) for (int k = 0, step = n / len; k < len / 2; k++) {
      int p = i + k, q = p + len / 2; double wr = c[k * step], wi = s[k * step];
      double xr = re[q] * wr - im[q] * wi, xi = re[q] * wi + im[q] * wr;
      re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi;
    }
  }

  /// Made-up recordings with a known delay, a different sample rate and other sound on top.
  public static string SelfTest() {
    Random r = new Random(1); int n = 48000 * 5; string said = "";
    foreach (double ms in new double[] { 0, 35, 212.5 }) {
      List<float> x = new List<float>(), y = new List<float>();
      for (int i = 0; i < n; i++) x.Add((float)(r.NextDouble() - 0.5));
      for (int i = 0; i < n * 44100L / 48000; i++) {
        double at = i * 48000.0 / 44100; int k = (int)at;
        y.Add((float)((k + 1 < n ? x[k] + (x[k + 1] - x[k]) * (at - k) : 0) * 0.3 + (r.NextDouble() - 0.5)));
      }
      Delay d = Find(Place(x, 10, 48000, 9, n + 48000), Place(y, 10 + ms / 1000, 44100, 9, n + 48000), -0.1, 0.8, false);
      if (Math.Abs(d.Ms - ms) > 0.1 || d.Confidence < 3) throw new Exception("noise: expected " + ms + ", got " + d.Ms + " x" + d.Confidence);
      said += "noise " + ms + " -> " + d.Ms.ToString("0.00") + " (x" + d.Confidence.ToString("0.0") + ")  ";
    }
    // A humming, syllable-shaped "voice", then the same with its quiet parts cut, a cleaner's work.
    double[] v = new double[n], w = new double[n]; double low = 0, phase = 0; int late = (int)(0.120 * 48000);
    for (int i = 0; i < n; i++) {
      double t = i / 48000.0, loud = Math.Max(0, Math.Sin(2 * Math.PI * 2.7 * t) * Math.Sin(2 * Math.PI * 0.61 * t + 1));
      phase += (130 + 25 * Math.Sin(2 * Math.PI * 0.8 * t)) / 48000; low = low * 0.8 + (r.NextDouble() - 0.5) * 0.2;
      v[i] = loud * ((phase % 1) - 0.5 + low) + (r.NextDouble() - 0.5) * 0.02;
      if (i + late < n) w[i + late] = loud > 0.15 ? v[i] * 0.8 : 0;
    }
    Delay m = Find(v, w, -0.05, 1, true);
    if (Math.Abs(m.Ms - 120) > 0.5 || m.Confidence < 1.5) throw new Exception("voice: expected 120, got " + m.Ms + " x" + m.Confidence);
    return said + "voice 120 -> " + m.Ms.ToString("0.00") + " (x" + m.Confidence.ToString("0.0") + ")";
  }
}
}
'@

if ($SelfTest) { "ok: " + [AudioCompare.Tool]::SelfTest(); return }

$kinds = @{
  Sonar      = @{ Process = '^(SteelSeries|SSOverlay|SSHZ)'; Folder = '\\SteelSeries\\GG\\'; Out = 'Sonar.*Gam|Sonar.*Game'; In = 'Sonar.*Mic'; Main = 'SteelSeriesSonar' }
  FreeSeries = @{ Process = '^freeseries'; Folder = '\\freeseries\\'; Out = '^FreeSeries( Main)? \('; In = '^FreeSeries Mic \('; Main = 'freeseries-app' }
}
$virtual = 'Sonar|FreeSeries|CABLE|VB-Audio|Voicemeeter|FxSound|Steam Streaming|NVIDIA Broadcast'

# The app's processes and everything they started (their window runs in processes of its own).
function Get-AppProcess($kind) {
  $all = Get-CimInstance Win32_Process
  $ids = @{}
  foreach ($p in $all) { if ($p.Name -match $kind.Process -or $p.ExecutablePath -match $kind.Folder) { $ids[[int]$p.ProcessId] = $p } }
  do {
    $before = $ids.Count
    foreach ($p in $all) {
      $parent = $ids[[int]$p.ParentProcessId]
      if ($parent -and -not $ids[[int]$p.ProcessId] -and $p.CreationDate -ge $parent.CreationDate) { $ids[[int]$p.ProcessId] = $p }
    }
  } while ($ids.Count -gt $before)
  $ids
}

function Measure-Usage($kind, [int]$seconds) {
  $ids = Get-AppProcess $kind
  $first = @{}; $memory = @{}; $looks = 0
  $end = (Get-Date).AddSeconds($seconds)
  do {
    $rows = Get-CimInstance Win32_PerfRawData_PerfProc_Process
    $looks++
    foreach ($r in $rows) {
      $id = [int]$r.IDProcess
      if ($ids[$id] -or $r.Name -match '^audiodg') {
        if (-not $first[$id]) { $first[$id] = $r }
        $memory[$id] += [double]$r.WorkingSetPrivate
      }
    }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $end)
  $rows = Get-CimInstance Win32_PerfRawData_PerfProc_Process
  foreach ($r in $rows) {
    $a = $first[[int]$r.IDProcess]
    if ($a -and $a.Name.Split('#')[0] -eq $r.Name.Split('#')[0]) {
      [pscustomobject]@{
        Name = $r.Name.Split('#')[0]
        Cpu  = 100.0 * ($r.PercentProcessorTime - $a.PercentProcessorTime) / ($r.Timestamp_Sys100NS - $a.Timestamp_Sys100NS)
        MB   = $memory[[int]$r.IDProcess] / $looks / 1MB
      }
    }
  }
}

function Select-Device($devices, [string]$what) {
  $list = @($devices)
  if (-not $list.Count) { throw "No $what found." }
  if ($list.Count -eq 1) { return $list[0] }
  Write-Host "`n$what" -ForegroundColor Cyan
  for ($i = 0; $i -lt $list.Count; $i++) { Write-Host "  $($i + 1)  $($list[$i].Name)" }
  do { $n = (Read-Host 'Number') -as [int] } until ($n -ge 1 -and $n -le $list.Count)
  $list[$n - 1]
}

$running = @($kinds.Keys | Where-Object { Get-Process -Name $kinds[$_].Main -ErrorAction SilentlyContinue })
if ($App -eq 'Auto') {
  if ($running.Count -ne 1) { throw $(if ($running.Count) { 'Both are running. Add -App Sonar or -App FreeSeries.' } else { 'Neither Sonar nor FreeSeries is running. Start it first.' }) }
  $App = $running[0]
} elseif ($running -notcontains $App) { throw "$App is not running." }
$kind = $kinds[$App]

$outputs = [AudioCompare.Tool]::Devices($false)
$inputs = [AudioCompare.Tool]::Devices($true)
$into = $outputs | Where-Object { $_.Name -match $kind.Out } | Select-Object -First 1
if (-not $into) { throw "Can't find $App's game device among: $($outputs.Name -join '; ')" }

Write-Host "Testing $App. Stop music, videos and calls, and close $App's window to the tray." -ForegroundColor Green
Write-Host 'You will hear a quiet hiss. Leave the PC alone until it is done.'
$real = Select-Device ($outputs | Where-Object { $_.Name -notmatch $virtual }) "What does $App play on right now?"
$cleaned = $null
if (-not $SkipMic) {
  $cleaned = $inputs | Where-Object { $_.Name -match $kind.In } | Select-Object -First 1
  if ($cleaned) { $mic = Select-Device ($inputs | Where-Object { $_.Name -notmatch $virtual }) "Which microphone does $App use?" }
  else { Write-Host "$App has no microphone device here, so the mic is left out." }
}

$report = New-Object Collections.Generic.List[string]
function Add-Line([string]$text = '') { $report.Add($text); Write-Host $text }
$inv = [Globalization.CultureInfo]::InvariantCulture
function Format-Ms($x) { $x.ToString('0.0', $inv) + ' ms' }

function Measure-Output($from, $settle) {
  $good = @()
  foreach ($i in 1..3) {
    try {
      $d = [AudioCompare.Tool]::Output($from.Id, $real.Id, $settle, 4)
      $ok = $d.Confidence -ge 2
      Write-Host "    try ${i}: $(Format-Ms $d.Ms), match x$($d.Confidence.ToString('0.0', $inv)) $($d.Warning)$(if (-not $ok) { ' (too unclear, not used)' })"
      if ($ok) { $good += $d }
    } catch { Write-Host "    try ${i}: $($_.Exception.InnerException.Message)" }
  }
  if (-not $good.Count) { return $null }
  $sorted = @($good | Sort-Object Ms)
  @{ Ms = $sorted[[math]::Floor(($sorted.Count - 1) / 2)].Ms; Low = $sorted[0].Ms; High = $sorted[-1].Ms; Count = $sorted.Count; Warnings = @($good.Warning | Where-Object { $_ } | Select-Object -Unique) }
}

Write-Host "`n1/4  Sound delay through $App"
$through = Measure-Output $into 5
Write-Host "2/4  The same without $App"
$direct = Measure-Output $real 1.5

$voice = $null
if ($cleaned) {
  Write-Host "3/4  Mic delay. Press Enter, then talk normally for 10 seconds, no long pauses." -ForegroundColor Cyan
  [void](Read-Host)
  try { $voice = [AudioCompare.Tool]::Mic($mic.Id, $cleaned.Id, 10) } catch { Write-Host "    $($_.Exception.InnerException.Message)" }
} else { Write-Host '3/4  Mic: skipped' }

Write-Host '4/4  CPU and memory: 30 s of silence, then 30 s with sound'
$idle = @(Measure-Usage $kind 30)
$noise = New-Object AudioCompare.Player $into.Id
$noise.Begin()
try { $busy = @(Measure-Usage $kind 30) } finally { $noise.End() }

$folder = Get-AppProcess $kind | ForEach-Object { $_.Values } | Where-Object { $_.ExecutablePath -match $kind.Folder } | Select-Object -First 1
$version = '?'; $disk = '?'
$exe = (Get-AppProcess $kind).Values | Where-Object { $_.Name -like "$($kind.Main)*" -and $_.ExecutablePath } | Select-Object -First 1
if ($exe) { $version = (Get-Item $exe.ExecutablePath).VersionInfo.ProductVersion }
if ($folder) {
  $root = [regex]::Match($folder.ExecutablePath, "^.*?$($kind.Folder)").Value
  $disk = '{0:N0} MB' -f ((Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB)
}
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem

Write-Host ''
Add-Line "$App $version, $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
Add-Line "PC: $($cpu.Name.Trim()), $([math]::Round($os.TotalVisibleMemorySize / 1MB)) GB, Windows build $($os.BuildNumber)"
Add-Line "Output: $($real.Name)"
Add-Line
if ($through -and $direct) {
  Add-Line "Sound delay added by ${App}:  $(Format-Ms ($through.Ms - $direct.Ms))"
  Add-Line "   through $App $(Format-Ms $through.Ms) ($($through.Count) tries, $(Format-Ms $through.Low) to $(Format-Ms $through.High)), without it $(Format-Ms $direct.Ms)"
  foreach ($w in @($through.Warnings) + @($direct.Warnings)) { if ($w) { Add-Line "   warning: $w" } }
} else { Add-Line "Sound delay: no clear result. Is $App playing on `"$($real.Name)`", not muted?" }
if ($voice -and $voice.Confidence -ge 1.3) { Add-Line "Mic delay added by ${App}:  $(Format-Ms $voice.Ms) (match x$($voice.Confidence.ToString('0.0', $inv))) $($voice.Warning)" }
elseif ($cleaned) { Add-Line "Mic delay: no clear result. Is the mic switched on in $App, and is it `"$($mic.Name)`"?" }
Add-Line "Disk: $disk"
foreach ($part in @(@('Silent', $idle), @('With sound', $busy))) {
  $mine = @($part[1] | Where-Object { $_.Name -ne 'audiodg' })
  $core = @($mine | Where-Object { $_.Name -eq $kind.Main })
  $windows = @($part[1] | Where-Object { $_.Name -eq 'audiodg' })
  Add-Line
  Add-Line "$($part[0]) (CPU is % of one core; this PC has $($cpu.NumberOfLogicalProcessors) threads)"
  foreach ($row in @(@("Everything $App runs, $($mine.Count) processes", $mine), @("  of that, $($kind.Main).exe", $core), @('Windows audio (audiodg), shared by all apps', $windows))) {
    $c = ($row[1] | Measure-Object Cpu -Sum).Sum; $m = ($row[1] | Measure-Object MB -Sum).Sum
    Add-Line ('  {0,-48} {1,6} % {2,7} MB' -f $row[0], ([double]$c).ToString('0.0', $inv), ([double]$m).ToString('0', $inv))
  }
}
$file = Join-Path $PSScriptRoot "audio-compare-$App-$(Get-Date -Format 'yyyyMMdd-HHmm').txt"
$report | Set-Content -LiteralPath $file -Encoding UTF8
Write-Host "`nSaved: $file" -ForegroundColor Green
