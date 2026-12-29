//! What macOS lets us hear. Without the permission a tap opens like any other, mutes its apps and delivers silence, so
//! it has to be known first. There is no public call that says: this is the one System Settings itself uses, looked up
//! when needed, so a macOS without it only costs the answer.

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_core_foundation::{CFDictionary, CFString};
use std::ffi::{CStr, c_char, c_int, c_void};

/// "System Audio Recording Only" in System Settings.
pub const SYSTEM_AUDIO: &str = "kTCCServiceAudioCapture";
pub const MICROPHONE: &str = "kTCCServiceMicrophone";

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Allowed {
    Yes,
    No,
    /// Nobody has been asked yet.
    Unasked,
}

fn symbol(name: &CStr) -> Option<*mut c_void> {
    unsafe extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(library: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const RTLD_NOW: c_int = 2;
    unsafe {
        let library = dlopen(c"/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC".as_ptr(), RTLD_NOW);
        let found = if library.is_null() { library } else { dlsym(library, name.as_ptr()) };
        (!found.is_null()).then_some(found)
    }
}

pub fn allowed(service: &str) -> Allowed {
    type Preflight = unsafe extern "C" fn(&CFString, Option<&CFDictionary>) -> c_int;
    let Some(preflight) = symbol(c"TCCAccessPreflight") else {
        return Allowed::Yes; // can't tell: then it is tried
    };
    match unsafe { std::mem::transmute::<*mut c_void, Preflight>(preflight)(&CFString::from_str(service), None) } {
        0 => Allowed::Yes,
        1 => Allowed::No,
        _ => Allowed::Unasked,
    }
}

/// Has macOS ask the user, if it hasn't yet. `answered` comes on another thread, once they have.
pub fn ask(service: &str, answered: impl Fn(bool) + 'static) {
    type Request = unsafe extern "C" fn(&CFString, Option<&CFDictionary>, &block2::Block<dyn Fn(Bool)>);
    match symbol(c"TCCAccessRequest") {
        Some(request) => unsafe { std::mem::transmute::<*mut c_void, Request>(request)(&CFString::from_str(service), None, &RcBlock::new(move |yes: Bool| answered(yes.as_bool()))) },
        None => answered(true),
    }
}
