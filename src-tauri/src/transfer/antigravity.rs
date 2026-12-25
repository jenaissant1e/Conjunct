//! Antigravity stores chats in its own binary format, so its own program reads them for us. That program works on a
//! private copy in a throwaway home folder: it can see both the desktop app's chats and the command line's, needs no
//! sign-in for this, and can't change the originals.
use super::{tool, Builder, ExternalSession, Found};
use crate::{extend, paths, workspace};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

/// (id prefix, folder under ~/.gemini)
const STORES: [(&str, &str); 2] = [("app", "antigravity"), ("cli", "antigravity-cli")];

fn exe() -> Result<PathBuf, String> {
    paths::source_dir().map(|d| d.join("tools").join("agy.exe")).into_iter()
        .chain(std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("agy").join("bin").join("agy.exe")))
        .find(|p| p.is_file()).or_else(|| extend::find_program("agy"))
        .ok_or_else(|| "Antigravity's command line program (agy.exe) is not on this PC. Install it from Connections, then try again.".into())
}

fn gemini() -> PathBuf {
    PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default()).join(".gemini")
}

/// A throwaway folder that is always cleaned up.
struct Stage(PathBuf);
impl Stage {
    fn new() -> Result<Stage, String> {
        let base = paths::data_dir().join("transfer");
        // Left over from a crash; only ever our own copies.
        for d in std::fs::read_dir(&base).into_iter().flatten().flatten() {
            let old = d.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > Duration::from_secs(3600)));
            if old && d.file_name().to_string_lossy().starts_with("agy-") { let _ = std::fs::remove_dir_all(d.path()); }
        }
        let d = base.join(format!("agy-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(d.join("work")).map_err(|e| format!("Couldn't make a temporary folder: {}", workspace::io_reason(&e)))?;
        Ok(Stage(d))
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        for _ in 0..10 {
            if std::fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() { return; }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

/// Copy a database with its unsaved tail (-wal); the original is only read.
fn copy_db(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::copy(from, to)?;
    let side = |p: &Path| PathBuf::from(format!("{}-wal", p.display()));
    if side(from).is_file() { std::fs::copy(side(from), side(to))?; }
    Ok(())
}

fn open(p: &Path) -> rusqlite::Result<Connection> {
    // Read-write because SQLite has to fold the -wal into our copy.
    Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)
}

struct Row { id: String, title: String, project: Option<String>, updated: i64 }

fn rows(c: &Connection) -> rusqlite::Result<Vec<Row>> {
    // Chats with a parent are helpers an AI started, not chats.
    let mut q = c.prepare("SELECT conversation_id, title, preview, workspace_uris, CAST(last_modified_time AS TEXT) FROM conversation_summaries WHERE COALESCE(parent_conversation_id, '') = ''")?;
    let r = q.query_map([], |r| {
        let (title, preview, uris): (String, String, String) = (r.get(1)?, r.get(2)?, r.get(3)?);
        Ok(Row { id: r.get(0)?, title: if title.trim().is_empty() { preview } else { title }, project: folder(&uris), updated: time(&r.get::<_, String>(4)?) })
    })?;
    r.collect()
}

/// ["file:///c%3A/Users/me/app"] -> C:\Users\me\app
fn folder(uris: &str) -> Option<String> {
    let first = serde_json::from_str::<Vec<String>>(uris).ok()?.into_iter().next()?;
    let p = tauri::Url::parse(&first.replacen("%3A", ":", 1).replacen("%3a", ":", 1)).ok()?.to_file_path().ok()?;
    let s = workspace::show(&p);
    Some(s[..1].to_uppercase() + &s[1..]).filter(|s| s.len() > 3)
}

fn time(s: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(&s.replacen(' ', "T", 1)).map_or(0, |d| d.timestamp_millis())
}

fn all(stage: &Stage) -> Result<Vec<(&'static str, Row)>, String> {
    let mut out = vec![];
    for (key, name) in STORES {
        let from = gemini().join(name).join("conversation_summaries.db");
        if !from.is_file() { continue; }
        let to = stage.0.join(format!("{key}.db"));
        let r = copy_db(&from, &to).map_err(|e| workspace::io_reason(&e)).and_then(|_| open(&to).and_then(|c| rows(&c)).map_err(|_| "its list is in a new form.".to_string()));
        let list = r.map_err(|e| format!("Couldn't read Antigravity's chats: {e}"))?;
        out.extend(list.into_iter().filter(|r| safe(&r.id) && source(name, &r.id).is_file()).map(|r| (key, r)));
    }
    Ok(out)
}

fn safe(id: &str) -> bool {
    !id.is_empty() && id.len() < 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}
fn source(store: &str, id: &str) -> PathBuf {
    gemini().join(store).join("conversations").join(format!("{id}.db"))
}

pub fn scan() -> Result<Vec<ExternalSession>, String> {
    let stage = Stage::new()?;
    Ok(all(&stage)?.into_iter().map(|(k, r)| ExternalSession { id: format!("{k}:{}", r.id), title: r.title, project: r.project, updated_at: r.updated, message_count: None, imported: false }).collect())
}

pub fn read(ids: &[String], each: &mut dyn FnMut(&str, Result<Found, String>)) -> Result<(), String> {
    let stage = Stage::new()?;
    let known = all(&stage)?;
    let store = stage.0.join(".gemini").join("antigravity-cli").join("conversations");
    std::fs::create_dir_all(&store).map_err(|e| format!("Couldn't make a temporary folder: {}", workspace::io_reason(&e)))?;
    let mut agent = Agent::start(&stage.0)?;
    for full in ids {
        let found = known.iter().find(|(k, r)| *full == format!("{k}:{}", r.id));
        let Some((key, row)) = found else { each(full, Err("Antigravity no longer has this chat.".into())); continue };
        let name = STORES.iter().find(|s| s.0 == *key).map_or("", |s| s.1);
        let copy = store.join(format!("{}.db", row.id));
        let r = copy_db(&source(name, &row.id), &copy).map_err(|e| format!("Couldn't read this chat: {}", workspace::io_reason(&e))).and_then(|_| {
            let times = open(&copy).and_then(|c| asked(&c)).unwrap_or_default();
            // One stuck chat must not stop the rest: start the program again.
            let load = agent.load(&row.id, &stage.0.join("work"));
            if load.is_err() && !agent.alive() { agent = Agent::start(&stage.0)?; }
            Ok(Found { title: row.title.clone(), project: row.project.clone(), created: times.first().copied().unwrap_or(0), updated: row.updated, messages: replay(&load?, &times), ..Default::default() })
        });
        each(full, r);
    }
    drop(agent); // before the stage, so its files are free to delete
    Ok(())
}

/// When each message from the user was sent (step type 14; the time is the first field of its metadata).
fn asked(c: &Connection) -> rusqlite::Result<Vec<i64>> {
    let mut q = c.prepare("SELECT metadata FROM steps WHERE step_type = 14 ORDER BY idx")?;
    let r = q.query_map([], |r| Ok(stamp(&r.get::<_, Option<Vec<u8>>>(0)?.unwrap_or_default())))?;
    r.collect()
}

/// Protobuf: field 1 { field 1: seconds, field 2: nanoseconds }.
fn stamp(b: &[u8]) -> i64 {
    let inner = match b { [0x0a, n, rest @ ..] if (*n as usize) <= rest.len() => &rest[..*n as usize], _ => return 0 };
    let (mut at, mut secs, mut nanos) = (0, 0i64, 0i64);
    while at < inner.len() {
        let tag = inner[at];
        at += 1;
        let (mut v, mut shift) = (0u64, 0);
        loop {
            let Some(x) = inner.get(at) else { return 0 };
            at += 1;
            v |= u64::from(x & 0x7f) << shift;
            shift += 7;
            if x & 0x80 == 0 { break; }
            if shift > 56 { return 0; }
        }
        match tag { 0x08 => secs = v as i64, 0x10 => nanos = v as i64, _ => return 0 }
    }
    if secs > 4_102_444_800 { 0 } else { secs * 1000 + nanos / 1_000_000 }
}

/// Replayed updates -> messages. Only the user's messages have a time; replies follow right after them.
fn replay(updates: &[Value], times: &[i64]) -> Vec<crate::store::Message> {
    let asked = updates.iter().scan("", |last, u| {
        let k = u.get("sessionUpdate").and_then(Value::as_str).unwrap_or("");
        let start = k == "user_message_chunk" && *last != k;
        *last = k;
        Some(start)
    }).filter(|s| *s).count();
    let times = if asked == times.len() { times } else { &[] };
    let (mut b, mut n, mut at) = (Builder::default(), 0, 0);
    let mut said: Option<String> = None;
    for u in updates {
        let kind = u.get("sessionUpdate").and_then(Value::as_str).unwrap_or("");
        let text = || match u.pointer("/content/type").and_then(Value::as_str) {
            Some("text") => u.pointer("/content/text").and_then(Value::as_str).unwrap_or("").to_string(),
            Some("resource_link") => format!("\n[Attached file: {}]", u.pointer("/content/name").and_then(Value::as_str).unwrap_or("unnamed")),
            Some(_) => "\n[Attached file]".into(),
            None => String::new(),
        };
        if kind == "user_message_chunk" {
            if said.is_none() {
                at = times.get(n).copied().unwrap_or(0);
                n += 1;
            }
            said.get_or_insert_default().push_str(&text());
            continue;
        }
        if let Some(t) = said.take() { b.user(&t, at); }
        match kind {
            "agent_message_chunk" => join(&mut b, &text(), at, u.get("messageId").and_then(Value::as_str)),
            "agent_thought_chunk" => b.thinking(&text(), at),
            "tool_call" | "tool_call_update" => {
                let g = |k: &str| u.get(k).and_then(Value::as_str);
                let Some(id) = g("toolCallId") else { continue };
                if kind == "tool_call" {
                    let mut t = tool(id, g("name").or(g("title")).unwrap_or("tool"), u.get("rawInput").unwrap_or(&Value::Null));
                    if let Some(x) = g("title").filter(|x| !x.is_empty()) { t.title = crate::store::clip(x, 200); }
                    if let Some(k @ ("read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch")) = g("kind") { t.kind = k.into(); }
                    let paths: Vec<String> = u.get("locations").and_then(Value::as_array).into_iter().flatten().filter_map(|l| l.get("path")?.as_str().map(str::to_string)).collect();
                    if !paths.is_empty() { t.paths = paths; }
                    b.tool(t, at);
                }
                if let Some(s @ ("completed" | "failed")) = g("status") {
                    let out: Vec<&str> = u.get("content").and_then(Value::as_array).into_iter().flatten().filter_map(|c| c.pointer("/content/text")?.as_str()).collect();
                    let out = if out.is_empty() { g("rawOutput").unwrap_or("").to_string() } else { out.join("\n") };
                    b.result(id, &out, s == "failed");
                }
            }
            _ => {}
        }
    }
    if let Some(t) = said { b.user(&t, at); }
    b.finish()
}

/// Pieces of the same message belong together; a new message starts a new paragraph.
fn join(b: &mut Builder, text: &str, at: i64, id: Option<&str>) {
    if let (Some(_), Some(crate::store::Part::Text { text: t })) = (id, b.messages.last_mut().filter(|m| m.role == "assistant").and_then(|m| m.parts.last_mut())) {
        t.push_str(if t.ends_with('\n') { "" } else { "\n\n" });
        t.push_str(text);
        return;
    }
    b.text(text, at);
}

struct Agent { child: Child, inp: ChildStdin, out: Receiver<Value>, id: u64 }

impl Drop for Agent {
    fn drop(&mut self) {
        extend::kill_tree_now(self.child.id());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Agent {
    fn start(home: &Path) -> Result<Agent, String> {
        let mut c = std::process::Command::new(exe()?);
        // The private home is what keeps the real chats untouched.
        c.arg("acp").current_dir(home.join("work")).env("USERPROFILE", home).env("HOME", home).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        workspace::no_window(&mut c);
        let mut child = c.spawn().map_err(|e| format!("Couldn't start Antigravity: {}", workspace::io_reason(&e)))?;
        let (Some(inp), Some(out)) = (child.stdin.take(), child.stdout.take()) else { return Err("Couldn't talk to Antigravity.".into()) };
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for l in std::io::BufReader::new(out).split(b'\n').map_while(Result::ok) {
                if let Ok(v) = serde_json::from_slice(&l) { if tx.send(v).is_err() { break; } }
            }
        });
        let mut a = Agent { child, inp, out: rx, id: 0 };
        a.call("initialize", json!({"protocolVersion": 1, "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}}))?;
        Ok(a)
    }
    fn alive(&mut self) -> bool { matches!(self.child.try_wait(), Ok(None)) }
    /// Returns the updates that arrived before the answer.
    fn call(&mut self, method: &str, params: Value) -> Result<Vec<Value>, String> {
        self.id += 1;
        writeln!(self.inp, "{}", json!({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params})).and_then(|_| self.inp.flush()).map_err(|_| "Antigravity closed unexpectedly.".to_string())?;
        let (mut got, end) = (vec![], Instant::now() + Duration::from_secs(120));
        loop {
            match self.out.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(mut v) => {
                    if v.get("method").is_some() {
                        if let Some(u) = v.pointer_mut("/params/update") { got.push(u.take()); }
                    } else if v.get("id").and_then(Value::as_u64) == Some(self.id) {
                        return if v.get("error").is_some() { Err("Antigravity couldn't open this chat.".into()) } else { Ok(got) };
                    }
                }
                Err(e) => {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    return Err(if e == RecvTimeoutError::Timeout { "Antigravity took too long to open this chat." } else { "Antigravity closed unexpectedly." }.into());
                }
            }
        }
    }
    fn load(&mut self, id: &str, cwd: &Path) -> Result<Vec<Value>, String> {
        self.call("session/load", json!({"sessionId": id, "cwd": cwd.to_string_lossy(), "mcpServers": []}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Part;

    #[test]
    fn replay_groups_replies_and_uses_real_times() {
        let t = |k: &str, s: &str| json!({"sessionUpdate": k, "content": {"type": "text", "text": s}});
        let ups = [t("user_message_chunk", "do it"), json!({"sessionUpdate": "user_message_chunk", "content": {"type": "image", "data": ""}}), t("agent_thought_chunk", "hm"),
            json!({"sessionUpdate": "tool_call", "toolCallId": "1", "name": "run_command", "title": "Run ls", "kind": "execute", "status": "completed", "rawInput": {"CommandLine": "ls"}, "content": [{"type": "content", "content": {"type": "text", "text": "a.txt"}}]}),
            t("agent_message_chunk", "done"), json!({"sessionUpdate": "usage_update"}), t("user_message_chunk", "thanks")];
        let m = replay(&ups, &[5000, 9000]);
        assert_eq!(m.iter().map(|m| (m.role.as_str(), m.created_at)).collect::<Vec<_>>(), [("user", 5000), ("assistant", 5000), ("user", 9000)]);
        assert_eq!(m[0].text(), "do it\n[Attached file]");
        assert!(matches!(&m[1].parts[1], Part::Tool { tool } if tool.status == "done" && tool.input.as_deref() == Some("ls") && tool.output.as_deref() == Some("a.txt")));
        assert_eq!(replay(&ups, &[1])[0].created_at, 0); // counts disagree: no guessing
    }

    #[test]
    fn small_parsers() {
        // 1767225600 s, 500000000 ns
        assert_eq!(stamp(&[0x0a, 12, 0x08, 0x80, 0xf2, 0xd6, 0xca, 0x06, 0x10, 0x80, 0xca, 0xb5, 0xee, 0x01]), 1767225600500);
        for bad in [&[][..], &[0x0a, 200, 1], &[0x0a, 2, 0x08, 0xff], &[1, 2, 3]] { assert_eq!(stamp(bad), 0); }
        assert_eq!(folder(r#"["file:///c%3A/Users/me/My%20App"]"#).as_deref(), Some("C:\\Users\\me\\My App"));
        assert_eq!(folder(r#"["file:///e:/x/y"]"#).as_deref(), Some("E:\\x\\y"));
        assert!(folder("").is_none() && folder("[]").is_none());
        assert_eq!(time("2026-01-01 00:00:00.5+00:00"), 1767225600500);
        assert!(!safe("../x") && safe("abc-1"));
    }

    #[test]
    #[ignore = "reads copies of real chats; prints counts only"]
    fn real_counts() {
        let l = scan().unwrap();
        println!("antigravity: {} chats ({} app), {} with a folder, {} dated", l.len(), l.iter().filter(|s| s.id.starts_with("app:")).count(), l.iter().filter(|s| s.project.is_some()).count(), l.iter().filter(|s| s.updated_at > 0).count());
        let ids: Vec<String> = ["app:", "cli:"].iter().flat_map(|p| l.iter().filter(move |s| s.id.starts_with(p)).take(2)).map(|s| s.id.clone()).collect();
        read(&ids, &mut |id, r| match r {
            Ok(f) => println!("{}: {} messages, dated {}, ordered {}", &id[..4], f.messages.len(), f.messages.iter().all(|m| m.created_at > 0), f.messages.windows(2).all(|w| w[0].created_at <= w[1].created_at)),
            Err(e) => println!("{}: {e}", &id[..4]),
        }).unwrap();
    }
}
