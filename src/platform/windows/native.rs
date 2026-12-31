//! The audio backend on WASAPI directly, without cpal. One thread per session: the render
//! endpoint's event wakes it every period, it drains every channel's loopback, runs the channel
//! EQ and volume, mixes, runs the output EQ and the limiter, and writes the render buffer. No
//! second thread and no hand-off between threads, which is where the cpal backend spent 12 to
//! 40 ms (`docs/roadmap.md`, the lowlat spike). Same `Feed` logic as the cpal backend for
//! priming and easing, so a sound that starts from silence is never cut.

#![allow(unsafe_op_in_unsafe_fn)] // whole functions are unsafe here, block by block would say nothing more

use crate::engine::{AudioBackend, ChannelDsp, DeviceInfo, Dsp, Mix, Source};
use crate::strip::{fit, ramp, Master, Strip};
use super::idle_for;
use super::wasapi::{join_pro_audio, Playback, SETTLED_AFTER_MS};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows::core::{implement, Owned, GUID, PCWSTR};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::*;
use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioEndpointVolumeCallback, IAudioEndpointVolumeCallback_Impl};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

/// How cpal spells a device id, and what the app has stored: "wasapi:" then Windows' own id.
pub(crate) const ID_PREFIX: &str = "wasapi:";
const IEEE_FLOAT: GUID = GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
const PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
/// 200 ms, in the 100 ns units WASAPI counts in.
pub(crate) const CAPTURE_BUFFER_HNS: i64 = 2_000_000;
/// The output holds two 10 ms periods after a wake, so it is empty about three after it.
const LATE_WAKE_MS: f64 = 30.0;
/// A wake later than this is the PC back from sleep.
const ASLEEP_MS: f64 = 5000.0;
/// Every endpoint seen so far runs 10 ms periods. A shorter one keeps this lead all the same: nobody has tried less.
const PERIOD_MS: usize = 10;
/// How much an output that is ours alone takes at a time. The driver may allow less; then there is less to be late in.
const DIRECT_HNS: i64 = 50_000;
/// An output that is ours alone and holds more than this is slower than a shared one. Measured 2026-12-31: 10 ms on a
/// monitor over HDMI, 105 on an Arctis Nova Pro Wireless and on Realtek speakers, whatever the buffer.
const HOARDS_MS: f64 = 25.0;
/// How long it is tried for that. Those two took their 105 ms at once.
const TRIAL: Duration = Duration::from_millis(200);
/// Nothing played and nobody touched the PC for this long: the output stops until one of the two changes.
const REST_AFTER: Duration = Duration::from_secs(300);
/// How often a resting session looks. The channels' devices have room for 200 ms, so nothing of a sound is lost.
const REST_LOOK_MS: u64 = 50;
/// Quieter than this (-120 dB) is no sound.
const NOTHING: f32 = 1e-6;
/// How often a volume is read although nothing said it changed, and how often if Windows won't tell us.
const VOLUME_CHECK_MS: u64 = 1000;
const VOLUME_POLL_MS: u64 = 50;
/// An output that was going and gave no sign for this many seconds has stopped.
const STOPPED_AFTER: u32 = 3;
/// One that never got going has longer: a Bluetooth headset or a receiver takes a while to wake up. `engine::CURED` is above it.
const NEVER_STARTED_AFTER: u32 = 6;
/// The channel whose device is the Windows default.
const MAIN: &str = "main";

pub struct Native;

/// The stream ends when this is dropped.
pub struct Session {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
    /// The channels' devices that didn't open.
    left_out: Vec<String>,
    /// Why the output isn't ours alone although the plan asks for it.
    not_direct: Option<String>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

pub(crate) struct Format {
    pub(crate) rate: u32,
    pub(crate) channels: usize,
}

/// The endpoint's mix format, if it is what shared mode gives everyone: float samples.
/// Memory Windows handed out with something in it, given back when we are done with it.
pub(crate) struct Handed<T>(pub *mut T);
impl<T> Drop for Handed<T> {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0 as *const std::ffi::c_void)) }
    }
}

pub(crate) unsafe fn id_of(device: &IMMDevice) -> Result<String, String> {
    let id = Handed(device.GetId().map_err(|e| e.to_string())?.0);
    PCWSTR(id.0).to_string().map_err(|e| e.to_string())
}

pub(crate) unsafe fn format_of(client: &IAudioClient) -> Result<(Format, Handed<WAVEFORMATEX>), String> {
    let owned = Handed(client.GetMixFormat().map_err(|e| e.to_string())?);
    let f = owned.0;
    let tag = (*f).wFormatTag;
    let float = tag == WAVE_FORMAT_IEEE_FLOAT || (tag == WAVE_FORMAT_EXTENSIBLE && std::ptr::read_unaligned(std::ptr::addr_of!((*(f as *const WAVEFORMATEXTENSIBLE)).SubFormat)) == IEEE_FLOAT);
    if !float || (*f).wBitsPerSample != 32 {
        return Err("the endpoint's shared-mode format is not 32-bit float".into());
    }
    Ok((Format { rate: (*f).nSamplesPerSec, channels: (*f).nChannels as usize }, owned))
}

/// Asks Windows to convert between `rate` and the endpoint's own when they differ: rewrites the
/// format to `rate` and returns the stream flags that make Windows resample. Many USB DACs and
/// headset mics run at 44.1 kHz; without this their channel or the mic was simply left out.
pub(crate) unsafe fn at_rate(format: &Handed<WAVEFORMATEX>, rate: u32) -> u32 {
    let f = format.0;
    if (*f).nSamplesPerSec == rate {
        return 0;
    }
    let block = (*f).nBlockAlign as u32;
    (*f).nSamplesPerSec = rate;
    (*f).nAvgBytesPerSec = rate * block;
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
}

pub(crate) fn enumerator() -> Result<IMMDeviceEnumerator, String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())
    }
}

pub(crate) fn device(id: &str) -> Result<IMMDevice, String> {
    let raw = id.strip_prefix(ID_PREFIX).unwrap_or(id);
    let wide: Vec<u16> = raw.encode_utf16().chain([0]).collect();
    unsafe { enumerator()?.GetDevice(PCWSTR(wide.as_ptr())).map_err(|e| format!("device {raw}: {e}")) }
}

impl AudioBackend for Native {
    type Session = Session;

    fn outputs(&self) -> Result<Vec<DeviceInfo>, String> {
        unsafe {
            let all = enumerator()?.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).map_err(|e| e.to_string())?;
            let mut found = Vec::new();
            for i in 0..all.GetCount().map_err(|e| e.to_string())? {
                let d = all.Item(i).map_err(|e| e.to_string())?;
                let id = id_of(&d)?;
                let name = d.OpenPropertyStore(STGM_READ).and_then(|s| s.GetValue(&PKEY_Device_FriendlyName)).map(|v| v.to_string()).unwrap_or_default();
                let Ok(client) = d.Activate::<IAudioClient>(CLSCTX_ALL, None) else { continue };
                let Ok((format, _)) = format_of(&client) else { continue };
                // A spatial renderer offers dynamic objects; with spatial sound off there are none.
                let spatial = d.Activate::<ISpatialAudioClient>(CLSCTX_ALL, None).and_then(|c| c.GetMaxDynamicObjectCount()).is_ok_and(|objects| objects > 0);
                found.push(DeviceInfo { id: format!("{ID_PREFIX}{id}"), name, channels: format.channels as u16, sample_rate: format.rate, spatial });
            }
            Ok(found)
        }
    }

    fn open(&self, mix: &Mix, dsp: Arc<Dsp>, on_lost: Box<dyn Fn() + Send + Sync>) -> Result<Session, String> {
        let mix = mix.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        // Everything WASAPI is created on the thread that will use it.
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("audio".into())
            .spawn(move || {
                let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
                match unsafe { start(&mix, &dsp) } {
                    Ok((session, left_out, not_direct)) => {
                        let _ = ready_tx.send(Ok((left_out, not_direct)));
                        if let Err(e) = unsafe { run(session, &dsp, &stopping) } {
                            log::error!("audio session died: {e}");
                            on_lost();
                        }
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let (left_out, not_direct) = ready_rx.recv().map_err(|_| "the audio thread ended before it started".to_string())??;
        Ok(Session { stop, thread: Some(thread), left_out, not_direct })
    }

    fn captures(&self, from: &str) -> bool {
        let look = || -> Result<(), String> {
            unsafe {
                let client: IAudioClient = device(from)?.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
                let (_, format) = format_of(&client)?;
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, CAPTURE_BUFFER_HNS, 0, format.0, None).map_err(|e| e.to_string())
            }
        };
        look().is_ok()
    }

    fn left_out(&self, session: &Session) -> Vec<String> {
        session.left_out.clone()
    }

    fn not_direct(&self, session: &Session) -> Option<String> {
        session.not_direct.clone()
    }
}

struct Capture {
    channel: String,
    client: IAudioClient,
    reader: IAudioCaptureClient,
    in_ch: usize,
    strip: Strip,
    dsp: Arc<ChannelDsp>,
    scratch: Vec<f32>,
    woke_ms: u64,
    /// The device position the next packet starts at, if nothing is lost in between.
    next_position: u64,
    /// Silence played into the channel's own device for as long as we capture it (see `keep_awake`).
    awake: Option<(IAudioClient, IAudioRenderClient, u32)>,
    /// The channel device's own volume and mute in Windows. Loopback hands us the sound before
    /// Windows applies them, so muting "FreeSeries" or turning it down did nothing until we did.
    windows_volume: Option<WindowsVolume>,
    /// The gain last applied, ours and Windows' together, to ramp from on a change instead of clicking.
    heard: f32,
    /// When something other than silence last came in.
    sound_ms: u64,
}

/// The gain Windows would apply for this endpoint: 0 when muted or at the bottom of the slider. `None`: it doesn't say.
unsafe fn windows_gain(v: &IAudioEndpointVolume) -> Option<f32> {
    if v.GetMute().is_ok_and(|m| m.as_bool()) || v.GetMasterVolumeLevelScalar().is_ok_and(|s| s <= 0.0) {
        return Some(0.0);
    }
    v.GetMasterVolumeLevel().ok().map(|db| 10f32.powf(db / 20.0))
}

/// Windows calls this, on a thread of its own, when someone moves the slider or mutes.
#[implement(IAudioEndpointVolumeCallback)]
struct VolumeChanged(Arc<AtomicBool>);

impl IAudioEndpointVolumeCallback_Impl for VolumeChanged_Impl {
    fn OnNotify(&self, _: *mut AUDIO_VOLUME_NOTIFICATION_DATA) -> windows::core::Result<()> {
        self.0.store(true, Relaxed);
        Ok(())
    }
}

/// A channel device's volume in Windows. Reading it is three calls into the Windows audio service, each of
/// which the audio thread waits for: at every wake that was 900 a second. So it is read when it changed.
struct WindowsVolume {
    endpoint: IAudioEndpointVolume,
    /// `None`: Windows doesn't tell us, and it is polled.
    callback: Option<IAudioEndpointVolumeCallback>,
    changed: Arc<AtomicBool>,
    read_ms: u64,
    gain: f32,
}

impl WindowsVolume {
    unsafe fn follow(endpoint: IAudioEndpointVolume) -> WindowsVolume {
        let changed = Arc::new(AtomicBool::new(false));
        let callback: IAudioEndpointVolumeCallback = VolumeChanged(changed.clone()).into();
        // First the callback, then the first look: a change in between is seen.
        let callback = match endpoint.RegisterControlChangeNotify(&callback) {
            Ok(()) => Some(callback),
            Err(e) => {
                log::warn!("Windows doesn't say when a volume changes, looking every {VOLUME_POLL_MS} ms: {e}");
                None
            }
        };
        let gain = windows_gain(&endpoint).unwrap_or(1.0);
        WindowsVolume { endpoint, callback, changed, read_ms: 0, gain }
    }

    unsafe fn gain(&mut self, now_ms: u64) -> f32 {
        let every = if self.callback.is_some() { VOLUME_CHECK_MS } else { VOLUME_POLL_MS };
        if self.changed.swap(false, Relaxed) || now_ms.saturating_sub(self.read_ms) >= every {
            (self.read_ms, self.gain) = (now_ms, windows_gain(&self.endpoint).unwrap_or(self.gain));
        }
        self.gain
    }
}

impl Drop for WindowsVolume {
    fn drop(&mut self) {
        if let Some(callback) = &self.callback {
            let _ = unsafe { self.endpoint.UnregisterControlChangeNotify(callback) };
        }
    }
}

/// A stream opening or closing on an idle FreeSeries device (a notification sound, a Discord call
/// starting) stalled all of Windows audio for a moment: our loopback, the mic, the cable
/// (2026-11-16: every system sound, cold, three of three; with a silent stream held open, none of
/// three). So the device is never idle: we play silence into it while we capture it.
unsafe fn keep_awake(from: &IMMDevice) -> Result<(IAudioClient, IAudioRenderClient, u32), String> {
    let client: IAudioClient = from.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
    let (_, format) = format_of(&client)?;
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 1_000_000, 0, format.0, None).map_err(|e| e.to_string())?;
    let writer: IAudioRenderClient = client.GetService().map_err(|e| e.to_string())?;
    let size = client.GetBufferSize().map_err(|e| e.to_string())?;
    client.Start().map_err(|e| e.to_string())?;
    Ok((client, writer, size))
}

/// Tops the silent stream up; it holds 100 ms, and we come by every 10.
unsafe fn top_up((client, writer, size): &(IAudioClient, IAudioRenderClient, u32)) {
    let free = size - client.GetCurrentPadding().unwrap_or(*size);
    if free > 0 && writer.GetBuffer(free).is_ok() {
        let _ = writer.ReleaseBuffer(free, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32);
    }
}

/// An output nobody else plays on, and what Windows' own engine did for it until now.
struct Direct {
    wire: Wire,
    /// Its volume in Windows, where the device doesn't turn itself down: without this it would play at full level.
    volume: Option<WindowsVolume>,
    heard: f32,
    mix: Vec<f32>,
    /// Set on the output already: it takes only one.
    event: Option<Owned<HANDLE>>,
}

/// The samples a device takes when there is no Windows in between.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Wire {
    Float,
    /// 24 bits at the top of 32.
    Int24In32,
    Int24,
    Int16,
}

impl Wire {
    /// The best first.
    const ALL: [Wire; 4] = [Wire::Float, Wire::Int24In32, Wire::Int24, Wire::Int16];

    /// Bits a sample takes, and how many of them count.
    fn bits(self) -> (u16, u16) {
        match self {
            Wire::Float => (32, 32),
            Wire::Int24In32 => (32, 24),
            Wire::Int24 => (24, 24),
            Wire::Int16 => (16, 16),
        }
    }

    fn format(self, rate: u32, channels: u16, mask: u32) -> WAVEFORMATEXTENSIBLE {
        let (bits, valid) = self.bits();
        let block = channels * bits / 8;
        WAVEFORMATEXTENSIBLE {
            Format: WAVEFORMATEX { wFormatTag: WAVE_FORMAT_EXTENSIBLE, nChannels: channels, nSamplesPerSec: rate, nAvgBytesPerSec: rate * block as u32, nBlockAlign: block, wBitsPerSample: bits, cbSize: 22 },
            Samples: WAVEFORMATEXTENSIBLE_0 { wValidBitsPerSample: valid },
            dwChannelMask: mask,
            SubFormat: if self == Wire::Float { IEEE_FLOAT } else { PCM },
        }
    }

    fn write(self, mix: &[f32], out: &mut [u8]) {
        let whole = |x: f32, most: f32| (x.clamp(-1.0, 1.0) * most).round() as i32;
        match self {
            Wire::Float => out.chunks_exact_mut(4).zip(mix).for_each(|(o, x)| o.copy_from_slice(&x.to_le_bytes())),
            Wire::Int24In32 => out.chunks_exact_mut(4).zip(mix).for_each(|(o, x)| o.copy_from_slice(&(whole(*x, 8_388_607.0) << 8).to_le_bytes())),
            Wire::Int24 => out.chunks_exact_mut(3).zip(mix).for_each(|(o, x)| o.copy_from_slice(&whole(*x, 8_388_607.0).to_le_bytes()[..3])),
            Wire::Int16 => out.chunks_exact_mut(2).zip(mix).for_each(|(o, x)| o.copy_from_slice(&(whole(*x, 32_767.0) as i16).to_le_bytes())),
        }
    }
}

/// Takes the output for us alone, at the channels' rate. Nothing else can play there until it is closed.
unsafe fn take(to: &IMMDevice, rate: u32, channels: usize, mask: u32) -> Result<(IAudioClient, Direct), String> {
    let mut client: IAudioClient = to.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
    let fits = |f: &WAVEFORMATEXTENSIBLE| client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, std::ptr::from_ref(f).cast(), None).is_ok();
    let wire = Wire::ALL.into_iter().find(|w| fits(&w.format(rate, channels as u16, mask))).ok_or_else(|| format!("it doesn't take {rate} Hz on {channels} channels directly"))?;
    let format = wire.format(rate, channels as u16, mask);
    let format: *const WAVEFORMATEX = std::ptr::from_ref(&format).cast();
    let mut least = 0i64;
    client.GetDevicePeriod(None, Some(&mut least)).map_err(|e| e.to_string())?;
    let mut period = least.max(DIRECT_HNS);
    let mut open = client.Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, period, period, format, None);
    if open.as_ref().is_err_and(|e| e.code() == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED) {
        // The refused one knows the size that fits; a fresh one takes it.
        period = (10_000_000.0 * client.GetBufferSize().map_err(|e| e.to_string())? as f64 / rate as f64 + 0.5) as i64;
        client = to.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        open = client.Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, period, period, format, None);
    }
    open.map_err(|e| match e.code() {
        AUDCLNT_E_DEVICE_IN_USE => "another app is playing on it directly".to_string(),
        AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED => "Windows is set not to let apps take it over".to_string(),
        _ => e.to_string(),
    })?;
    // Windows' engine applied the volume so far. A device that can't do it itself would now play at full level, into someone's ears.
    let endpoint: IAudioEndpointVolume = to.Activate(CLSCTX_ALL, None).map_err(|e| format!("its volume can't be read: {e}"))?;
    let does_it_itself = endpoint.QueryHardwareSupport().is_ok_and(|s| s & ENDPOINT_HARDWARE_SUPPORT_VOLUME != 0 && s & ENDPOINT_HARDWARE_SUPPORT_MUTE != 0);
    let volume = (!does_it_itself).then(|| WindowsVolume::follow(endpoint));
    let event = Owned::new(CreateEventW(None, false, false, PCWSTR::null()).map_err(|e| e.to_string())?);
    client.SetEventHandle(*event).map_err(|e| e.to_string())?;
    worth_it(holds_ms(&client, *event, rate).map_err(|e| e.to_string())?)?;
    log::info!("output: ours alone, {wire:?} at {rate} Hz, {:.1} ms at a time, its volume is {}", period as f64 / 10_000.0, if does_it_itself { "its own" } else { "applied here" });
    Ok((client, Direct { heard: volume.as_ref().map_or(1.0, |v| v.gain), volume, wire, mix: Vec::new(), event: Some(event) }))
}

/// How much sound the output takes before it plays any, tried with silence. It is empty and stopped again afterwards.
unsafe fn holds_ms(client: &IAudioClient, event: HANDLE, rate: u32) -> windows::core::Result<f64> {
    let writer: IAudioRenderClient = client.GetService()?;
    let clock: IAudioClock = client.GetService()?;
    let size = client.GetBufferSize()?;
    let mut written = size as u64;
    begin(client, &writer, Some(size))?;
    let started = Instant::now();
    while started.elapsed() < TRIAL && WaitForSingleObject(event, 1000) == WAIT_OBJECT_0 {
        writer.GetBuffer(size)?;
        writer.ReleaseBuffer(size, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)?;
        written += size as u64;
    }
    let mut played = 0;
    clock.GetPosition(&mut played, None)?;
    let held = written as f64 / rate as f64 - played as f64 / clock.GetFrequency()?.max(1) as f64;
    client.Stop()?;
    client.Reset()?;
    Ok(held * 1000.0)
}

fn worth_it(holds_ms: f64) -> Result<(), String> {
    log::info!("output: it holds {holds_ms:.0} ms when it is ours alone");
    if holds_ms <= HOARDS_MS { Ok(()) } else { Err(format!("this device would add {holds_ms:.0} ms of its own, more than sharing it costs")) }
}

/// Whether to stop the output: nothing to play, and nobody there to miss it. Windows won't put a PC to sleep while a stream
/// runs, and a wireless headset keeps its radio on for one. Not for silence alone: some receivers and HDMI screens swallow the
/// start of a sound that wakes them.
fn may_rest(silent: Duration, away: Duration, probing: bool) -> bool {
    !probing && silent >= REST_AFTER && away >= REST_AFTER
}

struct Running {
    /// Set when the output is ours alone.
    direct: Option<Direct>,
    render: IAudioClient,
    writer: IAudioRenderClient,
    event: Owned<HANDLE>,
    out_size: u32,
    out_ch: usize,
    rate: u32,
    captures: Vec<Capture>,
    master: Master,
    /// Its lanes are the captures, in the same order.
    playback: Playback,
}

/// How often the endpoint's engine runs, in 100 ns units, and never less than `PERIOD_MS`.
unsafe fn period_hns(client: &IAudioClient) -> usize {
    let mut hns = 0i64;
    let _ = client.GetDevicePeriod(Some(&mut hns), None);
    (hns.max(0) as usize).max(PERIOD_MS * 10_000)
}

/// Whether to end a session whose output gave no sign for `seconds` although it reports no error (`went`: it did before): opening it
/// again may bring it back. One that stays silent every time is the engine's to give up (`engine::TRIES`): the next
/// output gets the audio, or the user is told. Sleep doesn't count, Windows stops the wait's clock for it.
fn stopped(seconds: u32, went: bool) -> bool {
    seconds >= if went { STOPPED_AFTER } else { NEVER_STARTED_AFTER }
}

/// Opens one channel for capture, not started yet. Also: how often its device runs, in whole ms.
unsafe fn capture(source: &Source, dsp: &Dsp, rate: u32, out_ch: usize) -> Result<(Capture, usize), String> {
    let from = device(&source.from)?;
    let client: IAudioClient = from.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
    let (input, in_format) = format_of(&client)?;
    // One device set to another rate than the rest in Windows: Windows converts it, or it is left out.
    let convert = at_rate(&in_format, rate);
    if convert != 0 {
        log::info!("channel {}: runs at {} Hz, converted to {rate} Hz", source.channel, input.rate);
    }
    // The default buffer holds two packets. Three are waiting whenever our wake comes a little late at the
    // wrong moment, and the third is lost. Room costs no delay: it is only used when we are late.
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | convert, CAPTURE_BUFFER_HNS, 0, in_format.0, None).map_err(|e| e.to_string())?;
    let reader: IAudioCaptureClient = client.GetService().map_err(|e| e.to_string())?;
    let channel = dsp.channel(&source.channel);
    let awake = keep_awake(&from).map_err(|e| log::warn!("channel {}: not kept awake, a sound starting on it may stall audio: {e}", source.channel)).ok();
    let windows_volume = from.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None).map_err(|e| log::warn!("channel {}: Windows' volume for it is not followed: {e}", source.channel)).ok();
    let windows_volume = windows_volume.map(|v| WindowsVolume::follow(v));
    let room = client.GetBufferSize().unwrap_or(0) as usize * 1000 / rate as usize;
    log::info!("channel {}: {} ch -> {out_ch} ch at {rate} Hz (native, room for {room} ms of capture)", source.channel, input.channels);
    let period = period_hns(&client).div_ceil(10_000);
    let capture = Capture {
        heard: windows_volume.as_ref().map_or(1.0, |v| v.gain) * channel.volume(),
        windows_volume,
        awake,
        channel: source.channel.clone(),
        strip: Strip::new(channel.clone(), rate, out_ch),
        woke_ms: 0,
        sound_ms: 0,
        next_position: 0,
        client,
        reader,
        in_ch: input.channels,
        dsp: channel,
        scratch: Vec::new(),
    };
    Ok((capture, period))
}

/// Whether Windows has this device switched on and there.
unsafe fn is_active(id: &str) -> bool {
    device(id).is_ok_and(|d| d.GetState().is_ok_and(|state| state == DEVICE_STATE_ACTIVE))
}

/// The session, the channels' devices it does without, and why the output isn't ours alone if it should be.
unsafe fn start(mix: &Mix, dsp: &Arc<Dsp>) -> Result<(Running, Vec<String>, Option<String>), String> {
    let to = device(&mix.to)?;
    let mut render: IAudioClient = to.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
    let (out, out_format) = format_of(&render)?;
    // Everything runs at the channels' rate (the virtual device's); the output is converted to it.
    let first = mix.sources.iter().find_map(|s| device(&s.from).ok()?.Activate::<IAudioClient>(CLSCTX_ALL, None).ok().and_then(|c| format_of(&c).ok()));
    let (rate, out_ch) = (first.map_or(out.rate, |(f, _)| f.rate), out.channels);
    let out_period = period_hns(&render);
    let mut period = out_period.div_ceil(10_000); // whole ms

    // The output before the channels: one that refuses costs the session that is playing nothing.
    let mask = if out.channels == 1 { 4 } else if (*out_format.0).wFormatTag == WAVE_FORMAT_EXTENSIBLE { std::ptr::read_unaligned(std::ptr::addr_of!((*(out_format.0 as *const WAVEFORMATEXTENSIBLE)).dwChannelMask)) } else { 3 };
    let (mut direct, mut not_direct) = (None, None);
    if mix.direct {
        match take(&to, rate, out_ch, mask) {
            Ok((client, d)) => (render, direct) = (client, Some(d)),
            Err(e) => {
                log::warn!("output: shared with the other apps, it can't be ours alone: {e}");
                not_direct = Some(e);
            }
        }
    }
    if direct.is_none() {
        let convert = at_rate(&out_format, rate);
        if convert != 0 {
            log::info!("output runs at {} Hz: Windows converts from {rate} Hz", out.rate);
        }
        // Room for the deepest lead (60 ms; the default is 22). Room is not delay: only the lead is ever filled.
        let flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | convert;
        let room_hns = (Playback::deepest_ms(period) + 8) as i64 * 10_000;
        if let Err(e) = render.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, room_hns, 0, out_format.0, None) {
            log::info!("output: no room for {} ms ({e}), taking what it gives", room_hns / 10_000);
            render = to.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?; // a client that failed once is not asked again
            render.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, out_format.0, None).map_err(|e| format!("output: {e}"))?;
        }
    }

    let (mut captures, mut left_out) = (Vec::new(), Vec::new());
    // Main is what most sound goes to, and its volume in Windows holds for everything: without it the rest would play at
    // full volume. If it is there it is restarting, and the engine tries the whole session again in a moment.
    let mut leave_out = |source: &Source, e: String| {
        if source.channel == MAIN && is_active(&source.from) {
            return Err(format!("channel {MAIN}: {e}"));
        }
        log::warn!("channel {}: it doesn't open, leaving it out: {e}", source.channel);
        left_out.push(source.from.clone());
        Ok(())
    };
    let mut opened = Vec::new();
    for source in &mix.sources {
        match capture(source, dsp, rate, out_ch) {
            Ok((capture, runs_every)) => {
                period = period.max(runs_every);
                opened.push((capture, source));
            }
            Err(e) => leave_out(source, e)?,
        }
    }

    let event = match direct.as_mut().and_then(|d| d.event.take()) {
        Some(event) => event,
        None => {
            let event = Owned::new(CreateEventW(None, false, false, PCWSTR::null()).map_err(|e| e.to_string())?);
            render.SetEventHandle(*event).map_err(|e| e.to_string())?;
            event
        }
    };
    let writer: IAudioRenderClient = render.GetService().map_err(|e| e.to_string())?;
    let out_size = render.GetBufferSize().map_err(|e| e.to_string())?;
    let master = Master::new(dsp, rate, out_ch);
    // All at once, and last: what they hold when the output starts is delay.
    for (capture, source) in opened {
        match capture.client.Start() {
            Ok(()) => captures.push(capture),
            Err(e) => leave_out(source, e.to_string())?,
        }
    }
    if captures.is_empty() {
        return Err("none of the FreeSeries audio devices can be captured".into());
    }
    let playback = if direct.is_some() {
        Playback::direct(captures.len(), rate as usize, out_ch, out_size as usize, period)
    } else {
        Playback::new(captures.len(), rate as usize, out_ch, (rate as usize * out_period).div_ceil(10_000_000), period, out_size as usize)
    };
    begin(&render, &writer, direct.is_some().then_some(out_size)).map_err(|e| e.to_string())?;
    Ok((Running { direct, render, writer, event, out_size, out_ch, rate, captures, master, playback }, left_out, not_direct))
}

/// Starts the output. `whole`: it is ours alone, and wants its first helping before that.
unsafe fn begin(render: &IAudioClient, writer: &IAudioRenderClient, whole: Option<u32>) -> windows::core::Result<()> {
    if let Some(frames) = whole {
        writer.GetBuffer(frames)?;
        writer.ReleaseBuffer(frames, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)?;
    }
    render.Start()
}

/// Drains everything the device has for channel `lane` into its queue. `windows` is the gain Windows' own
/// volumes ask for: the channel's, times Main's.
unsafe fn drain(c: &mut Capture, playback: &mut Playback, lane: usize, dsp: &Dsp, out_ch: usize, now_ms: u64, wake_gap_ms: f64, windows: f32) -> windows::core::Result<()> {
    loop {
        if c.reader.GetNextPacketSize()? == 0 {
            return Ok(());
        }
        let (mut data, mut got, mut flags, mut position) = (std::ptr::null_mut::<u8>(), 0u32, 0u32, 0u64);
        c.reader.GetBuffer(&mut data, &mut got, &mut flags, Some(&mut position), None)?;
        let waking = playback.lanes[lane].silent(now_ms);
        if waking {
            c.woke_ms = now_ms;
        }
        if flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0 && !waking && now_ms - c.woke_ms >= SETTLED_AFTER_MS {
            // Frames the device counted that never reached us. None: Windows' own engine hiccuped upstream.
            let lost = position.saturating_sub(c.next_position);
            log::warn!("{} capture glitch: {lost} frames lost; this wake came {wake_gap_ms:.0} ms after the one before", c.channel);
        }
        c.next_position = position + got as u64;
        let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
        let samples = std::slice::from_raw_parts(data as *const f32, got as usize * c.in_ch);
        c.scratch.clear();
        for frame in samples.chunks_exact(c.in_ch) {
            if silent {
                c.scratch.extend(std::iter::repeat_n(0.0, out_ch));
            } else {
                c.scratch.extend(fit(frame, out_ch));
            }
        }
        if c.scratch.iter().any(|x| x.abs() > NOTHING) {
            c.sound_ms = now_ms;
        }
        c.strip.process(&mut c.scratch, dsp, waking);
        let gain = windows * c.dsp.volume();
        if gain != 1.0 || c.heard != 1.0 {
            ramp(&mut c.scratch, out_ch, c.heard, gain);
            c.heard = gain;
        }
        c.dsp.meter.feed(&c.scratch);
        playback.take_in(lane, now_ms, &c.scratch);
        c.reader.ReleaseBuffer(got)?;
    }
}

/// Windows' volume for Main, which holds for every channel. While Main is left out: the last one it had.
unsafe fn master_gain(captures: &mut [Capture], dsp: &Dsp, now_ms: u64) -> f32 {
    if let Some(v) = captures.iter_mut().find(|c| c.channel == MAIN).and_then(|c| c.windows_volume.as_mut()) {
        dsp.main_volume.set(v.gain(now_ms));
    }
    dsp.main_volume.get()
}

/// Stops the output and the silent streams until there is something to play or somebody is back.
unsafe fn rest(s: &mut Running, dsp: &Arc<Dsp>, stop: &AtomicBool, started: &Instant) -> Result<(), String> {
    log::info!("nothing plays and nobody is there: the output rests");
    let wrong = |e: windows::core::Error| format!("output: {e}");
    s.render.Stop().map_err(wrong)?;
    s.captures.iter().filter_map(|c| c.awake.as_ref()).for_each(|(silence, ..)| drop(silence.Stop()));
    let before = started.elapsed().as_millis() as u64;
    let mut last = before;
    let why = loop {
        std::thread::sleep(Duration::from_millis(REST_LOOK_MS));
        if stop.load(Relaxed) {
            return Ok(());
        }
        s.render.GetCurrentPadding().map_err(wrong)?; // is it still there?
        let now_ms = started.elapsed().as_millis() as u64;
        let master = master_gain(&mut s.captures, dsp, now_ms);
        for (lane, c) in s.captures.iter_mut().enumerate() {
            let own = if c.channel == MAIN { 1.0 } else { c.windows_volume.as_mut().map_or(1.0, |v| v.gain(now_ms)) };
            drain(c, &mut s.playback, lane, dsp, s.out_ch, now_ms, (now_ms - last) as f64, own * master).map_err(|e| format!("{} capture: {e}", c.channel))?;
        }
        last = now_ms;
        if s.captures.iter().any(|c| c.sound_ms > before) {
            break "something plays";
        }
        if idle_for() < REST_AFTER || dsp.probing() {
            break "somebody is back";
        }
    };
    s.captures.iter().filter_map(|c| c.awake.as_ref()).for_each(|(silence, ..)| drop(silence.Start()));
    s.render.Reset().map_err(wrong)?;
    begin(&s.render, &s.writer, s.direct.is_some().then_some(s.out_size)).map_err(wrong)?;
    s.playback.rested();
    log::info!("{why}: the output goes on after {} s", (last - before) / 1000);
    Ok(())
}

unsafe fn run(mut s: Running, dsp: &Arc<Dsp>, stop: &AtomicBool) -> Result<(), String> {
    join_pro_audio();
    let started = Instant::now();
    let mut stats = (u32::MAX, 0u32, 0u64, 0u32); // padding at wake: min, max, sum, count, over the first seconds
    let (mut last_wake, mut late) = (Instant::now(), (0u32, 0f64)); // late wakes this second: how many, the worst
    let (mut seconds_without, mut went) = (0u32, false); // since the output's last event, and whether there was one
    // From the first sample on at Main's volume, not on the way down to it.
    let master = master_gain(&mut s.captures, dsp, 0);
    s.captures.iter_mut().filter(|c| c.channel != MAIN).for_each(|c| c.heard *= master);
    let late_ms = if s.direct.is_some() { 2000.0 * s.out_size as f64 / s.rate as f64 } else { LATE_WAKE_MS };
    let mut looked_ms = 0; // whether it may rest is asked once a second
    let result = loop {
        if stop.load(Relaxed) {
            break Ok(());
        }
        let now_ms = started.elapsed().as_millis() as u64;
        if now_ms - looked_ms >= 1000 {
            looked_ms = now_ms;
            let silent = |c: &[Capture], now_ms: u64| Duration::from_millis(now_ms - c.iter().map(|c| c.sound_ms).max().unwrap_or(0));
            if may_rest(silent(&s.captures, now_ms), idle_for(), dsp.probing()) {
                if let Err(e) = rest(&mut s, dsp, stop, &started) {
                    break Err(e);
                }
                (last_wake, looked_ms) = (Instant::now(), started.elapsed().as_millis() as u64);
                continue;
            }
        }
        if WaitForSingleObject(*s.event, 1000) != WAIT_OBJECT_0 {
            // A second without the render event: is the device gone?
            if let Err(e) = s.render.GetCurrentPadding() {
                break Err(format!("output: {e}"));
            }
            seconds_without += 1;
            if stopped(seconds_without, went) {
                break Err(format!("output: no sign of it for {seconds_without} s, and no error"));
            }
            continue;
        }
        (seconds_without, went) = (0, true);
        let now_ms = started.elapsed().as_millis() as u64;
        let gap_ms = last_wake.elapsed().as_secs_f64() * 1000.0;
        last_wake = Instant::now();
        if gap_ms > late_ms && gap_ms < ASLEEP_MS {
            late = (late.0 + 1, late.1.max(gap_ms));
        }
        for a in s.captures.iter().filter_map(|c| c.awake.as_ref()) {
            top_up(a);
        }
        // Main is the Windows default, so it is what the volume keys, the taskbar slider and mute move, and
        // they are expected to move everything you hear.
        // ponytail: Main is assumed to be the Windows default (FreeSeries makes it so); follow the actual default if users move it.
        let master = master_gain(&mut s.captures, dsp, now_ms);
        let playback = &mut s.playback;
        if let Some(e) = s.captures.iter_mut().enumerate().find_map(|(lane, c)| {
            let own = if c.channel == MAIN { 1.0 } else { c.windows_volume.as_mut().map_or(1.0, |v| v.gain(now_ms)) };
            drain(c, playback, lane, dsp, s.out_ch, now_ms, gap_ms, own * master).err().map(|e| format!("{} capture: {e}", c.channel))
        }) {
            break Err(e);
        }

        let padding = match s.render.GetCurrentPadding() {
            Ok(_) if s.direct.is_some() => s.out_size, // the half it plays while we fill the other
            Ok(p) => p,
            Err(e) => break Err(format!("output: {e}")),
        };
        if stats.3 < 500 && s.direct.is_none() {
            stats = (stats.0.min(padding), stats.1.max(padding), stats.2 + padding as u64, stats.3 + 1);
            if stats.3 == 500 {
                log::info!("output buffer {} frames; at wake the device still held {}..{} frames, {} on average", s.out_size, stats.0, stats.1, stats.2 / 500);
            }
        }
        let space = s.playback.space(now_ms, gap_ms, padding as usize, s.out_size as usize) as u32;
        if space == 0 {
            continue;
        }
        let buffer = match s.writer.GetBuffer(space) {
            Ok(b) => b,
            Err(e) => break Err(format!("output: {e}")),
        };
        let samples = space as usize * s.out_ch;
        let data = match &mut s.direct {
            Some(d) => {
                d.mix.resize(samples, 0.0);
                d.mix.as_mut_slice()
            }
            None => std::slice::from_raw_parts_mut(buffer as *mut f32, samples),
        };
        data.fill(0.0);
        if s.playback.mix_into(data, now_ms, padding as usize) {
            // The device plays out what it holds while it waits for us: a wake this late is a hole in the sound,
            // whoever held it up (a stalled USB controller, a PC too busy to run this thread).
            if late.0 > 0 {
                log::warn!("the output woke the engine late {} times in the last second, worst {:.0} ms after the wake before", late.0, late.1);
            }
            late = (0, 0.0);
        }
        s.master.process(data, dsp);
        if let Some(d) = &mut s.direct {
            if let Some(v) = &mut d.volume {
                let gain = v.gain(now_ms);
                ramp(&mut d.mix, s.out_ch, d.heard, gain);
                d.heard = gain;
            }
            d.wire.write(&d.mix, std::slice::from_raw_parts_mut(buffer, samples * d.wire.bits().0 as usize / 8));
        }
        if let Err(e) = s.writer.ReleaseBuffer(space, 0) {
            break Err(format!("output: {e}"));
        }
    };
    let _ = s.render.Stop();
    for c in &s.captures {
        let _ = c.client.Stop();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Asked for by hand: no device is opened.
    #[test]
    fn a_volume_change_sets_the_flag() {
        let changed = Arc::new(AtomicBool::new(false));
        let callback: IAudioEndpointVolumeCallback = VolumeChanged(changed.clone()).into();
        unsafe { callback.OnNotify(std::ptr::null_mut()).unwrap() };
        assert!(changed.load(Relaxed));
    }

    #[test]
    fn an_output_that_hoards_sound_is_shared() {
        assert!(worth_it(10.0).is_ok(), "a monitor over HDMI");
        assert!(worth_it(105.0).is_err_and(|e| e.contains("105 ms")), "an Arctis Nova Pro Wireless");
    }

    #[test]
    fn it_rests_only_when_it_is_silent_and_nobody_is_there() {
        let (long, short) = (REST_AFTER, REST_AFTER / 2);
        assert!(may_rest(long, long, false));
        assert!(!may_rest(short, long, false), "music with nobody at the keyboard");
        assert!(!may_rest(long, short, false), "somebody reads");
        assert!(!may_rest(long, long, true), "the ear test");
    }

    #[test]
    fn a_devices_own_samples_are_right_and_never_wrap() {
        let mix = [0.0, 1.0, -1.0, 0.5, 1.5];
        let write = |w: Wire| {
            let mut out = vec![0u8; mix.len() * w.bits().0 as usize / 8];
            w.write(&mix, &mut out);
            out
        };
        assert_eq!(write(Wire::Int16).chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect::<Vec<_>>(), [0, 32767, -32767, 16384, 32767]);
        assert_eq!(write(Wire::Int24).chunks(3).map(|b| i32::from_le_bytes([0, b[0], b[1], b[2]]) >> 8).collect::<Vec<_>>(), [0, 8388607, -8388607, 4194304, 8388607]);
        assert_eq!(write(Wire::Int24In32).chunks(4).map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]) >> 8).collect::<Vec<_>>(), [0, 8388607, -8388607, 4194304, 8388607]);
        assert_eq!(write(Wire::Float).chunks(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect::<Vec<_>>(), mix);
    }

    #[test]
    fn an_output_that_stops_is_opened_again() {
        assert!(!stopped(2, true), "a pause");
        assert!(stopped(3, true));
        assert!(!stopped(5, false) && stopped(6, false), "one that never made a sound gets longer, and then the engine counts the tries");
    }

    #[test]
    fn a_volume_change_ramps_across_the_packet_and_ends_on_the_new_level() {
        let mut s = vec![1.0f32; 8]; // 4 stereo frames
        ramp(&mut s, 2, 1.0, 0.0);
        assert_eq!(s, [0.75, 0.75, 0.5, 0.5, 0.25, 0.25, 0.0, 0.0]);
        let mut s = vec![1.0f32; 4];
        ramp(&mut s, 2, 0.5, 0.5);
        assert_eq!(s, [0.5; 4]);
    }
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use std::sync::atomic::AtomicU32;
    use windows::core::{GUID as G, Result as R, Ref, BOOL};
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume_Impl;
    use windows::Win32::System::Threading::SetEvent;
    #[implement(IAudioClient)]
    struct Client;
    impl IAudioClient_Impl for Client_Impl {
        fn Initialize(&self, _: AUDCLNT_SHAREMODE, _: u32, _: i64, _: i64, _: *const WAVEFORMATEX, _: *const G) -> R<()> { Ok(()) }
        fn GetBufferSize(&self) -> R<u32> { Ok(4800) }
        fn GetStreamLatency(&self) -> R<i64> { Ok(0) }
        fn GetCurrentPadding(&self) -> R<u32> { Ok(0) }
        fn IsFormatSupported(&self, _: AUDCLNT_SHAREMODE, _: *const WAVEFORMATEX, _: *mut *mut WAVEFORMATEX) -> windows::core::HRESULT { windows::core::HRESULT(0) }
        fn GetMixFormat(&self) -> R<*mut WAVEFORMATEX> { Err(windows::core::Error::empty()) }
        fn GetDevicePeriod(&self, _: *mut i64, _: *mut i64) -> R<()> { Ok(()) }
        fn Start(&self) -> R<()> { Ok(()) }
        fn Stop(&self) -> R<()> { Ok(()) }
        fn Reset(&self) -> R<()> { Ok(()) }
        fn SetEventHandle(&self, _: HANDLE) -> R<()> { Ok(()) }
        fn GetService(&self, _: *const G, _: *mut *mut std::ffi::c_void) -> R<()> { Ok(()) }
    }
    /// 10 ms at `level` at every other look.
    #[implement(IAudioCaptureClient)]
    struct Loopback(Vec<f32>, AtomicBool);
    impl IAudioCaptureClient_Impl for Loopback_Impl {
        fn GetBuffer(&self, data: *mut *mut u8, got: *mut u32, flags: *mut u32, pos: *mut u64, _: *mut u64) -> R<()> {
            unsafe { *data = self.0.as_ptr() as *mut u8; *got = 480; *flags = 0; if !pos.is_null() { *pos = 0; } }
            Ok(())
        }
        fn ReleaseBuffer(&self, _: u32) -> R<()> { Ok(()) }
        fn GetNextPacketSize(&self) -> R<u32> { Ok(if self.1.fetch_xor(true, Relaxed) { 0 } else { 480 }) }
    }
    #[implement(IAudioRenderClient)]
    struct Speaker(std::cell::UnsafeCell<Vec<f32>>, Arc<AtomicU32>, Arc<AtomicU32>, Arc<AtomicU32>);
    impl IAudioRenderClient_Impl for Speaker_Impl {
        fn GetBuffer(&self, _: u32) -> R<*mut u8> { Ok(unsafe { (*self.0.get()).as_mut_ptr() as *mut u8 }) }
        fn ReleaseBuffer(&self, n: u32, _: u32) -> R<()> {
            let peak = unsafe { &(&(*self.0.get()))[..n as usize * 2] }.iter().fold(0f32, |a, x| a.max(x.abs()));
            self.1.store(peak.to_bits(), Relaxed); // the last one
            self.3.fetch_max(peak.to_bits(), Relaxed);
            self.2.fetch_add(1, Relaxed);
            Ok(())
        }
    }
    #[implement(IAudioEndpointVolume)]
    struct Volume(f32);
    impl IAudioEndpointVolume_Impl for Volume_Impl {
        fn RegisterControlChangeNotify(&self, _: Ref<IAudioEndpointVolumeCallback>) -> R<()> { Ok(()) }
        fn UnregisterControlChangeNotify(&self, _: Ref<IAudioEndpointVolumeCallback>) -> R<()> { Ok(()) }
        fn GetChannelCount(&self) -> R<u32> { Ok(2) }
        fn SetMasterVolumeLevel(&self, _: f32, _: *const G) -> R<()> { Ok(()) }
        fn SetMasterVolumeLevelScalar(&self, _: f32, _: *const G) -> R<()> { Ok(()) }
        fn GetMasterVolumeLevel(&self) -> R<f32> { Ok(self.0) }
        fn GetMasterVolumeLevelScalar(&self) -> R<f32> { Ok(0.5) }
        fn SetChannelVolumeLevel(&self, _: u32, _: f32, _: *const G) -> R<()> { Ok(()) }
        fn SetChannelVolumeLevelScalar(&self, _: u32, _: f32, _: *const G) -> R<()> { Ok(()) }
        fn GetChannelVolumeLevel(&self, _: u32) -> R<f32> { Ok(0.0) }
        fn GetChannelVolumeLevelScalar(&self, _: u32) -> R<f32> { Ok(1.0) }
        fn SetMute(&self, _: BOOL, _: *const G) -> R<()> { Ok(()) }
        fn GetMute(&self) -> R<BOOL> { Ok(false.into()) }
        fn GetVolumeStepInfo(&self, _: *mut u32, _: *mut u32) -> R<()> { Ok(()) }
        fn VolumeStepUp(&self, _: *const G) -> R<()> { Ok(()) }
        fn VolumeStepDown(&self, _: *const G) -> R<()> { Ok(()) }
        fn QueryHardwareSupport(&self) -> R<u32> { Ok(0) }
        fn GetVolumeRange(&self, _: *mut f32, _: *mut f32, _: *mut f32) -> R<()> { Ok(()) }
    }
    /// Runs the real loop on `channels` (name, level, Windows volume in dB). The peak at the output at the end, and the loudest.
    fn play(dsp: &Arc<Dsp>, channels: &'static [(&'static str, f32, f32)]) -> (f32, f32) {
        let (last, writes, loudest, stop) = (Arc::new(AtomicU32::new(0)), Arc::new(AtomicU32::new(0)), Arc::new(AtomicU32::new(0)), Arc::new(AtomicBool::new(false)));
        let event = unsafe { CreateEventW(None, false, false, PCWSTR::null()).unwrap() };
        let raw = event.0 as usize;
        let (dsp, l, w, m, st) = (dsp.clone(), last.clone(), writes, loudest.clone(), stop.clone());
        let t = std::thread::spawn(move || unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let captures: Vec<Capture> = channels.iter().map(|&(name, level, db)| {
                let v = WindowsVolume::follow(Volume(db).into());
                let c = dsp.channel(name);
                Capture { heard: v.gain, windows_volume: Some(v), awake: None, channel: name.into(), strip: Strip::new(c.clone(), 48000, 2), woke_ms: 0, sound_ms: 0, next_position: 0,
                    client: Client.into(), reader: Loopback(vec![level; 960], AtomicBool::new(false)).into(), in_ch: 2, dsp: c, scratch: Vec::new() }
            }).collect();
            let playback = Playback::new(captures.len(), 48000, 2, 480, 10, 4800);
            let s = Running { direct: None, rate: 48000, render: Client.into(), writer: Speaker(std::cell::UnsafeCell::new(vec![0.0; 9600]), l, w, m).into(), event: Owned::new(HANDLE(raw as *mut _)), out_size: 4800, out_ch: 2, captures, master: Master::new(&dsp, 48000, 2), playback };
            run(s, &dsp, &st)
        });
        for _ in 0..25 {
            let _ = unsafe { SetEvent(HANDLE(raw as *mut _)) };
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        stop.store(true, Relaxed);
        t.join().unwrap().unwrap();
        (f32::from_bits(last.load(Relaxed)), f32::from_bits(loudest.load(Relaxed)))
    }

    /// The volume keys move Main's device. With that one switched off a call must not jump to full volume.
    #[test]
    fn the_other_channels_keep_mains_volume_when_it_is_left_out() {
        let dsp = Arc::new(Dsp::default());
        let (with, loudest) = play(&dsp, &[("main", 0.0, -20.0), ("chat", 0.5, 0.0)]);
        assert!((with - 0.05).abs() < 0.005, "{with}");
        assert!(loudest < 0.06, "and it starts there: {loudest}");
        let (without, loudest) = play(&dsp, &[("chat", 0.5, 0.0)]); // what `start` builds when Main's device is off
        assert!((without - with).abs() < 0.005 && loudest < 0.06, "{without}, at most {loudest}, after {with}");
    }
}
