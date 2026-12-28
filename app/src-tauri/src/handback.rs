//! Windows plays into our virtual device only while the engine is there to pick it up.
//!
//! Whenever the engine goes away, the Windows default goes back to the output the user was
//! listening on; when the engine comes back, so does the default. "Goes away" has three shapes:
//! the user stops or quits (we do it on the way out), and the process dying without a say (a
//! crash, End task). For that one a second copy of our exe sits and waits for the first to exit:
//! `--watchdog <pid> <state file>`. It shares nothing with the app but the state file.

use freeseries::default_output::{hand_back, refuge, take_all_back, take_back, DefaultOutput, Role, ROLES};
use std::path::PathBuf;

pub const WATCHDOG: &str = "--watchdog";

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Saved {
    /// The output the engine is playing on right now: where the default goes if we vanish.
    pub fallback: Option<String>,
    /// The roles we moved away from our device, and where to, so they can be taken back.
    pub moved: Vec<Role>,
    pub moved_to: Option<String>,
}

pub trait Store {
    fn load(&self) -> Saved;
    fn save(&self, saved: &Saved);
}

pub struct FileStore(pub PathBuf);

impl Store for FileStore {
    fn load(&self) -> Saved {
        std::fs::read_to_string(&self.0).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }
    fn save(&self, saved: &Saved) {
        if let Err(e) = std::fs::write(&self.0, serde_json::to_string(saved).unwrap_or_default()) {
            log::warn!("couldn't remember where the Windows default belongs: {e}");
        }
    }
}

pub struct Handback<D: DefaultOutput, S: Store> {
    pub defaults: D,
    pub store: S,
}

impl<D: DefaultOutput, S: Store> Handback<D, S> {
    /// The engine plays on `output`. `main` is the virtual device Windows should play into, `others` what else there is.
    /// False: something is still to be taken back (our device wasn't listed, Windows refused a role). Call it again.
    pub fn running(&self, output: &str, main: Option<&str>, others: &[String]) -> bool {
        let mut saved = self.store.load();
        // It plays somewhere, so a list with nothing on it failed, and doesn't say that `moved_to` is gone.
        if let (Some(main), Some(moved_to), false) = (main, saved.moved_to.clone(), others.is_empty()) {
            let still_there = others.contains(&moved_to);
            let back = if still_there { take_back(&self.defaults, &saved.moved, &moved_to, main) } else { take_all_back(&self.defaults, &saved.moved, main) };
            if !back.is_empty() {
                log::info!("Windows plays into FreeSeries again ({back:?})");
            }
            // What Windows refused stays noted. A role the user has pointed elsewhere is theirs now.
            saved.moved.retain(|&role| {
                let now = self.defaults.get(role);
                !back.contains(&role) && if still_there { now.as_ref() == Some(&moved_to) } else { now.as_deref() != Some(main) }
            });
            if saved.moved.is_empty() {
                saved.moved_to = None;
            }
        }
        saved.fallback = Some(output.to_string());
        self.store.save(&saved);
        saved.moved_to.is_none()
    }

    /// The engine is gone or going. `ours`: every virtual device of ours. `others`: what can be listened on without us.
    /// False: Windows may still play into us (nothing else to listen on, or it refused a role). Call it again.
    pub fn away(&self, ours: &[String], others: &[String]) -> bool {
        let mut saved = self.store.load();
        let Some(playing_on) = saved.fallback.clone() else { return true }; // never played: nothing to hand back
        let Some(fallback) = refuge(&playing_on, others) else { return false };
        let moved = hand_back(&self.defaults, ours, &fallback);
        if !moved.is_empty() {
            log::info!("the engine is away: Windows plays straight to the output again ({moved:?})");
            saved.moved.extend(moved.into_iter().filter(|r| !saved.moved.contains(r)).collect::<Vec<_>>());
            saved.moved_to = Some(fallback);
            self.store.save(&saved);
        }
        !ROLES.into_iter().any(|role| self.defaults.get(role).is_some_and(|now| ours.contains(&now)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// Role to device. A role listed under "refuses" can't be set.
    struct Windows(RefCell<HashMap<String, String>>);
    impl DefaultOutput for &Windows {
        fn get(&self, role: Role) -> Option<String> {
            self.0.borrow().get(&format!("{role:?}")).cloned()
        }
        fn set(&self, role: Role, device: &str) -> Result<(), String> {
            let role = format!("{role:?}");
            if self.0.borrow().get("refuses") == Some(&role) {
                return Err("refused".into());
            }
            self.0.borrow_mut().insert(role, device.into());
            Ok(())
        }
    }
    #[derive(Default)]
    struct Memory(RefCell<Saved>);
    impl Store for &Memory {
        fn load(&self) -> Saved {
            self.0.borrow().clone()
        }
        fn save(&self, saved: &Saved) {
            *self.0.borrow_mut() = saved.clone();
        }
    }

    #[test]
    fn the_default_follows_the_engine_even_across_a_crash() {
        let windows = Windows(RefCell::new(HashMap::from([("Console".into(), "virtual".into()), ("Multimedia".into(), "virtual".into()), ("Communications".into(), "virtual".into())])));
        let memory = Memory::default();
        let ours = ["virtual".to_string()];
        let others = ["headset".to_string(), "monitor".to_string()];
        let app = Handback { defaults: &windows, store: &memory };

        app.away(&ours, &others);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"), "never played: there is nowhere to hand back to");

        app.running("headset", Some("virtual"), &others);
        // The app dies here. The watchdog is a different process: all it has is the store.
        let watchdog = Handback { defaults: &windows, store: &memory };
        watchdog.away(&ours, &others);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("headset"));
        assert_eq!((&windows).get(Role::Communications).as_deref(), Some("headset"));

        // Next start, and the headset is off this time: the engine comes up on the monitor.
        let again = Handback { defaults: &windows, store: &memory };
        again.running("monitor", Some("virtual"), &others);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));
        assert_eq!(memory.0.borrow().clone(), Saved { fallback: Some("monitor".into()), moved: vec![], moved_to: None });
    }

    #[test]
    fn a_headset_that_went_away_leaves_neither_silence_nor_a_forgotten_default() {
        let windows = Windows(RefCell::new(HashMap::from([("Console".into(), "virtual".into()), ("Multimedia".into(), "virtual".into()), ("Communications".into(), "virtual".into())])));
        let memory = Memory::default();
        let app = Handback { defaults: &windows, store: &memory };
        let (ours, speakers) = (["virtual".to_string()], ["speakers".to_string()]);
        let both = ["speakers".to_string(), "headset".to_string()];

        app.running("headset", Some("virtual"), &both);
        app.away(&ours, &speakers); // the only output of the list is unplugged
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("speakers"));

        app.running("headset", Some("virtual"), &both);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"));

        app.away(&ours, &both); // quit while on the headset, which is then unplugged: Windows picks the speakers
        for role in freeseries::default_output::ROLES {
            (&windows).set(role, "speakers").unwrap();
        }
        app.running("speakers", Some("virtual"), &speakers);
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("virtual"), "nobody chose the speakers");
    }

    fn all_on(device: &str) -> Windows {
        Windows(RefCell::new(freeseries::default_output::ROLES.map(|r| (format!("{r:?}"), device.to_string())).into()))
    }

    #[test]
    fn away_with_nowhere_to_go_is_not_done_until_there_is_somewhere() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let ours = ["virtual".to_string()];
        assert!(app.away(&ours, &[]), "never played: trying again would change nothing");

        app.running("headset", Some("virtual"), &["headset".into()]);
        assert!(!app.away(&ours, &[]), "the only output is unplugged");
        assert!(app.away(&ours, &["speakers".into()]), "others were plugged in");
        assert_eq!((&windows).get(Role::Console).as_deref(), Some("speakers"));
    }

    #[test]
    fn one_listing_without_our_device_does_not_forget_the_default() {
        let (windows, memory) = (all_on("virtual"), Memory::default());
        let app = Handback { defaults: &windows, store: &memory };
        let others = ["headset".to_string()];
        app.running("headset", Some("virtual"), &others);
        app.away(&["virtual".into()], &others);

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
        app.away(&["virtual".into()], &others);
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
        let refuse = |on: bool| drop(if on { windows.0.borrow_mut().insert("refuses".into(), "Communications".into()) } else { windows.0.borrow_mut().remove("refuses") });
        let calls = || (&windows).get(Role::Communications);

        app.running("headset", Some("virtual"), &others);
        refuse(true);
        assert!(!app.away(&ours, &others));
        refuse(false);
        assert!(app.away(&ours, &others));
        assert_eq!(calls().as_deref(), Some("headset"));

        refuse(true);
        assert!(!app.running("headset", Some("virtual"), &others));
        assert_eq!(memory.0.borrow().moved, [Role::Communications]);
        refuse(false);
        assert!(app.running("headset", Some("virtual"), &others));
        assert_eq!(calls().as_deref(), Some("virtual"));
        assert_eq!(memory.0.borrow().moved_to, None);

        // The same, and the user picks another device for calls before we get there: that stays.
        app.away(&ours, &others);
        refuse(true);
        app.running("headset", Some("virtual"), &others);
        refuse(false);
        (&windows).set(Role::Communications, "monitor").unwrap();
        assert!(app.running("headset", Some("virtual"), &others));
        assert_eq!(calls().as_deref(), Some("monitor"));
    }
}
