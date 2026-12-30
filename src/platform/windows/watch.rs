//! `IMMNotificationClient`: Windows calls it on a thread of its own. And waking from sleep, after which any device can be another one.

use super::native::enumerator;
use windows::Win32::Foundation::PROPERTYKEY;
use std::ffi::c_void;
use std::sync::Arc;
use windows::Win32::Foundation::{HANDLE, WIN32_ERROR};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Power::{PowerRegisterSuspendResumeNotification, PowerUnregisterSuspendResumeNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, HPOWERNOTIFY};
use windows::Win32::UI::WindowsAndMessaging::{DEVICE_NOTIFY_CALLBACK, PBT_APMRESUMEAUTOMATIC};
use windows::core::{PCWSTR, Result, implement};

type Changed = Arc<dyn Fn() + Send + Sync>;

#[implement(IMMNotificationClient)]
struct Listener(Changed);

impl IMMNotificationClient_Impl for Listener_Impl {
    fn OnDeviceStateChanged(&self, _: &PCWSTR, _: DEVICE_STATE) -> Result<()> {
        (self.0)();
        Ok(())
    }
    fn OnDeviceAdded(&self, _: &PCWSTR) -> Result<()> {
        (self.0)();
        Ok(())
    }
    fn OnDeviceRemoved(&self, _: &PCWSTR) -> Result<()> {
        (self.0)();
        Ok(())
    }
    fn OnDefaultDeviceChanged(&self, _: EDataFlow, _: ERole, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> Result<()> {
        Ok(())
    }
}

/// Told that the PC is awake again.
struct Awake {
    handle: HPOWERNOTIFY,
    /// What `woke` is called with; the box keeps it in one place.
    _changed: Box<Changed>,
}

unsafe extern "system" fn woke(changed: *const c_void, what: u32, _: *const c_void) -> u32 {
    if what == PBT_APMRESUMEAUTOMATIC {
        unsafe { (*changed.cast::<Changed>())() };
    }
    0
}

impl Awake {
    /// `None`: Windows won't say, and what went away in the sleep is noticed a little later.
    fn new(changed: Changed) -> Option<Self> {
        let changed = Box::new(changed);
        let to = DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(woke), Context: (&raw const *changed).cast_mut().cast() };
        let mut handle = std::ptr::null_mut();
        let result = unsafe { PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, HANDLE((&raw const to).cast_mut().cast()), &mut handle) };
        (result == WIN32_ERROR(0)).then(|| Awake { handle: HPOWERNOTIFY(handle as _), _changed: changed })
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        let _ = unsafe { PowerUnregisterSuspendResumeNotification(self.handle) };
    }
}

/// Listens until it is dropped.
pub struct Watch {
    devices: IMMDeviceEnumerator,
    listener: IMMNotificationClient,
    _awake: Option<Awake>,
}

// All are free-threaded, whichever thread made them, and only `drop` uses them again.
unsafe impl Send for Watch {}
unsafe impl Sync for Watch {}

/// `changed` runs on a thread of Windows' own, which must not be kept waiting.
pub fn devices(changed: impl Fn() + Send + Sync + 'static) -> std::result::Result<Watch, String> {
    let changed: Changed = Arc::new(changed);
    let devices = enumerator()?;
    let listener: IMMNotificationClient = Listener(changed.clone()).into();
    unsafe { devices.RegisterEndpointNotificationCallback(&listener).map_err(|e| e.to_string())? };
    Ok(Watch { devices, listener, _awake: Awake::new(changed) })
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = unsafe { self.devices.UnregisterEndpointNotificationCallback(&self.listener) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Windows takes the registration, and only waking up counts. That it calls can only be seen by putting the PC to sleep.
    #[test]
    fn waking_up_is_news_and_falling_asleep_is_not() {
        let heard = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let counts = heard.clone();
        let changed: Changed = Arc::new(move || _ = counts.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let awake = Awake::new(changed).expect("registered");
        let to = (&raw const *awake._changed).cast();
        for what in [4 /* asleep */, PBT_APMRESUMEAUTOMATIC, 7 /* someone is there */] {
            unsafe { woke(to, what, std::ptr::null()) };
        }
        assert_eq!(heard.load(std::sync::atomic::Ordering::Relaxed), 1);
    }

    /// Opens no device. That Windows calls it can only be seen by plugging something in.
    #[test]
    fn windows_takes_the_listener_and_lets_it_go() {
        let alive = std::sync::Arc::new(());
        let held = alive.clone();
        drop(super::devices(move || drop(held.clone())).unwrap());
        assert_eq!(std::sync::Arc::strong_count(&alive), 1);
    }
}
