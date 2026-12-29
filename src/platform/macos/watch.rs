//! Hearing from macOS that an audio device came or went.

use super::{Listener, SYSTEM};
use objc2_core_audio::kAudioHardwarePropertyDevices;

/// Listens until it is dropped.
pub struct Watch(#[allow(dead_code)] Listener);

/// `changed` runs on a thread of Core Audio's own, which must not be kept waiting.
pub fn devices(changed: impl Fn() + Send + Sync + 'static) -> Result<Watch, String> {
    Listener::new(&[(SYSTEM, kAudioHardwarePropertyDevices)], changed).map(Watch)
}
