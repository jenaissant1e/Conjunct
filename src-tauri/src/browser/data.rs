//! What Eye remembers, in one small database in the app's data folder: history, bookmarks, site answers, zoom and
//! downloads. Never cookies, passwords or anything from another browser. Private tabs never get here.
use crate::{paths, workspace};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::Url;

const MAX_VISITS: i64 = 50_000;
const MAX_IMPORT: u64 = 50 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Visit { pub id: i64, pub url: String, pub title: String, pub at: i64, pub count: i64 }

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Bookmark {
    #[serde(default)]
    pub id: i64,
    /// The folder it is in; none = the bookmarks bar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<i64>,
    pub title: String,
    /// None = this is a folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SiteRule { pub origin: String, pub kind: String, pub allow: bool }

static DB: Mutex<Option<Connection>> = Mutex::new(None);

pub fn now() -> i64 { chrono::Utc::now().timestamp_millis() }

const SCHEMA: &str = "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS visits_at ON visits(at); CREATE INDEX IF NOT EXISTS visits_url ON visits(url);
CREATE TABLE IF NOT EXISTS bookmarks(id INTEGER PRIMARY KEY, parent INTEGER, title TEXT NOT NULL, url TEXT);
CREATE TABLE IF NOT EXISTS sites(origin TEXT, kind TEXT, allow INTEGER NOT NULL, PRIMARY KEY(origin, kind));
CREATE TABLE IF NOT EXISTS zoom(host TEXT PRIMARY KEY, z REAL NOT NULL);
CREATE TABLE IF NOT EXISTS icons(host TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS downloads(id TEXT PRIMARY KEY, at INTEGER NOT NULL, json TEXT NOT NULL);";

fn open() -> rusqlite::Result<Connection> {
    let p = paths::data_dir().join("eye.db");
    let start = || Connection::open(&p).and_then(|c| { c.busy_timeout(std::time::Duration::from_secs(3))?; c.execute_batch(SCHEMA)?; Ok(c) });
    start().or_else(|e| {
        // Damaged: keep the old file aside and begin again rather than leaving the browser without memory.
        if !matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt)) { return Err(e); }
        let _ = std::fs::rename(&p, p.with_extension("db.damaged"));
        start()
    })
}

fn with<T>(f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, String> {
    let mut g = workspace::lock(&DB);
    let fail = |e: rusqlite::Error| format!("Eye couldn't read or save its data: {e}");
    if g.is_none() { *g = Some(open().map_err(fail)?); }
    match g.as_ref() { Some(c) => f(c).map_err(fail), None => Err("Eye couldn't open its data.".into()) }
}

pub fn host_of(url: &str) -> String {
    Url::parse(url).ok().and_then(|u| u.host_str().map(|h| match u.port() { Some(p) => format!("{h}:{p}"), None => h.to_string() })).unwrap_or_default()
}

// ---------- history ----------

/// The same page again within a few seconds (a reload, a redirect back) is one visit.
pub fn visit(url: &str, title: &str) {
    let r = with(|c| {
        let last: Option<(i64, String, i64)> = c.query_row("SELECT id,url,at FROM visits ORDER BY id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
        match last {
            Some((id, u, at)) if u == url && now() - at < 15_000 => c.execute("UPDATE visits SET at=?1, title=CASE WHEN ?2='' THEN title ELSE ?2 END WHERE id=?3", params![now(), title, id])?,
            _ => c.execute("INSERT INTO visits(url,title,at) VALUES(?1,?2,?3)", params![url, title, now()])?,
        };
        if c.last_insert_rowid() % 500 == 0 { c.execute("DELETE FROM visits WHERE id <= (SELECT max(id) FROM visits) - ?1", [MAX_VISITS])?; }
        Ok(())
    });
    if let Err(e) = r { eprintln!("{e}"); }
}

/// Titles often arrive after the page.
pub fn retitle(url: &str, title: &str) {
    let _ = with(|c| c.execute("UPDATE visits SET title=?2 WHERE id=(SELECT max(id) FROM visits WHERE url=?1)", params![url, title]));
}

fn like(q: &str) -> String { format!("%{}%", q.trim().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")) }

fn row(r: &rusqlite::Row) -> rusqlite::Result<Visit> { Ok(Visit { id: r.get(0)?, url: r.get(1)?, title: r.get(2)?, at: r.get(3)?, count: r.get(4)? }) }

/// Newest first. `before` continues a list after its last id.
pub fn history(query: &str, before: Option<i64>, limit: u32) -> Result<Vec<Visit>, String> {
    with(|c| {
        c.prepare("SELECT id,url,title,at,1 FROM visits WHERE (url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\') AND id < ?2 ORDER BY id DESC LIMIT ?3")?
            .query_map(params![like(query), before.unwrap_or(i64::MAX), limit.min(500)], row)?.collect()
    })
}

/// Pages grouped by address, most visited first.
pub fn top(query: &str, limit: u32) -> Result<Vec<Visit>, String> {
    with(|c| {
        c.prepare("SELECT max(id),url,title,max(at),count(*) n FROM visits WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\' GROUP BY url ORDER BY n DESC, max(at) DESC LIMIT ?2")?
            .query_map(params![like(query), limit.min(200)], row)?.collect()
    })
}

pub fn forget(ids: &[i64]) -> Result<(), String> {
    with(|c| { for i in ids { c.execute("DELETE FROM visits WHERE id=?1", [i])?; } Ok(()) })?;
    prune()
}

/// Everything from `since` on; 0 = all of it.
pub fn forget_since(since: i64) -> Result<(), String> {
    with(|c| c.execute("DELETE FROM visits WHERE at >= ?1", [since]))?;
    prune()
}

/// Icons would otherwise still show which sites were visited.
fn prune() -> Result<(), String> {
    with(|c| {
        let keep: HashSet<String> = c.prepare("SELECT DISTINCT url FROM visits UNION SELECT url FROM bookmarks WHERE url IS NOT NULL")?
            .query_map([], |r| r.get::<_, String>(0))?.filter_map(|u| u.ok()).map(|u| host_of(&u)).collect();
        let have: Vec<String> = c.prepare("SELECT host FROM icons")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        for h in have.iter().filter(|h| !keep.contains(*h)) { c.execute("DELETE FROM icons WHERE host=?1", [h])?; }
        c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").or(Ok(()))
    })
}

pub fn set_icon(host: &str, data: &str) {
    let _ = with(|c| c.execute("INSERT INTO icons(host,data) VALUES(?1,?2) ON CONFLICT(host) DO UPDATE SET data=?2 WHERE data<>?2", params![host, data]));
}

pub fn icons(hosts: &[String]) -> Result<HashMap<String, String>, String> {
    with(|c| {
        let mut q = c.prepare("SELECT data FROM icons WHERE host=?1")?;
        let mut out = HashMap::new();
        for h in hosts.iter().take(1000) { if let Some(d) = q.query_row([h], |r| r.get(0)).optional()? { out.insert(h.clone(), d); } }
        Ok(out)
    })
}

// ---------- bookmarks ----------

pub fn bookmarks() -> Result<Vec<Bookmark>, String> {
    with(|c| c.prepare("SELECT id,parent,title,url FROM bookmarks ORDER BY id")?.query_map([], |r| Ok(Bookmark { id: r.get(0)?, parent: r.get(1)?, title: r.get(2)?, url: r.get(3)? }))?.collect())
}

fn web(url: &str) -> bool { Url::parse(url).is_ok_and(|u| matches!(u.scheme(), "http" | "https")) }

pub fn bookmark_save(mut b: Bookmark) -> Result<Bookmark, String> {
    b.title = b.title.trim().chars().take(300).collect();
    if let Some(u) = &b.url { if !web(u) { return Err("Only web pages can be bookmarked.".into()); } }
    if b.title.is_empty() { b.title = b.url.as_deref().map(host_of).filter(|h| !h.is_empty()).ok_or("Give the folder a name.")?; }
    let all = bookmarks()?;
    if let Some(p) = b.parent {
        if !all.iter().any(|x| x.id == p && x.url.is_none()) { return Err("That folder is gone. Choose another.".into()); }
        // A folder can't end up inside itself.
        let mut at = Some(p);
        while let Some(i) = at { if i == b.id { return Err("A folder can't be moved into itself.".into()); } at = all.iter().find(|x| x.id == i).and_then(|x| x.parent); }
    }
    with(|c| {
        if b.id == 0 {
            c.execute("INSERT INTO bookmarks(parent,title,url) VALUES(?1,?2,?3)", params![b.parent, b.title, b.url])?;
            b.id = c.last_insert_rowid();
        } else { c.execute("UPDATE bookmarks SET parent=?2,title=?3,url=?4 WHERE id=?1", params![b.id, b.parent, b.title, b.url])?; }
        Ok(b)
    })
}

/// A folder goes with everything in it.
pub fn bookmark_delete(id: i64) -> Result<(), String> {
    with(|c| c.execute("WITH RECURSIVE t(i) AS (SELECT ?1 UNION SELECT b.id FROM bookmarks b JOIN t ON b.parent=t.i) DELETE FROM bookmarks WHERE id IN (SELECT i FROM t)", [id]))?;
    prune()
}

#[derive(Debug, PartialEq)]
enum Item { Folder { title: String, bar: bool, items: Vec<Item> }, Page { title: String, url: String } }

fn unescape(s: &str) -> String {
    let plain = s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&#x27;", "'").replace("&nbsp;", " ").replace("&amp;", "&");
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The bookmarks file every browser can export (<DL>, <DT>, <H3>, <A>).
fn parse_file(html: &str) -> Vec<Item> {
    let Ok(re) = regex::Regex::new(r#"(?is)<h3([^>]*)>(.*?)</h3>|<a\s([^>]*)>(.*?)</a>|<(/?)dl\b"#) else { return vec![] };
    let Ok(href) = regex::Regex::new(r#"(?is)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')"#) else { return vec![] };
    let mut stack: Vec<(String, bool, Vec<Item>)> = vec![(String::new(), false, vec![])];
    let (mut next, mut depth): (Option<(String, bool)>, usize) = (None, 0);
    for m in re.captures_iter(html) {
        if let Some(t) = m.get(2) { next = Some((unescape(t.as_str()), m[1].to_ascii_lowercase().contains("personal_toolbar_folder"))); }
        else if let (Some(a), Some(t)) = (m.get(3), m.get(4)) {
            let url = href.captures(a.as_str()).and_then(|c| c.get(1).or(c.get(2))).map(|u| u.as_str().replace("&amp;", "&")).unwrap_or_default();
            if web(&url) { if let Some(top) = stack.last_mut() { top.2.push(Item::Page { title: unescape(t.as_str()), url }); } }
        } else if m.get(5).is_some_and(|c| c.is_empty()) {
            // The outermost list is the file itself.
            depth += 1;
            if depth > 1 { let (t, bar) = next.take().unwrap_or_default(); stack.push((t, bar, vec![])); }
        } else {
            depth = depth.saturating_sub(1);
            if stack.len() > 1 { if let Some((title, bar, items)) = stack.pop() { if let Some(up) = stack.last_mut() { up.2.push(Item::Folder { title, bar, items }); } } }
        }
    }
    while stack.len() > 1 { if let Some((title, bar, items)) = stack.pop() { if let Some(up) = stack.last_mut() { up.2.push(Item::Folder { title, bar, items }); } } }
    stack.pop().map(|s| s.2).unwrap_or_default()
}

/// Returns how many pages were added. Pages that are already in the same folder are skipped.
pub fn bookmarks_import(path: &str) -> Result<usize, String> {
    let bad = "That file doesn't look like a bookmarks file. In your other browser choose Export bookmarks, then pick the HTML file it saves.";
    if !path.to_ascii_lowercase().ends_with(".html") && !path.to_ascii_lowercase().ends_with(".htm") { return Err(bad.into()); }
    if std::fs::metadata(path).map_err(|e| format!("Couldn't read that file: {e}"))?.len() > MAX_IMPORT { return Err("That file is too big to be a bookmarks file.".into()); }
    let items = parse_file(&String::from_utf8_lossy(&std::fs::read(path).map_err(|e| format!("Couldn't read that file: {e}"))?));
    if items.is_empty() { return Err(bad.into()); }
    fn put(c: &Connection, parent: Option<i64>, items: &[Item], n: &mut usize) -> rusqlite::Result<()> {
        for i in items {
            match i {
                Item::Page { title, url } => {
                    let title = if title.is_empty() { host_of(url) } else { title.chars().take(300).collect() };
                    *n += c.execute("INSERT INTO bookmarks(parent,title,url) SELECT ?1,?2,?3 WHERE NOT EXISTS(SELECT 1 FROM bookmarks WHERE parent IS ?1 AND url=?3)", params![parent, title, url])?;
                }
                Item::Folder { bar: true, items, .. } => put(c, parent, items, n)?,
                Item::Folder { title, items, .. } if !items.is_empty() => {
                    let title = if title.is_empty() { "Imported" } else { title };
                    let have: Option<i64> = c.query_row("SELECT id FROM bookmarks WHERE parent IS ?1 AND title=?2 AND url IS NULL", params![parent, title], |r| r.get(0)).optional()?;
                    let id = match have { Some(i) => i, None => { c.execute("INSERT INTO bookmarks(parent,title,url) VALUES(?1,?2,NULL)", params![parent, title])?; c.last_insert_rowid() } };
                    put(c, Some(id), items, n)?;
                }
                Item::Folder { .. } => {}
            }
        }
        Ok(())
    }
    with(|c| {
        let t = c.unchecked_transaction()?;
        let mut n = 0;
        put(&t, None, &items, &mut n)?;
        t.commit()?;
        Ok(n)
    })
}

// ---------- answers to sites, zoom ----------

pub fn site_answer(origin: &str, kind: &str) -> Option<bool> {
    with(|c| c.query_row("SELECT allow FROM sites WHERE origin=?1 AND kind=?2", [origin, kind], |r| r.get(0)).optional()).ok().flatten()
}

/// None = ask again next time.
pub fn site_set(origin: &str, kind: &str, allow: Option<bool>) -> Result<(), String> {
    with(|c| match allow {
        Some(a) => c.execute("INSERT OR REPLACE INTO sites(origin,kind,allow) VALUES(?1,?2,?3)", params![origin, kind, a]),
        None => c.execute("DELETE FROM sites WHERE origin=?1 AND kind=?2", [origin, kind]),
    }).map(|_| ())
}

pub fn site_rules(origin: Option<&str>) -> Result<Vec<SiteRule>, String> {
    with(|c| c.prepare("SELECT origin,kind,allow FROM sites WHERE ?1 IS NULL OR origin=?1 ORDER BY origin,kind")?.query_map([origin], |r| Ok(SiteRule { origin: r.get(0)?, kind: r.get(1)?, allow: r.get(2)? }))?.collect())
}

pub fn zoom(host: &str) -> f64 {
    with(|c| c.query_row("SELECT z FROM zoom WHERE host=?1", [host], |r| r.get(0)).optional()).ok().flatten().unwrap_or(1.0)
}

pub fn set_zoom(host: &str, z: f64) {
    let _ = with(|c| if (z - 1.0).abs() < 0.005 { c.execute("DELETE FROM zoom WHERE host=?1", [host]) } else { c.execute("INSERT OR REPLACE INTO zoom(host,z) VALUES(?1,?2)", params![host, z]) });
}

// ---------- downloads ----------

pub fn download_put(id: &str, at: i64, json: &str) { let _ = with(|c| c.execute("INSERT OR REPLACE INTO downloads(id,at,json) VALUES(?1,?2,?3)", params![id, at, json])); }
pub fn download_drop(id: &str) { let _ = with(|c| c.execute("DELETE FROM downloads WHERE id=?1", [id])); }
pub fn downloads() -> Vec<String> { with(|c| c.prepare("SELECT json FROM downloads ORDER BY at DESC LIMIT 300")?.query_map([], |r| r.get(0))?.collect()).unwrap_or_default() }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    #[test]
    fn history_groups_searches_and_forgets() {
        let _t = Temp::new();
        let (a, b) = ("https://eye-a.test/one", "https://eye-b.test/50%_off");
        visit(a, ""); retitle(a, "First page"); visit(a, "First page"); visit(b, "Sale"); visit(a, "First page");
        assert_eq!(top("eye-a.test", 5).unwrap()[0].count, 2, "a reload within seconds is one visit");
        assert_eq!(history("50%_off", None, 10).unwrap().len(), 1);
        assert!(history("50x_off", None, 10).unwrap().is_empty(), "% and _ are plain text");
        let l = history("eye-", None, 10).unwrap();
        assert!(l[0].at >= l[1].at && history("eye-", Some(l[0].id), 10).unwrap().len() == l.len() - 1);
        set_icon("eye-b.test", "data:x");
        forget(&history("eye-b.test", None, 10).unwrap().iter().map(|v| v.id).collect::<Vec<_>>()).unwrap();
        assert!(icons(&["eye-b.test".into()]).unwrap().is_empty(), "the icon goes with the last visit");
        forget_since(0).unwrap();
        assert!(history("", None, 10).unwrap().is_empty());
    }

    #[test]
    fn bookmarks_nest_and_delete_together() {
        let _t = Temp::new();
        let f = bookmark_save(Bookmark { title: " Work ".into(), ..Default::default() }).unwrap();
        let g = bookmark_save(Bookmark { title: "Inner".into(), parent: Some(f.id), ..Default::default() }).unwrap();
        let p = bookmark_save(Bookmark { title: "".into(), url: Some("https://eye-c.test/x".into()), parent: Some(g.id), ..Default::default() }).unwrap();
        assert_eq!((f.title.as_str(), p.title.as_str()), ("Work", "eye-c.test"));
        assert!(bookmark_save(Bookmark { parent: Some(g.id), ..f.clone() }).unwrap_err().contains("itself"));
        assert!(bookmark_save(Bookmark { title: "x".into(), url: Some("javascript:alert(1)".into()), ..Default::default() }).is_err());
        bookmark_delete(f.id).unwrap();
        assert!(bookmarks().unwrap().iter().all(|b| ![f.id, g.id, p.id].contains(&b.id)));
    }

    #[test]
    fn reads_an_exported_file() {
        let t = Temp::new();
        let html = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
<DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3><DL><p>
<DT><A HREF="https://imp-a.test/?a=1&amp;b=2" ICON="data:image/png;base64,x">A &amp; B</A><DT><H3>Import folder</H3><DL><p><DT><A HREF="https://imp-b.test/">Bee</A></DL><p></DL><p>
<DT><H3>Other</H3><DL><p><DT><A HREF="javascript:void(0)">script</A><DT><A HREF="chrome://x">c</A><DT><A HREF="https://imp-c.test/">Sea</A></DL><p></DL>"#;
        let p = t.put("b.html", html);
        assert_eq!(bookmarks_import(&p.to_string_lossy()).unwrap(), 3);
        assert_eq!(bookmarks_import(&p.to_string_lossy()).unwrap(), 0, "a second import adds nothing");
        let l = bookmarks().unwrap();
        let find = |t: &str| l.iter().find(|b| b.title == t).cloned().unwrap();
        assert_eq!((find("A & B").parent, find("A & B").url.unwrap().as_str()), (None, "https://imp-a.test/?a=1&b=2"));
        assert_eq!(find("Bee").parent, Some(find("Import folder").id));
        assert!(!l.iter().any(|b| b.title == "script" || b.title == "c"));
        assert!(bookmarks_import(&t.put("n.html", "<p>hi</p>").to_string_lossy()).is_err());
    }

    #[test]
    fn answers_and_zoom_can_be_reset() {
        let _t = Temp::new();
        assert_eq!(site_answer("https://eye-d.test", "camera"), None);
        site_set("https://eye-d.test", "camera", Some(false)).unwrap();
        assert_eq!(site_answer("https://eye-d.test", "camera"), Some(false));
        assert_eq!(site_rules(Some("https://eye-d.test")).unwrap().len(), 1);
        site_set("https://eye-d.test", "camera", None).unwrap();
        assert_eq!(site_answer("https://eye-d.test", "camera"), None);
        set_zoom("eye-d.test", 1.25); assert_eq!(zoom("eye-d.test"), 1.25);
        set_zoom("eye-d.test", 1.0); assert_eq!(zoom("eye-d.test"), 1.0);
    }
}
