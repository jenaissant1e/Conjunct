//! Snapshots of the project before each Code turn, kept in our own hidden Git store. The user's own .git is never used.
use crate::store::{self, clip};
use crate::workspace::{blocking, check_in_project, io_reason, is_binary, lock, mtime_ms, no_window, now_ms, plain, show, write_atomic, MAX_TEXT};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const BIG_FILE: u64 = 20 * 1024 * 1024;
const TOO_MANY: usize = 60_000;
const KEEP_PER_SESSION: usize = 100;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub created_at: i64,
    pub label: String,
    pub files_changed: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(flatten)]
    shown: Checkpoint,
    /// The folder that was saved.
    root: String,
    commit: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    pub path: String,
    pub rel: String,
    pub status: String,
    pub staged: bool,
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub old_text: String,
    pub new_text: String,
    pub binary: bool,
    pub mtime: i64,
}

// ---------- records ----------

static RECORDS: Mutex<Option<Vec<Record>>> = Mutex::new(None);
/// One snapshot or restore at a time: they share the store's index.
static BUSY: Mutex<()> = Mutex::new(());

fn home() -> PathBuf {
    paths::data_dir().join("checkpoints")
}

fn records<R>(f: impl FnOnce(&mut Vec<Record>) -> R) -> R {
    f(lock(&RECORDS).get_or_insert_with(|| std::fs::read(home().join("list.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()))
}

fn change_records(f: impl FnOnce(&mut Vec<Record>)) -> Result<(), String> {
    let bytes = records(|l| {
        f(l);
        serde_json::to_vec(l)
    })
    .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(home()).map_err(|e| io_reason(&e))?;
    write_atomic(&home().join("list.json"), &bytes)
}

fn record(id: &str) -> Result<Record, String> {
    records(|l| l.iter().find(|r| r.shown.id == id).cloned()).ok_or_else(|| "That checkpoint no longer exists.".into())
}

/// Called when a chat is deleted.
pub fn forget_session(session: &str) {
    let refs: Vec<Record> = records(|l| l.iter().filter(|r| r.shown.session_id == session).cloned().collect());
    if refs.is_empty() {
        return;
    }
    for r in &refs {
        let _ = Shadow::open(Path::new(&r.root)).and_then(|s| s.git(&["update-ref", "-d", &r.refname()]));
    }
    let _ = change_records(|l| l.retain(|r| r.shown.session_id != session));
}

impl Record {
    fn refname(&self) -> String {
        format!("refs/vision/{}", self.shown.id)
    }
}

// ---------- the hidden store ----------

struct Shadow {
    dir: PathBuf,
    root: PathBuf,
}

struct Ran {
    ok: bool,
    out: Vec<u8>,
    err: String,
}

impl Shadow {
    fn open(root: &Path) -> Result<Shadow, String> {
        let root = root.canonicalize().map(|p| plain(&p)).map_err(|e| format!("Couldn't open {}: {}", show(root), io_reason(&e)))?;
        // Same folder, same store; the name only helps a person looking at it.
        let key = root.to_string_lossy().to_lowercase();
        let hash = key.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
        let name = crate::workspace::safe_stem(&root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), 30);
        let s = Shadow { dir: home().join(format!("{name}-{hash:016x}.git")), root };
        if !s.dir.join("HEAD").is_file() {
            std::fs::create_dir_all(&s.dir).map_err(|e| io_reason(&e))?;
            s.git(&["init", "-q"])?;
            // Bytes in, the same bytes out: no line-ending changes, filters or hooks from the user's setup.
            // Appended in one go: starting Git once per setting takes seconds on a slow PC.
            const CONFIG: &str = "[core]\n\tautocrlf = false\n\tsafecrlf = false\n\tfileMode = false\n\tlongpaths = true\n\tquotePath = false\n\thooksPath = none\n\tpreloadIndex = true\n\tuntrackedCache = true\n\tsymlinks = false\n[commit]\n\tgpgsign = false\n[gc]\n\tauto = 0\n[user]\n\tname = VisionCode\n\temail = local@vision.code\n";
            std::fs::OpenOptions::new().append(true).open(s.dir.join("config")).and_then(|mut f| f.write_all(CONFIG.as_bytes())).map_err(|e| io_reason(&e))?;
            std::fs::create_dir_all(s.dir.join("info")).map_err(|e| io_reason(&e))?;
            // The attributes here beat any .gitattributes in the project.
            std::fs::write(s.dir.join("info").join("attributes"), "* -text -filter -ident -working-tree-encoding\n").map_err(|e| io_reason(&e))?;
        }
        // When the project contains our own data (this app's source folder does), leave that out.
        let own = paths::data_dir().canonicalize().map(|d| plain(&d)).ok().and_then(|d| d.strip_prefix(&s.root).ok().map(|r| format!("/{}/\n", r.to_string_lossy().replace('\\', "/"))));
        if let Some(x) = own.filter(|x| x != "//\n") {
            std::fs::write(s.dir.join("info").join("exclude"), x).map_err(|e| io_reason(&e))?;
        }
        Ok(s)
    }

    fn run(&self, args: &[&str], input: Option<&[u8]>, secs: u64) -> Result<Ran, String> {
        let mut c = Command::new("git");
        for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().to_ascii_uppercase().starts_with("GIT_")) {
            c.env_remove(k);
        }
        c.args(args).current_dir(&self.root).env("GIT_DIR", &self.dir).env("GIT_WORK_TREE", &self.root).env("GIT_INDEX_FILE", self.dir.join("index")).env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "NUL").env("GIT_LITERAL_PATHSPECS", "1").env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0");
        c.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
        no_window(&mut c);
        let mut child = c.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "Git is not installed, so there are no checkpoints.".to_string() } else { io_reason(&e) })?;
        let (stdin, mut stdout, mut stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let input = input.map(<[u8]>::to_vec);
        let feed = std::thread::spawn(move || {
            if let (Some(mut i), Some(b)) = (stdin, input) {
                let _ = i.write_all(&b);
            }
        });
        let out = std::thread::spawn(move || {
            let mut b = vec![];
            let _ = stdout.as_mut().map(|o| o.read_to_end(&mut b));
            b
        });
        let err = std::thread::spawn(move || {
            let mut b = vec![];
            let _ = stderr.as_mut().map(|o| o.read_to_end(&mut b));
            String::from_utf8_lossy(&b).into_owned()
        });
        let until = Instant::now() + Duration::from_secs(secs);
        let status = loop {
            match child.try_wait().map_err(|e| io_reason(&e))? {
                Some(s) => break s,
                None if Instant::now() > until => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(self.dir.join("index.lock"));
                    return Err("Saving a checkpoint took too long for this folder.".into());
                }
                None => std::thread::sleep(Duration::from_millis(4)),
            }
        };
        let _ = feed.join();
        Ok(Ran { ok: status.success(), out: out.join().unwrap_or_default(), err: err.join().unwrap_or_default() })
    }

    fn git(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        self.git_in(args, None)
    }

    fn git_in(&self, args: &[&str], input: Option<&[u8]>) -> Result<Vec<u8>, String> {
        let r = self.run(args, input, 90)?;
        if r.ok { Ok(r.out) } else { Err(format!("The checkpoint store reported a problem: {}", clip(&r.err, 200))) }
    }

    /// Files Git would save, honouring .gitignore, and the repositories inside the project (ending with "/").
    fn files(&self) -> Result<(Vec<String>, Vec<String>), String> {
        let out = self.git(&["ls-files", "-z", "--cached", "--others", "--exclude-standard"])?;
        let all: BTreeSet<String> = String::from_utf8_lossy(&out).split('\0').filter(|s| !s.is_empty()).map(Into::into).collect();
        if all.len() > TOO_MANY {
            return Err(format!("This folder has more than {TOO_MANY} files, so no checkpoint was made."));
        }
        Ok(all.into_iter().partition(|f| !f.ends_with('/')))
    }

    /// Records the folder as it is now and returns the commit.
    fn snapshot(&self) -> Result<String, String> {
        let _ = std::fs::remove_file(self.dir.join("index.lock"));
        // Remembered with the snapshot: ignored files, huge files and repositories inside the project are not
        // saved, so an undo must never treat them as something the AI created.
        let skipped = self.git(&["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])?;
        let mut skipped: Vec<String> = String::from_utf8_lossy(&skipped).split('\0').filter(|s| !s.is_empty()).map(Into::into).collect();
        let (files, nested) = self.files()?;
        skipped.extend(nested);
        let mut list = vec![];
        for f in files {
            let big = std::fs::symlink_metadata(self.root.join(&f)).is_ok_and(|m| m.len() > BIG_FILE);
            if big {
                // It may have been small, and saved, before.
                self.git(&["update-index", "--force-remove", "--", &f])?;
                skipped.push(f);
            } else {
                list.extend_from_slice(f.as_bytes());
                list.push(0);
            }
        }
        if !list.is_empty() {
            // --remove also records files that are gone. A file in use by another program must not stop the rest.
            let r = self.run(&["update-index", "-z", "--add", "--remove", "--stdin"], Some(&list), 90)?;
            if !r.ok {
                for f in list.split(|b| *b == 0).filter(|f| !f.is_empty()) {
                    let _ = self.run(&["update-index", "--add", "--remove", "--", &String::from_utf8_lossy(f)], None, 20)?;
                }
            }
        }
        let tree = text(self.git(&["write-tree"])?);
        let note = serde_json::to_vec(&skipped).map_err(|e| e.to_string())?;
        Ok(text(self.git_in(&["commit-tree", &tree, "-F", "-"], Some(&note))?))
    }

    /// Paths that existed at this snapshot but were not saved in it. Folders end with "/".
    fn skipped(&self, commit: &str) -> Result<Vec<String>, String> {
        let raw = self.git(&["cat-file", "commit", commit])?;
        let body = raw.windows(2).position(|w| w == b"\n\n").map_or(&[][..], |i| &raw[i + 2..]);
        serde_json::from_slice(body).map_err(|_| "That checkpoint is damaged, so it can't be used.".into())
    }

    /// What differs from the checkpoint, leaving out files it never knew the content of.
    fn since(&self, commit: &str, now: &str) -> Result<Vec<(char, String, String)>, String> {
        let skipped = self.skipped(commit)?;
        let unknown = |rel: &str| skipped.iter().any(|s| s == rel || (s.ends_with('/') && rel.starts_with(s.as_str())));
        let mut l = self.compare(commit, now, true)?;
        if l.iter().any(|(k, _, new)| *k == 'R' && unknown(new)) {
            l = self.compare(commit, now, false)?;
        }
        l.retain(|(k, _, new)| *k == 'D' || !unknown(new));
        Ok(l)
    }

    /// (status, old path, new path); the two paths differ only for renames.
    fn compare(&self, from: &str, to: &str, renames: bool) -> Result<Vec<(char, String, String)>, String> {
        let out = self.git(&["diff-tree", "-r", "-z", "--name-status", if renames { "-M" } else { "--no-renames" }, from, to])?;
        let out = String::from_utf8_lossy(&out).into_owned();
        let mut f = out.split('\0').filter(|s| !s.is_empty());
        let mut l = vec![];
        while let (Some(s), Some(a)) = (f.next(), f.next()) {
            let k = s.chars().next().unwrap_or('M');
            let b = if matches!(k, 'R' | 'C') { f.next().unwrap_or(a) } else { a };
            l.push((k, a.to_owned(), b.to_owned()));
        }
        Ok(l)
    }

    fn counts(&self, from: &str, to: &str) -> Result<std::collections::HashMap<String, (u32, u32)>, String> {
        let out = self.git(&["diff-tree", "-r", "-z", "--numstat", "-M", from, to])?;
        let out = String::from_utf8_lossy(&out).into_owned();
        let mut f = out.split('\0');
        let mut m = std::collections::HashMap::new();
        while let Some(line) = f.next().filter(|l| !l.is_empty()) {
            let mut c = line.splitn(3, '\t');
            let n = |x: Option<&str>| x.and_then(|x| x.parse().ok()).unwrap_or(0);
            let (a, r, p) = (n(c.next()), n(c.next()), c.next().unwrap_or_default());
            let path = if p.is_empty() {
                f.next();
                f.next().unwrap_or_default()
            } else {
                p
            };
            m.insert(path.to_owned(), (a, r));
        }
        Ok(m)
    }

    fn blob(&self, commit: &str, rel: &str) -> Result<Option<Vec<u8>>, String> {
        let r = self.run(&["ls-tree", "-z", commit, "--", rel], None, 30)?;
        let line = String::from_utf8_lossy(&r.out).into_owned();
        let Some(id) = line.split('\0').next().and_then(|l| l.split_once('\t')).filter(|(h, p)| *p == rel && h.contains(" blob ")).and_then(|(h, _)| h.split_whitespace().nth(2)) else { return Ok(None) };
        self.git(&["cat-file", "blob", id]).map(Some)
    }

    /// The file's place on disk. Refuses anything that would leave the project, also through a link.
    fn inside(&self, rel: &str) -> Result<PathBuf, String> {
        let refuse = || format!("{rel} is outside the project, so it was left alone.");
        let p = Path::new(rel);
        let fine = !rel.is_empty() && !rel.contains(':') && p.components().all(|c| matches!(c, Component::Normal(n) if !n.eq_ignore_ascii_case(".git")));
        if !fine {
            return Err(refuse());
        }
        let full = self.root.join(p);
        let mut up = full.parent();
        while let Some(d) = up {
            if d == self.root {
                return Ok(full);
            }
            if std::fs::symlink_metadata(d).is_ok() && !d.canonicalize().is_ok_and(|c| plain(&c).starts_with(&self.root)) {
                return Err(refuse());
            }
            up = d.parent();
        }
        Err(refuse())
    }

    /// Puts these files back to `commit`. A file it did not have is removed.
    fn put_back(&self, commit: &str, rels: &[String]) -> Result<(), String> {
        // Check everything first, so a bad path changes nothing.
        let targets = rels.iter().map(|r| self.inside(r).map(|p| (r, p))).collect::<Result<Vec<_>, _>>()?;
        let mut failed = vec![];
        let (mut gone, mut write) = (vec![], vec![]);
        for (rel, path) in targets {
            match self.blob(commit, rel)? {
                Some(b) => write.push((rel, path, b)),
                None => gone.push((rel, path)),
            }
        }
        // Removals first: a new folder may sit where an old file has to return.
        for (rel, path) in gone {
            match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound && path.exists() => failed.push(format!("{rel} ({})", io_reason(&e))),
                _ => self.prune(path.parent()),
            }
        }
        for (rel, path, bytes) in write {
            let r = path.parent().map_or(Ok(()), std::fs::create_dir_all).map_err(|e| io_reason(&e)).and_then(|_| {
                // A link would send the write somewhere else.
                if std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_symlink()) {
                    std::fs::remove_file(&path).map_err(|e| io_reason(&e))?;
                }
                write_atomic(&path, &bytes)
            });
            if let Err(e) = r {
                failed.push(format!("{rel} ({e})"));
            }
        }
        if failed.is_empty() { Ok(()) } else { Err(format!("Some files could not be put back: {}", failed.join(", "))) }
    }

    /// Removes folders left empty, never the project folder itself.
    fn prune(&self, mut dir: Option<&Path>) {
        while let Some(d) = dir.filter(|d| *d != self.root && d.starts_with(&self.root)) {
            if std::fs::remove_dir(d).is_err() {
                return;
            }
            dir = d.parent();
        }
    }
}

fn text(b: Vec<u8>) -> String {
    String::from_utf8_lossy(&b).trim().to_owned()
}

// ---------- around a turn ----------

fn save(session: &str, message: &str, label: &str, root: &Path) -> Result<Checkpoint, String> {
    let s = Shadow::open(root)?;
    let commit = s.snapshot()?;
    let shown = Checkpoint { id: store::new_id(), session_id: session.into(), message_id: message.into(), created_at: now_ms(), label: if label.is_empty() { "Before this message".into() } else { label.into() }, files_changed: 0 };
    let r = Record { shown: shown.clone(), root: show(&s.root), commit };
    s.git(&["update-ref", &r.refname(), &r.commit])?;
    let mut old = vec![];
    change_records(|l| {
        l.push(r);
        let mine: Vec<String> = l.iter().filter(|x| x.shown.session_id == session).map(|x| x.shown.id.clone()).collect();
        if mine.len() > KEEP_PER_SESSION {
            let drop = &mine[..mine.len() - KEEP_PER_SESSION];
            old = l.iter().filter(|x| drop.contains(&x.shown.id)).cloned().collect();
            l.retain(|x| !drop.contains(&x.shown.id));
        }
    })?;
    for r in old {
        let _ = s.git(&["update-ref", "-d", &r.refname()]);
    }
    Ok(shown)
}

/// Snapshot before a Code turn. None (with a note in the log) when that isn't possible: a chat must never wait on it.
pub fn before_turn(session: &str, message: &str, label: &str, root: &Path) -> Option<String> {
    let _one = lock(&BUSY);
    save(session, message, label, root).inspect_err(|e| eprintln!("checkpoint: {e}")).ok().map(|c| c.id)
}

/// Counts what the turn changed. A turn that changed nothing leaves no checkpoint behind.
pub fn after_turn(id: &str) {
    let _one = lock(&BUSY);
    let done = || -> Result<(), String> {
        let r = record(id)?;
        let s = Shadow::open(Path::new(&r.root))?;
        let now = s.snapshot()?;
        let n = s.since(&r.commit, &now)?.len() as u32;
        if n == 0 {
            let _ = s.git(&["update-ref", "-d", &r.refname()]);
        }
        change_records(|l| {
            if n == 0 {
                l.retain(|x| x.shown.id != id);
            } else if let Some(x) = l.iter_mut().find(|x| x.shown.id == id) {
                x.shown.files_changed = n;
            }
        })
    };
    if let Err(e) = done() {
        eprintln!("checkpoint: {e}");
    }
}

/// The record and its folder, once we know the folder is still one the user opened.
fn opened(id: &str) -> Result<(Record, Shadow), String> {
    let r = record(id)?;
    let root = check_in_project(Path::new(&r.root))?;
    Ok((r, Shadow::open(&root)?))
}

fn changes(r: &Record, s: &Shadow) -> Result<Vec<Changed>, String> {
    let now = s.snapshot()?;
    let counts = s.counts(&r.commit, &now)?;
    Ok(s.since(&r.commit, &now)?
        .into_iter()
        .map(|(k, _, rel)| {
            let (added, removed) = counts.get(&rel).copied().unwrap_or_default();
            let status = match k {
                'A' | 'C' => "added",
                'D' => "deleted",
                'R' => "renamed",
                _ => "modified",
            };
            Changed { path: show(&s.root.join(rel.replace('/', "\\"))), rel, status: status.into(), staged: false, added, removed }
        })
        .collect())
}

/// The old name of a file that was renamed since the checkpoint.
fn old_name(r: &Record, s: &Shadow, now: &str, rel: &str) -> Result<Option<String>, String> {
    Ok(s.since(&r.commit, now)?.into_iter().find(|(k, _, new)| *k == 'R' && new == rel).map(|x| x.1))
}

fn diff(r: &Record, s: &Shadow, rel: &str) -> Result<FileDiff, String> {
    let rel = rel.replace('\\', "/");
    let path = s.inside(&rel)?;
    let mut old = s.blob(&r.commit, &rel)?;
    if old.is_none() {
        let now = s.snapshot()?;
        if let Some(from) = old_name(r, s, &now, &rel)? {
            old = s.blob(&r.commit, &from)?;
        }
    }
    let old = old.unwrap_or_default();
    let meta = std::fs::symlink_metadata(&path).ok().filter(|m| m.is_file());
    let mtime = meta.as_ref().map_or(0, mtime_ms);
    let size = meta.as_ref().map_or(0, |m| m.len());
    if size > MAX_TEXT || old.len() as u64 > MAX_TEXT {
        return Err(format!("{rel} is larger than 2 MB, so its changes can't be shown here."));
    }
    let new = if meta.is_some() { std::fs::read(&path).map_err(|e| format!("Couldn't read {rel}: {}", io_reason(&e)))? } else { vec![] };
    if is_binary(&old) || is_binary(&new) {
        return Ok(FileDiff { old_text: String::new(), new_text: String::new(), binary: true, mtime });
    }
    let t = |b: Vec<u8>| String::from_utf8_lossy(&b).into_owned();
    Ok(FileDiff { old_text: t(old), new_text: t(new), binary: false, mtime })
}

fn restore(r: &Record, s: &Shadow, only: Option<&[String]>) -> Result<Checkpoint, String> {
    let wanted: Option<Vec<String>> = match only {
        None => None,
        Some([]) => return Err("Pick at least one file.".into()),
        Some(l) => Some(l.iter().map(|r| r.replace('\\', "/")).map(|r| s.inside(&r).map(|_| r)).collect::<Result<_, _>>()?),
    };
    let what = match &wanted {
        None => "Before undo".to_string(),
        Some(l) if l.len() == 1 => format!("Before undoing {}", l[0]),
        Some(l) => format!("Before undoing {} files", l.len()),
    };
    let safety = save(&r.shown.session_id, &r.shown.message_id, &what, &s.root)?;
    let now = record(&safety.id)?.commit;
    let mut rels = BTreeSet::new();
    for (k, old, new) in s.since(&r.commit, &now)? {
        // Undoing a rename means bringing the old name back and removing the new one.
        let hit = wanted.as_ref().is_none_or(|w| w.contains(&new) || w.contains(&old));
        if hit {
            rels.insert(new);
            if k == 'R' {
                rels.insert(old);
            }
        }
    }
    let rels: Vec<String> = rels.into_iter().collect();
    let done = s.put_back(&r.commit, &rels);
    let n = rels.len() as u32;
    change_records(|l| {
        if let Some(x) = l.iter_mut().find(|x| x.shown.id == safety.id) {
            x.shown.files_changed = n;
        }
    })?;
    done?;
    Ok(Checkpoint { files_changed: n, ..safety })
}

// ---------- commands ----------

#[tauri::command]
pub async fn checkpoint_list(session_id: String) -> Result<Vec<Checkpoint>, String> {
    blocking(move || {
        let mut l: Vec<Checkpoint> = records(|l| l.iter().filter(|r| r.shown.session_id == session_id).map(|r| r.shown.clone()).collect());
        l.sort_by_key(|c| std::cmp::Reverse(c.created_at));
        Ok(l)
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_changes(id: String) -> Result<Vec<Changed>, String> {
    blocking(move || {
        let _one = lock(&BUSY);
        let (r, s) = opened(&id)?;
        changes(&r, &s)
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_diff(id: String, rel: String) -> Result<FileDiff, String> {
    blocking(move || {
        let _one = lock(&BUSY);
        let (r, s) = opened(&id)?;
        diff(&r, &s, &rel)
    })
    .await
}

fn undo(id: &str, only: Option<&[String]>) -> Result<Checkpoint, String> {
    let _one = lock(&BUSY);
    let (r, s) = opened(id)?;
    if crate::engine::live_message(&r.shown.session_id).is_some() {
        return Err("The AI is still working in this folder. Stop it first, then undo.".into());
    }
    restore(&r, &s, only)
}

#[tauri::command]
pub async fn checkpoint_restore(id: String) -> Result<Checkpoint, String> {
    blocking(move || undo(&id, None)).await
}

#[tauri::command]
pub async fn checkpoint_restore_files(id: String, rels: Vec<String>) -> Result<Checkpoint, String> {
    blocking(move || undo(&id, Some(&rels))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn project() -> (Temp, PathBuf) {
        crate::engine::test_data_dir();
        let base = std::env::temp_dir().join(format!("vc-cp-{}", store::new_id()));
        let p = base.join("proj");
        std::fs::create_dir_all(p.join("src")).unwrap();
        (Temp(base), p)
    }
    fn put(p: &Path, rel: &str, t: &str) {
        std::fs::create_dir_all(p.join(rel).parent().unwrap()).unwrap();
        std::fs::write(p.join(rel), t).unwrap();
    }
    fn get(p: &Path, rel: &str) -> Option<String> {
        std::fs::read_to_string(p.join(rel)).ok()
    }

    /// The state before the turn, then everything an AI might do to it.
    fn turn(p: &Path) -> (Record, Shadow) {
        let _one = lock(&BUSY);
        put(p, ".gitignore", "secret.txt\nnode_modules\n");
        put(p, "src/a.txt", "one\r\ntwo\r\n");
        put(p, "gone.txt", "please keep me\n");
        put(p, "old name.txt", "line 1\nline 2\nline 3\nline 4 é\n");
        put(p, "same.txt", "same\n");
        put(p, "secret.txt", "mine");
        let c = save("s1", "m1", "do it", p).unwrap();
        put(p, "src/a.txt", "one\r\nTWO\r\nthree\r\n");
        put(p, "new/deep/b.txt", "new\n");
        std::fs::remove_file(p.join("gone.txt")).unwrap();
        std::fs::rename(p.join("old name.txt"), p.join("src/new name.txt")).unwrap();
        put(p, "secret.txt", "mine, edited");
        (record(&c.id).unwrap(), Shadow::open(p).unwrap())
    }

    #[test]
    fn lists_shows_and_restores_everything() {
        let (_t, p) = project();
        let (r, s) = turn(&p);
        let _one = lock(&BUSY);
        let mut l: Vec<(String, String, u32, u32)> = changes(&r, &s).unwrap().into_iter().map(|c| (c.rel, c.status, c.added, c.removed)).collect();
        l.sort();
        let want = |a: &str, b: &str, x, y| (a.to_string(), b.to_string(), x, y);
        assert_eq!(l, [want("gone.txt", "deleted", 0, 1), want("new/deep/b.txt", "added", 1, 0), want("src/a.txt", "modified", 2, 1), want("src/new name.txt", "renamed", 0, 0)]);

        let d = diff(&r, &s, "src/a.txt").unwrap();
        assert_eq!((d.old_text.as_str(), d.new_text.as_str(), d.binary, d.mtime > 0), ("one\r\ntwo\r\n", "one\r\nTWO\r\nthree\r\n", false, true));
        let d = diff(&r, &s, "gone.txt").unwrap();
        assert_eq!((d.old_text.as_str(), d.new_text.as_str(), d.mtime), ("please keep me\n", "", 0));
        assert_eq!(diff(&r, &s, "new\\deep\\b.txt").unwrap().old_text, "");
        let d = diff(&r, &s, "src/new name.txt").unwrap();
        assert!(d.old_text == d.new_text && d.old_text.contains('é'));

        let safety = restore(&r, &s, None).unwrap();
        assert_eq!(safety.files_changed, 5);
        assert_eq!(get(&p, "src/a.txt").as_deref(), Some("one\r\ntwo\r\n"));
        assert_eq!(get(&p, "gone.txt").as_deref(), Some("please keep me\n"));
        assert!(get(&p, "old name.txt").is_some() && get(&p, "src/new name.txt").is_none());
        assert!(!p.join("new").exists());
        assert_eq!(get(&p, "secret.txt").as_deref(), Some("mine, edited"), "ignored files are never touched");
        assert!(changes(&r, &s).unwrap().is_empty());

        // The undo itself can be undone.
        restore(&record(&safety.id).unwrap(), &s, None).unwrap();
        assert_eq!(get(&p, "src/a.txt").as_deref(), Some("one\r\nTWO\r\nthree\r\n"));
        assert!(get(&p, "new/deep/b.txt").is_some() && get(&p, "gone.txt").is_none() && get(&p, "src/new name.txt").is_some() && get(&p, "old name.txt").is_none());
        assert!(!p.join(".git").exists());
    }

    #[test]
    fn files_that_were_ignored_before_are_never_deleted() {
        let (_t, p) = project();
        put(&p, "node_modules/x/i.js", "theirs");
        let (r, s) = turn(&p);
        let _one = lock(&BUSY);
        // The AI stops ignoring them: they look new, but they are the user's.
        put(&p, ".gitignore", "");
        assert!(changes(&r, &s).unwrap().iter().all(|c| c.rel != "secret.txt" && !c.rel.starts_with("node_modules")));
        restore(&r, &s, None).unwrap();
        assert!(get(&p, "secret.txt").is_some() && get(&p, "node_modules/x/i.js").is_some());
        assert!(get(&p, ".gitignore").unwrap().contains("secret"));
    }

    #[test]
    fn restores_only_the_chosen_files() {
        let (_t, p) = project();
        let (r, s) = turn(&p);
        let _one = lock(&BUSY);
        let go = |l: &[&str]| restore(&r, &s, Some(&l.iter().map(|x| x.to_string()).collect::<Vec<_>>()));
        go(&["src/a.txt", "gone.txt"]).unwrap();
        assert_eq!(get(&p, "src/a.txt").as_deref(), Some("one\r\ntwo\r\n"));
        assert!(get(&p, "gone.txt").is_some() && get(&p, "new/deep/b.txt").is_some() && get(&p, "src/new name.txt").is_some());
        go(&["new/deep/b.txt"]).unwrap();
        assert!(!p.join("new").exists());
        go(&["src/new name.txt"]).unwrap();
        assert!(get(&p, "old name.txt").is_some() && get(&p, "src/new name.txt").is_none());
    }

    #[test]
    fn never_leaves_the_project() {
        let (t, p) = project();
        std::fs::write(t.0.join("outside.txt"), "safe").unwrap();
        let (r, s) = turn(&p);
        let _one = lock(&BUSY);
        let abs = show(&t.0.join("outside.txt"));
        for bad in ["../outside.txt", "..\\outside.txt", "src/../../outside.txt", abs.as_str(), "/outside.txt", "", ".git/config", "a.txt:stream"] {
            // One bad path stops the whole request before anything changes.
            assert!(restore(&r, &s, Some(&["src/a.txt".into(), bad.into()])).is_err(), "{bad}");
            assert!(diff(&r, &s, bad).is_err(), "{bad}");
        }
        assert!(restore(&r, &s, Some(&[])).is_err());
        assert_eq!(std::fs::read_to_string(t.0.join("outside.txt")).unwrap(), "safe");
        assert_eq!(get(&p, "src/a.txt").as_deref(), Some("one\r\nTWO\r\nthree\r\n"));
        // A folder swapped for a link to somewhere else.
        let elsewhere = t.0.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("x.txt"), "safe").unwrap();
        let mut c = Command::new("cmd");
        c.args(["/c", "mklink", "/J"]).arg(p.join("link")).arg(&elsewhere);
        no_window(&mut c);
        if c.output().is_ok_and(|o| o.status.success()) {
            assert!(s.inside("link/x.txt").is_err());
        }
    }

    #[test]
    fn a_repository_of_the_users_is_left_alone() {
        let (_t, p) = project();
        let git = |a: &[&str]| {
            let mut c = Command::new("git");
            c.args(a).current_dir(&p);
            no_window(&mut c);
            String::from_utf8_lossy(&c.output().unwrap().stdout).into_owned()
        };
        put(&p, "a.txt", "1");
        git(&["init", "-q"]);
        git(&["add", "a.txt"]);
        let before = (git(&["status", "--porcelain"]), std::fs::read(p.join(".git/index")).unwrap());
        let (r, s) = turn(&p);
        let _one = lock(&BUSY);
        assert!(changes(&r, &s).unwrap().iter().all(|c| !c.rel.starts_with(".git/")));
        restore(&r, &s, None).unwrap();
        assert_eq!(std::fs::read(p.join(".git/index")).unwrap(), before.1);
        assert!(before.0.contains("A  a.txt"));
    }

    #[test]
    fn huge_files_are_skipped_and_empty_turns_leave_nothing() {
        let (_t, p) = project();
        put(&p, "a.txt", "1");
        std::fs::File::create(p.join("big.bin")).unwrap().set_len(BIG_FILE + 1).unwrap();
        let id = before_turn("s-empty", "m", "x", &p).unwrap();
        after_turn(&id);
        assert!(record(&id).is_err());
        let id = before_turn("s-empty", "m", "x", &p).unwrap();
        put(&p, "a.txt", "2");
        after_turn(&id);
        let r = record(&id).unwrap();
        assert_eq!(r.shown.files_changed, 1);
        let s = Shadow::open(&p).unwrap();
        assert!(s.blob(&r.commit, "big.bin").unwrap().is_none());
        forget_session("s-empty");
        assert!(record(&id).is_err());
    }
}
