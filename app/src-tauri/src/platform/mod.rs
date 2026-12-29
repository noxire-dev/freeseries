//! What the app does differently per system, and the only place that says which system this is. Each folder has the same
//! names, so `lib.rs` never asks. What the engine needs from the system is in the engine's own `platform`.

#[cfg(target_os = "macos")]
#[path = "macos/mod.rs"]
mod system;
#[cfg(windows)]
#[path = "windows/mod.rs"]
mod system;
pub(crate) use system::*;
