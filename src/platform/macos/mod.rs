//! macOS. No driver and no virtual device: a process tap (macOS 14.4) hands us what an app plays and keeps it from the
//! speakers while we listen. `taps.rs` plays them, `apps.rs` says which app is on which channel, `mic.rs` is the voice.
//!
//! What is here: Core Audio's property calls, and the two objects every stream needs.

#![allow(unsafe_op_in_unsafe_fn)]

pub mod apps;
mod idle;
pub mod mic;
pub mod permission;
pub mod taps;
pub mod watch;

pub use apps::MacRouting as Routing;
pub use idle::idle_for;
pub use taps::{Native, Native as Devices, look as wake};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_core_audio::*;
use objc2_core_audio_types::{AudioBuffer, AudioBufferList, AudioTimeStamp};
use objc2_core_foundation::{CFDictionary, CFRetained, CFString};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString};
use std::ffi::{CStr, c_void};
use std::ptr::{NonNull, null, null_mut};

pub(crate) const SYSTEM: AudioObjectID = kAudioObjectSystemObject as AudioObjectID;
/// What the devices we make for ourselves are called in their UID, so that no list of ours shows them.
const OWN_UID: &str = "dev.freeseries.";

pub(crate) fn address(selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress { mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain }
}

pub(crate) fn check(status: i32, doing: &str) -> Result<(), String> {
    if status == 0 {
        return Ok(());
    }
    // Core Audio's codes are four letters more often than numbers.
    let letters = status.to_be_bytes();
    let code = if letters.iter().all(|b| b.is_ascii_graphic()) { String::from_utf8_lossy(&letters).into_owned() } else { status.to_string() };
    Err(format!("{doing}: Core Audio says {code}"))
}

/// A property that is one plain value. `T` must be what Core Audio documents for it.
pub(crate) unsafe fn get<T: Copy>(object: AudioObjectID, selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope) -> Option<T> {
    let (mut value, mut size) = (std::mem::MaybeUninit::<T>::uninit(), size_of::<T>() as u32);
    let status = AudioObjectGetPropertyData(object, NonNull::from(&address(selector, scope)), 0, null(), NonNull::from(&mut size), NonNull::new_unchecked(value.as_mut_ptr().cast()));
    (status == 0 && size as usize == size_of::<T>()).then(|| value.assume_init())
}

/// A property that is a list of plain values.
pub(crate) unsafe fn list<T: Copy>(object: AudioObjectID, selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope) -> Result<Vec<T>, String> {
    let at = address(selector, scope);
    let mut size = 0u32;
    check(AudioObjectGetPropertyDataSize(object, NonNull::from(&at), 0, null(), NonNull::from(&mut size)), "listing")?;
    let mut values = Vec::<T>::with_capacity(size as usize / size_of::<T>());
    if size > 0 {
        check(AudioObjectGetPropertyData(object, NonNull::from(&at), 0, null(), NonNull::from(&mut size), NonNull::new_unchecked(values.as_mut_ptr().cast())), "listing")?;
        values.set_len(size as usize / size_of::<T>()); // it can only have become shorter
    }
    Ok(values)
}

pub(crate) unsafe fn text(object: AudioObjectID, selector: AudioObjectPropertySelector) -> Option<String> {
    let string: *mut CFString = get(object, selector, kAudioObjectPropertyScopeGlobal)?;
    Some(CFRetained::from_raw(NonNull::new(string)?).to_string()) // ours to release
}

pub(crate) unsafe fn rate_of(device: AudioObjectID) -> Option<u32> {
    get::<f64>(device, kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal).map(|r| r.round() as u32)
}

/// How many channels each stream of a device has, on its input or its output side. No streams: none.
pub(crate) unsafe fn streams(device: AudioObjectID, scope: AudioObjectPropertyScope) -> Vec<usize> {
    // An `AudioBufferList` as long as it says, read into memory aligned for its pointers.
    let Ok(raw) = list::<u64>(device, kAudioDevicePropertyStreamConfiguration, scope) else { return Vec::new() };
    if raw.is_empty() {
        return Vec::new();
    }
    buffers(raw.as_ptr().cast()).iter().map(|b| b.mNumberChannels as usize).collect()
}

/// The buffers behind an `AudioBufferList`, whose length C can't say.
pub(crate) unsafe fn buffers<'a>(list: *const AudioBufferList) -> &'a [AudioBuffer] {
    std::slice::from_raw_parts((&raw const (*list).mBuffers).cast(), (*list).mNumberBuffers as usize)
}

/// A buffer's samples. The HAL hands out interleaved 32-bit float whatever the hardware takes.
pub(crate) unsafe fn samples<'a>(buffer: &AudioBuffer) -> &'a mut [f32] {
    if buffer.mData.is_null() {
        return &mut [];
    }
    std::slice::from_raw_parts_mut(buffer.mData.cast(), buffer.mDataByteSize as usize / size_of::<f32>())
}

/// A device by the id we give out, which is its UID.
pub(crate) fn device(uid: &str) -> Option<AudioObjectID> {
    unsafe { list::<AudioObjectID>(SYSTEM, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal).ok()?.into_iter().find(|&d| text(d, kAudioDevicePropertyDeviceUID).as_deref() == Some(uid)) }
}

/// macOS has one device per interface with every collection in it: the one opened for commands brings the events too.
pub(crate) fn hid_path(info: &hidapi::DeviceInfo) -> String {
    format!("mi_{:02}&col01", info.interface_number())
}

/// The devices with an output or an input side, but for our own.
pub(crate) fn devices(scope: AudioObjectPropertyScope) -> Result<Vec<crate::engine::DeviceInfo>, String> {
    unsafe {
        let all: Vec<AudioObjectID> = list(SYSTEM, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal)?;
        Ok(all
            .into_iter()
            .filter_map(|d| {
                let channels: usize = streams(d, scope).iter().sum();
                let id = text(d, kAudioDevicePropertyDeviceUID)?;
                let hidden = get::<u32>(d, kAudioDevicePropertyIsHidden, kAudioObjectPropertyScopeGlobal) == Some(1);
                if channels == 0 || hidden || id.starts_with(OWN_UID) {
                    return None;
                }
                Some(crate::engine::DeviceInfo { id, name: text(d, kAudioObjectPropertyName)?, channels: channels as u16, sample_rate: rate_of(d)?, spatial: false })
            })
            .collect())
    }
}

/// Core Audio's composition dictionaries.
type Entry<'a> = (&'a CStr, Retained<AnyObject>);
pub(crate) fn dictionary(entries: &[Entry]) -> Retained<NSDictionary<NSString, AnyObject>> {
    let keys: Vec<_> = entries.iter().map(|(key, _)| NSString::from_str(key.to_str().unwrap())).collect();
    let values: Vec<_> = entries.iter().map(|(_, value)| value.clone()).collect();
    NSDictionary::from_retained_objects(&keys.iter().map(|k| &**k).collect::<Vec<_>>(), &values)
}
pub(crate) fn string(text: &str) -> Retained<AnyObject> {
    NSString::from_str(text).into_super().into_super()
}
pub(crate) fn number(n: i32) -> Retained<AnyObject> {
    NSNumber::new_i32(n).into_super().into_super().into_super()
}
pub(crate) fn array(items: Vec<Retained<NSDictionary<NSString, AnyObject>>>) -> Retained<AnyObject> {
    NSArray::from_retained_slice(&items).into_super().into_super()
}

/// Several devices and taps as one, on one clock, that only this process sees. Gone when dropped.
pub(crate) struct Aggregate(pub(crate) AudioObjectID);

impl Aggregate {
    /// The first of `devices` is the clock; the others and the `taps` (by UID) are resampled to it.
    /// `waits`: once started it runs only from the first sound in a tap on. Until then the Mac may go to sleep.
    pub(crate) fn new(name: &str, clock: &str, devices: &[&str], taps: &[String], waits: bool) -> Result<Aggregate, String> {
        static MADE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let uid = format!("{OWN_UID}{name}.{}.{}", std::process::id(), MADE.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let drifts = |uid: &str| number((uid != clock) as i32);
        let what = dictionary(&[
            (kAudioAggregateDeviceUIDKey, string(&uid)),
            (kAudioAggregateDeviceNameKey, string("FreeSeries")),
            (kAudioAggregateDeviceIsPrivateKey, number(1)),
            (kAudioAggregateDeviceTapAutoStartKey, number(waits as i32)),
            (kAudioAggregateDeviceMainSubDeviceKey, string(clock)),
            (kAudioAggregateDeviceSubDeviceListKey, array(devices.iter().map(|d| dictionary(&[(kAudioSubDeviceUIDKey, string(d)), (kAudioSubDeviceDriftCompensationKey, drifts(d))])).collect())),
            (kAudioAggregateDeviceTapListKey, array(taps.iter().map(|t| dictionary(&[(kAudioSubTapUIDKey, string(t)), (kAudioSubTapDriftCompensationKey, number(1))])).collect())),
        ]);
        let mut id = 0;
        // NSDictionary and CFDictionary are the same object.
        let what: &CFDictionary = unsafe { &*(&raw const *what).cast() };
        check(unsafe { AudioHardwareCreateAggregateDevice(what, NonNull::from(&mut id)) }, "putting the devices together")?;
        Ok(Aggregate(id))
    }
}

impl Drop for Aggregate {
    fn drop(&mut self) {
        unsafe { AudioHardwareDestroyAggregateDevice(self.0) };
    }
}

/// What a device calls every period: what came in, and what is to go out (silence until it is written).
pub(crate) type Callback = Box<dyn FnMut(&[AudioBuffer], &[AudioBuffer]) + Send>;

/// A callback on a device. Stopped when dropped: from then on it isn't running and won't be called.
pub(crate) struct Io {
    device: AudioObjectID,
    proc: AudioDeviceIOProcID,
    callback: *mut Callback,
}

// The callback is only touched by the device's thread, and freed after that has let go of it.
unsafe impl Send for Io {}

unsafe extern "C-unwind" fn called(_: AudioObjectID, _: NonNull<AudioTimeStamp>, input: NonNull<AudioBufferList>, _: NonNull<AudioTimeStamp>, output: NonNull<AudioBufferList>, _: NonNull<AudioTimeStamp>, callback: *mut c_void) -> i32 {
    (*callback.cast::<Callback>())(buffers(input.as_ptr()), buffers(output.as_ptr()));
    0
}

impl Io {
    pub(crate) fn new(device: AudioObjectID, callback: Callback) -> Result<Io, String> {
        let mut io = Io { device, proc: None, callback: Box::into_raw(Box::new(callback)) };
        check(unsafe { AudioDeviceCreateIOProcID(device, Some(called), io.callback.cast(), NonNull::from(&mut io.proc)) }, "listening to the device")?;
        Ok(io)
    }

    pub(crate) fn start(&self) -> Result<(), String> {
        check(unsafe { AudioDeviceStart(self.device, self.proc) }, "starting the device")
    }
}

impl Drop for Io {
    fn drop(&mut self) {
        unsafe {
            if self.proc.is_some() {
                AudioDeviceStop(self.device, self.proc);
                AudioDeviceDestroyIOProcID(self.device, self.proc); // returns once a running call has ended
            }
            drop(Box::from_raw(self.callback));
        }
    }
}

type Told = Box<dyn Fn() + Send + Sync>;

/// Calls `told`, on a thread of Core Audio's own, when one of the properties changes. Until dropped.
pub(crate) struct Listener {
    at: Vec<(AudioObjectID, AudioObjectPropertyAddress)>,
    told: *mut Told,
}

unsafe impl Send for Listener {}
unsafe impl Sync for Listener {}

unsafe extern "C-unwind" fn changed(_: AudioObjectID, _: u32, _: NonNull<AudioObjectPropertyAddress>, told: *mut c_void) -> i32 {
    (*told.cast::<Told>())();
    0
}

impl Listener {
    pub(crate) fn new(at: &[(AudioObjectID, AudioObjectPropertySelector)], told: impl Fn() + Send + Sync + 'static) -> Result<Listener, String> {
        let mut listener = Listener { at: Vec::new(), told: Box::into_raw(Box::new(Box::new(told))) };
        for &(object, selector) in at {
            let address = address(selector, kAudioObjectPropertyScopeGlobal);
            check(unsafe { AudioObjectAddPropertyListener(object, NonNull::from(&address), Some(changed), listener.told.cast()) }, "watching the devices")?;
            listener.at.push((object, address));
        }
        Ok(listener)
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        for (object, address) in &self.at {
            unsafe { AudioObjectRemovePropertyListener(*object, NonNull::from(address), Some(changed), self.told.cast()) };
        }
        // `told` is leaked on purpose, a few bytes per session: Core Audio doesn't say that a call already on its way has ended.
        let _: *mut Told = std::mem::replace(&mut self.told, null_mut());
    }
}

/// Why a session's thread wakes up before its second is over.
pub(crate) enum Wake {
    Stop,
    /// A process, a device or an app's channel is not what it was.
    Look,
}

/// What `follow` is to do after a look.
#[derive(Debug, PartialEq)]
pub(crate) enum Next {
    /// `calls`: whether the device should be calling at all.
    Go { calls: bool },
    /// This session is over, and nothing is wrong with it.
    End,
}

/// Follows a running session until it is told to stop (`Ok(true)`), `look` ends it (`Ok(false)`) or it is no good any
/// more. `calls` counts what the device asked for. A `rate` or a device that changed ends it too: it is opened again as
/// things are then. `look` has its turn after every wake, and once a second.
pub(crate) fn follow(wakes: &std::sync::mpsc::Receiver<Wake>, calls: &std::sync::atomic::AtomicU64, aggregate: &Aggregate, rate: u32, devices: &[(&str, AudioObjectID)], gives_up: impl Fn(u32, bool) -> bool, mut look: impl FnMut() -> Next) -> Result<bool, String> {
    use std::sync::mpsc::RecvTimeoutError;
    use std::time::{Duration, Instant};
    let layout = |d: AudioObjectID| unsafe { (streams(d, kAudioObjectPropertyScopeInput), streams(d, kAudioObjectPropertyScopeOutput)) };
    let before: Vec<_> = devices.iter().map(|(_, d)| layout(*d)).collect();
    // Seconds without a call, whether there was one before, and the count at the last look.
    let (mut without, mut went, mut last, mut expected) = (0, false, 0, false);
    let mut second = Instant::now() + Duration::from_secs(1);
    loop {
        match wakes.recv_timeout(second.saturating_duration_since(Instant::now())) {
            Ok(Wake::Stop) | Err(RecvTimeoutError::Disconnected) => return Ok(true),
            Ok(Wake::Look) => {}
            Err(RecvTimeoutError::Timeout) => {
                second = Instant::now() + Duration::from_secs(1);
                let now = calls.load(std::sync::atomic::Ordering::Relaxed);
                (without, went, last) = match (now == last, expected) {
                    (false, _) => (0, true, now),
                    (true, true) => (without + 1, went, now),
                    (true, false) => (0, false, now),
                };
                if gives_up(without, went) {
                    return Err(format!("no sign of the device for {without} s, and no error"));
                }
            }
        }
        for ((what, d), before) in devices.iter().zip(&before) {
            if unsafe { get::<u32>(*d, kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal) } != Some(1) {
                return Err(format!("{what}: the device is gone"));
            }
            if layout(*d) != *before {
                return Err(format!("{what}: its channels changed"));
            }
        }
        let now = unsafe { rate_of(aggregate.0) };
        if now != Some(rate) {
            return Err(format!("the sample rate changed from {rate} to {}", now.unwrap_or(0)));
        }
        match look() {
            Next::Go { calls } => expected = calls,
            Next::End => return Ok(false),
        }
    }
}
