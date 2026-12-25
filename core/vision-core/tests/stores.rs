//! The stores against real files: what survives a restart, and what happens to a damaged file.
use std::path::PathBuf;
use vision_core::ipc::{PresetDraft, QueueStatus};
use vision_core::model::{Message, Session, SessionMeta};
use vision_core::presets::{builtins, Op, PresetStore};
use vision_core::queue::{Op as Q, QueueStore};
use vision_core::sessions::SessionStore;

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(vision_core::files::new_id());
        std::fs::create_dir_all(&p).unwrap();
        Temp(p)
    }
    fn damaged(&self) -> Vec<String> {
        std::fs::read_dir(self.0.join("damaged")).into_iter().flatten().flatten().map(|e| std::fs::read_to_string(e.path()).unwrap()).collect()
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_queue_survives_a_restart_in_order() {
    let t = Temp::new();
    let file = t.0.join("queues.json");
    let s = QueueStore::new(file.clone());
    for x in ["one", "two", "three"] {
        s.push("a".into(), x.into(), vec![]).unwrap();
    }
    let ids: Vec<String> = s.push("b".into(), "other".into(), vec![]).and_then(|_| s.list("a")).unwrap().into_iter().map(|m| m.id).collect();
    s.change(Q::Reorder { conversation_id: "a".into(), ids: vec![ids[2].clone(), ids[0].clone()] }).unwrap();
    s.change(Q::Status { id: ids[2].clone(), status: QueueStatus::Sending, error: None }).unwrap();
    let again = QueueStore::new(file).list("a").unwrap();
    assert_eq!(again.iter().map(|m| (m.text.as_str(), m.status)).collect::<Vec<_>>(), [("three", QueueStatus::Queued), ("one", QueueStatus::Queued), ("two", QueueStatus::Queued)]);
}

#[test]
fn a_damaged_queue_starts_over_and_is_kept() {
    let t = Temp::new();
    let file = t.0.join("queues.json");
    std::fs::write(&file, "{oops").unwrap();
    assert!(QueueStore::new(file.clone()).list("a").unwrap().is_empty());
    let s = QueueStore::new(file);
    assert!(s.list("a").unwrap().is_empty());
    assert_eq!(t.damaged(), ["{oops"], "kept once, not at every start");
    assert_eq!(s.push("a".into(), "x".into(), vec![]).unwrap().items.len(), 1);
}

#[test]
fn a_failed_save_changes_nothing() {
    let t = Temp::new();
    let s = QueueStore::new(t.0.join("missing").join("queues.json"));
    assert!(s.push("a".into(), "x".into(), vec![]).is_err());
    assert!(s.list("a").unwrap().is_empty());
}

#[test]
fn presets_come_back_and_travel_as_a_file() {
    let t = Temp::new();
    let s = PresetStore::new(t.0.join("presets.json"));
    assert_eq!(s.list().unwrap(), builtins());
    assert!(!builtins().is_empty() && builtins().iter().all(|p| p.builtin));
    s.change(Op::Save { draft: PresetDraft { id: None, title: "Mine".into(), body: "b".into(), tags: vec!["x".into()] } }).unwrap();
    s.change(Op::Duplicate { id: builtins()[0].id.clone() }).unwrap();
    let out = t.0.join("library.json");
    s.export(&out).unwrap();
    let other = PresetStore::new(t.0.join("other.json"));
    let r = other.import(&out).unwrap();
    assert_eq!((r.added, r.skipped, r.errors.len()), (2, builtins().len() as u32, 0));
    assert_eq!(other.list().unwrap(), s.list().unwrap());
    assert!(other.import(&t.0.join("nope.json")).unwrap_err().contains("no longer exists"));
}

#[test]
fn a_damaged_library_falls_back_to_the_defaults_and_is_kept() {
    let t = Temp::new();
    let file = t.0.join("presets.json");
    std::fs::write(&file, "not json").unwrap();
    assert_eq!(PresetStore::new(file.clone()).list().unwrap(), builtins());
    assert_eq!(t.damaged(), ["not json"]);
    // A newer version's file is left alone.
    let newer = r#"{"schema_version":99,"presets":[]}"#;
    std::fs::write(&file, newer).unwrap();
    assert!(PresetStore::new(file.clone()).change(Op::Duplicate { id: builtins()[0].id.clone() }).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), newer);
}

#[test]
fn conversations_are_listed_changed_and_closed_after_a_crash() {
    let t = Temp::new();
    let s = SessionStore::new(t.0.clone());
    let m = |id: &str, status: &str| Message { id: id.into(), role: "assistant".into(), status: Some(status.into()), ..Default::default() };
    s.save(&Session { meta: SessionMeta { id: "a".into(), updated_at: 1, ..Default::default() }, messages: vec![m("1", "done"), m("2", "streaming")], ..Default::default() }).unwrap();
    s.save(&Session { meta: SessionMeta { id: "b".into(), updated_at: 2, ..Default::default() }, ..Default::default() }).unwrap();
    s.update("a", |x| {
        x.meta.title = "Hi".into();
        Ok(())
    })
    .unwrap();
    let s = SessionStore::new(t.0.clone());
    assert_eq!(s.list().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
    s.close_interrupted();
    let a = s.load("a").unwrap();
    assert_eq!((a.meta.title.as_str(), a.meta.message_count, a.messages[1].status.as_deref()), ("Hi", 2, Some("cancelled")));
    s.delete("a").unwrap();
    assert!(s.load("a").is_err() && s.meta("a").is_none());
    assert!(s.load("../b").is_err());
}
