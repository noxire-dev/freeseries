//! Taking the noise off a voice with RNNoise: one frame at a time for the mic (`mic.rs`), and on a channel's
//! packets for the people in a call (`strip.rs`).

use nnnoiseless::DenoiseState;
use std::collections::VecDeque;

pub const FRAME: usize = DenoiseState::FRAME_SIZE; // 480 samples, 10 ms
/// RNNoise is trained at 48 kHz and works at no other rate.
pub const RATE: u32 = 48000;

/// One voice. RNNoise's output is one frame behind its input (see `rnnoise_delay`), so the raw voice that is
/// mixed back in is held for a frame too, or the two would comb-filter.
pub struct Cleaner {
    state: Box<DenoiseState<'static>>,
    scaled: [f32; FRAME],
    dry: [f32; FRAME],
}

impl Default for Cleaner {
    fn default() -> Self {
        Cleaner { state: DenoiseState::new(), scaled: [0.0; FRAME], dry: [0.0; FRAME] }
    }
}

impl Cleaner {
    /// Cleans `frame` into `out`; `strength` 0 is the raw voice, 1 all RNNoise can. Returns how sure it is that somebody talks.
    pub fn process(&mut self, frame: &[f32], out: &mut [f32], strength: f32) -> f32 {
        // A NaN is undefined behaviour in the library, and stays in its memory for ever. So does what a number far too
        // large turns into on the way; full scale is 1.
        let sound = |x: &f32| if x.is_finite() { x.clamp(-8.0, 8.0) } else { 0.0 };
        for (i, (s, x)) in self.scaled.iter_mut().zip(frame).enumerate() {
            // It counts in 16-bit units. The hair on top (-210 dBFS) keeps its filters from fading into numbers so small
            // that every step takes the CPU a hundred times as long: a muted mic cost 4 % of a core.
            *s = sound(x) * 32767.0 + if i % 2 == 0 { 1e-6 } else { -1e-6 };
        }
        let voice = self.state.process_frame(out, &self.scaled);
        for (c, raw) in out.iter_mut().zip(&self.dry) {
            *c = raw + strength * (*c / 32767.0 - raw);
        }
        self.dry.iter_mut().zip(frame).for_each(|(d, x)| *d = sound(x));
        voice
    }
}

/// Turns the voice down further in the pauses, where RNNoise leaves a floor of residue and lets
/// keyboard and mouse clicks through (its voice detector does not call them voice). Opens at once
/// on voice, stays open `HOLD` after it so the gaps between words are left alone, then eases down.
pub struct Gate {
    gain: f32,
    hold: usize,
}

impl Default for Gate {
    fn default() -> Self {
        Gate { gain: 1.0, hold: 0 }
    }
}

impl Gate {
    const OPEN_AT: f32 = 0.5; // RNNoise's voice probability
    const HOLD: usize = 25; // frames: 250 ms
    const DEPTH_DB: f32 = 15.0; // at full strength
    const RELEASE: f32 = 0.9995; // per sample: about 60 ms to close

    /// One frame of `N` sides that share the gain, given RNNoise's voice probability for it; `strength` scales the depth like it scales the denoising.
    pub fn process<const N: usize>(&mut self, mut sides: [&mut [f32]; N], voice: f32, strength: f32) {
        self.hold = if voice >= Self::OPEN_AT { Self::HOLD } else { self.hold.saturating_sub(1) };
        let floor = 10f32.powf(-Self::DEPTH_DB * strength / 20.0);
        for i in 0..sides[0].len() {
            self.gain = if self.hold > 0 { 1.0 } else { (self.gain * Self::RELEASE).max(floor) };
            sides.iter_mut().for_each(|s| s[i] *= self.gain);
        }
    }
}

/// The mic's voice, whole frames of it. Off, it passes as it is, with no delay and at no cost. Switched on or off it
/// fades over within a frame, because the cleaned voice is 10 ms behind the raw one and a jump between them is a click.
#[derive(Default)]
pub struct MicCleaner {
    /// Only while it is on, or on its way out.
    on: Option<(Cleaner, Gate)>,
    /// Frames since it was switched on.
    age: usize,
    /// How much of the clean voice is heard, 0 or 1 at the end of a frame.
    mix: f32,
    strength: f32,
}

impl MicCleaner {
    pub fn process(&mut self, frame: &[f32], out: &mut [f32], strength: f32) {
        if strength > 0.0 {
            self.strength = strength;
            if self.on.is_none() {
                (self.on, self.age) = (Some(Default::default()), 0);
            }
        } else if self.mix == 0.0 {
            self.on = None;
        }
        let Some((cleaner, gate)) = &mut self.on else {
            out.copy_from_slice(frame);
            return;
        };
        let voice = cleaner.process(frame, out, self.strength);
        gate.process([out], voice, self.strength);
        self.age += 1;
        let (from, to) = (self.mix, if strength > 0.0 && self.age * FRAME > SETTLE { 1.0 } else { 0.0 });
        if from < 1.0 || to < 1.0 {
            for (i, (clean, raw)) in out.iter_mut().zip(frame).enumerate() {
                let part = from + (to - from) * (i + 1) as f32 / FRAME as f32;
                *clean = raw + (*clean - raw) * part;
            }
        }
        self.mix = to;
    }
}

/// How long the raw sound plays on after switching on, while RNNoise finds its feet, before the clean one fades in.
const SETTLE: usize = 10 * FRAME;

/// The same on a channel's interleaved packets, whatever their size. Made when it is switched on and dropped when
/// it is off, so off costs nothing. The front two sides are cleaned each on their own, since a stream in a call is
/// in stereo, and share one gate; further sides are copies of the right one (see `Strip`).
///
/// Adds a frame of delay, and up to one more when packets aren't whole frames.
#[derive(Default)]
pub struct CallCleaner {
    sides: [Cleaner; 2],
    gate: Gate,
    waiting: [Vec<f32>; 2],
    done: VecDeque<[f32; 2]>,
    age: usize,
    /// How much of the clean sound is heard, 0 to 1.
    mix: f32,
    strength: f32,
}

impl CallCleaner {
    /// Cleans one packet in place. `strength` 0 fades back to the raw sound; false once it has, and this can go.
    /// `waking`: the first packet after a silence, so what is still in hand is old.
    pub fn process(&mut self, packet: &mut [f32], channels: usize, strength: f32, waking: bool) -> bool {
        if waking {
            self.done.clear();
            self.waiting.iter_mut().for_each(Vec::clear);
        }
        if strength > 0.0 {
            self.strength = strength;
        }
        for frame in packet.chunks_exact(channels) {
            self.waiting[0].push(frame[0]);
            self.waiting[1].push(frame[1.min(channels - 1)]);
            if self.waiting[0].len() == FRAME {
                self.clean_frame();
            }
        }
        // Short of a whole frame: silence goes in front, once per packet size, and is the extra delay from then on.
        let frames = packet.len() / channels;
        for _ in self.done.len()..frames {
            self.done.push_front([0.0; 2]);
        }
        for (frame, clean) in packet.chunks_exact_mut(channels).zip(self.done.drain(..frames)) {
            self.age += 1;
            let towards = if strength == 0.0 { -1.0 } else if self.age > SETTLE { 1.0 } else { 0.0 };
            self.mix = (self.mix + towards / FRAME as f32).clamp(0.0, 1.0);
            for (x, clean) in frame.iter_mut().zip(clean) {
                *x += (clean - *x) * self.mix;
            }
        }
        strength > 0.0 || self.mix > 0.0
    }

    fn clean_frame(&mut self) {
        let mut out = [[0f32; FRAME]; 2];
        let mut voice = 0f32;
        for ((side, raw), clean) in self.sides.iter_mut().zip(&mut self.waiting).zip(&mut out) {
            voice = voice.max(side.process(raw, clean, self.strength));
            raw.clear();
        }
        let [left, right] = &mut out;
        self.gate.process([left, right], voice, self.strength);
        self.done.extend(left.iter().zip(right.iter()).map(|(&l, &r)| [l, r]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    #[test]
    fn a_sample_far_too_loud_is_over_with_its_frame() {
        let (mut cleaner, mut out) = (Cleaner::default(), [0f32; FRAME]);
        let mut loud = [0f32; FRAME];
        loud[100] = 1e36;
        cleaner.process(&loud, &mut out, 1.0);
        for i in 0..50 {
            cleaner.process(&[0.0; FRAME], &mut out, 1.0);
            assert!(out.iter().all(|x| x.is_finite() && x.abs() < 8.0), "frame {i}");
        }
    }

    #[test]
    fn the_gate_leaves_voice_alone_and_closes_in_pauses() {
        let mut gate = Gate::default();
        let mut frame = [1f32; FRAME];
        gate.process([&mut frame], 0.9, 1.0);
        assert!(frame.iter().all(|&x| x == 1.0), "voice passes untouched");
        for _ in 1..Gate::HOLD {
            frame = [1.0; FRAME];
            gate.process([&mut frame], 0.1, 1.0);
        }
        assert_eq!(frame[FRAME - 1], 1.0, "open through the hold: the gaps between words");
        for _ in 0..20 {
            frame = [1.0; FRAME];
            gate.process([&mut frame], 0.1, 1.0);
        }
        assert!((frame[FRAME - 1] - 10f32.powf(-15.0 / 20.0)).abs() < 1e-4, "down 15 dB in a pause");
        let mut off = Gate::default();
        for _ in 0..100 {
            frame = [1.0; FRAME];
            off.process([&mut frame], 0.0, 0.0);
        }
        assert_eq!(frame[0], 1.0, "strength 0 gates nothing");
    }

    /// RNNoise's output lags its input by a fixed number of samples. The strength mix adds the dry
    /// voice back in, delayed by exactly that, or it would comb-filter against the cleaned one.
    #[test]
    fn rnnoise_delay() {
        let mut denoiser = DenoiseState::new();
        let n = FRAME * 60;
        // A voiced sound: 210 Hz and its harmonics, on for 100 ms, off for 100 ms.
        let input: Vec<f32> = (0..n)
            .map(|i| {
                let on = (i / (FRAME * 10)) % 2 == 1;
                if !on { return 0.0; }
                (1..6).map(|h| (TAU * 210.0 * h as f32 * i as f32 / RATE as f32).sin() / h as f32).sum::<f32>() * 8000.0
            })
            .collect();
        let mut output = vec![0f32; n];
        for (i, frame) in input.chunks_exact(FRAME).enumerate() {
            denoiser.process_frame(&mut output[i * FRAME..(i + 1) * FRAME], frame);
        }
        // Best lag by cross-correlation over the second half, once the network has settled.
        let from = n / 2;
        let best = (0..2 * FRAME)
            .map(|lag| (lag, (from..n).map(|i| output[i] * input[i - lag]).sum::<f32>()))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap();
        // The band gains and the pitch filter pull the peak a couple of samples off the structural delay.
        println!("rnnoise delay: {} samples (correlation {:.3e})", best.0, best.1);
        assert!((best.0 as i64 - FRAME as i64).abs() <= 4, "lag {} is not near {FRAME}", best.0);
    }

    /// White noise, the same every run.
    fn hiss(n: usize) -> Vec<f32> {
        let mut seed = 1u32;
        (0..n).map(|_| { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); (seed as f32 / u32::MAX as f32 - 0.5) * 0.1 }).collect()
    }

    fn rms_db(s: &[f32]) -> f32 {
        10.0 * (s.iter().map(|x| x * x).sum::<f32>() / s.len() as f32).log10()
    }

    #[test]
    fn a_noisy_call_gets_quiet_at_any_packet_size() {
        // How much RNNoise takes off steady noise is its own affair (1 to 35 dB, by level and time); the gate does the rest.
        let mut whole_frames = None;
        for packet in [480, 441, 1056, 100] {
            let noise = hiss(RATE as usize * 2);
            let mut sound: Vec<f32> = noise.iter().flat_map(|&x| [x, x]).collect();
            let mut cleaner = CallCleaner::default();
            for p in sound.chunks_mut(packet * 2) {
                assert!(cleaner.process(p, 2, 1.0, false));
            }
            let (before, after) = (rms_db(&noise), rms_db(&sound[RATE as usize * 2..]));
            println!("packets of {packet}: {before:.1} -> {after:.1} dB");
            assert!(after < before - 14.0, "packets of {packet}: {before} -> {after}");
            assert!((after - *whole_frames.get_or_insert(after)).abs() < 1.0, "packets of {packet} are cleaned like whole frames");
            assert!(sound.chunks_exact(2).all(|f| f[0] == f[1]), "a mono call stays mono");
            assert!(cleaner.done.len() < FRAME, "the delay does not creep up: {}", cleaner.done.len());
        }
    }

    /// With almost no strength the clean path is the raw sound one frame later, so any gap or repeat would show as a jump.
    #[test]
    fn nothing_is_lost_or_repeated_and_switching_does_not_click() {
        let n = RATE as usize;
        let sine = |i: usize| 0.5 * (TAU * 200.0 * i as f32 / RATE as f32).sin(); // two whole periods a frame: the delay is in phase
        let mut sound: Vec<f32> = (0..n).flat_map(|i| [sine(i), -sine(i)]).collect();
        let mut cleaner = CallCleaner::default();
        let mut left_at = None;
        for (i, p) in sound.chunks_mut(960).enumerate() {
            if left_at.is_none() && !cleaner.process(p, 2, if i < 60 { 1e-6 } else { 0.0 }, false) {
                left_at = Some(i);
            }
        }
        assert!(left_at.is_some_and(|i| (60..63).contains(&i)), "gone right after it was switched off: {left_at:?}");
        for i in 0..n {
            assert!((sound[i * 2] - sine(i)).abs() < 1e-3 && (sound[i * 2 + 1] + sine(i)).abs() < 1e-3, "sample {i}: {} against {}", sound[i * 2], sine(i));
        }
    }

    /// In exact silence RNNoise's filters fade into numbers the CPU is a hundred times slower with: a muted mic cost 4 %
    /// of a core, more than anything else in the engine (2026-12-27).
    #[test]
    fn silence_costs_no_more_than_a_voice() {
        let (mut cleaner, mut out) = (Cleaner::default(), [0f32; FRAME]);
        // The fastest of many frames: what else the PC does can only make one slower.
        let mut fastest = |frame: &[f32], frames: usize| {
            (0..frames).map(|_| { let t = std::time::Instant::now(); cleaner.process(frame, &mut out, 1.0); t.elapsed() }).min().unwrap()
        };
        let voice: Vec<f32> = (0..FRAME).map(|i| 0.3 * (TAU * 200.0 * i as f32 / RATE as f32).sin()).collect();
        let talking = fastest(&voice, 100);
        fastest(&[0.0; FRAME], 200); // two seconds in
        let silent = fastest(&[0.0; FRAME], 50);
        println!("voice {talking:?}, silence {silent:?}");
        assert!(silent * 2 < talking * 3, "voice {talking:?}, silence {silent:?}");
    }

    #[test]
    fn a_broken_sample_does_not_silence_the_mic_for_good() {
        let (mut cleaner, mut out) = (Cleaner::default(), [0f32; FRAME]);
        let mut broken = hiss(FRAME);
        (broken[7], broken[9]) = (f32::NAN, f32::INFINITY);
        cleaner.process(&broken, &mut out, 0.8);
        for frame in hiss(FRAME * 5).chunks_exact(FRAME) {
            cleaner.process(frame, &mut out, 0.8);
            assert!(out.iter().all(|x| x.is_finite()));
        }
    }

    /// The raw voice is 10 ms ahead of the cleaned one, so going from one to the other was a jump of half of full scale.
    #[test]
    fn switching_the_mics_noise_removal_does_not_click_and_off_is_raw() {
        // 210 Hz: the 10 ms between the two are not a whole number of periods.
        let sound: Vec<f32> = (0..FRAME * 100).map(|i| 0.5 * (TAU * 210.0 * i as f32 / RATE as f32).sin()).collect();
        let (mut voice, mut played) = (MicCleaner::default(), Vec::new());
        for (i, frame) in sound.chunks_exact(FRAME).enumerate() {
            let mut out = [0f32; FRAME];
            voice.process(frame, &mut out, if (20..60).contains(&i) { 1e-6 } else { 0.0 }); // next to nothing: only the switching is heard
            played.extend(out);
        }
        let steepest = |s: &[f32]| s.windows(2).fold(0f32, |m, w| m.max((w[1] - w[0]).abs()));
        assert!(steepest(&played) < steepest(&sound) * 1.5, "{} against {}", steepest(&played), steepest(&sound));
        assert_eq!(played[..FRAME * 20], sound[..FRAME * 20]);
        assert_eq!(played[FRAME * 62..], sound[FRAME * 62..], "and it is off again, with no delay left");
        assert_ne!(played[FRAME * 40..FRAME * 41], sound[FRAME * 40..FRAME * 41], "it was on in between");
    }
}
