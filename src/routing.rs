//! Which app plays into which channel. On Windows that is the per-app "Output device" setting of the volume
//! mixer (`routing/windows.rs`), on macOS a list of ours that decides which tap hears the app (`mac/apps.rs`).

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::WindowsRouting;
#[cfg(windows)]
pub(crate) use windows::interface_path;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioApp {
    pub pid: u32,
    /// What the app calls itself ("Google Chrome"), or the executable's name without ".exe" if it doesn't say.
    pub name: String,
    pub path: String,
    /// The device this app is pinned to, as a `DeviceInfo::id`. `None`: it follows the Windows default.
    pub device: Option<String>,
    /// The devices it has a running stream on. A pin is only a wish: an app that picks a device in its own settings ignores it.
    pub playing: Vec<String>,
}

/// An app's icon as raw pixels, ready for a canvas: `width * height * 4` bytes of RGBA.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Icon {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

pub trait AppRouting: Send + Sync {
    /// Every app that has an audio session on a playback device right now.
    fn apps(&self) -> Result<Vec<AudioApp>, String>;
    /// Pins an app to a device (`DeviceInfo::id`), or with `None` lets it follow the default again.
    fn assign(&self, pid: u32, device: Option<&str>) -> Result<(), String>;
    /// The icon Windows shows for that executable. `None` if it has none we can read.
    fn icon(&self, path: &str) -> Option<Icon>;
}

/// Lets every app that is pinned to one of `devices` follow the Windows default again, and names
/// them. For when the engine goes away: a pin outlives us, and an app pinned to a virtual device
/// nobody listens to is silent until someone finds the setting in Windows.
pub fn release(routing: &dyn AppRouting, devices: &[String]) -> Result<Vec<String>, String> {
    let mut released = Vec::new();
    for app in routing.apps()? {
        if app.device.as_ref().is_some_and(|pinned| devices.contains(pinned)) && routing.assign(app.pid, None).is_ok() && !released.contains(&app.name) {
            released.push(app.name);
        }
    }
    Ok(released)
}

#[cfg(test)]
mod tests {
    use super::{AppRouting, AudioApp, Icon};
    use std::sync::Mutex;

    struct Fake(Mutex<Vec<AudioApp>>);
    impl AppRouting for Fake {
        fn apps(&self) -> Result<Vec<AudioApp>, String> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn assign(&self, pid: u32, device: Option<&str>) -> Result<(), String> {
            self.0.lock().unwrap().iter_mut().filter(|a| a.pid == pid).for_each(|a| a.device = device.map(str::to_string));
            Ok(())
        }
        fn icon(&self, _: &str) -> Option<Icon> {
            None
        }
    }

    #[test]
    fn release_frees_only_the_apps_on_our_devices() {
        let app = |pid, name: &str, device: Option<&str>| AudioApp { pid, name: name.into(), path: String::new(), device: device.map(str::to_string), playing: vec![] };
        let fake = Fake(Mutex::new(vec![app(1, "Discord", Some("media")), app(2, "Discord", Some("media")), app(3, "Game", None), app(4, "Spotify", Some("speakers"))]));
        assert_eq!(super::release(&fake, &["media".into(), "main".into()]).unwrap(), ["Discord"]);
        let pins: Vec<_> = fake.apps().unwrap().into_iter().map(|a| a.device).collect();
        assert_eq!(pins, [None, None, None, Some("speakers".to_string())], "the user's own pin to a real device is none of our business");
    }
}
