//! Projects, files and attachments. Every path from the UI goes through `check_in_project`.
use crate::{git, paths};
use base64::Engine as _;
use ignore::{gitignore::Gitignore, overrides::OverrideBuilder, Match, WalkBuilder};
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const MAX_TEXT: u64 = 2 * 1024 * 1024;
const MAX_ATTACHMENT: usize = 20 * 1024 * 1024;
const MAX_FILES: usize = 20_000;
const MAX_HITS: usize = 500;
const HEAVY: [&str; 4] = [".git", "node_modules", "target", "dist"];
const IMAGES: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

// ---------- shared helpers ----------

use vision_core::files::TMP_PREFIX;
pub use vision_core::files::{io_reason, lock, mtime_ms, now_ms, plain, write_atomic};

/// Use for EVERY child process: no console window flashes up.
pub fn no_window(cmd: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000);
}

/// Run blocking work off the async runtime so the window never freezes.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "Something went wrong while doing that. Try again.".to_string())?
}

pub fn show(p: &Path) -> String {
    plain(p).to_string_lossy().into_owned()
}

/// A file or folder name Windows can hold and that means exactly what it says.
pub fn check_name(name: &str) -> Result<(), String> {
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit());
    if name.is_empty() || name.ends_with(['.', ' ']) || device || name.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c)) {
        return Err(format!("\"{name}\" can't be used as a name on Windows."));
    }
    Ok(())
}

/// Turn any text into a safe file stem ("" when nothing is left).
pub fn safe_stem(s: &str, max: usize) -> String {
    let mapped: String = s.chars().map(|c| if c.is_control() || r#"<>:"/\|?*#^[]"#.contains(c) { '-' } else { c }).collect();
    let cut: String = mapped.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect();
    let out = cut.trim_matches(|c| matches!(c, '.' | ' ' | '-')).to_string();
    if !out.is_empty() && check_name(&out).is_err() { format!("{out}_") } else { out }
}

/// Recycle Bin only. When it can't be used the item stays where it is.
pub fn trash(path: &Path) -> Result<(), String> {
    trash::delete(path).map_err(|e| {
        let why = match e {
            trash::Error::Os { description, .. } | trash::Error::Unknown { description } => description,
            other => other.to_string(),
        };
        format!("Couldn't move {} to the Recycle Bin, so nothing was deleted: {why}", show(path))
    })
}

pub fn is_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|b| *b == 0)
}

/// Collect changed paths until 200 ms of quiet (1 s at most), then hand them over. Ends when the watcher is dropped.
pub fn debounced(on: impl Fn(BTreeSet<PathBuf>) + Send + 'static) -> Result<notify::RecommendedWatcher, String> {
    let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
    let watcher = notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
        if let Ok(ev) = ev {
            if !matches!(ev.kind, notify::EventKind::Access(_)) {
                let _ = tx.send(ev.paths);
            }
        }
    })
    .map_err(|e| format!("Couldn't watch for file changes: {e}"))?;
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut set: BTreeSet<PathBuf> = first.into_iter().collect();
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(1) {
                match rx.recv_timeout(Duration::from_millis(200)) {
                    Ok(p) => set.extend(p),
                    Err(_) => break,
                }
            }
            set.retain(|p| !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(TMP_PREFIX)));
            if !set.is_empty() {
                on(set);
            }
        }
    });
    Ok(watcher)
}

// ---------- projects ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub path: String,
    pub name: String,
    pub last_opened: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

struct Watch {
    project: PathBuf,
    watcher: notify::RecommendedWatcher,
}

static PROJECTS: Mutex<Option<Vec<Project>>> = Mutex::new(None);
static WATCH: Mutex<Option<Watch>> = Mutex::new(None);

fn projects_file() -> PathBuf {
    paths::data_dir().join("projects.json")
}

fn with_projects<T>(f: impl FnOnce(&mut Vec<Project>) -> T) -> T {
    let mut g = lock(&PROJECTS);
    let list = g.get_or_insert_with(|| std::fs::read(projects_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    f(list)
}

fn save_projects(list: &[Project]) -> Result<(), String> {
    write_atomic(&projects_file(), &serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?)
}

fn same_path(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Folders the user opened, plus the separate copies (worktrees) made from them.
fn roots() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = with_projects(|l| l.iter().map(|p| PathBuf::from(&p.path)).collect());
    let trees = git::worktree_roots();
    let extra: Vec<PathBuf> = trees.into_iter().filter(|(project, _)| out.iter().any(|r| r == project)).map(|(_, root)| root).collect();
    out.extend(extra);
    out
}

pub fn setup(app: &AppHandle) {
    let dir = attachments_dir();
    let _ = std::fs::create_dir_all(&dir);
    // Lets the window show pasted pictures through the asset protocol.
    let _ = app.asset_protocol_scope().allow_directory(&dir, false);
}

fn outside(path: &Path) -> String {
    format!("{} is outside the folder you opened, so Conjunct won't touch it.", show(path))
}

/// Canonical path when it is inside an opened project or its worktree, else Err.
/// The item itself may not exist yet; its nearest existing parent must be inside.
pub fn check_in_project(path: &Path) -> Result<PathBuf, String> {
    check_in(path, &roots())
}

fn check_in(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("{} is not a full path.", path.display()));
    }
    let mut existing = path.to_path_buf();
    let mut missing: Vec<String> = vec![];
    let base = loop {
        match existing.canonicalize() {
            Ok(p) => break plain(&p),
            Err(_) => {
                // A link that points nowhere would be followed by a later write.
                if existing.symlink_metadata().is_ok() {
                    return Err(format!("{} can't be opened (a broken link, or Windows denied access).", show(&existing)));
                }
                let name = match existing.components().next_back() {
                    Some(Component::Normal(n)) => n.to_string_lossy().into_owned(),
                    _ => return Err(outside(path)),
                };
                check_name(&name)?;
                missing.push(name);
                if !existing.pop() {
                    return Err(outside(path));
                }
            }
        }
    };
    let full = missing.iter().rev().fold(base, |p, n| p.join(n));
    // Names like "a.txt:stream" or "a." mean something else once the \\?\ prefix is gone.
    for c in full.components() {
        if let Component::Normal(n) = c {
            check_name(&n.to_string_lossy())?;
        }
    }
    if roots.iter().any(|r| full.starts_with(r)) { Ok(full) } else { Err(outside(path)) }
}

/// Like `check_in_project` but for acting on the item itself: a link is not followed, and the root is refused.
pub fn check_entry(path: &Path) -> Result<PathBuf, String> {
    let name = match path.components().next_back() {
        Some(Component::Normal(n)) => n.to_string_lossy().into_owned(),
        _ => return Err(outside(path)),
    };
    check_name(&name)?;
    let parent = check_in_project(path.parent().ok_or_else(|| outside(path))?)?;
    Ok(parent.join(name))
}

#[tauri::command]
pub async fn projects_list() -> Result<Vec<Project>, String> {
    blocking(|| {
        let mut list = with_projects(|l| l.clone());
        // Missing folders are hidden, not forgotten: an unplugged drive comes back.
        list.retain(|p| Path::new(&p.path).is_dir());
        list.sort_by_key(|p| std::cmp::Reverse(p.last_opened));
        for p in &mut list {
            p.branch = git::head_branch(Path::new(&p.path));
        }
        Ok(list)
    })
    .await
}

fn register(path: &str) -> Result<Project, String> {
    let given = Path::new(path);
    let dir = given.canonicalize().map(|p| plain(&p)).map_err(|e| format!("Couldn't open {path}: {}", io_reason(&e)))?;
    if !dir.is_dir() {
        return Err(format!("{path} is a file. Choose a folder."));
    }
    let shown = show(&dir);
    let name = dir.file_name().map_or(shown.clone(), |n| n.to_string_lossy().into_owned());
    let project = Project { path: shown.clone(), name, last_opened: now_ms(), branch: git::head_branch(&dir) };
    if git::worktree_roots().iter().any(|(_, r)| *r == dir) {
        return Ok(project); // a separate copy of a project, not a project of its own
    }
    with_projects(|l| {
        l.retain(|p| !same_path(&p.path, &shown));
        l.insert(0, Project { branch: None, ..project.clone() });
        save_projects(l)
    })?;
    Ok(project)
}

fn is_noise(root: &Path, p: &Path) -> bool {
    let Ok(rel) = p.strip_prefix(root) else { return true };
    rel.components().any(|c| HEAVY.iter().any(|h| c.as_os_str().eq_ignore_ascii_case(h)))
}

fn watch(app: &AppHandle, project: &Path) -> Result<(), String> {
    let (app, main, data) = (app.clone(), project.to_path_buf(), paths::data_dir());
    let data = data.canonicalize().map(|p| plain(&p)).unwrap_or(data);
    let mut watcher = debounced(move |set| {
        let trees: Vec<PathBuf> = git::worktree_roots().into_iter().filter(|(p, _)| *p == main).map(|(_, r)| r).collect();
        let mut by_root: BTreeMap<&Path, Vec<String>> = BTreeMap::new();
        for p in &set {
            let root = trees.iter().find(|r| p.starts_with(r)).unwrap_or(&main);
            if is_noise(root, p) || (root == &main && p.starts_with(&data)) {
                continue;
            }
            by_root.entry(root).or_default().push(show(p));
        }
        for (root, paths) in by_root {
            let _ = app.emit("vc:fs", serde_json::json!({ "project": show(root), "paths": paths }));
        }
    })?;
    watcher.watch(project, RecursiveMode::Recursive).map_err(|e| format!("Couldn't watch {} for changes: {e}", show(project)))?;
    for (p, root) in git::worktree_roots() {
        if p == project && root.is_dir() {
            let _ = watcher.watch(&root, RecursiveMode::Recursive);
        }
    }
    *lock(&WATCH) = Some(Watch { project: project.to_path_buf(), watcher });
    Ok(())
}

/// Called by git.rs when a separate copy appears, or just before it is removed.
pub fn worktree_watch(project: &Path, root: &Path, on: bool) {
    if let Some(w) = lock(&WATCH).as_mut().filter(|w| w.project == project) {
        let _ = if on { w.watcher.watch(root, RecursiveMode::Recursive) } else { w.watcher.unwatch(root) };
    }
}

fn path_starts_with(path: &Path, base: &Path) -> bool {
    let norm = |p: &Path| {
        p.components()
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .collect::<Vec<_>>()
    };
    let (a, b) = (norm(path), norm(base));
    !b.is_empty() && a.len() >= b.len() && a[..b.len()] == b[..]
}

fn project_for_path(path: &Path, projects: &[PathBuf], trees: &[(PathBuf, PathBuf)]) -> Option<PathBuf> {
    let canon = path.canonicalize().map(|p| plain(&p)).unwrap_or_else(|_| plain(path));
    if let Some((proj, _)) = trees.iter().find(|(proj, root)| {
        projects.iter().any(|p| same_path(&show(p), &show(proj))) && path_starts_with(&canon, root)
    }) {
        return Some(proj.clone());
    }
    projects
        .iter()
        .filter(|p| path_starts_with(&canon, p))
        .max_by_key(|p| p.components().count())
        .cloned()
}

/// Starts watching the opened project that owns `path` (or its worktree parent) if not already watched.
pub fn ensure_watching(app: &AppHandle, path: &Path) {
    let projects: Vec<PathBuf> = with_projects(|l| l.iter().map(|p| PathBuf::from(&p.path)).collect());
    let trees = git::worktree_roots();
    let Some(project) = project_for_path(path, &projects, &trees) else {
        return;
    };
    let already = lock(&WATCH)
        .as_ref()
        .is_some_and(|w| same_path(&show(&w.project), &show(&project)));
    if !already && project.is_dir() {
        let _ = watch(app, &project);
    }
}

#[tauri::command]
pub async fn project_open(app: AppHandle, path: String) -> Result<Project, String> {
    blocking(move || {
        let project = register(&path)?;
        let dir = PathBuf::from(&project.path);
        // Pictures in the project can be previewed.
        let _ = app.asset_protocol_scope().allow_directory(&dir, true);
        let is_tree = git::worktree_roots().iter().any(|(_, r)| *r == dir);
        if !is_tree {
            watch(&app, &dir)?;
        }
        Ok(project)
    })
    .await
}

#[tauri::command]
pub async fn project_remove(path: String) -> Result<(), String> {
    blocking(move || {
        with_projects(|l| {
            l.retain(|p| !same_path(&p.path, &path));
            save_projects(l)
        })?;
        let mut w = lock(&WATCH);
        if w.as_ref().is_some_and(|w| same_path(&show(&w.project), &path)) {
            *w = None;
        }
        Ok(())
    })
    .await
}

// ---------- files ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    name: String,
    path: String,
    dir: bool,
    size: u64,
    ignored: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    path: String,
    text: String,
    truncated: bool,
    binary: bool,
    mtime: i64,
}

#[derive(Debug, Serialize)]
pub struct Written {
    mtime: i64,
}

/// .gitignore rules from the repository top (or `root`) down to `dir`.
struct Ignores {
    levels: Vec<Gitignore>,
    all: bool,
}

impl Ignores {
    fn new(dir: &Path) -> Self {
        let top = dir.ancestors().find(|a| a.join(".git").exists()).unwrap_or(dir);
        let mut chain: Vec<&Path> = dir.ancestors().take_while(|a| a.starts_with(top)).collect();
        chain.reverse();
        let mut me = Ignores { levels: vec![], all: false };
        let mut exclude = ignore::gitignore::GitignoreBuilder::new(top);
        if exclude.add(top.join(".git").join("info").join("exclude")).is_none() {
            me.levels.extend(exclude.build().ok());
        }
        for d in chain {
            me.all = me.all || (d != top && me.hit(d, true));
            let file = d.join(".gitignore");
            if file.is_file() {
                me.levels.push(Gitignore::new(file).0);
            }
        }
        me
    }
    fn hit(&self, path: &Path, dir: bool) -> bool {
        if self.all || path.file_name().is_some_and(|n| n == ".git") {
            return true;
        }
        for g in self.levels.iter().rev() {
            match g.matched(path, dir) {
                Match::Ignore(_) => return true,
                Match::Whitelist(_) => return false,
                Match::None => {}
            }
        }
        false
    }
}

fn list_dir(path: &Path) -> Result<Vec<FsEntry>, String> {
    let dir = check_in_project(path)?;
    let rules = Ignores::new(&dir);
    let read = std::fs::read_dir(&dir).map_err(|e| format!("Couldn't open {}: {}", show(&dir), io_reason(&e)))?;
    let mut out: Vec<FsEntry> = read
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with(TMP_PREFIX) {
                return None;
            }
            let p = e.path();
            let link = e.metadata().ok()?;
            let meta = if link.is_symlink() { std::fs::metadata(&p).unwrap_or(link) } else { link };
            let dir = meta.is_dir();
            Some(FsEntry { ignored: rules.hit(&p, dir), path: show(&p), name, dir, size: if dir { 0 } else { meta.len() } })
        })
        .collect();
    out.sort_by_cached_key(|e| (!e.dir, e.name.to_lowercase(), e.name.clone()));
    Ok(out)
}

#[tauri::command]
pub async fn fs_list(path: String) -> Result<Vec<FsEntry>, String> {
    blocking(move || list_dir(Path::new(&path))).await
}

fn read_file(path: &Path) -> Result<FileContent, String> {
    let p = check_in_project(path)?;
    let err = |e: std::io::Error| format!("Couldn't open {}: {}", show(&p), io_reason(&e));
    let meta = std::fs::metadata(&p).map_err(err)?;
    if meta.is_dir() {
        return Err(format!("{} is a folder.", show(&p)));
    }
    let mut bytes = vec![];
    std::fs::File::open(&p).map_err(err)?.take(MAX_TEXT + 1).read_to_end(&mut bytes).map_err(err)?;
    let truncated = bytes.len() as u64 > MAX_TEXT;
    if truncated {
        bytes.truncate(MAX_TEXT as usize);
        // Don't cut a character in half (that would look like a broken encoding).
        let tail = bytes.iter().rev().take(4).position(|b| b & 0xC0 != 0x80).unwrap_or(0);
        let start = bytes.len() - 1 - tail;
        if std::str::from_utf8(&bytes[start..]).is_err() {
            bytes.truncate(start);
        }
    }
    let text = if is_binary(&bytes) { None } else { String::from_utf8(bytes).ok() };
    Ok(FileContent {
        path: show(&p),
        binary: text.is_none(),
        text: text.map(|t| t.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(t)).unwrap_or_default(),
        truncated,
        mtime: mtime_ms(&meta),
    })
}

#[tauri::command]
pub async fn fs_read(path: String) -> Result<FileContent, String> {
    blocking(move || read_file(Path::new(&path))).await
}

/// Keeps the file's own line endings and byte order mark, unless `exact`: then the text is written as it is.
fn write_file(path: &Path, text: &str, expected: Option<i64>, exact: bool) -> Result<Written, String> {
    let p = check_in_project(path)?;
    let mut out = text.to_owned();
    match std::fs::metadata(&p) {
        Ok(meta) => {
            if meta.is_dir() {
                return Err(format!("{} is a folder.", show(&p)));
            }
            if expected.is_some_and(|m| m != mtime_ms(&meta)) {
                return Err(format!("{} was changed by something else since you opened it. Reload it to see the new version, then make your change again.", show(&p)));
            }
            if meta.len() > MAX_TEXT {
                return Err(format!("{} is larger than 2 MB, so only part of it was loaded. Saving would lose the rest.", show(&p)));
            }
            let old = std::fs::read(&p).map_err(|e| format!("Couldn't save {}: {}", show(&p), io_reason(&e)))?;
            let old = String::from_utf8(old).ok().filter(|t| !t.contains('\0')).ok_or_else(|| format!("{} is not a UTF-8 text file, so saving it here would damage it.", show(&p)))?;
            let crlf = old.matches("\r\n").count();
            let lf = old.matches('\n').count() - crlf;
            if !exact && crlf + lf > 0 {
                out = out.replace("\r\n", "\n");
                if crlf > lf {
                    out = out.replace('\n', "\r\n");
                }
            }
            if !exact && old.starts_with('\u{feff}') && !out.starts_with('\u{feff}') {
                out.insert(0, '\u{feff}');
            }
        }
        Err(_) if expected.is_some() => return Err(format!("{} was deleted or moved since you opened it.", show(&p))),
        Err(_) => {}
    }
    write_atomic(&p, out.as_bytes())?;
    let meta = std::fs::metadata(&p).map_err(|e| format!("Couldn't check {} after saving: {}", show(&p), io_reason(&e)))?;
    Ok(Written { mtime: mtime_ms(&meta) })
}

#[tauri::command]
pub async fn fs_write(path: String, text: String, expected_mtime: Option<i64>, exact: Option<bool>) -> Result<Written, String> {
    blocking(move || write_file(Path::new(&path), &text, expected_mtime, exact.unwrap_or(false))).await
}

fn create(path: &Path, dir: bool) -> Result<(), String> {
    let p = check_in_project(path)?;
    if p.exists() {
        return Err(format!("{} already exists.", show(&p)));
    }
    let r = if dir {
        std::fs::create_dir_all(&p)
    } else {
        p.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::File::create_new(&p).map(|_| ()))
    };
    r.map_err(|e| format!("Couldn't create {}: {}", show(&p), io_reason(&e)))
}

#[tauri::command]
pub async fn fs_create(path: String, dir: bool) -> Result<(), String> {
    blocking(move || create(Path::new(&path), dir)).await
}

fn refuse_root(p: &Path) -> Result<(), String> {
    if roots().iter().any(|r| r.starts_with(p)) {
        return Err(format!("{} is (or contains) a folder you have open. Do that in File Explorer instead.", show(p)));
    }
    Ok(())
}

fn rename(from: &Path, to: &Path) -> Result<(), String> {
    let (a, b) = (check_entry(from)?, check_entry(to)?);
    refuse_root(&a)?;
    if a.symlink_metadata().is_err() {
        return Err(format!("{} no longer exists.", show(&a)));
    }
    // "readme.md" -> "README.md" is the same item on Windows, so it is allowed.
    if b.symlink_metadata().is_ok() && !same_path(&show(&a), &show(&b)) {
        return Err(format!("{} already exists.", show(&b)));
    }
    std::fs::rename(&a, &b).map_err(|e| format!("Couldn't rename {}: {}", show(&a), io_reason(&e)))
}

#[tauri::command]
pub async fn fs_rename(from: String, to: String) -> Result<(), String> {
    blocking(move || rename(Path::new(&from), Path::new(&to))).await
}

#[tauri::command]
pub async fn fs_trash(path: String) -> Result<(), String> {
    blocking(move || {
        let p = check_entry(Path::new(&path))?;
        refuse_root(&p)?;
        trash(&p)
    })
    .await
}

fn walker(root: &Path) -> WalkBuilder {
    let mut w = WalkBuilder::new(root);
    w.hidden(false).require_git(false).follow_links(false).filter_entry(|e| {
        let n = e.file_name();
        !(n == ".git" || n == "node_modules")
    });
    w.sort_by_file_name(|a, b| a.cmp(b));
    w
}

fn rel(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).unwrap_or(p).to_string_lossy().replace('\\', "/")
}

fn files(project: &Path) -> Result<Vec<String>, String> {
    let root = check_in_project(project)?;
    Ok(walker(&root).build().flatten().filter(|e| e.file_type().is_some_and(|t| t.is_file())).map(|e| rel(&root, e.path())).take(MAX_FILES).collect())
}

#[tauri::command]
pub async fn fs_files(project: String) -> Result<Vec<String>, String> {
    blocking(move || files(Path::new(&project))).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOpts {
    regex: bool,
    match_case: bool,
    include: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    path: String,
    rel: String,
    line: usize,
    text: String,
    start: usize,
    end: usize,
}

static SEARCH: AtomicU64 = AtomicU64::new(0);

fn utf16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The line, shortened around the match when very long, with the match position in UTF-16 units.
fn hit_text(line: &str, start: usize, end: usize) -> (String, usize, usize) {
    const AROUND: usize = 200;
    if line.len() <= 2 * AROUND {
        return (line.to_owned(), utf16(&line[..start]), utf16(&line[..end]));
    }
    let from = line[..start].char_indices().rev().nth(79).map_or(0, |(i, _)| i);
    let to = line[from..].char_indices().nth(2 * AROUND).map_or(line.len(), |(i, _)| from + i);
    let end = end.min(to);
    let lead = if from > 0 { "…" } else { "" };
    let text = format!("{lead}{}{}", &line[from..to], if to < line.len() { "…" } else { "" });
    let shift = utf16(lead);
    (text, shift + utf16(&line[from..start]), shift + utf16(&line[from..end]))
}

/// A newer search makes this one stop early with an empty list.
fn search(project: &Path, query: &str, opts: &SearchOpts, turn: u64) -> Result<Vec<SearchHit>, String> {
    let root = check_in_project(project)?;
    if query.is_empty() {
        return Ok(vec![]);
    }
    let pattern = if opts.regex { query.to_owned() } else { regex::escape(query) };
    let re = regex::RegexBuilder::new(&pattern)
        .case_insensitive(!opts.match_case)
        .size_limit(5_000_000)
        .build()
        .map_err(|e| format!("That search pattern doesn't work: {}", e.to_string().lines().last().unwrap_or("").trim_start_matches("error: ")))?;
    let mut w = walker(&root);
    if let Some(inc) = opts.include.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut b = OverrideBuilder::new(&root);
        for g in inc.split(',').map(str::trim).filter(|g| !g.is_empty()) {
            b.add(&g.replace('\\', "/")).map_err(|_| format!("\"{g}\" is not a valid file filter. Try something like *.ts"))?;
        }
        w.overrides(b.build().map_err(|e| format!("That file filter doesn't work: {e}"))?);
    }
    let mut out = vec![];
    for e in w.build().flatten() {
        if SEARCH.load(Ordering::Relaxed) != turn {
            return Ok(vec![]);
        }
        if !e.file_type().is_some_and(|t| t.is_file()) || e.metadata().map_or(true, |m| m.len() > MAX_TEXT) {
            continue;
        }
        let Ok(bytes) = std::fs::read(e.path()) else { continue };
        if is_binary(&bytes) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (n, line) in text.lines().enumerate() {
            for m in re.find_iter(line).filter(|m| !m.is_empty()) {
                let (text, start, end) = hit_text(line, m.start(), m.end());
                out.push(SearchHit { path: show(e.path()), rel: rel(&root, e.path()), line: n + 1, text, start, end });
                if out.len() >= MAX_HITS {
                    return Ok(out);
                }
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn fs_search(project: String, query: String, opts: SearchOpts) -> Result<Vec<SearchHit>, String> {
    let turn = SEARCH.fetch_add(1, Ordering::Relaxed) + 1;
    blocking(move || search(Path::new(&project), &query, &opts, turn)).await
}

// ---------- attachments ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    path: String,
    name: String,
    kind: String,
    size: u64,
}

fn attachments_dir() -> PathBuf {
    paths::data_dir().join("attachments")
}

fn ext(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn image_magic(b: &[u8]) -> bool {
    b.starts_with(b"\x89PNG") || b.starts_with(b"\xff\xd8\xff") || b.starts_with(b"GIF8") || b.starts_with(b"BM") || (b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP"))
}

fn inspect(path: &Path) -> Result<Attachment, String> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string());
    if !path.is_absolute() {
        return Err(format!("{name} is not a full path."));
    }
    let err = |e: std::io::Error| format!("Couldn't open {name}: {}", io_reason(&e));
    let full = path.canonicalize().map_err(err)?;
    let meta = std::fs::metadata(&full).map_err(err)?;
    if meta.is_dir() {
        return Err(format!("{name} is a folder. Attach files, or open the folder as a project in Code."));
    }
    if meta.len() > MAX_ATTACHMENT as u64 {
        return Err(format!("{name} is larger than 20 MB."));
    }
    let mut head = vec![];
    std::fs::File::open(&full).map_err(err)?.take(8000).read_to_end(&mut head).map_err(err)?;
    let kind = if IMAGES.contains(&ext(&full).as_str()) && image_magic(&head) {
        "image"
    } else if !is_binary(&head) {
        "text"
    } else {
        return Err(format!("{name} is not a picture or a text file."));
    };
    Ok(Attachment { path: show(&full), name, kind: kind.into(), size: meta.len() })
}

/// Files that can't be attached are left out; it only fails when none can.
#[tauri::command]
pub async fn attachments_inspect(app: AppHandle, paths: Vec<String>) -> Result<Vec<Attachment>, String> {
    blocking(move || {
        let (mut out, mut errors) = (vec![], vec![]);
        for p in paths.iter().take(100) {
            match inspect(Path::new(p)) {
                Ok(a) => {
                    if a.kind == "image" {
                        let _ = app.asset_protocol_scope().allow_file(&a.path);
                    }
                    out.push(a)
                }
                Err(e) => errors.push(e),
            }
        }
        if out.is_empty() && !errors.is_empty() { Err(errors.join(" ")) } else { Ok(out) }
    })
    .await
}

fn paste(name: &str, data: &str) -> Result<Attachment, String> {
    let data = if data.starts_with("data:") { data.split_once(',').map_or("", |x| x.1) } else { data };
    if data.len() / 4 * 3 > MAX_ATTACHMENT + 3 {
        return Err("That is larger than 20 MB.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "The pasted file arrived damaged. Try copying it again.")?;
    if bytes.is_empty() || bytes.len() > MAX_ATTACHMENT {
        return Err(if bytes.is_empty() { "The pasted file is empty.".into() } else { "That is larger than 20 MB.".into() });
    }
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let given = Path::new(last);
    let mut extension: String = ext(given).chars().filter(char::is_ascii_alphanumeric).take(10).collect();
    let image = IMAGES.contains(&extension.as_str());
    if image && !image_magic(&bytes) || !image && (is_binary(&bytes) || std::str::from_utf8(&bytes).is_err()) {
        return Err("Only pictures (PNG, JPEG, GIF, WebP, BMP) and text files can be pasted.".into());
    }
    if extension.is_empty() {
        extension = "txt".into();
    }
    let mut stem = safe_stem(&given.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(), 60);
    if stem.is_empty() {
        stem = "pasted".into();
    }
    let dir = attachments_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't save the pasted file: {}", io_reason(&e)))?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let path = dir.join(format!("{stem}-{}.{extension}", &id[..8]));
    write_atomic(&path, &bytes)?;
    Ok(Attachment { path: show(&path), name: format!("{stem}.{extension}"), kind: if image { "image" } else { "text" }.into(), size: bytes.len() as u64 })
}

#[tauri::command]
pub async fn attachment_paste(name: String, base64: String) -> Result<Attachment, String> {
    blocking(move || paste(&name, &base64)).await
}

// ---------- tests ----------

#[cfg(test)]
pub mod testing {
    use super::*;
    /// A throwaway folder on E:, removed when the test ends. Also points the app's data folder at a test folder.
    pub struct Temp(pub PathBuf);
    impl Temp {
        pub fn new() -> Self {
            static ONCE: std::sync::Once = std::sync::Once::new();
            let base = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join(".cache").join("tmp").join("vc-tests");
            ONCE.call_once(|| {
                if std::env::var_os("VISION_DATA_DIR").is_none() {
                    std::env::set_var("VISION_DATA_DIR", base.join(format!("data-{}", std::process::id())));
                }
            });
            let p = base.join(uuid::Uuid::new_v4().simple().to_string());
            std::fs::create_dir_all(&p).unwrap();
            Temp(plain(&p.canonicalize().unwrap()))
        }
        /// Same, registered as an opened project.
        pub fn project() -> Self {
            let t = Self::new();
            register(&show(&t.0)).unwrap();
            t
        }
        pub fn put(&self, rel: &str, text: &str) -> PathBuf {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            p
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{testing::Temp, *};

    fn junction(link: &Path, target: &Path) {
        let mut c = std::process::Command::new("cmd");
        no_window(&mut c);
        assert!(c.args(["/c", "mklink", "/J"]).arg(link).arg(target).output().unwrap().status.success());
    }

    #[test]
    fn paths_cannot_escape() {
        let out = Temp::new();
        out.put("secret.txt", "x");
        let t = Temp::project();
        let f = t.put("src/a.txt", "a");
        let ok = |p: &Path| check_in_project(p);
        assert_eq!(ok(&f).unwrap(), f);
        assert_eq!(ok(&PathBuf::from(show(&f).to_uppercase())).unwrap(), f, "case tricks resolve to the real path");
        assert!(ok(&t.0.join("src/new.txt")).is_ok());
        assert!(ok(&t.0.join("deep/er/new.txt")).is_ok());
        let sibling = PathBuf::from(format!("{}-evil", show(&t.0)));
        std::fs::create_dir_all(&sibling).unwrap();
        assert!(ok(&sibling.join("x.txt")).is_err(), "same prefix, different folder");
        std::fs::remove_dir_all(&sibling).unwrap();
        let name = out.0.file_name().unwrap();
        for bad in [t.0.join("..").join(name).join("secret.txt"), t.0.join("nope/../../").join(name).join("new.txt"), out.0.join("secret.txt"), PathBuf::from("a.txt"), t.0.join("a.txt:stream"), t.0.join("NUL"), t.0.join("x."), t.0.join("..")] {
            assert!(ok(&bad).is_err(), "{}", bad.display());
        }
        let j = t.0.join("link");
        junction(&j, &out.0);
        assert!(ok(&j.join("secret.txt")).is_err() && ok(&j.join("new.txt")).is_err() && ok(&j).is_err());
        assert_eq!(check_entry(&j).unwrap(), j, "the link itself may be removed");
        assert!(check_entry(&t.0).is_err());
        // a junction whose target vanished must not be written through
        let gone = out.0.join("gone");
        std::fs::create_dir(&gone).unwrap();
        junction(&t.0.join("dead"), &gone);
        std::fs::remove_dir(&gone).unwrap();
        assert!(ok(&t.0.join("dead")).is_err() && ok(&t.0.join("dead/x.txt")).is_err());
        std::fs::remove_dir(&j).unwrap();
        std::fs::remove_dir(t.0.join("dead")).unwrap();
        assert!(out.0.join("secret.txt").exists());
    }

    #[test]
    fn write_keeps_line_endings_bom_and_detects_conflicts() {
        let t = Temp::project();
        let f = t.put("a.txt", "\u{feff}one\r\ntwo\r\n");
        let r = read_file(&f).unwrap();
        assert!(r.text.starts_with("one"));
        let w = write_file(&f, "one\nTWO\nthree\n", Some(r.mtime), false).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "\u{feff}one\r\nTWO\r\nthree\r\n");
        assert!(write_file(&f, "x", Some(w.mtime - 5), false).unwrap_err().contains("changed by something else"));
        let lf = t.put("b.txt", "a\nb\n");
        write_file(&lf, "a\r\nb\r\n", None, false).unwrap();
        assert_eq!(std::fs::read_to_string(&lf).unwrap(), "a\nb\n");
        assert!(write_file(&t.0.join("gone.txt"), "x", Some(1), false).is_err());
        write_file(&t.0.join("new.txt"), "x\r\n", None, false).unwrap();
        assert_eq!(std::fs::read(t.0.join("new.txt")).unwrap(), b"x\r\n");
        assert!(list_dir(&t.0).unwrap().iter().all(|e| !e.name.starts_with(TMP_PREFIX)));
    }

    #[test]
    fn exact_writes_keep_every_byte() {
        let t = Temp::project();
        let f = t.put("mixed.txt", "\u{feff}a\r\nb\nc\r\n");
        let w = write_file(&f, "a\r\nX\nc\rd", None, true).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"a\r\nX\nc\rd");
        assert!(write_file(&f, "x", Some(w.mtime - 5), true).unwrap_err().contains("changed by something else"));
    }

    #[test]
    fn read_flags_binary_and_big_files() {
        let t = Temp::project();
        let latin = t.0.join("latin.txt");
        std::fs::write(&latin, b"caf\xe9 long enough").unwrap();
        assert!(read_file(&latin).unwrap().binary);
        assert!(write_file(&latin, "x", None, false).unwrap_err().contains("UTF-8"));
        std::fs::write(t.0.join("b.bin"), [1, 0, 2]).unwrap();
        assert!(read_file(&t.0.join("b.bin")).unwrap().binary);
        let big = t.put("big.txt", &"é".repeat(MAX_TEXT as usize / 2 + 10).replacen('é', "e", 1));
        let r = read_file(&big).unwrap();
        assert!(r.truncated && !r.binary && r.text.len() as u64 <= MAX_TEXT && r.text.ends_with('é'));
        assert!(write_file(&big, "x", None, false).unwrap_err().contains("2 MB"));
    }

    #[test]
    fn list_and_files_respect_gitignore() {
        let t = Temp::project();
        std::fs::create_dir(t.0.join(".git")).unwrap();
        t.put(".gitignore", "out/\n*.log\n!keep.log\n");
        for f in ["out/x/y.txt", "b.log", "keep.log", "Zed.txt", "app/a.rs", "node_modules/m/i.js"] {
            t.put(f, "x");
        }
        let l = list_dir(&t.0).unwrap();
        let names: Vec<_> = l.iter().map(|e| (e.name.as_str(), e.dir, e.ignored)).collect();
        assert_eq!(names, [(".git", true, true), ("app", true, false), ("node_modules", true, false), ("out", true, true), (".gitignore", false, false), ("b.log", false, true), ("keep.log", false, false), ("Zed.txt", false, false)]);
        assert!(list_dir(&t.0.join("out/x")).unwrap()[0].ignored);
        assert_eq!(files(&t.0).unwrap(), [".gitignore", "Zed.txt", "app/a.rs", "keep.log"]);
    }

    #[test]
    fn search_offsets_are_utf16_and_bounded() {
        let _one = lock(&SEARCH_TEST);
        let t = Temp::project();
        t.put("a.txt", "x\n😀é Needle needle\n");
        t.put("b.md", "needle");
        let go = |q: &str, regex, match_case, include: Option<&str>| {
            let turn = SEARCH.fetch_add(1, Ordering::Relaxed) + 1;
            search(&t.0, q, &SearchOpts { regex, match_case, include: include.map(Into::into) }, turn)
        };
        let h = go("needle", false, false, None).unwrap();
        assert_eq!(h.len(), 3);
        assert_eq!((h[0].line, h[0].start, h[0].end, h[0].rel.as_str()), (2, 4, 10, "a.txt"));
        assert_eq!(go("needle", false, true, Some("*.txt")).unwrap().len(), 1);
        assert_eq!(go("n.e+dle", true, true, None).unwrap().len(), 2);
        assert!(go("(", true, true, None).is_err());
        assert!(go("(", false, true, None).unwrap().is_empty());
        t.put("long.txt", &format!("{}😀hit{}", "ü".repeat(5000), "z".repeat(5000)));
        let h = go("hit", false, true, None).unwrap();
        let u: Vec<u16> = h[0].text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u[h[0].start..h[0].end]).unwrap(), "hit");
        assert!(u.len() < 500);
        t.put("many.txt", &"q9 ".repeat(2000));
        assert_eq!(go("q9", false, true, None).unwrap().len(), MAX_HITS);
        let stale = SEARCH.load(Ordering::Relaxed);
        SEARCH.fetch_add(1, Ordering::Relaxed);
        assert!(search(&t.0, "needle", &SearchOpts { regex: false, match_case: false, include: None }, stale).unwrap().is_empty());
    }
    static SEARCH_TEST: Mutex<()> = Mutex::new(());

    #[test]
    fn rename_create_and_trash() {
        let t = Temp::project();
        let a = t.put("a.txt", "a");
        t.put("b.txt", "b");
        assert!(rename(&a, &t.0.join("b.txt")).unwrap_err().contains("already exists"));
        rename(&a, &t.0.join("A.txt")).unwrap();
        assert!(list_dir(&t.0).unwrap().iter().any(|e| e.name == "A.txt"));
        create(&t.0.join("n/m.txt"), false).unwrap();
        assert!(create(&t.0.join("n"), true).is_err());
        assert!(refuse_root(&t.0).is_err());
        let name = format!("vc-trash-{}.txt", uuid::Uuid::new_v4().simple());
        let p = t.put(&name, "bye");
        trash(&check_entry(&p).unwrap()).unwrap();
        assert!(!p.exists());
        let item = trash::os_limited::list().unwrap().into_iter().filter(|i| i.name.to_string_lossy() == name).collect::<Vec<_>>();
        assert_eq!(item.len(), 1, "it is in the Recycle Bin");
        trash::os_limited::purge_all(item).unwrap();
    }

    #[test]
    fn pasted_files_are_checked_and_renamed() {
        let _t = Temp::new();
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let a = paste(r"..\..\evil:name?.png", &format!("data:image/png;base64,{}", b64(b"\x89PNG\r\n\x1a\n123"))).unwrap();
        assert_eq!((a.kind.as_str(), a.name.as_str()), ("image", "evil-name.png"));
        assert!(Path::new(&a.path).starts_with(plain(&attachments_dir())) && Path::new(&a.path).is_file());
        assert_eq!(inspect(Path::new(&a.path)).unwrap().kind, "image");
        assert_eq!(paste("", &b64("héllo".as_bytes())).unwrap().kind, "text");
        assert!(paste("x.png", &b64(b"MZ not a picture")).is_err());
        assert!(paste("x.exe", &b64(b"MZ\0\0")).is_err());
        assert!(paste("x.txt", "!!!").is_err());
    }

    #[test]
    fn watcher_reports_batches_and_stops() {
        let t = Temp::project();
        let (tx, rx) = mpsc::channel();
        let mut w = debounced(move |s| drop(tx.send(s))).unwrap();
        w.watch(&t.0, RecursiveMode::Recursive).unwrap();
        for i in 0..5 {
            t.put(&format!("f{i}.txt"), "x");
        }
        let set = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(set.len() >= 5);
        assert!(is_noise(&t.0, &t.0.join("x/node_modules/y")) && !is_noise(&t.0, &t.0.join("src/y")));
        drop(w);
        assert!(rx.recv_timeout(Duration::from_secs(3)).is_err());
    }

    #[test]
    fn project_for_path_resolves_project_and_worktree_parent() {
        let t = Temp::new();
        let proj = t.0.join("app");
        let sub = proj.join("src");
        let tree = t.0.join("worktrees/app-123");
        let other = t.0.join("app-other");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let projects = vec![proj.clone()];
        let trees = vec![(proj.clone(), tree.clone())];

        assert_eq!(project_for_path(&proj, &projects, &trees).as_ref(), Some(&proj));
        assert_eq!(project_for_path(&sub, &projects, &trees).as_ref(), Some(&proj));
        assert_eq!(project_for_path(&tree, &projects, &trees).as_ref(), Some(&proj));
        assert_eq!(project_for_path(&other, &projects, &trees), None);
    }
}
