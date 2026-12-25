//! Reusable system prompts, kept in `presets.json`. Nothing here ever uses the network.
use crate::files::{io_reason, keep_damaged, lock, new_id, now_iso, read_optional, write_atomic};
use crate::ipc::{Preset, PresetDraft, PresetError, PresetImport};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const VERSION: u64 = 1;
const BODY_MAX: usize = 20_000;
pub const FILE_MAX: u64 = 20 * 1024 * 1024;
const LOCKED: &str = "Built-in presets can't be changed. Duplicate it and change the copy.";
const GONE: &str = "That preset no longer exists.";
const NOT_ONE: &str = "That file is not a preset library.";
const NEWER: &str = "That file was made by a newer version of Conjunct.";

pub fn builtins() -> &'static [Preset] {
    static LIST: OnceLock<Vec<Preset>> = OnceLock::new();
    // Part of the program, and read by a test, so it can't be damaged.
    LIST.get_or_init(|| serde_json::from_str(include_str!("../data/builtin_presets.json")).unwrap_or_default())
}

/// Where new ids and dates come from; the tests count instead.
pub trait Make {
    fn id(&mut self) -> String;
    fn now(&mut self) -> String;
}

pub struct Real;
impl Make for Real {
    fn id(&mut self) -> String {
        new_id()
    }
    fn now(&mut self) -> String {
        now_iso()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Op {
    Save { draft: PresetDraft },
    Duplicate { id: String },
    Delete { id: String },
}

fn is_builtin(id: &str) -> bool {
    builtins().iter().any(|p| p.id == id)
}

fn line(s: &str, max: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

fn tidy(title: &str, body: &str, tags: &[String]) -> Result<(String, String, Vec<String>), String> {
    let (title, body) = (line(title, 120), body.trim().to_owned());
    if title.is_empty() {
        return Err("Give the preset a title.".into());
    }
    if body.is_empty() {
        return Err("Write what the AI should be told.".into());
    }
    if body.chars().count() > BODY_MAX {
        return Err("The preset is too long. Keep it under 20,000 characters.".into());
    }
    let mut out: Vec<String> = vec![];
    for t in tags.iter().map(|t| line(t, 32)) {
        if !t.is_empty() && out.len() < 12 && !out.iter().any(|x| x.to_lowercase() == t.to_lowercase()) {
            out.push(t);
        }
    }
    Ok((title, body, out))
}

pub fn apply(own: &mut Vec<Preset>, op: Op, make: &mut impl Make) -> Result<(), String> {
    match op {
        Op::Save { draft: d } => {
            let id = d.id.filter(|i| !i.is_empty());
            if id.as_deref().is_some_and(is_builtin) {
                return Err(LOCKED.into());
            }
            let (title, body, tags) = tidy(&d.title, &d.body, &d.tags)?;
            match id {
                Some(id) => {
                    let p = own.iter_mut().find(|p| p.id == id).ok_or(GONE)?;
                    (p.title, p.body, p.tags, p.updated_at) = (title, body, tags, make.now());
                }
                None => {
                    let at = make.now();
                    own.push(Preset { id: make.id(), title, body, tags, created_at: at.clone(), updated_at: at, builtin: false });
                }
            }
        }
        Op::Duplicate { id } => {
            let p = builtins().iter().chain(own.iter()).find(|p| p.id == id).cloned().ok_or(GONE)?;
            let at = make.now();
            own.push(Preset { id: make.id(), title: format!("{} (copy)", line(&p.title, 113)), created_at: at.clone(), updated_at: at, builtin: false, ..p });
        }
        Op::Delete { id } => {
            if is_builtin(&id) {
                return Err(LOCKED.into());
            }
            let i = own.iter().position(|p| p.id == id).ok_or(GONE)?;
            own.remove(i);
        }
    }
    Ok(())
}

fn entries(text: &str) -> Result<Vec<Value>, String> {
    let v: Value = serde_json::from_str(text).map_err(|_| NOT_ONE)?;
    if v.get("schema_version").and_then(Value::as_f64).is_some_and(|n| n > VERSION as f64) {
        return Err(NEWER.into());
    }
    match v {
        // Files from before versions were just the list.
        Value::Array(l) => Ok(l),
        Value::Object(mut o) => match o.remove("presets") {
            Some(Value::Array(l)) => Ok(l),
            _ => Err(NOT_ONE.into()),
        },
        _ => Err(NOT_ONE.into()),
    }
}

enum Entry {
    Skipped,
    Taken(Preset),
}

fn entry(v: &Value, own: &[Preset], at: &mut Option<String>, make: &mut impl Make) -> Result<Entry, String> {
    let o = v.as_object().ok_or("This is not a preset.")?;
    let text = |k: &str| o.get(k).and_then(Value::as_str);
    let id = text("id").unwrap_or_default();
    if o.get("builtin") == Some(&Value::Bool(true)) && is_builtin(id) {
        return Ok(Entry::Skipped);
    }
    let title = text("title").ok_or("\"title\" must be text.")?;
    // The first files called the body "text".
    let body = o.get("body").filter(|b| !b.is_null()).or_else(|| o.get("text")).and_then(Value::as_str).ok_or("\"body\" must be text.")?;
    let tags = match o.get("tags") {
        None | Some(Value::Null) => vec![],
        Some(t) => serde_json::from_value::<Vec<String>>(t.clone()).map_err(|_| "\"tags\" must be a list of words.")?,
    };
    let (title, body, tags) = tidy(title, body, &tags)?;
    let free = !id.is_empty() && !is_builtin(id) && !own.iter().any(|p| p.id == id);
    let id = if free { id.to_owned() } else { make.id() };
    let created_at = text("created_at").map(str::to_owned).unwrap_or_else(|| at.get_or_insert_with(|| make.now()).clone());
    let updated_at = text("updated_at").map(str::to_owned).unwrap_or_else(|| created_at.clone());
    Ok(Entry::Taken(Preset { id, title, body, tags, created_at, updated_at, builtin: false }))
}

/// Adds the entries of a library. A bad one is reported and never stops the rest.
pub fn import_text(own: &mut Vec<Preset>, text: &str, make: &mut impl Make) -> Result<PresetImport, String> {
    let (mut added, mut skipped, mut errors, mut at) = (0, 0, vec![], None);
    for (i, v) in entries(text)?.iter().enumerate() {
        match entry(v, own, &mut at, make) {
            Ok(Entry::Skipped) => skipped += 1,
            Ok(Entry::Taken(p)) => {
                own.push(p);
                added += 1;
            }
            Err(message) => errors.push(PresetError { index: i as u32, title: v.get("title").and_then(Value::as_str).unwrap_or_default().into(), message }),
        }
    }
    Ok(PresetImport { added, skipped, errors, presets: vec![] })
}

/// The user's own presets, and whether something in the file could not be read.
pub fn parse(text: Option<&str>, make: &mut impl Make) -> Result<(Vec<Preset>, bool), String> {
    let (Some(text), mut own) = (text, vec![]) else { return Ok((vec![], false)) };
    match import_text(&mut own, text, make) {
        Ok(r) => Ok((own, !r.errors.is_empty())),
        // Never overwrite what a newer version wrote.
        Err(e) if e == NEWER => Err(e),
        Err(_) => Ok((vec![], true)),
    }
}

pub fn format(presets: &[Preset]) -> Result<String, String> {
    serde_json::to_string_pretty(&serde_json::json!({ "schema_version": VERSION, "presets": presets })).map_err(|e| e.to_string())
}

fn all(own: &[Preset]) -> Vec<Preset> {
    builtins().iter().chain(own).cloned().collect()
}

pub struct PresetStore {
    file: PathBuf,
    write: Mutex<()>,
}

impl PresetStore {
    pub fn new(file: PathBuf) -> Self {
        PresetStore { file, write: Mutex::new(()) }
    }

    fn load(&self) -> Result<Vec<Preset>, String> {
        let text = read_optional(&self.file)?;
        let (own, damaged) = parse(text.as_deref(), &mut Real)?;
        if damaged {
            keep_damaged(&self.file)?;
            self.save(&own)?;
        }
        Ok(own)
    }

    fn save(&self, own: &[Preset]) -> Result<(), String> {
        write_atomic(&self.file, format(own)?.as_bytes())
    }

    pub fn list(&self) -> Result<Vec<Preset>, String> {
        let _w = lock(&self.write);
        Ok(all(&self.load()?))
    }

    pub fn find(&self, id: &str) -> Option<Preset> {
        self.list().ok()?.into_iter().find(|p| p.id == id)
    }

    pub fn change(&self, op: Op) -> Result<Vec<Preset>, String> {
        let _w = lock(&self.write);
        let mut own = self.load()?;
        apply(&mut own, op, &mut Real)?;
        self.save(&own)?;
        Ok(all(&own))
    }

    pub fn import(&self, from: &Path) -> Result<PresetImport, String> {
        let fail = |e: std::io::Error| format!("Couldn't read {}: {}", from.display(), io_reason(&e));
        if std::fs::metadata(from).map_err(fail)?.len() > FILE_MAX {
            return Err("That file is too large for a preset library.".into());
        }
        let text = String::from_utf8(std::fs::read(from).map_err(fail)?).map_err(|_| NOT_ONE)?;
        let _w = lock(&self.write);
        let mut own = self.load()?;
        let mut r = import_text(&mut own, text.trim_start_matches('\u{feff}'), &mut Real)?;
        self.save(&own)?;
        r.presets = all(&own);
        Ok(r)
    }

    pub fn export(&self, to: &Path) -> Result<(), String> {
        write_atomic(to, format(&self.list()?)?.as_bytes())
    }
}
