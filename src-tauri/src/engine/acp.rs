//! A long-lived engine that speaks ACP (JSON-RPC, one object per line), shared by many chats.
use super::proc::{self, Running};
use super::project_agents::ResolvedAgent;
use crate::workspace::lock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::{mpsc, oneshot};

/// What a chat receives from its engine session.
pub enum In {
    Update(Value),
    Ask { id: Value, params: Value },
}

type Answer = Result<Value, String>;

pub struct Client {
    pub provider: &'static str,
    write: mpsc::UnboundedSender<String>,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    routes: Mutex<HashMap<String, mpsc::UnboundedSender<In>>>,
    /// Sessions open in this process, with their latest `configOptions`.
    open: Mutex<HashMap<String, Value>>,
    /// What each session offers as "/name".
    slash: Mutex<HashMap<String, Vec<SlashCommand>>>,
    next: AtomicU64,
    dead: AtomicBool,
    proc: Mutex<Option<Running>>,
    pub last_used: AtomicI64,
    pub images: AtomicBool,
    can_resume: AtomicBool,
    pub config_hash: u64,
}

/// Ends the name of an agent that may not use the web.
pub const OFFLINE: &str = "-offline";

pub fn prompt_dir() -> PathBuf {
    crate::paths::data_dir().join("engine").join("prompts")
}

pub fn wrapper_id(agent_id: &str, read_only: bool) -> String {
    format!(
        "vision-wrap-{}-{:016x}",
        if read_only { "read" } else { "code" },
        super::prompt::hash(agent_id)
    )
}

fn read_perm(web_search: bool) -> String {
    let web = if web_search { "allow" } else { "deny" };
    format!(
        r#"{{"*":"deny","read":{{"*":"allow","*.env":"deny","*.env.*":"deny","*.env.example":"allow"}},"grep":"allow","glob":"allow","list":"allow","todowrite":"allow","todoread":"allow","external_directory":"deny","task":"deny","subagent":"deny","webfetch":"{web}","websearch":"{web}"}}"#
    )
}

fn code_perm(web_search: bool) -> String {
    let web = if web_search { "ask" } else { "deny" };
    format!(
        r#"{{"*":"ask","read":{{"*":"allow","*.env":"ask","*.env.*":"ask","*.env.example":"allow"}},"grep":"allow","glob":"allow","list":"allow","todowrite":"allow","todoread":"allow","edit":"ask","shell":"ask","bash":"ask","external_directory":"ask","doom_loop":"ask","webfetch":"{web}","websearch":"{web}"}}"#
    )
}

fn chat_perm(web_search: bool) -> String {
    let web = if web_search { "allow" } else { "deny" };
    format!(
        r#"{{"*":"deny","external_directory":"deny","task":"deny","subagent":"deny","webfetch":"{web}","websearch":"{web}"}}"#
    )
}

fn is_reserved_agent(id_low: &str) -> bool {
    matches!(
        id_low,
        "vision-chat"
            | "vision-chat-offline"
            | "vision-read"
            | "vision-read-offline"
            | "vision-code"
            | "vision-code-offline"
    ) || id_low.starts_with("vision-wrap-")
}

/// Builds `OPENCODE_CONFIG_CONTENT` with tightened permissions, helper-agent lockdowns, and optional wrapper agents.
/// Built as text because the order of permission rules matters (the last match wins).
pub fn opencode_config(
    selected: Option<&ResolvedAgent>,
    all_agent_ids: &[String],
    read_only: bool,
    web_search: bool,
    prompt_dir: &Path,
) -> Result<String, String> {
    let top_perm = if read_only { read_perm(web_search) } else { code_perm(web_search) };
    let mut entries: Vec<String> = Vec::new();

    let mut lock_ids = Vec::new();
    let mut seen = HashSet::new();
    for id in ["build", "plan", "explore", "general", "compaction", "title", "summary"] {
        seen.insert(id.to_string());
        lock_ids.push(id.to_string());
    }
    for id in all_agent_ids {
        let trimmed = id.trim();
        let low = trimmed.to_ascii_lowercase();
        if !trimmed.is_empty() && !is_reserved_agent(&low) && seen.insert(trimmed.to_string()) {
            lock_ids.push(trimmed.to_string());
        }
    }
    for id in lock_ids {
        let key = serde_json::to_string(&id).map_err(|e| e.to_string())?;
        entries.push(format!(r#"{key}:{{"permission":{top_perm}}}"#));
    }

    let chat_prompt = "You are a helpful assistant in a chat app. You have no access to files or a shell. Answer directly, in Markdown where it helps.";
    for (suffix, web) in [("", true), (OFFLINE, false)] {
        entries.push(format!(
            r#""vision-chat{suffix}":{{"mode":"primary","description":"Plain chat","prompt":"{chat_prompt}","permission":{}}}"#,
            chat_perm(web)
        ));
        entries.push(format!(
            r#""vision-read{suffix}":{{"mode":"primary","description":"Can look at the project, can't change it","permission":{}}}"#,
            read_perm(web)
        ));
        entries.push(format!(
            r#""vision-code{suffix}":{{"mode":"primary","description":"Works in the project, asks first","permission":{}}}"#,
            code_perm(web)
        ));
    }

    if let Some(a) = selected {
        let prompt_ref = if !a.prompt.trim().is_empty() {
            std::fs::create_dir_all(prompt_dir).map_err(|e| {
                format!(
                    "Couldn't prepare OpenCode prompt folder: {}",
                    crate::workspace::io_reason(&e)
                )
            })?;
            let h = super::prompt::hash(&a.prompt);
            let file_path = prompt_dir.join(format!("{h:016x}.md"));
            let existing = std::fs::read_to_string(&file_path).ok();
            if existing.as_deref() != Some(a.prompt.as_str()) {
                crate::workspace::write_atomic(&file_path, a.prompt.as_bytes())?;
            }
            let fwd = crate::workspace::plain(&file_path)
                .to_string_lossy()
                .replace('\\', "/");
            Some(format!("{{file:{fwd}}}"))
        } else {
            None
        };
        let desc_json = serde_json::to_string(&a.description).map_err(|e| e.to_string())?;
        let prompt_part = match prompt_ref {
            Some(ref r) => {
                let r_json = serde_json::to_string(r).map_err(|e| e.to_string())?;
                format!(r#","prompt":{r_json}"#)
            }
            None => String::new(),
        };
        for is_read in [false, true] {
            let base_id = wrapper_id(&a.id, is_read);
            for (suffix, web) in [("", true), (OFFLINE, false)] {
                let id_json = serde_json::to_string(&format!("{base_id}{suffix}"))
                    .map_err(|e| e.to_string())?;
                let perm = if is_read { read_perm(web) } else { code_perm(web) };
                entries.push(format!(
                    r#"{id_json}:{{"mode":"primary","description":{desc_json}{prompt_part},"permission":{perm}}}"#
                ));
            }
        }
    }

    let own = super::apis::list();
    let providers = if own.is_empty() { String::new() } else { format!(r#","providers":{}"#, super::apis::config(&own)) };
    Ok(format!(r#"{{"permission":{top_perm},"agent":{{{}}}{providers}}}"#, entries.join(",")))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlashCommand {
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    pub provider: String,
}

pub fn commands(provider: &str, u: &Value) -> Vec<SlashCommand> {
    let s = |v: &Value| v.as_str().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    u["availableCommands"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| Some(SlashCommand { name: s(&c["name"])?.trim_start_matches('/').to_owned(), description: s(&c["description"]).unwrap_or_default(), hint: s(&c["input"]["hint"]), provider: provider.into() }))
        .collect()
}

/// The command a message starts with, if it is one of these.
pub fn command_in<'a>(text: &'a str, list: &[SlashCommand]) -> Option<&'a str> {
    let word = text.strip_prefix('/')?.split_whitespace().next()?;
    list.iter().any(|c| c.name == word).then_some(word)
}

fn rpc_error(provider: &str, e: &Value) -> String {
    let msg = e.get("message").and_then(Value::as_str).unwrap_or("unknown problem");
    let data = e.get("data").map(|d| d.as_str().map(str::to_owned).or_else(|| ["message", "details", "error"].iter().find_map(|k| d.get(*k)?.as_str().map(str::to_owned))).unwrap_or_default()).unwrap_or_default();
    let full = if data.is_empty() || msg.contains(&data) { msg.to_owned() } else { format!("{msg}: {data}") };
    explain(provider, &full)
}

/// Turns an engine's own error into something a person can act on.
pub fn explain(provider: &str, raw: &str) -> String {
    let (name, low) = (proc::name(provider), raw.to_ascii_lowercase());
    let has = |l: &[&str]| l.iter().any(|w| low.contains(w));
    if has(&["authentication required", "not logged in", "not signed in", "please sign in", "please log in", "unauthenticated", "invalid_grant"]) {
        return format!("{name} is signed out. Open Connections to sign in.");
    }
    if has(&["deadline exceeded", "no such host", "connection refused", "network is unreachable", "enotfound", "econnreset", "unable to connect"]) {
        return format!("{name} couldn't reach the internet. Check your connection and try again.");
    }
    if has(&["freeusagelimit", "free usage limit", "usage limit reached", "usage limit exceeded", "quota exceeded"]) {
        return format!("{name} has reached its free limit. Try again later or pick another model.");
    }
    let raw: String = raw.trim().chars().take(600).collect();
    if raw.is_empty() { format!("{name} stopped without saying why. Try again.") } else { format!("{name}: {raw}") }
}

/// (current value, allowed values) of one config option.
pub fn option(cfg: &Value, id: &str) -> Option<(String, Vec<String>)> {
    let o = cfg.as_array()?.iter().find(|o| o.get("id").and_then(Value::as_str) == Some(id))?;
    let mut all = vec![];
    for v in o.get("options").and_then(Value::as_array).into_iter().flatten() {
        // Options may be grouped.
        let inner = v.get("options").and_then(Value::as_array);
        for x in inner.map_or(std::slice::from_ref(v), |l| l.as_slice()) {
            all.extend(x.get("value").and_then(Value::as_str).map(str::to_owned));
        }
    }
    Some((o.get("currentValue").and_then(Value::as_str).unwrap_or_default().to_owned(), all))
}

pub struct Wants<'a> {
    pub model: &'a str,
    pub mode: &'a str,
    pub effort: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgyAcpOptions {
    pub include_default_customizations: bool,
    pub gemini_dir: Option<PathBuf>,
    pub disable_telemetry: bool,
}

impl Default for AgyAcpOptions {
    fn default() -> Self {
        Self { include_default_customizations: true, gemini_dir: None, disable_telemetry: false }
    }
}

fn agy_config_hash(settings: &str, opts: &AgyAcpOptions) -> u64 {
    let payload = json!({
        "settings": settings,
        "include_default_customizations": opts.include_default_customizations,
        "gemini_dir": opts.gemini_dir.as_ref().map(|p| p.to_string_lossy().into_owned()),
        "disable_telemetry": opts.disable_telemetry,
    })
    .to_string();
    super::prompt::hash(&payload)
}

fn acp_args(provider: &str, settings: &str, opts: &AgyAcpOptions) -> Vec<String> {
    if provider == "opencode" {
        return vec!["acp".to_owned()];
    }
    let mut args = vec!["--no-server".to_owned(), "--settings".to_owned(), settings.to_owned(), "acp".to_owned()];
    if !opts.include_default_customizations {
        args.push("--include-default-customizations=false".to_owned());
    }
    if let Some(dir) = &opts.gemini_dir {
        args.push("--gemini-dir".to_owned());
        args.push(dir.to_string_lossy().into_owned());
    }
    if opts.disable_telemetry {
        args.push("--disable-telemetry".to_owned());
    }
    args
}

impl Client {
    pub async fn start_opencode(config: &str) -> Result<Arc<Client>, String> {
        Self::start_with_config("opencode", Some(config), None).await
    }

    pub async fn start_antigravity(opts: &AgyAcpOptions) -> Result<Arc<Client>, String> {
        Self::start_with_config("antigravity", None, Some(opts)).await
    }

    pub async fn start(provider: &'static str) -> Result<Arc<Client>, String> {
        if provider == "opencode" {
            let dir = prompt_dir();
            let cfg = opencode_config(None, &[], true, crate::store::settings().capabilities.web_search, &dir)?;
            Self::start_with_config("opencode", Some(&cfg), None).await
        } else {
            Self::start_antigravity(&AgyAcpOptions::default()).await
        }
    }

    async fn start_with_config(provider: &'static str, opencode_cfg: Option<&str>, agy_opts: Option<&AgyAcpOptions>) -> Result<Arc<Client>, String> {
        let exe = proc::need(provider)?;
        let default_opts = AgyAcpOptions::default();
        let opts = agy_opts.unwrap_or(&default_opts);
        let settings = if provider == "opencode" { String::new() } else { super::print::code_rules()? };
        let keys = if provider == "opencode" { super::apis::env() } else { vec![] };
        let (mut env_owned, config_hash): (Vec<(&str, &str)>, u64) = if provider == "opencode" {
            let cfg = opencode_cfg.ok_or_else(|| "OpenCode configuration is missing.".to_string())?;
            (vec![("OPENCODE_CONFIG_CONTENT", cfg)], super::prompt::hash(cfg))
        } else {
            (vec![], agy_config_hash(&settings, opts))
        };
        env_owned.extend(keys.iter().map(|(k, v)| (k.as_str(), v.as_str())));
        let args = acp_args(provider, &settings, opts);
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let (running, mut stdin, stdout) = proc::start(&exe, &arg_refs, &proc::scratch(), &env_owned)?;
        let (write, mut outbox) = mpsc::unbounded_channel::<String>();
        let c = Arc::new(Client {
            provider,
            write,
            waiting: Default::default(),
            routes: Default::default(),
            open: Default::default(),
            slash: Default::default(),
            next: AtomicU64::new(1),
            dead: AtomicBool::new(false),
            proc: Mutex::new(Some(running)),
            last_used: AtomicI64::new(crate::workspace::now_ms()),
            images: AtomicBool::new(false),
            can_resume: AtomicBool::new(false),
            config_hash,
        });
        tauri::async_runtime::spawn(async move {
            while let Some(l) = outbox.recv().await {
                if stdin.write_all(l.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let weak = Arc::downgrade(&c);
        tauri::async_runtime::spawn(async move {
            let w = weak.clone();
            proc::lines(stdout, |l| {
                if let (Some(c), Ok(v)) = (w.upgrade(), serde_json::from_str::<Value>(l)) {
                    c.receive(v);
                }
            })
            .await;
            Self::ended(&weak);
        });
        let info = c
            .request("initialize", json!({"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},"clientInfo":{"name":"vision-code","version":env!("CARGO_PKG_VERSION")}}), 90)
            .await
            .inspect_err(|_| c.stop())?;
        let cap = &info["agentCapabilities"];
        c.images.store(cap["promptCapabilities"]["image"].as_bool().unwrap_or(false), SeqCst);
        c.can_resume.store(cap["sessionCapabilities"]["resume"].is_object(), SeqCst);
        Ok(c)
    }

    fn ended(weak: &Weak<Client>) {
        let Some(c) = weak.upgrade() else { return };
        c.dead.store(true, SeqCst);
        let detail = lock(&c.proc).as_ref().map(Running::last_error).unwrap_or_default();
        let why = format!("{} stopped unexpectedly. Send your message again to restart it.{}", proc::name(c.provider), if detail.is_empty() { String::new() } else { format!(" ({detail})") });
        for (_, w) in lock(&c.waiting).drain() {
            let _ = w.send(Err(why.clone()));
        }
        lock(&c.routes).clear();
        lock(&c.proc).take();
    }

    pub fn alive(&self) -> bool {
        !self.dead.load(SeqCst)
    }

    pub fn stop(&self) {
        self.dead.store(true, SeqCst);
        lock(&self.proc).take();
    }

    pub fn idle(&self) -> bool {
        lock(&self.routes).is_empty()
    }

    fn receive(&self, v: Value) {
        let method = v.get("method").and_then(Value::as_str);
        let id = v.get("id").filter(|i| !i.is_null());
        let sid = v["params"]["sessionId"].as_str().unwrap_or_default();
        match (method, id) {
            (None, Some(id)) => {
                let Some(w) = id.as_u64().and_then(|i| lock(&self.waiting).remove(&i)) else { return };
                let _ = w.send(match v.get("error") {
                    Some(e) => Err(rpc_error(self.provider, e)),
                    None => Ok(v.get("result").cloned().unwrap_or_default()),
                });
            }
            (Some("session/request_permission"), Some(id)) => {
                let sent = lock(&self.routes).get(sid).is_some_and(|r| r.send(In::Ask { id: id.clone(), params: v["params"].clone() }).is_ok());
                if !sent {
                    self.answer(id, None);
                }
            }
            (Some(_), Some(id)) => self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Not available in Conjunct"}})),
            (Some("session/update"), None) => {
                let u = &v["params"]["update"];
                if u["sessionUpdate"] == "config_option_update" {
                    self.remember(sid, &u["configOptions"]);
                } else if u["sessionUpdate"] == "available_commands_update" {
                    lock(&self.slash).insert(sid.into(), commands(self.provider, u));
                }
                if let Some(r) = lock(&self.routes).get(sid) {
                    let _ = r.send(In::Update(u.clone()));
                }
            }
            _ => {}
        }
    }

    fn remember(&self, sid: &str, cfg: &Value) {
        if cfg.is_array() {
            lock(&self.open).insert(sid.into(), cfg.clone());
        }
    }

    /// Commands of an open session; they arrive shortly after it opens, so this may wait a little.
    pub async fn commands_of(&self, sid: &str, wait_ms: u64) -> Option<Vec<SlashCommand>> {
        let until = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
        loop {
            if let Some(l) = lock(&self.slash).get(sid) {
                return Some(l.clone());
            }
            if tokio::time::Instant::now() >= until || !self.alive() {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn send(&self, v: Value) {
        let _ = self.write.send(format!("{v}\n"));
    }

    /// Answers a permission request; None = cancelled.
    pub fn answer(&self, id: &Value, option: Option<&str>) {
        let outcome = match option {
            Some(o) => json!({"outcome":"selected","optionId":o}),
            None => json!({"outcome":"cancelled"}),
        };
        self.send(json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}}));
    }

    fn call(&self, method: &str, params: Value) -> (u64, oneshot::Receiver<Answer>) {
        let (tx, rx) = oneshot::channel();
        let id = self.next.fetch_add(1, SeqCst);
        lock(&self.waiting).insert(id, tx);
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        if !self.alive() {
            lock(&self.waiting).remove(&id);
        }
        (id, rx)
    }

    async fn request(&self, method: &str, params: Value, secs: u64) -> Answer {
        let (id, rx) = self.call(method, params);
        let gone = || format!("{} stopped unexpectedly. Send your message again to restart it.", proc::name(self.provider));
        match tokio::time::timeout(Duration::from_secs(secs), rx).await {
            Ok(r) => r.unwrap_or_else(|_| Err(gone())),
            Err(_) => {
                lock(&self.waiting).remove(&id);
                Err(format!("{} is not responding. Try again in a moment.", proc::name(self.provider)))
            }
        }
    }

    /// Opens a session. `native` is resumed when possible; the bool says whether it was.
    pub async fn open(&self, native: Option<&str>, cwd: &Path, mcp: &Value) -> Result<(String, bool), String> {
        let cwd = cwd.to_string_lossy();
        if let Some(id) = native {
            if lock(&self.open).contains_key(id) {
                return Ok((id.into(), true));
            }
            let p = json!({"sessionId":id,"cwd":cwd,"mcpServers":mcp});
            let methods: &[&str] = if self.can_resume.load(SeqCst) { &["session/resume", "session/load"] } else { &["session/load"] };
            for m in methods {
                if let Ok(r) = self.request(m, p.clone(), 90).await {
                    let cfg = r.get("configOptions").cloned().unwrap_or_else(|| json!([]));
                    self.remember(id, &cfg);
                    return Ok((id.into(), true));
                }
                if !self.alive() {
                    break;
                }
            }
        }
        let r = self.request("session/new", json!({"cwd":cwd,"mcpServers":mcp}), 120).await?;
        let id = r["sessionId"].as_str().ok_or_else(|| format!("{} did not open a conversation. Try again.", proc::name(self.provider)))?;
        self.remember(id, &r.get("configOptions").cloned().unwrap_or_else(|| json!([])));
        if let Some(plan) = r["_meta"]["antigravity"]["tier"]["name"].as_str() {
            super::models::learn_plan(plan);
        }
        Ok((id.into(), false))
    }

    /// Forget a session that should not be used again.
    pub fn close(&self, sid: &str) {
        lock(&self.open).remove(sid);
        self.notify("session/close", sid);
    }

    /// Removes a one-off session from the engine's own history.
    pub async fn delete(&self, sid: &str) {
        lock(&self.open).remove(sid);
        let _ = self.request("session/delete", json!({"sessionId":sid}), 10).await;
    }

    fn notify(&self, method: &str, sid: &str) {
        if method == "session/cancel" {
            self.send(json!({"jsonrpc":"2.0","method":method,"params":{"sessionId":sid}}));
        } else {
            // Requests whose answer does not matter.
            drop(self.call(method, json!({"sessionId":sid})));
        }
    }

    pub fn cancel(&self, sid: &str) {
        self.notify("session/cancel", sid);
    }

    async fn set(&self, sid: &str, id: &str, value: &str) -> Result<(), String> {
        let r = self.request("session/set_config_option", json!({"sessionId":sid,"configId":id,"value":value}), 45).await?;
        self.remember(sid, &r["configOptions"]);
        Ok(())
    }

    fn current(&self, sid: &str, id: &str) -> Option<(String, Vec<String>)> {
        option(lock(&self.open).get(sid)?, id)
    }

    /// Model, then mode, then effort: changing the model resets the others.
    pub async fn configure(&self, sid: &str, w: &Wants<'_>) -> Result<(), String> {
        let is = |id: &str, v: &str| self.current(sid, id).is_some_and(|c| c.0 == v);
        let effort_id = if self.provider == "opencode" { "effort" } else { "thought_level" };
        let mut problem = String::new();
        for attempt in 0..12 {
            if attempt > 0 {
                // Right after starting, the engine may still be loading its list of models.
                tokio::time::sleep(Duration::from_millis(if attempt < 3 { 400 } else { 1500 })).await;
            }
            if !self.alive() {
                return Err(format!("{} stopped unexpectedly. Send your message again to restart it.", proc::name(self.provider)));
            }
            if !is("model", w.model) {
                if let Err(e) = self.set(sid, "model", w.model).await {
                    problem = e;
                    continue;
                }
            }
            if !is("mode", w.mode) {
                if let Err(e) = self.set(sid, "mode", w.mode).await {
                    problem = e;
                    continue;
                }
            }
            if let Some((now, all)) = self.current(sid, effort_id) {
                let want = w.effort.filter(|e| all.iter().any(|a| a == e)).or_else(|| all.iter().any(|a| a == "default").then_some("default"));
                if let Some(e) = want.filter(|e| *e != now) {
                    if let Err(e) = self.set(sid, effort_id, e).await {
                        problem = e;
                        continue;
                    }
                }
            }
            // The mode decides what the AI may touch, so it is checked, never assumed.
            if is("model", w.model) && is("mode", w.mode) {
                return Ok(());
            }
            problem = format!("{} did not switch to that model.", proc::name(self.provider));
        }
        Err(format!("{problem} Pick another model or try again."))
    }

    /// Sends a message. Updates go to the returned channel; the receiver resolves when the turn ends.
    pub fn prompt(&self, sid: &str, blocks: Vec<Value>) -> (mpsc::UnboundedReceiver<In>, oneshot::Receiver<Answer>) {
        let (tx, rx) = mpsc::unbounded_channel();
        lock(&self.routes).insert(sid.into(), tx);
        self.last_used.store(crate::workspace::now_ms(), SeqCst);
        let (_, done) = self.call("session/prompt", json!({"sessionId":sid,"prompt":blocks}));
        (rx, done)
    }

    pub fn end_prompt(&self, sid: &str) {
        lock(&self.routes).remove(sid);
        self.last_used.store(crate::workspace::now_ms(), SeqCst);
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_enforce_the_web_switch_and_wrapper_permissions() {
        let tmp = crate::workspace::testing::Temp::new();
        let pdir = tmp.0.join("prompts");
        let agent = ResolvedAgent {
            id: "reviewer".into(),
            name: "Reviewer".into(),
            description: "Reviews \"code\"".into(),
            prompt: "Long custom system prompt".into(),
            model: Some("openai/gpt-5".into()),
            is_subagent: false,
        };
        let extra = vec![
            "reviewer".to_string(),
            "helper-sub".to_string(),
            "wild".to_string(),
            "Wild".to_string(),
            "sub/nested-sub".to_string(),
            "Vision-Code".to_string(),
        ];
        let text = opencode_config(Some(&agent), &extra, false, true, &pdir).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();

        for a in ["vision-chat", "vision-read", "vision-code"] {
            let on = &v["agent"][a]["permission"];
            let off = &v["agent"][format!("{a}{OFFLINE}")]["permission"];
            for t in ["webfetch", "websearch"] {
                assert_eq!((on[t].as_str(), off[t].as_str()), (Some(if a == "vision-code" { "ask" } else { "allow" }), Some("deny")), "{a} {t}");
            }
        }
        assert_eq!((v["agent"]["vision-chat"]["permission"]["*"].as_str(), v["agent"]["vision-read"]["permission"]["*"].as_str()), (Some("deny"), Some("deny")));
        assert_eq!((v["agent"]["vision-read"]["permission"]["external_directory"].as_str(), v["agent"]["vision-read"]["permission"]["task"].as_str(), v["agent"]["vision-read"]["permission"]["subagent"].as_str()), (Some("deny"), Some("deny"), Some("deny")));
        assert_eq!((v["agent"]["vision-code"]["permission"]["external_directory"].as_str(), v["agent"]["vision-code"]["permission"]["doom_loop"].as_str()), (Some("ask"), Some("ask")));
        let code = &v["agent"]["vision-code"]["permission"];
        assert!(["*", "edit", "shell", "bash"].iter().all(|k| code[k] == "ask") && text.contains(r#""permission":{"*":"ask","read""#));
        assert!(text.contains(r#""permission":{"*":"deny","external_directory""#) && text.contains(r#""permission":{"*":"deny","read""#));

        // Wrapper entries for code + read + offline variants
        let w_code = wrapper_id("reviewer", false);
        let w_read = wrapper_id("reviewer", true);
        assert_ne!(w_code, w_read);
        assert_eq!(w_code, wrapper_id("reviewer", false));
        let wc = &v["agent"][&w_code];
        let wr = &v["agent"][&w_read];
        let wro = &v["agent"][format!("{w_read}{OFFLINE}")];
        assert_eq!(wc["mode"], "primary");
        assert_eq!(wc["description"], "Reviews \"code\"");
        assert!(wc.get("model").is_none() && wc.get("tools").is_none());
        let prompt_val = wc["prompt"].as_str().unwrap();
        assert!(prompt_val.starts_with("{file:") && prompt_val.ends_with(".md}") && !prompt_val.contains('\\'));
        let prompt_file = prompt_val.strip_prefix("{file:").unwrap().strip_suffix('}').unwrap();
        assert_eq!(std::fs::read_to_string(prompt_file).unwrap(), "Long custom system prompt");

        assert_eq!((wc["permission"]["edit"].as_str(), wc["permission"]["bash"].as_str(), wc["permission"]["shell"].as_str(), wc["permission"]["external_directory"].as_str()), (Some("ask"), Some("ask"), Some("ask"), Some("ask")));
        assert_eq!((wc["permission"]["read"]["*.env"].as_str(), wc["permission"]["read"]["*.env.*"].as_str(), wc["permission"]["read"]["*.env.example"].as_str()), (Some("ask"), Some("ask"), Some("allow")));
        assert_eq!((wr["permission"]["*"].as_str(), wr["permission"]["task"].as_str(), wr["permission"]["subagent"].as_str(), wr["permission"]["external_directory"].as_str()), (Some("deny"), Some("deny"), Some("deny"), Some("deny")));
        assert_eq!((wr["permission"]["read"]["*.env"].as_str(), wr["permission"]["read"]["*.env.*"].as_str(), wr["permission"]["read"]["*.env.example"].as_str()), (Some("deny"), Some("deny"), Some("allow")));
        assert_eq!((wr["permission"]["webfetch"].as_str(), wro["permission"]["webfetch"].as_str()), (Some("allow"), Some("deny")));

        // Helper & subagent overrides present and ordered properly (case-sensitively)
        for id in [
            "build",
            "plan",
            "explore",
            "general",
            "compaction",
            "title",
            "summary",
            "reviewer",
            "helper-sub",
            "wild",
            "Wild",
            "sub/nested-sub",
        ] {
            let p = &v["agent"][id]["permission"];
            assert_eq!(p["edit"], "ask", "{id}");
            assert_eq!(p["external_directory"], "ask", "{id}");
        }
        assert!(v["agent"].get("Vision-Code").is_none());
        let read_cfg = opencode_config(Some(&agent), &extra, true, false, &pdir).unwrap();
        let vr: Value = serde_json::from_str(&read_cfg).unwrap();
        assert_eq!(vr["permission"]["*"], "deny");
        assert_eq!(vr["permission"]["task"], "deny");
        assert_eq!(vr["agent"]["explore"]["permission"]["subagent"], "deny");
        assert_eq!(vr["agent"]["explore"]["permission"]["webfetch"], "deny");
    }

    #[test]
    fn slash_commands() {
        let l = commands("opencode", &json!({"availableCommands":[{"name":"review","description":"review changes","input":{"hint":"branch"}},{"name":"compact","description":"Compact the session"},{"description":"no name"}]}));
        assert_eq!((l.len(), l[0].hint.as_deref(), l[1].hint.clone()), (2, Some("branch"), None));
        assert_eq!(command_in("/review main", &l), Some("review"));
        assert_eq!(command_in("/reviews", &l), None);
        assert_eq!(command_in(" /review", &l), None);
        assert_eq!(command_in("/", &l), None);
    }

    #[test]
    fn reads_options_and_errors() {
        let cfg = json!([{"id":"model","currentValue":"a","options":[{"group":"x","options":[{"value":"a"},{"value":"b"}]}]},{"id":"mode","currentValue":"build","options":[{"value":"build"}]}]);
        assert_eq!(option(&cfg, "model"), Some(("a".into(), vec!["a".into(), "b".into()])));
        assert_eq!(option(&cfg, "effort"), None);
        assert!(rpc_error("antigravity", &json!({"code":-32000,"message":"Authentication required"})).contains("signed out"));
        assert_eq!(rpc_error("opencode", &json!({"message":"Internal error","data":{"message":"rate limited"}})), "OpenCode: Internal error: rate limited");
        assert!(explain("opencode", "FreeUsageLimitError: too many requests").contains("its free limit"));
    }

    #[test]
    fn antigravity_acp_args_and_config_hash() {
        let def = AgyAcpOptions::default();
        assert!(def.include_default_customizations && def.gemini_dir.is_none() && !def.disable_telemetry);
        assert_eq!(acp_args("opencode", "", &def), ["acp"]);
        assert_eq!(acp_args("antigravity", "s.json", &def), ["--no-server", "--settings", "s.json", "acp"]);

        let custom = AgyAcpOptions {
            include_default_customizations: false,
            gemini_dir: Some(PathBuf::from("/tmp/gemini")),
            disable_telemetry: true,
        };
        assert_eq!(
            acp_args("antigravity", "s.json", &custom),
            [
                "--no-server",
                "--settings",
                "s.json",
                "acp",
                "--include-default-customizations=false",
                "--gemini-dir",
                "/tmp/gemini",
                "--disable-telemetry",
            ]
        );
        assert_eq!(acp_args("opencode", "s.json", &custom), ["acp"]);

        let h_def = agy_config_hash("s.json", &def);
        let h_custom = agy_config_hash("s.json", &custom);
        let h_settings = agy_config_hash("other.json", &def);
        assert_ne!(h_def, 0);
        assert_ne!(h_def, h_custom);
        assert_ne!(h_def, h_settings);
        assert_eq!(h_custom, agy_config_hash("s.json", &custom));
    }
}
