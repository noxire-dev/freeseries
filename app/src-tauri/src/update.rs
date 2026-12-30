//! New versions come from the GitHub releases of this repo: `latest.json` there names the newest one, and Tauri's
//! updater only runs an installer signed with our key (the public half is in tauri.conf.json).

use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The newer version the last check found, and whether we already let go of the audio for its installer.
#[derive(Default)]
pub struct Found(Mutex<Option<Update>>, Arc<AtomicBool>);

/// The version number of a newer release, or null when this is the newest.
#[tauri::command]
pub async fn check_update(app: AppHandle, found: State<'_, Found>) -> Result<Option<String>, String> {
    // Just before the installer starts, which ends this process without going through Quit.
    let (leaving, let_go) = (app.clone(), found.1.clone());
    let updater = app.updater_builder().timeout(Duration::from_secs(20)).on_before_exit(move || { let_go.store(true, Relaxed); crate::let_go(&leaving) }).build().map_err(|e| e.to_string())?;
    let mut update = updater.check().await.map_err(|e| e.to_string())?;
    if let Some(update) = &mut update {
        update.timeout = None; // that was for asking; a slow line may take minutes to download
    }
    let version = update.as_ref().map(|u| u.version.clone());
    *found.0.lock().unwrap() = update;
    Ok(version)
}

/// The release `check_update` found. Not always "v" and the version: one for a single system says so (tools/release.mjs).
/// Its files are at `releases/download/<tag>/<file>`.
#[tauri::command]
pub fn update_tag(found: State<Found>) -> Option<String> {
    let found = found.0.lock().unwrap();
    found.as_ref()?.download_url.path_segments()?.rev().nth(1).map(String::from)
}

/// Downloads what `check_update` found and installs it. On Windows the installer closes this app and starts the new one;
/// a Mac swaps the app under us, and we start it. `progress`: how much is here, 0 to 1. Only ever returns with an error.
#[tauri::command]
pub async fn install_update(app: AppHandle, found: State<'_, Found>, progress: Channel<f64>) -> Result<(), String> {
    let update = found.0.lock().unwrap().clone().ok_or("Look for a new version first.")?;
    log::info!("updating to {}", update.version);
    let mut have = 0;
    let result = update
        .download_and_install(
            |chunk, total| {
                have += chunk;
                if let Some(total) = total.filter(|&t| t > 0) {
                    let _ = progress.send(have as f64 / total as f64);
                }
            },
            || {},
        )
        .await;
    if result.is_ok() {
        log::info!("{} is in place, starting it", update.version);
        crate::let_go(&app);
        app.restart();
    }
    result.map_err(|e| {
        log::warn!("the update to {} failed: {e}", update.version);
        // The installer didn't start (an antivirus, say) and we are still here, with Windows' default handed back and the
        // headset let go. Starting over puts both right.
        if found.1.load(Relaxed) {
            app.restart();
        }
        e.to_string()
    })
}
