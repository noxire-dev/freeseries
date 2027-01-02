//! macOS: nothing has to be handed back. When we are gone, macOS plays the apps itself.

mod autostart;
mod setup;

use crate::autostart::Autostart;
use crate::setup::Setup;
use freeseries::platform::{taps, Routing};
use freeseries::routing::AppRouting;
use tauri::Manager;

/// Who the user knows as the one that opens devices.
pub const SYSTEM: &str = "macOS";
pub const SOUND_SETTINGS: &str = "x-apple.systempreferences:com.apple.Sound-Settings.extension";
pub const CABLE_SITE: &str = "https://existential.audio/blackhole/";
pub const MIC_BLOCKED: &str = "Mic failed: macOS blocks it. In System Settings, open Privacy & Security, Microphone, and switch on FreeSeries.";
pub const CABLE_FAILED: &str = "Mic failed: the virtual cable doesn't open. Restart the Mac, or install the cable again.";

/// The page draws its own title bar. macOS' three buttons sit on it; ours are for Windows.
/// In the config, because decorations switched on later undo the overlay.
pub fn prepare(context: &mut tauri::Context) {
    for window in &mut context.config_mut().app.windows {
        window.decorations = true;
        window.title_bar_style = tauri::TitleBarStyle::Overlay;
        window.hidden_title = true;
    }
}

/// What the commands find by its type.
pub fn manage(app: &tauri::App) -> tauri::Result<()> {
    app.manage(Box::new(Routing) as Box<dyn AppRouting>);
    app.manage(Box::new(setup::Permission) as Box<dyn Setup>);
    Ok(())
}

/// The Dock icon, or the app opened again while its window is closed.
pub fn on_event(app: &tauri::AppHandle, event: &tauri::RunEvent) {
    if let tauri::RunEvent::Reopen { .. } = event {
        crate::show_main(app);
    }
}

pub fn autostart(args: &'static str) -> Box<dyn Autostart> {
    Box::new(autostart::LaunchAgent { label: "dev.freeseries.app", args })
}

pub fn drop_old_autostart() {}

/// No second process looks after a crash here.
pub fn did_another_job() -> bool {
    false
}

pub fn start_watchdog(_: &std::path::Path) {}

pub type Turn = ();

pub struct Follow;

impl Follow {
    pub fn start(_: std::path::PathBuf) -> Follow {
        Follow
    }

    pub fn follow(&mut self, _: &tauri::AppHandle, _: &freeseries::engine::Status, _failing: bool, _: std::time::Instant) -> Option<String> {
        None
    }
}

/// Nothing here needs one.
pub fn restart() -> Result<(), String> {
    Err("Restart the Mac from the Apple menu.".into())
}

/// Only for taking apps off them, which nothing needs here.
pub fn our_devices() -> Vec<String> {
    Vec::new()
}

pub fn let_go(_: &tauri::AppHandle) {}

/// The channels take the sound from the apps wherever macOS plays it, so while we may listen, that is into us.
#[tauri::command(async)]
pub fn default_output() -> Option<String> {
    if taps::allowed() { Some(taps::MAIN.into()) } else { taps::default_output() }
}

#[tauri::command]
pub fn make_default() {}

/// macOS has none of its own to switch.
#[tauri::command]
pub fn spatial_sound(devices: Vec<String>) -> std::collections::HashMap<String, ()> {
    let _ = devices;
    Default::default()
}

/// Not looked for there.
#[tauri::command]
pub fn sonar_presets() -> Option<()> {
    None
}

#[tauri::command]
pub fn set_spatial_sound() -> Result<(), String> {
    Err("unsupported".into())
}
