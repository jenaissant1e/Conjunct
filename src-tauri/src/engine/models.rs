//! Which AIs are connected, which models they offer and how much of the plan is left. Only what the engines report.
use super::acp::SlashCommand;
use super::proc;
use crate::workspace::{lock, now_ms, write_atomic};
use crate::{paths, store};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::Duration;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub key: String,
    pub provider: String,
    pub id: String,
    pub name: String,
    pub brand: String,
    pub company: String,
    pub efforts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<u64>,
    /// The name of the user's own API it comes from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    pub free: bool,
    pub vision: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub id: String,
    pub name: String,
    /// connected | signedOut | notInstalled | error | checking
    pub state: String,
    pub enabled: bool,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub model_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    pub provider: String,
    pub group: String,
    /// 5h | week | month | other
    pub window: String,
    pub label: String,
    pub used_percent: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
}

/// Who made a model: (logo, company), from its id and name.
pub fn maker(id: &str, name: &str) -> (&'static str, &'static str) {
    const LIST: [(&[&str], &str, &str); 15] = [
        (&["claude", "opus", "sonnet", "haiku", "fable"], "claude", "Anthropic"),
        (&["gemini", "gemma", "orchestrator"], "gemini", "Google"),
        (&["deepseek"], "deepseek", "DeepSeek"),
        (&["grok"], "grok", "xAI"),
        (&["kimi", "moonshot"], "kimi", "Moonshot AI"),
        (&["qwen", "qwq"], "qwen", "Alibaba"),
        (&["glm", "zai"], "zai", "Z.ai"),
        (&["minimax"], "minimax", "MiniMax"),
        (&["mimo"], "xiaomimimo", "Xiaomi"),
        (&["muse", "llama"], "meta", "Meta"),
        (&["nemotron", "nvidia"], "nvidia", "NVIDIA"),
        (&["stepfun", "step"], "stepfun", "StepFun"),
        (&["hunyuan", "hy"], "hunyuan", "Tencent"),
        (&["longcat"], "longcat", "Meituan"),
        (&["gpt", "codex", "o1", "o3", "o4", "openai"], "openai", "OpenAI"),
    ];
    let text = format!("{} {}", id.rsplit('/').next().unwrap_or(id), name).to_ascii_lowercase();
    // Whole words, ignoring the version stuck to them ("hy4", "qwen3.8", "step-5").
    for word in text.split(|c: char| !c.is_ascii_alphanumeric()) {
        for (keys, brand, company) in LIST {
            if keys.iter().any(|k| word == *k || word.strip_prefix(k).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))) {
                return (brand, company);
            }
        }
    }
    ("opencode", "OpenCode")
}

fn clean_name(name: &str) -> String {
    let n = name.rsplit(" / ").next().unwrap_or(name).trim();
    n.strip_suffix(" Free").unwrap_or(n).trim().to_owned()
}

pub fn default_effort(efforts: &[String]) -> Option<String> {
    let has = |w: &str| efforts.iter().find(|e| *e == w).cloned();
    has("medium").or_else(|| has("high")).or_else(|| efforts.first().cloned())
}

fn antigravity_default_effort(efforts: &[String]) -> Option<String> {
    let has = |w: &str| efforts.iter().find(|e| *e == w).cloned();
    has("medium").or_else(|| has("low")).or_else(|| efforts.first().cloned())
}

/// OpenCode's `GET /api/model`.
pub fn opencode_models(v: &Value) -> Vec<Model> {
    let mut out: Vec<Model> = v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["enabled"] != false && m["status"] != "deprecated")
        .filter_map(|m| {
            let (provider, id, name) = (m["providerID"].as_str()?, m["id"].as_str()?, m["name"].as_str().unwrap_or_default());
            let zero = m["cost"].as_array().is_some_and(|c| !c.is_empty() && c.iter().all(|x| x["input"].as_f64() == Some(0.0) && x["output"].as_f64() == Some(0.0)));
            let free = id.ends_with("-free") || (provider == "opencode" && zero);
            // Paid models of the "opencode" provider need separate billing.
            let own = super::apis::is_ours(provider);
            if !own && provider != "opencode-go" && !(provider == "opencode" && free) {
                return None;
            }
            let full = format!("{provider}/{id}");
            let (brand, company) = match maker(id, name) {
                ("opencode", _) if own => ("api", "Your APIs"),
                known => known,
            };
            let efforts: Vec<String> = m["variants"].as_array().into_iter().flatten().filter_map(|x| x["id"].as_str().map(Into::into)).collect();
            Some(Model {
                key: format!("opencode:{full}"),
                provider: "opencode".into(),
                name: clean_name(if name.is_empty() { id } else { name }),
                id: full,
                brand: brand.into(),
                company: company.into(),
                default_effort: default_effort(&efforts),
                efforts,
                // For a model nobody describes OpenCode only guesses.
                context: m["limit"]["context"].as_u64().filter(|c| *c > 0),
                via: own.then(|| super::apis::list().into_iter().find(|a| a.id == provider).map(|a| a.name)).flatten(),
                free,
                vision: m["capabilities"]["input"].as_array().is_some_and(|i| i.iter().any(|x| x == "image")),
            })
        })
        .collect();
    out.sort_by(|a, b| (a.free, a.name.to_lowercase(), &a.id).cmp(&(b.free, b.name.to_lowercase(), &b.id)));
    out
}

const LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// `agy models`: one line per model and effort, folded into one model with efforts.
pub fn antigravity_models(text: &str) -> Vec<Model> {
    let mut out: Vec<Model> = vec![];
    for (slug, name) in text.lines().filter_map(|l| l.trim().split_once('\t')) {
        let (slug, name) = (slug.trim(), name.trim());
        if slug.is_empty() || slug.contains(' ') {
            continue;
        }
        let level = LEVELS.iter().find(|l| slug.strip_suffix(**l).is_some_and(|b| b.ends_with('-')) && name.to_ascii_lowercase().ends_with(&format!("({l})")));
        let (id, name) = match level {
            Some(l) => (&slug[..slug.len() - l.len() - 1], name.rsplit_once('(').map_or(name, |n| n.0).trim()),
            None => (slug, name),
        };
        if !out.iter().any(|m| m.id == id) {
            let (brand, company) = maker(id, name);
            out.push(Model { key: format!("antigravity:{id}"), provider: "antigravity".into(), id: id.into(), name: name.into(), brand: brand.into(), company: company.into(), vision: true, ..Default::default() });
        }
        if let (Some(m), Some(l)) = (out.iter_mut().find(|m| m.id == id), level) {
            m.efforts.push((*l).into());
        }
    }
    for m in &mut out {
        // Antigravity lists its default level first, except where the list simply goes up.
        let first = m.efforts.first().cloned();
        m.efforts.sort_by_key(|e| LEVELS.iter().position(|l| l == e));
        m.default_effort = if first == m.efforts.first().cloned() { antigravity_default_effort(&m.efforts) } else { first };
    }
    out
}

/// `agy usage`: group, limit name, percent left, reset time.
pub fn antigravity_quota(text: &str) -> Vec<Quota> {
    text.lines()
        .filter_map(|l| {
            let mut f = l.split('\t').map(str::trim);
            let (group, limit, left) = (f.next()?, f.next()?, f.next()?);
            let left: f64 = left.strip_suffix('%')?.trim().parse().ok()?;
            let low = limit.to_ascii_lowercase();
            let (window, label) = window(&low).unwrap_or(("other", limit));
            Some(Quota {
                provider: "antigravity".into(),
                group: group.into(),
                window: window.into(),
                label: label.into(),
                used_percent: (100.0 - left).clamp(0.0, 100.0),
                resets_at: f.next().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp_millis()),
            })
        })
        .collect()
}

fn window(low: &str) -> Option<(&'static str, &'static str)> {
    if low.contains("five hour") || low.contains("5 hour") || low.contains("5-hour") {
        Some(("5h", "5-hour limit"))
    } else if low.contains("week") {
        Some(("week", "Weekly limit"))
    } else if low.contains("month") {
        Some(("month", "Monthly limit"))
    } else {
        None
    }
}

/// OpenCode's official `GET /api/experimental/usage/limits`.
pub fn opencode_quota(v: &Value) -> Vec<Quota> {
    let d = &v["data"];
    let row = |group: String, window: &str, label: &str, used: f64, reset: &Value| Quota { provider: "opencode".into(), group, window: window.into(), label: label.into(), used_percent: used.clamp(0.0, 100.0), resets_at: reset.as_f64().filter(|r| *r > 0.0).map(|r| r as i64) };
    let mut out = vec![];
    for (k, w, label) in [("rolling", "5h", "5-hour limit"), ("weekly", "week", "Weekly limit"), ("monthly", "month", "Monthly limit")] {
        let m = &d["go"][k];
        if let Some(p) = m["percent"].as_f64() {
            out.push(row("OpenCode Go".into(), w, label, p, &m["resetsAt"]));
        }
    }
    for b in d["budgets"].as_array().into_iter().flatten() {
        if let (Some(limit), Some(spent)) = (b["limit"].as_f64().filter(|l| *l > 0.0), b["spent"].as_f64()) {
            out.push(row("OpenCode budget".into(), "other", &format!("${spent:.2} of ${limit:.2}"), spent / limit * 100.0, &b["resetsAt"]));
        }
    }
    out
}

// ---------- cache ----------

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
struct Cache {
    models: BTreeMap<String, Vec<Model>>,
    status: BTreeMap<String, ProviderStatus>,
    plan: String,
    /// Context sizes seen while chatting, for engines that don't list them.
    context: BTreeMap<String, u64>,
    /// "provider|folder" -> its slash commands.
    commands: BTreeMap<String, Vec<SlashCommand>>,
    #[serde(skip)]
    checked: HashMap<String, i64>,
    #[serde(skip)]
    quota: HashMap<String, (i64, Vec<Quota>)>,
    /// Models the plan turned down; offered again after the next sign-in or start.
    #[serde(skip)]
    refused: Vec<String>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
/// One check per provider at a time; a second caller waits and uses the first one's answer.
static OPENCODE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static ANTIGRAVITY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CODEX: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CLAUDE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn gate(provider: &str) -> &'static tokio::sync::Mutex<()> {
    match provider {
        "antigravity" => &ANTIGRAVITY,
        "claude" => &CLAUDE,
        "codex" => &CODEX,
        _ => &OPENCODE,
    }
}

fn cache_file() -> std::path::PathBuf {
    paths::data_dir().join("engine").join("models.json")
}

fn cache<R>(f: impl FnOnce(&mut Cache) -> R) -> R {
    f(lock(&CACHE).get_or_insert_with(|| std::fs::read(cache_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()))
}

fn save_cache() {
    if let Ok(b) = cache(|c| serde_json::to_vec(c)) {
        let _ = std::fs::create_dir_all(paths::data_dir().join("engine"));
        let _ = write_atomic(&cache_file(), &b);
    }
}

pub fn enabled(provider: &str) -> bool {
    !store::settings().disabled_providers.iter().any(|p| p == provider)
}

/// Models of the providers that are switched on, from the last check.
pub fn known() -> Vec<Model> {
    cache(|c| super::PROVIDERS.iter().filter(|p| enabled(p)).flat_map(|p| c.models.get(*p).cloned().unwrap_or_default()).filter(|m| !c.refused.contains(&m.key)).map(|mut m| {
        m.context = m.context.or_else(|| c.context.get(&m.key).copied());
        m
    }).collect())
}

/// The plan does not include this model: stop offering it.
pub fn refused(key: &str) {
    cache(|c| c.refused.push(key.into()));
    super::emit("vc:models", &known());
}

pub fn has_models(provider: &str) -> bool {
    cache(|c| c.models.get(provider).is_some_and(|m| !m.is_empty()))
}

/// A model by key. One that is not in the list any more still gets a name and a logo.
pub fn find(key: &str) -> Option<Model> {
    let (provider, id) = key.split_once(':')?;
    let provider = super::PROVIDERS.iter().find(|p| **p == provider)?;
    if let Some(m) = cache(|c| c.models.get(*provider)?.iter().find(|m| m.key == key).cloned()) {
        return Some(m);
    }
    let last = id.rsplit('/').next().unwrap_or(id);
    let (brand, company) = maker(last, "");
    Some(Model { key: key.into(), provider: (*provider).into(), id: id.into(), name: last.into(), brand: brand.into(), company: company.into(), ..Default::default() })
}

pub fn learn_context(key: &str, size: u64) {
    if size > 0 && cache(|c| c.context.insert(key.into(), size)) != Some(size) {
        save_cache();
    }
}

pub fn commands(provider: &str, folder: &str) -> Option<Vec<SlashCommand>> {
    cache(|c| c.commands.get(&format!("{provider}|{folder}")).cloned())
}

pub fn learn_commands(provider: &str, folder: &str, list: Vec<SlashCommand>) {
    let key = format!("{provider}|{folder}");
    if cache(|c| c.commands.insert(key, list.clone())).as_ref() != Some(&list) {
        save_cache();
    }
}

pub fn learn_plan(plan: &str) {
    let changed = cache(|c| {
        let new = c.plan != plan;
        c.plan = plan.into();
        if let Some(s) = c.status.get_mut("antigravity").filter(|s| s.state == "connected") {
            s.detail = plan.into();
        }
        new
    });
    if changed {
        save_cache();
        super::emit("vc:providers", &statuses());
    }
}

fn status(id: &str, state: &str, detail: &str) -> ProviderStatus {
    ProviderStatus { id: id.into(), name: proc::name(id).into(), state: state.into(), enabled: enabled(id), detail: detail.into(), version: None, model_count: 0 }
}

/// The last known state of both providers; "checking" until the first check is done.
pub fn statuses() -> Vec<ProviderStatus> {
    let l: Vec<ProviderStatus> = super::PROVIDERS
        .iter()
        .map(|p| {
            if proc::exe(p).is_none() {
                return status(p, "notInstalled", proc::missing(p));
            }
            let checked = cache(|c| c.checked.contains_key(*p));
            let mut s = cache(|c| c.status.get(*p).cloned()).filter(|_| checked).unwrap_or_else(|| status(p, "checking", "Checking the connection"));
            s.enabled = enabled(p);
            s.model_count = cache(|c| c.models.get(*p).map_or(0, Vec::len));
            s
        })
        .collect();
    l
}

fn store_result(id: &str, s: ProviderStatus, models: Option<Vec<Model>>) {
    let changed = cache(|c| {
        c.checked.insert(id.into(), now_ms());
        c.status.insert(id.into(), s);
        match models.filter(|m| !m.is_empty()) {
            Some(m) if c.models.get(id) != Some(&m) => {
                c.models.insert(id.into(), m);
                true
            }
            _ => false,
        }
    });
    save_cache();
    super::emit("vc:providers", &statuses());
    if changed {
        super::emit("vc:models", &known());
    }
}

// ---------- asking the engines ----------

async fn check_antigravity() {
    let id = "antigravity";
    if proc::exe(id).is_none() {
        return store_result(id, status(id, "notInstalled", proc::missing(id)), None);
    }
    let version = proc::run(id, &["--version"], 60).await.ok().map(|d| d.out.trim().to_owned()).filter(|v| !v.is_empty());
    let mut found = status(id, "error", "");
    let mut models = None;
    for attempt in 0..2 {
        // Listing models needs a working sign-in, so it proves the connection.
        match proc::run(id, &["--no-server", "models"], 90).await {
            Ok(d) => {
                let l = antigravity_models(&d.out);
                if !l.is_empty() {
                    let plan = cache(|c| c.plan.clone());
                    found = status(id, "connected", if plan.is_empty() { "Signed in with Google" } else { &plan });
                    models = Some(l);
                    break;
                }
                let why = super::acp::explain(id, &proc::last_line(&d.err));
                let out = why.contains("signed out") || matches!(proc::run(id, &["--no-server", "login", "--status"], 60).await, Ok(s) if !s.ok && !super::acp::explain(id, &s.err).contains("internet"));
                found = if out { status(id, "signedOut", "Signed out. Sign in to use its models.") } else { status(id, "error", &why) };
                if out {
                    break;
                }
            }
            Err(e) => found = status(id, "error", &e),
        }
        if attempt == 0 {
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    found.version = version;
    store_result(id, found, models);
}

/// A private OpenCode server for a few seconds: it knows every model's details and the plan limits.
struct Server {
    base: String,
    auth: String,
    _run: proc::Running,
}

impl Server {
    async fn start() -> Result<Server, String> {
        let pass = uuid::Uuid::new_v4().simple().to_string();
        let (own, keys) = (super::apis::list(), super::apis::env());
        let config = serde_json::json!({"providers": super::apis::config(&own)}).to_string();
        let mut env: Vec<(&str, &str)> = vec![("OPENCODE_SERVER_PASSWORD", &pass)];
        if !own.is_empty() {
            env.push(("OPENCODE_CONFIG_CONTENT", &config));
            env.extend(keys.iter().map(|(k, v)| (k.as_str(), v.as_str())));
        }
        let (run, stdin, out) = proc::start(&proc::need("opencode")?, &["serve", "--hostname", "127.0.0.1", "--port", "0"], &proc::scratch(), &env)?;
        drop(stdin);
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut tx = Some(tx);
        tauri::async_runtime::spawn(proc::lines(out, move |l| {
            if let Some(url) = l.find("http://127.0.0.1:").map(|i| l[i..].split_whitespace().next().unwrap_or_default().trim_end_matches('/').to_owned()) {
                if let Some(t) = tx.take() {
                    let _ = t.send(url);
                }
            }
        }));
        let base = tokio::time::timeout(Duration::from_secs(90), rx).await.ok().and_then(Result::ok).ok_or_else(|| {
            let e = run.last_error();
            if e.is_empty() { "OpenCode did not start. Try again.".to_string() } else { super::acp::explain("opencode", &e) }
        })?;
        Ok(Server { base, auth: format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("opencode:{pass}"))), _run: run })
    }

    async fn get(&self, path: &str) -> Result<Value, String> {
        let (url, auth) = (format!("{}{path}", self.base), self.auth.clone());
        crate::workspace::blocking(move || {
            let mut r = ureq::get(&url).config().timeout_global(Some(Duration::from_secs(45))).build().header("authorization", &auth).call().map_err(|e| format!("OpenCode did not answer: {e}"))?;
            r.body_mut().read_json::<Value>().map_err(|e| format!("OpenCode sent an unreadable answer: {e}"))
        })
        .await
    }
}

/// Models carry the account's header once the sign-in has loaded; before that the list is the public catalogue.
fn signed_in(models: &Value) -> bool {
    models["data"].as_array().into_iter().flatten().any(|m| m["headers"]["x-opencode-org-id"].is_string())
}

async fn check_opencode() {
    let id = "opencode";
    if proc::exe(id).is_none() {
        return store_result(id, status(id, "notInstalled", proc::missing(id)), None);
    }
    let r: Result<(ProviderStatus, Option<Vec<Model>>), String> = async {
        let s = Server::start().await?;
        let version = s.get("/api/info").await.ok().and_then(|v| ["version"].iter().find_map(|k| v[k].as_str().or_else(|| v["data"][k].as_str()).map(str::to_owned)));
        let limits = s.get("/api/experimental/usage/limits").await;
        let own = super::apis::list().len();
        let (mut last, mut same, mut list) = (0, 0, Value::Null);
        // The list grows while OpenCode loads; wait until it is ours and has settled.
        for _ in 0..25 {
            if let Ok(v) = s.get("/api/model").await {
                let n = v["data"].as_array().map_or(0, Vec::len);
                same = if n == last && n > 0 { same + 1 } else { 0 };
                last = n;
                list = v;
                if same >= 1 && signed_in(&list) || same >= if own > 0 { 4 } else { 7 } {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(1200)).await;
        }
        let account = limits.as_ref().ok().filter(|l| l["data"].is_object());
        if let Some(l) = account {
            let q = opencode_quota(l);
            cache(|c| c.quota.insert(id.into(), (now_ms(), q)));
        }
        let mut models = opencode_models(&list);
        let go = models.iter().any(|m| m.id.starts_with("opencode-go/")) && signed_in(&list);
        let plan = go || account.is_some();
        if !plan {
            // Signed out, the catalogue has models this account can't use; the user's own APIs still work.
            models.retain(|m| m.via.is_some());
        }
        let mut st = if !plan && !models.is_empty() {
            status(id, "connected", "Your own API keys")
        } else if plan {
            status(id, "connected", if go { "OpenCode Go" } else { "Signed in" })
        } else if last > 0 {
            status(id, "signedOut", "Signed out. Sign in to use your plan's models.")
        } else {
            status(id, "error", "OpenCode did not list any models. Check your internet connection.")
        };
        st.version = version;
        Ok((st, (plan || !models.is_empty()).then_some(models)))
    }
    .await;
    match r {
        Ok((s, m)) => store_result(id, s, m),
        Err(e) => store_result(id, status(id, "error", &e), None),
    }
}

async fn check_claude() {
    let id = "claude";
    if proc::exe(id).is_none() {
        return store_result(id, status(id, "notInstalled", proc::missing(id)), None);
    }
    let version = proc::run(id, &["--version"], 60).await.ok().and_then(|d| d.out.split_whitespace().next().map(str::to_owned));
    let mut models = None;
    let mut found = match proc::run(id, &["auth", "status", "--json"], 60).await.map(|d| super::claude::signed_in(&d.out)) {
        Ok(Some((true, plan))) => match super::claude::account().await {
            Ok((m, q)) => {
                cache(|c| c.quota.insert(id.into(), (now_ms(), q)));
                models = Some(m);
                status(id, "connected", &plan)
            }
            Err(e) => status(id, "error", &e),
        },
        Ok(Some((false, why))) => status(id, "signedOut", &why),
        Ok(None) => status(id, "error", "Claude Code did not say whether it is signed in. Try again."),
        Err(e) => status(id, "error", &e),
    };
    found.version = version;
    store_result(id, found, models);
}

async fn check_codex() {
    let id = "codex";
    if proc::exe(id).is_none() {
        return store_result(id, status(id, "notInstalled", proc::missing(id)), None);
    }
    // "codex-cli 0.98.0"
    let version = proc::run(id, &["--version"], 60).await.ok().and_then(|d| d.out.split_whitespace().last().map(str::to_owned));
    let mut found_models = None;
    let mut found = match super::codex::account().await {
        Ok(super::codex::Account::In { plan, models, quota }) => {
            cache(|c| c.quota.insert(id.into(), (now_ms(), quota)));
            found_models = Some(models);
            status(id, "connected", &plan)
        }
        Ok(super::codex::Account::Out(why)) => status(id, "signedOut", &why),
        Err(e) => status(id, "error", &e),
    };
    found.version = version;
    store_result(id, found, found_models);
}

/// Checks a provider unless that was done within `max_age` ms.
pub async fn check(provider: &str, max_age: i64) {
    let _one = gate(provider).lock().await;
    if cache(|c| c.checked.get(provider).is_some_and(|t| now_ms() - t < max_age)) {
        return;
    }
    match provider {
        "antigravity" => check_antigravity().await,
        "claude" => check_claude().await,
        "codex" => check_codex().await,
        _ => check_opencode().await,
    }
}

pub async fn check_all(max_age: i64) {
    // One after the other: each check starts a program, and memory is tight.
    for p in super::PROVIDERS {
        if enabled(p) {
            check(p, max_age).await;
        }
    }
}

pub fn forget_checks() {
    cache(|c| {
        c.checked.clear();
        c.quota.clear();
        c.refused.clear();
    });
}

const QUOTA_MS: i64 = 60_000;

async fn quota_of(provider: &'static str) -> Vec<Quota> {
    if !enabled(provider) || proc::exe(provider).is_none() {
        return vec![];
    }
    let _one = gate(provider).lock().await;
    let old = cache(|c| c.quota.get(provider).cloned());
    if let Some((_, q)) = old.as_ref().filter(|(t, _)| now_ms() - t < QUOTA_MS) {
        return q.clone();
    }
    let fresh = if provider == "antigravity" {
        proc::run(provider, &["--no-server", "usage"], 90).await.ok().map(|d| antigravity_quota(&d.out))
    } else if provider == "codex" {
        if !cache(|c| c.status.get(provider).is_some_and(|s| s.state == "connected")) {
            return vec![];
        }
        match super::codex::account().await {
            Ok(super::codex::Account::In { quota, .. }) => Some(quota),
            _ => None,
        }
    } else if provider == "claude" {
        // Only a signed-in program knows them.
        if !cache(|c| c.status.get(provider).is_some_and(|s| s.state == "connected")) {
            return vec![];
        }
        super::claude::account().await.ok().map(|a| a.1)
    } else {
        proc::run(provider, &["--standalone", "api", "GET", "/api/experimental/usage/limits"], 90).await.ok().and_then(|d| serde_json::from_str::<Value>(d.out.trim()).ok()).map(|v| opencode_quota(&v))
    }
    .filter(|q| !q.is_empty());
    match fresh {
        Some(q) => {
            cache(|c| c.quota.insert(provider.into(), (now_ms(), q.clone())));
            q
        }
        // A failed check may show the last real numbers for a few minutes, never older ones.
        None => old.filter(|(t, _)| now_ms() - t < 10 * QUOTA_MS).map(|o| o.1).unwrap_or_default(),
    }
}

pub async fn quota() -> Vec<Quota> {
    let mut out = quota_of("antigravity").await;
    out.extend(quota_of("opencode").await);
    out.extend(quota_of("claude").await);
    out.extend(quota_of("codex").await);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_maker_is_recognised() {
        for (id, brand) in [
            ("gpt-6-luna", "openai"), ("claude-haiku-5-5", "claude"), ("gemini-4-argon", "gemini"), ("grok-4.7", "grok"), ("deepseek-v4.1-flash", "deepseek"), ("kimi-k3.1-pro", "kimi"), ("qwen3.8-max", "qwen"), ("glm-5.3", "zai"), ("minimax-m4", "minimax"), ("mimo-v2.6-pro", "xiaomimimo"),
            ("muse-ember-1.1", "meta"), ("nemotron-3.5-lightning-free", "nvidia"), ("step-5", "stepfun"), ("hy4-flash", "hunyuan"), ("longcat-2.5", "longcat"), ("big-pickle", "opencode"), ("subq-savant-1.4-free", "opencode"), ("iceman-free", "opencode"), ("beam-contributor", "opencode"), ("gemini-pro-orchestrator", "gemini"),
        ] {
            assert_eq!(maker(id, "").0, brand, "{id}");
        }
        assert_eq!(maker("x", "Claude Opus 5.5"), ("claude", "Anthropic"));
    }

    #[test]
    fn opencode_list() {
        let v = json!({"data":[
            {"id":"glm-5.3","providerID":"opencode-go","name":"GLM-5.3","enabled":true,"variants":[{"id":"low"},{"id":"high"},{"id":"max"}],"capabilities":{"input":["text"]},"limit":{"context":1000000},"cost":[{"input":1,"output":2}],"headers":{"x-opencode-org-id":"o"}},
            {"id":"mimo-v2.6-flash-free","providerID":"opencode","name":"OpenCode API / MiMo-V2.6-Flash Free","enabled":true,"variants":[],"capabilities":{"input":["text","image"]},"limit":{"context":200000}},
            {"id":"claude-sonnet-5-6","providerID":"opencode","name":"Claude Sonnet 5.6","enabled":true,"cost":[{"input":3,"output":15}]}]});
        let l = opencode_models(&v);
        assert_eq!(l.iter().map(|m| m.key.as_str()).collect::<Vec<_>>(), ["opencode:opencode-go/glm-5.3", "opencode:opencode/mimo-v2.6-flash-free"]);
        assert_eq!((l[0].default_effort.as_deref(), l[0].context, l[0].vision, l[0].free), (Some("high"), Some(1000000), false, false));
        assert_eq!((l[1].name.as_str(), l[1].vision, l[1].free, l[1].default_effort.clone()), ("MiMo-V2.6-Flash", true, true, None));
        assert!(signed_in(&v) && opencode_models(&json!(null)).is_empty());
    }

    #[test]
    fn antigravity_list() {
        let l = antigravity_models("Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\ngemini-4-neon-low\tGemini Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\nclaude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n");
        assert_eq!(l.len(), 3);
        assert_eq!((l[0].id.as_str(), l[0].name.as_str(), l[0].default_effort.as_deref()), ("gemini-4-neon", "Gemini Neon", Some("high")));
        assert_eq!(l[0].efforts, ["low", "high", "xhigh"]);
        assert_eq!((l[1].id.as_str(), l[1].name.as_str(), l[1].efforts.len()), ("gemini-pro-orchestrator", "Orchestrator (Carbon)", 0));
        assert_eq!((l[2].brand.as_str(), l[2].company.as_str(), l[2].default_effort.as_deref()), ("claude", "Anthropic", Some("medium")));
    }

    #[test]
    fn antigravity_ascending_efforts_prefer_medium_then_low() {
        let l = antigravity_models("gemini-4-asc-low\tGemini Asc (Low)\ngemini-4-asc-high\tGemini Asc (High)\ngemini-4-asc-xhigh\tGemini Asc (XHigh)\n");
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].efforts, ["low", "high", "xhigh"]);
        assert_eq!(l[0].default_effort.as_deref(), Some("low"));
        assert_eq!(antigravity_default_effort(&["low".into(), "medium".into(), "high".into()]).as_deref(), Some("medium"));
        assert_eq!(antigravity_default_effort(&["xhigh".into(), "max".into()]).as_deref(), Some("xhigh"));
        assert_eq!(antigravity_default_effort(&[]), None);
    }

    #[test]
    fn limits_are_converted_to_used() {
        let q = antigravity_quota("Gemini Models\tWeekly Limit Remaining\t84%\t2026-12-27T10:56:03Z\nGemini Models\tFive Hour Limit Remaining\t63%\t2026-12-22T11:27:16Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nnoise\n");
        assert_eq!(q.len(), 3);
        assert_eq!((q[0].window.as_str(), q[0].used_percent, q[0].resets_at), ("week", 16.0, Some(1798368963000)));
        assert_eq!((q[1].window.as_str(), q[1].used_percent), ("5h", 37.0));
        assert_eq!((q[2].used_percent, q[2].resets_at), (0.0, None));
        // Captured from the real API.
        let o = opencode_quota(&json!({"location":{},"data":{"workspace":{"id":"x"},"go":{"rolling":{"percent":0,"limited":false,"resetsAt":1797938686000i64},"weekly":{"percent":2,"limited":false,"resetsAt":1798416000000i64},"monthly":{"percent":81,"limited":false,"resetsAt":1798612774000i64}},"budgets":[]}}));
        assert_eq!(o.iter().map(|q| (q.window.as_str(), q.used_percent)).collect::<Vec<_>>(), [("5h", 0.0), ("week", 2.0), ("month", 81.0)]);
        assert_eq!(o[0].resets_at, Some(1797938686000));
        assert!(opencode_quota(&json!({"data":null})).is_empty());
    }
}
