//! The microphone side: capture the real mic, clean it up, play it into a virtual cable's input
//! so that every app can pick the cable's output as its microphone. What is here is the same on every system; the
//! streams are in `platform/`. Noise suppression is RNNoise (`nnnoiseless`), 10 ms frames.

pub use crate::platform::mic::{mics, opens, start};

use crate::engine::{PeakMeter, PresetCell};
use crate::eq::{self, Eq};
use crate::spectrum::Tap;
use crate::level::Leveller;
use crate::strip::ramp;
use crate::voice::{MicCleaner, FRAME};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

/// A mic or a cable that was going and gave no sign for this many seconds, without an error, has stopped.
const STOPPED_AFTER: u32 = 3;
/// One that never got going has longer: a Bluetooth headset takes a while to open its microphone.
pub(crate) const NEVER_STARTED_AFTER: u32 = 10;
/// A session whose mic delivered this many seconds of sound, silence included, holds.
pub(crate) const HOLDS_AFTER: u32 = 5;

/// What the UI changes while the mic runs.
pub struct Settings {
    /// How much of RNNoise's cleaned-up voice is used, 0 (the raw mic) to 1 (all of it), as f32 bits.
    strength: AtomicU32,
    /// The mic's volume as a linear gain, as f32 bits: the level control Windows' slider on the
    /// virtual mic used to be, before `hold_at_unity` took that slider over.
    gain: AtomicU32,
    /// How far quiet and loud speech are brought together, 0 to 1, as f32 bits.
    even_out: AtomicU32,
    pub eq: PresetCell,
    pub meter: PeakMeter,
    /// The analyser (an agent's `listen_mic`) only costs anything while someone is looking.
    analysing: AtomicBool,
    tap: Mutex<Tap>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { strength: AtomicU32::new(1f32.to_bits()), gain: AtomicU32::new(1f32.to_bits()), even_out: AtomicU32::new(0), eq: PresetCell::default(), meter: PeakMeter::default(), analysing: AtomicBool::new(false), tap: Mutex::new(Tap::default()) }
    }
}

impl Settings {
    pub fn set_strength(&self, strength: f32) {
        self.strength.store(strength.clamp(0.0, 1.0).to_bits(), Relaxed);
    }

    fn strength(&self) -> f32 {
        f32::from_bits(self.strength.load(Relaxed))
    }

    pub fn set_even_out(&self, amount: f32) {
        self.even_out.store(amount.clamp(0.0, 1.0).to_bits(), Relaxed);
    }

    fn even_out(&self) -> f32 {
        f32::from_bits(self.even_out.load(Relaxed))
    }

    /// -12 to +12 dB.
    pub fn set_volume_db(&self, db: f32) {
        self.gain.store(10f32.powf(db.clamp(-12.0, 12.0) / 20.0).to_bits(), Relaxed);
    }

    fn gain(&self) -> f32 {
        f32::from_bits(self.gain.load(Relaxed))
    }

    pub fn set_analysing(&self, on: bool) {
        self.analysing.store(on, Relaxed);
    }

    /// dBFS per log-spaced band of the voice as it leaves (noise removed, EQ applied), or `None` while the analyser is off.
    pub fn spectrum(&self, bands: usize) -> Option<Vec<f32>> {
        if !self.analysing.load(Relaxed) {
            return None;
        }
        let tap = self.tap.lock().unwrap().clone(); // the mic thread skips what arrives while this is locked
        Some(tap.spectrum(bands))
    }

    /// The same voice as power in third octaves (`Tap::thirds`), for setting it up.
    pub fn thirds(&self) -> Option<Vec<f32>> {
        if !self.analysing.load(Relaxed) {
            return None;
        }
        let tap = self.tap.lock().unwrap().clone();
        Some(tap.thirds())
    }

    /// For the mic thread. Never blocks: a frame that arrives while the UI reads is skipped.
    fn tap(&self, mono: &[f32], rate: u32) {
        if self.analysing.load(Relaxed) {
            if let Ok(mut tap) = self.tap.try_lock() {
                tap.push(mono, 1, rate as f32);
            }
        }
    }
}

/// The mic stream ends when this is dropped. The default one has no stream: it is for tests.
#[derive(Default)]
pub struct Session {
    /// Set by the stream once its mic has delivered for `HOLDS_AFTER`: opening alone proves little.
    pub held: Arc<AtomicBool>,
    pub(crate) stop: Arc<AtomicBool>,
    pub(crate) thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Whether to end a session because a part of it gave no sign for `seconds`, although it reports no error.
/// `went`: it did before. Opening it again goes on for as long as it fails, and the app says so.
pub(crate) fn stopped(seconds: u32, went: bool) -> bool {
    seconds >= if went { STOPPED_AFTER } else { NEVER_STARTED_AFTER }
}

/// Which input of an audio interface the voice is on: the first, unless nothing has come from it for a second while
/// something does from another. People plug their microphone into input 2 as well.
#[derive(Default)]
pub(crate) struct Input {
    at: usize,
    quiet: usize,
}

impl Input {
    pub(crate) fn pick(&mut self, samples: &[f32], channels: usize, rate: usize) -> usize {
        let peak = |ch: usize| samples.iter().skip(ch).step_by(channels).fold(0f32, |m, x| m.max(x.abs()));
        if peak(0) > 0.001 {
            *self = Input::default();
        } else {
            self.quiet += samples.len() / channels;
            if self.quiet > rate {
                if let Some(other) = (1..channels).find(|&ch| peak(ch) > 0.003) {
                    self.at = other;
                }
            }
        }
        self.at
    }
}

/// What happens to the voice between the microphone and the cable, one RNNoise frame of mono at a time.
pub(crate) struct Voice {
    rate: u32,
    cleaner: MicCleaner,
    leveller: Leveller,
    eq: Eq,
    /// The volume last applied, to ramp from.
    heard: f32,
    clean: [f32; FRAME],
}

impl Voice {
    pub(crate) fn new(settings: &Settings, rate: u32) -> Voice {
        Voice { rate, cleaner: MicCleaner::default(), leveller: Leveller::new(rate as f32, 1), eq: Eq::new(&settings.eq.get(), rate as f64, 1), heard: settings.gain(), clean: [0.0; FRAME] }
    }

    /// The noise off, evened out, the mic's volume and EQ. `frame` is `FRAME` samples.
    pub(crate) fn process(&mut self, frame: &[f32], settings: &Settings) -> &[f32] {
        if let Some(preset) = settings.eq.take_changed() {
            self.eq.retune(&preset);
        }
        self.cleaner.process(frame, &mut self.clean, settings.strength());
        self.leveller.process(&mut self.clean, settings.even_out());
        let gain = settings.gain();
        if gain != 1.0 || self.heard != 1.0 {
            ramp(&mut self.clean, 1, self.heard, gain);
            self.heard = gain;
        }
        self.eq.process(&mut self.clean);
        eq::limit(&mut self.clean);
        settings.meter.feed(&self.clean);
        settings.tap(&self.clean, self.rate);
        &self.clean
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_voice_going_out_is_there_in_thirds_while_somebody_looks() {
        let settings = Settings::default();
        settings.set_strength(0.0);
        let mut voice = Voice::new(&settings, 48000);
        assert_eq!(settings.thirds(), None);
        settings.set_analysing(true);
        let tone: Vec<f32> = (0..48000).map(|n| 0.1 * (std::f32::consts::TAU * 1000.0 * n as f32 / 48000.0).sin()).collect();
        tone.chunks_exact(FRAME).for_each(|frame| drop(voice.process(frame, &settings).len()));
        assert!((settings.thirds().unwrap()[12] + 23.0).abs() < 0.5, "{:?}", settings.thirds());
    }

    #[test]
    fn a_mic_on_the_second_input_is_found_and_the_first_one_wins() {
        let mut input = Input::default();
        let second: Vec<f32> = [0.0, 0.1].repeat(480);
        for _ in 0..100 {
            assert_eq!(input.pick(&second, 2, 48000), 0, "a pause on the first is not enough");
        }
        assert_eq!(input.pick(&second, 2, 48000), 1);
        assert_eq!(input.pick(&[0.0; 960], 2, 48000), 1, "and it stays there between words");
        assert_eq!(input.pick(&[0.1; 960], 2, 48000), 0);
        assert_eq!(input.pick(&[0.0; 480], 1, 48000), 0);
    }
}
