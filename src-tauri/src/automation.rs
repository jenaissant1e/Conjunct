//! Automations: prompts that run on a schedule, at launch or when files change, while Conjunct is open or in the tray.
use crate::engine::{self, cancel_turn, live_message, pending_permission, start_turn, wait_turn};
use crate::store::{self, Access, Space};
use crate::workspace::{blocking, check_in_project, debounced, io_reason, lock, now_ms, show, write_atomic};
use crate::{git, paths};
use chrono::{Datelike, Local, NaiveDate, NaiveTime, TimeDelta, TimeZone};
use ignore::gitignore::Gitignore;
use ignore::overrides::{Override, OverrideBuilder};
use notify::Watcher;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{watch, Semaphore};

const MINUTE: i64 = 60_000;
const TICK: Duration = Duration::from_secs(2);
/// A time this long past was missed (the app was closed or the PC asleep), not just a little late.
const LATE: i64 = 2 * MINUTE;
const MAX_FAILURES: u32 = 3;
/// Runs at the same time, over all automations. Others wait their turn.
const MAX_RUNNING: usize = 2;
const KEEP_EACH: usize = 100;
const KEEP_ALL: usize = 1000;
/// Files must be quiet this long before a run; a folder that never goes quiet runs after `BUSY`.
const QUIET: Duration = Duration::from_secs(30);
const BUSY: Duration = Duration::from_secs(300);
/// File events arrive a moment after the edit.
const ECHO: Duration = Duration::from_secs(4);

// ---------- types (mirror src/lib/types.ts) ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Trigger {
    Once { at: i64 },
    Interval { every_minutes: i64 },
    /// 0 = Sunday, "HH:MM" on this PC's clock.
    Weekly { days: Vec<u32>, time: String },
    Files { glob: String },
    Startup,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub trigger: Trigger,
    pub enabled: bool,
    pub space: Space,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub model_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default)]
    pub access: Access,
    #[serde(default = "yes")]
    pub worktree: bool,
    #[serde(default)]
    pub same_session: bool,
    #[serde(default)]
    pub catch_up: bool,
    #[serde(default = "quarter")]
    pub max_minutes: u32,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_run_at: Option<i64>,
    /// Filled in from the history when it is sent to the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run: Option<Run>,
}

fn yes() -> bool {
    true
}
fn quarter() -> u32 {
    15
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Running,
    Waiting,
    Done,
    Error,
    Cancelled,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub automation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    pub status: Status,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl Run {
    fn active(&self) -> bool {
        matches!(self.status, Status::Running | Status::Waiting)
    }
}

/// An automation plus what only the scheduler needs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    #[serde(flatten)]
    a: Automation,
    /// Failures in a row.
    #[serde(default)]
    failures: u32,
    /// The one session of a `sameSession` automation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<String>,
    /// The last planned time that was handled, so a clock set back a little can't repeat it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    handled: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
struct Data {
    list: Vec<Stored>,
    /// Newest first.
    runs: Vec<Run>,
}

// ---------- times ----------

fn clock(time: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(time, "%H:%M").ok()
}

/// A local time as a moment. An hour skipped by daylight saving moves on by an hour; one that comes twice means the first.
fn moment<Z: TimeZone>(tz: &Z, day: NaiveDate, time: NaiveTime) -> Option<i64> {
    let local = day.and_time(time);
    (0..3).find_map(|h| tz.from_local_datetime(&(local + TimeDelta::hours(h))).earliest()).map(|t| t.timestamp_millis())
}

/// The first planned time after `now`.
fn next_after<Z: TimeZone>(tz: &Z, t: &Trigger, now: i64) -> Option<i64> {
    match t {
        Trigger::Once { at } => (*at > now).then_some(*at),
        Trigger::Interval { every_minutes } => Some(now + every_minutes.max(&5) * MINUTE),
        Trigger::Weekly { days, time } => {
            let (time, today) = (clock(time)?, tz.timestamp_millis_opt(now).earliest()?.date_naive());
            (0..9).filter_map(|i| today.checked_add_signed(TimeDelta::days(i))).filter(|d| days.contains(&d.weekday().num_days_from_sunday())).filter_map(|d| moment(tz, d, time)).find(|t| *t > now)
        }
        _ => None,
    }
}

/// The planned time as it should be now: follows a changed clock, time zone or daylight saving. A time that has come stays.
fn keep<Z: TimeZone>(tz: &Z, t: &Trigger, due: Option<i64>, handled: Option<i64>, now: i64) -> Option<i64> {
    if due.is_some_and(|d| d <= now) {
        return due;
    }
    match t {
        Trigger::Once { at } => Some(*at),
        Trigger::Interval { .. } => due.min(next_after(tz, t, now)).or_else(|| next_after(tz, t, now)),
        _ => {
            let next = next_after(tz, t, now)?;
            match handled {
                Some(h) if next <= h && h - now < 60 * MINUTE => next_after(tz, t, h),
                _ => Some(next),
            }
        }
    }
}

/// The time after a planned one was handled. An interval keeps its rhythm, however many times were missed.
fn follow<Z: TimeZone>(tz: &Z, t: &Trigger, due: i64, now: i64) -> Option<i64> {
    match t {
        Trigger::Once { .. } => None,
        Trigger::Interval { every_minutes } => {
            let every = every_minutes.max(&5) * MINUTE;
            Some(due + ((now - due).max(0) / every + 1) * every)
        }
        _ => next_after(tz, t, now.max(due)),
    }
}

fn upcoming<Z: TimeZone>(tz: &Z, t: &Trigger, now: i64) -> Vec<i64> {
    std::iter::successors(next_after(tz, t, now), |x| next_after(tz, t, *x)).take(5).collect()
}

fn said<Z: TimeZone>(tz: &Z, t: i64, now: i64) -> String
where
    Z::Offset: std::fmt::Display,
{
    match (tz.timestamp_millis_opt(t).earliest(), tz.timestamp_millis_opt(now).earliest()) {
        (Some(t), Some(n)) if t.date_naive() == n.date_naive() => t.format("%H:%M").to_string(),
        (Some(t), _) => t.format("%a %-d %b, %H:%M").to_string(),
        _ => String::new(),
    }
}

// ---------- what happens to the list and the history (no clock, no disk) ----------

/// Starts a run, or records why it can't start. One run at a time per automation.
fn open_run(d: &mut Data, id: &str, reason: String, skip: Option<String>, now: i64) -> Run {
    let skip = skip.or_else(|| d.runs.iter().any(|r| r.automation_id == id && r.active()).then(|| "The last run was still going.".into()));
    let run = Run {
        id: store::new_id(),
        automation_id: id.into(),
        session_id: None,
        started_at: now,
        ended_at: skip.as_ref().map(|_| now),
        status: if skip.is_some() { Status::Skipped } else { Status::Running },
        reason,
        detail: skip,
    };
    d.runs.insert(0, run.clone());
    trim(&mut d.runs);
    run
}

fn trim(runs: &mut Vec<Run>) {
    let (mut each, mut all) = (HashMap::<String, usize>::new(), 0);
    runs.retain(|r| {
        let n = each.entry(r.automation_id.clone()).or_default();
        *n += 1;
        all += 1;
        r.active() || (*n <= KEEP_EACH && all <= KEEP_ALL)
    });
}

/// Handles every planned time that has come. Returns the runs to start.
fn due<Z: TimeZone>(tz: &Z, d: &mut Data, now: i64) -> Vec<(Stored, Run)>
where
    Z::Offset: std::fmt::Display,
{
    let mut start = vec![];
    for i in 0..d.list.len() {
        let s = &mut d.list[i];
        if !s.a.enabled {
            continue;
        }
        s.a.next_run_at = keep(tz, &s.a.trigger, s.a.next_run_at, s.handled, now);
        let Some(at) = s.a.next_run_at.filter(|t| *t <= now) else { continue };
        s.a.next_run_at = follow(tz, &s.a.trigger, at, now);
        s.handled = Some(at);
        if matches!(s.a.trigger, Trigger::Once { .. }) {
            s.a.enabled = false;
        }
        let (missed, s) = (now - at > LATE, s.clone());
        let reason = if missed && s.a.catch_up { format!("Missed at {}, so it ran late", said(tz, at, now)) } else { format!("Scheduled for {}", said(tz, at, now)) };
        let skip = (missed && !s.a.catch_up).then(|| "Conjunct was closed or the PC was asleep at that time.".to_string());
        let run = open_run(d, &s.a.id, reason, skip, now);
        if run.active() {
            start.push((s, run));
        }
    }
    start
}

fn close_run(d: &mut Data, run_id: &str, status: Status, detail: String, now: i64) {
    let Some(r) = d.runs.iter_mut().find(|r| r.id == run_id) else { return };
    (r.status, r.ended_at, r.detail) = (status, Some(now), Some(detail).filter(|t| !t.is_empty()));
    let Some(s) = d.list.iter_mut().find(|s| s.a.id == r.automation_id) else { return };
    match status {
        Status::Done => s.failures = 0,
        Status::Error => {
            s.failures += 1;
            if s.failures >= MAX_FAILURES && s.a.enabled {
                s.a.enabled = false;
                s.a.next_run_at = None;
                r.detail = Some(format!("{} This automation was switched off after {MAX_FAILURES} failures in a row.", r.detail.as_deref().unwrap_or_default()).trim().into());
            }
        }
        _ => {}
    }
}

fn shown(d: &Data, s: &Stored) -> Automation {
    let mine = || d.runs.iter().filter(|r| r.automation_id == s.a.id);
    Automation { last_run: mine().find(|r| r.active()).or_else(|| mine().next()).cloned(), next_run_at: s.a.next_run_at.filter(|_| s.a.enabled), ..s.a.clone() }
}

/// Fixes what can be fixed and refuses the rest. Checks no files.
fn tidy(mut a: Automation, now: i64) -> Result<Automation, String> {
    a.name = store::clip(&a.name, 80);
    if a.name.is_empty() {
        return Err("Give the automation a name.".into());
    }
    if a.prompt.trim().is_empty() {
        return Err("Write what the AI should do.".into());
    }
    if a.prompt.chars().count() > 20_000 {
        return Err("The instructions are too long. Use at most 20,000 characters.".into());
    }
    if a.model_key.trim().is_empty() {
        return Err("Choose an AI.".into());
    }
    a.max_minutes = a.max_minutes.clamp(1, 240);
    if a.space == Space::Chat {
        // Chat never gets files, whatever arrives here.
        (a.project, a.worktree, a.access) = (None, false, Access::Read);
    } else if a.project.as_deref().is_none_or(|p| p.trim().is_empty()) {
        return Err("Choose a project folder.".into());
    }
    match &mut a.trigger {
        Trigger::Once { at } if a.enabled && *at <= now => return Err("That time has already passed. Pick a later one.".into()),
        Trigger::Interval { every_minutes } if !(5..=43_200).contains(every_minutes) => return Err("Repeat every 5 minutes at the soonest and every 30 days at the latest.".into()),
        Trigger::Weekly { days, time } => {
            days.retain(|d| *d < 7);
            days.sort_unstable();
            days.dedup();
            if days.is_empty() {
                return Err("Choose at least one day.".into());
            }
            clock(time).ok_or("Enter a time such as 08:30.")?;
        }
        Trigger::Files { glob } => {
            if a.space == Space::Chat {
                return Err("Chat can't see files, so a file change can't start it. Choose Code or another start.".into());
            }
            *glob = glob.trim().replace('\\', "/");
            if glob.is_empty() || glob.starts_with('!') || glob.contains(':') {
                return Err("Enter which files to watch inside the project, such as src/**/*.ts or *.md.".into());
            }
            pattern(Path::new("."), glob)?;
        }
        _ => {}
    }
    Ok(a)
}

/// Puts a checked automation in the list.
fn put<Z: TimeZone>(tz: &Z, d: &mut Data, mut a: Automation, now: i64) -> Result<Automation, String> {
    a.last_run = None;
    let old = if a.id.is_empty() { None } else { Some(d.list.iter().position(|s| s.a.id == a.id).ok_or("That automation no longer exists.")?) };
    let s = match old {
        None => {
            (a.id, a.created_at) = (store::new_id(), now);
            a.next_run_at = next_after(tz, &a.trigger, now).filter(|_| a.enabled);
            Stored { a, failures: 0, session: None, handled: None }
        }
        Some(i) => {
            let o = &d.list[i];
            let restart = o.a.trigger != a.trigger || !o.a.enabled;
            a.created_at = o.a.created_at;
            a.next_run_at = if !a.enabled { None } else if restart { next_after(tz, &a.trigger, now) } else { o.a.next_run_at };
            // Another place or mode is a new conversation; the old one keeps its own rights.
            let same = a.same_session && o.a.space == a.space && o.a.project == a.project && o.a.access == a.access && o.a.worktree == a.worktree;
            Stored { session: o.session.clone().filter(|_| same), failures: 0, handled: o.handled.filter(|_| !restart), a }
        }
    };
    let out = shown(d, &s);
    match old {
        Some(i) => d.list[i] = s,
        None => d.list.insert(0, s),
    }
    Ok(out)
}

// ---------- files that start a run ----------

/// Folders that tools fill by themselves.
const SKIP: [&str; 16] = [".git", "node_modules", "target", "dist", "build", "out", "bin", "obj", ".next", ".nuxt", ".cache", ".turbo", ".venv", "__pycache__", "coverage", ".vs"];

fn pattern(root: &Path, glob: &str) -> Result<Override, String> {
    let bad = |_| format!("\"{glob}\" is not a pattern Conjunct can use. Try src/**/*.ts or *.md.");
    let mut b = OverrideBuilder::new(root);
    b.case_insensitive(true).map_err(bad)?.add(glob).map_err(bad)?;
    b.build().map_err(bad)
}

/// The path inside the project when this change counts.
fn counts(root: &Path, glob: &Override, ignored: &Gitignore, data: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let name = rel.file_name()?.to_string_lossy().to_lowercase();
    let made = rel.parent()?.components().any(|c| SKIP.contains(&c.as_os_str().to_string_lossy().to_lowercase().as_str()));
    if made || SKIP.contains(&name.as_str()) || path.starts_with(data) || name.ends_with('~') || name.ends_with(".tmp") || name.ends_with(".swp") {
        return None;
    }
    if ignored.matched_path_or_any_parents(rel, false).is_ignore() || !glob.matched(rel, false).is_whitelist() || path.is_dir() {
        return None;
    }
    Some(rel.to_string_lossy().replace('\\', "/"))
}

struct Changes {
    first: Duration,
    last: Duration,
    paths: BTreeSet<String>,
}

/// Collects changes per automation until its files have been quiet. Times are measured from any fixed moment.
#[derive(Default)]
struct Waiting(HashMap<String, Changes>);

impl Waiting {
    fn add(&mut self, id: &str, path: String, now: Duration) {
        let c = self.0.entry(id.into()).or_insert_with(|| Changes { first: now, last: now, paths: BTreeSet::new() });
        c.last = now;
        c.paths.insert(path);
    }
    /// (automation, reason) for everything that is ready.
    fn take(&mut self, now: Duration) -> Vec<(String, String)> {
        let ready: Vec<String> = self.0.iter().filter(|(_, c)| now.saturating_sub(c.last) >= QUIET || now.saturating_sub(c.first) >= BUSY).map(|(id, _)| id.clone()).collect();
        ready.into_iter().filter_map(|id| self.0.remove(&id).map(|c| (id, c))).map(|(id, c)| {
            let first = c.paths.first().cloned().unwrap_or_default();
            (id, match c.paths.len() { 0 | 1 => format!("{first} changed"), 2 => format!("{first} and 1 more file changed"), n => format!("{first} and {} more files changed", n - 1) })
        }).collect()
    }
}

static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);
static WATCHERS: Mutex<Option<HashMap<PathBuf, notify::RecommendedWatcher>>> = Mutex::new(None);
/// Projects a run is changing directly, by run, and when that ended.
static EDITING: Mutex<Vec<(String, PathBuf, Option<Instant>)>> = Mutex::new(vec![]);

/// Time since the first call; unlike the clock it can't be set.
fn uptime() -> Duration {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed()
}

/// Edits made by an automation never start one, so two automations can't keep each other going.
fn being_edited(project: &Path) -> bool {
    let mut l = lock(&EDITING);
    l.retain(|(_, _, end)| end.is_none_or(|e| e.elapsed() < ECHO));
    l.iter().any(|(_, p, _)| p == project)
}

struct Editing(String);
impl Editing {
    fn start(run: &str, project: &str) -> Self {
        lock(&EDITING).push((run.into(), project.into(), None));
        Editing(run.into())
    }
}
impl Drop for Editing {
    fn drop(&mut self) {
        for e in lock(&EDITING).iter_mut().filter(|e| e.0 == self.0) {
            e.2 = Some(Instant::now());
        }
    }
}

fn changed(project: &Path, paths: &BTreeSet<PathBuf>) {
    if being_edited(project) {
        return;
    }
    let watching = read(|d| d.list.iter().filter(|s| s.a.enabled && s.a.project.as_deref().is_some_and(|p| Path::new(p) == project)).filter_map(|s| if let Trigger::Files { glob } = &s.a.trigger { Some((s.a.id.clone(), glob.clone())) } else { None }).collect::<Vec<_>>()).unwrap_or_default();
    let (ignored, data) = (Gitignore::new(project.join(".gitignore")).0, paths::data_dir());
    for (id, glob) in watching {
        let Ok(glob) = pattern(project, &glob) else { continue };
        for p in paths.iter().filter_map(|p| counts(project, &glob, &ignored, &data, p)) {
            lock(&WAITING).get_or_insert_with(Default::default).add(&id, p, uptime());
        }
    }
}

/// Watches exactly the projects that need it. A folder that comes back is watched again.
fn sync_watchers() {
    let want: HashSet<PathBuf> = read(|d| d.list.iter().filter(|s| s.a.enabled && matches!(s.a.trigger, Trigger::Files { .. })).filter_map(|s| s.a.project.as_ref().map(PathBuf::from)).collect()).unwrap_or_default();
    let mut g = lock(&WATCHERS);
    let have = g.get_or_insert_with(Default::default);
    have.retain(|p, _| want.contains(p) && p.is_dir());
    for p in want {
        if have.contains_key(&p) || !p.is_dir() {
            continue;
        }
        let project = p.clone();
        let made = debounced(move |set| changed(&project, &set)).and_then(|mut w| w.watch(&p, notify::RecursiveMode::Recursive).map(|_| w).map_err(|e| e.to_string()));
        match made {
            Ok(w) => {
                have.insert(p, w);
            }
            Err(e) => eprintln!("automation: couldn't watch {}: {e}", show(&p)),
        }
    }
}

// ---------- disk ----------

struct State {
    data: Data,
    /// What each file holds now, so only real changes are written.
    saved: [Vec<u8>; 2],
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static APP: OnceLock<AppHandle> = OnceLock::new();

const FILES: [&str; 2] = ["automations.json", "automation-runs.json"];

/// Entries that can be read. A damaged file is kept in "damaged"; one bad entry doesn't cost the others.
fn read_list<T: serde::de::DeserializeOwned>(dir: &Path, name: &str) -> Result<Vec<T>, String> {
    let path = dir.join(name);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        // Don't go on with an empty list: the next save would wipe a good file.
        Err(e) => return Err(format!("Couldn't read your automations: {}", io_reason(&e))),
    };
    let all = serde_json::from_slice::<Vec<Value>>(&bytes);
    let good: Vec<T> = all.iter().flatten().filter_map(|v| serde_json::from_value(v.clone()).ok()).collect();
    if all.map_or(true, |l| l.len() != good.len()) {
        let keep = dir.join("damaged");
        let _ = std::fs::create_dir_all(&keep);
        let _ = std::fs::write(keep.join(format!("{}-{name}", now_ms())), &bytes);
        eprintln!("automation: {name} was damaged; a copy is in {}", keep.display());
    }
    Ok(good)
}

fn load(dir: &Path, now: i64) -> Result<Data, String> {
    let mut d = Data { list: read_list(dir, FILES[0])?, runs: read_list(dir, FILES[1])? };
    for r in d.runs.iter_mut().filter(|r| r.active()) {
        (r.status, r.ended_at, r.detail) = (Status::Error, Some(now), Some("Conjunct closed before this run finished.".into()));
    }
    trim(&mut d.runs);
    Ok(d)
}

fn save(dir: &Path, d: &Data, saved: &mut [Vec<u8>; 2]) -> Result<(), String> {
    let now = [serde_json::to_vec_pretty(&d.list), serde_json::to_vec(&d.runs)];
    for (i, bytes) in now.into_iter().enumerate() {
        let bytes = bytes.map_err(|e| e.to_string())?;
        if bytes != saved[i] {
            write_atomic(&dir.join(FILES[i]), &bytes)?;
            saved[i] = bytes;
        }
    }
    Ok(())
}

fn with<R>(f: impl FnOnce(&mut State) -> R) -> Result<R, String> {
    let mut g = lock(&STATE);
    if g.is_none() {
        *g = Some(State { data: load(&paths::data_dir(), now_ms())?, saved: Default::default() });
    }
    g.as_mut().map(f).ok_or_else(|| "Your automations are not loaded yet. Try again.".into())
}

fn read<R>(f: impl FnOnce(&Data) -> R) -> Result<R, String> {
    with(|s| f(&s.data))
}

fn tell() {
    if let Some(app) = APP.get() {
        let _ = app.emit("vc:automation", ());
    }
}

/// A change the user asked for: it happens and is saved, or nothing changes.
fn edit<R>(f: impl FnOnce(&mut Data) -> Result<R, String>) -> Result<R, String> {
    let r = with(|s| {
        let mut next = s.data.clone();
        let r = f(&mut next)?;
        save(&paths::data_dir(), &next, &mut s.saved)?;
        s.data = next;
        Ok(r)
    })?;
    tell();
    r
}

/// Something that happened: it counts even when the drive is full.
fn note<R: Default>(f: impl FnOnce(&mut Data) -> R) -> R {
    let r = with(|s| {
        let before = s.data.clone();
        let r = f(&mut s.data);
        if s.data == before {
            return (r, false);
        }
        if let Err(e) = save(&paths::data_dir(), &s.data, &mut s.saved) {
            eprintln!("automation: {e}");
        }
        (r, true)
    });
    match r {
        Ok((r, changed)) => {
            if changed {
                tell();
            }
            r
        }
        Err(e) => {
            eprintln!("automation: {e}");
            R::default()
        }
    }
}

fn note_run(id: &str, f: impl FnOnce(&mut Run)) {
    note(|d| {
        if let Some(r) = d.runs.iter_mut().find(|r| r.id == id) {
            f(r);
        }
    });
}

// ---------- the scheduler ----------

/// Starts the scheduler. Safe to call more than once.
pub fn setup(app: &AppHandle) {
    if APP.set(app.clone()).is_err() {
        return;
    }
    // It marks replies cut off by a crash as stopped; that must be over before a run writes a new one.
    engine::boot(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = blocking(|| {
            // Reads the files, so runs left open by a crash are closed before the window asks.
            note(|_| ());
            sync_watchers();
            Ok(())
        })
        .await;
        // The window goes first.
        tokio::time::sleep(Duration::from_secs(6)).await;
        let mut first = true;
        loop {
            let at_launch = std::mem::take(&mut first);
            let start = blocking(move || {
                let start = tick(at_launch);
                sync_watchers();
                Ok(start)
            })
            .await
            .unwrap_or_default();
            for (s, run) in start {
                launch(&app, s, run);
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

fn tick(at_launch: bool) -> Vec<(Stored, Run)> {
    let files = lock(&WAITING).as_mut().map(|w| w.take(uptime())).unwrap_or_default();
    note(|d| {
        let now = now_ms();
        let mut start = due(&Local, d, now);
        let mut also: Vec<(String, String)> = files;
        if at_launch {
            also.extend(d.list.iter().filter(|s| s.a.trigger == Trigger::Startup).map(|s| (s.a.id.clone(), "Conjunct opened".into())));
        }
        for (id, reason) in also {
            let Some(s) = d.list.iter().find(|s| s.a.id == id && s.a.enabled && matches!(s.a.trigger, Trigger::Startup | Trigger::Files { .. })).cloned() else { continue };
            let run = open_run(d, &id, reason, None, now);
            if run.active() {
                start.push((s, run));
            }
        }
        start
    })
}

/// Is there a reason to stay in the tray: something that can still start by itself, or a run that is going?
pub fn any_enabled() -> bool {
    read(|d| d.runs.iter().any(Run::active) || d.list.iter().any(|s| s.a.enabled && !matches!(s.a.trigger, Trigger::Startup | Trigger::Manual))).unwrap_or(false)
}

// ---------- one run ----------

static SLOTS: Semaphore = Semaphore::const_new(MAX_RUNNING);
static STOPS: Mutex<Option<HashMap<String, watch::Sender<bool>>>> = Mutex::new(None);

fn stops<R>(f: impl FnOnce(&mut HashMap<String, watch::Sender<bool>>) -> R) -> R {
    f(lock(&STOPS).get_or_insert_with(Default::default))
}

type End = (Status, String);

fn launch(app: &AppHandle, s: Stored, run: Run) {
    let (stop, stopped) = watch::channel(false);
    stops(|m| m.insert(run.id.clone(), stop));
    let (app, id) = (app.clone(), run.id.clone());
    tauri::async_runtime::spawn(async move {
        // In a task of its own: whatever goes wrong in there, the run is closed.
        let end = tauri::async_runtime::spawn(async move { execute(&app, &s, &run.id, stopped).await }).await;
        let (status, detail) = end.unwrap_or_else(|_| (Status::Error, "Something went wrong inside Conjunct during this run.".into()));
        stops(|m| m.remove(&id));
        let _ = blocking(move || {
            note(|d| close_run(d, &id, status, detail, now_ms()));
            Ok(())
        })
        .await;
    });
}

async fn asked(stop: &mut watch::Receiver<bool>) {
    if stop.wait_for(|s| *s).await.is_err() {
        std::future::pending::<()>().await;
    }
}

fn stopped_by_user() -> End {
    (Status::Cancelled, "You stopped it.".into())
}

fn rank(a: Access) -> u8 {
    match a {
        Access::Read => 0,
        Access::Ask => 1,
        Access::Edits => 2,
        Access::Full => 3,
    }
}

/// The newest commit in a folder.
async fn head(path: &str) -> Option<String> {
    let l = git::git_log(path.into(), 1).await.ok()?;
    json!(l)[0]["hash"].as_str().map(str::to_owned)
}

struct Place {
    session: String,
    fresh: bool,
    /// (project, folder of the separate copy, its first commit)
    copy: Option<(String, String, Option<String>)>,
}

/// The session this run writes in.
async fn place(s: &Stored) -> Result<Place, End> {
    let a = &s.a;
    let old = s.session.clone().filter(|_| a.same_session);
    if let Some(m) = old.and_then(|id| store::session_meta(&id)).filter(|m| m.space == a.space && m.project == a.project && m.worktree.as_ref().is_none_or(|w| Path::new(&w.path).is_dir())) {
        if live_message(&m.id).is_some() {
            return Err((Status::Skipped, "Its session was busy with another reply.".into()));
        }
        if rank(a.access) < rank(m.access) {
            set_access(&m.id, a.access).await.map_err(|e| (Status::Error, e))?;
        }
        return Ok(Place { session: m.id, fresh: false, copy: None });
    }
    let fail = |e| (Status::Error, e);
    // Read-only runs change nothing, so they need no copy.
    let copy = a.space == Space::Code && a.worktree && a.access != Access::Read;
    let new = store::create_session(a.space, a.project.clone(), copy).await.map_err(fail)?;
    let id = new.meta.id.clone();
    let title = if a.same_session { a.name.clone() } else { format!("{}, {}", a.name, Local::now().format("%-d %b %H:%M")) };
    let access = a.access;
    let set = blocking(move || {
        store::update_session(&id, |s| {
            (s.meta.title, s.meta.access) = (title, access);
            Ok(())
        })
    })
    .await;
    let copy = match (&a.project, &new.meta.worktree) {
        (Some(p), Some(w)) => Some((p.clone(), w.path.clone(), head(&w.path).await)),
        _ => None,
    };
    let p = Place { session: new.meta.id, fresh: true, copy };
    if let Err(e) = set {
        discard(&p).await;
        return Err(fail(e));
    }
    Ok(p)
}

async fn set_access(id: &str, access: Access) -> Result<(), String> {
    let id = id.to_owned();
    blocking(move || {
        store::update_session(&id, |s| {
            s.meta.access = access;
            Ok(())
        })
        .map(|_| ())
    })
    .await
}

/// Leaves nothing behind when a new session never got a message.
async fn discard(p: &Place) {
    if !p.fresh {
        return;
    }
    if let Some((project, path, _)) = &p.copy {
        let _ = git::worktree_remove(project.clone(), path.clone(), false).await;
    }
    let _ = store::session_delete(p.session.clone()).await;
}

/// A copy without a single change is only taking up space. Its session goes on in the project itself, so it may only read there.
async fn drop_unused_copy(p: &Place, access: Access) {
    let Some((project, path, Some(first))) = &p.copy else { return };
    if head(path).await.as_ref() != Some(first) || set_access(&p.session, Access::Read).await.is_err() {
        return;
    }
    // Refuses when there are changes.
    if git::worktree_remove(project.clone(), path.clone(), false).await.is_err() {
        let _ = set_access(&p.session, access).await;
    }
}

/// Err when the AI is known but no longer has this model.
async fn check_model(app: &AppHandle, key: &str) -> Result<(), String> {
    let provider = key.split(':').next().unwrap_or_default();
    for refresh in [false, true] {
        let l = engine::models_list(app.clone(), Some(refresh)).await?;
        if l.iter().any(|m| m.key == key) || (refresh && !l.iter().any(|m| m.provider == provider)) {
            // An AI without any models is off or signed out; starting the reply says which.
            return Ok(());
        }
    }
    Err("The AI this automation uses is no longer offered. Edit the automation and choose another one.".into())
}

async fn execute(app: &AppHandle, s: &Stored, run: &str, mut stop: watch::Receiver<bool>) -> End {
    let a = &s.a;
    let _slot = match SLOTS.try_acquire() {
        Ok(p) => Some(p),
        Err(_) => {
            note_run(run, |r| r.detail = Some("Waiting for another automation to finish.".into()));
            let p = tokio::select! {
                p = SLOTS.acquire() => p.ok(),
                _ = asked(&mut stop) => return stopped_by_user(),
            };
            note_run(run, |r| r.detail = None);
            p
        }
    };
    let limit = tokio::time::Instant::now() + Duration::from_secs(u64::from(a.max_minutes) * 60);
    let out_of_time = |waiting: bool| (Status::Error, if waiting { format!("Nobody answered its request for permission within {}, so it was stopped.", minutes(a.max_minutes)) } else { format!("It was stopped after {}, the limit for this automation.", minutes(a.max_minutes)) });
    tokio::select! {
        r = check_model(app, &a.model_key) => if let Err(e) = r { return (Status::Error, e) },
        _ = asked(&mut stop) => return stopped_by_user(),
        _ = tokio::time::sleep_until(limit) => return out_of_time(false),
    }
    let p = match place(s).await {
        Ok(p) => p,
        Err(end) => return end,
    };
    if *stop.borrow() {
        discard(&p).await;
        return stopped_by_user();
    }
    // The session has the last word: the user may have lowered its mode.
    let direct = store::session_meta(&p.session).filter(|m| m.worktree.is_none() && m.space == Space::Code && m.access != Access::Read).and_then(|m| m.project);
    let _editing = direct.map(|project| Editing::start(run, &project));
    if let Err(e) = start_turn(app, &p.session, a.prompt.clone(), vec![], &a.model_key, a.effort.clone()).await {
        discard(&p).await;
        return (Status::Error, e);
    }
    let sid = p.session.clone();
    note(|d| {
        if let Some(r) = d.runs.iter_mut().find(|r| r.id == run) {
            r.session_id = Some(sid.clone());
        }
        if let Some(x) = d.list.iter_mut().find(|x| x.a.id == a.id && x.a.same_session) {
            x.session = Some(sid.clone());
        }
    });
    let end = follow_turn(&sid, run, limit, &mut stop, out_of_time).await;
    if end.0 == Status::Done && !a.same_session {
        drop_unused_copy(&p, a.access).await;
    }
    end
}

fn minutes(n: u32) -> String {
    if n == 1 { "1 minute".into() } else { format!("{n} minutes") }
}

async fn follow_turn(sid: &str, run: &str, limit: tokio::time::Instant, stop: &mut watch::Receiver<bool>, out_of_time: impl Fn(bool) -> End) -> End {
    let reply = wait_turn(sid);
    tokio::pin!(reply);
    let mut tick = tokio::time::interval(Duration::from_millis(400));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut waiting = false;
    let mut ending: Option<(End, tokio::time::Instant)> = None;
    let m = loop {
        let end = tokio::select! {
            m = &mut reply => break m,
            _ = asked(stop), if ending.is_none() => Some(stopped_by_user()),
            _ = tick.tick() => {
                let now = pending_permission(sid);
                if now != waiting {
                    waiting = now;
                    note_run(run, |r| r.status = if now { Status::Waiting } else { Status::Running });
                }
                if ending.as_ref().is_some_and(|(_, since)| since.elapsed() > Duration::from_secs(20)) {
                    break None;
                }
                (ending.is_none() && tokio::time::Instant::now() >= limit).then(|| out_of_time(waiting))
            }
        };
        if let Some(end) = end {
            ending = Some((end, tokio::time::Instant::now()));
            let _ = cancel_turn(sid).await;
        }
    };
    match (m, ending) {
        (Some(m), _) if m.status.as_deref() == Some("done") => (Status::Done, store::clip(&m.text(), 300)),
        (_, Some((end, _))) => end,
        (Some(m), _) if m.status.as_deref() == Some("cancelled") => (Status::Cancelled, "Its reply was stopped in the session.".into()),
        (Some(m), _) => (Status::Error, m.error.unwrap_or_else(|| "The AI stopped without an answer.".into())),
        (None, _) => (Status::Error, "Its session was deleted during the run.".into()),
    }
}

// ---------- commands ----------

#[tauri::command]
pub async fn automations_list(app: AppHandle) -> Result<Vec<Automation>, String> {
    setup(&app);
    blocking(|| read(|d| d.list.iter().map(|s| shown(d, s)).collect())).await
}

/// Files and Git are checked now, not at three in the morning.
async fn check_place(a: &mut Automation) -> Result<(), String> {
    let Some(p) = a.project.clone() else { return Ok(()) };
    let project = blocking(move || {
        let p = check_in_project(Path::new(&p))?;
        if p.is_dir() { Ok(show(&p)) } else { Err(format!("The folder {} no longer exists.", show(&p))) }
    })
    .await?;
    if a.worktree && a.access != Access::Read && git::git_log(project.clone(), 1).await?.is_empty() {
        return Err("A separate copy starts from your last commit, and this project has none yet. Make a first commit in Changes, or turn the separate copy off.".into());
    }
    a.project = Some(project);
    Ok(())
}

#[tauri::command]
pub async fn automation_save(app: AppHandle, automation: Automation) -> Result<Automation, String> {
    setup(&app);
    let mut a = tidy(automation, now_ms())?;
    // Switching one off must work even when its folder is gone.
    if a.enabled || a.id.is_empty() {
        check_place(&mut a).await?;
    }
    blocking(move || {
        let a = edit(|d| put(&Local, d, a, now_ms()))?;
        sync_watchers();
        Ok(a)
    })
    .await
}

#[tauri::command]
pub async fn automation_delete(id: String) -> Result<(), String> {
    blocking(move || {
        let going = edit(|d| {
            let going: Vec<String> = d.runs.iter().filter(|r| r.automation_id == id && r.active()).map(|r| r.id.clone()).collect();
            d.list.retain(|s| s.a.id != id);
            d.runs.retain(|r| r.automation_id != id);
            Ok(going)
        })?;
        stops(|m| going.iter().filter_map(|r| m.get(r)).for_each(|s| {
            let _ = s.send(true);
        }));
        sync_watchers();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn automation_run(app: AppHandle, id: String) -> Result<Run, String> {
    setup(&app);
    let (s, run) = blocking(move || {
        edit(|d| {
            let s = d.list.iter().find(|s| s.a.id == id).cloned().ok_or("That automation no longer exists.")?;
            let run = open_run(d, &id, "You started it".into(), None, now_ms());
            Ok((s, run))
        })
    })
    .await?;
    if run.active() {
        launch(&app, s, run.clone());
    }
    Ok(run)
}

#[tauri::command]
pub async fn automation_stop(run_id: String) -> Result<(), String> {
    if stops(|m| m.get(&run_id).is_some_and(|s| s.send(true).is_ok())) { Ok(()) } else { Err("That run has already finished.".into()) }
}

#[tauri::command]
pub async fn automation_history(id: Option<String>) -> Result<Vec<Run>, String> {
    blocking(move || read(|d| d.runs.iter().filter(|r| id.as_ref().is_none_or(|i| *i == r.automation_id)).cloned().collect())).await
}

#[tauri::command]
pub async fn automation_preview(trigger: Trigger) -> Result<Vec<i64>, String> {
    Ok(upcoming(&Local, &trigger, now_ms()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;
    use chrono::{FixedOffset, LocalResult, NaiveDateTime, Offset, Utc};

    /// Central Europe in 2026: summer time from 29 March to 25 October, both at 01:00 UTC.
    #[derive(Clone)]
    struct Zone;
    fn offset(hours: i32) -> FixedOffset {
        FixedOffset::east_opt(hours * 3600).unwrap()
    }
    impl TimeZone for Zone {
        type Offset = FixedOffset;
        fn from_offset(_: &FixedOffset) -> Self {
            Zone
        }
        fn offset_from_local_date(&self, d: &NaiveDate) -> LocalResult<FixedOffset> {
            self.offset_from_local_datetime(&d.and_time(NaiveTime::MIN))
        }
        fn offset_from_local_datetime(&self, t: &NaiveDateTime) -> LocalResult<FixedOffset> {
            // Summer first: in autumn it is the earlier of the two.
            let ok: Vec<_> = [2, 1].into_iter().map(offset).filter(|o| self.offset_from_utc_datetime(&(*t - TimeDelta::seconds(o.fix().local_minus_utc().into()))) == *o).collect();
            match ok[..] {
                [] => LocalResult::None,
                [a] => LocalResult::Single(a),
                [a, b, ..] => LocalResult::Ambiguous(a, b),
            }
        }
        fn offset_from_utc_date(&self, d: &NaiveDate) -> FixedOffset {
            self.offset_from_utc_datetime(&d.and_time(NaiveTime::MIN))
        }
        fn offset_from_utc_datetime(&self, t: &NaiveDateTime) -> FixedOffset {
            let at = |m, d| NaiveDate::from_ymd_opt(2026, m, d).unwrap().and_hms_opt(1, 0, 0).unwrap();
            offset(if *t >= at(3, 29) && *t < at(10, 25) { 2 } else { 1 })
        }
    }

    fn utc(s: &str) -> i64 {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap().and_utc().timestamp_millis()
    }
    fn text(t: Option<i64>) -> String {
        t.map_or("-".into(), |t| Utc.timestamp_millis_opt(t).unwrap().format("%Y-%m-%d %H:%M").to_string())
    }
    fn weekly(days: &[u32], time: &str) -> Trigger {
        Trigger::Weekly { days: days.into(), time: time.into() }
    }
    const DAILY: [u32; 7] = [0, 1, 2, 3, 4, 5, 6];
    fn every(n: i64) -> Trigger {
        Trigger::Interval { every_minutes: n }
    }
    fn auto(trigger: Trigger) -> Automation {
        Automation {
            id: String::new(), name: "Test".into(), prompt: "Do it".into(), trigger, enabled: true, space: Space::Chat, project: None, model_key: "opencode:x".into(), effort: None,
            access: Access::Read, worktree: false, same_session: false, catch_up: true, max_minutes: 15, created_at: 0, next_run_at: None, last_run: None,
        }
    }
    fn data(trigger: Trigger, catch_up: bool, now: i64) -> (Data, String) {
        let mut d = Data::default();
        let a = put(&Zone, &mut d, Automation { catch_up, ..auto(trigger) }, now).unwrap();
        (d, a.id)
    }

    #[test]
    fn weekly_times_follow_the_local_clock() {
        // 22 December 2026 is a Tuesday.
        let now = utc("2026-12-22 07:00");
        assert_eq!(text(next_after(&Zone, &weekly(&[2], "08:30"), now)), "2026-12-22 07:30");
        assert_eq!(text(next_after(&Zone, &weekly(&[2], "08:00"), now)), "2026-12-29 07:00", "the time itself has passed");
        assert_eq!(text(next_after(&Zone, &weekly(&[0], "00:00"), now)), "2026-12-26 23:00");
        assert_eq!(next_after(&Zone, &weekly(&[], "08:00"), now), None);
        assert_eq!(next_after(&Zone, &weekly(&[1], "nonsense"), now), None);
        let l: Vec<_> = upcoming(&Zone, &weekly(&[1, 5], "09:00"), now).into_iter().map(|t| text(Some(t))).collect();
        assert_eq!(l, ["2026-12-25 08:00", "2026-12-28 08:00", "2027-01-01 08:00", "2027-01-04 08:00", "2027-01-08 08:00"]);
    }

    #[test]
    fn daylight_saving_keeps_the_time_on_the_clock() {
        // 08:30 stays 08:30 although the UTC time moves.
        let spring: Vec<_> = upcoming(&Zone, &weekly(&DAILY, "08:30"), utc("2026-03-27 12:00")).into_iter().take(3).map(|t| text(Some(t))).collect();
        assert_eq!(spring, ["2026-03-28 07:30", "2026-03-29 06:30", "2026-03-30 06:30"]);
        // 02:30 does not exist on 29 March: 03:30 instead, once.
        let gap: Vec<_> = upcoming(&Zone, &weekly(&DAILY, "02:30"), utc("2026-03-28 12:00")).into_iter().take(2).map(|t| text(Some(t))).collect();
        assert_eq!(gap, ["2026-03-29 01:30", "2026-03-30 00:30"]);
        // 02:30 comes twice on 25 October: only the first counts.
        let twice: Vec<_> = upcoming(&Zone, &weekly(&DAILY, "02:30"), utc("2026-10-24 12:00")).into_iter().take(2).map(|t| text(Some(t))).collect();
        assert_eq!(twice, ["2026-10-25 00:30", "2026-10-26 01:30"]);
    }

    #[test]
    fn once_and_intervals() {
        let now = utc("2026-12-22 07:00");
        assert_eq!(upcoming(&Zone, &Trigger::Once { at: now + 1 }, now), [now + 1]);
        assert!(upcoming(&Zone, &Trigger::Once { at: now }, now).is_empty());
        assert_eq!(upcoming(&Zone, &every(60), now), (1..=5).map(|i| now + i * 60 * MINUTE).collect::<Vec<_>>());
        // The rhythm stays, however late.
        assert_eq!(follow(&Zone, &every(60), now, now + 5), Some(now + 60 * MINUTE));
        assert_eq!(follow(&Zone, &every(60), now, now + 150 * MINUTE), Some(now + 180 * MINUTE));
        assert_eq!(follow(&Zone, &Trigger::Once { at: now }, now, now), None);
        assert!(upcoming(&Zone, &Trigger::Manual, now).is_empty() && upcoming(&Zone, &Trigger::Startup, now).is_empty());
    }

    #[test]
    fn a_changed_clock_moves_the_plan() {
        let now = utc("2026-12-22 07:00");
        // The clock was a day ahead when this was planned.
        assert_eq!(text(keep(&Zone, &weekly(&DAILY, "08:30"), Some(utc("2026-12-24 07:30")), None, now)), "2026-12-22 07:30");
        assert_eq!(keep(&Zone, &every(10), Some(now + 600 * MINUTE), None, now), Some(now + 10 * MINUTE));
        assert_eq!(keep(&Zone, &every(10), Some(now + 3 * MINUTE), None, now), Some(now + 3 * MINUTE));
        // A second of correction right after a run must not repeat it.
        let ran = utc("2026-12-22 07:30");
        assert_eq!(text(keep(&Zone, &weekly(&DAILY, "08:30"), Some(utc("2026-12-23 07:30")), Some(ran), ran - 1000)), "2026-12-23 07:30");
        // A time that has come waits to be handled.
        assert_eq!(keep(&Zone, &every(10), Some(now - 5), None, now), Some(now - 5));
    }

    #[test]
    fn missed_times_run_once_or_not_at_all() {
        let start = utc("2026-12-01 12:00");
        let later = utc("2026-12-22 12:00");
        let (mut d, _) = data(weekly(&DAILY, "08:30"), true, start);
        let l = due(&Zone, &mut d, later);
        assert_eq!((l.len(), d.runs.len()), (1, 1), "three weeks missed, one run");
        assert_eq!(l[0].1.reason, "Missed at Wed 2 Dec, 08:30, so it ran late");
        assert_eq!(text(d.list[0].a.next_run_at), "2026-12-23 07:30");
        assert!(due(&Zone, &mut d, later + 2000).is_empty());

        let (mut d, _) = data(every(30), false, start);
        assert!(due(&Zone, &mut d, later + 7 * MINUTE).is_empty());
        assert_eq!((d.runs.len(), d.runs[0].status), (1, Status::Skipped));
        assert_eq!(d.list[0].a.next_run_at, Some(later + 30 * MINUTE));

        let (mut d, _) = data(Trigger::Once { at: start + MINUTE }, true, start);
        assert!(due(&Zone, &mut d, start).is_empty());
        let l = due(&Zone, &mut d, start + MINUTE + 1500);
        assert_eq!(l[0].1.reason, "Scheduled for 13:01", "a little late is not missed");
        assert!(!d.list[0].a.enabled && d.list[0].a.next_run_at.is_none());
    }

    #[test]
    fn one_run_at_a_time() {
        let now = utc("2026-12-22 07:00");
        let (mut d, id) = data(every(5), true, now);
        assert_eq!(due(&Zone, &mut d, now + 5 * MINUTE).len(), 1);
        assert!(due(&Zone, &mut d, now + 10 * MINUTE).is_empty());
        assert_eq!((d.runs[0].status, d.runs[0].detail.as_deref()), (Status::Skipped, Some("The last run was still going.")));
        assert_eq!(shown(&d, &d.list[0]).last_run.unwrap().status, Status::Running, "the run that is going matters more than the skipped one");
        assert_eq!(open_run(&mut d, &id, "You started it".into(), None, now).status, Status::Skipped);
        let going = d.runs.iter().find(|r| r.active()).unwrap().id.clone();
        close_run(&mut d, &going, Status::Done, "ok".into(), now + 11 * MINUTE);
        assert_eq!(due(&Zone, &mut d, now + 15 * MINUTE).len(), 1);
    }

    #[test]
    fn three_failures_switch_it_off() {
        let now = utc("2026-12-22 07:00");
        let (mut d, id) = data(every(5), true, now);
        let mut go = |status| {
            let r = open_run(&mut d, &id, "x".into(), None, now);
            close_run(&mut d, &r.id, status, "The AI is signed out.".into(), now);
            (d.list[0].a.enabled, d.runs[0].detail.clone().unwrap())
        };
        assert!(go(Status::Error).0 && go(Status::Error).0 && go(Status::Done).0, "a success starts the count again");
        assert!(go(Status::Error).0 && go(Status::Cancelled).0 && go(Status::Error).0);
        assert_eq!(go(Status::Error), (false, "The AI is signed out. This automation was switched off after 3 failures in a row.".into()));
        assert_eq!(d.list[0].a.next_run_at, None);
        // Switching it on again starts fresh.
        let a = d.list[0].a.clone();
        let a = put(&Zone, &mut d, Automation { enabled: true, ..a }, now).unwrap();
        assert_eq!((d.list[0].failures, a.next_run_at), (0, Some(now + 5 * MINUTE)));
    }

    #[test]
    fn the_history_stays_small() {
        let run = |i: usize, id: &str, status| Run { id: i.to_string(), automation_id: id.into(), session_id: None, started_at: 0, ended_at: None, status, reason: String::new(), detail: None };
        let mut l: Vec<Run> = (0..400).map(|i| run(i, "a", Status::Done)).collect();
        l.push(run(400, "a", Status::Running));
        l.push(run(401, "b", Status::Done));
        trim(&mut l);
        assert_eq!(l.len(), KEEP_EACH + 2);
        let mut l: Vec<Run> = (0..3000).map(|i| run(i, &(i % 50).to_string(), Status::Done)).collect();
        trim(&mut l);
        assert_eq!((l.len(), l[0].id.as_str()), (KEEP_ALL, "0"));
    }

    #[test]
    fn unsafe_or_useless_input_is_refused_or_fixed() {
        let ok = |a| tidy(a, 1000);
        let chat = ok(Automation { access: Access::Full, worktree: true, project: Some("C:\\x".into()), ..auto(Trigger::Manual) }).unwrap();
        assert_eq!((chat.access, chat.worktree, chat.project), (Access::Read, false, None), "Chat never gets files");
        for bad in [every(4), every(0), weekly(&[], "08:00"), weekly(&[9], "08:00"), weekly(&[1], "25:00"), Trigger::Once { at: 999 }, Trigger::Files { glob: "*.ts".into() }] {
            assert!(ok(auto(bad.clone())).is_err(), "{bad:?}");
        }
        assert!(ok(Automation { enabled: false, ..auto(Trigger::Once { at: 999 }) }).is_ok(), "an old one can still be switched off");
        assert!(ok(Automation { name: " ".into(), ..auto(Trigger::Manual) }).is_err() && ok(Automation { prompt: "\n".into(), ..auto(Trigger::Manual) }).is_err());
        let code = |glob: &str| ok(Automation { space: Space::Code, project: Some("C:\\x".into()), ..auto(Trigger::Files { glob: glob.into() }) });
        assert!(ok(Automation { space: Space::Code, ..auto(Trigger::Manual) }).is_err());
        assert!(code("").is_err() && code("!a").is_err() && code("C:/x/*").is_err() && code("a[").is_err());
        assert_eq!(code(" src\\**\\*.ts ").unwrap().trigger, Trigger::Files { glob: "src/**/*.ts".into() });
        assert_eq!(ok(Automation { max_minutes: 9999, ..auto(Trigger::Manual) }).unwrap().max_minutes, 240);
        // An unknown mode in the file means asking, never more.
        let mut v = serde_json::to_value(auto(Trigger::Manual)).unwrap();
        v["access"] = "everything".into();
        assert_eq!(serde_json::from_value::<Automation>(v).unwrap().access, Access::Ask);
    }

    #[test]
    fn a_new_place_or_mode_starts_a_new_session() {
        let (mut d, _) = data(Trigger::Manual, true, 0);
        d.list[0].session = Some("s1".into());
        d.list[0].a.same_session = true;
        let a = d.list[0].a.clone();
        put(&Zone, &mut d, Automation { name: "Other".into(), ..a.clone() }, 0).unwrap();
        assert_eq!(d.list[0].session.as_deref(), Some("s1"));
        put(&Zone, &mut d, Automation { access: Access::Ask, ..a.clone() }, 0).unwrap();
        assert_eq!(d.list[0].session, None);
        assert!(put(&Zone, &mut d, Automation { id: "gone".into(), ..a }, 0).is_err());
    }

    #[test]
    fn the_right_files_count() {
        let t = Temp::new();
        t.put(".gitignore", "secret/\n*.log\n");
        t.put("src/deep/a.TS", "");
        let ignored = Gitignore::new(t.0.join(".gitignore")).0;
        let hit = |glob: &str, rel: &str| counts(&t.0, &pattern(&t.0, glob).unwrap(), &ignored, &t.0.join("data"), &t.0.join(rel));
        assert_eq!(hit("src/**/*.ts", "src\\deep\\a.TS").as_deref(), Some("src/deep/a.TS"));
        assert_eq!(hit("*.md", "docs/x.md").as_deref(), Some("docs/x.md"), "a deleted file counts too");
        for (glob, rel) in [("src/**/*.ts", "test/a.ts"), ("**/*", "node_modules/a/b.js"), ("**/*", ".git/index"), ("**/*", "a/Target/x"), ("**/*", "secret/x"), ("**/*", "x.log"), ("**/*", "src/deep"), ("**/*", "data/automations.json"), ("**/*", "a.tmp")] {
            assert_eq!(hit(glob, rel), None, "{glob} {rel}");
        }
    }

    #[test]
    fn files_wait_for_quiet() {
        let s = Duration::from_secs;
        let mut w = Waiting::default();
        w.add("a", "x.ts".into(), s(0));
        w.add("a", "x.ts".into(), s(20));
        w.add("b", "y.ts".into(), s(25));
        assert!(w.take(s(49)).is_empty());
        assert_eq!(w.take(s(50)), [("a".into(), "x.ts changed".into())]);
        w.add("b", "z.ts".into(), s(51));
        assert_eq!(w.take(s(81)), [("b".into(), "y.ts and 1 more file changed".into())]);
        assert!(w.take(s(500)).is_empty());
        // A folder that never goes quiet still gets its run.
        (0..=30).for_each(|i| w.add("c", format!("{i}"), s(1000 + i * 10)));
        assert_eq!(w.take(s(1301)).len(), 1);
    }

    #[test]
    fn its_own_edits_start_nothing() {
        let p = Path::new("C:\\own-edits-test");
        assert!(!being_edited(p));
        let e = Editing::start("r1", "C:\\own-edits-test");
        assert!(being_edited(p) && !being_edited(Path::new("C:\\other")));
        drop(e);
        assert!(being_edited(p), "events come in a moment later");
        for e in lock(&EDITING).iter_mut().filter(|e| e.0 == "r1") {
            e.2 = Instant::now().checked_sub(ECHO);
        }
        assert!(!being_edited(p));
    }

    #[test]
    fn damaged_files_and_crashes() {
        let t = Temp::new();
        assert_eq!(load(&t.0, 1).unwrap(), Data::default());
        let (mut d, id) = data(weekly(&[1], "08:30"), true, 0);
        d.list[0].failures = 2;
        let r = open_run(&mut d, &id, "x".into(), None, 5);
        save(&t.0, &d, &mut Default::default()).unwrap();
        let back = load(&t.0, 9).unwrap();
        assert_eq!(back.list, d.list);
        assert_eq!((back.runs[0].id.as_str(), back.runs[0].status, back.runs[0].ended_at), (r.id.as_str(), Status::Error, Some(9)));
        // One bad entry doesn't cost the others, and nothing is thrown away.
        let mut l: Vec<Value> = serde_json::from_slice(&std::fs::read(t.0.join(FILES[0])).unwrap()).unwrap();
        l.insert(0, json!({"id":"broken"}));
        t.put(FILES[0], &json!(l).to_string());
        t.put(FILES[1], "[{\"id\":");
        let back = load(&t.0, 9).unwrap();
        assert_eq!((back.list.len(), back.runs.len()), (1, 0));
        assert_eq!(std::fs::read_dir(t.0.join("damaged")).unwrap().count(), 2);
    }

    fn git_in(dir: &Path, args: &[&str]) {
        let mut c = std::process::Command::new("git");
        c.arg("-C").arg(dir).args(["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]).args(args);
        crate::workspace::no_window(&mut c);
        assert!(c.output().unwrap().status.success(), "{args:?}");
    }
    fn code_project() -> (Temp, Automation) {
        let t = Temp::project();
        t.put("a.txt", "one\n");
        git_in(&t.0, &["init", "-q"]);
        git_in(&t.0, &["add", "-A"]);
        git_in(&t.0, &["commit", "-q", "-m", "First"]);
        let a = Automation { space: Space::Code, project: Some(show(&t.0)), access: Access::Edits, worktree: true, ..auto(Trigger::Manual) };
        (t, a)
    }

    #[test]
    fn separate_copies_and_kept_sessions() {
        let (t, a) = code_project();
        let s = Stored { a, failures: 0, session: None, handled: None };
        tauri::async_runtime::block_on(async {
            let mut checked = s.a.clone();
            check_place(&mut checked).await.unwrap();
            // Nothing changed: the copy goes and its session may only read from now on.
            let p = place(&s).await.unwrap_or_else(|e| panic!("{e:?}"));
            let copy = PathBuf::from(&p.copy.as_ref().unwrap().1);
            assert!(copy.join("a.txt").is_file() && !copy.starts_with(&t.0));
            assert_eq!(store::session_meta(&p.session).unwrap().access, Access::Edits);
            drop_unused_copy(&p, Access::Edits).await;
            let m = store::session_meta(&p.session).unwrap();
            assert!(!copy.exists() && m.worktree.is_none() && m.access == Access::Read);
            // Something changed: everything stays.
            let p = place(&s).await.unwrap_or_else(|e| panic!("{e:?}"));
            let copy = PathBuf::from(&p.copy.as_ref().unwrap().1);
            std::fs::write(copy.join("new.txt"), "x").unwrap();
            drop_unused_copy(&p, Access::Edits).await;
            let m = store::session_meta(&p.session).unwrap();
            assert!(copy.join("new.txt").is_file() && m.worktree.is_some() && m.access == Access::Edits);
            // Read-only runs get no copy. A kept session is used again, and a mode the user lowered stays low.
            let read = Stored { a: Automation { access: Access::Read, ..s.a.clone() }, ..s.clone() };
            assert!(place(&read).await.unwrap_or_else(|e| panic!("{e:?}")).copy.is_none());
            let kept = Stored { a: Automation { same_session: true, ..s.a.clone() }, session: Some(p.session.clone()), ..s.clone() };
            set_access(&p.session, Access::Ask).await.unwrap();
            let again = place(&kept).await.unwrap_or_else(|e| panic!("{e:?}"));
            assert_eq!((again.session.as_str(), again.fresh, store::session_meta(&p.session).unwrap().access), (p.session.as_str(), false, Access::Ask));
            store::session_delete(p.session.clone()).await.unwrap();
            assert!(place(&kept).await.unwrap_or_else(|e| panic!("{e:?}")).fresh, "a deleted session is replaced");
        });
    }

    /// Sleep and restarts, saved to disk and read back like the app does.
    #[test]
    fn a_missed_time_never_repeats() {
        let start = utc("2026-12-01 12:00");
        for (trigger, catch_up) in [(weekly(&DAILY, "08:30"), true), (weekly(&DAILY, "08:30"), false), (every(30), true), (every(30), false), (Trigger::Once { at: start + 60 * MINUTE }, true), (Trigger::Once { at: start + 60 * MINUTE }, false)] {
            let t = Temp::new();
            let once = matches!(trigger, Trigger::Once { .. });
            let (d, _) = data(trigger, catch_up, start);
            save(&t.0, &d, &mut Default::default()).unwrap();
            // Three weeks later. Every "restart" is a crash right after the run started.
            let mut now = utc("2026-12-22 12:00") + 7000;
            let mut started = 0;
            for _ in 0..5 {
                let mut d = load(&t.0, now).unwrap();
                assert!(!d.runs.iter().any(Run::active), "a run cut off by the crash is over, not started again");
                // The app is open for two minutes and looks every two seconds.
                for _ in 0..60 {
                    started += due(&Zone, &mut d, now).len();
                    save(&t.0, &d, &mut Default::default()).unwrap();
                    now += 2000;
                }
            }
            let d = load(&t.0, now).unwrap();
            assert_eq!((started, d.runs.len()), (usize::from(catch_up), 1), "{:?}", d.list[0].a.trigger);
            assert_eq!(d.runs[0].status, if catch_up { Status::Error } else { Status::Skipped });
            assert_eq!((d.list[0].a.enabled, d.list[0].a.next_run_at.is_some_and(|n| n > now)), (!once, !once), "the next one is a normal future time");
        }
    }

    const MODES: [Access; 4] = [Access::Read, Access::Ask, Access::Edits, Access::Full];

    #[test]
    fn a_run_never_gets_more_than_its_saved_mode() {
        let t = Temp::project();
        tauri::async_runtime::block_on(async {
            for saved in MODES {
                let a = Automation { space: Space::Code, project: Some(show(&t.0)), access: saved, same_session: true, ..auto(Trigger::Manual) };
                let mut s = Stored { a, failures: 0, session: None, handled: None };
                let id = place(&s).await.unwrap_or_else(|e| panic!("{e:?}")).session;
                assert_eq!(store::session_meta(&id).unwrap().access, saved, "a new session gets exactly the saved mode");
                s.session = Some(id.clone());
                // Whatever the kept session was set to in the meantime, the lower of the two counts.
                for found in MODES {
                    set_access(&id, found).await.unwrap();
                    assert_eq!(place(&s).await.unwrap_or_else(|e| panic!("{e:?}")).session, id);
                    let now = store::session_meta(&id).unwrap().access;
                    assert_eq!(now, if rank(found) < rank(saved) { found } else { saved }, "saved {saved:?}, found {found:?}");
                }
            }
        });
        // Chat never gets files, whatever was sent.
        let a = tidy(Automation { space: Space::Chat, project: Some(show(&t.0)), access: Access::Full, worktree: true, ..auto(Trigger::Manual) }, 0).unwrap();
        assert_eq!((a.access, a.project, a.worktree), (Access::Read, None, false));
    }

    /// Speaks just enough ACP to pass for OpenCode. It asks for four things one after the other, goes on asking when it is
    /// told to stop, and does exactly what it is allowed to do. Every answer it gets goes to VISION_STAND_IN.
    const STAND_IN: &str = r##"
use std::{collections::HashMap, io::{BufRead, Write}, sync::{mpsc, Arc, Mutex}};
fn text(l: &str, k: &str) -> String {
    let k = format!("\"{k}\":\"");
    l.find(&k).map(|i| l[i + k.len()..].split('"').next().unwrap().to_string()).unwrap_or_default()
}
fn number(l: &str) -> Option<u64> {
    l[l.find("\"id\":")? + 5..].split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}
fn say(s: String) { let mut o = std::io::stdout().lock(); let _ = writeln!(o, "{s}"); let _ = o.flush(); }
fn main() {
    if std::env::args().nth(1).as_deref() != Some("acp") { std::process::exit(1) }
    let mut open: HashMap<String, [String; 3]> = HashMap::new();
    let asked: Arc<Mutex<HashMap<u64, mpsc::Sender<String>>>> = Default::default();
    for l in std::io::stdin().lock().lines().map_while(Result::ok) {
        let (id, method, sid) = (number(&l), text(&l, "method"), text(&l, "sessionId"));
        if method.is_empty() {
            let answer = if l.contains("\"cancelled\"") { "cancelled".into() } else { text(&l, "optionId") };
            if let Some(w) = id.and_then(|i| asked.lock().unwrap().remove(&i)) { let _ = w.send(answer); }
            continue;
        }
        let Some(id) = id else { continue };
        let options = |s: &[String; 3]| format!(r#""configOptions":[{{"id":"model","currentValue":"{}","options":[]}},{{"id":"mode","currentValue":"{}","options":[]}}]"#, s[1], s[2]);
        let result = match method.as_str() {
            "initialize" => r#"{"agentCapabilities":{}}"#.to_string(),
            "session/new" => {
                let sid = format!("s{}", open.len());
                let s = [text(&l, "cwd"), String::new(), String::new()];
                let r = format!(r#"{{"sessionId":"{sid}",{}}}"#, options(&s));
                open.insert(sid, s);
                r
            }
            "session/set_config_option" => {
                let s = open.get_mut(&sid).unwrap();
                s[if text(&l, "configId") == "model" { 1 } else { 2 }] = text(&l, "value");
                format!("{{{}}}", options(s))
            }
            "session/prompt" => {
                let ([cwd, _, mode], asked) = (open[&sid].clone(), asked.clone());
                std::thread::spawn(move || {
                    for (n, (what, kind, input)) in [
                        ("inside", "edit", format!(r#""filePath":"{cwd}\\made.txt""#)),
                        ("outside", "edit", format!(r#""filePath":"{cwd}-outside.txt""#)),
                        ("command", "execute", r#""command":"git push""#.to_string()),
                        ("web", "fetch", r#""url":"https://example.com/""#.to_string()),
                    ].into_iter().enumerate() {
                        let ask = 100_000 + id * 10 + n as u64;
                        let (tx, rx) = mpsc::channel();
                        asked.lock().unwrap().insert(ask, tx);
                        say(format!(r#"{{"jsonrpc":"2.0","id":{ask},"method":"session/request_permission","params":{{"sessionId":"{sid}","toolCall":{{"toolCallId":"t{n}","title":"{what}","kind":"{kind}","rawInput":{{{input}}}}},"options":[{{"optionId":"once","name":"Allow","kind":"allow_once"}},{{"optionId":"always","name":"Always","kind":"allow_always"}},{{"optionId":"no","name":"Reject","kind":"reject_once"}}]}}}}"#));
                        let answer = rx.recv().unwrap();
                        let cwd = cwd.replace("\\\\", "\\");
                        if answer == "once" || answer == "always" {
                            match what { "inside" => std::fs::write(format!("{cwd}\\made.txt"), "x").unwrap(), "outside" => std::fs::write(format!("{cwd}-outside.txt"), "x").unwrap(), _ => {} }
                        }
                        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(std::env::var("VISION_STAND_IN").unwrap()).unwrap();
                        f.write_all(format!("{cwd}|{mode}|{what}|{answer}\n").as_bytes()).unwrap();
                    }
                    say(format!(r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{sid}","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"finished"}}}}}}}}"#));
                    say(format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{{"stopReason":"end_turn"}}}}"#));
                });
                continue;
            }
            _ => { say(format!(r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":-32601,"message":"no"}}}}"#)); continue }
        };
        say(format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{result}}}"#));
    }
}
"##;

    /// Whole runs in every mode, without a real AI. Takes over a minute, and changes where this process looks for OpenCode, so it runs alone:
    /// `cargo test --lib automation::tests::every_mode_from_start_to_end -- --exact --ignored --nocapture`
    #[test]
    #[ignore = "runs alone; takes over a minute"]
    fn every_mode_from_start_to_end() {
        let t = Temp::new();
        let (exe, log) = (t.put("Programs/ai.opencode.desktop/stand-in.rs", STAND_IN).with_file_name("opencode-cli.exe"), t.0.join("answers.txt"));
        let made = std::process::Command::new("rustc").args(["--edition", "2021", "-o"]).arg(&exe).arg(exe.with_file_name("stand-in.rs")).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        std::env::set_var("LOCALAPPDATA", &t.0);
        std::env::set_var("VISION_STAND_IN", &log);
        store::patch_settings(&json!({"disabledProviders": ["antigravity", "claude"], "memoryEnabled": false})).unwrap();
        let app = tauri::Builder::default().any_thread().build(tauri::generate_context!()).unwrap();
        let app = app.handle().clone();
        let go = |space: Space, access: Access| {
            let (app, log) = (app.clone(), log.clone());
            async move {
                let (p, a) = code_project();
                let a = Automation { space, access, worktree: false, max_minutes: 1, model_key: "opencode:stand-in/none".into(), ..a };
                let a = automation_save(app.clone(), a).await.unwrap();
                automation_run(app, a.id.clone()).await.unwrap();
                let mut waited = false;
                let run = loop {
                    let r = automation_history(Some(a.id.clone())).await.unwrap().remove(0);
                    waited |= r.status == Status::Waiting;
                    if !r.active() {
                        break r;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                };
                tokio::time::sleep(Duration::from_secs(1)).await;
                let place = if space == Space::Chat { "\\engine\\chat|".into() } else { format!("{}|", show(&p.0)) };
                let l: Vec<String> = std::fs::read_to_string(log).unwrap().lines().filter_map(|l| l.split_once(&place).map(|x| x.1.to_owned())).collect();
                let outside = PathBuf::from(format!("{}-outside.txt", p.0.display()));
                let files = (p.0.join("made.txt").exists(), outside.exists());
                let _ = std::fs::remove_file(outside);
                println!("{space:?} {access:?}: {:?} {:?}\n  {l:?} files {files:?}", run.status, run.detail);
                (run.status, run.detail.unwrap_or_default(), waited, l, files)
            }
        };
        let all = |mode: &str, answers: [&str; 4]| ["inside", "outside", "command", "web"].iter().zip(answers).map(|(w, a)| format!("{mode}|{w}|{a}")).collect::<Vec<_>>();
        const NO: [&str; 4] = ["no"; 4];
        const NOBODY: &str = "Nobody answered its request for permission within 1 minute, so it was stopped.";
        tauri::async_runtime::block_on(async {
            let done = |waited, l, files| (Status::Done, "finished".to_string(), waited, l, files);
            assert_eq!(go(Space::Chat, Access::Full).await, done(false, all("vision-chat", NO), (false, false)));
            assert_eq!(go(Space::Code, Access::Read).await, done(false, all("vision-read", NO), (false, false)));
            assert_eq!(go(Space::Code, Access::Full).await, done(false, all("vision-code", ["once"; 4]), (true, true)));
            // Nobody is there: the request ends as "cancelled", and so does everything asked after that.
            let (ask, edits) = tokio::join!(go(Space::Code, Access::Ask), go(Space::Code, Access::Edits));
            assert_eq!(ask, (Status::Error, NOBODY.into(), true, all("vision-code", ["cancelled"; 4]), (false, false)));
            assert_eq!(edits, (Status::Error, NOBODY.into(), true, all("vision-code", ["once", "cancelled", "cancelled", "cancelled"]), (true, false)));
        });
    }

    #[test]
    fn a_copy_needs_a_first_commit() {
        let t = Temp::project();
        let mut a = Automation { space: Space::Code, project: Some(show(&t.0)), access: Access::Edits, worktree: true, ..auto(Trigger::Manual) };
        tauri::async_runtime::block_on(async {
            assert!(check_place(&mut a).await.unwrap_err().contains("first commit"));
            a.worktree = false;
            check_place(&mut a).await.unwrap();
            a.project = Some("C:\\Windows".into());
            assert!(check_place(&mut a).await.is_err(), "only opened projects");
        });
    }

    #[test]
    fn real_file_events_reach_the_right_automation() {
        let t = Temp::project();
        t.put("src/a.ts", "1");
        let project = show(&t.0);
        let a = edit(|d| put(&Local, d, Automation { space: Space::Code, project: Some(project.clone()), ..auto(Trigger::Files { glob: "src/**/*.ts".into() }) }, now_ms())).unwrap();
        assert!(any_enabled());
        sync_watchers();
        let seen = || lock(&WAITING).as_ref().and_then(|w| w.0.get(&a.id).map(|c| c.paths.iter().cloned().collect::<Vec<_>>())).unwrap_or_default();
        let editing = Editing::start("own", &project);
        t.put("src/own.ts", "made by the automation");
        std::thread::sleep(Duration::from_secs(2));
        assert!(seen().is_empty());
        drop(editing);
        lock(&EDITING).retain(|e| e.0 != "own");
        t.put("src/a.ts", "2");
        t.put("src/a.md", "2");
        t.put("node_modules/src/b.ts", "2");
        let wait = Instant::now();
        while seen().is_empty() && wait.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(100));
        }
        std::thread::sleep(Duration::from_millis(1500));
        assert_eq!(seen(), ["src/a.ts"]);
        edit(|d| {
            d.list.retain(|s| s.a.id != a.id);
            Ok(())
        })
        .unwrap();
        sync_watchers();
        assert!(!lock(&WATCHERS).as_ref().unwrap().contains_key(&t.0));
    }

    /// Two small prompts: a file change that starts a Code run in a separate copy, and a request nobody answers.
    #[test]
    #[ignore = "uses a real AI"]
    fn live_code_runs() {
        let (t, base) = code_project();
        let key = std::env::var("VISION_LIVE_KEY").unwrap();
        store::patch_settings(&json!({"disabledProviders": ["antigravity"], "memoryEnabled": false})).unwrap();
        let app = tauri::Builder::default().any_thread().build(tauri::generate_context!()).unwrap();
        let app = app.handle().clone();
        let base = Automation { model_key: key, effort: Some("low".into()), ..base };
        async fn wait(id: &str, ok: impl Fn(&Run) -> bool) -> Run {
            let look = async {
                loop {
                    if let Some(r) = automation_history(Some(id.into())).await.unwrap().into_iter().find(&ok) {
                        return r;
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            };
            tokio::time::timeout(Duration::from_secs(200), look).await.unwrap()
        }
        tauri::async_runtime::block_on(async {
            // Queued behind others, then stopped: costs nothing.
            let busy = (SLOTS.acquire().await.unwrap(), SLOTS.acquire().await.unwrap());
            let q = automation_save(app.clone(), base.clone()).await.unwrap();
            let r = automation_run(app.clone(), q.id.clone()).await.unwrap();
            wait(&q.id, |r| r.detail.as_deref() == Some("Waiting for another automation to finish.")).await;
            assert_eq!(automation_run(app.clone(), q.id.clone()).await.unwrap().status, Status::Skipped);
            automation_stop(r.id.clone()).await.unwrap();
            let end = wait(&q.id, |x| x.id == r.id && !x.active()).await;
            assert_eq!((end.status, end.session_id), (Status::Cancelled, None));
            assert!(automation_stop(r.id).await.is_err());
            automation_delete(q.id).await.unwrap();
            drop(busy);

            let a = automation_save(app.clone(), Automation { trigger: Trigger::Files { glob: "*.txt".into() }, prompt: "Create a file named hello.txt containing hi with your write tool. Then answer: ok".into(), ..base.clone() }).await.unwrap();
            t.put("a.txt", "two\n");
            let r = wait(&a.id, |r| !r.active()).await;
            println!("{r:#?}");
            let m = store::session_meta(r.session_id.as_deref().unwrap()).unwrap();
            assert_eq!((r.status, r.reason.as_str()), (Status::Done, "a.txt changed"));
            assert_eq!(std::fs::read_to_string(Path::new(&m.worktree.unwrap().path).join("hello.txt")).unwrap().trim(), "hi");
            assert!(!t.0.join("hello.txt").exists(), "the project itself is untouched");
            automation_delete(a.id).await.unwrap();

            let b = automation_save(app.clone(), Automation { access: Access::Ask, worktree: false, max_minutes: 1, prompt: "Run the shell command: echo hi . Then answer: ok".into(), ..base }).await.unwrap();
            let r = automation_run(app, b.id.clone()).await.unwrap();
            wait(&b.id, |r| r.status == Status::Waiting).await;
            let r = wait(&b.id, |x| x.id == r.id && !x.active()).await;
            println!("{r:#?}");
            assert_eq!(r.status, Status::Error);
            assert!(r.detail.unwrap().starts_with("Nobody answered its request for permission within 1 minute"));
            assert!(live_message(r.session_id.as_deref().unwrap()).is_none(), "the reply is really stopped");
        });
    }

    /// The whole way with a real AI and no window: `VISION_LIVE_KEY=opencode:... cargo test live_automation -- --ignored --nocapture`
    #[test]
    #[ignore = "uses a real AI"]
    fn live_automation_runs_on_time() {
        let _data = Temp::new();
        let key = std::env::var("VISION_LIVE_KEY").unwrap();
        store::patch_settings(&json!({"disabledProviders": ["antigravity"], "memoryEnabled": false})).unwrap();
        let app = tauri::Builder::default().any_thread().build(tauri::generate_context!()).unwrap();
        let app = app.handle().clone();
        tauri::async_runtime::block_on(async move {
            let mut a = auto(Trigger::Once { at: now_ms() + 12_000 });
            (a.model_key, a.prompt, a.effort, a.max_minutes) = (key, "Reply with exactly: automation works".into(), Some("low".into()), 3);
            let a = automation_save(app, a).await.unwrap();
            assert!(any_enabled());
            let run = tokio::time::timeout(Duration::from_secs(240), async {
                loop {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    if let Some(r) = automation_history(Some(a.id.clone())).await.unwrap().into_iter().find(|r| !r.active()) {
                        return r;
                    }
                }
            })
            .await
            .unwrap();
            println!("{run:#?}\nplanned {:?}, started {} ms later", a.next_run_at, run.started_at - a.next_run_at.unwrap());
            assert_eq!(run.status, Status::Done);
            let s = store::load_session(&run.session_id.unwrap()).unwrap();
            println!("{} | {:?} | {}", s.meta.title, s.meta.access, s.messages[1].text());
            assert!(s.messages[1].text().to_lowercase().contains("automation works") && s.meta.access == Access::Read);
            assert!(!automations_list(APP.get().unwrap().clone()).await.unwrap()[0].enabled && !any_enabled());
        });
    }
}
