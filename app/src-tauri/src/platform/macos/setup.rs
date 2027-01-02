//! macOS needs no device of ours: hearing the apps takes a permission, and asking for that is the whole setup.

use crate::setup::{Cable, Setup};
use freeseries::platform::permission::{SYSTEM_AUDIO, allowed, ask, Allowed};
use std::collections::BTreeMap;

pub struct Permission;

const REFUSED: &str = "macOS doesn't let FreeSeries hear your apps. Switch it on in System Settings, Privacy & Security, Screen & System Audio Recording, under System Audio Recording Only.";

impl Setup for Permission {
    /// Waits for the user's answer. macOS asks once: after a no it is System Settings.
    fn install_device(&self, _: bool) -> Result<Vec<String>, String> {
        let yes = match allowed(SYSTEM_AUDIO) {
            Allowed::Yes => true,
            Allowed::No => false,
            Allowed::Unasked => {
                let (tx, rx) = std::sync::mpsc::channel();
                ask(SYSTEM_AUDIO, move |yes| _ = tx.send(yes));
                rx.recv().unwrap_or(false)
            }
        };
        if yes { Ok(vec!["macOS lets FreeSeries hear your apps".into()]) } else { Err(REFUSED.into()) }
    }

    fn install_cable(&self) -> Result<Vec<String>, String> {
        Err("On a Mac you install the virtual cable yourself.".into())
    }

    fn cable(&self) -> Cable {
        Cable::Missing
    }

    fn name_device(&self, _: &BTreeMap<String, String>) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }

    /// Every channel is there from the start.
    fn add_channel_device(&self, _: &str) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }

    fn remove_channel_device(&self, _: &str) -> Result<Vec<String>, String> {
        Err("On a Mac the channels are always there.".into())
    }
}
