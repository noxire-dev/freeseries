//! How long has nobody touched the keyboard or the mouse? A display we draw on goes dark while
//! the user is away: OLEDs burn in.

use std::time::Duration;

#[cfg(windows)]
pub fn idle_for() -> Duration {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    unsafe {
        if !GetLastInputInfo(&mut last).as_bool() {
            return Duration::ZERO; // can't tell: behave as if someone is there
        }
        Duration::from_millis(GetTickCount().wrapping_sub(last.dwTime) as u64)
    }
}

#[cfg(target_os = "macos")]
pub fn idle_for() -> Duration {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
    }
    // The whole session's input (0), of any kind (!0).
    Duration::from_secs_f64(unsafe { CGEventSourceSecondsSinceLastEventType(0, !0) }.max(0.0))
}
