#![windows_subsystem = "windows"]
//! The setup window. It carries the normal NSIS setup and runs it silently, so uninstalling,
//! shortcuts and updates keep working the standard way.
use serde::Serialize;
use std::{fs, os::windows::process::CommandExt, path::{Path, PathBuf}, process::Command, sync::atomic::{AtomicBool, Ordering}, thread, time::{Duration, Instant, SystemTime}};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.bin"));
const EXE: &str = "conjunct.exe";
/// The app's name before 1.3.0. Both versions use the same data, so neither may be open during setup.
const OLD_EXE: &str = "visioncode.exe";
const NO_WINDOW: u32 = 0x0800_0000;
static BUSY: AtomicBool = AtomicBool::new(false);

fn app_size() -> u64 { env!("VISION_APP_SIZE").parse().unwrap_or(0) }

fn installed(value: &str) -> Option<String> {
    let out = Command::new("reg").args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Conjunct", "/v", value]).creation_flags(NO_WINDOW).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let v = text.lines().find_map(|l| l.split_once("REG_SZ"))?.1.trim().trim_matches('"').to_string();
    (!v.is_empty()).then_some(v)
}

fn app_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(d) = installed("InstallLocation").map(PathBuf::from).filter(|d| d.is_absolute()) { return Ok(d); }
    Ok(app.path().local_data_dir().map_err(|e| e.to_string())?.join("Conjunct"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info { version: String, installed: Option<String>, dir: String, ready: bool, running: bool, renamed: bool }

fn is_running() -> bool {
    Command::new("tasklist").args(["/NH", "/FO", "CSV"]).creation_flags(NO_WINDOW).output()
        .is_ok_and(|o| { let list = String::from_utf8_lossy(&o.stdout).to_lowercase(); [EXE, OLD_EXE].iter().any(|n| list.contains(&format!("\"{n}\""))) })
}

#[tauri::command(async)]
fn info(app: AppHandle) -> Result<Info, String> {
    let dir = app_dir(&app)?;
    Ok(Info {
        version: env!("CARGO_PKG_VERSION").into(),
        installed: installed("DisplayVersion").filter(|_| dir.join(EXE).is_file()),
        dir: dir.display().to_string(), ready: !PAYLOAD.is_empty(), running: is_running(),
        renamed: app.path().local_data_dir().is_ok_and(|d| d.join("VisionCode").join("data").is_dir()),
    })
}

#[tauri::command(async)]
fn install(app: AppHandle, desktop: bool) -> Result<(), String> {
    if PAYLOAD.is_empty() { return Err("This setup file does not contain the app. Build it again with make-setup.ps1.".into()); }
    if is_running() { return Err("Conjunct is open. Close it, then try again.".into()); }
    if BUSY.swap(true, Ordering::SeqCst) { return Err("Setup is already running.".into()); }
    let r = run(&app, desktop);
    BUSY.store(false, Ordering::SeqCst);
    r
}

fn run(app: &AppHandle, desktop: bool) -> Result<(), String> {
    let shortcut = app.path().desktop_dir().ok().map(|d| d.join("Conjunct.lnk"));
    let had_shortcut = shortcut.as_deref().is_some_and(Path::exists);
    let started = SystemTime::now();
    let tmp = std::env::temp_dir().join(format!("conjunct-setup-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| format!("Setup could not use the temporary folder: {e}"))?;
    let result = (|| {
        let setup = tmp.join("setup.exe");
        fs::write(&setup, PAYLOAD).map_err(|e| format!("There may not be enough free space on this drive: {e}"))?;
        let mut child = Command::new(&setup).arg("/S").spawn().map_err(|e| format!("Windows did not let the setup start: {e}"))?;
        let (begin, exe) = (Instant::now(), app_dir(app)?.join(EXE));
        // Real progress: how much of the new app file is on disk.
        let code = loop {
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break s.code().unwrap_or(-1); }
            let done = fs::metadata(&exe).ok().filter(|m| m.modified().is_ok_and(|t| t >= started) || m.created().is_ok_and(|t| t >= started)).map_or(0, |m| m.len());
            let _ = app.emit("progress", (done as f64 / app_size().max(1) as f64).min(0.98));
            if begin.elapsed() > Duration::from_secs(300) { let _ = child.kill(); return Err("Installing took too long and was stopped.".into()); }
            thread::sleep(Duration::from_millis(60));
        };
        if code != 0 { return Err(format!("The installation did not finish (code {code}).")); }
        // Never report success on the exit code alone.
        let exe = app_dir(app)?.join(EXE);
        match fs::metadata(&exe) {
            Ok(m) if m.len() == app_size() => {}
            _ => return Err("The app file is missing or incomplete. Security software may have blocked it.".into()),
        }
        if let Some(s) = shortcut.filter(|s| !desktop && !had_shortcut && s.exists()) { let _ = fs::remove_file(s); }
        // Windows keeps old icons; this makes the taskbar and desktop show the new one.
        let _ = Command::new("ie4uinit.exe").arg("-show").creation_flags(NO_WINDOW).spawn();
        let _ = app.emit("progress", 1.0);
        Ok(())
    })();
    let _ = fs::remove_dir_all(&tmp);
    result
}

#[tauri::command(async)]
fn launch(app: AppHandle) -> Result<(), String> {
    let dir = app_dir(&app)?;
    Command::new(dir.join(EXE)).current_dir(&dir).spawn().map_err(|e| format!("Conjunct did not open: {e}"))?;
    app.exit(0);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![info, install, launch])
        .setup(|app| {
            WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                .title("Conjunct Setup").inner_size(460.0, 560.0).resizable(false).maximizable(false).decorations(false).center()
                .background_color(tauri::window::Color(11, 11, 12, 255))
                .data_directory(std::env::temp_dir().join("conjunct-setup-window")).build()?;
            Ok(())
        })
        // Closing halfway would leave a broken install behind.
        .on_window_event(|_, e| if let tauri::WindowEvent::CloseRequested { api, .. } = e { if BUSY.load(Ordering::SeqCst) { api.prevent_close(); } })
        .run(tauri::generate_context!())
        .expect("the setup window could not start");
}
