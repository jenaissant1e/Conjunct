//! Agents an AI started for itself. Antigravity keeps the members of a swarm and what each one does in files of its
//! own; they are only read here, and only for conversations that belong to one of our chats.
use crate::store::{self, Diff, Message, Part, ToolCall};
use crate::workspace::{blocking, now_ms};
use serde::Serialize;
use serde_json::Value;
use std::collections::VecDeque;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// The end of a transcript is enough: it is what the agent is doing now.
const TAIL: u64 = 3 * 1024 * 1024;
/// Quiet for this long: it waits for another agent, or is done.
const QUIET_MS: i64 = 90_000;
/// Nobody in the swarm did anything for this long: it is over, whatever the files say.
const OVER_MS: i64 = 15 * 60_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Helper {
    pub id: String,
    pub name: String,
    pub task: String,
    pub model: String,
    /// working | waiting | done | failed | stopped
    pub state: &'static str,
    /// What it does right now, in a few words.
    pub step: String,
    pub updated_at: i64,
}

fn brain() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("USERPROFILE")?).join(".gemini").join("antigravity-cli").join("brain"))
}

fn plain_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn json(p: &Path) -> Option<Value> {
    if std::fs::metadata(p).ok()?.len() > 4 * 1024 * 1024 { return None; }
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

fn transcript(brain: &Path, id: &str) -> PathBuf {
    brain.join(id).join(".system_generated").join("logs").join("transcript.jsonl")
}

fn changed(p: &Path) -> i64 {
    std::fs::metadata(p).map(|m| crate::workspace::mtime_ms(&m)).unwrap_or(0)
}

/// The last `max` bytes as whole lines.
fn steps(p: &Path, max: u64) -> Vec<Value> {
    let read = || -> std::io::Result<String> {
        let mut f = std::fs::File::open(p)?;
        let len = f.metadata()?.len();
        let from = len.saturating_sub(max);
        f.seek(SeekFrom::Start(from))?;
        let mut b = vec![];
        f.take(max).read_to_end(&mut b)?;
        let s = String::from_utf8_lossy(&b).into_owned();
        Ok(if from > 0 { s.split_once('\n').map(|x| x.1.to_owned()).unwrap_or_default() } else { s })
    };
    read().unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

/// Arguments arrive as JSON inside a string: "\"npm test\"".
fn arg(v: &Value) -> String {
    match v {
        Value::String(s) => match serde_json::from_str::<Value>(s) { Ok(Value::String(x)) => x, _ => s.clone() },
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn tool(id: String, call: &Value) -> ToolCall {
    let name = call["name"].as_str().unwrap_or("tool");
    let a = |keys: &[&str]| keys.iter().map(|k| arg(&call["args"][*k])).find(|s| !s.is_empty()).unwrap_or_default();
    let (path, command) = (a(&["Path", "AbsolutePath", "TargetFile", "path", "file_path"]), a(&["CommandLine", "command"]));
    let file = path.rsplit(['\\', '/']).next().unwrap_or_default().to_owned();
    let words = name.replace('_', " ");
    let mut t = ToolCall { id, title: words.clone(), kind: "other".into(), status: "running".into(), ..Default::default() };
    if !command.is_empty() {
        (t.kind, t.title, t.input) = ("execute".into(), command.lines().next().unwrap_or_default().chars().take(200).collect(), Some(command));
    } else if name.contains("write") || name.contains("edit") || name.contains("replace") {
        (t.kind, t.title) = ("edit".into(), file);
        let (old, new) = (a(&["OldString", "TargetContent", "old_string"]), a(&["Content", "NewString", "ReplacementContent", "CodeContent", "new_string"]));
        if !path.is_empty() && !new.is_empty() && old.len() + new.len() < 200_000 { t.diff = Some(Diff { path: path.clone(), old_text: Some(old).filter(|o| !o.is_empty()), new_text: new }); }
    } else if !path.is_empty() {
        (t.kind, t.title) = ("read".into(), file);
    } else if name.contains("search") || name.contains("grep") || name.contains("find") {
        (t.kind, t.title) = ("search".into(), Some(a(&["Query", "Pattern", "query", "pattern"])).filter(|q| !q.is_empty()).unwrap_or(words));
    } else if name.contains("url") || name.contains("browser") {
        (t.kind, t.title) = ("fetch".into(), Some(a(&["Url", "url"])).filter(|q| !q.is_empty()).unwrap_or(words));
    } else {
        t.input = call["args"].as_object().filter(|o| !o.is_empty()).map(|o| o.iter().map(|(k, v)| format!("{k}: {}", arg(v))).collect::<Vec<_>>().join("\n").chars().take(4_000).collect());
    }
    if !path.is_empty() { t.paths = vec![path]; }
    t
}

/// Results start with two lines about the time.
fn result(v: &Value) -> String {
    let s = v["content"].as_str().unwrap_or_default();
    let body = s.lines().skip_while(|l| l.starts_with("Created At:") || l.starts_with("Completed At:")).collect::<Vec<_>>().join("\n");
    body.trim().chars().take(20_000).collect()
}

fn parts(list: &[Value]) -> Vec<Part> {
    let mut out: Vec<Part> = vec![];
    let mut open: VecDeque<usize> = VecDeque::new();
    for v in list {
        if v["type"] == "PLANNER_RESPONSE" {
            if let Some(t) = v["thinking"].as_str().filter(|t| !t.trim().is_empty()) { out.push(Part::Thinking { text: t.into() }); }
            if let Some(t) = v["content"].as_str().filter(|t| !t.trim().is_empty()) { out.push(Part::Text { text: t.into() }); }
            for (i, c) in v["tool_calls"].as_array().into_iter().flatten().enumerate() {
                open.push_back(out.len());
                out.push(Part::Tool { tool: tool(format!("{}:{i}", v["step_index"]), c) });
            }
        } else if v["source"] == "MODEL" {
            // Results come back in the order of the calls.
            if let Some(Part::Tool { tool }) = open.pop_front().and_then(|i| out.get_mut(i)) {
                let bad = v["exit_code"].as_i64().is_some_and(|c| c != 0) || matches!(v["status"].as_str(), Some("ERROR" | "FAILED"));
                tool.status = if bad { "failed" } else { "done" }.into();
                // What was read or written is already named; a command's answer is what matters.
                if tool.diff.is_none() { tool.output = Some(result(v)).filter(|r| !r.is_empty()); }
            }
        }
    }
    out
}

fn doing(list: &[Value]) -> String {
    match parts(list).last() {
        Some(Part::Tool { tool }) => match tool.kind.as_str() { "execute" => format!("Runs {}", tool.title), "edit" => format!("Writes {}", tool.title), "read" => format!("Reads {}", tool.title), "search" => format!("Searches {}", tool.title), _ => { let mut c = tool.title.chars(); c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default() } },
        Some(Part::Thinking { .. }) => "Thinking".into(),
        Some(Part::Text { .. }) => "Writing".into(),
        _ => "Starting".into(),
    }
}

fn members(brain: &Path, swarm: &str, now: i64) -> Vec<Helper> {
    if !plain_id(swarm) { return vec![]; }
    let dir = brain.join(swarm).join(".system_generated").join("swarm");
    let Some(all) = json(&dir.join("members.json")) else { return vec![] };
    let plan = json(&dir.join("plan.json")).unwrap_or_default();
    let mut out: Vec<Helper> = all["members"].as_object().into_iter().flatten().filter(|(_, m)| m["role"] != "coordinator").filter_map(|(name, m)| {
        let id = m["conversation_id"].as_str().filter(|i| plain_id(i))?;
        let file = transcript(brain, id);
        let at = changed(&file);
        let phase = m["phase"].as_str().unwrap_or_default().to_ascii_uppercase();
        let has = |l: &[&str]| l.iter().any(|w| phase.contains(w));
        let state = if m["killed"] == true || has(&["KILL", "CANCEL"]) { "stopped" } else if has(&["FAIL", "ERROR", "CRASH"]) { "failed" } else if has(&["DONE", "COMPLETE", "FINISH", "EXIT", "STOPPED"]) { "done" } else if has(&["RUN"]) && now - at < QUIET_MS { "working" } else { "waiting" };
        let step = if state == "working" { doing(&steps(&file, 96 * 1024)) } else { String::new() };
        Some(Helper { id: id.into(), name: name.clone(), task: plan["tasks"][name].as_str().unwrap_or_default().into(), model: m["model"].as_str().unwrap_or_default().into(), state, step, updated_at: at })
    }).collect();
    // The coordinator is the chat itself; while it works, nobody is finished yet.
    let latest = out.iter().map(|h| h.updated_at).chain([changed(&transcript(brain, swarm))]).max().unwrap_or(0);
    if now - latest > OVER_MS { for h in out.iter_mut().filter(|h| h.state == "waiting") { h.state = "done"; } }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn swarm_of(session: &str) -> Option<String> {
    store::load_session(session).ok()?.native.get("antigravity").map(|n| n.id.clone()).filter(|i| plain_id(i))
}

#[tauri::command]
pub async fn helpers_list(session_id: String) -> Result<Vec<Helper>, String> {
    blocking(move || Ok(brain().zip(swarm_of(&session_id)).map(|(b, s)| members(&b, &s, now_ms())).unwrap_or_default())).await
}

/// Everything one agent thought, said and did, as a reply like any other.
#[tauri::command]
pub async fn helper_log(session_id: String, helper_id: String) -> Result<Message, String> {
    blocking(move || {
        let (b, s) = brain().zip(swarm_of(&session_id)).ok_or("That agent is gone.")?;
        // Only agents of this chat's own swarm.
        let h = members(&b, &s, now_ms()).into_iter().find(|h| h.id == helper_id).ok_or("That agent is gone.")?;
        let list = steps(&transcript(&b, &h.id), TAIL);
        let created_at = list.iter().find_map(|v| chrono::DateTime::parse_from_rfc3339(v["created_at"].as_str()?).ok()).map_or(h.updated_at, |t| t.timestamp_millis());
        Ok(Message { id: h.id.clone(), role: "assistant".into(), created_at, parts: parts(&list), status: Some(if h.state == "working" { "streaming" } else { "done" }.into()), ..Default::default() })
    })
    .await
}

/// Is a swarm still at work? Its agents live inside Antigravity's program, which must not be stopped then.
pub fn swarm_active() -> bool {
    let Some(b) = brain() else { return false };
    let now = now_ms();
    store::list_sessions().into_iter().filter(|s| now - s.updated_at < 6 * 3_600_000 && s.model_key.as_deref().is_some_and(|k| k.starts_with("antigravity:"))).take(20)
        .filter_map(|s| swarm_of(&s.id)).any(|s| members(&b, &s, now).iter().any(|h| h.state == "working" || h.state == "waiting"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    const LOG: &str = r#"{"step_index":0,"source":"SYSTEM","type":"SYSTEM_MESSAGE","content":"secret instructions"}
{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-25T10:59:24Z","thinking":"Plan it","tool_calls":[{"name":"write_file","args":{"Path":"\"C:\\\\p\\\\a.css\"","Content":"\"h1{}\""}},{"name":"run_command","args":{"CommandLine":"\"npm test\""}}]}
{"step_index":2,"source":"MODEL","type":"GENERIC","content":"Created At: x\nCompleted At: y\nCreated file."}
{"step_index":3,"source":"MODEL","type":"GENERIC","exit_code":1,"content":"Created At: x\nCompleted At: y\n1 failed"}
not json
{"step_index":4,"source":"MODEL","type":"PLANNER_RESPONSE","content":"All set.","tool_calls":[{"name":"read_board","args":{"limit":"20"}}]}"#;

    #[test]
    fn a_transcript_becomes_a_reply() {
        let l: Vec<Value> = LOG.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        let p = parts(&l);
        assert_eq!(p[0], Part::Thinking { text: "Plan it".into() });
        let t = |i: usize| match &p[i] { Part::Tool { tool } => tool.clone(), x => panic!("{x:?}") };
        assert_eq!((t(1).kind.as_str(), t(1).title.as_str(), t(1).status.as_str(), t(1).diff.unwrap().new_text.as_str()), ("edit", "a.css", "done", "h1{}"));
        assert_eq!((t(2).kind.as_str(), t(2).input.as_deref(), t(2).status.as_str(), t(2).output.as_deref()), ("execute", Some("npm test"), "failed", Some("1 failed")));
        assert_eq!((p[3].clone(), t(4).status.as_str()), (Part::Text { text: "All set.".into() }, "running"));
        assert!(!format!("{p:?}").contains("secret"));
        assert_eq!(doing(&l), "Read board");
    }

    #[test]
    fn members_and_their_state() {
        let t = Temp::new();
        let m = |id: &str, role: &str, phase: &str, killed: bool| serde_json::json!({"conversation_id":id,"role":role,"phase":phase,"killed":killed,"model":"g"});
        t.put("swarm-0001/.system_generated/swarm/members.json", &serde_json::json!({"members":{"boss":m("swarm-0001","coordinator","RUNNING",false),"b":m("agent-0001","worker","RUNNING",false),"a":m("agent-0002","worker","DONE",false),"c":m("agent-0003","worker","RUNNING",true),"evil":m("../../x-long","worker","RUNNING",false)}}).to_string());
        t.put("swarm-0001/.system_generated/swarm/plan.json", r#"{"tasks":{"b":"Styles"}}"#);
        t.put("agent-0001/.system_generated/logs/transcript.jsonl", LOG);
        let at = |now| members(&t.0, "swarm-0001", now).into_iter().map(|h| (h.name, h.state, h.task)).collect::<Vec<_>>();
        let now = now_ms();
        assert_eq!(at(now), [("a".into(), "done", String::new()), ("b".into(), "working", "Styles".into()), ("c".into(), "stopped", String::new())]);
        assert_eq!(at(now + QUIET_MS + 5_000)[1].1, "waiting");
        assert_eq!(at(now + OVER_MS + 5_000)[1].1, "done");
        assert!(members(&t.0, "../swarm-0001", now).is_empty() && members(&t.0, "nothing-here", now).is_empty());
    }
}
