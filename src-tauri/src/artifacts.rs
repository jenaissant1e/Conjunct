//! Things worth keeping from finished replies: pages, drawings, diagrams, documents and long code.
use crate::store::{self, Message, Session};
use crate::workspace::{blocking, io_reason, lock, now_ms, write_atomic};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const LONG: usize = 40;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub title: String,
    /// html | svg | mermaid | markdown | code
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub content: String,
    pub version: u32,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    pub pinned: bool,
}

// ---------- finding them ----------

#[derive(Debug, PartialEq)]
struct Found {
    title: String,
    kind: &'static str,
    language: Option<String>,
    content: String,
}

struct Block<'a> {
    info: &'a str,
    /// The last line of text above it, often its name.
    above: &'a str,
    body: String,
}

fn blocks(text: &str) -> Vec<Block<'_>> {
    let mut out: Vec<Block> = vec![];
    let (mut above, mut open): (&str, Option<(char, usize, Block)>) = ("", None);
    for line in text.lines() {
        let t = line.trim();
        let mark = t.chars().next().filter(|c| matches!(c, '`' | '~'));
        let n = mark.map_or(0, |c| t.chars().take_while(|x| *x == c).count());
        if let Some((c, len, b)) = &mut open {
            if mark == Some(*c) && n >= *len && n == t.len() {
                out.extend(open.take().map(|o| o.2));
                above = "";
            } else {
                b.body += line;
                b.body.push('\n');
            }
        } else if let Some(c) = mark.filter(|_| n >= 3) {
            open = Some((c, n, Block { info: t[n..].trim(), above, body: String::new() }));
        } else if !t.is_empty() {
            above = t;
        }
    }
    // A block that was never closed is incomplete, so it is not kept.
    out
}

fn between<'a>(s: &'a str, tag: &str) -> Option<&'a str> {
    let low = s.to_ascii_lowercase();
    let from = low.find(&format!("<{tag}"))?;
    let start = from + low[from..].find('>')? + 1;
    let end = start + low[start..].find(&format!("</{tag}>"))?;
    Some(s[start..end].trim()).filter(|t| !t.is_empty())
}

fn plain(s: &str) -> String {
    let t = s.trim().trim_start_matches(['#', '-', '*', '>', ' ']).replace(['*', '`', '_'], "");
    store::clip(t.trim().trim_end_matches(':'), 80)
}

fn file_name(s: &str) -> Option<String> {
    s.split(|c: char| c.is_whitespace() || "\"'`*()[]:,=".contains(c)).find(|w| {
        w.rsplit_once('.').is_some_and(|(a, b)| !a.is_empty() && (1..=5).contains(&b.len()) && b.chars().all(|c| c.is_ascii_alphanumeric()) && b.chars().any(|c| c.is_ascii_alphabetic()) && a.chars().any(char::is_alphanumeric) && !a.contains("//"))
    }).map(|w| store::clip(w, 80))
}

fn is_html(s: &str) -> bool {
    let low = s.trim_start().to_ascii_lowercase();
    (low.starts_with("<!doctype html") || low.starts_with("<html")) && low.contains("</html>")
}

fn is_svg(s: &str) -> bool {
    let low = s.trim().to_ascii_lowercase();
    (low.starts_with("<svg") || (low.starts_with("<?xml") && low.contains("<svg"))) && low.ends_with("</svg>")
}

fn classify(b: &Block) -> Option<Found> {
    let lang = b.info.split([' ', ',', '{', ':']).next().unwrap_or_default().to_ascii_lowercase();
    let content = b.body.trim_end().to_owned();
    if content.trim().is_empty() || matches!(lang.as_str(), "vision-memory" | "vision-preview") {
        return None;
    }
    let named = |fallback: String| {
        let above = plain(b.above);
        file_name(b.info).or_else(|| file_name(b.above)).or_else(|| (b.above.starts_with('#') || b.above.ends_with(':')).then_some(above).filter(|a| (3..=60).contains(&a.chars().count()))).unwrap_or(fallback)
    };
    let found = |title: String, kind, language| Some(Found { title, kind, language, content: content.clone() });
    if is_html(&content) {
        return found(between(&content, "title").map(plain).filter(|t| !t.is_empty()).unwrap_or_else(|| named("Web page".into())), "html", Some("html".into()));
    }
    if is_svg(&content) {
        return found(between(&content, "title").map(plain).filter(|t| !t.is_empty()).unwrap_or_else(|| named("Drawing".into())), "svg", Some("svg".into()));
    }
    if lang == "mermaid" {
        let own = content.lines().find_map(|l| l.trim().strip_prefix("title").map(|t| plain(t.trim_start_matches(':')))).filter(|t| !t.is_empty());
        return found(own.unwrap_or_else(|| named("Diagram".into())), "mermaid", Some("mermaid".into()));
    }
    if content.lines().count() <= LONG {
        return None;
    }
    if matches!(lang.as_str(), "md" | "markdown" | "mdx") {
        let head = content.lines().find(|l| l.starts_with('#')).map(plain).filter(|t| !t.is_empty());
        return found(head.unwrap_or_else(|| named("Document".into())), "markdown", Some("markdown".into()));
    }
    let shown = if lang.is_empty() { "Text".to_owned() } else { lang.chars().take(1).flat_map(char::to_uppercase).chain(lang.chars().skip(1)).collect() };
    found(named(format!("{shown} code")), "code", Some(lang).filter(|l| !l.is_empty()))
}

fn find(text: &str) -> Vec<Found> {
    let mut out: Vec<Found> = if is_html(text) { classify(&Block { info: "html", above: "", body: text.trim().into() }).into_iter().collect() } else { blocks(text).iter().filter_map(classify).collect() };
    // Two different things in one reply must not become versions of each other.
    let mut seen = HashSet::new();
    for f in &mut out {
        let base = f.title.clone();
        let mut n = 2;
        while !seen.insert(f.title.to_lowercase()) {
            f.title = format!("{base} {n}");
            n += 1;
        }
    }
    out
}

// ---------- keeping them ----------

/// Every version of each artifact, oldest first. One file per artifact.
type All = HashMap<String, Vec<Artifact>>;
static ALL: Mutex<Option<All>> = Mutex::new(None);

fn dir() -> PathBuf {
    paths::data_dir().join("artifacts")
}

fn read_all() -> All {
    let mut m = All::new();
    for e in std::fs::read_dir(dir()).into_iter().flatten().flatten() {
        let p = e.path();
        if p.extension().is_none_or(|x| x != "json") {
            continue;
        }
        match std::fs::read(&p).ok().and_then(|b| serde_json::from_slice::<Vec<Artifact>>(&b).ok()).filter(|v| !v.is_empty()) {
            Some(v) => {
                m.insert(v[0].id.clone(), v);
            }
            None => {
                let _ = std::fs::rename(&p, p.with_extension("damaged"));
            }
        }
    }
    m
}

fn with<R>(f: impl FnOnce(&mut All) -> R) -> R {
    f(lock(&ALL).get_or_insert_with(read_all))
}

fn write(v: &[Artifact]) -> Result<(), String> {
    std::fs::create_dir_all(dir()).map_err(|e| io_reason(&e))?;
    write_atomic(&dir().join(format!("{}.json", v[0].id)), &serde_json::to_vec(v).map_err(|e| e.to_string())?)
}

/// Adds a version (or the first one) and returns it; None when nothing is new.
fn add(all: &mut All, s: &Session, m: &Message, f: Found) -> Option<Artifact> {
    let now = now_ms();
    let old = all.values_mut().find(|v| v.last().is_some_and(|a| a.session_id == s.meta.id && a.kind == f.kind && a.title.to_lowercase() == f.title.to_lowercase()));
    let last = old.as_ref().and_then(|v| v.last());
    if last.is_some_and(|a| a.content == f.content) {
        return None;
    }
    let a = Artifact {
        id: last.map_or_else(store::new_id, |a| a.id.clone()),
        session_id: s.meta.id.clone(),
        message_id: m.id.clone(),
        title: f.title,
        kind: f.kind.into(),
        language: f.language,
        content: f.content,
        version: last.map_or(1, |a| a.version + 1),
        created_at: last.map_or(now, |a| a.created_at),
        updated_at: now,
        brand: m.brand.clone(),
        pinned: last.is_some_and(|a| a.pinned),
    };
    match old {
        Some(v) => v.push(a.clone()),
        None => {
            all.insert(a.id.clone(), vec![a.clone()]);
        }
    }
    Some(a)
}

/// Collects artifacts from a finished reply and tells the window about each.
pub fn extract(app: &AppHandle, s: &Session, m: &Message) {
    if !store::settings().capabilities.artifacts {
        return;
    }
    for a in keep(s, m) {
        let _ = app.emit("vc:artifact", &a);
    }
}

fn keep(s: &Session, m: &Message) -> Vec<Artifact> {
    let found = find(&m.text());
    if found.is_empty() {
        return vec![];
    }
    with(|all| {
        let new: Vec<Artifact> = found.into_iter().filter_map(|f| add(all, s, m, f)).collect();
        for a in &new {
            if let Err(e) = all.get(&a.id).map_or(Ok(()), |v| write(v)) {
                eprintln!("artifacts: {e}");
            }
        }
        new
    })
}

const GONE: &str = "That artifact no longer exists.";

#[tauri::command]
pub async fn artifacts_list(session_id: Option<String>) -> Result<Vec<Artifact>, String> {
    blocking(move || {
        let mut l: Vec<Artifact> = with(|all| all.values().filter_map(|v| v.last()).filter(|a| session_id.as_ref().is_none_or(|s| *s == a.session_id)).cloned().collect());
        l.sort_by_key(|a| std::cmp::Reverse((a.pinned, a.updated_at)));
        Ok(l)
    })
    .await
}

#[tauri::command]
pub async fn artifact_versions(id: String) -> Result<Vec<Artifact>, String> {
    blocking(move || with(|all| all.get(&id).cloned()).ok_or_else(|| GONE.into())).await
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct ArtifactPatch {
    title: Option<String>,
    content: Option<String>,
    pinned: Option<bool>,
}

fn update(all: &mut All, id: &str, p: ArtifactPatch) -> Result<Artifact, String> {
    let versions = all.get_mut(id).ok_or(GONE)?;
    let before = versions.clone();
    let title = p.title.map(|t| store::clip(&t, 120));
    if title.as_deref() == Some("") {
        return Err("Give it a name.".into());
    }
    if let Some(c) = p.content.filter(|c| versions.last().is_some_and(|a| a.content != *c)) {
        let last = versions.last().cloned().ok_or(GONE)?;
        versions.push(Artifact { content: c, version: last.version + 1, updated_at: now_ms(), ..last });
    }
    // The name and the pin belong to the artifact, not to one version.
    for a in versions.iter_mut() {
        if let Some(t) = &title {
            a.title = t.clone();
        }
        a.pinned = p.pinned.unwrap_or(a.pinned);
    }
    if let Err(e) = write(versions) {
        *versions = before;
        return Err(e);
    }
    versions.last().cloned().ok_or_else(|| GONE.into())
}

#[tauri::command]
pub async fn artifact_update(id: String, patch: ArtifactPatch) -> Result<Artifact, String> {
    blocking(move || with(|all| update(all, &id, patch))).await
}

#[tauri::command]
pub async fn artifact_delete(id: String) -> Result<(), String> {
    blocking(move || {
        with(|all| {
            if !all.contains_key(&id) {
                return Ok(());
            }
            match std::fs::remove_file(dir().join(format!("{id}.json"))) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("Couldn't delete it: {}", io_reason(&e))),
                _ => {}
            }
            all.remove(&id);
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub async fn artifact_save(id: String, path: String) -> Result<(), String> {
    blocking(move || {
        if !Path::new(&path).is_absolute() {
            return Err("Choose where to save the file.".into());
        }
        let content = with(|all| all.get(&id).and_then(|v| v.last()).map(|a| a.content.clone())).ok_or(GONE)?;
        write_atomic(Path::new(&path), content.as_bytes())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Part, SessionMeta};

    fn long(n: usize) -> String {
        (0..n).map(|i| format!("line {i}\n")).collect()
    }

    #[test]
    fn finds_what_is_worth_keeping() {
        let t = format!("Here is the page:\n```html\n<!DOCTYPE html>\n<html><head><title>Tic Tac Toe</title></head><body></body></html>\n```\nshort\n```js\nlet a = 1\n```\n### `src/main.rs`\n```rust\n{}```\n```mermaid\nflowchart TD\nA-->B\n```\n```xml\n<svg viewBox=\"0 0 1 1\"><title>Dot</title></svg>\n```\n~~~markdown\n# My plan\n```js\nx\n```\n{}~~~\n```python\n{}", long(41), long(41), long(60));
        let f = find(&t);
        assert_eq!(f.iter().map(|x| (x.kind, x.title.as_str())).collect::<Vec<_>>(), [("html", "Tic Tac Toe"), ("code", "src/main.rs"), ("mermaid", "Diagram"), ("svg", "Dot"), ("markdown", "My plan")]);
        assert!(f[4].content.contains("```js"));
        assert_eq!(f[1].language.as_deref(), Some("rust"));
        assert!(find(&format!("```rust\n{}```", long(40))).is_empty());
        assert!(find("```html\n<div>part</div>\n```").is_empty());
        assert_eq!(find("<!doctype html><html><body>x</body></html>")[0].kind, "html");
        assert_eq!(find("```mermaid\ngraph\n```\n```mermaid\npie\n```")[1].title, "Diagram 2");
        find("```\n``` é\n~~~\n```é\n");
    }

    #[test]
    fn same_title_becomes_a_new_version() {
        let s = Session { meta: SessionMeta { id: "s".into(), ..Default::default() }, ..Default::default() };
        let page = |x: &str| Message { id: x.into(), parts: vec![Part::Text { text: format!("```html\n<html><title>App</title>{x}</html>\n```") }], ..Default::default() };
        let mut all = All::new();
        let mut go = |s: &Session, x: &str| find(&page(x).text()).into_iter().filter_map(|f| add(&mut all, s, &page(x), f)).next();
        let a = go(&s, "1").unwrap();
        assert!(go(&s, "1").is_none());
        let b = go(&s, "2").unwrap();
        assert_eq!((a.version, b.version, a.id == b.id, b.message_id.as_str()), (1, 2, true, "2"));
        let other = Session { meta: SessionMeta { id: "t".into(), ..Default::default() }, ..Default::default() };
        assert_ne!(go(&other, "2").unwrap().id, a.id);
        assert_eq!(all[&a.id].len(), 2);
    }
}
