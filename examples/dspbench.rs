//! What each stage of the sound processing costs per 10 ms packet, offline: synthetic buffers, no audio device.
//!
//! cargo run --release --example dspbench            # costs, about 25 s
//! cargo run --release --example dspbench -- maths   # inputs that come out wrong, a second or two
//! cargo run --release --example dspbench -- quiet   # RNNoise after a voice has faded, and on a mono call, about 10 s
//!
//! The app is built with LTO and one codegen unit. For the same code here, set CARGO_PROFILE_RELEASE_LTO=true and
//! CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 (and a CARGO_TARGET_DIR of its own).

use freeseries::engine::{Dsp, PeakMeter};
use freeseries::eq::{self, Band, CEILING, Eq, Kind, Limiter, Preset};
use freeseries::level::Leveller;
use freeseries::probe::{Probe, Tone};
use freeseries::spectrum::Tap;
use freeseries::strip::{Master, Strip, fit};
use freeseries::voice::{CallCleaner, Cleaner, FRAME, Gate};
use std::f32::consts::TAU;
use std::hint::black_box;
use std::time::{Duration, Instant};

const RATE: usize = 48000;
/// Packets of input that a bench cycles through: a second.
const PACKETS: usize = 100;
const RUNS: usize = 9;
const RUN: Duration = Duration::from_millis(30);

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("maths") => maths(),
        Some("quiet") => quiet(),
        _ => costs(),
    }
}

/// Something like a voice over hiss, different on the two front sides; further channels are silent, as `fit` leaves them.
fn sound(channels: usize) -> Vec<f32> {
    let mut seed = 1u32;
    (0..PACKETS * FRAME)
        .flat_map(|i| {
            let t = i as f32 / RATE as f32;
            let word = if (t * 4.0) as usize % 2 == 0 { 0.4 } else { 0.02 };
            let voice: f32 = (1..8).map(|h| (TAU * 170.0 * h as f32 * t).sin() / h as f32).sum::<f32>() * word;
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let hiss = (seed as f32 / u32::MAX as f32 - 0.5) * 0.01;
            (0..channels).map(move |ch| match ch { 0 => voice + hiss, 1 => 0.8 * voice - hiss, _ => 0.0 })
        })
        .collect()
}

fn preset(bands: usize) -> Preset {
    let bands = (0..bands).map(|i| Band {
        kind: match i { 0 => Kind::LowShelf, 1 => Kind::HighShelf, _ => Kind::Peak },
        fc: [105.0, 10000.0, 62.0, 180.0, 400.0, 900.0, 1800.0, 3200.0, 5600.0, 8000.0][i],
        gain_db: [5.5, -2.0, 1.5, -2.5, 1.0, -1.0, 2.0, -3.0, 2.5, -1.5][i],
        q: [0.7, 0.7, 1.2, 0.9, 1.4, 1.4, 1.8, 2.5, 3.0, 4.0][i],
    });
    Preset { preamp_db: -5.5, bands: bands.collect() }
}

/// Best and median microseconds for one packet through `f`, over `RUNS` runs. The copy that gives `f` a fresh packet is in it.
fn cost(input: &[f32], mut f: impl FnMut(&mut [f32])) -> (f64, f64) {
    let packets: Vec<&[f32]> = input.chunks_exact(input.len() / PACKETS).collect();
    let mut packet = packets[0].to_vec();
    let mut at = 0;
    let mut runs: Vec<f64> = (0..RUNS + 1)
        .map(|_| {
            let (start, mut n) = (Instant::now(), 0u32);
            while start.elapsed() < RUN {
                for _ in 0..4 {
                    packet.copy_from_slice(packets[at]);
                    at = (at + 1) % PACKETS;
                    f(black_box(&mut packet));
                    black_box(&packet);
                }
                n += 4;
            }
            start.elapsed().as_secs_f64() * 1e6 / n as f64
        })
        .skip(1) // the first one warms up
        .collect();
    runs.sort_by(f64::total_cmp);
    (runs[0], runs[RUNS / 2])
}

fn row(name: &str, (best, median): (f64, f64)) {
    println!("{name:<58} {best:>8.2} {median:>8.2} {:>8.3} %", median / 100.0); // us per 10 000 us
}

fn head(title: &str) {
    println!("\n{:<58} {:>8} {:>8} {:>10}", title, "best us", "med us", "of a core");
}

fn costs() {
    for ch in [2, 8] {
        let input = sound(ch);
        let silence = vec![0.0; input.len()];
        head(&format!("{ch} channels, 10 ms packets"));
        row("(copying the packet, in every row)", cost(&input, |_| {}));
        for bands in [0, 5, 10] {
            let mut eq = Eq::new(&preset(bands), RATE as f64, ch);
            row(&format!("Eq, {bands} bands"), cost(&input, |p| eq.process(p)));
        }
        let mut eq = Eq::new(&preset(10), RATE as f64, ch);
        row("Eq, 10 bands, on silence", cost(&silence, |p| eq.process(p)));
        let mut eq = Eq::new(&preset(10), RATE as f64, ch);
        row("Eq, 10 bands, retuned every packet (a slider dragged)", cost(&input, |p| { eq.retune(&preset(10)); eq.process(p) }));
        let mut pairs = PairEq::new(&preset(10), ch);
        row("  try: Eq, 10 bands, two channels at a time (SSE2)", cost(&input, |p| pairs.process(p)));
        let mut pairs = PairEq::new(&preset(10), ch);
        row("  the same on silence", cost(&silence, |p| pairs.process(p)));
        let mut limiter = Limiter::new(RATE as f64);
        row("Limiter", cost(&input, |p| limiter.process(p, ch, CEILING)));
        let mut leveller = Leveller::new(RATE as f32, ch);
        row("Leveller", cost(&input, |p| leveller.process(p, 1.0)));
        let mut leveller = Leveller::new(RATE as f32, ch);
        row("Leveller, off", cost(&input, |p| leveller.process(p, 0.0)));
        let mut coarse = CoarseLeveller::new(ch);
        row("  try: Leveller, its gain every 8th frame", cost(&input, |p| coarse.process(p, 1.0)));
        let mut cleaner = CallCleaner::default();
        row("CallCleaner (RNNoise, both sides)", cost(&input, |p| { cleaner.process(p, ch, 1.0, false); }));
        let mut cleaner = CallCleaner::default();
        row("CallCleaner, on silence", cost(&silence, |p| { cleaner.process(p, ch, 1.0, false); }));
        let mut tap = Tap::default();
        row("Tap::push", cost(&input, |p| tap.push(p, ch, RATE as f32)));
        let meter = PeakMeter::default();
        row("PeakMeter::feed", cost(&input, |p| meter.feed(p)));
        row("ramp (volume below 100 %)", cost(&input, |p| ramp(p, ch, 0.7, 0.7)));
        let stereo = sound(2);
        let mut scratch: Vec<f32> = Vec::new();
        row("fit, stereo in", cost(&stereo, |p| {
            scratch.clear();
            for frame in p.chunks_exact(2) {
                scratch.extend(fit(frame, ch));
            }
            black_box(&scratch);
        }));

        head(&format!("{ch} channels, whole chains"));
        for (name, input) in [("sound", &input), ("silence", &silence)] {
            for (what, bands, even, clean, look) in [("10 band EQ", 10, 0.0, 0.0, false), ("10 band EQ, analyser open", 10, 0.0, 0.0, true), ("10 band EQ, evened out, noise removal", 10, 1.0, 1.0, false)] {
                let (dsp, mut strip) = strip(bands, even, clean, ch);
                dsp.set_analysing(look);
                row(&format!("Strip on {name}: {what}"), cost(input, |p| strip.process(p, &dsp, false)));
            }
            let dsp = Dsp::default();
            dsp.eq.set(preset(10));
            let mut master = Master::new(&dsp, RATE as u32, ch);
            row(&format!("Master on {name}: 10 band EQ, limiter, meter"), cost(input, |p| master.process(p, &dsp)));
        }
    }

    let input = sound(1);
    head("the mic, mono");
    let mut mic = Mic::new(1.0, 0.0);
    row("mic chain: RNNoise, gate, 10 band EQ, limit, meter", cost(&input, |p| mic.process(p)));
    let mut mic = Mic::new(1.0, 1.0);
    row("mic chain, evened out as well", cost(&input, |p| mic.process(p)));
    let (mut cleaner, mut out) = (Cleaner::default(), [0f32; FRAME]);
    row("Cleaner (RNNoise) alone", cost(&input, |p| { cleaner.process(p, &mut out, 1.0); }));
    row("eq::limit", cost(&input, eq::limit));

    head("one look at the analyser (UI thread, up to 30 a second)");
    let mut tap = Tap::default();
    tap.push(&input, 1, RATE as f32);
    let fresh = |tap: &mut Tap| tap.push(&[0.1], 1, RATE as f32); // or it is stale and skips the work
    row("Tap::spectrum(96)", cost(&input, |_| { fresh(&mut tap); black_box(tap.spectrum(96)); }));
    let (table, mono) = (TableFft::new(), &input[..FFT]);
    row("  try: its window and FFT, sines from a table", cost(&input, |_| { black_box(table.magnitudes(mono)); }));
    row("  the window and FFT as they are", cost(&input, |_| { black_box(plain_magnitudes(mono)); }));
    row("cloning the Tap first", cost(&input, |_| { black_box(tap.clone()); }));

    paced();
}

/// A muted mic, or a call nobody speaks in: exact zeros, but after a voice. And both sides of a call alike.
fn quiet() {
    let (mono, stereo) = (sound(1), sound(2));
    let twins: Vec<f32> = mono.iter().flat_map(|&x| [x, x]).collect();
    // Numbers under 1e-38 (denormals) cost the CPU a hundred times as much. Two ways out: something inaudible on top of
    // the zeros (-210 dBFS, alternating, so the high-pass lets it by), or telling the CPU to take such numbers for zero.
    for (what, hum, flush) in [("as it is", 0.0, false), ("  try: -210 dBFS added", 3e-11, false), ("  try: denormals off (MXCSR)", 0.0, true)] {
        head(&format!("exact silence, so long after a voice: {what}"));
        flush_denormals(flush);
        let hummed = |p: &[f32], ch: usize| -> Vec<f32> { p.iter().enumerate().map(|(i, x)| x + if i / ch % 2 == 0 { hum } else { -hum }).collect() };
        for seconds in [0, 1, 5, 30] {
            let (mut mic, mut call) = (Mic::new(1.0, 0.0), CallCleaner::default());
            let (dsp, mut even) = strip(10, 1.0, 0.0, 2);
            let mut master = Master::new(&dsp, RATE as u32, 2);
            let mut all: [(&str, usize, Box<dyn FnMut(&mut [f32]) + '_>); 4] = [
                ("mic chain", 1, Box::new(|p| mic.process(p))),
                ("CallCleaner", 2, Box::new(|p| { call.process(p, 2, 1.0, false); })),
                ("Strip, evened out, no noise removal", 2, Box::new(|p| even.process(p, &dsp, false))),
                ("Master", 2, Box::new(|p| master.process(p, &dsp))),
            ];
            for (name, ch, f) in &mut all {
                let (voice, zeros) = (if *ch == 1 { &mono } else { &stereo }, hummed(&vec![0.0; *ch * FRAME], *ch));
                voice.chunks(*ch * FRAME).for_each(|p| f(&mut hummed(p, *ch)));
                (0..seconds * 100).for_each(|_| f(&mut zeros.clone()));
                // 50 packets, half a second: short enough to still be about that moment.
                let mut t: Vec<f64> = (0..50).map(|_| { let mut p = zeros.clone(); let s = Instant::now(); f(&mut p); s.elapsed().as_secs_f64() * 1e6 }).collect();
                t.sort_by(f64::total_cmp);
                row(&format!("{seconds:>2} s, {name}"), (t[0], t[25]));
            }
        }
    }
    flush_denormals(false);
    let run = |hum: f32, flush: bool| {
        flush_denormals(flush);
        let mut mic = Mic::new(1.0, 0.0);
        let mut s = [&mono[..], &vec![0.0; 3 * RATE], &mono[..]].concat();
        s.iter_mut().enumerate().for_each(|(i, x)| *x += if i % 2 == 0 { hum } else { -hum });
        s.chunks_mut(FRAME).for_each(|p| mic.process(p));
        flush_denormals(false);
        s
    };
    let real = run(0.0, false);
    let off = |other: Vec<f32>| db(real.iter().zip(&other).fold(0f32, |m, (x, y)| m.max((x - y).abs())));
    println!("   voice, 3 s of zeros, voice through the mic chain, against as it is: with -210 dBFS added off by {:.0} dBFS, with denormals off by {:.0}", off(run(3e-11, false)), off(run(0.0, true)));

    head("a call with both sides alike");
    let mut call = CallCleaner::default();
    row("CallCleaner", cost(&twins, |p| { call.process(p, 2, 1.0, false); }));
    let mut once = OneSide::default();
    row("  try: RNNoise once for both, none after 1 s of zeros", cost(&twins, |p| once.process(p)));
    let mut once = OneSide::default();
    let zeros = vec![0.0; twins.len()];
    (0..200).for_each(|_| once.process(&mut [0.0; 2 * FRAME]));
    row("  the same on silence", cost(&zeros, |p| once.process(p)));

    // Voice, 3 s of zeros, voice: against the real one, once its fade-in is over.
    let input: Vec<f32> = [&twins[..], &vec![0.0; 6 * RATE], &twins[..]].concat();
    let (mut a, mut b) = (input.clone(), input);
    let (mut call, mut once) = (CallCleaner::default(), OneSide::default());
    a.chunks_mut(2 * FRAME).for_each(|p| { call.process(p, 2, 1.0, false); });
    b.chunks_mut(2 * FRAME).for_each(|p| once.process(p));
    let off = |r: std::ops::Range<usize>| db(a[r.clone()].iter().zip(&b[r]).fold(0f32, |m, (x, y)| m.max((x - y).abs())));
    println!("   difference to the real one: first voice {:.0} dBFS, silence {:.0}, voice after it {:.0} (-180: every bit the same)", off(RATE..2 * RATE), off(2 * RATE..8 * RATE), off(8 * RATE..10 * RATE));
}

/// The CPU's own switches for this thread: results (bit 15) and inputs (bit 6) below 1e-38 count as zero.
fn flush_denormals(on: bool) {
    #[cfg(target_arch = "x86_64")]
    unsafe {
        let mut csr = 0u32;
        std::arch::asm!("stmxcsr [{}]", in(reg) &mut csr);
        csr = if on { csr | 0x8040 } else { csr & !0x8040 };
        std::arch::asm!("ldmxcsr [{}]", in(reg) &csr);
    }
}

/// `CallCleaner` for whole packets whose sides are alike: RNNoise once, and not at all once zeros have run for a second.
#[derive(Default)]
struct OneSide {
    cleaner: Cleaner,
    gate: Gate,
    zeros: usize,
}

impl OneSide {
    fn process(&mut self, p: &mut [f32]) {
        self.zeros = if p.iter().all(|x| *x == 0.0) { self.zeros + 1 } else { 0 };
        if self.zeros > 100 {
            return;
        }
        assert!(p.chunks_exact(2).all(|f| f[0] == f[1]));
        let (mut side, mut out) = ([0f32; FRAME], [0f32; FRAME]);
        side.iter_mut().zip(p.chunks_exact(2)).for_each(|(s, f)| *s = f[0]);
        let voice = self.cleaner.process(&side, &mut out, 1.0);
        self.gate.process([&mut out], voice, 1.0);
        p.chunks_exact_mut(2).zip(out).for_each(|(f, x)| f.fill(x));
    }
}

fn strip(bands: usize, even: f32, clean: f32, ch: usize) -> (Dsp, Strip) {
    let dsp = Dsp::default();
    let channel = dsp.channel("main");
    channel.eq.set(preset(bands));
    channel.set_even_out(even);
    channel.set_noise_removal(clean);
    let strip = Strip::new(channel, RATE as u32, ch);
    (dsp, strip)
}

/// The same work once every 10 ms, as in the app: the core has slept, its clock is down and its caches are cold.
fn paced() {
    let (stereo, mono) = (sound(2), sound(1));
    let (dsp, mut one) = strip(10, 0.0, 0.0, 2);
    let (_, mut two) = strip(10, 0.0, 0.0, 2);
    dsp.eq.set(preset(10));
    let mut master = Master::new(&dsp, RATE as u32, 2);
    let mut mic = Mic::new(1.0, 0.0);
    let (mut out, mut voice) = (Vec::new(), Vec::new());
    let mut packet = vec![0.0; 2 * FRAME];
    for i in 0..500 {
        std::thread::sleep(Duration::from_millis(9));
        let at = i % PACKETS;
        let start = Instant::now();
        for s in [&mut one, &mut two] {
            packet.copy_from_slice(&stereo[at * 2 * FRAME..][..2 * FRAME]);
            s.process(&mut packet, &dsp, false);
        }
        master.process(&mut packet, &dsp);
        out.push(start.elapsed().as_secs_f64() * 1e6);
        std::thread::sleep(Duration::from_millis(1));
        let start = Instant::now();
        packet[..FRAME].copy_from_slice(&mono[at * FRAME..][..FRAME]);
        mic.process(&mut packet[..FRAME]);
        voice.push(start.elapsed().as_secs_f64() * 1e6);
    }
    head("woken once per packet, as in the app (500 packets)");
    for (name, mut runs) in [("output: two channels and the master, 10 bands each", out), ("mic chain", voice)] {
        runs.sort_by(f64::total_cmp);
        row(name, (runs[0], runs[runs.len() / 2]));
    }
}

/// `native::ramp`, which the crate keeps to itself.
fn ramp(samples: &mut [f32], frame: usize, from: f32, to: f32) {
    let frames = (samples.len() / frame).max(1) as f32;
    for (i, f) in samples.chunks_mut(frame).enumerate() {
        let g = from + (to - from) * (i + 1) as f32 / frames;
        f.iter_mut().for_each(|x| *x *= g);
    }
}

/// What `mic::run` does to each frame.
struct Mic {
    strength: f32,
    even: f32,
    gain: f32,
    cleaner: Cleaner,
    gate: Gate,
    leveller: Leveller,
    eq: Eq,
    meter: PeakMeter,
}

impl Mic {
    fn new(strength: f32, even: f32) -> Mic {
        Mic { strength, even, gain: 1.0, cleaner: Cleaner::default(), gate: Gate::default(), leveller: Leveller::new(RATE as f32, 1), eq: Eq::new(&preset(10), RATE as f64, 1), meter: PeakMeter::default() }
    }

    fn process(&mut self, frame: &mut [f32]) {
        let mut clean = [0f32; FRAME];
        if self.strength > 0.0 {
            let voice = self.cleaner.process(frame, &mut clean, self.strength);
            self.gate.process([&mut clean], voice, self.strength);
        } else {
            clean.copy_from_slice(frame);
        }
        self.leveller.process(&mut clean, self.even);
        if self.gain != 1.0 {
            clean.iter_mut().for_each(|x| *x *= self.gain);
        }
        self.eq.process(&mut clean);
        eq::limit(&mut clean);
        self.meter.feed(&clean);
        frame.copy_from_slice(&clean);
    }
}

// ---- speedups being tried ----

/// `eq::coeffs` again (private there): b0 b1 b2 a1 a2.
fn coeffs(b: &Band) -> [f64; 5] {
    let a = 10f64.powf(b.gain_db / 40.0);
    let (sin, cos) = (2.0 * std::f64::consts::PI * b.fc / RATE as f64).sin_cos();
    let alpha = sin / (2.0 * b.q);
    let s = 2.0 * a.sqrt() * alpha;
    let (p, m) = (a + 1.0, a - 1.0);
    let c = match b.kind {
        Kind::Peak => [1.0 + alpha * a, -2.0 * cos, 1.0 - alpha * a, 1.0 + alpha / a, -2.0 * cos, 1.0 - alpha / a],
        Kind::LowShelf => [a * (p - m * cos + s), 2.0 * a * (m - p * cos), a * (p - m * cos - s), p + m * cos + s, -2.0 * (m + p * cos), p + m * cos - s],
        Kind::HighShelf => [a * (p + m * cos + s), -2.0 * a * (m + p * cos), a * (p + m * cos - s), p - m * cos + s, 2.0 * (m - p * cos), p - m * cos - s],
        Kind::HighPass => [(1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0, 1.0 + alpha, -2.0 * cos, 1.0 - alpha],
    };
    [c[0] / c[3], c[1] / c[3], c[2] / c[3], c[4] / c[3], c[5] / c[3]]
}

/// The EQ on two channels at once, and not at all on a pair that is silent and has nothing left to say. Even channel counts only.
struct PairEq {
    channels: usize,
    preamp: f64,
    coeffs: Vec<[f64; 5]>,
    state: Vec<[[f64; 2]; 2]>, // [pair * bands + band][s0 or s1][side]
}

impl PairEq {
    fn new(p: &Preset, channels: usize) -> PairEq {
        PairEq { channels, preamp: 10f64.powf(p.preamp_db / 20.0), coeffs: p.bands.iter().map(coeffs).collect(), state: vec![[[0.0; 2]; 2]; p.bands.len() * channels / 2] }
    }

    #[cfg(target_arch = "x86_64")]
    fn process(&mut self, samples: &mut [f32]) {
        use std::arch::x86_64::*;
        let bands = self.coeffs.len();
        for (pair, state) in self.state.chunks_exact_mut(bands).enumerate() {
            let at = pair * 2;
            if state.iter().flatten().flatten().all(|v| *v == 0.0) && samples.chunks_exact(self.channels).all(|f| f[at] == 0.0 && f[at + 1] == 0.0) {
                continue;
            }
            // SSE2 is part of x86-64, and every load and store is of a [f64; 2].
            unsafe {
                let preamp = _mm_set1_pd(self.preamp);
                for f in samples.chunks_exact_mut(self.channels) {
                    let mut x = _mm_mul_pd(_mm_set_pd(f[at + 1] as f64, f[at] as f64), preamp);
                    for (c, s) in self.coeffs.iter().zip(state.iter_mut()) {
                        let (s0, s1) = (_mm_loadu_pd(s[0].as_ptr()), _mm_loadu_pd(s[1].as_ptr()));
                        let k = |i: usize| _mm_set1_pd(c[i]);
                        let y = _mm_add_pd(_mm_mul_pd(k(0), x), s0);
                        _mm_storeu_pd(s[0].as_mut_ptr(), _mm_add_pd(_mm_sub_pd(_mm_mul_pd(k(1), x), _mm_mul_pd(k(3), y)), s1));
                        _mm_storeu_pd(s[1].as_mut_ptr(), _mm_sub_pd(_mm_mul_pd(k(2), x), _mm_mul_pd(k(4), y)));
                        x = y;
                    }
                    let mut out = [0f64; 2];
                    _mm_storeu_pd(out.as_mut_ptr(), x);
                    (f[at], f[at + 1]) = (out[0] as f32, out[1] as f32);
                }
            }
            for v in state.iter_mut().flatten().flatten() {
                if !(v.is_finite() && v.abs() > 1e-30) {
                    *v = 0.0;
                }
            }
        }
    }

    #[cfg(not(target_arch = "x86_64"))]
    fn process(&mut self, _: &mut [f32]) {}
}

/// `Leveller` with the logarithm and the power every 8th frame and a straight line in between (at full amount, without the fade).
struct CoarseLeveller {
    power: f32,
    gain: f32,
    bass: Vec<f32>,
}

impl CoarseLeveller {
    fn new(channels: usize) -> Self {
        CoarseLeveller { power: 0.0, gain: 1.0, bass: vec![0.0; channels] }
    }

    fn process(&mut self, samples: &mut [f32], amount: f32) {
        let within = |ms: f32| 1.0 - (-1000.0 / (ms * RATE as f32)).exp();
        let (attack, release, share) = (within(5.0), within(200.0), 1.0 - (-TAU * 120.0 / RATE as f32).exp());
        let channels = self.bass.len();
        for block in samples.chunks_mut(8 * channels) {
            for frame in block.chunks_exact(channels) {
                let mut now = 0f32;
                for (x, bass) in frame.iter().zip(&mut self.bass) {
                    *bass += (x - *bass) * share;
                    let above = x - *bass;
                    now = now.max(above * above);
                }
                self.power += (now - self.power) * if now > self.power { attack } else { release };
            }
            let level = 10.0 * (self.power + 1e-12).log10();
            let towards = (-18.0 - level) * 0.7 * amount;
            let heard = ((level + 65.0) / 15.0).clamp(0.0, 1.0);
            let to = 10f32.powf(if towards > 0.0 { towards.min(10.0 * amount) * heard } else { towards } / 20.0);
            let step = (to - self.gain) / (block.len() / channels) as f32;
            for frame in block.chunks_exact_mut(channels) {
                self.gain += step;
                frame.iter_mut().for_each(|x| *x *= self.gain);
            }
            self.gain = to;
        }
    }
}

const FFT: usize = 8192;

/// `spectrum::fft` and its window, with every sine and cosine worked out once.
struct TableFft {
    window: Vec<f32>,
    turns: Vec<(f32, f32)>,
}

impl TableFft {
    fn new() -> TableFft {
        let at = |i: usize| std::f64::consts::TAU * i as f64 / FFT as f64;
        TableFft { window: (0..FFT).map(|i| (0.5 - 0.5 * at(i).cos()) as f32).collect(), turns: (0..FFT / 2).map(|i| (at(i).cos() as f32, -at(i).sin() as f32)).collect() }
    }

    fn magnitudes(&self, x: &[f32]) -> Vec<f32> {
        let mut re: Vec<f32> = x.iter().zip(&self.window).map(|(x, w)| x * w).collect();
        let mut im = vec![0.0; FFT];
        butterflies(&mut re, &mut im, |len, k, _| self.turns[k * (FFT / len)]);
        loudness(&re, &im)
    }
}

fn plain_magnitudes(x: &[f32]) -> Vec<f32> {
    let mut re: Vec<f32> = x.iter().enumerate().map(|(i, x)| x * (0.5 - 0.5 * (TAU * i as f32 / FFT as f32).cos())).collect();
    let mut im = vec![0.0; FFT];
    butterflies(&mut re, &mut im, |len, k, w| {
        let angle = -TAU / len as f32;
        let (c, s) = (angle.cos(), angle.sin());
        if k == 0 { (1.0, 0.0) } else { (w.0 * c - w.1 * s, w.0 * s + w.1 * c) }
    });
    loudness(&re, &im)
}

fn loudness(re: &[f32], im: &[f32]) -> Vec<f32> {
    (0..FFT / 2).map(|k| re[k].hypot(im[k]) * 4.0 / FFT as f32).collect()
}

/// `turn(len, k, the last one)`: the k-th root of unity of a stage.
fn butterflies(re: &mut [f32], im: &mut [f32], turn: impl Fn(usize, usize, (f32, f32)) -> (f32, f32)) {
    let bits = FFT.trailing_zeros();
    for i in 0..FFT {
        let j = i.reverse_bits() >> (usize::BITS - bits);
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= FFT {
        for start in (0..FFT).step_by(len) {
            let mut w = (1.0, 0.0);
            for k in 0..len / 2 {
                w = turn(len, k, w);
                let (a, b) = (start + k, start + k + len / 2);
                let t = (re[b] * w.0 - im[b] * w.1, re[b] * w.1 + im[b] * w.0);
                (re[b], im[b]) = (re[a] - t.0, im[a] - t.1);
                (re[a], im[a]) = (re[a] + t.0, im[a] + t.1);
            }
        }
        len <<= 1;
    }
}

// ---- inputs that come out wrong ----

fn db(x: f32) -> f32 {
    20.0 * x.max(1e-9).log10()
}

fn peak(s: &[f32]) -> f32 {
    s.iter().fold(0f32, |m, x| m.max(x.abs()))
}

/// The biggest step between neighbours in mono sound.
fn step(s: &[f32]) -> f32 {
    s.windows(2).fold(0f32, |m, w| m.max((w[1] - w[0]).abs()))
}

fn sine(hz: f32, amp: f32, frames: usize) -> Vec<f32> {
    (0..frames).map(|i| amp * (TAU * (hz * i as f32 / RATE as f32).fract()).sin()).collect()
}

fn maths() {
    println!("1. A preset swapped for another with as many bands keeps the old filters' memory");
    let one = |fc: f64, gain_db: f64, q: f64| Preset { preamp_db: 0.0, bands: vec![Band { kind: Kind::Peak, fc, gain_db, q }] };
    for (from, to, what) in [(one(8000.0, 6.0, 1.0), one(40.0, 3.0, 1.4), "8 kHz +6 -> 40 Hz +3"), (one(3000.0, 3.0, 1.0), one(60.0, 6.0, 1.0), "3 kHz +3 -> 60 Hz +6"), (one(40.0, 3.0, 1.4), one(8000.0, 6.0, 1.0), "40 Hz +3 -> 8 kHz +6")] {
        // The same swap 40 times, 0.1 ms later in the tone each time: the worst one. A dummy band more shows it without the old state.
        let swap = |to: &Preset, hz: f32| {
            (0..40)
                .map(|shift| {
                    let mut eq = Eq::new(&from, RATE as f64, 1);
                    let mut s = sine(hz, 0.25, RATE)[shift * 5..].to_vec();
                    let (before, after) = s.split_at_mut(24000);
                    before.chunks_mut(FRAME).for_each(|p| eq.process(p));
                    eq.retune(to);
                    after.chunks_mut(FRAME).for_each(|p| eq.process(p));
                    peak(after)
                })
                .fold(0f32, f32::max)
        };
        let mut clean = to.clone();
        clean.bands.push(Band { kind: Kind::Peak, fc: 1000.0, gain_db: 0.0, q: 1.0 });
        for hz in [100.0, 1000.0] {
            println!("   {what}, a {hz} Hz tone at {:.1} dBFS: peaks at {:+.1} dBFS; from empty filters {:+.1}", db(0.25), db(swap(&to, hz)), db(swap(&clean, hz)));
        }
    }

    let same = eq::import(include_str!("../presets/SteelSeries Arctis Nova Pro Wireless.txt")).preset;
    let mut turned = same.clone();
    turned.bands.reverse();
    let dsp = Dsp::default();
    dsp.eq.set(same.clone());
    let mut master = Master::new(&dsp, RATE as u32, 2);
    let mut s: Vec<f32> = sine(1000.0, 0.25, 2 * RATE).iter().flat_map(|&x| [x, x]).collect();
    let mut loudest = Vec::new();
    for (i, p) in s.chunks_mut(2 * FRAME).enumerate() {
        if i == 100 {
            dsp.eq.set(turned.clone());
        }
        master.process(p, &dsp);
        loudest.push(db(peak(p)));
    }
    println!("   the shipped {}-band Arctis correction and the same bands listed backwards, through Master, -12 dBFS tone:", same.bands.len());
    println!("   packet peaks from the swap on {:.1?} dBFS, before it {:.1}", &loudest[100..108], loudest[99]);
    print!("   how far may a band move before its memory hurts? 40 Hz +3 Q 1.4, reached from");
    for ratio in [1.1, 1.5, 2.0, 4.0, 16.0] {
        let mut worst = 0f32;
        for shift in 0..40 {
            let mut eq = Eq::new(&one(40.0 * ratio, 3.0, 1.4), RATE as f64, 1);
            let mut s = sine(100.0, 0.25, RATE)[shift * 12..].to_vec();
            let (before, after) = s.split_at_mut(24000);
            before.chunks_mut(FRAME).for_each(|p| eq.process(p));
            eq.retune(&one(40.0, 3.0, 1.4));
            after.chunks_mut(FRAME).for_each(|p| eq.process(p));
            worst = worst.max(peak(after));
        }
        print!("  x{ratio}: {:+.1}", db(worst));
    }
    println!(" dBFS");

    println!("2. One broken sample into the noise removal");
    let mut mic = Mic::new(1.0, 0.0);
    let voice = sound(1);
    let finite = |mic: &mut Mic| voice.chunks_exact(FRAME).filter(|p| { let mut p = p.to_vec(); mic.process(&mut p); p.iter().all(|x| x.is_finite()) }).count();
    let before = finite(&mut mic);
    let mut broken = voice[..FRAME].to_vec();
    broken[7] = f32::NAN;
    mic.process(&mut broken);
    println!("   mic: whole frames in the second before {before} of 100, in the second after {}, ten seconds later {}", finite(&mut mic), { (0..9).for_each(|_| { finite(&mut mic); }); finite(&mut mic) });
    let mut call = CallCleaner::default();
    let mut p = [0.1f32; 2 * FRAME];
    p[0] = f32::NAN;
    call.process(&mut p, 2, 1.0, false);
    let good = (0..1000).filter(|_| { let mut p = [0.1f32; 2 * FRAME]; call.process(&mut p, 2, 1.0, false); p.iter().all(|x| x.is_finite()) }).count();
    println!("   call: whole packets in the ten seconds after: {good} of 1000 (the first {} are the raw sound)", 10);

    println!("3. The mic's noise removal switched off and on, 130 Hz tone (its own steepest step {:.4})", step(&sine(130.0, 0.5, RATE)));
    let mut mic = Mic::new(0.01, 0.0);
    mic.eq = Eq::new(&Preset::default(), RATE as f64, 1);
    let mut s = sine(130.0, 0.5, RATE);
    let mut steps = Vec::new();
    for (i, p) in s.chunks_mut(FRAME).enumerate() {
        mic.strength = if (50..70).contains(&i) { 0.0 } else { 0.01 };
        mic.process(p);
        steps.push(i);
    }
    println!("   off: {:.4}, on: {:.4}", step(&s[50 * FRAME - 2..50 * FRAME + 2]), step(&s[70 * FRAME - 2..70 * FRAME + 2]));

    println!("4. The mic's volume moved from 0 to +12 dB while a tone plays");
    let mut mic = Mic::new(0.0, 0.0);
    mic.eq = Eq::new(&Preset::default(), RATE as f64, 1);
    let mut s = sine(130.0, 0.2, RATE);
    for (i, p) in s.chunks_mut(FRAME).enumerate() {
        mic.gain = if i < 51 { 1.0 } else { 10f32.powf(12.0 / 20.0) };
        mic.process(p);
    }
    println!("   steepest step {:.4}; at the louder level the tone's own is {:.4}", step(&s), step(&sine(130.0, 0.2 * 3.98, RATE)));

    println!("5. A call's channel wakes after a silence: what is heard first");
    let mut call = CallCleaner::default();
    for p in sine(200.0, 0.5, RATE).chunks(FRAME) {
        let mut p: Vec<f32> = p.iter().flat_map(|&x| [x, x]).collect();
        call.process(&mut p, 2, 0.5, false);
    }
    let mut p = [0f32; 2 * FRAME];
    call.process(&mut p, 2, 0.5, true);
    println!("   silence in, out comes a peak of {:.1} dBFS: the last 10 ms from before the pause", db(peak(&p)));

    println!("6. The analyser on a 7.1 output");
    for ch in [2, 8] {
        let mut tap = Tap::default();
        let s: Vec<f32> = sine(1000.0, 1.0, RATE).iter().flat_map(|&x| (0..ch).map(move |c| if c < 2 { x } else { 0.0 })).collect();
        tap.push(&s, ch, RATE as f32);
        println!("   full-scale stereo tone, {ch} channels: {:.1} dBFS", tap.spectrum(96).into_iter().fold(-120.0, f32::max));
    }

    println!("7. Evening out: a loud tone starts after a pause");
    for hz in [300.0, 1000.0, 4000.0] {
        let mut leveller = Leveller::new(RATE as f32, 1);
        let mut s = vec![0.0; RATE / 2];
        s.extend(sine(hz, 0.7, RATE / 2));
        s.chunks_mut(FRAME).for_each(|p| leveller.process(p, 1.0));
        let start = &s[RATE / 2..];
        println!("   {hz} Hz at {:.1} dBFS: first 5 ms peak at {:+.1}, settled {:+.1}", db(0.7), db(peak(&start[..240])), db(peak(&start[RATE / 4..])));
    }

    println!("8. The limiter after one loud moment");
    let mut limiter = Limiter::new(RATE as f64);
    limiter.process(&mut [2.0; 2], 2, 1.0);
    let mut one = [0f32; 2];
    for _ in 0..60 * RATE {
        one = [0.5; 2];
        limiter.process(&mut one, 2, 1.0);
    }
    println!("   a minute later 0.5 comes out as {:.7} ({:.4} dB)", one[0], db(one[0] / 0.5));

    println!("9. The ear test's noise: level against the one asked for (-30 dBFS RMS)");
    let level = |hz: f32, rate: f32| {
        let mut probe = Probe::new(Tone { hz, db: -30.0, reference_db: -60.0 }, rate);
        let mut out = vec![0f32; (60.0 * rate) as usize];
        probe.fill(&mut out, 1);
        let at = |s: f32| (s * rate) as usize;
        let (mut sum, mut n) = (0f64, 0);
        for cycle in out.chunks_exact(at(2.0)) {
            for x in &cycle[at(0.8)..at(1.2)] {
                sum += (*x as f64).powi(2);
                n += 1;
            }
        }
        10.0 * (sum / n as f64).log10()
    };
    for (hz, rate) in [(20.0, 48000.0), (62.0, 48000.0), (62.0, 192000.0), (16000.0, 48000.0), (10000.0, 16000.0), (20000.0, 32000.0)] {
        println!("   {hz} Hz at a rate of {rate}: {:.1}", level(hz, rate));
    }

    let quiet = sine(1000.0, 1.0, FFT);
    let far = |m: Vec<f32>| m[1000..].iter().fold(0f32, |a, b| a.max(*b));
    println!("   (analyser floor far from a full-scale 1 kHz tone: {:.0} dB as it is, {:.0} dB with the table)", db(far(plain_magnitudes(&quiet))), db(far(TableFft::new().magnitudes(&quiet))));

    println!("10. The speedups being tried, against the real thing");
    for ch in [2, 8] {
        let (mut a, mut b) = (sound(ch), sound(ch));
        let (mut eq, mut pairs) = (Eq::new(&preset(10), RATE as f64, ch), PairEq::new(&preset(10), ch));
        a.chunks_mut(FRAME * ch).for_each(|p| eq.process(p));
        b.chunks_mut(FRAME * ch).for_each(|p| pairs.process(p));
        println!("   PairEq, {ch} channels: every bit the same: {}", a == b);
        let (mut a, mut b) = (sound(ch), sound(ch));
        let (mut fine, mut coarse) = (Leveller::new(RATE as f32, ch), CoarseLeveller::new(ch));
        a.chunks_mut(FRAME * ch).for_each(|p| fine.process(p, 1.0));
        b.chunks_mut(FRAME * ch).for_each(|p| coarse.process(p, 1.0));
        let worst = a[RATE / 5 * ch..].iter().zip(&b[RATE / 5 * ch..]).fold(0f32, |m, (x, y)| m.max((x - y).abs()));
        println!("   CoarseLeveller, {ch} channels: off by at most {:.1} dBFS after the first 200 ms", db(worst));
    }
}
