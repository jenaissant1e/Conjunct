//! What a page's view reports, and the questions it asks. Everything here runs on the window's own thread.
use super::{allowed, change, data, downloads, emit, flag, in_page, note, open_popup, tab, text, Ask, AskKind, Event, Security};
use crate::workspace;
use base64::Engine;
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Url};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, Result as WinResult, HSTRING};
use windows::Win32::System::Com::IStream;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_MENU, VK_SHIFT};

#[derive(Deserialize, Clone, Debug, Default)]
pub struct Answer {
    pub allow: bool,
    #[serde(default)]
    pub remember: bool,
    #[serde(default)]
    pub text: Option<String>,
    /// No more messages from this page until it loads again.
    #[serde(default)]
    pub mute: bool,
}

type Finish = Box<dyn FnOnce(&Answer)>;
thread_local! {
    static ASKS: RefCell<BTreeMap<u64, (Ask, Finish)>> = RefCell::default();
    /// Messages shown since the page loaded, and whether the user turned them off.
    static DIALOGS: RefCell<HashMap<String, (u32, bool)>> = RefCell::default();
}
static NEXT_ASK: AtomicU64 = AtomicU64::new(1);

fn ask(app: &AppHandle, a: Ask, finish: Finish) {
    let a = Ask { id: NEXT_ASK.fetch_add(1, Ordering::Relaxed), ..a };
    workspace::lock(&super::OPEN_ASKS).insert(a.id, a.clone());
    ASKS.with_borrow_mut(|l| l.insert(a.id, (a.clone(), finish)));
    emit(app, Event::Ask { ask: a });
}

pub fn answer(app: &AppHandle, id: u64, a: &Answer) {
    let Some((q, finish)) = ASKS.with_borrow_mut(|l| l.remove(&id)) else { return };
    workspace::lock(&super::OPEN_ASKS).remove(&id);
    if a.mute { DIALOGS.with_borrow_mut(|d| d.entry(q.tab.clone()).or_default().1 = true); }
    finish(a);
    emit(app, Event::AskClosed { id });
}

/// The page is leaving or its tab is closing: every open question gets a no.
pub fn drop_asks(app: &AppHandle, tab: &str) {
    let ids: Vec<u64> = ASKS.with_borrow(|l| l.values().filter(|(a, _)| a.tab == tab).map(|(a, _)| a.id).collect());
    for id in ids { answer(app, id, &Answer::default()); }
}

pub fn forget(app: &AppHandle, tab: &str) {
    drop_asks(app, tab);
    downloads::drop_waiting(app, tab);
    DIALOGS.with_borrow_mut(|d| d.remove(tab));
}

/// scheme://host:port, which is what an answer is remembered for.
pub fn origin(url: &str) -> String { Url::parse(url).map(|u| u.origin().ascii_serialization()).unwrap_or_default() }

fn read(s: &IStream, max: usize) -> Vec<u8> {
    let (mut out, mut buf) = (vec![], [0u8; 8192]);
    loop {
        let mut n = 0u32;
        // SAFETY: reads into a buffer of the length given.
        let r = unsafe { s.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut n)) };
        if r.is_err() || n == 0 { return out; }
        out.extend_from_slice(&buf[..n as usize]);
        if out.len() > max { return vec![]; }
    }
}

fn kind_name(k: COREWEBVIEW2_PERMISSION_KIND) -> Option<&'static str> {
    Some(match k {
        COREWEBVIEW2_PERMISSION_KIND_CAMERA => "camera",
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => "microphone",
        COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION => "location",
        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => "notifications",
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => "clipboard",
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS => "downloads",
        _ => return None,
    })
}

/// Browser shortcuts that must work while the page has the keyboard. Everything else stays with the page.
pub fn shortcut(vk: u32, ctrl: bool, shift: bool, alt: bool) -> Option<&'static str> {
    Some(match (vk, ctrl, shift, alt) {
        (0x54, true, false, false) => "newTab",
        (0x54, true, true, false) => "reopen",
        (0x4E, true, true, false) => "newPrivate",
        (0x42, true, true, false) => "panel", // Eye beside the conversation
        (0x57, true, false, false) => "closeTab",
        (0x41, true, true, false) => "searchTabs",
        (0x4C, true, false, false) => "address",
        (0x52, true, false, false) | (0x74, false, false, false) => "reload",
        (0x52, true, true, false) | (0x74, true, false, false) => "hardReload",
        (0x46, true, false, false) => "find",
        (0x44, true, false, false) => "bookmark",
        (0x48, true, false, false) => "history",
        (0x4A, true, false, false) => "downloads",
        (0x50, true, false, false) => "print",
        (0xBB | 0x6B, true, _, false) => "zoomIn",
        (0xBD | 0x6D, true, _, false) => "zoomOut",
        (0x30 | 0x60, true, false, false) => "zoomReset",
        (0x09, true, false, false) => "nextTab",
        (0x09, true, true, false) => "prevTab",
        (0x25, false, false, true) => "back",
        (0x27, false, false, true) => "forward",
        (0x7A, false, false, false) => "fullscreen",
        (0x7B, false, false, false) => "devtools",
        (0x1B, false, false, false) => "escape",
        _ => return None,
    })
}

fn down(k: VIRTUAL_KEY) -> bool { (unsafe { GetKeyState(k.0 as i32) }) < 0 } // SAFETY: no pointers involved

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecurityEvent { visible_security_state: SecurityState }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecurityState { security_state: String, certificate_security_state: Option<CertState> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CertState { #[serde(default)] protocol: String, #[serde(default)] subject_name: String, #[serde(default)] issuer: String, #[serde(default)] valid_to: f64, certificate_network_error: Option<String> }

fn security(json: &str, url: &str) -> Option<(Security, Option<super::Cert>)> {
    let e: SecurityEvent = serde_json::from_str(json).ok()?;
    let s = e.visible_security_state;
    let https = url.starts_with("https:");
    let c = s.certificate_security_state;
    let broken = c.as_ref().is_some_and(|c| c.certificate_network_error.as_deref().is_some_and(|e| !e.is_empty())) || s.security_state == "insecure-broken";
    let level = if super::local_page(url) && !broken { Security::Local } else if broken && https { Security::Broken } else if https && s.security_state == "secure" { Security::Secure } else { Security::Insecure };
    Some((level, c.filter(|_| https).map(|c| super::Cert { subject: c.subject_name, issuer: c.issuer, protocol: c.protocol, valid_to: (c.valid_to * 1000.0) as i64 })))
}

/// Connects a new view. Called before it loads anything, so nothing is missed.
/// Tauri, its plugins and wry add their bridge to every view (`__TAURI_INTERNALS__`, `isTauri`, `ipc`, replaced alert and
/// confirm). Pages were refused when they used it, but a site made with Tauri would believe it runs in its own app.
/// So all of it is taken out before the first page loads: the scripts, the message channel and the app's own addresses.
/// The scripts can't be undone by a later script (they define fixed properties), and wry doesn't hand out their ids. The
/// ids count up, though: whatever came before our own empty script is theirs. If that ever changes, calls are still refused.
pub fn strip(core: &ICoreWebView2, then: impl FnOnce(&ICoreWebView2) -> WinResult<()> + 'static, failed: impl Fn(windows::core::Error) + 'static) -> WinResult<()> {
    // SAFETY: calls on a live view, on the thread that owns it.
    unsafe {
        core.Settings()?.SetIsWebMessageEnabled(false)?;
        for name in ["tauri", "ipc", "asset", "vcpreview"] {
            let filter = HSTRING::from(format!("http://{name}.*"));
            // One that was never added is an error, and fine.
            let _ = match core.cast::<ICoreWebView2_22>() {
                Ok(c) => c.RemoveWebResourceRequestedFilterWithRequestSourceKinds(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL),
                Err(_) => core.RemoveWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),
            };
        }
        let c = core.clone();
        core.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(";"), &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, id| {
            for n in 1..=id.parse::<u32>().unwrap_or(0).min(200) { let _ = c.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(n.to_string())); }
            if let Err(e) = then(&c) { failed(e); }
            Ok(())
        })))
    }
}

pub fn attach(app: &AppHandle, id: &str, controller: &ICoreWebView2Controller, core: &ICoreWebView2) -> WinResult<()> {
    // Handlers live as long as the view, so their tokens aren't kept.
    let mut t = 0i64;
    // Each handler gets its own copies.
    macro_rules! on { (|$a:ident, $i:ident| $f:expr) => {{ let ($a, $i) = (app.clone(), id.to_string()); Box::new($f) }} }
    // SAFETY: registering handlers on a live view, on the thread that owns it.
    unsafe {
        let settings = core.Settings()?;
        settings.SetIsStatusBarEnabled(true)?;              // shows where a link goes
        settings.SetAreDefaultScriptDialogsEnabled(false)?; // Eye asks in its own words, and only for the tab in front
        settings.SetIsZoomControlEnabled(true)?;
        if let Ok(s) = settings.cast::<ICoreWebView2Settings8>() { s.SetIsReputationCheckingRequired(true)?; } // SmartScreen
        if let Ok(s) = settings.cast::<ICoreWebView2Settings4>() { s.SetIsPasswordAutosaveEnabled(false)?; s.SetIsGeneralAutofillEnabled(false)?; }

        core.add_NavigationStarting(&NavigationStartingEventHandler::create(on!(|a, i| move |_, args| {
            let Some(args) = args else { return Ok(()) };
            if flag(|p| args.Cancel(p)) { return Ok(()); } // refused by `in_page`
            let url = text(|p| args.Uri(p));
            if !url.starts_with("http") { return Ok(()); }
            drop_asks(&a, &i);
            DIALOGS.with_borrow_mut(|d| d.remove(&i));
            change(&a, &i, |s| { s.loading = true; s.crashed = None; });
            Ok(())
        })), &mut t)?;

        // The app's own pages must not be framed by a site either.
        core.add_FrameNavigationStarting(&NavigationStartingEventHandler::create(on!(|a, _i| move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let dev = super::dev_url(&a);
            if Url::parse(&text(|p| args.Uri(p))).is_ok_and(|u| super::own_page(&u, dev.as_ref())) { args.SetCancel(true)?; }
            Ok(())
        })), &mut t)?;

        let seen = std::rc::Rc::new(std::cell::RefCell::new(String::new())); // the engine's last word on the connection
        let (c2, mut started, seen2) = (controller.clone(), false, seen.clone());
        core.add_ContentLoading(&ContentLoadingEventHandler::create(on!(|a, i| move |core, _| {
            let Some(core) = core else { return Ok(()) };
            let url = text(|p| core.Source(p));
            let z = data::zoom(&data::host_of(&url));
            c2.SetZoomFactor(z)?;
            // Going back from a tab's first page must not lead to the empty one it was made with.
            let first = !started && url != "about:blank";
            started |= first;
            if first && flag(|p| core.CanGoBack(p)) {
                let _ = core.CallDevToolsProtocolMethod(&HSTRING::from("Page.resetNavigationHistory"), &HSTRING::from("{}"), &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))));
            }
            // That word can come while the address is still the previous one, and is not repeated.
            let level = security(&seen2.borrow(), &url).map(|x| x.0);
            change(&a, &i, |s| { s.loading = true; s.zoom = z; s.url = url; s.icon = None; if let Some(l) = level { s.security = l; } });
            Ok(())
        })), &mut t)?;

        let c3 = controller.clone();
        controller.add_ZoomFactorChanged(&ZoomFactorChangedEventHandler::create(on!(|a, i| move |_, _| {
            let mut z = 1.0;
            c3.ZoomFactor(&mut z)?;
            let Some(s) = tab(&i) else { return Ok(()) };
            if (s.zoom - z).abs() > 0.001 && !s.loading {
                if !s.private { data::set_zoom(&data::host_of(&s.url), z); }
                change(&a, &i, |s| s.zoom = z);
            }
            Ok(())
        })), &mut t)?;

        core.add_SourceChanged(&SourceChangedEventHandler::create(on!(|a, i| move |core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            let url = text(|p| core.Source(p));
            let before = tab(&i).map(|s| (s.url, s.private));
            change(&a, &i, |s| s.url = url.clone());
            // Web apps move between pages without loading; a jump inside one page is not a new visit.
            if !flag(|p| args.IsNewDocument(p)) {
                if let Some((old, false)) = before {
                    let bare = |u: &str| u.split('#').next().unwrap_or("").to_string();
                    if url.starts_with("http") && bare(&old) != bare(&url) { data::visit(&url, &text(|p| core.DocumentTitle(p)).chars().take(300).collect::<String>()); }
                }
            }
            Ok(())
        })), &mut t)?;

        core.add_HistoryChanged(&HistoryChangedEventHandler::create(on!(|a, i| move |core, _| {
            let Some(core) = core else { return Ok(()) };
            let (b, f) = (flag(|p| core.CanGoBack(p)), flag(|p| core.CanGoForward(p)));
            change(&a, &i, |s| (s.can_back, s.can_forward) = (b, f));
            Ok(())
        })), &mut t)?;

        core.add_NavigationCompleted(&NavigationCompletedEventHandler::create(on!(|a, i| move |core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            let mut why = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
            let _ = args.WebErrorStatus(&mut why);
            let (ok, url, title) = (flag(|p| args.IsSuccess(p)), text(|p| core.Source(p)), text(|p| core.DocumentTitle(p)).chars().take(300).collect::<String>());
            change(&a, &i, |s| { s.loading = false; s.title = title.clone(); if url.starts_with("http") { s.url = url.clone(); } });
            if ok && url.starts_with("http") && tab(&i).is_some_and(|s| !s.private) { data::visit(&url, &title); }
            Ok(())
        })), &mut t)?;

        core.add_DocumentTitleChanged(&DocumentTitleChangedEventHandler::create(on!(|a, i| move |core, _| {
            let Some(core) = core else { return Ok(()) };
            let (title, url) = (text(|p| core.DocumentTitle(p)).chars().take(300).collect::<String>(), text(|p| core.Source(p)));
            change(&a, &i, |s| s.title = title.clone());
            if tab(&i).is_some_and(|s| !s.private && !s.loading) { data::retitle(&url, &title); }
            Ok(())
        })), &mut t)?;

        core.add_ProcessFailed(&ProcessFailedEventHandler::create(on!(|a, i| move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            args.ProcessFailedKind(&mut k)?;
            let what = match k {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser",
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "page",
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => "stuck",
                _ => return Ok(()), // the browser restarts its helpers by itself
            };
            if what != "stuck" { forget(&a, &i); }
            change(&a, &i, |s| { s.crashed = Some(what.into()); s.loading = false; s.audio = false; });
            Ok(())
        })), &mut t)?;

        core.add_WindowCloseRequested(&WindowCloseRequestedEventHandler::create(on!(|a, i| move |_, _| {
            let (a, i) = (a.clone(), i.clone());
            tauri::async_runtime::spawn(async move { let _ = super::close(&a, &i).await; });
            Ok(())
        })), &mut t)?;

        core.add_ContainsFullScreenElementChanged(&ContainsFullScreenElementChangedEventHandler::create(on!(|a, i| move |core, _| {
            let Some(core) = core else { return Ok(()) };
            let on = flag(|p| core.ContainsFullScreenElement(p));
            change(&a, &i, |s| s.fullscreen = on);
            Ok(())
        })), &mut t)?;

        core.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(on!(|a, i| move |core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            args.SetHandled(true)?; // never a window of its own
            let (url, from) = (text(|p| args.Uri(p)), text(|p| core.Source(p)));
            let Some(me) = tab(&i) else { return Ok(()) };
            let dev = super::dev_url(&a);
            if !url.is_empty() && !Url::parse(&url).is_ok_and(|u| in_page(&u, dev.as_ref())) { return Ok(()); }
            let site = origin(&from);
            if !flag(|p| args.IsUserInitiated(p)) && !data::site_answer(&site, "popups").unwrap_or(false) {
                emit(&a, Event::Popup { id: i.clone(), url, origin: site });
                return Ok(());
            }
            // The new tab keeps its link to this page (sign-in windows need it), so it is built around this request.
            let env = core.cast::<ICoreWebView2_2>()?.Environment()?;
            open_popup(&a, me, url, env, args.clone(), args.GetDeferral()?, down(VK_CONTROL));
            Ok(())
        })), &mut t)?;

        core.add_PermissionRequested(&PermissionRequestedEventHandler::create(on!(|a, i| move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut k = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
            args.PermissionKind(&mut k)?;
            if k == COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY { return Ok(()); } // the browser's own rule: sound after a click
            // Answers are kept by Eye, where they can be seen and changed, not inside the browser engine.
            if let Ok(a3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() { let _ = a3.SetSavesInProfile(false); }
            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            let (Some(what), Some(me)) = (kind_name(k), tab(&i)) else { return Ok(()) };
            let site = origin(&text(|p| args.Uri(p)));
            if what == "downloads" && me.no_downloads { return Ok(()); }
            match data::site_answer(&site, what) {
                Some(true) => return args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW),
                Some(false) => return Ok(()),
                None => {}
            }
            let wait = args.GetDeferral()?;
            let private = me.private;
            ask(&a, Ask { tab: i.clone(), kind: AskKind::Permission, origin: site.clone(), what: what.into(), ..Default::default() }, Box::new(move |r| {
                if r.allow { let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW); }
                if r.remember && !private { let _ = data::site_set(&site, what, Some(r.allow)); }
                let _ = wait.Complete();
            }));
            Ok(())
        })), &mut t)?;

        core.add_ScriptDialogOpening(&ScriptDialogOpeningEventHandler::create(on!(|a, i| move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut k = COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT;
            args.Kind(&mut k)?;
            let (n, muted) = DIALOGS.with_borrow_mut(|d| { let e = d.entry(i.clone()).or_default(); e.0 += 1; *e });
            let kind = match k {
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM => AskKind::Confirm,
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => AskKind::Prompt,
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD => AskKind::Leave,
                _ => AskKind::Alert,
            };
            if muted && kind != AskKind::Leave { return Ok(()); }
            let wait = args.GetDeferral()?;
            let q = Ask { tab: i.clone(), kind, origin: origin(&text(|p| args.Uri(p))), message: text(|p| args.Message(p)).chars().take(4000).collect(), text: text(|p| args.DefaultText(p)).chars().take(2000).collect(), repeated: n > 2, ..Default::default() };
            ask(&a, q, Box::new(move |r| {
                if r.allow {
                    if let Some(t) = &r.text { let _ = args.SetResultText(&HSTRING::from(t.as_str())); }
                    let _ = args.Accept();
                }
                let _ = wait.Complete();
            }));
            Ok(())
        })), &mut t)?;

        controller.add_AcceleratorKeyPressed(&AcceleratorKeyPressedEventHandler::create(on!(|a, i| move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut k, mut vk, mut p) = (COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP, 0, COREWEBVIEW2_PHYSICAL_KEY_STATUS::default());
            args.KeyEventKind(&mut k)?;
            args.VirtualKey(&mut vk)?;
            args.PhysicalKeyStatus(&mut p)?;
            if k != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && k != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN { return Ok(()); }
            let Some(key) = shortcut(vk, down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU)) else { return Ok(()) };
            if key != "escape" { args.SetHandled(true)?; } // pages close their own menus with Esc
            if p.WasKeyDown.as_bool() && !matches!(key, "zoomIn" | "zoomOut" | "nextTab" | "prevTab") { return Ok(()); }
            emit(&a, Event::Key { id: i.clone(), key: key.into() });
            Ok(())
        })), &mut t)?;

        if let Ok(c) = core.cast::<ICoreWebView2_4>() {
            c.add_DownloadStarting(&DownloadStartingEventHandler::create(on!(|a, i| move |_, args| match args { Some(args) => downloads::starting(&a, &i, &args), None => Ok(()) })), &mut t)?;
        }
        if let Ok(c) = core.cast::<ICoreWebView2_8>() {
            let read = |a: &AppHandle, i: &str, c: Option<ICoreWebView2>| {
                let Some(c) = c.and_then(|c| c.cast::<ICoreWebView2_8>().ok()) else { return Ok(()) };
                let (audio, muted) = (flag(|p| c.IsDocumentPlayingAudio(p)), flag(|p| c.IsMuted(p)));
                change(a, i, |s| (s.audio, s.muted) = (audio, muted));
                Ok(())
            };
            c.add_IsDocumentPlayingAudioChanged(&IsDocumentPlayingAudioChangedEventHandler::create(on!(|a, i| move |c, _| read(&a, &i, c))), &mut t)?;
            c.add_IsMutedChanged(&IsMutedChangedEventHandler::create(on!(|a, i| move |c, _| read(&a, &i, c))), &mut t)?;
        }
        if let Ok(c) = core.cast::<ICoreWebView2_15>() {
            c.add_FaviconChanged(&FaviconChangedEventHandler::create(on!(|a, i| move |c, _| {
                let Some(c) = c else { return Ok(()) };
                let (url, a, i) = (text(|p| c.Source(p)), a.clone(), i.clone());
                c.cast::<ICoreWebView2_15>()?.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &GetFaviconCompletedHandler::create(Box::new(move |r, s| {
                    let bytes = match (r, s) { (Ok(()), Some(s)) => read(&s, 60_000), _ => vec![] };
                    let icon = bytes.starts_with(b"\x89PNG").then(|| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)));
                    let Some(me) = tab(&i).filter(|s| data::host_of(&s.url) == data::host_of(&url)) else { return Ok(()) };
                    if let (Some(d), false) = (&icon, me.private) { data::set_icon(&data::host_of(&url), d); }
                    change(&a, &i, |s| s.icon = icon);
                    Ok(())
                })))
            })), &mut t)?;
        }
        if let Ok(c) = core.cast::<ICoreWebView2_11>() {
            c.add_ContextMenuRequested(&ContextMenuRequestedEventHandler::create(on!(|a, i| move |core, args| {
                let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
                menu(&a, &i, &core, &args)
            })), &mut t)?;
        }
        // The browser's own verdict on the connection: https alone does not mean the page is safe.
        core.GetDevToolsProtocolEventReceiver(&HSTRING::from("Security.visibleSecurityStateChanged"))?.add_DevToolsProtocolEventReceived(&DevToolsProtocolEventReceivedEventHandler::create(on!(|a, i| move |core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            let json = text(|p| args.ParameterObjectAsJson(p));
            seen.replace(json.clone());
            if let Some((level, cert)) = security(&json, &text(|p| core.Source(p))) {
                match cert { Some(c) => workspace::lock(&super::CERTS).insert(i.clone(), c), None => workspace::lock(&super::CERTS).remove(&i) };
                change(&a, &i, |s| s.security = level);
            }
            Ok(())
        })), &mut t)?;
        core.CallDevToolsProtocolMethod(&HSTRING::from("Security.enable"), &HSTRING::from("{}"), &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))))?;
    }
    Ok(())
}

/// The page's right-click menu, with links opening in tabs and text going to the AI.
unsafe fn menu(app: &AppHandle, id: &str, core: &ICoreWebView2, args: &ICoreWebView2ContextMenuRequestedEventArgs) -> WinResult<()> {
    unsafe {
        let (items, target) = (args.MenuItems()?, args.ContextMenuTarget()?);
        let env = core.cast::<ICoreWebView2_2>()?.Environment()?.cast::<ICoreWebView2Environment9>()?;
        let mut n = 0;
        items.Count(&mut n)?;
        for i in (0..n).rev() {
            let name = items.GetValueAtIndex(i).map(|m| text(|p| m.Name(p))).unwrap_or_default();
            if matches!(name.as_str(), "openLinkInNewWindow" | "webCapture" | "share" | "createQrCode") { items.RemoveValueAtIndex(i)?; }
        }
        let mut at = 0;
        let mut add = |label: &str, e: Event| -> WinResult<()> {
            let item = env.CreateContextMenuItem(&HSTRING::from(label), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
            let a = app.clone();
            item.add_CustomItemSelected(&CustomItemSelectedEventHandler::create(Box::new(move |_, _| { emit(&a, e.clone()); Ok(()) })), &mut 0)?;
            items.InsertValueAtIndex(at, &item)?;
            at += 1;
            Ok(())
        };
        if flag(|p| target.HasLinkUri(p)) {
            let url = text(|p| target.LinkUri(p));
            let dev = super::dev_url(app);
            if Url::parse(&url).is_ok_and(|u| allowed(&u, dev.as_ref())) {
                let private = tab(id).is_some_and(|t| t.private);
                add("Open link in new tab", Event::Want { url: url.clone(), private, background: true, opener: Some(id.into()) })?;
                if !private { add("Open link in private tab", Event::Want { url, private: true, background: false, opener: Some(id.into()) })?; }
            }
        }
        if flag(|p| target.HasSelection(p)) { add("Ask AI about this text", Event::Selection { id: id.into() })?; }
        if at > 0 {
            let line = env.CreateContextMenuItem(&HSTRING::new(), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)?;
            items.InsertValueAtIndex(at, &line)?;
        }
    }
    Ok(())
}

pub fn blocked_note(app: &AppHandle, id: &str, scheme: &str) { note(app, id, &format!("A link that starts with {scheme}: was blocked. Eye opens web pages only.")); }


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_the_page_never_gets() {
        for (k, c, s, a, o) in [(0x54, true, false, false, "newTab"), (0x54, true, true, false, "reopen"), (0x41, true, true, false, "searchTabs"), (0x25, false, false, true, "back"), (0xBB, true, true, false, "zoomIn"), (0x74, false, false, false, "reload"), (0x09, true, true, false, "prevTab")] {
            assert_eq!(shortcut(k, c, s, a), Some(o));
        }
        // Copy, paste, select all, plain letters, AltGr letters and Alt+F4 belong to the page or to Windows.
        for (k, c, s, a) in [(0x43, true, false, false), (0x56, true, false, false), (0x41, true, false, false), (0x54, false, false, false), (0x4C, true, false, true), (0x73, false, false, true)] {
            assert_eq!(shortcut(k, c, s, a), None);
        }
    }

    #[test]
    fn connection_state_comes_from_the_browser() {
        let e = |state: &str, err: &str| format!(r#"{{"visibleSecurityState":{{"securityState":"{state}","certificateSecurityState":{{"protocol":"TLS 1.3","subjectName":"a.test","issuer":"CA","validTo":1.5{err}}}}}}}"#);
        let of = |j: &str, u: &str| security(j, u).map(|s| s.0);
        assert_eq!(of(&e("secure", ""), "https://a.test/"), Some(Security::Secure));
        assert_eq!(of(&e("neutral", ""), "https://a.test/"), Some(Security::Insecure), "mixed content");
        assert_eq!(of(&e("insecure", r#","certificateNetworkError":"net::ERR_CERT_AUTHORITY_INVALID""#), "https://localhost:9/"), Some(Security::Broken));
        assert_eq!(of(r#"{"visibleSecurityState":{"securityState":"neutral"}}"#, "http://localhost:3000/"), Some(Security::Local));
        assert_eq!(of(r#"{"visibleSecurityState":{"securityState":"insecure"}}"#, "http://a.test/"), Some(Security::Insecure));
        assert_eq!(security(&e("secure", ""), "https://a.test/").unwrap().1.unwrap().valid_to, 1500);
        assert!(security("nope", "https://a.test/").is_none());
    }

    #[test]
    fn answers_belong_to_an_origin() {
        assert_eq!(origin("https://a.test:8443/x?y#z"), "https://a.test:8443");
        assert_eq!(origin("https://a.test:443/"), "https://a.test");
    }
}
