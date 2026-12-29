//! What the app does differently per system, and the only place that says which system this is. Each folder has the same
//! names, so `lib.rs` never asks. What the engine needs from the system is in the engine's own `platform`.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) use self::macos::*;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use self::windows::*;
