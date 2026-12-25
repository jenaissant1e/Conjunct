//! Turns what the engines send into one small set of events. Pure, so it is tested on captured traffic.
use crate::model::{Diff, Tokens, ToolCall};
use serde_json::Value;

const MAX_INPUT: usize = 4_000;
const MAX_OUTPUT: usize = 20_000;
/// Bigger edits show without a before/after view.
const MAX_DIFF: usize = 400_000;

#[derive(Debug, Clone, PartialEq)]
pub enum Ev {
    /// `seg` changes when the engine starts a new message.
    Text { seg: String, text: String },
    Think(String),
    Tool(ToolPatch),
    Usage { used: u64, size: u64 },
    Title(String),
}

/// Fields the engine actually sent; the rest keep their old value.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ToolPatch {
    pub id: String,
    pub title: Option<String>,
    pub kind: Option<String>,
    pub status: Option<String>,
    pub input: Option<String>,
    pub output: Option<String>,
    pub paths: Vec<String>,
    pub diff: Option<Diff>,
}

impl ToolPatch {
    pub fn apply(self, t: &mut ToolCall) {
        let set = |to: &mut String, v: Option<String>| {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                *to = v;
            }
        };
        t.id = self.id;
        set(&mut t.title, self.title);
        set(&mut t.kind, self.kind);
        // A finished tool never goes back to running.
        if !matches!(t.status.as_str(), "done" | "failed") {
            set(&mut t.status, self.status);
        }
        t.input = self.input.or(t.input.take());
        t.output = self.output.or(t.output.take());
        t.diff = self.diff.or(t.diff.take());
        if !self.paths.is_empty() {
            t.paths = self.paths;
        }
        if t.kind.is_empty() {
            t.kind = "other".into();
        }
        if t.status.is_empty() {
            t.status = "pending".into();
        }
    }
}

pub fn cut(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}\n… ({} more characters)", &s[..i], s[i..].chars().count()),
        None => s.to_owned(),
    }
}

fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k)?.as_str()
}

/// Antigravity sometimes writes "/C:/x/y".
fn path(p: &str) -> String {
    let b = p.as_bytes();
    if b.len() > 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' { p[1..].replace('/', "\\") } else { p.to_owned() }
}

fn kind_of(name: &str) -> &'static str {
    let n = name.to_ascii_lowercase();
    let has = |l: &[&str]| l.iter().any(|w| n.contains(w));
    if has(&["command", "shell", "bash", "terminal", "exec"]) {
        "execute"
    } else if has(&["url", "web", "fetch", "browser"]) {
        "fetch"
    } else if has(&["grep", "search", "glob", "find", "list"]) {
        "search"
    } else if has(&["delete", "remove"]) {
        "delete"
    } else if has(&["write", "edit", "replace", "patch", "create"]) {
        "edit"
    } else if has(&["read", "view"]) {
        "read"
    } else if has(&["think", "plan", "todo"]) {
        "think"
    } else {
        "other"
    }
}

/// The command itself for shells, else the arguments without the bulky file content.
fn input(raw: &Value) -> Option<String> {
    let o = raw.as_object().filter(|o| !o.is_empty())?;
    if let Some(c) = ["command", "CommandLine"].iter().find_map(|k| o.get(*k)?.as_str()) {
        return Some(cut(c, MAX_INPUT));
    }
    let short: serde_json::Map<String, Value> = o.iter().filter(|(k, _)| !matches!(k.as_str(), "content" | "Content" | "CodeContent" | "toolSummary" | "toolAction")).map(|(k, v)| (k.clone(), v.clone())).collect();
    serde_json::to_string_pretty(&short).ok().filter(|_| !short.is_empty()).map(|t| cut(&t, MAX_INPUT))
}

pub fn acp_tool(u: &Value) -> Option<ToolPatch> {
    let id = s(u, "toolCallId")?.to_owned();
    let mut t = ToolPatch { id, title: s(u, "title").map(|x| cut(x, 300)), ..Default::default() };
    t.kind = match s(u, "kind") {
        Some(k @ ("read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch")) => Some(k.into()),
        Some(_) => Some("other".into()),
        None => None,
    };
    t.status = s(u, "status").and_then(|x| match x {
        "pending" => Some("pending"),
        "in_progress" => Some("running"),
        "completed" => Some("done"),
        "failed" | "cancelled" => Some("failed"),
        _ => None,
    }).map(Into::into);
    t.input = u.get("rawInput").and_then(input);
    for l in u.get("locations").and_then(Value::as_array).into_iter().flatten() {
        t.paths.extend(s(l, "path").map(path));
    }
    let mut out = vec![];
    for c in u.get("content").and_then(Value::as_array).into_iter().flatten() {
        match s(c, "type") {
            Some("diff") => {
                let (old, new) = (s(c, "oldText"), s(c, "newText").unwrap_or_default());
                if old.map_or(0, str::len) + new.len() <= MAX_DIFF {
                    t.diff = s(c, "path").map(|p| Diff { path: path(p), old_text: old.map(Into::into), new_text: new.into() });
                }
            }
            _ => out.extend(c.get("content").and_then(|x| s(x, "text"))),
        }
    }
    if out.is_empty() {
        let raw = u.get("rawOutput");
        out.extend(raw.and_then(|r| r.as_str().or_else(|| s(r, "output")).or_else(|| s(r, "error"))));
    }
    t.output = Some(out.join("\n")).filter(|o| !o.trim().is_empty()).map(|o| cut(&o, MAX_OUTPUT));
    Some(t)
}

/// An AI's to-do list as one step that is replaced each time it changes. `text` names the field with the words.
pub fn todos(list: Option<&Value>, text: &str) -> Option<ToolPatch> {
    let l: Vec<Value> = list?.as_array()?.iter().take(60).filter_map(|e| {
        let state = match s(e, "status").unwrap_or_default() { "completed" | "done" => "completed", "in_progress" | "inProgress" => "in_progress", _ => "pending" };
        Some(serde_json::json!({"content": cut(s(e, text)?, 300), "status": state}))
    }).collect();
    if l.is_empty() { return None; }
    let done = l.iter().all(|e| e["status"] == "completed");
    Some(ToolPatch { id: "plan".into(), title: Some("Plan".into()), kind: Some("think".into()), status: Some(if done { "done" } else { "running" }.into()), input: Some(serde_json::json!({ "todos": l }).to_string()), ..Default::default() })
}

/// One ACP `session/update`.
pub fn acp_update(u: &Value) -> Vec<Ev> {
    let text = || u.get("content").and_then(|c| s(c, "text")).filter(|t| !t.is_empty()).map(str::to_owned);
    match s(u, "sessionUpdate").unwrap_or_default() {
        "agent_message_chunk" => text().map(|text| Ev::Text { seg: s(u, "messageId").unwrap_or_default().into(), text }).into_iter().collect(),
        "agent_thought_chunk" => text().map(Ev::Think).into_iter().collect(),
        "tool_call" | "tool_call_update" => acp_tool(u).map(Ev::Tool).into_iter().collect(),
        "plan" => todos(u.get("entries"), "content").map(Ev::Tool).into_iter().collect(),
        "usage_update" => {
            let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
            if n("used") > 0 { vec![Ev::Usage { used: n("used"), size: n("size") }] } else { vec![] }
        }
        "session_info_update" => s(u, "title").filter(|t| !t.trim().is_empty()).map(|t| Ev::Title(t.trim().into())).into_iter().collect(),
        _ => vec![],
    }
}

/// Makes the four parts add up to the total. Some engines count thinking inside output, or cached inside input.
fn settle(input: u64, output: u64, thinking: u64, cached: u64, total: u64) -> Option<Tokens> {
    let sum = input + output + thinking + cached;
    if sum == 0 && total == 0 {
        return None;
    }
    let mut t = Tokens { input, output, thinking, cached, total };
    if total == 0 {
        t.total = sum;
    } else if sum > total {
        let over = sum - total;
        if over == thinking && output >= thinking {
            t.output -= thinking;
        } else if over == cached && input >= cached {
            t.input -= cached;
        } else if over == cached + thinking && input >= cached && output >= thinking {
            t.input -= cached;
            t.output -= thinking;
        }
    }
    Some(t)
}

/// `usage` of an ACP prompt response, or Antigravity's `turnUsage`.
pub fn acp_tokens(u: &Value) -> Option<Tokens> {
    let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
    settle(n("inputTokens"), n("outputTokens"), n("thoughtTokens"), n("cachedReadTokens") + n("cachedWriteTokens"), n("totalTokens"))
}

pub fn print_tokens(u: &Value) -> Option<Tokens> {
    let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
    // Print mode counts thinking inside the output and leaves cached tokens out of its total.
    let (input, output, thinking, cached) = (n("input_tokens"), n("output_tokens"), n("thinking_tokens"), n("cache_read_tokens"));
    if n("total_tokens") == input + output && output >= thinking {
        return settle(input, output - thinking, thinking, cached, 0);
    }
    settle(input, output, thinking, cached, n("total_tokens"))
}

/// Antigravity reports running totals per process; this is one turn's share.
pub fn minus(now: Tokens, before: Tokens) -> Tokens {
    if now.total < before.total {
        return now;
    }
    let d = |a: u64, b: u64| a.saturating_sub(b);
    Tokens { input: d(now.input, before.input), output: d(now.output, before.output), thinking: d(now.thinking, before.thinking), cached: d(now.cached, before.cached), total: d(now.total, before.total) }
}

/// One `step_update` of Antigravity's print mode.
pub fn print_step(u: &Value) -> Vec<Ev> {
    let step = u.get("step_index").and_then(Value::as_u64).unwrap_or(0);
    let mut out = vec![];
    if let Some(t) = s(u, "thinking_delta").filter(|t| !t.is_empty()) {
        out.push(Ev::Think(t.into()));
    }
    match s(u, "step_type").unwrap_or_default() {
        "agent_response" => out.extend(s(u, "text_delta").filter(|t| !t.is_empty()).map(|t| Ev::Text { seg: step.to_string(), text: t.into() })),
        "tool" => {
            let info = u.get("tool_info").unwrap_or(u);
            let name = s(info, "name").or_else(|| s(u, "tool_name")).unwrap_or("tool");
            let args = info.get("parameters").cloned().unwrap_or_default();
            let paths: Vec<String> = ["Path", "path", "AbsolutePath", "TargetFile", "DirectoryPath", "SearchPath"].iter().filter_map(|k| s(&args, k)).map(path).collect();
            let what = s(&args, "CommandLine").or_else(|| s(&args, "Url")).or_else(|| s(&args, "Query")).map(str::to_owned).or_else(|| paths.first().map(|p| p.rsplit(['\\', '/']).next().unwrap_or(p).to_owned()));
            let label = name.replace('_', " ");
            let error = info.get("error").filter(|e| !e.is_null());
            let output = error.map(|e| s(e, "message").unwrap_or("This tool was refused.").to_owned()).or_else(|| match info.get("output") {
                Some(Value::String(t)) => Some(t.clone()),
                Some(Value::Null) | None => None,
                Some(v) => serde_json::to_string_pretty(v).ok(),
            });
            out.push(Ev::Tool(ToolPatch {
                id: format!("step-{}-{step}", s(u, "conversation_id").unwrap_or_default()),
                title: Some(cut(&what.map_or(label.clone(), |w| format!("{label}: {w}")), 300)),
                kind: Some(kind_of(name).into()),
                status: Some(if error.is_some() { "failed" } else if s(u, "state") == Some("DONE") { "done" } else { "running" }.into()),
                input: input(&args),
                output: output.filter(|o| !o.trim().is_empty()).map(|o| cut(&o, MAX_OUTPUT)),
                paths,
                diff: None,
            }));
        }
        _ => {}
    }
    if let Some(t) = u.get("usage").and_then(print_tokens) {
        out.push(Ev::Usage { used: t.total, size: 0 });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_totals_include_cached_tokens() {
        let t = print_tokens(&serde_json::json!({"input_tokens":2195,"output_tokens":202,"thinking_tokens":172,"cache_read_tokens":23963,"total_tokens":2397})).unwrap();
        assert_eq!((t.input, t.output, t.thinking, t.cached, t.total), (2195, 30, 172, 23963, 26360));
    }
    use serde_json::json;

    fn update(line: &str) -> Vec<Ev> {
        let v: Value = serde_json::from_str(line).unwrap();
        acp_update(&v["params"]["update"])
    }

    // Lines below are real traffic captured from both engines (paths shortened).
    #[test]
    fn opencode_traffic() {
        assert_eq!(update(r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_thought_chunk","messageId":"m:reasoning:0","content":{"type":"text","text":"NOT and why"}}}}"#), [Ev::Think("NOT and why".into())]);
        assert_eq!(update(r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"CANNOT"}}}}"#), [Ev::Text { seg: "m1".into(), text: "CANNOT".into() }]);
        assert_eq!(update(r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"usage_update","used":356,"size":1000000,"cost":{"amount":0,"currency":"USD"}}}}"#), [Ev::Usage { used: 356, size: 1000000 }]);
        assert_eq!(update(r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"available_commands_update","availableCommands":[]}}}"#), []);
        let mut t = ToolCall::default();
        for line in [
            r#"{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"c1","name":"shell","title":"shell","kind":"execute","status":"pending","locations":[{"path":"C:\\p"}],"rawInput":{"cwd":"C:\\p"}}}}"#,
            r#"{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"c1","status":"in_progress","kind":"execute","title":"echo done","locations":[{"path":"C:\\p"}],"rawInput":{"command":"echo done","cwd":"C:\\p"}}}}"#,
            r#"{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"c1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"done"}}]}}}"#,
        ] {
            let Some(Ev::Tool(p)) = update(line).pop() else { panic!() };
            p.apply(&mut t);
        }
        assert_eq!((t.title.as_str(), t.kind.as_str(), t.status.as_str(), t.input.as_deref(), t.output.as_deref()), ("echo done", "execute", "done", Some("echo done"), Some("done")));
        let ask = json!({"toolCallId":"c2","title":"f.txt","kind":"edit","status":"pending","rawInput":{"content":"hi","path":"f.txt"},"content":[{"type":"diff","path":"C:\\p\\f.txt","oldText":null,"newText":"hi"}]});
        let p = acp_tool(&ask).unwrap();
        assert_eq!(p.diff, Some(Diff { path: "C:\\p\\f.txt".into(), old_text: None, new_text: "hi".into() }));
        assert!(!p.input.unwrap().contains("hi"));
        let u = acp_tokens(&json!({"inputTokens":4996,"outputTokens":103,"totalTokens":14635,"thoughtTokens":64,"cachedReadTokens":9472})).unwrap();
        assert_eq!(u, Tokens { input: 4996, output: 103, thinking: 64, cached: 9472, total: 14635 });
    }

    #[test]
    fn antigravity_traffic() {
        let e = update(r#"{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"c","name":"write_file","args":{"Content":"hi"},"status":"completed","kind":"edit","title":"File f.txt","locations":[{"path":"/C:/Users/a/f.txt"}],"rawInput":{"Content":"hi","Path":"C:\\Users\\a\\f.txt"}}}}"#);
        let Some(Ev::Tool(t)) = e.first() else { panic!() };
        assert_eq!((t.paths[0].as_str(), t.status.as_deref()), ("C:\\Users\\a\\f.txt", Some("done")));
        // Thinking is counted inside output here; the parts must still add up.
        let u = acp_tokens(&json!({"inputTokens":30715,"outputTokens":418,"cachedReadTokens":48075,"cachedWriteTokens":0,"thoughtTokens":171,"totalTokens":79208})).unwrap();
        assert_eq!(u, Tokens { input: 30715, output: 247, thinking: 171, cached: 48075, total: 79208 });
        assert_eq!(update(r#"{"params":{"update":{"sessionUpdate":"usage_update","used":0,"size":1048576}}}"#), []);
    }

    #[test]
    fn antigravity_print_traffic() {
        let step = json!({"event":"step_update","step_update":{"conversation_id":"k","step_index":3,"state":"DONE","step_type":"tool","tool_info":{"name":"write_file","parameters":{"Path":"C:\\x\\f.txt"},"error":{"type":"TOOL_ERROR","message":"permission check failed"}}}});
        let Some(Ev::Tool(t)) = print_step(&step["step_update"]).pop() else { panic!() };
        assert_eq!((t.title.as_deref(), t.kind.as_deref(), t.status.as_deref(), t.output.as_deref()), (Some("write file: f.txt"), Some("edit"), Some("failed"), Some("permission check failed")));
        assert_eq!(print_step(&json!({"step_index":4,"step_type":"agent_response","text_delta":"Hi"})), [Ev::Text { seg: "4".into(), text: "Hi".into() }]);
        let (a, b) = (Tokens { input: 10, output: 2, total: 12, ..Default::default() }, Tokens { input: 25, output: 5, total: 30, ..Default::default() });
        assert_eq!(minus(b, a), Tokens { input: 15, output: 3, total: 18, ..Default::default() });
        assert_eq!(minus(a, b), a);
    }

    #[test]
    fn broken_input_never_panics() {
        for v in [json!(null), json!({}), json!({"sessionUpdate":"tool_call"}), json!({"sessionUpdate":"agent_message_chunk","content":[]}), json!({"step_type":"tool"})] {
            acp_update(&v);
            print_step(&v);
        }
        assert_eq!(cut("héllo", 2), "hé\n… (3 more characters)");
    }
}
