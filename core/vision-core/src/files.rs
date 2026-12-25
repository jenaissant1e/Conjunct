//! Reading and writing the app's own files, so that a crash or a damaged file never costs more than that file.
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, UNIX_EPOCH};

pub const TMP_PREFIX: &str = ".vc-tmp-";

/// A poisoned lock only means another call panicked; the data is still usable.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The path without Windows' `\\?\` prefix.
pub fn plain(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(r) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{r}"))
    } else if let Some(r) = s.strip_prefix(r"\\?\") {
        PathBuf::from(r)
    } else {
        p.to_path_buf()
    }
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

pub fn mtime_ms(m: &std::fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

pub fn io_reason(e: &std::io::Error) -> String {
    match (e.raw_os_error(), e.kind()) {
        (Some(112), _) => "the drive is full.".into(),
        (Some(32) | Some(33), _) => "another program is using it.".into(),
        (_, std::io::ErrorKind::NotFound) => "it no longer exists.".into(),
        (_, std::io::ErrorKind::PermissionDenied) => "Windows denied access (read-only, or in use by another program).".into(),
        (_, std::io::ErrorKind::AlreadyExists) => "something with that name already exists.".into(),
        _ => e.to_string(),
    }
}

/// Temp file + rename in the same folder; retries while another program briefly holds the target.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("That path has no folder.")?;
    let tmp = dir.join(format!("{TMP_PREFIX}{}", new_id()));
    let fail = |e: std::io::Error| {
        let _ = std::fs::remove_file(&tmp);
        format!("Couldn't save {}: {}", plain(path).display(), io_reason(&e))
    };
    let mut f = std::fs::File::create(&tmp).map_err(fail)?;
    f.write_all(bytes).and_then(|_| f.sync_data()).map_err(fail)?;
    drop(f);
    let mut tries = 0;
    loop {
        match std::fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(_) if tries < 4 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(40 * tries));
            }
            Err(e) => return Err(fail(e)),
        }
    }
}

/// None when there is no such file. Any other problem is an error, so it is never taken for an empty file.
pub fn read_optional(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read(path) {
        // Text that isn't UTF-8 is damaged; the reader of the file finds that out and keeps a copy.
        Ok(b) => Ok(Some(String::from_utf8_lossy(&b).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read {}: {}", plain(path).display(), io_reason(&e))),
    }
}

/// Copies a damaged file to the "damaged" folder next to it before it is written again.
pub fn keep_damaged(path: &Path) -> Result<PathBuf, String> {
    let dir = path.parent().ok_or("That path has no folder.")?.join("damaged");
    let fail = |e: std::io::Error| format!("Couldn't keep a copy of {}: {}", plain(path).display(), io_reason(&e));
    std::fs::create_dir_all(&dir).map_err(fail)?;
    let to = dir.join(format!("{}-{}", now_ms(), path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()));
    std::fs::copy(path, &to).map_err(fail)?;
    Ok(to)
}

/// None when missing. A damaged file is moved aside (kept, never deleted) so it can't block the app.
pub fn read_or_quarantine<T: serde::de::DeserializeOwned>(path: &Path, damaged: &Path) -> Option<T> {
    let bytes = std::fs::read(path).ok()?;
    match serde_json::from_slice(&bytes) {
        Ok(v) => Some(v),
        Err(e) => {
            let _ = std::fs::create_dir_all(damaged);
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let _ = std::fs::rename(path, damaged.join(format!("{}-{name}", now_ms())));
            eprintln!("store: {name} was damaged and moved to {}: {e}", damaged.display());
            None
        }
    }
}
