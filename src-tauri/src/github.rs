//! The GitHub account on the user's profile, by username or by signing in on github.com with a short code.
//! Only public facts are read. Signing in asks for no rights at all, and the key it gives is used once and never stored.
use crate::store::GithubProfile;
use crate::workspace::{blocking, no_window};
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The app's public id at GitHub (an OAuth app with "device flow" switched on). Not a secret. Empty: signing in is not offered.
const CLIENT_ID: &str = "Ov23liuZP2fflvrKVWp3";

const PICTURES: &str = "https://avatars.githubusercontent.com/";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Found {
    #[serde(flatten)]
    profile: GithubProfile,
    /// The picture as a data: URL, so it can be shown and used without asking GitHub again.
    avatar: Option<String>,
}

/// "@name", "github.com/name" or "name" -> the name, if GitHub allows such a name.
pub fn login(typed: &str) -> Option<String> {
    let t = typed.trim();
    let t = t.strip_prefix("https://").or_else(|| t.strip_prefix("http://")).unwrap_or(t);
    let t = t.strip_prefix("www.").unwrap_or(t);
    let t = t.strip_prefix("github.com/").unwrap_or(t).trim_start_matches('@').trim_end_matches('/');
    let good = (1..=39).contains(&t.len()) && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !t.starts_with('-') && !t.ends_with('-');
    good.then(|| t.to_string())
}

fn read(v: &Value) -> Option<GithubProfile> {
    let short = |k: &str| v[k].as_str().unwrap_or_default().chars().take(80).collect::<String>();
    Some(GithubProfile { login: login(v["login"].as_str()?)?, name: short("name"), repos: v["public_repos"].as_u64().unwrap_or(0), followers: v["followers"].as_u64().unwrap_or(0), verified: false })
}

fn picture(url: &str) -> Option<String> {
    let url = url.strip_prefix(PICTURES).map(|rest| format!("{PICTURES}{rest}{}s=256", if rest.contains('?') { '&' } else { '?' }))?;
    let mut r = ureq::get(&url).header("User-Agent", "Conjunct").config().timeout_global(Some(Duration::from_secs(15))).build().call().ok()?;
    let bytes = r.body_mut().with_config().limit(1024 * 1024).read_to_vec().ok()?;
    let kind = if bytes.starts_with(b"\x89PNG") { "png" } else if bytes.starts_with(&[0xff, 0xd8]) { "jpeg" } else { return None };
    Some(format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command]
pub async fn github_find(name: String) -> Result<Found, String> {
    let login = login(&name).ok_or("That is not a GitHub username. It has letters, numbers and dashes only.")?;
    blocking(move || {
        let answer = ureq::get(format!("https://api.github.com/users/{login}")).header("User-Agent", "Conjunct").header("Accept", "application/vnd.github+json").config().timeout_global(Some(Duration::from_secs(20))).http_status_as_error(false).build().call();
        let mut r = answer.map_err(|_| "Couldn't reach GitHub. Check your internet connection and try again.")?;
        match r.status().as_u16() {
            200 => {}
            404 => return Err(format!("There is no GitHub account called {login}.")),
            403 | 429 => return Err("GitHub is busy right now. Try again in an hour.".into()),
            s => return Err(format!("GitHub couldn't answer (code {s}). Try again later.")),
        }
        let v: Value = r.body_mut().read_json().map_err(|_| "GitHub gave an unreadable answer. Try again later.")?;
        let profile = read(&v).ok_or("GitHub gave an unreadable answer. Try again later.")?;
        Ok(Found { profile, avatar: v["avatar_url"].as_str().and_then(picture) })
    })
    .await
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    pub user_code: String,
    pub url: String,
    #[serde(skip)]
    device: String,
    #[serde(skip)]
    every: u64,
    #[serde(skip)]
    lasts: u64,
}

static WAITING: Mutex<Option<Code>> = Mutex::new(None);

fn code(v: &Value) -> Option<Code> {
    let url = v["verification_uri"].as_str().filter(|u| u.starts_with("https://github.com/"))?;
    Some(Code { user_code: v["user_code"].as_str()?.into(), url: url.into(), device: v["device_code"].as_str()?.into(), every: v["interval"].as_u64().unwrap_or(5).clamp(1, 60), lasts: v["expires_in"].as_u64().unwrap_or(900).min(1800) })
}

#[derive(Debug, PartialEq)]
enum Step { Key(String), Wait(u64), Stop(&'static str) }

/// What GitHub's answer to "has the code been entered?" means. `Wait` carries the seconds to add.
fn step(v: &Value) -> Step {
    if let Some(k) = v["access_token"].as_str() { return Step::Key(k.into()); }
    match v["error"].as_str() {
        Some("authorization_pending") => Step::Wait(0),
        Some("slow_down") => Step::Wait(5),
        Some("access_denied") => Step::Stop("You cancelled the sign-in on GitHub."),
        Some("expired_token") => Step::Stop("The code is too old. Start again to get a new one."),
        _ => Step::Stop("GitHub didn't accept the sign-in. Try again later."),
    }
}

fn ask(url: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    let mut r = ureq::post(url).header("User-Agent", "Conjunct").header("Accept", "application/json").config().timeout_global(Some(Duration::from_secs(20))).http_status_as_error(false).build().send_form(form.iter().copied()).map_err(|_| "Couldn't reach GitHub. Check your internet connection and try again.")?;
    r.body_mut().read_json().map_err(|_| "GitHub gave an unreadable answer. Try again later.".into())
}

/// The account GitHub's own program (gh) is signed in to on this PC, if there is one. It does the asking; this app never sees its key.
#[tauri::command]
pub async fn github_on_this_pc() -> Result<Option<Found>, String> {
    blocking(|| {
        let usual = std::env::var_os("ProgramFiles").map(|p| std::path::PathBuf::from(p).join("GitHub CLI").join("gh.exe")).filter(|p| p.is_file());
        let mut c = std::process::Command::new(usual.unwrap_or_else(|| "gh.exe".into()));
        no_window(&mut c);
        let Ok(o) = c.args(["api", "user"]).env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1").stdin(std::process::Stdio::null()).output() else { return Ok(None) };
        if !o.status.success() { return Ok(None); }
        let v: Value = serde_json::from_slice(&o.stdout).unwrap_or_default();
        Ok(read(&v).map(|p| Found { profile: GithubProfile { verified: true, ..p }, avatar: v["avatar_url"].as_str().and_then(picture) }))
    })
    .await
}

/// Whether this copy of the app can sign in at GitHub.
#[tauri::command]
pub fn github_can_sign_in() -> bool { !CLIENT_ID.is_empty() }

/// Gets the code to type on github.com.
#[tauri::command]
pub async fn github_sign_in() -> Result<Code, String> {
    if CLIENT_ID.is_empty() { return Err("Signing in at GitHub isn't set up yet. Use your username instead.".into()); }
    blocking(|| {
        let c = code(&ask("https://github.com/login/device/code", &[("client_id", CLIENT_ID)])?).ok_or("GitHub couldn't start the sign-in. Try again later.")?;
        *WAITING.lock().unwrap() = Some(c.clone());
        Ok(c)
    })
    .await
}

#[tauri::command]
pub fn github_sign_in_stop() { *WAITING.lock().unwrap() = None; }

/// Waits until the code was entered, then reads who signed in.
#[tauri::command]
pub async fn github_sign_in_wait() -> Result<Found, String> {
    blocking(|| {
        let c = WAITING.lock().unwrap().clone().ok_or("Start the sign-in first.")?;
        let (end, mut every) = (Instant::now() + Duration::from_secs(c.lasts), c.every);
        let key = loop {
            // Short naps, so that closing the window ends the waiting at once.
            for _ in 0..every * 4 {
                std::thread::sleep(Duration::from_millis(250));
                if WAITING.lock().unwrap().as_ref().map(|w| &w.device) != Some(&c.device) { return Err("The sign-in was stopped.".into()); }
            }
            if Instant::now() > end { return Err("The code is too old. Start again to get a new one.".into()); }
            match step(&ask("https://github.com/login/oauth/access_token", &[("client_id", CLIENT_ID), ("device_code", &c.device), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")])?) {
                Step::Key(k) => break k,
                Step::Wait(more) => every += more,
                Step::Stop(why) => return Err(why.into()),
            }
        };
        *WAITING.lock().unwrap() = None;
        let mut r = ureq::get("https://api.github.com/user").header("User-Agent", "Conjunct").header("Accept", "application/vnd.github+json").header("Authorization", format!("Bearer {key}")).config().timeout_global(Some(Duration::from_secs(20))).build().call().map_err(|_| "GitHub couldn't say who signed in. Try again later.")?;
        let v: Value = r.body_mut().read_json().map_err(|_| "GitHub gave an unreadable answer. Try again later.")?;
        let profile = GithubProfile { verified: true, ..read(&v).ok_or("GitHub gave an unreadable answer. Try again later.")? };
        Ok(Found { profile, avatar: v["avatar_url"].as_str().and_then(picture) })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_real_names_are_asked_for() {
        for t in ["octo-cat", " @octo-cat ", "https://github.com/octo-cat/", "www.github.com/octo-cat"] {
            assert_eq!(login(t).as_deref(), Some("octo-cat"), "{t}");
        }
        for t in ["", "-a", "a-", "a/b", "../user", "a?b", "a b", "https://evil.test/a", &"a".repeat(40)] {
            assert_eq!(login(t), None, "{t}");
        }
    }

    #[test]
    fn reads_the_public_facts() {
        let p = read(&json!({ "login": "octo-cat", "name": null, "public_repos": 8, "followers": 21 })).unwrap();
        assert_eq!((p.login.as_str(), p.name.as_str(), p.repos, p.followers), ("octo-cat", "", 8, 21));
        assert!(read(&json!({ "message": "?" })).is_none());
        assert!(picture("https://evil.test/u/1").is_none());
    }

    #[test]
    fn signing_in_waits_and_stops_as_told() {
        assert_eq!(step(&json!({ "error": "authorization_pending" })), Step::Wait(0));
        assert_eq!(step(&json!({ "error": "slow_down" })), Step::Wait(5));
        assert_eq!(step(&json!({ "access_token": "k" })), Step::Key("k".into()));
        assert!(matches!(step(&json!({ "error": "access_denied" })), Step::Stop(_)) && matches!(step(&json!({})), Step::Stop(_)));
        let v = json!({ "device_code": "d", "user_code": "AB-12", "verification_uri": "https://github.com/login/device", "interval": 5, "expires_in": 899 });
        assert_eq!(code(&v).unwrap().user_code, "AB-12");
        assert!(code(&json!({ "device_code": "d", "user_code": "AB-12", "verification_uri": "https://evil.test/device" })).is_none());
        assert!(!serde_json::to_string(&code(&v).unwrap()).unwrap().contains("\"d\""));
    }
}
