//! Playback against made-up clocks: `wasapi::Playback`, the product's own, and a copy of the loop it
//! replaced. No audio device. Used by the tests in `wasapi.rs` and, for hours at a time, by `examples/feedsim.rs`.
//!
//! The model: Windows' engine takes one period (mostly 10 ms) out of our render buffer every period and signals us; we wake some
//! time after that. Each channel's loopback hands over 10 ms packets on its own clock, at a random phase. A
//! channel's audio is a ramp, so every sample heard says where it came from. A hole is silence inside a sound,
//! a cut is samples missing from it. Delay is capture to engine: only differences between rows mean anything.

use super::{Cushion, Feed, Playback, Tuning, CUSHION_MS, SILENT_AFTER_MS};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

const P: usize = 480; // 10 ms, mono
const P_44: usize = 488; // 10.16 ms: 448 frames at 44.1 kHz, the period such a device has
const MS: usize = 48;
const LONGEST: usize = 330; // seconds: the ramp counts samples, and f32 does that up to 2^24
const FROM_MS: f64 = 5000.0; // scored from here on

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn within(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next()
    }
}

/// When a channel has sound.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Plays {
    Always,
    /// 200 ms without a packet once a minute.
    Stalls,
    /// Nothing after the first five seconds.
    Dies,
    /// On and off, for this many ms each; the first two packets of every sound arrive together.
    Sounds(f64, f64),
}

#[derive(Clone, Copy)]
pub(crate) struct Scene {
    pub(crate) name: &'static str,
    /// Late wakes per minute, and how late, on top of the everyday 0 to 3.4 ms.
    pub(crate) late_per_min: f64,
    pub(crate) late: (f64, f64),
    /// Packets held up per minute, and for how long.
    pub(crate) held_per_min: f64,
    pub(crate) held: (f64, f64),
    /// How far the channels' clocks are from the output's, ppm: anything up to it, or one at each end.
    pub(crate) ppm: f64,
    pub(crate) apart: bool,
    pub(crate) plays: [Plays; 2],
    /// Frames the output takes at a time, and frames in a channel's packet.
    pub(crate) pull: usize,
    pub(crate) packet: usize,
}

pub(crate) fn rows() -> Vec<Scene> {
    use Plays::*;
    let calm = Scene { name: "calm", late_per_min: 0.0, late: (10.0, 28.0), held_per_min: 0.0, held: (5.0, 20.0), ppm: 30.0, apart: false, plays: [Always, Always], pull: P, packet: P };
    vec![
        calm,
        Scene { name: "6 packets a minute held 5-20 ms", held_per_min: 6.0, ..calm },
        Scene { name: "a packet a minute held 5-20 ms", held_per_min: 1.0, ..calm },
        Scene { name: "a wake a minute 10-28 ms late", late_per_min: 1.0, ..calm },
        Scene { name: "storm: 180 late wakes a minute", late_per_min: 180.0, ..calm },
        Scene { name: "channel two stalls 200 ms a minute", plays: [Always, Stalls], ..calm },
        Scene { name: "channel two stops for good", plays: [Always, Dies], ..calm },
        Scene { name: "clocks 400 ppm apart", ppm: 200.0, apart: true, ..calm },
        Scene { name: "sounds from silence, both channels", plays: [Sounds(3000.0, 1700.0), Sounds(400.0, 2300.0)], ..calm },
        Scene { name: "sounds from silence over a steady one", plays: [Always, Sounds(700.0, 1100.0)], ..calm },
        Scene { name: "44.1 kHz output", pull: P_44, ..calm },
        Scene { name: "44.1 kHz channels", packet: P_44, ..calm },
        LATE_BY_A_PERIOD,
    ]
}

/// The one row that got worse with the single lead: a wake this late never found the output empty before. It is
/// heard now when a packet is late at the same time.
pub(crate) const LATE_BY_A_PERIOD: Scene = Scene {
    name: "6 wakes a minute 10-16 ms late",
    late_per_min: 6.0,
    late: (10.0, 16.0),
    held_per_min: 0.0,
    held: (5.0, 20.0),
    ppm: 30.0,
    apart: false,
    plays: [Plays::Always, Plays::Always],
    pull: P,
    packet: P,
};

#[derive(Clone, Copy)]
pub(crate) enum Way {
    /// `native.rs` until 2026-12-27: 20 ms kept in the output, and `Feed` with its own cushion in front.
    Before,
    /// `wasapi::Playback`, with this much room in the output.
    Product { room_ms: usize },
    /// The same on an output that is ours alone, 5 ms at a time.
    Direct,
}

#[derive(Default, Clone)]
pub(crate) struct Score {
    pub(crate) holes: u64,
    /// Channel one's alone.
    pub(crate) holes_one: u64,
    pub(crate) hole_ms: f64,
    pub(crate) cuts: u64,
    /// Sum over channel one's samples, and how many.
    delay: f64,
    heard: u64,
}

impl Score {
    pub(crate) fn add(&mut self, s: &Score) {
        self.holes += s.holes;
        self.holes_one += s.holes_one;
        self.hole_ms += s.hole_ms;
        self.cuts += s.cuts;
        self.delay += s.delay;
        self.heard += s.heard;
    }
    pub(crate) fn delay_ms(&self) -> f64 {
        self.delay / self.heard.max(1) as f64
    }
}

struct Chan {
    plays: Plays,
    packet: f64,
    /// What the output holds of it.
    device: VecDeque<f32>,
    phase: f64,
    period: f64,
    /// The next packet: its number on the device's clock, and when we can have it.
    n: u64,
    arrives: f64,
    /// Samples handed over so far, and where the sounds in them begin: (sample, ms).
    given: usize,
    sounds: VecDeque<(usize, f64)>,
    started: f64,
    was_on: bool,
    last: f64,
    quiet: u64,
}

impl Chan {
    fn on(&self, n: u64) -> bool {
        let at = self.phase + n as f64 * self.period;
        match self.plays {
            Plays::Always => true,
            Plays::Stalls => at % 60_000.0 <= 59_800.0,
            Plays::Dies => at <= 5000.0,
            Plays::Sounds(on, off) => at % (on + off) < on,
        }
    }

    fn arrival(&self, s: &Scene, rng: &mut Rng) -> f64 {
        let held = if rng.next() < s.held_per_min / 6000.0 { rng.within(s.held.0, s.held.1) } else { 0.0 };
        let first = matches!(self.plays, Plays::Sounds(..)) && self.on(self.n) && !self.on(self.n.wrapping_sub(1));
        (self.phase + (self.n + first as u64) as f64 * self.period + rng.within(0.0, 0.3) + held).max(self.arrives)
    }

    /// One sample leaves for the ear, or `None`: there was none.
    fn heard(&mut self, v: Option<f32>, at: f64, one: bool, score: &mut Score) {
        let v = v.unwrap_or(0.0);
        if v == 0.0 {
            self.quiet += 1;
            return;
        }
        let index = v as f64 - 1.0;
        let step = index - self.last;
        let mut new_sound = false;
        // Less two: a reader that was easing when the sound before ended keeps its last frame until this one.
        while self.sounds.front().is_some_and(|s| index > s.0 as f64 - 2.5) {
            self.started = { let s = self.sounds.pop_front().unwrap(); s.1 - s.0 as f64 / self.packet * self.period };
            new_sound = true;
        }
        if at > FROM_MS {
            if self.quiet > 0 && !new_sound {
                score.holes += 1;
                score.holes_one += one as u64;
                score.hole_ms += self.quiet as f64 / MS as f64;
            }
            score.cuts += (step > 2.5) as u64; // easing and f32's rounding make it 0, 1 or 2
            if one {
                score.heard += 1;
                score.delay += at - (self.started + (index / self.packet - 1.0) * self.period);
            }
        }
        (self.last, self.quiet) = (index, 0);
    }
}

/// The old loop's state.
struct Before {
    feeds: Vec<(Feed, Arc<Mutex<VecDeque<f32>>>, Arc<AtomicU64>)>,
    tuning: Tuning,
    cushion: Cushion,
    dry: u32,
    played: usize,
}

pub(crate) fn simulate(way: Way, scene: &Scene, seed: u64, seconds: usize) -> Score {
    assert!(seconds <= LONGEST);
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) + 1);
    let mut score = Score::default();
    let mut chans: Vec<Chan> = scene.plays.iter().enumerate().map(|(i, &plays)| {
        let ppm = if scene.apart { [scene.ppm, -scene.ppm][i] } else { rng.within(-scene.ppm, scene.ppm) };
        let mut c = Chan { plays, packet: scene.packet as f64, device: VecDeque::new(), phase: 1000.0 + rng.within(0.0, 10.0), period: scene.packet as f64 / MS as f64 * (1.0 + ppm * 1e-6), n: 0, arrives: 0.0, given: 0, sounds: VecDeque::new(), started: 0.0, was_on: false, last: -1.0, quiet: 0 };
        c.arrives = c.arrival(scene, &mut rng);
        c
    }).collect();
    let pull = if let Way::Direct = way { 5 * MS } else { scene.pull };
    let room = if let Way::Product { room_ms } = way { room_ms * MS } else { 1056 };
    let mut product = match way {
        Way::Direct => Playback::direct(chans.len(), 48_000, 1, pull, scene.packet.div_ceil(MS)),
        _ => Playback::new(chans.len(), 48_000, 1, pull, pull.max(scene.packet).div_ceil(MS), room),
    };
    let mut before = Before {
        feeds: chans.iter().map(|_| {
            let (q, seen) = (Arc::new(Mutex::new(VecDeque::new())), Arc::new(AtomicU64::new(0)));
            (Feed::new(q.clone(), seen.clone()), q, seen)
        }).collect(),
        tuning: Tuning { cushion: CUSHION_MS * MS, slack: 2 * MS, frame: 1, per_ms: MS },
        cushion: Cushion::new(MS, CUSHION_MS, CUSHION_MS + 20),
        dry: 0,
        played: 0,
    };
    debug_assert!(SILENT_AFTER_MS < 200, "a stall is longer than a pause in the packets");
    let (mut pass, mut woke) = (0u64, 0f64);
    let (mut buf, mut packet) = (vec![0f32; 4800], vec![0f32; scene.packet]);
    let period = pull as f64 / MS as f64;
    let per_ten_ms = (P / pull).max(1) as u64;
    while pass < (100 + seconds as u64 * 100) * per_ten_ms {
        let extra = if rng.next() < scene.late_per_min / 6000.0 / per_ten_ms as f64 { rng.within(scene.late.0, scene.late.1) } else { 0.0 };
        let now = pass as f64 * period + rng.within(0.0, 3.4) + extra;
        // The engine takes its share at every pass up to now, whether we were there or not.
        while pass as f64 * period <= now {
            let at = pass as f64 * period;
            for (which, c) in chans.iter_mut().enumerate() {
                for i in 0..pull {
                    let v = c.device.pop_front();
                    c.heard(v, at + i as f64 / MS as f64, which == 0, &mut score);
                }
            }
            pass += 1;
        }
        let gap = now - woke;
        woke = now;
        let now_ms = now as u64;
        for (which, c) in chans.iter_mut().enumerate() {
            while c.arrives <= now {
                let on = c.on(c.n);
                if on {
                    if !c.was_on {
                        c.sounds.push_back((c.given, c.phase + c.n as f64 * c.period));
                    }
                    packet.iter_mut().enumerate().for_each(|(i, x)| *x = (c.given + i) as f32 + 1.0);
                    c.given += scene.packet;
                    match way {
                        Way::Product { .. } | Way::Direct => product.take_in(which, now_ms, &packet),
                        Way::Before => {
                            let (_, q, seen) = &before.feeds[which];
                            let mut q = q.lock().unwrap();
                            q.extend(&packet);
                            let excess = q.len().saturating_sub(100 * MS);
                            q.drain(..excess);
                            seen.store(now_ms, Relaxed);
                        }
                    }
                }
                c.was_on = on;
                c.n += 1;
                c.arrives = c.arrival(scene, &mut rng);
            }
        }
        let padding = chans[0].device.len();
        let space = match way {
            Way::Product { .. } => product.space(now_ms, gap, padding, room),
            Way::Direct => product.space(now_ms, gap, pull, 2 * pull),
            Way::Before => (room - padding).min((2 * P).saturating_sub(padding)),
        };
        if space == 0 {
            continue;
        }
        // Each channel is heard alone: the ramps could not be told apart in a mix. The product mixes one buffer
        // for all, so its lanes are played one at a time through the same call the backend makes.
        match way {
            Way::Product { .. } | Way::Direct => {
                let padding = if let Way::Direct = way { pull } else { padding };
                let mut outs: Vec<&mut VecDeque<f32>> = chans.iter_mut().map(|c| &mut c.device).collect();
                buf[..space].fill(0.0);
                product.mix_each(&mut buf[..space], now_ms, padding, |lane, mixed| {
                    outs[lane].extend(mixed.iter());
                    mixed.fill(0.0);
                });
            }
            Way::Before => {
                before.played += space;
                let second_over = before.played >= 48_000;
                for ((feed, ..), c) in before.feeds.iter_mut().zip(&mut chans) {
                    buf[..space].fill(0.0);
                    before.dry += feed.mix_into(&mut buf[..space], now_ms, second_over, &before.tuning);
                    c.device.extend(buf[..space].iter());
                }
                if second_over {
                    before.played = 0;
                    before.tuning.cushion = before.cushion.after_second(std::mem::take(&mut before.dry));
                }
            }
        }
    }
    score
}
