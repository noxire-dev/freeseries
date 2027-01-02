//! Per-app routing on Windows: the "Output device" setting of the volume mixer, driven from code.
//!
//! Windows has no documented API for it. `Windows.Media.Internal.AudioPolicyConfig` is the
//! interface the Settings app itself uses; EarTrumpet and SoundSwitch have relied on it for years.
//! Layout taken from EarTrumpet (`IAudioPolicyConfigFactoryVariantFor21H2`): IInspectable, 19
//! methods we don't use, then Set / Get / ClearAll. Windows 10 before 21H2 has the same layout
//! under a different IID. Windows remembers a pin per app, across restarts, by itself.

use crate::routing::{AppRouting, AudioApp, Icon};
use std::ffi::c_void;
use windows::core::{Interface, GUID, HRESULT, HSTRING, PWSTR};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Media::Audio::{
    eCommunications, eConsole, eMultimedia, eRender, AudioSessionStateActive, AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
    DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};

/// Everything `read` finds on `count` endpoints. One that fails (a device just being unplugged) costs what is on it, not
/// the rest. An error only if none could be read.
fn on_each<T, E>(count: u32, mut read: impl FnMut(u32, &mut Vec<T>) -> Result<(), E>) -> Result<Vec<T>, E> {
    let mut found = Vec::new();
    let mut failed = Vec::new();
    for i in 0..count {
        failed.extend(read(i, &mut found).err());
    }
    match failed.pop() {
        Some(e) if failed.len() + 1 == count as usize => Err(e),
        _ => Ok(found),
    }
}

pub struct WindowsRouting;

const DEVICE_ID_PREFIX: &str = "wasapi:"; // how cpal spells a device id; Windows' own id follows
const MMDEVAPI: &str = r"\\?\SWD#MMDEVAPI#";
const RENDER_INTERFACE: &str = "#{e6327cad-dcec-4949-ae8a-991e976a79d2}";
const POLICY_CLASS: &str = "Windows.Media.Internal.AudioPolicyConfig";
const IID_21H2: GUID = GUID::from_u128(0xab3d4648_e242_459f_b02f_541c70306324);
const IID_DOWNLEVEL: GUID = GUID::from_u128(0x2a59116d_6c4f_45e0_a74f_707e3fef9258);
/// IUnknown (3) + IInspectable (3) + 19 unused methods.
const SET_PERSISTED: usize = 25;
const GET_PERSISTED: usize = 26;

/// A playback device as WinRT names it, from the id the rest of Windows audio uses.
pub(crate) fn interface_path(id: &str) -> String {
    format!("{MMDEVAPI}{id}{RENDER_INTERFACE}")
}

type SetFn = unsafe extern "system" fn(*mut c_void, u32, i32, i32, *mut c_void) -> HRESULT;
type GetFn = unsafe extern "system" fn(*mut c_void, u32, i32, i32, *mut *mut c_void) -> HRESULT;

/// The policy object, released on drop.
struct Policy(windows::core::IUnknown);

impl Policy {
    fn open() -> Result<Policy, String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let class = HSTRING::from(POLICY_CLASS);
            for iid in [IID_21H2, IID_DOWNLEVEL] {
                let mut raw: *mut c_void = std::ptr::null_mut();
                let class_abi: *mut c_void = std::mem::transmute_copy(&class);
                if roget(class_abi, &iid, &mut raw).is_ok() && !raw.is_null() {
                    return Ok(Policy(windows::core::IUnknown::from_raw(raw)));
                }
            }
            Err("this version of Windows doesn't offer per-app audio routing".into())
        }
    }

    /// The function at `index` of the object's vtable. The caller names its real signature.
    unsafe fn method<F: Copy>(&self, index: usize) -> F {
        unsafe {
            let vtable = *(self.0.as_raw() as *const *const *const c_void);
            std::mem::transmute_copy(&*vtable.add(index))
        }
    }
}

/// `RoGetActivationFactory` with an IID chosen at run time (the generated binding fixes it at compile time).
unsafe fn roget(class: *mut c_void, iid: &GUID, out: *mut *mut c_void) -> windows::core::Result<()> {
    #[link(name = "combase", kind = "raw-dylib")] // no import library needed: this toolchain has no combase.lib
    unsafe extern "system" {
        #[link_name = "RoGetActivationFactory"]
        fn raw(class: *mut c_void, iid: *const GUID, factory: *mut *mut c_void) -> HRESULT;
    }
    unsafe { raw(class, iid, out).ok() }
}

fn executable_of(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; 1024];
        let mut len = buffer.len() as u32;
        let found = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        found.ok()?;
        Some(String::from_utf16_lossy(&buffer[..len as usize]))
    }
}

impl AppRouting for WindowsRouting {
    fn apps(&self) -> Result<Vec<AudioApp>, String> {
        let policy = Policy::open()?;
        let mut apps: Vec<AudioApp> = Vec::new();
        let scan = || -> windows::core::Result<Vec<(u32, Option<String>)>> {
            unsafe {
                let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let endpoints = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
                on_each(endpoints.GetCount()?, |i, pids| {
                    let endpoint = endpoints.Item(i)?;
                    let id = {
                        let raw = endpoint.GetId()?;
                        let id = raw.to_string();
                        CoTaskMemFree(Some(raw.0 as *const c_void));
                        format!("{DEVICE_ID_PREFIX}{}", id?)
                    };
                    let manager: IAudioSessionManager2 = endpoint.Activate(CLSCTX_ALL, None)?;
                    let sessions = manager.GetSessionEnumerator()?;
                    for j in 0..sessions.GetCount()? {
                        let session: IAudioSessionControl2 = sessions.GetSession(j)?.cast()?;
                        let state = session.GetState()?;
                        if state != AudioSessionStateExpired {
                            pids.push((session.GetProcessId()?, (state == AudioSessionStateActive).then(|| id.clone())));
                        }
                    }
                    Ok(())
                })
            }
        };
        let sessions = scan().map_err(|e| e.to_string())?;
        let mut pids: Vec<u32> = sessions.iter().map(|(pid, _)| *pid).collect();
        pids.sort_unstable();
        pids.dedup();
        for pid in pids {
            // pid 0 is "System sounds"; our own engine plays the mix and must never be re-routed.
            if pid == 0 || pid == std::process::id() {
                continue;
            }
            let Some(path) = executable_of(pid) else { continue };
            let name = std::path::Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            // Any freeseries (installed, dev build, CLI) plays the finished mix: moving it would break the chain.
            if name.to_lowercase().starts_with("freeseries") {
                continue;
            }
            let name = description_of(&path).unwrap_or(name);
            let mut playing: Vec<String> = sessions.iter().filter(|(p, _)| *p == pid).filter_map(|(_, on)| on.clone()).collect();
            playing.sort_unstable();
            playing.dedup();
            apps.push(AudioApp { pid, name, device: pinned_device(&policy, pid), playing, volume_control: changes_volume(&path), path });
        }
        apps.sort_by_key(|a| a.name.to_lowercase());
        Ok(apps)
    }

    fn assign(&self, pid: u32, device: Option<&str>) -> Result<(), String> {
        let policy = Policy::open()?;
        // An empty HSTRING (a null handle) clears the pin.
        let target = device.map(|id| HSTRING::from(interface_path(id.strip_prefix(DEVICE_ID_PREFIX).unwrap_or(id))));
        unsafe {
            let set: SetFn = policy.method(SET_PERSISTED);
            let handle: *mut c_void = target.as_ref().map_or(std::ptr::null_mut(), |h| std::mem::transmute_copy(h));
            // Communications too: Discord's "Default" output asks for that one, and unpinned it leads to
            // whatever Windows calls the communications device.
            for role in [eMultimedia, eConsole, eCommunications] {
                set(policy.0.as_raw(), pid, eRender.0, role.0, handle).ok().map_err(|e| format!("Windows refused to move that app: {e}"))?;
            }
        }
        Ok(())
    }

    fn icon(&self, path: &str) -> Option<Icon> {
        icon_of(path)
    }
}

/// The parts of Windows behind the volume keys, the taskbar's slider and the volume settings. Each turns the device it is
/// pinned to instead of the default one.
fn changes_volume(path: &str) -> bool {
    let exe = path.rsplit('\\').next().unwrap_or(path);
    ["explorer.exe", "ShellExperienceHost.exe", "ShellHost.exe", "sihost.exe", "SystemSettings.exe", "SndVol.exe"].iter().any(|n| exe.eq_ignore_ascii_case(n))
}

/// The "File description" of an executable's version resource: what Task Manager shows as the app's name.
fn description_of(path: &str) -> Option<String> {
    use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    unsafe {
        let path = HSTRING::from(path);
        let size = GetFileVersionInfoSizeW(&path, None);
        if size == 0 {
            return None;
        }
        let mut block = vec![0u8; size as usize];
        GetFileVersionInfoW(&path, None, size, block.as_mut_ptr() as *mut c_void).ok()?;
        let query = |key: &str| {
            let (mut value, mut len) = (std::ptr::null_mut::<c_void>(), 0u32);
            (VerQueryValueW(block.as_ptr() as *const c_void, &HSTRING::from(key), &mut value, &mut len).as_bool() && len > 0).then_some((value, len))
        };
        // The strings are filed under the language and code page the resource was built with.
        let (translation, _) = query(r"\VarFileInfo\Translation")?;
        let [language, code_page] = *(translation as *const [u16; 2]);
        let (text, len) = query(&format!(r"\StringFileInfo\{language:04x}{code_page:04x}\FileDescription"))?;
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(text as *const u16, len as usize));
        // Some resources (Spotify's) claim a length that runs past the terminator into the next entry.
        let text = text.split('\0').next().unwrap_or_default().trim();
        (!text.is_empty()).then(|| text.to_string())
    }
}

fn pinned_device(policy: &Policy, pid: u32) -> Option<String> {
    unsafe {
        let get: GetFn = policy.method(GET_PERSISTED);
        let mut handle: *mut c_void = std::ptr::null_mut();
        get(policy.0.as_raw(), pid, eRender.0, eMultimedia.0, &mut handle).ok().ok()?;
        let id: HSTRING = std::mem::transmute(handle); // takes ownership, frees on drop
        let id = id.to_string();
        let id = id.strip_prefix(MMDEVAPI).unwrap_or(&id);
        let id = id.strip_suffix(RENDER_INTERFACE).unwrap_or(id);
        (!id.is_empty()).then(|| format!("{DEVICE_ID_PREFIX}{id}"))
    }
}

/// The shell's large (32 px) icon for a file, read out of GDI as top-down RGBA.
fn icon_of(path: &str) -> Option<Icon> {
    use windows::Win32::Graphics::Gdi::{DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS};
    use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
    use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    // The shell hands out one icon at a time: asked from several threads at once, all but one call fail.
    static SHELL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one_at_a_time = SHELL.lock().unwrap_or_else(|e| e.into_inner());
    unsafe {
        let mut info = SHFILEINFOW::default();
        let found = SHGetFileInfoW(&HSTRING::from(path), FILE_FLAGS_AND_ATTRIBUTES(0), Some(&mut info), size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON);
        if found == 0 || info.hIcon.is_invalid() {
            return None;
        }
        let mut parts = ICONINFO::default();
        let pixels = (|| {
            GetIconInfo(info.hIcon, &mut parts).ok()?;
            let mut shape = BITMAP::default();
            if GetObjectW(parts.hbmColor.into(), size_of::<BITMAP>() as i32, Some(&mut shape as *mut _ as *mut c_void)) == 0 {
                return None;
            }
            let (width, height) = (shape.bmWidth as u32, shape.bmHeight as u32);
            let mut header = BITMAPINFO {
                // A negative height asks for the rows top-down, the order a canvas wants.
                bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: width as i32, biHeight: -(height as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
                ..Default::default()
            };
            let mut bgra = vec![0u8; (width * height * 4) as usize];
            let screen = GetDC(None);
            let rows = GetDIBits(screen, parts.hbmColor, 0, height, Some(bgra.as_mut_ptr() as *mut c_void), &mut header, DIB_RGB_COLORS);
            ReleaseDC(None, screen);
            if rows == 0 {
                return None;
            }
            // Icons from before Windows XP carry no alpha channel at all: every pixel reads transparent.
            let opaque = bgra.chunks_exact(4).all(|p| p[3] == 0);
            for p in bgra.chunks_exact_mut(4) {
                p.swap(0, 2);
                if opaque {
                    p[3] = 255;
                }
            }
            Some(Icon { width, height, rgba: bgra })
        })();
        if !parts.hbmColor.is_invalid() {
            let _ = DeleteObject(parts.hbmColor.into());
        }
        if !parts.hbmMask.is_invalid() {
            let _ = DeleteObject(parts.hbmMask.into());
        }
        let _ = DestroyIcon(info.hIcon);
        pixels
    }
}

#[cfg(test)]
mod tests {
    /// The app asks for every icon at once, from worker threads.
    #[test]
    fn apps_go_by_the_name_they_give_themselves() {
        assert_eq!(super::description_of(r"C:\Windows\explorer.exe").as_deref(), Some("Windows Explorer"));
        assert_eq!(super::description_of(r"C:\Windows\no-such.exe"), None);
    }

    #[test]
    fn explorer_changes_the_volume_and_a_browser_does_not() {
        assert!(super::changes_volume(r"C:\Windows\Explorer.EXE"));
        assert!(!super::changes_volume(r"C:\Program Files\Internet Explorer\iexplore.exe"));
    }

    #[test]
    fn icons_survive_being_fetched_in_parallel() {
        let exes = ["explorer.exe", "notepad.exe", "regedit.exe", r"System32\cmd.exe", r"System32\taskmgr.exe", r"System32\control.exe", r"System32\calc.exe"];
        let threads: Vec<_> = exes.into_iter().map(|exe| std::thread::spawn(move || (exe, super::icon_of(&format!(r"C:\Windows\{exe}")).is_some()))).collect();
        let missing: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).filter(|(_, found)| !found).map(|(exe, _)| exe).collect();
        assert!(missing.is_empty(), "no icon for {missing:?}");
    }

    #[test]
    fn one_bad_endpoint_does_not_hide_the_apps_on_the_others() {
        let read = |bad: &'static [u32]| move |i, found: &mut Vec<u32>| if bad.contains(&i) { Err("device invalidated") } else { Ok(found.push(i)) };
        assert_eq!(super::on_each(3, read(&[1])), Ok(vec![0, 2]));
        assert_eq!(super::on_each(2, read(&[0, 1])), Err("device invalidated"), "nothing could be read: that is not \"no apps\"");
        assert_eq!(super::on_each(0, read(&[])), Ok(vec![]));
    }
}
