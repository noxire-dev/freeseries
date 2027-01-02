//! Windows: our device is the default output while we play, so it has to be handed back, also after a crash.

mod autostart;
mod default;
mod handback;
mod setup;
mod sonar;

pub use default::{let_go, our_devices, start_watchdog, was_watchdog as did_another_job, Follow};
pub use handback::Turn;

use crate::autostart::Autostart;
use crate::setup::Setup;
use freeseries::platform::spatial::{Spatial, SpatialSound, WindowsSpatial};
use freeseries::platform::{Devices, Routing};
use freeseries::routing::AppRouting;
use std::os::windows::process::CommandExt;
use tauri::{Manager, State};

/// Who the user knows as the one that opens devices.
pub const SYSTEM: &str = "Windows";
pub const SOUND_SETTINGS: &str = "ms-settings:sound";
pub const CABLE_SITE: &str = "https://vb-audio.com/Cable/";
pub const MIC_BLOCKED: &str = "Mic failed: Windows blocks it. In Windows Settings, open Privacy & security, Microphone, and switch on \"Let desktop apps access your microphone\".";
pub const CABLE_FAILED: &str = "Mic failed: VB-CABLE doesn't open. Repair it on the Mic page.";

/// Restarts Windows. Without force, so a program with unsaved work can hold it up.
pub fn restart() -> Result<(), String> {
    let status = std::process::Command::new("shutdown.exe").args(["/r", "/t", "0"]).creation_flags(0x0800_0000).status(); // CREATE_NO_WINDOW
    match status {
        Ok(s) if s.success() => Ok(()),
        other => {
            log::warn!("restart: {other:?}");
            Err("Windows didn't restart. Restart it from the Start menu.".into())
        }
    }
}

/// The window is right as `tauri.conf.json` has it.
pub fn prepare(_: &mut tauri::Context) {}

/// What the commands find by its type.
pub fn manage(app: &tauri::App) -> tauri::Result<()> {
    let resources = app.path().resource_dir()?.join("resources");
    app.manage(Box::new(Routing) as Box<dyn AppRouting>);
    app.manage(Box::new(WindowsSpatial) as Box<dyn SpatialSound>);
    app.manage(Box::new(setup::ScriptSetup { script: resources.join("setup.ps1"), package: resources.join("fxvad"), data: app.path().app_data_dir()? }) as Box<dyn Setup>);
    Ok(())
}

pub fn on_event(_: &tauri::AppHandle, _: &tauri::RunEvent) {}

pub fn autostart(args: &'static str) -> Box<dyn Autostart> {
    Box::new(autostart::TaskScheduler { task: "freeseries", args })
}

/// 0.1.0 registered a Run-key entry instead; left behind it would launch a second time, late.
pub fn drop_old_autostart() {
    let _ = std::process::Command::new("reg.exe")
        .args(["delete", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run", "/v", "freeseries", "/f"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output();
}

/// The output Windows plays to by default, so setup can tell when the virtual device has taken over.
#[tauri::command(async)]
pub fn default_output() -> Option<String> {
    Devices.default_output_id()
}

/// Points Windows at our device: the last step of setup, once the engine is there to play what arrives.
#[tauri::command(async)]
pub fn make_default() -> Result<(), String> {
    default::make_ours()
}

/// Spatial sound of these devices. One that can't be asked is left out.
#[tauri::command(async)]
pub fn spatial_sound(spatial: State<Box<dyn SpatialSound>>, devices: Vec<String>) -> std::collections::HashMap<String, Spatial> {
    devices.into_iter().filter_map(|id| spatial.read(&id).ok().map(|s| (id, s))).collect()
}

/// `None`: Sonar has never been on this PC.
#[tauri::command(async)]
pub fn sonar_presets() -> Result<Option<Vec<sonar::SonarPreset>>, String> {
    sonar::presets()
}

#[tauri::command(async)]
pub fn set_spatial_sound(spatial: State<Box<dyn SpatialSound>>, device: String, format: String) -> Result<(), String> {
    let result = spatial.set(&device, &format);
    log::info!("spatial sound of {device} to {format}: {result:?}");
    result
}
