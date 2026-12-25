//! Sessions, settings and usage history. One JSON file per session plus a small index, so the list is instant.
use crate::workspace::{blocking, check_in_project, lock, now_ms, write_atomic};
use crate::{engine, git, paths};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::AppHandle;
pub use vision_core::files::new_id;
pub use vision_core::model::*;
pub use vision_core::sessions::{clip, stop_tools, SessionStore};

// ---------- types (mirror src/lib/types.ts) ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    Deny,
    Ask,
    Allow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleKind {
    Command,
    Edit,
    Web,
    Tool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRule {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    pub effect: Effect,
    pub kind: RuleKind,
    /// A command with `*`, a project-relative path, a site or a tool name.
    pub pattern: String,
    /// Only in this project; everywhere when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
}

const RULES_MAX: usize = 200;

impl PermissionRule {
    /// Why this rule can't be used, if so.
    pub fn problem(&self) -> Option<String> {
        let p = self.pattern.trim();
        if p.is_empty() {
            return Some("A permission rule needs a pattern.".into());
        }
        if p.chars().count() > 500 || p.chars().any(char::is_control) {
            return Some("A permission rule must be one line of at most 500 characters.".into());
        }
        if self.effect == Effect::Allow && matches!(self.kind, RuleKind::Command | RuleKind::Tool) && p.chars().all(|c| c == '*' || c.is_whitespace()) {
            return Some("A rule can't allow every command or tool. Write a more specific pattern.".into());
        }
        None
    }

    fn same(&self, o: &PermissionRule) -> bool {
        self.effect == o.effect && self.kind == o.kind && self.pattern == o.pattern && self.project == o.project
    }
}

/// Rules from the settings file. One bad entry must not cost the others.
fn read_rules<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<PermissionRule>, D::Error> {
    let v = Value::deserialize(d)?;
    let mut l: Vec<PermissionRule> = vec![];
    for x in v.as_array().into_iter().flatten() {
        let mut x = x.clone();
        if !matches!(x["effect"].as_str(), Some("allow" | "ask" | "deny")) && x.is_object() {
            x["effect"] = "ask".into();
        }
        let Ok(mut rule) = serde_json::from_value::<PermissionRule>(x) else { continue };
        rule.pattern = rule.pattern.trim().into();
        rule.project = rule.project.filter(|p| !p.trim().is_empty());
        if rule.problem().is_some() || l.iter().any(|o| o.same(&rule)) {
            continue;
        }
        if rule.id.is_empty() || l.iter().any(|o| o.id == rule.id) {
            rule.id = new_id();
        }
        l.push(rule);
    }
    if l.len() > RULES_MAX {
        // Keep the ones that protect.
        l.sort_by_key(|r| r.effect as u8);
        l.truncate(RULES_MAX);
    }
    Ok(l)
}

/// Saves a rule the user chose with "Always allow".
pub fn add_rule(rule: PermissionRule) -> Result<(), String> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = lock(&ONE);
    let mut l = settings().permission_rules;
    if l.iter().any(|o| o.same(&rule)) {
        return Ok(());
    }
    l.push(PermissionRule { id: new_id(), ..rule });
    patch_settings(&serde_json::json!({ "permissionRules": l })).map(|_| ())
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Prompt {
    pub id: String,
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    /// The @name shown on the profile. Only for show; empty when not set.
    #[serde(default)]
    pub handle: String,
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<GithubProfile>,
}

/// The GitHub account the user put on their profile, as it was when they added it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GithubProfile {
    pub login: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub repos: u64,
    #[serde(default)]
    pub followers: u64,
    /// Signed in on github.com, not just typed.
    #[serde(default)]
    pub verified: bool,
}

/// What AIs may do. Each switch is enforced by the engine. Memory has its own setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Capabilities {
    pub web_search: bool,
    pub artifacts: bool,
    pub skills: bool,
    pub mcp: bool,
    pub checkpoints: bool,
    pub browser_control: bool,
}

impl Default for Capabilities {
    fn default() -> Self {
        Capabilities { web_search: true, artifacts: true, skills: true, mcp: true, checkpoints: true, browser_control: false }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Appearance {
    /// "company" or a hex colour
    pub accent: String,
    pub follow_system: bool,
    pub density: String,
    pub ui_font: String,
    pub code_font: String,
    pub code_font_size: u32,
    pub chat_width: String,
    pub corners: String,
    pub depth: bool,
    pub background: Option<String>,
    pub background_dim: u32,
}

impl Default for Appearance {
    fn default() -> Self {
        Appearance {
            accent: "company".into(),
            follow_system: false,
            density: "comfortable".into(),
            ui_font: "geist".into(),
            code_font: "geist-mono".into(),
            code_font_size: 13,
            chat_width: "normal".into(),
            corners: "soft".into(),
            depth: true,
            background: None,
            background_dim: 70,
        }
    }
}

impl Appearance {
    /// Unknown values fall back to the default instead of breaking the window.
    fn tidy(mut self) -> Self {
        let d = Appearance::default();
        let keep = |v: &mut String, allowed: &[&str], other: String| {
            if !allowed.contains(&v.as_str()) {
                *v = other;
            }
        };
        let hex = self.accent.strip_prefix('#').is_some_and(|h| matches!(h.len(), 3 | 6) && h.bytes().all(|b| b.is_ascii_hexdigit()));
        if !hex {
            self.accent = d.accent;
        }
        keep(&mut self.density, &["comfortable", "compact"], d.density);
        keep(&mut self.ui_font, &["geist", "system"], d.ui_font);
        keep(&mut self.code_font, &["geist-mono", "cascadia", "consolas"], d.code_font);
        keep(&mut self.chat_width, &["narrow", "normal", "wide"], d.chat_width);
        keep(&mut self.corners, &["sharp", "soft", "round"], d.corners);
        self.code_font_size = self.code_font_size.clamp(11, 20);
        self.background_dim = self.background_dim.min(95);
        self.background = self.background.filter(|b| b.len() <= BACKGROUND_MAX && b.starts_with("data:image/"));
        self
    }
}

const BACKGROUND_MAX: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub motion: String,
    pub font_size: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model_chat: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model_code: Option<String>,
    pub default_access: Access,
    #[serde(deserialize_with = "read_rules")]
    pub permission_rules: Vec<PermissionRule>,
    pub favorites: Vec<String>,
    pub disabled_providers: Vec<String>,
    pub memory_enabled: bool,
    pub custom_instructions: String,
    pub prompts: Vec<Prompt>,
    pub vault_root: String,
    pub notify_on_done: bool,
    /// When an AI has reached its limit: "ask" offers another connected AI, "auto" goes on with it, "off" does nothing.
    pub limit_switch: String,
    /// The browser AIs may use: "eye", "chrome", "brave" or "edge".
    pub control_browser: String,
    /// Closing the window keeps the app in the tray while an automation is on.
    pub keep_in_tray: bool,
    /// How many replies one chat may write at the same time (1 to 4). Queued messages go out as soon as there is room.
    #[serde(alias = "max_concurrent_requests")]
    pub max_concurrent_requests: u32,
    /// Queue, presets and diff come from the Rust core; off uses the TypeScript ones.
    #[serde(alias = "use_rust_core")]
    pub use_rust_core: bool,
    pub sidebar_width: u32,
    pub appearance: Appearance,
    pub capabilities: Capabilities,
    pub profile: Profile,
}

impl Default for Settings {
    fn default() -> Self {
        let p = |id: &str, name: &str, text: &str| Prompt { id: id.into(), name: name.into(), text: text.into() };
        Settings {
            theme: "midnight".into(),
            motion: "full".into(),
            font_size: 14,
            default_model_chat: None,
            default_model_code: None,
            default_access: Access::Ask,
            permission_rules: vec![],
            favorites: vec![],
            disabled_providers: vec![],
            memory_enabled: true,
            custom_instructions: String::new(),
            prompts: vec![
                p("explain", "Explain this simply", "Explain the following in plain language. Start with one sentence that sums it up, then the parts that matter, then one everyday example. Say which details you left out.\n\n"),
                p("fix-error", "Fix this error", "I get the error below. Find the real cause before changing anything, make the smallest fix, then check that it works and tell me what was wrong in one or two sentences.\n\n"),
                p("review", "Review my changes", "Review the changes I have not committed yet. List real problems only, most serious first: what breaks, when it happens, and the fix. If it all looks right, say so and name what you checked."),
                p("plan", "Plan before building", "Before writing any code, look at how this project works now and write a short plan for the task below: the steps, the files each one touches, and anything you need me to decide. Wait for my go-ahead.\n\n"),
                p("options", "Compare my options", "Help me choose. Compare the options below in a small table on the things that matter most for my situation, then recommend one and say what would change your mind.\n\n"),
            ],
            vault_root: paths::default_vault_root().to_string_lossy().into_owned(),
            notify_on_done: true,
            limit_switch: "ask".into(),
            control_browser: "eye".into(),
            keep_in_tray: true,
            max_concurrent_requests: 1,
            use_rust_core: true,
            sidebar_width: 264,
            appearance: Appearance::default(),
            capabilities: Capabilities::default(),
            profile: Profile { name: "You".into(), ..Default::default() },
        }
    }
}

// ---------- settings ----------

static SETTINGS: Mutex<Option<Settings>> = Mutex::new(None);

fn settings_file() -> PathBuf {
    paths::data_dir().join("settings.json")
}

pub fn settings() -> Settings {
    lock(&SETTINGS).get_or_insert_with(|| read_or_quarantine(&settings_file()).map(tidy).unwrap_or_default()).clone()
}

fn tidy(mut s: Settings) -> Settings {
    let d = Settings::default();
    s.font_size = s.font_size.clamp(13, 18);
    if !matches!(s.theme.as_str(), "midnight" | "graphite" | "daylight") {
        s.theme = d.theme;
    }
    if !matches!(s.motion.as_str(), "full" | "reduced") {
        s.motion = d.motion;
    }
    s.max_concurrent_requests = s.max_concurrent_requests.clamp(1, 4);
    s.sidebar_width = s.sidebar_width.clamp(220, 480);
    if !Path::new(&s.vault_root).is_absolute() {
        s.vault_root = d.vault_root;
    }
    if s.profile.name.trim().is_empty() {
        s.profile.name = d.profile.name;
    }
    s.profile.handle = s.profile.handle.chars().filter(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.')).take(30).collect::<String>().to_lowercase();
    s.profile.github = s.profile.github.take().and_then(|g| Some(GithubProfile { login: crate::github::login(&g.login)?, ..g }));
    s.appearance = s.appearance.tidy();
    // Full access is a choice for one chat, never where new chats start.
    if s.default_access == Access::Full {
        s.default_access = Access::Ask;
    }
    s.disabled_providers.retain(|p| engine::PROVIDERS.contains(&p.as_str()));
    s
}

fn merged(current: &Settings, patch: &Value) -> Result<Settings, String> {
    if patch["appearance"]["background"].as_str().is_some_and(|b| b.len() > BACKGROUND_MAX) {
        return Err("That picture is too large for a background. Use one under 750 KB.".into());
    }
    if let Some(l) = patch.get("permissionRules").filter(|l| !l.is_null()) {
        let l: Vec<PermissionRule> = serde_json::from_value(l.clone()).map_err(|_| "Those permission rules could not be read.")?;
        if l.len() > RULES_MAX {
            return Err(format!("There can be at most {RULES_MAX} permission rules. Remove some first."));
        }
        if let Some(e) = l.iter().find_map(PermissionRule::problem) {
            return Err(e);
        }
    }
    let mut v = serde_json::to_value(current).map_err(|e| e.to_string())?;
    let (Some(into), Some(from)) = (v.as_object_mut(), patch.as_object()) else { return Err("Those settings could not be read.".into()) };
    for (k, x) in from {
        match (into.get_mut(k), x) {
            // These two may arrive in part.
            (Some(Value::Object(old)), Value::Object(new)) if matches!(k.as_str(), "capabilities" | "appearance") => old.extend(new.clone()),
            (_, Value::Null) => {
                into.remove(k);
            }
            _ => {
                into.insert(k.clone(), x.clone());
            }
        }
    }
    Ok(tidy(serde_json::from_value(v).map_err(|e| format!("That setting has a value Conjunct can't use: {e}"))?))
}

pub fn patch_settings(patch: &Value) -> Result<Settings, String> {
    settings();
    // Held from read to write, so two quick changes can't undo each other.
    let mut slot = lock(&SETTINGS);
    let next = merged(slot.as_ref().ok_or("Settings are not loaded yet. Try again.")?, patch)?;
    write_atomic(&settings_file(), &serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?)?;
    *slot = Some(next.clone());
    Ok(next)
}

// ---------- files ----------

fn read_or_quarantine<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    vision_core::files::read_or_quarantine(path, &paths::data_dir().join("damaged"))
}

fn sessions() -> &'static SessionStore {
    static STORE: OnceLock<SessionStore> = OnceLock::new();
    STORE.get_or_init(|| SessionStore::new(paths::data_dir()))
}

pub fn list_sessions() -> Vec<SessionMeta> {
    sessions().list()
}

pub fn session_meta(id: &str) -> Option<SessionMeta> {
    sessions().meta(id)
}

pub fn load_session(id: &str) -> Result<Session, String> {
    sessions().load(id)
}

/// Replaces the whole session. To change part of one that may be in use, prefer `update_session`.
pub fn save_session(s: &Session) -> Result<(), String> {
    sessions().save(s)
}

/// Load, change and save as one step.
pub fn update_session<R>(id: &str, f: impl FnOnce(&mut Session) -> Result<R, String>) -> Result<(Session, R), String> {
    sessions().update(id, f)
}

pub fn close_interrupted() {
    sessions().close_interrupted();
}

// ---------- session commands ----------

#[tauri::command]
pub async fn sessions_list(app: AppHandle) -> Result<Vec<SessionMeta>, String> {
    engine::boot(&app);
    blocking(|| Ok(list_sessions().into_iter().filter(|m| m.partner_of.is_none()).collect())).await
}

#[tauri::command]
pub async fn session_get(id: String) -> Result<Session, String> {
    blocking(move || {
        let mut s = load_session(&id)?;
        // The file is only saved every few seconds during a reply; show the live text.
        for m in engine::live_messages(&id) {
            if let Some(slot) = s.messages.iter_mut().find(|x| x.id == m.id) {
                *slot = m;
            }
        }
        Ok(s)
    })
    .await
}

fn create(space: Space, project: Option<String>, worktree: bool) -> Result<Session, String> {
    let project = match project.filter(|p| !p.trim().is_empty()) {
        Some(p) => Some(crate::workspace::show(&check_in_project(Path::new(&p))?)),
        None if space == Space::Code => return Err("Open a project folder first.".into()),
        None => None,
    };
    let (id, now) = (new_id(), now_ms());
    let tree = match (&project, worktree && space == Space::Code) {
        (Some(p), true) => {
            let w = git::worktree_create(p, &id)?;
            Some(SessionWorktree { base: git::worktree_base(&w.path).unwrap_or_default(), path: w.path, branch: w.branch })
        }
        _ => None,
    };
    let s = Session { meta: SessionMeta { id, space, project, created_at: now, updated_at: now, access: settings().default_access, worktree: tree, ..Default::default() }, ..Default::default() };
    save_session(&s)?;
    Ok(s)
}

pub async fn create_session(space: Space, project: Option<String>, worktree: bool) -> Result<Session, String> {
    blocking(move || create(space, project, worktree)).await
}

#[tauri::command]
pub async fn session_create(space: Space, project: Option<String>, worktree: Option<bool>) -> Result<Session, String> {
    create_session(space, project, worktree.unwrap_or(false)).await
}

fn apply_patch(m: &mut SessionMeta, patch: &Value) -> Result<(), String> {
    let bad = |k: &str| format!("Conjunct can't change \"{k}\" to that.");
    let text = |k: &str, v: &Value| match v {
        Value::Null => Ok(None),
        Value::String(s) => Ok(Some(s.trim().to_owned()).filter(|s| !s.is_empty())),
        _ => Err(bad(k)),
    };
    for (k, v) in patch.as_object().ok_or("That change could not be read.")? {
        match k.as_str() {
            "title" => m.title = text(k, v)?.map(|t| clip(&t, 200)).unwrap_or_default(),
            "pinned" => m.pinned = v.as_bool().ok_or_else(|| bad(k))?,
            "archived" => m.archived = v.as_bool().ok_or_else(|| bad(k))?,
            "modelKey" => {
                m.model_key = text(k, v)?;
                m.brand = m.model_key.as_deref().and_then(engine::brand_of);
            }
            "effort" => m.effort = text(k, v)?,
            "goal" => m.goal = text(k, v)?,
            "access" => m.access = serde_json::from_value(v.clone()).map_err(|_| bad(k))?,
            "agent" => m.agent = text(k, v)?,
            "partner" => m.partner = text(k, v)?,
            "partnerOf" => m.partner_of = text(k, v)?,
            "persona" => m.persona = text(k, v)?,
            "preset" => m.preset = text(k, v)?,
            "project" => m.project = text(k, v)?.map(|p| check_in_project(Path::new(&p)).map(|p| crate::workspace::show(&p))).transpose()?,
            _ => return Err(bad(k)),
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn session_update(id: String, patch: Value) -> Result<SessionMeta, String> {
    blocking(move || update_session(&id, |s| apply_patch(&mut s.meta, &patch)).map(|(s, _)| s.meta)).await
}

#[tauri::command]
pub async fn session_delete(id: String) -> Result<(), String> {
    // The second AI's chat goes with it.
    if let Some(p) = session_meta(&id).and_then(|m| m.partner) {
        delete_one(p).await?;
    }
    delete_one(id).await
}

async fn delete_one(id: String) -> Result<(), String> {
    engine::release(&id).await;
    crate::control::forget(Some(&id));
    blocking(move || {
        sessions().delete(&id)?;
        crate::checkpoint::forget_session(&id);
        Ok(())
    })
    .await
}

fn position(s: &Session, message_id: &str) -> Result<usize, String> {
    s.messages.iter().position(|m| m.id == message_id).ok_or_else(|| "That message is no longer in this chat.".into())
}

#[tauri::command]
pub async fn session_truncate(id: String, message_id: String) -> Result<Session, String> {
    engine::release(&id).await;
    blocking(move || {
        update_session(&id, |s| {
            let i = position(s, &message_id)?;
            s.messages.truncate(i);
            s.native.clear();
            s.reverted = None;
            Ok(())
        })
        .map(|(s, _)| s)
    })
    .await
}

/// Takes a message and all that follows out of the chat. Without `native` the AI starts over from what is left.
fn revert(s: &mut Session, message_id: &str, files: Option<String>) -> Result<(), String> {
    let i = position(s, message_id)?;
    let mut messages = s.messages.split_off(i);
    let old = s.reverted.take().unwrap_or_default();
    messages.extend(old.messages);
    // After several reverts the first one knows the newest files.
    s.reverted = Some(Reverted { messages, files: old.files.or(files) });
    s.native.clear();
    Ok(())
}

fn unrevert(s: &mut Session) -> Result<(), String> {
    let r = s.reverted.take().ok_or("There is nothing to put back in this chat.")?;
    s.messages.extend(r.messages);
    s.native.clear();
    Ok(())
}

pub async fn change_idle(id: String, f: impl FnOnce(&mut Session) -> Result<(), String> + Send + 'static) -> Result<Session, String> {
    if engine::live_message(&id).is_some() {
        return Err("The AI is still answering. Stop it first.".into());
    }
    engine::release(&id).await;
    blocking(move || update_session(&id, f).map(|(s, _)| s)).await
}

#[tauri::command]
pub async fn session_revert(id: String, message_id: String, files: Option<String>) -> Result<Session, String> {
    change_idle(id, move |s| revert(s, &message_id, files)).await
}

#[tauri::command]
pub async fn session_unrevert(id: String) -> Result<Session, String> {
    change_idle(id, unrevert).await
}

fn fork(id: &str, message_id: &str) -> Result<Session, String> {
    let mut s = load_session(id)?;
    let i = position(&s, message_id)?;
    s.messages.truncate(i + 1);
    for m in &mut s.messages {
        if m.streaming() {
            m.status = Some("cancelled".into());
            stop_tools(m);
        }
        m.id = new_id();
    }
    s.native.clear();
    s.reverted = None;
    let now = now_ms();
    s.meta = SessionMeta { id: new_id(), title: format!("{} (copy)", if s.meta.title.is_empty() { "Chat" } else { &s.meta.title }), created_at: now, updated_at: now, pinned: false, archived: false, partner: None, partner_of: None, ..s.meta };
    save_session(&s)?;
    load_session(&s.meta.id)
}

/// The chat of a second AI next to this one. It starts with everything said so far. In a project it only reads,
/// so two AIs never change the same files.
fn partner(id: &str, model_key: &str) -> Result<Session, String> {
    let main = load_session(id)?;
    if main.meta.partner_of.is_some() {
        return Err("This chat already belongs to another one.".into());
    }
    if let Some(p) = main.meta.partner.as_deref().and_then(|p| load_session(p).ok()) {
        return Ok(p);
    }
    let mut messages = main.messages;
    for m in &mut messages {
        if m.streaming() {
            m.status = Some("cancelled".into());
            stop_tools(m);
        }
        m.id = new_id();
    }
    let now = now_ms();
    let meta = SessionMeta {
        id: new_id(),
        space: main.meta.space,
        project: main.meta.project,
        worktree: main.meta.worktree,
        title: main.meta.title,
        access: if main.meta.space == Space::Code { Access::Read } else { main.meta.access },
        model_key: Some(model_key.into()),
        brand: engine::brand_of(model_key),
        partner_of: Some(id.into()),
        created_at: now,
        updated_at: now,
        ..Default::default()
    };
    let s = Session { meta, messages, ..Default::default() };
    save_session(&s)?;
    let made = s.meta.id.clone();
    update_session(id, |m| {
        m.meta.partner = Some(made.clone());
        Ok(())
    })?;
    load_session(&s.meta.id)
}

/// Ends the pair. The second chat stays, as a chat of its own.
fn part(id: &str) -> Result<SessionMeta, String> {
    let (main, other) = update_session(id, |m| Ok(m.meta.partner.take()))?;
    let Some(other) = other else { return Err("There is no second AI in this chat.".into()) };
    let (s, _) = update_session(&other, |s| {
        s.meta.partner_of = None;
        let name = s.messages.iter().rev().find_map(|m| m.model_name.clone());
        let title = if main.meta.title.is_empty() { "Chat" } else { &main.meta.title };
        s.meta.title = clip(&name.map_or(title.to_owned(), |n| format!("{title} ({n})")), 200);
        Ok(())
    })?;
    Ok(s.meta)
}

#[tauri::command]
pub async fn session_partner(id: String, model_key: String) -> Result<Session, String> {
    blocking(move || partner(&id, &model_key)).await
}

#[tauri::command]
pub async fn session_part(id: String) -> Result<SessionMeta, String> {
    blocking(move || part(&id)).await
}

#[tauri::command]
pub async fn session_fork(id: String, message_id: String) -> Result<Session, String> {
    blocking(move || fork(&id, &message_id)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub session_id: String,
    pub message_id: String,
    pub snippet: String,
}

/// A short piece of `text` around the first match (case-insensitive), or None.
fn snippet(text: &str, needle: &[char]) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let low: Vec<char> = chars.iter().map(|c| c.to_lowercase().next().unwrap_or(*c)).collect();
    let at = low.windows(needle.len()).position(|w| w == needle)?;
    let (from, to) = (at.saturating_sub(50), (at + needle.len() + 90).min(chars.len()));
    let body = chars[from..to].iter().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    Some(format!("{}{body}{}", if from > 0 { "…" } else { "" }, if to < chars.len() { "…" } else { "" }))
}

fn search(query: &str) -> Vec<SearchMatch> {
    let needle: Vec<char> = query.trim().chars().map(|c| c.to_lowercase().next().unwrap_or(c)).collect();
    let mut out = vec![];
    if needle.is_empty() {
        return out;
    }
    for meta in list_sessions() {
        let Ok(s) = load_session(&meta.id) else { continue };
        let hits = s.messages.iter().rev().filter_map(|m| snippet(&m.text(), &needle).map(|snippet| SearchMatch { session_id: meta.id.clone(), message_id: m.id.clone(), snippet }));
        out.extend(hits.take(5));
        if out.len() >= 100 {
            break;
        }
    }
    out
}

#[tauri::command]
pub async fn sessions_search(query: String) -> Result<Vec<SearchMatch>, String> {
    blocking(move || Ok(search(&query))).await
}

fn markdown(s: &Session) -> String {
    let when = |t: i64| chrono::DateTime::from_timestamp_millis(t).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M").to_string()).unwrap_or_default();
    let mut out = format!("# {}\n\n{}\n", if s.meta.title.is_empty() { "Untitled chat" } else { &s.meta.title }, when(s.meta.created_at));
    for m in &s.messages {
        let who = if m.role == "user" { "You" } else { m.model_name.as_deref().unwrap_or("AI") };
        out += &format!("\n## {who} ({})\n", when(m.created_at));
        for a in m.attachments.iter().flatten() {
            out += &format!("\nAttached: {}\n", a.name);
        }
        for p in &m.parts {
            match p {
                Part::Text { text } => out += &format!("\n{}\n", text.trim()),
                Part::Tool { tool } => out += &format!("\n- {} ({})\n", tool.title, tool.status),
                Part::Memory { title, .. } => out += &format!("\n- Saved to the vault: {title}\n"),
                Part::Thinking { .. } => {}
            }
        }
        if let Some(e) = &m.error {
            out += &format!("\nError: {e}\n");
        }
    }
    out
}

#[tauri::command]
pub async fn session_export(id: String, path: String) -> Result<(), String> {
    blocking(move || {
        let p = Path::new(&path);
        if !p.is_absolute() {
            return Err("Choose where to save the file.".into());
        }
        let mut s = load_session(&id)?;
        s.native.clear();
        s.reverted = None;
        let json = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("json"));
        write_atomic(p, &if json { serde_json::to_vec_pretty(&s).map_err(|e| e.to_string())? } else { markdown(&s).into_bytes() })
    })
    .await
}

#[tauri::command]
pub async fn settings_get(app: AppHandle) -> Result<Settings, String> {
    engine::boot(&app);
    blocking(|| Ok(settings())).await
}

#[tauri::command]
pub async fn settings_set(patch: Value) -> Result<Settings, String> {
    let before = settings().disabled_providers;
    let s = blocking(move || patch_settings(&patch)).await?;
    if s.disabled_providers != before {
        engine::providers_changed();
    }
    Ok(s)
}

// ---------- usage ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRecord {
    pub t: i64,
    pub session: String,
    pub model_key: String,
    pub name: String,
    pub brand: String,
    pub provider: String,
    pub space: Space,
    pub tokens: Tokens,
    pub ms: u64,
    /// In dollars, for the user's own API keys with a known price.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
}

static USAGE: Mutex<()> = Mutex::new(());

fn usage_file() -> PathBuf {
    paths::data_dir().join("usage.jsonl")
}

pub fn record_usage(r: &UsageRecord) -> Result<(), String> {
    use std::io::Write;
    let mut line = serde_json::to_vec(r).map_err(|e| e.to_string())?;
    line.push(b'\n');
    let _w = lock(&USAGE);
    std::fs::OpenOptions::new().create(true).append(true).open(usage_file()).and_then(|mut f| f.write_all(&line)).map_err(|e| format!("Couldn't save usage: {}", crate::workspace::io_reason(&e)))
}

pub fn usage_records() -> Vec<UsageRecord> {
    let _w = lock(&USAGE);
    let bytes = std::fs::read(usage_file()).unwrap_or_default();
    // A line cut short by a crash is skipped.
    bytes.split(|b| *b == b'\n').filter_map(|l| serde_json::from_slice(l).ok()).collect()
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRow {
    #[serde(flatten)]
    pub tokens: Tokens,
    pub turns: u64,
    pub avg_ms: u64,
}

impl UsageRow {
    /// `avg_ms` holds the sum until `done`.
    fn add(&mut self, r: &UsageRecord) {
        let (a, b) = (&mut self.tokens, &r.tokens);
        a.input += b.input;
        a.output += b.output;
        a.thinking += b.thinking;
        a.cached += b.cached;
        a.total += b.total;
        self.turns += 1;
        self.avg_ms += r.ms;
    }
    fn done(mut self) -> Self {
        self.avg_ms /= self.turns.max(1);
        self
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageDay {
    #[serde(flatten)]
    pub row: UsageRow,
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_model: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageModel {
    #[serde(flatten)]
    pub row: UsageRow,
    pub model_key: String,
    pub name: String,
    pub brand: String,
    pub provider: String,
}

#[derive(Debug, Serialize)]
pub struct UsageProvider {
    #[serde(flatten)]
    pub row: UsageRow,
    pub provider: String,
}

#[derive(Debug, Serialize)]
pub struct UsageSpace {
    #[serde(flatten)]
    pub row: UsageRow,
    pub space: Space,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    pub days: Vec<UsageDay>,
    pub by_model: Vec<UsageModel>,
    pub by_provider: Vec<UsageProvider>,
    pub by_space: Vec<UsageSpace>,
    pub total: UsageRow,
    pub today: UsageRow,
    pub total_sessions: usize,
    pub streak: u32,
    pub longest_streak: u32,
    /// The longest single reply in this range.
    pub longest_ms: u64,
}

/// (current, longest) runs of consecutive days. Today without a message yet does not break the current one.
fn streaks(active: &BTreeSet<chrono::NaiveDate>, today: chrono::NaiveDate) -> (u32, u32) {
    let (mut longest, mut run, mut prev) = (0, 0, None);
    for d in active {
        run = if prev.is_some_and(|p: chrono::NaiveDate| p.succ_opt() == Some(*d)) { run + 1 } else { 1 };
        longest = longest.max(run);
        prev = Some(*d);
    }
    let live = prev.is_some_and(|p| p >= today || p.succ_opt() == Some(today));
    (if live { run } else { 0 }, longest)
}

fn aggregate(records: &[UsageRecord], days: u32, today: chrono::NaiveDate, date_of: impl Fn(i64) -> Option<chrono::NaiveDate>) -> UsageStats {
    let days = days.clamp(1, 3660);
    let first = today - chrono::Days::new(days as u64 - 1);
    type Day<'a> = (UsageRow, HashMap<&'a str, (u64, u64)>);
    let mut per_day: BTreeMap<chrono::NaiveDate, Day> = first.iter_days().take(days as usize).map(|d| (d, Default::default())).collect();
    let (mut models, mut providers, mut spaces) = (HashMap::<&str, (UsageRow, &UsageRecord)>::new(), BTreeMap::<&str, UsageRow>::new(), [UsageRow::default(), UsageRow::default()]);
    let (mut total, mut sessions, mut active, mut longest_ms) = (UsageRow::default(), BTreeSet::new(), BTreeSet::new(), 0);
    for r in records {
        let Some(d) = date_of(r.t) else { continue };
        active.insert(d);
        let Some((row, by)) = per_day.get_mut(&d) else { continue };
        row.add(r);
        let m = by.entry(&r.name).or_default();
        *m = (m.0 + r.tokens.total, m.1 + 1);
        let e = models.entry(&r.model_key).or_insert((UsageRow::default(), r));
        e.0.add(r);
        e.1 = r; // newest name wins
        providers.entry(&r.provider).or_default().add(r);
        spaces[r.space as usize].add(r);
        total.add(r);
        longest_ms = longest_ms.max(r.ms);
        sessions.insert(&r.session);
    }
    let (streak, longest_streak) = streaks(&active, today);
    let mut by_model: Vec<UsageModel> = models.into_iter().map(|(k, (row, r))| UsageModel { row: row.done(), model_key: k.into(), name: r.name.clone(), brand: r.brand.clone(), provider: r.provider.clone() }).collect();
    by_model.sort_by(|a, b| (b.row.tokens.total, b.row.turns, &a.name).cmp(&(a.row.tokens.total, a.row.turns, &b.name)));
    let [chat, code] = spaces;
    UsageStats {
        today: per_day.get(&today).map(|d| d.0.clone().done()).unwrap_or_default(),
        days: per_day
            .into_iter()
            .map(|(d, (row, by))| UsageDay { row: row.done(), date: d.format("%Y-%m-%d").to_string(), top_model: by.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(a.0))).map(|m| m.0.to_owned()) })
            .collect(),
        by_model,
        by_provider: providers.into_iter().map(|(p, row)| UsageProvider { row: row.done(), provider: p.into() }).collect(),
        by_space: [(chat, Space::Chat), (code, Space::Code)].into_iter().filter(|s| s.0.turns > 0).map(|(row, space)| UsageSpace { row: row.done(), space }).collect(),
        total: total.done(),
        total_sessions: sessions.len(),
        streak,
        longest_streak,
        longest_ms,
    }
}

/// Writes the profile card where the user chose to save it.
#[tauri::command]
pub async fn profile_card_save(path: String, png: Vec<u8>) -> Result<(), String> {
    blocking(move || save_card(Path::new(&path), &png)).await
}

fn save_card(path: &Path, png: &[u8]) -> Result<(), String> {
    if !path.is_absolute() || !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) {
        return Err("Save the card as a .png file.".into());
    }
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("The card could not be made into a picture. Try again.".into());
    }
    std::fs::write(path, png).map_err(|e| format!("The card could not be saved: {e}"))
}

/// Saves the moving card. The body is the length of the path (4 bytes), the path, then the video.
#[tauri::command]
pub async fn profile_video_save(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else { return Err("The video could not be saved. Try again.".into()) };
    let body = body.clone();
    blocking(move || {
        let (path, video) = video_parts(&body).ok_or("The video could not be saved. Try again.")?;
        save_video(Path::new(path), video)
    })
    .await
}

fn video_parts(body: &[u8]) -> Option<(&str, &[u8])> {
    let (len, rest) = body.split_first_chunk::<4>()?;
    let (path, video) = rest.split_at_checked(u32::from_le_bytes(*len) as usize)?;
    Some((std::str::from_utf8(path).ok()?, video))
}

fn save_video(path: &Path, video: &[u8]) -> Result<(), String> {
    let is = |e: &str| path.extension().is_some_and(|x| x.eq_ignore_ascii_case(e));
    let good = (is("mp4") && video.get(4..8) == Some(b"ftyp")) || (is("webm") && video.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]));
    if !path.is_absolute() || !good {
        return Err("The card could not be made into a video. Try again.".into());
    }
    std::fs::write(path, video).map_err(|e| format!("The card could not be saved: {e}"))
}

#[tauri::command]
pub async fn usage_stats(days: u32) -> Result<UsageStats, String> {
    blocking(move || {
        let local = |t: i64| chrono::DateTime::from_timestamp_millis(t).map(|d| d.with_timezone(&chrono::Local).date_naive());
        Ok(aggregate(&usage_records(), days, chrono::Local::now().date_naive(), local))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn rec(day: i64, key: &str, space: Space, total: u64) -> UsageRecord {
        UsageRecord { t: day, session: format!("s{day}"), model_key: key.into(), name: key.to_uppercase(), brand: "gemini".into(), provider: key.split(':').next().unwrap().into(), space, cost: None, tokens: Tokens { input: total, total, ..Default::default() }, ms: 100 * total }
    }

    #[test]
    fn revert_makes_the_ai_forget_and_can_be_undone() {
        let m = |id: &str| Message { id: id.into(), ..Default::default() };
        let all: Vec<Message> = ["u1", "a1", "u2", "a2", "u3", "a3"].map(m).into();
        let mut s = Session { messages: all.clone(), ..Default::default() };
        s.native.insert("opencode".into(), Default::default());
        revert(&mut s, "u3", Some("newest".into())).unwrap();
        assert!(s.native.is_empty() && s.messages == all[..4]);
        revert(&mut s, "u2", Some("older".into())).unwrap();
        assert_eq!(s.messages, all[..2]);
        assert_eq!(s.reverted.as_ref().unwrap().files.as_deref(), Some("newest"));
        assert!(revert(&mut s, "u3", None).is_err() && s.reverted.is_some());
        s.native.insert("opencode".into(), Default::default());
        unrevert(&mut s).unwrap();
        assert!(s.messages == all && s.reverted.is_none() && s.native.is_empty());
        assert!(unrevert(&mut s).is_err());
    }

    #[test]
    fn profile_handle_is_optional_and_kept_simple() {
        let old: Profile = serde_json::from_str(r#"{"name":"Ada","avatar":null}"#).unwrap();
        assert_eq!((old.name.as_str(), old.handle.as_str()), ("Ada", ""));
        let s = merged(&Settings::default(), &serde_json::json!({"profile":{"name":"Ada","handle":"@Ada Love_1!","avatar":null}})).unwrap();
        assert_eq!(s.profile.handle, "adalove_1");
    }

    #[test]
    fn profile_card_only_writes_png_files() {
        let t = crate::workspace::testing::Temp::new();
        let png = b"\x89PNG\r\n\x1a\nrest";
        assert!(save_card(&t.0.join("card.exe"), png).is_err());
        assert!(save_card(&t.0.join("card.png"), b"MZ").is_err());
        assert!(save_card(Path::new("card.png"), png).is_err());
        save_card(&t.0.join("card.png"), png).unwrap();
        let film = b"\0\0\0\x18ftypmp42";
        assert!(save_video(&t.0.join("card.exe"), film).is_err() && save_video(&t.0.join("card.mp4"), b"MZ").is_err() && save_video(Path::new("card.mp4"), film).is_err());
        save_video(&t.0.join("card.mp4"), film).unwrap();
        assert_eq!(video_parts(b"\x02\0\0\0abXY"), Some(("ab", &b"XY"[..])));
        assert_eq!(video_parts(b"\xff\0\0\0ab"), None);
        assert_eq!(std::fs::read(t.0.join("card.png")).unwrap(), png);
    }

    #[test]
    fn usage_covers_every_day_and_counts_streaks() {
        let today = NaiveDate::from_ymd_opt(2026, 3, 10).unwrap();
        // `t` is "days before today" here, so the test does not depend on the time zone.
        let of = |t: i64| Some(today - chrono::Days::new(t as u64));
        let recs = [rec(40, "a:x", Space::Chat, 9), rec(9, "a:x", Space::Chat, 5), rec(8, "a:x", Space::Chat, 5), rec(7, "a:x", Space::Chat, 5), rec(1, "a:x", Space::Code, 10), rec(1, "b:y", Space::Chat, 30), rec(1, "b:y", Space::Chat, 10)];
        let u = aggregate(&recs, 7, today, of);
        assert_eq!(u.days.len(), 7);
        assert_eq!((u.days[0].date.as_str(), u.days[6].date.as_str()), ("2026-03-04", "2026-03-10"));
        assert_eq!(u.days[5].row.tokens.total, 50);
        assert_eq!(u.days[5].top_model.as_deref(), Some("B:Y"));
        assert_eq!(u.days[6].row.turns, 0);
        assert_eq!((u.total.turns, u.total.tokens.total, u.total.avg_ms), (3, 50, 1666));
        assert_eq!(u.by_model[0].model_key, "b:y");
        assert_eq!((u.by_provider.len(), u.by_space.len(), u.today.turns, u.total_sessions), (2, 2, 0, 1));
        assert_eq!((u.streak, u.longest_streak), (1, 3));
        assert_eq!(u.longest_ms, recs.iter().filter(|r| r.t < 7).map(|r| r.ms).max().unwrap());
        assert_eq!(aggregate(&recs, 60, today, of).total.turns, 7);
        assert_eq!(aggregate(&[], 1, today, of).days.len(), 1);
    }

    #[test]
    fn session_json_matches_the_contract() {
        let s = Session { meta: SessionMeta { id: "a".into(), agent: Some("reviewer".into()), message_count: 1, ..Default::default() }, messages: vec![Message { id: "m".into(), role: "assistant".into(), parts: vec![Part::Memory { title: "t".into(), path: "p".into() }], duration_ms: Some(3), ..Default::default() }], ..Default::default() };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!((v["id"].as_str(), v["space"].as_str(), v["access"].as_str(), v["agent"].as_str(), v["messageCount"].as_i64()), (Some("a"), Some("chat"), Some("ask"), Some("reviewer"), Some(1)));
        assert_eq!(v["messages"][0]["parts"][0]["type"], "memory");
        assert_eq!(v["messages"][0]["durationMs"], 3);
        assert!(v.get("native").is_none() && v.get("project").is_none());
        assert_eq!(serde_json::from_value::<Session>(v).unwrap(), s);
        let blank = serde_json::to_value(SessionMeta { id: "b".into(), ..Default::default() }).unwrap();
        assert!(blank.get("agent").is_none());
    }

    #[test]
    fn modes_and_rules_load_safely() {
        let mode = |t: &str| serde_json::from_str::<Access>(t).unwrap();
        assert_eq!([mode("\"read\""), mode("\"edits\""), mode("\"full\""), mode("\"yolo\""), mode("null"), mode("7")], [Access::Read, Access::Edits, Access::Full, Access::Ask, Access::Ask, Access::Ask]);
        assert_eq!(serde_json::to_value(Access::Edits).unwrap(), "edits");
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(old.permission_rules.is_empty());
        assert_eq!(tidy(Settings { default_access: Access::Full, ..old.clone() }).default_access, Access::Ask);
        let s: Settings = serde_json::from_str(r#"{"permissionRules":[{"id":"a","effect":"deny","kind":"command","pattern":" del * "},{"id":"a","effect":"whatever","kind":"web","pattern":"x.com"},{"effect":"allow","kind":"command","pattern":"*"},{"effect":"allow","kind":"nope","pattern":"x"},7]}"#).unwrap();
        assert_eq!(s.permission_rules.iter().map(|r| (r.effect, r.pattern.as_str())).collect::<Vec<_>>(), [(Effect::Deny, "del *"), (Effect::Ask, "x.com")]);
        assert_ne!(s.permission_rules[0].id, s.permission_rules[1].id);
        let one = |effect: &str, kind: &str, p: String| serde_json::json!({"id":"","effect":effect,"kind":kind,"pattern":p});
        let set = |l: Vec<Value>| merged(&s, &serde_json::json!({ "permissionRules": l }));
        assert_eq!(set(vec![one("allow", "edit", "src/**".into())]).unwrap().permission_rules.len(), 1);
        for bad in [one("allow", "command", "*".into()), one("allow", "tool", "**".into()), one("deny", "edit", " ".into()), one("deny", "edit", "a\nb".into()), one("maybe", "edit", "a".into())] {
            assert!(set(vec![bad]).is_err());
        }
        assert!(set((0..201).map(|i| one("ask", "command", format!("c{i}"))).collect()).is_err());
        assert_eq!(set((0..200).map(|i| one("ask", "command", format!("c{i}"))).collect()).unwrap().permission_rules.len(), 200);
    }

    #[test]
    fn settings_merge_and_repair_themselves() {
        let old: Settings = serde_json::from_str(r#"{"theme":"daylight"}"#).unwrap();
        assert!(old.capabilities.web_search && !old.capabilities.browser_control && old.appearance.accent == "company");
        let s = merged(&old, &serde_json::json!({"capabilities":{"mcp":false},"appearance":{"corners":"round","background":"data:image/png;base64,AA"},"fontSize":99})).unwrap();
        assert!(!s.capabilities.mcp && s.capabilities.skills && s.theme == "daylight" && s.font_size == 18);
        assert_eq!((s.appearance.corners.as_str(), s.appearance.code_font_size, s.appearance.background.is_some()), ("round", 13, true));
        let s = merged(&s, &serde_json::json!({"appearance":{"background":null,"accent":"red","backgroundDim":200}})).unwrap();
        assert_eq!((s.appearance.background.clone(), s.appearance.accent.as_str(), s.appearance.background_dim, s.appearance.corners.as_str()), (None, "company", 95, "round"));
        assert!(merged(&s, &serde_json::json!({"appearance":{"background":"x".repeat(BACKGROUND_MAX + 1)}})).is_err());
        assert!(merged(&s, &serde_json::json!({"capabilities":{"mcp":"yes"}})).is_err());
        let v = serde_json::to_value(&s).unwrap();
        assert!(v["capabilities"]["browserControl"].is_boolean() && v["appearance"]["background"].is_null() && v["appearance"]["uiFont"] == "geist");
    }

    #[test]
    fn patches_only_touch_allowed_fields() {
        let mut m = SessionMeta { id: "x".into(), goal: Some("g".into()), ..Default::default() };
        apply_patch(&mut m, &serde_json::json!({"title":"  New  name ","pinned":true,"access":"full","agent":" reviewer ","goal":""})).unwrap();
        assert_eq!((m.title.as_str(), m.pinned, m.access, m.agent.as_deref(), m.goal.clone()), ("New name", true, Access::Full, Some("reviewer"), None));
        apply_patch(&mut m, &serde_json::json!({"agent": ""})).unwrap();
        assert_eq!(m.agent, None);
        apply_patch(&mut m, &serde_json::json!({"agent": "plan"})).unwrap();
        assert_eq!(m.agent.as_deref(), Some("plan"));
        apply_patch(&mut m, &serde_json::json!({"agent": null})).unwrap();
        assert_eq!(m.agent, None);
        assert!(apply_patch(&mut m, &serde_json::json!({"agent": 123})).is_err());
        assert!(apply_patch(&mut m, &serde_json::json!({"id":"evil"})).is_err());
        assert!(sessions().file("../x").is_err() && sessions().file("a/b").is_err() && sessions().file("").is_err());
    }

    #[test]
    fn search_snippets_ignore_case() {
        let n: Vec<char> = "hello".chars().collect();
        assert_eq!(snippet("Say HeLLo there", &n).as_deref(), Some("Say HeLLo there"));
        assert_eq!(snippet("nothing", &n), None);
    }
}
