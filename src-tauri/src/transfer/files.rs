//! Conversations from a file: claude.ai's data export (zip or json), our own JSON, OpenCode's export, a Claude Code transcript.
use super::{claude, opencode, Builder, Found};
use crate::{store, workspace};
use serde::de::{Deserializer, SeqAccess, Visitor};
use serde_json::Value;
use std::io::{BufRead, Read};
use std::path::Path;

const MAX_ONE: u64 = 300 * 1024 * 1024;
const MAX_ALL: u64 = 4 * 1024 * 1024 * 1024;
const UNKNOWN: &str = "Conjunct doesn't recognise this file. Choose a Claude data export (the .zip or conversations.json), an OpenCode export, a Claude Code .jsonl or a chat exported from Conjunct as JSON.";

pub fn read(path: &Path, each: &mut dyn FnMut(Found)) -> Result<(), String> {
    if !path.is_absolute() || !path.is_file() { return Err("Choose a file to import.".into()); }
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext == "jsonl" {
        let mut f = claude::parse(path)?;
        if f.messages.is_empty() { return Err(UNKNOWN.into()); }
        // The same key the Claude list uses, so a chat can't come in twice.
        let name = |p: Option<&std::ffi::OsStr>| p.unwrap_or_default().to_string_lossy().into_owned();
        f.key = format!("claude:{}/{}", name(path.parent().and_then(Path::file_name)), name(path.file_stem()));
        each(f);
        return Ok(());
    }
    if ext == "zip" { return zip(path, each); }
    let f = std::fs::File::open(path).map_err(|e| format!("Couldn't open that file: {}", workspace::io_reason(&e)))?;
    json(f, each)
}

/// Windows' own tar reads zip files; only conversations.json is unpacked, straight into memory.
fn zip(path: &Path, each: &mut dyn FnMut(Found)) -> Result<(), String> {
    let tar = Path::new(&std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join("tar.exe");
    let mut c = std::process::Command::new(tar);
    c.arg("-xOf").arg(path).arg("*conversations.json").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    workspace::no_window(&mut c);
    let mut p = c.spawn().map_err(|_| "Couldn't open the zip. Unpack it and choose conversations.json instead.".to_string())?;
    let r = p.stdout.take().map_or(Err(UNKNOWN.into()), |o| json(o, each));
    let _ = p.kill();
    let _ = p.wait();
    r
}

fn json(r: impl Read, each: &mut dyn FnMut(Found)) -> Result<(), String> {
    let mut r = std::io::BufReader::with_capacity(256 * 1024, r.take(MAX_ALL));
    // Skip a byte order mark and blank space to see what kind of file this is.
    let first = loop {
        let b = r.fill_buf().map_err(|e| format!("Couldn't read that file: {}", workspace::io_reason(&e)))?;
        match b.first() {
            Some(c) if c.is_ascii_whitespace() || [0xef, 0xbb, 0xbf].contains(c) => r.consume(1),
            Some(c) => break *c,
            None => return Err(UNKNOWN.into()),
        }
    };
    if first == b'[' {
        let mut n = 0;
        let done = serde_json::Deserializer::from_reader(r).deserialize_seq(Many(&mut |v| if let Some(f) = claude_ai(&v) { n += 1; each(f) }));
        return match (done, n) {
            (Ok(()), 1..) => Ok(()),
            (Ok(()), _) => Err(UNKNOWN.into()),
            (Err(_), 0) => Err("This file is damaged or incomplete, so nothing was imported.".into()),
            (Err(_), n) => Err(format!("This file is damaged or cut short. The {n} chats before that point were imported.")),
        };
    }
    if first != b'{' { return Err(UNKNOWN.into()); }
    let v: Value = serde_json::from_reader(r.take(MAX_ONE)).map_err(|_| UNKNOWN.to_string())?;
    let v = v.get("data").filter(|d| d.get("messages").is_some()).cloned().unwrap_or(v);
    let f = if v.get("info").is_some() { opencode::convert(&v) } else if v.get("space").is_some() { own(v) } else { None };
    each(f.ok_or(UNKNOWN)?);
    Ok(())
}

/// One conversation at a time, however long the list is.
struct Many<'a>(&'a mut dyn FnMut(Value));
impl<'de> Visitor<'de> for Many<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("a list of conversations") }
    fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<(), A::Error> {
        while let Some(v) = s.next_element::<Value>()? { (self.0)(v); }
        Ok(())
    }
}

fn claude_ai(v: &Value) -> Option<Found> {
    let id = v.get("uuid")?.as_str()?;
    let msgs = v.get("chat_messages")?.as_array()?;
    let mut b = Builder::default();
    for m in msgs {
        let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
        let (user, at) = (s("sender") == "human", super::when(m.get("created_at")));
        let content = m.get("content").filter(|c| c.as_array().is_some_and(|a| !a.is_empty()));
        let before = b.messages.len();
        match content {
            Some(c) => claude::blocks(&mut b, user, c, at),
            None if user => b.user(s("text"), at),
            None => b.text(s("text"), at),
        }
        if !user { continue; }
        let mut files = vec![];
        for a in m.get("attachments").and_then(Value::as_array).into_iter().flatten() {
            let g = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("");
            let text = super::cut(g("extracted_content"), super::MAX_OUTPUT);
            files.push(if text.is_empty() { format!("[Attached file: {}]", g("file_name")) } else { format!("[Attached file: {}]\n\n{text}", g("file_name")) });
        }
        for a in m.get("files").and_then(Value::as_array).into_iter().flatten() {
            if let Some(n) = a.get("file_name").and_then(Value::as_str) { files.push(format!("[Attached file: {n}]")); }
        }
        if files.is_empty() { continue; }
        let files = files.join("\n\n");
        if b.messages.len() > before {
            if let Some(m) = b.messages.last_mut() { m.parts.push(store::Part::Text { text: files }); }
        } else {
            b.user(&files, at);
        }
    }
    Some(Found { key: format!("claude:web:{id}"), title: v.get("name").and_then(Value::as_str).unwrap_or("").into(), project: None, created: super::when(v.get("created_at")), updated: super::when(v.get("updated_at")), messages: b.finish() })
}

/// A chat exported from Conjunct. Only its content is used: never its attachment paths, access level or worktree.
fn own(v: Value) -> Option<Found> {
    let s: store::Session = serde_json::from_value(v).ok()?;
    let mut messages = s.messages;
    for m in &mut messages {
        if !matches!(m.role.as_str(), "user" | "assistant") { return None; }
        m.id = store::new_id();
        m.status = m.status.take().map(|s| if s == "streaming" { "cancelled".into() } else { s });
        store::stop_tools(m);
        for a in m.attachments.take().into_iter().flatten() { m.parts.push(store::Part::Text { text: format!("[Attached file: {}]", a.name) }); }
        m.parts.retain(|p| !matches!(p, store::Part::Memory { .. }));
    }
    Some(Found { key: format!("vision:{}", s.meta.id), title: s.meta.title, project: s.meta.project, created: s.meta.created_at, updated: s.meta.updated_at, messages })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn all(t: &str) -> Result<Vec<Found>, String> {
        let mut v = vec![];
        json(t.as_bytes(), &mut |f| v.push(f)).map(|_| v)
    }
    fn sample() -> Value {
        json!([{"uuid": "c1", "name": "Trip", "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z", "chat_messages": [
            {"sender": "human", "text": "hi", "created_at": "2026-01-01T00:00:01Z", "content": [{"type": "text", "text": "hi"}], "attachments": [{"file_name": "a.txt", "extracted_content": "AAA"}]},
            {"sender": "assistant", "text": "yo", "created_at": "2026-01-01T00:00:02Z", "content": []}]},
            {"uuid": "c2", "name": "", "chat_messages": []}, {"other": 1}])
    }

    #[test]
    fn claude_ai_export() {
        let v = all(&format!("\u{feff} {}", sample())).unwrap();
        assert_eq!((v.len(), v[0].key.as_str(), v[0].title.as_str(), v[0].messages.len()), (2, "claude:web:c1", "Trip", 2));
        assert!(v[0].messages[0].text().contains("AAA") && v[0].messages[1].text() == "yo");
        for bad in ["[{\"uuid\":", "[]", "", "{}", "hello"] { assert!(all(bad).is_err(), "{bad}"); }
    }

    #[test]
    fn our_own_export_drops_paths_and_access() {
        let v = json!({"id": "abc", "space": "code", "title": "Mine", "createdAt": 1000, "updatedAt": 2000, "access": "full", "worktree": {"path": "C:\\x", "branch": "b", "base": "m"},
            "messages": [{"id": "1", "role": "user", "createdAt": 1000, "parts": [{"type": "text", "text": "q"}], "attachments": [{"path": "C:\\secret.txt", "name": "secret.txt", "kind": "text", "size": 1}]}]});
        let f = all(&v.to_string()).unwrap().remove(0);
        assert_eq!(f.key, "vision:abc");
        assert!(f.messages[0].attachments.is_none() && f.messages[0].id != "1" && f.messages[0].text().contains("secret.txt"));
        let s = super::super::build(f).unwrap();
        assert!(s.meta.worktree.is_none() && s.native.is_empty());
    }

    #[test]
    fn zip_with_windows_tar() {
        let d = std::env::temp_dir().join(format!("vc-zip-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("conversations.json"), sample().to_string()).unwrap();
        std::fs::write(d.join("users.json"), "[]").unwrap();
        let ok = std::process::Command::new("C:\\Windows\\System32\\tar.exe").current_dir(&d).args(["-a", "-cf", "x.zip", "conversations.json", "users.json"]).status().unwrap().success();
        let mut n = 0;
        let r = read(&d.join("x.zip"), &mut |_| n += 1);
        let bad = read(&d.join("missing.zip"), &mut |_| ());
        let _ = std::fs::remove_dir_all(&d);
        assert!(ok && r.is_ok() && n == 2 && bad.is_err());
    }
}
