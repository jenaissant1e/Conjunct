//! The same cases run against the TypeScript core in src/core/parity.test.ts. Both must give exactly these results.
use serde_json::{json, Value};
use vision_core::ipc::{DiffSide, Hunk, QueueStatus, QueuedMessage};
use vision_core::{diff, presets, queue};

#[test]
fn diffs() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/diff.json")).unwrap();
    for c in cases {
        let (name, old, new) = (c["name"].as_str().unwrap(), c["old"].as_str().unwrap(), c["new"].as_str().unwrap());
        let want: Vec<Hunk> = serde_json::from_value(c["hunks"].clone()).unwrap();
        let d = diff::compute(old, new);
        assert_eq!((d.clean, &d.hunks), (want.is_empty(), &want), "{name}");
        for h in &d.hunks {
            let (a, b) = (diff::apply(old, h, DiffSide::Accept).unwrap(), diff::apply(new, h, DiffSide::Revert).unwrap());
            assert_eq!(diff::compute(&a, new).hunks.len(), want.len() - 1, "{name}");
            assert_eq!(diff::compute(old, &b).hunks.len(), want.len() - 1, "{name}");
        }
    }
}

#[test]
fn accepting_or_reverting_everything_in_any_order_is_exact() {
    let mut seed = 11u64;
    let mut rnd = move |n: usize| {
        seed = seed * 16807 % 2147483647;
        seed as usize % n
    };
    for _ in 0..400 {
        let mut make = || {
            let mut t: String = (0..rnd(14)).map(|_| format!("{}{}", ["a", "b", "c", "d"][rnd(4)], ["\n", "\r\n", "\r"][rnd(3)])).collect();
            if rnd(2) == 1 {
                t += "tail";
            }
            t
        };
        let (a, b) = (make(), make());
        for side in [DiffSide::Accept, DiffSide::Revert] {
            let (mut x, mut y, mut n) = (a.clone(), b.clone(), 0);
            loop {
                let d = diff::compute(&x, &y);
                if d.clean {
                    break;
                }
                let h = &d.hunks[rnd(d.hunks.len())];
                match side {
                    DiffSide::Accept => x = diff::apply(&x, h, side).unwrap(),
                    DiffSide::Revert => y = diff::apply(&y, h, side).unwrap(),
                }
                n += 1;
                assert!(n < 60);
            }
            assert_eq!((&x, &y), if side == DiffSide::Accept { (&b, &b) } else { (&a, &a) });
        }
    }
}

#[test]
fn texts_that_share_nothing_stay_exact() {
    let text = |c: &str| (0..9000).map(|i| format!("{c}{i}\n")).collect::<String>();
    let (a, b) = (text("a"), text("b"));
    let d = diff::compute(&a, &b);
    assert_eq!(d.hunks.len(), 1);
    assert_eq!(diff::apply(&a, &d.hunks[0], DiffSide::Accept).unwrap(), b);
}

#[test]
fn a_hunk_that_no_longer_fits_is_refused() {
    let h = Hunk { old_start: 0, old_lines: vec!["y\n".into()], new_start: 7, new_lines: vec![] };
    assert!(diff::apply("x\n", &h, DiffSide::Accept).unwrap_err().contains("changed in the meantime"));
    assert!(diff::apply("x\n", &h, DiffSide::Revert).is_err());
}

fn seeded(id: &str) -> QueuedMessage {
    QueuedMessage { id: id.into(), conversation_id: id[..1].into(), text: id.into(), attachments: vec![], created_at: "2026-01-01T00:00:00.000Z".into(), status: QueueStatus::Queued, error: None }
}

fn brief(m: &QueuedMessage) -> String {
    let status = serde_json::to_value(m.status).unwrap();
    let mut s = format!("{}:{}:{}", m.id, status.as_str().unwrap(), m.text);
    if let Some(e) = &m.error {
        s += &format!(":{e}");
    }
    s
}

#[test]
fn queues() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/queue.json")).unwrap();
    for c in cases {
        let name = c["name"].as_str().unwrap();
        let mut l: Vec<QueuedMessage> = c["seed"].as_array().into_iter().flatten().map(|i| seeded(i.as_str().unwrap())).collect();
        let mut error = None;
        for op in c["ops"].as_array().unwrap() {
            let before = l.clone();
            if let Err(e) = queue::apply(&mut l, serde_json::from_value(op.clone()).unwrap()) {
                assert_eq!(l, before, "{name}: changed in spite of the error");
                error = Some(e);
            }
        }
        assert_eq!(error.as_deref(), c["error"].as_str(), "{name}");
        if c["restart"] == true {
            l = queue::parse(&queue::format(&l).unwrap()).unwrap();
        }
        for (id, want) in c["expect"].as_object().into_iter().flatten() {
            assert_eq!(json!(queue::of(&l, id).iter().map(brief).collect::<Vec<_>>()), *want, "{name}");
        }
    }
}

struct Count(u32, u32);
impl presets::Make for Count {
    fn id(&mut self) -> String {
        self.0 += 1;
        format!("n{}", self.0)
    }
    fn now(&mut self) -> String {
        self.1 += 1;
        format!("t{}", self.1)
    }
}

#[test]
fn preset_library() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/presets.json")).unwrap();
    for c in cases {
        let (name, mut make, mut report) = (c["name"].as_str().unwrap(), Count(0, 0), Value::Null);
        let (mut own, damaged) = presets::parse(c["file"].as_str(), &mut make).unwrap();
        assert_eq!(damaged, c["damaged"] == true, "{name}");
        let mut error = None;
        for op in c["ops"].as_array().unwrap() {
            let done = if op["op"] == "import" {
                presets::import_text(&mut own, op["text"].as_str().unwrap(), &mut make).map(|r| report = json!({"added": r.added, "skipped": r.skipped, "errors": r.errors}))
            } else {
                presets::apply(&mut own, serde_json::from_value(op.clone()).unwrap(), &mut make)
            };
            error = done.err().or(error);
        }
        assert_eq!(error.as_deref(), c["error"].as_str(), "{name}");
        if error.is_none() {
            assert_eq!(json!(own), c["expect"], "{name}");
            assert_eq!(report, c["report"], "{name}");
        }
    }
}
