//! Git through the user's own `git`. No window, no credential prompts, no network.
use crate::paths;
use crate::workspace::{blocking, check_entry, check_in_project, io_reason, is_binary, lock, no_window, plain, safe_stem, show, trash, worktree_watch, write_atomic, MAX_TEXT};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

const MAX_CHANGES: usize = 5000;

// ---------- running git ----------

fn find_git() -> Result<PathBuf, String> {
    static FOUND: Mutex<Option<PathBuf>> = Mutex::new(None);
    let mut found = lock(&FOUND);
    if let Some(p) = found.as_ref().filter(|p| p.is_file()) {
        return Ok(p.clone());
    }
    let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let on_path = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).filter(|d| d.is_absolute()).map(|d| d.join("git.exe")).collect::<Vec<_>>()).unwrap_or_default();
    let usual = [var("ProgramFiles"), var("ProgramFiles(x86)"), var("LOCALAPPDATA").map(|p| p.join("Programs"))].into_iter().flatten().map(|p| p.join("Git").join("cmd").join("git.exe"));
    *found = on_path.into_iter().chain(usual).find(|p| p.is_file());
    found.clone().ok_or_else(|| "Git is not installed on this PC. Install it from https://git-scm.com, then try again.".into())
}

struct Out {
    ok: bool,
    code: i32,
    out: Vec<u8>,
    err: String,
}

impl Out {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.out).trim_end_matches(['\r', '\n']).to_owned()
    }
    fn done(self) -> Result<Out, String> {
        if self.ok { Ok(self) } else { Err(self.reason()) }
    }
    fn reason(&self) -> String {
        let all = if self.err.trim().is_empty() { self.text() } else { self.err.clone() };
        if all.contains("Please tell me who you are") || all.contains("unable to auto-detect email") {
            return "Git needs your name and email before it can save changes. In the terminal run: git config --global user.name \"Your name\" and git config --global user.email you@example.com".into();
        }
        if all.contains("detected dubious ownership") {
            return "Git won't open this folder because another Windows user owns it. In the terminal run: git config --global --add safe.directory \"<this folder>\"".into();
        }
        if all.contains("index.lock") {
            return "Another Git program is busy in this folder. Wait for it to finish, then try again.".into();
        }
        let lines: Vec<&str> = all.lines().map(|l| l.trim_start_matches("fatal: ").trim_start_matches("error: ").trim()).filter(|l| !l.is_empty() && !l.starts_with("hint:") && !l.starts_with("warning:")).take(12).collect();
        if lines.is_empty() { format!("Git stopped with code {}.", self.code) } else { lines.join("\n") }
    }
}

fn run_in(dir: &Path, args: &[&str], input: Option<&[u8]>) -> Result<Out, String> {
    let mut c = Command::new(find_git()?);
    // fsmonitor is off because a downloaded project could name any program there.
    c.arg("-C").arg(dir).args(["-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.longpaths=true", "-c", "color.ui=false", "--no-pager"]).args(args);
    c.env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never").env("GIT_OPTIONAL_LOCKS", "0").env("GIT_EDITOR", "true").env("GIT_MERGE_AUTOEDIT", "no").env("LC_ALL", "C.UTF-8").env("LANGUAGE", "en");
    for k in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"] {
        c.env_remove(k);
    }
    c.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    no_window(&mut c);
    let mut child = c.spawn().map_err(|e| format!("Couldn't start Git: {e}"))?;
    if let (Some(data), Some(mut pipe)) = (input, child.stdin.take()) {
        let _ = pipe.write_all(data);
    }
    let o = child.wait_with_output().map_err(|e| format!("Git didn't finish: {e}"))?;
    Ok(Out { ok: o.status.success(), code: o.status.code().unwrap_or(-1), out: o.stdout, err: String::from_utf8_lossy(&o.stderr).into_owned() })
}

fn git(dir: &Path, args: &[&str]) -> Result<Out, String> {
    run_in(dir, args, None)?.done()
}

/// `args -- :(literal)path ...`, split so the command line never gets too long.
fn git_paths(dir: &Path, args: &[&str], paths: &[String]) -> Result<(), String> {
    let specs: Vec<String> = paths.iter().map(|p| format!(":(literal){p}")).collect();
    let mut rest = &specs[..];
    while !rest.is_empty() {
        let mut size = 0;
        let n = rest.iter().take_while(|s| { size += s.len() + 3; size < 20_000 }).count().max(1);
        let mut all: Vec<&str> = args.to_vec();
        all.push("--");
        all.extend(rest[..n].iter().map(String::as_str));
        git(dir, &all)?;
        rest = &rest[n..];
    }
    Ok(())
}

/// The repository around a project folder. `prefix` is "" or "sub/folder/" when the project is only part of it.
struct Repo {
    top: PathBuf,
    prefix: String,
}

impl Repo {
    fn find(project: &str) -> Result<Option<Repo>, String> {
        let dir = check_in_project(Path::new(project))?;
        let o = run_in(&dir, &["rev-parse", "--is-inside-work-tree", "--show-prefix"], None)?;
        if !o.ok {
            return if o.err.contains("not a git repository") { Ok(None) } else { Err(o.reason()) };
        }
        let text = o.text();
        let mut lines = text.lines();
        if lines.next() != Some("true") {
            return Ok(None);
        }
        let prefix = lines.next().unwrap_or("").to_owned();
        // A folder that the repository around it ignores has nothing to do with that repository.
        if !prefix.is_empty() && run_in(&dir, &["check-ignore", "-q", "."], None)?.ok {
            return Ok(None);
        }
        let top = dir.ancestors().nth(prefix.matches('/').count()).unwrap_or(&dir).to_path_buf();
        Ok(Some(Repo { top, prefix }))
    }
    fn need(project: &str) -> Result<Repo, String> {
        Self::find(project)?.ok_or_else(|| "This folder isn't tracked by Git yet. Turn on change tracking in Changes first.".into())
    }
    /// Project-relative names from the UI -> repository names; nothing that could reach further.
    fn names(&self, rels: &[String]) -> Result<Vec<String>, String> {
        rels.iter()
            .map(|r| {
                let r = r.replace('\\', "/");
                let plain = !r.is_empty() && !r.contains([':', '\0']) && Path::new(&r).components().all(|c| matches!(c, Component::Normal(_)));
                if plain { Ok(format!("{}{r}", self.prefix)) } else { Err(format!("\"{r}\" is not a file in this project.")) }
            })
            .collect()
    }
    fn has_commits(&self) -> Result<bool, String> {
        Ok(run_in(&self.top, &["rev-parse", "-q", "--verify", "HEAD^{commit}"], None)?.ok)
    }
    fn branch(&self) -> Result<Option<String>, String> {
        let o = run_in(&self.top, &["symbolic-ref", "-q", "--short", "HEAD"], None)?;
        Ok(o.ok.then(|| o.text()))
    }
    fn status(&self) -> Result<Parsed, String> {
        let spec = format!(":(literal){}", self.prefix.trim_end_matches('/'));
        let mut args = vec!["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--find-renames"];
        if !self.prefix.is_empty() {
            args.extend(["--", &spec]);
        }
        Ok(parse_status(&git(&self.top, &args)?.out))
    }
}

/// Current branch read straight from disk (no process), for lists.
pub fn head_branch(project: &Path) -> Option<String> {
    let dot = project.ancestors().map(|a| a.join(".git")).find(|g| g.exists())?;
    let dir = if dot.is_file() {
        let text = std::fs::read_to_string(&dot).ok()?;
        dot.parent()?.join(text.strip_prefix("gitdir:")?.trim())
    } else {
        dot
    };
    let head = std::fs::read_to_string(dir.join("HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(str::to_owned)
}

// ---------- status ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    pub rel: String,
    pub status: &'static str,
    pub staged: bool,
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    is_repo: bool,
    branch: String,
    ahead: u32,
    behind: u32,
    files: Vec<GitFile>,
}

#[derive(Debug, Clone, PartialEq)]
struct Entry {
    path: String,
    from: Option<String>,
    status: &'static str,
    staged: bool,
}

#[derive(Debug, Default)]
struct Parsed {
    oid: String,
    head: String,
    ahead: u32,
    behind: u32,
    entries: Vec<Entry>,
}

fn word(c: u8) -> &'static str {
    match c {
        b'A' | b'C' => "added",
        b'D' => "deleted",
        b'R' => "renamed",
        _ => "modified",
    }
}

/// `git status --porcelain=v2 -z`. A file with staged and unstaged changes yields two entries.
fn parse_status(out: &[u8]) -> Parsed {
    let mut r = Parsed::default();
    let mut fields = out.split(|b| *b == 0).map(|b| String::from_utf8_lossy(b).into_owned());
    while let Some(line) = fields.next() {
        let Some((kind, rest)) = line.split_once(' ') else { continue };
        match kind {
            "#" => match rest.split_once(' ') {
                Some(("branch.oid", v)) => r.oid = v.into(),
                Some(("branch.head", v)) => r.head = v.into(),
                Some(("branch.ab", v)) => {
                    let n: Vec<u32> = v.split(' ').map(|x| x[1..].parse().unwrap_or(0)).collect();
                    (r.ahead, r.behind) = (n.first().copied().unwrap_or(0), n.get(1).copied().unwrap_or(0));
                }
                _ => {}
            },
            "?" => r.entries.push(Entry { path: rest.into(), from: None, status: "untracked", staged: false }),
            "1" | "2" | "u" => {
                let skip = match kind { "1" => 7, "2" => 8, _ => 9 };
                let from = if kind == "2" { fields.next() } else { None };
                let xy = rest.as_bytes();
                let Some(path) = rest.splitn(skip + 1, ' ').nth(skip) else { continue };
                if xy.len() < 2 {
                    continue;
                }
                if kind == "u" {
                    r.entries.push(Entry { path: path.into(), from: None, status: "conflicted", staged: false });
                    continue;
                }
                for (c, staged) in [(xy[0], true), (xy[1], false)] {
                    if c != b'.' {
                        r.entries.push(Entry { path: path.into(), from: from.clone().filter(|_| c == b'R'), status: word(c), staged });
                    }
                }
            }
            _ => {}
        }
    }
    r
}

/// `git diff --numstat -z` -> (new path, added, removed). Binary files count as 0.
fn parse_numstat(out: &[u8]) -> Vec<(String, u32, u32)> {
    let mut r = vec![];
    let mut fields = out.split(|b| *b == 0).map(|b| String::from_utf8_lossy(b).into_owned());
    while let Some(line) = fields.next() {
        let mut p = line.splitn(3, '\t');
        let (Some(a), Some(d), Some(path)) = (p.next(), p.next(), p.next()) else { continue };
        let path = if path.is_empty() { fields.next(); fields.next().unwrap_or_default() } else { path.to_owned() };
        r.push((path, a.parse().unwrap_or(0), d.parse().unwrap_or(0)));
    }
    r
}

fn count_lines(p: &Path) -> u32 {
    match std::fs::symlink_metadata(p) {
        Ok(m) if m.is_file() && m.len() <= MAX_TEXT => {}
        _ => return 0,
    }
    let b = std::fs::read(p).unwrap_or_default();
    if b.is_empty() || is_binary(&b) { 0 } else { b.iter().filter(|c| **c == b'\n').count() as u32 + u32::from(!b.ends_with(b"\n")) }
}

fn status(project: &str) -> Result<GitStatus, String> {
    let Some(repo) = Repo::find(project)? else { return Ok(GitStatus::default()) };
    let mut s = repo.status()?;
    s.entries.truncate(MAX_CHANGES);
    let counts = |cached: bool| -> Result<std::collections::HashMap<String, (u32, u32)>, String> {
        if !s.entries.iter().any(|e| e.staged == cached && e.status != "untracked") {
            return Ok(Default::default());
        }
        let mut a = vec!["diff", "--numstat", "-z", "--find-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules"];
        if cached {
            a.push("--cached");
        }
        Ok(parse_numstat(&git(&repo.top, &a)?.out).into_iter().map(|(p, a, d)| (p, (a, d))).collect())
    };
    let (staged, unstaged) = (counts(true)?, counts(false)?);
    let mut budget = 500;
    let files = s
        .entries
        .iter()
        .map(|e| {
            let path = repo.top.join(&e.path);
            let (added, removed) = if e.status == "untracked" {
                budget -= 1;
                (if budget > 0 { count_lines(&path) } else { 0 }, 0)
            } else {
                (if e.staged { &staged } else { &unstaged }).get(&e.path).copied().unwrap_or((0, 0))
            };
            GitFile { path: show(&path).replace('/', "\\"), rel: e.path.strip_prefix(&repo.prefix).unwrap_or(&e.path).to_owned(), status: e.status, staged: e.staged, added, removed }
        })
        .collect();
    let branch = if s.head == "(detached)" { format!("detached at {}", s.oid.get(..7).unwrap_or(&s.oid)) } else { s.head };
    Ok(GitStatus { is_repo: true, branch, ahead: s.ahead, behind: s.behind, files })
}

#[tauri::command]
pub async fn git_status(project: String) -> Result<GitStatus, String> {
    blocking(move || status(&project)).await
}

// ---------- diff ----------

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    old_text: String,
    new_text: String,
    binary: bool,
}

/// None = does not exist there. Err(()) = can't be shown as text.
type Side = Result<Option<String>, ()>;

fn blob(repo: &Repo, spec: &str) -> Result<Side, String> {
    let size = run_in(&repo.top, &["cat-file", "-s", spec], None)?;
    if !size.ok {
        return Ok(Ok(None));
    }
    if size.text().parse::<u64>().unwrap_or(0) > MAX_TEXT {
        return Ok(Err(()));
    }
    let o = run_in(&repo.top, &["cat-file", "blob", spec], None)?;
    Ok(if o.ok { as_text(o.out) } else { Ok(None) })
}

fn as_text(b: Vec<u8>) -> Side {
    if is_binary(&b) { Err(()) } else { String::from_utf8(b).map(Some).map_err(|_| ()) }
}

fn on_disk(path: &Path) -> Result<Side, String> {
    let Ok(m) = path.symlink_metadata() else { return Ok(Ok(None)) };
    if m.is_symlink() {
        return Ok(Ok(std::fs::read_link(path).ok().map(|t| t.to_string_lossy().into_owned())));
    }
    if m.is_dir() {
        return Ok(Ok(None));
    }
    if m.len() > MAX_TEXT {
        return Ok(Err(()));
    }
    let p = check_in_project(path)?;
    Ok(as_text(std::fs::read(&p).map_err(|e| format!("Couldn't open {}: {}", show(&p), io_reason(&e)))?))
}

fn diff(project: &str, rel: &str, staged: bool) -> Result<GitDiff, String> {
    let repo = Repo::need(project)?;
    let name = repo.names(&[rel.to_owned()])?.remove(0);
    let (old, new) = if staged {
        let mut old = blob(&repo, &format!("HEAD:{name}"))?;
        if matches!(old, Ok(None)) {
            if let Some(from) = repo.status()?.entries.into_iter().find(|e| e.staged && e.path == name).and_then(|e| e.from) {
                old = blob(&repo, &format!("HEAD:{from}"))?;
            }
        }
        (old, blob(&repo, &format!(":0:{name}"))?)
    } else {
        let mut old = blob(&repo, &format!(":0:{name}"))?;
        if matches!(old, Ok(None)) {
            old = blob(&repo, &format!(":2:{name}"))?; // conflicted: compare with our side
        }
        (old, on_disk(&repo.top.join(&name))?)
    };
    let (Ok(old), Ok(new)) = (old, new) else { return Ok(GitDiff { binary: true, ..Default::default() }) };
    let (old, mut new) = (old.unwrap_or_default(), new.unwrap_or_default());
    // Git stores LF while Windows files often have CRLF; that alone is not a change worth showing.
    if !staged && new.contains("\r\n") && !old.contains("\r\n") {
        new = new.replace("\r\n", "\n");
    }
    Ok(GitDiff { old_text: old, new_text: new, binary: false })
}

#[tauri::command]
pub async fn git_diff(project: String, rel: String, staged: bool) -> Result<GitDiff, String> {
    blocking(move || diff(&project, &rel, staged)).await
}

// ---------- changing things ----------

#[tauri::command]
pub async fn git_stage(project: String, rels: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let repo = Repo::need(&project)?;
        git_paths(&repo.top, &["add", "-A"], &repo.names(&rels)?)
    })
    .await
}

fn unstage(project: &str, rels: &[String]) -> Result<(), String> {
    let repo = Repo::need(project)?;
    let mut names = repo.names(rels)?;
    // A staged rename is two paths; undo both halves.
    let from: Vec<String> = repo.status()?.entries.into_iter().filter(|e| e.staged && names.contains(&e.path)).filter_map(|e| e.from).collect();
    names.extend(from);
    git_paths(&repo.top, &["reset", "-q"], &names)
}

#[tauri::command]
pub async fn git_unstage(project: String, rels: Vec<String>) -> Result<(), String> {
    blocking(move || unstage(&project, &rels)).await
}

/// New files go to the Recycle Bin. Tracked files go back to their staged (or last saved) version; only exact names.
fn discard(project: &str, rels: &[String]) -> Result<(), String> {
    let repo = Repo::need(project)?;
    let entries = repo.status()?.entries;
    let (mut bin, mut restore) = (vec![], vec![]);
    for name in repo.names(rels)? {
        let mine: Vec<&Entry> = entries.iter().filter(|e| e.path == name).collect();
        if mine.iter().any(|e| e.status == "conflicted") {
            return Err(format!("{name} has a conflict. Fix the conflict first; nothing was discarded."));
        } else if mine.iter().any(|e| e.status == "untracked") {
            bin.push(check_entry(&repo.top.join(&name))?);
        } else if mine.iter().any(|e| !e.staged) {
            check_entry(&repo.top.join(&name))?;
            restore.push(name);
        } else if mine.is_empty() {
            return Err(format!("{name} has no changes. Nothing was discarded."));
        } else {
            return Err(format!("{name} is staged. Unstage it first; nothing was discarded."));
        }
    }
    for p in &bin {
        trash(p)?;
    }
    git_paths(&repo.top, &["checkout", "-q"], &restore)
}

#[tauri::command]
pub async fn git_discard(project: String, rels: Vec<String>) -> Result<(), String> {
    blocking(move || discard(&project, &rels)).await
}

fn commit(project: &str, message: &str) -> Result<(), String> {
    let repo = Repo::need(project)?;
    if message.trim().is_empty() {
        return Err("Write a short message that says what changed.".into());
    }
    let s = repo.status()?;
    if s.entries.iter().any(|e| e.status == "conflicted") {
        return Err("Some files still have conflicts. Fix and stage them first.".into());
    }
    let merging = run_in(&repo.top, &["rev-parse", "-q", "--verify", "MERGE_HEAD"], None)?.ok;
    if !merging && run_in(&repo.top, &["diff", "--cached", "--quiet"], None)?.ok {
        return Err("Nothing is staged yet. Stage the changes you want to keep first.".into());
    }
    run_in(&repo.top, &["commit", "-q", "-F", "-"], Some(message.as_bytes()))?.done().map(|_| ())
}

#[tauri::command]
pub async fn git_commit(project: String, message: String) -> Result<(), String> {
    blocking(move || commit(&project, &message)).await
}

#[tauri::command]
pub async fn git_branches(project: String) -> Result<Vec<String>, String> {
    blocking(move || {
        let Some(repo) = Repo::find(&project)? else { return Ok(vec![]) };
        let o = git(&repo.top, &["for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=2)", "refs/heads"])?;
        Ok(o.text().lines().map(str::to_owned).collect())
    })
    .await
}

fn checkout(project: &str, branch: &str, create: bool) -> Result<(), String> {
    let repo = Repo::need(project)?;
    let b = branch.trim();
    if b.starts_with('-') || !run_in(&repo.top, &["check-ref-format", "--branch", b], None)?.ok || b.contains("@{") {
        return Err(format!("\"{b}\" can't be a branch name. Use letters, numbers, - and /."));
    }
    let args: &[&str] = if create { &["switch", "-q", "-c", b] } else { &["switch", "-q", b] };
    git(&repo.top, args).map(|_| ()).map_err(|e| {
        if e.contains("would be overwritten") {
            format!("Switching would overwrite changes you haven't committed. Commit or discard them first.\n{e}")
        } else {
            e
        }
    })
}

#[tauri::command]
pub async fn git_checkout(project: String, branch: String, create: bool) -> Result<(), String> {
    blocking(move || checkout(&project, &branch, create)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    hash: String,
    short: String,
    subject: String,
    author: String,
    time: i64,
}

fn log(project: &str, limit: u32) -> Result<Vec<GitCommit>, String> {
    let Some(repo) = Repo::find(project)? else { return Ok(vec![]) };
    if !repo.has_commits()? {
        return Ok(vec![]);
    }
    let n = format!("-n{}", limit.clamp(1, 1000));
    let o = git(&repo.top, &["log", &n, "-z", "--no-show-signature", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct"])?;
    Ok(String::from_utf8_lossy(&o.out)
        .split('\0')
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\x1f').collect();
            (f.len() == 5).then(|| GitCommit { hash: f[0].into(), short: f[1].into(), subject: f[2].into(), author: f[3].into(), time: f[4].trim().parse::<i64>().unwrap_or(0) * 1000 })
        })
        .collect())
}

#[tauri::command]
pub async fn git_log(project: String, limit: u32) -> Result<Vec<GitCommit>, String> {
    blocking(move || log(&project, limit)).await
}

fn init(project: &str) -> Result<(), String> {
    let dir = check_in_project(Path::new(project))?;
    if dir.join(".git").exists() {
        return Err("This folder is already tracked by Git.".into());
    }
    let named = run_in(&dir, &["config", "--get", "init.defaultBranch"], None)?.ok;
    git(&dir, if named { &["init", "-q"] } else { &["init", "-q", "-b", "main"] }).map(|_| ())
}

#[tauri::command]
pub async fn git_init(project: String) -> Result<(), String> {
    blocking(move || init(&project)).await
}

// ---------- worktrees: a separate copy of the project for one session ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: String,
    pub main: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub dirty: u32,
}

/// What we need to remember about each copy we made (data/worktrees.json).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    session_id: String,
    project: String,
    /// The copy itself; `path` is the project folder inside it (the same unless the project is part of a bigger repository).
    root: String,
    path: String,
    branch: String,
    base: String,
}

static RECORDS: Mutex<Option<Vec<Record>>> = Mutex::new(None);
/// One create/merge/remove at a time.
static BUSY: Mutex<()> = Mutex::new(());

fn records() -> Vec<Record> {
    lock(&RECORDS).get_or_insert_with(|| std::fs::read(paths::data_dir().join("worktrees.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()).clone()
}

fn update_records(f: impl FnOnce(&mut Vec<Record>)) -> Result<(), String> {
    let mut list = records();
    f(&mut list);
    write_atomic(&paths::data_dir().join("worktrees.json"), &serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?)?;
    *lock(&RECORDS) = Some(list);
    Ok(())
}

fn trees_dir() -> PathBuf {
    let d = paths::data_dir().join("worktrees");
    let _ = std::fs::create_dir_all(&d);
    d.canonicalize().map(|p| plain(&p)).unwrap_or(d)
}

/// (project folder, folder of its separate copy) for every copy we made.
pub fn worktree_roots() -> Vec<(PathBuf, PathBuf)> {
    records().into_iter().map(|r| (r.project.into(), r.root.into())).collect()
}

/// The branch a copy started from, for SessionMeta.worktree.base.
#[allow(dead_code)] // called by store.rs (R1)
pub fn worktree_base(path: &str) -> Option<String> {
    records().into_iter().find(|r| r.path == path || r.root == path).map(|r| r.base)
}

pub fn worktree_create(project: &str, session_id: &str) -> Result<Worktree, String> {
    let _one = lock(&BUSY);
    let dir = check_in_project(Path::new(project))?;
    let repo = Repo::find(project)?.ok_or("A separate copy needs change tracking. This folder isn't tracked by Git yet: turn it on in Changes and make a first commit, or work in the folder directly.")?;
    if !repo.has_commits()? {
        return Err("A separate copy starts from your last commit, and this project has none yet. Make a first commit in Changes, or work in the folder directly.".into());
    }
    let base = repo.branch()?.ok_or("The project is not on a branch right now. Switch to a branch first, so the work can be merged back later.")?;
    let short: String = session_id.chars().filter(char::is_ascii_alphanumeric).take(8).collect::<String>().to_lowercase();
    if short.is_empty() {
        return Err("That chat has no id, so a separate copy can't be made for it.".into());
    }
    let name = safe_stem(&dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), 40);
    let name = if name.is_empty() { "project".into() } else { name };
    let (mut branch, mut root, mut n) = (format!("vision/{short}"), trees_dir().join(format!("{name}-{short}")), 1);
    while root.exists() || run_in(&repo.top, &["rev-parse", "-q", "--verify", &format!("refs/heads/{branch}")], None)?.ok {
        n += 1;
        if n > 50 {
            return Err("Couldn't find a free name for the separate copy. Remove old ones first.".into());
        }
        (branch, root) = (format!("vision/{short}-{n}"), trees_dir().join(format!("{name}-{short}-{n}")));
    }
    let root_text = show(&root);
    let made = git(&repo.top, &["worktree", "add", "-q", "-b", &branch, &root_text, "HEAD"]).and_then(|_| {
        let path = show(&repo.prefix.split('/').filter(|s| !s.is_empty()).fold(root.clone(), |p, s| p.join(s)));
        update_records(|l| l.push(Record { session_id: session_id.into(), project: show(&dir), root: root_text.clone(), path: path.clone(), branch: branch.clone(), base }))?;
        Ok(Worktree { path, branch: branch.clone(), main: false, session_id: Some(session_id.into()), dirty: 0 })
    });
    match &made {
        Ok(_) => worktree_watch(&dir, &root, true),
        Err(_) => {
            // Leave nothing half-made behind.
            let _ = std::fs::remove_dir_all(&root);
            let _ = run_in(&repo.top, &["worktree", "prune"], None);
            let _ = run_in(&repo.top, &["branch", "-q", "-d", &branch], None);
        }
    }
    made
}

fn dirty_count(dir: &Path) -> u32 {
    git(dir, &["status", "--porcelain=v2", "-z", "--untracked-files=all"]).map_or(0, |o| parse_status(&o.out).entries.len() as u32)
}

fn list(project: &str) -> Result<Vec<Worktree>, String> {
    let Some(repo) = Repo::find(project)? else { return Ok(vec![]) };
    let o = git(&repo.top, &["worktree", "list", "--porcelain", "-z"])?;
    let recs = records();
    let mut out = vec![];
    for (i, block) in String::from_utf8_lossy(&o.out).split("\0\0").enumerate() {
        let (mut path, mut branch, mut bare) = (None, "detached".to_string(), false);
        for line in block.split('\0') {
            match line.split_once(' ') {
                Some(("worktree", p)) => path = Some(PathBuf::from(p.replace('/', "\\"))),
                Some(("branch", b)) => branch = b.trim_start_matches("refs/heads/").into(),
                _ => bare |= line == "bare",
            }
        }
        let Some(path) = path.filter(|p| !bare && p.is_dir()) else { continue };
        let path = path.canonicalize().map(|p| plain(&p)).unwrap_or(path);
        let rec = recs.iter().find(|r| Path::new(&r.root) == path);
        out.push(Worktree { dirty: dirty_count(&path), path: rec.map_or_else(|| show(&path), |r| r.path.clone()), branch, main: i == 0, session_id: rec.map(|r| r.session_id.clone()) });
    }
    Ok(out)
}

#[tauri::command]
pub async fn worktree_list(project: String) -> Result<Vec<Worktree>, String> {
    blocking(move || list(&project)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    detail: String,
    conflicts: Vec<String>,
}

fn merge(session_id: &str) -> Result<MergeResult, String> {
    let _one = lock(&BUSY);
    let rec = records().into_iter().rev().find(|r| r.session_id == session_id).ok_or("This chat has no separate copy to merge.")?;
    let main = Repo::need(&rec.project)?;
    let tree = Path::new(&rec.root);
    if !tree.is_dir() {
        return Err(format!("The separate copy at {} is gone. Its commits are still on the branch {}.", rec.root, rec.branch));
    }
    let on = main.branch()?.unwrap_or_else(|| "no branch".into());
    if on != rec.base {
        return Err(format!("This work started from {}, but the main folder is now on {on}. Switch the main folder back to {} first.", rec.base, rec.base));
    }
    // Brand-new files don't block a merge: Git itself refuses to overwrite them.
    let dirty: Vec<String> = Repo { top: main.top.clone(), prefix: String::new() }.status()?.entries.into_iter().filter(|e| e.status != "untracked").map(|e| e.path).collect();
    if !dirty.is_empty() {
        let more = if dirty.len() > 5 { format!(" and {} more", dirty.len() - 5) } else { String::new() };
        return Err(format!("The main folder has changes that aren't committed ({}{more}). Commit or discard them first, then merge.", dirty.iter().take(5).cloned().collect::<Vec<_>>().join(", ")));
    }
    let there = run_in(tree, &["symbolic-ref", "-q", "--short", "HEAD"], None)?.text();
    if there != rec.branch {
        return Err(format!("The separate copy is on {there} instead of {}. Switch it back first.", rec.branch));
    }
    if dirty_count(tree) > 0 {
        if parse_status(&git(tree, &["status", "--porcelain=v2", "-z"])?.out).entries.iter().any(|e| e.status == "conflicted") {
            return Err("The separate copy still has conflicts. Fix them there first.".into());
        }
        git(tree, &["add", "-A"])?;
        let msg = format!("Save work from the Conjunct session on {}", rec.branch);
        run_in(tree, &["commit", "-q", "-m", &msg], None)?.done().map_err(|e| format!("Couldn't save the separate copy's changes before merging: {e}"))?;
    }
    let range = format!("HEAD..refs/heads/{}", rec.branch);
    let count: u32 = git(&main.top, &["rev-list", "--count", &range])?.text().parse().unwrap_or(0);
    if count == 0 {
        return Ok(MergeResult { detail: format!("Nothing new to merge: {} already has everything.", rec.base), conflicts: vec![] });
    }
    let msg = format!("Merge {} into {}", rec.branch, rec.base);
    let o = run_in(&main.top, &["merge", "--no-ff", "--no-edit", "-q", "-m", &msg, &format!("refs/heads/{}", rec.branch)], None)?;
    if o.ok {
        return Ok(MergeResult { detail: format!("Merged {count} {} into {}.", if count == 1 { "commit" } else { "commits" }, rec.base), conflicts: vec![] });
    }
    let files = git(&main.top, &["diff", "--name-only", "--diff-filter=U", "-z"]).map(|o| String::from_utf8_lossy(&o.out).split('\0').filter(|s| !s.is_empty()).map(str::to_owned).collect::<Vec<_>>()).unwrap_or_default();
    if run_in(&main.top, &["rev-parse", "-q", "--verify", "MERGE_HEAD"], None)?.ok {
        git(&main.top, &["merge", "--abort"]).map_err(|e| format!("The merge stopped halfway and couldn't be undone automatically. In the terminal run: git merge --abort\n{e}"))?;
    }
    if files.is_empty() {
        return Err(format!("The merge didn't work, and the main folder was left as it was: {}", o.reason()));
    }
    let n = files.len();
    Ok(MergeResult { detail: format!("{n} {} changed in both places, so nothing was merged and the main folder is untouched. Ask the AI in this chat to bring in {} and fix the conflicts, then merge again.", if n == 1 { "file was" } else { "files were" }, rec.base), conflicts: files })
}

#[tauri::command]
pub async fn worktree_merge(session_id: String) -> Result<MergeResult, String> {
    if crate::engine::live_message(&session_id).is_some() {
        return Err("The AI is still working in this copy. Wait for it to finish or stop it, then merge.".into());
    }
    blocking(move || merge(&session_id)).await
}

fn record_at(path: &str) -> Option<Record> {
    let given = Path::new(path).canonicalize().map(|p| plain(&p)).unwrap_or_else(|_| PathBuf::from(path));
    records().into_iter().find(|r| Path::new(&r.root) == given || Path::new(&r.path) == given)
}

fn remove(project: &str, path: &str, force: bool) -> Result<(), String> {
    let _one = lock(&BUSY);
    let repo = Repo::need(project)?;
    let rec = record_at(path).ok_or("Conjunct didn't make that copy, so it won't delete it.")?;
    let root = PathBuf::from(&rec.root);
    let forget = || update_records(|l| l.retain(|r| r.root != rec.root));
    if !root.exists() {
        let _ = run_in(&repo.top, &["worktree", "prune"], None);
        return forget();
    }
    // Only ever a real folder directly inside our own worktrees folder.
    let real = root.canonicalize().map(|p| plain(&p)).map_err(|e| format!("Couldn't open {}: {}", rec.root, io_reason(&e)))?;
    if real != root || root.parent() != Some(trees_dir().as_path()) {
        return Err("That folder is not where Conjunct keeps separate copies, so it won't be deleted.".into());
    }
    if !force {
        // Can't tell = treat as having changes.
        let n = parse_status(&git(&root, &["status", "--porcelain=v2", "-z", "--untracked-files=all"])?.out).entries.len();
        if n > 0 {
            return Err(format!("This copy has {n} {} not saved in a commit. Merge it first, or remove it anyway and lose them.", if n == 1 { "change" } else { "changes" }));
        }
    }
    let project_dir = PathBuf::from(&rec.project);
    worktree_watch(&project_dir, &root, false);
    // Moving first fails cleanly, with nothing deleted, when a program still uses the folder.
    let doomed = trees_dir().join(format!(".removing-{}", uuid::Uuid::new_v4().simple()));
    let mut tries = 0;
    while let Err(e) = std::fs::rename(&root, &doomed) {
        tries += 1;
        if tries > 5 {
            worktree_watch(&project_dir, &root, true);
            return Err(format!("Couldn't remove the copy: {} Close its terminal or stop its AI, then try again.", io_reason(&e)));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    // std never follows links here, unlike some versions of `git worktree remove`.
    let deleted = std::fs::remove_dir_all(&doomed);
    let _ = run_in(&repo.top, &["worktree", "prune"], None);
    // -d keeps the branch when it has work that was never merged.
    let _ = run_in(&repo.top, &["branch", "-q", "-d", &rec.branch], None);
    forget()?;
    deleted.map_err(|e| format!("The copy was removed, but some files are left in {}: {}", show(&doomed), io_reason(&e)))
}

#[tauri::command]
pub async fn worktree_remove(project: String, path: String, force: bool) -> Result<(), String> {
    let session = record_at(&path).map(|r| r.session_id).unwrap_or_default();
    if crate::engine::live_message(&session).is_some() {
        return Err("The AI is still working in this copy. Wait for it to finish or stop it, then remove the copy.".into());
    }
    // An idle AI process keeps its folder open, which would block the removal.
    crate::engine::release(&session).await;
    blocking(move || {
        remove(&project, &path, force)?;
        // The chat goes on in the main folder. It may have been deleted already, which is fine.
        let _ = crate::store::update_session(&session, |s| {
            s.meta.worktree = None;
            s.native.clear();
            Ok(())
        });
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    fn repo() -> (Temp, String) {
        let t = Temp::project();
        let p = show(&t.0);
        init(&p).unwrap();
        for (k, v) in [("user.name", "Tester"), ("user.email", "t@example.com"), ("core.autocrlf", "false"), ("commit.gpgsign", "false")] {
            git(&t.0, &["config", k, v]).unwrap();
        }
        (t, p)
    }
    fn stage(p: &str, rels: &[&str]) {
        let r = Repo::need(p).unwrap();
        git_paths(&r.top, &["add", "-A"], &r.names(&rels.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap()).unwrap();
    }
    fn first(t: &Temp, p: &str) {
        t.put("a.txt", "one\ntwo\n");
        t.put("b.txt", "b\n");
        stage(p, &["a.txt", "b.txt"]);
        commit(p, "First").unwrap();
    }
    fn brief(p: &str) -> Vec<(String, &'static str, bool, u32, u32)> {
        status(p).unwrap().files.into_iter().map(|f| (f.rel, f.status, f.staged, f.added, f.removed)).collect()
    }
    fn v(s: &[&str]) -> Vec<String> {
        s.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn porcelain_with_odd_names() {
        let raw = b"# branch.oid abcdef1234\0# branch.head main\0# branch.ab +2 -3\x001 MM N... 100644 100644 100644 aa bb with space \xc3\xa9.txt\x002 R. N... 100644 100644 100644 aa bb R100 new\nname.txt\0old name.txt\0u UU N... 1 2 3 4 a b c both.txt\0? [x] {y}.txt\0";
        let r = parse_status(raw);
        assert_eq!((r.head.as_str(), r.ahead, r.behind), ("main", 2, 3));
        let e: Vec<_> = r.entries.iter().map(|e| (e.path.as_str(), e.status, e.staged)).collect();
        assert_eq!(e, [("with space é.txt", "modified", true), ("with space é.txt", "modified", false), ("new\nname.txt", "renamed", true), ("both.txt", "conflicted", false), ("[x] {y}.txt", "untracked", false)]);
        assert_eq!(r.entries[2].from.as_deref(), Some("old name.txt"));
        assert_eq!(parse_numstat(b"1\t2\ta b.txt\0-\t-\tbin\x003\t0\t\0old\0new\0"), [("a b.txt".into(), 1, 2), ("bin".into(), 0, 0), ("new".into(), 3, 0)]);
    }

    #[test]
    fn everyday_flow() {
        let (t, p) = repo();
        assert!(log(&p, 5).unwrap().is_empty());
        assert!(commit(&p, "x").unwrap_err().contains("Nothing is staged"));
        t.put("a.txt", "one\ntwo\n");
        stage(&p, &["a.txt"]);
        unstage(&p, &v(&["a.txt"])).unwrap(); // works before the first commit
        assert_eq!(brief(&p), [("a.txt".to_string(), "untracked", false, 2, 0)]);
        first(&t, &p);
        assert!(brief(&p).is_empty());
        t.put("a.txt", "one\r\nTWO\r\nthree\r\n");
        t.put("sub/[odd] é.txt", "x");
        std::fs::remove_file(t.0.join("b.txt")).unwrap();
        let d = diff(&p, "a.txt", false).unwrap();
        assert_eq!((d.old_text.as_str(), d.new_text.as_str()), ("one\ntwo\n", "one\nTWO\nthree\n"));
        stage(&p, &["sub/[odd] é.txt", "b.txt"]);
        let b = brief(&p);
        assert!(b.contains(&("sub/[odd] é.txt".into(), "added", true, 1, 0)) && b.contains(&("b.txt".into(), "deleted", true, 0, 1)));
        assert_eq!(diff(&p, "sub/[odd] é.txt", true).unwrap().new_text, "x");
        assert_eq!(diff(&p, "b.txt", true).unwrap().old_text, "b\n");
        commit(&p, "Second\n\n# not a comment").unwrap();
        assert_eq!(log(&p, 10).unwrap().iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["Second", "First"]);
        assert!(log(&p, 1).unwrap()[0].time > 1_600_000_000_000);
        checkout(&p, "feature/x", true).unwrap();
        assert_eq!(status(&p).unwrap().branch, "feature/x");
        assert_eq!(head_branch(&t.0).as_deref(), Some("feature/x"));
        assert!(checkout(&p, "--orphan", true).is_err() && checkout(&p, "a b", true).is_err());
    }

    #[test]
    fn staged_rename_diffs_and_unstages() {
        let (t, p) = repo();
        first(&t, &p);
        std::fs::rename(t.0.join("a.txt"), t.0.join("c.txt")).unwrap();
        stage(&p, &["a.txt", "c.txt"]);
        assert_eq!(brief(&p), [("c.txt".to_string(), "renamed", true, 0, 0)]);
        assert_eq!(diff(&p, "c.txt", true).unwrap().old_text, "one\ntwo\n");
        unstage(&p, &v(&["c.txt"])).unwrap();
        assert!(brief(&p).iter().all(|f| !f.2));
    }

    #[test]
    fn discard_touches_only_what_was_named() {
        let (t, p) = repo();
        first(&t, &p);
        t.put("dir/x.txt", "x\n");
        stage(&p, &["dir/x.txt"]);
        commit(&p, "dir").unwrap();
        t.put("a.txt", "changed\n");
        t.put("b.txt", "changed\n");
        t.put("dir/x.txt", "changed\n");
        for bad in ["dir", ".", "../x", "*", "", "C:\\x", "nope.txt"] {
            assert!(discard(&p, &v(&["a.txt", bad])).is_err(), "{bad}");
        }
        assert_eq!(std::fs::read_to_string(t.0.join("a.txt")).unwrap(), "changed\n", "one bad name stops everything");
        discard(&p, &v(&["a.txt"])).unwrap();
        assert_eq!(std::fs::read_to_string(t.0.join("a.txt")).unwrap(), "one\ntwo\n");
        assert_eq!(brief(&p).len(), 2);
        stage(&p, &["b.txt"]);
        assert!(discard(&p, &v(&["b.txt"])).unwrap_err().contains("staged"));
        let name = format!("vc-new-{}.txt", uuid::Uuid::new_v4().simple());
        t.put(&name, "new");
        discard(&p, &v(&[&name])).unwrap();
        let item: Vec<_> = trash::os_limited::list().unwrap().into_iter().filter(|i| i.name.to_string_lossy() == name).collect();
        assert_eq!(item.len(), 1);
        trash::os_limited::purge_all(item).unwrap();
    }

    #[test]
    fn project_inside_a_bigger_repository() {
        let (t, p) = repo();
        first(&t, &p);
        t.put("app/in.txt", "1\n");
        t.put("outside.txt", "1\n");
        let sub = show(&t.0.join("app"));
        assert_eq!(brief(&sub), [("in.txt".to_string(), "untracked", false, 1, 0)]);
        stage(&sub, &["in.txt"]);
        assert_eq!(diff(&sub, "in.txt", true).unwrap().new_text, "1\n");
        commit(&sub, "in").unwrap();
        assert_eq!(brief(&p), [("outside.txt".to_string(), "untracked", false, 1, 0)]);
        t.put(".gitignore", "own/\n");
        t.put("own/x.txt", "1\n");
        let own = show(&t.0.join("own"));
        assert!(!status(&own).unwrap().is_repo, "an ignored folder is not part of the repository around it");
        assert!(worktree_create(&own, &id()).is_err());
    }

    fn id() -> String {
        uuid::Uuid::new_v4().to_string()
    }

    #[test]
    fn worktree_needs_a_repo_with_commits() {
        let t = Temp::project();
        assert!(worktree_create(&show(&t.0), &id()).unwrap_err().contains("isn't tracked"));
        let (_t, p) = repo();
        assert!(worktree_create(&p, &id()).unwrap_err().contains("last commit"));
    }

    #[test]
    fn worktree_create_merge_remove() {
        let (t, p) = repo();
        first(&t, &p);
        let sid = id();
        let w = worktree_create(&p, &sid).unwrap();
        assert_eq!(w.branch, format!("vision/{}", &sid[..8]));
        assert!(Path::new(&w.path).starts_with(trees_dir()) && !w.path.contains(r"\\?\"));
        assert_eq!(worktree_base(&w.path).as_deref(), head_branch(&t.0).as_deref());
        assert!(check_in_project(&Path::new(&w.path).join("new.txt")).is_ok());
        assert_eq!(merge(&sid).unwrap().detail.split(':').next(), Some("Nothing new to merge"));
        std::fs::write(Path::new(&w.path).join("new.txt"), "ai\n").unwrap();
        let l = list(&p).unwrap();
        assert_eq!(l.iter().map(|w| (w.main, w.dirty)).collect::<Vec<_>>(), [(true, 0), (false, 1)]);
        assert_eq!(l[1].session_id.as_deref(), Some(sid.as_str()));
        assert!(remove(&p, &w.path, false).unwrap_err().contains("1 change"));
        t.put("a.txt", "dirty\n");
        assert!(merge(&sid).unwrap_err().contains("a.txt"));
        discard(&p, &v(&["a.txt"])).unwrap();
        let m = merge(&sid).unwrap();
        assert!(m.conflicts.is_empty() && m.detail.starts_with("Merged 1 commit"), "{}", m.detail);
        assert_eq!(std::fs::read_to_string(t.0.join("new.txt")).unwrap(), "ai\n");
        remove(&p, &w.path, false).unwrap();
        assert!(!Path::new(&w.path).exists());
        assert_eq!(list(&p).unwrap().len(), 1);
        assert!(!git(&t.0, &["branch"]).unwrap().text().contains("vision/"));
        assert!(remove(&p, &p, true).is_err(), "never the main folder");
    }

    #[test]
    fn worktree_conflict_aborts_cleanly_and_force_keeps_commits() {
        let (t, p) = repo();
        first(&t, &p);
        let sid = id();
        let w = worktree_create(&p, &sid).unwrap();
        std::fs::write(Path::new(&w.path).join("a.txt"), "theirs\n").unwrap();
        t.put("a.txt", "mine\n");
        stage(&p, &["a.txt"]);
        commit(&p, "mine").unwrap();
        let before = log(&p, 1).unwrap()[0].hash.clone();
        let m = merge(&sid).unwrap();
        assert_eq!(m.conflicts, ["a.txt"]);
        assert_eq!(std::fs::read_to_string(t.0.join("a.txt")).unwrap(), "mine\n");
        assert_eq!(log(&p, 1).unwrap()[0].hash, before);
        assert!(brief(&p).is_empty());
        // a junction inside the copy must not lead the delete outside
        let out = Temp::new();
        let keep = out.put("keep.txt", "k");
        let mut c = Command::new("cmd");
        no_window(&mut c);
        assert!(c.args(["/c", "mklink", "/J"]).arg(Path::new(&w.path).join("j")).arg(&out.0).output().unwrap().status.success());
        std::fs::write(Path::new(&w.path).join("loose.txt"), "x").unwrap();
        remove(&p, &w.path, true).unwrap();
        assert!(keep.exists() && !Path::new(&w.path).exists());
        assert!(git(&t.0, &["branch"]).unwrap().text().contains(&w.branch), "unmerged work stays on its branch");
    }
}
