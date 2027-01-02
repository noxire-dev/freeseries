//! First-run setup: what it takes until there is a FreeSeries for apps to play into.

use std::collections::BTreeMap;

/// What stands between this PC and a virtual microphone that isn't listed.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Cable {
    Missing,
    /// Installed, and it shows up after a restart that hasn't happened yet.
    Restart,
    /// Installed, and not listed all the same.
    Hidden,
}

pub trait Setup: Send + Sync {
    /// Installs the driver (UAC prompt) and names the endpoint. `cable`: the virtual microphone too, under the same prompt.
    /// Returns what was done, line by line. A cable that didn't install fails nothing: a line starts with "cable problem: ".
    fn install_device(&self, cable: bool) -> Result<Vec<String>, String>;
    /// Installs only the virtual microphone, or repairs it (UAC prompt).
    fn install_cable(&self) -> Result<Vec<String>, String>;
    /// For when the virtual microphone isn't listed.
    fn cable(&self) -> Cable;
    /// Names the endpoint of an already installed driver. No prompt. `known`: device id by channel, from when the names were right.
    fn name_device(&self, known: &BTreeMap<String, String>) -> Result<Vec<String>, String>;
    /// Installs one more instance of the driver (UAC prompt): the virtual device behind another channel.
    /// `channel`: "media" or "chat".
    fn add_channel_device(&self, channel: &str) -> Result<Vec<String>, String>;
    /// Takes that device off the PC again (UAC prompt).
    fn remove_channel_device(&self, channel: &str) -> Result<Vec<String>, String>;
}
