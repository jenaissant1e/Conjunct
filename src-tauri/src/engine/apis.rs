//! The user's own API keys. Any service that speaks one of four common formats works, through OpenCode, so it
//! can chat and code like every other AI here. The keys are kept by Windows (Credential Manager), never in our files.
use crate::store::{Tokens, UsageRecord};
use crate::workspace::blocking;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{path::PathBuf, time::Duration};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// "/chat/completions": what nearly every service and local server offers.
    Openai,
    Responses,
    Anthropic,
    Google,
}

/// Dollars per million tokens.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Price {
    pub input: f64,
    pub output: f64,
    /// Text the service still had from before. Without a price of its own it counts as normal input.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ApiModel {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price: Option<Price>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Api {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub base_url: String,
    pub models: Vec<ApiModel>,
    /// A new key gets a new number, which makes a running OpenCode start again with it.
    #[serde(default)]
    pub rev: u32,
    #[serde(default)]
    pub has_key: bool,
    /// Most dollars to spend in one calendar month.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cap: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: Option<String>,
    pub name: String,
    pub kind: Kind,
    pub base_url: String,
    /// Only when the user typed one; a saved key is never sent back to the window.
    pub key: Option<String>,
    #[serde(default)]
    pub models: Vec<ApiModel>,
    #[serde(default)]
    pub cap: Option<f64>,
}

fn file() -> PathBuf {
    crate::paths::data_dir().join("engine").join("apis.json")
}

pub fn list() -> Vec<Api> {
    std::fs::read(file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn store(l: &[Api]) -> Result<(), String> {
    let _ = std::fs::create_dir_all(crate::paths::data_dir().join("engine"));
    crate::workspace::write_atomic(&file(), &serde_json::to_vec_pretty(l).map_err(|e| e.to_string())?)
}

pub fn is_ours(provider: &str) -> bool {
    provider.starts_with("vc-")
}

fn variable(a: &Api) -> String {
    format!("VC_API_{}_{}", a.id.trim_start_matches("vc-").to_ascii_uppercase(), a.rev)
}

fn package(k: Kind) -> &'static str {
    match k {
        Kind::Openai => "@opencode/ai/providers/openai-compatible",
        Kind::Responses => "@opencode/ai/providers/openai-compatible/responses",
        Kind::Anthropic => "@opencode/ai/providers/anthropic-compatible",
        Kind::Google => "@opencode/ai/providers/google",
    }
}

/// The "providers" part of OpenCode's settings. Names the variable a key is in, never the key.
pub fn config(l: &[Api]) -> Value {
    let mut out = Map::new();
    for a in l {
        let models: Map<String, Value> = a.models.iter().map(|m| (m.id.clone(), json!({"name": if m.name.is_empty() { &m.id } else { &m.name }}))).collect();
        out.insert(a.id.clone(), json!({"name": a.name, "env": [variable(a)], "package": package(a.kind), "settings": {"baseURL": a.base_url}, "models": models}));
    }
    Value::Object(out)
}

/// For the OpenCode process only. A server without a key still needs some word there.
pub fn env() -> Vec<(String, String)> {
    list().iter().map(|a| (variable(a), if a.has_key { vault::get(&a.id).unwrap_or_default() } else { "none".into() })).filter(|(_, v)| !v.is_empty()).collect()
}

fn local(host: &str) -> bool {
    let h = host.trim_matches(['[', ']']);
    h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.parse::<std::net::IpAddr>().is_ok_and(|ip| match ip {
        std::net::IpAddr::V4(v) => v.is_loopback() || v.is_private(),
        std::net::IpAddr::V6(v) => v.is_loopback(),
    })
}

/// (address without a trailing slash, "scheme://host:port")
fn address(raw: &str) -> Result<(String, String), String> {
    let t = raw.trim().trim_end_matches('/');
    // People paste the full address from the examples.
    let t = ["/chat/completions", "/responses", "/messages", "/models"].iter().find_map(|s| t.strip_suffix(s)).unwrap_or(t).trim_end_matches('/');
    let (scheme, rest) = t.split_once("://").ok_or("The address has to start with https://")?;
    let scheme = scheme.to_ascii_lowercase();
    let host_port = rest.split('/').next().unwrap_or_default().to_ascii_lowercase();
    let host = if host_port.starts_with('[') { host_port.split(']').next().unwrap_or_default() } else { host_port.split(':').next().unwrap_or_default() };
    if host.trim_matches('[').is_empty() || t.contains(['?', '#', '@', ' ', '"', '\\', '{', '$']) || t.chars().any(char::is_control) {
        return Err("That address doesn't look right. It should be like https://api.example.com/v1".into());
    }
    match scheme.as_str() {
        "https" => {}
        "http" if local(host) => {}
        "http" => return Err("Use https:// here. With http:// anyone on the way could read your key.".into()),
        _ => return Err("The address has to start with https://".into()),
    }
    let path = &rest[host_port.len()..];
    Ok((format!("{scheme}://{host_port}{path}"), format!("{scheme}://{host_port}")))
}

fn clean_key(k: &Option<String>) -> Result<Option<String>, String> {
    let Some(k) = k.as_deref().map(str::trim).filter(|k| !k.is_empty()) else { return Ok(None) };
    if k.len() > 2_000 || !k.chars().all(|c| c.is_ascii_graphic()) {
        return Err("That key has characters a key can't have. Copy it again.".into());
    }
    Ok(Some(k.to_owned()))
}

/// The key to use: the typed one, or the saved one if it still goes to the same place.
fn key_for(d: &Draft, origin: &str, old: Option<&Api>) -> Result<Option<String>, String> {
    if let Some(k) = clean_key(&d.key)? {
        return Ok(Some(k));
    }
    let Some(a) = old.filter(|a| a.has_key) else { return Ok(None) };
    if address(&a.base_url)?.1 != origin {
        return Err("The address changed, so type the key again. A saved key is only sent where you first used it.".into());
    }
    Ok(vault::get(&a.id))
}

fn fetch_models(kind: Kind, base: &str, key: Option<&str>) -> Result<Vec<ApiModel>, String> {
    let url = if kind == Kind::Google { format!("{base}/models?pageSize=1000") } else { format!("{base}/models") };
    // No redirects: the key must not follow one to another site.
    let mut r = ureq::get(&url).config().timeout_global(Some(Duration::from_secs(20))).max_redirects(0).http_status_as_error(false).build();
    if let Some(k) = key {
        r = match kind {
            Kind::Anthropic => r.header("x-api-key", k),
            Kind::Google => r.header("x-goog-api-key", k),
            _ => r.header("authorization", &format!("Bearer {k}")),
        };
    }
    if kind == Kind::Anthropic {
        r = r.header("anthropic-version", "2023-06-01");
    }
    let mut a = r.call().map_err(|e| match e {
        ureq::Error::Timeout(_) => "It took too long to answer. Check the address and your internet.".to_string(),
        _ => "Couldn't reach that address. Check it, and that the server is running.".to_string(),
    })?;
    match a.status().as_u16() {
        200 => {}
        401 | 403 => return Err("The service refused the key. Check that you copied all of it and that it is still active.".into()),
        404 | 405 => return Err("Reached the service, but it has no model list there. Check the address, or type the model names yourself.".into()),
        429 => return Err("The service says there are too many requests, or no credit left. Try again later.".into()),
        s => return Err(format!("The service answered with error {s}.")),
    }
    let v: Value = a.body_mut().read_json().map_err(|_| "That address answered, but not like an AI service. Check it, usually it ends in /v1.".to_string())?;
    Ok(parse_models(&v))
}

fn parse_models(v: &Value) -> Vec<ApiModel> {
    let rows = v["data"].as_array().or_else(|| v["models"].as_array()).or_else(|| v.as_array());
    let mut out: Vec<ApiModel> = vec![];
    for m in rows.into_iter().flatten() {
        let Some(id) = m["id"].as_str().or_else(|| m["name"].as_str()).map(|s| s.trim_start_matches("models/").trim()) else { continue };
        let can = m["supportedGenerationMethods"].as_array().is_none_or(|l| l.iter().any(|x| x == "generateContent"));
        // Services list these beside the ones you can talk to.
        let low = id.to_ascii_lowercase();
        let other = ["embed", "whisper", "tts", "dall-e", "moderation", "transcribe", "rerank", "gpt-image", "imagen", "veo-", "sora"].iter().any(|w| low.contains(w));
        // Venice says what a model is for, and which ones are switched off for now.
        let spec = &m["model_spec"];
        let other = other || spec["offline"] == true || (spec.is_object() && m["type"].as_str().is_some_and(|t| t != "text"));
        if !can || other || id.is_empty() || id.len() > 200 || out.iter().any(|x| x.id == id) {
            continue;
        }
        let name = ["display_name", "displayName", "name"].iter().find_map(|k| m[*k].as_str()).or_else(|| spec["name"].as_str()).filter(|n| !n.starts_with("models/")).unwrap_or(id);
        out.push(ApiModel { id: id.into(), name: name.trim().into(), price: listed_price(m) });
    }
    out.sort_by_key(|m| m.name.to_lowercase());
    out
}

fn sane(p: &Price) -> bool {
    [p.input, p.output, p.cached.unwrap_or(0.0)].iter().all(|x| x.is_finite() && (0.0..=100_000.0).contains(x))
}

/// Some services (OpenRouter, for one) name dollars per single token in their list.
fn listed_price(m: &Value) -> Option<Price> {
    // Venice: dollars per million, in its own place.
    let v = &m["model_spec"]["pricing"];
    if let (Some(input), Some(output)) = (v["input"]["usd"].as_f64(), v["output"]["usd"].as_f64()) {
        return Some(Price { input, output, cached: v["cache_input"]["usd"].as_f64() }).filter(sane);
    }
    let n = |k: &str| m["pricing"][k].as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| m["pricing"][k].as_f64()).map(|x| (x * 1e6 * 1e6).round() / 1e6);
    Some(Price { input: n("prompt")?, output: n("completion")?, cached: n("input_cache_read") }).filter(sane)
}

fn host(url: &str) -> &str {
    url.split("://").nth(1).unwrap_or(url).split(['/', ':']).next().unwrap_or_default()
}

/// Which service of the public price list this address is.
fn price_list_name<'a>(base: &str, all: &'a Map<String, Value>) -> Option<&'a String> {
    let h = host(base);
    let known = match h {
        "api.openai.com" => "openai",
        "api.anthropic.com" => "anthropic",
        "generativelanguage.googleapis.com" => "google",
        "api.groq.com" => "groq",
        "api.mistral.ai" => "mistral",
        "api.x.ai" => "xai",
        _ => "",
    };
    all.keys().find(|k| *k == known).or_else(|| all.iter().find(|(_, v)| v["api"].as_str().is_some_and(|a| host(a) == h)).map(|(k, _)| k))
}

fn fill_prices(base: &str, all: &Value, l: &mut [ApiModel]) {
    let Some(models) = all.as_object().and_then(|o| price_list_name(base, o).map(|k| &o[k]["models"])) else { return };
    for m in l.iter_mut().filter(|m| m.price.is_none()) {
        let c = &models[&m.id]["cost"];
        if let (Some(input), Some(output)) = (c["input"].as_f64(), c["output"].as_f64()) {
            m.price = Some(Price { input, output, cached: c["cache_read"].as_f64() }).filter(sane);
        }
    }
}

/// Fills in prices from models.dev, a public list. Only asks for the whole list: nothing about the user or their key goes there.
fn known_prices(base: &str, l: &mut [ApiModel]) {
    let r = ureq::get("https://models.dev/api.json").config().timeout_global(Some(Duration::from_secs(8))).build().call();
    if let Some(v) = r.ok().and_then(|mut r| r.body_mut().with_config().limit(40 * 1024 * 1024).read_json::<Value>().ok()) {
        fill_prices(base, &v, l);
    }
}

/// `model` is "<our api id>/<model id>", as OpenCode names it.
fn split(model: &str) -> Option<(&str, &str)> {
    model.split_once('/').filter(|(a, _)| is_ours(a))
}

fn price_of(p: &Price, t: &Tokens) -> f64 {
    (t.input as f64 * p.input + (t.output + t.thinking) as f64 * p.output + t.cached as f64 * p.cached.unwrap_or(p.input)) / 1e6
}

/// Dollars for one reply; `None` when it isn't the user's own API or its price isn't known.
pub fn cost(model: &str, t: &Tokens) -> Option<f64> {
    let (api, id) = split(model)?;
    let l = list();
    Some(price_of(&l.iter().find(|a| a.id == api)?.models.iter().find(|m| m.id == id)?.price?, t))
}

fn month_of(t: i64) -> Option<(i32, u32)> {
    use chrono::Datelike;
    chrono::DateTime::from_timestamp_millis(t).map(|d| d.with_timezone(&chrono::Local)).map(|d| (d.year(), d.month()))
}

fn spent(l: &[UsageRecord], api: &str, month: Option<(i32, u32)>) -> f64 {
    let start = format!("opencode:{api}/");
    l.iter().filter(|r| r.model_key.starts_with(&start) && month_of(r.t) == month).filter_map(|r| r.cost).sum()
}

/// An error once this month's limit is used up. It can go over by the one reply that crosses it.
pub fn within_cap(model: &str) -> Result<(), String> {
    let Some((id, m)) = split(model) else { return Ok(()) };
    let l = list();
    let Some((a, cap)) = l.iter().find(|a| a.id == id).and_then(|a| Some((a, a.cap?))) else { return Ok(()) };
    if a.models.iter().find(|x| x.id == m).is_none_or(|x| x.price.is_none()) {
        return Err(format!("{} has a monthly limit, but the price of this model isn't known, so it can't be counted. Add its price in Connections.", a.name));
    }
    let used = spent(&crate::store::usage_records(), id, month_of(crate::workspace::now_ms()));
    if used >= cap {
        return Err(format!("You reached your own monthly limit for {}: ${used:.2} of ${cap:.2}. Raise it in Connections, or use another AI until next month.", a.name));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Costs {
    /// Everything this chat has cost, also what was tried again or taken back. `None`: nothing with a price.
    chat: Option<f64>,
    /// This month, per own API.
    apis: std::collections::BTreeMap<String, f64>,
}

#[tauri::command]
pub async fn costs_get(session: Option<String>) -> Result<Costs, String> {
    blocking(move || {
        let l = crate::store::usage_records();
        let pair = session.as_deref().and_then(crate::store::session_meta).and_then(|m| m.partner);
        let mine: Vec<f64> = l.iter().filter(|r| Some(&r.session) == session.as_ref() || Some(&r.session) == pair.as_ref()).filter_map(|r| r.cost).collect();
        let now = month_of(crate::workspace::now_ms());
        Ok(Costs { chat: (!mine.is_empty()).then(|| mine.iter().sum()), apis: list().iter().map(|a| (a.id.clone(), spent(&l, &a.id, now))).collect() })
    })
    .await
}

#[tauri::command]
pub async fn apis_list() -> Result<Vec<Api>, String> {
    blocking(|| Ok(list())).await
}

/// Tests the address and key, and says which models there are.
#[tauri::command]
pub async fn api_models(draft: Draft) -> Result<Vec<ApiModel>, String> {
    blocking(move || {
        let (base, origin) = address(&draft.base_url)?;
        let l = list();
        let key = key_for(&draft, &origin, l.iter().find(|a| Some(&a.id) == draft.id.as_ref()))?;
        let mut l = fetch_models(draft.kind, &base, key.as_deref())?;
        if l.iter().any(|m| m.price.is_none()) && !base.starts_with("http://") {
            known_prices(&base, &mut l);
        }
        Ok(l)
    })
    .await
}

fn save(d: Draft) -> Result<Vec<Api>, String> {
    let (base_url, origin) = address(&d.base_url)?;
    let name = d.name.trim().chars().filter(|c| !c.is_control()).take(60).collect::<String>();
    if name.is_empty() {
        return Err("Give it a name.".into());
    }
    let mut models: Vec<ApiModel> = vec![];
    for m in d.models.iter().map(|m| ApiModel { id: m.id.trim().into(), name: m.name.trim().into(), price: m.price.filter(sane) }) {
        if !m.id.is_empty() && m.id.len() <= 200 && !m.id.chars().any(|c| c.is_control() || c.is_whitespace()) && !models.iter().any(|x| x.id == m.id) {
            models.push(m);
        }
    }
    if models.is_empty() {
        return Err("Pick at least one model.".into());
    }
    let mut l = list();
    let at = d.id.as_ref().and_then(|id| l.iter().position(|a| &a.id == id));
    let key = key_for(&d, &origin, at.map(|i| &l[i]))?;
    let id = at.map(|i| l[i].id.clone()).unwrap_or_else(|| format!("vc-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
    if let Some(k) = &key {
        vault::set(&id, k)?;
    }
    let api = Api { id, name, kind: d.kind, base_url, models, rev: at.map_or(1, |i| l[i].rev + 1), has_key: key.is_some(), cap: d.cap.filter(|c| c.is_finite() && *c > 0.0) };
    match at {
        Some(i) => l[i] = api,
        None => l.push(api),
    }
    store(&l)?;
    Ok(l)
}

async fn reload() {
    super::stop_idle("opencode").await;
    super::models::forget_checks();
    super::models::check("opencode", 0).await;
}

#[tauri::command]
pub async fn api_save(draft: Draft) -> Result<Vec<Api>, String> {
    let l = blocking(move || save(draft)).await?;
    tauri::async_runtime::spawn(reload());
    Ok(l)
}

#[tauri::command]
pub async fn api_remove(id: String) -> Result<Vec<Api>, String> {
    let l = blocking(move || {
        let mut l = list();
        l.retain(|a| a.id != id);
        store(&l)?;
        if is_ours(&id) {
            vault::remove(&id);
        }
        Ok(l)
    })
    .await?;
    tauri::async_runtime::spawn(reload());
    Ok(l)
}

/// Windows Credential Manager: encrypted for this Windows user, and gone from it when the key is removed.
pub(crate) mod vault {
    use windows::{
        core::{PCWSTR, PWSTR},
        Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC},
    };

    /// The name from before 1.3.0 stays: keys people already saved are found by it.
    fn target(id: &str) -> Vec<u16> {
        format!("VisionCode API key {id}").encode_utf16().chain([0]).collect()
    }

    pub fn set(id: &str, key: &str) -> Result<(), String> {
        let (mut t, mut user, mut blob) = (target(id), "VisionCode\0".encode_utf16().collect::<Vec<u16>>(), key.as_bytes().to_vec());
        let c = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(t.as_mut_ptr()),
            UserName: PWSTR(user.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: every pointer in `c` belongs to a buffer that lives until the call returns; Windows copies them.
        unsafe { CredWriteW(&c, 0) }.map_err(|e| format!("Windows couldn't store the key: {}", e.message()))
    }

    pub fn get(id: &str) -> Option<String> {
        let t = target(id);
        let mut p: *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: on success Windows returns one valid credential, read before it is freed.
        unsafe {
            CredReadW(PCWSTR(t.as_ptr()), CRED_TYPE_GENERIC, None, &mut p).ok()?;
            let c = &*p;
            let b = if c.CredentialBlob.is_null() { vec![] } else { std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec() };
            CredFree(p as *const _);
            String::from_utf8(b).ok().filter(|k| !k.is_empty())
        }
    }

    pub fn remove(id: &str) {
        let t = target(id);
        // SAFETY: a null-terminated name that outlives the call. A missing entry is fine.
        let _ = unsafe { CredDeleteW(PCWSTR(t.as_ptr()), CRED_TYPE_GENERIC, None) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(url: &str, key: Option<&str>) -> Draft {
        Draft { id: None, name: "Mine".into(), kind: Kind::Openai, base_url: url.into(), key: key.map(Into::into), models: vec![], cap: None }
    }

    #[test]
    fn prices_come_from_the_service_or_the_public_list() {
        let l = parse_models(&json!({"data":[{"id":"a/b","pricing":{"prompt":"0.0000015","completion":"0.000006"}},{"id":"c"}]}));
        assert_eq!(l[0].price, Some(Price { input: 1.5, output: 6.0, cached: None }));
        let all = json!({"openai":{"models":{"c":{"cost":{"input":2,"output":8,"cache_read":0.5}}}},"other":{"api":"https://api.other.ai/v1","models":{"c":{"cost":{"input":1,"output":1}}}}});
        for (url, want) in [("https://api.openai.com/v1", Some(2.0)), ("https://api.other.ai/v1", Some(1.0)), ("https://api.nobody.ai/v1", None)] {
            let mut l = l.clone();
            fill_prices(url, &all, &mut l);
            assert_eq!(l[1].price.map(|p| p.input), want, "{url}");
            assert_eq!(l[0].price.unwrap().input, 1.5, "the service's own price stays");
        }
    }

    #[test]
    fn costs_count_every_kind_of_token() {
        let t = Tokens { input: 1_000_000, output: 100_000, thinking: 100_000, cached: 2_000_000, total: 3_200_000 };
        let p = Price { input: 2.0, output: 10.0, cached: Some(0.5) };
        assert!((price_of(&p, &t) - 5.0).abs() < 1e-9);
        assert!((price_of(&Price { cached: None, ..p }, &t) - 8.0).abs() < 1e-9);
    }

    #[test]
    fn a_month_counts_only_its_own_replies() {
        let day = 86_400_000;
        let r = |t: i64, key: &str, cost: Option<f64>| UsageRecord { t, session: "s".into(), model_key: key.into(), name: "".into(), brand: "".into(), provider: "opencode".into(), space: crate::store::Space::Chat, tokens: Tokens::default(), ms: 1, cost };
        let now = 1_790_000_000_000;
        let l = [r(now, "opencode:vc-1/m", Some(1.0)), r(now, "opencode:vc-1/n", Some(0.5)), r(now, "opencode:vc-12/m", Some(9.0)), r(now, "opencode:vc-1/m", None), r(now - 40 * day, "opencode:vc-1/m", Some(7.0))];
        assert_eq!(spent(&l, "vc-1", month_of(now)), 1.5);
    }

    #[test]
    fn addresses() {
        assert_eq!(address(" https://API.Example.com/v1/chat/completions/ ").unwrap(), ("https://api.example.com/v1".into(), "https://api.example.com".into()));
        assert_eq!(address("http://localhost:11434/v1").unwrap().1, "http://localhost:11434");
        assert!(address("http://192.168.1.5:1234/v1").is_ok() && address("http://[::1]:80/v1").is_ok());
        for bad in ["api.example.com", "http://api.example.com/v1", "http://localhost.evil.com/v1", "ftp://x/y", "https://", "https://me:pw@x.com/v1", "https://x.com/v1?key=1", "https://x.com/{env:PATH}"] {
            assert!(address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn model_lists_of_different_services() {
        let ids = |v: Value| parse_models(&v).into_iter().map(|m| (m.id, m.name)).collect::<Vec<_>>();
        assert_eq!(ids(json!({"data":[{"id":"gpt-x"},{"id":"text-embedding-3"},{"id":"gpt-x"}]})), [("gpt-x".to_string(), "gpt-x".to_string())]);
        assert_eq!(ids(json!({"data":[{"id":"claude-x","display_name":"Claude X"}]}))[0].1, "Claude X");
        assert_eq!(ids(json!({"models":[{"name":"models/gemini-x","displayName":"Gemini X","supportedGenerationMethods":["generateContent"]},{"name":"models/aqa","supportedGenerationMethods":["other"]}]})), [("gemini-x".to_string(), "Gemini X".to_string())]);
    }

    #[test]
    fn a_key_is_kept_by_windows_and_only_goes_where_it_was_used() {
        let id = format!("vc-test{}", std::process::id());
        vault::set(&id, "made-up-key").unwrap();
        assert_eq!(vault::get(&id).as_deref(), Some("made-up-key"));
        let a = Api { id: id.clone(), name: "Mine".into(), kind: Kind::Openai, base_url: "https://a.test/v1".into(), models: vec![ApiModel { id: "org/m:1".into(), name: "".into(), price: None }], rev: 3, has_key: true, cap: None };
        let same = key_for(&draft("https://a.test/v2", None), "https://a.test", Some(&a));
        let moved = key_for(&draft("https://b.test/v1", None), "https://b.test", Some(&a));
        let typed = key_for(&draft("https://b.test/v1", Some(" new ")), "https://b.test", Some(&a));
        vault::remove(&id);
        assert_eq!(vault::get(&id), None);
        assert_eq!((same.unwrap().as_deref(), typed.unwrap().as_deref()), (Some("made-up-key"), Some("new")));
        assert!(moved.is_err());
        let c = config(std::slice::from_ref(&a));
        assert_eq!(c[&id]["models"]["org/m:1"]["name"], "org/m:1");
        assert!(c[&id]["env"][0].as_str().unwrap().ends_with("_3") && !c.to_string().contains("made-up-key"));
        assert!(!serde_json::to_string(&a).unwrap().contains("made-up-key"));
        assert!(clean_key(&Some("a b".into())).is_err());
    }

    #[test]
    fn venice_names_prices_and_switched_off_models() {
        let spec = |name: &str, off: bool| json!({ "name": name, "offline": off, "pricing": { "input": { "usd": 5 }, "cache_input": { "usd": 0.25 }, "output": { "usd": 25 } } });
        let l = parse_models(&json!({ "data": [{ "id": "glm-x", "type": "text", "model_spec": spec("GLM X", false) }, { "id": "old", "type": "text", "model_spec": spec("Old", true) }, { "id": "painter", "type": "image", "model_spec": spec("Painter", false) }] }));
        assert_eq!(l.len(), 1);
        let p = l[0].price.as_ref().unwrap();
        assert_eq!((l[0].name.as_str(), p.input, p.output, p.cached), ("GLM X", 5.0, 25.0, Some(0.25)));
    }
}
