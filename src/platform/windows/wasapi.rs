//! The real audio backend: WASAPI (through cpal). Loopback-captures every channel's virtual device,
//! applies that channel's EQ and volume, mixes them, runs the output's EQ over the mix and plays
//! the result on the target endpoint.

use crate::engine::{AudioBackend, ChannelDsp, DeviceInfo, Dsp, Mix};
use crate::strip::{Master, Strip};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// Audio kept in hand between capture and playback. Loopback hands audio over in whole device
/// periods, and the two devices' clocks slide against each other, so every few minutes a playback
/// wake finds no new packet at all. The cushion covers that whole period plus scheduling jitter:
/// at 8 ms every one of those wakes was a 2 ms hole, a click a few times an hour (2026-10-02).
/// ponytail: assumes the 10 ms period every endpoint here has; derive it from the device if one differs.
pub(crate) const CUSHION_MS: usize = 12;
/// A second in which playback ran dry (a capture packet later than the whole cushion: the PC was
/// busy) deepens the cushion by one step, up to the ceiling; every quiet minute takes a step back
/// off. A loaded PC buys itself a little latency only while it is loaded. The log of 2026-10-26 to
/// 11-02 had 5-10 such seconds a day while gaming, nearly all 10-30 ms late, which the ceiling covers.
pub(crate) const CUSHION_STEP_MS: usize = 10;
const CUSHION_RELAX_SECONDS: u32 = 60;
/// After a hiccup in the first seconds of a session it steps back this soon instead. Devices run unevenly when they have
/// just been opened, which says nothing about the PC, and it cost 10 to 30 ms for minutes: nearly all the difference
/// between one start and the next (2026-12-30: 80 to 94 ms at a lead of 22, 102 to 119 at 42 or more).
const CUSHION_RELAX_AT_START: u32 = 10;
/// How long the start lasts, and how long a hiccup in it isn't even counted.
const STARTING_SECONDS: u32 = 10;
const OPENING_SECONDS: u32 = 2;

/// The cushion's depth over time; see `CUSHION_STEP_MS`.
pub(crate) struct Cushion {
    per_ms: usize,
    base: usize,
    max: usize,
    depth: usize,
    quiet_seconds: u32,
    /// Quiet seconds before a step back.
    relax: u32,
}

impl Cushion {
    pub(crate) fn new(per_ms: usize, base_ms: usize, max_ms: usize) -> Cushion {
        Cushion { per_ms, base: base_ms * per_ms, max: max_ms * per_ms, depth: base_ms * per_ms, quiet_seconds: 0, relax: CUSHION_RELAX_SECONDS }
    }

    /// Once a second, with how many times playback ran dry: the depth to use from now on.
    pub(crate) fn after_second(&mut self, dry: u32) -> usize {
        let (step, max, base) = (CUSHION_STEP_MS * self.per_ms, self.max, self.base);
        let was = self.depth;
        if dry > 0 {
            self.quiet_seconds = 0;
            self.depth = (self.depth + step).min(max);
        } else if self.depth > base {
            self.quiet_seconds += 1;
            if self.quiet_seconds >= self.relax {
                self.quiet_seconds = 0;
                self.depth = self.depth.saturating_sub(step).max(base);
            }
        }
        if self.depth != was {
            log::info!("cushion {} -> {} ms: {}", was / self.per_ms, self.depth / self.per_ms, if dry > 0 { "playback ran dry" } else { "fine since" });
        }
        self.depth
    }
}
/// Loopback capture delivers nothing while a device is silent. A channel whose last packet is
/// older than this isn't running dry, it just has nothing to say.
pub(crate) const SILENT_AFTER_MS: u64 = 50;
/// A channel that just woke from silence starts with an empty queue. That isn't starvation, and
/// its leftovers say nothing about steady-state delay, until it has been going for this long.
pub(crate) const SETTLED_AFTER_MS: u64 = 150;

pub struct Wasapi;

impl Wasapi {
    /// The id of the output Windows sends audio to by default, in the same form as `DeviceInfo::id`.
    pub fn default_output_id(&self) -> Option<String> {
        Some(cpal::default_host().default_output_device()?.id().ok()?.to_string())
    }
}

impl AudioBackend for Wasapi {
    type Session = Vec<cpal::Stream>;

    fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
        let devices = cpal::default_host().output_devices().map_err(|e| e.to_string())?;
        Ok(devices
            .filter_map(|d| {
                let cfg = d.default_output_config().ok()?;
                Some(DeviceInfo {
                    id: d.id().ok()?.to_string(),
                    name: d.description().ok()?.name().to_string(),
                    channels: cfg.channels(),
                    sample_rate: cfg.sample_rate(),
                    spatial: false, // cpal cannot tell; the native backend can
                })
            })
            .collect())
    }

    fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Box<dyn Fn() + Send + Sync>) -> Result<Self::Session, String> {
        open(mix, dsp, Arc::from(on_lost)).map_err(|e| e.to_string())
    }
}

/// cpal runs our callbacks on threads at normal priority, where a busy PC (a build, a game loading)
/// holds them up for tens of milliseconds: the capture side falls behind, playback runs dry. Windows
/// has a class for exactly this, the one every audio program's render threads are in; a thread
/// joins it once and keeps it for life. Called at the top of every callback; only the first call does anything.
pub(crate) fn join_pro_audio() {
    thread_local!(static JOINED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) });
    if JOINED.with(|joined| joined.replace(true)) {
        return;
    }
    let mut task = 0u32;
    // The handle is kept by not closing it: the thread is in the class until it ends.
    if let Err(e) = unsafe { windows::Win32::System::Threading::AvSetMmThreadCharacteristicsW(windows::core::w!("Pro Audio"), &mut task) } {
        log::warn!("an audio thread stays at normal priority: {e}");
    }
}

/// Delay that built up is eased out by playing this much faster until it is gone: half a percent
/// is 9 cents, which nobody hears for two seconds. Only a big backlog (the streams starting, a long
/// stall) goes faster. The alternative, cutting the excess out in one piece, is a click in the
/// middle of whatever is playing. A cushion that got used up is rebuilt the same way, by playing
/// that much slower: without that it stays used up, and the next late packet is a hole.
const EASE: f64 = 0.005;
const EASE_FAST: f64 = 0.02;
const EASE_FAST_ABOVE_MS: usize = 10;

/// Sizes in samples (all channels counted), fixed for a session.
pub(crate) struct Tuning {
    pub(crate) cushion: usize,
    pub(crate) slack: usize,
    /// Samples per frame: drops are whole frames.
    pub(crate) frame: usize,
    pub(crate) per_ms: usize,
}

/// One channel's audio on its way from its capture callback to the playback callback.
pub(crate) struct Feed {
    pub(crate) queue: Arc<Mutex<VecDeque<f32>>>,
    last_packet_ms: Arc<AtomicU64>,
    /// When this channel last started talking after a silence.
    talking_since_ms: Option<u64>,
    /// The least audio left over after a callback took its share, this second.
    least_left: usize,
    dry: u32,
    /// A channel waking from silence holds its first samples until the cushion is there, so the
    /// sound doesn't start with holes in it.
    primed: bool,
    /// Frames of delay still to be eased out (negative: frames of cushion still to be rebuilt), and
    /// how far into the front frame of the queue the reading has got (0 unless easing: then the
    /// output is interpolated between two frames).
    ease: f64,
    pos: f64,
}

impl Feed {
    pub(crate) fn new(queue: Arc<Mutex<VecDeque<f32>>>, last_packet_ms: Arc<AtomicU64>) -> Feed {
        Feed { queue, last_packet_ms, talking_since_ms: None, least_left: usize::MAX, dry: 0, primed: false, ease: 0.0, pos: 0.0 }
    }

    /// Frames the queue can serve right now without running short, even while reading faster.
    /// The mic path writes only this much: a wake without a packet then leaves the device buffer
    /// a period low instead of putting a gap into the voice.
    pub(crate) fn ready(&self, t: &Tuning) -> usize {
        let frames = self.queue.lock().unwrap().len() / t.frame;
        let faster = self.ease.clamp(-self.rate(t), self.rate(t)).max(0.0); // reading slower never runs short
        (frames.saturating_sub(1) as f64 / (1.0 + faster)) as usize
    }

    /// How much faster (or slower) than one frame per frame the reader moves while it eases.
    fn rate(&self, t: &Tuning) -> f64 {
        if self.ease.abs() > (EASE_FAST_ABOVE_MS * t.per_ms / t.frame) as f64 { EASE_FAST } else { EASE }
    }

    /// Read `frames` more (negative: fewer) than it plays, from now on, at the usual easing rate.
    /// For a caller that measures the delay itself (the mic path) and passes `second_over: false`.
    pub(crate) fn ease_by(&mut self, frames: isize) {
        self.ease = frames as f64 - self.pos.fract();
    }

    /// Adds this channel's share to `data`. `second_over`: the once-a-second look at the leftovers is due.
    ///
    /// Everything still in the queue after a callback has taken what it needs is pure delay. It
    /// builds up while the streams start (capture runs first) and whenever the output clock runs
    /// slow. Over each second, the smallest leftover seen is delay nobody needed: keep a cushion
    /// against scheduling jitter and ease the rest out (see `EASE`). And when less than the
    /// cushion is left, ease it back in.
    ///
    /// Returns how many callbacks ran dry in the second that `second_over` closes, 0 otherwise.
    pub(crate) fn mix_into(&mut self, data: &mut [f32], now_ms: u64, second_over: bool, t: &Tuning) -> u32 {
        let mut ran_dry = 0;
        let mut q = self.queue.lock().unwrap();
        let talking = now_ms.saturating_sub(self.last_packet_ms.load(Relaxed)) < SILENT_AFTER_MS;
        self.talking_since_ms = if talking { self.talking_since_ms.or(Some(now_ms)) } else { None };
        let settled = self.talking_since_ms.is_some_and(|since| now_ms - since > SETTLED_AFTER_MS);
        let left = q.len().saturating_sub(data.len());
        if settled {
            self.least_left = self.least_left.min(left);
            if q.len() < data.len() {
                self.dry += 1;
            }
        }
        if second_over {
            // What is still left of an earlier easing is part of this measurement: replace, don't add.
            // Less the fraction the reader already stands at, so that it ends exactly on a frame.
            if self.least_left != usize::MAX && self.least_left > t.cushion + t.slack {
                self.ease = ((self.least_left - t.cushion) / t.frame) as f64 - self.pos.fract();
            } else if self.least_left != usize::MAX && left + t.slack < t.cushion {
                // What is left now, not the least this second: after a stall the least was nothing, and the backlog is already here.
                self.ease = -(((t.cushion - left) / t.frame) as f64) - self.pos.fract();
                log::info!("{} ms of cushion left: easing it back in", left / t.per_ms);
            }
            // Running out because the sound ended is not a glitch: only a channel that is still going counts.
            if self.dry > 0 && talking {
                log::warn!("playback ran dry {} times in the last second", self.dry);
                ran_dry = self.dry;
            }
            (self.least_left, self.dry) = (usize::MAX, 0);
        }
        if !talking {
            self.primed = false; // whatever is left plays out below
        } else if !self.primed {
            let start_with = data.len() + t.cushion;
            if q.len() < start_with {
                return ran_dry; // nothing of the sound is lost: it begins a few milliseconds later
            }
            self.primed = true;
            self.pos = 0.0;
            self.ease = ((q.len() - start_with) / t.frame) as f64; // loopback wakes with a burst
        }

        // Normally this copies frames. While easing it reads a little faster than it plays,
        // interpolating between neighbours, and lands exactly on a frame again when it is done.
        let frames = q.len() / t.frame;
        for out in data.chunks_exact_mut(t.frame) {
            let (at, between) = (self.pos as usize, self.pos.fract());
            if at + (between > 0.0) as usize >= frames {
                break;
            }
            for (c, s) in out.iter_mut().enumerate() {
                let here = q[at * t.frame + c];
                *s += if between > 0.0 { here + (q[(at + 1) * t.frame + c] - here) * between as f32 } else { here };
            }
            let rate = self.rate(t);
            let faster = self.ease.clamp(-rate, rate); // negative is slower
            self.ease -= faster;
            self.pos += 1.0 + faster;
            if self.ease == 0.0 && (self.pos - self.pos.round()).abs() < 1e-6 {
                self.pos = self.pos.round(); // back on a frame: bit-exact copying from here on
            }
        }
        let used = (self.pos as usize).min(frames);
        q.drain(..used * t.frame);
        self.pos -= used as f64;
        ran_dry
    }
}

/// Audio kept in hand by the native backend, over the output's buffer and the queues together: two device
/// periods and this much. Two separate margins cost 10 ms more and didn't help each other: the queue ran
/// dry, and silence was written, while the output still held a period (docs/qa/2026-12-27-realtime.md).
const LEAD_SPARE_MS: usize = 2;
/// How far a loaded PC deepens the lead: three steps.
const LEAD_GROWS_MS: usize = 3 * CUSHION_STEP_MS;
/// Too much lead is eased out only after this many seconds in a row of it: when two clocks pass each other
/// there is a period too much for a moment, and it is needed again right after.
const EASE_AFTER_SECONDS: u32 = 30;
/// More than this too much is no such moment but what a stall left behind, and goes after one second. An output
/// that is late all the time would otherwise pile it up to the hard ceiling, where it is cut.
const BACKLOG_MS: usize = 30;

/// One channel on its way to the output, and how much of it was in hand this second.
pub(crate) struct Lane {
    feed: Feed,
    /// It was written with a hole in it. Only a hole if the channel turns out to be still going.
    cut_short: bool,
    /// It has just woken up and the output is low at the moment: it starts a wake or two later, with the whole lead.
    held: bool,
    /// The least and the most in hand (output plus queue, frames) at a wake this second.
    least: usize,
    most: usize,
    seconds_over: u32,
}

impl Lane {
    /// No packet for a while (or ever): it has nothing to say, and nobody waits for it.
    pub(crate) fn silent(&self, now_ms: u64) -> bool {
        let last = self.feed.last_packet_ms.load(Relaxed);
        last == 0 || now_ms.saturating_sub(last) >= SILENT_AFTER_MS
    }

    fn queued(&self, t: &Tuning) -> usize {
        self.feed.queue.lock().unwrap().len() / t.frame
    }
}

/// Decides how much the native backend writes at each wake, and mixes it. Knows nothing of WASAPI, so
/// `playsim.rs` can run it against made-up clocks.
///
/// One lead covers both ways to be late. A packet that isn't there at a wake leaves the output a period
/// low, not empty, and the next wake fills it up again. A wake that comes late finds the packets waiting.
pub(crate) struct Playback {
    pub(crate) lanes: Vec<Lane>,
    tuning: Tuning,
    lead: Cushion,
    /// Frames: what the output takes at a time, and a second.
    pull: usize,
    second: usize,
    /// What the output held when the last wake was done with it, frames.
    in_hand: usize,
    played: usize,
    dry: u32,
    /// Since it was opened.
    seconds: u32,
    /// The output is ours alone (`direct`): it takes exactly `pull` frames at every wake, and plays the `pull` before them
    /// meanwhile.
    whole: bool,
    /// Frames by which what is in hand goes up and down between two packets, because the output comes more often than they do.
    swing: usize,
}

impl Playback {
    /// `pull`: the frames the output takes at a time. `period_ms`: the longest period of the devices involved, rounded
    /// up. `size`: the frames the output has room for.
    /// One without room for the deepest lead can't be helped when we are late, so it keeps what every output
    /// had before: a cushion in the queue on top of its two periods.
    pub(crate) fn new(lanes: usize, rate: usize, frame: usize, pull: usize, period_ms: usize, size: usize) -> Playback {
        let per_ms = rate / 1000;
        let deepest = Self::deepest_ms(period_ms);
        let lead = if size >= deepest * per_ms { Self::lead_ms(period_ms) } else { 2 * period_ms + CUSHION_MS };
        let feed = || Feed::new(Arc::new(Mutex::new(VecDeque::with_capacity(rate * frame / 5))), Arc::default());
        Playback {
            lanes: (0..lanes).map(|_| Lane { feed: feed(), cut_short: false, held: false, least: usize::MAX, most: 0, seconds_over: 0 }).collect(),
            tuning: Tuning { cushion: 0, slack: 2 * per_ms * frame, frame, per_ms: per_ms * frame },
            lead: Cushion::new(per_ms, lead, deepest),
            seconds: 0,
            pull,
            second: rate,
            in_hand: 0,
            played: 0,
            dry: 0,
            whole: false,
            swing: 0,
        }
    }

    /// For an output nobody else plays on. `packet_ms`: how often the channels deliver. In hand after a packet: that packet,
    /// what the output is playing, one more helping for the wake that comes just before the next packet, and the spare.
    pub(crate) fn direct(lanes: usize, rate: usize, frame: usize, pull: usize, packet_ms: usize) -> Playback {
        let per_ms = rate / 1000;
        let lead = packet_ms + (2 * pull).div_ceil(per_ms) + LEAD_SPARE_MS;
        let mut p = Playback::new(lanes, rate, frame, pull, packet_ms, usize::MAX);
        p.lead = Cushion::new(per_ms, lead, lead + LEAD_GROWS_MS);
        (p.whole, p.swing) = (true, (packet_ms * per_ms).saturating_sub(pull));
        p
    }

    fn lead_ms(period_ms: usize) -> usize {
        // A 44.1 kHz device has 10.16 ms. Next to others' 10 ms such periods never fall into step, and that takes more.
        let uneven = if period_ms % 10 == 0 { 0 } else { 2 };
        2 * period_ms + LEAD_SPARE_MS + uneven
    }

    /// The most it ever wants to keep in the output.
    pub(crate) fn deepest_ms(period_ms: usize) -> usize {
        Self::lead_ms(period_ms) + LEAD_GROWS_MS
    }

    /// A packet of channel `lane`, processed and ready to play.
    pub(crate) fn take_in(&mut self, lane: usize, now_ms: u64, samples: &[f32]) {
        let max_queued = self.tuning.per_ms * 100; // hard ceiling on a channel's delay
        let silent = self.lanes[lane].silent(now_ms);
        let l = &mut self.lanes[lane];
        self.dry += (std::mem::take(&mut l.cut_short) && !silent) as u32;
        l.feed.last_packet_ms.store(now_ms.max(1), Relaxed);
        let mut q = l.feed.queue.lock().unwrap();
        q.extend(samples);
        let excess = q.len().saturating_sub(max_queued);
        q.drain(..excess);
    }

    /// The output was stopped for a while and starts anew, empty.
    pub(crate) fn rested(&mut self) {
        (self.in_hand, self.played, self.dry, self.seconds) = (0, 0, 0, 0);
    }

    /// How many frames to write at this wake, `gap_ms` after the one before, into an output that still holds
    /// `padding` of the `size` it has room for.
    pub(crate) fn space(&mut self, now_ms: u64, gap_ms: f64, padding: usize, size: usize) -> usize {
        let t = &self.tuning;
        let mut ready = usize::MAX; // what every channel that is going can give: a silent one holds nobody up
        for l in &mut self.lanes {
            l.held = false;
            if l.silent(now_ms) {
                continue;
            }
            let have = padding + l.queued(t);
            l.held = !l.feed.primed && have + t.slack / t.frame < self.lead.depth;
            if l.held {
                continue;
            }
            ready = ready.min(l.feed.ready(t));
            (l.least, l.most) = (l.least.min(have), l.most.max(have));
        }
        // The output ran out before we came. Not so when it was left with one period on purpose and this wake is on time.
        let late = self.in_hand > self.pull || gap_ms * self.second as f64 > 1500.0 * self.pull as f64;
        // With no more room in it, a deeper lead would be delay for nothing.
        self.dry += (ready != usize::MAX && padding == 0 && late && self.lead.depth < size) as u32;
        self.in_hand = padding; // `mix_into` adds to it
        if self.whole {
            return self.pull;
        }
        // About to run out: what the output takes next goes out without the channel that is late. Not a frame more, or
        // there is silence in it while the output still holds enough.
        let wanted = self.lead.depth.saturating_sub(padding).min(ready).max(self.pull.saturating_sub(padding));
        wanted.min(size.saturating_sub(padding))
    }

    /// Mixes what `space` said into `data` (zeroed). True once a second.
    pub(crate) fn mix_into(&mut self, data: &mut [f32], now_ms: u64, padding: usize) -> bool {
        self.mix_each(data, now_ms, padding, |_, _| {})
    }

    /// The same, with a look at `data` after each channel went in: the simulation hears them one by one.
    pub(crate) fn mix_each(&mut self, data: &mut [f32], now_ms: u64, padding: usize, mut mixed: impl FnMut(usize, &mut [f32])) -> bool {
        let t = &self.tuning;
        let frames = data.len() / t.frame;
        for (i, l) in self.lanes.iter_mut().enumerate() {
            if l.held {
                mixed(i, &mut *data);
                continue;
            }
            let (going, had, have) = (l.feed.primed, l.queued(t), padding + l.queued(t));
            l.cut_short = !l.silent(now_ms) && (l.cut_short || going && had < frames);
            l.feed.mix_into(data, now_ms, false, t);
            if l.feed.primed && !going {
                // Loopback wakes with a burst. What it brought beyond the lead goes at once, not after `EASE_AFTER_SECONDS`.
                l.feed.ease_by(have.saturating_sub(self.lead.depth) as isize);
            }
            mixed(i, &mut *data);
        }
        self.in_hand += frames;
        self.played += frames;
        if self.played < self.second {
            return false;
        }
        self.played = 0;
        self.steer(now_ms);
        true
    }

    /// Once a second: how deep the lead has to be, and every channel brought to it by reading a little slower or faster.
    fn steer(&mut self, now_ms: u64) {
        if self.dry > 0 {
            log::warn!("playback ran dry {} times in the last second", self.dry);
        }
        self.seconds = self.seconds.saturating_add(1);
        let dry = std::mem::take(&mut self.dry);
        let was = self.lead.depth;
        if dry > 0 {
            self.lead.relax = if self.seconds <= STARTING_SECONDS { CUSHION_RELAX_AT_START } else { CUSHION_RELAX_SECONDS };
        }
        let lead = self.lead.after_second(if self.seconds > OPENING_SECONDS { dry } else { 0 });
        let stepped_back = lead < was; // on purpose, so what is over goes now
        let slack = self.tuning.slack / self.tuning.frame;
        let backlog = BACKLOG_MS * self.lead.per_ms;
        for l in &mut self.lanes {
            let settled = l.feed.talking_since_ms.is_some_and(|since| now_ms - since > SETTLED_AFTER_MS);
            if !settled || l.least == usize::MAX {
                l.seconds_over = 0;
            } else if l.most + slack < lead {
                l.seconds_over = 0;
                l.feed.ease_by(-((lead - l.most) as isize));
            } else if l.least + self.swing > lead + slack {
                l.seconds_over += 1;
                if stepped_back || l.seconds_over >= EASE_AFTER_SECONDS || l.least + self.swing > lead + backlog {
                    l.seconds_over = 0;
                    l.feed.ease_by((l.least + self.swing - lead) as isize);
                }
            } else {
                l.seconds_over = 0;
            }
            (l.least, l.most) = (usize::MAX, 0);
        }
    }
}

fn open(mix: &Mix, dsp: Arc<Dsp>, on_lost: Arc<dyn Fn() + Send + Sync>) -> Result<Vec<cpal::Stream>, Box<dyn std::error::Error>> {
    let host = cpal::default_host();
    let name = |d: &cpal::Device| d.description().map(|d| d.name().to_string()).unwrap_or_default();
    let to = host.device_by_id(&mix.to.parse()?).ok_or("target device is gone")?;
    let out_cfg = to.default_output_config()?;
    if out_cfg.sample_format() != cpal::SampleFormat::F32 {
        return Err("the output must run f32 (WASAPI shared mode normally does)".into());
    }
    let out_ch = out_cfg.channels() as usize;
    let rate = out_cfg.sample_rate() as usize;
    let ms = |n: usize| rate * out_ch * n / 1000;
    let max_queued = ms(100); // hard ceiling on a channel's delay
    let started = Instant::now();

    let on_error = |side: String| {
        let on_lost = on_lost.clone();
        move |e: cpal::Error| {
            if e.kind() == cpal::ErrorKind::Xrun {
                log::warn!("{side} glitch: {e}");
            } else {
                log::error!("{side} stream died: {e}");
                on_lost();
            }
        }
    };

    let mut streams = Vec::new();
    let mut feeds = Vec::new();
    for source in &mix.sources {
        // A channel whose device is missing or mismatched is left out; the others still play.
        let Some(from) = source.from.parse().ok().and_then(|id| host.device_by_id(&id)) else {
            log::warn!("channel {}: its device is gone, leaving it out", source.channel);
            continue;
        };
        let in_cfg = from.default_output_config()?;
        // ponytail: no resampler, every device must share the output's rate. Add one when users hit 44.1k-only devices.
        if in_cfg.sample_format() != cpal::SampleFormat::F32 || in_cfg.sample_rate() != out_cfg.sample_rate() {
            log::warn!("channel {}: {} runs at {} Hz, the output at {} Hz; leaving it out", source.channel, name(&from), in_cfg.sample_rate(), rate);
            continue;
        }
        let in_ch = in_cfg.channels() as usize;
        log::info!("channel {}: {} ({in_ch} ch) -> {} ({out_ch} ch) at {rate} Hz", source.channel, name(&from), name(&to));

        // ponytail: mutex'd queue between two audio callbacks, and no resampler between the device
        // clocks. Drift and start-up backlog are handled by the trim in the playback callback; an
        // underrun plays silence. Swap for a lock-free ring + async resampler if this glitches under load.
        let queue = Arc::new(Mutex::new(VecDeque::<f32>::with_capacity(rate * out_ch)));
        let last_packet_ms = Arc::new(AtomicU64::new(0));
        feeds.push(Feed::new(queue.clone(), last_packet_ms.clone()));

        // Loopback delivers no packets while the endpoint is silent, and WASAPI flags the first
        // packets after a gap as discontinuities, which cpal reports as xruns. A sound starting is
        // not a glitch: only an xrun in a channel that has been going for a while is worth reporting.
        let woke_ms = Arc::new(AtomicU64::new(0));
        let (seen, woke, report) = (last_packet_ms.clone(), woke_ms.clone(), on_error(format!("{} capture", source.channel)));
        let on_capture_error = move |e: cpal::Error| {
            let now = started.elapsed().as_millis() as u64;
            let waking = now - seen.load(Relaxed) >= SILENT_AFTER_MS || now - woke.load(Relaxed) < SETTLED_AFTER_MS;
            if e.kind() != cpal::ErrorKind::Xrun || !waking {
                report(e);
            }
        };

        let channel: Arc<ChannelDsp> = dsp.channel(&source.channel);
        let mut strip = Strip::new(channel.clone(), rate as u32, out_ch);
        let mut scratch: Vec<f32> = Vec::new();
        let mut heard = channel.volume();
        let shared = dsp.clone();
        let capture = from.build_input_stream(
            in_cfg.config(),
            move |data: &[f32], _: &_| {
                join_pro_audio();
                let now = started.elapsed().as_millis() as u64;
                let waking = now - last_packet_ms.load(Relaxed) >= SILENT_AFTER_MS;
                if waking {
                    woke_ms.store(now, Relaxed);
                }
                last_packet_ms.store(now, Relaxed);
                scratch.clear();
                for frame in data.chunks_exact(in_ch) {
                    scratch.extend(crate::strip::fit(frame, out_ch));
                }
                strip.process(&mut scratch, &shared, waking);
                let volume = channel.volume();
                if volume != 1.0 || heard != 1.0 {
                    crate::strip::ramp(&mut scratch, out_ch, heard, volume);
                    heard = volume;
                }
                channel.meter.feed(&scratch);
                let mut q = queue.lock().unwrap();
                q.extend(scratch.iter());
                let excess = q.len().saturating_sub(max_queued);
                q.drain(..excess);
            },
            on_capture_error,
            None,
        )?;
        streams.push(capture);
    }
    if feeds.is_empty() {
        return Err("none of the freeseries audio devices can be captured".into());
    }

    let tuning = Tuning { cushion: ms(CUSHION_MS), slack: ms(2), frame: out_ch, per_ms: ms(1) };
    let window = ms(1000);
    let mut played = 0usize;
    let mut master = Master::new(&dsp, rate as u32, out_ch);
    let playback = to.build_output_stream(
        out_cfg.config(),
        move |data: &mut [f32], _: &_| {
            join_pro_audio();
            let now_ms = started.elapsed().as_millis() as u64;
            played += data.len();
            let second_over = played >= window;
            data.fill(0.0);
            for feed in feeds.iter_mut() {
                feed.mix_into(data, now_ms, second_over, &tuning);
            }
            if second_over {
                played = 0;
            }

            master.process(data, &dsp);
        },
        on_error("playback".into()),
        None,
    )?;

    for capture in &streams {
        capture.play()?;
    }
    playback.play()?;
    streams.push(playback);
    Ok(streams)
}

#[cfg(test)]
#[path = "playsim.rs"]
mod playsim;

#[cfg(test)]
mod tests {
    use super::playsim::{rows, simulate, Score, Way, LATE_BY_A_PERIOD};
    use super::*;

    /// The product's `Playback` against a copy of the loop it replaced (`Way::Before`), on made-up clocks,
    /// row by row. `examples/feedsim.rs` does the same for hours.
    #[test]
    fn one_lead_has_no_more_holes_than_two_margins_had_and_less_delay() {
        let run = |way: Way, scene| {
            let mut sum = Score::default();
            (1..=2).for_each(|seed| sum.add(&simulate(way, scene, seed, 60)));
            sum
        };
        let rows = rows();
        std::thread::scope(|s| {
            // Four threads: live audio may be playing on this PC.
            for some in rows.chunks(4) {
                s.spawn(move || some.iter().for_each(|scene| {
                    let (before, now) = (run(Way::Before, scene), run(Way::Product { room_ms: 60 }, scene));
                    let given_up = if scene.name == LATE_BY_A_PERIOD.name { 2 } else { 0 }; // for 12 ms less delay
                    assert!(now.holes <= before.holes + given_up, "{}: {} holes, it was {}", scene.name, now.holes, before.holes);
                    assert_eq!(now.cuts, 0, "{}: nothing is ever cut", scene.name);
                    assert!(now.delay_ms() < before.delay_ms(), "{}: {:.1} ms of delay, it was {:.1}", scene.name, now.delay_ms(), before.delay_ms());
                    let refused = run(Way::Product { room_ms: 22 }, scene);
                    assert!(refused.holes <= before.holes + given_up, "{}: {} holes on an output without the room, it was {}", scene.name, refused.holes, before.holes);
                }));
            }
        });
    }

    /// The output holds 10 ms there, so a late wake is a hole and those rows are left out. A packet held up for longer than
    /// the lead is heard a little more often than in shared mode: that is the price of 13 ms less.
    #[test]
    fn an_output_of_our_own_is_quicker_and_doesnt_tick() {
        std::thread::scope(|s| {
            for scene in rows().into_iter().filter(|r| r.late_per_min == 0.0 && r.pull == 480 && r.packet == 480) {
                s.spawn(move || {
                    let run = |way| {
                        let mut sum = Score::default();
                        (1..=3).for_each(|seed| sum.add(&simulate(way, &scene, seed, 60)));
                        sum
                    };
                    let (shared, own) = (run(Way::Product { room_ms: 60 }), run(Way::Direct));
                    println!("{:40} shared {:3} holes {:5.1} ms   own {:3} holes {:5.1} ms", scene.name, shared.holes, shared.delay_ms(), own.holes, own.delay_ms());
                    assert_eq!(own.cuts, 0, "{}", scene.name);
                    let price = if scene.held_per_min > 0.0 { 4 } else { 0 };
                    assert!(own.holes <= shared.holes + price, "{}: {} holes, shared has {}", scene.name, own.holes, shared.holes);
                    assert!(own.delay_ms() < shared.delay_ms() - 3.0, "{}: {:.1} ms, shared has {:.1}", scene.name, own.delay_ms(), shared.delay_ms());
                });
            }
        });
    }

    /// Its 10.16 ms were rounded up to 11, so the output looked nearly empty when it wasn't, and got silence: a tick
    /// every 7 minutes. Less than that and the two periods passing each other don't show it.
    #[test]
    fn a_44_khz_device_does_not_tick() {
        std::thread::scope(|s| {
            for part in 0..3 {
                s.spawn(move || for scene in rows().iter().filter(|r| r.name.starts_with("44.1")) {
                    for seed in (1..=9).filter(|n| n % 3 == part) {
                        let score = simulate(Way::Product { room_ms: 60 }, scene, seed, 330);
                        assert_eq!((score.holes, score.cuts), (0, 0), "{}, seed {seed}", scene.name);
                    }
                });
            }
        });
    }

    #[test]
    fn late_wakes_deepen_the_lead_once_a_second_and_the_end_of_a_sound_does_not() {
        let mut p = Playback::new(1, 48_000, 1, 480, 10, 48 * 60);
        let (mut held, mut now) = (0usize, 0u64);
        // One wake `ms` after the last, with that much sound waiting, or none.
        let mut wake = |p: &mut Playback, ms: u64, sound: bool| {
            now += ms;
            held = held.saturating_sub(48 * ms as usize);
            if sound {
                p.take_in(0, now, &vec![0.1; 48 * ms as usize]);
            }
            let space = p.space(now, ms as f64, held, 48 * 60);
            p.mix_into(&mut vec![0.0; space], now, held);
            held += space;
        };
        let lead = |p: &Playback| p.lead.depth / 48;
        for _ in 0..20 {
            (0..100).for_each(|_| wake(&mut p, 10, true));
            (0..30).for_each(|_| wake(&mut p, 10, false));
        }
        assert_eq!(lead(&p), 22, "twenty sounds began and ended");
        for deeper in [32, 42, 52, 52] {
            for _ in 0..3 {
                wake(&mut p, 60, true); // more than any lead covers
                (0..27).for_each(|_| wake(&mut p, 10, true));
            }
            wake(&mut p, 10, true); // and that was a second
            assert!(lead(&p) <= deeper && lead(&p) + 10 >= deeper, "{} ms, about {deeper} by now", lead(&p));
        }
        assert_eq!(lead(&p), 52);
        (0..6200).for_each(|_| wake(&mut p, 10, true));
        assert_eq!(lead(&p), 42, "a quiet minute takes one step back");
        assert_eq!(Playback::new(1, 48_000, 1, 960, 20, 48 * 90).lead.depth / 48, 42, "two of a slower device's periods");
    }

    #[test]
    fn a_hiccup_right_after_the_start_costs_no_minute_of_delay() {
        let mut p = Playback::new(1, 48_000, 1, 480, 10, 48 * 60);
        let mut second = |dry| {
            p.dry = dry;
            p.steer(0);
            p.lead.depth / 48
        };
        assert_eq!([second(9), second(3)], [22, 22], "the devices are still opening");
        assert_eq!(second(1), 32, "after that it counts");
        assert_eq!((0..10).map(|_| second(0)).last(), Some(22), "and is over ten seconds later");
        assert_eq!(second(1), 32);
        assert_eq!((0..59).map(|_| second(0)).last(), Some(32), "one while it runs has a minute");
        assert_eq!(second(0), 22);
    }

    #[test]
    fn an_output_that_rested_is_opening_again() {
        let mut p = Playback::new(1, 48_000, 1, 480, 10, 48 * 60);
        (0..60).for_each(|_| p.steer(0));
        (p.in_hand, p.dry) = (960, 1);
        p.rested();
        assert_eq!((p.in_hand, p.dry), (0, 0), "what it held is gone");
        p.dry = 1;
        p.steer(0);
        assert_eq!(p.lead.depth / 48, 22, "its first second counts no more than after a start");
    }

    #[test]
    fn a_sound_that_starts_while_the_output_is_low_waits_for_the_whole_lead() {
        let mut p = Playback::new(2, 48_000, 1, 480, 10, 48 * 60);
        let (mut held, mut now) = (0usize, 0u64);
        let mut wake = |p: &mut Playback, packets: [usize; 2]| {
            now += 10;
            held = held.saturating_sub(480);
            for (lane, n) in packets.into_iter().enumerate() {
                (0..n).for_each(|_| p.take_in(lane, now, &[0.1; 480]));
            }
            let space = p.space(now, 10.0, held, 48 * 60);
            p.mix_into(&mut vec![0.0; space], now, held);
            held += space;
        };
        (0..100).for_each(|_| wake(&mut p, [1, 0]));
        wake(&mut p, [0, 0]); // channel one's packet is a moment late: the output is a period low
        wake(&mut p, [2, 1]);
        assert!(!p.lanes[1].feed.primed, "with 12 ms in hand its next late packet would be a hole");
        wake(&mut p, [1, 1]);
        assert!(p.lanes[1].feed.primed, "one wake later it has the lead");
        let has = p.lanes[1].queued(&p.tuning) + p.in_hand;
        assert!((1526..=1536).contains(&has), "and all of its sound, less what easing read faster: {has} of 1536");
    }

    const TICK_MS: u64 = 10;
    const PACKET: usize = 480; // 10 ms of mono at 48 kHz

    /// A channel carrying a ramp (1, 2, 3, ...), so every sample that is played says where it came from.
    struct Rig {
        feed: Feed,
        tuning: Tuning,
        now_ms: u64,
        next: f32,
        played: Vec<f32>,
    }

    impl Rig {
        fn new() -> Rig {
            let feed = Feed::new(Arc::new(Mutex::new(VecDeque::new())), Arc::new(AtomicU64::new(0)));
            Rig { feed, tuning: Tuning { cushion: 48 * CUSHION_MS, slack: 48 * 2, frame: 1, per_ms: 48 }, now_ms: 0, next: 1.0, played: Vec::new() }
        }
        fn capture(&mut self, packets: usize) {
            let mut q = self.feed.queue.lock().unwrap();
            for _ in 0..packets * PACKET {
                q.push_back(self.next);
                self.next += 1.0;
            }
            self.feed.last_packet_ms.store(self.now_ms, Relaxed);
        }
        /// One playback callback, 10 ms later than the last.
        fn play(&mut self) {
            self.now_ms += TICK_MS;
            let mut data = vec![0.0; PACKET];
            self.feed.mix_into(&mut data, self.now_ms, self.now_ms % 1000 == 0, &self.tuning);
            self.played.extend(data);
        }
        fn delay_ms(&self) -> usize {
            self.feed.queue.lock().unwrap().len() / 48
        }
    }

    #[test]
    fn a_sound_that_starts_from_silence_is_never_cut() {
        let mut rig = Rig::new();
        for _ in 0..50 {
            rig.play(); // the channel has nothing to say
        }
        // Loopback wakes up with a burst: the first packets arrive together.
        rig.capture(2);
        for _ in 0..300 {
            rig.capture(1);
            rig.play();
        }
        let heard: Vec<f32> = rig.played.iter().copied().filter(|&s| s != 0.0).collect();
        assert_eq!(heard.first(), Some(&1.0), "the sound starts with its first sample");
        assert!(heard.windows(2).all(|w| w[1] > w[0] && w[1] - w[0] < 1.03), "nothing may be cut out of it: delay is eased out, a fraction of a sample at a time");
        assert_eq!(rig.feed.ease, 0.0, "three seconds in, the easing is over");
        let tail = &heard[heard.len() - 480..];
        assert!(tail.windows(2).all(|w| w[1] == w[0] + 1.0) && tail[0].fract() == 0.0, "and the samples are copied untouched again");
        assert!(rig.delay_ms() <= CUSHION_MS + 2, "and it runs at the cushion, not at whatever the burst left: {} ms", rig.delay_ms());
    }

    /// The two devices' clocks slide against each other, so now and then a playback wake finds no
    /// new packet: it arrives just after. That is not a gap, and the cushion it used up is eased
    /// back in, so the next one is not a gap either. This was the click every few minutes (2026-10-02).
    #[test]
    fn a_wake_without_a_packet_is_not_a_gap_and_the_cushion_is_rebuilt() {
        let mut rig = Rig::new();
        rig.capture(2);
        for _ in 0..400 {
            rig.capture(1);
            rig.play();
        }
        let began = rig.played.iter().position(|&s| s != 0.0).unwrap();
        for _ in 0..2 {
            rig.play(); // the packet for this wake comes a moment too late
            for _ in 0..400 {
                rig.capture(1);
                rig.play();
            }
            assert_eq!(rig.delay_ms(), CUSHION_MS, "four seconds later the cushion is whole again");
        }
        let heard = &rig.played[began..];
        assert_eq!(heard.iter().filter(|&&s| s == 0.0).count(), 0, "nothing ran dry");
        assert!(heard.windows(2).all(|w| w[1] > w[0] && w[1] - w[0] < 1.1), "and nothing was cut or repeated: it played a fraction slower for a moment");
    }

    /// What a game night looks like: capture packets that arrive a wake late, now and then. Nothing
    /// may be cut and nothing may run dry.
    #[test]
    fn jitter_is_absorbed_by_a_deeper_queue_never_by_cutting() {
        let mut rig = Rig::new();
        rig.capture(3);
        for i in 0..1200 {
            // Every 7th packet arrives one callback late, so playback sees a 10 ms hole once in a while.
            if i % 7 != 6 {
                rig.capture(1);
            } else {
                rig.play();
                rig.capture(2);
            }
            rig.play();
        }
        let heard: Vec<f32> = rig.played.iter().copied().filter(|&s| s != 0.0).collect();
        let cuts = heard.windows(2).filter(|w| w[1] - w[0] > 1.03).count();
        assert_eq!(cuts, 0, "audio was cut {cuts} times: the queue must deepen to cover the jitter instead");
        let began = rig.played.iter().position(|&s| s != 0.0).unwrap();
        let quiet = rig.played[began..].iter().filter(|&&s| s == 0.0).count();
        assert_eq!(quiet, 0, "the cushion covers a packet that is one wake late: nothing runs dry");
    }

    /// A capture stall (the thread held up, a busy PC) is heard once, as silence. The audio that
    /// then arrives late is played, not cut: cutting it would run the queue dry again on the next
    /// late packet, and that loop was a crackle once a second on a game night (2026-09-22). The
    /// delay it leaves behind eases out on its own once the next second shows it wasn't needed.
    #[test]
    fn a_dry_second_deepens_the_cushion_and_quiet_minutes_take_it_back() {
        const CUSHION_MAX_MS: usize = CUSHION_MS + 20;
        let mut cushion = Cushion::new(48, CUSHION_MS, CUSHION_MAX_MS);
        assert_eq!(cushion.after_second(0), 48 * CUSHION_MS);
        assert_eq!(cushion.after_second(2), 48 * (CUSHION_MS + CUSHION_STEP_MS), "one step per dry second");
        assert_eq!(cushion.after_second(1), 48 * CUSHION_MAX_MS);
        assert_eq!(cushion.after_second(5), 48 * CUSHION_MAX_MS, "never past the ceiling");
        for _ in 0..59 {
            assert_eq!(cushion.after_second(0), 48 * CUSHION_MAX_MS, "a quiet second alone changes nothing");
        }
        assert_eq!(cushion.after_second(0), 48 * (CUSHION_MAX_MS - CUSHION_STEP_MS), "a quiet minute takes one step back");
        for _ in 0..120 {
            cushion.after_second(0);
        }
        assert_eq!(cushion.after_second(0), 48 * CUSHION_MS, "and never below the base");
        // The feed builds a deeper cushion the way it rebuilds a used-up one: by reading slower for a while.
        let mut rig = Rig::new();
        rig.capture(3);
        for _ in 0..200 {
            rig.capture(1);
            rig.play();
        }
        rig.tuning.cushion = 48 * (CUSHION_MS + CUSHION_STEP_MS);
        for _ in 0..400 {
            rig.capture(1);
            rig.play();
        }
        assert_eq!(rig.delay_ms(), CUSHION_MS + CUSHION_STEP_MS, "four seconds later the feed runs at the deeper cushion");
    }

    #[test]
    fn a_capture_stall_is_one_gap_and_the_delay_eases_out() {
        let mut rig = Rig::new();
        rig.capture(3);
        for _ in 0..400 {
            rig.capture(1);
            rig.play();
        }
        let settled = rig.delay_ms();
        let before_stall = rig.played.len();
        for _ in 0..3 {
            rig.play(); // 30 ms with nothing from the capture side
        }
        rig.capture(3);
        for _ in 0..400 {
            rig.capture(1);
            rig.play();
        }
        let heard: Vec<f32> = rig.played[before_stall..].iter().copied().filter(|&s| s != 0.0).collect();
        // Steps of at most 1.02 (easing), plus f32 rounding on a ramp in the hundred thousands.
        assert!(heard.windows(2).all(|w| w[1] > w[0] && w[1] - w[0] < 1.1), "nothing may be cut after a stall");
        let silent = rig.played[before_stall..].iter().filter(|&&s| s == 0.0).count();
        assert!(silent > 0 && silent <= 3 * PACKET, "the stall itself is heard as silence, once: {silent} samples");
        assert!(rig.delay_ms() <= CUSHION_MS + 3, "four seconds later the delay the stall left has eased out (to the cushion plus the 2 ms slack): {} ms, was {settled} ms", rig.delay_ms());
    }
}
