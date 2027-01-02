//! First-run setup: install the virtual audio device and give its endpoint our name.
//!
//! The work happens in `resources/setup.ps1`. Installing a driver needs admin rights, so that run
//! goes through a UAC prompt; naming the endpoint doesn't, so it runs quietly.

use crate::setup::{Cable, Setup};
use std::collections::BTreeMap;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, SystemTime};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct ScriptSetup {
    pub script: PathBuf,
    pub package: PathBuf,
    /// Where the app keeps its files.
    pub data: PathBuf,
}

/// Left in the app's folder when VB-CABLE was on this PC before FreeSeries: something else may need it, so the uninstaller
/// (windows/installer.nsi) then doesn't tick "Remove VB-CABLE".
const CABLE_WAS_HERE: &str = "cable-was-here";

/// `before`: whether the cable was there when setup started. Only a first setup can tell whose it is: once FreeSeries has
/// played, the cable may well have been installed for it.
fn note_whose_cable(data: &std::path::Path, before: bool) {
    let note = data.join(CABLE_WAS_HERE);
    if !before {
        let _ = std::fs::remove_file(note);
    } else if !data.join(crate::HANDBACK_FILE).exists() {
        if let Err(e) = std::fs::write(note, "") {
            log::warn!("couldn't note that VB-CABLE was here before: {e}");
        }
    }
}

/// Left in the app's folder when setup said the cable needs a restart. Its date tells whether there has been one.
const CABLE_NEEDS_RESTART: &str = "cable-needs-restart";

/// When Windows started. Shutting down with fast startup on doesn't count, and doesn't finish a driver's installation either.
fn started() -> SystemTime {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetTickCount64() -> u64;
    }
    SystemTime::now() - Duration::from_millis(unsafe { GetTickCount64() })
}

/// `asked`: when setup last asked for a restart.
fn cable_of(installed: bool, asked: Option<SystemTime>, started: SystemTime) -> Cable {
    match asked {
        _ if !installed => Cable::Missing,
        Some(at) if at > started => Cable::Restart,
        _ => Cable::Hidden,
    }
}

/// Whether Windows has a device for VB-CABLE, shown or not.
fn cable_installed() -> bool {
    let query = Command::new("reg.exe").args(["query", r"HKLM\SYSTEM\CurrentControlSet\Enum\ROOT\MEDIA", "/s", "/d", "/f", "VBAudioVACWDM"]).creation_flags(CREATE_NO_WINDOW).output();
    query.is_ok_and(|q| q.status.success())
}

/// Quotes a value as a PowerShell single-quoted string. PowerShell takes the curly quotes for the straight one.
fn quoted(value: &str) -> String {
    let quote = |c: char| matches!(c, '\'' | '\u{2018}'..='\u{201b}');
    format!("'{}'", value.chars().flat_map(|c| std::iter::repeat_n(c, if quote(c) { 2 } else { 1 })).collect::<String>())
}

/// The command that starts the script elevated and waits for it. 1223 is ERROR_CANCELLED: the user
/// said no to the UAC prompt.
fn elevated_command(script: &str, package: &str, result: &str, extra: &[&str]) -> String {
    let (script, package, result) = (format!("\"{script}\""), format!("\"{package}\""), format!("\"{result}\""));
    let args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &script, "-Pkg", &package, "-Result", &result];
    let list = args.iter().chain(extra).map(|a| quoted(a)).collect::<Vec<_>>().join(",");
    format!("try {{ $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList {list}; exit $p.ExitCode }} catch {{ exit 1223 }}")
}

/// The script's name for a channel. Nothing else from the page reaches the elevated command line.
fn channel_name(channel: &str) -> Result<&'static str, String> {
    match channel {
        "media" => Ok("Media"),
        "chat" => Ok("Chat"),
        other => Err(format!("There is no {other} channel.")),
    }
}

/// "FreeSeries Media={0.0.0.00000000}.{...};...": which name each endpoint had. Anything that isn't one of our channels
/// with a Windows endpoint id is left out.
fn known_names(known: &BTreeMap<String, String>) -> String {
    let named = known.iter().filter_map(|(channel, id)| {
        let name = if channel == "main" { "FreeSeries".to_string() } else { format!("FreeSeries {}", channel_name(channel).ok()?) };
        let id = id.strip_prefix("wasapi:").unwrap_or(id);
        (id.starts_with('{') && id.chars().all(|c| c.is_ascii_hexdigit() || "{}.-".contains(c))).then(|| format!("{name}={id}"))
    });
    named.collect::<Vec<_>>().join(";")
}

/// One run at a time: two would rename the same devices at once. The page starts some by itself.
static RUNNING: std::sync::Mutex<()> = std::sync::Mutex::new(());

impl ScriptSetup {
    fn run(&self, elevated: bool, extra: &[&str]) -> Result<Vec<String>, String> {
        let _one_at_a_time = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        // The process id: a development build runs beside the installed app.
        let result = std::env::temp_dir().join(format!("freeseries-setup-result-{}.txt", std::process::id()));
        let _ = std::fs::remove_file(&result);
        let (script, package, result_arg) = (self.script.to_string_lossy(), self.package.to_string_lossy(), result.to_string_lossy());

        let mut powershell = Command::new("powershell.exe");
        powershell.creation_flags(CREATE_NO_WINDOW).args(["-NoProfile", "-ExecutionPolicy", "Bypass"]);
        if elevated {
            powershell.args(["-Command", &elevated_command(&script, &package, &result_arg, extra)]);
        } else {
            powershell.args(["-File", &script, "-Pkg", &package, "-Result", &result_arg]).args(extra);
        }
        let status = powershell.status().map_err(|e| format!("Couldn't start PowerShell: {e}"))?;
        if status.code() == Some(1223) {
            return Err("Setup needs administrator rights to change the audio devices. Nothing was changed.".into());
        }

        // The script reports through the file: the elevated run is a different process tree.
        let report = std::fs::read_to_string(&result).map_err(|e| {
            log::warn!("setup: ended with {status} and no report: {e}");
            "Setup didn't finish, and left no report. Nothing may have been changed.".to_string()
        })?;
        let _ = std::fs::remove_file(&result);
        let mut lines = report.trim_start_matches('\u{feff}').lines().map(str::to_string);
        let verdict = lines.next().unwrap_or_default();
        let detail: Vec<String> = lines.collect();
        for line in &detail {
            log::info!("setup: {line}");
        }
        if detail.iter().any(|l| l == "cable: needs a restart") {
            if let Err(e) = std::fs::write(self.data.join(CABLE_NEEDS_RESTART), "") {
                log::warn!("couldn't note that VB-CABLE needs a restart: {e}");
            }
        }
        match verdict.strip_prefix("FAILED: ") {
            None if verdict == "OK" => Ok(detail),
            Some(reason) => {
                log::warn!("setup: ended with {status}: {reason}");
                Err(reason.to_string())
            }
            None => Err(format!("Setup reported something unexpected: {verdict}")),
        }
    }
}

impl Setup for ScriptSetup {
    fn install_device(&self, cable: bool) -> Result<Vec<String>, String> {
        note_whose_cable(&self.data, !super::default::cables().is_empty());
        super::default::keeping_the_default(|| self.run(true, if cable { &["-Cable"] } else { &[] }))
    }

    fn install_cable(&self) -> Result<Vec<String>, String> {
        note_whose_cable(&self.data, !super::default::cables().is_empty());
        self.run(true, &["-CableOnly"])
    }

    fn cable(&self) -> Cable {
        let asked = std::fs::metadata(self.data.join(CABLE_NEEDS_RESTART)).and_then(|m| m.modified()).ok();
        cable_of(cable_installed(), asked, started())
    }

    fn name_device(&self, known: &BTreeMap<String, String>) -> Result<Vec<String>, String> {
        self.run(false, &["-RenameOnly", "-Known", &known_names(known)])
    }

    fn add_channel_device(&self, channel: &str) -> Result<Vec<String>, String> {
        let channel = channel_name(channel)?;
        super::default::keeping_the_default(|| self.run(true, &["-AddInstance", "-Channel", channel]))
    }

    fn remove_channel_device(&self, channel: &str) -> Result<Vec<String>, String> {
        let channel = channel_name(channel)?;
        super::default::keeping_the_default(|| self.run(true, &["-RemoveInstance", "-Channel", channel]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_channels_reach_the_elevated_script() {
        assert_eq!(channel_name("chat"), Ok("Chat"));
        assert_eq!(channel_name("media"), Ok("Media"));
        assert!(channel_name("Chat' ; calc").is_err());
    }

    #[test]
    fn only_our_channels_and_real_endpoints_are_named_again() {
        let id = "{0.0.0.00000000}.{0a1b2c3d-1111-2222-3333-444455556666}";
        let known = [("main", format!("wasapi:{id}")), ("chat", id.into()), ("media", "x;-AddInstance".into()), ("other", id.into())];
        assert_eq!(known_names(&known.map(|(k, v)| (k.to_string(), v)).into()), format!("FreeSeries Chat={id};FreeSeries={id}"));
    }

    #[test]
    fn curly_quotes_do_not_end_a_string() {
        assert_eq!(quoted("Dara O\u{2019}Neil"), "'Dara O\u{2019}\u{2019}Neil'");
        assert_eq!(quoted("\u{2018}\u{201a}\u{201b}\u{201c}"), "'\u{2018}\u{2018}\u{201a}\u{201a}\u{201b}\u{201b}\u{201c}'");
    }

    /// A folder of its own for one test, gone afterwards.
    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Folder {
            let dir = std::env::temp_dir().join(format!("freeseries-{}-{name}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Folder(dir)
        }
        fn script(&self, name: &str, text: &str) -> ScriptSetup {
            let script = self.0.join(name);
            std::fs::write(&script, text).unwrap();
            ScriptSetup { script, package: self.0.clone(), data: self.0.clone() }
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn two_runs_do_not_read_each_others_result() {
        let dir = Folder::new("two-runs");
        // Each writes its report, then stays a moment, in which the other one must not write.
        let stub = |report: &str| format!("param($Pkg, $Result, [switch]$RenameOnly, $Known)\nSet-Content $Result '{report}'\nfor ($i = 0; $i -lt 30 -and (Get-Content $Result) -eq '{report}'; $i++) {{ Start-Sleep -Milliseconds 20 }}");
        let (good, bad) = (dir.script("good.ps1", &stub("OK")), dir.script("bad.ps1", &stub("FAILED: other run")));
        let (good, bad) = std::thread::scope(|s| {
            let (good, bad) = (s.spawn(|| good.name_device(&BTreeMap::new())), s.spawn(|| bad.name_device(&BTreeMap::new())));
            (good.join().unwrap(), bad.join().unwrap())
        });
        assert_eq!((good, bad), (Ok(vec![]), Err("other run".into())));
    }

    /// The real setup.ps1 with the parts that touch Windows replaced. `devices` are the active endpoints, "name=id;...", or "off" for one that is switched off,
    /// `arrives` what Windows shows after an install, `pnp` the driver's state in Device Manager.
    /// Returns the outcome, how many devices were installed, and the endpoints afterwards.
    fn setup_on(pc: &str, devices: &str, arrives: &str, pnp: &str, extra: &[&str]) -> (Result<Vec<String>, String>, usize, String) {
        let (outcome, installs, after, _) = setup_with_cable(pc, devices, arrives, pnp, "", extra);
        (outcome, installs, after)
    }

    /// `cable`: "" installs and shows up at once, "there" is installed already, "off" too and switched off, "asleep" comes back
    /// when it is started again, "broken" when it is installed again, "late" shows up after a restart, "damaged"
    /// is a package that isn't VB-Audio's. Also returns how its installer was called.
    fn setup_with_cable(pc: &str, devices: &str, arrives: &str, pnp: &str, cable: &str, extra: &[&str]) -> (Result<Vec<String>, String>, usize, String, String) {
        const FAKES: &str = r#"
$env:FAKE_PC = $PSScriptRoot.Replace('\\?\', '')
$env:ProgramFiles = $env:FAKE_PC # nobody's FxSound
function Checkpoint-Computer { }
function Start-Sleep { }
$script:cableThere = 'there', 'off', 'asleep', 'broken' -contains '@CABLE@'
function Enable-PnpDevice { }
function Start-Process {
    param($FilePath, $ArgumentList, [switch]$PassThru)
    if (-not (Test-Path -LiteralPath $FilePath)) { throw 'not unpacked' }
    Add-Content -LiteralPath "$env:FAKE_PC\cable.txt" "$ArgumentList"
    if ('', 'broken' -contains '@CABLE@') { [Endpoint]::Cable = $true }
    $script:cableThere = $true
    return [pscustomobject]@{} | Add-Member -PassThru ScriptMethod WaitForExit { $true }
}
function pnputil.exe { Add-Content -LiteralPath "$env:FAKE_PC\cable.txt" "$args"; $global:LASTEXITCODE = [int]'0@PNPUTIL@'; if ('@CABLE@' -eq 'asleep') { [Endpoint]::Cable = $true } }
function Get-PnpDeviceProperty { param($InstanceId, $KeyName) [pscustomobject]@{ Data = "ROOT\MEDIA\of $InstanceId" } }
function Get-PnpDevice { if ('@PNPUTIL@') { foreach ($id in 'main', 'chat') { [pscustomobject]@{ HardwareID = @('Root\FXVAD'); InstanceId = "ROOT\MEDIA\of SWD\MMDEVAPI\$id"; Status = 'OK'; Problem = 'CM_PROB_NONE' } }; return }
    if ($script:cableThere) { [pscustomobject]@{ HardwareID = @('VBAudioVACWDM'); InstanceId = 'ROOT\MEDIA\0009'; Status = 'OK'; Problem = 'CM_PROB_NONE' } }; if ('@PNP@') { [pscustomobject]@{ HardwareID = @('Root\FXVAD'); InstanceId = 'ROOT\MEDIA\0001'; Status = $(if ('@PNP@' -eq 'CM_PROB_NONE') { 'OK' } else { 'Error' }); Problem = '@PNP@' } } }
class RootDev {
    static [bool] Install([string]$inf, [string]$id) {
        Add-Content -LiteralPath "$env:FAKE_PC\installs.txt" 'one'
        if ('@ARRIVES@' -eq 'dies') { [Environment]::Exit(3) }
        if ('@ARRIVES@') { [Endpoint]::All += '@ARRIVES@' }
        return $false
    }
}
class Endpoint {
    static [string[]]$All = @('@DEVICES@' -split ';' | Where-Object { $_ -and $_ -ne 'off' })
    static [bool]$Cable = '@CABLE@' -eq 'there'
    static [string[]] Show([string]$driver) { if ('@CABLE@' -eq 'off') { [Endpoint]::Cable = $true; return @('input') }; return @() }
    static [bool] Has([int]$flow, [string]$driver) { return [Endpoint]::Cable }
    static [string[]] Defaults() { return @() }
    static [string[]] PutBack([string[]]$before, [string]$driver) { return @() }
    static [bool] SwitchedOff([string]$driver) { return '@DEVICES@' -eq 'off' }
    static [string[]] List([string]$driver) { return [Endpoint]::All }
    static [string[]] Rename([string]$driver, [string[]]$names, [string[]]$known, [string[]]$foreign, [bool]$apply) {
        $done = @()
        for ($i = 0; $i -lt [Endpoint]::All.Count; $i++) {
            $name, $id = [Endpoint]::All[$i] -split '='
            if ($name -notlike 'FreeSeries*') {
                $name = $names | Where-Object { $n = $_; -not ([Endpoint]::All | Where-Object { $_ -like "$n=*" }) } | Select-Object -First 1
                [Endpoint]::All[$i] = "$name=$id"
            }
            $done += $name
        }
        Set-Content -LiteralPath "$env:FAKE_PC\after.txt" ([Endpoint]::All -join ';') -NoNewline
        return $done
    }
    static [string] Name([int]$flow, [string]$driver, [string]$from, [string]$to, [bool]$apply) { if ('@PNPUTIL@') { Add-Content -LiteralPath "$env:FAKE_PC\cable.txt" "$from -> $to" }; return '' }
    static [string] Hide([int]$flow, [string]$driver, [string]$name, [bool]$apply) { return '' }
}
"#;
        let real = include_str!("../../../resources/setup.ps1").replace("\r\n", "\n");
        let (before, rest) = real.split_once("Add-Type -TypeDefinition @'").unwrap();
        let (_, after) = rest.split_once("\n'@\n").unwrap();
        let start = "$ErrorActionPreference = 'Stop'\n";
        assert!(before.contains(start));
        // "pnputil <code>": a PC whose devices can be taken away, which ends with that code.
        let fakes = FAKES.replace("@PNPUTIL@", pnp.strip_prefix("pnputil ").unwrap_or("")).replace("@PNP@", pnp).replace("@ARRIVES@", arrives).replace("@DEVICES@", devices).replace("@CABLE@", cable);
        let text = format!("{before}\n{after}").replacen(start, &format!("{start}{fakes}"), 1);

        // The signature check is the real one, on the real files, in a folder PowerShell would read as a pattern.
        let dir = Folder::new(&format!("{pc} [audio]"));
        for file in ["fxvad.sys", "fxvadntamd64.cat"] {
            std::fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/fxvad").join(file), dir.0.join(file)).unwrap();
        }
        let package = "vbcable/VBCABLE_Driver_Pack46.zip";
        std::fs::create_dir_all(dir.0.join("vbcable")).unwrap();
        let mut zip = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join(package)).unwrap();
        if cable == "damaged" {
            zip[1000] ^= 1;
        }
        std::fs::write(dir.0.join(package), zip).unwrap();
        // Tauri hands out its resource folder as \\?\C:\..., and half of Windows PowerShell can't read that.
        let mut setup = dir.script("setup.ps1", &text);
        setup.script = std::fs::canonicalize(&setup.script).unwrap();
        setup.package = std::fs::canonicalize(&setup.package).unwrap();
        let outcome = setup.run(false, extra);
        let read = |name: &str| std::fs::read_to_string(dir.0.join(name)).unwrap_or_default();
        (outcome, read("installs.txt").lines().count(), read("after.txt").trim().to_string(), read("cable.txt").trim().to_string())
    }

    const ADD_MEDIA: [&str; 3] = ["-AddInstance", "-Channel", "Media"];

    #[test]
    fn a_device_that_came_late_is_named_and_not_installed_again() {
        let (outcome, installs, _) = setup_on("slow", "FreeSeries=main", "", "CM_PROB_NONE", &ADD_MEDIA);
        assert!(outcome.unwrap_err().contains("Restart the PC"));
        assert_eq!(installs, 1);
        // The PC was restarted, the device is there now, and the same button is pressed again.
        let (outcome, installs, after) = setup_on("restarted", "FreeSeries=main;Speakers=new", "", "CM_PROB_NONE", &ADD_MEDIA);
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!((installs, after.as_str()), (0, "FreeSeries=main;FreeSeries Media=new"));
    }

    #[test]
    fn a_channel_is_still_installed_when_nothing_waits_for_its_name() {
        let (outcome, installs, after) = setup_on("quick", "FreeSeries=main", "Speakers=new", "CM_PROB_NONE", &ADD_MEDIA);
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!((installs, after.as_str()), (1, "FreeSeries=main;FreeSeries Media=new"));
        // The one without a name is the main device, which lost it: that is not the Media that was asked for.
        let (outcome, installs, after) = setup_on("nameless", "Speakers=main", "Speakers=new", "CM_PROB_NONE", &ADD_MEDIA);
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!((installs, after.as_str()), (1, "FreeSeries=main;FreeSeries Media=new"));
    }

    #[test]
    fn a_device_that_is_switched_off_is_named_as_the_reason() {
        let (outcome, installs, _) = setup_on("sound-off", "off", "", "CM_PROB_NONE", &[]);
        assert_eq!((outcome, installs), (Err("The FreeSeries device is there but switched off. In Windows Settings, open System, Sound, All sound devices, choose FreeSeries and press Allow.".into()), 0));
        // Install pressed again without the restart it asked for: Windows hasn't shown the device yet, it isn't off.
        assert!(setup_on("unseen", "", "", "CM_PROB_NONE", &[]).0.unwrap_err().contains("Restart the PC"));
        let (outcome, installs, _) = setup_on("manager-off", "", "Speakers=new", "CM_PROB_DISABLED", &[]);
        assert_eq!((outcome, installs), (Err("The FreeSeries device is there but switched off. Enable it in Device Manager, where it is called FxSound Audio Enhancer.".into()), 0));
        // Naming alone runs by itself, also for the cable: no device of ours is no failure there.
        assert!(setup_on("rename", "", "", "CM_PROB_NONE", &["-RenameOnly"]).0.is_ok());
        // And a PC without the driver gets it.
        let (outcome, installs, after) = setup_on("fresh", "", "Speakers=new", "", &[]);
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!((installs, after.as_str()), (1, "FreeSeries=new"));
    }

    #[test]
    fn a_cable_that_is_installed_and_not_shown_is_brought_back() {
        let repair = |cable: &str| {
            let (outcome, installs, _, called) = setup_with_cable(&format!("repair-{cable}"), "", "", "", cable, &["-CableOnly"]);
            assert_eq!(installs, 0);
            assert!(outcome.is_ok(), "{cable}: {outcome:?}");
            called.replace("\r\n", "\n")
        };
        assert_eq!(repair("off"), "", "switching it on is enough");
        assert_eq!(repair("asleep"), r"/restart-device ROOT\MEDIA\0009");
        assert_eq!(repair("broken"), "/restart-device ROOT\\MEDIA\\0009\n/remove-device ROOT\\MEDIA\\0009\n-i -h");
        assert_eq!(repair("there"), r"/restart-device ROOT\MEDIA\0009", "shown, but it didn't open");
        // First setup does the same for one that isn't shown.
        let (outcome, _, _, _) = setup_with_cable("setup-off", "", "Speakers=new", "", "off", &["-Cable"]);
        assert_eq!(problem(&outcome), None);
    }

    #[test]
    fn a_cable_waits_for_a_restart_only_until_there_was_one() {
        let (before, started, after) = (SystemTime::UNIX_EPOCH, SystemTime::UNIX_EPOCH + Duration::from_secs(60), SystemTime::UNIX_EPOCH + Duration::from_secs(90));
        assert_eq!(cable_of(false, Some(after), started), Cable::Missing);
        assert_eq!(cable_of(true, Some(after), started), Cable::Restart);
        assert_eq!(cable_of(true, Some(before), started), Cable::Hidden);
        assert_eq!(cable_of(true, None, started), Cable::Hidden);
        assert!(super::started() < SystemTime::now());
    }

    fn problem(outcome: &Result<Vec<String>, String>) -> Option<String> {
        outcome.as_ref().unwrap().iter().find_map(|l| l.strip_prefix("cable problem: ").map(str::to_string))
    }

    #[test]
    fn the_cable_comes_along_with_the_device() {
        let (outcome, installs, after, called) = setup_with_cable("both", "", "Speakers=new", "", "", &["-Cable"]);
        assert_eq!((problem(&outcome), installs, after.as_str(), called.as_str()), (None, 1, "FreeSeries=new", "-i -h"));
        let (outcome, _, _, called) = setup_with_cable("has-one", "", "Speakers=new", "", "there", &["-Cable"]);
        assert_eq!((problem(&outcome), called.as_str()), (None, ""), "one that is there is left alone");
    }

    #[test]
    fn a_cable_that_fails_does_not_fail_the_device() {
        let (outcome, installs, _, _) = setup_with_cable("late", "", "Speakers=new", "", "late", &["-Cable"]);
        assert!(problem(&outcome).unwrap().contains("after a restart"));
        assert_eq!(installs, 1);
        let (outcome, _, after, called) = setup_with_cable("damaged", "", "Speakers=new", "", "damaged", &["-Cable"]);
        assert!(problem(&outcome).unwrap().contains("damaged"));
        assert_eq!((after.as_str(), called.as_str()), ("FreeSeries=new", ""), "what isn't VB-Audio's is not run");
    }

    #[test]
    fn the_cable_asked_for_alone_counts_and_leaves_the_device() {
        let (outcome, installs, _, _) = setup_with_cable("alone", "", "", "", "late", &["-CableOnly"]);
        assert!(outcome.unwrap_err().contains("after a restart"));
        assert_eq!(installs, 0);
        assert!(setup_with_cable("alone-ok", "", "", "", "", &["-CableOnly"]).0.is_ok());
    }

    #[test]
    fn taking_a_channel_away_takes_only_that_one() {
        let remove = |pc: &str, code: u32, channel: &str| {
            let (outcome, installs, _, steps) = setup_with_cable(pc, "FreeSeries=main;FreeSeries Chat=chat", "", &format!("pnputil {code}"), "", &["-RemoveInstance", "-Channel", channel]);
            assert_eq!(installs, 0);
            (outcome, steps.replace("\r\n", "\n"))
        };
        // Its name goes first: Windows gives the next device this one's place, name and all, and that may be another channel.
        let (outcome, steps) = remove("take-chat", 0, "Chat");
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!(steps, "FreeSeries Chat -> Removed channel\n/remove-device ROOT\\MEDIA\\of SWD\\MMDEVAPI\\chat");
        // Windows refuses: it is still the Chat channel.
        let (outcome, steps) = remove("keep-chat", 5, "Chat");
        assert!(outcome.unwrap_err().contains("wouldn't remove"));
        assert!(steps.ends_with("Removed channel -> FreeSeries Chat"), "{steps}");
        // One that isn't there takes nothing else along.
        let (outcome, steps) = remove("no-media", 0, "Media");
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!(steps, "");
    }

    #[test]
    fn a_setup_that_dies_halfway_says_so() {
        let error = setup_on("dies", "", "dies", "", &[]).0.unwrap_err();
        assert!(error.contains("stopped halfway"), "{error}");
    }

    #[test]
    fn a_cable_from_before_freeseries_is_remembered() {
        let dir = Folder::new("whose-cable");
        let noted = || dir.0.join(CABLE_WAS_HERE).exists();
        note_whose_cable(&dir.0, true);
        assert!(noted());
        note_whose_cable(&dir.0, false); // it was removed since, and this one is ours
        assert!(!noted());
        std::fs::write(dir.0.join(crate::HANDBACK_FILE), "{}").unwrap();
        note_whose_cable(&dir.0, true); // setup run again
        assert!(!noted());
    }

    #[test]
    fn elevated_command_survives_spaces_and_apostrophes() {
        let cmd = elevated_command(r"C:\Users\Dara O'Neil\App Data\setup.ps1", r"C:\pkg dir", r"C:\Temp\r.txt", &["-AddInstance"]);
        // Paths with spaces stay one argument (inner double quotes), apostrophes are doubled.
        assert!(cmd.contains(r#"'"C:\Users\Dara O''Neil\App Data\setup.ps1"'"#), "{cmd}");
        assert!(cmd.contains(r#"'-Pkg','"C:\pkg dir"'"#), "{cmd}");
        assert!(cmd.contains("-Verb RunAs -Wait"));
        assert!(cmd.contains(r#""C:\Temp\r.txt"','-AddInstance'"#), "{cmd}");
        assert!(cmd.ends_with("catch { exit 1223 }"));
    }
}
