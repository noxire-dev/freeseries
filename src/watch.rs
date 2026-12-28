//! Hearing from Windows that an audio device came, went, or was switched on or off.

use crate::native::enumerator;
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::Media::Audio::*;
use windows::core::{PCWSTR, Result, implement};

#[implement(IMMNotificationClient)]
struct Listener(Box<dyn Fn() + Send + Sync>);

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

/// Listens until it is dropped.
pub struct Watch {
    devices: IMMDeviceEnumerator,
    listener: IMMNotificationClient,
}

// Both are free-threaded, whichever thread made them, and only `drop` uses them again.
unsafe impl Send for Watch {}
unsafe impl Sync for Watch {}

/// `changed` runs on a thread of Windows' own, which must not be kept waiting.
pub fn devices(changed: impl Fn() + Send + Sync + 'static) -> std::result::Result<Watch, String> {
    let devices = enumerator()?;
    let listener: IMMNotificationClient = Listener(Box::new(changed)).into();
    unsafe { devices.RegisterEndpointNotificationCallback(&listener).map_err(|e| e.to_string())? };
    Ok(Watch { devices, listener })
}

/// Passes a burst of calls on as one, `pause` after its first: Windows says a device's arrival several times over, and
/// its list isn't complete at the first. A call that comes while `act` runs is another burst. Never blocks its caller.
pub fn settled(pause: std::time::Duration, act: impl Fn() + Send + 'static) -> impl Fn() + Send + Sync + 'static {
    let (said, heard) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        while heard.recv().is_ok() {
            std::thread::sleep(pause);
            while heard.try_recv().is_ok() {}
            act();
        }
    });
    move || _ = said.send(())
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = unsafe { self.devices.UnregisterEndpointNotificationCallback(&self.listener) };
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn a_burst_is_passed_on_once_and_the_next_one_again() {
        let (acted, acts) = std::sync::mpsc::channel();
        let say = super::settled(Duration::from_millis(30), move || _ = acted.send(()));
        for _ in 0..2 {
            (0..20).for_each(|_| say());
            acts.recv_timeout(Duration::from_secs(5)).expect("told");
            assert!(acts.recv_timeout(Duration::from_millis(90)).is_err(), "twenty calls are one");
        }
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
