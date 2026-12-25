//! Turns: one message to an AI and its streamed reply. Chooses the engine, builds the prompt, saves the result.
mod acp;
pub mod apis;
mod claude;
mod codex;
mod job;
mod jsonc;
#[cfg(test)]
mod live_test;
mod models;
mod print;
pub(crate) mod proc;
mod project_agents;
mod project_rules;
mod prompt;
mod rules;
mod sink;

use crate::store::{self, Access, Attachment, Capabilities, Message, Native, Part, PermissionRule, Session, Space, Tokens, UsageRecord};
use crate::workspace::{blocking, check_in_project, lock, now_ms};
use crate::{checkpoint, control, extend, vault};
use acp::{Client, In, SlashCommand, Wants};
use models::{Model, ProviderStatus, Quota};
use serde::Serialize;
use serde_json::{json, Value};
use rules::{Case, Verdict};
use sink::Sink;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot, watch, OnceCell};
use vision_core::parse;

pub const PROVIDERS: [&str; 4] = ["antigravity", "opencode", "claude", "codex"];

// ---------- shared state ----------

static APP: OnceLock<AppHandle> = OnceLock::new();

fn emit<T: Serialize + ?Sized>(event: &str, payload: &T) {
    #[cfg(test)]
    live_test::record(event, serde_json::to_value(payload).unwrap_or_default());
    if let Some(app) = APP.get() {
        let _ = app.emit(event, payload);
    }
}

#[cfg(test)]
pub use live_test::test_data_dir;

struct Turn {
    message: String,
    cancel: watch::Sender<bool>,
    live: Arc<Mutex<Message>>,
    ended: watch::Receiver<bool>,
}

/// The replies being written in each chat, oldest first. One at most, unless the user allows more.
static TURNS: Mutex<Option<HashMap<String, Vec<Turn>>>> = Mutex::new(None);

fn turns<R>(f: impl FnOnce(&mut HashMap<String, Vec<Turn>>) -> R) -> R {
    f(lock(&TURNS).get_or_insert_with(Default::default))
}

/// Marks a chat as busy; it is free again when this goes away, whatever happened.
struct Busy {
    session: String,
    message: String,
    ended: watch::Sender<bool>,
}

impl Drop for Busy {
    fn drop(&mut self) {
        let last = turns(|t| {
            let Some(l) = t.get_mut(&self.session) else { return true };
            l.retain(|x| x.message != self.message);
            let none = l.is_empty();
            if none {
                t.remove(&self.session);
            }
            none
        });
        if let Some(app) = APP.get().filter(|_| last) {
            control::turn_over(app, &self.session);
        }
        let _ = self.ended.send(true);
    }
}

/// The replies being written right now in this chat.
pub fn live_messages(session: &str) -> Vec<Message> {
    let live: Vec<_> = turns(|t| t.get(session).into_iter().flatten().map(|t| t.live.clone()).collect());
    live.iter().map(|m| lock(m).clone()).collect()
}

/// The newest of them, if any.
pub fn live_message(session: &str) -> Option<Message> {
    live_messages(session).pop()
}

pub fn brand_of(key: &str) -> Option<String> {
    models::find(key).map(|m| m.brand)
}

type Slot = tokio::sync::Mutex<Option<Arc<Client>>>;
static OPENCODE: Slot = Slot::const_new(None);
static ANTIGRAVITY: Slot = Slot::const_new(None);

fn slot(provider: &str) -> (&'static str, &'static Slot) {
    if provider == "antigravity" { ("antigravity", &ANTIGRAVITY) } else { ("opencode", &OPENCODE) }
}

/// The running engine, started when needed. Callers arriving together share one start.
async fn client(provider: &str) -> Result<Arc<Client>, String> {
    let (name, slot) = slot(provider);
    let mut s = slot.lock().await;
    if let Some(c) = s.as_ref().filter(|c| c.alive()) {
        return Ok(c.clone());
    }
    let c = Client::start(name).await?;
    *s = Some(c.clone());
    Ok(c)
}

/// The running OpenCode engine matching `want_config`. Reuses an alive match, stops an idle mismatch,
/// and leaves busy old clients intact for active turns while starting a new one.
async fn client_opencode(want_config: &str) -> Result<Arc<Client>, String> {
    let want_hash = prompt::hash(want_config);
    let mut s = OPENCODE.lock().await;
    if let Some(c) = s.as_ref().filter(|c| c.alive() && c.config_hash == want_hash) {
        return Ok(c.clone());
    }
    if s.as_ref().is_some_and(|c| c.idle()) {
        if let Some(old) = s.take() {
            old.stop();
        }
    }
    let c = Client::start_opencode(want_config).await?;
    *s = Some(c.clone());
    Ok(c)
}

/// Stops an engine nobody is using.
async fn stop_idle(provider: &str) {
    if provider == "claude" {
        return claude::stop_all();
    }
    if provider == "codex" {
        return codex::stop_all();
    }
    let mut s = slot(provider).1.lock().await;
    if s.as_ref().is_some_and(|c| c.idle()) {
        if let Some(c) = s.take() {
            c.stop();
        }
    }
}

fn crashed(provider: &str) -> String {
    format!("{} stopped unexpectedly. Send your message again to restart it.", proc::name(provider))
}

// ---------- an empty OpenCode chat opened ahead of time ----------

static SPARE: Mutex<Option<(std::sync::Weak<Client>, String)>> = Mutex::new(None);
static WARMING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn spare_file() -> PathBuf {
    crate::paths::data_dir().join("engine").join("spare-opencode.txt")
}

/// Opening a session is the slow part of a first reply. The id is kept on disk so an unused one is
/// used again next time instead of piling up in OpenCode's history.
async fn warm_opencode() -> Result<(), String> {
    let _one = WARMING.lock().await;
    let cfg = acp::opencode_config(None, &[], true, store::settings().capabilities.web_search, &acp::prompt_dir())?;
    let c = client_opencode(&cfg).await?;
    if lock(&SPARE).as_ref().is_some_and(|(w, _)| w.upgrade().is_some_and(|x| Arc::ptr_eq(&x, &c))) {
        return Ok(());
    }
    let old = std::fs::read_to_string(spare_file()).ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let (id, _) = c.open(old.as_deref(), &proc::scratch(), &json!([])).await?;
    let _ = std::fs::write(spare_file(), &id);
    learn_commands(c.clone(), id.clone(), proc::scratch());
    *lock(&SPARE) = Some((Arc::downgrade(&c), id));
    Ok(())
}

fn take_spare(c: &Arc<Client>) -> Option<String> {
    let (w, id) = lock(&SPARE).take()?;
    let _ = std::fs::remove_file(spare_file());
    w.upgrade().filter(|x| Arc::ptr_eq(x, c)).map(|_| id)
}

/// The Antigravity model a new chat most likely uses.
fn warm_slug() -> Option<String> {
    let known = models::known();
    let of = |k: &str| known.iter().find(|m| m.key == k && m.provider == "antigravity");
    let set = store::settings().default_model_chat;
    let recent = || store::list_sessions().into_iter().filter(|s| s.space == Space::Chat).find_map(|s| Some((of(s.model_key.as_deref()?)?, s.effort)));
    let (m, effort) = set.as_deref().and_then(of).map(|m| (m, None)).or_else(recent).or_else(|| known.iter().find(|m| m.provider == "antigravity" && m.brand == "gemini").map(|m| (m, None)))?;
    Some(slug(m, effort.as_deref()))
}

/// An engine nobody talked to for this long is stopped: each holds 100 to 200 MB. Its chats are picked up again later.
const IDLE_MS: i64 = 2 * 60_000;

/// The user started typing: get that AI ready, so that only the one in use costs memory.
#[tauri::command]
pub async fn engine_warm(provider: String, space: Space) -> Result<(), String> {
    let provider = known_provider(&provider)?;
    if !models::enabled(provider) || proc::exe(provider).is_none() {
        return Ok(());
    }
    match (provider, space) {
        ("antigravity", Space::Chat) => {
            if let Some(s) = warm_slug() {
                blocking(move || {
                    print::warm(&s, store::settings().capabilities.web_search);
                    Ok(())
                })
                .await?;
            }
            Ok(())
        }
        // In Code its settings depend on the chosen agent, so it starts with the message.
        ("opencode", Space::Chat) => warm_opencode().await.map(|_| ()),
        _ => Ok(()),
    }
}

/// Starts background work once. Safe to call often.
pub fn boot(app: &AppHandle) {
    if APP.set(app.clone()).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async {
        let _ = blocking(|| {
            store::close_interrupted();
            Ok(())
        })
        .await;
        tokio::time::sleep(Duration::from_millis(600)).await;
        models::check_all(60_000).await;
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            print::sweep();
            claude::sweep();
            codex::sweep();
            for p in ["antigravity", "opencode"] {
                let old = slot(p).1.lock().await.as_ref().is_some_and(|c| now_ms() - c.last_used.load(SeqCst) > IDLE_MS);
                if old && !(p == "antigravity" && blocking(|| Ok(crate::helpers::swarm_active())).await.unwrap_or(false)) {
                    stop_idle(p).await;
                }
            }
        }
    });
}

// ---------- providers and models ----------

fn known_provider(id: &str) -> Result<&'static str, String> {
    PROVIDERS.iter().find(|p| **p == id).copied().ok_or_else(|| "Conjunct doesn't know that AI.".into())
}

#[tauri::command]
pub async fn providers_status(app: AppHandle, refresh: Option<bool>) -> Result<Vec<ProviderStatus>, String> {
    boot(&app);
    if refresh.unwrap_or(false) {
        models::check_all(2_000).await;
    }
    Ok(models::statuses())
}

/// Called after the user switches a provider on or off.
pub fn providers_changed() {
    emit("vc:providers", &models::statuses());
    emit("vc:models", &models::known());
    tauri::async_runtime::spawn(async {
        for p in PROVIDERS {
            if models::enabled(p) {
                models::check(p, 10 * 60_000).await;
            } else {
                stop_idle(p).await;
            }
        }
    });
}

#[tauri::command]
pub async fn provider_set_enabled(id: String, enabled: bool) -> Result<(), String> {
    known_provider(&id)?;
    blocking(move || {
        let mut off = store::settings().disabled_providers;
        off.retain(|p| *p != id);
        if !enabled {
            off.push(id);
        }
        store::patch_settings(&json!({"disabledProviders": off}))
    })
    .await?;
    providers_changed();
    Ok(())
}

/// Runs the company's own installer in a window the user can follow. Only ever started by their click.
#[tauri::command]
pub async fn provider_install(id: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let provider = known_provider(&id)?;
    let url = proc::installer(provider).ok_or_else(|| format!("{} has its own download page.", proc::name(provider)))?;
    if proc::exe(provider).is_none() {
        let name = proc::name(provider);
        let script = format!(
            "$Host.UI.RawUI.WindowTitle='Installing {name}'; Write-Host 'Installing {name} from {url}'; Write-Host 'This can take a few minutes. The window closes by itself when it is done.'; try {{ Invoke-RestMethod '{url}' | Invoke-Expression }} catch {{ Write-Host $_ -ForegroundColor Red; Read-Host 'It did not work. Press Enter to close' }}"
        );
        const NEW_CONSOLE: u32 = 0x10;
        let mut child = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .current_dir(proc::scratch())
            .creation_flags(NEW_CONSOLE)
            .spawn()
            .map_err(|e| format!("Couldn't open the installer: {}", crate::workspace::io_reason(&e)))?;
        tauri::async_runtime::spawn(async move {
            let _ = blocking(move || child.wait().map_err(|e| e.to_string())).await;
            models::forget_checks();
            models::check(provider, 0).await;
        });
    }
    Ok(())
}

/// Opens the AI's own sign-in in a console window. We never see the password or code.
#[tauri::command]
pub async fn provider_login(id: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let provider = known_provider(&id)?;
    let exe = proc::need(provider)?;
    let args: &[&str] = match provider {
        "antigravity" => &["login"],
        "claude" => &["auth", "login", "--claudeai"],
        "codex" => &["login"],
        _ => &["auth", "login"],
    };
    const NEW_CONSOLE: u32 = 0x10;
    let mut start = std::process::Command::new(exe);
    if provider == "claude" {
        claude::clean(&mut start);
    }
    if provider == "codex" {
        codex::clean(&mut start);
    }
    let mut child = start.args(args).current_dir(proc::scratch()).creation_flags(NEW_CONSOLE).spawn().map_err(|e| format!("Couldn't open the sign-in window: {}", crate::workspace::io_reason(&e)))?;
    tauri::async_runtime::spawn(async move {
        let _ = blocking(move || child.wait().map_err(|e| e.to_string())).await;
        // Engines started before the sign-in still hold the old one.
        if provider == "antigravity" {
            print::stop_all();
        }
        stop_idle(provider).await;
        models::forget_checks();
        models::check(provider, 0).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn models_list(app: AppHandle, refresh: Option<bool>) -> Result<Vec<Model>, String> {
    boot(&app);
    if refresh.unwrap_or(false) {
        models::check_all(2_000).await;
    } else if models::known().is_empty() {
        // First launch: whichever engine answers first fills the list; the other follows by event.
        for p in PROVIDERS {
            if models::enabled(p) && !models::has_models(p) {
                models::check(p, 60_000).await;
                if models::has_models(p) {
                    break;
                }
            }
        }
    }
    Ok(models::known())
}

#[tauri::command]
pub async fn quota_get() -> Result<Vec<Quota>, String> {
    Ok(models::quota().await)
}

#[tauri::command]
pub async fn rules_list(app: AppHandle, project: String, provider: String) -> Result<project_rules::RulesReport, String> {
    let provider = known_provider(&provider)?;
    blocking(move || {
        let root = check_in_project(Path::new(&project))?;
        if !root.is_dir() {
            return Err(format!("{} is not a folder.", crate::workspace::show(&root)));
        }
        crate::workspace::ensure_watching(&app, &root);
        Ok(project_rules::discover(&root, provider))
    })
    .await
}

#[tauri::command]
pub async fn agents_list(app: AppHandle, project: String) -> Result<project_agents::AgentsReport, String> {
    blocking(move || {
        let root = check_in_project(Path::new(&project))?;
        if !root.is_dir() {
            return Err(format!("{} is not a folder.", crate::workspace::show(&root)));
        }
        crate::workspace::ensure_watching(&app, &root);
        Ok(project_agents::discover(&root).0)
    })
    .await
}

// ---------- slash commands ----------

/// Remembers what a session offers once the engine has announced it.
fn learn_commands(c: Arc<Client>, sid: String, folder: PathBuf) {
    tauri::async_runtime::spawn(async move {
        if let Some(l) = c.commands_of(&sid, 20_000).await {
            // The list often grows right after the first announcement.
            tokio::time::sleep(Duration::from_secs(4)).await;
            let l = c.commands_of(&sid, 0).await.unwrap_or(l);
            models::learn_commands(c.provider, &folder.to_string_lossy(), l);
        }
    });
}

/// The engine's own commands. Antigravity's chat engine runs none of its commands, so Chat has none for it.
#[tauri::command]
pub async fn commands_list(provider: String, project: Option<String>) -> Result<Vec<SlashCommand>, String> {
    let provider = known_provider(&provider)?;
    let project = project.filter(|p| !p.trim().is_empty());
    if !models::enabled(provider) || proc::exe(provider).is_none() || provider == "codex" || (provider != "opencode" && project.is_none()) {
        return Ok(vec![]);
    }
    let folder = match project {
        Some(p) => blocking(move || check_in_project(Path::new(&p))).await?,
        None => proc::scratch(),
    };
    let key = folder.to_string_lossy().into_owned();
    if let Some(l) = models::commands(provider, &key) {
        return Ok(l);
    }
    // One look at a time, and the second caller finds the answer of the first.
    static LOOK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = LOOK.lock().await;
    if let Some(l) = models::commands(provider, &key) {
        return Ok(l);
    }
    if provider == "claude" {
        let l = claude::commands_in(&folder).await?;
        models::learn_commands(provider, &key, l.clone());
        return Ok(l);
    }
    let c = client(provider).await?;
    let (sid, _) = c.open(None, &folder, &json!([])).await?;
    let mut l = c.commands_of(&sid, 15_000).await;
    if l.is_some() {
        tokio::time::sleep(Duration::from_secs(2)).await;
        l = c.commands_of(&sid, 0).await;
    }
    c.delete(&sid).await;
    let l = l.unwrap_or_default();
    if !l.is_empty() {
        models::learn_commands(provider, &key, l.clone());
    }
    Ok(l)
}

// ---------- choosing an engine ----------

#[derive(Debug, Clone, Copy, PartialEq)]
enum Route {
    /// Long-lived ACP engine.
    Acp { mode: &'static str },
    /// Antigravity's print mode, which can't change anything.
    Print { can_read: bool },
    /// The official Claude Code program.
    Claude(claude::Level),
    /// The official Codex program.
    Codex(claude::Level),
}

fn route(provider: &str, space: Space, access: Access) -> Route {
    match (provider, space, access) {
        ("claude", Space::Chat, _) => Route::Claude(claude::Level::Chat),
        ("claude", _, Access::Read) => Route::Claude(claude::Level::Read),
        ("claude", ..) => Route::Claude(claude::Level::Code),
        ("codex", Space::Chat, _) => Route::Codex(claude::Level::Chat),
        ("codex", _, Access::Read) => Route::Codex(claude::Level::Read),
        ("codex", ..) => Route::Codex(claude::Level::Code),
        ("antigravity", Space::Chat, _) => Route::Print { can_read: false },
        ("antigravity", Space::Code, Access::Read) => Route::Print { can_read: true },
        // Never its own "accept edits" mode: our mode and rules decide about every request.
        ("antigravity", ..) => Route::Acp { mode: "default" },
        (_, Space::Chat, _) => Route::Acp { mode: "vision-chat" },
        (_, _, Access::Read) => Route::Acp { mode: "vision-read" },
        _ => Route::Acp { mode: "vision-code" },
    }
}

/// OpenCode has a separate agent without the web; Antigravity has no such mode.
fn mode_name(mode: &str, web: bool) -> String {
    if web || !mode.starts_with("vision-") { mode.into() } else { format!("{mode}{}", acp::OFFLINE) }
}

fn slug(m: &Model, effort: Option<&str>) -> String {
    match effort.filter(|e| m.efforts.iter().any(|x| x == e)).or(m.default_effort.as_deref()) {
        Some(e) if !m.efforts.is_empty() => format!("{}-{e}", m.id),
        _ => m.id.clone(),
    }
}

/// Tool servers for a session. They are fixed when it opens.
fn servers(space: Space, caps: Capabilities, all: impl FnOnce() -> Value) -> Value {
    if space == Space::Chat || !caps.mcp { json!([]) } else { all() }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
struct Choice {
    id: String,
    name: String,
    kind: String,
}

/// Adds our own browser tools where this chat may use them. Kept out of the comparison with earlier turns, as their secret changes with every start of the app.
async fn with_browser(job: &Job, mcp: Value) -> Value {
    let m = &job.session.meta;
    let Some(app) = APP.get().filter(|_| control::allowed(m.space, m.access, job.caps.browser_control)) else { return mcp };
    let (app, id) = (app.clone(), m.id.clone());
    let own = blocking(move || control::server(&app, &id)).await;
    let mut l = mcp.as_array().cloned().unwrap_or_default();
    l.extend(own);
    json!(l)
}

/// Is an AI answering in this chat right now?
pub fn answering(session_id: &str) -> bool {
    turns(|t| t.contains_key(session_id))
}

/// Asks the user to let an AI use the browser, for when its own program did not ask. False without a clear yes.
pub async fn ask_browser(session_id: &str, tool: &str, args: &Value) -> bool {
    let Some(message) = turns(|t| t.get(session_id).and_then(|l| l.last()).map(|t| t.message.clone())) else { return false };
    let request = store::new_id();
    let options = [("once", "Allow once", "allow_once"), (BROWSER, "Allow in this chat", "allow_always"), ("no", "Deny", "reject_once")].map(|(id, name, kind)| Choice { id: id.into(), name: name.into(), kind: kind.into() });
    let tool = json!({"id":request,"title":format!("Browser: {tool}"),"kind":"other","status":"pending","input":args.as_object().filter(|a| !a.is_empty()).map(|_| args.to_string()),"paths":[]});
    let (reply, answer) = oneshot::channel();
    asks(|a| a.insert(request.clone(), Ask { session: session_id.into(), message: message.clone(), options: options.iter().map(|o| o.id.clone()).collect(), always: None, reply }));
    emit("vc:turn", &json!({"sessionId":session_id,"messageId":message,"type":"permission","request":{"requestId":request,"sessionId":session_id,"messageId":message,"tool":tool,"options":options}}));
    let choice = tokio::time::timeout(Duration::from_secs(600), answer).await.ok().and_then(Result::ok);
    asks(|a| a.remove(&request));
    emit("vc:turn", &json!({"sessionId":session_id,"messageId":message,"type":"permissionClosed","requestId":request}));
    if choice.as_deref() == Some(BROWSER) {
        control::grant(session_id, true);
    }
    matches!(choice.as_deref(), Some("once" | BROWSER)) && answering(session_id)
}

fn choices(params: &Value) -> Vec<Choice> {
    let s = |v: &Value, k: &str| v[k].as_str().unwrap_or_default().to_owned();
    params["options"].as_array().into_iter().flatten().map(|o| Choice { id: s(o, "optionId"), name: s(o, "name"), kind: s(o, "kind") }).filter(|c| !c.id.is_empty()).collect()
}

/// Only answers for this one time: our own rules are the only lasting ones.
fn pick<'a>(l: &'a [Choice], kind: &str) -> Option<&'a str> {
    l.iter().find(|c| c.kind == kind).map(|c| c.id.as_str())
}

/// Our own answer for "Always allow".
const ALWAYS: &str = "vc:always";
/// Browser tools: allowed for the rest of the chat.
const BROWSER: &str = "vc:browser";

/// What the user can choose from.
fn offer(l: &[Choice], always: bool) -> Vec<Choice> {
    let mut l: Vec<Choice> = l.iter().filter(|c| matches!(c.kind.as_str(), "allow_once" | "reject_once")).cloned().collect();
    if always {
        l.insert(1.min(l.len()), Choice { id: ALWAYS.into(), name: "Always allow".into(), kind: "allow_always".into() });
    }
    l
}

struct Ask {
    session: String,
    message: String,
    options: Vec<String>,
    /// For "Always allow": the rule to save and the engine's own one-time answer.
    always: Option<(PermissionRule, String)>,
    reply: oneshot::Sender<String>,
}

static ASKS: Mutex<Option<HashMap<String, Ask>>> = Mutex::new(None);

fn asks<R>(f: impl FnOnce(&mut HashMap<String, Ask>) -> R) -> R {
    f(lock(&ASKS).get_or_insert_with(Default::default))
}

/// Is this chat waiting for the user to allow something?
#[allow(dead_code)] // for automation.rs
pub fn pending_permission(session_id: &str) -> bool {
    asks(|a| a.values().any(|x| x.session == session_id))
}

#[tauri::command]
pub async fn permission_reply(request_id: String, option_id: String) -> Result<(), String> {
    const GONE: &str = "That request is no longer waiting for an answer.";
    let (valid, always) = asks(|a| a.get(&request_id).map(|x| (x.options.contains(&option_id), x.always.clone()))).ok_or(GONE)?;
    if !valid {
        return Err("That is not one of the choices.".into());
    }
    let mut answer = option_id;
    if answer == ALWAYS {
        let (rule, once) = always.ok_or("This can only be allowed once.")?;
        // Saved before we answer, so the window sees it and the next request already follows it.
        blocking(move || store::add_rule(rule)).await?;
        answer = once;
    }
    let x = asks(|a| a.remove(&request_id)).ok_or(GONE)?;
    let _ = x.reply.send(answer);
    Ok(())
}

// ---------- a turn ----------

struct Job {
    session: Session,
    model: Model,
    effort: Option<String>,
    route: Route,
    caps: Capabilities,
    cwd: PathBuf,
    agent: Option<project_agents::ResolvedAgent>,
    all_agent_ids: Vec<String>,
    text: String,
    files: String,
    images: Vec<Value>,
    user: Message,
    reply: Message,
    /// Another reply is still being written in this chat: this one starts on its own and leaves no engine state behind.
    extra: bool,
    /// First-message title we made up ourselves, which the AI may improve.
    auto_title: Option<String>,
    /// The restore point of this turn, made just before the first change. `None` inside: switched off or it failed.
    saved: Arc<OnceCell<Option<String>>>,
}

impl Job {
    /// What the engine programs of this turn are kept under; one that runs next to another needs its own.
    fn engine_key(&self) -> String {
        if self.extra { format!("{}.{}", self.session.meta.id, self.reply.id) } else { self.session.meta.id.clone() }
    }
}

/// Saves the project before something is about to change it, once per turn. Scanning a big project takes
/// minutes, so a turn that only talks or reads must never get here.
async fn save_point(job: &Job) {
    let m = &job.session.meta;
    let on = job.caps.checkpoints && m.space == Space::Code;
    let (cell, a, b, label, cwd) = (job.saved.clone(), m.id.clone(), job.reply.id.clone(), store::clip(&job.text, 80), job.cwd.clone());
    // On its own, so that stopping the turn half-way can't leave a restore point nobody knows about.
    let _ = tauri::async_runtime::spawn(async move {
        cell.get_or_init(|| async move { if on { blocking(move || Ok(checkpoint::before_turn(&a, &b, &label, &cwd))).await.ok().flatten() } else { None } }).await;
    })
    .await;
}

#[derive(Serialize)]
pub struct Started {
    user: Message,
    assistant: Message,
}

fn working_folder(s: &Session) -> Result<PathBuf, String> {
    if s.meta.space == Space::Chat {
        return Ok(proc::scratch());
    }
    let p = match (&s.meta.worktree, &s.meta.project) {
        (Some(w), _) => &w.path,
        (None, Some(p)) => p,
        _ => return Err("This chat has no project folder. Open one first.".into()),
    };
    if !Path::new(p).is_dir() {
        return Err(if s.meta.worktree.is_some() { "This chat's separate copy of the project was removed, so the AI has nowhere to work. Start a new chat.".into() } else { format!("The folder {p} no longer exists.") });
    }
    check_in_project(Path::new(p))
}

fn resolve_opencode_agent(
    session: &mut Session,
    cwd: &Path,
    global_override: Option<&Path>,
) -> Result<(Option<project_agents::ResolvedAgent>, Vec<String>), String> {
    let (report, resolved, all_ids) = match global_override {
        Some(g) => project_agents::discover_with_global(cwd, Some(g)),
        None => project_agents::discover(cwd),
    };
    if session.meta.space != Space::Code {
        return Ok((None, all_ids));
    }
    let selected = match session.meta.agent.as_deref() {
        Some(id) => {
            let hit = resolved
                .iter()
                .find(|a| !a.is_subagent && a.id == id)
                .or_else(|| resolved.iter().find(|a| !a.is_subagent && a.id.eq_ignore_ascii_case(id)))
                .cloned();
            if hit.is_none() {
                session.meta.agent = None;
                store::update_session(&session.meta.id, |s| {
                    s.meta.agent = None;
                    Ok(())
                })?;
            }
            hit
        }
        None => None,
    };
    // Nothing picked: the one the folder's own settings start with.
    let selected = selected.or_else(|| report.default_agent.and_then(|d| resolved.iter().find(|a| !a.is_subagent && a.id == d).cloned()));
    Ok((selected, all_ids))
}

fn prepare(session_id: &str, text: String, attachments: Vec<Attachment>, model_key: &str, effort: Option<String>) -> Result<Job, String> {
    if text.trim().is_empty() && attachments.is_empty() {
        return Err("Write a message first.".into());
    }
    let mut session = store::load_session(session_id)?;
    if let Some(main) = session.meta.partner_of.as_deref().and_then(store::session_meta) {
        // The second AI of a pair works towards the same goal, and never changes files.
        session.meta.goal = main.goal;
        session.meta.preset = main.preset;
        if session.meta.space == Space::Code {
            session.meta.access = Access::Read;
        }
    }
    let model = models::find(model_key).ok_or("That model is not available. Pick another one.")?;
    let name = proc::name(&model.provider);
    if !models::enabled(&model.provider) {
        return Err(format!("{name} is switched off. Turn it on in Connections."));
    }
    proc::need(&model.provider)?;
    apis::within_cap(&model.id)?;
    let cwd = working_folder(&session)?;
    let route = route(&model.provider, session.meta.space, session.meta.access);
    if attachments.iter().any(|a| a.kind == "image") {
        if matches!(route, Route::Print { .. }) {
            return Err("Antigravity can't look at pictures in Chat or in read-only mode. Pick an OpenCode model that sees pictures, or use Antigravity in Code.".into());
        }
        if !model.vision {
            return Err(format!("{} can't look at pictures. Pick a model that can, or remove the picture.", model.name));
        }
    }
    let (agent, all_agent_ids) = if model.provider == "opencode" {
        resolve_opencode_agent(&mut session, &cwd, None)?
    } else {
        (None, Vec::new())
    };
    let effort = effort.filter(|e| model.efforts.contains(e)).or_else(|| model.default_effort.clone());
    let now = now_ms();
    let user = Message { id: store::new_id(), role: "user".into(), created_at: now, parts: vec![Part::Text { text: text.clone() }], attachments: Some(attachments.clone()).filter(|a| !a.is_empty()), ..Default::default() };
    let reply = Message {
        id: store::new_id(),
        role: "assistant".into(),
        created_at: now + 1,
        model_key: Some(model.key.clone()),
        model_name: Some(model.name.clone()),
        brand: Some(model.brand.clone()),
        effort: effort.clone(),
        status: Some("streaming".into()),
        ..Default::default()
    };
    Ok(Job { files: prompt::text_files(&attachments)?, images: prompt::image_blocks(&attachments)?, caps: store::settings().capabilities, session, model, effort, route, cwd, agent, all_agent_ids, text, user, reply, extra: false, auto_title: None, saved: Default::default() })
}

fn first_title(text: &str, files: &[Attachment]) -> String {
    let t = store::clip(text.trim().lines().next().unwrap_or_default(), 60);
    if t.is_empty() { files.first().map(|f| store::clip(&f.name, 60)).unwrap_or_default() } else { t }
}

/// Takes a place among the replies a chat may have at the same time, and says how many were running already. None: the chat is full.
fn claim(running: &mut Vec<Turn>, turn: Turn, most: usize) -> Option<usize> {
    let n = running.len();
    (n < most.max(1)).then(|| running.push(turn)).map(|()| n)
}

async fn begin(session_id: &str, text: String, attachments: Vec<Attachment>, model_key: &str, effort: Option<String>) -> Result<(Message, Message), String> {
    let (sid, key) = (session_id.to_owned(), model_key.to_owned());
    launch(blocking(move || prepare(&sid, text, attachments, &key, effort)).await?).await
}

async fn launch(mut job: Job) -> Result<(Message, Message), String> {
    let session_id = &job.session.meta.id.clone();
    let (cancel, cancelled) = watch::channel(false);
    let (ended_tx, ended) = watch::channel(false);
    let live = Arc::new(Mutex::new(job.reply.clone()));
    let most = store::settings().max_concurrent_requests as usize;
    let turn = Turn { message: job.reply.id.clone(), cancel, live: live.clone(), ended };
    let Some(running) = turns(|t| claim(t.entry(session_id.clone()).or_default(), turn, most)) else {
        return Err("The AI is still answering in this chat. Stop it or wait until it's done.".into());
    };
    let busy = Busy { session: session_id.clone(), message: job.reply.id.clone(), ended: ended_tx };
    job.extra = running > 0;
    let job = blocking(move || {
        let (s, title) = store::update_session(&job.session.meta.id, |s| {
            let first = s.meta.title.is_empty().then(|| first_title(&job.text, job.user.attachments.as_deref().unwrap_or_default()));
            if let Some(t) = &first {
                s.meta.title = t.clone();
            }
            s.meta.model_key = Some(job.model.key.clone());
            s.meta.brand = Some(job.model.brand.clone());
            s.meta.effort = job.effort.clone();
            s.meta.updated_at = now_ms();
            s.reverted = None;
            s.messages.push(job.user.clone());
            s.messages.push(job.reply.clone());
            Ok(first)
        })?;
        // What a second AI takes over from the first chat is not in its own file.
        let (goal, preset) = (job.session.meta.goal.take(), job.session.meta.preset.take());
        job.session = s;
        (job.session.meta.goal, job.session.meta.preset) = (goal, preset);
        job.auto_title = title;
        Ok(job)
    })
    .await?;
    if let Some(t) = &job.auto_title {
        emit("vc:turn", &json!({"sessionId":session_id,"messageId":job.reply.id,"type":"title","title":t}));
    }
    let started = (job.user.clone(), job.reply.clone());
    tauri::async_runtime::spawn(run(job, live, cancelled, busy));
    Ok(started)
}

/// Sends a message without the window. The returned messages are the user's and the still empty reply.
#[allow(dead_code)] // for automation.rs
pub async fn start_turn(app: &AppHandle, session_id: &str, text: String, attachments: Vec<Attachment>, model_key: &str, effort: Option<String>) -> Result<(Message, Message), String> {
    boot(app);
    begin(session_id, text, attachments, model_key, effort).await
}

/// Waits for the running reply and returns it in its final form; without one, the last reply in the chat.
#[allow(dead_code)] // for automation.rs
pub async fn wait_turn(session_id: &str) -> Option<Message> {
    if let Some((mut ended, live)) = turns(|t| t.get(session_id).and_then(|l| l.last()).map(|t| (t.ended.clone(), t.live.clone()))) {
        let _ = ended.wait_for(|e| *e).await;
        let m = lock(&live).clone();
        return Some(m);
    }
    let id = session_id.to_owned();
    blocking(move || Ok(store::load_session(&id)?.messages.into_iter().rev().find(|m| m.role == "assistant"))).await.ok().flatten()
}

pub async fn cancel_turn(session_id: &str) -> Result<(), String> {
    turns(|t| {
        for x in t.get(session_id).into_iter().flatten() {
            let _ = x.cancel.send(true);
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn turn_start(app: AppHandle, session_id: String, text: String, attachments: Vec<Attachment>, model_key: String, effort: Option<String>) -> Result<Started, String> {
    let (user, assistant) = start_turn(&app, &session_id, text, attachments, &model_key, effort).await?;
    Ok(Started { user, assistant })
}

#[tauri::command]
pub async fn turn_cancel(session_id: String) -> Result<(), String> {
    cancel_turn(&session_id).await
}

/// Stops any reply in this chat and lets go of its engine process.
pub async fn release(session: &str) {
    if live_message(session).is_some() {
        let _ = cancel_turn(session).await;
        let all_over = async {
            while live_message(session).is_some() {
                wait_turn(session).await;
            }
        };
        let _ = tokio::time::timeout(Duration::from_secs(6), all_over).await;
    }
    print::forget(session);
    claude::forget(session);
    codex::forget(session);
}

/// What a finished engine call leaves behind.
#[derive(Default)]
struct Outcome {
    tokens: Option<Tokens>,
    native: Option<Native>,
    /// The engine skipped earlier messages this time (a slash command), so they are still owed.
    owes: bool,
    declined: bool,
}

fn native_key(job: &Job) -> &'static str {
    match (job.route, job.model.provider.as_str()) {
        (Route::Print { .. }, _) => "antigravity-print",
        (Route::Claude(_), _) => "claude",
        (Route::Codex(_), _) => "codex",
        (_, "antigravity") => "antigravity",
        _ => "opencode",
    }
}

async fn run(job: Job, live: Arc<Mutex<Message>>, mut cancelled: watch::Receiver<bool>, busy: Busy) {
    let started = Instant::now();
    let sid = job.session.meta.id.clone();
    let vault = job.session.meta.project.clone().filter(|_| store::settings().memory_enabled);
    let mut sink = Sink::new(&sid, live, vault, &job.model, job.auto_title.clone());
    // ACP engines are asked to stop and get a moment to do so; everything else is dropped at once.
    let grace = matches!(job.route, Route::Acp { .. });
    let mut stop = cancelled.clone();
    let result = tokio::select! {
        r = work(&job, &mut sink, &mut stop) => r.map(Some),
        _ = async {
            stopped(&mut cancelled).await;
            if grace {
                tokio::time::sleep(Duration::from_millis(1500)).await;
            }
        } => Ok(None),
    };
    asks(|a| a.retain(|_, x| x.message != job.reply.id));
    let was_cancelled = *cancelled.borrow();
    sink.finish().await;

    let (outcome, mut error) = match result {
        Ok(o) => (o.unwrap_or_default(), None),
        Err(e) => (Outcome::default(), Some(e)),
    };
    let mut m = sink.message();
    if !was_cancelled && error.is_none() && m.parts.iter().all(|p| matches!(p, Part::Thinking { .. })) {
        // Commands such as "compact" may finish without saying anything.
        if outcome.owes || job.text.starts_with('/') {
            m.parts.push(Part::Text { text: "Done.".into() });
        } else {
            error = Some(if outcome.declined { format!("{} declined to answer this.", job.model.name) } else { format!("{} sent an empty reply. Try again or pick another model.", job.model.name) });
        }
    }
    m.status = Some(if was_cancelled { "cancelled" } else if error.is_some() { "error" } else { "done" }.into());
    m.error = error.filter(|_| !was_cancelled);
    m.duration_ms = Some(started.elapsed().as_millis() as u64);
    m.tokens = outcome.tokens;
    m.cost = outcome.tokens.and_then(|t| apis::cost(&job.model.id, &t));
    store::stop_tools(&mut m);
    sink.set_message(m.clone());

    let done = m.status.as_deref() == Some("done");
    let (key, owes, native, last) = (native_key(&job), outcome.owes, outcome.native.filter(|_| m.error.is_none()), m.clone());
    let record = (done || m.tokens.is_some()).then(|| UsageRecord {
        t: now_ms(),
        session: sid.clone(),
        model_key: job.model.key.clone(),
        name: job.model.name.clone(),
        brand: job.model.brand.clone(),
        provider: job.model.provider.clone(),
        space: job.session.meta.space,
        tokens: m.tokens.unwrap_or_default(),
        ms: m.duration_ms.unwrap_or_default(),
        cost: m.cost,
    });
    let id = sid.clone();
    // Not the length at the end: a reply next to this one may have added messages this engine never saw.
    let (extra, known) = (job.extra, job.session.messages.len());
    let stored = blocking(move || {
        if let Some(r) = &record {
            if let Err(e) = store::record_usage(r) {
                eprintln!("engine: {e}");
            }
        }
        let (s, _) = store::update_session(&id, |s| {
            if let Some(x) = s.messages.iter_mut().find(|x| x.id == last.id) {
                *x = last.clone();
            }
            s.meta.updated_at = now_ms();
            match native {
                _ if extra => None,
                Some(n) => s.native.insert(key.into(), Native { seen: if owes { n.seen } else { known }, ..n }),
                // This engine may or may not have seen the message: start over next time.
                None => s.native.remove(key),
            };
            Ok(())
        })?;
        if let Some(app) = APP.get().filter(|_| last.status.as_deref() == Some("done")) {
            crate::artifacts::extract(app, &s, &last);
        }
        Ok(())
    })
    .await;
    if let Err(e) = stored {
        // Deleted while answering, or the drive is full: say so instead of losing it silently.
        let text = format!("This reply could not be saved: {e}");
        m.error = Some(m.error.map_or(text.clone(), |x| format!("{x} {text}")));
        sink.set_message(m.clone());
    }
    // Waits for one still being made; a turn that never needed one has nothing here.
    if let Some(c) = job.saved.get_or_init(|| async { None }).await.clone() {
        // Before the chat is free again: an undo must see everything this turn changed.
        let _ = blocking(move || {
            checkpoint::after_turn(&c);
            Ok(())
        })
        .await;
    }
    drop(busy);
    emit("vc:turn", &json!({"sessionId":sid,"messageId":m.id,"type":"end","message":m}));
    emit("vc:usage", &());
    if job.model.provider == "opencode" && job.session.meta.space == Space::Chat {
        let _ = warm_opencode().await;
    }
}

const PLAN: &str = "Answer questions normally. When asked for changes, don't try to make them: look at what matters and reply with a clear step-by-step plan that names the files and what changes in each, so the user can approve it and switch to a mode that may edit.";

/// How a page an AI made gets on screen. Read by `previews` in src/chat/preview.ts.
const SHOW: &str = "To show the user a web page you made or a dev server that is running, end your reply with a fenced block that has the language vision-preview and holds one line: the path of the .html file in the project, or the http://localhost address. Conjunct then opens it in Eye, its built-in browser, beside the chat. Never open pages with a command (start, Start-Process, Invoke-Item, explorer) or in Edge, Chrome or another browser, and don't ask the user to do so.";

/// How an AI asks the user to choose. Read by `questionsIn` in src/chat/logic/questions.ts.
const ASK: &str = "When you need the user to decide something before you can go on, don't write the choices as a list and don't use a question tool. End your reply with a fenced block that has the language vision-questions and holds JSON like {\"questions\":[{\"header\":\"Stack\",\"question\":\"Which stack should I use?\",\"multiple\":false,\"options\":[{\"label\":\"Plain HTML\",\"description\":\"No build step\",\"recommended\":true},{\"label\":\"React\",\"description\":\"For larger apps\"}]}]}. Conjunct shows it as cards to click, always adds a field for an own answer, and sends the answers as the next message. At most 4 questions with 2 to 5 short options each. Ask only what you can't sensibly decide yourself, and stop after the block.";

fn space_note(job: &Job) -> String {
    let note = limits_note(job);
    if job.session.meta.space == Space::Code && job.session.meta.access != Access::Read { [note.as_str(), SHOW, ASK].join("\n\n").trim().into() } else { [note.as_str(), ASK].join("\n\n").trim().into() }
}

fn limits_note(job: &Job) -> String {
    let web = if job.caps.web_search { "" } else { " Web search and opening web pages are switched off by the user; don't try them, also not through a command." };
    match job.route {
        Route::Print { can_read: false } => format!("This is a plain chat inside the Conjunct app, not a coding workspace. Files, commands, the browser and sub-agents are switched off here, so don't try them. Answer directly in Markdown.{web}"),
        Route::Print { can_read: true } => format!("You work inside the Conjunct app with read-only access to the project folder. You may look at files, but editing files and running commands are switched off. {PLAN}{web}"),
        Route::Claude(claude::Level::Code) => [web.trim(), &claude::local_notes(&job.cwd)].join("\n\n").trim().into(),
        Route::Claude(claude::Level::Read) => format!("You have read-only access to the project folder: editing files and running commands are switched off. {PLAN}{web}\n\n{}", claude::local_notes(&job.cwd)).trim().into(),
        Route::Acp { mode } if mode == "vision-read" || (job.session.meta.space == Space::Code && job.session.meta.access == Access::Read) => {
            format!("You have read-only access to the project folder: editing files and running commands are switched off. {PLAN}{web}")
        }
        Route::Codex(claude::Level::Read) => format!("You have read-only access to the project folder: editing files is switched off, and commands may only look at files. {PLAN}{web}"),
        Route::Acp { .. } | Route::Claude(_) | Route::Codex(_) => web.trim().into(),
    }
}

/// Everything the engine needs to know, for a session that has already seen `native.seen` messages.
/// The bool says whether the engine sees nothing but the user's words.
async fn compose(job: &Job, native: &mut Native) -> Result<(String, bool), String> {
    let set = store::settings();
    let (project, text, space, cwd, provider) = (
        job.session.meta.project.clone(),
        job.text.clone(),
        job.session.meta.space,
        job.cwd.clone(),
        job.model.provider.clone(),
    );
    let (memory_on, skills_on) = (set.memory_enabled, job.caps.skills);
    let (skills, skills_now, invoked_skills, memory, memory_parts, project_rules) = blocking(move || {
        let p = project.as_deref();
        let is_agy = provider == "antigravity";
        let (memory, memory_parts) = if memory_on {
            if is_agy {
                (String::new(), Some(vault::memory_parts(p.unwrap_or_default(), &text)))
            } else {
                (vault::memory_context(p.unwrap_or_default(), &text), None)
            }
        } else {
            (String::new(), None)
        };
        let (skills, skills_now, invoked_skills) = if skills_on {
            if is_agy {
                let bundle = extend::skills_context_for("antigravity", p, &text, true);
                (bundle.catalog, String::new(), bundle.invoked)
            } else {
                (extend::skills_context(p, ""), extend::skills_context(p, &text), Vec::new())
            }
        } else {
            (String::new(), String::new(), Vec::new())
        };
        let project_rules = if space == Space::Code {
            project_rules::unloaded_rules_text(&cwd, &provider)
        } else {
            String::new()
        };
        Ok((skills, skills_now, invoked_skills, memory, memory_parts, project_rules))
    })
    .await?;
    let (who, which) = (job.session.meta.persona.clone(), job.session.meta.preset.clone());
    let (persona, preset) = blocking(move || Ok((crate::personas::words(who.as_deref()), crate::library::preset_words(which.as_deref())))).await?;
    let ctx = prompt::Context {
        instructions: set.custom_instructions,
        goal: job.session.meta.goal.clone().unwrap_or_default(),
        persona,
        preset,
        skills,
        skills_now,
        invoked_skills,
        memory,
        memory_parts,
        memory_rule: memory_on && job.session.meta.project.is_some(),
        project_rules,
        space: space_note(job),
    };
    let head = prompt::preamble(&ctx, &mut native.sent);
    // The last two messages are this one and its empty reply.
    let before = &job.session.messages[..job.session.messages.len().saturating_sub(2)];
    let missed = before[unseen(before, native.seen)..].to_vec();
    let past = blocking(move || Ok(prompt::catch_up(&missed, prompt::CATCH_UP_MAX))).await?;
    let plain = head.is_empty() && past.is_empty() && job.files.is_empty();
    let text = if job.text.trim().is_empty() { "See what I attached." } else { &job.text };
    Ok((if plain { prompt::guard_slash(text) } else { format!("{head}{past}{}<vision-message>\n{text}\n</vision-message>", job.files) }, plain))
}

async fn work(job: &Job, sink: &mut Sink, stop: &mut watch::Receiver<bool>) -> Result<Outcome, String> {
    let known = job.session.native.get(native_key(job)).filter(|n| !job.extra && n.cwd == job.cwd.to_string_lossy()).cloned();
    let resumed = known.is_some();
    match attempt(job, sink, stop, known).await {
        // The engine lost our conversation: start a new one with the full transcript, once.
        Err(_) if resumed && sink.untouched() && !*stop.borrow() => attempt(job, sink, stop, None).await,
        r => r,
    }
}

async fn attempt(job: &Job, sink: &mut Sink, stop: &mut watch::Receiver<bool>, known: Option<Native>) -> Result<Outcome, String> {
    #[cfg(test)]
    if job.model.provider == tests::SCRIPT {
        return tests::script(job, sink, stop).await;
    }
    match job.route {
        Route::Acp { mode } => by_acp(job, sink, stop, known, mode).await,
        Route::Print { can_read } => by_print(job, sink, known, can_read).await,
        Route::Claude(level) => by_claude(job, sink, known, level).await,
        Route::Codex(level) => by_codex(job, sink, known, level).await,
    }
}

fn ticker() -> tokio::time::Interval {
    let mut t = tokio::time::interval(Duration::from_millis(30));
    t.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    t
}

async fn by_print(job: &Job, sink: &mut Sink, known: Option<Native>, can_read: bool) -> Result<Outcome, String> {
    let mut native = known.unwrap_or_else(|| Native { cwd: job.cwd.to_string_lossy().into_owned(), ..Default::default() });
    let (text, _) = compose(job, &mut native).await?;
    let setup = print::Setup { slug: slug(&job.model, job.effort.as_deref()), cwd: job.cwd.clone(), can_read, web: job.caps.web_search };
    let sid = &job.engine_key();
    let mut p = print::take(sid, setup, Some(native.id.as_str()).filter(|i| !i.is_empty()))?;
    let (tx, mut rx) = mpsc::unbounded_channel();
    let tokens = {
        let turn = p.turn(&text, &tx);
        tokio::pin!(turn);
        let mut tick = ticker();
        loop {
            tokio::select! {
                Some(e) = rx.recv() => sink.push(e).await,
                _ = tick.tick() => sink.tick().await,
                r = &mut turn => break r?,
            }
        }
    };
    while let Ok(e) = rx.try_recv() {
        sink.push(e).await;
    }
    native.id = p.conversation.clone().unwrap_or_default();
    let keep = !native.id.is_empty() && !job.extra;
    if keep {
        print::give_back(sid, p);
    }
    Ok(Outcome { tokens, native: keep.then_some(native), ..Default::default() })
}

async fn by_claude(job: &Job, sink: &mut Sink, known: Option<Native>, level: claude::Level) -> Result<Outcome, String> {
    let mut native = known.unwrap_or_else(|| Native { cwd: job.cwd.to_string_lossy().into_owned(), ..Default::default() });
    let (sid, space, caps) = (&job.engine_key(), job.session.meta.space, job.caps);
    // Only for work in a project: a dead tool server holds up the first reply.
    let mcp = if level == claude::Level::Code { blocking(move || Ok(servers(space, caps, extend::acp_mcp_servers))).await? } else { json!([]) };
    let mcp = if level == claude::Level::Code { with_browser(job, mcp).await } else { mcp };
    let setup = claude::Setup { model: job.model.id.clone(), effort: job.effort.clone(), cwd: job.cwd.clone(), level, web: caps.web_search, mcp: claude::servers(&mcp), keep: true };
    let mut p = claude::take(sid, setup, Some(native.id.as_str()).filter(|i| !i.is_empty())).await?;
    // One of its own commands must be the very first thing it reads.
    let command = level != claude::Level::Chat && acp::command_in(&job.text, &p.commands()).is_some();
    let text = if command { format!("{}{}", job.text, if job.files.is_empty() { String::new() } else { format!("\n\n{}", job.files) }) } else { compose(job, &mut native).await?.0 };
    let owes = command && native.seen < job.session.messages.len().saturating_sub(2);
    let (tx, mut rx) = mpsc::unbounded_channel();
    let end = {
        let turn = p.turn(&text, &job.images, &tx);
        tokio::pin!(turn);
        let mut tick = ticker();
        loop {
            tokio::select! {
                Some(o) = rx.recv() => match o {
                    claude::Out::Ev(e) => sink.push(e).await,
                    claude::Out::Ask { params, tell } => judge(job, sink, params, tell).await,
                },
                _ = tick.tick() => sink.tick().await,
                r = &mut turn => break r,
            }
        }
    };
    while let Ok(o) = rx.try_recv() {
        if let claude::Out::Ev(e) = o {
            sink.push(e).await;
        }
    }
    let done = end.map_err(|e| claude::explain(e, &job.model))?;
    native.id = p.conversation.clone().unwrap_or_default();
    let keep = !native.id.is_empty() && !job.extra;
    if keep {
        claude::give_back(sid, p);
    }
    Ok(Outcome { tokens: done.tokens, native: keep.then_some(native), owes, declined: done.declined })
}

async fn by_codex(job: &Job, sink: &mut Sink, known: Option<Native>, level: claude::Level) -> Result<Outcome, String> {
    let mut native = known.unwrap_or_else(|| Native { cwd: job.cwd.to_string_lossy().into_owned(), ..Default::default() });
    let sid = &job.session.meta.id;
    let setup = codex::Setup { model: job.model.id.clone(), cwd: job.cwd.clone(), level, web: job.caps.web_search, keep: true };
    let mut p = codex::take(sid, setup, Some(native.id.as_str()).filter(|i| !i.is_empty())).await?;
    let (text, _) = compose(job, &mut native).await?;
    let effort = job.effort.as_deref().filter(|e| job.model.efforts.iter().any(|x| x == e)).or(job.model.default_effort.as_deref());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let end = {
        let turn = p.turn(&text, &job.images, effort, &tx);
        tokio::pin!(turn);
        let mut tick = ticker();
        loop {
            tokio::select! {
                Some(o) = rx.recv() => match o {
                    claude::Out::Ev(e) => sink.push(e).await,
                    claude::Out::Ask { params, tell } => judge(job, sink, params, tell).await,
                },
                _ = tick.tick() => sink.tick().await,
                r = &mut turn => break r,
            }
        }
    };
    while let Ok(o) = rx.try_recv() {
        if let claude::Out::Ev(e) = o {
            sink.push(e).await;
        }
    }
    let done = end.map_err(|e| codex::explain(e, &job.model))?;
    native.id = p.conversation.clone().unwrap_or_default();
    codex::give_back(sid, p);
    Ok(Outcome { tokens: done.tokens, native: Some(native), declined: done.declined, ..Default::default() })
}

/// Lets the engine session go even when the turn is dropped half way.
struct Routed<'a>(&'a Client, &'a str);
impl Drop for Routed<'_> {
    fn drop(&mut self) {
        self.0.end_prompt(self.1);
    }
}

/// Returns when the user presses stop.
async fn stopped(rx: &mut watch::Receiver<bool>) {
    if rx.wait_for(|s| *s).await.is_err() {
        std::future::pending::<()>().await;
    }
}

async fn by_acp(job: &Job, sink: &mut Sink, stop: &mut watch::Receiver<bool>, known: Option<Native>, mode: &str) -> Result<Outcome, String> {
    let provider = job.model.provider.as_str();
    let (space, caps) = (job.session.meta.space, job.caps);
    let (c, active_mode) = if provider == "opencode" {
        let read_only = space == Space::Chat || job.session.meta.access == Access::Read;
        let selected = (space == Space::Code).then_some(job.agent.as_ref()).flatten();
        let want_config = acp::opencode_config(selected, &job.all_agent_ids, read_only, caps.web_search, &acp::prompt_dir())?;
        let c = client_opencode(&want_config).await?;
        let active_mode = match selected {
            Some(a) => acp::wrapper_id(&a.id, read_only),
            None => mode.to_owned(),
        };
        (c, active_mode)
    } else {
        (client(provider).await?, mode.to_owned())
    };
    if !job.images.is_empty() && !c.images.load(SeqCst) {
        return Err(format!("{} can't take pictures. Remove the picture and send again.", proc::name(provider)));
    }
    let mcp = blocking(move || Ok(servers(space, caps, extend::acp_mcp_servers))).await?;
    let own = with_browser(job, json!([])).await;
    let tools = prompt::hash(&format!("{mcp}{}", if own == json!([]) { "" } else { "+browser" }));
    let mcp = json!(mcp.as_array().into_iter().chain(own.as_array()).flatten().collect::<Vec<_>>());
    let fresh = || Native { cwd: job.cwd.to_string_lossy().into_owned(), tools, ..Default::default() };
    // Tool servers can't change inside a session, so a different set means a new one.
    let mut native = known.filter(|n| n.tools == tools).unwrap_or_else(fresh);
    if native.id.is_empty() && space == Space::Chat && provider == "opencode" {
        native.id = take_spare(&c).unwrap_or_default();
    }
    let (sid, kept) = c.open(Some(native.id.as_str()).filter(|i| !i.is_empty()), &job.cwd, &mcp).await?;
    if !kept {
        native = fresh();
    }
    native.id = sid.clone();
    c.configure(&sid, &Wants { model: &job.model.id, mode: &mode_name(&active_mode, caps.web_search), effort: job.effort.as_deref() }).await?;
    learn_commands(c.clone(), sid.clone(), job.cwd.clone());

    // One of the engine's own commands must be the very first thing it reads.
    let mut command = false;
    if job.text.starts_with('/') {
        let list = match c.commands_of(&sid, 5_000).await {
            Some(l) => l,
            None => models::commands(provider, &job.cwd.to_string_lossy()).unwrap_or_default(),
        };
        command = acp::command_in(&job.text, &list).is_some();
    }
    let (text, plain) = if command { (format!("{}{}", job.text, if job.files.is_empty() { String::new() } else { format!("\n\n{}", job.files) }), false) } else { compose(job, &mut native).await? };
    let owes = command && native.seen < job.session.messages.len().saturating_sub(2);
    sink.titles = plain;
    if *stop.borrow() {
        return Ok(Outcome::default());
    }
    let mut blocks = vec![json!({"type":"text","text":text})];
    blocks.extend(job.images.iter().cloned());
    let (mut rx, mut done) = c.prompt(&sid, blocks);
    let _route = Routed(&c, &sid);
    let mut tick = ticker();
    let mut stopping = false;
    let answer = loop {
        tokio::select! {
            Some(x) = rx.recv() => receive(job, sink, &c, x).await,
            _ = tick.tick() => sink.tick().await,
            _ = stopped(stop), if !stopping => {
                stopping = true;
                sink.close();
                asks(|a| a.retain(|_, x| x.message != job.reply.id));
                c.cancel(&sid);
            }
            r = &mut done => break r.unwrap_or_else(|_| Err(crashed(provider))),
        }
    };
    while let Ok(x) = rx.try_recv() {
        receive(job, sink, &c, x).await;
    }
    let r = match answer {
        Ok(r) => r,
        Err(e) => {
            c.close(&sid);
            return Err(e);
        }
    };
    Ok(Outcome { tokens: r.get("usage").and_then(parse::acp_tokens), native: Some(native), owes, declined: r["stopReason"] == "refusal" })
}

async fn receive(job: &Job, sink: &mut Sink, c: &Arc<Client>, x: In) {
    let (id, params) = match x {
        In::Update(u) => {
            for e in parse::acp_update(&u) {
                sink.push(e).await;
            }
            return;
        }
        In::Ask { id, params } => (id, params),
    };
    let c = c.clone();
    judge(job, sink, params, move |o: Option<&str>| c.answer(&id, o)).await;
}

/// Our mode and rules answer a request, or the user does. `tell` hears the option, or None for "cancelled".
async fn judge(job: &Job, sink: &mut Sink, params: Value, tell: impl Fn(Option<&str>) + Send + 'static) {
    let looks = matches!(job.route, Route::Claude(_)) && claude::only_looks(&params["toolCall"]);
    let options = choices(&params);
    let tool = match parse::acp_tool(&params["toolCall"]) {
        Some(t) => sink.tool(t).await,
        None => Default::default(),
    };
    let sid = job.session.meta.id.clone();
    let mid = job.reply.id.clone();
    let project = job.session.meta.project.clone();
    let (space, root, id_, call) = (job.session.meta.space, job.cwd.clone(), sid.clone(), params["toolCall"].clone());
    let browser = control::asked_by_us(&rules::read(&params["toolCall"]).name, &params["toolCall"]);
    let decide = move || {
        // Read again: the user may have changed these while the AI was working.
        let access = store::session_meta(&id_).map_or(Access::Read, |m| m.access);
        let set = store::settings();
        if browser {
            let on = control::allowed(space, access, set.capabilities.browser_control);
            return Ok((if !on { Verdict::Reject } else if control::granted(&id_) { Verdict::Allow } else { Verdict::AskUser }, None));
        }
        let r = rules::read(&call);
        let case = Case { space, access, caps: set.capabilities, rules: &set.permission_rules, project: project.as_deref(), root: &root };
        let v = rules::verdict(&case, &r);
        // Not offered where one of the user's own "ask" rules would keep winning.
        let rule = (v == Verdict::AskUser).then(|| rules::suggest(&r, &root, project.as_deref())).flatten().filter(|s| {
            let mut with = set.permission_rules.clone();
            with.push(s.clone());
            rules::verdict(&Case { rules: &with, ..case }, &r) == Verdict::Allow
        });
        Ok((v, rule))
    };
    let mut decided = blocking(decide.clone()).await;
    if !matches!(decided, Ok((Verdict::Reject, _)) | Err(_)) && !looks && !job.saved.initialized() {
        save_point(job).await;
        // That can take a while: the user may have changed the mode or a rule meanwhile.
        decided = blocking(decide).await;
    }
    let (decision, rule) = decided.unwrap_or((Verdict::Reject, None));
    // Opening a page belongs in Eye. Only for AIs that carry on after a "no"; the others would end their reply there.
    if decision != Verdict::Reject && matches!(job.route, Route::Claude(_) | Route::Codex(_)) {
        let command = rules::read(&params["toolCall"]).command;
        if let Some(target) = command.as_deref().and_then(crate::site::opener) {
            emit("vc:preview", &json!({"sessionId":sid,"target":target}));
            return tell(pick(&options, "reject_once"));
        }
    }
    let once = pick(&options, "allow_once").map(str::to_owned);
    match decision {
        Verdict::Reject => tell(pick(&options, "reject_once")),
        Verdict::Allow if once.is_some() => tell(once.as_deref()),
        _ if sink.closed() => tell(None),
        _ => {
            let always = rule.zip(once);
            let suggested = always.as_ref().map(|a| a.0.clone());
            let mut options = offer(&options, always.is_some());
            let once_id = pick(&options, "allow_once").map(str::to_owned);
            if browser && once_id.is_some() {
                options.insert(1.min(options.len()), Choice { id: BROWSER.into(), name: "Allow in this chat".into(), kind: "allow_always".into() });
            }
            let (reply, answer) = oneshot::channel();
            let request = store::new_id();
            asks(|a| a.insert(request.clone(), Ask { session: sid.clone(), message: mid.clone(), options: options.iter().map(|o| o.id.clone()).collect(), always, reply }));
            let mut shown = json!({"requestId":request,"sessionId":sid,"messageId":mid,"tool":tool,"options":options});
            if let Some(s) = suggested {
                shown["suggestedRule"] = json!(s);
            }
            emit("vc:turn", &json!({"sessionId":sid,"messageId":mid,"type":"permission","request":shown}));
            tauri::async_runtime::spawn(async move {
                // No answer (the turn ended or was stopped) counts as cancelled.
                let mut choice = answer.await.ok();
                if browser && choice.is_some() && (choice.as_deref() == Some(BROWSER) || choice == once_id) {
                    control::grant(&sid, choice.as_deref() == Some(BROWSER));
                    choice = once_id;
                }
                tell(choice.as_deref());
                emit("vc:turn", &json!({"sessionId":sid,"messageId":mid,"type":"permissionClosed","requestId":request}));
            });
        }
    }
}

// ---------- one-off questions ----------

/// Where the messages start that an engine still has to be told: after a summary, nothing before it counts.
fn unseen(before: &[Message], seen: usize) -> usize {
    before.iter().rposition(|m| m.compacted.is_some()).map_or(seen, |i| i.max(seen)).min(before.len())
}

/// Puts a summary at the end of the chat. Every AI in it starts over from there.
fn compact(s: &mut Session, last_id: &str, m: Message) -> Result<(), String> {
    if s.messages.last().is_none_or(|l| l.id != last_id) {
        return Err("The chat went on while it was being summed up. Try again.".into());
    }
    s.messages.push(m);
    s.native.clear();
    s.reverted = None;
    Ok(())
}

#[tauri::command]
pub async fn session_compact(id: String, last_id: String, summary: String, model_key: String, before: u64, duration_ms: u64) -> Result<Session, String> {
    if summary.trim().is_empty() {
        return Err("The summary came back empty. Try again or pick another AI.".into());
    }
    let by = models::find(&model_key);
    let m = Message {
        id: store::new_id(),
        role: "assistant".into(),
        created_at: now_ms(),
        parts: vec![Part::Text { text: summary.trim().into() }],
        model_key: Some(model_key),
        model_name: by.as_ref().map(|m| m.name.clone()),
        brand: by.map(|m| m.brand),
        status: Some("done".into()),
        duration_ms: Some(duration_ms),
        compacted: Some(store::Compacted { before }),
        ..Default::default()
    };
    store::change_idle(id, move |s| compact(s, &last_id, m)).await
}

#[tauri::command]
pub async fn quick_ask(model_key: String, prompt: String) -> Result<String, String> {
    let m = models::find(&model_key).ok_or("That model is not available. Pick another one.")?;
    if !models::enabled(&m.provider) {
        return Err(format!("{} is switched off. Turn it on in Connections.", proc::name(&m.provider)));
    }
    if prompt.trim().is_empty() {
        return Err("There is nothing to ask.".into());
    }
    let effort = m.efforts.iter().find(|e| *e == "low").or(m.default_effort.as_ref()).cloned();
    let text = match m.provider.as_str() {
        "antigravity" => print::once(&slug(&m, effort.as_deref()), &prompt).await?,
        "claude" => claude::once(&m, effort.as_deref(), &prompt).await?,
        "codex" => codex::once(&m, effort.as_deref(), &prompt).await?,
        _ => ask_opencode(&m, effort.as_deref(), &prompt).await?,
    };
    let text = text.trim().to_owned();
    if text.is_empty() { Err(format!("{} sent an empty reply. Try again or pick another model.", m.name)) } else { Ok(text) }
}

async fn ask_opencode(m: &Model, effort: Option<&str>, prompt: &str) -> Result<String, String> {
    let id = m.id.clone();
    blocking(move || apis::within_cap(&id)).await?;
    let c = client("opencode").await?;
    let (sid, _) = c.open(None, &proc::scratch(), &json!([])).await?;
    let r = async {
        c.configure(&sid, &Wants { model: &m.id, mode: &mode_name("vision-chat", false), effort }).await?;
        let (mut rx, done) = c.prompt(&sid, vec![json!({"type":"text","text":prompt::guard_slash(prompt)})]);
        let _route = Routed(&c, &sid);
        let end = tokio::time::timeout(Duration::from_secs(120), done).await;
        let mut out = String::new();
        while let Ok(x) = rx.try_recv() {
            match x {
                In::Update(u) => out.extend(parse::acp_update(&u).into_iter().filter_map(|e| if let parse::Ev::Text { text, .. } = e { Some(text) } else { None })),
                In::Ask { id, params } => c.answer(&id, pick(&choices(&params), "reject_once")),
            }
        }
        match end {
            Ok(Ok(r)) => r.map(|_| out),
            Ok(Err(_)) => Err(crashed("opencode")),
            Err(_) => {
                c.cancel(&sid);
                Err("OpenCode took too long to answer. Try again.".to_string())
            }
        }
    }
    .await;
    tauri::async_runtime::spawn(async move { c.delete(&sid).await });
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_mode_gets_an_engine_that_asks() {
        for a in [Access::Read, Access::Ask, Access::Edits, Access::Full] {
            assert_eq!(route("antigravity", Space::Chat, a), Route::Print { can_read: false });
            assert_eq!(route("opencode", Space::Chat, a), Route::Acp { mode: "vision-chat" });
            let read = a == Access::Read;
            assert_eq!(route("claude", Space::Chat, a), Route::Claude(claude::Level::Chat));
            assert_eq!(route("codex", Space::Chat, a), Route::Codex(claude::Level::Chat));
            assert_eq!(route("codex", Space::Code, a), Route::Codex(if read { claude::Level::Read } else { claude::Level::Code }));
            assert_eq!(route("claude", Space::Code, a), Route::Claude(if read { claude::Level::Read } else { claude::Level::Code }));
            assert_eq!(route("antigravity", Space::Code, a), if read { Route::Print { can_read: true } } else { Route::Acp { mode: "default" } });
            assert_eq!(route("opencode", Space::Code, a), Route::Acp { mode: if read { "vision-read" } else { "vision-code" } });
        }
    }

    #[test]
    fn capability_switches_reach_the_engine() {
        let on = Capabilities::default();
        let off = Capabilities { web_search: false, mcp: false, ..on };
        assert_eq!((mode_name("vision-code", true), mode_name("vision-code", false), mode_name("default", false)), ("vision-code".into(), "vision-code-offline".into(), "default".into()));
        let all = || json!([{"name":"x"}]);
        assert_eq!(servers(Space::Code, on, all), all());
        assert_eq!(servers(Space::Code, off, all), json!([]));
        assert_eq!(servers(Space::Chat, on, all), json!([]));
    }

    #[test]
    fn the_engine_never_hears_always() {
        let l = choices(&json!({"options":[{"optionId":"always","kind":"allow_always","name":"Always allow"},{"optionId":"once","kind":"allow_once","name":"Allow once"},{"optionId":"reject","kind":"reject_once","name":"Reject"}]}));
        assert_eq!((pick(&l, "allow_once"), pick(&l, "reject_once")), (Some("once"), Some("reject")));
        let ids = |always| offer(&l, always).into_iter().map(|c| c.id).collect::<Vec<_>>();
        assert_eq!(ids(false), ["once", "reject"]);
        assert_eq!(ids(true), ["once", ALWAYS, "reject"]);
        assert_eq!(pick(&[], "reject_once"), None);
    }

    #[test]
    fn slugs_and_titles() {
        let m = Model { id: "gemini-4-hydrogen".into(), efforts: vec!["low".into(), "high".into()], default_effort: Some("high".into()), ..Default::default() };
        assert_eq!(slug(&m, Some("low")), "gemini-4-hydrogen-low");
        assert_eq!(slug(&m, Some("max")), "gemini-4-hydrogen-high");
        assert_eq!(slug(&Model { id: "x".into(), ..Default::default() }, Some("low")), "x");
        assert_eq!(first_title("  Hello there\nmore", &[]), "Hello there");
        assert_eq!(first_title(" ", &[Attachment { name: "a.png".into(), ..Default::default() }]), "a.png");
    }

    #[test]
    fn after_compacting_only_the_summary_and_newer_messages_are_told() {
        let m = |id: &str| Message { id: id.into(), ..Default::default() };
        let mut s = Session { messages: vec![m("u1"), m("a1")], ..Default::default() };
        s.native.insert("opencode".into(), Native { seen: 2, ..Default::default() });
        let sum = || Message { compacted: Some(store::Compacted { before: 9 }), ..m("sum") };
        assert!(compact(&mut s, "u1", sum()).is_err() && s.messages.len() == 2);
        compact(&mut s, "a1", sum()).unwrap();
        assert!(s.native.is_empty() && s.messages.len() == 3);
        s.messages.push(m("u2"));
        assert_eq!((unseen(&s.messages, 0), unseen(&s.messages, 4), unseen(&s.messages, 9)), (2, 4, 4));
        assert_eq!(unseen(&s.messages[..2], 0), 0);
    }

    pub const SCRIPT: &str = "script";

    /// An engine for tests: it says what it is told, fails, or goes on until it is stopped.
    pub async fn script(job: &Job, sink: &mut Sink, stop: &mut watch::Receiver<bool>) -> Result<Outcome, String> {
        for t in ["Hel", "lo"] {
            sink.push(parse::Ev::Text { seg: "1".into(), text: t.into() }).await;
            tokio::time::sleep(Duration::from_millis(40)).await;
            sink.tick().await;
        }
        match job.text.as_str() {
            "fail" => Err("The connection broke.".into()),
            "wait" => {
                stopped(stop).await;
                Ok(Outcome::default())
            }
            _ => Ok(Outcome::default()),
        }
    }

    fn scripted(session: &str, text: &str) -> Job {
        let id = store::new_id();
        Job {
            session: store::load_session(session).unwrap(),
            model: Model { key: "script:x".into(), provider: SCRIPT.into(), name: "Script".into(), ..Default::default() },
            effort: None,
            route: Route::Print { can_read: false },
            caps: Capabilities::default(),
            cwd: std::env::temp_dir(),
            agent: None,
            all_agent_ids: vec![],
            text: text.into(),
            files: String::new(),
            images: vec![],
            user: Message { id: format!("u-{id}"), role: "user".into(), parts: vec![Part::Text { text: text.into() }], ..Default::default() },
            reply: Message { id: format!("a-{id}"), role: "assistant".into(), status: Some("streaming".into()), ..Default::default() },
            extra: false,
            auto_title: None,
            saved: Default::default(),
        }
    }

    /// Send, the stream with each of its ends, stop, and loading the chat again.
    #[test]
    fn a_reply_streams_and_ends_done_failed_or_stopped() {
        test_data_dir();
        tauri::async_runtime::block_on(async {
            let sid = store::create_session(Space::Chat, None, false).await.unwrap().meta.id;
            for (text, status, error) in [("hi", "done", None), ("fail", "error", Some("The connection broke.")), ("wait", "cancelled", None)] {
                let (_, reply) = launch(scripted(&sid, text)).await.unwrap();
                if text == "wait" {
                    let arrived = async {
                        while live_message(&sid).is_none_or(|m| m.text() != "Hello") {
                            tokio::time::sleep(Duration::from_millis(5)).await;
                        }
                    };
                    tokio::time::timeout(Duration::from_secs(10), arrived).await.unwrap();
                    assert_eq!(store::session_get(sid.clone()).await.unwrap().messages.last().unwrap().text(), "Hello", "a chat opened during a reply shows it so far");
                    assert!(launch(scripted(&sid, "hi")).await.unwrap_err().contains("still answering"), "one reply at a time by default");
                    turn_cancel(sid.clone()).await.unwrap();
                }
                let m = tokio::time::timeout(Duration::from_secs(10), wait_turn(&sid)).await.unwrap().unwrap();
                assert_eq!((m.id.as_str(), m.status.as_deref(), m.error.as_deref(), m.text().as_str()), (reply.id.as_str(), Some(status), error, "Hello"));
                // The place is free a moment before the last event goes out.
                let told = loop {
                    let l = live_test::turn_events(&sid, &reply.id);
                    if l.last().is_some_and(|e| e["type"] == "end") {
                        break l;
                    }
                    tokio::time::sleep(Duration::from_millis(5)).await;
                };
                let streamed: String = told.iter().filter(|e| e["type"] == "text").filter_map(|e| e["delta"].as_str()).collect();
                assert_eq!(streamed, "Hello");
                assert_eq!(told.iter().filter(|e| e["type"] == "end").count(), 1);
                assert_eq!(told.last().unwrap()["message"]["status"], status);
            }
            let kept = store::session_get(sid.clone()).await.unwrap();
            assert_eq!(kept.messages.iter().filter_map(|m| m.status.as_deref()).filter(|s| *s != "streaming").collect::<Vec<_>>(), ["done", "error", "cancelled"]);
            store::session_delete(sid).await.unwrap();
        });
    }

    #[test]
    fn a_chat_never_has_more_replies_at_once_than_allowed() {
        let turn = |id: &str| Turn { message: id.into(), cancel: watch::channel(false).0, live: Default::default(), ended: watch::channel(false).1 };
        let mut l = vec![];
        assert_eq!(claim(&mut l, turn("a"), 1), Some(0));
        assert_eq!(claim(&mut l, turn("b"), 1), None);
        assert_eq!(claim(&mut l, turn("b"), 2), Some(1));
        assert_eq!(claim(&mut l, turn("c"), 2), None);
        assert_eq!(l.iter().map(|t| t.message.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        // A settings file edited by hand to 0 must not lock every chat.
        assert_eq!(claim(&mut vec![], turn("a"), 0), Some(0));
    }

    #[test]
    fn read_only_space_note_and_stale_agent_fallback() {
        let proj = crate::workspace::testing::Temp::project();
        proj.put(".opencode/agents/reviewer.md", "---\ndescription: Reviews\n---\nReview.");
        let mut s = Session {
            meta: store::SessionMeta {
                id: format!("eng-test-{}", store::new_id()),
                space: Space::Code,
                project: Some(crate::workspace::show(&proj.0)),
                access: Access::Read,
                agent: Some("reviewer".into()),
                ..Default::default()
            },
            ..Default::default()
        };
        store::save_session(&s).unwrap();

        let (hit, all_ids) = resolve_opencode_agent(&mut s, &proj.0, Some(&proj.0.join("empty-global"))).unwrap();
        assert_eq!(hit.as_ref().map(|a| a.id.as_str()), Some("reviewer"));
        assert!(all_ids.iter().any(|id| id == "reviewer"));
        assert_eq!(s.meta.agent.as_deref(), Some("reviewer"));

        // Wrapper agent in Code + Read still receives the read-only note.
        let job = Job {
            session: s.clone(),
            model: Model::default(),
            effort: None,
            route: Route::Acp { mode: "vision-code" },
            caps: Capabilities::default(),
            cwd: proj.0.clone(),
            agent: hit,
            all_agent_ids: all_ids,
            text: "hi".into(),
            files: String::new(),
            images: vec![],
            user: Message::default(),
            reply: Message::default(),
            extra: false,
            auto_title: None,
            saved: Default::default(),
        };
        assert!(space_note(&job).contains("read-only access"));

        // Missing agent ID clears session.meta.agent to None on disk.
        s.meta.agent = Some("missing-agent".into());
        store::save_session(&s).unwrap();
        let (miss, _) = resolve_opencode_agent(&mut s, &proj.0, Some(&proj.0.join("empty-global"))).unwrap();
        assert!(miss.is_none());
        assert!(s.meta.agent.is_none());
        assert!(store::load_session(&s.meta.id).unwrap().meta.agent.is_none());
        tauri::async_runtime::block_on(store::session_delete(s.meta.id)).unwrap();
    }
}
