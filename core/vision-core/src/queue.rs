//! Messages waiting for their turn, per conversation, kept in `queues.json`.
use crate::files::{keep_damaged, lock, new_id, now_iso, read_optional, write_atomic};
use crate::ipc::{QueueStatus, QueueUpdate, QueuedMessage};
use crate::model::Attachment;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

const VERSION: u32 = 1;
const EMPTY: &str = "Write a message first.";

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Op {
    Push { item: QueuedMessage },
    Edit { id: String, text: String },
    Remove { id: String },
    Promote { id: String },
    Reorder { conversation_id: String, ids: Vec<String> },
    Status {
        id: String,
        status: QueueStatus,
        #[serde(default)]
        error: Option<String>,
    },
    /// Failed messages get another go.
    Flush { conversation_id: String },
    /// The reply is over: what was sent leaves the queue.
    Settle { conversation_id: String },
    Clear { conversation_id: String },
}

#[derive(Serialize, Deserialize)]
struct File {
    schema_version: u32,
    items: Vec<QueuedMessage>,
}

pub fn of(l: &[QueuedMessage], conversation: &str) -> Vec<QueuedMessage> {
    l.iter().filter(|m| m.conversation_id == conversation).cloned().collect()
}

fn again(m: &mut QueuedMessage) {
    m.status = QueueStatus::Queued;
    m.error = None;
}

fn find<'a>(l: &'a mut [QueuedMessage], id: &str) -> Result<&'a mut QueuedMessage, String> {
    l.iter_mut().find(|m| m.id == id).ok_or_else(|| "That message is no longer in the queue.".into())
}

fn waiting<'a>(l: &'a mut [QueuedMessage], id: &str) -> Result<&'a mut QueuedMessage, String> {
    let m = find(l, id)?;
    if m.status == QueueStatus::Sending { Err("That message is already being sent.".into()) } else { Ok(m) }
}

/// The conversation's messages in their new order, in the places that conversation had.
fn arrange(l: &mut [QueuedMessage], conversation: &str, next: Vec<QueuedMessage>) {
    for (slot, m) in l.iter_mut().filter(|m| m.conversation_id == conversation).zip(next) {
        *slot = m;
    }
}

/// Applies one change; on an error nothing has changed. Returns the conversation it was about.
pub fn apply(l: &mut Vec<QueuedMessage>, op: Op) -> Result<String, String> {
    match op {
        Op::Push { item } => {
            if item.text.trim().is_empty() && item.attachments.is_empty() {
                return Err(EMPTY.into());
            }
            let c = item.conversation_id.clone();
            l.push(item);
            Ok(c)
        }
        Op::Edit { id, text } => {
            let m = waiting(l, &id)?;
            let text = text.trim();
            if text.is_empty() && m.attachments.is_empty() {
                return Err(EMPTY.into());
            }
            m.text = text.into();
            again(m);
            Ok(m.conversation_id.clone())
        }
        Op::Remove { id } => {
            let c = waiting(l, &id)?.conversation_id.clone();
            l.retain(|m| m.id != id);
            Ok(c)
        }
        Op::Promote { id } => {
            let m = waiting(l, &id)?;
            again(m);
            let first = m.clone();
            let c = first.conversation_id.clone();
            let rest = of(l, &c).into_iter().filter(|m| m.id != id);
            let next = std::iter::once(first).chain(rest).collect();
            arrange(l, &c, next);
            Ok(c)
        }
        Op::Reorder { conversation_id: c, ids } => {
            let mut rest = of(l, &c);
            let mut next = vec![];
            for id in &ids {
                if let Some(i) = rest.iter().position(|m| m.id == *id) {
                    next.push(rest.remove(i));
                }
            }
            next.append(&mut rest);
            arrange(l, &c, next);
            Ok(c)
        }
        Op::Status { id, status, error } => {
            let m = find(l, &id)?;
            m.status = status;
            m.error = error.filter(|e| !e.is_empty());
            Ok(m.conversation_id.clone())
        }
        Op::Flush { conversation_id: c } => {
            l.iter_mut().filter(|m| m.conversation_id == c && m.status == QueueStatus::Failed).for_each(again);
            Ok(c)
        }
        Op::Settle { conversation_id: c } => {
            l.retain(|m| m.conversation_id != c || m.status != QueueStatus::Sent);
            Ok(c)
        }
        Op::Clear { conversation_id: c } => {
            l.retain(|m| m.conversation_id != c || matches!(m.status, QueueStatus::Sending | QueueStatus::Sent));
            Ok(c)
        }
    }
}

pub fn format(items: &[QueuedMessage]) -> Result<String, String> {
    serde_json::to_string_pretty(&File { schema_version: VERSION, items: items.to_vec() }).map_err(|e| e.to_string())
}

/// After a restart everything that was not sent waits again.
pub fn parse(text: &str) -> Result<Vec<QueuedMessage>, String> {
    let mut l = serde_json::from_str::<File>(text).map_err(|e| format!("The queue file is damaged: {e}"))?.items;
    l.retain(|m| m.status != QueueStatus::Sent);
    l.iter_mut().for_each(again);
    Ok(l)
}

pub struct QueueStore {
    file: PathBuf,
    items: Mutex<Option<Vec<QueuedMessage>>>,
}

impl QueueStore {
    pub fn new(file: PathBuf) -> Self {
        QueueStore { file, items: Mutex::new(None) }
    }

    fn load(&self) -> Result<Vec<QueuedMessage>, String> {
        let Some(text) = read_optional(&self.file)? else { return Ok(vec![]) };
        parse(&text).or_else(|_| {
            // Replaced at once, or every start would keep another copy.
            keep_damaged(&self.file)?;
            write_atomic(&self.file, format(&[])?.as_bytes())?;
            Ok(vec![])
        })
    }

    pub fn list(&self, conversation: &str) -> Result<Vec<QueuedMessage>, String> {
        let mut slot = lock(&self.items);
        if slot.is_none() {
            *slot = Some(self.load()?);
        }
        Ok(of(slot.as_deref().unwrap_or_default(), conversation))
    }

    /// Changes the queue and has it on disk before anyone hears about it.
    pub fn change(&self, op: Op) -> Result<QueueUpdate, String> {
        let mut slot = lock(&self.items);
        let mut next = match slot.as_ref() {
            Some(l) => l.clone(),
            None => self.load()?,
        };
        let conversation_id = apply(&mut next, op)?;
        write_atomic(&self.file, format(&next)?.as_bytes())?;
        let items = of(&next, &conversation_id);
        *slot = Some(next);
        Ok(QueueUpdate { conversation_id, items })
    }

    pub fn push(&self, conversation_id: String, text: String, attachments: Vec<Attachment>) -> Result<QueueUpdate, String> {
        self.change(Op::Push { item: QueuedMessage { id: new_id(), conversation_id, text, attachments, created_at: now_iso(), status: QueueStatus::Queued, error: None } })
    }

    /// Forgets the copy in memory, so the next call reads the file again.
    pub fn reload(&self) {
        *lock(&self.items) = None;
    }
}
