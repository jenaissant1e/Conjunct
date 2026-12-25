//! New versions: asks GitHub for the newest release of Conjunct, downloads its setup file and starts it.
//! Nothing about the user is sent. A file is only started when it came from our own releases and is exactly the one GitHub lists.
use crate::paths;
use crate::workspace::{blocking, no_window};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const LATEST: &str = "https://api.github.com/repos/jenaissant1e/Conjunct/releases/latest";
const FILES: &str = "https://github.com/jenaissant1e/Conjunct/releases/download/";
const SETUP: &str = "Conjunct-Setup.exe";
const MAX: u64 = 300 * 1024 * 1024;
static BUSY: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub version: String,
    pub notes: String,
    pub size: u64,
    #[serde(skip)]
    url: String,
    #[serde(skip)]
    sha256: String,
}

/// "v1.10.2" -> [1, 10, 2]; None for anything else, test versions included.
fn number(v: &str) -> Option<[u64; 3]> {
    let l: Vec<u64> = v.trim().trim_start_matches('v').split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    l.try_into().ok()
}

/// The release, if it is newer than `now` and carries a setup file we can check.
fn newer(r: &Value, now: &str) -> Option<Release> {
    let tag = r["tag_name"].as_str()?;
    if r["draft"] == true || r["prerelease"] == true || number(tag)? <= number(now)? {
        return None;
    }
    let a = r["assets"].as_array()?.iter().find(|a| a["name"] == SETUP)?;
    let (url, size) = (a["browser_download_url"].as_str()?, a["size"].as_u64()?);
    let sha256 = a["digest"].as_str()?.strip_prefix("sha256:")?.to_ascii_lowercase();
    let good = url.strip_prefix(FILES).is_some_and(|rest| rest == format!("{tag}/{SETUP}")) && (1..=MAX).contains(&size) && sha256.len() == 64 && sha256.chars().all(|c| c.is_ascii_hexdigit());
    good.then(|| Release { version: tag.trim_start_matches('v').into(), notes: r["body"].as_str().unwrap_or_default().chars().take(4_000).collect(), size, url: url.into(), sha256 })
}

fn look() -> Result<Option<Release>, String> {
    let answer = ureq::get(LATEST).header("User-Agent", "Conjunct").header("Accept", "application/vnd.github+json").config().timeout_global(Some(Duration::from_secs(20))).http_status_as_error(false).build().call();
    let mut r = answer.map_err(|_| "Couldn't reach GitHub to look for a new version. Check your internet connection and try again.")?;
    match r.status().as_u16() {
        200 => {}
        // Nothing has been released yet.
        404 => return Ok(None),
        403 | 429 => return Err("GitHub is busy right now. Try again in an hour.".into()),
        s => return Err(format!("GitHub couldn't say whether there is a new version (code {s}). Try again later.")),
    }
    let v: Value = r.body_mut().read_json().map_err(|_| "GitHub gave an unreadable answer. Try again later.")?;
    Ok(newer(&v, env!("CARGO_PKG_VERSION")))
}

#[tauri::command]
pub async fn release_check() -> Result<Option<Release>, String> {
    blocking(look).await
}

/// Copies to `to` and reports how far it is. Fails unless it is exactly the expected file; then nothing stays behind.
fn receive(mut from: impl Read, to: &Path, want: &Release, mut tell: impl FnMut(f64)) -> Result<(), String> {
    let result = (|| {
        let mut f = std::fs::File::create(to).map_err(|e| format!("The update could not be saved: {e}"))?;
        let (mut hash, mut done, mut buf) = (Sha256::new(), 0u64, vec![0u8; 128 * 1024]);
        loop {
            let n = from.read(&mut buf).map_err(|_| "The download stopped. Check your internet connection and try again.")?;
            if n == 0 { break; }
            done += n as u64;
            if done > want.size { return Err("The downloaded file is not the right one, so it was not opened. Try again later.".into()); }
            hash.update(&buf[..n]);
            f.write_all(&buf[..n]).map_err(|e| format!("The update could not be saved: {e}"))?;
            tell(done as f64 / want.size as f64);
        }
        f.sync_all().map_err(|e| format!("The update could not be saved: {e}"))?;
        let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if done != want.size || got != want.sha256 { return Err("The downloaded file is damaged or was changed, so it was not opened. Try again later.".to_string()); }
        Ok(())
    })();
    if result.is_err() { let _ = std::fs::remove_file(to); }
    result
}

fn folder() -> PathBuf {
    paths::data_dir().join("updates")
}

/// Downloads the newest version, starts its setup and closes the app, which the setup needs.
#[tauri::command]
pub async fn release_install(app: AppHandle) -> Result<(), String> {
    if BUSY.swap(true, SeqCst) { return Err("The update is already on its way.".into()); }
    let a = app.clone();
    let r = blocking(move || {
        // Asked again: the answer decides what is started, not what the window sends.
        let want = look()?.ok_or("You already have the newest version.")?;
        let dir = folder();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("The update could not be saved: {e}"))?;
        let file = dir.join(SETUP);
        let mut answer = ureq::get(&want.url).header("User-Agent", "Conjunct").config().timeout_global(Some(Duration::from_secs(20 * 60))).build().call().map_err(|_| "The update could not be downloaded. Check your internet connection and try again.")?;
        let mut last = -1;
        receive(answer.body_mut().as_reader(), &file, &want, |p| {
            let now = (p * 100.0) as i32;
            if now != last { last = now; let _ = a.emit("vc:update", json!({ "progress": p })); }
        })?;
        let mut c = std::process::Command::new(&file);
        no_window(&mut c);
        c.current_dir(&dir).spawn().map(|_| ()).map_err(|e| format!("Windows did not let the setup start: {e}"))
    })
    .await;
    BUSY.store(false, SeqCst);
    r?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    fn answer(tag: &str) -> Value {
        json!({"tag_name":tag,"draft":false,"prerelease":false,"body":"New","assets":[{"name":"notes.txt"},{"name":SETUP,"size":5,"digest":format!("sha256:{}", "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"),"browser_download_url":format!("{FILES}{tag}/{SETUP}")}]})
    }

    #[test]
    fn only_a_newer_real_release_counts() {
        assert_eq!(newer(&answer("v1.10.0"), "1.9.9").unwrap().version, "1.10.0");
        for (tag, now) in [("v1.3.0", "1.3.0"), ("v1.2.9", "1.3.0"), ("v2.0.0-beta", "1.3.0"), ("latest", "1.3.0")] {
            assert_eq!(newer(&answer(tag), now), None, "{tag}");
        }
        let with = |f: fn(&mut Value)| { let mut v = answer("v9.0.0"); f(&mut v); newer(&v, "1.3.0") };
        assert!(with(|_| {}).is_some());
        assert!(with(|v| v["prerelease"] = true.into()).is_none());
        assert!(with(|v| v["assets"][1]["digest"] = Value::Null).is_none());
        assert!(with(|v| v["assets"][1]["size"] = 0.into()).is_none());
        for url in ["https://evil.test/Conjunct-Setup.exe", "https://github.com/jenaissant1e/Conjunct/releases/download/../../other/Conjunct-Setup.exe", "http://github.com/jenaissant1e/Conjunct/releases/download/v9.0.0/Conjunct-Setup.exe"] {
            let mut v = answer("v9.0.0");
            v["assets"][1]["browser_download_url"] = url.into();
            assert!(newer(&v, "1.3.0").is_none(), "{url}");
        }
    }

    #[test]
    fn a_wrong_file_never_stays() {
        let t = Temp::new();
        let (want, to) = (newer(&answer("v9.0.0"), "1.3.0").unwrap(), t.0.join(SETUP));
        for bad in ["hellp", "hell", "hello and more"] {
            assert!(receive(bad.as_bytes(), &to, &want, |_| {}).is_err());
            assert!(!to.exists());
        }
        let mut seen = vec![];
        receive("hello".as_bytes(), &to, &want, |p| seen.push(p)).unwrap();
        assert_eq!((std::fs::read_to_string(&to).unwrap().as_str(), seen.last()), ("hello", Some(&1.0)));
    }
}
