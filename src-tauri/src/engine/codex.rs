//! The user's own ChatGPT plan through OpenAI's official Codex program, unchanged. We talk to its app server
//! (one JSON message per line). It signs in and keeps its sign-in by itself, in a folder of its own under our data:
//! so settings, hooks, plugins and tool servers of another Codex on this PC never reach a chat here.
//!
//! In a project it runs with its "untrusted" policy: every command and every file change is a request to us.
//! Everywhere else it may not ask, and its sandbox is read-only; without a working sandbox it refuses by itself.
use super::claude::{Done, Level, Out};
use super::models::{Model, Quota};
use super::parse::{self, cut, Ev, ToolPatch};
use super::proc::{self, Running};
use crate::store::{Diff, Tokens};
use crate::workspace::{lock, now_ms};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;

/// Idle conversations kept open.
const KEEP: usize = 2;
const IDLE_MS: i64 = 2 * 60_000;
const NAME: &str = "Codex";
const CHAT: &str = "You are a helpful assistant in a chat app. You have no access to files or a shell. Answer directly, in Markdown where it helps.";

// ---------- the program ----------

pub fn exe() -> Option<PathBuf> {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let npm = "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe";
    [
        env("LOCALAPPDATA").map(|d| d.join("Programs/OpenAI/Codex/bin/codex.exe")),
        env("APPDATA").map(|d| d.join("npm").join(npm)),
        env("APPDATA").map(|d| d.join("npm/node_modules/@openai/codex").join(npm)),
        env("USERPROFILE").map(|d| d.join(".bun/install/global").join(npm)),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.is_file())
}

pub fn is(exe: &Path) -> bool {
    exe.file_stem().is_some_and(|s| s.eq_ignore_ascii_case("codex"))
}

/// Its sign-in, settings and conversations for this app.
fn home() -> PathBuf {
    let d = crate::paths::data_dir().join("engine").join("codex");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Variables that could send it to a paid key or another service.
fn foreign(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    n.starts_with("OPENAI_") || n.starts_with("CODEX_")
}

pub fn clean(c: &mut std::process::Command) {
    for (k, _) in std::env::vars_os().filter(|(k, _)| foreign(&k.to_string_lossy())) {
        c.env_remove(k);
    }
    c.env("CODEX_HOME", home());
}

// ---------- what it may do ----------

#[derive(Debug, Clone, PartialEq)]
pub struct Setup {
    pub model: String,
    pub cwd: PathBuf,
    pub level: Level,
    pub web: bool,
    /// Keep the conversation, so that it can go on later.
    pub keep: bool,
}

/// A TOML string that needs no escapes. A path with a single quote has none and is left out.
fn literal(p: &Path) -> Option<String> {
    let s = p.to_string_lossy();
    (!s.contains('\'') && !s.chars().any(char::is_control)).then(|| format!("'{s}'"))
}

fn args(s: &Setup) -> Vec<String> {
    let mut a = vec![];
    let mut set = |v: String| a.extend(["-c".to_owned(), v]);
    // Only the plan: never an API key that costs extra.
    set("forced_login_method=\"chatgpt\"".into());
    set(format!("web_search=\"{}\"", if s.web { "live" } else { "disabled" }));
    // The sandbox that needs no administrator.
    set("windows.sandbox=\"unelevated\"".into());
    for off in ["hooks", "apps", "plugins", "memories", "multi_agent"] {
        set(format!("features.{off}=false"));
    }
    if s.level == Level::Chat {
        for off in ["shell_tool", "unified_exec", "view_image"] {
            set(format!("features.{off}=false"));
        }
    }
    // Conjunct hands over the project's AGENTS.md itself.
    set("project_doc_max_bytes=0".into());
    // A project's own .codex folder could add hooks and tool servers: it is only read in trusted projects.
    let list: Vec<String> = s.cwd.ancestors().filter(|d| *d == s.cwd || d.join(".git").exists()).filter_map(literal).map(|p| format!("{p}={{trust_level=\"untrusted\"}}")).collect();
    if !list.is_empty() {
        set(format!("projects={{{}}}", list.join(",")));
    }
    a.push("app-server".into());
    a
}

/// How a conversation is opened, new or again.
fn opening(s: &Setup, conversation: Option<&str>) -> (&'static str, Value) {
    let code = s.level == Level::Code;
    let mut p = json!({"model":s.model,"cwd":s.cwd,"approvalPolicy":if code { "untrusted" } else { "never" },"approvalsReviewer":"user","sandbox":if code { "workspace-write" } else { "read-only" }});
    if s.level == Level::Chat {
        p["baseInstructions"] = CHAT.into();
    }
    match conversation {
        Some(id) => {
            p["threadId"] = id.into();
            p["excludeTurns"] = true.into();
            ("thread/resume", p)
        }
        None => {
            p["ephemeral"] = (!s.keep).into();
            ("thread/start", p)
        }
    }
}

// ---------- reading what it says ----------

/// It runs commands through PowerShell; the user and their rules should see the command itself.
fn command(raw: &str) -> String {
    let raw = raw.trim();
    let low = raw.to_ascii_lowercase();
    let shell = low.split(" -command ").next().unwrap_or_default();
    let head = shell.strip_suffix(" -noprofile").unwrap_or(shell).trim_matches(['"', '\'']);
    let file = head.rsplit(['\\', '/']).next().unwrap_or_default();
    if !matches!(file, "powershell.exe" | "powershell" | "pwsh.exe" | "pwsh") || shell.len() == low.len() {
        return raw.into();
    }
    let rest = raw[shell.len() + " -command ".len()..].trim();
    for q in ['\'', '"'] {
        if let Some(inner) = rest.strip_prefix(q).and_then(|r| r.strip_suffix(q)) {
            return if inner.contains(q) || inner.contains('\\') && q == '"' && inner.contains("\\\"") { raw.into() } else { inner.trim().into() };
        }
    }
    rest.into()
}

/// The part of a file a unified diff shows, before and after.
fn sides(diff: &str) -> (String, String) {
    let (mut old, mut new) = (String::new(), String::new());
    for l in diff.lines().filter(|l| !l.starts_with("--- ") && !l.starts_with("+++ ") && !l.starts_with('\\')) {
        let (mark, text) = l.split_at(l.chars().next().map_or(0, char::len_utf8));
        let put = |to: &mut String| { to.push_str(text); to.push('\n'); };
        match mark {
            "-" => put(&mut old),
            "+" => put(&mut new),
            " " => { put(&mut old); put(&mut new); }
            "@" if !old.is_empty() || !new.is_empty() => { old.push_str("…\n"); new.push_str("…\n"); }
            _ => {}
        }
    }
    (old, new)
}

/// One step in the form our rules and tool cards read (that of ACP).
fn describe(item: &Value) -> Option<Value> {
    let s = |k: &str| item[k].as_str().unwrap_or_default();
    let id = item["id"].as_str()?;
    Some(match s("type") {
        "commandExecution" => { let c = command(s("command")); json!({"toolCallId":id,"name":"shell","kind":"execute","title":c,"rawInput":{"command":c,"cwd":item["cwd"]}}) }
        "fileChange" => {
            let l: Vec<&Value> = item["changes"].as_array()?.iter().collect();
            let name = |p: &str| p.rsplit(['\\', '/']).next().unwrap_or(p).to_owned();
            let mut paths: Vec<&str> = l.iter().filter_map(|c| c["path"].as_str()).collect();
            // A move also touches the place it goes to.
            paths.extend(l.iter().filter_map(|c| c["kind"]["move_path"].as_str()));
            let title = match paths.as_slice() { [] => "Edit files".into(), [one] => name(one), more => format!("{} and {} more", name(more[0]), more.len() - 1) };
            let all_gone = !l.is_empty() && l.iter().all(|c| c["kind"]["type"] == "delete");
            json!({"toolCallId":id,"name":"apply_patch","kind":if all_gone { "delete" } else { "edit" },"title":title,"locations":paths.iter().map(|p| json!({"path":p})).collect::<Vec<_>>()})
        }
        "mcpToolCall" => json!({"toolCallId":id,"name":format!("mcp__{}__{}", s("server"), s("tool")),"kind":"other","title":s("tool"),"rawInput":item["arguments"]}),
        "webSearch" => { let q = [&item["query"], &item["action"]["query"], &item["action"]["url"]].into_iter().find_map(|v| v.as_str().filter(|t| !t.is_empty())).unwrap_or("Web search"); json!({"toolCallId":id,"name":"web_search","kind":"fetch","title":q}) }
        "imageView" => json!({"toolCallId":id,"name":"view_image","kind":"read","title":s("path").rsplit(['\\', '/']).next(),"locations":[{"path":item["path"]}]}),
        _ => return None,
    })
}

fn step(item: &Value, ended: bool) -> Option<ToolPatch> {
    let mut v = describe(item)?;
    // Where it ran only matters to the rules.
    if let Some(m) = v["rawInput"].as_object_mut().filter(|_| item["type"] == "commandExecution") { m.remove("cwd"); }
    let mut t = parse::acp_tool(&v)?;
    t.status = Some(match item["status"].as_str() { Some("failed" | "declined") => "failed", _ if ended => "done", _ => "running" }.into());
    if item["type"] == "fileChange" {
        let l = item["changes"].as_array().map(Vec::as_slice).unwrap_or_default();
        if let [one] = l {
            let (diff, path) = (one["diff"].as_str().unwrap_or_default(), one["path"].as_str().unwrap_or_default());
            let (old, new) = match one["kind"]["type"].as_str() { Some("add") => (None, diff.to_owned()), Some("delete") => (Some(diff.to_owned()), String::new()), _ => { let (o, n) = sides(diff); (Some(o), n) } };
            if diff.len() <= 400_000 { t.diff = Some(Diff { path: path.into(), old_text: old, new_text: new }); }
        } else {
            t.output = Some(cut(&l.iter().map(|c| format!("{}\n{}", c["path"].as_str().unwrap_or_default(), c["diff"].as_str().unwrap_or_default())).collect::<Vec<_>>().join("\n\n"), 20_000));
        }
    } else if ended {
        let out = item["aggregatedOutput"].as_str().or_else(|| item["error"]["message"].as_str()).unwrap_or_default().trim();
        t.output = Some(cut(out, 20_000)).filter(|o| !o.is_empty());
    }
    Some(t)
}

/// Counts of one conversation: (everything, what is reused, what was thinking).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Count { input: u64, cached: u64, output: u64, thinking: u64 }

impl Count {
    fn of(v: &Value) -> Count {
        let n = |k: &str| v[k].as_u64().unwrap_or(0);
        Count { input: n("inputTokens"), cached: n("cachedInputTokens"), output: n("outputTokens"), thinking: n("reasoningOutputTokens") }
    }
    fn less(self, o: Count) -> Count {
        Count { input: self.input.saturating_sub(o.input), cached: self.cached.saturating_sub(o.cached), output: self.output.saturating_sub(o.output), thinking: self.thinking.saturating_sub(o.thinking) }
    }
    fn tokens(self) -> Option<Tokens> {
        let (cached, thinking) = (self.cached.min(self.input), self.thinking.min(self.output));
        let total = self.input + self.output;
        (total > 0).then_some(Tokens { input: self.input - cached, output: self.output - thinking, thinking, cached, total })
    }
}

/// One turn's state.
#[derive(Default)]
struct Reader {
    thread: String,
    turn: String,
    /// What the conversation had used before this turn, and now.
    before: Option<Count>,
    now: Count,
    /// File changes by id: a request to allow one only names it.
    changes: HashMap<String, Value>,
    failed: Value,
}

impl Reader {
    fn read(&mut self, method: &str, p: &Value) -> Vec<Ev> {
        // Other conversations in the same program are not ours to show.
        if p["threadId"].as_str().is_some_and(|t| t != self.thread) {
            return vec![];
        }
        let text = || p["delta"].as_str().filter(|t| !t.is_empty()).map(str::to_owned);
        match method {
            "item/agentMessage/delta" => text().map(|text| Ev::Text { seg: p["itemId"].as_str().unwrap_or_default().into(), text }).into_iter().collect(),
            "item/reasoning/summaryTextDelta" => text().map(Ev::Think).into_iter().collect(),
            "item/reasoning/summaryPartAdded" if p["summaryIndex"].as_u64() > Some(0) => vec![Ev::Think("\n\n".into())],
            "item/started" | "item/completed" => {
                let item = &p["item"];
                if let (Some(id), true) = (item["id"].as_str(), item["type"] == "fileChange") {
                    self.changes.insert(id.into(), item.clone());
                }
                step(item, method == "item/completed").map(Ev::Tool).into_iter().collect()
            }
            "turn/plan/updated" => parse::todos(p.get("plan"), "step").map(Ev::Tool).into_iter().collect(),
            "thread/tokenUsage/updated" => {
                let u = &p["tokenUsage"];
                // Opening an old conversation reports its last turn once more.
                if !self.turn.is_empty() && p["turnId"].as_str() != Some(&self.turn) { return vec![]; }
                let last = Count::of(&u["last"]);
                self.now = Count::of(&u["total"]);
                self.before.get_or_insert(self.now.less(last));
                let used = u["last"]["totalTokens"].as_u64().unwrap_or(last.input + last.output);
                if used > 0 { vec![Ev::Usage { used, size: u["modelContextWindow"].as_u64().unwrap_or(0) }] } else { vec![] }
            }
            // Retried by itself; the last one also comes with the end of the turn.
            "error" if p["willRetry"] != true => { self.failed = p["error"].clone(); vec![] }
            _ => vec![],
        }
    }

    fn tokens(&self) -> Option<Tokens> {
        self.now.less(self.before.unwrap_or_default()).tokens()
    }

    /// A request in the form of ACP, or None when it is nothing we can put to the user.
    fn request(&self, method: &str, p: &Value, cwd: &Path) -> Option<Value> {
        let id = p["itemId"].as_str()?;
        let mut call = match method {
            "item/commandExecution/requestApproval" => {
                // Typing into a running program or opening a single site has no form our rules understand.
                if p["kind"].as_str().is_some_and(|k| k != "command") || p["networkApprovalContext"].is_object() { return None; }
                let c = p["command"].as_str().filter(|c| !c.trim().is_empty())?;
                describe(&json!({"type":"commandExecution","id":id,"command":c,"cwd":p["cwd"]}))?
            }
            // A whole folder at once is never given.
            "item/fileChange/requestApproval" if !p["grantRoot"].is_string() => {
                let v = describe(self.changes.get(id)?)?;
                if v["locations"].as_array().is_none_or(Vec::is_empty) { return None; }
                v
            }
            _ => return None,
        };
        if let Some(m) = call["rawInput"].as_object_mut() {
            let same = m.get("cwd").and_then(Value::as_str).is_none_or(|c| crate::workspace::plain(Path::new(c)) == crate::workspace::plain(cwd));
            if same { m.remove("cwd"); }
        }
        Some(json!({"toolCall":call,"options":[{"optionId":"allow","kind":"allow_once","name":"Allow once"},{"optionId":"reject","kind":"reject_once","name":"Reject"}]}))
    }
}

fn decision(choice: Option<&str>) -> &'static str {
    match choice { Some("allow") => "accept", Some(_) => "decline", None => "cancel" }
}

/// The answer to anything we don't put to the user: always the one that allows nothing.
fn refusal(v: &Value) -> Value {
    let id = &v["id"];
    match v["method"].as_str().unwrap_or_default() {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({"id":id,"result":{"decision":"decline"}}),
        "item/permissions/requestApproval" => json!({"id":id,"result":{"permissions":{},"scope":"turn"}}),
        "mcpServer/elicitation/request" => json!({"id":id,"result":{"action":"decline","content":null,"_meta":null}}),
        "item/tool/requestUserInput" => json!({"id":id,"result":{"answers":{}}}),
        _ => json!({"id":id,"error":{"code":-32601,"message":"Not available in Conjunct"}}),
    }
}

#[derive(Debug, PartialEq)]
pub enum Problem {
    /// This plan does not include the model.
    Model,
    Other(String),
}

fn problem(e: &Value) -> Problem {
    let raw = e["message"].as_str().unwrap_or_default();
    let low = raw.to_ascii_lowercase();
    let has = |l: &[&str]| l.iter().any(|w| low.contains(w));
    Problem::Other(match e["codexErrorInfo"].as_str().unwrap_or_default() {
        "unauthorized" => format!("{NAME} is signed out. Open Connections to sign in."),
        "usageLimitExceeded" => format!("{NAME} reached the limit of your ChatGPT plan. Usage shows when it resets. Choose another AI to carry on now."),
        "rateLimitExceeded" | "serverOverloaded" => format!("{NAME} is getting too many requests right now. Wait a moment and try again, or choose another AI."),
        "contextWindowExceeded" => format!("This chat is too long for {NAME}. Shorten it with /compact or start a new one."),
        "modelNotFound" => return Problem::Model,
        _ if has(&["model"]) && has(&["not supported when using codex with a chatgpt account", "does not exist or you do not have access"]) => return Problem::Model,
        _ if has(&["401 unauthorized", "token has expired", "please log out and sign in"]) => format!("{NAME} is signed out. Open Connections to sign in."),
        _ => super::acp::explain("codex", raw),
    })
}

pub fn explain(p: Problem, m: &Model) -> String {
    match p {
        Problem::Other(e) => e,
        Problem::Model => {
            super::models::refused(&m.key);
            format!("Your ChatGPT plan does not include {}. Pick another model.", m.name)
        }
    }
}

// ---------- a running conversation ----------

pub struct Proc {
    setup: Setup,
    run: Running,
    write: mpsc::UnboundedSender<String>,
    lines: mpsc::UnboundedReceiver<Value>,
    pub conversation: Option<String>,
    used_at: i64,
    next: u64,
}

impl Proc {
    /// Starts the program without a conversation: enough for questions about the account.
    async fn open(setup: Setup) -> Result<Proc, String> {
        let list = args(&setup);
        Self::on(proc::start(&proc::need("codex")?, &list.iter().map(String::as_str).collect::<Vec<_>>(), &setup.cwd, &[])?, setup).await
    }

    async fn on((run, mut stdin, out): (Running, tokio::process::ChildStdin, tokio::process::ChildStdout), setup: Setup) -> Result<Proc, String> {
        let (write, mut outbox) = mpsc::unbounded_channel::<String>();
        tauri::async_runtime::spawn(async move {
            while let Some(l) = outbox.recv().await {
                if stdin.write_all(l.as_bytes()).await.is_err() || stdin.flush().await.is_err() { break; }
            }
        });
        let (tx, lines) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(proc::lines(out, move |l| {
            if let Ok(v) = serde_json::from_str::<Value>(l) { let _ = tx.send(v); }
        }));
        let mut p = Proc { setup, run, write, lines, conversation: None, used_at: now_ms(), next: 0 };
        p.call("initialize", json!({"clientInfo":{"name":"conjunct","title":"Conjunct","version":env!("CARGO_PKG_VERSION")},"capabilities":null})).await?;
        p.send(json!({"method":"initialized"}));
        Ok(p)
    }

    pub async fn start(setup: Setup, conversation: Option<&str>) -> Result<Proc, String> {
        Self::open(setup).await?.enter(conversation).await
    }

    async fn enter(mut self, conversation: Option<&str>) -> Result<Proc, String> {
        let (method, params) = opening(&self.setup, conversation);
        let r = self.call(method, params).await?;
        // Whatever its own settings say: it must not be able to act without asking.
        let want = if self.setup.level == Level::Code { "untrusted" } else { "never" };
        let open = matches!(r["sandbox"]["type"].as_str(), Some("dangerFullAccess" | "externalSandbox")) || (want == "never" && r["sandbox"]["type"] != "readOnly");
        if r["approvalPolicy"] != want || open {
            return Err(format!("{NAME} did not accept the limits for this chat, so nothing was sent. Update {NAME} and try again."));
        }
        self.conversation = Some(r["thread"]["id"].as_str().ok_or_else(|| format!("{NAME} did not open a conversation. Try again."))?.into());
        Ok(self)
    }

    fn send(&self, v: Value) {
        let _ = self.write.send(format!("{v}\n"));
    }

    fn gone(&self) -> String {
        // Its log also goes there; a warning is not why it stopped.
        let why = Some(self.run.last_error()).filter(|w| !w.contains(" WARN") && !w.contains(" INFO")).unwrap_or_default();
        if why.is_empty() { super::crashed("codex") } else { super::acp::explain("codex", &why) }
    }

    fn ask(&mut self, method: &str, params: Value) -> u64 {
        self.next += 1;
        self.send(json!({"id":self.next,"method":method,"params":params}));
        self.next
    }

    /// Asks the program itself something; costs no tokens.
    async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.ask(method, params);
        let until = tokio::time::Instant::now() + Duration::from_secs(90);
        loop {
            let Ok(next) = tokio::time::timeout_at(until, self.lines.recv()).await else { return Err(format!("{NAME} is not responding. Try again in a moment.")) };
            let Some(mut v) = next else { return Err(self.gone()) };
            if v["method"].is_string() {
                if !v["id"].is_null() { self.send(refusal(&v)); }
            } else if v["id"] == id {
                if v["error"].is_object() {
                    return Err(match problem(&v["error"]) { Problem::Other(e) => e, Problem::Model => "Your ChatGPT plan does not include this model. Pick another one.".to_string() });
                }
                return Ok(v["result"].take());
            }
        }
    }

    /// One message and its whole reply. Dropping the future and the process stops it at once.
    pub async fn turn(&mut self, text: &str, images: &[Value], effort: Option<&str>, out: &mpsc::UnboundedSender<Out>) -> Result<Done, Problem> {
        let thread = self.conversation.clone().unwrap_or_default();
        let mut input = vec![json!({"type":"text","text":text,"text_elements":[]})];
        input.extend(images.iter().filter_map(|i| Some(json!({"type":"image","url":format!("data:{};base64,{}", i["mimeType"].as_str()?, i["data"].as_str()?)}))));
        let mut params = json!({"threadId":thread,"input":input,"summary":"auto"});
        if let Some(e) = effort { params["effort"] = e.into(); }
        let id = self.ask("turn/start", params);
        let mut r = Reader { thread, ..Default::default() };
        loop {
            let Some(v) = self.lines.recv().await else { return Err(Problem::Other(self.gone())) };
            let Some(method) = v["method"].as_str() else {
                if v["id"] == id {
                    if v["error"].is_object() { return Err(problem(&v["error"])); }
                    r.turn = v["result"]["turn"]["id"].as_str().unwrap_or_default().into();
                }
                continue;
            };
            let p = &v["params"];
            if !v["id"].is_null() {
                let ask = if self.setup.level == Level::Code { r.request(method, p, &self.setup.cwd) } else { None };
                let Some(params) = ask else { self.send(refusal(&v)); continue };
                let (write, rid) = (self.write.clone(), v["id"].clone());
                let tell = Box::new(move |choice: Option<&str>| { let _ = write.send(format!("{}\n", json!({"id":rid,"result":{"decision":decision(choice)}}))); });
                if out.send(Out::Ask { params, tell }).is_err() { self.send(refusal(&v)); }
            } else if method == "turn/completed" && p["threadId"].as_str() == Some(&r.thread) {
                self.used_at = now_ms();
                return match p["turn"]["status"].as_str() {
                    Some("failed") => Err(problem(if p["turn"]["error"].is_object() { &p["turn"]["error"] } else { &r.failed })),
                    _ => Ok(Done { tokens: r.tokens(), declined: false }),
                };
            } else {
                for e in r.read(method, p) { let _ = out.send(Out::Ev(e)); }
            }
        }
    }

    fn alive(&mut self) -> bool {
        matches!(self.run.child.try_wait(), Ok(None)) && !self.lines.is_closed()
    }
}

// ---------- open conversations ----------

static POOL: Mutex<Option<HashMap<String, Proc>>> = Mutex::new(None);

fn pool<R>(f: impl FnOnce(&mut HashMap<String, Proc>) -> R) -> R {
    f(lock(&POOL).get_or_insert_with(Default::default))
}

/// The process for this chat: the open one if it fits, else a new one that goes on with the conversation.
pub async fn take(session: &str, setup: Setup, conversation: Option<&str>) -> Result<Proc, String> {
    if let Some(mut p) = pool(|p| p.remove(session)) {
        if conversation.is_some() && p.conversation.as_deref() == conversation && p.setup == setup && p.alive() { return Ok(p); }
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

pub fn forget(session: &str) { pool(|p| p.remove(session)); }

pub fn stop_all() { pool(HashMap::clear); }

pub fn sweep() {
    let now = now_ms();
    pool(|p| p.retain(|_, c| now - c.used_at < IDLE_MS && c.alive()));
}

// ---------- questions without a chat ----------

fn plain(model: &str) -> Setup {
    Setup { model: model.into(), cwd: proc::scratch(), level: Level::Chat, web: false, keep: false }
}

/// One question, no tools, nothing kept.
pub async fn once(m: &Model, effort: Option<&str>, prompt: &str) -> Result<String, String> {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut p = Proc::start(plain(&m.id), None).await?;
    let end = tokio::time::timeout(Duration::from_secs(120), p.turn(prompt, &[], effort, &tx)).await.map_err(|_| format!("{NAME} took too long to answer. Try again."))?;
    end.map_err(|e| explain(e, m))?;
    let mut out = String::new();
    while let Ok(o) = rx.try_recv() {
        if let Out::Ev(Ev::Text { text, .. }) = o { out += &text; }
    }
    Ok(out)
}

pub enum Account { In { plan: String, models: Vec<Model>, quota: Vec<Quota> }, Out(String) }

/// (signed in, plan or what is wrong). The account's e-mail address is never looked at.
fn signed_in(v: &Value) -> Result<String, String> {
    let a = &v["account"];
    match a["type"].as_str() {
        Some("chatgpt") => Ok(match a["planType"].as_str().filter(|p| !p.is_empty() && *p != "unknown" && p.is_ascii()) {
            Some("prolite") => "ChatGPT Pro Lite".into(),
            Some(p) if p.len() <= 12 && !p.contains('_') => format!("ChatGPT {}{}", p[..1].to_uppercase(), &p[1..]),
            Some(_) => "ChatGPT work plan".into(),
            None => "Signed in".into(),
        }),
        Some(_) => Err(format!("{NAME} is signed in for paid API use. Sign in with your ChatGPT plan instead.")),
        None => Err("Signed out. Sign in with your ChatGPT plan to use its models.".into()),
    }
}

/// The models it offers this account, named as it names them.
fn models(list: &[Value]) -> Vec<Model> {
    let mut out: Vec<Model> = vec![];
    for m in list.iter().filter(|m| m["hidden"] != true) {
        let Some(id) = m["model"].as_str().or_else(|| m["id"].as_str()).filter(|i| !i.is_empty()) else { continue };
        if out.iter().any(|x| x.id == id) { continue; }
        let efforts: Vec<String> = m["supportedReasoningEfforts"].as_array().into_iter().flatten().filter_map(|e| e["reasoningEffort"].as_str().map(Into::into)).collect();
        let own = m["defaultReasoningEffort"].as_str().filter(|d| efforts.iter().any(|e| e == d)).map(str::to_owned);
        let name = m["displayName"].as_str().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(id);
        // Its catalogue writes "gpt-5.5" where people write "GPT-5.5".
        let name = name.strip_prefix("gpt-").map_or_else(|| name.to_owned(), |r| format!("GPT-{r}"));
        out.push(Model {
            key: format!("codex:{id}"), provider: "codex".into(), id: id.into(), name, brand: "openai".into(), company: "OpenAI".into(),
            default_effort: own.or_else(|| super::models::default_effort(&efforts)), efforts,
            vision: m["inputModalities"].as_array().is_none_or(|l| l.iter().any(|x| x == "image")),
            ..Default::default()
        });
    }
    out
}

fn quota(v: &Value) -> Vec<Quota> {
    let many: Vec<&Value> = v["rateLimitsByLimitId"].as_object().into_iter().flatten().map(|(_, x)| x).collect();
    let list = if many.is_empty() { vec![&v["rateLimits"]] } else { many };
    let mut out: Vec<Quota> = vec![];
    for l in list {
        let extra = l["limitName"].as_str().map(str::trim).filter(|n| !n.is_empty() && l["limitId"] != "codex");
        for w in [&l["primary"], &l["secondary"]] {
            let Some(used) = w["usedPercent"].as_f64() else { continue };
            let (window, label) = match w["windowDurationMins"].as_u64() {
                Some(m) if (240..=360).contains(&m) => ("5h", "5-hour limit".to_owned()),
                Some(m) if (9_000..=11_000).contains(&m) => ("week", "Weekly limit".to_owned()),
                Some(m) if (40_000..=45_000).contains(&m) => ("month", "Monthly limit".to_owned()),
                Some(m) if m >= 60 => ("other", format!("{}-hour limit", m / 60)),
                _ => ("other", "Limit".to_owned()),
            };
            out.push(Quota { provider: "codex".into(), group: "ChatGPT plan".into(), window: window.into(), label: extra.map_or(label.clone(), |n| format!("{label}, {n}")), used_percent: used.clamp(0.0, 100.0), resets_at: w["resetsAt"].as_i64().map(|s| s * 1000) });
        }
    }
    out.sort_by(|a, b| (&a.window, a.label.len(), &a.label).cmp(&(&b.window, b.label.len(), &b.label)));
    out
}

/// Sign-in, models and limits in one start of the program; no message is sent.
pub async fn account() -> Result<Account, String> {
    look(Proc::open(plain("")).await?).await
}

async fn look(mut p: Proc) -> Result<Account, String> {
    let plan = match signed_in(&p.call("account/read", json!({"refreshToken":false})).await?) { Ok(p) => p, Err(why) => return Ok(Account::Out(why)) };
    let (mut list, mut cursor) = (vec![], Value::Null);
    for _ in 0..10 {
        let mut r = p.call("model/list", json!({"limit":100,"cursor":cursor})).await?;
        if let Value::Array(l) = r["data"].take() { list.extend(l); }
        cursor = r["nextCursor"].take();
        if !cursor.is_string() { break; }
    }
    let limits = p.call("account/rateLimits/read", Value::Null).await.map(|v| quota(&v)).unwrap_or_default();
    Ok(Account::In { plan, models: models(&list), quota: limits })
}

#[cfg(test)]
#[path = "codex/tests.rs"]
mod tests;
