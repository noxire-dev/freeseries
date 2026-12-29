//! How long has nobody touched the keyboard or the mouse? A display we draw on goes dark while
//! the user is away: OLEDs burn in.

use std::time::Duration;

pub fn idle_for() -> Duration {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
    }
    // The whole session's input (0), of any kind (!0).
    Duration::from_secs_f64(unsafe { CGEventSourceSecondsSinceLastEventType(0, !0) }.max(0.0))
}
