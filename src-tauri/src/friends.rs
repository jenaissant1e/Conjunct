//! Friends and status. Nothing here runs until the user picks a username. The service then knows: username, name, picture, who is
//! friends with whom, and the status the user chose to show. Chats never go there. supabase/friends.sql holds the rules that keep
//! everything between accepted friends.
use crate::engine::apis::vault;
use crate::workspace::blocking;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SERVICE: &str = "https://dzgjwsruboklsllotzje.supabase.co";
/// Public by design: it only opens what the rules in the database allow.
const KEY: &str = "sb_publishable_esJCBuclaJw7z57uydn5WQ_hbCgj2xi";
/// Where Windows keeps the sign-in.
const SLOT: &str = "friends";

struct Pass { token: String, id: String, until: Instant }
static PASS: Mutex<Option<Pass>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Me { pub handle: String, pub name: String }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Friend {
    pub id: String,
    pub handle: String,
    pub name: String,
    pub avatar: Option<String>,
    /// friend, asked (by the user) or asks (the user).
    pub state: String,
    pub online: bool,
    pub mood: Option<String>,
    pub note: Option<String>,
    pub kind: Option<String>,
    pub ai: Option<String>,
    pub project: Option<String>,
    pub since: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Status {
    pub mood: String,
    pub note: String,
    pub kind: Option<String>,
    pub ai: Option<String>,
    pub project: Option<String>,
    pub since: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Circle { pub me: Option<Me>, pub list: Vec<Friend> }

const OFFLINE: &str = "Couldn't reach the friends service. Check your internet connection and try again.";

fn send(method: &str, path: &str, token: Option<&str>, extra: Option<(&str, &str)>, body: Option<&Value>) -> Result<(u16, Value), String> {
    let mut b = ureq::http::Request::builder().method(method).uri(format!("{SERVICE}{path}")).header("apikey", KEY).header("Content-Type", "application/json");
    if let Some(t) = token { b = b.header("Authorization", format!("Bearer {t}")); }
    if let Some((k, v)) = extra { b = b.header(k, v); }
    let r = b.body(body.map(Value::to_string).unwrap_or_default()).map_err(|_| OFFLINE)?;
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(15))).http_status_as_error(false).build().into();
    let mut a = agent.run(r).map_err(|_| OFFLINE)?;
    let (code, text) = (a.status().as_u16(), a.body_mut().with_config().limit(8 * 1024 * 1024).read_to_string().map_err(|_| OFFLINE)?);
    Ok((code, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

/// Reads a sign-in answer, keeps the renewal key in Windows and the pass in memory.
fn keep(v: &Value) -> Result<(String, String), String> {
    let (Some(token), Some(renew), Some(id)) = (v["access_token"].as_str(), v["refresh_token"].as_str(), v["user"]["id"].as_str()) else { return Err("The friends service couldn't sign you in. Try again later.".into()) };
    vault::set(SLOT, renew)?;
    let lasts = v["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60);
    *PASS.lock().unwrap() = Some(Pass { token: token.into(), id: id.into(), until: Instant::now() + Duration::from_secs(lasts) });
    Ok((token.into(), id.into()))
}

/// One renewal at a time: each renewal key works once.
static RENEW: Mutex<()> = Mutex::new(());
/// The user's pass, renewed when needed. None: they never joined on this PC.
fn pass() -> Result<Option<(String, String)>, String> {
    let _one = RENEW.lock().unwrap();
    if let Some(p) = PASS.lock().unwrap().as_ref().filter(|p| p.until > Instant::now()) { return Ok(Some((p.token.clone(), p.id.clone()))); }
    let Some(renew) = vault::get(SLOT) else { return Ok(None) };
    match send("POST", "/auth/v1/token?grant_type=refresh_token", None, None, Some(&json!({ "refresh_token": renew })))? {
        (200, v) => keep(&v).map(Some),
        // Only a clear refusal means the sign-in is gone; anything else may pass.
        (400 | 401 | 403, _) => Err("Your friends sign-in is no longer valid. Leave friends in the Friends window, then join again.".into()),
        _ => Err("The friends service is not answering right now. Try again later.".into()),
    }
}
fn need() -> Result<(String, String), String> { pass()?.ok_or_else(|| "Pick a username first.".into()) }

fn clean(handle: &str) -> Option<String> {
    let h = handle.trim().trim_start_matches('@').to_ascii_lowercase();
    ((3..=24).contains(&h.len()) && h.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '.' | '-'))).then_some(h)
}
fn cut(s: &str, n: usize) -> String { s.trim().chars().take(n).collect() }

fn circle() -> Result<Circle, String> {
    let Some((t, id)) = pass()? else { return Ok(Circle { me: None, list: vec![] }) };
    let (code, v) = send("GET", &format!("/rest/v1/people?select=handle,name&id=eq.{id}"), Some(&t), None, None)?;
    if code != 200 { return Err("The friends service is not answering right now. Try again later.".into()); }
    let me: Option<Me> = serde_json::from_value(v[0].clone()).ok();
    if me.is_none() { return Ok(Circle { me, list: vec![] }); }
    let (code, v) = send("POST", "/rest/v1/rpc/friends_list", Some(&t), None, Some(&json!({})))?;
    if code != 200 { return Err("Your friends couldn't be loaded. Try again later.".into()); }
    Ok(Circle { me, list: serde_json::from_value(v).map_err(|_| "Your friends couldn't be read. Try again later.")? })
}

#[tauri::command]
pub async fn friends_get() -> Result<Circle, String> { blocking(circle).await }

/// Picks a username, or changes name, username and picture.
#[tauri::command]
pub async fn friends_join(handle: String, name: String, avatar: Option<String>) -> Result<Circle, String> {
    let handle = clean(&handle).ok_or("A username has 3 to 24 letters, numbers, dots, dashes or underscores.")?;
    blocking(move || {
        let (t, id) = match pass()? {
            Some(p) => p,
            None => match send("POST", "/auth/v1/signup", None, None, Some(&json!({ "data": {} })))? {
                (200, v) => keep(&v)?,
                (429, _) => return Err("Too many people joined from here just now. Try again in an hour.".into()),
                _ => return Err("The friends service couldn't sign you in. Try again later.".into()),
            },
        };
        let avatar = avatar.filter(|a| a.len() <= 40_000);
        match send("POST", "/rest/v1/people?on_conflict=id", Some(&t), Some(("Prefer", "resolution=merge-duplicates")), Some(&json!({ "id": id, "handle": handle, "name": cut(&name, 60), "avatar": avatar })))? {
            (200..=204, _) => circle(),
            (409, _) => Err("That username is taken. Try another one.".into()),
            _ => Err("Your profile couldn't be saved. Try again later.".into()),
        }
    })
    .await
}

fn told(answer: &str) -> Result<(), String> {
    Err(match answer {
        "asked" | "friend" => return Ok(()),
        "already" => "You are already friends.",
        "self" => "That is your own username.",
        "not_found" => "Nobody was found with that username. Check the spelling.",
        "too_many" => "You have 30 requests waiting. Wait for some answers first.",
        "no_profile" => "Pick a username first.",
        _ => "The request couldn't be sent. Try again later.",
    }
    .into())
}

#[tauri::command]
pub async fn friends_ask(handle: String) -> Result<Circle, String> {
    let handle = clean(&handle).ok_or("That is not a username. It has 3 to 24 letters, numbers, dots, dashes or underscores.")?;
    blocking(move || {
        let (t, _) = need()?;
        let (_, v) = send("POST", "/rest/v1/rpc/friend_ask", Some(&t), None, Some(&json!({ "to_handle": handle })))?;
        told(v.as_str().unwrap_or_default())?;
        circle()
    })
    .await
}

#[tauri::command]
pub async fn friends_accept(id: String) -> Result<Circle, String> {
    blocking(move || {
        let (t, _) = need()?;
        match send("POST", "/rest/v1/rpc/friend_accept", Some(&t), None, Some(&json!({ "other": id })))? { (200, Value::Bool(true)) => circle(), _ => Err("That request is no longer there.".into()) }
    })
    .await
}

/// Unfriends, takes a request back or declines it.
#[tauri::command]
pub async fn friends_remove(id: String, block: bool) -> Result<Circle, String> {
    blocking(move || {
        let (t, _) = need()?;
        match send("POST", "/rest/v1/rpc/friend_remove", Some(&t), None, Some(&json!({ "other": id, "block": block })))? { (200..=204, _) => circle(), _ => Err("That didn't work. Try again later.".into()) }
    })
    .await
}

/// Shows a status to friends; None takes it away, so the user looks offline.
#[tauri::command]
pub async fn friends_status(status: Option<Status>) -> Result<(), String> {
    blocking(move || {
        let Some((t, id)) = pass()? else { return Ok(()) };
        let code = match status {
            None => send("DELETE", &format!("/rest/v1/statuses?id=eq.{id}"), Some(&t), None, None)?.0,
            Some(s) => {
                let mood = if matches!(s.mood.as_str(), "online" | "idle" | "busy") { s.mood.as_str() } else { "online" };
                let kind = s.kind.as_deref().filter(|k| matches!(*k, "chat" | "code"));
                let now = chrono::Utc::now().to_rfc3339();
                let row = json!({ "id": id, "mood": mood, "note": cut(&s.note, 80), "kind": kind, "ai": s.ai.map(|x| cut(&x, 60)), "project": s.project.map(|x| cut(&x, 60)), "since": s.since.unwrap_or_else(|| now.clone()), "seen_at": now });
                send("POST", "/rest/v1/statuses?on_conflict=id", Some(&t), Some(("Prefer", "resolution=merge-duplicates")), Some(&row))?.0
            }
        };
        if (200..300).contains(&code) { Ok(()) } else { Err("Your status couldn't be shown. It is tried again soon.".into()) }
    })
    .await
}

/// Deletes the user's profile, status and friendships from the service, and the sign-in from this PC.
#[tauri::command]
pub async fn friends_leave() -> Result<(), String> {
    blocking(|| {
        match pass() {
            Ok(Some((t, id))) => { if !(200..300).contains(&send("DELETE", &format!("/rest/v1/people?id=eq.{id}"), Some(&t), None, None)?.0) { return Err("Your profile couldn't be deleted. Try again later.".into()); } }
            Ok(None) => {}
            // The sign-in no longer works, so all that is left is on this PC.
            Err(e) if e.contains("no longer valid") => {}
            Err(e) => return Err(e),
        }
        vault::remove(SLOT);
        *PASS.lock().unwrap() = None;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_plain() {
        assert_eq!(clean(" @Jena_1 ").as_deref(), Some("jena_1"));
        for bad in ["ab", "a b c", "a/b/c", "eq.1&x=", "\u{e4}\u{e4}\u{e4}", &"a".repeat(25)] { assert_eq!(clean(bad), None, "{bad}"); }
    }

    #[test]
    fn answers_become_plain_words() {
        assert!(told("asked").is_ok() && told("friend").is_ok());
        assert!(told("not_found").unwrap_err().contains("Nobody") && told("").is_err());
    }

    #[test]
    fn a_friend_is_read_as_the_service_sends_it() {
        let f: Friend = serde_json::from_value(json!({ "id": "1", "handle": "bo", "name": "Bo", "avatar": null, "state": "friend", "online": true, "mood": "busy", "note": "", "kind": "code", "ai": "Claude", "project": null, "since": "2026-12-25T10:00:00+00:00" })).unwrap();
        assert!(f.online && f.project.is_none());
    }

    /// Two made-up people on the real service. Run by hand: cargo test friends_for_real -- --ignored
    #[test]
    #[ignore]
    fn friends_for_real() {
        let (code, a) = send("POST", "/auth/v1/signup", None, None, Some(&json!({ "data": {} }))).unwrap();
        assert_eq!(code, 200);
        let (t, id) = (a["access_token"].as_str().unwrap(), a["user"]["id"].as_str().unwrap());
        let put = |h: &str| send("POST", "/rest/v1/people?on_conflict=id", Some(t), Some(("Prefer", "resolution=merge-duplicates")), Some(&json!({ "id": id, "handle": h, "name": "Test", "avatar": null }))).unwrap().0;
        assert!((200..300).contains(&put("zz_real_1")) && (200..300).contains(&put("zz_real_2")));
        let row = json!({ "id": id, "mood": "online", "note": "hi", "kind": null, "ai": null, "project": null, "since": "2026-12-25T10:00:00Z", "seen_at": "2026-12-25T10:00:00Z" });
        for _ in 0..2 { assert!((200..300).contains(&send("POST", "/rest/v1/statuses?on_conflict=id", Some(t), Some(("Prefer", "resolution=merge-duplicates")), Some(&row)).unwrap().0)); }
        assert_eq!(send("DELETE", &format!("/rest/v1/people?id=eq.{id}"), Some(t), None, None).unwrap().0, 204);
    }
}
