//! The mic path on Core Audio: the microphone, the cable and, to hear yourself, an output, as one private device whose
//! clock is the cable. macOS resamples the others to it, so there is one callback and nothing to steer.

use super::{Aggregate, Io, Next, Wake, check, device, devices, follow, permission, rate_of, samples, streams};
use crate::engine::DeviceInfo;
use crate::mic::{HOLDS_AFTER, Input, NEVER_STARTED_AFTER, Session, Settings, Voice, stopped};
use crate::voice::{FRAME, RATE};
use objc2_core_audio::*;
use std::collections::VecDeque;
use std::ptr::{NonNull, null};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::channel;
use std::time::Duration;

/// What an error starts with when the privacy setting is why. The app has words for it.
pub const BLOCKED: &str = "mic: not allowed";

pub fn mics() -> Result<Vec<DeviceInfo>, String> {
    devices(kAudioObjectPropertyScopeInput)
}

/// Has macOS ask the user if nobody has. Doesn't wait for the answer: the path is tried again every two seconds.
fn may_listen() -> Result<(), String> {
    static ASKED: AtomicBool = AtomicBool::new(false);
    match permission::allowed(permission::MICROPHONE) {
        permission::Allowed::Yes => Ok(()),
        permission::Allowed::Unasked => {
            if !ASKED.swap(true, Relaxed) {
                permission::ask(permission::MICROPHONE, |_| {});
            }
            Err(format!("{BLOCKED} yet, macOS is asking"))
        }
        permission::Allowed::No => Err(format!("{BLOCKED} in macOS' privacy settings")),
    }
}

/// `from` a microphone, `into` the cable's input, `monitor` an output to also play the voice on, so the user hears what
/// the settings do. `on_lost` is called with the reason if the stream dies.
pub fn start(from: &str, into: &str, monitor: Option<&str>, settings: Arc<Settings>, on_lost: Box<dyn Fn(String) + Send + Sync>) -> Result<Session, String> {
    may_listen()?;
    let (from, into, monitor) = (from.to_string(), into.to_string(), monitor.map(str::to_string));
    let (stop, held) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    let (stopping, holds) = (stop.clone(), held.clone());
    let (ready_tx, ready_rx) = channel();
    let thread = std::thread::Builder::new()
        .name("mic".into())
        .spawn(move || {
            let running = match open(&from, &into, monitor.as_deref(), settings) {
                Ok(running) => running,
                Err(e) => return drop(ready_tx.send(Err(e))),
            };
            let _ = ready_tx.send(Ok(()));
            // `Session` says stop with a flag, on every system.
            let (wake, wakes) = channel();
            std::thread::spawn(move || {
                while !stopping.load(Relaxed) && wake.send(Wake::Look).is_ok() {
                    std::thread::sleep(Duration::from_millis(100));
                }
                let _ = wake.send(Wake::Stop);
            });
            let hold = || {
                held_after(&running.frames, &holds);
                Next::Go { calls: true }
            };
            if let Err(e) = follow(&wakes, &running.frames, &running.aggregate, RATE, &[("mic", running.mic), ("cable", running.cable)], stopped, hold) {
                let e = if e.starts_with("cable: ") || e.starts_with("mic: ") { e } else { format!("mic: {e}") };
                log::error!("mic session died: {e}");
                drop(running);
                on_lost(e);
            }
        })
        .map_err(|e| e.to_string())?;
    ready_rx.recv().map_err(|_| "the mic thread ended before it started".to_string())??;
    Ok(Session { held, stop, thread: Some(thread) })
}

fn held_after(frames: &AtomicU64, holds: &AtomicBool) {
    if frames.load(Relaxed) >= HOLDS_AFTER as u64 * RATE as u64 {
        holds.store(true, Relaxed);
    }
}

/// The callback first: it has to go before the device it is on.
struct Running {
    _io: Io,
    aggregate: Aggregate,
    mic: AudioObjectID,
    cable: AudioObjectID,
    /// Heard from the microphone so far.
    frames: Arc<AtomicU64>,
}

fn open(from: &str, into: &str, monitor: Option<&str>, settings: Arc<Settings>) -> Result<Running, String> {
    let mic = device(from).ok_or("mic: the device is gone")?;
    let cable = device(into).ok_or("cable: the device is gone")?;
    // Headphones that aren't there are not an error: the voice still reaches the cable.
    let monitor = monitor.filter(|id| *id != into && device(id).is_some());
    let mut parts = vec![from, into];
    parts.extend(monitor.filter(|id| *id != from));
    let aggregate = Aggregate::new("mic", into, &parts, &[], false).map_err(|e| format!("mic: {e}"))?;
    // RNNoise wants 48 kHz.
    if unsafe { rate_of(aggregate.0) } != Some(RATE) {
        let rate = RATE as f64;
        let status = unsafe { AudioObjectSetPropertyData(aggregate.0, NonNull::from(&super::address(kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal)), 0, null(), size_of::<f64>() as u32, NonNull::from(&rate).cast()) };
        check(status, "mic: switching to 48 kHz")?;
        // It takes the device a moment.
        let there = (0..50).any(|_| unsafe { rate_of(aggregate.0) } == Some(RATE) || { std::thread::sleep(Duration::from_millis(20)); false });
        if !there {
            return Err("mic: it doesn't run at 48 kHz".into());
        }
    }

    // The device's output streams are its parts', one after the other.
    let mut at = 0;
    let mut wanted = Vec::new();
    for part in &parts {
        let own = device(part).map_or(0, |d| unsafe { streams(d, kAudioObjectPropertyScopeOutput) }.len());
        if *part == into || Some(*part) == monitor {
            wanted.extend(at..at + own);
        }
        at += own;
    }
    let frames = Arc::new(AtomicU64::new(0));
    let heard = frames.clone();
    let mut talk = Talk::new(settings);
    let io = Io::new(
        aggregate.0,
        Box::new(move |input, output| unsafe {
            // shortcut: only the microphone's first stream, look at the others when an interface has one input per stream
            if let Some(mic) = input.first().filter(|b| b.mNumberChannels > 0) {
                heard.fetch_add(talk.hear(samples(mic), mic.mNumberChannels as usize) as u64, Relaxed);
            }
            let frames = output.first().map_or(0, |b| samples(b).len() / b.mNumberChannels.max(1) as usize);
            let voice = talk.say(frames);
            for buffer in wanted.iter().filter_map(|&i| output.get(i)) {
                samples(buffer).chunks_exact_mut(buffer.mNumberChannels.max(1) as usize).zip(voice).for_each(|(to, &x)| to.fill(x));
            }
        }),
    )?;
    io.start().map_err(|e| format!("mic: {e}"))?;
    log::info!("mic: running, {} part(s) at {RATE} Hz", parts.len());
    Ok(Running { _io: io, aggregate, mic, cable, frames })
}

/// The voice on its way through: in as the device brings it, worked on in RNNoise's frames, out as the device asks.
struct Talk {
    settings: Arc<Settings>,
    input: Input,
    voice: Voice,
    pending: Vec<f32>,
    clean: VecDeque<f32>,
    out: Vec<f32>,
}

impl Talk {
    fn new(settings: Arc<Settings>) -> Talk {
        // One frame of silence ahead: a device's period is no multiple of RNNoise's, and without it every few periods would have a hole.
        let clean = VecDeque::from(vec![0.0; FRAME]);
        Talk { input: Input::default(), voice: Voice::new(&settings, RATE), settings, pending: Vec::with_capacity(16384), clean, out: Vec::with_capacity(16384) }
    }

    fn hear(&mut self, heard: &[f32], channels: usize) -> usize {
        let ch = self.input.pick(heard, channels, RATE as usize);
        self.pending.extend(heard.chunks_exact(channels).map(|f| crate::strip::sound(f[ch])));
        let whole = self.pending.len() / FRAME * FRAME;
        for frame in self.pending[..whole].chunks_exact(FRAME) {
            self.clean.extend(self.voice.process(frame, &self.settings));
        }
        self.pending.drain(..whole);
        heard.len() / channels
    }

    fn say(&mut self, frames: usize) -> &[f32] {
        self.out.clear();
        let there = frames.min(self.clean.len());
        self.out.extend(self.clean.drain(..there));
        self.out.resize(frames, 0.0);
        &self.out
    }
}

/// Whether this microphone would work now: it opens, and delivers for as long as a session needs to hold. Takes those seconds.
pub fn opens(id: &str) -> bool {
    let Some(mic) = device(id).filter(|_| may_listen().is_ok()) else { return false };
    let calls = Arc::new(AtomicU64::new(0));
    let counted = calls.clone();
    let Ok(io) = Io::new(mic, Box::new(move |_, _| _ = counted.fetch_add(1, Relaxed))) else { return false };
    if io.start().is_err() {
        return false;
    }
    let mut seconds = 0;
    for waited in 1.. {
        let before = calls.load(Relaxed);
        std::thread::sleep(Duration::from_secs(1));
        if calls.load(Relaxed) > before {
            seconds += 1;
        } else if before > 0 || waited >= NEVER_STARTED_AFTER {
            return false;
        }
        if seconds >= HOLDS_AFTER {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whatever the device's period, the voice comes out whole: one frame late and without a hole.
    #[test]
    fn the_voice_has_no_holes_at_any_period() {
        for period in [64, 471, 480, 512, 1024, 4096] {
            let settings = Arc::new(Settings::default());
            settings.set_strength(0.0);
            let mut talk = Talk::new(settings);
            let mut out = Vec::new();
            for _ in 0..40 {
                assert_eq!(talk.hear(&vec![0.25; period * 2], 2), period);
                out.extend_from_slice(talk.say(period));
            }
            let start = out.iter().position(|&x| x != 0.0).unwrap();
            assert!(start <= FRAME && out[start + FRAME..].iter().all(|&x| x != 0.0), "a period of {period}: starts at {start}");
        }
    }
}
