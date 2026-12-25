//! Bring conversations in from OpenCode, Antigravity and Claude, and take them out again.
//! Other apps' data is only ever read. Exports always create something new.
use crate::store::{self, Diff, Message, Part, Session, SessionMeta, Space, ToolCall};
use crate::{paths, workspace};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

mod antigravity;
mod claude;
mod files;
mod opencode;

const MAX_INPUT: usize = 4_000;
const MAX_OUTPUT: usize = 20_000;
const MAX_DIFF: usize = 400_000;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum App { Opencode, Antigravity, Claude }

impl App {
    fn key(self) -> &'static str {
        match self { App::Opencode => "opencode", App::Antigravity => "antigravity", App::Claude => "claude" }
    }
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Target { Opencode, Claude, Markdown, Json }

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSession {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub updated_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_count: Option<u32>,
    pub imported: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Skipped { pub id: String, pub title: String, pub reason: String }

#[derive(Serialize, Default)]
pub struct TransferResult { pub imported: Vec<SessionMeta>, pub skipped: Vec<Skipped> }

#[derive(Serialize)]
pub struct Exported { pub detail: String }

/// A conversation from anywhere, before it becomes one of ours. `key` is "<app>:<its id there>".
#[derive(Default, Debug)]
struct Found { key: String, title: String, project: Option<String>, created: i64, updated: i64, messages: Vec<Message> }

// ---------- building messages ----------

/// Puts pieces in order. One reply = everything the AI did until the next message from the user.
#[derive(Default)]
struct Builder { messages: Vec<Message> }

impl Builder {
    fn user(&mut self, text: &str, at: i64) {
        if text.trim().is_empty() { return; }
        self.messages.push(Message { id: store::new_id(), role: "user".into(), created_at: at, parts: vec![Part::Text { text: text.trim().into() }], ..Default::default() });
    }
    /// The reply being written, started if needed.
    fn reply(&mut self, at: i64) -> &mut Message {
        if self.messages.last().is_none_or(|m| m.role != "assistant") {
            self.messages.push(Message { id: store::new_id(), role: "assistant".into(), created_at: at, status: Some("done".into()), ..Default::default() });
        }
        let i = self.messages.len() - 1;
        let m = &mut self.messages[i];
        m.duration_ms = u64::try_from(at - m.created_at).ok().filter(|d| *d > 0).or(m.duration_ms);
        m
    }
    fn text(&mut self, text: &str, at: i64) {
        if !text.trim().is_empty() { self.reply(at).parts.push(Part::Text { text: text.into() }); }
    }
    fn thinking(&mut self, text: &str, at: i64) {
        if !text.trim().is_empty() { self.reply(at).parts.push(Part::Thinking { text: text.into() }); }
    }
    fn tool(&mut self, tool: ToolCall, at: i64) {
        self.reply(at).parts.push(Part::Tool { tool });
    }
    fn result(&mut self, id: &str, output: &str, failed: bool) {
        for m in self.messages.iter_mut().rev() {
            for p in &mut m.parts {
                if let Part::Tool { tool } = p {
                    if tool.id == id {
                        tool.status = if failed { "failed" } else { "done" }.into();
                        tool.output = Some(cut(output, MAX_OUTPUT)).filter(|o| !o.trim().is_empty());
                        return;
                    }
                }
            }
        }
    }
    fn model(&mut self, provider: &str, id: &str, at: i64) {
        if id.is_empty() { return; }
        let m = self.reply(at);
        m.model_key = Some(format!("{provider}:{id}"));
        m.model_name = Some(id.rsplit('/').next().unwrap_or(id).to_string());
        m.brand = Some(brand(id).unwrap_or(provider).to_string());
    }
    fn finish(mut self) -> Vec<Message> {
        for m in &mut self.messages { store::stop_tools(m); }
        self.messages.retain(|m| !m.parts.is_empty() || m.error.is_some());
        self.messages
    }
}

/// The company behind a model name, as a logo key.
fn brand(model: &str) -> Option<&'static str> {
    let m = model.to_lowercase();
    [("claude", "claude"), ("fable", "claude"), ("gemini", "gemini"), ("gpt", "openai"), ("grok", "grok"), ("deepseek", "deepseek"), ("kimi", "kimi"), ("qwen", "qwen"), ("glm", "zai"),
     ("minimax", "minimax"), ("mimo", "xiaomimimo"), ("llama", "meta"), ("nemotron", "nvidia"), ("step-", "stepfun"), ("hunyuan", "hunyuan"), ("hy3", "hunyuan"), ("longcat", "longcat")]
        .iter().find(|(k, _)| m.contains(k)).map(|(_, b)| *b)
}

fn cut(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}\n… (shortened)", &s[..i]),
        None => s.to_string(),
    }
}

/// A tool call from its name and arguments, whatever the app calls them.
fn tool(id: &str, name: &str, args: &Value) -> ToolCall {
    let get = |keys: &[&str]| keys.iter().find_map(|k| args.get(*k).and_then(Value::as_str));
    let n = name.to_lowercase();
    let has = |l: &[&str]| l.iter().any(|w| n.contains(w));
    let kind = if has(&["bash", "shell", "command", "terminal"]) || n == "execute" { "execute" }
        else if has(&["fetch", "web", "url", "browser"]) { "fetch" }
        else if has(&["grep", "glob", "search", "find", "list"]) || n == "ls" { "search" }
        else if has(&["delete", "remove"]) { "delete" }
        else if has(&["todo", "think", "plan"]) { "think" }
        else if has(&["edit", "write", "patch", "replace", "create"]) { "edit" }
        else if has(&["read", "view"]) { "read" }
        else { "other" };
    let path = get(&["file_path", "filePath", "path", "notebook_path", "Path", "TargetFile", "AbsolutePath"]);
    let command = get(&["command", "CommandLine"]);
    let what = get(&["description"]).or(path).or(command).or_else(|| get(&["query", "pattern", "url", "prompt"])).unwrap_or("");
    let diff = path.filter(|_| kind == "edit").and_then(|p| {
        let old = get(&["old_string", "oldString"]);
        let new = get(&["new_string", "newString"]).or_else(|| get(&["content", "Content"]))?;
        (old.map_or(0, str::len) + new.len() <= MAX_DIFF).then(|| Diff { path: p.into(), old_text: old.map(Into::into), new_text: new.into() })
    });
    let input = command.map(str::to_string).or_else(|| {
        // File contents are in the before/after view already.
        let o: serde_json::Map<String, Value> = args.as_object()?.iter().filter(|(k, _)| !["content", "Content", "old_string", "new_string", "oldString", "newString"].contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
        if o.is_empty() { None } else { serde_json::to_string_pretty(&o).ok() }
    });
    ToolCall {
        id: id.into(),
        title: store::clip(&if what.is_empty() { name.to_string() } else { format!("{name}: {what}") }, 200),
        kind: kind.into(),
        status: "running".into(),
        input: input.map(|i| cut(&i, MAX_INPUT)),
        output: None,
        paths: path.map(|p| vec![p.to_string()]).unwrap_or_default(),
        diff,
    }
}

/// ISO text or a number of seconds/milliseconds, as milliseconds. 0 when unknown.
fn when(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::String(s)) => chrono::DateTime::parse_from_rfc3339(s).map_or(0, |d| d.timestamp_millis()),
        Some(Value::Number(n)) => n.as_f64().map_or(0, |n| if n < 1e11 { (n * 1000.0) as i64 } else { n as i64 }),
        _ => 0,
    }
}

// ---------- remembering what was imported ----------

static IMPORTS: Mutex<()> = Mutex::new(());

fn imports_file() -> PathBuf { paths::data_dir().join("imports.json") }

/// "<app>:<id>" -> our session id. An error rather than "nothing imported", so a damaged file can't cause duplicates.
fn imports() -> Result<BTreeMap<String, String>, String> {
    match std::fs::read(imports_file()) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("Couldn't read the list of imported chats: {}", workspace::io_reason(&e))),
        Ok(b) => serde_json::from_slice(&b).map_err(|_| format!("{} is damaged. Rename it, then try again.", workspace::show(&imports_file()))),
    }
}

/// Keys whose chat still exists here: a chat the user deleted can be imported again.
fn known() -> Result<BTreeSet<String>, String> {
    Ok(imports()?.into_iter().filter(|(_, id)| store::session_meta(id).is_some()).map(|(k, _)| k).collect())
}

/// Conversations Conjunct itself started in these apps; listing them would offer the user their own chats twice.
fn own() -> BTreeSet<String> {
    store::list_sessions().iter().filter_map(|m| store::load_session(&m.id).ok()).flat_map(|s| s.native.into_values().map(|n| n.id)).collect()
}

fn ours(folder: &str) -> bool {
    Path::new(folder).starts_with(paths::data_dir())
}

/// A folder worth opening as a project: real, and not a whole drive, the home folder or our own data.
fn project(folder: Option<&str>) -> Option<String> {
    let p = Path::new(folder.filter(|f| !f.is_empty())?);
    if !p.is_absolute() || p.parent().is_none() || !p.is_dir() { return None; }
    let full = workspace::plain(&p.canonicalize().ok()?);
    let home = std::env::var_os("USERPROFILE").and_then(|h| Path::new(&h).canonicalize().ok()).map(|h| workspace::plain(&h));
    if full.parent().is_none() || Some(&full) == home.as_ref() || ours(&workspace::show(&full)) { return None; }
    Some(workspace::show(&full))
}

fn build(f: Found) -> Result<Session, String> {
    if f.messages.is_empty() { return Err("There are no messages in it.".into()); }
    let first = f.messages.iter().find(|m| m.role == "user").map(|m| store::clip(&m.text(), 60)).unwrap_or_default();
    let title = [store::clip(&f.title, 200), first].into_iter().find(|t| !t.is_empty()).unwrap_or_else(|| "Imported chat".into());
    let now = workspace::now_ms();
    let mut messages = f.messages;
    // Apps that keep no time per message still need a sensible, strictly kept order.
    let known = messages.iter().map(|m| m.created_at).find(|t| *t > 0);
    let mut at = if f.created > 0 { f.created } else { known.unwrap_or(if f.updated > 0 { f.updated } else { now }) };
    for m in &mut messages {
        if m.created_at < at { m.created_at = at; }
        at = m.created_at + 1;
    }
    let created = if f.created > 0 { f.created } else { messages[0].created_at };
    let updated = if f.updated > 0 { f.updated } else { messages[messages.len() - 1].created_at };
    let project = project(f.project.as_deref());
    Ok(Session {
        meta: SessionMeta {
            id: store::new_id(), title, created_at: created, updated_at: updated.max(created),
            space: if project.is_some() { Space::Code } else { Space::Chat }, project,
            access: store::settings().default_access, ..Default::default()
        },
        messages,
        native: Default::default(),
        reverted: None,
    })
}

/// Saves one conversation unless it is already here.
fn keep(f: Found, out: &mut TransferResult) {
    let (id, title) = (f.key.clone(), store::clip(&f.title, 120));
    let r = (|| {
        let _g = workspace::lock(&IMPORTS);
        if known()?.contains(&f.key) { return Err("Already imported.".to_string()); }
        if f.key.strip_prefix("vision:").is_some_and(|i| store::session_meta(i).is_some()) { return Err("This chat is already in Conjunct.".into()); }
        let s = build(f)?;
        store::save_session(&s)?;
        let mut all = imports()?;
        all.insert(id.clone(), s.meta.id.clone());
        workspace::write_atomic(&imports_file(), &serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?)?;
        Ok(store::session_meta(&s.meta.id).unwrap_or(s.meta))
    })();
    match r {
        Ok(m) => out.imported.push(m),
        Err(reason) => out.skipped.push(Skipped { id: id.split_once(':').map_or(id.clone(), |(_, i)| i.to_string()), title, reason }),
    }
}

// ---------- disk space ----------

#[link(name = "kernel32")]
extern "system" {
    fn GetDiskFreeSpaceExW(dir: *const u16, available: *mut u64, total: *mut u64, free: *mut u64) -> i32;
}

fn need_space(dir: &Path, bytes: u64) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let w: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut left = 0u64;
    // SAFETY: `w` is a null-terminated string and `left` outlives the call; null is allowed for the other two.
    let ok = unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut left, std::ptr::null_mut(), std::ptr::null_mut()) } != 0;
    if ok && left < bytes + 100 * 1024 * 1024 {
        return Err(format!("Drive {} is almost full ({} MB left), so nothing was written. Free some space, or export to a file on another drive.", dir.to_string_lossy().chars().take(2).collect::<String>(), left / 1024 / 1024));
    }
    Ok(())
}

// ---------- text for other apps ----------

/// Each message as plain text: tool calls become one line, thinking is left out.
fn plain_messages(s: &Session) -> Vec<(&Message, String)> {
    s.messages.iter().filter_map(|m| {
        let mut t: Vec<String> = m.parts.iter().filter_map(|p| match p {
            Part::Text { text } => Some(text.trim().to_string()),
            Part::Tool { tool } => Some(format!("[{}{}]", tool.title, if tool.status == "failed" { ", failed" } else { "" })),
            _ => None,
        }).filter(|t| !t.is_empty()).collect();
        t.extend(m.attachments.iter().flatten().map(|a| format!("[Attached file: {}]", a.name)));
        (!t.is_empty()).then(|| (m, t.join("\n\n")))
    }).collect()
}

/// The folder an exported chat belongs to.
fn export_folder(s: &Session) -> PathBuf {
    s.meta.project.as_deref().map(PathBuf::from).filter(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default()))
}

// ---------- commands ----------

#[tauri::command]
pub async fn transfer_scan(source: App) -> Result<Vec<ExternalSession>, String> {
    workspace::blocking(move || {
        let mut v = match source {
            App::Opencode => opencode::scan()?,
            App::Antigravity => antigravity::scan()?,
            App::Claude => claude::scan(&claude::root())?,
        };
        let (known, own) = (known()?, own());
        v.retain(|s| !own.contains(s.id.rsplit([':', '/']).next().unwrap_or(&s.id)) && !s.project.as_deref().is_some_and(ours));
        for s in &mut v {
            s.imported = known.contains(&format!("{}:{}", source.key(), s.id));
            s.title = store::clip(&s.title, 200);
            if s.title.is_empty() { s.title = "Untitled".into(); }
        }
        v.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
        Ok(v)
    }).await
}

#[tauri::command]
pub async fn transfer_import(source: App, ids: Vec<String>) -> Result<TransferResult, String> {
    workspace::blocking(move || {
        let mut out = TransferResult::default();
        let known = known()?;
        let (done, ids): (Vec<String>, Vec<String>) = ids.into_iter().collect::<BTreeSet<_>>().into_iter().partition(|i| known.contains(&format!("{}:{i}", source.key())));
        out.skipped.extend(done.into_iter().map(|id| Skipped { title: String::new(), id, reason: "Already imported.".into() }));
        if ids.is_empty() { return Ok(out); }
        let mut each = |id: &str, r: Result<Found, String>| match r {
            Ok(mut f) => { f.key = format!("{}:{id}", source.key()); keep(f, &mut out) }
            Err(reason) => out.skipped.push(Skipped { id: id.into(), title: String::new(), reason }),
        };
        match source {
            App::Opencode => opencode::read(&ids, &mut each)?,
            App::Antigravity => antigravity::read(&ids, &mut each)?,
            App::Claude => for id in &ids { each(id, claude::read(&claude::root(), id)); },
        }
        Ok(out)
    }).await
}

#[tauri::command]
pub async fn transfer_import_file(path: String) -> Result<TransferResult, String> {
    workspace::blocking(move || {
        let mut out = TransferResult::default();
        files::read(Path::new(&path), &mut |f| keep(f, &mut out))?;
        Ok(out)
    }).await
}

#[tauri::command]
pub async fn transfer_export(session_id: String, target: Target, path: Option<String>) -> Result<Exported, String> {
    if matches!(target, Target::Markdown | Target::Json) {
        let mut p = PathBuf::from(path.filter(|p| !p.trim().is_empty()).ok_or("Choose where to save the file.")?);
        // The file type decides the format, so make sure it says what was asked for.
        let ext = if target == Target::Json { "json" } else { "md" };
        if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext)) {
            let mut n = p.into_os_string();
            n.push(format!(".{ext}"));
            p = n.into();
            if p.exists() { return Err(format!("{} already exists. Pick another name.", workspace::show(&p))); }
        }
        let shown = workspace::show(&p);
        store::session_export(session_id, shown.clone()).await?;
        return Ok(Exported { detail: format!("Saved to {shown}") });
    }
    workspace::blocking(move || {
        let s = store::load_session(&session_id)?;
        if s.messages.iter().any(|m| m.status.as_deref() == Some("streaming")) { return Err("Wait for the reply to finish, then export.".into()); }
        if plain_messages(&s).is_empty() { return Err("There is nothing in this chat to export yet.".into()); }
        let detail = if target == Target::Opencode { opencode::export(&s)? } else { claude::export(&s, &claude::root())? };
        Ok(Exported { detail })
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn replies_are_grouped_and_tools_settled() {
        let mut b = Builder::default();
        b.user("hi", 10);
        b.thinking("hm", 20);
        b.tool(tool("1", "Edit", &json!({"file_path": "a.rs", "old_string": "x", "new_string": "y"})), 30);
        b.result("1", "ok", false);
        b.tool(tool("2", "Bash", &json!({"command": "ls"})), 40);
        b.text("done", 50);
        b.model("claude", "claude-opus-5-6", 50);
        b.user("  ", 60);
        let m = b.finish();
        assert_eq!(m.len(), 2);
        assert_eq!((m[1].parts.len(), m[1].duration_ms, m[1].brand.as_deref()), (4, Some(30), Some("claude")));
        let t: Vec<&ToolCall> = m[1].parts.iter().filter_map(|p| if let Part::Tool { tool } = p { Some(tool) } else { None }).collect();
        assert_eq!((t[0].kind.as_str(), t[0].status.as_str(), t[0].diff.as_ref().unwrap().old_text.as_deref()), ("edit", "done", Some("x")));
        assert_eq!((t[1].kind.as_str(), t[1].status.as_str(), t[1].input.as_deref()), ("execute", "failed", Some("ls")));
    }

    #[test]
    fn sessions_keep_dates_and_order() {
        let mut b = Builder::default();
        b.user("first question", 0);
        b.text("answer", 0);
        b.user("second", 0);
        let s = build(Found { created: 1000, updated: 9000, messages: b.finish(), project: Some("Z:\\not\\here".into()), ..Default::default() }).unwrap();
        assert_eq!((s.meta.title.as_str(), s.meta.space, s.meta.created_at, s.meta.updated_at), ("first question", Space::Chat, 1000, 9000));
        assert!(s.messages.windows(2).all(|w| w[0].created_at < w[1].created_at));
        assert!(build(Found::default()).is_err());
    }

    #[test]
    fn whole_drives_and_home_are_not_projects() {
        assert_eq!(project(Some("C:\\")), None);
        assert_eq!(project(std::env::var("USERPROFILE").ok().as_deref()), None);
        assert_eq!(project(Some("relative")), None);
        assert!(project(Some(env!("CARGO_MANIFEST_DIR"))).is_some());
    }

    #[test]
    fn times() {
        assert_eq!(when(Some(&json!("2026-01-01T00:00:00Z"))), 1767225600000);
        assert_eq!(when(Some(&json!(1767225600))), 1767225600000);
        assert_eq!(when(Some(&json!(1767225600000i64))), 1767225600000);
        assert_eq!(when(None), 0);
    }
}
