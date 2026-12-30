//! Playback and mic path against synthetic clocks: how much delay each way of buffering costs and how
//! often it leaves a hole. Opens no audio device.
//!
//!   cargo run --release -j 4 --example feedsim          # playback: the product's own `Playback` against the loop it replaced
//!   cargo run --release -j 4 --example feedsim play 96  # the same with more runs of 4 minutes per row (24 if not said)
//!   cargo run --release -j 4 --example feedsim play 200 "a packet a minute"   # only the rows called that
//!
//! That one is `src/platform/windows/playsim.rs`, which the unit tests run too. The rest is what `Playback` was chosen from on
//! 2026-12-27, and the mic path: `Feed` and `Cushion` are the product's, the loops around them copies of the
//! ones in `mic.rs` and in `native.rs` as it was ("today" is that day's).
//!
//!   cargo run --release -j 4 --example feedsim table    # the buffering table
//!   cargo run --release -j 4 --example feedsim focus    # (or `held`, `stall`: parts of it) the candidates against today, more runs, stalled channels, late wakes
//!   cargo run --release -j 4 --example feedsim cost     # allocations, silence, log line, device lookup
//!
//! The model: Windows' engine takes 10 ms out of our render buffer every 10 ms and signals us; we wake some
//! time after that (`Scene::wake_ms`). Each channel's loopback hands over 10 ms packets on its own clock,
//! at a random phase and up to 30 ppm off. A hole is a sample the engine wanted and we had not written,
//! or wrote as silence. Delay is capture to engine, so only differences between rows mean anything.
#![allow(dead_code, unused_imports)]

#[path = "../src/engine.rs"]
mod engine;
#[path = "../src/eq.rs"]
mod eq;
#[path = "../src/level.rs"]
mod level;
#[path = "../src/platform/windows/native.rs"]
mod native;
#[path = "../src/platform/windows/idle.rs"]
mod idle;
use idle::idle_for;
#[path = "../src/platform/windows/playsim.rs"]
mod playsim;
#[path = "../src/probe.rs"]
mod probe;
#[path = "../src/spectrum.rs"]
mod spectrum;
#[path = "../src/strip.rs"]
mod strip;
#[path = "../src/voice.rs"]
mod voice;
#[path = "../src/platform/windows/wasapi.rs"]
mod wasapi;

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use wasapi::{Cushion, Feed, Playback, Tuning, CUSHION_MS, SILENT_AFTER_MS};

struct Counting;
static ALLOCS: AtomicU64 = AtomicU64::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) }
    }
}
#[global_allocator]
static A: Counting = Counting;

/// Counts what the product would have logged.
struct Lines;
thread_local!(static LINES: std::cell::Cell<u64> = const { std::cell::Cell::new(0) });
impl log::Log for Lines {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, _: &log::Record) {
        LINES.with(|l| l.set(l.get() + 1));
    }
    fn flush(&self) {}
}

const P: usize = 480; // 10 ms, mono
const MS: usize = 48;
const WRAP: usize = 48_000; // the ramp starts over, so f32 keeps telling eased steps from whole ones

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

#[derive(Clone, Copy)]
struct Scene {
    name: &'static str,
    /// Everyday wake delay, 0 to this.
    wake_ms: f64,
    /// Late wakes per minute, and how late.
    late_per_min: f64,
    late: (f64, f64),
    /// Packets held up per minute, and for how long.
    held_per_min: f64,
    held: (f64, f64),
    /// The clocks run in step and packets land right where we wake: the crossing `docs/mic.md` describes, held still.
    crossing: bool,
    /// Channel two: 200 ms without a packet once a minute, or never a packet after the first five seconds.
    second: Second,
}

#[derive(Clone, Copy, PartialEq)]
enum Second {
    Fine,
    Stalls,
    Dies,
}

#[derive(Clone, Copy)]
enum Way {
    /// `native.rs`: `ahead` ms kept in the device, `Feed` with its own cushion in front.
    /// `deepen`: a wake that finds the device empty adds 10 ms to `ahead`, up to this (needs a render buffer that big).
    Today { ahead: usize, deepen: usize },
    /// One lead for both, as `mic.rs` does it: only what every channel has is written. `patience`: seconds of
    /// too much lead before it is eased out (1 is what `mic.rs` does). `deepen`: 10 ms more after a dry wake, up to this.
    /// `refill`: after running empty, play nothing until the lead is whole (`mic.rs`), or play on and steer it back.
    /// `alone`: a channel with nothing to give is waited for only until the device is about to run out, and not at all once silent for 50 ms; the others go on without it.
    Pooled { lead: usize, patience: u32, deepen: usize, refill: bool, alone: bool },
}

#[derive(Default)]
struct Score {
    holes: u64,
    hole_ms: f64,
    delay: f64,
    heard: u64,
    bent: u64,
    steers: u64,
    seconds: f64,
    /// Channel one alone.
    holes_one: u64,
    /// Wakes by how long after the one before they came (5 ms steps from 20 ms): how many, and how many of those found the device had run out.
    gaps: [(u64, u64); 5],
}

struct Chan {
    feed: Feed,
    seen: Arc<AtomicU64>,
    device: VecDeque<f32>,
    phase: f64,
    period: f64,
    n: u64,
    arrives: f64,
    // reading the ramp back
    last: Option<f64>,
    in_hole: bool,
    jumped: bool,
    least: usize,
    most: usize,
    over: u32,
}

fn arrival(c: &Chan, s: &Scene, rng: &mut Rng) -> f64 {
    let held = if rng.next() < s.held_per_min / 6000.0 { rng.within(s.held.0, s.held.1) } else { 0.0 };
    (c.phase + c.n as f64 * c.period + rng.within(0.0, 0.3) + held).max(c.arrives)
}

fn simulate(way: Way, scene: &Scene, seed: u64, seconds: usize, channels: usize) -> Score {
    let mut rng = Rng(seed * 0x9E37_79B9_7F4A_7C15 + 1);
    let lines = LINES.with(|l| l.get());
    let mut score = Score { seconds: seconds as f64, ..Default::default() };
    let mut chans: Vec<Chan> = (0..channels)
        .map(|_| {
            let seen = Arc::new(AtomicU64::new(0));
            let feed = Feed::new(Arc::new(Mutex::new(VecDeque::with_capacity(48_000))), seen.clone());
            let mut c = Chan { feed, seen, device: VecDeque::new(), phase: 1000.0 + rng.within(0.0, 10.0), period: 10.0 * (1.0 + rng.within(-30.0, 30.0) * 1e-6), n: 0, arrives: 0.0, last: None, in_hole: false, jumped: false, least: usize::MAX, most: 0, over: 0 };
            if scene.crossing {
                (c.phase, c.period) = (1000.0 + rng.within(0.5, 3.0), 10.0);
            }
            c.arrives = arrival(&c, scene, &mut rng);
            c
        })
        .collect();
    let mut tuning = Tuning { cushion: CUSHION_MS * MS, slack: 2 * MS, frame: 1, per_ms: MS };
    let (mut cushion, mut dry, mut played) = (Cushion::new(MS, CUSHION_MS, CUSHION_MS + 20), 0, 0usize);
    let (mut primed, mut quiet) = (false, 0u32);
    let (base, deepest) = match way {
        Way::Pooled { lead, deepen, .. } | Way::Today { ahead: lead, deepen } => (lead * MS, deepen.max(lead) * MS),
    };
    let mut lead = base;
    if let Way::Pooled { .. } = way {
        tuning.cushion = 0;
    }
    let mut pass = 0u64;
    let mut before = 0f64;
    let mut buf = vec![0f32; 48_000];
    while (pass as f64) < 1000.0 + seconds as f64 * 100.0 {
        let extra = if rng.next() < scene.late_per_min / 6000.0 { rng.within(scene.late.0, scene.late.1) } else { 0.0 };
        let now = pass as f64 * 10.0 + rng.within(0.0, scene.wake_ms) + extra;
        let mut starved = false;
        // The engine takes its share at every pass up to now, whether we were there or not.
        while pass as f64 * 10.0 <= now {
            let at = pass as f64 * 10.0;
            for (which, c) in chans.iter_mut().enumerate() {
                for i in 0..P {
                    let v = c.device.pop_front();
                    starved |= which == 0 && v.is_none();
                    let v = v.unwrap_or(0.0);
                    if which != 0 && v != 0.0 {
                        (c.last, c.in_hole) = (Some(0.0), false);
                        continue;
                    }
                    if v == 0.0 {
                        if c.last.is_some() && at > 5000.0 {
                            score.holes += !c.in_hole as u64;
                            score.holes_one += (!c.in_hole && which == 0) as u64;
                            score.hole_ms += 1.0 / 48.0;
                            c.in_hole = true;
                        }
                        continue;
                    }
                    c.in_hole = false;
                    let v = v as f64 - 1.0;
                    let index = match c.last {
                        None => v,
                        Some(l) => {
                            let step = (v - l.rem_euclid(WRAP as f64) + WRAP as f64 / 2.0).rem_euclid(WRAP as f64) - WRAP as f64 / 2.0;
                            let jump = step.abs() > 10.0 && !std::mem::replace(&mut c.jumped, step.abs() > 10.0);
                            if jump {
                                l + 1.0 // one sample between the ramp's end and its start; a real cut says so again
                            } else {
                                c.jumped = false;
                                if at > 5000.0 && (step - 1.0).abs() > 0.002 {
                                    score.bent += 1;
                                }
                                l + step
                            }
                        }
                    };
                    c.last = Some(index);
                    if at > 5000.0 {
                        score.heard += 1;
                        score.delay += at + i as f64 / 48.0 - (c.phase + (index / P as f64 - 1.0) * c.period);
                    }
                }
            }
            pass += 1;
        }
        if now > 5000.0 && now - before > 20.0 {
            let b = &mut score.gaps[(((now - before) - 20.0) / 5.0).min(4.0) as usize];
            *b = (b.0 + 1, b.1 + starved as u64);
        }
        before = now;
        // Our wake: everything the channels have, then the render buffer.
        let now_ms = now as u64;
        for (which, c) in chans.iter_mut().enumerate() {
            while c.arrives <= now {
                let first = c.n as usize * P;
                let gone = which == 1 && match scene.second {
                    Second::Fine => false,
                    Second::Stalls => now % 60_000.0 > 59_800.0,
                    Second::Dies => now > 5000.0,
                };
                if gone {
                    c.n += 1;
                    c.arrives = arrival(c, scene, &mut rng);
                    continue;
                }
                let mut q = c.feed.queue.lock().unwrap();
                q.extend((first..first + P).map(|i| (i % WRAP) as f32 + 1.0));
                let excess = q.len().saturating_sub(100 * MS); // `max_queued`
                q.drain(..excess);
                drop(q);
                c.seen.store(now_ms, Relaxed);
                c.n += 1;
                c.arrives = arrival(c, scene, &mut rng);
            }
        }
        let padding = chans[0].device.len();
        let space = match way {
            Way::Today { .. } => {
                if primed && padding == 0 {
                    (quiet, lead) = (0, (lead + P).min(deepest));
                }
                primed = true;
                (deepest.max(1056) - padding).min(lead.saturating_sub(padding))
            }
            Way::Pooled { refill, alone, .. } => {
                if primed && padding == 0 {
                    (primed, quiet) = (!refill, 0);
                    lead = (lead + P).min(deepest);
                }
                let waits = |c: &&Chan| !alone || now_ms.saturating_sub(c.seen.load(Relaxed)) < wasapi::SILENT_AFTER_MS;
                let mut ready = chans.iter().filter(waits).map(|c| c.feed.ready(&tuning)).min().unwrap_or(0);
                if alone && padding + ready < P {
                    ready = chans.iter().map(|c| c.feed.ready(&tuning)).max().unwrap().min(P - padding); // one period, no more: the late packet may be here by then
                }
                if !primed && ready < lead {
                    continue;
                }
                primed = true;
                lead.saturating_sub(padding).min(ready)
            }
        };
        if space == 0 {
            continue;
        }
        played += space;
        let second_over = played >= 48_000;
        for c in chans.iter_mut() {
            let data = &mut buf[..space];
            data.fill(0.0);
            dry += c.feed.mix_into(data, now_ms, second_over && matches!(way, Way::Today { .. }), &tuning);
            c.device.extend(data.iter());
            let have = padding + space + c.feed.queue.lock().unwrap().len();
            (c.least, c.most) = (c.least.min(have), c.most.max(have));
        }
        if second_over {
            played = 0;
            quiet += 1;
            if quiet >= 60 && lead > base {
                (quiet, lead) = (0, (lead - P).max(base));
            }
            match way {
                Way::Today { .. } => {
                    tuning.cushion = cushion.after_second(dry);
                    dry = 0;
                }
                Way::Pooled { patience, .. } => {
                    for c in chans.iter_mut() {
                        c.over = if c.least > lead + 2 * MS { c.over + 1 } else { 0 };
                        if c.most + 2 * MS < lead {
                            c.feed.ease_by(-((lead - c.most) as isize));
                            score.steers += 1;
                        } else if c.over >= patience {
                            c.over = 0;
                            c.feed.ease_by((c.least - lead) as isize);
                            score.steers += 1;
                        }
                    }
                }
            }
            chans.iter_mut().for_each(|c| (c.least, c.most) = (usize::MAX, 0));
        }
    }
    if let Way::Today { .. } = way {
        score.steers = LINES.with(|l| l.get()) - lines;
    }
    score
}

fn table() {
    let scenes = [
        Scene { name: "calm: wakes within 3.4 ms", wake_ms: 3.4, late_per_min: 0.0, late: (0.0, 0.0), held_per_min: 0.0, held: (0.0, 0.0), crossing: false, second: Second::Fine },
        Scene { name: "one wake a minute 10-19 ms late", wake_ms: 3.4, late_per_min: 1.0, late: (10.0, 19.0), held_per_min: 0.0, held: (0.0, 0.0), crossing: false, second: Second::Fine },
        Scene { name: "2026-12-10: 180 a minute 10-28 ms late", wake_ms: 3.4, late_per_min: 180.0, late: (10.0, 28.0), held_per_min: 0.0, held: (0.0, 0.0), crossing: false, second: Second::Fine },
        Scene { name: "one packet a minute held 5-12 ms", wake_ms: 3.4, late_per_min: 0.0, late: (0.0, 0.0), held_per_min: 1.0, held: (5.0, 12.0), crossing: false, second: Second::Fine },
        Scene { name: "one packet a minute held 10-30 ms", wake_ms: 3.4, late_per_min: 0.0, late: (0.0, 0.0), held_per_min: 1.0, held: (10.0, 30.0), crossing: false, second: Second::Fine },
        Scene { name: "clocks in step, packets land where we wake", wake_ms: 3.4, late_per_min: 0.0, late: (0.0, 0.0), held_per_min: 0.0, held: (0.0, 0.0), crossing: true, second: Second::Fine },
    ];
    let pooled = |lead, patience, deepen, refill| Way::Pooled { lead, patience, deepen, refill, alone: false };
    let ways = [
        ("playback today", Way::Today { ahead: 20, deepen: 0 }),
        ("today, device lead adapts to 50", Way::Today { ahead: 20, deepen: 50 }),
        ("10 ms in the device, adapts to 50", Way::Today { ahead: 10, deepen: 50 }),
        ("one lead of 22, adapts to 52", pooled(22, 30, 52, false)),
        ("one lead of 25, adapts to 55", pooled(25, 30, 55, false)),
        ("mic today: 30, eases after 1 s", pooled(30, 1, 0, true)),
        ("mic: 30, eases after 30 s", pooled(30, 30, 0, true)),
    ];
    let (seeds, seconds) = (8, 240);
    println!("two channels, {seeds} runs of {seconds} s per row, delay of channel one");
    let rows: Vec<(usize, usize)> = (0..scenes.len()).flat_map(|s| (0..ways.len()).map(move |w| (s, w))).collect();
    let (next, done) = (AtomicU64::new(0), Mutex::new(vec![String::new(); rows.len()]));
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let at = next.fetch_add(1, Relaxed) as usize;
                let Some(&(scene, way)) = rows.get(at) else { break };
                let mut t = Score::default();
                for seed in 1..=seeds {
                    let s = simulate(ways[way].1, &scenes[scene], seed, seconds, 2);
                    t.holes += s.holes;
                    t.hole_ms += s.hole_ms;
                    t.delay += s.delay;
                    t.heard += s.heard;
                    t.bent += s.bent;
                    t.steers += s.steers;
                    t.seconds += s.seconds;
                }
                let hours = t.seconds / 3600.0;
                done.lock().unwrap()[at] = format!("  {:<34} {:>8.1} {:>8.1} {:>9.1} {:>8.0} {:>8.1}", ways[way].0, t.delay / t.heard as f64, t.holes as f64 / hours, t.hole_ms / hours, t.steers as f64 / hours, 100.0 * t.bent as f64 / t.heard as f64);
            });
        }
    });
    for (line, (scene, way)) in done.lock().unwrap().iter().zip(&rows) {
        if *way == 0 {
            println!("\n{}\n  {:<34} {:>8} {:>8} {:>9} {:>8} {:>8}", scenes[*scene].name, "", "delay ms", "holes/h", "hole ms/h", "steers/h", "bent %");
        }
        println!("{line}");
    }
}

fn focus(only: &str) {
    let scene = |name, late_per_min, held_per_min, second| Scene { name, wake_ms: 3.4, late_per_min, late: (10.0, 28.0), held_per_min, held: (5.0, 20.0), crossing: false, second };
    let mut scenes = vec![
        scene("calm", 0.0, 0.0, Second::Fine),
        scene("a wake a minute 10-28 ms late", 1.0, 0.0, Second::Fine),
        scene("a packet a minute held 5-20 ms", 0.0, 1.0, Second::Fine),
        scene("late storm: 180 wakes a minute", 180.0, 0.0, Second::Fine),
        scene("channel two stalls 200 ms a minute", 0.0, 0.0, Second::Stalls),
        scene("channel two never delivers again", 0.0, 0.0, Second::Dies),
    ];
    let play = |lead, alone| Way::Pooled { lead, patience: 30, deepen: lead + 30, refill: false, alone };
    let mic = |lead, patience, deepen| Way::Pooled { lead, patience, deepen, refill: true, alone: false };
    let mut ways = vec![
        ("playback today", Way::Today { ahead: 20, deepen: 0 }, 2),
        ("today, device lead adapts to 50", Way::Today { ahead: 20, deepen: 50 }, 2),
        ("one lead 22, waits for all", play(22, false), 2),
        ("one lead 22, goes on alone", play(22, true), 2),
        ("one lead 25, goes on alone", play(25, true), 2),
        ("mic today: 30, eases after 1 s", mic(30, 1, 0), 1),
        ("mic: 30, eases after 30 s", mic(30, 30, 0), 1),
        ("mic: 22, 30 s, adapts to 40", mic(22, 30, 40), 1),
    ];
    let (mut seeds, seconds) = (12u64, 240);
    if only == "stall" {
        scenes.drain(..4);
        ways.truncate(5);
    }
    if only == "held" {
        (scenes, seeds) = (vec![scenes[2]], 96);
        ways = vec![ways[0], ways[3], ways[5], ways[6]];
    }
    let rows: Vec<(usize, usize)> = (0..scenes.len()).flat_map(|s| (0..ways.len()).map(move |w| (s, w))).filter(|&(s, w)| ways[w].2 == 2 || only != "stall" && s < 4).collect();
    let (next, done) = (AtomicU64::new(0), Mutex::new(vec![(String::new(), [(0u64, 0u64); 5]); rows.len()]));
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let at = next.fetch_add(1, Relaxed) as usize;
                let Some(&(scene, way)) = rows.get(at) else { break };
                let (mut t, mut worst) = (Score::default(), 0);
                for seed in 1..=seeds {
                    let s = simulate(ways[way].1, &scenes[scene], seed, seconds, ways[way].2);
                    worst = worst.max(s.holes_one);
                    (t.holes, t.holes_one, t.hole_ms, t.delay, t.heard, t.steers) = (t.holes + s.holes, t.holes_one + s.holes_one, t.hole_ms + s.hole_ms, t.delay + s.delay, t.heard + s.heard, t.steers + s.steers);
                    for (a, b) in t.gaps.iter_mut().zip(s.gaps) {
                        *a = (a.0 + b.0, a.1 + b.1);
                    }
                }
                done.lock().unwrap()[at] = (format!("  {:<32} {:>8.1} {:>10} {:>9} {:>10.0} {:>7}", ways[way].0, t.delay / t.heard as f64, t.holes_one, worst, t.hole_ms, t.steers), t.gaps);
            });
        }
    });
    println!("{seeds} runs of {seconds} s per row ({:.1} h); counts are totals, holes are channel one's", seeds as f64 * seconds as f64 / 3600.0);
    for ((line, gaps), (scene, way)) in done.lock().unwrap().iter().zip(&rows) {
        if *way == 0 {
            println!("\n{}\n  {:<32} {:>8} {:>10} {:>9} {:>10} {:>7}", scenes[*scene].name, "", "delay ms", "holes", "worst run", "all, ms", "steers");
        }
        println!("{line}");
        if *way == 0 && gaps.iter().any(|g| g.0 > 0) {
            println!("    wakes by gap, and how many found the device run out: 20-25 ms {}/{}, 25-30 {}/{}, 30-35 {}/{}, 35-40 {}/{}, over {}/{}", gaps[0].0, gaps[0].1, gaps[1].0, gaps[1].1, gaps[2].0, gaps[2].1, gaps[3].0, gaps[3].1, gaps[4].0, gaps[4].1);
        }
    }
}

fn play(seeds: u64, only: &str) {
    use playsim::{rows, simulate, Score, Way};
    let ways = [("before", Way::Before), ("one lead", Way::Product { room_ms: 60 }), ("one lead, 22 ms output", Way::Product { room_ms: 22 })];
    let (mut rows, seconds) = (rows(), 240);
    rows.retain(|r| r.name.contains(only));
    let jobs: Vec<(usize, usize, u64)> = (0..rows.len()).flat_map(|r| (0..ways.len()).flat_map(move |w| (1..=seeds).map(move |s| (r, w, s)))).collect();
    let (next, sums) = (AtomicU64::new(0), Mutex::new(vec![vec![Score::default(); ways.len()]; rows.len()]));
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| while let Some(&(r, w, seed)) = jobs.get(next.fetch_add(1, Relaxed) as usize) {
                let score = simulate(ways[w].1, &rows[r], seed, seconds);
                sums.lock().unwrap()[r][w].add(&score);
            });
        }
    });
    println!("{seeds} runs of {seconds} s per row ({:.1} h), two channels; counts are totals, delay is channel one's", seeds as f64 * seconds as f64 / 3600.0);
    for (scene, scores) in rows.iter().zip(sums.lock().unwrap().iter()) {
        println!("\n{}\n  {:<24} {:>8} {:>8} {:>12} {:>9} {:>6}", scene.name, "", "delay ms", "holes", "channel one", "silent ms", "cuts");
        for ((name, _), s) in ways.iter().zip(scores) {
            println!("  {name:<24} {:>8.1} {:>8} {:>12} {:>9.0} {:>6}", s.delay_ms(), s.holes, s.holes_one, s.hole_ms, s.cuts);
        }
    }
}

fn spread(what: &str, mut us: Vec<f64>) {
    us.sort_by(f64::total_cmp);
    println!("{what}: median {:.1} us, p99 {:.1}, worst {:.1} ({} times)", us[us.len() / 2], us[us.len() * 99 / 100], us[us.len() - 1], us.len());
}

fn time(n: usize, mut f: impl FnMut()) -> Vec<f64> {
    (0..n).map(|_| { let t = Instant::now(); f(); t.elapsed().as_secs_f64() * 1e6 }).collect()
}

fn cost() {
    use eq::{Band, Kind, Preset};
    let bands: Vec<Band> = (0..10).map(|i| Band { kind: Kind::Peak, fc: 31.0 * 2f64.powi(i), gain_db: 3.0, q: 1.4 }).collect();
    let preset = Preset { preamp_db: -3.0, bands };
    let dsp = engine::Dsp::default();
    let channel = dsp.channel("main");
    channel.eq.set(preset.clone());
    dsp.eq.set(preset.clone());
    let mut strip = strip::Strip::new(channel.clone(), 48_000, 2);
    let mut master = strip::Master::new(&dsp, 48_000, 2);
    let queue = Arc::new(Mutex::new(VecDeque::with_capacity(19_200)));
    let seen = Arc::new(AtomicU64::new(0));
    let mut feed = Feed::new(queue.clone(), seen.clone());
    let tuning = Tuning { cushion: 96 * CUSHION_MS, slack: 192, frame: 2, per_ms: 96 };
    let tone: Vec<f32> = (0..960).map(|i| (i as f32 * 0.07).sin() * 0.3).collect();
    let (mut packet, mut out, mut now) = (vec![0f32; 960], vec![0f32; 960], 0u64);
    let mut wake = |input: &[f32]| {
        now += 10;
        packet.copy_from_slice(input);
        strip.process(&mut packet, &dsp, false);
        queue.lock().unwrap().extend(packet.iter());
        seen.store(now, Relaxed);
        out.fill(0.0);
        feed.mix_into(&mut out, now, now % 1000 == 0, &tuning);
        master.process(&mut out, &dsp);
    };
    (0..500).for_each(|_| wake(&tone));
    let before = ALLOCS.load(Relaxed);
    (0..6000).for_each(|_| wake(&tone));
    println!("allocations in a minute of steady playback: {}", ALLOCS.load(Relaxed) - before);
    let mut changed = preset.clone();
    changed.bands[0].gain_db = -2.0;
    channel.eq.set(changed);
    let before = ALLOCS.load(Relaxed);
    wake(&tone);
    println!("allocations in the wake that picks up a new EQ: {}", ALLOCS.load(Relaxed) - before);
    for round in 0..3 {
        spread(&format!("one channel plus master, a tone  #{round}"), time(6000, || wake(&tone)));
        spread(&format!("the same on silence              #{round}"), time(6000, || wake(&[0.0; 960])));
    }

    // The mic's priming: three packets are exactly the lead it waits for, and `ready` keeps one frame back.
    let (queue, mut packets) = (Arc::new(Mutex::new(VecDeque::new())), 0);
    let mic = Feed::new(queue.clone(), Arc::default());
    while mic.ready(&Tuning { cushion: 0, slack: 96, frame: 1, per_ms: 48 }) < 3 * P {
        queue.lock().unwrap().extend([0f32; P]);
        packets += 1;
    }
    println!("packets the mic waits for before it writes three periods: {packets}");

    // What one log line costs in the file alone, the way tauri-plugin-log does it (open file, write, flush).
    use std::io::Write;
    let path = std::env::temp_dir().join("feedsim.log");
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&path).unwrap();
    let line = [b'x'; 150];
    spread("log line, file only", time(2000, || { file.write_all(&line).unwrap(); file.flush().unwrap(); }));
    drop(file);
    let moved = path.with_extension("old");
    spread("log rotation (rename and create)", time(50, || { std::fs::rename(&path, &moved).unwrap(); std::fs::File::create(&path).unwrap(); }));
    let _ = (std::fs::remove_file(&path), std::fs::remove_file(&moved));

    // The part of `open_monitor` that runs before any device is touched: an id Windows does not know.
    let _ = native::enumerator();
    spread("look up a device that isn't there", time(200, || assert!(native::device("wasapi:{0.0.0.00000000}.{00000000-0000-0000-0000-000000000000}").is_err())));
}

fn main() {
    // Live audio may be playing on this PC.
    let _ = unsafe { windows::Win32::System::Threading::SetPriorityClass(windows::Win32::System::Threading::GetCurrentProcess(), windows::Win32::System::Threading::BELOW_NORMAL_PRIORITY_CLASS) };
    log::set_logger(&Lines).unwrap();
    log::set_max_level(log::LevelFilter::Info);
    match std::env::args().nth(1).as_deref() {
        Some("cost") => cost(),
        Some("focus") => focus("all"),
        Some(only @ ("held" | "stall")) => focus(only),
        Some("table") => table(),
        _ => play(std::env::args().nth(2).and_then(|n| n.parse().ok()).unwrap_or(24), &std::env::args().nth(3).unwrap_or_default()),
    }
}
