//! Parametric EQ: RBJ cookbook biquads, configured from AutoEq / Equalizer APO
//! `ParametricEQ.txt` syntax so the AutoEq preset database loads unmodified.

use std::f64::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Peak,
    LowShelf,
    HighShelf,
    /// Takes away what is below `fc`, 12 dB per octave. Has no gain.
    HighPass,
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Band {
    pub kind: Kind,
    pub fc: f64,
    pub gain_db: f64,
    pub q: f64,
}

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub preamp_db: f64,
    pub bands: Vec<Band>,
}

/// A preset read from text, and the codes ("LP", "NO") of filters in it that are on but that FreeSeries has no band for.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize)]
pub struct Import {
    pub preset: Preset,
    pub skipped: Vec<String>,
}

/// Parses lines like `Preamp: -6.2 dB` and
/// `Filter 1: ON PK Fc 105 Hz Gain -2.5 dB Q 0.70`. The number is optional, and a width may be
/// given in octaves (`BW Oct 0.5`). Comments, unknown lines and OFF filters are ignored.
pub fn import(text: &str) -> Import {
    let Import { mut preset, mut skipped } = Import::default();
    for line in text.lines() {
        let t: Vec<&str> = line.split_whitespace().collect();
        let after = |key: &str| {
            t.iter()
                .position(|w| w.eq_ignore_ascii_case(key))
                .and_then(|i| t.get(i + 1))
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite())
        };
        if t.first().is_some_and(|w| w.eq_ignore_ascii_case("Preamp:")) {
            preset.preamp_db = t.get(1).and_then(|v| v.parse().ok()).filter(|v: &f64| v.is_finite()).unwrap_or(0.0);
        } else if t.first().is_some_and(|w| w.trim_end_matches(':').eq_ignore_ascii_case("Filter")) && t.contains(&"ON") {
            let code = t.iter().skip_while(|w| **w != "ON").nth(1).copied().unwrap_or("None");
            if code == "None" {
                continue; // an empty slot in a Room EQ Wizard export
            }
            let kind = match t.iter().find(|w| ["PK", "LSC", "HSC", "LS", "HS", "HP", "HPQ"].contains(w)) {
                Some(&"PK") => Kind::Peak,
                Some(&"LSC") | Some(&"LS") => Kind::LowShelf,
                Some(&"HSC") | Some(&"HS") => Kind::HighShelf,
                Some(&"HP") | Some(&"HPQ") => Kind::HighPass,
                _ => {
                    skipped.push(code.to_string());
                    continue;
                }
            };
            if let (Some(fc), Some(gain_db)) = (after("Fc").filter(|fc| *fc > 0.0), if kind == Kind::HighPass { Some(0.0) } else { after("Gain") }) {
                let octaves = after("Oct").filter(|o| *o > 0.0).map(|o| 2f64.powf(o));
                let q = after("Q").filter(|q| *q > 0.0).or(octaves.map(|ratio| ratio.sqrt() / (ratio - 1.0))).unwrap_or(std::f64::consts::FRAC_1_SQRT_2);
                preset.bands.push(Band { kind, fc, gain_db, q });
            } else {
                skipped.push(code.to_string());
            }
        }
    }
    Import { preset, skipped }
}

/// Normalised biquad coefficients (a0 = 1).
#[derive(Clone, Copy)]
struct Coeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

fn coeffs(band: Band, sample_rate: f64) -> Coeffs {
    let a = 10f64.powf(band.gain_db / 40.0);
    // A filter at or above half the sample rate, or without a width, runs away to infinity.
    let w0 = 2.0 * PI * band.fc.clamp(1.0, 0.49 * sample_rate) / sample_rate;
    let (sin, cos) = w0.sin_cos();
    let alpha = sin / (2.0 * band.q.max(0.01));
    let (b0, b1, b2, a0, a1, a2) = match band.kind {
        Kind::Peak => (
            1.0 + alpha * a,
            -2.0 * cos,
            1.0 - alpha * a,
            1.0 + alpha / a,
            -2.0 * cos,
            1.0 - alpha / a,
        ),
        Kind::LowShelf => {
            let s = 2.0 * a.sqrt() * alpha;
            (
                a * ((a + 1.0) - (a - 1.0) * cos + s),
                2.0 * a * ((a - 1.0) - (a + 1.0) * cos),
                a * ((a + 1.0) - (a - 1.0) * cos - s),
                (a + 1.0) + (a - 1.0) * cos + s,
                -2.0 * ((a - 1.0) + (a + 1.0) * cos),
                (a + 1.0) + (a - 1.0) * cos - s,
            )
        }
        Kind::HighShelf => {
            let s = 2.0 * a.sqrt() * alpha;
            (
                a * ((a + 1.0) + (a - 1.0) * cos + s),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                a * ((a + 1.0) + (a - 1.0) * cos - s),
                (a + 1.0) - (a - 1.0) * cos + s,
                2.0 * ((a - 1.0) - (a + 1.0) * cos),
                (a + 1.0) - (a - 1.0) * cos - s,
            )
        }
        Kind::HighPass => ((1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0, 1.0 + alpha, -2.0 * cos, 1.0 - alpha),
    };
    Coeffs { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 }
}

/// Where the limiter starts to act: -1 dBFS. Everything quieter passes through untouched.
const LIMIT_KNEE: f32 = 0.891;

/// Keeps boosted audio inside full scale. Below the knee it is the identity, so a preset with
/// enough preamp headroom is never touched; above it the peak is bent smoothly towards 1.0
/// instead of being chopped off flat, which is what the sound card would otherwise do.
/// A waveshaper rather than a look-ahead limiter: it adds no latency.
pub fn limit(samples: &mut [f32]) {
    let room = 1.0 - LIMIT_KNEE;
    for s in samples.iter_mut() {
        let level = s.abs();
        if level > LIMIT_KNEE {
            *s = s.signum() * (LIMIT_KNEE + room * ((level - LIMIT_KNEE) / room).tanh());
        }
    }
}

/// Where `Limiter` holds the peaks: -1 dBFS.
pub const CEILING: f32 = 0.891;

/// A peak limiter for the finished mix, so a preset's bass boost can play at full level instead
/// of the whole sound being turned down by the preamp to make room for it ("Loud"). The gain drops
/// at once to whatever keeps a frame under the ceiling, stays there for as long as the peaks keep coming,
/// and then recovers over about 200 ms, so a loud moment is turned down as a whole instead of having its peaks bent like `limit` does. No look-ahead:
/// it adds no latency.
pub struct Limiter {
    gain: f32,
    recover: f32,
    /// Frames to stay turned down after a peak. Recovering between two peaks of one wave bent the wave: -37 dB of
    /// distortion on a tone 6 dB over (measured 2026-12-30). 25 ms is half a wave at 20 Hz.
    hold: u32,
    holding: u32,
}

impl Limiter {
    pub fn new(sample_rate: f64) -> Self {
        Limiter { gain: 1.0, recover: 1.0 - (-1.0 / (0.2 * sample_rate)).exp() as f32, hold: (0.025 * sample_rate) as u32, holding: 0 }
    }

    /// `ceiling`: the highest peak that gets through, linear.
    pub fn process(&mut self, interleaved: &mut [f32], channels: usize, ceiling: f32) {
        for frame in interleaved.chunks_exact_mut(channels) {
            let peak = frame.iter().fold(0f32, |m, x| m.max(x.abs()));
            if self.gain < 1.0 {
                if peak * self.gain > ceiling * 0.99 {
                    self.holding = self.hold; // the next one, as high as the last
                } else if self.holding > 0 {
                    self.holding -= 1;
                } else {
                    self.gain += (1.0 - self.gain) * self.recover;
                }
            }
            if peak * self.gain > ceiling {
                self.gain = ceiling / peak;
                self.holding = self.hold;
            }
            frame.iter_mut().for_each(|x| *x *= self.gain);
        }
    }
}

/// A curve at work: what a preset comes to at one sample rate, and what its filters remember.
#[derive(Clone)]
struct Curve {
    preamp: f64,
    bands: Vec<Band>,
    coeffs: Vec<Coeffs>,
    /// Transposed direct form II state, indexed `[band * channels + channel]`.
    state: Vec<[f64; 2]>,
}

impl Curve {
    fn step(&mut self, sample: f32, ch: usize, channels: usize) -> f64 {
        let mut x = sample as f64 * self.preamp;
        for (i, c) in self.coeffs.iter().enumerate() {
            let s = &mut self.state[i * channels + ch];
            let y = c.b0 * x + s[0];
            s[0] = c.b1 * x - c.a1 * y + s[1];
            s[1] = c.b2 * x - c.a2 * y;
            x = y;
        }
        x
    }

    /// Filters fed silence fade for ever, through numbers so small that every step costs the CPU 70 times as much;
    /// and one that has seen a NaN never forgets it. Both start over from nothing.
    fn settle(&mut self) {
        for v in self.state.iter_mut().flatten() {
            if !(v.is_finite() && v.abs() > 1e-30) {
                *v = 0.0;
            }
        }
    }
}

/// How long one curve takes to turn into another, in seconds.
const CROSSFADE_S: f64 = 0.01;

/// Stateful EQ over interleaved f32 frames. Any change (another preset, Loud, off and on) fades over, because a curve
/// swapped between two samples is a step in the sound, and a step is a click.
pub struct Eq {
    channels: usize,
    sample_rate: f64,
    preset: Preset,
    /// A negative preamp (headroom for the boosts) is left out; the limiter keeps the peaks in.
    loud: bool,
    /// Off: the sound passes bit for bit.
    on: bool,
    curve: Curve,
    /// The curve that was heard until the last change, for the fade away from it.
    leaving: Option<Curve>,
}

impl Eq {
    pub fn new(preset: &Preset, sample_rate: f64, channels: usize) -> Self {
        let mut eq = Eq { channels, sample_rate, preset: preset.clone(), loud: false, on: true, curve: Curve { preamp: 1.0, bands: Vec::new(), coeffs: Vec::new(), state: Vec::new() }, leaving: None };
        eq.rebuild();
        eq.leaving = None; // nothing has been heard yet
        eq
    }

    fn rebuild(&mut self) {
        let next = if self.on {
            let db = if self.loud { self.preset.preamp_db.max(0.0) } else { self.preset.preamp_db };
            let coeffs: Vec<Coeffs> = self.preset.bands.iter().map(|&b| coeffs(b, self.sample_rate)).collect();
            // A band moved a little goes on from where it was. One that is another filter now starts from nothing:
            // with a treble filter's memory a bass filter rings louder than the sound.
            let mut state = vec![[0.0; 2]; coeffs.len() * self.channels];
            let bands = self.preset.bands.clone();
            for (i, (new, old)) in bands.iter().zip(&self.curve.bands).enumerate() {
                if new.kind == old.kind && (new.fc / old.fc).max(old.fc / new.fc) < 1.5 {
                    let of_band = i * self.channels..(i + 1) * self.channels;
                    state[of_band.clone()].copy_from_slice(&self.curve.state[of_band]);
                }
            }
            Curve { preamp: 10f64.powf(db / 20.0), bands, coeffs, state }
        } else {
            Curve { preamp: 1.0, bands: Vec::new(), coeffs: Vec::new(), state: Vec::new() }
        };
        let old = std::mem::replace(&mut self.curve, next);
        self.leaving.get_or_insert(old); // two changes before the next packet: it is the first that was heard
    }

    /// Applies new settings while audio runs.
    pub fn retune(&mut self, preset: &Preset) {
        self.preset = preset.clone();
        self.rebuild();
    }

    /// For the audio callback: takes the two switches over if they moved.
    pub fn follow(&mut self, on: bool, loud: bool) {
        if (on, loud) != (self.on, self.loud) {
            (self.on, self.loud) = (on, loud);
            self.rebuild();
        }
    }

    pub fn process(&mut self, interleaved: &mut [f32]) {
        let channels = self.channels;
        if let Some(mut old) = self.leaving.take() {
            let fade = ((self.sample_rate * CROSSFADE_S) as usize).min(interleaved.len() / channels).max(1);
            for (i, frame) in interleaved.chunks_exact_mut(channels).enumerate() {
                let part = ((i + 1) as f64 / fade as f64).min(1.0);
                for (ch, sample) in frame.iter_mut().enumerate() {
                    let new = self.curve.step(*sample, ch, channels);
                    *sample = if part < 1.0 { old.step(*sample, ch, channels) * (1.0 - part) + new * part } else { new } as f32;
                }
            }
        } else if self.on {
            for ch in 0..channels {
                // Silence into settled filters is silence: an idle channel, or the sides of a 7.1 output nothing plays on.
                let settled = self.curve.state.iter().skip(ch).step_by(channels).all(|s| *s == [0.0; 2]);
                if settled && interleaved.iter().skip(ch).step_by(channels).all(|x| *x == 0.0) {
                    continue;
                }
                for sample in interleaved.iter_mut().skip(ch).step_by(channels) {
                    *sample = self.curve.step(*sample, ch, channels) as f32;
                }
            }
        }
        self.curve.settle();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_autoeq_format() {
        let Import { preset: p, skipped } = import(
            "Preamp: -6.2 dB\n\
             Filter 1: ON LSC Fc 105 Hz Gain 6.5 dB Q 0.70\n\
             Filter 2: ON PK Fc 2500 Hz Gain -2.5 dB Q 1.41\n\
             Filter 3: OFF PK Fc 100 Hz Gain 1 dB Q 1\n\
             Filter 4: ON HSC Fc 10000 Hz Gain -3 dB Q 0.70\n",
        );
        assert!(skipped.is_empty(), "an OFF filter is not a loss: {skipped:?}");
        assert_eq!(p.preamp_db, -6.2);
        assert_eq!(p.bands.len(), 3);
        assert_eq!(p.bands[1], Band { kind: Kind::Peak, fc: 2500.0, gain_db: -2.5, q: 1.41 });
        assert_eq!(p.bands[2].kind, Kind::HighShelf);
    }

    #[test]
    fn an_import_says_what_it_left_out() {
        let i = import(
            "Filter: ON LPQ Fc 9000 Hz Q 0.7\n\
             Filter: ON PK Fc 2500 Hz Gain -2.5 dB BW Oct 1\n\
             Filter 3: ON NO Fc 50 Hz\n\
             Filter 4: ON PK Fc 90 Hz\n\
             Filter 5: ON None\n",
        );
        assert_eq!(i.skipped, ["LPQ", "NO", "PK"], "a peak without a gain is one too, an empty slot isn't");
        assert_eq!(i.preset.bands.len(), 1, "a line without a number counts");
        assert!((i.preset.bands[0].q - 1.414).abs() < 0.001, "an octave wide: {}", i.preset.bands[0].q);
    }

    #[test]
    fn a_high_pass_needs_no_gain() {
        let i = import("Filter 1: ON HPQ Fc 30 Hz Q 0.9\nFilter 2: ON HP Fc 20 Hz\n");
        assert!(i.skipped.is_empty(), "{:?}", i.skipped);
        let band = |fc, q| Band { kind: Kind::HighPass, fc, gain_db: 0.0, q };
        assert_eq!(i.preset.bands, [band(30.0, 0.9), band(20.0, std::f64::consts::FRAC_1_SQRT_2)]);
    }

    /// Steady-state gain of a sine through the EQ, in dB.
    fn gain_at(preset: &Preset, freq: f64) -> f64 {
        let sr = 48000.0;
        let mut eq = Eq::new(preset, sr, 1);
        let mut buf: Vec<f32> = (0..48000).map(|n| (2.0 * PI * freq * n as f64 / sr).sin() as f32).collect();
        eq.process(&mut buf);
        let peak = buf[24000..].iter().fold(0f32, |m, s| m.max(s.abs()));
        20.0 * (peak as f64).log10()
    }

    #[test]
    fn limiter_is_transparent_until_the_knee_and_never_exceeds_full_scale() {
        let mut quiet = [0.0, 0.5, -0.89, 0.891];
        limit(&mut quiet);
        assert_eq!(quiet, [0.0, 0.5, -0.89, 0.891]);

        let mut loud: Vec<f32> = (0..400).map(|i| 0.9 + i as f32 * 0.01).collect(); // up to +14 dBFS
        let before = loud.clone();
        limit(&mut loud);
        assert!(loud.iter().all(|s| *s <= 1.0), "must stay inside full scale");
        assert!(loud.windows(2).all(|w| w[1] >= w[0]), "must stay monotonic, or it would fold the waveform");
        assert!(loud[0] < before[0] + 1e-6 && (loud[0] - before[0]).abs() < 0.001, "continuous at the knee");
        let mut negative = [-3.0];
        limit(&mut negative);
        assert!(negative[0] >= -1.0 && negative[0] < -0.99);
    }

    /// A sine 6 dB over full scale has to stay a sine: turned down, not bent. In dB under the tone, once it has settled.
    #[test]
    fn a_tone_over_full_scale_is_turned_down_and_not_bent() {
        let sr = 48000.0;
        for hz in [30.0, 50.0, 1130.0, 9000.0] {
            let w = 2.0 * PI * hz / sr;
            let mut buf: Vec<f32> = (0..96000).map(|n| (2.0 * (w * n as f64).sin()) as f32).collect();
            Limiter::new(sr).process(&mut buf, 1, CEILING);
            let tail = &buf[48000..];
            let (mut a, mut b) = (0.0, 0.0);
            for (n, &x) in tail.iter().enumerate() {
                let t = w * (n + 48000) as f64;
                (a, b) = (a + x as f64 * t.sin(), b + x as f64 * t.cos());
            }
            let (a, b) = (a * 2.0 / 48000.0, b * 2.0 / 48000.0);
            let rest: f64 = tail.iter().enumerate().map(|(n, &x)| {
                let t = w * (n + 48000) as f64;
                (x as f64 - a * t.sin() - b * t.cos()).powi(2)
            }).sum();
            let db = 10.0 * (rest / 48000.0 / ((a * a + b * b) / 2.0)).log10();
            println!("{hz} Hz: {db:.0} dB");
            assert!(db < -60.0, "{hz} Hz: {db:.1} dB");
        }
    }

    #[test]
    fn loud_drops_the_headroom_cut_and_the_limiter_holds_the_ceiling() {
        // The PSense-style case: +5.5 dB of bass, a preamp of -5.5 dB to make room for it.
        let preset = Preset { preamp_db: -5.5, bands: vec![Band { kind: Kind::Peak, fc: 62.0, gain_db: 5.5, q: 1.41 }] };
        let sr = 48000.0;
        let play = |loud: bool, freq: f64, level_db: f64| {
            let (mut eq, mut limiter) = (Eq::new(&preset, sr, 2), Limiter::new(sr));
            eq.follow(true, loud);
            let amp = 10f64.powf(level_db / 20.0);
            let mut buf: Vec<f32> = (0..96000).map(|n| (amp * (2.0 * PI * freq * (n / 2) as f64 / sr).sin()) as f32).collect(); // stereo, both sides alike
            eq.process(&mut buf);
            limiter.process(&mut buf, 2, CEILING);
            20.0 * (buf[48000..].iter().fold(0f32, |m, s| m.max(s.abs())) as f64).log10()
        };
        // A voice or a guitar at 1 kHz, -10 dBFS: today 5.5 dB down, loud as it came in.
        assert!(play(true, 1000.0, -10.0) - play(false, 1000.0, -10.0) > 5.0);
        // The boosted bass of a track mastered to full scale: held at the ceiling, never over it.
        let peak = play(true, 62.0, -0.1);
        assert!(peak <= 20.0 * (CEILING as f64).log10() + 0.01 && peak > -2.0, "{peak}");
    }

    #[test]
    fn filters_hit_their_target_gain() {
        let band = |kind, fc, gain_db| Preset { preamp_db: 0.0, bands: vec![Band { kind, fc, gain_db, q: 1.0 }] };
        assert!((gain_at(&band(Kind::Peak, 1000.0, 6.0), 1000.0) - 6.0).abs() < 0.05);
        assert!(gain_at(&band(Kind::Peak, 1000.0, 6.0), 60.0).abs() < 0.1);
        assert!((gain_at(&band(Kind::LowShelf, 200.0, -4.0), 20.0) + 4.0).abs() < 0.1);
        assert!((gain_at(&band(Kind::HighShelf, 4000.0, 5.0), 18000.0) - 5.0).abs() < 0.1);
        let rumble = Preset { preamp_db: 0.0, bands: vec![Band { kind: Kind::HighPass, fc: 200.0, gain_db: 0.0, q: std::f64::consts::FRAC_1_SQRT_2 }] };
        for (hz, db) in [(50.0, -24.1), (200.0, -3.0), (2000.0, 0.0)] {
            assert!((gain_at(&rumble, hz) - db).abs() < 0.1, "{hz} Hz: {}", gain_at(&rumble, hz));
        }
    }

    /// The steepest step in a -6 dBFS tone at 60 Hz while `change` happens in the middle of it. On its own it is 0.004.
    fn steepest(from: &Preset, change: impl Fn(&mut Eq), after: impl Fn(&mut Eq)) -> f32 {
        let mut eq = Eq::new(from, 48000.0, 1);
        let mut s: Vec<f32> = (0..48000).map(|n| 0.5 * (2.0 * PI * 60.0 * n as f64 / 48000.0).sin() as f32).collect();
        for (i, packet) in s.chunks_mut(480).enumerate() {
            if i == 52 {
                change(&mut eq);
            } else if i == 60 {
                after(&mut eq);
            }
            eq.process(packet);
        }
        s[24000..].windows(2).fold(0f32, |m, w| m.max((w[1] - w[0]).abs()))
    }

    #[test]
    fn no_change_clicks() {
        let bass = Preset { preamp_db: -6.0, bands: vec![Band { kind: Kind::LowShelf, fc: 100.0, gain_db: 6.0, q: 0.7 }] };
        let two = Preset { preamp_db: -6.0, bands: vec![bass.bands[0], Band { kind: Kind::Peak, fc: 3000.0, gain_db: -4.0, q: 1.0 }] };
        for (what, step) in [
            ("flat to bass", steepest(&Preset::default(), |eq| eq.retune(&bass), |_| {})),
            ("a band more", steepest(&bass, |eq| eq.retune(&two), |_| {})),
            ("loud", steepest(&bass, |eq| eq.follow(true, true), |_| {})),
            ("off and on", steepest(&bass, |eq| eq.follow(false, false), |eq| eq.follow(true, false))),
        ] {
            assert!(step < 0.012, "{what}: {step}");
        }
    }

    #[test]
    fn silence_leaves_nothing_behind_and_a_broken_sample_is_forgotten() {
        let bands = vec![Band { kind: Kind::LowShelf, fc: 30.0, gain_db: 6.0, q: 0.7 }, Band { kind: Kind::Peak, fc: 30000.0, gain_db: 6.0, q: 0.0 }];
        let mut eq = Eq::new(&Preset { preamp_db: 0.0, bands }, 48000.0, 2);
        eq.process(&mut [0.5; 960]);
        for _ in 0..3000 {
            eq.process(&mut [0.0; 960]);
        }
        assert!(eq.curve.state.iter().flatten().all(|v| *v == 0.0), "{:?}", eq.curve.state);
        eq.process(&mut [f32::NAN; 960]);
        let mut next = [0.5; 960];
        eq.process(&mut next);
        assert!(next.iter().all(|x| x.is_finite()), "and a band above the sample rate or without a width stays in bounds");
    }

    /// The filters of a preset with as many bands took over the old ones' memory, wherever those were: a bass filter
    /// handed a treble filter's memory rang at +20 dBFS (2026-12-27).
    #[test]
    fn a_preset_with_as_many_bands_does_not_thump() {
        let one = |kind, fc, gain_db| Preset { preamp_db: 0.0, bands: vec![Band { kind, fc, gain_db, q: 1.0 }] };
        for (what, from, to) in [
            ("treble to bass", one(Kind::Peak, 8000.0, 6.0), one(Kind::Peak, 40.0, 3.0)),
            ("mids to bass", one(Kind::Peak, 3000.0, 6.0), one(Kind::Peak, 60.0, 3.0)),
            ("shelf to peak", one(Kind::HighShelf, 3000.0, 6.0), one(Kind::Peak, 3000.0, 3.0)),
            ("a slider dragged", one(Kind::Peak, 1000.0, 3.0), one(Kind::Peak, 1100.0, 3.5)),
            ("boost to cut", one(Kind::LowShelf, 100.0, 9.0), one(Kind::LowShelf, 100.0, -9.0)),
        ] {
            let peak = |s: &[f32]| s.iter().fold(0f32, |m, x| m.max(x.abs()));
            let tone = |from: usize| (from..from + 480).map(|n| 0.25 * (2.0 * PI * from_hz(what) * n as f64 / 48000.0).sin() as f32).collect::<Vec<_>>();
            let mut eq = Eq::new(&from, 48000.0, 1);
            let (mut before, mut after) = (0f32, 0f32);
            for i in 0..200 {
                if i == 100 {
                    eq.retune(&to);
                }
                let mut packet = tone(i * 480);
                eq.process(&mut packet);
                if i >= 100 { after = after.max(peak(&packet)) } else if i >= 50 { before = before.max(peak(&packet)) }
            }
            assert!(after < before.max(0.25) * 1.25, "{what}: {before} before, {after} after");
        }
        fn from_hz(what: &str) -> f64 {
            match what { "treble to bass" => 8000.0, "boost to cut" => 60.0, "a slider dragged" => 1000.0, _ => 3000.0 }
        }
    }

    /// A stereo sound on a 7.1 output: six sides of silence cost as much as six of music.
    #[test]
    fn silent_sides_are_skipped_and_nothing_else_changes() {
        let preset = Preset { preamp_db: -3.0, bands: vec![Band { kind: Kind::LowShelf, fc: 100.0, gain_db: 6.0, q: 0.7 }, Band { kind: Kind::Peak, fc: 3000.0, gain_db: -4.0, q: 1.0 }] };
        let sound = |n: usize| if n < 960 { (n as f32 * 0.13).sin() * 0.5 } else { 0.0 };
        let mut wide = Eq::new(&preset, 48000.0, 8);
        let mut mono = Eq::new(&preset, 48000.0, 1);
        for packet in 0..6 {
            let mut eight: Vec<f32> = (0..480).flat_map(|i| { let mut f = [0.0; 8]; f[1] = sound(packet * 480 + i); f }).collect();
            let mut one: Vec<f32> = (0..480).map(|i| sound(packet * 480 + i)).collect();
            wide.process(&mut eight);
            mono.process(&mut one);
            assert!(eight.chunks_exact(8).zip(&one).all(|(f, x)| f[1] == *x && f[0] == 0.0 && f[7] == 0.0), "packet {packet}: what rings on after the sound is still heard");
        }
    }
}
