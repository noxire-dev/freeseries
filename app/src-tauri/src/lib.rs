mod agent;
mod autostart;
mod files;
mod flyout;
mod handback;
mod resume;
mod setup;
mod update;

use autostart::{Autostart, TaskScheduler};
use setup::{ScriptSetup, Setup};
use freeseries::headset::{Headset, Usb};
use freeseries::engine::{AudioBackend, DeviceInfo, Engine, Plan, Status};
use freeseries::eq::Preset;
use freeseries::routing::{AppRouting, AudioApp, Icon, WindowsRouting};
use freeseries::native::Native;
use freeseries::spatial::{Spatial, SpatialSound, WindowsSpatial};
use freeseries::wasapi::Wasapi;
use std::os::windows::process::CommandExt;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_opener::OpenerExt;

struct App {
    engine: Engine,
    autostart: Box<dyn Autostart>,
    /// The MCP endpoint, while the user has agent access switched on.
    agent: std::sync::Mutex<Option<agent::Server>>,
    /// Says on the way out that `follow_engine` must not take back what `let_go` hands back.
    default_turn: handback::Turn,
}

/// A development build runs next to the installed app, so it listens next door.
const AGENT_PORT: u16 = if cfg!(debug_assertions) { 47631 } else { 47630 };
/// Long enough for a tool that listens to the audio for a while.
const AGENT_PATIENCE: std::time::Duration = std::time::Duration::from_secs(30);

/// Carries an agent's messages to the UI, where the tools live, and the answers back.
#[derive(Default)]
struct UiBridge {
    app: std::sync::OnceLock<tauri::AppHandle>,
    waiting: std::sync::Mutex<std::collections::HashMap<u64, std::sync::mpsc::Sender<Option<String>>>>,
    next: std::sync::atomic::AtomicU64,
}

#[derive(Clone, serde::Serialize)]
struct AgentRequest {
    id: u64,
    message: String,
}

impl agent::Handler for UiBridge {
    fn handle(&self, message: String) -> agent::Reply {
        let Some(app) = self.app.get() else { return agent::Reply::Unavailable };
        let id = self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (answer, answered) = std::sync::mpsc::channel();
        self.waiting.lock().unwrap().insert(id, answer);
        let sent = app.emit("agent-request", AgentRequest { id, message });
        let reply = sent.ok().and_then(|_| answered.recv_timeout(AGENT_PATIENCE).ok());
        self.waiting.lock().unwrap().remove(&id);
        match reply {
            Some(Some(json)) => agent::Reply::Json(json),
            Some(None) => agent::Reply::Accepted,
            None => agent::Reply::Unavailable,
        }
    }
}

/// The UI's answer to an "agent-request". No message: it was a notification.
#[tauri::command]
fn agent_reply(bridge: State<std::sync::Arc<UiBridge>>, id: u64, message: Option<String>) {
    if let Some(answer) = bridge.waiting.lock().unwrap().remove(&id) {
        let _ = answer.send(message);
    }
}

/// Opens or closes the MCP endpoint. Returns its URL while open.
#[tauri::command(async)] // waits for the old endpoint's thread
fn set_agent(app: State<App>, bridge: State<std::sync::Arc<UiBridge>>, enabled: bool, token: String) -> Result<Option<String>, String> {
    let mut server = app.agent.lock().unwrap();
    *server = None; // frees the port before it is taken again
    if !enabled {
        return Ok(None);
    }
    if token.len() < 16 {
        return Err("agent access needs a token".into());
    }
    let started = agent::Server::start(AGENT_PORT, token, bridge.inner().clone()).map_err(|e| format!("Couldn't open port {AGENT_PORT} for agents: {e}"))?;
    log::info!("agent access on at {}", started.url());
    let url = started.url();
    *server = Some(started);
    Ok(Some(url))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    status: Status,
    bypass: bool,
    /// Outputs that should be playing and don't open, by id.
    refused: std::collections::HashMap<String, freeseries::engine::Refused>,
}

#[tauri::command(async)] // off the UI thread: listing activates every endpoint, which blocks while a USB device drops off
fn list_outputs() -> Result<Vec<DeviceInfo>, String> {
    Native.outputs()
}

#[tauri::command]
fn snapshot(app: State<App>) -> Snapshot {
    Snapshot {
        status: app.engine.status(),
        bypass: app.engine.dsp.bypassed(),
        refused: app.engine.refused(),
    }
}

/// The virtual device plus the user's outputs in order of preference. `None` stops audio.
#[tauri::command]
fn set_plan(app: State<App>, keeper: State<resume::Keeper>, plan: Option<Plan>) {
    app.engine.set_plan(plan.clone());
    keeper.note(|last| last.plan = plan);
}

/// Live EQ edit for whichever output is playing.
#[tauri::command]
fn set_preset(app: State<App>, keeper: State<resume::Keeper>, preset: Preset) {
    app.engine.set_preset(preset.clone());
    if let Status::Running { output } = app.engine.status() {
        keeper.note(move |last| last.correct(&output, preset));
    }
}

#[tauri::command]
fn set_bypass(app: State<App>, keeper: State<resume::Keeper>, bypass: bool) {
    app.engine.dsp.set_bypass(bypass);
    keeper.note(move |last| last.bypass = bypass);
}

/// Turns the analyser tap on while the equalizer is on screen.
#[tauri::command]
fn set_analysing(app: State<App>, on: bool) {
    app.engine.dsp.set_analysing(on);
}

/// dBFS per log-spaced band (20 Hz to 20 kHz) of what is playing right now.
#[tauri::command]
fn spectrum(app: State<App>, bands: usize) -> Option<Vec<f32>> {
    app.engine.dsp.spectrum(bands.clamp(8, 256))
}

/// The ear test's signal in place of everything that plays; `None` puts the audio back.
#[tauri::command]
fn set_probe(app: State<App>, tone: Option<freeseries::probe::Tone>) {
    app.engine.dsp.set_probe(tone);
}

/// The same for one channel, before its own EQ or after it (before its volume).
#[tauri::command]
fn channel_spectrum(app: State<App>, channel: String, after_eq: bool, bands: usize) -> Option<Vec<f32>> {
    app.engine.dsp.channel_spectrum(&channel, after_eq, bands.clamp(8, 256))
}

/// Parses AutoEq / Equalizer APO `ParametricEQ.txt` text into a preset for the editor, and says which filters it had to leave out.
#[tauri::command]
fn parse_preset(text: String) -> freeseries::eq::Import {
    freeseries::eq::import(&text)
}

/// Writes a text file into Downloads, never over another one. Returns where.
#[tauri::command(async)]
fn save_download(app: tauri::AppHandle, name: String, text: String) -> Result<std::path::PathBuf, String> {
    files::save_new(&app.path().download_dir().map_err(|e| e.to_string())?, &name, &text)
}

/// Opens the folder a file is in, with the file selected.
#[tauri::command(async)]
fn show_in_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// The output Windows plays to by default, so setup can tell when the virtual device has taken over.
#[tauri::command(async)]
fn default_output() -> Option<String> {
    Wasapi.default_output_id()
}

/// Points Windows at our device: the last step of setup, once the engine is there to play what arrives.
#[tauri::command(async)]
fn make_default() -> Result<(), String> {
    use freeseries::default_output::{DefaultOutput, WindowsDefaults, ROLES};
    if cfg!(debug_assertions) {
        return Err("The Windows default belongs to the installed app, not to a development build.".into());
    }
    let main = main_virtual_device(&virtual_devices()).ok_or("The FreeSeries audio device isn't there.")?;
    ROLES.into_iter().try_for_each(|role| WindowsDefaults.set(role, &main))
}

/// Installs the virtual audio device. Shows a UAC prompt; blocks until setup is done.
#[tauri::command(async)]
fn install_device(setup: State<Box<dyn Setup>>) -> Result<Vec<String>, String> {
    keeping_the_default(|| setup.install_device())
}

/// Names the virtual device's endpoint "FreeSeries". No prompt. `known`: the channel ("main", "media", "chat") each
/// device id was before, so one that lost its name gets its own back and not another channel's.
#[tauri::command(async)]
fn name_device(setup: State<Box<dyn Setup>>, known: std::collections::BTreeMap<String, String>) -> Result<Vec<String>, String> {
    setup.name_device(&known)
}

/// Installs the virtual device behind one more channel, "media" or "chat". Shows a UAC prompt.
#[tauri::command(async)]
fn add_channel_device(setup: State<Box<dyn Setup>>, channel: String) -> Result<Vec<String>, String> {
    keeping_the_default(|| setup.add_channel_device(&channel))
}

/// The apps that are playing, or ready to play, audio.
#[tauri::command(async)]
fn audio_apps(routing: State<Box<dyn AppRouting>>) -> Result<Vec<AudioApp>, String> {
    routing.apps()
}

/// The icon Windows shows for an executable, as raw RGBA for a canvas.
#[tauri::command(async)]
fn app_icon(routing: State<Box<dyn AppRouting>>, path: String) -> Option<Icon> {
    routing.icon(&path)
}

/// What the headset says about itself: switched on, battery, mic mute, dial. Changes also arrive as "headset" events.
#[tauri::command]
fn headset_state(headset: State<Headset>) -> freeseries::headset::State {
    headset.state()
}

/// What the plugged-in headset can do, so Settings can build itself from it.
#[tauri::command]
fn headset_features(headset: State<Headset>) -> Option<freeseries::headset::Features> {
    headset.features()
}

#[tauri::command]
fn headset_set(headset: State<Headset>, key: String, value: u8) -> Result<(), String> {
    headset.set(&key, value)
}

/// A frame for the headset's display: one bit per pixel, row by row, most significant bit first.
#[tauri::command]
fn display_draw(headset: State<Headset>, bits: Vec<u8>) -> Result<(), String> {
    let pixels: Vec<bool> = bits.iter().flat_map(|byte| (0..8).map(move |i| byte & (0x80 >> i) != 0)).collect();
    headset.draw(&pixels)
}

/// Seconds since the keyboard or mouse was last touched.
#[tauri::command]
fn idle_seconds() -> u64 {
    freeseries::idle::idle_for().as_secs()
}

#[tauri::command]
fn display_release(headset: State<Headset>) -> Result<(), String> {
    headset.release_display()
}

/// Have the headset's ChatMix dial report to us (it then drives the Mixer's balance).
#[tauri::command]
fn set_dial(headset: State<Headset>, enabled: bool) {
    headset.set_dial(enabled);
}

/// Peak level per channel (and "out" for the mix) since the last call, linear, 1.0 = full scale.
#[tauri::command]
fn levels(app: State<App>) -> std::collections::HashMap<String, f32> {
    app.engine.dsp.levels()
}

/// Pins an app to a device, or with no device lets it follow the Windows default again.
#[tauri::command(async)]
fn assign_app(routing: State<Box<dyn AppRouting>>, pid: u32, device: Option<String>) -> Result<(), String> {
    routing.assign(pid, device.as_deref())
}

/// Spatial sound of these devices. One that can't be asked is left out.
#[tauri::command(async)]
fn spatial_sound(spatial: State<Box<dyn SpatialSound>>, devices: Vec<String>) -> std::collections::HashMap<String, Spatial> {
    devices.into_iter().filter_map(|id| spatial.read(&id).ok().map(|s| (id, s))).collect()
}

#[tauri::command(async)]
fn set_spatial_sound(spatial: State<Box<dyn SpatialSound>>, device: String, format: String) -> Result<(), String> {
    let result = spatial.set(&device, &format);
    log::info!("spatial sound of {device} to {format}: {result:?}");
    result
}

#[tauri::command]
fn open_sound_settings(app: tauri::AppHandle) -> Result<(), String> {
    app.opener().open_url("ms-settings:sound", None::<&str>).map_err(|e| e.to_string())
}

/// The global shortcuts we hold, and what each one does. They work while a game has the keyboard.
#[derive(Default)]
struct Hotkeys(std::sync::Mutex<Vec<(Shortcut, String)>>);

/// Holds exactly these shortcuts from now on: action by keys, like "Ctrl+Shift+F9" (see `shortcuts.ts`). Returns the
/// actions whose keys couldn't be taken, usually because another program already owns them: that must never stop the
/// app from starting.
#[tauri::command]
fn set_hotkeys(app: tauri::AppHandle, held: State<Hotkeys>, wanted: std::collections::BTreeMap<String, String>) -> Vec<String> {
    let mut held = held.0.lock().unwrap();
    let keys = app.global_shortcut();
    for (shortcut, _) in held.drain(..) {
        let _ = keys.unregister(shortcut);
    }
    let mut refused = Vec::new();
    for (action, text) in wanted {
        let taken = text.parse::<Shortcut>().map_err(|e| e.to_string()).and_then(|s| keys.register(s).map(|_| s).map_err(|e| e.to_string()));
        match taken {
            Ok(shortcut) => held.push((shortcut, action)),
            Err(e) => {
                log::warn!("shortcut {text} is not available: {e}");
                refused.push(action);
            }
        }
    }
    refused
}

#[derive(serde::Serialize)]
struct About {
    version: String,
    commit: &'static str,
    /// A development build: runs next to the installed app and never starts audio by itself.
    dev: bool,
}

#[tauri::command]
fn about(app: tauri::AppHandle) -> About {
    About { version: app.package_info().version.to_string(), commit: env!("FREESERIES_COMMIT"), dev: cfg!(debug_assertions) }
}

/// Where the log files live, for attaching to bug reports.
#[tauri::command]
fn open_log_folder(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// The microphone path: the route the user set, the live session, and what went wrong last. A
/// session that dies, or a mic that is not there yet, is tried again every two seconds.
#[derive(Default)]
struct Mic(std::sync::Arc<MicShared>);

#[derive(Default)]
struct MicShared {
    settings: std::sync::Arc<freeseries::mic::Settings>,
    /// Cleared by the session itself when it dies: that thread must not take the lock below, the
    /// lock holder may be joining it.
    alive: std::sync::atomic::AtomicBool,
    state: std::sync::Mutex<MicState>,
}

#[derive(Default)]
struct MicState {
    /// (microphone, cable input, output to hear yourself on), while the user has the mic switched on.
    route: Option<(String, String, Option<String>)>,
    session: Option<freeseries::mic::Session>,
    /// Read it with `problem`: a session that holds has none.
    error: Option<String>,
    /// Why the sessions keep dying before they hold. Opening one more doesn't clear it, one that holds does.
    dying: Option<String>,
    /// When a session last held, or else when this route was first tried.
    well: Option<std::time::Instant>,
    /// Bumped by every set_mic, so that a retry from before it gives up.
    generation: u64,
}

impl MicState {
    /// What is wrong, while the mic is on.
    fn problem(&self) -> Option<&String> {
        let holds = self.session.as_ref().is_some_and(|s| s.held.load(std::sync::atomic::Ordering::Relaxed));
        self.error.as_ref().filter(|_| !holds)
    }
}

#[derive(serde::Serialize)]
struct MicSnapshot {
    running: bool,
    /// For the log and the agent.
    error: Option<String>,
    /// The same for people: "missing", "blocked" (by Windows' privacy settings), "refused" (it won't open, or doesn't go on) or "cable". The page has the words.
    why: Option<&'static str>,
}

/// Which part of the mic path an error is about. The engine starts those of the microphone with "mic: ".
fn mic_why(error: &str) -> &'static str {
    match error.strip_prefix("mic: ") {
        // AUDCLNT_E_DEVICE_INVALIDATED, "element not found": the device under its saved id is gone.
        Some(e) if e.contains("0x88890004") || e.contains("0x80070490") => "missing",
        // E_ACCESSDENIED: what IAudioClient::Initialize was seen to answer with microphones switched off in Windows'
        // privacy settings (Mozilla bug 1752163, comment 11). Microsoft documents the code, not this use of it.
        Some(e) if e.contains("0x80070005") => "blocked",
        Some(_) => "refused",
        None => "cable",
    }
}

/// Said by a notification, where no page is around to help.
fn mic_problem(error: &str) -> &'static str {
    match mic_why(error) {
        "missing" => "Mic failed: your microphone isn't plugged in. It goes live again when it is back.",
        "blocked" => "Mic failed: Windows blocks it. In Windows Settings, open Privacy & security, Microphone, and switch on \"Let desktop apps access your microphone\".",
        "refused" => "Mic failed: no sound comes from your microphone. Replug it, or switch it off and on.",
        _ => "Mic failed: VB-CABLE doesn't open. Restart Windows, or install VB-CABLE again.",
    }
}

const MIC_RETRY: std::time::Duration = std::time::Duration::from_millis(if cfg!(test) { 10 } else { 2000 });

/// `freeseries::mic::start`, or a fake.
type OpenMic = fn(&str, &str, Option<&str>, std::sync::Arc<freeseries::mic::Settings>, Box<dyn Fn(String) + Send + Sync>) -> Result<freeseries::mic::Session, String>;

/// A mic path that was open has died. One that dies before it holds, again and again, is failing just like one that
/// doesn't open: the page moves on to the next mic, and the user is told. Dying once is a hiccup, mended in two seconds.
fn mic_lost(mic: &MicShared, generation: u64, error: String) {
    let mut s = mic.state.lock().unwrap();
    if s.generation != generation {
        return;
    }
    let now = std::time::Instant::now();
    if s.session.as_ref().is_some_and(|s| s.held.load(std::sync::atomic::Ordering::Relaxed)) {
        (s.well, s.error, s.dying) = (Some(now), None, None);
    } else if s.well.is_none_or(|well| now.duration_since(well) >= MIC_RETRY * 2) {
        (s.error, s.dying) = (Some(error.clone()), Some(error));
    }
}

/// Opens the mic path for the stored route, or closes it when there is none.
fn mic_apply(mic: &std::sync::Arc<MicShared>, generation: u64, open: OpenMic) {
    use std::sync::atomic::Ordering::Relaxed;
    let mut s = mic.state.lock().unwrap();
    if s.generation != generation {
        return;
    }
    s.session = None; // joins the old thread
    let Some((from, into, monitor)) = s.route.clone() else {
        s.error = None;
        return;
    };
    s.well.get_or_insert_with(std::time::Instant::now);
    let retry = {
        let mic = mic.clone();
        move |died: Option<String>| {
            mic.alive.store(false, Relaxed);
            let mic = mic.clone();
            std::thread::spawn(move || {
                if let Some(e) = died {
                    mic_lost(&mic, generation, e);
                }
                std::thread::sleep(MIC_RETRY);
                mic_apply(&mic, generation, open);
            });
        }
    };
    mic.alive.store(true, Relaxed); // before the start: a session that dies right away clears it, and that has to stand
    match open(&from, &into, monitor.as_deref(), mic.settings.clone(), Box::new({ let retry = retry.clone(); move |e| retry(Some(e)) })) {
        Ok(session) => {
            s.session = Some(session);
            s.error = s.dying.clone();
        }
        Err(e) => {
            if s.error.as_ref() != Some(&e) {
                log::warn!("mic: {e} (tried again every {} s, said once)", MIC_RETRY.as_secs());
            }
            s.error = Some(e);
            retry(None);
        }
    }
}

/// What is wrong with the mic, or `last` while it is being opened: that keeps the lock, for as long as a driver takes,
/// and `follow_engine` has the Windows default to look after.
fn mic_error(mic: &MicShared, last: Option<String>) -> Option<String> {
    mic.state.try_lock().map_or(last, |s| s.problem().cloned())
}

/// Whether a microphone that didn't work would now. Takes a few seconds when it opens.
#[tauri::command(async)]
fn mic_opens(id: String) -> bool {
    freeseries::mic::opens(&id)
}

#[tauri::command(async)]
fn list_mics() -> Result<Vec<DeviceInfo>, String> {
    freeseries::mic::mics()
}

/// `from` a microphone and `into` the cable's input start the mic path; either missing stops it.
/// `monitor` is an output to also play the voice on ("hear yourself").
#[tauri::command(async)]
fn set_mic(mic: State<Mic>, from: Option<String>, into: Option<String>, monitor: Option<String>) {
    let generation = {
        let mut s = mic.0.state.lock().unwrap();
        s.route = from.zip(into).map(|(from, into)| (from, into, monitor));
        (s.dying, s.well) = (None, None); // another route, another chance
        s.generation += 1;
        s.generation
    };
    mic_apply(&mic.0, generation, freeseries::mic::start);
}

/// How much background noise is removed: 0 none, 1 all RNNoise can.
#[tauri::command]
fn set_mic_strength(mic: State<Mic>, strength: f32) {
    mic.0.settings.set_strength(strength);
}

/// The mic's volume, -12 to +12 dB.
#[tauri::command]
fn set_mic_volume(mic: State<Mic>, db: f32) {
    mic.0.settings.set_volume_db(db);
}

/// How far quiet and loud speech are brought together, 0 (off) to 1.
#[tauri::command]
fn set_mic_even_out(mic: State<Mic>, amount: f32) {
    mic.0.settings.set_even_out(amount);
}

/// Presets play without their headroom cut; a limiter keeps the peaks in.
#[tauri::command]
fn set_loud(app: State<App>, keeper: State<resume::Keeper>, loud: bool) {
    app.engine.dsp.set_loud(loud);
    keeper.note(move |last| last.loud = loud);
}

#[tauri::command]
fn set_mic_eq(mic: State<Mic>, preset: Preset) {
    mic.0.settings.eq.set(preset);
}

/// Turns the mic's analyser on while an agent listens.
#[tauri::command]
fn set_mic_analysing(mic: State<Mic>, on: bool) {
    mic.0.settings.set_analysing(on);
}

/// dBFS per log-spaced band of the voice as it leaves, or null while the analyser is off.
#[tauri::command]
fn mic_spectrum(mic: State<Mic>, bands: usize) -> Option<Vec<f32>> {
    mic.0.settings.spectrum(bands.clamp(8, 256))
}

// Async: it waits while the mic is being opened, and the window must not.
#[tauri::command(async)]
fn mic_snapshot(mic: State<Mic>) -> MicSnapshot {
    let s = mic.0.state.lock().unwrap();
    let error = s.problem().cloned();
    let running = error.is_none() && s.session.is_some() && mic.0.alive.load(std::sync::atomic::Ordering::Relaxed);
    MicSnapshot { running, why: error.as_deref().map(mic_why), error }
}

/// Peak of the cleaned-up voice since the last call, linear, 1.0 = full scale.
#[tauri::command]
fn mic_level(mic: State<Mic>) -> f32 {
    mic.0.settings.meter.take()
}

/// VB-CABLE's home: the virtual microphone comes from there.
#[tauri::command]
fn open_cable_site(app: tauri::AppHandle) -> Result<(), String> {
    app.opener().open_url("https://vb-audio.com/Cable/", None::<&str>).map_err(|e| e.to_string())
}

/// Passed by the start-with-Windows entry so a boot launch stays in the tray.
const MINIMIZED: &str = "--minimized";

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let webview: &tauri::Webview<_> = window.as_ref();
        let _ = webview.show();
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// From the tray panel.
#[tauri::command]
fn open_app(app: tauri::AppHandle) {
    flyout::hide(&app);
    show_main(&app);
}

/// Hiding the window leaves the WebView2 marked visible, so animation frames keep firing and
/// the GPU process keeps compositing a window nobody can see: measured at about 12% of one
/// core with the app in the tray, against 1.4% once the webview goes too. Scripts keep
/// running, but Chromium slows a hidden page's timers to one a minute, and the UI places apps
/// and looks for lost devices on timers. `IntensiveWakeUpThrottling` is switched off in
/// `additionalBrowserArgs` for that; those args replace wry's defaults, so they repeat them.
fn hide_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        let webview: &tauri::Webview<_> = window.as_ref();
        let _ = webview.hide();
    }
}

/// Minimised, the page counts as visible to WebView2 and paints on: about a fifth of a core, measured 2026-12-27 with
/// the meters running. So the webview goes with the window here too, and comes back with it.
fn follow_minimize(window: &tauri::Window) {
    static MINIMIZED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let Ok(now) = window.is_minimized() else { return };
    if MINIMIZED.swap(now, std::sync::atomic::Ordering::Relaxed) == now {
        return;
    }
    if let Some(main) = window.app_handle().get_webview_window("main") {
        let webview: &tauri::Webview<_> = main.as_ref();
        let _ = if now { webview.hide() } else { webview.show() };
    }
}

#[tauri::command(async)] // starts schtasks.exe and waits for it, 20 to 50 ms
fn starts_with_windows(app: State<App>) -> Result<bool, String> {
    app.autostart.is_enabled()
}

#[tauri::command(async)]
fn set_starts_with_windows(app: State<App>, enabled: bool) -> Result<(), String> {
    // A dev build would register target\debug\...exe, which needs the Vite server and breaks at boot.
    if cfg!(debug_assertions) {
        return Err("Start with Windows only works in the installed app, not in a development build.".into());
    }
    app.autostart.set_enabled(enabled)?;
    // 0.1.0 registered a Run-key entry instead; left behind it would launch a second time, late.
    let _ = std::process::Command::new("reg.exe")
        .args(["delete", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run", "/v", "freeseries", "/f"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output();
    Ok(())
}

/// Our virtual devices: the endpoints of the FxSound driver that carry our name. Someone who uses FxSound itself has one
/// more, which is none of our business. With no name left at all (a Windows update can take them) they all count.
fn virtual_devices() -> Vec<DeviceInfo> {
    ours_of(&Wasapi.outputs().unwrap_or_default())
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
fn keeping_the_default<T>(install: impl FnOnce() -> T) -> T {
    use freeseries::default_output::{undo_grab, DefaultOutput, WindowsDefaults, ROLES};
    let before: Vec<_> = ROLES.into_iter().filter_map(|role| Some((role, WindowsDefaults.get(role)?))).collect();
    let result = install();
    undo_grab(&WindowsDefaults, &ids(virtual_devices()), &before);
    result
}

/// The playback ends of VB-CABLE: what goes in there comes out as a microphone, not as sound.
fn cables() -> Vec<String> {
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

type WindowsHandback = handback::Handback<freeseries::default_output::WindowsDefaults, handback::FileStore>;

/// How long a failure may last before it is more than a hiccup: the default is handed back, the
/// tray says so, and Windows shows one notification.
const HICCUP: std::time::Duration = std::time::Duration::from_secs(10);

/// One thing that can fail (the output, the mic), followed over time. Failures were found by friends
/// in Discord calls or in the log (2026-11-20: the mic retried a missing headset 1411 times in 47
/// minutes, and the app said nothing).
#[derive(Default)]
struct Failing {
    since: Option<std::time::Instant>,
    told: bool,
}

impl Failing {
    /// Takes what is wrong now, if anything. Returns it once it has lasted `HICCUP`, and whether this
    /// is the moment to tell the user (once per failure).
    fn update(&mut self, problem: Option<String>, now: std::time::Instant) -> (Option<String>, bool) {
        let Some(problem) = problem else {
            *self = Failing::default();
            return (None, false);
        };
        if now.duration_since(*self.since.get_or_insert(now)) < HICCUP {
            return (None, false);
        }
        let tell = !self.told;
        self.told = true;
        (Some(problem), tell)
    }
}

/// Keeps the Windows default where the engine is: ours while it plays, the real output when it
/// doesn't, or when it has been reconnecting for longer than a hiccup. Apps pinned to a channel are
/// handed back with it (the UI puts them back once audio runs). And says what is wrong, in the
/// tray's tooltip and once as a Windows notification.
/// A development build leaves the default and the apps alone: they belong to the installed app.
fn follow_engine(app: tauri::AppHandle, state_file: std::path::PathBuf) {
    let installed = !cfg!(debug_assertions);
    // Outlives us, so it can act when we can't: a crash, End task.
    if installed {
        if let Ok(exe) = std::env::current_exe() {
            let spawned = std::process::Command::new(exe).arg(handback::WATCHDOG).arg(std::process::id().to_string()).arg(&state_file).creation_flags(0x0800_0000).spawn(); // CREATE_NO_WINDOW
            if let Err(e) = spawned {
                log::warn!("no watchdog: a crash would leave Windows playing into nothing ({e})");
            }
        }
    }
    std::thread::spawn(move || {
        use freeseries::default_output::{DefaultOutput, Role};
        use tauri_plugin_notification::NotificationExt;
        // Held for as long as we run: the watchdog of an earlier FreeSeries ends when it sees it.
        let lock = handback::lock_file(&state_file);
        let mut running = None;
        if installed {
            running = handback::claim(&lock, std::time::Duration::from_secs(2)).map_err(|e| log::warn!("an earlier FreeSeries may still move the Windows default: {e}")).ok();
        }
        let handback = WindowsHandback { defaults: freeseries::default_output::WindowsDefaults, store: handback::FileStore(state_file) };
        let mut playing_on: Option<String> = None;
        let mut upkeep = handback::Upkeep::start(std::time::Instant::now());
        // The Windows default as last looked at, when, and what there is to say about it.
        let (mut default, mut default_seen, mut past_us) = (None, std::time::Instant::now(), None);
        let (mut output, mut better, mut mic) = (Failing::default(), Failing::default(), Failing::default());
        let mut mic_wrong: Option<String> = None;
        let mut tooltip = String::new();
        loop {
            let now = std::time::Instant::now();
            let mut status = app.state::<App>().engine.status();
            let mut refused = app.state::<App>().engine.refused();
            // Open for a moment, and it has died every time so far: still no sound.
            let dying = if let Status::Running { output } = &status { refused.remove(output) } else { None };
            if let Some(dying) = &dying {
                status = Status::Reconnecting { error: dying.error.clone() };
            }
            let refused = dying.or_else(|| refused.into_values().next());
            let silent = match (&status, &refused) {
                (Status::Reconnecting { .. }, Some(r)) => Some(format!("No sound: Windows won't open {}. Replug it, or switch it off and on.", r.name)),
                (Status::Reconnecting { error }, None) => Some(format!("No sound: {error}. Switch one on, or add another in Devices.")),
                _ => None,
            };
            let (output_problem, tell_output) = output.update(silent, now);
            // Playing, but not where it should: the headset is there and Windows won't open it.
            let refused = refused.filter(|_| matches!(status, Status::Running { .. }));
            let (better_problem, tell_better) = better.update(refused.map(|r| format!("{} won't open, so the sound is on another output. Replug it, or switch it off and on.", r.name)), now);
            mic_wrong = mic_error(&app.state::<Mic>().0, mic_wrong); // set only while the mic is on
            let (mic_problem, tell_mic) = mic.update(mic_wrong.as_deref().map(|e| mic_problem(e).into()), now);

            let target = match &status {
                Status::Running { output } => Some(output.clone()),
                Status::Stopped => None,
                Status::Reconnecting { .. } if output_problem.is_some() => None,
                Status::Reconnecting { .. } => playing_on.clone(), // a hiccup, not an absence
            };
            if installed && running.is_none() {
                running = handback::claim(&lock, std::time::Duration::ZERO).ok();
            }
            let due = installed && upkeep.due(target != playing_on, target.is_none(), &handback.defaults, now);
            let done = if !due { None } else { app.state::<App>().default_turn.unless_leaving(|| {
                let listed = listed();
                match &target {
                    Some(output) => {
                        let done = listed.is_some_and(|(ours, others)| handback.running(output, main_virtual_device(&ours).as_deref(), &others));
                        if freeseries::default_output::calls_off_cable(&handback.defaults, &cables()) {
                            log::info!("the Windows device for calls was the mic cable: calls play where everything else does now");
                        }
                        done
                    }
                    None => {
                        release_apps(app.state::<Box<dyn AppRouting>>().inner().as_ref());
                        listed.is_some_and(|(ours, others)| handback.away(&ids(ours), &others, main_slider(&app)))
                    }
                }
            }) };
            if let Some(done) = done {
                upkeep.did(done, &handback.defaults, now);
            }
            if installed && (due || now.duration_since(default_seen) >= handback::RETRY) {
                default_seen = now;
                let is = handback.defaults.get(Role::Console);
                if is != default {
                    if let Ok(all) = Wasapi.outputs() {
                        (past_us, default) = (is.as_deref().and_then(|is| plays_past_us(is, &all)), is);
                    }
                }
            }
            let past_us = past_us.clone().filter(|_| upkeep.done() && matches!(status, Status::Running { .. }));
            playing_on = target;

            for (problem, tell) in [(&output_problem, tell_output), (&better_problem, tell_better), (&mic_problem, tell_mic)] {
                if let (true, Some(problem)) = (tell, problem) {
                    log::warn!("telling the user: {problem}");
                    let _ = app.notification().builder().title("FreeSeries").body(problem.as_str()).show();
                }
            }
            let problems: Vec<String> = [output_problem, better_problem, mic_problem, past_us].into_iter().flatten().collect();
            let text = std::iter::once(app.package_info().name.clone()).chain(problems.iter().cloned()).collect::<Vec<_>>().join("
");
            if text != tooltip {
                if let Some(tray) = app.tray_by_id(TRAY) {
                    let _ = tray.set_tooltip(Some(&text));
                }
                tooltip = text;
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    });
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
    let handback = WindowsHandback { defaults: freeseries::default_output::WindowsDefaults, store: handback::FileStore(state_file.into()) };
    listed().is_some_and(|(ours, others)| handback.away(&ids(ours), &others, slider))
}

/// `--watchdog <pid> <state file>`: waits for the app to be gone, then makes sure Windows isn't left playing into our device.
/// With nothing else plugged in it stays until there is, or until a FreeSeries runs again: the default and the apps are that
/// one's. Process 0 is the installer, which waits for us.
fn watchdog(pid: &str, state_file: &str) {
    let (pid, state_file) = (pid.parse().unwrap_or(0), std::path::Path::new(state_file));
    freeseries::default_output::wait_for_exit(pid);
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
    let ours = ids(virtual_devices());
    match freeseries::routing::release(routing, &ours) {
        Ok(released) if !released.is_empty() => log::info!("audio stopped: handed back to the Windows default: {}", released.join(", ")),
        Ok(_) => {}
        Err(e) => log::warn!("audio stopped: couldn't hand apps back to the Windows default: {e}"),
    }
}

/// The app is about to end (Quit, an update, Windows shutting down): the Windows default, the apps and the headset's dial
/// go back to where they were. The default first: at a shutdown there may be no time for the rest, and a PC that comes up
/// with our device as its default is silent until somebody starts us.
fn let_go(app: &tauri::AppHandle) {
    app.state::<App>().default_turn.leave();
    if !cfg!(debug_assertions) {
        if let Ok(dir) = app.path().app_data_dir() {
            hand_back_now(&dir.join(HANDBACK_FILE), main_slider(app));
        }
        release_apps(app.state::<Box<dyn AppRouting>>().inner().as_ref());
    }
    app.state::<Headset>().stop();
}

const TRAY: &str = "main";

/// An entry of the tray's right-click menu. The UI owns what the menu shows (outputs, presets, the
/// switches) and sends the whole list whenever that changes; a click comes back as a "tray" event
/// carrying the id.
#[derive(serde::Deserialize)]
struct TrayItem {
    id: String,
    /// "-" is a separator.
    label: String,
    /// Set for a check item.
    checked: Option<bool>,
    /// Set for a submenu.
    items: Option<Vec<TrayItem>>,
}

type MenuEntry = Box<dyn IsMenuItem<tauri::Wry>>;

fn tray_items<M: Manager<tauri::Wry>>(app: &M, items: &[TrayItem]) -> tauri::Result<Vec<MenuEntry>> {
    items
        .iter()
        .map(|item| -> tauri::Result<MenuEntry> {
            Ok(if item.label == "-" {
                Box::new(PredefinedMenuItem::separator(app)?)
            } else if let Some(sub) = &item.items {
                let inner = tray_items(app, sub)?;
                Box::new(Submenu::with_id_and_items(app, &item.id, &item.label, true, &inner.iter().map(|i| i.as_ref()).collect::<Vec<_>>())?)
            } else if let Some(checked) = item.checked {
                Box::new(CheckMenuItem::with_id(app, &item.id, &item.label, true, checked, None::<&str>)?)
            } else {
                Box::new(MenuItem::with_id(app, &item.id, &item.label, true, None::<&str>)?)
            })
        })
        .collect()
}

/// Open on top, Quit at the bottom, the UI's items between.
fn tray_menu<M: Manager<tauri::Wry>>(app: &M, items: &[TrayItem]) -> tauri::Result<Menu<tauri::Wry>> {
    // "FreeSeries", or "FreeSeries dev" for a development build running next to the installed app.
    let name = app.config().product_name.clone().unwrap_or_else(|| "FreeSeries".into());
    let mut all: Vec<MenuEntry> = vec![Box::new(MenuItem::with_id(app, "open", format!("Open {name}"), true, None::<&str>)?)];
    if !items.is_empty() {
        all.push(Box::new(PredefinedMenuItem::separator(app)?));
        all.extend(tray_items(app, items)?);
    }
    all.push(Box::new(PredefinedMenuItem::separator(app)?));
    all.push(Box::new(MenuItem::with_id(app, "quit", "Quit (stops audio processing)", true, None::<&str>)?));
    Menu::with_items(app, &all.iter().map(|i| i.as_ref()).collect::<Vec<_>>())
}

#[tauri::command]
fn set_tray_menu(app: tauri::AppHandle, items: Vec<TrayItem>) -> Result<(), String> {
    let tray = app.tray_by_id(TRAY).ok_or("no tray icon")?;
    tray.set_menu(Some(tray_menu(&app, &items).map_err(|e| e.to_string())?)).map_err(|e| e.to_string())
}

fn tray(app: &tauri::App) -> tauri::Result<()> {
    let name = app.config().product_name.clone().unwrap_or_else(|| "FreeSeries".into());
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip(&name)
        .menu(&tray_menu(app, &[])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            // The UI's items: it knows what they mean.
            id => {
                let _ = app.emit("tray", id);
            }
        })
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Down, .. } => flyout::press(app),
                TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, position, .. } if !flyout::toggle(app, position) => show_main(app),
                TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                    flyout::press(app); // the second press of the two: its release must not open the panel again
                    flyout::hide(app);
                    show_main(app);
                }
                _ => {}
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
const HANDBACK_FILE: &str = "handback.json";
const RESUME_FILE: &str = "last.json";

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if let [_, flag, pid, state_file] = args.as_slice() {
        if flag == handback::WATCHDOG {
            return watchdog(pid, state_file);
        }
    }
    // The headset watcher starts before the app exists (the engine needs it to know which outputs
    // are switched on), so its events wait for the handle.
    let events: std::sync::Arc<std::sync::OnceLock<tauri::AppHandle>> = Default::default();
    let to_ui = events.clone();
    let online = std::sync::Mutex::new(None);
    let headset = Headset::start(Usb, &freeseries::headsets::ALL, move |state| {
        if let Some(app) = to_ui.get() {
            let _ = app.emit("headset", state);
            // Switched on or off: the audio moves now, not at the engine's next look.
            if std::mem::replace(&mut *online.lock().unwrap(), state.online) != state.online {
                app.state::<App>().engine.looker()();
            }
        }
    });
    tauri::Builder::default()
        // Must be first. A second copy would run a second engine and double the audio.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A refused boot launch must not pop the window open.
            if !args.iter().any(|a| a == MINIMIZED) {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            // No shortcuts yet: the UI switches them on (set_hotkeys) once it knows the user's setting.
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        let action = app.state::<Hotkeys>().0.lock().unwrap().iter().find(|(s, _)| s == shortcut).map(|(_, a)| a.clone());
                        if let Some(action) = action {
                            let _ = app.emit("hotkey", action);
                        }
                    }
                })
                .build(),
        )
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                    Target::new(TargetKind::Webview),
                ])
                .max_file_size(1_000_000)
                .rotation_strategy(RotationStrategy::KeepSome(3))
                .build(),
        )
        .manage(App { engine: Engine::start(Native, headset.clone()), autostart: Box::new(TaskScheduler { task: "freeseries", args: MINIMIZED }), agent: Default::default(), default_turn: Default::default() })
        .manage(headset)
        .manage(Mic::default())
        .manage(flyout::Flyout::default())
        .manage(Hotkeys::default())
        .manage(update::Found::default())
        .invoke_handler(tauri::generate_handler![
            list_outputs,
            snapshot,
            set_plan,
            set_preset,
            set_bypass,
            set_analysing,
            spectrum,
            channel_spectrum,
            set_probe,
            parse_preset,
            save_download,
            show_in_folder,
            open_app,
            flyout::flyout_show,
            flyout::flyout_state,
            flyout::flyout_fit,
            flyout::flyout_hide,
            flyout::flyout_pick,
            open_log_folder,
            starts_with_windows,
            set_starts_with_windows,
            default_output,
            make_default,
            update::check_update,
            update::install_update,
            install_device,
            name_device,
            add_channel_device,
            audio_apps,
            app_icon,
            levels,
            assign_app,
            open_sound_settings,
            spatial_sound,
            set_spatial_sound,
            about,
            set_hotkeys,
            set_tray_menu,
            set_agent,
            headset_state,
            headset_features,
            headset_set,
            display_draw,
            display_release,
            idle_seconds,
            set_dial,
            agent_reply,
            list_mics,
            set_mic,
            mic_opens,
            set_mic_strength,
            set_mic_volume,
            set_mic_even_out,
            set_loud,
            set_mic_eq,
            set_mic_analysing,
            mic_spectrum,
            mic_snapshot,
            mic_level,
            open_cable_site
        ])
        .setup(move |app| {
            let _ = events.set(app.handle().clone());
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            follow_engine(app.handle().clone(), data.join(HANDBACK_FILE));
            let store = resume::FileStore(data.join(RESUME_FILE));
            // Not in a development build: its page starts stopped, next to the installed app.
            if !cfg!(debug_assertions) {
                let last = resume::Store::load(&store);
                if last.plan.is_some() {
                    log::info!("playing what played last, the window isn't up yet");
                    let engine = &app.state::<App>().engine;
                    engine.dsp.set_bypass(last.bypass);
                    engine.dsp.set_loud(last.loud);
                    engine.set_plan(last.plan);
                }
            }
            app.manage(resume::Keeper::start(store, resume::PAUSE));
            // The page's lists, of outputs and microphones, are read again as well.
            let (look, page) = (app.state::<App>().engine.looker(), app.handle().clone());
            let tell = freeseries::watch::settled(std::time::Duration::from_millis(500), move || drop(page.emit("devices", ())));
            match freeseries::watch::devices(move || { look(); tell(); }) {
                Ok(watch) => drop(app.manage(watch)),
                Err(e) => log::warn!("Windows doesn't say when outputs change ({e}): the engine notices within two seconds instead, the page when it looks"),
            }
            let resources = app.path().resource_dir()?.join("resources");
            let bridge = std::sync::Arc::new(UiBridge::default());
            let _ = bridge.app.set(app.handle().clone());
            app.manage(bridge);
            app.manage(Box::new(WindowsRouting) as Box<dyn AppRouting>);
            app.manage(Box::new(WindowsSpatial) as Box<dyn SpatialSound>);
            app.manage(Box::new(ScriptSetup { script: resources.join("setup.ps1"), package: resources.join("fxvad") }) as Box<dyn Setup>);
            tray(app)?;
            // The window is created hidden; a boot launch leaves it that way, webview included,
            // or it paints for the life of the app without ever being on screen.
            if std::env::args().any(|a| a == MINIMIZED) {
                hide_main(app.handle());
            } else {
                show_main(app.handle());
            }
            Ok(())
        })
        // Closing the window must not stop the audio: hide to the tray, quit only from its menu.
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    if window.label() == flyout::LABEL { flyout::hide(app) } else { hide_main(app) }
                }
                // Windows says "resized" for both ways of a minimise.
                WindowEvent::Resized(_) if window.label() == "main" => follow_minimize(window),
                // Visible only: a window being made loses the focus as well, before anyone has seen it.
                WindowEvent::Focused(false) if window.label() == flyout::LABEL && window.is_visible().unwrap_or(false) => flyout::hide(app),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // Quit ends up here, and so does Windows signing out or shutting down.
            if let tauri::RunEvent::Exit = event {
                let_go(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{mic_apply, mic_error, mic_problem, mic_why, Failing, MicShared, OpenMic, HICCUP, MIC_RETRY};

    #[test]
    fn a_missing_cable_is_not_called_a_missing_microphone() {
        assert_eq!(mic_why("mic: device {0.0.1}: Element not found. (0x80070490)"), "missing");
        assert_eq!(mic_why("mic: The device did not answer. (0x887C003A)"), "refused");
        assert_eq!(mic_why("device {0.0.0}: Element not found. (0x80070490)"), "cable");
    }

    #[test]
    fn windows_microphone_switch_is_not_called_a_broken_mic() {
        assert_eq!(mic_why("mic: Access is denied. (0x80070005)"), "blocked");
        assert!(!mic_problem("mic: Access is denied. (0x80070005)").contains("Replug"));
        assert_eq!(mic_why("cable: Access is denied. (0x80070005)"), "cable");
    }

    /// A mic path whose sessions come from `open`, switched on.
    fn switched_on(open: OpenMic) -> std::sync::Arc<MicShared> {
        let mic = std::sync::Arc::new(MicShared::default());
        mic.state.lock().unwrap().route = Some(("mic".into(), "cable".into(), None));
        mic_apply(&mic, 0, open);
        mic
    }

    /// The first answer other than nothing within `tries` attempts to open it.
    fn wrong_within(mic: &MicShared, tries: u32) -> Option<String> {
        (0..tries).find_map(|_| {
            std::thread::sleep(MIC_RETRY);
            mic.state.lock().unwrap().problem().cloned()
        })
    }

    #[test]
    fn a_mic_that_opens_and_dies_every_time_is_failing_and_stays_so() {
        let mic = switched_on(|_, _, _, _, on_lost| {
            std::thread::spawn(move || on_lost("mic: gone quiet".into()));
            Ok(Default::default())
        });
        assert_eq!(wrong_within(&mic, 50).as_deref(), Some("mic: gone quiet"));
        for _ in 0..50 {
            std::thread::sleep(Duration::from_millis(1));
            assert!(mic.state.lock().unwrap().problem().is_some(), "opening it again is not a cure");
        }
        // The next one holds.
        let mut s = mic.state.lock().unwrap();
        s.generation += 1;
        s.session = Some(Default::default());
        s.session.as_ref().unwrap().held.store(true, std::sync::atomic::Ordering::Relaxed);
        drop(s);
        assert_eq!(mic_error(&mic, None), None);
    }

    #[test]
    fn a_mic_that_worked_and_died_once_is_a_hiccup() {
        static OPENS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let mic = switched_on(|_, _, _, _, on_lost| {
            let session = freeseries::mic::Session::default();
            session.held.store(true, std::sync::atomic::Ordering::Relaxed);
            if OPENS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 0 {
                std::thread::spawn(move || on_lost("mic: gone".into()));
            }
            Ok(session)
        });
        assert_eq!(wrong_within(&mic, 10), None);
        assert_eq!(OPENS.load(std::sync::atomic::Ordering::Relaxed), 2, "opened again, once");
    }

    #[test]
    fn a_mic_that_takes_long_to_open_holds_nothing_else_up() {
        static OPENING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let mic = std::sync::Arc::new(MicShared::default());
        mic.state.lock().unwrap().route = Some(("mic".into(), "cable".into(), None));
        let opens = mic.clone();
        let t = std::thread::spawn(move || {
            mic_apply(&opens, 0, |_, _, _, _, _| {
                OPENING.store(true, std::sync::atomic::Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(200));
                Ok(Default::default())
            })
        });
        while !OPENING.load(std::sync::atomic::Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(mic_error(&mic, Some("as before".into())).as_deref(), Some("as before"), "it waited for the open");
        t.join().unwrap();
        assert_eq!(mic_error(&mic, Some("as before".into())), None);
    }

    #[test]
    fn every_key_settings_offers_is_one_windows_takes() {
        use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
        let ctrl_shift = Modifiers::CONTROL | Modifiers::SHIFT;
        assert_eq!("Ctrl+Shift+F9".parse::<Shortcut>().unwrap(), Shortcut::new(Some(ctrl_shift), Code::F9));
        assert_eq!("Ctrl+Shift+K".parse::<Shortcut>().unwrap(), Shortcut::new(Some(ctrl_shift), Code::KeyK));
        let names = "PageUp PageDown End Home Left Up Right Down Insert Delete".split(' ').map(String::from);
        let letters = ('A'..='Z').chain('0'..='9').map(String::from);
        for name in names.chain(letters).chain((1..=24).map(|n| format!("F{n}"))) {
            assert!(format!("Alt+Shift+{name}").parse::<Shortcut>().is_ok(), "{name}");
        }
        assert!("F13".parse::<Shortcut>().is_ok());
    }

    use std::time::{Duration, Instant};

    #[test]
    fn a_default_that_isnt_ours_is_named() {
        let device = |id: &str, name: &str| super::DeviceInfo { id: id.into(), name: name.into(), channels: 2, sample_rate: 48000, spatial: false };
        let all = [device("fx", "FreeSeries (FxSound Audio Enhancer)"), device("chat", "FreeSeries Chat (FxSound Audio Enhancer)"), device("usb", "Speakers (USB)")];
        assert_eq!(super::plays_past_us("usb", &all).as_deref(), Some("Windows plays to Speakers (USB), past FreeSeries. Open FreeSeries to change that."));
        assert_eq!(super::plays_past_us("fx", &all), None);
        assert_eq!(super::plays_past_us("chat", &all), None, "ours too");
        assert_eq!(super::plays_past_us("gone", &all), None);
    }

    #[test]
    fn a_failure_is_told_once_after_a_hiccup() {
        let (mut f, t) = (Failing::default(), Instant::now());
        let gone = || Some("gone".to_string());
        assert_eq!(f.update(gone(), t), (None, false), "a hiccup says nothing");
        assert_eq!(f.update(gone(), t + HICCUP), (gone(), true), "lasting: shown and told");
        assert_eq!(f.update(gone(), t + HICCUP * 2), (gone(), false), "told once");
        assert_eq!(f.update(None, t + HICCUP * 3), (None, false));
        assert_eq!(f.update(gone(), t + HICCUP * 3 + Duration::from_secs(1)), (None, false), "a new failure starts over");
    }
}
