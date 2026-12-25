//! Eye, the built-in browser: real web pages in native views laid over the main window.
//! Pages are remote content. They get no Conjunct commands: Tauri refuses calls from any address that isn't the
//! app's own, and `allowed` keeps these views, their pop-ups and their frames away from the app's own addresses.
//!
//! browser/events.rs: what a page reports and asks. browser/downloads.rs: files. browser/data.rs: what is remembered.
use crate::{paths, workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, CallDevToolsProtocolMethodCompletedHandler, ClearBrowsingDataCompletedHandler, FindActiveMatchIndexChangedEventHandler, FindMatchCountChangedEventHandler, FindStartCompletedHandler, PrintToPdfCompletedHandler, TrySuspendCompletedHandler};
use windows::core::{Interface, Result as WinResult, BOOL, HSTRING, PWSTR};

mod data;
mod downloads;
mod events;

const MAX_TABS: usize = 20;
const MAX_TEXT: usize = 40_000;
const PREFIX: &str = "browser-";
/// Eye keeps its own profile folder, so it may differ from the app's window: SmartScreen stays on (wry's default turns it off).
const ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI";

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Security { #[default] None, Local, Secure, Insecure, Broken }

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserState {
    pub id: String,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_back: bool,
    pub can_forward: bool,
    /// data: URL of the site's own icon.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub audio: bool,
    pub muted: bool,
    pub private: bool,
    pub asleep: bool,
    pub fullscreen: bool,
    pub zoom: f64,
    pub security: Security,
    /// "page" | "stuck" | "browser" (every tab stopped).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crashed: Option<String>,
    /// Set while an AI uses this tab: what the bar above the page says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai: Option<String>,
    /// Opened or used by an AI: this tab can never download.
    pub no_downloads: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cert { pub subject: String, pub issuer: String, pub protocol: String, pub valid_to: i64 }

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum AskKind { #[default] Permission, Alert, Confirm, Prompt, Leave }

/// A page is waiting for the user.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: u64,
    pub tab: String,
    pub kind: AskKind,
    pub origin: String,
    /// camera | microphone | location | notifications | clipboard | downloads
    pub what: String,
    pub message: String,
    pub text: String,
    pub repeated: bool,
}

/// What Eye's screen hears besides `vc:browser` (one tab's state).
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Event {
    /// A tab the user interface didn't open itself.
    Opened { tab: BrowserState, #[serde(skip_serializing_if = "Option::is_none")] opener: Option<String>, active: bool },
    Closed { id: String },
    Activate { id: String },
    /// Please open this address in a new tab.
    Want { url: String, private: bool, background: bool, #[serde(skip_serializing_if = "Option::is_none")] opener: Option<String> },
    /// A pop-up was stopped.
    Popup { id: String, url: String, origin: String },
    Notice { id: String, text: String },
    Key { id: String, key: String },
    Find { id: String, index: i32, count: i32 },
    Selection { id: String },
    Ask { ask: Ask },
    AskClosed { id: u64 },
    Download { download: downloads::Download },
}

/// Logical pixels inside the main window.
#[derive(Deserialize, Clone, Copy, Debug)]
pub struct Rect { pub x: f64, pub y: f64, pub width: f64, pub height: f64 }

#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Action { Back, Forward, Reload, HardReload, Stop, Print, DevTools, Mute, Unmute, Focus }

#[derive(Serialize, Deserialize, Debug)]
pub struct PageText { pub url: String, pub title: String, pub text: String }

/// Only matters if `events::strip` ever fails to take the opener plugin's click handler out: that one hands new-window links
/// to a command web pages may not call, so they would do nothing. This makes it find no link; the browser then opens it itself.
const LINKS: &str = r#"addEventListener('click',()=>document.addEventListener('click',e=>Object.defineProperty(e,'composedPath',{value:()=>[],configurable:true}),{once:true}),true)"#;

static TABS: Mutex<BTreeMap<String, BrowserState>> = Mutex::new(BTreeMap::new());
/// When a tab went out of sight, and the number of the last placement (they can overtake each other).
static PLACED: Mutex<BTreeMap<String, (Option<Instant>, f64)>> = Mutex::new(BTreeMap::new());
static CERTS: Mutex<BTreeMap<String, Cert>> = Mutex::new(BTreeMap::new());
static OPEN_ASKS: Mutex<BTreeMap<u64, Ask>> = Mutex::new(BTreeMap::new());
static NEXT: AtomicU64 = AtomicU64::new(1);

// ---------- addresses ----------

/// The app's own addresses, which would count as trusted.
fn own_page(u: &Url, dev: Option<&Url>) -> bool {
    let host = u.host_str().unwrap_or("").trim_end_matches('.').to_ascii_lowercase();
    let app = ["tauri.localhost", "ipc.localhost", "asset.localhost", "vcpreview.localhost"].iter().any(|h| host == *h || host.ends_with(&format!(".{h}")));
    let dev = dev.is_some_and(|d| d.port_or_known_default() == u.port_or_known_default() && is_local(&host) && d.host_str().is_some_and(is_local));
    app || dev || matches!(u.scheme(), "tauri" | "ipc" | "asset" | "vcpreview")
}

/// Web pages only, and never the app's own pages.
fn allowed(u: &Url, dev: Option<&Url>) -> bool {
    u.as_str() == "about:blank" || (matches!(u.scheme(), "http" | "https") && u.host_str().is_some_and(|h| !h.is_empty()) && !own_page(u, dev))
}

/// Where a page itself may lead: also a file it made in memory, and mail or phone links (Windows asks before those).
fn in_page(u: &Url, dev: Option<&Url>) -> bool {
    allowed(u, dev) || matches!(u.scheme(), "mailto" | "tel") || (u.scheme() == "blob" && Url::parse(u.path()).is_ok_and(|i| allowed(&i, dev)))
}

fn is_local(host: &str) -> bool {
    host == "localhost" || host.ends_with(".localhost") || host == "[::1]" || host == "0.0.0.0" || host.starts_with("127.")
}

fn local_page(url: &str) -> bool { Url::parse(url).is_ok_and(|u| u.host_str().is_some_and(is_local)) }

/// Only a development build loads the app from a local server.
fn dev_url(app: &AppHandle) -> Option<Url> {
    if tauri::is_dev() { app.config().build.dev_url.clone() } else { None }
}

/// What someone types in an address bar.
fn parse(input: &str) -> Result<Url, String> {
    let t = input.trim();
    let bad = || "Enter a web address, for example example.com or localhost:3000.".to_string();
    if t.is_empty() || t.contains(char::is_whitespace) { return Err(bad()); }
    if t == "about:blank" { return Url::parse(t).map_err(|_| bad()); }
    let full = if t.contains("://") { t.to_string() } else {
        let host = t.split(['/', '?', '#']).next().unwrap_or("");
        let name = if host.starts_with('[') { host.split_inclusive(']').next().unwrap_or("") } else { host.split(':').next().unwrap_or("") };
        if is_local(&name.to_ascii_lowercase()) { format!("http://{t}") } else if name.contains('.') { format!("https://{t}") } else { return Err(bad()) }
    };
    Url::parse(&full).map_err(|_| bad())
}

/// The address an AI may open: a web page, never a file or something inside the app.
pub fn web_address(input: &str) -> Result<String, String> {
    let u = parse(input)?;
    if allowed(&u, None) { Ok(u.to_string()) } else { Err("Only http and https pages can be opened.".into()) }
}
pub fn exists(id: &str) -> bool { tab(id).is_some() }

fn check(app: &AppHandle, input: &str) -> Result<Url, String> {
    let u = parse(input)?;
    if allowed(&u, dev_url(app).as_ref()) { Ok(u) } else { Err("Eye opens http and https pages only.".into()) }
}

// ---------- state ----------

fn emit(app: &AppHandle, e: Event) { let _ = app.emit_to("main", "vc:eye", e); }

fn note(app: &AppHandle, id: &str, text: &str) { emit(app, Event::Notice { id: id.into(), text: text.into() }); }

fn tab(id: &str) -> Option<BrowserState> { workspace::lock(&TABS).get(id).cloned() }

fn change(app: &AppHandle, id: &str, f: impl FnOnce(&mut BrowserState)) {
    let now = {
        let mut t = workspace::lock(&TABS);
        let Some(s) = t.get_mut(id) else { return }; // already closed
        let before = s.clone();
        f(s);
        if *s == before { return; }
        s.clone()
    };
    let _ = app.emit_to("main", "vc:browser", now);
}

fn view(app: &AppHandle, id: &str) -> Result<Webview, String> {
    if !id.starts_with(PREFIX) { return Err("That browser tab is closed.".into()); }
    app.get_webview(id).ok_or_else(|| "That browser tab is closed.".into())
}

/// Reads a string property; "" when the browser has none.
fn text(f: impl FnOnce(*mut PWSTR) -> WinResult<()>) -> String {
    let mut p = PWSTR::null();
    if f(&mut p).is_ok() && !p.is_null() { take_pwstr(p) } else { String::new() }
}
fn flag(f: impl FnOnce(*mut BOOL) -> WinResult<()>) -> bool { let mut b = BOOL(0); f(&mut b).is_ok() && b.as_bool() }

/// Moves a browser object into a closure that runs on the window's thread.
struct Carry<T>(T);
// SAFETY: only ever unpacked on the window's thread, which owns the object; other threads just pass the box along.
unsafe impl<T> Send for Carry<T> {}
impl<T> Carry<T> { fn open(self) -> T { self.0 } }

/// Runs `f` on the window's thread with the tab's browser objects and waits for what it returns.
async fn on_view<T: Send + 'static>(v: &Webview, f: impl FnOnce(&ICoreWebView2Controller, &ICoreWebView2) -> WinResult<T> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    v.with_webview(move |w| {
        let c = w.controller();
        // SAFETY: a live view on the thread that owns it.
        let r = unsafe { c.CoreWebView2() }.and_then(|core| f(&c, &core));
        let _ = tx.send(r.map_err(|e| e.message()));
    }).map_err(|e| format!("The browser tab didn't respond: {e}"))?;
    let r = tokio::time::timeout(Duration::from_secs(15), rx).await.map_err(|_| "The browser tab didn't respond.")?.map_err(|_| "That browser tab is closed.")?;
    r.map_err(|e| format!("The browser couldn't do that: {e}"))
}

// ---------- for other modules (plain functions on purpose: no page or window script can reach them) ----------

/// Every open tab.
#[allow(dead_code)] // for the AI tools that come later
pub fn list(app: &AppHandle) -> Vec<BrowserState> {
    let _ = app;
    workspace::lock(&TABS).values().cloned().collect()
}

/// Open a tab. Without a place it stays off-screen at a normal page size until the UI gives it one with `browser_bounds`,
/// the UI hears about it (`Event::Opened`, in the background), and it can never download.
/// It is moved away rather than hidden because WebView2 stops drawing hidden pages, which would break screenshots.
/// Never call this on the window's own thread: creating a WebView2 there waits for itself.
#[allow(dead_code)]
pub async fn open(app: &AppHandle, url: &str, rect: Option<Rect>) -> Result<String, String> {
    let url = check(app, url)?;
    let app = app.clone();
    workspace::blocking(move || {
        let id = create(&app, New { shown: url.to_string(), url: Some(url), rect, no_downloads: rect.is_none(), focus: rect.is_some(), ..Default::default() }, |_| {})?;
        if rect.is_none() { if let Some(tab) = tab(&id) { emit(&app, Event::Opened { tab, opener: None, active: false }); } }
        Ok(id)
    }).await
}

/// Close a tab and tell the UI.
pub async fn close(app: &AppHandle, id: &str) -> Result<(), String> {
    shut(app, id).await?;
    emit(app, Event::Closed { id: id.into() });
    Ok(())
}

/// Ask the UI to bring a tab to the front. Eye itself opens with the store's `setView('browser')`.
#[allow(dead_code)]
pub fn activate(app: &AppHandle, id: &str) -> Result<(), String> {
    view(app, id)?;
    emit(app, Event::Activate { id: id.into() });
    Ok(())
}

#[allow(dead_code)]
pub async fn navigate(app: &AppHandle, id: &str, url: &str) -> Result<(), String> {
    let u = check(app, url)?;
    view(app, id)?.navigate(u).map_err(|e| format!("Couldn't open that page: {e}"))
}

/// An AI starts using this tab: the UI shows a bar with `label` and a Stop button, and downloads are off.
#[allow(dead_code)]
pub fn ai_start(app: &AppHandle, id: &str, label: &str) -> Result<(), String> {
    view(app, id)?;
    let label: String = label.chars().take(200).collect();
    change(app, id, |s| s.ai = Some(label));
    Ok(())
}
#[allow(dead_code)]
pub fn ai_end(app: &AppHandle, id: &str) { change(app, id, |s| s.ai = None); }
/// False once the user pressed Stop, took the tab over or closed it.
#[allow(dead_code)]
pub fn ai_active(id: &str) -> bool { tab(id).is_some_and(|t| t.ai.is_some()) }

/// `cdp` for an AI: only while `ai_start` holds, and without what would reach past the page (cookies, files, other tabs, certificate checks).
#[allow(dead_code)]
pub async fn ai_cdp(app: &AppHandle, id: &str, method: &str, params: Value) -> Result<Value, String> {
    if !ai_active(id) { return Err("The user stopped the AI in this tab.".into()); }
    if !ai_may(method) { return Err(format!("{method} isn't available to AIs.")); }
    if method == "Page.navigate" { check(app, params["url"].as_str().unwrap_or(""))?; }
    let r = cdp(app, id, method, params).await?;
    if ai_active(id) { Ok(r) } else { Err("The user stopped the AI in this tab.".into()) }
}

pub fn ai_may(method: &str) -> bool {
    let part = method.split('.').next().unwrap_or("");
    ["Accessibility", "CSS", "DOM", "DOMSnapshot", "Emulation", "Input", "Page", "Runtime"].contains(&part)
        && !["DOM.setFileInputFiles", "DOM.getFileInfo", "Page.setDownloadBehavior", "Page.setInterceptFileChooserDialog", "Page.getCookies", "Page.deleteCookie", "Page.setBypassCSP", "Page.addScriptToEvaluateOnNewDocument", "Page.crash", "Page.close"].contains(&method)
}

/// Raw browser control for one tab. Errors from the browser are its own JSON text.
pub async fn cdp(app: &AppHandle, id: &str, method: &str, params: Value) -> Result<Value, String> {
    let v = view(app, id)?;
    if tab(id).is_some_and(|t| t.asleep) { wake(app, &v).await?; }
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let (method, params) = (HSTRING::from(method), HSTRING::from(params.to_string()));
    v.with_webview(move |w| {
        let tx = std::sync::Arc::new(Mutex::new(Some(tx)));
        let done = tx.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, json| {
            let r = match r { Ok(()) => Ok(json), Err(e) if json.is_empty() => Err(e.message().to_string()), Err(_) => Err(json) };
            if let Some(tx) = workspace::lock(&done).take() { let _ = tx.send(r); }
            Ok(())
        }));
        // SAFETY: a call on a live WebView2, on the thread that owns it.
        let r = unsafe { w.controller().CoreWebView2().and_then(|c| c.CallDevToolsProtocolMethod(&method, &params, &handler)) };
        if let Err(e) = r {
            let tx = workspace::lock(&tx).take(); // only now: on success the handler still needs it
            if let Some(tx) = tx { let _ = tx.send(Err(e.message().to_string())); }
        }
    }).map_err(|e| format!("The browser tab didn't respond: {e}"))?;
    let t = tokio::time::timeout(Duration::from_secs(15), rx).await.map_err(|_| "The page didn't answer in time.")?.map_err(|_| "The tab closed.")??;
    serde_json::from_str(&t).map_err(|_| "The browser gave an unreadable answer.".into())
}

// ---------- making and closing tabs ----------

#[derive(Default)]
struct New {
    url: Option<Url>,
    /// Address shown until the page reports its own.
    shown: String,
    rect: Option<Rect>,
    private: bool,
    no_downloads: bool,
    ai: Option<String>,
    focus: bool,
    env: Option<ICoreWebView2Environment>,
}

fn browser_args() -> String {
    // Lets the test scripts see Eye's pages, one port above the app's own. Not compiled into the installed app.
    #[cfg(debug_assertions)]
    if let Some(p) = std::env::var("VISION_TEST_PORT").ok().and_then(|p| p.parse::<u16>().ok()) { return format!("{ARGS} --remote-debugging-port={}", p + 1); }
    ARGS.into()
}

/// `then` runs once the view is connected and before it loads. Blocks; never on the window's own thread.
fn create(app: &AppHandle, n: New, then: impl FnOnce(&ICoreWebView2) + Send + 'static) -> Result<String, String> {
    let r = place(n.rect.unwrap_or(Rect { x: -20_000.0, y: 0.0, width: 1280.0, height: 800.0 }))?;
    let window = app.get_window("main").ok_or("The main window isn't ready yet.")?;
    let id = format!("{PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    {
        let mut t = workspace::lock(&TABS);
        if t.len() >= MAX_TABS { return Err(format!("{MAX_TABS} pages are open already. Close a tab first.")); }
        t.insert(id.clone(), BrowserState { id: id.clone(), url: n.shown, loading: true, zoom: 1.0, private: n.private, no_downloads: n.no_downloads, ai: n.ai, ..Default::default() });
    }
    let gone = |e: String| { workspace::lock(&TABS).remove(&id); Err(format!("Couldn't open a browser tab: {e}")) };
    let (nav, nav_id) = (app.clone(), id.clone());
    // about:blank loads nothing here, which leaves time to connect everything first.
    let Ok(blank) = Url::parse("about:blank") else { return gone("no blank page".into()) };
    let mut b = WebviewBuilder::new(&id, WebviewUrl::External(blank))
        .data_directory(paths::data_dir().join("browser"))
        .additional_browser_args(&browser_args())
        .incognito(n.private)
        .focused(n.focus)
        .disable_drag_drop_handler() // pages get dropped files and their own drag and drop
        .initialization_script(LINKS)
        .on_navigation(move |u| {
            let ok = in_page(u, dev_url(&nav).as_ref());
            if !ok && !u.scheme().starts_with("http") && u.scheme() != "about" { events::blocked_note(&nav, &nav_id, u.scheme()); }
            ok
        });
    if let Some(e) = n.env { b = b.with_environment(e); }
    let v = match window.add_child(b, r.0, r.1) { Ok(v) => v, Err(e) => return gone(e.to_string()) };
    let (tx, rx) = std::sync::mpsc::channel();
    let (a, i, url) = (app.clone(), id.clone(), n.url);
    let sent = v.with_webview(move |w| {
        let c = w.controller();
        // SAFETY: a live view on the thread that owns it.
        let r = unsafe { c.CoreWebView2() }.and_then(|core| {
            events::attach(&a, &i, &c, &core)?;
            let (ok, bad) = (tx.clone(), tx.clone());
            events::strip(&core, move |core| {
                then(core);
                if let Some(u) = url { unsafe { core.Navigate(&HSTRING::from(u.as_str()))?; } }
                let _ = ok.send(Ok(()));
                Ok(())
            }, move |e| { let _ = bad.send(Err(e.message())); })
        });
        if let Err(e) = r { let _ = tx.send(Err(e.message())); }
    });
    let r = sent.map_err(|e| e.to_string()).and_then(|()| rx.recv_timeout(Duration::from_secs(20)).map_err(|_| "it didn't start in time.".to_string())?);
    if let Err(e) = r { let _ = v.close(); return gone(e); }
    keep_house(app);
    Ok(id)
}

thread_local! {
    /// Window requests waiting for their tab. They stay on the window's thread; only their number travels.
    static POPUPS: std::cell::RefCell<HashMap<u64, (ICoreWebView2NewWindowRequestedEventArgs, ICoreWebView2Deferral)>> = std::cell::RefCell::default();
}

/// A page asked for a new window and the user wanted it: it becomes a tab that still knows the page that opened it.
/// Called on the window's thread.
fn open_popup(app: &AppHandle, from: BrowserState, url: String, env: ICoreWebView2Environment, args: ICoreWebView2NewWindowRequestedEventArgs, wait: ICoreWebView2Deferral, background: bool) {
    let (app, n, env) = (app.clone(), NEXT.fetch_add(1, Ordering::Relaxed), Carry(env));
    POPUPS.with_borrow_mut(|p| p.insert(n, (args, wait)));
    let answer = move |core: Option<&ICoreWebView2>| {
        let Some((args, wait)) = POPUPS.with_borrow_mut(|p| p.remove(&n)) else { return };
        // SAFETY: the request is still open, on its own thread.
        unsafe { if let Some(c) = core { let _ = args.SetNewWindow(c); } let _ = wait.Complete(); }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let new = New { shown: url, private: from.private, no_downloads: from.no_downloads, ai: from.ai.clone(), env: Some(env.open()), ..Default::default() };
        match create(&app, new, move |core| answer(Some(core))) {
            Ok(id) => if let Some(tab) = tab(&id) { emit(&app, Event::Opened { tab, opener: Some(from.id), active: !background }); },
            Err(e) => { note(&app, &from.id, &e); let _ = app.run_on_main_thread(move || answer(None)); }
        }
    });
}

async fn shut(app: &AppHandle, id: &str) -> Result<(), String> {
    let v = view(app, id);
    let (a, i) = (app.clone(), id.to_string());
    let _ = app.run_on_main_thread(move || events::forget(&a, &i));
    workspace::lock(&TABS).remove(id);
    workspace::lock(&PLACED).remove(id);
    workspace::lock(&CERTS).remove(id);
    v?.close().map_err(|e| format!("Couldn't close the browser tab: {e}"))
}

// ---------- saving memory ----------

/// How long a page may sit in the background before it is put to sleep.
fn idle_limit() -> Duration {
    #[cfg(debug_assertions)]
    if let Some(s) = std::env::var("VISION_TEST_SLEEP").ok().and_then(|s| s.parse().ok()) { return Duration::from_secs(s); }
    Duration::from_secs(10 * 60)
}

fn may_sleep(t: &BrowserState, hidden: Duration, limit: Duration, downloads: usize, asks: usize) -> bool {
    hidden >= limit && !t.asleep && !t.audio && !t.loading && t.ai.is_none() && t.crashed.is_none() && downloads == 0 && asks == 0
}

fn keep_house(app: &AppHandle) {
    static ON: AtomicBool = AtomicBool::new(false);
    if ON.swap(true, Ordering::Relaxed) { return; }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let limit = idle_limit();
        loop {
            tokio::time::sleep((limit / 4).clamp(Duration::from_secs(1), Duration::from_secs(60))).await;
            let hidden: HashMap<String, Duration> = workspace::lock(&PLACED).iter().filter_map(|(k, (t, _))| t.map(|t| (k.clone(), t.elapsed()))).collect();
            for t in list(&app) {
                let Some(h) = hidden.get(&t.id) else { continue };
                let asks = workspace::lock(&OPEN_ASKS).values().filter(|a| a.tab == t.id).count();
                if !may_sleep(&t, *h, limit, downloads::active_in(&t.id), asks) { continue; }
                let Ok(v) = view(&app, &t.id) else { continue };
                let (a, id) = (app.clone(), t.id.clone());
                // The browser says no while a page is still busy (a call, for one); then it is asked again next time.
                let _ = on_view(&v, move |_, core| unsafe {
                    core.cast::<ICoreWebView2_3>()?.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(move |_, ok| {
                        if ok { change(&a, &id, |s| s.asleep = true); }
                        Ok(())
                    })))
                }).await;
            }
        }
    });
}

async fn wake(app: &AppHandle, v: &Webview) -> Result<(), String> {
    on_view(v, |_, core| unsafe { core.cast::<ICoreWebView2_3>()?.Resume() }).await?; // SAFETY: live view, own thread
    change(app, v.label(), |s| s.asleep = false);
    Ok(())
}

// ---------- commands ----------
// All async: creating or querying a WebView2 from a sync command would freeze the window on Windows.

fn place(r: Rect) -> Result<(LogicalPosition<f64>, LogicalSize<f64>), String> {
    if ![r.x, r.y, r.width, r.height].iter().all(|n| n.is_finite() && n.abs() < 100_000.0) { return Err("That position isn't valid.".into()); }
    Ok((LogicalPosition::new(r.x, r.y), LogicalSize::new(r.width.max(1.0), r.height.max(1.0))))
}

/// Run a script in the page and get its JSON result.
async fn ask(v: &Webview, js: &str) -> Result<Value, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = Mutex::new(Some(tx));
    v.eval_with_callback(js, move |r| {
        if let Some(tx) = workspace::lock(&tx).take() { let _ = tx.send(r); }
    }).map_err(|e| format!("Couldn't read the page: {e}"))?;
    let r = tokio::time::timeout(Duration::from_secs(15), rx).await.map_err(|_| "The page is busy and didn't answer. Try again when it has loaded.")?.map_err(|_| "The page closed before it could be read.")?;
    serde_json::from_str(&r).map_err(|_| "The page couldn't be read.".into())
}

#[derive(Serialize)]
pub struct EyeState { tabs: Vec<BrowserState>, asks: Vec<Ask>, downloads: Vec<downloads::Download> }

/// Everything the screen needs when it opens after things already happened.
#[tauri::command]
pub async fn browser_state(app: AppHandle) -> Result<EyeState, String> {
    let downloads = workspace::blocking(|| Ok(downloads::all())).await?;
    let asks = workspace::lock(&OPEN_ASKS).values().cloned().collect();
    Ok(EyeState { tabs: list(&app), asks, downloads })
}

#[tauri::command]
pub async fn browser_open(app: AppHandle, url: String, rect: Rect, private: Option<bool>, background: Option<bool>) -> Result<String, String> {
    let u = check(&app, &url)?;
    workspace::blocking(move || create(&app, New { shown: u.to_string(), url: Some(u), rect: (!background.unwrap_or(false)).then_some(rect), private: private.unwrap_or(false), focus: !background.unwrap_or(false), ..Default::default() }, |_| {})).await
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, id: String, url: String) -> Result<(), String> {
    navigate(&app, &id, &url).await?;
    // The user typed an address in a tab an AI left behind: it is theirs now.
    change(&app, &id, |s| if s.ai.is_none() { s.no_downloads = false; });
    Ok(())
}

#[tauri::command]
pub async fn browser_action(app: AppHandle, id: String, action: Action) -> Result<(), String> {
    let v = view(&app, &id)?;
    match action {
        Action::Stop => change(&app, &id, |s| s.loading = false),
        Action::HardReload => return cdp(&app, &id, "Page.reload", json!({ "ignoreCache": true })).await.map(|_| ()),
        Action::Focus => return v.set_focus().map_err(|e| format!("The browser tab didn't respond: {e}")),
        _ => {}
    }
    on_view(&v, move |_, c| {
        // SAFETY: simple calls on a live WebView2, on the thread that owns it. Going nowhere is not an error.
        unsafe {
            match action {
                Action::Back => { let _ = c.GoBack(); }
                Action::Forward => { let _ = c.GoForward(); }
                Action::Reload => { let _ = c.Reload(); }
                Action::Stop => { let _ = c.Stop(); }
                Action::Print => c.cast::<ICoreWebView2_16>()?.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER)?,
                Action::DevTools => c.OpenDevToolsWindow()?,
                Action::Mute | Action::Unmute => c.cast::<ICoreWebView2_8>()?.SetIsMuted(matches!(action, Action::Mute))?,
                Action::HardReload | Action::Focus => {}
            }
        }
        Ok(())
    }).await
}

/// `seq` only grows; an older placement that arrives late is ignored.
#[tauri::command]
pub async fn browser_bounds(app: AppHandle, id: String, rect: Rect, visible: bool, seq: Option<f64>) -> Result<(), String> {
    let v = view(&app, &id)?;
    let fail = |e: tauri::Error| format!("Couldn't move the browser tab: {e}");
    let (position, size) = place(rect)?;
    if !visible && downloads::active_in(&id) > 0 { downloads::close_box(&app, &id); }
    // Sent to the window while the lock is held, so the order there is the order here.
    let mut p = workspace::lock(&PLACED);
    let e = p.entry(id.clone()).or_insert((None, 0.0));
    if let Some(s) = seq { if s < e.1 { return Ok(()); } e.1 = s; }
    e.0 = if visible { None } else { e.0.or_else(|| Some(Instant::now())) };
    if !visible { return v.hide().map_err(fail); }
    v.set_bounds(tauri::Rect { position: position.into(), size: size.into() }).map_err(fail)?;
    v.show().map_err(fail)?;
    drop(p);
    change(&app, &id, |s| s.asleep = false); // showing a page wakes it
    Ok(())
}

/// Moves the keyboard from the page to Eye's own bar.
#[tauri::command]
pub async fn browser_app_focus(app: AppHandle) -> Result<(), String> {
    app.get_webview("main").ok_or("The main window isn't ready yet.")?.set_focus().map_err(|e| e.to_string())
}

/// One page over the whole screen (a video, or F11).
#[tauri::command]
pub async fn browser_fullscreen(app: AppHandle, on: bool) -> Result<(), String> {
    let w = app.get_window("main").ok_or("The main window isn't ready yet.")?;
    if w.is_fullscreen().unwrap_or(false) == on { return Ok(()); }
    w.set_fullscreen(on).map_err(|e| format!("Windows didn't allow full screen: {e}"))
}

#[tauri::command]
pub async fn browser_zoom(app: AppHandle, id: String, zoom: f64) -> Result<(), String> {
    if !zoom.is_finite() { return Err("That zoom isn't valid.".into()); }
    let z = zoom.clamp(0.25, 5.0);
    on_view(&view(&app, &id)?, move |c, _| unsafe { c.SetZoomFactor(z) }).await?; // the change event remembers it for the site
    if let Some(t) = tab(&id).filter(|t| !t.private) { workspace::blocking(move || { data::set_zoom(&data::host_of(&t.url), z); Ok(()) }).await?; }
    change(&app, &id, |s| s.zoom = z);
    Ok(())
}

/// Text to find, or none to stop. Counts arrive as `Event::Find`.
#[tauri::command]
pub async fn browser_find(app: AppHandle, id: String, query: Option<String>, again: Option<String>) -> Result<(), String> {
    let v = view(&app, &id)?;
    let old = |_| "This Windows has an older web view that can't search in pages. Update Microsoft Edge WebView2.".to_string();
    on_view(&v, move |_, core| {
        // SAFETY: a live view on the thread that owns it.
        unsafe {
            let find = core.cast::<ICoreWebView2_28>()?.Find()?;
            match (again.as_deref(), query.filter(|q| !q.is_empty())) {
                (Some("previous"), _) => find.FindPrevious()?,
                (Some(_), _) => find.FindNext()?,
                (None, None) => { let _ = find.Stop(); emit(&app, Event::Find { id, index: 0, count: 0 }); }
                (None, Some(q)) => {
                    let o = core.cast::<ICoreWebView2_2>()?.Environment()?.cast::<ICoreWebView2Environment15>()?.CreateFindOptions()?;
                    o.SetFindTerm(&HSTRING::from(q.chars().take(500).collect::<String>()))?;
                    o.SetShouldHighlightAllMatches(true)?;
                    o.SetSuppressDefaultFindDialog(true)?;
                    let tell = move |f: &ICoreWebView2Find| {
                        let (mut i, mut n) = (0, 0);
                        let _ = f.ActiveMatchIndex(&mut i);
                        let _ = f.MatchCount(&mut n);
                        emit(&app, Event::Find { id: id.clone(), index: i.max(0), count: n.max(0) });
                    };
                    let tell = std::rc::Rc::new(tell);
                    let (t1, t2, t3, f3) = (tell.clone(), tell.clone(), tell, find.clone());
                    // One set of listeners per page view: the browser gives the same object back every time.
                    if FINDING.with_borrow_mut(|s| s.insert(find.as_raw() as usize)) {
                        find.add_MatchCountChanged(&FindMatchCountChangedEventHandler::create(Box::new(move |f, _| { if let Some(f) = f { t1(&f); } Ok(()) })), &mut 0)?;
                        find.add_ActiveMatchIndexChanged(&FindActiveMatchIndexChangedEventHandler::create(Box::new(move |f, _| { if let Some(f) = f { t2(&f); } Ok(()) })), &mut 0)?;
                    }
                    find.Start(&o, &FindStartCompletedHandler::create(Box::new(move |_| { t3(&f3); Ok(()) })))?;
                }
            }
        }
        Ok(())
    }).await.map_err(old)
}
thread_local! { static FINDING: std::cell::RefCell<std::collections::HashSet<usize>> = std::cell::RefCell::default(); }

/// A picture of the page, base64. `full` = the whole page, not just what is on screen.
#[tauri::command]
pub async fn browser_shot(app: AppHandle, id: String, full: bool, quick: Option<bool>) -> Result<String, String> {
    let mut p = if quick.unwrap_or(false) { json!({ "format": "jpeg", "quality": 70, "fromSurface": false }) } else { json!({ "format": "png" }) };
    if full {
        let m = cdp(&app, &id, "Page.getLayoutMetrics", json!({})).await?;
        let s = &m["cssContentSize"];
        // Beyond this the browser itself starts to repeat or drop parts.
        p["clip"] = json!({ "x": 0, "y": 0, "width": s["width"].as_f64().unwrap_or(1280.0), "height": s["height"].as_f64().unwrap_or(800.0).min(16_000.0), "scale": 1 });
        p["captureBeyondViewport"] = true.into();
    }
    let r = cdp(&app, &id, "Page.captureScreenshot", p).await?;
    r["data"].as_str().filter(|d| !d.is_empty()).map(String::from).ok_or_else(|| "The page couldn't be captured.".into())
}

/// Writes a picture taken with `browser_shot` where the user chose.
#[tauri::command]
pub async fn browser_shot_save(path: String, base64: String) -> Result<(), String> {
    use base64::Engine;
    if !path.to_ascii_lowercase().ends_with(".png") { return Err("Save the picture as a .png file.".into()); }
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64).map_err(|_| "The picture is damaged. Take it again.")?;
    workspace::blocking(move || std::fs::write(&path, bytes).map_err(|e| format!("Couldn't save the picture: {e}"))).await
}

#[tauri::command]
pub async fn browser_pdf(app: AppHandle, id: String, path: String) -> Result<(), String> {
    if !path.to_ascii_lowercase().ends_with(".pdf") { return Err("Save the page as a .pdf file.".into()); }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut tx = Some(tx);
    on_view(&view(&app, &id)?, move |_, c| unsafe {
        c.cast::<ICoreWebView2_7>()?.PrintToPdf(&HSTRING::from(path), None, &PrintToPdfCompletedHandler::create(Box::new(move |r, ok| {
            if let Some(tx) = tx.take() { let _ = tx.send(r.is_ok() && ok); }
            Ok(())
        })))
    }).await?;
    match tokio::time::timeout(Duration::from_secs(60), rx).await { Ok(Ok(true)) => Ok(()), _ => Err("The PDF couldn't be saved. If the file is open somewhere, close it and try again.".into()) }
}

/// Shows the page the way a phone or tablet would get it. The screen size itself comes from `browser_bounds`.
#[tauri::command]
pub async fn browser_device(app: AppHandle, id: String, device: String) -> Result<(), String> {
    let ua = match device.as_str() {
        "phone" => "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
        "tablet" => "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        _ => "",
    };
    let on = !ua.is_empty();
    if on { cdp(&app, &id, "Emulation.setDeviceMetricsOverride", json!({ "width": 0, "height": 0, "deviceScaleFactor": 0, "mobile": true })).await?; }
    else { cdp(&app, &id, "Emulation.clearDeviceMetricsOverride", json!({})).await?; }
    cdp(&app, &id, "Emulation.setTouchEmulationEnabled", json!({ "enabled": on, "maxTouchPoints": if on { 5 } else { 1 } })).await?;
    cdp(&app, &id, "Emulation.setUserAgentOverride", json!({ "userAgent": ua })).await?;
    browser_action(app, id, Action::Reload).await
}

/// Lets the browser darken sites that have no dark look of their own. It lasts as long as the tab.
#[tauri::command]
pub async fn browser_dark(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    // Without `enabled` the override is taken away, which is not the same as "never dark".
    cdp(&app, &id, "Emulation.setAutoDarkModeOverride", if on { json!({ "enabled": true }) } else { json!({}) }).await.map(|_| ())
}

/// `selection`: only the text the user marked.
#[tauri::command]
pub async fn browser_text(app: AppHandle, id: String, selection: Option<bool>) -> Result<PageText, String> {
    let marked = selection.unwrap_or(false);
    let what = if marked { "String(getSelection()||'')" } else { "(document.body?document.body.innerText:'')" };
    let js = format!("({{url:location.href,title:String(document.title).slice(0,300),text:{what}.slice(0,{MAX_TEXT})}})");
    let mut p: PageText = serde_json::from_value(ask(&view(&app, &id)?, &js).await?).map_err(|_| "The page couldn't be read.")?;
    // The page's own scripts could have changed what was returned, so the limits are applied again here.
    p.text = p.text.chars().take(MAX_TEXT).collect();
    p.title = p.title.chars().take(300).collect();
    if let Some(t) = tab(&id) { p.url = t.url; }
    if p.text.trim().is_empty() { return Err(if marked { "Mark some text on the page first." } else { "This page has no readable text yet." }.into()); }
    Ok(p)
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, id: String) -> Result<(), String> { shut(&app, &id).await }

/// The user pressed Stop in the bar.
#[tauri::command]
pub async fn browser_ai_stop(app: AppHandle, id: String) -> Result<(), String> { ai_end(&app, &id); Ok(()) }

/// For the test scripts only: marks a tab the way the AI tools will.
#[cfg(debug_assertions)]
#[tauri::command]
pub async fn browser_test_ai(app: AppHandle, url: Option<String>, id: Option<String>) -> Result<String, String> {
    let id = match (url, id) { (Some(u), _) => open(&app, &u, None).await?, (_, Some(i)) => i, _ => return Err("Nothing to do.".into()) };
    ai_start(&app, &id, "Test AI is reading this page")?;
    activate(&app, &id)?;
    Ok(id)
}

#[tauri::command]
pub async fn browser_answer(app: AppHandle, id: u64, answer: events::Answer) -> Result<(), String> {
    let a = app.clone();
    app.run_on_main_thread(move || events::answer(&a, id, &answer)).map_err(|e| format!("The page didn't get your answer: {e}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Site { origin: String, security: Security, #[serde(skip_serializing_if = "Option::is_none")] cert: Option<Cert>, rules: Vec<data::SiteRule> }

#[tauri::command]
pub async fn browser_site(app: AppHandle, id: String) -> Result<Site, String> {
    view(&app, &id)?;
    let t = tab(&id).ok_or("That browser tab is closed.")?;
    let origin = events::origin(&t.url);
    let cert = workspace::lock(&CERTS).get(&id).cloned();
    let o = origin.clone();
    let rules = workspace::blocking(move || data::site_rules(Some(&o))).await?;
    Ok(Site { origin, security: t.security, cert, rules })
}

#[tauri::command]
pub async fn browser_rules() -> Result<Vec<data::SiteRule>, String> { workspace::blocking(|| data::site_rules(None)).await }

/// `allow` none = ask again.
#[tauri::command]
pub async fn browser_rule_set(origin: String, kind: String, allow: Option<bool>) -> Result<(), String> {
    if !["camera", "microphone", "location", "notifications", "clipboard", "downloads", "popups"].contains(&kind.as_str()) || events::origin(&origin) != origin { return Err("That permission can't be changed.".into()); }
    workspace::blocking(move || data::site_set(&origin, &kind, allow)).await
}

/// Cookies and everything else this one site stored, then a fresh load.
#[tauri::command]
pub async fn browser_site_clear(app: AppHandle, id: String) -> Result<(), String> {
    let t = tab(&id).ok_or("That browser tab is closed.")?;
    cdp(&app, &id, "Storage.clearDataForOrigin", json!({ "origin": events::origin(&t.url), "storageTypes": "all" })).await.map_err(|_| "This site's data couldn't be cleared.")?;
    browser_action(app, id, Action::HardReload).await
}

#[derive(Deserialize)]
pub struct Clear { history: bool, cookies: bool, cache: bool, downloads: bool }

/// `since`: milliseconds; 0 = from the beginning.
#[tauri::command]
pub async fn browser_clear(app: AppHandle, what: Clear, since: i64) -> Result<(), String> {
    let (h, d) = (what.history, what.downloads);
    workspace::blocking(move || {
        if h { data::forget_since(since)?; }
        if d { downloads::clear_list(since); }
        Ok(())
    }).await?;
    let mut kinds = 0;
    if what.history { kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY.0; }
    if what.cookies { kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_SITE.0; }
    if what.cache { kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0; }
    if what.downloads { kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_DOWNLOAD_HISTORY.0; }
    if kinds == 0 { return Ok(()); }
    // The profile is reached through a page; open an empty one when there is none.
    let have = list(&app).into_iter().find(|t| !t.private && t.crashed.is_none()).map(|t| t.id);
    let (id, extra) = match have { Some(i) => (i, false), None => { let a = app.clone(); (workspace::blocking(move || create(&a, New::default(), |_| {})).await?, true) } };
    let r = clear_profile(&app, &id, kinds, since).await;
    if extra { let _ = shut(&app, &id).await; }
    r
}

async fn clear_profile(app: &AppHandle, id: &str, kinds: i32, since: i64) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut tx = Some(tx);
    on_view(&view(app, id)?, move |_, c| unsafe {
        let p = c.cast::<ICoreWebView2_13>()?.Profile()?.cast::<ICoreWebView2Profile2>()?;
        let done = ClearBrowsingDataCompletedHandler::create(Box::new(move |r| { if let Some(tx) = tx.take() { let _ = tx.send(r.is_ok()); } Ok(()) }));
        let kinds = COREWEBVIEW2_BROWSING_DATA_KINDS(kinds);
        if since <= 0 { p.ClearBrowsingData(kinds, &done) } else { p.ClearBrowsingDataInTimeRange(kinds, since as f64 / 1000.0, data::now() as f64 / 1000.0 + 60.0, &done) }
    }).await?;
    match tokio::time::timeout(Duration::from_secs(90), rx).await { Ok(Ok(true)) => Ok(()), _ => Err("Not everything could be cleared. Try again.".into()) }
}

/// `top`: grouped by address, most visited first.
#[tauri::command]
pub async fn browser_history(query: String, before: Option<i64>, limit: u32, top: Option<bool>) -> Result<Vec<data::Visit>, String> {
    workspace::blocking(move || if top.unwrap_or(false) { data::top(&query, limit) } else { data::history(&query, before, limit) }).await
}
#[tauri::command]
pub async fn browser_history_delete(ids: Vec<i64>) -> Result<(), String> { workspace::blocking(move || data::forget(&ids)).await }
#[tauri::command]
pub async fn browser_icons(hosts: Vec<String>) -> Result<HashMap<String, String>, String> { workspace::blocking(move || data::icons(&hosts)).await }

#[tauri::command]
pub async fn browser_bookmarks() -> Result<Vec<data::Bookmark>, String> { workspace::blocking(data::bookmarks).await }
#[tauri::command]
pub async fn browser_bookmark_save(bookmark: data::Bookmark) -> Result<data::Bookmark, String> { workspace::blocking(move || data::bookmark_save(bookmark)).await }
#[tauri::command]
pub async fn browser_bookmark_delete(id: i64) -> Result<(), String> { workspace::blocking(move || data::bookmark_delete(id)).await }
#[tauri::command]
pub async fn browser_bookmarks_import(path: String) -> Result<usize, String> { workspace::blocking(move || data::bookmarks_import(&path)).await }

#[tauri::command]
pub async fn browser_download(app: AppHandle, id: String, action: downloads::Act) -> Result<(), String> { downloads::act(&app, id, action).await }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        for (i, o) in [("example.com", "https://example.com/"), ("localhost:3000/a", "http://localhost:3000/a"), ("127.0.0.1", "http://127.0.0.1/"), ("[::1]:80", "http://[::1]/"), ("http://a.b/?q=1", "http://a.b/?q=1"), ("a.b:8080", "https://a.b:8080/")] {
            assert_eq!(parse(i).unwrap().as_str(), o, "{i}");
        }
        for i in ["", "two words", "word", "javascript:alert(1)"] { assert!(parse(i).is_err(), "{i}"); }
    }

    #[test]
    fn only_web_pages_and_never_the_app_itself() {
        let dev = Url::parse("http://localhost:1430").unwrap();
        let ok = |s: &str| allowed(&Url::parse(s).unwrap(), Some(&dev));
        for u in ["https://example.com/", "http://localhost:3000/", "about:blank", "https://tauri.app/"] { assert!(ok(u), "{u}"); }
        for u in ["file:///C:/x", "data:text/html,x", "tauri://localhost/", "http://tauri.localhost/", "https://TAURI.localhost./", "http://ipc.localhost/x", "http://asset.localhost/x", "http://vcpreview.localhost/a/1", "http://localhost:1430/", "http://127.0.0.1:1430/", "ms-settings:x", "about:config", "mailto:a@b.c", "blob:https://a.b/x"] {
            assert!(!ok(u), "{u}");
        }
        let page = |s: &str| in_page(&Url::parse(s).unwrap(), Some(&dev));
        for u in ["mailto:a@b.c", "tel:123", "blob:https://a.b/x"] { assert!(page(u), "{u}"); }
        for u in ["blob:http://tauri.localhost/x", "blob:null/x", "ms-settings:x", "file:///C:/x", "data:text/html,x", "javascript:1"] { assert!(!page(u), "{u}"); }
    }

    #[test]
    fn ai_control_stays_inside_the_page() {
        for m in ["Page.captureScreenshot", "Input.dispatchMouseEvent", "Runtime.evaluate", "DOM.getDocument", "Page.navigate"] { assert!(ai_may(m), "{m}"); }
        for m in ["Network.getAllCookies", "Storage.getCookies", "Browser.setDownloadBehavior", "Page.setDownloadBehavior", "Target.createTarget", "Security.setIgnoreCertificateErrors", "DOM.setFileInputFiles", "Fetch.enable", "IO.read", ""] { assert!(!ai_may(m), "{m}"); }
    }

    #[test]
    fn busy_tabs_stay_awake() {
        let (t, m) = (BrowserState::default(), Duration::from_secs(60));
        assert!(may_sleep(&t, m, m, 0, 0));
        assert!(!may_sleep(&t, m / 2, m, 0, 0) && !may_sleep(&t, m, m, 1, 0) && !may_sleep(&t, m, m, 0, 1));
        for t in [BrowserState { audio: true, ..t.clone() }, BrowserState { loading: true, ..t.clone() }, BrowserState { ai: Some("x".into()), ..t.clone() }, BrowserState { asleep: true, ..t }] { assert!(!may_sleep(&t, m, m, 0, 0)); }
    }
}
