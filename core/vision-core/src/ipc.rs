// Generated from schema/ipc.json by `cargo run --bin gen_ipc`. Do not edit.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffSide {
    Accept,
    Revert,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QueueStatus {
    Queued,
    Sending,
    Sent,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiffResult {
    pub clean: bool,
    pub hunks: Vec<Hunk>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hunk {
    pub new_lines: Vec<String>,
    pub new_start: u32,
    pub old_lines: Vec<String>,
    pub old_start: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Preset {
    pub body: String,
    pub builtin: bool,
    pub created_at: String,
    pub id: String,
    pub tags: Vec<String>,
    pub title: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetDraft {
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub tags: Vec<String>,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetError {
    pub index: u32,
    pub message: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetImport {
    pub added: u32,
    pub errors: Vec<PresetError>,
    pub presets: Vec<Preset>,
    pub skipped: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QueueUpdate {
    pub conversation_id: String,
    pub items: Vec<QueuedMessage>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QueuedMessage {
    pub attachments: Vec<crate::model::Attachment>,
    pub conversation_id: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub id: String,
    pub status: QueueStatus,
    pub text: String,
}

pub const COMMANDS: &[&str] = &[
    "diff_apply",
    "diff_compute",
    "preset_delete",
    "preset_duplicate",
    "preset_export",
    "preset_import",
    "preset_list",
    "preset_save",
    "queue_clear",
    "queue_edit",
    "queue_flush",
    "queue_list",
    "queue_promote",
    "queue_push",
    "queue_remove",
    "queue_reorder",
    "queue_settle",
    "queue_status",
];

pub const EVENTS: &[&str] = &[
    "vc:presets",
    "vc:queue",
];
