//! Engine control: owns the audio session on its own thread and keeps audio flowing.
//!
//! The user hands it a plan: the channels (one virtual device each: Game, Chat, ...) with their
//! own volume and EQ, and the real outputs in order of preference, each with its own EQ. The
//! engine mixes the channels and plays them on the best output that is usable right now, moving
//! when that changes (headset switched off, device unplugged, headset back on). It also reopens
//! the session when the OS invalidates it (spatial sound toggled, format changed).

use crate::eq::Preset;
use crate::probe::{Probe, Tone};
use crate::spectrum::Tap;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub channels: u16,
    pub sample_rate: u32,
    /// Spatial sound (Atmos, DTS, Sonic) is switched on for this endpoint in Windows.
    pub spatial: bool,
}

/// What one audio session does: capture everything played into each source, mix, play on `to`.
#[derive(Debug, Clone, PartialEq)]
pub struct Mix {
    pub sources: Vec<Source>,
    pub to: String,
    /// See `Plan::direct`.
    pub direct: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    /// Which channel's volume and EQ apply (`Dsp::channel`).
    pub channel: String,
    /// The virtual device to capture, by device id.
    pub from: String,
}

/// One virtual device apps play into, with the volume and EQ that belong to it.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    /// Stable key: "main", "chat", ...
    pub id: String,
    pub from: String,
    /// Linear gain, 0 (muted) to 1.
    pub volume: f32,
    pub preset: Preset,
    /// Quiet parts up, loud parts down (`level.rs`), 0 (off) to 1.
    #[serde(default)]
    pub even_out: f32,
    /// Background noise off the voices on it (`voice.rs`), 0 (off) to 1.
    #[serde(default)]
    pub noise_removal: f32,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub id: String,
    pub preset: Preset,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// The virtual devices apps play into. Mixed together.
    pub channels: Vec<Channel>,
    /// Real outputs, most preferred first.
    pub outputs: Vec<Output>,
    /// Take the output for us alone where that is possible: less delay, and no other app can play there meanwhile.
    #[serde(default)]
    pub direct: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    Stopped,
    Running { output: String },
    /// A plan is set but nothing is playing; holds the last error. Retried every `Timing::retry`.
    Reconnecting { error: String },
}

/// What is wrong with an output that opens and dies, over and over.
pub const DIES: &str = "it opens, but stops right away";

/// An output that Windows lists but won't open, or that dies as soon as it is open.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Refused {
    pub name: String,
    pub error: String,
}

/// The audio I/O boundary. The real one is `wasapi::Wasapi`; tests use a fake.
pub trait AudioBackend: Send + 'static {
    /// Dropping the session stops audio.
    type Session;
    fn outputs(&self) -> Result<Vec<DeviceInfo>, String>;
    /// `on_lost` must be called when the session dies on its own and needs reopening.
    fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Box<dyn Fn() + Send + Sync>) -> Result<Self::Session, String>;
    /// The sources (`Source::from`) this session does without, because they didn't open.
    fn left_out(&self, _: &Self::Session) -> Vec<String> {
        Vec::new()
    }
    /// Why this session shares its output although the mix asks for it alone.
    fn not_direct(&self, _: &Self::Session) -> Option<String> {
        None
    }
    /// Whether a source left out would open now. Asked before the session is opened again for it, which is a gap in the
    /// sound of the others.
    fn captures(&self, _from: &str) -> bool {
        true
    }
}

/// Whether an output that Windows still lists can actually be heard. A wireless headset with a
/// base station keeps its audio endpoint while the headset itself is switched off.
pub trait Presence: Send + 'static {
    /// `false` only when the device is known to be off. Anything unknown counts as on.
    fn is_on(&self, output: &DeviceInfo) -> bool;
}

/// No extra knowledge: every listed output counts as on.
pub struct AlwaysOn;
impl Presence for AlwaysOn {
    fn is_on(&self, _: &DeviceInfo) -> bool {
        true
    }
}

#[derive(Clone, Copy)]
pub struct Timing {
    /// Between attempts while nothing is playing.
    pub retry: Duration,
    /// Between checks for a better or vanished output while playing.
    pub watch: Duration,
    /// Between attempts to get a session back that just died on an output that is still there.
    pub again: Duration,
}

/// How often such a session is tried again on its own output before the next one gets the audio. A device
/// that restarts (its spatial sound or format changed) can't be opened for a few hundred milliseconds,
/// and a channel's device doing so is no reason to leave the headset.
const TRIES: u32 = 10;

/// Only a session that lived this many `Timing::watch` (a minute) counts as one that worked: the tries start over. Less,
/// and an output that dies every few seconds would never give way to the next one.
const SETTLED: u32 = 30;

/// With nothing playing every look tries every output, this many looks long (10 s). An output that still refuses then
/// is tried every `Timing::watch`, while the looks for a new one go on.
const EAGER_LOOKS: u32 = 20;

/// A session is open this many `Timing::watch` (8 s) before the output is believed to be cured. One that opens and stays
/// silent is ended after 6 s (`native.rs`), and would look cured each time.
const CURED: u32 = 4;

/// How often a session is opened again for a channel that opens when asked alone (`AudioBackend::captures`) and still not
/// in the session. Every try is a gap in the sound of the others.
const CHANNEL_TRIES: u32 = 5;

/// The channels the live session does without, and when it is worth opening it again for them.
struct Unheard {
    ids: Vec<String>,
    /// Those of them that Windows doesn't list.
    away: Vec<String>,
    tries: u32,
    since: Instant,
    wait: Duration,
}

impl Unheard {
    fn none() -> Unheard {
        Unheard { ids: Vec::new(), away: Vec::new(), tries: CHANNEL_TRIES, since: Instant::now(), wait: Duration::ZERO }
    }

    /// A session has just opened, or failed to, without `ids`.
    fn opened(&mut self, ids: Vec<String>, listed: impl Fn(&str) -> bool, first: Duration, longest: Duration) {
        if ids.is_empty() {
            *self = Unheard::none();
            return;
        }
        self.away = ids.iter().filter(|id| !listed(id)).cloned().collect();
        if self.away.len() < ids.len() {
            self.wait = (self.wait * 2).max(first).min(longest); // listed, and still it doesn't open
        }
        (self.ids, self.since) = (ids, Instant::now());
    }

    /// Asked, and none of them opens yet: another program may hold it for itself. Asking costs no try.
    fn still(&mut self, first: Duration, longest: Duration) {
        (self.since, self.wait) = (Instant::now(), (self.wait * 2).max(first).min(longest));
    }

    /// When to open the session again, if that is still worth it. One that has just been listed always gets a try.
    fn due(&mut self, listed: impl Fn(&str) -> bool) -> Option<Instant> {
        if self.away.iter().any(|id| listed(id)) {
            self.tries = self.tries.max(1);
            self.wait = Duration::ZERO;
        }
        self.away = self.ids.iter().filter(|id| !listed(id)).cloned().collect();
        (self.tries > 0 && self.away.len() < self.ids.len()).then(|| self.since + self.wait)
    }
}

impl Default for Timing {
    fn default() -> Self {
        Timing { retry: Duration::from_millis(500), watch: Duration::from_secs(2), again: Duration::from_millis(100) }
    }
}

/// A preset the UI sets and an audio callback picks up, without the callback ever blocking.
#[derive(Default)]
pub struct PresetCell {
    preset: Mutex<Preset>,
    dirty: AtomicBool,
}

impl PresetCell {
    pub fn set(&self, preset: Preset) {
        *self.preset.lock().unwrap() = preset;
        self.dirty.store(true, Relaxed);
    }

    pub fn get(&self) -> Preset {
        self.preset.lock().unwrap().clone()
    }

    /// For the audio callback: the preset, if it changed since the last call.
    pub fn take_changed(&self) -> Option<Preset> {
        if !self.dirty.swap(false, Relaxed) {
            return None;
        }
        match self.preset.try_lock() {
            Ok(p) => Some(p.clone()),
            Err(_) => {
                self.dirty.store(true, Relaxed); // UI holds the lock right now, pick it up next callback
                None
            }
        }
    }
}

/// The loudest sample since someone last looked: what a level meter shows.
#[derive(Default)]
pub struct PeakMeter(AtomicU32);

impl PeakMeter {
    /// For the audio callback. Lock-free: for non-negative floats, the larger value has the larger bit pattern.
    pub fn feed(&self, samples: &[f32]) {
        let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
        self.0.fetch_max(peak.to_bits(), Relaxed);
    }

    /// The peak since the last call, linear (1.0 is full scale), and starts over.
    pub fn take(&self) -> f32 {
        f32::from_bits(self.0.swap(0, Relaxed))
    }
}

/// A linear gain, 1 until somebody says otherwise.
pub struct Gain(AtomicU32);

impl Default for Gain {
    fn default() -> Self {
        Gain(AtomicU32::new(1f32.to_bits()))
    }
}

impl Gain {
    pub fn set(&self, gain: f32) {
        self.0.store(gain.to_bits(), Relaxed);
    }

    pub fn get(&self) -> f32 {
        f32::from_bits(self.0.load(Relaxed))
    }
}

/// One channel's settings, shared with its capture callback.
pub struct ChannelDsp {
    pub eq: PresetCell,
    /// These three as f32 bits.
    volume: AtomicU32,
    even_out: AtomicU32,
    noise_removal: AtomicU32,
    pub meter: PeakMeter,
    /// The channel before its EQ, and the same after it (before its volume).
    before: Mutex<Tap>,
    after: Mutex<Tap>,
}

impl Default for ChannelDsp {
    fn default() -> Self {
        ChannelDsp {
            eq: PresetCell::default(),
            volume: AtomicU32::new(1f32.to_bits()),
            even_out: AtomicU32::new(0),
            noise_removal: AtomicU32::new(0),
            meter: PeakMeter::default(),
            before: Mutex::default(),
            after: Mutex::default(),
        }
    }
}

impl ChannelDsp {
    pub fn set_volume(&self, volume: f32) {
        self.volume.store(volume.clamp(0.0, 1.0).to_bits(), Relaxed);
    }

    pub fn volume(&self) -> f32 {
        f32::from_bits(self.volume.load(Relaxed))
    }

    pub fn set_even_out(&self, amount: f32) {
        self.even_out.store(amount.clamp(0.0, 1.0).to_bits(), Relaxed);
    }

    pub fn even_out(&self) -> f32 {
        f32::from_bits(self.even_out.load(Relaxed))
    }

    pub fn set_noise_removal(&self, strength: f32) {
        self.noise_removal.store(strength.clamp(0.0, 1.0).to_bits(), Relaxed);
    }

    pub fn noise_removal(&self) -> f32 {
        f32::from_bits(self.noise_removal.load(Relaxed))
    }

    /// For the audio callback, like `Dsp::tap`: `after_eq` picks which of the two taps.
    pub fn tap(&self, after_eq: bool, interleaved: &[f32], channels: usize, sample_rate: f32) {
        if let Ok(mut tap) = (if after_eq { &self.after } else { &self.before }).try_lock() {
            tap.push(interleaved, channels, sample_rate);
        }
    }
}

/// Everything the audio callbacks share with the rest of the app. `eq` is the output's EQ, applied
/// to the mix; each channel has its own on top of that.
#[derive(Default)]
pub struct Dsp {
    pub eq: PresetCell,
    /// Windows' volume for Main, as last heard.
    pub main_volume: Gain,
    bypass: AtomicBool,
    /// Presets play without their headroom cut; the limiter keeps the peaks in (see `eq::Limiter`).
    loud: AtomicBool,
    analysing: AtomicBool,
    tap: Mutex<Tap>,
    /// The finished mix, after the output EQ and the limiter.
    pub meter: PeakMeter,
    channels: Mutex<HashMap<String, Arc<ChannelDsp>>>,
    /// The ear test's signal: what is wanted, and the generator the output is playing.
    probe: Mutex<(Option<Tone>, Option<Probe>)>,
}

impl Dsp {
    /// Replaces everything that plays with the ear test's signal, or stops it with `None`.
    pub fn set_probe(&self, tone: Option<Tone>) {
        self.probe.lock().unwrap().0 = tone.map(Tone::clamped);
    }

    /// Whether the ear test's signal is on.
    pub fn probing(&self) -> bool {
        self.probe.lock().unwrap().0.is_some()
    }

    /// For the output callback, before the output EQ: while a tone is set, the mix is swapped for it.
    /// Never blocks; a block that arrives while the UI is changing it plays as it was.
    pub fn probe_into(&self, data: &mut [f32], channels: usize, rate: f32) {
        let Ok(mut probe) = self.probe.try_lock() else { return };
        let (want, playing) = &mut *probe;
        match want {
            None => *playing = None,
            Some(tone) => {
                if playing.as_ref().is_none_or(|p| p.tone != *tone || p.rate() != rate) {
                    *playing = Some(Probe::new(*tone, rate));
                }
                playing.as_mut().unwrap().fill(data, channels);
            }
        }
    }

    /// The settings of one channel, created on first use.
    pub fn channel(&self, id: &str) -> Arc<ChannelDsp> {
        self.channels.lock().unwrap().entry(id.to_string()).or_default().clone()
    }

    /// Peak level per channel since the last call, for the mixer's meters. "out" is the finished mix.
    pub fn levels(&self) -> HashMap<String, f32> {
        let mut levels: HashMap<String, f32> = self.channels.lock().unwrap().iter().map(|(id, c)| (id.clone(), c.meter.take())).collect();
        levels.insert("out".into(), self.meter.take());
        levels
    }

    pub fn set_bypass(&self, bypass: bool) {
        self.bypass.store(bypass, Relaxed);
    }

    pub fn bypassed(&self) -> bool {
        self.bypass.load(Relaxed)
    }

    pub fn set_loud(&self, loud: bool) {
        self.loud.store(loud, Relaxed);
    }

    pub fn loud(&self) -> bool {
        self.loud.load(Relaxed)
    }

    /// The analyser only costs anything while someone is looking at it.
    pub fn set_analysing(&self, on: bool) {
        self.analysing.store(on, Relaxed);
    }

    pub fn analysing(&self) -> bool {
        self.analysing.load(Relaxed)
    }

    /// For the audio callback: hands the processed audio to the analyser. Never blocks; a block
    /// that arrives while the UI is reading is simply skipped.
    pub fn tap(&self, interleaved: &[f32], channels: usize, sample_rate: f32) {
        if self.analysing.load(Relaxed) {
            if let Ok(mut tap) = self.tap.try_lock() {
                tap.push(interleaved, channels, sample_rate);
            }
        }
    }

    /// dBFS per log-spaced band of what is playing, or `None` while the analyser is off.
    pub fn spectrum(&self, bands: usize) -> Option<Vec<f32>> {
        if !self.analysing.load(Relaxed) {
            return None;
        }
        let tap = self.tap.lock().unwrap().clone(); // the audio thread skips what arrives while this is locked
        Some(tap.spectrum(bands))
    }

    /// One channel's spectrum before or after its own EQ. `None` while the analyser is off or the
    /// channel has never been set up.
    pub fn channel_spectrum(&self, id: &str, after_eq: bool, bands: usize) -> Option<Vec<f32>> {
        if !self.analysing.load(Relaxed) {
            return None;
        }
        let channel = self.channels.lock().unwrap().get(id)?.clone();
        let tap = if after_eq { &channel.after } else { &channel.before };
        let tap = tap.lock().unwrap().clone();
        Some(tap.spectrum(bands))
    }
}

enum Cmd {
    Plan(Option<Plan>),
    Preset(Preset),
    Lost(u64),
    Look,
    Quit,
}

pub struct Engine {
    cmd: mpsc::Sender<Cmd>,
    pub dsp: Arc<Dsp>,
    status: Arc<Mutex<Status>>,
    refused: Arc<Mutex<HashMap<String, Refused>>>,
    not_direct: Arc<Mutex<Option<String>>>,
}

impl Engine {
    pub fn start<B: AudioBackend, P: Presence>(backend: B, presence: P) -> Engine {
        Self::start_with(backend, presence, Timing::default())
    }

    pub fn start_with<B: AudioBackend, P: Presence>(backend: B, presence: P, timing: Timing) -> Engine {
        let (tx, rx) = mpsc::channel();
        let dsp = Arc::new(Dsp::default());
        let status = Arc::new(Mutex::new(Status::Stopped));
        let refused = Arc::new(Mutex::new(HashMap::new()));
        let not_direct = Arc::new(Mutex::new(None));
        let engine = Engine { cmd: tx.clone(), dsp: dsp.clone(), status: status.clone(), refused: refused.clone(), not_direct: not_direct.clone() };

        std::thread::spawn(move || {
            let mut plan: Option<Plan> = None;
            // The live session and the id of the output it plays on.
            let mut session: Option<(B::Session, String)> = None;
            // Both streams of a session usually die together; the generation lets the second
            // "lost" of an already-replaced session be ignored instead of killing the new one.
            // A failed attempt takes a generation too, so the live session's own is kept apart:
            // without it, a failed switch made the playing session's "lost" look stale.
            let (mut generation, mut live) = (0u64, 0u64);
            // The output whose session just died, and how many more times it is tried before the others.
            let mut again: Option<(String, u32)> = None;
            // When the live session opened, and how many more like it may die young before the next output's turn.
            let (mut born, mut lives) = (Instant::now(), TRIES);
            // Outputs that didn't work while another one plays: since when, and how long they are left alone.
            let mut later: HashMap<String, (Instant, Duration)> = HashMap::new();
            // Nothing has played since then.
            let mut down: Option<Instant> = None;
            let mut unheard = Unheard::none();
            // The output that plays wasn't in the last list.
            let mut unlisted = false;
            // When the outputs are looked at next. A deadline: commands in between don't put it off.
            let mut look = Instant::now();
            loop {
                let cmd = match &plan {
                    Some(_) => match rx.recv_timeout(look.saturating_duration_since(Instant::now())) {
                        Ok(cmd) => Some(cmd),
                        Err(RecvTimeoutError::Timeout) => None,
                        Err(RecvTimeoutError::Disconnected) => return,
                    },
                    None => match rx.recv() {
                        Ok(cmd) => Some(cmd),
                        Err(_) => return,
                    },
                };
                match cmd {
                    Some(Cmd::Quit) => return,
                    Some(Cmd::Plan(new)) => {
                        let same_sources = new.as_ref().map(sources) == plan.as_ref().map(sources);
                        let direct = |p: &Option<Plan>| p.as_ref().is_some_and(|p| p.direct);
                        let same_way = direct(&new) == direct(&plan);
                        if !same_way {
                            session = None; // the two ways can't have the output at the same time
                        }
                        if !same_sources {
                            session = None; // other virtual devices: nothing of the old session survives
                            unheard = Unheard::none();
                        }
                        let order = |p: &Option<Plan>| p.as_ref().map(|p| p.outputs.iter().map(|o| o.id.clone()).collect::<Vec<_>>());
                        let same_outputs = order(&new) == order(&plan);
                        if !same_outputs {
                            later.clear(); // the user picked an output: that is worth a try now
                        }
                        plan = new;
                        if let Some(p) = &plan {
                            // Volumes and channel EQs apply live, with or without a reopen.
                            for c in &p.channels {
                                let live = dsp.channel(&c.id);
                                live.set_volume(c.volume);
                                live.set_even_out(c.even_out);
                                live.set_noise_removal(c.noise_removal);
                                if c.preset != live.eq.get() {
                                    live.eq.set(c.preset.clone());
                                }
                            }
                            // The playing output may have a new preset in this plan.
                            if let Some(o) = session.as_ref().and_then(|(_, active)| p.outputs.iter().find(|o| &o.id == active)) {
                                if o.preset != dsp.eq.get() {
                                    dsp.eq.set(o.preset.clone());
                                }
                            }
                        }
                        if plan.is_some() && same_sources && same_outputs && same_way {
                            continue; // a step of a dragged slider: nothing to open
                        }
                        down = None;
                    }
                    // A live edit belongs to the output that is playing, so it is still there when
                    // audio moves away and comes back.
                    Some(Cmd::Preset(preset)) => {
                        if let (Some(p), Some((_, active))) = (&mut plan, &session) {
                            if let Some(o) = p.outputs.iter_mut().find(|o| &o.id == active) {
                                o.preset = preset.clone();
                            }
                        }
                        dsp.eq.set(preset);
                        continue;
                    }
                    Some(Cmd::Lost(g)) if g == live => {
                        let Some((_, on)) = session.take() else { continue };
                        if born.elapsed() >= timing.watch * SETTLED {
                            later.remove(&on);
                            again = Some((on, TRIES));
                        } else if lives > 1 {
                            // It opened and died. Straight back in would be a loop as fast as the driver allows.
                            again = Some((on, lives - 1));
                            look = Instant::now() + timing.again;
                            continue;
                        } else {
                            let wait = later.get(&on).map_or(timing.watch, |(_, wait)| (*wait * 2).min(timing.watch * 15));
                            later.insert(on, (Instant::now(), wait));
                        }
                    }
                    Some(Cmd::Lost(_)) => continue,
                    // A moment later, because one device arriving is said several times over.
                    Some(Cmd::Look) => {
                        look = look.min(Instant::now() + timing.again);
                        continue;
                    }
                    None => {}
                }
                let Some(p) = &plan else {
                    session = None;
                    refused.lock().unwrap().clear();
                    set_status(&status, Status::Stopped);
                    continue;
                };

                let present = match backend.outputs() {
                    Ok(present) => present,
                    // A device that leaves while they are listed fails the list, which says nothing about any output. What
                    // plays goes on: if it died, `Lost` says so. What is being tried again has one try less.
                    Err(error) => {
                        again = again.and_then(one_less);
                        look = Instant::now() + if again.is_some() { timing.again } else { timing.retry };
                        if session.is_none() && again.is_none() {
                            down = down.or(Some(Instant::now()));
                            set_status(&status, Status::Reconnecting { error });
                        }
                        continue;
                    }
                };
                let listed = |id: &str| present.iter().any(|d| d.id == id);
                // One list without the output that plays may be Windows not answering for it just then. If it is really
                // gone, `Lost` says so, and the next list.
                let missing = session.as_ref().is_some_and(|(_, active)| !listed(active) && p.outputs.iter().any(|o| &o.id == active));
                if missing && !std::mem::replace(&mut unlisted, missing) {
                    look = Instant::now() + timing.retry;
                    continue;
                }
                unlisted = false;
                let mut error = "None of your outputs is on".to_string();
                let usable: Vec<&Output> =
                    p.outputs.iter().filter(|o| present.iter().any(|d| d.id == o.id && presence.is_on(d))).collect();
                if session.as_ref().is_some_and(|(_, active)| !usable.iter().any(|o| &o.id == active)) {
                    session = None; // the playing output went away or was switched off
                }
                later.retain(|id, _| usable.iter().any(|o| &o.id == id)); // unplugged and back is a new start
                again = again.filter(|(on, _)| session.is_none() && usable.iter().any(|o| &o.id == on));
                let eager = down.is_none_or(|since| since.elapsed() < timing.retry * EAGER_LOOKS);
                let channel_due = if session.is_some() { unheard.due(listed) } else { None };
                for output in &usable {
                    let again_for_channels = session.as_ref().is_some_and(|(_, active)| active == &output.id);
                    if again_for_channels {
                        if channel_due.is_none_or(|at| at > Instant::now()) {
                            break; // already on the best output that opens
                        }
                        if !unheard.ids.iter().any(|id| listed(id) && backend.captures(id)) {
                            unheard.still(timing.again * 5, timing.watch * 15);
                            break;
                        }
                        unheard.tries -= 1;
                        if p.direct {
                            session = None; // nobody can open it next to us, not even we
                        }
                    }
                    // With nothing else playing there is no point in waiting long.
                    let longest = if session.is_some() { timing.watch * 15 } else { timing.watch };
                    if !again_for_channels && later.get(&output.id).is_some_and(|(since, wait)| since.elapsed() < longest.min(*wait)) {
                        // One that didn't open is in there already.
                        let name = || present.iter().find(|d| d.id == output.id).map_or(String::new(), |d| d.name.clone());
                        error = refused.lock().unwrap().entry(output.id.clone()).or_insert_with(|| {
                            log::warn!("{}: {DIES} (said once)", name());
                            Refused { name: name(), error: DIES.into() }
                        }).error.clone();
                        continue;
                    }
                    // Open the better output before letting go of the current one, so a failed
                    // attempt costs nothing.
                    generation += 1;
                    let (tx, g) = (tx.clone(), generation);
                    let on_lost = Box::new(move || drop(tx.send(Cmd::Lost(g))));
                    match backend.open(&Mix { sources: sources(p), to: output.id.clone(), direct: p.direct }, dsp.clone(), on_lost) {
                        Ok(s) => {
                            *not_direct.lock().unwrap() = backend.not_direct(&s);
                            unheard.opened(backend.left_out(&s), listed, timing.again * 5, timing.watch * 15);
                            session = Some((s, output.id.clone())); // ends the old one
                            // Only now: a failed attempt must not touch the EQ of what is playing, and the old session
                            // must not be there any more to take the change for itself.
                            dsp.eq.set(output.preset.clone());
                            live = g;
                            if again_for_channels {
                                break; // the same output going on: neither younger nor with more tries than before
                            }
                            born = Instant::now();
                            lives = match again.take() {
                                Some((on, left)) if on == output.id => left,
                                // One that has already used up its tries gets a single one from then on.
                                _ if later.contains_key(&output.id) => 1,
                                _ => TRIES,
                            };
                            break;
                        }
                        Err(e) if again_for_channels => {
                            log::warn!("couldn't open the session again for a channel that is back: {e}");
                            unheard.opened(unheard.ids.clone(), listed, timing.again * 5, timing.watch * 15);
                            break; // what plays goes on
                        }
                        Err(e) => {
                            let mut refused = refused.lock().unwrap();
                            if refused.get(&output.id).is_none_or(|r| r.error != e) {
                                let name = present.iter().find(|d| d.id == output.id).map_or(String::new(), |d| d.name.clone());
                                log::warn!("{name} doesn't open: {e} (said once)");
                                refused.insert(output.id.clone(), Refused { name, error: e.clone() });
                            }
                            // Every attempt opens a device that is in trouble, so they thin out while something else plays.
                            // The quick ones while nothing does say little about it: it may only be restarting.
                            if session.is_some() {
                                let wait = later.get(&output.id).map_or(timing.watch, |(_, wait)| (*wait * 2).min(timing.watch * 15));
                                later.insert(output.id.clone(), (Instant::now(), wait));
                            } else if !eager {
                                later.insert(output.id.clone(), (Instant::now(), timing.watch));
                            }
                            error = e;
                            if again.as_ref().is_some_and(|(on, _)| on == &output.id) {
                                again = again.and_then(one_less);
                                if again.is_some() {
                                    break;
                                }
                            }
                        }
                    }
                }
                // What is still wrong: outputs the user likes better than the one that plays.
                let better = usable.iter().take_while(|o| session.as_ref().is_none_or(|(_, active)| active != &o.id));
                let better: Vec<&String> = better.map(|o| &o.id).collect();
                // One that dies each time is open for a moment on every try: that is not over yet.
                let trying = |id: &String| born.elapsed() < timing.watch * CURED && session.as_ref().is_some_and(|(_, active)| active == id);
                refused.lock().unwrap().retain(|id, r| better.contains(&id) || (r.error == DIES && trying(id)));
                later.retain(|id, _| better.contains(&id) || session.as_ref().is_some_and(|(_, active)| active == id));
                down = if session.is_some() { None } else { down.or(Some(Instant::now())) };
                look = Instant::now() + if session.is_some() { timing.watch } else if again.is_some() { timing.again } else { timing.retry };
                if let Some(at) = if session.is_some() { unheard.due(listed) } else { None } {
                    look = look.min(at.max(Instant::now() + timing.again));
                }
                if again.is_some() && session.is_none() {
                    continue; // over in a moment: not worth a "Reconnecting" that comes and goes
                }
                set_status(
                    &status,
                    match &session {
                        Some((_, active)) => Status::Running { output: active.clone() },
                        None => Status::Reconnecting { error },
                    },
                );
            }
        });
        engine
    }

    /// `None` stops audio.
    pub fn set_plan(&self, plan: Option<Plan>) {
        let _ = self.cmd.send(Cmd::Plan(plan));
    }

    /// Says that the outputs may have changed, so they are looked at now and not at the next `Timing::watch`. Hand it to
    /// whatever hears of it first. Never blocks.
    pub fn looker(&self) -> impl Fn() + Send + Sync + Clone + 'static {
        let cmd = self.cmd.clone();
        move || drop(cmd.send(Cmd::Look))
    }

    /// Changes the EQ of the output that is playing, and remembers it for that output.
    pub fn set_preset(&self, preset: Preset) {
        let _ = self.cmd.send(Cmd::Preset(preset));
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Why the output that plays is shared although the plan wants it alone. `None`: it isn't, or nobody asked.
    pub fn not_direct(&self) -> Option<String> {
        self.not_direct.lock().unwrap().clone()
    }

    /// The outputs that should be playing instead of the one that does, by id, and why they don't.
    pub fn refused(&self) -> HashMap<String, Refused> {
        self.refused.lock().unwrap().clone()
    }
}

/// An output and how many tries it has left, after one more. `None`: that was the last.
fn one_less((on, left): (String, u32)) -> Option<(String, u32)> {
    (left > 1).then(|| (on, left - 1))
}

fn sources(plan: &Plan) -> Vec<Source> {
    plan.channels.iter().map(|c| Source { channel: c.id.clone(), from: c.from.clone() }).collect()
}

/// Logs transitions only, so a device that stays gone doesn't write a line every retry.
fn set_status(status: &Mutex<Status>, next: Status) {
    let mut current = status.lock().unwrap();
    if *current != next {
        match &next {
            Status::Reconnecting { error } => log::warn!("audio is down, retrying: {error}"),
            other => log::info!("engine {other:?}"),
        }
        *current = next;
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.cmd.send(Cmd::Quit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eq::{Band, Kind};

    #[test]
    fn meters_report_the_loudest_sample_once() {
        let dsp = Dsp::default();
        dsp.channel("chat").meter.feed(&[0.1, -0.7, 0.3]);
        dsp.channel("chat").meter.feed(&[0.2]);
        dsp.meter.feed(&[-0.25]);
        let levels = dsp.levels();
        assert_eq!((levels["chat"], levels["out"]), (0.7, 0.25));
        assert_eq!(dsp.levels()["chat"], 0.0, "reading a meter starts it over");
    }
    use std::collections::{HashSet, VecDeque};

    type Lost = Box<dyn Fn() + Send + Sync>;

    #[derive(Clone, Default)]
    struct Fake {
        results: Arc<Mutex<VecDeque<Result<(), String>>>>,
        opened: Arc<Mutex<Vec<(String, Lost)>>>,
        mixes: Arc<Mutex<Vec<Mix>>>,
        off: Arc<Mutex<HashSet<String>>>,
    }

    impl AudioBackend for Fake {
        type Session = ();
        fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
            Ok(["headset", "monitor"].map(|id| DeviceInfo { id: id.into(), name: id.into(), channels: 2, sample_rate: 48000, spatial: false }).into())
        }
        fn open(&self, mix: &Mix, _: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
            self.results.lock().unwrap().pop_front().unwrap_or(Ok(()))?;
            self.mixes.lock().unwrap().push(mix.clone());
            self.opened.lock().unwrap().push((mix.to.clone(), on_lost));
            Ok(())
        }
    }

    impl Presence for Fake {
        fn is_on(&self, output: &DeviceInfo) -> bool {
            !self.off.lock().unwrap().contains(&output.id)
        }
    }

    const FAST: Timing = Timing { retry: Duration::from_millis(10), watch: Duration::from_millis(10), again: Duration::from_millis(2) };

    fn wait_for(what: &str, cond: impl Fn() -> bool) {
        let start = Instant::now();
        while !cond() {
            assert!(start.elapsed() < Duration::from_secs(3), "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn preset(gain_db: f64) -> Preset {
        Preset { preamp_db: 0.0, bands: vec![Band { kind: Kind::Peak, fc: 1000.0, gain_db, q: 1.0 }] }
    }

    fn plan() -> Plan {
        let channel = |id: &str, from: &str| Channel { id: id.into(), from: from.into(), volume: 1.0, preset: Preset::default(), even_out: 0.0, noise_removal: 0.0 };
        Plan { channels: vec![channel("main", "virtual"), channel("chat", "virtual-chat")], outputs: vec![Output { id: "headset".into(), preset: preset(1.0) }, Output { id: "monitor".into(), preset: preset(2.0) }], direct: false }
    }

    fn running(id: &str) -> Status {
        Status::Running { output: id.into() }
    }

    #[test]
    fn taking_the_output_alone_lets_go_of_it_first() {
        /// Says when a session opens and closes.
        #[derive(Clone, Default)]
        struct Says(Arc<Mutex<Vec<String>>>);
        struct Open(Says, bool);
        impl Drop for Open {
            fn drop(&mut self) {
                self.0.0.lock().unwrap().push(format!("closed {}", self.1));
            }
        }
        impl AudioBackend for Says {
            type Session = Open;
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                Fake::default().outputs()
            }
            fn open(&self, mix: &Mix, _: Arc<Dsp>, _: Lost) -> Result<Open, String> {
                self.0.lock().unwrap().push(format!("open {}", mix.direct));
                Ok(Open(self.clone(), mix.direct))
            }
            fn not_direct(&self, s: &Open) -> Option<String> {
                s.1.then(|| "in use".into())
            }
        }
        let says = Says::default();
        let engine = Engine::start_with(says.clone(), AlwaysOn, FAST);
        engine.set_plan(Some(plan()));
        wait_for("shared", || says.0.lock().unwrap().len() == 1);
        assert_eq!(engine.not_direct(), None);
        engine.set_plan(Some(Plan { direct: true, ..plan() }));
        wait_for("alone", || says.0.lock().unwrap().len() == 3 && engine.not_direct().is_some());
        engine.set_plan(Some(plan()));
        wait_for("shared again", || says.0.lock().unwrap().len() == 5 && engine.not_direct().is_none());
        assert_eq!(*says.0.lock().unwrap(), ["open false", "closed false", "open true", "closed true", "open false"]);
    }

    #[test]
    fn retries_failed_opens_and_reopens_lost_sessions() {
        let fake = Fake::default();
        fake.off.lock().unwrap().insert("monitor".into()); // only the headset is usable
        fake.results.lock().unwrap().push_back(Err("device busy".into()));
        let engine = Engine::start_with(fake.clone(), fake.clone(), FAST);
        let opened = || fake.opened.lock().unwrap().len();

        engine.set_plan(Some(plan()));
        wait_for("reconnecting", || engine.status() == Status::Reconnecting { error: "device busy".into() });
        wait_for("running after retry", || engine.status() == running("headset"));
        assert_eq!(opened(), 1);

        (fake.opened.lock().unwrap()[0].1)(); // the OS kills the session
        wait_for("reopen", || opened() == 2);

        (fake.opened.lock().unwrap()[0].1)(); // the dead session's second stream reports too
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(opened(), 2, "a stale lost signal must not tear down the new session");

        engine.set_plan(Some(plan())); // same plan again
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(opened(), 2, "re-sending the active plan must not reopen the session");

        engine.set_plan(None);
        wait_for("stopped", || engine.status() == Status::Stopped);
    }

    /// Switching a channel's spatial sound restarts its device: the session dies and the next open fails too,
    /// for a moment. That used to send the audio to the monitor and back (2026-12-27).
    #[test]
    fn a_device_that_restarts_does_not_send_the_audio_to_the_next_output() {
        let fake = Fake::default();
        let engine = Engine::start_with(fake.clone(), fake.clone(), FAST);
        let played = || fake.opened.lock().unwrap().iter().map(|(to, _)| to.clone()).collect::<Vec<_>>();
        engine.set_plan(Some(plan()));
        wait_for("running", || engine.status() == running("headset"));

        fake.results.lock().unwrap().push_back(Err("channel media: restarting".into()));
        (fake.opened.lock().unwrap()[0].1)();
        wait_for("a new session", || played().len() == 2);
        assert_eq!(played(), ["headset", "headset"]);
    }

    #[test]
    fn an_output_that_stays_broken_is_given_up() {
        let fake = Fake::default();
        let broken = Arc::new(AtomicBool::new(false));
        struct Broken(Fake, Arc<AtomicBool>);
        impl AudioBackend for Broken {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                self.0.outputs()
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
                if mix.to == "headset" && self.1.load(Relaxed) { Err("broken".into()) } else { self.0.open(mix, dsp, on_lost) }
            }
        }
        let engine = Engine::start_with(Broken(fake.clone(), broken.clone()), fake.clone(), FAST);
        engine.set_plan(Some(plan()));
        wait_for("running", || engine.status() == running("headset"));
        broken.store(true, Relaxed);
        (fake.opened.lock().unwrap()[0].1)();
        wait_for("the monitor", || engine.status() == running("monitor"));
    }

    /// The headset stood in Windows' list and refused to open for hours; the app played on the monitor and said nothing
    /// (2026-12-27).
    #[test]
    fn an_output_that_refuses_is_named_and_not_hammered() {
        struct Refusing(Fake, Arc<AtomicU32>, Arc<AtomicBool>);
        impl AudioBackend for Refusing {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                self.0.outputs()
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
                if mix.to == "headset" {
                    self.1.fetch_add(1, Relaxed);
                    if self.2.load(Relaxed) {
                        return Err("0x887C003A".into());
                    }
                }
                self.0.open(mix, dsp, on_lost)
            }
        }
        let (fake, tries, stuck) = (Fake::default(), Arc::new(AtomicU32::new(0)), Arc::new(AtomicBool::new(true)));
        let engine = Engine::start_with(Refusing(fake.clone(), tries.clone(), stuck.clone()), fake.clone(), FAST);
        engine.set_plan(Some(plan()));
        wait_for("the monitor", || engine.status() == running("monitor"));
        assert_eq!(engine.refused().get("headset"), Some(&Refused { name: "headset".into(), error: "0x887C003A".into() }));

        std::thread::sleep(Duration::from_millis(300)); // room for 30 looks; at 10, 20, 40, 80 and 150 ms apart it is 4
        assert!(tries.load(Relaxed) <= 6, "tried {} times", tries.load(Relaxed));

        // Picked by hand it is tried at once, and once it opens nothing is wrong any more.
        stuck.store(false, Relaxed);
        let mut only = plan();
        only.outputs.truncate(1);
        engine.set_plan(Some(only));
        wait_for("the headset", || engine.status() == running("headset"));
        assert!(engine.refused().is_empty());
    }

    #[test]
    fn channels_are_mixed_and_their_settings_apply_without_a_reopen() {
        let fake = Fake::default();
        let engine = Engine::start_with(fake.clone(), fake.clone(), FAST);
        engine.set_plan(Some(plan()));
        wait_for("running", || engine.status() == running("headset"));
        let sources: Vec<String> = fake.mixes.lock().unwrap()[0].sources.iter().map(|s| format!("{}<-{}", s.channel, s.from)).collect();
        assert_eq!(sources, ["main<-virtual", "chat<-virtual-chat"], "one session captures every channel");

        // The Game/Chat balance is dragged: chat goes quiet and gets its own EQ.
        let mut quieter = plan();
        quieter.channels[1].volume = 0.25;
        quieter.channels[1].preset = preset(3.0);
        quieter.channels[1].even_out = 0.5;
        quieter.channels[1].noise_removal = 0.8;
        engine.set_plan(Some(quieter));
        wait_for("chat volume", || engine.dsp.channel("chat").volume() == 0.25);
        assert_eq!(engine.dsp.channel("chat").eq.get(), preset(3.0));
        assert_eq!((engine.dsp.channel("chat").even_out(), engine.dsp.channel("chat").noise_removal()), (0.5, 0.8));
        assert_eq!((engine.dsp.channel("main").volume(), engine.dsp.channel("main").even_out()), (1.0, 0.0));
        assert_eq!(fake.opened.lock().unwrap().len(), 1, "a volume or EQ change must not interrupt the audio");

        // The chat device goes away: that is a different capture, so the session is rebuilt.
        let mut solo = plan();
        solo.channels.truncate(1);
        engine.set_plan(Some(solo));
        wait_for("reopen with one channel", || fake.mixes.lock().unwrap().len() == 2);
        assert_eq!(fake.mixes.lock().unwrap()[1].sources.len(), 1);
    }

    #[test]
    fn follows_the_best_usable_output_and_keeps_each_eq() {
        let fake = Fake::default();
        let engine = Engine::start_with(fake.clone(), fake.clone(), FAST);

        engine.set_plan(Some(plan()));
        wait_for("headset first", || engine.status() == running("headset"));
        assert_eq!(engine.dsp.eq.get(), preset(1.0));

        engine.set_preset(preset(1.5)); // the user tunes the headset
        wait_for("live edit", || engine.dsp.eq.get() == preset(1.5));

        fake.off.lock().unwrap().insert("headset".into()); // headset switched off
        wait_for("falls to the monitor", || engine.status() == running("monitor"));
        assert_eq!(engine.dsp.eq.get(), preset(2.0), "the monitor plays with its own EQ");

        fake.off.lock().unwrap().clear(); // headset back on
        wait_for("back to the headset", || engine.status() == running("headset"));
        assert_eq!(engine.dsp.eq.get(), preset(1.5), "the headset gets its tuned EQ back, not the plan's original");

        // A better output that refuses to open must not cost the one that works.
        fake.off.lock().unwrap().insert("headset".into());
        wait_for("monitor again", || engine.status() == running("monitor"));
        for _ in 0..50 {
            fake.results.lock().unwrap().push_back(Err("busy".into()));
        }
        fake.off.lock().unwrap().clear();
        std::thread::sleep(Duration::from_millis(80));
        assert_eq!(engine.status(), running("monitor"), "stays on the monitor while the headset won't open");

        // The monitor's session dies after those failed attempts: that must still count.
        fake.off.lock().unwrap().insert("headset".into());
        fake.results.lock().unwrap().clear();
        let before = fake.opened.lock().unwrap().len();
        (fake.opened.lock().unwrap()[before - 1].1)();
        wait_for("a new session after the loss", || fake.opened.lock().unwrap().len() > before);
    }

    /// Two outputs that play at the same time for a moment: the old session used to take the new output's EQ for itself,
    /// and the headset went on with the monitor's correction (2026-12-27).
    #[test]
    fn a_new_output_gets_its_own_eq_while_the_old_one_still_plays() {
        struct Ticking(Arc<AtomicBool>, Option<std::thread::JoinHandle<()>>);
        impl Drop for Ticking {
            fn drop(&mut self) {
                self.0.store(true, Relaxed);
                self.1.take().unwrap().join().unwrap();
            }
        }
        #[derive(Clone)]
        struct Live(Fake, Arc<Mutex<HashMap<String, Preset>>>);
        impl AudioBackend for Live {
            type Session = Ticking;
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                self.0.outputs()
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, _: Lost) -> Result<Ticking, String> {
                let (stop, playing, to) = (Arc::new(AtomicBool::new(false)), self.1.clone(), mix.to.clone());
                playing.lock().unwrap().insert(to.clone(), dsp.eq.get());
                let stopping = stop.clone();
                let thread = std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(5)); // a new device takes a moment to ask for sound
                    while !stopping.load(Relaxed) {
                        std::thread::sleep(Duration::from_millis(1)); // waits for its device, then plays, whatever happened meanwhile
                        if let Some(preset) = dsp.eq.take_changed() {
                            playing.lock().unwrap().insert(to.clone(), preset);
                        }
                    }
                });
                Ok(Ticking(stop, Some(thread)))
            }
        }
        let live = Live(Fake::default(), Arc::default());
        let engine = Engine::start_with(live.clone(), live.0.clone(), FAST);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        for _ in 0..10 {
            live.0.off.lock().unwrap().insert("headset".into());
            wait_for("monitor", || engine.status() == running("monitor"));
            live.0.off.lock().unwrap().clear();
            wait_for("headset", || engine.status() == running("headset"));
            wait_for("the headset's own EQ", || live.1.lock().unwrap()["headset"] == preset(1.0));
        }
    }

    /// Devices that misbehave on demand, on top of `Fake`.
    #[derive(Clone, Default)]
    struct Moody {
        fake: Fake,
        looks: Arc<AtomicU32>,
        tries: Arc<Mutex<Vec<String>>>,
        listing_fails: Arc<AtomicBool>,
        refuses: Arc<Mutex<HashSet<String>>>,
        /// Opens, and is dead a moment later.
        dies: Arc<Mutex<HashSet<String>>>,
    }

    impl Moody {
        fn tried(&self, id: &str) -> usize {
            self.tries.lock().unwrap().iter().filter(|to| *to == id).count()
        }
        fn lose(&self) {
            (self.fake.opened.lock().unwrap().last().unwrap().1)();
        }
    }

    impl AudioBackend for Moody {
        type Session = ();
        fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
            self.looks.fetch_add(1, Relaxed);
            if self.listing_fails.load(Relaxed) { Err("a device left while we looked".into()) } else { self.fake.outputs() }
        }
        fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
            self.tries.lock().unwrap().push(mix.to.clone());
            if self.refuses.lock().unwrap().contains(&mix.to) {
                return Err("broken".into());
            }
            if self.dies.lock().unwrap().contains(&mix.to) {
                on_lost();
            }
            self.fake.open(mix, dsp, on_lost)
        }
    }

    #[test]
    fn an_output_that_changed_is_noticed_when_somebody_says_so() {
        let moody = Moody::default();
        let timing = Timing { retry: Duration::from_secs(60), watch: Duration::from_secs(60), again: Duration::from_millis(5) };
        let engine = Engine::start_with(moody.clone(), moody.fake.clone(), timing);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        let look = engine.looker();
        let before = moody.looks.load(Relaxed);
        moody.fake.off.lock().unwrap().insert("headset".into());
        for _ in 0..20 {
            look(); // Windows says a device's arrival several times over
        }
        wait_for("monitor", || engine.status() == running("monitor"));
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(moody.looks.load(Relaxed) - before, 1, "all of them are one look");
        moody.fake.off.lock().unwrap().clear();
        look();
        wait_for("headset again", || engine.status() == running("headset"));
    }

    /// The quick tries after a loss counted towards the long wait too: a headset that took 1.5 s to restart got the audio
    /// back 30 s later (2026-12-27).
    #[test]
    fn an_output_that_took_long_to_restart_gets_the_audio_back_at_the_next_look() {
        let moody = Moody::default();
        let timing = Timing { retry: Duration::from_millis(20), watch: Duration::from_millis(60), again: Duration::from_millis(2) };
        let engine = Engine::start_with(moody.clone(), AlwaysOn, timing);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        moody.refuses.lock().unwrap().insert("headset".into());
        moody.lose();
        wait_for("monitor", || engine.status() == running("monitor"));
        moody.refuses.lock().unwrap().clear();
        let fine = Instant::now();
        wait_for("the headset again", || engine.status() == running("headset"));
        assert!(fine.elapsed() < Duration::from_millis(300), "{:?}, the longest wait is 900 ms", fine.elapsed());
    }

    #[test]
    fn an_output_that_opens_and_dies_at_once_is_not_hammered_and_the_next_one_gets_the_audio() {
        let moody = Moody::default();
        moody.dies.lock().unwrap().insert("headset".into());
        let timing = Timing { watch: Duration::from_millis(50), ..FAST };
        let engine = Engine::start_with(moody.clone(), AlwaysOn, timing);
        engine.set_plan(Some(plan()));
        wait_for("monitor", || engine.status() == running("monitor"));
        assert!(moody.tried("headset") <= TRIES as usize + 1, "{} tries", moody.tried("headset"));
        wait_for("its name", || engine.refused().get("headset").is_some_and(|r| r.name == "headset" && r.error == DIES));
        // Every further try takes the audio from the monitor for a moment, so they thin out: after 50, 100, 200, 400 ms.
        std::thread::sleep(Duration::from_millis(600));
        assert!(moody.tried("headset") <= TRIES as usize + 5, "{} tries", moody.tried("headset"));
        moody.dies.lock().unwrap().clear();
        wait_for("the headset once it lives", || engine.status() == running("headset"));
        wait_for("nothing to say about it any more", || engine.refused().is_empty());
    }

    #[test]
    fn a_failed_listing_does_not_interrupt_what_plays() {
        let moody = Moody::default();
        let engine = Engine::start_with(moody.clone(), AlwaysOn, FAST);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        moody.listing_fails.store(true, Relaxed);
        let before = moody.looks.load(Relaxed);
        wait_for("a few looks", || moody.looks.load(Relaxed) > before + 3);
        moody.listing_fails.store(false, Relaxed);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!((engine.status(), moody.tried("headset")), (running("headset"), 1));
    }

    /// A device that restarts can fail the list too. That is one try gone, not the output.
    #[test]
    fn a_failed_listing_during_a_restart_does_not_send_the_audio_to_the_next_output() {
        let moody = Moody::default();
        let engine = Engine::start_with(moody.clone(), AlwaysOn, Timing { again: Duration::from_millis(20), ..FAST });
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        moody.listing_fails.store(true, Relaxed);
        moody.refuses.lock().unwrap().insert("headset".into());
        let looks = moody.looks.load(Relaxed);
        moody.lose();
        wait_for("two looks", || moody.looks.load(Relaxed) >= looks + 2);
        moody.listing_fails.store(false, Relaxed);
        wait_for("a refused try", || moody.tried("headset") >= 2);
        moody.refuses.lock().unwrap().clear();
        wait_for("the headset again", || moody.fake.opened.lock().unwrap().len() == 2);
        assert_eq!(moody.tried("monitor"), 0);
    }

    #[test]
    fn the_tries_one_output_used_up_are_not_missing_from_another() {
        let moody = Moody::default();
        let slow = Duration::from_secs(60);
        let engine = Engine::start_with(moody.clone(), moody.fake.clone(), Timing { retry: slow, watch: slow, again: Duration::from_millis(2) });
        let opened = |times: usize| wait_for("a session", || moody.fake.opened.lock().unwrap().len() == times);
        moody.fake.off.lock().unwrap().insert("headset".into());
        engine.set_plan(Some(plan()));
        opened(1);
        for died in 1..TRIES as usize - 1 {
            moody.lose();
            opened(died + 1);
        }
        moody.fake.off.lock().unwrap().clear();
        moody.lose(); // the monitor has one try left, and now the headset is there
        wait_for("headset", || moody.tried("headset") == 1);
        opened(TRIES as usize);
        moody.lose();
        wait_for("the headset once more", || moody.tried("headset") == 2);
    }

    /// It lived a little longer than one `Timing::watch` each time, which counted as a new start.
    #[test]
    fn an_output_that_dies_every_few_seconds_gives_way_too() {
        let moody = Moody::default();
        let timing = Timing { watch: Duration::from_millis(20), ..FAST };
        let engine = Engine::start_with(moody.clone(), AlwaysOn, timing);
        engine.set_plan(Some(plan()));
        for _ in 0..TRIES {
            wait_for("headset", || engine.status() == running("headset"));
            let tried = moody.tried("headset");
            std::thread::sleep(Duration::from_millis(25));
            moody.lose();
            wait_for("the next try", || moody.tried("headset") > tried || engine.status() == running("monitor"));
        }
        wait_for("monitor", || engine.status() == running("monitor"));
    }

    /// Named without a break, or the app would forget each time that it has told the user.
    #[test]
    fn the_only_output_dying_over_and_over_stays_named() {
        let moody = Moody::default();
        moody.dies.lock().unwrap().insert("headset".into());
        let timing = Timing { watch: Duration::from_millis(50), ..FAST };
        let engine = Engine::start_with(moody.clone(), AlwaysOn, timing);
        engine.set_plan(Some(Plan { outputs: plan().outputs.into_iter().take(1).collect(), ..plan() }));
        wait_for("its name", || engine.refused().contains_key("headset"));
        let (tried, start) = (moody.tried("headset"), Instant::now());
        while start.elapsed() < Duration::from_millis(400) {
            assert!(engine.refused().contains_key("headset"));
            std::thread::yield_now();
        }
        assert!(moody.tried("headset") > tried + 1);
    }

    /// Listing the devices takes 5 ms, and a dragged slider sends a plan per step.
    #[test]
    fn a_volume_drag_neither_lists_the_devices_nor_puts_the_next_look_off() {
        let moody = Moody::default();
        let timing = Timing { watch: Duration::from_millis(100), ..FAST };
        let engine = Engine::start_with(moody.clone(), AlwaysOn, timing);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        let (before, start) = (moody.looks.load(Relaxed), Instant::now());
        for i in 0..100 {
            let mut p = plan();
            p.channels[0].volume = i as f32 / 100.0;
            engine.set_plan(Some(p));
            std::thread::sleep(Duration::from_millis(5));
        }
        wait_for("the last step", || engine.dsp.channel("main").volume() == 0.99);
        let (looks, due) = (moody.looks.load(Relaxed) - before, start.elapsed().as_millis() as u32 / 100);
        assert!(looks >= 2 && looks <= due + 1, "{looks} looks, {due} were due");
    }

    #[test]
    fn with_nothing_that_opens_the_tries_thin_out_and_an_output_plugged_in_is_tried_at_once() {
        let moody = Moody::default();
        moody.refuses.lock().unwrap().extend(["headset".into(), "monitor".into()]);
        moody.fake.off.lock().unwrap().insert("headset".into());
        let timing = Timing { retry: Duration::from_millis(5), watch: Duration::from_millis(400), again: Duration::from_millis(2) };
        let engine = Engine::start_with(moody.clone(), moody.fake.clone(), timing);
        engine.set_plan(Some(plan()));
        std::thread::sleep(Duration::from_millis(500)); // well past the first `TRIES_DOWN`
        let before = moody.tried("monitor");
        std::thread::sleep(Duration::from_millis(500));
        assert!(moody.tried("monitor") - before <= 2, "{} tries in 500 ms", moody.tried("monitor") - before);
        assert_eq!(engine.status(), Status::Reconnecting { error: "broken".into() }, "and it still says why");
        moody.refuses.lock().unwrap().remove("headset");
        moody.fake.off.lock().unwrap().clear();
        let plugged = Instant::now();
        wait_for("the headset", || engine.status() == running("headset"));
        assert!(plugged.elapsed() < Duration::from_millis(200), "{:?}", plugged.elapsed());
    }

    #[test]
    fn a_channel_that_comes_back_is_captured_again() {
        #[derive(Clone)]
        struct Chat(Fake, Arc<AtomicBool>, Arc<Mutex<Vec<usize>>>);
        impl AudioBackend for Chat {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                let mut all = self.0.outputs()?;
                for id in ["virtual", "virtual-chat"] {
                    if id == "virtual" || self.1.load(Relaxed) { all.push(DeviceInfo { id: id.into(), name: id.into(), channels: 2, sample_rate: 48000, spatial: false }); }
                }
                Ok(all)
            }
            // What native.rs does with a channel whose device can't be found: it is left out.
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
                self.2.lock().unwrap().push(mix.sources.iter().filter(|s| s.from != "virtual-chat" || self.1.load(Relaxed)).count());
                self.0.open(mix, dsp, on_lost)
            }
            fn left_out(&self, _: &()) -> Vec<String> {
                if self.1.load(Relaxed) { vec![] } else { vec!["virtual-chat".into()] }
            }
        }
        let b = Chat(Fake::default(), Arc::default(), Arc::default());
        let engine = Engine::start_with(b.clone(), AlwaysOn, FAST);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        b.1.store(true, Relaxed);
        engine.looker()();
        std::thread::sleep(Duration::from_millis(200)); // 20 looks
        assert_eq!(b.2.lock().unwrap().len(), 2, "once is enough");
        let captured = b.2.lock().unwrap().clone();
        assert_eq!(captured.last(), Some(&2), "captured channels, per open: {captured:?}");
    }

    #[test]
    fn the_only_output_silent_over_and_over_stays_named() {
        #[derive(Clone)]
        struct Silent(Fake, Arc<AtomicU32>);
        impl AudioBackend for Silent {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> { self.0.outputs() }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
                // The tries before it is given up die at once, only to get there sooner.
                let lives = if self.1.fetch_add(1, Relaxed) < TRIES { 1 } else { 60 };
                self.0.open(mix, dsp, Box::new(|| {}))?;
                std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(lives)); on_lost() });
                Ok(())
            }
        }
        let b = Silent(Fake::default(), Arc::default());
        let timing = Timing { retry: Duration::from_millis(10), watch: Duration::from_millis(40), again: Duration::from_millis(2) }; // the real ones by 50
        let engine = Engine::start_with(b.clone(), AlwaysOn, timing);
        engine.set_plan(Some(Plan { outputs: plan().outputs.into_iter().take(1).collect(), ..plan() }));
        wait_for("its name", || engine.refused().contains_key("headset"));
        let (start, mut unnamed) = (Instant::now(), 0);
        while start.elapsed() < Duration::from_millis(300) {
            unnamed += !engine.refused().contains_key("headset") as u32;
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(unnamed, 0, "looks of ~300 that found nothing wrong; opened {} times", b.1.load(Relaxed));
    }

    #[test]
    fn one_list_without_it_does_not_end_a_session_that_plays() {
        #[derive(Clone)]
        struct Blink(Fake, Arc<AtomicBool>);
        impl AudioBackend for Blink {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                let mut all = self.0.outputs()?;
                if self.1.swap(false, Relaxed) { all.retain(|d| d.id != "headset"); }
                Ok(all)
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> { self.0.open(mix, dsp, on_lost) }
        }
        let b = Blink(Fake::default(), Arc::default());
        let engine = Engine::start_with(b.clone(), AlwaysOn, FAST);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        b.1.store(true, Relaxed);
        std::thread::sleep(Duration::from_millis(100));
        let played: Vec<String> = b.0.opened.lock().unwrap().iter().map(|(to, _)| to.clone()).collect();
        assert_eq!(played, ["headset"]);
    }

    /// Listed, and it doesn't open: tried a few times, further and further apart, and then left alone. What plays goes on.
    #[test]
    fn a_channel_that_is_listed_and_never_opens_is_not_tried_for_ever() {
        #[derive(Clone)]
        struct Deaf(Fake, Arc<AtomicBool>);
        impl AudioBackend for Deaf {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                let mut all = self.0.outputs()?;
                all.extend(["virtual", "virtual-chat"].map(|id| DeviceInfo { id: id.into(), name: id.into(), channels: 2, sample_rate: 48000, spatial: false }));
                Ok(all)
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
                self.0.open(mix, dsp, on_lost)
            }
            fn left_out(&self, _: &()) -> Vec<String> {
                if self.1.load(Relaxed) { Vec::new() } else { vec!["virtual-chat".into()] }
            }
        }
        let timing = Timing { retry: Duration::from_millis(5), watch: Duration::from_millis(4), again: Duration::from_millis(1) };
        let deaf = Deaf(Fake::default(), Arc::default());
        let engine = Engine::start_with(deaf.clone(), AlwaysOn, timing);
        let opened = || deaf.0.opened.lock().unwrap().len();
        engine.set_plan(Some(plan()));
        wait_for("all the tries", || opened() == 1 + CHANNEL_TRIES as usize);
        std::thread::sleep(Duration::from_millis(130)); // more than twice the longest wait
        assert_eq!((opened(), engine.status()), (1 + CHANNEL_TRIES as usize, running("headset")));
        drop(engine);

        // It was only restarting: the second try has it, and that is the end of it.
        let deaf = Deaf(Fake::default(), Arc::default());
        let engine = Engine::start_with(deaf.clone(), AlwaysOn, Timing { again: Duration::from_millis(10), ..timing });
        let opened = || deaf.0.opened.lock().unwrap().len();
        engine.set_plan(Some(plan()));
        wait_for("the first session", || opened() == 1);
        deaf.1.store(true, Relaxed);
        wait_for("one with every channel", || opened() == 2);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(opened(), 2);
    }

    /// Another program holds Chat's device for itself, for longer than any number of tries. Asking makes no gap in what plays.
    #[test]
    fn a_channel_that_was_busy_is_heard_again_once_it_is_free() {
        #[derive(Clone)]
        struct Busy { fake: Fake, free: Arc<AtomicBool>, listed: Arc<AtomicBool>, asked: Arc<AtomicU32> }
        impl AudioBackend for Busy {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                let mut all = self.fake.outputs()?;
                for id in ["virtual", "virtual-chat"] {
                    if id == "virtual" || self.listed.load(Relaxed) { all.push(DeviceInfo { id: id.into(), name: id.into(), channels: 2, sample_rate: 48000, spatial: false }); }
                }
                Ok(all)
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> { self.fake.open(mix, dsp, on_lost) }
            fn left_out(&self, _: &()) -> Vec<String> { if self.free.load(Relaxed) { vec![] } else { vec!["virtual-chat".into()] } }
            fn captures(&self, _: &str) -> bool { self.asked.fetch_add(1, Relaxed); self.free.load(Relaxed) }
        }
        let timing = Timing { retry: Duration::from_millis(5), watch: Duration::from_millis(4), again: Duration::from_millis(1) };
        let b = Busy { fake: Fake::default(), free: Arc::default(), listed: Arc::new(AtomicBool::new(true)), asked: Arc::default() };
        let engine = Engine::start_with(b.clone(), AlwaysOn, timing);
        let opened = || b.fake.opened.lock().unwrap().len();
        engine.set_plan(Some(plan()));
        wait_for("more looks than tries", || b.asked.load(Relaxed) > CHANNEL_TRIES + 1);
        assert_eq!(opened(), 1, "what plays goes on meanwhile");
        // Gone from the list and back changes nothing about that.
        for there in [false, true] {
            b.listed.store(there, Relaxed);
            engine.looker()();
            std::thread::sleep(Duration::from_millis(30));
        }
        assert_eq!(opened(), 1);
        b.free.store(true, Relaxed);
        wait_for("one with every channel", || opened() == 2);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(opened(), 2);
    }

    #[test]
    fn an_output_missing_from_two_lists_gives_way() {
        #[derive(Clone)]
        struct Gone(Fake, Arc<AtomicBool>);
        impl AudioBackend for Gone {
            type Session = ();
            fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
                let mut all = self.0.outputs()?;
                all.retain(|d| d.id != "headset" || !self.1.load(Relaxed));
                Ok(all)
            }
            fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Lost) -> Result<(), String> {
                self.0.open(mix, dsp, on_lost)
            }
        }
        let gone = Gone(Fake::default(), Arc::default());
        let engine = Engine::start_with(gone.clone(), AlwaysOn, FAST);
        engine.set_plan(Some(plan()));
        wait_for("headset", || engine.status() == running("headset"));
        gone.1.store(true, Relaxed);
        wait_for("monitor", || engine.status() == running("monitor"));
    }
}
