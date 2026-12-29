//! Start at login, as a LaunchAgent of the user's: a file that launchd reads at the next login. No rights needed, and
//! System Settings lists it under Login Items, where it can be switched off as well.

use crate::autostart::{escape, Autostart};
use std::path::{Path, PathBuf};

pub struct LaunchAgent {
    pub label: &'static str,
    /// Passed to the app, e.g. `--minimized`.
    pub args: &'static str,
}

impl LaunchAgent {
    fn file(&self) -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME").ok_or("there is no home folder")?;
        Ok(Path::new(&home).join("Library/LaunchAgents").join(format!("{}.plist", self.label)))
    }

    fn plist(&self, exe: &str) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{label}</string>
  <key>ProgramArguments</key><array><string>{exe}</string><string>{args}</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
"#,
            label = self.label,
            exe = escape(exe),
            args = self.args,
        )
    }

    fn own(&self) -> Result<String, String> {
        Ok(self.plist(&std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy()))
    }
}

impl Autostart for LaunchAgent {
    /// One that starts some other copy is not "on".
    fn is_enabled(&self) -> Result<bool, String> {
        Ok(std::fs::read_to_string(self.file()?).is_ok_and(|text| self.own().is_ok_and(|own| own == text)))
    }

    fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        let file = self.file()?;
        let done = if enabled {
            let text = self.own()?;
            file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(&file, text))
        } else {
            match std::fs::remove_file(&file) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                done => done,
            }
        };
        done.map_err(|e| format!("{}: {e}", file.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// macOS' own reader takes it, with a path that has to be escaped.
    #[test]
    fn launchd_can_read_it() {
        let agent = LaunchAgent { label: "dev.freeseries.test", args: "--minimized" };
        let file = std::env::temp_dir().join(format!("freeseries-agent-{}.plist", std::process::id()));
        std::fs::write(&file, agent.plist("/Applications/R&D <me>/FreeSeries")).unwrap();
        let read = std::process::Command::new("/usr/libexec/PlistBuddy").args(["-c", "Print :ProgramArguments:0"]).arg(&file).output().unwrap();
        let _ = std::fs::remove_file(&file);
        assert_eq!(String::from_utf8_lossy(&read.stdout).trim(), "/Applications/R&D <me>/FreeSeries");
    }
}
