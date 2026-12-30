//! The presets someone made in SteelSeries Sonar, read from its database file. Works whether GG runs or not, and never
//! writes there: a copy is read, with the SQLite that comes with Windows.

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};

use serde_json::Value;

/// One preset as Sonar keeps it. `app/src/sonar.ts` turns `data` into one of ours.
#[derive(serde::Serialize)]
pub struct SonarPreset {
    name: String,
    /// Sonar's own numbers: 1 Game, 2 Chat, 3 microphone, 4 Media, 5 Aux.
    channel: i32,
    /// JSON.
    data: String,
    /// It is what that channel plays with in Sonar.
    active: bool,
}

/// The user's own presets, and the built-in ones they changed. `None`: Sonar has never been on this PC.
pub fn presets() -> Result<Option<Vec<SonarPreset>>, String> {
    let programs = std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into());
    let file = Path::new(&programs).join(r"SteelSeries\GG\apps\sonar\db\database.db");
    if !file.exists() {
        return Ok(None);
    }
    // GG can write while the copy is made, which leaves a broken one. The next is good.
    let found = read_copy(&file).or_else(|_| read_copy(&file));
    match &found {
        Ok(presets) => log::info!("{} presets of the user's own in Sonar", presets.len()),
        Err(e) => log::warn!("Sonar's presets can't be read: {e}"),
    }
    found.map(Some)
}

/// A folder of our own that goes away again.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> std::io::Result<Self> {
        static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("freeseries-sonar-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        Ok(Scratch(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn read_copy(file: &Path) -> Result<Vec<SonarPreset>, String> {
    let scratch = Scratch::new().map_err(|e| e.to_string())?;
    let copy = scratch.0.join("database.db");
    std::fs::copy(file, &copy).map_err(|e| e.to_string())?;
    // What was being written goes with it, so SQLite can put the copy right.
    for beside in ["-journal", "-wal"] {
        let from = PathBuf::from(format!("{}{beside}", file.display()));
        if from.exists() {
            std::fs::copy(from, scratch.0.join(format!("database.db{beside}"))).map_err(|e| e.to_string())?;
        }
    }
    read(&copy)
}

const OWN: &CStr = c"SELECT c.name, c.vad, c.data, s.config_id IS NOT NULL, \
    CASE c.is_preset WHEN 0 THEN '' ELSE c.default_data END FROM configs c \
    LEFT JOIN selected_config s ON s.config_id = c.id AND s.vad = c.vad \
    WHERE c.is_preset = 0 OR c.data <> c.default_data ORDER BY c.vad, c.name COLLATE NOCASE";

fn read(file: &Path) -> Result<Vec<SonarPreset>, String> {
    let db = Db::open(file)?;
    let mut rows = db.rows(OWN)?;
    let mut presets = Vec::new();
    while rows.next()? {
        if same(&rows.text(2), &rows.text(4)) {
            continue;
        }
        presets.push(SonarPreset { name: rows.text(0), channel: rows.number(1), data: rows.text(2), active: rows.number(3) != 0 });
    }
    Ok(presets)
}

/// Sonar writes the presets it comes with anew at times: other spacing, `1` for `1.0`, and nothing changed.
fn same(data: &str, factory: &str) -> bool {
    fn plain(mut value: Value) -> Value {
        match &mut value {
            Value::Number(n) => return n.as_f64().into(),
            Value::Array(all) => all.iter_mut().for_each(|v| *v = plain(v.take())),
            Value::Object(all) => all.values_mut().for_each(|v| *v = plain(v.take())),
            _ => {}
        }
        value
    }
    let read = |json| serde_json::from_str(json).ok().map(plain);
    read(data).is_some_and(|data| Some(data) == read(factory))
}

#[link(name = "winsqlite3", kind = "raw-dylib")] // part of Windows since 10
unsafe extern "system" {
    fn sqlite3_open_v2(file: *const c_char, db: *mut *mut c_void, flags: c_int, vfs: *const c_char) -> c_int;
    fn sqlite3_close(db: *mut c_void) -> c_int;
    fn sqlite3_errmsg(db: *mut c_void) -> *const c_char;
    fn sqlite3_prepare_v2(db: *mut c_void, sql: *const c_char, len: c_int, rows: *mut *mut c_void, tail: *mut *const c_char) -> c_int;
    fn sqlite3_step(rows: *mut c_void) -> c_int;
    fn sqlite3_column_text(rows: *mut c_void, column: c_int) -> *const c_char;
    fn sqlite3_column_int(rows: *mut c_void, column: c_int) -> c_int;
    fn sqlite3_finalize(rows: *mut c_void) -> c_int;
}

const OK: c_int = 0;
const ROW: c_int = 100;
const DONE: c_int = 101;
/// Read and write, without making a file: a copy with a journal beside it has to be put right first.
const EXISTING: c_int = 2;

struct Db(*mut c_void);

impl Db {
    fn open(file: &Path) -> Result<Self, String> {
        let name = CString::new(file.to_str().ok_or("the folder's name isn't text")?).map_err(|e| e.to_string())?;
        let mut db = Db(std::ptr::null_mut());
        let result = unsafe { sqlite3_open_v2(name.as_ptr(), &mut db.0, EXISTING, std::ptr::null()) };
        if result == OK { Ok(db) } else { Err(db.error()) } // it is there to be closed either way
    }

    fn error(&self) -> String {
        unsafe { CStr::from_ptr(sqlite3_errmsg(self.0)) }.to_string_lossy().into_owned()
    }

    fn rows(&self, sql: &CStr) -> Result<Rows<'_>, String> {
        let mut rows = std::ptr::null_mut();
        let result = unsafe { sqlite3_prepare_v2(self.0, sql.as_ptr(), -1, &mut rows, std::ptr::null_mut()) };
        if result == OK { Ok(Rows { rows, db: self }) } else { Err(self.error()) }
    }
}

impl Drop for Db {
    fn drop(&mut self) {
        unsafe { sqlite3_close(self.0) };
    }
}

struct Rows<'a> {
    rows: *mut c_void,
    db: &'a Db,
}

impl Rows<'_> {
    fn next(&mut self) -> Result<bool, String> {
        match unsafe { sqlite3_step(self.rows) } {
            ROW => Ok(true),
            DONE => Ok(false),
            _ => Err(self.db.error()),
        }
    }

    /// NULL is empty.
    fn text(&self, column: c_int) -> String {
        let text = unsafe { sqlite3_column_text(self.rows, column) };
        if text.is_null() { String::new() } else { unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned() }
    }

    fn number(&self, column: c_int) -> c_int {
        unsafe { sqlite3_column_int(self.rows, column) }
    }
}

impl Drop for Rows<'_> {
    fn drop(&mut self) {
        unsafe { sqlite3_finalize(self.rows) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database with Sonar's tables in it, as far as we read them.
    fn made(sql: &[&CStr]) -> (Scratch, PathBuf) {
        let scratch = Scratch::new().unwrap();
        let file = scratch.0.join("made ü.db");
        std::fs::write(&file, []).unwrap();
        let db = Db::open(&file).unwrap();
        for one in sql {
            assert!(!db.rows(one).unwrap().next().unwrap());
        }
        (scratch, file)
    }

    #[test]
    fn offers_the_users_own_and_the_changed_ones() {
        let (scratch, file) = made(&[
            c"CREATE TABLE configs (id TEXT, name TEXT, vad INTEGER, data TEXT, is_preset INTEGER, default_data TEXT)",
            // Sonar writes many of the untouched ones anew: other spacing and order, 1 for 1.0, the same preset.
            c"INSERT INTO configs VALUES ('0', 'Only written anew', 1, '{\"a\": 1, \"b\": 2.0}', 1, '{\"b\":2,\"a\":1.0}')",
            c"CREATE TABLE selected_config (vad INTEGER, config_id TEXT)",
            c"INSERT INTO configs VALUES ('1', 'Factory', 1, '{}', 1, '{}'), ('2', 'Changed', 1, '{\"a\":1}', 1, '{}'), \
              ('3', 'Mine \"ü\"', 1, '{}', 0, '{}'), ('4', 'Mine \"ü\"', 4, '{}', 0, '{}')",
            c"INSERT INTO selected_config VALUES (1, '3')",
        ]);
        let found = read_copy(&file).unwrap();
        let seen: Vec<_> = found.iter().map(|p| (p.name.as_str(), p.channel, p.active)).collect();
        assert_eq!(seen, [("Changed", 1, false), ("Mine \"ü\"", 1, true), ("Mine \"ü\"", 4, false)]);
        assert_eq!(found[0].data, "{\"a\":1}");
        assert_eq!(std::fs::read_dir(&scratch.0).unwrap().count(), 1, "nothing is left beside Sonar's file");
    }

    #[test]
    fn a_file_that_is_no_database_is_an_error_and_not_an_empty_list() {
        let scratch = Scratch::new().unwrap();
        let file = scratch.0.join("database.db");
        std::fs::write(&file, "x".repeat(5000)).unwrap();
        assert!(read_copy(&file).is_err());
    }
}
