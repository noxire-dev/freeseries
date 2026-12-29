//! Writing a file for the user where they will find it.

use std::io::Write;
use std::path::{Path, PathBuf};

/// Writes `text` into `dir` as `name`, or "name 2", "name 3" when that is taken: nothing is ever replaced.
pub fn save_new(dir: &Path, name: &str, text: &str) -> Result<PathBuf, String> {
    let wanted = Path::new(name);
    if wanted.file_name() != Some(wanted.as_os_str()) {
        return Err(format!("“{name}” is not a file name."));
    }
    let (stem, ending) = (wanted.file_stem().unwrap_or_default().to_string_lossy(), wanted.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
    for i in 1..1000 {
        let path = dir.join(if i == 1 { name.to_string() } else { format!("{stem} {i}{ending}") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return fill(file, &path, text).map(|_| path.clone()).map_err(|e| format!("Couldn't write {}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Couldn't write {}: {e}", path.display())),
        }
    }
    Err(format!("There are too many files called {name} in {}.", dir.display()))
}

/// Writes `text` into the file just made at `path`. A half-written one (the disk is full) goes: it would pass for a backup.
fn fill(mut file: impl Write, path: &Path, text: &str) -> std::io::Result<()> {
    let written = file.write_all(text.as_bytes());
    drop(file);
    if written.is_err() {
        let _ = std::fs::remove_file(path);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::{fill, save_new};

    #[test]
    fn a_file_that_did_not_fit_does_not_stay() {
        /// A disk with room for three bytes.
        struct Full(std::fs::File, usize);
        impl std::io::Write for Full {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                if self.1 == 0 {
                    return Err(std::io::ErrorKind::StorageFull.into());
                }
                let n = self.0.write(&bytes[..bytes.len().min(self.1)])?;
                self.1 -= n;
                Ok(n)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                self.0.flush()
            }
        }
        let path = std::env::temp_dir().join(format!("freeseries-full-{}.json", std::process::id()));
        let file = std::fs::File::create(&path).unwrap();
        assert!(fill(Full(file, 3), &path, "a whole backup").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn nothing_is_replaced_and_nothing_leaves_the_folder() {
        let dir = std::env::temp_dir().join(format!("freeseries-files-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = save_new(&dir, "a b.json", "one").unwrap();
        let second = save_new(&dir, "a b.json", "two").unwrap();
        assert_eq!(second.file_name().unwrap(), "a b 2.json");
        assert_eq!((std::fs::read_to_string(first).unwrap(), std::fs::read_to_string(second).unwrap()), ("one".into(), "two".into()));
        assert!(save_new(&dir, "../out.json", "x").is_err() && save_new(&dir, "/out.json", "x").is_err() && save_new(&dir, "..", "x").is_err());
        #[cfg(windows)] // elsewhere a backslash is a letter like any other
        assert!(save_new(&dir, "..\\out.json", "x").is_err() && save_new(&dir, "C:\\out.json", "x").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
