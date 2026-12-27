//! First-run setup: install the virtual audio device and give its endpoint our name.
//!
//! The work happens in `resources/setup.ps1`. Installing a driver needs admin rights, so that run
//! goes through a UAC prompt; naming the endpoint doesn't, so it runs quietly.

use std::collections::BTreeMap;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub trait Setup: Send + Sync {
    /// Installs the driver (UAC prompt) and names the endpoint. Returns what was done, line by line.
    fn install_device(&self) -> Result<Vec<String>, String>;
    /// Names the endpoint of an already installed driver. No prompt. `known`: device id by channel, from when the names were right.
    fn name_device(&self, known: &BTreeMap<String, String>) -> Result<Vec<String>, String>;
    /// Installs one more instance of the driver (UAC prompt): the virtual device behind another channel.
    /// `channel`: "media" or "chat".
    fn add_channel_device(&self, channel: &str) -> Result<Vec<String>, String>;
}

pub struct ScriptSetup {
    pub script: PathBuf,
    pub package: PathBuf,
}

/// Quotes a value as a PowerShell single-quoted string.
fn quoted(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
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
        other => Err(format!("There is no {other} channel to add.")),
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

impl ScriptSetup {
    fn run(&self, elevated: bool, extra: &[&str]) -> Result<Vec<String>, String> {
        let result = std::env::temp_dir().join("freeseries-setup-result.txt");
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
            return Err("Setup needs administrator rights to install the audio device. Nothing was changed.".into());
        }

        // The script reports through the file: the elevated run is a different process tree.
        let report = std::fs::read_to_string(&result).map_err(|_| "Setup didn't finish, and left no report. Nothing may have been changed.".to_string())?;
        let mut lines = report.trim_start_matches('\u{feff}').lines().map(str::to_string);
        let verdict = lines.next().unwrap_or_default();
        let detail: Vec<String> = lines.collect();
        for line in &detail {
            log::info!("setup: {line}");
        }
        match verdict.strip_prefix("FAILED: ") {
            None if verdict == "OK" => Ok(detail),
            Some(reason) => Err(reason.to_string()),
            None => Err(format!("Setup reported something unexpected: {verdict}")),
        }
    }
}

impl Setup for ScriptSetup {
    fn install_device(&self) -> Result<Vec<String>, String> {
        self.run(true, &[])
    }

    fn name_device(&self, known: &BTreeMap<String, String>) -> Result<Vec<String>, String> {
        self.run(false, &["-RenameOnly", "-Known", &known_names(known)])
    }

    fn add_channel_device(&self, channel: &str) -> Result<Vec<String>, String> {
        self.run(true, &["-AddInstance", "-Channel", channel_name(channel)?])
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
