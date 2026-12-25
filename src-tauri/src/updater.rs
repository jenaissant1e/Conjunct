//! App info, "Update" (rebuild from the source folder) and showing files in Explorer.
use crate::paths;
use crate::workspace::{blocking, mtime_ms, no_window, show};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    built_at: i64,
    source_dir: Option<String>,
    source_newer: bool,
    data_dir: String,
}

const SKIP: [&str; 6] = ["data", "target", "tools", "node_modules", "dist", "docs"];

/// Any source file changed after `built`. Dot folders (.git, .cache) never count.
fn newer_than(dir: &Path, built: i64, top: bool) -> bool {
    let Ok(read) = std::fs::read_dir(dir) else { return false };
    read.flatten().any(|e| {
        let name = e.file_name().to_string_lossy().to_lowercase();
        let Ok(m) = e.metadata() else { return false };
        if m.is_symlink() || name.starts_with('.') || (m.is_dir() && (name == "node_modules" || name == "gen" || top && SKIP.contains(&name.as_str()))) {
            false
        } else if m.is_dir() {
            newer_than(&e.path(), built, false)
        } else {
            mtime_ms(&m) > built
        }
    })
}

#[tauri::command]
pub async fn app_info() -> Result<AppInfo, String> {
    blocking(|| {
        // The installer keeps the program's own date, so this is when it was built.
        let built_at = std::env::current_exe().and_then(std::fs::metadata).map(|m| mtime_ms(&m)).unwrap_or(0);
        let source = paths::source_dir();
        Ok(AppInfo {
            version: env!("CARGO_PKG_VERSION"),
            built_at,
            source_newer: source.as_deref().is_some_and(|s| newer_than(s, built_at, true)),
            source_dir: source.as_deref().map(show),
            data_dir: show(&paths::data_dir()),
        })
    })
    .await
}

fn powershell() -> PathBuf {
    let p = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    if p.is_file() { p } else { "powershell.exe".into() }
}

#[tauri::command]
pub async fn app_update() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    blocking(|| {
        let src = paths::source_dir().ok_or("The source folder this app was built from is gone, so it can't update itself.")?;
        let script = src.join("update.ps1");
        if !script.is_file() {
            return Err(format!("{} is missing, so the app can't update itself.", show(&script)));
        }
        let mut c = Command::new(powershell());
        c.args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script).current_dir(&src);
        // A copy run straight from the build folder is not the installed app; the script then finds the installed one itself.
        let exe = std::env::current_exe().map_err(|e| format!("Couldn't find the running app: {e}"))?;
        if !exe.starts_with(&src) {
            c.arg("-AppExe").arg(&exe);
        }
        c.creation_flags(0x0000_0010); // CREATE_NEW_CONSOLE: the user watches the update
        c.spawn().map_err(|e| format!("Couldn't start the update: {e}"))?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn reveal_path(path: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    blocking(move || {
        let p = PathBuf::from(&path);
        if !p.is_absolute() || path.starts_with(r"\\") || path.contains('"') {
            return Err(format!("{path} is not a full path on this PC."));
        }
        let p = std::path::absolute(&p).map_err(|e| e.to_string())?;
        if !p.exists() {
            return Err(format!("{path} no longer exists."));
        }
        let mut c = Command::new("explorer.exe");
        c.raw_arg(format!("/select,\"{}\"", p.display()));
        no_window(&mut c);
        c.spawn().map(|_| ()).map_err(|e| format!("Couldn't open File Explorer: {e}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    #[test]
    fn only_source_files_count_as_newer() {
        let t = Temp::new();
        let past = 1_000;
        t.put("data/x.json", "x");
        t.put("target/a/b", "x");
        t.put("node_modules/m/i.js", "x");
        t.put(".cache/y", "x");
        assert!(!newer_than(&t.0, past, true));
        t.put("src/data/x.ts", "x");
        assert!(newer_than(&t.0, past, true));
        assert!(!newer_than(&t.0, i64::MAX, true));
    }
}
