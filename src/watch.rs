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

// Both are free-threaded (the enumerator comes from a multithreaded apartment), and only `drop` uses them again.
unsafe impl Send for Watch {}
unsafe impl Sync for Watch {}

/// `changed` runs on a thread of Windows' own, which must not be kept waiting.
pub fn devices(changed: impl Fn() + Send + Sync + 'static) -> std::result::Result<Watch, String> {
    let devices = enumerator()?;
    let listener: IMMNotificationClient = Listener(Box::new(changed)).into();
    unsafe { devices.RegisterEndpointNotificationCallback(&listener).map_err(|e| e.to_string())? };
    Ok(Watch { devices, listener })
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = unsafe { self.devices.UnregisterEndpointNotificationCallback(&self.listener) };
    }
}

#[cfg(test)]
mod tests {
    /// Opens no device. That Windows calls it can only be seen by plugging something in.
    #[test]
    fn windows_takes_the_listener_and_lets_it_go() {
        let alive = std::sync::Arc::new(());
        let held = alive.clone();
        drop(super::devices(move || drop(held.clone())).unwrap());
        assert_eq!(std::sync::Arc::strong_count(&alive), 1);
    }
}
