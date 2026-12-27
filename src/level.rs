//! "Even out loudness": quiet parts come up and loud ones come down, both towards the same level, by one amount.
//! Pure arithmetic on samples, no Windows in here.

/// Where sound is left alone. Quieter comes up towards it, louder comes down.
const PIVOT_DB: f32 = -18.0;
/// How much of the distance to the pivot goes away at the full amount.
const FULL_SLOPE: f32 = 0.7;
/// The most a quiet part is lifted at the full amount.
const MAX_LIFT_DB: f32 = 10.0;
/// Below the first nothing is lifted, above the second fully: a pause stays a pause instead of coming up as hiss.
const SILENCE_DB: (f32, f32) = (-65.0, -50.0);
const ATTACK_MS: f32 = 5.0;
const RELEASE_MS: f32 = 200.0;
/// The amount moves to a new setting over this long, so switching on or off doesn't click.
const FADE_MS: f32 = 20.0;
/// Bass below this doesn't count, or a kick drum would duck the voice over it.
const BASS_HZ: f32 = 120.0;

/// How far a level is moved, in dB. `amount`: 0 to 1.
fn move_db(level_db: f32, amount: f32) -> f32 {
    let towards = (PIVOT_DB - level_db) * FULL_SLOPE * amount;
    let heard = ((level_db - SILENCE_DB.0) / (SILENCE_DB.1 - SILENCE_DB.0)).clamp(0.0, 1.0);
    if towards > 0.0 { towards.min(MAX_LIFT_DB * amount) * heard } else { towards }
}

/// One gain for all sides of a frame, so the stereo image stays where it is. No look-ahead: it adds no delay.
pub struct Leveller {
    /// The amount in effect, on its way to the one asked for.
    amount: f32,
    /// How loud it is now: rises within `ATTACK_MS`, falls over `RELEASE_MS`.
    power: f32,
    /// What lies below `BASS_HZ`, per side.
    bass: Vec<f32>,
    attack: f32,
    release: f32,
    bass_share: f32,
    fade: f32,
}

impl Leveller {
    pub fn new(rate: f32, channels: usize) -> Leveller {
        let within = |ms: f32| 1.0 - (-1000.0 / (ms * rate)).exp();
        Leveller {
            amount: 0.0,
            power: 0.0,
            bass: vec![0.0; channels],
            attack: within(ATTACK_MS),
            release: within(RELEASE_MS),
            bass_share: 1.0 - (-std::f32::consts::TAU * BASS_HZ / rate).exp(),
            fade: 1000.0 / (FADE_MS * rate),
        }
    }

    /// At 0 the sound is not touched at all.
    pub fn process(&mut self, interleaved: &mut [f32], amount: f32) {
        if amount == 0.0 && self.amount == 0.0 {
            self.power = 0.0;
            return;
        }
        for frame in interleaved.chunks_exact_mut(self.bass.len()) {
            self.amount += (amount - self.amount).clamp(-self.fade, self.fade);
            let mut now = 0f32;
            for (x, bass) in frame.iter().zip(&mut self.bass) {
                *bass += (x - *bass) * self.bass_share;
                now = now.max((x - *bass).powi(2));
            }
            self.power += (now - self.power) * if now > self.power { self.attack } else { self.release };
            let gain = 10f32.powf(move_db(10.0 * (self.power + 1e-12).log10(), self.amount) / 20.0);
            frame.iter_mut().for_each(|x| *x *= gain);
        }
        // As in `eq::Curve::settle`: what is left after a long silence only costs time, and a NaN would stay for ever.
        for v in self.bass.iter_mut().chain([&mut self.power]) {
            if !(v.is_finite() && v.abs() > 1e-20) {
                *v = 0.0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: usize = 48000;

    fn tone(db: f32, seconds: f32) -> Vec<f32> {
        let amp = 10f32.powf(db / 20.0);
        (0..(seconds * RATE as f32) as usize).flat_map(|i| [amp * (std::f32::consts::TAU * 1000.0 * i as f32 / RATE as f32).sin(); 2]).collect()
    }

    fn peak_db(s: &[f32]) -> f32 {
        20.0 * s.iter().fold(1e-9f32, |m, x| m.max(x.abs())).log10()
    }

    /// The level one second into a tone.
    fn settled(db: f32, amount: f32) -> f32 {
        let mut s = tone(db, 1.5);
        Leveller::new(RATE as f32, 2).process(&mut s, amount);
        peak_db(&s[RATE * 2..])
    }

    #[test]
    fn quiet_comes_up_and_loud_comes_down() {
        let (loud, quiet) = (settled(-3.0, 1.0), settled(-35.0, 1.0));
        println!("-3 dB -> {loud:.1}, -35 dB -> {quiet:.1}");
        assert!(loud < -9.0 && quiet > -27.0, "{loud} {quiet}");
        let half = settled(-3.0, 0.5);
        assert!(half > loud + 3.0 && half < -6.0, "half as much at half the amount: {half}");
    }

    #[test]
    fn a_pause_is_not_lifted() {
        assert!((settled(-70.0, 1.0) + 70.0).abs() < 0.1);
    }

    #[test]
    fn off_leaves_every_bit_alone() {
        let before = tone(-3.0, 0.1);
        let mut s = before.clone();
        Leveller::new(RATE as f32, 2).process(&mut s, 0.0);
        assert_eq!(s, before);
    }

    #[test]
    fn both_sides_get_the_same_gain() {
        let mut s: Vec<f32> = tone(-6.0, 0.5).chunks_exact(2).flat_map(|f| [f[0], f[1] * 0.25]).collect();
        Leveller::new(RATE as f32, 2).process(&mut s, 1.0);
        assert!(s.chunks_exact(2).all(|f| (f[1] - f[0] * 0.25).abs() < 1e-6));
    }

    #[test]
    fn switching_does_not_click() {
        let mut s = tone(-3.0, 0.6);
        let steepest = |s: &[f32]| s.chunks_exact(2).map(|f| f[0]).collect::<Vec<_>>().windows(2).fold(0f32, |m, w| m.max((w[1] - w[0]).abs()));
        let before = steepest(&s);
        let mut level = Leveller::new(RATE as f32, 2);
        for (i, packet) in s.chunks_mut(960).enumerate() {
            level.process(packet, if (20..40).contains(&i) { 1.0 } else { 0.0 });
        }
        assert!(steepest(&s) < before * 1.05, "{} against {before}", steepest(&s));
        assert_eq!(s[s.len() - 960..], tone(-3.0, 0.6)[s.len() - 960..], "and off is off again");
    }
}
