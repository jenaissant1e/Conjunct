//! Conversations on disk: one JSON file each, plus a small index so the list is instant.
use crate::files::{lock, mtime_ms, read_or_quarantine, write_atomic};
use crate::model::{Message, Part, Session, SessionMeta};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    meta: SessionMeta,
    mtime: i64,
    size: u64,
    streaming: bool,
}

struct Inner {
    data: PathBuf,
    index: Mutex<Option<HashMap<String, Entry>>>,
    /// Held for every load-change-save, so a rename during a reply never loses either.
    write: Mutex<()>,
    pending: AtomicBool,
}

#[derive(Clone)]
pub struct SessionStore(Arc<Inner>);

fn stamp(p: &Path) -> (i64, u64) {
    std::fs::metadata(p).map(|m| (mtime_ms(&m), m.len())).unwrap_or_default()
}

pub fn clip(s: &str, max: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// No tool can still be running once its reply has ended.
pub fn stop_tools(m: &mut Message) {
    for p in &mut m.parts {
        if let Part::Tool { tool } = p {
            if matches!(tool.status.as_str(), "running" | "pending") {
                tool.status = "failed".into();
            }
        }
    }
}

impl SessionStore {
    /// `data` is the app's data folder; chats go into `sessions` inside it.
    pub fn new(data: PathBuf) -> Self {
        SessionStore(Arc::new(Inner { data, index: Mutex::new(None), write: Mutex::new(()), pending: AtomicBool::new(false) }))
    }

    pub fn dir(&self) -> PathBuf {
        let d = self.0.data.join("sessions");
        let _ = std::fs::create_dir_all(&d);
        d
    }

    fn damaged(&self) -> PathBuf {
        self.0.data.join("damaged")
    }

    pub fn file(&self, id: &str) -> Result<PathBuf, String> {
        if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err("That chat id is not valid.".into());
        }
        Ok(self.dir().join(format!("{id}.json")))
    }

    fn index_file(&self) -> PathBuf {
        // Outside sessions/ so it is never mistaken for a chat.
        self.0.data.join("sessions-index.json")
    }

    fn build_index(&self) -> HashMap<String, Entry> {
        let mut known: HashMap<String, Entry> = std::fs::read(self.index_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let mut out = HashMap::new();
        for e in std::fs::read_dir(self.dir()).into_iter().flatten().flatten() {
            let p = e.path();
            if p.extension().is_none_or(|x| x != "json") {
                continue;
            }
            let id = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let (mtime, size) = stamp(&p);
            if let Some(k) = known.remove(&id).filter(|k| k.mtime == mtime && k.size == size) {
                out.insert(id, k);
            } else if let Some(s) = read_or_quarantine::<Session>(&p, &self.damaged()) {
                if s.meta.id == id {
                    out.insert(id, Entry { streaming: s.messages.iter().any(Message::streaming), meta: s.meta, mtime, size });
                }
            }
        }
        out
    }

    fn with_index<R>(&self, f: impl FnOnce(&mut HashMap<String, Entry>) -> R) -> R {
        f(lock(&self.0.index).get_or_insert_with(|| self.build_index()))
    }

    /// The index is only a cache, so it is written a little later and at most every two seconds.
    fn write_index_soon(&self) {
        if self.0.pending.swap(true, SeqCst) {
            return;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(2));
            me.0.pending.store(false, SeqCst);
            if let Ok(b) = me.with_index(|i| serde_json::to_vec(i)) {
                let _ = write_atomic(&me.index_file(), &b);
            }
        });
    }

    pub fn list(&self) -> Vec<SessionMeta> {
        let mut l: Vec<SessionMeta> = self.with_index(|i| i.values().map(|e| e.meta.clone()).collect());
        l.sort_by_key(|m| std::cmp::Reverse(m.updated_at));
        l
    }

    pub fn meta(&self, id: &str) -> Option<SessionMeta> {
        self.with_index(|i| i.get(id).map(|e| e.meta.clone()))
    }

    pub fn load(&self, id: &str) -> Result<Session, String> {
        let p = self.file(id)?;
        if !p.is_file() {
            return Err("That chat no longer exists.".into());
        }
        read_or_quarantine(&p, &self.damaged()).ok_or_else(|| "That chat's file is damaged. It was moved to the \"damaged\" folder in the app's data.".into())
    }

    fn write(&self, s: &Session) -> Result<SessionMeta, String> {
        let p = self.file(&s.meta.id)?;
        let mut s = s.clone();
        s.meta.message_count = s.messages.len() as u32;
        s.meta.preview = s.messages.iter().rev().find(|m| m.role == "user").map(|m| clip(&m.text(), 120)).unwrap_or_default();
        write_atomic(&p, &serde_json::to_vec(&s).map_err(|e| e.to_string())?)?;
        let (mtime, size) = stamp(&p);
        let entry = Entry { meta: s.meta.clone(), mtime, size, streaming: s.messages.iter().any(Message::streaming) };
        self.with_index(|i| i.insert(s.meta.id.clone(), entry));
        self.write_index_soon();
        Ok(s.meta)
    }

    /// Replaces the whole session. To change part of one that may be in use, prefer `update`.
    pub fn save(&self, s: &Session) -> Result<(), String> {
        let _w = lock(&self.0.write);
        self.write(s).map(|_| ())
    }

    /// Load, change and save as one step.
    pub fn update<R>(&self, id: &str, f: impl FnOnce(&mut Session) -> Result<R, String>) -> Result<(Session, R), String> {
        let _w = lock(&self.0.write);
        let mut s = self.load(id)?;
        let r = f(&mut s)?;
        s.meta = self.write(&s)?;
        Ok((s, r))
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        let _w = lock(&self.0.write);
        match std::fs::remove_file(self.file(id)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("Couldn't delete that chat: {}", crate::files::io_reason(&e))),
            _ => {}
        }
        self.with_index(|i| i.remove(id));
        self.write_index_soon();
        Ok(())
    }

    /// Replies that were running when the app closed or crashed can't continue.
    pub fn close_interrupted(&self) {
        let ids: Vec<String> = self.with_index(|i| i.values().filter(|e| e.streaming).map(|e| e.meta.id.clone()).collect());
        for id in ids {
            let _ = self.update(&id, |s| {
                s.native.clear();
                for m in s.messages.iter_mut().filter(|m| m.streaming()) {
                    m.status = Some("cancelled".into());
                    stop_tools(m);
                }
                Ok(())
            });
        }
    }
}
