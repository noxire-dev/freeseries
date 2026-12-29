//! Windows: WASAPI, a virtual device per channel, and per-app routing through the volume mixer.

pub mod default_output;
mod idle;
pub mod mic;
pub mod native;
pub mod routing;
pub mod spatial;
pub mod wasapi;
pub mod watch;

pub use idle::idle_for;
pub use native::Native;
pub use routing::WindowsRouting as Routing;
pub use wasapi::Wasapi as Devices;

/// Says which of a headset's HID interfaces this is, the way `Model::interface` is written.
pub(crate) fn hid_path(info: &hidapi::DeviceInfo) -> String {
    info.path().to_string_lossy().to_ascii_lowercase()
}

/// Playback here never rests, so there is nothing to wake.
pub fn wake() {}
