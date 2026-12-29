//! What happens to the sound between capture and output, the same for both audio backends: `Strip` is one channel,
//! `Master` the finished mix. They belong to the audio thread and read what the UI sets from `ChannelDsp` and `Dsp`.

use crate::engine::{ChannelDsp, Dsp};
use crate::eq::{CEILING, Eq, Limiter};
use crate::level::Leveller;
use crate::voice::{self, CallCleaner};
use std::sync::Arc;

/// A sample as an app or a microphone delivered it, fit for everything behind: every stage remembers what it heard, and in
/// the mix one app's broken sample would be everybody's. No sound is 18 dB over full scale (1).
pub fn sound(x: f32) -> f32 {
    if x.is_finite() { x.clamp(-8.0, 8.0) } else { 0.0 }
}

/// One captured frame on an output with `out_ch` channels. Left and right stay left and right: a 5.1 or 7.1 output keeps
/// quiet on the speakers there is nothing for, and a mono one (a headset in a call) gets both sides.
pub fn fit(frame: &[f32], out_ch: usize) -> impl Iterator<Item = f32> + '_ {
    (0..out_ch).map(move |ch| match frame {
        [one] => if ch < 2 { *one } else { 0.0 },
        [left, right, ..] if out_ch == 1 => (left + right) / 2.0,
        _ => frame.get(ch).copied().unwrap_or(0.0),
    }).map(sound)
}

/// Scales interleaved `samples`, moving from `from` to `to` across them so a change never clicks.
pub(crate) fn ramp(samples: &mut [f32], frame: usize, from: f32, to: f32) {
    let frames = (samples.len() / frame).max(1) as f32;
    for (i, f) in samples.chunks_mut(frame).enumerate() {
        let g = from + (to - from) * (i + 1) as f32 / frames;
        f.iter_mut().for_each(|x| *x *= g);
    }
}

pub struct Strip {
    settings: Arc<ChannelDsp>,
    rate: f32,
    channels: usize,
    cleaner: Option<CallCleaner>,
    leveller: Leveller,
    eq: Eq,
}

impl Strip {
    pub fn new(settings: Arc<ChannelDsp>, rate: u32, channels: usize) -> Strip {
        Strip { eq: Eq::new(&settings.eq.get(), rate as f64, channels), leveller: Leveller::new(rate as f32, channels), cleaner: None, settings, rate: rate as f32, channels }
    }

    /// One packet, up to but not including the volume. The noise goes first, so evening out doesn't lift it, and the
    /// EQ last, so a bass boost doesn't set the evening out off. `waking`: the channel was silent until this packet.
    pub fn process(&mut self, packet: &mut [f32], dsp: &Dsp, waking: bool) {
        let strength = if self.rate == voice::RATE as f32 { self.settings.noise_removal() } else { 0.0 };
        if strength > 0.0 && self.cleaner.is_none() {
            self.cleaner = Some(CallCleaner::default());
        }
        if self.cleaner.as_mut().is_some_and(|c| !c.process(packet, self.channels, strength, waking)) {
            self.cleaner = None;
        }
        self.leveller.process(packet, self.settings.even_out());
        if let Some(preset) = self.settings.eq.take_changed() {
            self.eq.retune(&preset);
        }
        let analysing = dsp.analysing();
        if analysing {
            self.settings.tap(false, packet, self.channels, self.rate);
        }
        self.eq.follow(!dsp.bypassed(), dsp.loud());
        self.eq.process(packet);
        if analysing {
            self.settings.tap(true, packet, self.channels, self.rate);
        }
    }
}

pub struct Master {
    rate: f32,
    channels: usize,
    eq: Eq,
    limiter: Limiter,
}

impl Master {
    pub fn new(dsp: &Dsp, rate: u32, channels: usize) -> Master {
        Master { eq: Eq::new(&dsp.eq.get(), rate as f64, channels), limiter: Limiter::new(rate as f64), rate: rate as f32, channels }
    }

    /// The mix, ready for the device: the ear test's signal if there is one, the output's EQ, the limiter.
    /// "EQ off" doesn't switch the limiter off, because three channels at full level still add up to more than full
    /// scale. It only acts there, though, so one channel on its own comes out exactly as it went in.
    pub fn process(&mut self, mix: &mut [f32], dsp: &Dsp) {
        dsp.probe_into(mix, self.channels, self.rate);
        if let Some(preset) = dsp.eq.take_changed() {
            self.eq.retune(&preset);
        }
        let bypassed = dsp.bypassed();
        self.eq.follow(!bypassed, dsp.loud());
        self.eq.process(mix);
        self.limiter.process(mix, self.channels, if bypassed { 1.0 } else { CEILING });
        dsp.meter.feed(mix);
        dsp.tap(mix, self.channels, self.rate);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eq::Preset;

    #[test]
    fn with_the_eq_off_the_mix_still_cannot_clip_and_one_channel_is_untouched() {
        let dsp = Dsp::default();
        dsp.set_bypass(true);
        let mut master = Master::new(&dsp, 48000, 2);
        let mut alone = [1.0, -1.0, 0.95, 0.3];
        master.process(&mut alone, &dsp);
        assert_eq!(alone, [1.0, -1.0, 0.95, 0.3], "a track mastered to full scale");
        let mut both = [1.8, -1.2, 0.5, 0.5];
        master.process(&mut both, &dsp);
        assert!(both.iter().all(|x| x.abs() <= 1.0), "{both:?}");
        assert!((both[0] / both[1] + 1.5).abs() < 1e-5, "turned down, not bent: {both:?}");
    }

    #[test]
    fn with_the_eq_on_the_limiter_holds_its_ceiling() {
        let dsp = Dsp::default();
        dsp.eq.set(Preset { preamp_db: 6.0, bands: vec![] });
        let mut mix = [0.9; 4];
        Master::new(&dsp, 48000, 2).process(&mut mix, &dsp);
        assert!((mix[0] - CEILING).abs() < 1e-4, "{mix:?}");
    }

    #[test]
    fn a_channel_with_nothing_set_passes_bit_for_bit_and_eq_off_leaves_the_rest_on() {
        let dsp = Dsp::default();
        let channel = dsp.channel("chat");
        let mut strip = Strip::new(channel.clone(), 48000, 2);
        let sound: Vec<f32> = (0..960).map(|i| (i as f32 * 0.07).sin() * 0.9).collect();
        let mut out = sound.clone();
        strip.process(&mut out, &dsp, true);
        assert_eq!(out, sound);

        dsp.set_bypass(true);
        channel.set_even_out(1.0);
        for _ in 0..20 {
            out = sound.clone();
            strip.process(&mut out, &dsp, false);
        }
        assert!(out[500].abs() < sound[500].abs() * 0.7, "evening out is not the EQ: {} against {}", out[500], sound[500]);
    }

    #[test]
    fn stereo_stays_in_front_and_mono_hears_both_sides() {
        let on = |frame: &[f32], out| fit(frame, out).collect::<Vec<_>>();
        assert_eq!(on(&[0.25, -0.5], 6), [0.25, -0.5, 0.0, 0.0, 0.0, 0.0]);
        assert_eq!(on(&[0.25, -0.5], 1), [-0.125]);
        assert_eq!(on(&[0.25, -0.5], 2), [0.25, -0.5]);
        assert_eq!(on(&[0.25], 2), [0.25, 0.25]);
        assert_eq!(on(&[f32::NAN, 1e36], 2), [0.0, 8.0], "one app's broken sample stays out of the mix");
    }

    #[test]
    fn noise_removal_needs_48_khz() {
        let dsp = Dsp::default();
        let channel = dsp.channel("chat");
        channel.set_noise_removal(1.0);
        let run = |rate| {
            let mut strip = Strip::new(channel.clone(), rate, 2);
            strip.process(&mut [0.1; 960], &dsp, false);
            strip.cleaner.is_some()
        };
        assert!(run(48000) && !run(44100));
    }
}
