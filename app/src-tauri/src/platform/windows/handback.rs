//! Windows plays into our virtual device only while the engine is there to pick it up.
//!
//! Whenever the engine goes away, the Windows default goes back to the output the user was
//! listening on; when the engine comes back, so does the default. "Goes away" has three shapes:
//! the user stops or quits (we do it on the way out), and the process dying without a say (a
//! crash, End task). For that one a second copy of our exe sits and waits for the first to exit:
//! `--watchdog <pid> <state file>`. It shares nothing with the app but the state file, and a lock beside it that says
//! whether a FreeSeries is running.

use freeseries::platform::default_output::{hand_back, refuge, take_all_back, take_back, DefaultOutput, Level, Role, Volumes, ROLES};
use std::fs::{File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const WATCHDOG: &str = "--watchdog";

/// How often moving the Windows default is tried again while it isn't finished, and how often anyone looks whether it is
/// still where it belongs: each try lists every device three times, and one that Windows refuses is a line in the log.
pub const RETRY: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Saved {
    /// The output the engine is playing on right now: where the default goes if we vanish.
    pub fallback: Option<String>,
    /// The roles we moved away from our device, and where to, so they can be taken back.
    pub moved: Vec<Role>,
    pub moved_to: Option<String>,
    /// The roles Windows refused to give back to us, and what they pointed at then.
    #[serde(default)]
    pub refused: Vec<(Role, String)>,
    /// The outputs whose own volume we turned down when they took over from us.
    #[serde(default)]
    pub turned_down: Vec<TurnedDown>,
}

/// The volume keys move our device while we play. The output has a volume of its own, often 100 %, and would play at that
/// the moment Windows plays to it directly.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct TurnedDown {
    pub device: String,
    pub was: Level,
    pub set: Level,
    /// The part of it that was our own slider.
    pub slider_db: f32,
}

pub trait Store {
    fn load(&self) -> Saved;
    fn save(&self, saved: &Saved);
}

pub struct FileStore(pub PathBuf);

impl Store for FileStore {
    fn load(&self) -> Saved {
        let text = match std::fs::read_to_string(&self.0) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Saved::default(),
            text => text.map_err(|e| e.to_string()),
        };
        text.and_then(|text| serde_json::from_str(&text).map_err(|e| e.to_string())).unwrap_or_else(|e| {
            // Something played once, or there would be no file. No device has this name, so `refuge` takes the first there is.
            log::warn!("the note about the Windows default can't be read: {e}");
            Saved { fallback: Some(String::new()), ..Saved::default() }
        })
    }
    /// Beside it first, and down to the disk, so that a PC that dies in the middle leaves the old one whole.
    fn save(&self, saved: &Saved) {
        use std::io::Write;
        let new = self.0.with_extension("new");
        let text = serde_json::to_string(saved).unwrap_or_default();
        let written = File::create(&new).and_then(|mut file| file.write_all(text.as_bytes()).and_then(|_| file.sync_all()));
        if let Err(e) = written.and_then(|_| std::fs::rename(&new, &self.0)) {
            log::warn!("couldn't remember where the Windows default belongs: {e}");
        }
    }
}

pub struct Handback<D: DefaultOutput, S: Store> {
    pub defaults: D,
    pub store: S,
}

impl<D: DefaultOutput + Volumes, S: Store> Handback<D, S> {
    /// The engine plays on `output`. `main` is the virtual device Windows should play into, `others` what else there is.
    /// False: something is still to be taken back (our device wasn't listed, Windows refused a role). Call it again.
    pub fn running(&self, output: &str, main: Option<&str>, others: &[String]) -> bool {
        let mut saved = self.store.load();
        // It plays somewhere, so a list with nothing on it failed, and doesn't say that `moved_to` is gone.
        if let (Some(main), Some(moved_to), false) = (main, saved.moved_to.clone(), others.is_empty()) {
            let still_there = others.contains(&moved_to);
            // Moved since Windows refused it, off a device that is still there: somebody chose that.
            let refused = std::mem::take(&mut saved.refused);
            let theirs = |role: Role| refused.iter().any(|(r, was)| *r == role && others.contains(was) && self.defaults.get(role).as_ref() != Some(was));
            saved.moved.retain(|&role| !theirs(role));
            let back = if still_there { take_back(&self.defaults, &saved.moved, &moved_to, main) } else { take_all_back(&self.defaults, &saved.moved, main) };
            if !back.is_empty() {
                log::info!("Windows plays into FreeSeries again ({back:?})");
            }
            // What Windows refused stays noted. A role the user has pointed elsewhere is theirs now.
            saved.moved.retain(|&role| {
                let now = self.defaults.get(role);
                !back.contains(&role) && if still_there { now.as_ref() == Some(&moved_to) } else { now.as_deref() != Some(main) }
            });
            saved.refused = saved.moved.iter().filter_map(|&role| Some((role, self.defaults.get(role)?))).collect();
            if saved.moved.is_empty() {
                saved.moved_to = None;
            }
        }
        if let (Some(main), false) = (main, others.is_empty()) {
            self.turn_back_up(&mut saved, main, others);
        }
        saved.fallback = Some(output.to_string());
        self.store.save(&saved);
        saved.moved_to.is_none()
    }

    /// `main` takes over from the outputs we had turned down, so they get their own volume back.
    fn turn_back_up(&self, saved: &mut Saved, main: &str, others: &[String]) {
        let console = self.defaults.get(Role::Console);
        let (moved, moved_to) = (&saved.moved, &saved.moved_to);
        saved.turned_down.retain(|t| {
            // Apps still play straight to it: it would get louder.
            if console.as_ref() == Some(&t.device) || (!moved.is_empty() && moved_to.as_ref() == Some(&t.device)) || !others.contains(&t.device) {
                return true;
            }
            let Some(now) = self.defaults.level(&t.device) else { return true };
            let mut back = t.was;
            if !now.is(&t.set) {
                if console.as_deref() != Some(main) {
                    return false; // somebody chose that level, and we don't take over from it
                }
                // Turned up or down while we were away. What is heard stays as it is, on our volume from here on, or the
                // output would hold ours down for good. Ours first: it is the output that gets louder.
                back = Level { db: t.was.db.max(now.db), muted: t.was.muted && now.muted };
                if let Err(e) = self.defaults.set_level(main, Level { db: (now.db - back.db - t.slider_db).min(0.0), muted: now.muted }) {
                    log::warn!("FreeSeries' volume couldn't follow the output's, which stays as it is: {e}");
                    return false;
                }
            }
            match self.defaults.set_level(&t.device, back) {
                Ok(()) => log::info!("the output has its own volume back: {:.0} dB", back.db),
                Err(e) => log::warn!("the output couldn't get its volume back: {e}"),
            }
            false
        });
    }

    /// Windows is about to play to `to` itself. Until now it was heard through `main`, at that one's volume and `slider`
    /// (a gain; muted in our mixer it says nothing about the level).
    fn turn_down(&self, saved: &mut Saved, main: &str, to: &str, slider: f32) {
        if saved.turned_down.iter().any(|t| t.device == to) {
            return; // it is down already, or somebody has moved it since
        }
        let (Some(ours), Some(was)) = (self.defaults.level(main), self.defaults.level(to)) else { return };
        let slider_db = if slider > 0.0 { 20.0 * slider.min(1.0).log10() } else { 0.0 };
        let set = Level { db: (was.db + ours.db.min(0.0) + slider_db).max(Level::SILENT_DB), muted: was.muted || ours.muted };
        if set.is(&was) {
            return;
        }
        // Noted first: if we die in between, the next start finds an output nobody has turned down, and leaves it.
        saved.turned_down.push(TurnedDown { device: to.into(), was, set, slider_db });
        self.store.save(saved);
        if let Err(e) = self.defaults.set_level(to, set) {
            log::warn!("the output couldn't be turned down to what was heard: {e}");
            saved.turned_down.pop();
        } else if let (Some(t), Some(got)) = (saved.turned_down.last_mut(), self.defaults.level(to)) {
            log::info!("the output takes over at {:.0} dB, its own volume was {:.0} dB", got.db, was.db);
            t.set = got; // devices have steps and a lowest level
        }
        self.store.save(saved);
    }

    /// The engine is gone or going. `ours`: every virtual device of ours. `others`: what can be listened on without us.
    /// `slider`: the gain of Main's channel in our mixer.
    /// False: Windows may still play into us (nothing else to listen on, or it refused a role). Call it again.
    pub fn away(&self, ours: &[String], others: &[String], slider: f32) -> bool {
        let mut saved = self.store.load();
        let Some(playing_on) = saved.fallback.clone() else { return true }; // never played: nothing to hand back
        let Some(fallback) = refuge(&playing_on, others) else { return false };
        // Only for what most sound goes to. With calls alone on us, the output is in use already at a volume somebody chose.
        if let Some(main) = self.defaults.get(Role::Console).filter(|now| ours.contains(now)) {
            self.turn_down(&mut saved, &main, &fallback, slider);
        }
        let moved = hand_back(&self.defaults, ours, &fallback);
        if !moved.is_empty() {
            log::info!("the engine is away: Windows plays straight to the output again ({moved:?})");
            saved.refused.retain(|(role, _)| !moved.contains(role));
            saved.moved.extend(moved.into_iter().filter(|r| !saved.moved.contains(r)).collect::<Vec<_>>());
            saved.moved_to = Some(fallback);
            self.store.save(&saved);
        }
        !ROLES.into_iter().any(|role| self.defaults.get(role).is_some_and(|now| ours.contains(&now)))
    }
}

/// Only one hand-back or take-back at a time, and none by `follow_engine` once the app is leaving: each reads the file,
/// moves the default and writes the file, and one in between would be forgotten.
#[derive(Default)]
pub struct Turn(Mutex<bool>);

impl Turn {
    /// `None`: the app is leaving, and it wasn't done.
    pub fn unless_leaving<T>(&self, act: impl FnOnce() -> T) -> Option<T> {
        let leaving = self.0.lock().unwrap();
        (!*leaving).then(act)
    }

    /// Waits for the one that is at it.
    pub fn leave(&self) {
        *self.0.lock().unwrap() = true;
    }
}

/// When `follow_engine` has something to do about the default.
pub struct Upkeep {
    done: bool,
    looked: Instant,
    /// The defaults as the last hand-back left them.
    left: [Option<String>; 3],
}

impl Upkeep {
    /// Not done: nobody handed back if the PC went down while we played.
    pub fn start(now: Instant) -> Upkeep {
        Upkeep { done: false, looked: now, left: Default::default() }
    }

    /// `moved`: the engine went away or came back, or plays elsewhere. While it is `away`, Windows may still pick one of
    /// our devices by itself, when the one we handed it to is unplugged. While it plays, a default that moves stays moved.
    pub fn due(&mut self, moved: bool, away: bool, defaults: &impl DefaultOutput, now: Instant) -> bool {
        if moved {
            return true;
        }
        if now.duration_since(self.looked) < RETRY {
            return false;
        }
        self.looked = now;
        !self.done || (away && ROLES.map(|role| defaults.get(role)) != self.left)
    }

    pub fn did(&mut self, done: bool, defaults: &impl DefaultOutput, now: Instant) {
        *self = Upkeep { done, looked: now, left: ROLES.map(|role| defaults.get(role)) };
    }

    pub fn done(&self) -> bool {
        self.done
    }
}

/// The lock that says a FreeSeries is running, beside the state file. Windows lets go of it when its process ends.
pub fn lock_file(state_file: &Path) -> PathBuf {
    state_file.with_extension("lock")
}

/// Takes that lock for the app; it is held until the result is dropped. A watchdog in the middle of a try has it for a
/// moment, so it is waited for, but not for ever.
pub fn claim(lock: &Path, patience: Duration) -> Result<File, String> {
    let file = OpenOptions::new().write(true).create(true).truncate(false).open(lock).map_err(|e| e.to_string())?;
    let start = Instant::now();
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) if start.elapsed() < patience => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// For the watchdog of an app that is gone and left Windows playing into nothing: goes on, a pause before each try, until `hand_back` is done, a FreeSeries runs again, or our files are gone (uninstalled). It has the lock during a try,
/// so it never takes the default from an app that is just starting.
pub fn keep_trying(lock: &Path, pauses: impl IntoIterator<Item = Duration>, mut hand_back: impl FnMut() -> bool) {
    for pause in pauses {
        std::thread::sleep(pause);
        let Ok(file) = OpenOptions::new().write(true).open(lock) else { return };
        if file.try_lock().is_err() || hand_back() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::iter::repeat;
    use std::collections::HashMap;

    /// Role to device. A role listed under "refuses" can't be set.
    struct Windows(Mutex<HashMap<String, String>>);
    impl DefaultOutput for &Windows {
        fn get(&self, role: Role) -> Option<String> {
            self.0.lock().unwrap().get(&format!("{role:?}")).cloned()
        }
        fn set(&self, role: Role, device: &str) -> Result<(), String> {
            let role = format!("{role:?}");
            if self.0.lock().unwrap().get("refuses") == Some(&role) {
                return Err("refused".into());
            }
            self.0.lock().unwrap().insert(role, device.into());
            Ok(())
        }
    }
    /// In the same map: "volume of headset" to "-20 false". A device without one has no volume.
    impl Volumes for &Windows {
        fn level(&self, device: &str) -> Option<Level> {
            let text = self.0.lock().unwrap().get(&format!("volume of {device}")).cloned()?;
            let (db, muted) = text.split_once(' ').unwrap();
            Some(Level { db: db.parse().unwrap(), muted: muted.parse().unwrap() })
        }
        fn set_level(&self, device: &str, level: Level) -> Result<(), String> {
            let lowest = -60.0f32; // as devices have one
            self.0.lock().unwrap().insert(format!("volume of {device}"), format!("{} {}", level.db.max(lowest), level.muted));
            Ok(())
        }
    }
    #[derive(Default)]
    struct Memory(Mutex<Saved>);
    impl Store for &Memory {
        fn load(&self) -> Saved {
            self.0.lock().unwrap().clone()
        }
        fn save(&self, saved: &Saved) {
            *self.0.lock().unwrap() = saved.clone();
        }
    }

    #[test]
    fn the_default_follows_the_engine_even_across_a_crash() {
        let windows = Windows(Mutex::new(HashMap::from([("Console".into(), "virtual".into()), ("Multimedia".into(), "virtual".into()), ("Communications".into(), "virtual".into())])));
        let memory = Memory::default();
        let ours = ["virtual".to_string()];
        let others = ["headset".to_string(), "monitor".to_string()];
        let app = Handback { defaults: &windows, store: &memory };

        app.away(&ours, &others, 1.0);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"), "never played: there is nowhere to hand back to");

        app.running("headset", Some("virtual"), &others);
        // The app dies here. The watchdog is a different process: all it has is the store.
        let watchdog = Handback { defaults: &windows, store: &memory };
        watchdog.away(&ours, &others, 1.0);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("headset"));
        assert_eq!((&windows).get(Role::Communications).as_deref(), Some("headset"));

        // Next start, and the headset is off this time: the engine comes up on the monitor.
        let again = Handback { defaults: &windows, store: &memory };
        again.running("monitor", Some("virtual"), &others);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));
        assert_eq!(memory.0.lock().unwrap().clone(), Saved { fallback: Some("monitor".into()), ..Saved::default() });
    }

    #[test]
    fn a_headset_that_went_away_leaves_neither_silence_nor_a_forgotten_default() {
        let windows = Windows(Mutex::new(HashMap::from([("Console".into(), "virtual".into()), ("Multimedia".into(), "virtual".into()), ("Communications".into(), "virtual".into())])));
        let memory = Memory::default();
        let app = Handback { defaults: &windows, store: &memory };
        let (ours, speakers) = (["virtual".to_string()], ["speakers".to_string()]);
        let both = ["speakers".to_string(), "headset".to_string()];

        app.running("headset", Some("virtual"), &both);
        app.away(&ours, &speakers, 1.0); // the only output of the list is unplugged
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("speakers"));

        app.running("headset", Some("virtual"), &both);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));

        app.away(&ours, &both, 1.0); // quit while on the headset, which is then unplugged: Windows picks the speakers
        for role in freeseries::platform::default_output::ROLES {
            (&windows).set(role, "speakers").unwrap();
        }
        app.running("speakers", Some("virtual"), &speakers);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"), "nobody chose the speakers");
    }

    fn all_on(device: &str) -> Windows {
        Windows(Mutex::new(freeseries::platform::default_output::ROLES.map(|r| (format!("{r:?}"), device.to_string())).into()))
    }

    #[test]
    fn away_with_nowhere_to_go_is_not_done_until_there_is_somewhere() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let ours = ["virtual".to_string()];
        assert!(app.away(&ours, &[], 1.0), "never played: trying again would change nothing");

        app.running("headset", Some("virtual"), &["headset".into()]);
        assert!(!app.away(&ours, &[], 1.0), "the only output is unplugged");
        assert!(app.away(&ours, &["speakers".into()], 1.0), "others were plugged in");
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("speakers"));
    }

    #[test]
    fn one_listing_without_our_device_does_not_forget_the_default() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let others = ["headset".to_string()];
        app.running("headset", Some("virtual"), &others);
        app.away(&["virtual".into()], &others, 1.0);

        assert!(!app.running("headset", None, &others), "still owed");
        assert!(app.running("headset", Some("virtual"), &others));
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));
    }

    #[test]
    fn a_failed_listing_is_not_taken_for_a_headset_that_is_gone() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let others = ["headset".to_string(), "monitor".to_string()];
        app.running("headset", Some("virtual"), &others);
        app.away(&["virtual".into()], &others, 1.0);
        (&windows).set(Role::Communications, "monitor").unwrap(); // the user's own choice

        assert!(!app.running("headset", Some("virtual"), &[]), "still owed");
        assert!(app.running("headset", Some("virtual"), &others));
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));
        assert_eq!((&windows).get(Role::Communications).as_deref(), Some("monitor"));
    }

    #[test]
    fn a_role_windows_refused_to_move_is_tried_again() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let (ours, others) = (["virtual".to_string()], ["headset".to_string()]);
        let refuse = |on: bool| drop(if on { windows.0.lock().unwrap().insert("refuses".into(), "Communications".into()) } else { windows.0.lock().unwrap().remove("refuses") });
        let calls = || (&windows).get(Role::Communications);

        app.running("headset", Some("virtual"), &others);
        refuse(true);
        assert!(!app.away(&ours, &others, 1.0));
        refuse(false);
        assert!(app.away(&ours, &others, 1.0));
        assert_eq!(calls().as_deref(), Some("headset"));

        refuse(true);
        assert!(!app.running("headset", Some("virtual"), &others));
        assert_eq!(memory.0.lock().unwrap().moved, [Role::Communications]);
        refuse(false);
        assert!(app.running("headset", Some("virtual"), &others));
        assert_eq!(calls().as_deref(), Some("virtual"));
        assert_eq!(memory.0.lock().unwrap().moved_to, None);

        // The same, and the user picks another device for calls before we get there: that stays.
        app.away(&ours, &others, 1.0);
        refuse(true);
        app.running("headset", Some("virtual"), &others);
        refuse(false);
        (&windows).set(Role::Communications, "monitor").unwrap();
        assert!(app.running("headset", Some("virtual"), &others));
        assert_eq!(calls().as_deref(), Some("monitor"));
    }

    fn ours() -> [String; 1] { ["virtual".to_string()] } // used by all four

    #[test]
    fn after_a_power_cut_with_no_output_on_windows_gets_its_default_back() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        memory.0.lock().unwrap().fallback = Some("headset".into()); // it played; then the power went, so nobody handed back
        let app = Handback { defaults: &windows, store: &memory };
        let start = Instant::now();
        let mut upkeep = Upkeep::start(start);
        // Stopped, or Reconnecting and never Running since the start.
        let mut tries = 0;
        for second in 0..3600 {
            let now = start + Duration::from_secs(second);
            if upkeep.due(false, true, &&windows, now) {
                tries += 1;
                let done = app.away(&ours(), &["speakers".into()], 1.0);
                upkeep.did(done, &&windows, now);
            }
        }
        assert_eq!(tries, 1, "listing the devices every few seconds for nothing");
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("speakers"), "an hour later");
    }

    #[test]
    fn quit_while_the_default_is_being_seen_to_keeps_what_is_owed() {
        /// `let_go` on the main thread, right after `follow_engine`'s thread has read the file.
        struct Quit<'a>(&'a Memory, std::sync::mpsc::Sender<()>);
        impl Store for Quit<'_> {
            fn load(&self) -> Saved {
                let read = self.0.load();
                self.1.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(50)); // all the time it needs, if it doesn't wait for us
                read
            }
            fn save(&self, saved: &Saved) {
                self.0.save(saved)
            }
        }
        let (windows, memory, turn) = (all_on("virtual"), Memory::default(), Turn::default());
        let others = ["headset".to_string(), "monitor".to_string()];
        Handback { defaults: &windows, store: &memory }.running("headset", Some("virtual"), &others);
        let (read, quit) = std::sync::mpsc::channel();
        std::thread::scope(|s| {
            let (turn, windows, memory, others) = (&turn, &windows, &memory, &others);
            s.spawn(move || {
                quit.recv().unwrap();
                turn.leave();
                Handback { defaults: windows, store: memory }.away(&ours(), others, 1.0);
            });
            // The audio has just moved.
            turn.unless_leaving(|| Handback { defaults: windows, store: Quit(memory, read) }.running("monitor", Some("virtual"), others));
        });
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("monitor"));
        assert_eq!(turn.unless_leaving(|| ()), None, "nobody takes it back while the app is leaving");
        Handback { defaults: &windows, store: &memory }.running("headset", Some("virtual"), &others); // the next start
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));
    }

    #[test]
    fn a_half_written_file_does_not_leave_windows_playing_into_nothing() {
        let file = std::env::temp_dir().join(format!("freeseries-handback-{}.json", std::process::id()));
        std::fs::write(&file, "{\"fallback\":\"head").unwrap();
        let windows = all_on("virtual");
        let done = Handback { defaults: &windows, store: FileStore(file.clone()) }.away(&ours(), &["speakers".into()], 1.0);
        std::fs::remove_file(&file).unwrap();
        assert_eq!((done, (&windows).get(Role::Console).as_deref()), (true, Some("speakers")));
    }

    #[test]
    fn a_calls_device_picked_after_a_refusal_stays() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        app.running("headset", Some("virtual"), &["headset".into(), "monitor".into()]);
        app.away(&ours(), &["headset".into(), "monitor".into()], 1.0);
        let left = ["monitor".to_string(), "speakers".to_string()]; // the headset is unplugged, Windows picks the speakers
        for role in ROLES { (&windows).set(role, "speakers").unwrap(); }
        windows.0.lock().unwrap().insert("refuses".into(), "Communications".into());
        assert!(!app.running("monitor", Some("virtual"), &left));
        windows.0.lock().unwrap().remove("refuses");
        (&windows).set(Role::Communications, "monitor").unwrap(); // the user, in Windows
        app.running("monitor", Some("virtual"), &left); // 5 s later
        assert_eq!((&windows).get(Role::Communications).as_deref(), Some("monitor"));
    }

    #[test]
    fn a_default_that_falls_back_to_us_after_stop_is_handed_back_and_one_the_user_picks_stays() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let mut now = Instant::now();
        let mut upkeep = Upkeep::start(now);
        let mut five_seconds_later = |away: bool, others: &[String]| {
            now += RETRY;
            let due = upkeep.due(false, away, &&windows, now);
            if due {
                let done = app.away(&ours(), others, 1.0);
                upkeep.did(done, &&windows, now);
            }
            due
        };
        app.running("headset", Some("virtual"), &["headset".into()]);
        assert!(five_seconds_later(true, &["headset".into(), "speakers".into()])); // Stop
        assert!(!five_seconds_later(true, &["headset".into(), "speakers".into()]));

        ROLES.into_iter().for_each(|role| (&windows).set(role, "virtual").unwrap()); // the headset is unplugged, and this is what Windows picks
        assert!(five_seconds_later(true, &["speakers".into()]));
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("speakers"));

        ROLES.into_iter().for_each(|role| (&windows).set(role, "monitor").unwrap()); // the user, in Windows
        five_seconds_later(true, &["speakers".into(), "monitor".into()]);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("monitor"));

        ROLES.into_iter().for_each(|role| (&windows).set(role, "speakers").unwrap());
        assert!(!five_seconds_later(false, &["speakers".into()]), "it plays: whatever the default is, somebody may want it");
    }

    const fn db(db: f32) -> Level {
        Level { db, muted: false }
    }

    /// FreeSeries at -20 dB on a headset whose own volume is at -2, and its Game slider at half (-6 dB).
    fn playing_quietly() -> (Windows, Memory, [String; 2]) {
        let (windows, memory, others) = (all_on("virtual"), Memory::default(), ["headset".to_string(), "monitor".to_string()]);
        (&windows).set_level("virtual", db(-20.0)).unwrap();
        (&windows).set_level("headset", db(-2.0)).unwrap();
        Handback { defaults: &windows, store: &memory }.running("headset", Some("virtual"), &others);
        (windows, memory, others)
    }

    #[test]
    fn the_output_takes_over_at_the_level_that_was_heard_and_gets_its_own_back() {
        let (windows, memory, others) = playing_quietly();
        let app = Handback { defaults: &windows, store: &memory };
        let level = |device: &str| (&windows).level(device).unwrap();
        for _ in 0..3 {
            app.away(&ours(), &others, 0.5);
            assert!(level("headset").is(&db(-28.0)), "{:?}", level("headset"));
            app.away(&ours(), &others, 0.5); // Stop, and then Quit
            assert!(level("headset").is(&db(-28.0)), "once is enough");
            app.running("headset", Some("virtual"), &others);
            assert_eq!((level("headset"), level("virtual")), (db(-2.0), db(-20.0)));
        }
        assert_eq!(memory.0.lock().unwrap().turned_down, []);

        // Muted stays muted, and only until we are back.
        (&windows).set_level("virtual", Level { db: -20.0, muted: true }).unwrap();
        app.away(&ours(), &others, 0.0);
        assert!(level("headset").is(&Level { db: -22.0, muted: true }));
        app.running("headset", Some("virtual"), &others);
        assert_eq!(level("headset"), db(-2.0));
    }

    #[test]
    fn a_volume_moved_while_we_were_away_is_carried_over() {
        // Heard before, the output's volume moved to, and then: ours, and the output's. The sum, slider included, is what was set.
        for (moved_to, ours_then, output_then) in [(-18.0, -10.0, -2.0), (-38.0, -30.0, -2.0), (0.0, 0.0, 0.0)] {
            let (windows, memory, others) = playing_quietly();
            let app = Handback { defaults: &windows, store: &memory };
            app.away(&ours(), &others, 0.5);
            (&windows).set_level("headset", db(moved_to)).unwrap();
            app.running("headset", Some("virtual"), &others);
            let (main, output) = ((&windows).level("virtual").unwrap(), (&windows).level("headset").unwrap());
            assert!(main.is(&db(ours_then)) && output.is(&db(output_then)), "{moved_to}: {main:?} {output:?}");
        }
    }

    #[test]
    fn a_volume_that_is_not_ours_to_move_stays() {
        // Only calls play into us, and music straight to the headset.
        let (windows, memory, others) = playing_quietly();
        let app = Handback { defaults: &windows, store: &memory };
        (&windows).set(Role::Console, "headset").unwrap();
        app.away(&ours(), &others, 1.0);
        assert_eq!((&windows).level("headset"), Some(db(-2.0)));

        // The headset is still what Windows plays to after the start: putting its volume back would be a jump.
        let (windows, memory, others) = playing_quietly();
        let app = Handback { defaults: &windows, store: &memory };
        app.away(&ours(), &others, 1.0);
        windows.0.lock().unwrap().insert("refuses".into(), "Console".into());
        assert!(!app.running("headset", Some("virtual"), &others));
        assert_eq!((&windows).level("headset"), Some(db(-22.0)));
        windows.0.lock().unwrap().remove("refuses");
        assert!(app.running("headset", Some("virtual"), &["monitor".into(), "headset".into()]));
        assert_eq!((&windows).level("headset"), Some(db(-2.0)));

        // Unplugged when we start: it gets its volume back when it is there again.
        app.away(&ours(), &others, 1.0);
        app.running("monitor", Some("virtual"), &["monitor".into()]);
        assert_eq!((&windows).level("headset"), Some(db(-22.0)));
        app.running("headset", Some("virtual"), &others);
        assert_eq!((&windows).level("headset"), Some(db(-2.0)));
    }

    /// A folder of its own, gone afterwards.
    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Folder {
            let dir = std::env::temp_dir().join(format!("freeseries-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Folder(dir)
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_watchdog_goes_on_until_there_is_somewhere_to_play() {
        let folder = Folder::new("somewhere");
        let lock = lock_file(&folder.0.join("handback.json"));
        drop(claim(&lock, Duration::ZERO).unwrap()); // the app ran, and is gone
        let mut tries = 0;
        keep_trying(&lock, repeat(Duration::from_millis(1)), || {
            tries += 1;
            assert!(claim(&lock, Duration::ZERO).is_err(), "an app that starts now waits for this try to end");
            tries == 4
        });
        assert_eq!(tries, 4);
        assert!(claim(&lock, Duration::ZERO).is_ok());
    }

    #[test]
    fn a_watchdog_ends_when_freeseries_runs_again_or_is_uninstalled() {
        let folder = Folder::new("again");
        let lock = lock_file(&folder.0.join("handback.json"));
        let mut app = None;
        drop(claim(&lock, Duration::ZERO).unwrap());
        std::thread::scope(|s| {
            let watchdog = s.spawn(|| keep_trying(&lock, repeat(Duration::from_millis(5)), || false));
            std::thread::sleep(Duration::from_millis(30));
            assert!(!watchdog.is_finished());
            app = Some(claim(&lock, Duration::from_millis(300)).unwrap());
            watchdog.join().unwrap();
        });
        keep_trying(&lock, repeat(Duration::ZERO), || panic!("the default belongs to the app that runs"));
        drop(app);
        std::fs::remove_file(&lock).unwrap();
        keep_trying(&lock, repeat(Duration::ZERO), || panic!("uninstalled"));
        assert!(!lock.exists());
    }
}
