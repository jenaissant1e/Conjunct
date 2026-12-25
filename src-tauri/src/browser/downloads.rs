//! Downloads the user starts. Saved to the Windows Downloads folder under a free name, never opened by themselves.
//! Programs and scripts wait for a yes before anything is written; tabs an AI uses can't download at all.
use super::{data, emit, flag, note, tab, text, Event};
use crate::workspace;
use serde::{Deserialize, Serialize};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{BytesReceivedChangedEventHandler, StateChangedEventHandler};
use windows::core::{Interface, Result as WinResult, HSTRING};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum State { Ask, Active, Done, Cancelled, Failed }

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub id: String,
    pub tab: String,
    pub url: String,
    pub name: String,
    pub path: String,
    pub received: i64,
    /// -1 while the site hasn't said.
    pub total: i64,
    pub state: State,
    /// A program or script: asked about first, and never offered to open.
    pub risky: bool,
    #[serde(default)]
    pub private: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub at: i64,
    /// The file has since been moved or deleted.
    #[serde(default)]
    pub missing: bool,
    /// All bytes are here, but the browser engine's safety check (SmartScreen) hasn't let the file go.
    #[serde(default)]
    pub held: bool,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Act { Keep, Discard, Cancel, Review, Open, Folder, Remove }

static LIVE: Mutex<BTreeMap<String, Download>> = Mutex::new(BTreeMap::new());

struct Waiting { args: ICoreWebView2DownloadStartingEventArgs, deferral: ICoreWebView2Deferral }
thread_local! {
    // Browser objects belong to the window's thread.
    static OPS: RefCell<HashMap<String, ICoreWebView2DownloadOperation>> = RefCell::default();
    static WAITING: RefCell<HashMap<String, Waiting>> = RefCell::default();
}

const RISKY: &[&str] = &["exe", "msi", "msix", "msixbundle", "appx", "appxbundle", "appinstaller", "msp", "com", "scr", "pif", "bat", "cmd", "ps1", "ps1xml", "psm1", "psd1", "vbs", "vbe", "js", "jse", "mjs", "ws", "wsf", "wsh", "wsc", "sct", "hta", "jar", "jnlp", "lnk", "url", "website", "scf", "reg", "inf", "cpl", "msc", "dll", "ocx", "sys", "drv", "chm", "hlp", "gadget", "application", "appref-ms", "library-ms", "search-ms", "settingcontent-ms", "iso", "img", "vhd", "vhdx", "xll", "xlam", "docm", "dotm", "xlsm", "xltm", "pptm", "ppam", "py", "pyw", "rdp", "diagcab", "theme", "themepack"];

pub fn risky(name: &str) -> bool { name.rsplit_once('.').is_some_and(|(_, e)| RISKY.contains(&e.trim().to_ascii_lowercase().as_str())) }

/// A name Windows accepts, whatever the site suggested.
fn clean(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    // Marks that turn text around could make "exe" read as "txt".
    let s: String = base.chars().filter(|c| !c.is_control() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')).map(|c| if "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let s = s.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = match s.rsplit_once('.') { Some((a, b)) if !a.is_empty() && b.chars().count() <= 20 => (a, format!(".{b}")), _ => (s, String::new()) };
    let stem: String = stem.chars().take(140).collect();
    let first = stem.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&first.as_str()) || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")) && first.ends_with(|c: char| c.is_ascii_digit()));
    if stem.is_empty() { format!("download{ext}") } else if reserved { format!("_{stem}{ext}") } else { format!("{stem}{ext}") }
}

/// A path nothing uses yet, neither on disk nor by another running download.
fn free(dir: &Path, name: &str, taken: &dyn Fn(&Path) -> bool) -> PathBuf {
    let (stem, ext) = match name.rsplit_once('.') { Some((a, b)) if !a.is_empty() => (a, format!(".{b}")), _ => (name, String::new()) };
    let first = dir.join(name);
    if !first.exists() && !taken(&first) { return first; }
    (1..10_000).map(|i| dir.join(format!("{stem} ({i}){ext}"))).find(|p| !p.exists() && !taken(p)).unwrap_or_else(|| dir.join(format!("{stem} {}{ext}", data::now())))
}

fn folder(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(debug_assertions)] // the test scripts must not fill the real folder
    if let Some(d) = std::env::var_os("VISION_TEST_DOWNLOADS") { return Some(d.into()); }
    app.path().download_dir().ok()
}

fn reserve(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let dir = folder(app)?;
    std::fs::create_dir_all(&dir).ok()?;
    let used: Vec<String> = workspace::lock(&LIVE).values().filter(|d| d.state == State::Active).map(|d| d.path.to_lowercase()).collect();
    Some(free(&dir, name, &|p| used.contains(&p.to_string_lossy().to_lowercase())))
}

fn update(app: &AppHandle, id: &str, f: impl FnOnce(&mut Download)) {
    let d = { let mut l = workspace::lock(&LIVE); let Some(d) = l.get_mut(id) else { return }; f(d); d.clone() };
    if !d.private && d.state != State::Active && d.state != State::Ask {
        if let Ok(j) = serde_json::to_string(&d) { data::download_put(&d.id, d.at, &j); }
    }
    emit(app, Event::Download { download: d });
}

pub fn active_in(tab: &str) -> usize { workspace::lock(&LIVE).values().filter(|d| d.tab == tab && matches!(d.state, State::Active | State::Ask)).count() }

/// A site offered a file. Runs on the window's thread.
pub fn starting(app: &AppHandle, tab_id: &str, args: &ICoreWebView2DownloadStartingEventArgs) -> WinResult<()> {
    // SAFETY: calls on live objects handed to this event, on the thread that owns them.
    unsafe {
        args.SetHandled(true)?; // WebView2's own download box stays closed
        let Some(t) = tab(tab_id) else { return args.SetCancel(true) };
        super::change(app, tab_id, |s| s.loading = false);
        if t.no_downloads {
            args.SetCancel(true)?;
            note(app, tab_id, if t.ai.is_some() { "A download was blocked. Tabs can't download while an AI is using them." } else { "A download was blocked. An AI opened this tab, so it can't download. Type the page's address yourself to lift that." });
            return Ok(());
        }
        let op = args.DownloadOperation()?;
        let name = clean(&text(|p| args.ResultFilePath(p)));
        let mut total = -1;
        let _ = op.TotalBytesToReceive(&mut total);
        let d = Download { id: uuid::Uuid::new_v4().simple().to_string(), tab: tab_id.into(), url: text(|p| op.Uri(p)).chars().take(2000).collect(), risky: risky(&name), name, path: String::new(), received: 0, total, state: State::Ask, private: t.private, error: None, at: data::now(), missing: false, held: false };
        let (id, ask) = (d.id.clone(), d.risky);
        workspace::lock(&LIVE).insert(id.clone(), d);
        if ask {
            let deferral = args.GetDeferral()?;
            WAITING.with_borrow_mut(|w| w.insert(id.clone(), Waiting { args: args.clone(), deferral }));
            update(app, &id, |_| {});
            Ok(())
        } else { begin(app, &id, args) }
    }
}

fn begin(app: &AppHandle, id: &str, args: &ICoreWebView2DownloadStartingEventArgs) -> WinResult<()> {
    let name = workspace::lock(&LIVE).get(id).map(|d| d.name.clone()).unwrap_or_default();
    // SAFETY: as above.
    unsafe {
        let Some(path) = reserve(app, &name) else {
            args.SetCancel(true)?;
            update(app, id, |d| { d.state = State::Failed; d.error = Some("The Downloads folder can't be used.".into()); });
            return Ok(());
        };
        args.SetResultFilePath(&HSTRING::from(path.as_os_str()))?;
        // Programs keep the engine's own box: SmartScreen puts its verdict and its question there, and Eye never answers for the user.
        if risky(&name) { args.SetHandled(false)?; }
        let op = args.DownloadOperation()?;
        update(app, id, |d| { d.state = State::Active; d.name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name); d.path = path.to_string_lossy().into_owned(); });
        let last = Rc::new(Cell::new(Instant::now()));
        let (a, i) = (app.clone(), id.to_string());
        op.add_BytesReceivedChanged(&BytesReceivedChangedEventHandler::create(Box::new(move |op, _| {
            let Some(op) = op else { return Ok(()) };
            if last.get().elapsed() < Duration::from_millis(250) { return Ok(()); }
            last.set(Instant::now());
            let (mut n, mut t) = (0, -1);
            op.BytesReceived(&mut n)?;
            let _ = op.TotalBytesToReceive(&mut t);
            update(&a, &i, |d| { d.received = n; d.total = t; });
            Ok(())
        })), &mut 0)?;
        let (a, i) = (app.clone(), id.to_string());
        op.add_StateChanged(&StateChangedEventHandler::create(Box::new(move |op, _| {
            let Some(op) = op else { return Ok(()) };
            finish(&a, &i, &op);
            Ok(())
        })), &mut 0)?;
        OPS.with_borrow_mut(|o| o.insert(id.to_string(), op.clone()));
        finish(app, id, &op); // a tiny file can be complete already
    }
    watch(app, id);
    Ok(())
}

/// The engine says nothing when it holds a finished file for its safety check, so look now and then while a download runs.
fn watch(app: &AppHandle, id: &str) {
    let (app, id) = (app.clone(), id.to_string());
    tauri::async_runtime::spawn(async move {
        let mut full = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(700)).await;
            let Some(d) = workspace::lock(&LIVE).get(&id).cloned() else { return };
            if d.state != State::Active { if d.risky { close_box(&app, &d.tab); } return; }
            full = if d.total > 0 && d.received >= d.total { full + 1 } else { 0 };
            let (a, i, held) = (app.clone(), id.clone(), full >= 4);
            let look = move || {
                let Some(op) = OPS.with_borrow(|o| o.get(&i).cloned()) else { return };
                finish(&a, &i, &op);
                let mut n = 0;
                // SAFETY: a property read on a live object, on its own thread.
                unsafe { let _ = op.BytesReceived(&mut n); }
                if d.received != n || d.held != held { update(&a, &i, |d| if d.state == State::Active { d.received = n; d.held = held; }); }
            };
            if app.run_on_main_thread(look).is_err() { return; }
        }
    });
}

fn finish(app: &AppHandle, id: &str, op: &ICoreWebView2DownloadOperation) {
    let (mut s, mut why, mut n) = (COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS, COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NONE, 0);
    // SAFETY: plain property reads on the window's thread.
    unsafe { let _ = op.State(&mut s); let _ = op.InterruptReason(&mut why); let _ = op.BytesReceived(&mut n); }
    if s == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS { return; }
    // The handler that called this still uses the operation, so let go of it afterwards.
    OPS.with_borrow_mut(|o| o.remove(id));
    update(app, id, |d| {
        if d.state != State::Active { return; }
        (d.received, d.held) = (n, false);
        if s == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED { d.state = State::Done; d.total = n; return; }
        if matches!(why, COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_SHUTDOWN) { d.state = State::Cancelled; return; }
        d.state = State::Failed;
        d.error = Some(match why {
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_MALICIOUS | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_SECURITY_CHECK_FAILED => "Windows found this file unsafe and removed it.",
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_BLOCKED_BY_POLICY => "Windows blocked this file.",
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_NO_SPACE => "The disk is full.",
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_ACCESS_DENIED => "Windows didn't allow saving to the Downloads folder.",
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNAUTHORIZED | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FORBIDDEN => "The site refused. You may need to sign in first.",
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_BAD_CONTENT => "The file wasn't found on the site.",
            _ => "The connection was lost. Start the download again from the page.",
        }.into());
    });
}

/// The engine's download box is a window of its own: it would stay on screen after its page or its file is gone.
pub fn close_box(app: &AppHandle, tab: &str) {
    let Ok(v) = super::view(app, tab) else { return };
    tauri::async_runtime::spawn(async move {
        // SAFETY: simple calls on a live view, on its own thread.
        let _ = super::on_view(&v, |_, c| unsafe {
            let c = c.cast::<ICoreWebView2_9>()?;
            if flag(|p| c.IsDefaultDownloadDialogOpen(p)) { c.CloseDefaultDownloadDialog()?; }
            Ok(())
        }).await;
    });
}

/// Newest first, with those from earlier runs.
pub fn all() -> Vec<Download> {
    let mut l: Vec<Download> = workspace::lock(&LIVE).values().cloned().collect();
    l.extend(data::downloads().iter().filter_map(|j| serde_json::from_str::<Download>(j).ok()).filter(|d| !l.iter().any(|x| x.id == d.id)).collect::<Vec<_>>());
    for d in &mut l { d.missing = d.state == State::Done && !Path::new(&d.path).is_file(); }
    l.sort_by_key(|d| std::cmp::Reverse(d.at));
    l
}

pub fn clear_list(since: i64) {
    let gone: Vec<String> = all().into_iter().filter(|d| d.at >= since && !matches!(d.state, State::Active | State::Ask)).map(|d| d.id).collect();
    for id in gone { workspace::lock(&LIVE).remove(&id); data::download_drop(&id); }
}

pub async fn act(app: &AppHandle, id: String, what: Act) -> Result<(), String> {
    let d = workspace::blocking({ let id = id.clone(); move || all().into_iter().find(|d| d.id == id).ok_or("That download is gone from the list.".into()) }).await?;
    let path = PathBuf::from(&d.path);
    let there = || if path.is_file() { Ok(()) } else { Err(format!("{} was moved or deleted.", d.name)) };
    match what {
        Act::Open => {
            if d.state != State::Done { return Err("The download isn't finished yet.".into()); }
            if d.risky { return Err("Open this kind of file from its folder, so Windows can check it first.".into()); }
            there()?;
            use tauri_plugin_opener::OpenerExt;
            app.opener().open_path(&d.path, None::<&str>).map_err(|e| format!("Windows couldn't open {}: {e}", d.name))
        }
        Act::Folder => {
            there()?;
            workspace::blocking(move || tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| format!("Couldn't open the folder: {e}"))).await
        }
        Act::Remove => {
            if matches!(d.state, State::Active | State::Ask) { return Err("Cancel the download first.".into()); }
            workspace::lock(&LIVE).remove(&id);
            workspace::blocking(move || { data::download_drop(&id); Ok(()) }).await
        }
        Act::Review => {
            emit(app, Event::Activate { id: d.tab.clone() }); // the box hangs on the page that offered the file
            tokio::time::sleep(Duration::from_millis(500)).await;
            super::on_view(&super::view(app, &d.tab)?, |_, c| unsafe { c.cast::<ICoreWebView2_9>()?.OpenDefaultDownloadDialog() }).await // SAFETY: a call on a live view, on its own thread
        }
        Act::Cancel | Act::Discard | Act::Keep => {
            let a = app.clone();
            app.run_on_main_thread(move || {
                if let Some(w) = WAITING.with_borrow_mut(|w| w.remove(&id)) { decide(&a, &id, w, what == Act::Keep); }
                else if what != Act::Keep {
                    if let Some(op) = OPS.with_borrow(|o| o.get(&id).cloned()) { unsafe { let _ = op.Cancel(); } } // SAFETY: live object, its own thread
                }
            }).map_err(|e| format!("Couldn't change that download: {e}"))
        }
    }
}

fn decide(app: &AppHandle, id: &str, w: Waiting, keep: bool) {
    if keep { if let Err(e) = begin(app, id, &w.args) { update(app, id, |d| { d.state = State::Failed; d.error = Some(e.message()); }); } }
    // SAFETY: the objects kept for exactly this answer, on their own thread.
    unsafe {
        if !keep { let _ = w.args.SetCancel(true); }
        let _ = w.deferral.Complete();
    }
    if !keep { update(app, id, |d| d.state = State::Cancelled); }
}

/// The tab is closing: questions about its files are answered with no. Runs on the window's thread.
pub fn drop_waiting(app: &AppHandle, tab: &str) {
    let ids: Vec<String> = workspace::lock(&LIVE).values().filter(|d| d.tab == tab && d.state == State::Ask).map(|d| d.id.clone()).collect();
    for id in ids { if let Some(w) = WAITING.with_borrow_mut(|w| w.remove(&id)) { decide(app, &id, w, false); } }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_safe_for_windows() {
        for (i, o) in [("C:\\x\\report.pdf", "report.pdf"), ("../../evil.txt", "evil.txt"), ("a<b>:c?.txt", "a_b__c_.txt"), ("con.txt", "_con.txt"), ("LPT1", "_LPT1"), ("console.txt", "console.txt"), ("", "download"), ("name. . ", "name"), ("photo\u{202e}gnp.exe", "photognp.exe"), (".bashrc", ".bashrc")] {
            assert_eq!(clean(i), o, "{i}");
        }
        assert!(clean(&"x".repeat(400)).len() == 140 && clean(&format!("{}.zip", "y".repeat(400))).ends_with("y.zip"));
    }

    #[test]
    fn programs_and_scripts_are_risky() {
        for n in ["a.exe", "a.PS1", "b.pdf.scr", "x.Lnk", "disk.iso", "m.docm", "a.exe "] { assert!(risky(n), "{n}"); }
        for n in ["a.pdf", "exe", "a.exe.txt", "photo.png", "a.zip"] { assert!(!risky(n), "{n}"); }
    }

    #[test]
    fn never_overwrites() {
        let t = crate::workspace::testing::Temp::new();
        t.put("a.txt", "1"); t.put("a (1).txt", "2");
        let busy = t.0.join("a (2).txt");
        assert_eq!(free(&t.0, "a.txt", &|p| p == busy), t.0.join("a (3).txt"));
        assert_eq!(free(&t.0, "new.txt", &|_| false), t.0.join("new.txt"));
    }
}
