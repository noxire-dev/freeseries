//! Test signal for the ear test: a reference band of noise, then the band under test, over and over,
//! in place of everything else that is playing. The person says whether the second sounded louder,
//! quieter or the same; the app moves `db` until it is the same.

use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

/// Hard ceiling on the test signal, RMS dBFS (eartest.ts CEILING_DB). Noise this loud peaks about 12 dB higher, under the limiter.
pub const MAX_DB: f32 = -15.0;
pub const MIN_DB: f32 = -70.0;
pub const REFERENCE_HZ: f32 = 1000.0;
/// Bandwidth of each burst: Q 2 is about two thirds of an octave.
const Q: f32 = 2.0;
const BURST_S: f32 = 0.5;
const GAP_S: f32 = 0.25;
const PAUSE_S: f32 = 0.75;
const FADE_S: f32 = 0.02;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tone {
    /// The band under test.
    pub hz: f32,
    /// Its level, RMS dBFS.
    pub db: f32,
    /// The 1 kHz reference's level, RMS dBFS.
    pub reference_db: f32,
}

impl Tone {
    pub fn clamped(self) -> Tone {
        Tone { hz: self.hz.clamp(20.0, 20_000.0), db: self.db.clamp(MIN_DB, MAX_DB), reference_db: self.reference_db.clamp(MIN_DB, MAX_DB) }
    }
}

/// A band-pass biquad (RBJ, 0 dB at the centre) fed white noise, scaled to an RMS level.
struct Band {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
    gain: f32,
}

impl Band {
    fn new(hz: f32, db: f32, rate: f32) -> Band {
        let w0 = 2.0 * PI * hz.min(0.49 * rate) / rate; // at half the rate and above there is no such filter
        let alpha = w0.sin() / (2.0 * Q);
        let a0 = 1.0 + alpha;
        // Uniform noise in [-1, 1] has power 1/3 across 0..rate/2; this is the share of it this very filter lets through.
        // (The textbook bandwidth, (pi/2)(hz/Q), is the analog one: 2.3 dB off at 10 kHz.)
        let kept = alpha / a0 / 3.0;
        Band {
            b: [alpha / a0, 0.0, -alpha / a0],
            a: [-2.0 * w0.cos() / a0, (1.0 - alpha) / a0],
            z: [0.0; 2],
            gain: 10f32.powf(db / 20.0) / kept.sqrt(),
        }
    }

    fn next(&mut self, x: f32) -> f32 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y * self.gain
    }
}

pub struct Probe {
    pub tone: Tone,
    reference: Band,
    test: Band,
    rate: f32,
    at: usize,
    rng: u32,
}

impl Probe {
    pub fn new(tone: Tone, rate: f32) -> Probe {
        let tone = tone.clamped();
        Probe {
            tone,
            reference: Band::new(REFERENCE_HZ, tone.reference_db, rate),
            test: Band::new(tone.hz, tone.db, rate),
            rate,
            at: 0,
            rng: 0x9e37_79b9,
        }
    }

    pub fn rate(&self) -> f32 {
        self.rate
    }

    /// Overwrites `out` (interleaved) with the signal, the same on every channel.
    pub fn fill(&mut self, out: &mut [f32], channels: usize) {
        let s = |seconds: f32| (seconds * self.rate) as usize;
        let (burst, gap, cycle) = (s(BURST_S), s(GAP_S), s(2.0 * BURST_S + GAP_S + PAUSE_S));
        let fade = s(FADE_S).max(1);
        for frame in out.chunks_exact_mut(channels) {
            // xorshift: plenty for noise, and no allocation on the audio thread.
            self.rng ^= self.rng << 13;
            self.rng ^= self.rng >> 17;
            self.rng ^= self.rng << 5;
            let noise = self.rng as f32 / u32::MAX as f32 * 2.0 - 1.0;
            let at = self.at % cycle;
            // Both filters run all the time, so each burst starts settled.
            let (reference, test) = (self.reference.next(noise), self.test.next(noise));
            let (sample, into) = if at < burst {
                (reference, at)
            } else if at >= burst + gap && at < 2 * burst + gap {
                (test, at - burst - gap)
            } else {
                (0.0, 0)
            };
            // Raised-cosine edges: a hard start is a click, and a click has every frequency in it.
            let edge = into.min(burst - 1 - into);
            let envelope = if edge < fade { 0.5 - 0.5 * (PI * edge as f32 / fade as f32).cos() } else { 1.0 };
            frame.fill(sample * envelope);
            self.at = (self.at + 1) % cycle;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rms_db(x: &[f32]) -> f32 {
        10.0 * (x.iter().map(|s| s * s).sum::<f32>() / x.len() as f32).log10()
    }

    #[test]
    fn bursts_play_at_their_level_in_turn_and_never_above_the_ceiling() {
        let rate = 48_000.0;
        let mut probe = Probe::new(Tone { hz: 4000.0, db: -40.0, reference_db: -30.0 }, rate);
        let mut out = vec![0.0; 2 * (2.0 * rate) as usize]; // one cycle, stereo
        probe.fill(&mut out, 2);
        let mono: Vec<f32> = out.chunks_exact(2).map(|f| f[0]).collect();
        let at = |s: f32| (s * rate) as usize;
        // The middle of each burst, away from the fades.
        let reference = rms_db(&mono[at(0.05)..at(0.45)]);
        let test = rms_db(&mono[at(0.80)..at(1.20)]);
        assert!((reference + 30.0).abs() < 1.0, "reference at -30 dBFS, got {reference:.1}");
        assert!((test + 40.0).abs() < 1.0, "test at -40 dBFS, got {test:.1}");
        assert!(mono[at(0.6)].abs() < 1e-6 && mono[at(1.5)].abs() < 1e-6, "silent between bursts");
        assert!(mono[0].abs() < 1e-3, "fades in");
        assert!(out.chunks_exact(2).all(|f| f[0] == f[1]), "same on both ears");

        // Treble is as loud as bass for the same number.
        for hz in [250.0, 1000.0, 6300.0, 10_000.0] {
            let (mut band, mut rng) = (Band::new(hz, -30.0, rate), 1u32);
            let out: Vec<f32> = (0..480_000).map(|_| {
                rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                band.next(rng as f32 / u32::MAX as f32 * 2.0 - 1.0)
            }).collect();
            let level = rms_db(&out[4800..]);
            assert!((level + 30.0).abs() < 0.4, "{hz} Hz: {level:.2}");
        }

        let loud = Probe::new(Tone { hz: 1000.0, db: 0.0, reference_db: 6.0 }, rate);
        assert_eq!((loud.tone.db, loud.tone.reference_db), (MAX_DB, MAX_DB), "clamped to the ceiling");
    }

    #[test]
    fn a_band_the_device_cannot_play_is_still_a_number() {
        let mut out = [0.0; 32_000];
        Probe::new(Tone { hz: 10_000.0, db: -30.0, reference_db: -30.0 }, 16_000.0).fill(&mut out, 1);
        assert!(out.iter().all(|x| x.is_finite() && x.abs() < 1.0));
    }
}
