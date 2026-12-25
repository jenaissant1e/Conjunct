//! Collects what an engine sends into one message: tells the window every 30 ms, saves it every few seconds.
use super::models::{self, Model};
use super::parse::{Ev, ToolPatch};
use super::prompt::{MemoryFilter, Note, Out};
use super::{emit, APP};
use crate::store::{self, ContextUse, Message, Part, ToolCall};
use crate::vault;
use crate::workspace::{blocking, lock};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SAVE_EVERY: Duration = Duration::from_secs(4);
/// More than this in one reply is a mistake, not memory.
const NOTES_MAX: usize = 5;

pub struct Sink {
    session: String,
    message: String,
    live: Arc<Mutex<Message>>,
    model_key: String,
    model_name: String,
    context: u64,
    /// The project whose vault takes notes, when notes are on.
    vault: Option<String>,
    filter: MemoryFilter,
    notes: usize,
    text: String,
    think: String,
    seg: String,
    closed: bool,
    dirty: bool,
    saved: Instant,
    auto_title: Option<String>,
    /// The engine's own title is only trusted when it saw nothing but the user's words.
    pub titles: bool,
}

impl Sink {
    pub fn new(session: &str, live: Arc<Mutex<Message>>, vault: Option<String>, model: &Model, auto_title: Option<String>) -> Sink {
        let message = lock(&live).id.clone();
        Sink {
            session: session.into(),
            message,
            live,
            model_key: model.key.clone(),
            model_name: model.name.clone(),
            context: model.context.unwrap_or(0),
            vault,
            filter: MemoryFilter::default(),
            notes: 0,
            text: String::new(),
            think: String::new(),
            seg: String::new(),
            closed: false,
            dirty: false,
            saved: Instant::now(),
            auto_title,
            titles: false,
        }
    }

    fn event(&self, mut v: Value) {
        v["sessionId"] = json!(self.session);
        v["messageId"] = json!(self.message);
        emit("vc:turn", &v);
    }

    /// Nothing has arrived yet, so the turn can still be started over.
    pub fn untouched(&self) -> bool {
        self.text.is_empty() && self.think.is_empty() && lock(&self.live).parts.is_empty()
    }

    /// Ignore whatever still arrives (the user pressed stop).
    pub fn close(&mut self) {
        self.closed = true;
    }

    pub fn closed(&self) -> bool {
        self.closed
    }

    pub async fn push(&mut self, e: Ev) {
        if self.closed && !matches!(e, Ev::Usage { .. }) {
            return;
        }
        match e {
            Ev::Text { seg, text } => {
                let new = !self.seg.is_empty() && self.seg != seg;
                self.seg = seg;
                let after_text = !self.text.is_empty() || (self.think.is_empty() && matches!(lock(&self.live).parts.last(), Some(Part::Text { .. })));
                let text = if new && after_text { format!("\n\n{text}") } else { text };
                let out = if self.vault.is_some() { self.filter.feed(&text) } else { vec![Out::Text(text)] };
                self.show(out).await;
            }
            Ev::Think(t) => {
                if !self.text.is_empty() {
                    self.flush();
                }
                self.think += &t;
            }
            Ev::Tool(p) => {
                self.tool(p).await;
            }
            Ev::Usage { used, size } => {
                if size > 0 && size != self.context {
                    self.context = size;
                    models::learn_context(&self.model_key, size);
                }
                if used > 0 && self.context > 0 {
                    lock(&self.live).usage = Some(ContextUse { used, size: self.context });
                    self.event(json!({"type":"usage","used":used,"size":self.context}));
                }
            }
            Ev::Title(t) => self.title(t).await,
        }
    }

    async fn show(&mut self, out: Vec<Out>) {
        for o in out {
            match o {
                Out::Text(t) => {
                    if !self.think.is_empty() {
                        self.flush();
                    }
                    self.text += &t;
                }
                Out::Note(n) => self.note(n).await,
            }
        }
    }

    pub async fn tool(&mut self, p: ToolPatch) -> ToolCall {
        let held = self.filter.pause();
        self.show(held).await;
        self.flush();
        let tool = {
            let mut m = lock(&self.live);
            let i = m.parts.iter().position(|x| matches!(x, Part::Tool { tool } if tool.id == p.id)).unwrap_or_else(|| {
                m.parts.push(Part::Tool { tool: ToolCall::default() });
                m.parts.len() - 1
            });
            let Part::Tool { tool } = &mut m.parts[i] else { return ToolCall::default() };
            p.apply(tool);
            tool.clone()
        };
        self.dirty = true;
        self.event(json!({"type":"tool","tool":tool}));
        tool
    }

    async fn note(&mut self, n: Note) {
        self.flush();
        self.notes += 1;
        let Some(project) = self.vault.clone().filter(|_| self.notes <= NOTES_MAX) else { return };
        let by = self.model_name.clone();
        let title = n.title.clone();
        let saved = blocking(move || {
            let app = APP.get().ok_or("The app is not running.")?;
            vault::remember(app, &project, &n.title, &n.text, &by)
        })
        .await;
        match saved {
            Ok(meta) => {
                lock(&self.live).parts.push(Part::Memory { title: meta.title.clone(), path: meta.id.clone() });
                self.dirty = true;
                self.event(json!({"type":"memory","title":meta.title,"path":meta.id}));
            }
            Err(e) => self.text += &format!("\n\n(The note \"{title}\" could not be saved: {e})\n\n"),
        }
    }

    async fn title(&mut self, t: String) {
        let t = store::clip(&t, 80);
        if !self.titles || t.is_empty() || t.to_lowercase().starts_with("new session") {
            return;
        }
        let Some(old) = self.auto_title.take() else { return };
        let (id, new) = (self.session.clone(), t.clone());
        let done = blocking(move || {
            store::update_session(&id, |s| {
                // The user may have renamed it already.
                if s.meta.title != old {
                    return Err(String::new());
                }
                s.meta.title = new;
                Ok(())
            })
        })
        .await;
        if done.is_ok() {
            self.event(json!({"type":"title","title":t}));
        }
    }

    fn flush(&mut self) {
        for thinking in [true, false] {
            let delta = std::mem::take(if thinking { &mut self.think } else { &mut self.text });
            if delta.is_empty() {
                continue;
            }
            {
                let mut m = lock(&self.live);
                match (m.parts.last_mut(), thinking) {
                    (Some(Part::Thinking { text }), true) | (Some(Part::Text { text }), false) => text.push_str(&delta),
                    (_, true) => m.parts.push(Part::Thinking { text: delta.clone() }),
                    (_, false) => m.parts.push(Part::Text { text: delta.clone() }),
                }
            }
            self.dirty = true;
            self.event(json!({"type": if thinking { "thinking" } else { "text" }, "delta": delta}));
        }
    }

    pub async fn tick(&mut self) {
        self.flush();
        if !self.dirty || self.saved.elapsed() < SAVE_EVERY {
            return;
        }
        self.dirty = false;
        let (id, m) = (self.session.clone(), self.message());
        let _ = blocking(move || {
            store::update_session(&id, |s| {
                // Never overwrite the final version.
                match s.messages.iter_mut().find(|x| x.id == m.id && x.status.as_deref() == Some("streaming")) {
                    Some(x) => *x = m,
                    None => return Err(String::new()),
                }
                Ok(())
            })
        })
        .await;
        self.saved = Instant::now();
    }

    /// The reply has ended: release held text and tidy up.
    pub async fn finish(&mut self) {
        let out = self.filter.finish();
        self.show(out).await;
        self.flush();
        let mut m = lock(&self.live);
        for p in &mut m.parts {
            if let Part::Text { text } = p {
                text.truncate(text.trim_end().len());
            }
        }
        m.parts.retain(|p| !matches!(p, Part::Text { text } | Part::Thinking { text } if text.trim().is_empty()));
    }

    pub fn message(&self) -> Message {
        lock(&self.live).clone()
    }

    pub fn set_message(&self, m: Message) {
        *lock(&self.live) = m;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_one_message_from_many_pieces() {
        tauri::async_runtime::block_on(async {
            let live = Arc::new(Mutex::new(Message { id: "m".into(), ..Default::default() }));
            let mut s = Sink::new("s-sink", live, None, &Model { name: "X".into(), context: Some(100), ..Default::default() }, None);
            assert!(s.untouched());
            let t = |seg: &str, text: &str| Ev::Text { seg: seg.into(), text: text.into() };
            s.push(Ev::Think("hm".into())).await;
            s.push(t("1", "Hel")).await;
            s.push(t("1", "lo")).await;
            s.push(t("2", "Next")).await;
            s.push(Ev::Tool(ToolPatch { id: "c".into(), title: Some("ls".into()), status: Some("running".into()), ..Default::default() })).await;
            s.push(Ev::Tool(ToolPatch { id: "c".into(), status: Some("done".into()), ..Default::default() })).await;
            s.push(Ev::Usage { used: 7, size: 0 }).await;
            s.push(t("3", "End \n")).await;
            s.close();
            s.push(t("3", "late")).await;
            s.finish().await;
            let m = s.message();
            assert_eq!(m.parts.len(), 4);
            assert_eq!(m.parts[0], Part::Thinking { text: "hm".into() });
            assert_eq!(m.parts[1], Part::Text { text: "Hello\n\nNext".into() });
            assert!(matches!(&m.parts[2], Part::Tool { tool } if tool.status == "done" && tool.title == "ls"));
            assert_eq!(m.parts[3], Part::Text { text: "End".into() });
            assert_eq!(m.usage, Some(ContextUse { used: 7, size: 100 }));
        });
    }
}
