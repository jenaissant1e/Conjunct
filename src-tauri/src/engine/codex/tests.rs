use super::*;
use crate::store::{Access, Capabilities, Space};
use crate::engine::rules::{self, Case, Verdict};

fn setup(level: Level, web: bool) -> Setup {
    Setup { model: "gpt-a".into(), cwd: "C:\\p".into(), level, web, keep: true }
}

#[test]
fn every_level_has_its_limits() {
    for web in [true, false] {
        for level in [Level::Chat, Level::Read, Level::Code] {
            let s = setup(level, web);
            let a = args(&s);
            let has = |x: &str| a.iter().any(|v| v == x);
            assert_eq!(a.last().unwrap(), "app-server");
            assert!(has("forced_login_method=\"chatgpt\"") && has("features.hooks=false") && has("features.plugins=false") && has("features.apps=false") && has("project_doc_max_bytes=0"));
            assert!(has("projects={'C:\\p'={trust_level=\"untrusted\"}}"));
            assert_eq!((has("web_search=\"live\""), has("web_search=\"disabled\"")), (web, !web));
            assert_eq!(has("features.shell_tool=false"), level == Level::Chat);
            for (known, method) in [(None, "thread/start"), (Some("t"), "thread/resume")] {
                let (m, p) = opening(&s, known);
                assert_eq!(m, method);
                let want = if level == Level::Code { ("untrusted", "workspace-write") } else { ("never", "read-only") };
                assert_eq!((p["approvalPolicy"].as_str().unwrap(), p["sandbox"].as_str().unwrap()), want);
                assert_eq!(p["approvalsReviewer"], "user");
            }
        }
    }
    assert_eq!(literal(Path::new("C:\\it's")), None);
}

#[test]
fn nothing_can_lead_it_to_a_key() {
    assert!(["OPENAI_API_KEY", "openai_base_url", "CODEX_HOME", "CODEX_API_KEY"].iter().all(|k| foreign(k)));
    assert!(!foreign("PATH") && !foreign("MY_OPENAI_API_KEY"));
    assert!(is(Path::new("C:/x/Codex.EXE")) && !is(Path::new("C:/x/claude.exe")));
}

#[test]
fn commands_are_shown_without_their_shell() {
    for (raw, want) in [
        ("powershell.exe -Command 'git status'", "git status"),
        ("\"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -Command \"npm test\"", "npm test"),
        ("pwsh -Command ls", "ls"),
        ("git status", "git status"),
        ("cmd /c dir", "cmd /c dir"),
        // Anything unclear stays as it is, so rules see all of it.
        ("powershell.exe -Command 'a' ; 'b'", "powershell.exe -Command 'a' ; 'b'"),
        ("evil.exe -Command 'git status'", "evil.exe -Command 'git status'"),
    ] {
        assert_eq!(command(raw), want);
    }
}

fn reader() -> Reader { Reader { thread: "t".into(), turn: "u".into(), ..Default::default() } }

#[test]
fn requests_reach_our_rules() {
    let mut r = reader();
    let dir = crate::workspace::testing::Temp::new();
    let root = dir.0.as_path();
    let (here, file) = (root.to_string_lossy().into_owned(), root.join("a.txt").to_string_lossy().into_owned());
    let ask = |r: &Reader, m: &str, p: Value| r.request(&format!("item/{m}/requestApproval"), &p, root);
    let verdict = |v: &Value, access| rules::verdict(&Case { space: Space::Code, access, caps: Capabilities::default(), rules: &[], project: Some(&here), root }, &rules::read(&v["toolCall"]));
    let c = ask(&r, "commandExecution", json!({"itemId":"c","kind":"command","command":"powershell.exe -Command 'git push'","cwd":here})).unwrap();
    assert_eq!((c["toolCall"]["title"].as_str(), verdict(&c, Access::Ask), verdict(&c, Access::Edits), verdict(&c, Access::Read)), (Some("git push"), Verdict::AskUser, Verdict::AskUser, Verdict::Reject));
    assert!(c["toolCall"]["rawInput"].get("cwd").is_none());
    assert_eq!(ask(&r, "commandExecution", json!({"itemId":"c","command":"x","cwd":"C:\\other"})).unwrap()["toolCall"]["rawInput"]["cwd"], "C:\\other");
    // A change nobody told us about, typing into a program, a site or a whole folder: never put to the user as something else.
    assert!(ask(&r, "fileChange", json!({"itemId":"f"})).is_none());
    assert!(ask(&r, "commandExecution", json!({"itemId":"c","kind":"writeStdin","command":"y"})).is_none());
    assert!(ask(&r, "commandExecution", json!({"itemId":"c","command":"x","networkApprovalContext":{"host":"a.b"}})).is_none());
    let change = |path: &str, to: Value| json!({"threadId":"t","item":{"type":"fileChange","id":"f","status":"inProgress","changes":[{"path":path,"kind":{"type":"update","move_path":to},"diff":"@@ -1 +1 @@\n-a\n+b\n"}]}});
    r.read("item/started", &change(&file, Value::Null));
    assert!(ask(&r, "fileChange", json!({"itemId":"f","grantRoot":"C:\\"})).is_none());
    let f = ask(&r, "fileChange", json!({"itemId":"f"})).unwrap();
    assert_eq!((verdict(&f, Access::Ask), verdict(&f, Access::Edits)), (Verdict::AskUser, Verdict::Allow));
    // Moving a file out of the project is not an ordinary edit.
    r.read("item/started", &change(&file, "C:\\Windows\\a.txt".into()));
    assert_eq!(verdict(&ask(&r, "fileChange", json!({"itemId":"f"})).unwrap(), Access::Edits), Verdict::AskUser);
    assert_eq!([Some("allow"), Some("reject"), None].map(decision), ["accept", "decline", "cancel"]);
}

#[test]
fn steps_and_words_are_read() {
    let mut r = reader();
    assert_eq!(r.read("item/agentMessage/delta", &json!({"threadId":"t","itemId":"m","delta":"Hi"})), [Ev::Text { seg: "m".into(), text: "Hi".into() }]);
    assert!(r.read("item/agentMessage/delta", &json!({"threadId":"x","itemId":"m","delta":"Hi"})).is_empty());
    assert_eq!(r.read("item/reasoning/summaryTextDelta", &json!({"threadId":"t","delta":"hm"})), [Ev::Think("hm".into())]);
    let l = r.read("item/completed", &json!({"threadId":"t","item":{"type":"fileChange","id":"f","status":"completed","changes":[{"path":"C:\\p\\a.txt","kind":{"type":"update","move_path":null},"diff":"@@ -1,2 +1,2 @@\n same\n-old\n+new\n"}]}}));
    let [Ev::Tool(t)] = l.as_slice() else { panic!("{l:?}") };
    let d = t.diff.clone().unwrap();
    assert_eq!((t.status.as_deref(), t.kind.as_deref(), d.old_text.as_deref(), d.new_text.as_str()), (Some("done"), Some("edit"), Some("same\nold\n"), "same\nnew\n"));
    let l = r.read("item/completed", &json!({"threadId":"t","item":{"type":"commandExecution","id":"c","command":"x","cwd":"C:\\p","status":"declined","aggregatedOutput":" no "}}));
    assert!(matches!(&l[..], [Ev::Tool(t)] if t.status.as_deref() == Some("failed") && t.output.as_deref() == Some("no")));
    // The replay of an earlier turn does not count.
    assert!(r.read("thread/tokenUsage/updated", &json!({"threadId":"t","turnId":"old","tokenUsage":{"total":{"inputTokens":5},"last":{"inputTokens":5}}})).is_empty());
    assert_eq!(r.tokens(), None);
}

#[test]
fn problems_in_plain_words() {
    let p = |code: &str, m: &str| match problem(&json!({"message":m,"codexErrorInfo":code})) { Problem::Other(e) => e, Problem::Model => "MODEL".into() };
    assert!(p("usageLimitExceeded", "x").contains("ChatGPT plan") && p("unauthorized", "x").contains("signed out"));
    assert_eq!(p("modelNotFound", "x"), "MODEL");
    assert_eq!(p("other", "Odd thing"), "Codex: Odd thing");
}

#[test]
fn account_models_and_limits() {
    assert_eq!(signed_in(&json!({"account":{"type":"chatgpt","planType":"plus"}})), Ok("ChatGPT Plus".into()));
    assert!(signed_in(&json!({"account":{"type":"apiKey"}})).unwrap_err().contains("paid API"));
    assert!(signed_in(&json!({"account":null})).unwrap_err().starts_with("Signed out"));
    let m = models(&[json!({"model":"gpt-a","displayName":"gpt-a","supportedReasoningEfforts":[{"reasoningEffort":"low"}],"defaultReasoningEffort":"low","inputModalities":["text"]}), json!({"model":"h","hidden":true})]);
    assert_eq!((m.len(), m[0].key.as_str(), m[0].name.as_str(), m[0].vision, m[0].default_effort.as_deref()), (1, "codex:gpt-a", "GPT-a", false, Some("low")));
    let q = quota(&json!({"rateLimits":{"limitId":"codex","primary":{"usedPercent":40,"windowDurationMins":300,"resetsAt":10},"secondary":{"usedPercent":130,"windowDurationMins":10080}}}));
    assert_eq!(q.iter().map(|q| (q.window.as_str(), q.used_percent, q.resets_at)).collect::<Vec<_>>(), [("5h", 40.0, Some(10_000)), ("week", 100.0, None)]);
}

fn fake(policy: &str) -> (Running, tokio::process::ChildStdin, tokio::process::ChildStdout) {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/engine/codex/fake.ps1");
    let shell = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    proc::start(&shell, &["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &script.to_string_lossy()], &std::env::temp_dir(), &[("FAKE_POLICY", policy)]).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_whole_conversation() {
    let mut p = Proc::on(fake(""), setup(Level::Code, true)).await.unwrap().enter(None).await.unwrap();
    assert_eq!(p.conversation.as_deref(), Some("t1"));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let user = tokio::spawn(async move {
        let (mut text, mut asked) = (String::new(), vec![]);
        while let Some(o) = rx.recv().await {
            match o {
                Out::Ev(Ev::Text { text: t, .. }) => text += &t,
                Out::Ask { params, tell } => { asked.push(params["toolCall"]["title"].as_str().unwrap().to_owned()); tell(Some("allow")); }
                _ => {}
            }
        }
        (text, asked)
    });
    let done = p.turn("Hi", &[], Some("high"), &tx).await.unwrap();
    drop(tx);
    let (text, asked) = user.await.unwrap();
    // Our yes arrived under the right number; the request for wider rights was given nothing.
    assert_eq!((text.as_str(), asked), ("900 accept turn 0", vec!["git status".to_owned()]));
    // Only this turn: 100 in (60 reused) and 50 out (10 thinking).
    assert_eq!(done.tokens, Some(Tokens { input: 40, output: 40, thinking: 10, cached: 60, total: 150 }));
    let Account::In { plan, models, quota } = look(Proc::on(fake(""), plain("")).await.unwrap()).await.unwrap() else { panic!() };
    assert_eq!((plan.as_str(), models.len(), quota.len()), ("ChatGPT Plus", 1, 1));
}

#[tokio::test(flavor = "multi_thread")]
async fn wrong_limits_stop_it_before_a_word_is_sent() {
    for level in [Level::Code, Level::Chat] {
        let r = Proc::on(fake("on-request"), setup(level, true)).await.unwrap().enter(Some("t1")).await;
        assert!(r.err().unwrap().contains("nothing was sent"));
    }
}
