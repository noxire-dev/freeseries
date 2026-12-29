//! What the core needs from the system it runs on, and the only place that says which system that is. Each folder has
//! the same names: `Native` (plays the mix), `Devices` (lists the outputs), `Routing` (which app plays into which
//! channel), `mic`, `watch`, `idle_for`, `hid_path` and `wake`. A port is one more folder with these.

#[cfg(target_os = "macos")]
#[path = "macos/mod.rs"]
mod system;
#[cfg(windows)]
#[path = "windows/mod.rs"]
mod system;
pub use system::*;
