//! The user's own Claude plan through the official Claude Code program, unchanged. It signs in and keeps its
//! sign-in by itself; we only ask it yes or no. One process holds one conversation and stays open for the next message.
//!
//! What it may do is decided here in three layers: the tools it is given at all, its own rules (everything that
//! changes something must ask), and our answer to each request. `--restricted` makes it ignore every settings file,
//! so a project can't run hooks, allow itself something or add tool servers.
use super::acp::SlashCommand;
use super::models::{Model, Quota};
use super::parse::{self, cut, Ev, ToolPatch};
use super::proc::{self, Running};
use crate::store::Tokens;
use crate::workspace::{lock, now_ms};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;

/// Idle conversations kept open. Each costs a few hundred MB.
const KEEP: usize = 2;
const IDLE_MS: i64 = 2 * 60_000;

// ---------- the program ----------

/// "2.1.354" -> [2, 1, 354]; None for anything that is not a version.
fn version(name: &str) -> Option<Vec<u64>> {
    name.split('.').map(|p| p.parse().ok()).collect::<Option<Vec<_>>>().filter(|v| v.len() > 1)
}

/// The newest version the Claude app keeps in this folder. Newer apps put it one folder deeper.
fn newest(base: &Path) -> Option<PathBuf> {
    let list = |d: &Path| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let real = |p: &PathBuf| std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() > 0);
    let mut all: Vec<_> = list(base).into_iter().filter_map(|d| Some((version(&d.file_name()?.to_string_lossy())?, d))).collect();
    all.sort();
    all.into_iter().rev().find_map(|(_, d)| {
        let mut l: Vec<PathBuf> = list(&d).into_iter().map(|s| s.join("claude.exe")).filter(real).collect();
        l.sort_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
        Some(d.join("claude.exe")).filter(real).or_else(|| l.pop())
    })
}

pub fn exe() -> Option<PathBuf> {
    newest(&PathBuf::from(std::env::var_os("APPDATA")?).join("Claude").join("claude-code"))
}

pub fn is(exe: &Path) -> bool {
    exe.file_stem().is_some_and(|s| s.eq_ignore_ascii_case("claude"))
}

/// Variables that could send it to an API key or another service, or make it think it runs inside another Claude.
fn foreign(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    n.starts_with("ANTHROPIC_") || (n.starts_with("CLAUDE") && n != "CLAUDE_CONFIG_DIR")
}

pub fn clean(c: &mut std::process::Command) {
    for (k, _) in std::env::vars_os().filter(|(k, _)| foreign(&k.to_string_lossy())) {
        c.env_remove(k);
    }
    // The Claude app looks after updates.
    c.env("DISABLE_AUTOUPDATER", "1");
    #[cfg(test)]
    tests::mock_env(c);
}

// ---------- what it may do ----------

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Level {
    /// No files, commands or tool servers.
    Chat,
    /// May look at the project.
    Read,
    /// Works in the project; every change is a request to us.
    Code,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Setup {
    pub model: String,
    pub effort: Option<String>,
    pub cwd: PathBuf,
    pub level: Level,
    pub web: bool,
    /// Tool servers, as `servers` makes them.
    pub mcp: Value,
    /// Keep the conversation, so that it can go on later.
    pub keep: bool,
}

const CHAT: &str = "You are Claude, a helpful assistant in a chat app. You have no access to files or a shell. Answer directly, in Markdown where it helps.";
const WEB: [&str; 2] = ["WebFetch", "WebSearch"];
const LOOK: [&str; 3] = ["Read", "Glob", "Grep"];
const WORK: [&str; 8] = ["Edit", "Write", "NotebookEdit", "Bash", "PowerShell", "Skill", "Task", "TaskStop"];

fn tools(level: Level, web: bool) -> String {
    let mut l: Vec<&str> = vec![];
    if level != Level::Chat {
        l.extend(LOOK);
    }
    if level == Level::Code {
        l.extend(WORK);
    }
    if web {
        l.extend(WEB);
    }
    l.join(",")
}

/// Its own rules. Ask wins over allow there, so nothing it finds elsewhere can skip our answer.
fn rules(level: Level, web: bool) -> Value {
    let secret = ["Read(.env)", "Read(.env.*)"];
    let (mut allow, mut ask, mut deny) = (vec![], vec![], vec![]);
    if level == Level::Code {
        ask.extend(["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "mcp__*"]);
        ask.extend(secret);
    } else {
        deny.extend(["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "mcp__*"]);
        deny.extend(secret);
        if web {
            allow.extend(WEB);
        }
    }
    if !web {
        deny.extend(WEB);
    }
    json!({
        "disableAllHooks": true,
        "disableSkillShellExecution": true,
        "enableAllProjectMcpServers": false,
        // Its own notes would be written without asking; the vault does that job here.
        "autoMemoryEnabled": false,
        "permissions": {"allow": allow, "ask": ask, "deny": deny, "disableBypassPermissionsMode": "disable"}
    })
}

fn args(s: &Setup, conversation: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--input-format", "stream-json", "--restricted", "--strict-mcp-config", "--permission-mode", "manual"].map(Into::into).into();
    let mut put = |k: &str, v: &str| a.extend([k.to_owned(), v.to_owned()]);
    put("--tools", &tools(s.level, s.web));
    put("--settings", &rules(s.level, s.web).to_string());
    put("--model", &s.model);
    if let Some(e) = &s.effort {
        put("--effort", e);
    }
    if s.level == Level::Code {
        put("--permission-prompt-tool", "stdio");
    } else {
        // Nobody answers: whatever would ask is refused.
        put("--permission-prompts", "none");
    }
    if s.level == Level::Chat {
        put("--system-prompt", CHAT);
    } else {
        // With all settings ignored, this is what still loads the project's CLAUDE.md and .claude/rules.
        put("--add-dir", &s.cwd.to_string_lossy());
    }
    if let Some(c) = conversation {
        put("--resume", c);
    }
    if s.level == Level::Chat {
        a.push("--disable-slash-commands".into());
    }
    if !s.keep {
        a.push("--no-session-persistence".into());
    }
    a
}

const ENV: [(&str, &str); 3] = [
    ("CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD", "1"),
    // "@file" in a message would be read without any tool or question, also in Chat.
    ("CLAUDE_CODE_DISABLE_ATTACHMENTS", "1"),
    ("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", "1"),
];

/// Our list of tool servers (made for ACP) in this program's form.
pub fn servers(acp: &Value) -> Value {
    let pairs = |v: &Value| v.as_array().into_iter().flatten().filter_map(|p| Some((p["name"].as_str()?.to_owned(), p["value"].clone()))).collect::<Map<_, _>>();
    let one = |s: &Value| {
        let v = if s["type"] == "http" { json!({"type":"http","url":s["url"],"headers":pairs(&s["headers"])}) } else { json!({"type":"stdio","command":s["command"],"args":s["args"],"env":pairs(&s["env"])}) };
        Some((s["name"].as_str()?.to_owned(), v))
    };
    Value::Object(acp.as_array().into_iter().flatten().filter_map(one).collect())
}

/// CLAUDE.local.md is only read by the program together with the project's local settings, which we never load.
pub fn local_notes(cwd: &Path) -> String {
    let t = std::fs::read(cwd.join("CLAUDE.local.md")).ok().filter(|b| !crate::workspace::is_binary(b)).map(|b| String::from_utf8_lossy(&b).trim().to_owned()).unwrap_or_default();
    if t.is_empty() { t } else { format!("The user's own instructions for this project (CLAUDE.local.md):\n{}", cut(&t, 40_000)) }
}

// ---------- reading what it says ----------

/// One tool call in the form our rules and tool cards read (that of ACP).
fn describe(id: &str, name: &str, input: &Value) -> Value {
    let s = |k: &str| input[k].as_str().filter(|t| !t.trim().is_empty());
    let kind = match name {
        "Bash" | "PowerShell" => "execute",
        "Edit" | "Write" | "NotebookEdit" => "edit",
        "Read" => "read",
        "Glob" | "Grep" => "search",
        "WebFetch" | "WebSearch" => "fetch",
        "Task" | "Agent" => "think",
        _ => "other",
    };
    let path = s("file_path").or_else(|| s("notebook_path"));
    let what = match kind {
        "execute" => s("command"),
        "search" => s("pattern"),
        "fetch" => s("url").or_else(|| s("query")),
        "think" => s("description"),
        _ => path.map(|p| p.rsplit(['\\', '/']).next().unwrap_or(p)),
    };
    let mut v = json!({"toolCallId":id,"name":name,"kind":kind,"title":what.unwrap_or(name),"rawInput":input});
    if let Some(p) = path {
        v["locations"] = json!([{"path":p}]);
        let diff = match name {
            "Edit" => Some((input["old_string"].clone(), input["new_string"].clone())),
            "Write" => Some((Value::Null, input["content"].clone())),
            _ => None,
        };
        if let Some((old, new)) = diff {
            v["content"] = json!([{"type":"diff","path":p,"oldText":old,"newText":new}]);
        }
    }
    v
}

/// These requests change nothing, so they need no restore point. Only for calls made by `describe`.
pub fn only_looks(call: &Value) -> bool {
    matches!(call["kind"].as_str(), Some("read" | "search" | "fetch"))
}

/// A permission request, with the two answers it takes.
fn request(r: &Value) -> Value {
    let id = r["tool_use_id"].as_str().unwrap_or_default();
    let name = r["tool_name"].as_str().unwrap_or_default();
    json!({"toolCall":describe(id, name, &r["input"]),"options":[{"optionId":"allow","kind":"allow_once","name":"Allow once"},{"optionId":"reject","kind":"reject_once","name":"Reject"}]})
}

fn answer(id: &Value, input: &Value, choice: Option<&str>) -> Value {
    let r = if choice == Some("allow") { json!({"behavior":"allow","updatedInput":input}) } else { json!({"behavior":"deny","message":"The user or their permission rules did not allow this. Do not try to do it another way."}) };
    json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":r}})
}

fn words(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(l) => l.iter().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

fn tokens(u: &Value) -> Option<Tokens> {
    let n = |k: &str| u[k].as_u64().unwrap_or(0);
    let thinking = u["output_tokens_details"]["thinking_tokens"].as_u64().unwrap_or(0).min(n("output_tokens"));
    // Written to its cache for the first time is new; only what is read back is reused.
    let t = Tokens { input: n("input_tokens") + n("cache_creation_input_tokens"), output: n("output_tokens") - thinking, thinking, cached: n("cache_read_input_tokens"), total: 0 };
    let total = t.input + t.output + t.thinking + t.cached;
    (total > 0).then_some(Tokens { total, ..t })
}

/// One turn's state.
#[derive(Default)]
struct Reader {
    seg: String,
    said: bool,
    used: u64,
    /// The program's word for what went wrong.
    code: String,
    limit: Value,
}

#[derive(Debug, Default, PartialEq)]
pub struct Done {
    pub tokens: Option<Tokens>,
    pub declined: bool,
}

#[derive(Debug, PartialEq)]
pub enum Problem {
    /// This plan does not include the model.
    Model,
    Other(String),
}

impl Reader {
    fn read(&mut self, v: &Value) -> Vec<Ev> {
        // Helpers it starts: their steps are shown, their words are not.
        let helper = v["parent_tool_use_id"].is_string();
        let mut out = vec![];
        match v["type"].as_str().unwrap_or_default() {
            "stream_event" if !helper => {
                let e = &v["event"];
                match e["type"].as_str().unwrap_or_default() {
                    "message_start" => self.seg = e["message"]["id"].as_str().unwrap_or_default().into(),
                    "content_block_start" if e["content_block"]["type"] == "tool_use" => {
                        let b = &e["content_block"];
                        if let Some(id) = b["id"].as_str() {
                            out.extend(parse::acp_tool(&describe(id, b["name"].as_str().unwrap_or("tool"), &Value::Null)).map(Ev::Tool));
                        }
                    }
                    "content_block_delta" => {
                        let d = &e["delta"];
                        if let Some(t) = d["text"].as_str().filter(|t| !t.is_empty()) {
                            self.said = true;
                            out.push(Ev::Text { seg: self.seg.clone(), text: t.into() });
                        } else if let Some(t) = d["thinking"].as_str().filter(|t| !t.is_empty()) {
                            out.push(Ev::Think(t.into()));
                        }
                    }
                    _ => {}
                }
            }
            "assistant" => {
                let m = &v["message"];
                if let Some(e) = v["error"].as_str() {
                    self.code = e.into();
                }
                if !helper {
                    self.used = tokens(&m["usage"]).map_or(self.used, |t| t.total);
                }
                for b in m["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
                    let Some(id) = b["id"].as_str() else { continue };
                    if let Some(mut t) = parse::acp_tool(&describe(id, b["name"].as_str().unwrap_or("tool"), &b["input"])) {
                        t.status = Some("running".into());
                        out.push(Ev::Tool(t));
                    }
                }
            }
            "user" => {
                for b in v["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result") {
                    let Some(id) = b["tool_use_id"].as_str() else { continue };
                    let text = words(&b["content"]);
                    let text = text.trim().trim_start_matches("<tool_use_error>").trim_end_matches("</tool_use_error>");
                    out.push(Ev::Tool(ToolPatch { id: id.into(), status: Some(if b["is_error"] == true { "failed" } else { "done" }.into()), output: Some(cut(text, 20_000)).filter(|t| !t.is_empty()), ..Default::default() }));
                }
            }
            "rate_limit_event" => self.limit = v["rate_limit_info"].clone(),
            _ => {}
        }
        out
    }

    /// The last line of a turn.
    fn end(&mut self, r: &Value) -> (Vec<Ev>, Result<Done, Problem>) {
        let mut out = vec![];
        let text = r["result"].as_str().unwrap_or_default();
        if r["is_error"] == true || r["subtype"].as_str().is_some_and(|s| s.starts_with("error")) {
            let first = || r["errors"].as_array().and_then(|l| l.iter().find_map(|e| e.as_str().or_else(|| e["message"].as_str()))).unwrap_or_default();
            return (out, Err(self.problem(if text.is_empty() { first() } else { text })));
        }
        // Its own commands answer without streaming.
        if !self.said && !text.trim().is_empty() {
            out.push(Ev::Text { seg: "result".into(), text: text.into() });
        }
        let size = r["modelUsage"].as_object().into_iter().flatten().filter_map(|(_, m)| m["contextWindow"].as_u64()).max().unwrap_or(0);
        if self.used > 0 {
            out.push(Ev::Usage { used: self.used, size });
        }
        (out, Ok(Done { tokens: tokens(&r["usage"]), declined: r["stop_reason"] == "refusal" }))
    }

    fn problem(&self, raw: &str) -> Problem {
        let low = raw.to_ascii_lowercase();
        let has = |l: &[&str]| l.iter().any(|w| low.contains(w));
        Problem::Other(if self.code == "authentication_failed" || has(&["please run /login", "oauth token has expired", "invalid authentication"]) {
            "Claude Code is signed out. Open Connections to sign in.".into()
        } else if self.limit["status"] == "rejected" || has(&["usage limit", "hit your limit", "5-hour limit", "weekly limit"]) {
            let name = match self.limit["rateLimitType"].as_str() {
                Some("five_hour") => "5-hour limit",
                Some(w) if w.starts_with("seven_day") => "weekly limit",
                _ => "limit",
            };
            let when = self.limit["resetsAt"].as_i64().and_then(|t| chrono::DateTime::from_timestamp(t, 0)).map(|t| format!(" It resets on {}.", t.with_timezone(&chrono::Local).format("%A at %H:%M"))).unwrap_or_default();
            format!("Claude Code reached its {name}.{when} Choose another AI to carry on now.")
        } else if self.code == "rate_limit" || has(&["overloaded"]) {
            "Claude Code is getting too many requests right now. Wait a moment and try again, or choose another AI.".into()
        } else if self.code == "model_not_found" || (has(&["model"]) && has(&["may not have access", "not available", "does not have access", "not included in your plan"])) {
            return Problem::Model;
        } else {
            super::acp::explain("claude", raw.trim_start_matches("API Error:").trim())
        })
    }
}

// ---------- a running conversation ----------

/// Gives the program its answer; None is a no.
pub type Tell = Box<dyn Fn(Option<&str>) + Send>;

/// What a turn hands out while it runs.
pub enum Out {
    Ev(Ev),
    Ask { params: Value, tell: Tell },
}

pub struct Proc {
    setup: Setup,
    run: Running,
    write: mpsc::UnboundedSender<String>,
    lines: mpsc::UnboundedReceiver<Value>,
    /// The conversation on Claude's side, known once it has answered.
    pub conversation: Option<String>,
    /// What it said when it started: models and commands.
    hello: Value,
    used_at: i64,
}

impl Proc {
    pub async fn start(setup: Setup, conversation: Option<&str>) -> Result<Proc, String> {
        let exe = proc::need("claude")?;
        let list = args(&setup, conversation);
        let (run, mut stdin, out) = proc::start(&exe, &list.iter().map(String::as_str).collect::<Vec<_>>(), &setup.cwd, &ENV)?;
        let (write, mut outbox) = mpsc::unbounded_channel::<String>();
        tauri::async_runtime::spawn(async move {
            while let Some(l) = outbox.recv().await {
                if stdin.write_all(l.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let (tx, lines) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(proc::lines(out, move |l| {
            if let Ok(v) = serde_json::from_str::<Value>(l) {
                let _ = tx.send(v);
            }
        }));
        let mut p = Proc { run, write, lines, conversation: conversation.map(Into::into), hello: Value::Null, used_at: now_ms(), setup };
        let mut hello = p.control(json!({"subtype":"initialize"})).await?;
        // It also names the account, which is none of our business.
        p.hello = json!({"models":hello["models"].take(),"commands":hello["commands"].take()});
        if p.setup.mcp.as_object().is_some_and(|m| !m.is_empty()) {
            // Not on the command line: these may hold keys. A server that fails is simply not there.
            let servers = p.setup.mcp.clone();
            p.control(json!({"subtype":"mcp_set_servers","servers":servers})).await?;
        }
        Ok(p)
    }

    fn send(&self, v: Value) {
        let _ = self.write.send(format!("{v}\n"));
    }

    fn gone(&self) -> String {
        let why = self.run.last_error();
        if why.is_empty() { super::crashed("claude") } else { super::acp::explain("claude", &why) }
    }

    /// Asks the program itself something; costs no tokens.
    async fn control(&mut self, request: Value) -> Result<Value, String> {
        let id = crate::store::new_id();
        self.send(json!({"type":"control_request","request_id":id,"request":request}));
        let until = tokio::time::Instant::now() + Duration::from_secs(90);
        loop {
            let Ok(next) = tokio::time::timeout_at(until, self.lines.recv()).await else { return Err("Claude Code is not responding. Try again in a moment.".into()) };
            let Some(mut v) = next else { return Err(self.gone()) };
            if v["type"] == "control_request" {
                self.refuse(&v);
            } else if v["type"] == "control_response" && v["response"]["request_id"] == id.as_str() {
                let r = &mut v["response"];
                return if r["subtype"] == "success" { Ok(r["response"].take()) } else { Err(super::acp::explain("claude", r["error"].as_str().unwrap_or_default())) };
            } else if v["type"] == "result" && v["is_error"] == true {
                // It could not even start, for example because the conversation is gone.
                return Err(match Reader::default().end(&v).1 {
                    Err(Problem::Other(e)) => e,
                    _ => super::acp::explain("claude", ""),
                });
            }
        }
    }

    /// Anything we don't know how to put to the user is refused.
    fn refuse(&self, v: &Value) {
        let id = &v["request_id"];
        self.send(if v["request"]["subtype"] == "can_use_tool" { answer(id, &Value::Null, None) } else { json!({"type":"control_response","response":{"subtype":"error","request_id":id,"error":"Not available in Conjunct"}}) });
    }

    /// One message and its whole reply. Dropping the future and the process stops it at once.
    pub async fn turn(&mut self, text: &str, images: &[Value], out: &mpsc::UnboundedSender<Out>) -> Result<Done, Problem> {
        let mut blocks = vec![json!({"type":"text","text":text})];
        blocks.extend(images.iter().map(|i| json!({"type":"image","source":{"type":"base64","media_type":i["mimeType"],"data":i["data"]}})));
        self.send(json!({"type":"user","message":{"role":"user","content":blocks},"parent_tool_use_id":null,"session_id":""}));
        let mut r = Reader::default();
        loop {
            let Some(v) = self.lines.recv().await else { return Err(Problem::Other(self.gone())) };
            if let Some(id) = v["session_id"].as_str().filter(|i| !i.is_empty()) {
                self.conversation = Some(id.into());
            }
            match v["type"].as_str().unwrap_or_default() {
                "control_request" if v["request"]["subtype"] == "can_use_tool" && self.setup.level == Level::Code => {
                    let (write, id, input) = (self.write.clone(), v["request_id"].clone(), v["request"]["input"].clone());
                    let tell = Box::new(move |choice: Option<&str>| {
                        let _ = write.send(format!("{}\n", answer(&id, &input, choice)));
                    });
                    if out.send(Out::Ask { params: request(&v["request"]), tell }).is_err() {
                        self.refuse(&v);
                    }
                }
                "control_request" => self.refuse(&v),
                "result" => {
                    self.used_at = now_ms();
                    let (events, end) = r.end(&v);
                    for e in events {
                        let _ = out.send(Out::Ev(e));
                    }
                    return end;
                }
                _ => {
                    for e in r.read(&v) {
                        let _ = out.send(Out::Ev(e));
                    }
                }
            }
        }
    }

    pub fn commands(&self) -> Vec<SlashCommand> {
        commands(&self.hello)
    }

    fn alive(&mut self) -> bool {
        matches!(self.run.child.try_wait(), Ok(None)) && !self.lines.is_closed()
    }
}

/// Its commands that make sense here. Others change the user's own Claude settings, need its terminal or run on their own.
fn commands(hello: &Value) -> Vec<SlashCommand> {
    const OURS: [&str; 8] = ["compact", "context", "init", "code-review", "security-review", "simplify", "verify", "debug"];
    let s = |v: &Value| v.as_str().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let one = |c: &Value| {
        let name = s(&c["name"]).filter(|n| OURS.contains(&n.as_str()))?;
        Some(SlashCommand { name, description: s(&c["menuDescription"]).or_else(|| s(&c["description"])).unwrap_or_default(), hint: s(&c["argumentHint"]), provider: "claude".into() })
    };
    hello["commands"].as_array().into_iter().flatten().filter_map(one).collect()
}

// ---------- open conversations ----------

static POOL: Mutex<Option<HashMap<String, Proc>>> = Mutex::new(None);

fn pool<R>(f: impl FnOnce(&mut HashMap<String, Proc>) -> R) -> R {
    f(lock(&POOL).get_or_insert_with(Default::default))
}

/// The process for this chat: the open one if it fits, else a new one that goes on with the conversation.
pub async fn take(session: &str, setup: Setup, conversation: Option<&str>) -> Result<Proc, String> {
    if let Some(mut p) = pool(|p| p.remove(session)) {
        if conversation.is_some() && p.conversation.as_deref() == conversation && p.setup == setup && p.alive() {
            return Ok(p);
        }
    }
    Proc::start(setup, conversation).await
}

/// Keeps the process for the next message, closing the ones used longest ago.
pub fn give_back(session: &str, proc: Proc) {
    pool(|p| {
        p.insert(session.into(), proc);
        while p.len() > KEEP {
            let Some(old) = p.iter().min_by_key(|(_, c)| c.used_at).map(|(k, _)| k.clone()) else { break };
            p.remove(&old);
        }
    });
}

pub fn forget(session: &str) {
    pool(|p| p.remove(session));
}

pub fn stop_all() {
    pool(HashMap::clear);
}

pub fn sweep() {
    let now = now_ms();
    pool(|p| p.retain(|_, c| now - c.used_at < IDLE_MS && c.alive()));
}

// ---------- questions without a chat ----------

fn plain(model: &str, effort: Option<&str>) -> Setup {
    Setup { model: model.into(), effort: effort.map(Into::into), cwd: proc::scratch(), level: Level::Chat, web: false, mcp: json!({}), keep: false }
}

/// One question, no tools, nothing kept.
pub async fn once(m: &Model, effort: Option<&str>, prompt: &str) -> Result<String, String> {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut p = Proc::start(plain(&m.id, effort), None).await?;
    let end = tokio::time::timeout(Duration::from_secs(120), p.turn(prompt, &[], &tx)).await.map_err(|_| "Claude Code took too long to answer. Try again.")?;
    end.map_err(|e| explain(e, m))?;
    let mut out = String::new();
    while let Ok(o) = rx.try_recv() {
        if let Out::Ev(Ev::Text { text, .. }) = o {
            out += &text;
        }
    }
    Ok(out)
}

pub fn explain(p: Problem, m: &Model) -> String {
    match p {
        Problem::Other(e) => e,
        Problem::Model => {
            super::models::refused(&m.key);
            format!("Your Claude plan does not include {}. Pick another model.", m.name)
        }
    }
}

pub async fn commands_in(folder: &Path) -> Result<Vec<SlashCommand>, String> {
    let setup = Setup { cwd: folder.into(), level: Level::Read, ..plain("sonnet", None) };
    Ok(Proc::start(setup, None).await?.commands())
}

/// (signed in, plan or what is wrong), from `claude auth status`. Everything else it prints is dropped.
pub fn signed_in(status: &str) -> Option<(bool, String)> {
    let v: Value = serde_json::from_str(status.trim()).ok()?;
    if !v["loggedIn"].as_bool()? {
        return Some((false, "Signed out. Sign in with your Claude plan to use its models.".into()));
    }
    let plan = v["subscriptionType"].as_str().map(str::trim).filter(|p| !p.is_empty() && p.is_ascii());
    Some(match plan {
        Some(p) => (true, format!("Claude {}{}", p[..1].to_uppercase(), &p[1..])),
        None if v["authMethod"] == "claude.ai" => (true, "Signed in".into()),
        None => (false, "Claude Code is signed in for paid API use. Sign in with your Claude plan instead.".into()),
    })
}

/// The models it offers this account, named as it names them.
pub fn models(hello: &Value) -> Vec<Model> {
    let mut out: Vec<Model> = vec![];
    for m in hello["models"].as_array().into_iter().flatten() {
        // "default" is one of the others under another name.
        let Some(id) = m["value"].as_str().filter(|v| !v.is_empty() && *v != "default") else { continue };
        // The description starts with the full name: "Opus 5.6 · For complex work".
        let full = m["description"].as_str().unwrap_or_default().split(" · ").next().unwrap_or_default().trim();
        let short = m["displayName"].as_str().unwrap_or(id).trim();
        let name = if !short.is_empty() && full.starts_with(short) && full.chars().count() <= 40 { full } else { short };
        let efforts: Vec<String> = m["supportedEffortLevels"].as_array().into_iter().flatten().filter_map(|e| e.as_str().map(Into::into)).collect();
        if out.iter().all(|x| x.id != id) {
            out.push(Model {
                key: format!("claude:{id}"),
                provider: "claude".into(),
                id: id.into(),
                name: if name.starts_with("Claude") { name.into() } else { format!("Claude {name}") },
                brand: "claude".into(),
                company: "Anthropic".into(),
                default_effort: super::models::default_effort(&efforts),
                efforts,
                vision: true,
                ..Default::default()
            });
        }
    }
    out
}

/// The program's answer to its own "usage" question.
pub fn quota(v: &Value) -> Vec<Quota> {
    let row = |(k, x): (&String, &Value)| {
        let used = x["utilization"].as_f64()?;
        let (window, label) = match k.as_str() {
            "five_hour" => ("5h", "5-hour limit".to_owned()),
            "seven_day" => ("week", "Weekly limit".to_owned()),
            _ => {
                let of = k.strip_prefix("seven_day_")?.replace('_', " ");
                ("week", format!("Weekly limit, {}{}", of.get(..1)?.to_uppercase(), of.get(1..)?))
            }
        };
        let at = &x["resets_at"];
        let resets_at = at.as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp_millis()).or_else(|| at.as_i64().map(|s| s * 1000));
        Some(Quota { provider: "claude".into(), group: "Claude plan".into(), window: window.into(), label, used_percent: used.clamp(0.0, 100.0), resets_at })
    };
    let mut l: Vec<Quota> = v["rate_limits"].as_object().into_iter().flatten().filter_map(row).collect();
    l.sort_by(|a, b| (&a.window, a.label.len()).cmp(&(&b.window, b.label.len())));
    l
}

/// Models and limits in one start of the program; no message is sent.
pub async fn account() -> Result<(Vec<Model>, Vec<Quota>), String> {
    let mut p = Proc::start(plain("sonnet", None), None).await?;
    let limits = p.control(json!({"subtype":"get_usage"})).await.map(|v| quota(&v)).unwrap_or_default();
    Ok((models(&p.hello), limits))
}

#[cfg(test)]
#[path = "claude/tests.rs"]
mod tests;
