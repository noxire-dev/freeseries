//! Which app plays into which channel. On Windows that is the per-app "Output device" setting of the volume
//! mixer, on macOS a list of ours that decides which tap hears the app (`platform/`).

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
    /// It is where the system's own volume is changed. On a channel, the volume keys would turn that channel alone.
    #[serde(skip)]
    pub volume_control: bool,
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

/// The apps that can go on a channel. The system's volume controls can't, and one that an older version put on a device
/// of `ours` follows the default again. `ours` is asked for only then.
// ponytail: sees a volume control only while it has an audio session; go through all processes if a pin outlives that.
pub fn offered(routing: &dyn AppRouting, ours: impl FnOnce() -> Vec<String>) -> Result<Vec<AudioApp>, String> {
    let (controls, apps): (Vec<_>, Vec<_>) = routing.apps()?.into_iter().partition(|a| a.volume_control);
    let pinned: Vec<_> = controls.into_iter().filter_map(|a| Some((a.pid, a.name, a.device?))).collect();
    if !pinned.is_empty() {
        let ours = ours();
        for (pid, name, _) in pinned.into_iter().filter(|(.., device)| ours.contains(device)) {
            let done = routing.assign(pid, None);
            log::info!("{name} changes the system volume, so it leaves its channel: {done:?}");
        }
    }
    Ok(apps)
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
        let app = |pid, name: &str, device: Option<&str>| AudioApp { pid, name: name.into(), path: String::new(), device: device.map(str::to_string), playing: vec![], volume_control: false };
        let fake = Fake(Mutex::new(vec![app(1, "Discord", Some("media")), app(2, "Discord", Some("media")), app(3, "Game", None), app(4, "Spotify", Some("speakers"))]));
        assert_eq!(super::release(&fake, &["media".into(), "main".into()]).unwrap(), ["Discord"]);
        let pins: Vec<_> = fake.apps().unwrap().into_iter().map(|a| a.device).collect();
        assert_eq!(pins, [None, None, None, Some("speakers".to_string())], "the user's own pin to a real device is none of our business");
    }

    #[test]
    fn a_volume_control_is_not_offered_and_leaves_our_devices() {
        let app = |pid, device: Option<&str>, volume_control| AudioApp { pid, name: pid.to_string(), path: String::new(), device: device.map(str::to_string), playing: vec![], volume_control };
        let fake = Fake(Mutex::new(vec![app(1, Some("media"), true), app(2, Some("speakers"), true), app(3, Some("media"), false)]));
        let offered: Vec<_> = super::offered(&fake, || vec!["media".into()]).unwrap().into_iter().map(|a| a.pid).collect();
        assert_eq!(offered, [3]);
        let pins: Vec<_> = fake.apps().unwrap().into_iter().map(|a| a.device).collect();
        assert_eq!(pins, [None, Some("speakers".into()), Some("media".into())]);
    }
}
