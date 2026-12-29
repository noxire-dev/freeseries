//! Where every app's sound really goes: each playback device, its audio sessions, and the loudest
//! each one got over three seconds, next to the device the app is pinned to. A pin is a wish: an app that picks its own
//! device, or opens the communications default, plays somewhere else.
//! cargo run --example sessions
use freeseries::platform::Routing;
use freeseries::routing::AppRouting;
use windows::core::Interface;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};

fn main() -> windows::core::Result<()> {
    let apps = Routing.apps().unwrap_or_default();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let default = |role| devices.GetDefaultAudioEndpoint(eRender, role).and_then(|d| d.GetId()).and_then(|id| Ok(id.to_string()?)).unwrap_or_default();
        let (multimedia, communications) = (default(eMultimedia), default(eCommunications));
        let endpoints = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        let mut names = std::collections::HashMap::new();
        let mut rows = Vec::new();
        for i in 0..endpoints.GetCount()? {
            let device = endpoints.Item(i)?;
            let id = device.GetId()?.to_string()?;
            names.insert(format!("wasapi:{id}"), device.OpenPropertyStore(STGM_READ)?.GetValue(&PKEY_Device_FriendlyName)?.to_string());
            let sessions = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)?.GetSessionEnumerator()?;
            let mut found = Vec::new();
            for j in 0..sessions.GetCount()? {
                let session: IAudioSessionControl2 = sessions.GetSession(j)?.cast()?;
                found.push((session.GetProcessId().unwrap_or(0), session.GetState()?.0, session.cast::<IAudioMeterInformation>()?, 0f32));
            }
            rows.push((id, found));
        }
        for _ in 0..60 {
            for (_, found) in &mut rows {
                for (_, _, meter, peak) in found {
                    *peak = peak.max(meter.GetPeakValue().unwrap_or(0.0));
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        for (id, found) in &rows {
            let is = |other: &String, what| if other == id { what } else { "" };
            println!("\n{}{}{}", names[&format!("wasapi:{id}")], is(&multimedia, "  [default]"), is(&communications, "  [communications default]"));
            for (pid, state, _, peak) in found {
                let app = apps.iter().find(|a| a.pid == *pid);
                let pin = app.and_then(|a| a.device.as_ref()).map_or("-", |d| names.get(d).map_or("(gone)", |n| n));
                println!("  {:<28} pid {:<6} {:<8} peak {:>6.1} dB   pinned to {}", app.map_or("?", |a| &a.name), pid, ["idle", "ACTIVE", "expired"].get(*state as usize).unwrap_or(&"?"), 20.0 * peak.max(1e-5).log10(), pin);
            }
        }
    }
    Ok(())
}
