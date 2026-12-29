//! The audio backend on Core Audio process taps. One private aggregate device per session: the real output, which is
//! the clock, and one tap per channel, resampled to it. So one callback has everything at once, reads every channel,
//! runs its EQ and volume, mixes, runs the output EQ and the limiter and writes the output. No second clock and no queue
//! between two threads, which is what most of the Windows backends is about.
//!
//! With nothing playing the device isn't running either (`rest`), or no Mac with FreeSeries on it would ever go to sleep.
//!
//! An app is kept from the speakers only while its tap is being read. If we stop, quit or crash, macOS plays it
//! normally again, so there is nothing to hand back.

use super::{Aggregate, Io, Listener, Next, SYSTEM, Wake, address, apps, check, device, devices, follow, permission, rate_of, samples, streams};
use crate::engine::{AudioBackend, ChannelDsp, DeviceInfo, Dsp, Mix};
use crate::strip::{Master, Strip, fit, ramp};
use objc2::AnyThread;
use objc2::rc::Retained;
use objc2_core_audio::*;
use objc2_core_audio_types::AudioBuffer;
use objc2_foundation::{NSArray, NSNumber, NSString};
use std::ptr::{NonNull, null};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The channels, as devices the way the rest of FreeSeries thinks of them: apps "play into" one, and we listen to it.
pub const MAIN: &str = "tap:main";
/// The UI finds them by the name in brackets (`devices.ts`), as it does the driver's on Windows.
const CHANNELS: [(&str, &str); 3] = [(MAIN, "FreeSeries (App Audio)"), ("tap:media", "FreeSeries Media (App Audio)"), ("tap:chat", "FreeSeries Chat (App Audio)")];

/// Said when the permission is missing. A tap would open all the same, and everything would be silent.
pub const NOT_ALLOWED: &str = "macOS doesn't let FreeSeries hear your apps. Allow it in System Settings, Privacy & Security, Screen & System Audio Recording";

/// An output that was going and gave no sign for this many seconds has stopped; one that never got going has longer.
const STOPPED_AFTER: u32 = 3;
const NEVER_STARTED_AFTER: u32 = 6;
/// This many ms of nothing but zeros, and a channel is silent: nothing is worked out for it until it wakes.
const SILENT_AFTER_MS: usize = 50;
/// Nobody has had audio open for this long: the session goes back to waiting for the first sound.
const REST_AFTER: Duration = Duration::from_secs(10);

pub struct Native;

/// Whoever plays right now, to be told that an app moved to another channel, or that the ear test begins.
static PLAYING: Mutex<Option<Sender<Wake>>> = Mutex::new(None);

pub fn look() {
    if let Some(session) = &*PLAYING.lock().unwrap() {
        let _ = session.send(Wake::Look);
    }
}

pub fn allowed() -> bool {
    permission::allowed(permission::SYSTEM_AUDIO) == permission::Allowed::Yes
}

/// The audio ends when this is dropped.
pub struct Session {
    wake: Sender<Wake>,
    thread: Option<std::thread::JoinHandle<()>>,
    left_out: Vec<String>,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.wake.send(Wake::Stop);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl AudioBackend for Native {
    type Session = Session;

    fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
        let mut found = devices(kAudioObjectPropertyScopeOutput)?;
        if allowed() {
            let rate = default_output().and_then(|id| found.iter().find(|d| d.id == id)).map_or(48000, |d| d.sample_rate);
            found.extend(CHANNELS.map(|(id, name)| DeviceInfo { id: id.into(), name: name.into(), channels: 2, sample_rate: rate, spatial: false }));
        }
        Ok(found)
    }

    fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Box<dyn Fn() + Send + Sync>) -> Result<Session, String> {
        if !allowed() {
            return Err(NOT_ALLOWED.into());
        }
        let mix = mix.clone();
        let (wake, wakes) = channel();
        let session = wake.clone();
        let (ready_tx, ready_rx) = channel();
        let thread = std::thread::Builder::new()
            .name("audio".into())
            .spawn(move || {
                let mut running = match start(&mix, &dsp, &session) {
                    Ok(running) => running,
                    Err(e) => return drop(ready_tx.send(Err(e))),
                };
                let _ = ready_tx.send(Ok(std::mem::take(&mut running.left_out)));
                let ended = loop {
                    match play(&mut running, &wakes, &dsp) {
                        Ok(true) => break Ok(()),
                        // The same again, waiting for a sound or, for the ear test, not waiting.
                        Ok(false) => {
                            drop(running);
                            running = match start(&mix, &dsp, &session) {
                                Ok(running) => running,
                                Err(e) => break Err(e),
                            };
                        }
                        Err(e) => {
                            drop(running); // the apps are heard again while the engine looks for another output
                            break Err(e);
                        }
                    }
                };
                if let Err(e) = ended {
                    log::error!("audio session died: {e}");
                    on_lost();
                }
            })
            .map_err(|e| e.to_string())?;
        let left_out = ready_rx.recv().map_err(|_| "the audio thread ended before it started".to_string())??;
        *PLAYING.lock().unwrap() = Some(wake.clone());
        Ok(Session { wake, thread: Some(thread), left_out })
    }

    fn left_out(&self, session: &Session) -> Vec<String> {
        session.left_out.clone()
    }

    fn captures(&self, _: &str) -> bool {
        allowed()
    }
}

/// Follows the session until it ends; `Ok(false)`: open the same one again.
fn play(running: &mut Running, wakes: &Receiver<Wake>, dsp: &Dsp) -> Result<bool, String> {
    let Running { taps, aggregate, output, rate, calls, waits, .. } = running;
    let sources: Vec<String> = taps.iter().map(|t| t.from.clone()).collect();
    let gives_up = |seconds, went| seconds >= if went { STOPPED_AFTER } else { NEVER_STARTED_AFTER };
    let mut quiet_since = None;
    follow(wakes, calls, aggregate, *rate, &[("output", *output)], gives_up, || {
        let playing = listen_to(taps, &sources);
        let went = calls.load(Relaxed) > 0;
        rest(playing, dsp.probing(), *waits, went, &mut quiet_since, Instant::now())
    })
}

/// Whether the device should be running, and when to go from running to waiting or back.
fn rest(playing: bool, probing: bool, waits: bool, went: bool, quiet_since: &mut Option<Instant>, now: Instant) -> Next {
    if playing || probing {
        *quiet_since = None;
        // The ear test's signal is ours: no tap would ever start the device for it.
        return if probing && waits && !went { Next::End } else { Next::Go { calls: true } };
    }
    let quiet = now.duration_since(*quiet_since.get_or_insert(now));
    if (went || !waits) && quiet >= REST_AFTER { Next::End } else { Next::Go { calls: !waits } }
}

/// The real output macOS plays to.
pub fn default_output() -> Option<String> {
    unsafe { super::text(super::get(SYSTEM, kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal)?, kAudioDevicePropertyDeviceUID) }
}

/// One channel's ear. The apps are heard by their own speakers again when it is dropped.
struct Tap {
    from: String,
    id: AudioObjectID,
    uid: String,
    description: Retained<CATapDescription>,
    processes: Vec<AudioObjectID>,
}

fn numbers(ids: &[AudioObjectID]) -> Retained<NSArray<NSNumber>> {
    NSArray::from_retained_slice(&ids.iter().map(|&id| NSNumber::new_u32(id)).collect::<Vec<_>>())
}

impl Tap {
    fn new(from: &str, processes: Vec<AudioObjectID>) -> Result<Tap, String> {
        unsafe {
            let listed = numbers(&processes);
            let new = CATapDescription::alloc();
            let description = if from == MAIN { CATapDescription::initStereoGlobalTapButExcludeProcesses(new, &listed) } else { CATapDescription::initStereoMixdownOfProcesses(new, &listed) };
            description.setName(&NSString::from_str(from));
            description.setPrivate(true);
            description.setMuteBehavior(CATapMuteBehavior::MutedWhenTapped);
            let mut id = 0;
            check(AudioHardwareCreateProcessTap(Some(&description), &mut id), "listening to the apps")?;
            Ok(Tap { from: from.into(), id, uid: description.UUID().UUIDString().to_string(), description, processes })
        }
    }

    /// Other processes from now on, without a gap in the sound of the rest.
    fn listen_to(&mut self, processes: Vec<AudioObjectID>) {
        if processes == self.processes {
            return;
        }
        unsafe {
            self.description.setProcesses(&numbers(&processes));
            let description: *const CATapDescription = &*self.description;
            let status = AudioObjectSetPropertyData(self.id, NonNull::from(&address(kAudioTapPropertyDescription, kAudioObjectPropertyScopeGlobal)), 0, null(), size_of_val(&description) as u32, NonNull::from(&description).cast());
            match check(status, "changing the apps of a channel") {
                Ok(()) => self.processes = processes,
                Err(e) => log::warn!("{}: {e}", self.from), // tried again at the next look
            }
        }
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        unsafe { AudioHardwareDestroyProcessTap(self.id) };
    }
}

/// Gives every tap the apps of its channel. Says whether any app has audio open.
fn listen_to(taps: &mut [Tap], channels: &[String]) -> bool {
    match apps::processes() {
        Ok(all) => {
            let mut heard = apps::heard_by(channels, &all);
            // Whoever leaves Main goes first: heard twice for a moment is an echo, by nobody is a gap no one notices.
            for (tap, processes) in taps.iter_mut().zip(&mut heard) {
                tap.listen_to(std::mem::take(processes));
            }
            all.iter().any(|p| p.playing && !apps::is_ours(p))
        }
        Err(e) => {
            log::warn!("the apps that play can't be listed: {e}");
            true
        }
    }
}

struct Lane {
    channel: Arc<ChannelDsp>,
    strip: Strip,
    scratch: Vec<f32>,
    /// The gain last applied, to ramp from.
    heard: f32,
    /// Frames of nothing but zeros so far.
    silent: usize,
}

/// Declared in the order it has to go: the callback, the device it is on, what the device is made of.
struct Running {
    _io: Io,
    aggregate: Aggregate,
    taps: Vec<Tap>,
    _listeners: [Listener; 2],
    output: AudioObjectID,
    rate: u32,
    calls: Arc<AtomicU64>,
    /// The device doesn't run until the first sound.
    waits: bool,
    left_out: Vec<String>,
}

fn start(mix: &Mix, dsp: &Arc<Dsp>, wake: &Sender<Wake>) -> Result<Running, String> {
    let output = device(&mix.to).ok_or("output: the device is gone")?;
    let out_ch: usize = unsafe { streams(output, kAudioObjectPropertyScopeOutput) }.iter().sum();
    if out_ch == 0 {
        return Err("output: it has no channels to play on".into());
    }

    let (mut taps, mut left_out) = (Vec::new(), Vec::new());
    let sources: Vec<String> = mix.sources.iter().map(|s| s.from.clone()).collect();
    let heard = apps::heard_by(&sources, &apps::processes()?);
    let mut lanes = Vec::new();
    for (source, processes) in mix.sources.iter().zip(heard) {
        match Tap::new(&source.from, processes) {
            Ok(tap) => taps.push(tap),
            Err(e) if source.from == MAIN => return Err(e), // what most sound goes to
            Err(e) => {
                log::warn!("channel {}: it doesn't open, leaving it out: {e}", source.channel);
                left_out.push(source.from.clone());
                continue;
            }
        }
        lanes.push(source.channel.as_str());
    }
    if taps.is_empty() {
        return Err("there is no channel to listen to".into());
    }
    let waits = !dsp.probing();
    let aggregate = Aggregate::new("output", &mix.to, &[&mix.to], &taps.iter().map(|t| t.uid.clone()).collect::<Vec<_>>(), waits)?;
    let rate = unsafe { rate_of(aggregate.0) }.ok_or("output: it doesn't say how fast it runs")?;

    let calls = Arc::new(AtomicU64::new(0));
    let lanes = lanes.into_iter().map(|channel| {
        let channel = dsp.channel(channel);
        Lane { strip: Strip::new(channel.clone(), rate, out_ch), scratch: Vec::with_capacity(8192 * out_ch), heard: channel.volume(), channel, silent: usize::MAX }
    });
    let mut player = Player { lanes: lanes.collect(), master: Master::new(dsp, rate, out_ch), mix: Vec::with_capacity(8192 * out_ch), dsp: dsp.clone(), rate, out_ch };
    let counted = calls.clone();
    let io = Io::new(
        aggregate.0,
        Box::new(move |input, output| {
            counted.fetch_add(1, Relaxed);
            unsafe { player.play(input, output) }
        }),
    )?;
    let look = |wake: &Sender<Wake>| {
        let wake = Mutex::new(wake.clone());
        move || drop(wake.lock().unwrap().send(Wake::Look))
    };
    let listeners = [
        Listener::new(&[(SYSTEM, kAudioHardwarePropertyProcessObjectList)], look(wake))?,
        Listener::new(&[(output, kAudioDevicePropertyDeviceIsAlive), (output, kAudioDevicePropertyNominalSampleRate)], look(wake))?,
    ];
    io.start()?;
    log::info!("{} channel(s) -> {out_ch} ch at {rate} Hz", taps.len());
    Ok(Running { _io: io, aggregate, taps, _listeners: listeners, output, rate, calls, waits, left_out })
}

/// Everything that belongs to the audio thread.
struct Player {
    lanes: Vec<Lane>,
    master: Master,
    mix: Vec<f32>,
    dsp: Arc<Dsp>,
    rate: u32,
    out_ch: usize,
}

impl Player {
    unsafe fn play(&mut self, input: &[AudioBuffer], output: &[AudioBuffer]) {
        let Some(first) = output.first().filter(|b| b.mNumberChannels > 0) else { return };
        let frames = first.mDataByteSize as usize / size_of::<f32>() / first.mNumberChannels as usize;
        self.mix.clear();
        self.mix.resize(frames * self.out_ch, 0.0);
        // The taps come last: an output that has a microphone too brings that first.
        let taps = &input[input.len().saturating_sub(self.lanes.len())..];
        for (lane, tap) in self.lanes.iter_mut().zip(taps) {
            lane.add(unsafe { samples(tap) }, tap.mNumberChannels as usize, &mut self.mix, self.out_ch, self.rate, &self.dsp);
        }
        self.master.process(&mut self.mix, &self.dsp);
        let mut at = 0;
        for buffer in output {
            let channels = buffer.mNumberChannels as usize;
            for (to, from) in unsafe { samples(buffer) }.chunks_exact_mut(channels.max(1)).zip(self.mix.chunks_exact(self.out_ch)) {
                to.iter_mut().zip(&from[at.min(self.out_ch)..]).for_each(|(to, from)| *to = *from);
            }
            at += channels;
        }
    }
}

impl Lane {
    /// Adds this channel's share to `mix`.
    fn add(&mut self, tapped: &[f32], in_ch: usize, mix: &mut [f32], out_ch: usize, rate: u32, dsp: &Dsp) {
        if in_ch == 0 {
            return;
        }
        let limit = rate as usize * SILENT_AFTER_MS / 1000;
        let waking = self.silent > limit;
        self.silent = if tapped.iter().all(|&x| x == 0.0) { self.silent.saturating_add(tapped.len() / in_ch) } else { 0 };
        let gain = self.channel.volume();
        if self.silent > limit {
            self.heard = gain;
            return;
        }
        self.scratch.clear();
        for frame in tapped.chunks_exact(in_ch) {
            self.scratch.extend(fit(frame, out_ch));
        }
        self.strip.process(&mut self.scratch, dsp, waking);
        if gain != 1.0 || self.heard != 1.0 {
            ramp(&mut self.scratch, out_ch, self.heard, gain);
            self.heard = gain;
        }
        self.channel.meter.feed(&self.scratch);
        mix.iter_mut().zip(&self.scratch).for_each(|(m, s)| *m += s);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn buffer(channels: u32, data: &mut [f32]) -> AudioBuffer {
        AudioBuffer { mNumberChannels: channels, mDataByteSize: size_of_val(data) as u32, mData: data.as_mut_ptr().cast() }
    }

    #[test]
    fn channels_are_mixed_with_their_volumes_and_the_outputs_own_microphone_is_not() {
        let dsp = Arc::new(Dsp::default());
        dsp.channel("chat").set_volume(0.5);
        let lane = |id: &str| {
            let channel = dsp.channel(id);
            Lane { strip: Strip::new(channel.clone(), 48000, 2), scratch: Vec::new(), heard: channel.volume(), channel, silent: usize::MAX }
        };
        let mut player = Player { lanes: vec![lane("main"), lane("chat")], master: Master::new(&dsp, 48000, 2), mix: Vec::new(), dsp: dsp.clone(), rate: 48000, out_ch: 2 };
        // A headset's own microphone (mono), then the two taps. The output takes left and right as two streams.
        let (mut mic, mut main, mut chat) = ([0.9; 4], [0.1, 0.2].repeat(4), [0.4, 0.2].repeat(4));
        let (mut left, mut right) = ([0.0; 4], [0.0; 4]);
        unsafe { player.play(&[buffer(1, &mut mic), buffer(2, &mut main), buffer(2, &mut chat)], &[buffer(1, &mut left), buffer(1, &mut right)]) };
        assert!(left.iter().zip(&right).all(|(l, r)| (l - 0.3).abs() < 1e-6 && (r - 0.3).abs() < 1e-6), "{left:?} {right:?}");
        let levels = dsp.levels();
        assert!((levels["main"] - 0.2).abs() < 1e-6 && (levels["chat"] - 0.2).abs() < 1e-6, "{levels:?}");
    }

    #[test]
    fn it_rests_when_nobody_plays_and_not_during_the_ear_test() {
        let (t, mut quiet) = (Instant::now(), None);
        let mut at = |playing, probing, waits, went, seconds| rest(playing, probing, waits, went, &mut quiet, t + Duration::from_secs(seconds));
        assert_eq!(at(false, false, true, false, 0), Next::Go { calls: false }, "waiting for the first sound");
        assert_eq!(at(false, false, true, false, 3600), Next::Go { calls: false }, "and that is no fault");
        assert_eq!(at(true, false, true, true, 3601), Next::Go { calls: true });
        assert_eq!(at(false, false, true, true, 3602), Next::Go { calls: false }, "a pause");
        assert_eq!(at(false, false, true, true, 3612), Next::End, "back to waiting");
        assert_eq!(at(false, true, true, false, 3613), Next::End, "the ear test can't wait for an app");
        assert_eq!(at(false, true, false, true, 3700), Next::Go { calls: true });
        assert_eq!(at(false, false, false, true, 3701), Next::Go { calls: true });
        assert_eq!(at(false, false, false, true, 3711), Next::End);
    }

    #[test]
    fn a_silent_channel_is_left_alone_and_wakes_with_its_first_sample() {
        let dsp = Dsp::default();
        let channel = dsp.channel("main");
        let mut lane = Lane { strip: Strip::new(channel.clone(), 48000, 2), scratch: Vec::new(), heard: 1.0, channel, silent: 0 };
        let mut mix = vec![0.0; 960];
        for _ in 0..6 {
            lane.add(&[0.0; 960], 2, &mut mix, 2, 48000, &dsp);
        }
        assert!(lane.silent > 2400);
        lane.add(&[0.25; 960], 2, &mut mix, 2, 48000, &dsp);
        assert_eq!((mix[0], lane.silent), (0.25, 0));
    }
}
