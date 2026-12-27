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
            Ok(mut file) => return file.write_all(text.as_bytes()).map(|_| path.clone()).map_err(|e| format!("Couldn't write {}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Couldn't write {}: {e}", path.display())),
        }
    }
    Err(format!("There are too many files called {name} in {}.", dir.display()))
}

#[cfg(test)]
mod tests {
    use super::save_new;

    #[test]
    fn nothing_is_replaced_and_nothing_leaves_the_folder() {
        let dir = std::env::temp_dir().join(format!("freeseries-files-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = save_new(&dir, "a b.json", "one").unwrap();
        let second = save_new(&dir, "a b.json", "two").unwrap();
        assert_eq!(second.file_name().unwrap(), "a b 2.json");
        assert_eq!((std::fs::read_to_string(first).unwrap(), std::fs::read_to_string(second).unwrap()), ("one".into(), "two".into()));
        assert!(save_new(&dir, "..\\out.json", "x").is_err() && save_new(&dir, "C:\\out.json", "x").is_err() && save_new(&dir, "..", "x").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
