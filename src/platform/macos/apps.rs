//! Which app is on which channel. macOS has no per-app output to set, so the list is ours: `taps.rs` listens to the apps
//! of each channel, and Main to everyone else. It holds for as long as we run; the UI remembers where apps belong and
//! puts them back at the next start.

use super::{SYSTEM, get, list, taps};
use crate::routing::{AppRouting, AudioApp, Icon};
use objc2_core_audio::*;
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::sync::Mutex;

/// Device id of the channel (`tap:chat`) by the app's path. An app that isn't in here is on Main.
static ROUTES: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

/// Something that has opened audio, as Core Audio knows it. An app can be several: a browser plays from a helper.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Process {
    pub(crate) object: AudioObjectID,
    pub(crate) pid: i32,
    /// The path of the app it belongs to: "/Applications/Discord.app", or its own when it is no app.
    pub(crate) app: String,
    pub(crate) playing: bool,
}

unsafe extern "C" {
    fn proc_pidpath(pid: i32, buffer: *mut c_void, size: u32) -> i32;
    /// Who macOS holds answerable for a process: Safari for the one its web pages play from. Not in a header, and what
    /// Activity Monitor goes by.
    fn responsibility_get_pid_responsible_for_pid(pid: i32) -> i32;
}

fn path_of(pid: i32) -> Option<String> {
    let mut buffer = [0u8; 4096];
    let length = unsafe { proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    (length > 0).then(|| String::from_utf8_lossy(&buffer[..length as usize]).into_owned())
}

/// The outermost app a path is in: Chrome for the helper inside it.
fn bundle(path: &str) -> Option<&str> {
    path.find(".app/").map(|at| &path[..at + 4])
}

fn app_of(pid: i32) -> Option<String> {
    let own = path_of(pid)?;
    if let Some(app) = bundle(&own) {
        return Some(app.into());
    }
    let answerable = path_of(unsafe { responsibility_get_pid_responsible_for_pid(pid) });
    Some(answerable.as_deref().and_then(bundle).map_or(own, String::from))
}

pub(crate) fn processes() -> Result<Vec<Process>, String> {
    let global = kAudioObjectPropertyScopeGlobal;
    let objects: Vec<AudioObjectID> = unsafe { list(SYSTEM, kAudioHardwarePropertyProcessObjectList, global)? };
    Ok(objects
        .into_iter()
        .filter_map(|object| unsafe {
            let pid = get::<i32>(object, kAudioProcessPropertyPID, global)?;
            Some(Process { object, pid, app: app_of(pid)?, playing: get::<u32>(object, kAudioProcessPropertyIsRunningOutput, global) == Some(1) })
        })
        .collect())
}

fn name_of(app: &str) -> String {
    std::path::Path::new(app).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Any FreeSeries (installed, development build, CLI) plays the finished mix: hearing that again would be a loop.
pub(crate) fn is_ours(p: &Process) -> bool {
    p.pid == std::process::id() as i32 || name_of(&p.app).to_lowercase().starts_with("freeseries")
}

/// What each of the `channels` (device ids) listens to. Main gets the processes it does *not* hear, so that an app that
/// has just started is heard from its first sample.
pub(crate) fn heard_by(channels: &[String], processes: &[Process]) -> Vec<Vec<AudioObjectID>> {
    share(channels, processes, &ROUTES.lock().unwrap())
}

fn share(channels: &[String], processes: &[Process], routes: &BTreeMap<String, String>) -> Vec<Vec<AudioObjectID>> {
    // An app on a channel that isn't playing is on Main, not nowhere.
    let on = |p: &Process| routes.get(&p.app).filter(|to| channels.contains(to)).map_or(taps::MAIN, |to| to.as_str());
    let pick = |wanted: &dyn Fn(&Process) -> bool| processes.iter().filter(|p| wanted(p)).map(|p| p.object).collect();
    channels.iter().map(|channel| if channel == taps::MAIN { pick(&|p| is_ours(p) || on(p) != taps::MAIN) } else { pick(&|p| !is_ours(p) && on(p) == channel) }).collect()
}

pub struct MacRouting;

impl AppRouting for MacRouting {
    fn apps(&self) -> Result<Vec<AudioApp>, String> {
        let routes = ROUTES.lock().unwrap().clone();
        let mut apps: BTreeMap<String, AudioApp> = BTreeMap::new();
        for p in processes()? {
            // Half of macOS has audio open without ever playing. Those are shown once they do, and apps always.
            let background = !p.app.ends_with(".app") || p.app.starts_with("/System/Library/");
            if is_ours(&p) || (background && !p.playing) {
                continue;
            }
            let device = routes.get(&p.app).cloned();
            let on = device.clone().unwrap_or(taps::MAIN.into());
            let app = apps.entry(p.app.clone()).or_insert_with(|| AudioApp { pid: p.pid as u32, name: name_of(&p.app), path: p.app.clone(), device, playing: Vec::new(), volume_control: false });
            if p.playing {
                app.playing = vec![on]; // a tap hears it wherever it plays, so it is never on another channel than its own
            }
        }
        let mut apps: Vec<AudioApp> = apps.into_values().collect();
        apps.sort_by_key(|a| a.name.to_lowercase());
        Ok(apps)
    }

    fn assign(&self, pid: u32, device: Option<&str>) -> Result<(), String> {
        let app = app_of(pid as i32).ok_or("that app has just closed")?;
        let mut routes = ROUTES.lock().unwrap();
        match device.filter(|d| *d != taps::MAIN) {
            Some(device) => routes.insert(app, device.into()),
            None => routes.remove(&app),
        };
        drop(routes);
        taps::look();
        Ok(())
    }

    fn icon(&self, path: &str) -> Option<Icon> {
        use objc2::AnyThread;
        use objc2_app_kit::{NSBitmapImageRep, NSCompositingOperation, NSDeviceRGBColorSpace, NSGraphicsContext, NSWorkspace};
        use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
        const SIDE: usize = 32;
        objc2::rc::autoreleasepool(|_| {
            let image = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(path));
            let area = NSRect::new(NSPoint::ZERO, NSSize::new(SIDE as f64, SIDE as f64));
            unsafe {
                let bitmap = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                    NSBitmapImageRep::alloc(), std::ptr::null_mut(), SIDE as isize, SIDE as isize, 8, 4, true, false, NSDeviceRGBColorSpace, SIDE as isize * 4, 32,
                )?;
                let canvas = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)?;
                NSGraphicsContext::saveGraphicsState_class();
                NSGraphicsContext::setCurrentContext(Some(&canvas));
                image.drawInRect_fromRect_operation_fraction(area, NSRect::ZERO, NSCompositingOperation::Copy, 1.0);
                canvas.flushGraphics();
                NSGraphicsContext::restoreGraphicsState_class();
                let mut rgba = std::slice::from_raw_parts(bitmap.bitmapData(), SIDE * SIDE * 4).to_vec();
                // AppKit keeps colours multiplied by their alpha, a canvas wants them plain.
                for p in rgba.chunks_exact_mut(4).filter(|p| p[3] > 0) {
                    let alpha = p[3] as u32;
                    p[..3].iter_mut().for_each(|c| *c = (*c as u32 * 255 / alpha).min(255) as u8);
                }
                Some(Icon { width: SIDE as u32, height: SIDE as u32, rgba })
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_helper_belongs_to_the_app_around_it() {
        let chrome = "/Applications/Google Chrome.app/Contents/Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper";
        assert_eq!(bundle(chrome), Some("/Applications/Google Chrome.app"));
        assert_eq!(bundle("/usr/bin/afplay"), None);
        assert_eq!(name_of("/Applications/Google Chrome.app"), "Google Chrome");
    }

    #[test]
    fn every_app_is_on_exactly_one_channel_and_we_are_on_none() {
        let p = |object, app: &str| Process { object, pid: object as i32 + 1_000_000, app: app.into(), playing: true };
        let all = [p(1, "/Discord.app"), p(2, "/Game.app"), p(3, "/Spotify.app"), p(4, "/FreeSeries dev.app"), p(5, "/Discord.app")];
        let routes = BTreeMap::from([("/Discord.app".into(), "tap:chat".into()), ("/Spotify.app".into(), "tap:media".into())]);
        let share = |channels: &[&str]| share(&channels.iter().map(|c| c.to_string()).collect::<Vec<_>>(), &all, &routes);
        // Main's list is of those it doesn't hear.
        assert_eq!(share(&["tap:main", "tap:media", "tap:chat"]), [vec![1, 3, 4, 5], vec![3], vec![1, 5]]);
        assert_eq!(share(&["tap:main", "tap:chat"]), [vec![1, 4, 5], vec![1, 5]], "Media isn't playing: its app is on Main");
        assert_eq!(share(&["tap:main"]), [vec![4]]);
    }

    /// Opens nothing: only looks at what this Mac has running.
    #[test]
    fn this_macs_apps_can_be_listed_and_have_icons() {
        processes().unwrap();
        let icon = MacRouting.icon("/System/Applications/Calculator.app").unwrap();
        assert_eq!(icon.rgba.len(), 32 * 32 * 4);
        assert!(icon.rgba.chunks_exact(4).any(|p| p[3] == 255) && icon.rgba.chunks_exact(4).any(|p| p[3] < 255), "a shape on nothing");
    }
}
