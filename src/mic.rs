//! The microphone side: capture the real mic, clean it up, play it into a virtual cable's input
//! so that every app can pick the cable's output as its microphone. Same shape as `native.rs`,
//! pointed the other way: one thread, paced by the cable's render event, draining the mic's
//! capture on every wake. Noise suppression is RNNoise (`nnnoiseless`), 10 ms frames.

#![allow(unsafe_op_in_unsafe_fn)]

use crate::engine::{DeviceInfo, PeakMeter, PresetCell};
use crate::eq::{self, Eq};
use crate::native::{at_rate, device, enumerator, format_of, id_of, ramp, CAPTURE_BUFFER_HNS, ID_PREFIX};
use crate::spectrum::Tap;
use crate::wasapi::{join_pro_audio, Feed, Tuning};
use crate::level::Leveller;
use crate::voice::{MicCleaner, FRAME, RATE as RNNOISE_RATE};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use windows::core::{Interface, PCWSTR};
use windows::Win32::Devices::FunctionDiscovery::{PKEY_DeviceInterface_FriendlyName, PKEY_Device_FriendlyName};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::{CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

/// "Hear yourself" plays the cleaned-up voice on the user's own output. Its buffer is kept this
/// far ahead (three 10 ms periods); more than this much voice waiting for it is dropped.
const MONITOR_BUFFER_HNS: i64 = 1_000_000;
const CABLE_BUFFER_HNS: i64 = 400_000;
const MONITOR_AHEAD: u32 = 3 * 480;
const MONITOR_DROP: usize = 5 * 480;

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

    /// For the mic thread. Never blocks: a frame that arrives while the UI reads is skipped.
    fn tap(&self, mono: &[f32], rate: u32) {
        if self.analysing.load(Relaxed) {
            if let Ok(mut tap) = self.tap.try_lock() {
                tap.push(mono, 1, rate as f32);
            }
        }
    }
}

/// The mic stream ends when this is dropped.
pub struct Session {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// The microphones Windows has, in the same id form as the outputs.
pub fn mics() -> Result<Vec<DeviceInfo>, String> {
    unsafe {
        let all = enumerator()?.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE).map_err(|e| e.to_string())?;
        let mut found = Vec::new();
        for i in 0..all.GetCount().map_err(|e| e.to_string())? {
            let d = all.Item(i).map_err(|e| e.to_string())?;
            let id = id_of(&d)?;
            let name = d.OpenPropertyStore(STGM_READ).and_then(|s| s.GetValue(&PKEY_Device_FriendlyName)).map(|v| v.to_string()).unwrap_or_default();
            let Ok(client) = d.Activate::<IAudioClient>(CLSCTX_ALL, None) else { continue };
            let Ok((format, _)) = format_of(&client) else { continue };
            found.push(DeviceInfo { id: format!("{ID_PREFIX}{id}"), name, channels: format.channels as u16, sample_rate: format.rate, spatial: false });
        }
        Ok(found)
    }
}

/// Starts the mic: `from` is a microphone (or an output, whose loopback then stands in for one:
/// that is how the delay is measured), `into` the cable's input, `monitor` an output to also play
/// the voice on, so the user hears what the settings do. `on_lost` is called if the stream dies,
/// the way the output engine does it.
pub fn start(from: &str, into: &str, monitor: Option<&str>, settings: Arc<Settings>, on_lost: Box<dyn Fn() + Send + Sync>) -> Result<Session, String> {
    let (from, into, monitor) = (from.to_string(), into.to_string(), monitor.map(str::to_string));
    let stop = Arc::new(AtomicBool::new(false));
    let stopping = stop.clone();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let thread = std::thread::Builder::new()
        .name("mic".into())
        .spawn(move || {
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            match unsafe { open(&from, &into, monitor.as_deref()) } {
                Ok(running) => {
                    let _ = ready_tx.send(Ok(()));
                    if let Err(e) = unsafe { run(running, &settings, &stopping) } {
                        log::error!("mic session died: {e}");
                        on_lost();
                    }
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
        })
        .map_err(|e| e.to_string())?;
    ready_rx.recv().map_err(|_| "the mic thread ended before it started".to_string())??;
    Ok(Session { stop, thread: Some(thread) })
}

struct Running {
    capture: IAudioClient,
    reader: IAudioCaptureClient,
    in_ch: usize,
    render: IAudioClient,
    writer: IAudioRenderClient,
    event: HANDLE,
    out_size: u32,
    out_ch: usize,
    rate: u32,
    monitor: Option<Monitor>,
    /// The output it plays on, to come back to.
    monitor_id: Option<String>,
    /// The cable's other end, the microphone apps record from.
    virtual_mic: Option<IAudioEndpointVolume>,
}

/// The recording end of the cable `into` plays into: the capture endpoint of the same driver.
unsafe fn virtual_mic(into: &IMMDevice) -> Option<IAudioEndpointVolume> {
    let driver = |d: &IMMDevice| d.OpenPropertyStore(STGM_READ).and_then(|s| s.GetValue(&PKEY_DeviceInterface_FriendlyName)).map(|v| v.to_string()).ok();
    let ours = driver(into)?;
    let all = enumerator().ok()?.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE).ok()?;
    let d = (0..all.GetCount().ok()?).filter_map(|i| all.Item(i).ok()).find(|d| driver(d).as_deref() == Some(ours.as_str()))?;
    d.Activate(CLSCTX_ALL, None).ok()
}

/// Windows' level on the virtual mic cuts the voice after all our processing: Discord's automatic
/// gain control left it at 40 %, -14 dB (2026-12-18). The level belongs on the real mic, so the
/// virtual one is held at 0 dB. Says whether it had to be put back.
unsafe fn hold_at_unity(v: &IAudioEndpointVolume) -> bool {
    let low = v.GetMasterVolumeLevelScalar().is_ok_and(|s| s < 0.999) || v.GetMute().is_ok_and(|m| m.as_bool());
    if low {
        let _ = v.SetMasterVolumeLevelScalar(1.0, std::ptr::null());
        let _ = v.SetMute(false, std::ptr::null());
    }
    low
}

/// The user's own output, playing the voice back ("hear yourself").
struct Monitor {
    client: IAudioClient,
    writer: IAudioRenderClient,
    ch: usize,
    size: u32,
}

/// Whether Windows would open this microphone now. Nothing is recorded.
pub fn opens(id: &str) -> bool {
    unsafe { open_source(id).is_ok() }
}

/// The microphone, set up and not started. What goes wrong here starts with "mic: ": another microphone may work.
unsafe fn open_source(from: &str) -> Result<(IAudioClient, crate::native::Format), String> {
    let wrong = |e: String| format!("mic: {e}");
    let source = device(from).map_err(wrong)?;
    let capture: IAudioClient = source.Activate(CLSCTX_ALL, None).map_err(|e| wrong(e.to_string()))?;
    let (input, in_format) = format_of(&capture).map_err(wrong)?;
    // An output as the source: capture its loopback (the delay measurement plays a click into one).
    let flow = source.cast::<IMMEndpoint>().and_then(|e| e.GetDataFlow()).map_err(|e| wrong(e.to_string()))?;
    // RNNoise wants 48 kHz: Windows converts a mic that runs at another rate.
    let flags = if flow == eRender { AUDCLNT_STREAMFLAGS_LOOPBACK } else { 0 } | at_rate(&in_format, RNNOISE_RATE);
    capture.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, CAPTURE_BUFFER_HNS, 0, in_format.0, None).map_err(|e| wrong(e.to_string()))?;
    Ok((capture, input))
}

unsafe fn open(from: &str, into: &str, monitor: Option<&str>) -> Result<Running, String> {
    let (capture, input) = open_source(from)?;
    let cable = device(into)?;
    let render: IAudioClient = cable.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
    let virtual_mic = virtual_mic(&cable);
    let (output, out_format) = format_of(&render)?;
    let convert_out = at_rate(&out_format, RNNOISE_RATE); // a cable that runs at another rate
    let reader: IAudioCaptureClient = capture.GetService().map_err(|e| e.to_string())?;
    // 40 ms of room: the default (22 ms on VB-CABLE) cannot hold the three periods `run` keeps ahead.
    render.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK | convert_out, CABLE_BUFFER_HNS, 0, out_format.0, None).map_err(|e| format!("cable: {e}"))?;
    let event = CreateEventW(None, false, false, PCWSTR::null()).map_err(|e| e.to_string())?;
    render.SetEventHandle(event).map_err(|e| e.to_string())?;
    let writer: IAudioRenderClient = render.GetService().map_err(|e| e.to_string())?;
    let out_size = render.GetBufferSize().map_err(|e| e.to_string())?;
    // No monitor is not an error: the voice still reaches the cable.
    let monitor_id = monitor.map(String::from);
    let monitor = monitor.and_then(|id| match open_monitor(id) {
        Ok(m) => Some(m),
        Err(e) => {
            log::warn!("mic: not playing the voice back: {e}");
            None
        }
    });
    capture.Start().map_err(|e| e.to_string())?;
    render.Start().map_err(|e| e.to_string())?;
    log::info!("mic: {} ch at {} Hz -> cable {} ch, {} ms of mic room, {} ms of cable room{}", input.channels, input.rate, output.channels, capture.GetBufferSize().map_or(0, |f| f * 1000 / RNNOISE_RATE), out_size * 1000 / RNNOISE_RATE, if monitor.is_some() { ", played back" } else { "" });
    Ok(Running { capture, reader, in_ch: input.channels, render, writer, event, out_size, out_ch: output.channels, rate: RNNOISE_RATE, monitor, monitor_id, virtual_mic })
}

unsafe fn open_monitor(id: &str) -> Result<Monitor, String> {
    let client: IAudioClient = device(id)?.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
    let (info, format) = format_of(&client)?;
    let convert = at_rate(&format, RNNOISE_RATE);
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, convert, MONITOR_BUFFER_HNS, 0, format.0, None).map_err(|e| e.to_string())?;
    let writer: IAudioRenderClient = client.GetService().map_err(|e| e.to_string())?;
    let size = client.GetBufferSize().map_err(|e| e.to_string())?;
    client.Start().map_err(|e| e.to_string())?;
    Ok(Monitor { client, writer, ch: info.channels, size })
}

unsafe fn run(mut s: Running, settings: &Settings, stop: &AtomicBool) -> Result<(), String> {
    join_pro_audio();
    let started = Instant::now();
    let ms = |n: usize| s.rate as usize * s.out_ch * n / 1000;
    // No cushion in the queue: the device buffer is the cushion. It is kept three periods ahead,
    // and only what the queue holds is written, so a wake without a packet leaves it one period low
    // and the next wake, with two packets, fills it back up. Three, not two (2026-11-02): at two, one
    // missed packet left the cable with nothing in hand at the next wake, and a late wake after a
    // stall left it that way for the two seconds the stretch below took to pay the period back,
    // with every wake a gap waiting to happen. Below three periods for a whole second means the
    // mic's clock is slower than the cable's: the queue is then stretched over the difference.
    let tuning = Tuning { cushion: 0, slack: ms(2), frame: s.out_ch, per_ms: ms(1) };
    let last_packet_ms = Arc::new(AtomicU64::new(0));
    let queue = Arc::new(Mutex::new(VecDeque::with_capacity(ms(200))));
    let mut feed = Feed::new(queue.clone(), last_packet_ms.clone());
    let period = s.rate as usize / 100;
    let ahead = ((3 * period) as u32).min(s.out_size); // a cable that refused the bigger buffer is kept as full as it goes, not stretched for ever
    let window = ms(1000);
    let mut played = 0usize;
    let mut primed = false; // a write fills the device to three periods; until then nothing is written
    let mut ever_primed = false;
    // The least voice in hand after a write this second: the cable's buffer plus what waits in the
    // queue. One number, because a packet landing just after the cable's wake moves voice from the
    // one to the other without changing the sum (2026-11-13: the feed eased that "excess" out of the
    // queue on its own, the cable came up 10 ms short, the mic was stretched back, every 10-30 s).
    let mut least_lead = usize::MAX;
    let mut patience = Patience::default();
    let mut most_lead = 0usize; // and the most: one wake without a packet is not a second of being short
    let mut input = Input::default();
    let mut pending: Vec<f32> = Vec::with_capacity(FRAME * 4); // mono, waiting for a whole RNNoise frame
    let mut cleaner = MicCleaner::default();
    let mut heard = settings.gain(); // the volume last applied, to ramp from
    let mut leveller = Leveller::new(s.rate as f32, 1);
    let mut clean = [0f32; FRAME];
    let mut eq = Eq::new(&settings.eq.get(), s.rate as f64, 1);
    let mut monitor_q: Vec<f32> = Vec::new(); // mono, waiting for the monitor
    // Evidence for a voice that sounds wrong, once a second: packets the mic reported losing, and
    // wakes that found the cable's buffer empty (it played silence to Discord until this write).
    let (mut skipped, mut ran_dry) = (0u32, 0u32);
    let mut said_level = false;
    // A capture error is the microphone gone: the headset's base station dropping off USB for a
    // moment does it (2026-11-01). The session ends and the app starts it again every two seconds
    // until the mic is back; swallowed, Discord would hear silence until the user toggled the mic.
    let result = 'session: loop {
        if stop.load(Relaxed) {
            break Ok(());
        }
        if WaitForSingleObject(s.event, 1000) != WAIT_OBJECT_0 {
            if let Err(e) = s.render.GetCurrentPadding() {
                break Err(format!("cable: {e}"));
            }
            continue;
        }
        let now_ms = started.elapsed().as_millis() as u64;
        // Everything the mic has, as mono.
        loop {
            let next = match s.reader.GetNextPacketSize() {
                Ok(n) => n,
                Err(e) => break 'session Err(format!("mic: {e}")),
            };
            if next == 0 {
                break;
            }
            let (mut data, mut got, mut flags) = (std::ptr::null_mut::<u8>(), 0u32, 0u32);
            if let Err(e) = s.reader.GetBuffer(&mut data, &mut got, &mut flags, None, None) {
                break 'session Err(format!("mic: {e}"));
            }
            let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            if flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0 {
                skipped += 1;
            }
            let samples = std::slice::from_raw_parts(data as *const f32, got as usize * s.in_ch);
            let ch = if silent { 0 } else { input.pick(samples, s.in_ch, s.rate as usize) };
            pending.extend(samples.chunks_exact(s.in_ch).map(|f| if silent { 0.0 } else { crate::strip::sound(f[ch]) }));
            if let Err(e) = s.reader.ReleaseBuffer(got) {
                break 'session Err(format!("mic: {e}"));
            }
        }
        // Whole frames: the noise off, evened out, the mic's volume and EQ, then out to every cable channel.
        let (strength, even_out, gain) = (settings.strength(), settings.even_out(), settings.gain());
        if let Some(preset) = settings.eq.take_changed() {
            eq.retune(&preset);
        }
        let mut q = queue.lock().unwrap();
        let mut taken = 0;
        for frame in pending.chunks_exact(FRAME) {
            cleaner.process(frame, &mut clean, strength);
            leveller.process(&mut clean, even_out);
            if gain != 1.0 || heard != 1.0 {
                ramp(&mut clean, 1, heard, gain);
                heard = gain;
            }
            eq.process(&mut clean);
            eq::limit(&mut clean);
            settings.meter.feed(&clean);
            settings.tap(&clean, s.rate);
            q.extend(clean.iter().flat_map(|&x| std::iter::repeat_n(x, s.out_ch)));
            if s.monitor.is_some() {
                monitor_q.extend_from_slice(&clean);
            }
            taken += FRAME;
        }
        if taken > 0 {
            pending.drain(..taken);
            last_packet_ms.store(now_ms, Relaxed);
        }
        drop(q);

        let padding = match s.render.GetCurrentPadding() {
            Ok(p) => p,
            Err(e) => break Err(format!("cable: {e}")),
        };
        // Run dry: the mic held its packets back (the headset does, for ~280 ms, 2026-11-14). Writing
        // each packet as it comes leaves the cable with nothing in hand at every wake until the stretch
        // has paid three periods back, a second of broken voice after every hole. So the cable is
        // primed again instead: 30 ms more silence, then clean voice with the lead back.
        if primed && padding == 0 {
            ran_dry += 1;
            primed = false;
        }
        let ready = feed.ready(&tuning) as u32;
        if !primed && ready + 1 < ahead { // `ready` keeps a frame back; without the 1 this waited for a fourth packet
            continue;
        }
        if !primed && !ever_primed {
            (skipped, ran_dry) = (0, 0); // the first packet always says "discontinuity": nothing came before it
        }
        (primed, ever_primed) = (true, true);
        let space = (s.out_size - padding).min(ahead.saturating_sub(padding)).min(ready);
        if space == 0 {
            continue;
        }
        let buffer = match s.writer.GetBuffer(space) {
            Ok(b) => b,
            Err(e) => break Err(format!("cable: {e}")),
        };
        let data = std::slice::from_raw_parts_mut(buffer as *mut f32, space as usize * s.out_ch);
        data.fill(0.0);
        played += data.len();
        let second_over = played >= window;
        feed.mix_into(data, now_ms, false, &tuning); // the lead is steered here, not by the feed's own look at its queue
        let left = queue.lock().unwrap().len() / s.out_ch;
        let lead = (padding + space) as usize + left;
        (least_lead, most_lead) = (least_lead.min(lead), most_lead.max(lead));
        if second_over {
            played = 0;
            match patience.after_second(steer(least_lead, most_lead, ahead as usize, tuning.slack / s.out_ch, period)) {
                Steer::Stretch(n) => {
                    log::info!("mic: {} ms short of three periods all second: stretching the mic over it", n * 1000 / s.rate as usize);
                    feed.ease_by(-(n as isize));
                }
                Steer::Ease(n) => feed.ease_by(n as isize),
                Steer::Cut(n) => {
                    let n = n.min(left);
                    queue.lock().unwrap().drain(..n * s.out_ch);
                    log::info!("mic: dropped {} ms of voice that piled up behind a stall", n * 1000 / s.rate as usize);
                }
                Steer::Hold => {}
            }
            (least_lead, most_lead) = (usize::MAX, 0);
            // Headphones that dropped off USB for a moment are listened on again.
            if s.monitor.is_none() {
                s.monitor = s.monitor_id.as_deref().and_then(|id| open_monitor(id).ok());
            }
            if s.virtual_mic.as_ref().is_some_and(|v| hold_at_unity(v)) && !said_level {
                log::warn!("mic: something turned the virtual mic down in Windows (Discord's automatic gain control does); put back to 100 %, said once");
                said_level = true;
            }
            if skipped > 0 || ran_dry > 0 {
                log::warn!("mic: in the last second the microphone skipped {skipped} packet(s) and the cable had nothing in hand at {ran_dry} wake(s): a late wake there is a gap in the voice");
                (skipped, ran_dry) = (0, 0);
            }
        }
        if let Err(e) = s.writer.ReleaseBuffer(space, 0) {
            break Err(format!("cable: {e}"));
        }
        if s.monitor.as_ref().is_some_and(|m| !play_back(m, &mut monitor_q)) {
            s.monitor = None;
            monitor_q.clear();
        }
    };
    if let Some(m) = &s.monitor {
        let _ = m.client.Stop();
    }
    let _ = s.render.Stop();
    let _ = s.capture.Stop();
    let _ = CloseHandle(s.event);
    result
}

/// Writes what the monitor has room for, keeping its buffer MONITOR_AHEAD at most. The monitor runs
/// on its own clock: when it is slower, voice piles up and is dropped (ponytail: a drop every few
/// minutes instead of a resampler); when faster, a wake without voice leaves a short gap. False: the device is gone.
unsafe fn play_back(m: &Monitor, voice: &mut Vec<f32>) -> bool {
    let Ok(padding) = m.client.GetCurrentPadding() else { return false };
    let n = ((m.size - padding).min(MONITOR_AHEAD.saturating_sub(padding)) as usize).min(voice.len());
    if n > 0 {
        if let Ok(buffer) = m.writer.GetBuffer(n as u32) {
            let data = std::slice::from_raw_parts_mut(buffer as *mut f32, n * m.ch);
            for (frame, &x) in data.chunks_exact_mut(m.ch).zip(voice.iter()) {
                frame.fill(x);
            }
            let _ = m.writer.ReleaseBuffer(n as u32, 0);
        }
        voice.drain(..n);
    }
    if voice.len() > MONITOR_DROP {
        voice.clear();
    }
    true
}

/// Which input of an audio interface the voice is on: the first, unless nothing has come from it for a second while
/// something does from another. People plug their microphone into input 2 as well.
#[derive(Default)]
struct Input {
    at: usize,
    quiet: usize,
}

impl Input {
    fn pick(&mut self, samples: &[f32], channels: usize, rate: usize) -> usize {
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

#[derive(Debug, PartialEq)]
enum Steer {
    Hold,
    /// The lead fell short all second (mic clock slower, or a stall): read this many frames fewer.
    Stretch(usize),
    /// A little extra lead all second: read this many more.
    Ease(usize),
    /// A backlog after a stall: easing it out at 2 % would speed the voice up for seconds. Cut it;
    /// there was a gap there anyway.
    Cut(usize),
}

/// What to do with the least and the most lead (cable buffer plus queue, frames) seen over a second.
fn steer(least_lead: usize, most_lead: usize, ahead: usize, slack: usize, period: usize) -> Steer {
    if most_lead + slack < ahead {
        Steer::Stretch(ahead - most_lead)
    } else if least_lead > ahead + 3 * period {
        Steer::Cut(least_lead - ahead)
    } else if least_lead > ahead + slack {
        Steer::Ease(least_lead - ahead)
    } else {
        Steer::Hold
    }
}

/// How many seconds in a row of extra lead it takes before it is eased out.
const EXTRA_SECONDS: u32 = 30;

/// Extra lead for a second or two is the mic's packets sliding past the cable's wakes. Eased out at once, it was missing
/// at the next slide and stretched back in: 13,857 corrections in a month of log, for nothing (2026-12-27).
#[derive(Default)]
struct Patience {
    seconds: u32,
    /// The least extra in any of them: that much really wasn't needed.
    least: usize,
}

impl Patience {
    fn after_second(&mut self, steer: Steer) -> Steer {
        let Steer::Ease(extra) = steer else {
            *self = Patience::default();
            return steer;
        };
        self.least = if self.seconds == 0 { extra } else { self.least.min(extra) };
        self.seconds += 1;
        if self.seconds < EXTRA_SECONDS {
            return Steer::Hold;
        }
        Steer::Ease(std::mem::take(self).least)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_lead_is_eased_out_only_once_it_stays() {
        let mut patience = Patience::default();
        for _ in 0..3 {
            for _ in 0..EXTRA_SECONDS - 1 {
                assert_eq!(patience.after_second(Steer::Ease(480)), Steer::Hold);
            }
            assert_eq!(patience.after_second(Steer::Hold), Steer::Hold, "gone by itself: start over");
        }
        assert_eq!(patience.after_second(Steer::Ease(300)), Steer::Hold);
        for _ in 0..EXTRA_SECONDS - 2 {
            patience.after_second(Steer::Ease(480));
        }
        assert_eq!(patience.after_second(Steer::Ease(480)), Steer::Ease(300), "no more than was always there");
        assert_eq!(patience.after_second(Steer::Stretch(480)), Steer::Stretch(480), "too little is made up for at once");
        assert_eq!(patience.after_second(Steer::Cut(5000)), Steer::Cut(5000));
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

    #[test]
    fn the_lead_is_steered_from_one_number() {
        let (ahead, slack, period) = (1440, 96, 480);
        assert_eq!(steer(1440, 1440, ahead, slack, period), Steer::Hold);
        assert_eq!(steer(1400, 1440, ahead, slack, period), Steer::Hold, "inside the slack");
        assert_eq!(steer(960, 1440, ahead, slack, period), Steer::Hold, "one wake without a packet");
        assert_eq!(steer(960, 960, ahead, slack, period), Steer::Stretch(480), "a period short all second");
        assert_eq!(steer(1920, 1920, ahead, slack, period), Steer::Ease(480), "a period extra all second");
        assert_eq!(steer(1440 + 10_000, 1440 + 10_000, ahead, slack, period), Steer::Cut(10_000), "a backlog is cut, not played 2 % fast for seconds");
    }
}
