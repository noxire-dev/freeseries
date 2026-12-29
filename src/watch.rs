//! Hearing from the system that an audio device came, went, or was switched on or off.

#[cfg(windows)]
mod windows;
#[cfg(target_os = "macos")]
pub use crate::mac::watch::{Watch, devices};
#[cfg(windows)]
pub use self::windows::{Watch, devices};

/// Passes a burst of calls on as one, `pause` after its first: Windows says a device's arrival several times over, and
/// its list isn't complete at the first. A call that comes while `act` runs is another burst. Never blocks its caller.
pub fn settled(pause: std::time::Duration, act: impl Fn() + Send + 'static) -> impl Fn() + Send + Sync + 'static {
    let (said, heard) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        while heard.recv().is_ok() {
            std::thread::sleep(pause);
            while heard.try_recv().is_ok() {}
            act();
        }
    });
    move || _ = said.send(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn a_burst_is_passed_on_once_and_the_next_one_again() {
        let (acted, acts) = std::sync::mpsc::channel();
        let say = super::settled(Duration::from_millis(30), move || _ = acted.send(()));
        for _ in 0..2 {
            (0..20).for_each(|_| say());
            acts.recv_timeout(Duration::from_secs(5)).expect("told");
            assert!(acts.recv_timeout(Duration::from_millis(90)).is_err(), "twenty calls are one");
        }
    }
}
