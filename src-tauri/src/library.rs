//! Commands around the shared core: queued messages, presets and the diff. Thin on purpose; the rules live in core/.
use crate::paths;
use crate::store::Attachment;
use crate::workspace::{blocking, io_reason, write_atomic};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Runtime};
use vision_core::ipc::{DiffResult, DiffSide, Hunk, Preset, PresetDraft, PresetImport, QueueStatus, QueueUpdate, QueuedMessage};
use vision_core::presets::{self, PresetStore};
use vision_core::queue::{self, QueueStore};
use vision_core::{diff, files};

fn queue_file() -> PathBuf {
    paths::data_dir().join("queues.json")
}

fn preset_file() -> PathBuf {
    paths::data_dir().join("presets.json")
}

fn queues() -> &'static QueueStore {
    static STORE: OnceLock<QueueStore> = OnceLock::new();
    STORE.get_or_init(|| QueueStore::new(queue_file()))
}

fn library() -> &'static PresetStore {
    static STORE: OnceLock<PresetStore> = OnceLock::new();
    STORE.get_or_init(|| PresetStore::new(preset_file()))
}

/// The words of a chat's preset; nothing when it is gone.
pub fn preset_words(id: Option<&str>) -> String {
    id.and_then(|id| library().find(id)).map(|p| p.body).unwrap_or_default()
}

fn tell<R: Runtime, T: Serialize + Clone>(app: &AppHandle<R>, event: &str, payload: T) {
    if let Err(e) = app.emit(event, payload) {
        eprintln!("library: {event}: {e}");
    }
}

async fn queue_change<R: Runtime>(app: AppHandle<R>, f: impl FnOnce() -> Result<QueueUpdate, String> + Send + 'static) -> Result<Vec<QueuedMessage>, String> {
    let u = blocking(f).await?;
    tell(&app, "vc:queue", u.clone());
    Ok(u.items)
}

async fn preset_change<R: Runtime>(app: AppHandle<R>, op: presets::Op) -> Result<Vec<Preset>, String> {
    let l = blocking(move || library().change(op)).await?;
    tell(&app, "vc:presets", l.clone());
    Ok(l)
}

#[tauri::command]
pub async fn queue_list(conversation_id: String) -> Result<Vec<QueuedMessage>, String> {
    blocking(move || queues().list(&conversation_id)).await
}

#[tauri::command]
pub async fn queue_push<R: Runtime>(app: AppHandle<R>, conversation_id: String, text: String, attachments: Vec<Attachment>) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().push(conversation_id, text, attachments)).await
}

#[tauri::command]
pub async fn queue_edit<R: Runtime>(app: AppHandle<R>, id: String, text: String) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Edit { id, text })).await
}

#[tauri::command]
pub async fn queue_remove<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Remove { id })).await
}

#[tauri::command]
pub async fn queue_reorder<R: Runtime>(app: AppHandle<R>, conversation_id: String, ids: Vec<String>) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Reorder { conversation_id, ids })).await
}

#[tauri::command]
pub async fn queue_promote<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Promote { id })).await
}

#[tauri::command]
pub async fn queue_status<R: Runtime>(app: AppHandle<R>, id: String, status: QueueStatus, error: Option<String>) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Status { id, status, error })).await
}

#[tauri::command]
pub async fn queue_flush<R: Runtime>(app: AppHandle<R>, conversation_id: String) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Flush { conversation_id })).await
}

#[tauri::command]
pub async fn queue_settle<R: Runtime>(app: AppHandle<R>, conversation_id: String) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Settle { conversation_id })).await
}

#[tauri::command]
pub async fn queue_clear<R: Runtime>(app: AppHandle<R>, conversation_id: String) -> Result<Vec<QueuedMessage>, String> {
    queue_change(app, move || queues().change(queue::Op::Clear { conversation_id })).await
}

#[tauri::command]
pub async fn preset_list() -> Result<Vec<Preset>, String> {
    blocking(|| library().list()).await
}

#[tauri::command]
pub async fn preset_save<R: Runtime>(app: AppHandle<R>, draft: PresetDraft) -> Result<Vec<Preset>, String> {
    preset_change(app, presets::Op::Save { draft }).await
}

#[tauri::command]
pub async fn preset_duplicate<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Vec<Preset>, String> {
    preset_change(app, presets::Op::Duplicate { id }).await
}

#[tauri::command]
pub async fn preset_delete<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Vec<Preset>, String> {
    preset_change(app, presets::Op::Delete { id }).await
}

#[tauri::command]
pub async fn preset_import<R: Runtime>(app: AppHandle<R>, path: String) -> Result<PresetImport, String> {
    let r = blocking(move || library().import(&json_path(&path)?)).await?;
    tell(&app, "vc:presets", r.presets.clone());
    Ok(r)
}

#[tauri::command]
pub async fn preset_export(path: String) -> Result<(), String> {
    blocking(move || library().export(&json_path(&path)?)).await
}

#[tauri::command]
pub async fn diff_compute(old_text: String, new_text: String) -> Result<DiffResult, String> {
    blocking(move || Ok(diff::compute(&old_text, &new_text))).await
}

#[tauri::command]
pub async fn diff_apply(text: String, hunk: Hunk, side: DiffSide) -> Result<String, String> {
    blocking(move || diff::apply(&text, &hunk, side)).await
}

// ---------- files for the TypeScript core, used while `useRustCore` is off ----------

/// The TypeScript core may touch these two files of ours and nothing else.
fn own_file(name: &str) -> Result<PathBuf, String> {
    match name {
        "queues" => Ok(queue_file()),
        "presets" => Ok(preset_file()),
        _ => Err("Conjunct has no such file.".into()),
    }
}

/// A library the user picked in a file dialog.
fn json_path(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("json")) {
        return Err("Choose a .json file.".into());
    }
    Ok(p.to_path_buf())
}

#[tauri::command]
pub async fn core_read(name: String) -> Result<Option<String>, String> {
    blocking(move || files::read_optional(&own_file(&name)?)).await
}

#[tauri::command]
pub async fn core_write(name: String, text: String) -> Result<(), String> {
    blocking(move || {
        write_atomic(&own_file(&name)?, text.as_bytes())?;
        queues().reload();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn core_backup(name: String) -> Result<(), String> {
    blocking(move || files::keep_damaged(&own_file(&name)?).map(|_| ())).await
}

#[tauri::command]
pub async fn json_read(path: String) -> Result<String, String> {
    blocking(move || {
        let p = json_path(&path)?;
        let fail = |e: std::io::Error| format!("Couldn't read {}: {}", p.display(), io_reason(&e));
        if std::fs::metadata(&p).map_err(fail)?.len() > presets::FILE_MAX {
            return Err("That file is too large for a preset library.".into());
        }
        String::from_utf8(std::fs::read(&p).map_err(fail)?).map_err(|_| "That file is not a preset library.".into())
    })
    .await
}

#[tauri::command]
pub async fn json_write(path: String, text: String) -> Result<(), String> {
    blocking(move || write_atomic(&json_path(&path)?, text.as_bytes())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    fn texts(l: &[QueuedMessage]) -> Vec<String> {
        l.iter().map(|m| format!("{}:{}", m.text, json!(m.status).as_str().unwrap_or_default())).collect()
    }

    /// Every command of the schema, called like the window calls it, and every event it hears back.
    #[test]
    fn every_command_answers_and_every_change_is_told() {
        let t = crate::workspace::testing::Temp::new();
        let app = tauri::test::mock_app();
        let a = app.handle().clone();
        let heard: Arc<Mutex<Vec<(String, Value)>>> = Default::default();
        for e in vision_core::ipc::EVENTS {
            let (h, e) = (heard.clone(), e.to_string());
            a.listen(e.clone(), move |x| h.lock().unwrap().push((e.clone(), serde_json::from_str(x.payload()).unwrap())));
        }
        let last = || heard.lock().unwrap().pop().unwrap();
        tauri::async_runtime::block_on(async {
            let c = format!("c-{}", crate::store::new_id());
            let push = |text: &str| queue_push(a.clone(), c.clone(), text.into(), vec![]);
            push("one").await.unwrap();
            let l = push("two").await.unwrap();
            let (one, two) = (l[0].id.clone(), l[1].id.clone());
            let (event, told) = last();
            assert_eq!((event.as_str(), &told["conversation_id"], told["items"].as_array().unwrap().len()), ("vc:queue", &json!(c), 2));
            assert!(push("  ").await.is_err(), "nothing to send");
            assert_eq!(texts(&queue_edit(a.clone(), two.clone(), "2".into()).await.unwrap()), ["one:queued", "2:queued"]);
            assert_eq!(texts(&queue_reorder(a.clone(), c.clone(), vec![two.clone(), one.clone()]).await.unwrap()), ["2:queued", "one:queued"]);
            assert_eq!(texts(&queue_promote(a.clone(), one.clone()).await.unwrap()), ["one:queued", "2:queued"]);
            let l = queue_status(a.clone(), one.clone(), QueueStatus::Failed, Some("No connection.".into())).await.unwrap();
            assert_eq!((l[0].status, l[0].error.as_deref()), (QueueStatus::Failed, Some("No connection.")));
            assert_eq!(texts(&queue_flush(a.clone(), c.clone()).await.unwrap()), ["one:queued", "2:queued"]);
            queue_status(a.clone(), one, QueueStatus::Sent, None).await.unwrap();
            assert_eq!(texts(&queue_settle(a.clone(), c.clone()).await.unwrap()), ["2:queued"]);
            assert_eq!(texts(&queue_list(c.clone()).await.unwrap()), ["2:queued"]);
            assert!(queue_remove(a.clone(), two).await.unwrap().is_empty());
            push("three").await.unwrap();
            assert!(queue_clear(a.clone(), c.clone()).await.unwrap().is_empty());
            assert_eq!(last().1["items"], json!([]));

            let built_in = preset_list().await.unwrap();
            assert!(!built_in.is_empty() && built_in.iter().all(|p| p.builtin));
            let mine = preset_duplicate(a.clone(), built_in[0].id.clone()).await.unwrap().into_iter().find(|p| !p.builtin).unwrap();
            let (event, told) = last();
            assert_eq!((event.as_str(), told.as_array().unwrap().len()), ("vc:presets", built_in.len() + 1));
            let draft: PresetDraft = serde_json::from_value(json!({"id": mine.id, "title": "Mine", "body": "Be brief.", "tags": ["a"]})).unwrap();
            assert!(preset_save(a.clone(), draft).await.unwrap().iter().any(|p| p.id == mine.id && p.title == "Mine"));
            assert_eq!(preset_words(Some(&mine.id)), "Be brief.");
            let file = crate::workspace::show(&t.0.join("presets.json"));
            preset_export(file.clone()).await.unwrap();
            assert!(!preset_delete(a.clone(), mine.id.clone()).await.unwrap().iter().any(|p| p.id == mine.id));
            assert!(preset_delete(a.clone(), built_in[0].id.clone()).await.is_err(), "built-in presets stay");
            let r = preset_import(a.clone(), file).await.unwrap();
            assert_eq!((r.added, r.errors.len()), (1, 0));
            assert_eq!(last().0, "vc:presets");

            let d = diff_compute("a\r\nb\n".into(), "a\nb\n".into()).await.unwrap();
            let h = d.hunks[0].clone();
            assert_eq!(diff_apply("a\r\nb\n".into(), h, DiffSide::Accept).await.unwrap(), "a\nb\n");
        });
    }

    /// What the TypeScript core stands on while the Rust core is switched off.
    #[test]
    fn the_file_commands_of_the_other_core() {
        let t = crate::workspace::testing::Temp::new();
        let file = crate::workspace::show(&t.0.join("p.json"));
        tauri::async_runtime::block_on(async {
            json_write(file.clone(), "{}".into()).await.unwrap();
            assert_eq!(json_read(file).await.unwrap(), "{}");
            assert!(json_read(crate::workspace::show(&t.0.join("none.json"))).await.unwrap_err().contains("none.json"));
            assert!(core_read("settings".into()).await.is_err() && core_write("settings".into(), "x".into()).await.is_err() && core_backup("settings".into()).await.is_err());
        });
    }

    #[test]
    fn every_command_of_the_schema_is_registered() {
        let lib = include_str!("lib.rs");
        for c in vision_core::ipc::COMMANDS {
            assert!(lib.contains(&format!("library::{c},")), "{c} is missing in lib.rs");
        }
        let here = include_str!("library.rs");
        for e in vision_core::ipc::EVENTS {
            assert!(here.contains(&format!("\"{e}\"")), "{e} is never sent");
        }
    }

    #[test]
    fn only_our_own_files_and_json_can_be_reached() {
        assert!(super::own_file("../settings").is_err() && super::own_file("queues").is_ok());
        assert!(super::json_path(r"C:\x\a.exe").is_err() && super::json_path("a.json").is_err() && super::json_path(r"C:\x\A.JSON").is_ok());
    }
}
