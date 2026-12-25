//! Claude Code transcripts: ~/.claude/projects/<folder>/<session>.jsonl, one JSON object per line.
use super::{plain_messages, tool, when, Builder, ExternalSession, Found};
use crate::{store::Session, workspace};
use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};
use std::path::{Component, Path, PathBuf};

/// The version whose `--resume` was checked against what `export` writes.
const CHECKED: &str = "2.1.354";
const MAX_LINE: u64 = 64 * 1024 * 1024;

pub fn root() -> PathBuf {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    env("CLAUDE_CONFIG_DIR").or_else(|| env("USERPROFILE").map(|h| h.join(".claude"))).unwrap_or_default().join("projects")
}

pub fn scan(root: &Path) -> Result<Vec<ExternalSession>, String> {
    let mut out = vec![];
    if !root.is_dir() { return Ok(out); }
    // Only <folder>/<session>.jsonl. Deeper files belong to helpers the AI started itself.
    for d in std::fs::read_dir(root).map_err(|e| format!("Couldn't read Claude's chats: {}", workspace::io_reason(&e)))?.flatten() {
        for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
            let p = f.path();
            if !p.extension().is_some_and(|e| e == "jsonl") || !f.metadata().is_ok_and(|m| m.is_file()) { continue; }
            let Ok(x) = parse(&p) else { continue };
            if x.messages.is_empty() { continue; }
            let id = format!("{}/{}", d.file_name().to_string_lossy(), p.file_stem().unwrap_or_default().to_string_lossy());
            out.push(ExternalSession { id, title: title(&x), updated_at: x.updated, message_count: Some(x.messages.len() as u32), project: x.project, imported: false });
        }
    }
    Ok(out)
}

fn title(f: &Found) -> String {
    if !f.title.is_empty() { return f.title.clone(); }
    f.messages.iter().find(|m| m.role == "user").map(|m| crate::store::clip(&m.text(), 60)).unwrap_or_default()
}

pub fn read(root: &Path, id: &str) -> Result<Found, String> {
    let gone = || "Claude no longer has this chat.".to_string();
    let (dir, file) = id.split_once('/').ok_or_else(gone)?;
    for part in [dir, file] {
        if !matches!(Path::new(part).components().collect::<Vec<_>>()[..], [Component::Normal(_)]) || part.contains([':', '/', '\\']) { return Err(gone()); }
    }
    let p = root.join(dir).join(format!("{file}.jsonl"));
    if !p.is_file() { return Err(gone()); }
    let mut f = parse(&p)?;
    f.title = title(&f);
    Ok(f)
}

/// Line by line, so the raw file never sits in memory as a whole. Lines that make no sense are skipped.
pub fn parse(path: &Path) -> Result<Found, String> {
    let f = std::fs::File::open(path).map_err(|e| format!("Couldn't open that chat: {}", workspace::io_reason(&e)))?;
    let mut r = std::io::BufReader::with_capacity(256 * 1024, f);
    let (mut b, mut out, mut line) = (Builder::default(), Found::default(), vec![]);
    let (mut named, mut auto, mut summary) = (None, None, None);
    let mut seen = std::collections::HashSet::new();
    loop {
        line.clear();
        let n = (&mut r).take(MAX_LINE).read_until(b'\n', &mut line).map_err(|e| format!("Couldn't read that chat: {}", workspace::io_reason(&e)))?;
        if n == 0 { break; }
        let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
        let s = |k: &str| v.get(k).and_then(Value::as_str);
        let yes = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
        match s("type") {
            Some("custom-title") => named = s("customTitle").map(str::to_string),
            Some("ai-title") => auto = s("aiTitle").map(str::to_string),
            Some("summary") => summary = s("summary").map(str::to_string),
            Some(kind @ ("user" | "assistant")) => {
                if yes("isSidechain") || yes("isMeta") || yes("isCompactSummary") || yes("isVisibleInTranscriptOnly") || yes("isApiErrorMessage") { continue; }
                if s("uuid").is_some_and(|u| !seen.insert(u.to_string())) { continue; }
                let at = when(v.get("timestamp"));
                if out.project.is_none() { out.project = s("cwd").map(str::to_string); }
                if at > 0 {
                    if out.created == 0 { out.created = at; }
                    out.updated = out.updated.max(at);
                }
                let Some(m) = v.get("message") else { continue };
                blocks(&mut b, kind == "user", m.get("content").unwrap_or(&Value::Null), at);
                if let (false, Some(model)) = (kind == "user", m.get("model").and_then(Value::as_str)) {
                    if model != "<synthetic>" && b.messages.last().is_some_and(|m| m.role == "assistant") { b.model("claude", model, at); }
                }
            }
            _ => {}
        }
    }
    out.title = named.or(auto).or(summary).unwrap_or_default();
    out.messages = b.finish();
    Ok(out)
}

/// Content in the Anthropic message format: a string, or a list of blocks. Also used for claude.ai exports.
pub fn blocks(b: &mut Builder, user: bool, content: &Value, at: i64) {
    if let Some(t) = content.as_str() {
        return if user { b.user(&clean(t), at) } else { b.text(t, at) };
    }
    let mut said: Vec<String> = vec![];
    for c in content.as_array().into_iter().flatten() {
        let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("");
        match s("type") {
            "text" if user => said.push(clean(s("text"))),
            "text" => b.text(s("text"), at),
            "thinking" => b.thinking(s("thinking"), at),
            "tool_use" | "server_tool_use" => b.tool(tool(s("id"), s("name"), c.get("input").unwrap_or(&Value::Null)), at),
            "tool_result" => {
                let out = match c.get("content") {
                    Some(Value::String(t)) => t.clone(),
                    Some(Value::Array(a)) => a.iter().map(|x| x.get("text").and_then(Value::as_str).map_or_else(|| "[image]".to_string(), str::to_string)).collect::<Vec<_>>().join("\n"),
                    _ => String::new(),
                };
                b.result(s("tool_use_id"), &out, c.get("is_error").and_then(Value::as_bool).unwrap_or(false));
            }
            "image" | "document" if user => said.push(format!("[Attached {}]", if s("type") == "image" { "picture" } else { "document" })),
            _ => {}
        }
    }
    said.retain(|t| !t.is_empty());
    b.user(&said.join("\n\n"), at);
}

fn between<'a>(t: &'a str, tag: &str) -> Option<&'a str> {
    let from = t.find(&format!("<{tag}>"))? + tag.len() + 2;
    Some(&t[from..from + t[from..].find(&format!("</{tag}>"))?])
}

/// What the user really typed, without the notes Claude Code adds around it.
fn clean(t: &str) -> String {
    let mut t = t.to_string();
    for tag in ["system-reminder", "local-command-stdout", "local-command-stderr", "local-command-caveat", "bash-stdout", "bash-stderr", "task-notification", "command-message"] {
        let (open, close) = (format!("<{tag}>"), format!("</{tag}>"));
        while let Some(a) = t.find(&open) {
            let Some(z) = t[a..].find(&close) else { break };
            t.replace_range(a..a + z + close.len(), "");
        }
    }
    if let Some(c) = between(&t, "command-name") {
        return format!("{} {}", c.trim(), between(&t, "command-args").unwrap_or("").trim()).trim().to_string();
    }
    if let Some(c) = between(&t, "bash-input") { return format!("! {}", c.trim()); }
    let t = t.trim();
    if t.starts_with("[Request interrupted by user") { String::new() } else { t.to_string() }
}

/// Claude Code's name for a folder's chats.
fn folder_name(p: &str) -> String {
    p.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

pub fn export(s: &Session, root: &Path) -> Result<String, String> {
    if !root.parent().is_some_and(Path::is_dir) {
        return Err("Claude Code isn't set up on this PC. Export as Markdown instead and paste it into Claude.".into());
    }
    let folder = workspace::show(&super::export_folder(s));
    let name = folder_name(&folder);
    if name.len() > 200 { return Err("This project's folder path is too long for Claude Code. Export as Markdown instead.".into()); }
    let (id, text) = lines(s, &folder);
    super::need_space(root.parent().unwrap_or(root), text.len() as u64)?;
    let dir = root.join(name);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't open Claude's folder: {}", workspace::io_reason(&e)))?;
    let file = dir.join(format!("{id}.jsonl"));
    let done = std::fs::OpenOptions::new().write(true).create_new(true).open(&file).and_then(|mut f| f.write_all(text.as_bytes()).and_then(|_| f.sync_data()));
    if let Err(e) = done {
        let _ = std::fs::remove_file(&file); // the half-written copy we just made
        return Err(format!("Couldn't save the chat for Claude: {}", workspace::io_reason(&e)));
    }
    Ok(format!("Added to Claude Code as a new chat. To continue it, open a terminal in {folder} and run: claude --resume {id}"))
}

/// (new session id, transcript). Text only: tool calls become one line each.
fn lines(s: &Session, folder: &str) -> (String, String) {
    let id = uuid::Uuid::new_v4().to_string();
    let (mut parent, mut out) = (Value::Null, String::new());
    for (m, text) in plain_messages(s) {
        let uuid = uuid::Uuid::new_v4().to_string();
        let user = m.role == "user";
        let message = if user { json!({"role": "user", "content": text}) } else {
            json!({"id": format!("msg_{}", uuid::Uuid::new_v4().simple()), "type": "message", "role": "assistant", "model": m.model_name.as_deref().unwrap_or("imported"),
                "content": [{"type": "text", "text": text}], "stop_reason": "end_turn", "stop_sequence": null, "usage": {"input_tokens": 0, "output_tokens": 0}})
        };
        let time = chrono::DateTime::from_timestamp_millis(m.created_at).unwrap_or_default().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        out += &json!({"parentUuid": parent, "isSidechain": false, "userType": "external", "cwd": folder, "sessionId": id, "version": CHECKED, "gitBranch": "",
            "type": if user { "user" } else { "assistant" }, "message": message, "uuid": uuid, "timestamp": time}).to_string();
        out.push('\n');
        parent = json!(uuid);
    }
    out += &json!({"type": "custom-title", "customTitle": s.meta.title, "sessionId": id}).to_string();
    out.push('\n');
    (id, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Message, Part, SessionMeta};

    struct Tmp(PathBuf);
    impl Drop for Tmp { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    fn tmp() -> Tmp {
        let d = std::env::temp_dir().join(format!("vc-cl-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        Tmp(d)
    }

    #[test]
    fn transcript_to_chat() {
        let t = tmp();
        std::fs::create_dir_all(t.0.join("p/s1/subagents")).unwrap();
        let l = |ts: u32, kind: &str, extra: Value, content: Value| {
            let mut v = json!({"type": kind, "uuid": format!("u{ts}"), "timestamp": format!("2026-01-01T00:00:{ts:02}Z"), "cwd": "C:\\gone", "message": {"role": kind, "content": content, "model": "claude-opus-5-6"}});
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            v.to_string()
        };
        let rows = [
            "not json".to_string(),
            json!({"type": "atis-latch", "x": 1}).to_string(),
            l(1, "user", json!({"isMeta": true}), json!("hidden")),
            l(2, "user", json!({}), json!("<system-reminder>noise</system-reminder>Fix <b> please")),
            l(3, "assistant", json!({}), json!([{"type": "thinking", "thinking": "hm"}])),
            l(4, "assistant", json!({}), json!([{"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "a.rs"}}])),
            l(5, "user", json!({}), json!([{"type": "tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": "body"}]}])),
            l(6, "assistant", json!({"isSidechain": true}), json!([{"type": "text", "text": "helper"}])),
            l(7, "assistant", json!({}), json!([{"type": "text", "text": "Fixed."}])),
            l(7, "assistant", json!({}), json!([{"type": "text", "text": "Fixed."}])),
            l(8, "user", json!({}), json!("<command-name>/clear</command-name><command-args>all</command-args>")),
            l(9, "user", json!({}), json!([{"type": "text", "text": "[Request interrupted by user]"}])),
            json!({"type": "ai-title", "aiTitle": "Auto"}).to_string(),
            json!({"type": "custom-title", "customTitle": "Mine"}).to_string(),
        ];
        std::fs::write(t.0.join("p/s1.jsonl"), rows.join("\n")).unwrap();
        std::fs::write(t.0.join("p/s1/subagents/a.jsonl"), &rows[3]).unwrap();
        let list = scan(&t.0).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].id.as_str(), list[0].title.as_str(), list[0].message_count, list[0].updated_at), ("p/s1", "Mine", Some(3), 1767225609000));
        let f = read(&t.0, "p/s1").unwrap();
        assert_eq!(f.messages.iter().map(|m| m.role.as_str()).collect::<Vec<_>>(), ["user", "assistant", "user"]);
        assert_eq!((f.messages[0].text().as_str(), f.messages[2].text().as_str()), ("Fix <b> please", "/clear all"));
        assert_eq!(f.messages[1].parts.len(), 3);
        assert!(matches!(&f.messages[1].parts[1], Part::Tool { tool } if tool.status == "done" && tool.output.as_deref() == Some("body")));
        for bad in ["../p/s1", "p/../s1", "p", "p/C:x", "p\\x/s1", "/s1"] { assert!(read(&t.0, bad).is_err(), "{bad}"); }
    }

    #[test]
    fn export_round_trips_and_never_overwrites() {
        let t = tmp();
        let root = t.0.join("projects");
        let msg = |role: &str, text: &str, at: i64| Message { id: at.to_string(), role: role.into(), created_at: at, parts: vec![Part::Text { text: text.into() }], ..Default::default() };
        let s = Session { meta: SessionMeta { id: "x".into(), title: "T".into(), ..Default::default() }, messages: vec![msg("user", "q", 1000), msg("assistant", "a", 2000)], ..Default::default() };
        let d = export(&s, &root).unwrap();
        assert!(d.contains("claude --resume "));
        export(&s, &root).unwrap();
        let list = scan(&root).unwrap();
        assert_eq!(list.len(), 2);
        let f = read(&root, &list[0].id).unwrap();
        assert_eq!((f.title.as_str(), f.messages.len(), f.messages[1].text().as_str(), f.created, f.updated), ("T", 2, "a", 1000, 2000));
        assert_eq!(folder_name("E:\\My App_1"), "E--My-App-1");
        assert!(export(&s, &t.0.join("none/projects")).is_err());
    }

    #[test]
    #[ignore = "reads the real list; prints counts only"]
    fn real_counts() {
        let l = scan(&root()).unwrap();
        println!("claude: {} chats, messages {:?}, {} titled, {} with a folder", l.len(), l.iter().map(|s| s.message_count).collect::<Vec<_>>(), l.iter().filter(|s| !s.title.is_empty()).count(), l.iter().filter(|s| s.project.is_some()).count());
    }
}
