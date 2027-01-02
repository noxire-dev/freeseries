//! The Windows default output while FreeSeries runs, and handing it back when it doesn't: which devices are ours, what
//! `handback.rs` decides applied to this PC, and the watchdog that outlives a crash.

use super::handback;
use crate::{resume, App, HANDBACK_FILE, RESUME_FILE};
use freeseries::platform::default_output::{DefaultOutput, Role, WindowsDefaults, ROLES};
use freeseries::engine::{AudioBackend, DeviceInfo, Status};
use freeseries::platform::{routing::WindowsRouting, wasapi::Wasapi};
use freeseries::routing::AppRouting;
use std::os::windows::process::CommandExt;
use std::time::Instant;
use tauri::Manager;

/// Points Windows at our device.
pub fn make_ours() -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("The Windows default belongs to the installed app, not to a development build.".into());
    }
    let main = main_virtual_device(&virtual_devices()).ok_or("The FreeSeries audio device isn't there.")?;
    ROLES.into_iter().try_for_each(|role| WindowsDefaults.set(role, &main))
}

/// Our virtual devices: the endpoints of the FxSound driver that carry our name. Someone who uses FxSound itself has one
/// more, which is none of our business. With no name left at all (a Windows update can take them) they all count.
fn virtual_devices() -> Vec<DeviceInfo> {
    ours_of(&Wasapi.outputs().unwrap_or_default())
}

/// The devices of our channels, by id.
pub fn our_devices() -> Vec<String> {
    ids(virtual_devices())
}

fn ours_of(all: &[DeviceInfo]) -> Vec<DeviceInfo> {
    let driver: Vec<DeviceInfo> = all.iter().filter(|d| d.name.to_lowercase().contains("fxsound")).cloned().collect();
    let named: Vec<DeviceInfo> = driver.iter().filter(|d| d.name.to_lowercase().starts_with("freeseries")).cloned().collect();
    if named.is_empty() { driver } else { named }
}

/// Our devices, and what can be listened on without us: no virtual device, no end of the mic cable. `None`: the list
/// couldn't be had, which is not the same as there being nothing on it.
fn listed() -> Option<(Vec<DeviceInfo>, Vec<String>)> {
    let virtual_one = |name: &str| ["fxsound", "vb-audio virtual cable"].iter().any(|v| name.to_lowercase().contains(v));
    let all = Wasapi.outputs().ok()?;
    Some((ours_of(&all), all.into_iter().filter(|d| !virtual_one(&d.name)).map(|d| d.id).collect()))
}

fn ids(devices: Vec<DeviceInfo>) -> Vec<String> {
    devices.into_iter().map(|d| d.id).collect()
}

/// Runs an installation of ours without letting Windows move its default onto the new device.
pub fn keeping_the_default<T>(install: impl FnOnce() -> T) -> T {
    use freeseries::platform::default_output::undo_grab;
    let before: Vec<_> = ROLES.into_iter().filter_map(|role| Some((role, WindowsDefaults.get(role)?))).collect();
    let result = install();
    undo_grab(&WindowsDefaults, &ids(virtual_devices()), &before);
    result
}

/// The playback ends of VB-CABLE: what goes in there comes out as a microphone, not as sound.
pub fn cables() -> Vec<String> {
    Wasapi.outputs().unwrap_or_default().into_iter().filter(|d| d.name.to_lowercase().contains("vb-audio virtual cable")).map(|d| d.id).collect()
}

/// The one Windows should play into: setup names it plain "FreeSeries", the channels "FreeSeries Media" and so on.
fn main_virtual_device(ours: &[DeviceInfo]) -> Option<String> {
    ours.iter().find(|d| d.name.to_lowercase().starts_with("freeseries (")).or(ours.first()).map(|d| d.id.clone())
}

/// What the tooltip says when Windows plays to a device that isn't ours, so past the EQ and the mixer: Windows likes to
/// take a new device for its default. It may be the user's choice, so it is only said.
fn plays_past_us(default: &str, all: &[DeviceInfo]) -> Option<String> {
    let device = all.iter().find(|d| d.id == default)?;
    (!ours_of(all).contains(device)).then(|| format!("Windows plays to {}, past FreeSeries. Open FreeSeries to change that.", device.name))
}

type WindowsHandback = handback::Handback<WindowsDefaults, handback::FileStore>;

/// Outlives us, so it can act when we can't: a crash, End task.
pub fn start_watchdog(state_file: &std::path::Path) {
    if cfg!(debug_assertions) {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        let spawned = std::process::Command::new(exe).arg(handback::WATCHDOG).arg(std::process::id().to_string()).arg(state_file).creation_flags(0x0800_0000).spawn(); // CREATE_NO_WINDOW
        if let Err(e) = spawned {
            log::warn!("no watchdog: a crash would leave Windows playing into nothing ({e})");
        }
    }
}

/// Keeps the Windows default where the engine is. A development build leaves it alone: it belongs to the installed app.
pub struct Follow {
    installed: bool,
    lock: std::path::PathBuf,
    /// Held for as long as we run: the watchdog of an earlier FreeSeries ends when it sees it.
    running: Option<std::fs::File>,
    handback: WindowsHandback,
    playing_on: Option<String>,
    upkeep: handback::Upkeep,
    /// The Windows default as last looked at, when, and what there is to say about it.
    default: Option<String>,
    default_seen: Instant,
    past_us: Option<String>,
}

impl Follow {
    pub fn start(state_file: std::path::PathBuf) -> Follow {
        let installed = !cfg!(debug_assertions);
        let lock = handback::lock_file(&state_file);
        let mut running = None;
        if installed {
            running = handback::claim(&lock, std::time::Duration::from_secs(2)).map_err(|e| log::warn!("an earlier FreeSeries may still move the Windows default: {e}")).ok();
        }
        let handback = WindowsHandback { defaults: WindowsDefaults, store: handback::FileStore(state_file) };
        Follow { installed, lock, running, handback, playing_on: None, upkeep: handback::Upkeep::start(Instant::now()), default: None, default_seen: Instant::now(), past_us: None }
    }

    /// Once a second. `failing`: there has been no sound for longer than a hiccup. Returns what to say when Windows plays past us.
    pub fn follow(&mut self, app: &tauri::AppHandle, status: &Status, failing: bool, now: Instant) -> Option<String> {
        let Follow { installed, lock, running, handback, playing_on, upkeep, default, default_seen, past_us } = self;
        let installed = *installed;
        let target = match status {
            Status::Running { output } => Some(output.clone()),
            Status::Stopped => None,
            Status::Reconnecting { .. } if failing => None,
            Status::Reconnecting { .. } => playing_on.clone(), // a hiccup, not an absence
        };
        if installed && running.is_none() {
            *running = handback::claim(lock, std::time::Duration::ZERO).ok();
        }
        let due = installed && upkeep.due(target != *playing_on, target.is_none(), &handback.defaults, now);
        let done = if !due { None } else { app.state::<App>().default_turn.unless_leaving(|| {
            let listed = listed();
            match &target {
                Some(output) => {
                    let done = listed.is_some_and(|(ours, others)| handback.running(output, main_virtual_device(&ours).as_deref(), &others));
                    if freeseries::platform::default_output::calls_off_cable(&handback.defaults, &cables()) {
                        log::info!("the Windows device for calls was the mic cable: calls play where everything else does now");
                    }
                    done
                }
                None => {
                    release_apps(app.state::<Box<dyn AppRouting>>().inner().as_ref());
                    listed.is_some_and(|(ours, others)| handback.away(&ids(ours), &others, main_slider(app)))
                }
            }
        }) };
        if let Some(done) = done {
            upkeep.did(done, &handback.defaults, now);
        }
        if installed && (due || now.duration_since(*default_seen) >= handback::RETRY) {
            *default_seen = now;
            let is = handback.defaults.get(Role::Console);
            if is != *default {
                if let Ok(all) = Wasapi.outputs() {
                    (*past_us, *default) = (is.as_deref().and_then(|is| plays_past_us(is, &all)), is);
                }
            }
        }
        let say = past_us.clone().filter(|_| upkeep.done() && matches!(status, Status::Running { .. }));
        *playing_on = target;
        say
    }
}

/// On the way out nobody is there to try again later, so it is tried a few times now. Not for long: Windows gives a
/// shutdown 5 s, and the installer waits for this. Says whether it is done.
fn hand_back_now(state_file: &std::path::Path, slider: f32) -> bool {
    for pause in HAND_BACK_PAUSES {
        std::thread::sleep(pause);
        if hand_back_once(state_file, slider) {
            return true;
        }
    }
    log::warn!("Windows may still play into FreeSeries: its default output couldn't be handed back");
    false
}

const HAND_BACK_PAUSES: [std::time::Duration; 3] = [std::time::Duration::ZERO, std::time::Duration::from_millis(400), std::time::Duration::from_millis(800)];

/// The gain of the channel most sound goes to, in our mixer.
fn main_slider(app: &tauri::AppHandle) -> f32 {
    app.state::<App>().engine.dsp.channel("main").volume()
}

/// The same for a process that has only the files. Audio that was stopped has been handed back already.
fn last_main_slider(state_file: &std::path::Path) -> f32 {
    let last = resume::Store::load(&resume::FileStore(state_file.with_file_name(RESUME_FILE)));
    last.plan.and_then(|p| p.channels.iter().find(|c| c.id == "main").map(|c| c.volume)).unwrap_or(1.0)
}

fn hand_back_once(state_file: &std::path::Path, slider: f32) -> bool {
    let handback = WindowsHandback { defaults: WindowsDefaults, store: handback::FileStore(state_file.into()) };
    listed().is_some_and(|(ours, others)| handback.away(&ids(ours), &others, slider))
}

/// `--watchdog <pid> <state file>`: waits for the app to be gone, then makes sure Windows isn't left playing into our device.
/// With nothing else plugged in it stays until there is, or until a FreeSeries runs again: the default and the apps are that
/// one's. Process 0 is the installer, which waits for us.
fn watchdog(pid: &str, state_file: &str) {
    let (pid, state_file) = (pid.parse().unwrap_or(0), std::path::Path::new(state_file));
    freeseries::platform::default_output::wait_for_exit(pid);
    let slider = last_main_slider(state_file);
    if pid == 0 {
        hand_back_now(state_file, slider);
        release_apps(&WindowsRouting);
        return;
    }
    let (pauses, mut released) = (HAND_BACK_PAUSES.into_iter().chain(std::iter::repeat(handback::RETRY)), false);
    handback::keep_trying(&handback::lock_file(state_file), pauses, || {
        let done = hand_back_once(state_file, slider);
        if done || !std::mem::replace(&mut released, true) {
            release_apps(&WindowsRouting);
        }
        done
    });
}

/// Quitting takes the engine away, and with it everything that listens to the virtual devices. Apps
/// the Mixer moved onto a channel are pinned there by Windows, so they would stay silent even after
/// the user points Windows back at their headphones. They are handed back first; the UI remembers
/// where they belong and puts them back when FreeSeries runs again. The same goes for Stop, an
/// engine that stays down, and a crash (the watchdog).
fn release_apps(routing: &dyn AppRouting) {
    let ours = our_devices();
    match freeseries::routing::release(routing, &ours) {
        Ok(released) if !released.is_empty() => log::info!("audio stopped: handed back to the Windows default: {}", released.join(", ")),
        Ok(_) => {}
        Err(e) => log::warn!("audio stopped: couldn't hand apps back to the Windows default: {e}"),
    }
}

/// Whether this process was started as the watchdog. If so, it is done now.
pub fn was_watchdog() -> bool {
    let args: Vec<String> = std::env::args().collect();
    match args.as_slice() {
        [_, flag, pid, state_file] if flag == handback::WATCHDOG => {
            watchdog(pid, state_file);
            true
        }
        _ => false,
    }
}

/// The app is about to end: the Windows default, then the apps.
pub fn let_go(app: &tauri::AppHandle) {
    app.state::<App>().default_turn.leave();
    if !cfg!(debug_assertions) {
        if let Ok(dir) = app.path().app_data_dir() {
            hand_back_now(&dir.join(HANDBACK_FILE), main_slider(app));
        }
        release_apps(app.state::<Box<dyn AppRouting>>().inner().as_ref());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_default_that_isnt_ours_is_named() {
        let device = |id: &str, name: &str| super::DeviceInfo { id: id.into(), name: name.into(), channels: 2, sample_rate: 48000, spatial: false };
        let all = [device("fx", "FreeSeries (FxSound Audio Enhancer)"), device("chat", "FreeSeries Chat (FxSound Audio Enhancer)"), device("usb", "Speakers (USB)")];
        assert_eq!(super::plays_past_us("usb", &all).as_deref(), Some("Windows plays to Speakers (USB), past FreeSeries. Open FreeSeries to change that."));
        assert_eq!(super::plays_past_us("fx", &all), None);
        assert_eq!(super::plays_past_us("chat", &all), None, "ours too");
        assert_eq!(super::plays_past_us("gone", &all), None);
    }
}
