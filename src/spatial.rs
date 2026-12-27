//! Windows spatial sound per playback device: which format is on (Dolby Atmos, DTS, Windows Sonic),
//! which ones the device can have, and switching between them.
//!
//! `SpatialAudioDeviceConfiguration` is documented API. Its page says only the app that owns a
//! format may set it, but on Windows 11 an ordinary, unelevated process can set all of them
//! (measured 2026-12-27, `docs/roadmap.md`). A format shows up as available once its app
//! (Dolby Access, DTS Sound Unbound) is installed; whether it is paid for only shows on switching.

use crate::native::ID_PREFIX;
use windows::core::HSTRING;
use windows::Media::Audio::{SetDefaultSpatialAudioFormatStatus as Status, SpatialAudioDeviceConfiguration, SpatialAudioFormatSubtype};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

pub const OFF: &str = "off";
const NONE: &str = "{00000000-0000-0000-0000-000000000000}";

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Spatial {
    /// `OFF`, or the format's GUID in braces. One we have no name for is passed on as it is.
    pub format: String,
    /// The GUIDs of the formats to offer for this device. Its `format` can be another one, set in Windows.
    pub available: Vec<String>,
}

pub trait SpatialSound: Send + Sync {
    /// Devices are `DeviceInfo::id`s.
    fn read(&self, device: &str) -> Result<Spatial, String>;
    /// `OFF` or one of `Spatial::available`. The error is one of the words in `reason`, or Windows' own text.
    fn set(&self, device: &str, format: &str) -> Result<(), String>;
}

pub struct WindowsSpatial;

fn key(guid: &str) -> String {
    if guid.is_empty() || guid == NONE { OFF.into() } else { guid.to_uppercase() }
}

/// Why Windows said no, as a word the interface has a sentence for.
fn reason(status: Status) -> Option<&'static str> {
    match status {
        Status::Succeeded => None,
        Status::AccessDenied => Some("denied"),
        Status::LicenseExpired | Status::LicenseNotValidForAudioEndpoint => Some("license"),
        Status::NotSupportedOnAudioEndpoint => Some("unsupported"),
        _ => Some("unknown"),
    }
}

/// The formats worth offering on a FreeSeries channel: the ones for headphones. Windows also calls Atmos for
/// speakers and DTS:X Ultra supported there, and then refuses the switch: those are for a laptop's built-in
/// speakers, home theater is for an HDMI receiver, and a channel is a virtual device.
fn offered() -> Vec<HSTRING> {
    [SpatialAudioFormatSubtype::WindowsSonic(), SpatialAudioFormatSubtype::DolbyAtmosForHeadphones(), SpatialAudioFormatSubtype::DTSHeadphoneX()].into_iter().flatten().collect()
}

fn open(device: &str) -> Result<SpatialAudioDeviceConfiguration, String> {
    let raw = device.strip_prefix(ID_PREFIX).unwrap_or(device);
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    SpatialAudioDeviceConfiguration::GetForDeviceId(&HSTRING::from(crate::routing::interface_path(raw))).map_err(|e| e.to_string())
}

impl SpatialSound for WindowsSpatial {
    fn read(&self, device: &str) -> Result<Spatial, String> {
        let config = open(device)?;
        let format = config.DefaultSpatialAudioFormat().map_err(|e| e.to_string())?;
        let available = offered().into_iter().filter(|f| config.IsSpatialAudioFormatSupported(f).unwrap_or(false)).map(|f| key(&f.to_string())).collect();
        Ok(Spatial { format: key(&format.to_string()), available })
    }

    fn set(&self, device: &str, format: &str) -> Result<(), String> {
        let wanted = HSTRING::from(if format == OFF { NONE } else { format });
        let result = open(device)?.SetDefaultSpatialAudioFormatAsync(&wanted).and_then(|doing| doing.join()).map_err(|e| e.to_string())?;
        reason(result.Status().map_err(|e| e.to_string())?).map_or(Ok(()), |why| Err(why.into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_formats_for_headphones_are_offered() {
        let keys: Vec<String> = offered().iter().map(|f| key(&f.to_string())).collect();
        assert_eq!(keys, ["{B53D940C-B846-4831-9F76-D102B9B725A0}", "{1459AC38-3875-49BF-BB59-0FE80F4D395D}", "{4444ACB0-8DC0-4C2C-A0D8-2C76DB470F86}"]);
    }

    #[test]
    fn off_has_one_name() {
        assert_eq!([key(""), key(NONE), key("{b53d940c-b846-4831-9f76-d102b9b725a0}")], [OFF, OFF, "{B53D940C-B846-4831-9F76-D102B9B725A0}"]);
        assert_eq!((reason(Status::Succeeded), reason(Status::LicenseExpired), reason(Status(99))), (None, Some("license"), Some("unknown")));
    }
}
