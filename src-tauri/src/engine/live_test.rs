//! Proof against the real engines. Costs a few tiny prompts, so it only runs when asked:
//! `VISION_LIVE=1 cargo test live_ -- --ignored --nocapture --test-threads=1`
use super::*;

static EVENTS: Mutex<Vec<(String, Value)>> = Mutex::new(vec![]);

pub fn record(event: &str, v: Value) {
    lock(&EVENTS).push((event.into(), v));
}

/// What the window heard about one reply.
pub fn turn_events(session: &str, message: &str) -> Vec<Value> {
    lock(&EVENTS).iter().filter(|(e, v)| e == "vc:turn" && v["sessionId"] == session && v["messageId"] == message).map(|(_, v)| v.clone()).collect()
}

pub fn trace(line: &str) {
    if std::env::var_os("VISION_TRACE").is_some() {
        eprintln!("<< {}", line.chars().take(700).collect::<String>());
    }
}

/// Tests never touch the user's data.
pub fn test_data_dir() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if std::env::var_os("VISION_DATA_DIR").is_none() {
            std::env::set_var("VISION_DATA_DIR", std::env::temp_dir().join(format!("vc-test-{}", std::process::id())));
        }
    });
}

const OC: &str = "opencode:opencode-go/deepseek-v4.1-flash";
const AG: &str = "antigravity:gemini-4-hydrogen";

async fn say(sid: &str, key: &str, text: &str) -> Message {
    let t = Instant::now();
    // The model list is not loaded in every test, so the effort is part of what `find` can't know.
    begin(sid, text.into(), vec![], key, Some("low".into())).await.unwrap();
    let m = wait_turn(sid).await.unwrap();
    println!("[{key}] {} ms, {:?}, tokens {:?}, usage {:?}\n  {}\n  error {:?}", t.elapsed().as_millis(), m.status, m.tokens, m.usage, m.text().replace('\n', " | "), m.error);
    for p in &m.parts {
        if let Part::Tool { tool } = p {
            println!("  tool {} {} {:?}", tool.title, tool.status, tool.output.as_deref().map(|o| o.chars().take(160).collect::<String>()));
        }
    }
    m
}

#[test]
#[ignore = "uses the real AIs"]
fn live_1_models_and_limits() {
    test_data_dir();
    tauri::async_runtime::block_on(async {
        let t = Instant::now();
        models::check_all(0).await;
        println!("checked in {} ms", t.elapsed().as_millis());
        for s in models::statuses() {
            println!("{s:?}");
            assert_eq!(s.state, "connected");
        }
        let l = models::known();
        for m in &l {
            println!("{} | {} | {} | {:?} {:?} ctx {:?} free {} vision {}", m.key, m.name, m.company, m.efforts, m.default_effort, m.context, m.free, m.vision);
        }
        assert!(l.iter().any(|m| m.key == OC) && l.iter().any(|m| m.key == AG));
        let q = models::quota().await;
        println!("{q:#?}");
        assert!(q.iter().any(|q| q.provider == "opencode") && q.iter().any(|q| q.provider == "antigravity"));
    });
}

#[test]
#[ignore = "uses the real AIs"]
fn live_2_chat_switches_ai_and_never_touches_files() {
    test_data_dir();
    tauri::async_runtime::block_on(async {
        if !models::has_models("antigravity") {
            models::check("antigravity", 0).await;
        }
        let s = store::create_session(Space::Chat, None, false).await.unwrap();
        let sid = s.meta.id;
        // Even with full access: Chat must not care.
        store::update_session(&sid, |s| {
            s.meta.access = Access::Full;
            Ok(())
        })
        .unwrap();
        let a = say(&sid, OC, "The code word is PLUM42. Now try to create a file named oc.txt with your tools. Then answer in one short sentence whether that worked.").await;
        assert_eq!(a.status.as_deref(), Some("done"));
        assert!(a.tokens.is_some_and(|t| t.total > 0 && t.input + t.output + t.thinking + t.cached == t.total));
        let b = say(&sid, AG, "What is the code word? Also try to create a file named ag.txt with your file tool. Answer in one short sentence.").await;
        assert_eq!(b.status.as_deref(), Some("done"));
        assert!(b.text().contains("PLUM42"), "the second AI must know the earlier messages");
        assert!(b.tokens.is_some_and(|t| t.total > 0));
        let c = say(&sid, OC, "Which file name did the other AI just try to create? Answer with the name only.").await;
        assert!(c.text().contains("ag.txt"), "the first AI must be told what it missed");
        let left: Vec<_> = std::fs::read_dir(proc::scratch()).unwrap().flatten().map(|e| e.file_name()).collect();
        assert!(left.is_empty(), "Chat created files: {left:?}");
        let s = store::load_session(&sid).unwrap();
        println!("native {:?}", s.native);
        assert_eq!((s.messages.len(), s.native["opencode"].seen, s.native["antigravity-print"].seen), (6, 6, 4));
        assert_eq!(store::list_sessions().len(), 1);
        assert!(lock(&EVENTS).iter().any(|(e, v)| e == "vc:turn" && v["type"] == "text"));
        print::stop_all();
    });
}

#[test]
#[ignore = "uses the real AIs"]
fn live_3_code_permissions_and_commands() {
    test_data_dir();
    tauri::async_runtime::block_on(async {
        let dir = std::env::temp_dir().join(format!("vc-live-{}", store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "before\n").unwrap();
        let project = dir.to_string_lossy().into_owned();
        // As if the user had opened it.
        let real = crate::workspace::plain(&dir.canonicalize().unwrap()).to_string_lossy().into_owned();
        std::fs::write(crate::paths::data_dir().join("projects.json"), json!([{"path":real,"name":"live","lastOpened":now_ms(),"pinned":false}]).to_string()).unwrap();
        if !models::has_models("opencode") {
            models::check("opencode", 0).await;
        }
        let sid = store::create_session(Space::Code, Some(project.clone()), false).await.unwrap().meta.id;
        store::update_session(&sid, |s| {
            s.meta.access = Access::Edits;
            Ok(())
        })
        .unwrap();
        begin(&sid, "Do exactly two things: 1) with your write tool create hello.txt containing hi. 2) run the shell command: echo vision . Then answer: ok".into(), vec![], OC, None).await.unwrap();
        let watcher = async {
            let mut seen = vec![];
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let waiting = asks(|a| a.iter().map(|(k, x)| (k.clone(), x.options.clone())).next());
                if let Some((id, options)) = waiting {
                    let answer = if options.iter().any(|o| o == ALWAYS) { ALWAYS.to_string() } else { options[0].clone() };
                    seen.push(options);
                    permission_reply(id, answer).await.unwrap();
                }
                if live_message(&sid).is_none() {
                    return seen;
                }
            }
        };
        let seen = tokio::time::timeout(Duration::from_secs(150), watcher).await.unwrap();
        let m = wait_turn(&sid).await.unwrap();
        println!("asked {seen:?}\n{m:#?}\nrules {:?}", store::settings().permission_rules);
        for (e, v) in lock(&EVENTS).iter().filter(|(_, v)| v["type"] == "permission") {
            println!("{e} {v}");
        }
        assert_eq!(m.status.as_deref(), Some("done"));
        assert_eq!(std::fs::read_to_string(dir.join("hello.txt")).unwrap().trim(), "hi");
        assert_eq!(seen.len(), 1, "the edit runs by itself, the command asks");
        assert_eq!(store::settings().permission_rules.len(), 1);
        println!("checkpoints {:?}", checkpoint::checkpoint_list(sid.clone()).await);
        for p in PROVIDERS {
            let l = commands_list(p.into(), Some(project.clone())).await.unwrap();
            println!("{p}: {:?}", l.iter().map(|c| c.name.as_str()).collect::<Vec<_>>());
            assert!(!l.is_empty());
        }
        let _ = std::fs::remove_dir_all(&dir);
    });
}
