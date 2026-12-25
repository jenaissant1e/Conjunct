//! OpenCode through its own local server (`opencode serve`): never by opening its database, which also holds sign-ins.
use super::{plain_messages, tool, when, Builder, ExternalSession, Found};
use crate::{extend, store::Session, workspace};
use base64::Engine as _;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::time::{Duration, Instant};

fn exe() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Programs").join("ai.opencode.desktop").join("opencode-cli.exe")).filter(|p| p.is_file())
        .or_else(|| extend::find_program("opencode"))
        .ok_or_else(|| "OpenCode is not installed on this PC.".into())
}

struct Server { child: Child, base: String, auth: String, agent: ureq::Agent }

impl Drop for Server {
    fn drop(&mut self) {
        extend::kill_tree_now(self.child.id());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Server {
    /// `env` lets tests point OpenCode at an empty data folder.
    fn start(env: &[(&str, String)]) -> Result<Server, String> {
        let port = std::net::TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map_err(|_| "Couldn't find a free port for OpenCode.")?.port();
        let password = uuid::Uuid::new_v4().simple().to_string();
        let mut c = std::process::Command::new(exe()?);
        c.args(["serve", "--hostname", "127.0.0.1", "--port", &port.to_string()]).env("OPENCODE_SERVER_PASSWORD", &password).envs(env.iter().map(|(k, v)| (k, v)))
            .current_dir(crate::paths::data_dir()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        workspace::no_window(&mut c);
        let child = c.spawn().map_err(|e| format!("Couldn't start OpenCode: {}", workspace::io_reason(&e)))?;
        let agent = ureq::Agent::config_builder().http_status_as_error(false).max_redirects(0).proxy(None).build().into();
        let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("opencode:{password}")));
        let mut s = Server { child, base: format!("http://127.0.0.1:{port}"), auth, agent };
        let end = Instant::now() + Duration::from_secs(60);
        while Instant::now() < end {
            if s.get("/api/session?limit=1").is_ok_and(|v| v.get("data").is_some()) { return Ok(s); }
            if matches!(s.child.try_wait(), Ok(Some(_))) { return Err("OpenCode closed while starting. Open the OpenCode app once, then try again.".into()); }
            std::thread::sleep(Duration::from_millis(250));
        }
        Err("OpenCode took too long to start. Try again.".into())
    }
    fn get(&self, path: &str) -> Result<Value, String> {
        let r = self.agent.get(format!("{}{path}", self.base)).config().timeout_global(Some(Duration::from_secs(60))).build().header("Authorization", &self.auth).call();
        Self::answer(r)
    }
    fn post(&self, path: &str, body: &Value) -> Result<Value, String> {
        let r = self.agent.post(format!("{}{path}", self.base)).config().timeout_global(Some(Duration::from_secs(120))).build().header("Authorization", &self.auth).header("Content-Type", "application/json").send(body.to_string());
        Self::answer(r)
    }
    fn answer(r: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Value, String> {
        let mut r = r.map_err(|_| "OpenCode didn't answer. Try again.".to_string())?;
        let code = r.status().as_u16();
        let v: Value = serde_json::from_reader(std::io::BufReader::new(r.body_mut().as_reader())).unwrap_or(Value::Null);
        match code {
            200..=299 => Ok(v),
            404 => Err("OpenCode no longer has this chat.".into()),
            _ => Err(format!("OpenCode refused ({code}). It may have been updated; check for a Conjunct update.")),
        }
    }
    fn sessions(&self) -> Result<Vec<ExternalSession>, String> {
        let (mut out, mut path) = (vec![], "/api/session?limit=100".to_string());
        for _ in 0..200 {
            let v = self.get(&path)?;
            for s in v.get("data").and_then(Value::as_array).into_iter().flatten() {
                let g = |p: &str| s.pointer(p).and_then(Value::as_str);
                // Sessions with a parent are helpers an AI started, not chats.
                let (Some(id), None) = (g("/id"), g("/parentID")) else { continue };
                out.push(ExternalSession { id: id.into(), title: g("/title").unwrap_or("").into(), project: g("/location/directory").map(str::to_string), updated_at: when(s.pointer("/time/updated")), message_count: None, imported: false });
            }
            match v.pointer("/cursor/next").and_then(Value::as_str) {
                Some(c) => path = format!("/api/session?{}", tauri::Url::parse_with_params("http://x/", [("limit", "100"), ("cursor", c)]).ok().and_then(|u| u.query().map(str::to_string)).unwrap_or_default()),
                None => break,
            }
        }
        Ok(out)
    }
    fn one(&self, id: &str) -> Result<Found, String> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') { return Err("OpenCode no longer has this chat.".into()); }
        let v = self.get(&format!("/api/experimental/session/{id}/export"))?;
        convert(v.get("data").unwrap_or(&v)).ok_or_else(|| "This chat is in a form Conjunct can't read.".into())
    }
}

pub fn scan() -> Result<Vec<ExternalSession>, String> { Server::start(&[])?.sessions() }

pub fn read(ids: &[String], each: &mut dyn FnMut(&str, Result<Found, String>)) -> Result<(), String> {
    let s = Server::start(&[])?;
    for id in ids { each(id, s.one(id)); }
    Ok(())
}

/// OpenCode's export: {info, messages}. Understands the current form and the one from version 1.
pub fn convert(v: &Value) -> Option<Found> {
    let info = v.get("info")?;
    let msgs = v.get("messages")?.as_array()?;
    let g = |p: &str| info.pointer(p).and_then(Value::as_str).unwrap_or("").to_string();
    let mut b = Builder::default();
    for m in msgs {
        if m.get("info").is_some() { v1(&mut b, m); } else { v2(&mut b, m); }
    }
    let dir = [g("/location/directory"), g("/directory")].into_iter().find(|d| !d.is_empty());
    Some(Found { key: format!("opencode:{}", g("/id")), title: g("/title"), project: dir, created: when(info.pointer("/time/created")), updated: when(info.pointer("/time/updated")), messages: b.finish() })
}

fn texts(v: Option<&Value>) -> String {
    v.and_then(Value::as_array).into_iter().flatten().map(|c| c.get("text").and_then(Value::as_str).unwrap_or("[file]")).collect::<Vec<_>>().join("\n")
}

fn fail(b: &mut Builder, e: Option<&Value>, at: i64) {
    let Some(e) = e.filter(|e| !e.is_null()) else { return };
    let m = b.reply(at);
    m.status = Some("error".into());
    m.error = Some(e.get("message").or_else(|| e.pointer("/data/message")).and_then(Value::as_str).unwrap_or("The reply failed.").chars().take(1000).collect());
}

fn v2(b: &mut Builder, m: &Value) {
    let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    let at = when(m.pointer("/time/created"));
    match s("type") {
        "user" => {
            let mut t = s("text").to_string();
            for f in m.get("files").and_then(Value::as_array).into_iter().flatten() {
                t += &format!("\n\n[Attached file: {}]", f.get("name").and_then(Value::as_str).unwrap_or("unnamed"));
            }
            b.user(&t, at);
        }
        "assistant" => {
            for c in m.get("content").and_then(Value::as_array).into_iter().flatten() {
                let g = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("");
                match g("type") {
                    "text" => b.text(g("text"), at),
                    "reasoning" => b.thinking(g("text"), at),
                    "tool" => {
                        let st = c.get("state").unwrap_or(&Value::Null);
                        let status = st.get("status").and_then(Value::as_str).unwrap_or("");
                        let id = format!("{}:{}", s("id"), g("id")); // ids repeat between replies
                        b.tool(tool(&id, g("name"), st.get("input").unwrap_or(&Value::Null)), at);
                        let out = [texts(st.get("content")), st.pointer("/error/message").and_then(Value::as_str).unwrap_or("").to_string()].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n");
                        if matches!(status, "completed" | "error") { b.result(&id, &out, status == "error"); }
                    }
                    _ => {}
                }
            }
            let id = |k: &str| m.pointer(k).and_then(Value::as_str).unwrap_or("");
            fail(b, m.get("error"), at);
            if b.messages.last().is_some_and(|m| m.role == "assistant") { b.model("opencode", &format!("{}/{}", id("/model/providerID"), id("/model/id")), at); }
            let end = when(m.pointer("/time/completed"));
            if end > at && b.messages.last().is_some_and(|m| m.role == "assistant") { b.reply(end); }
        }
        // A command the user ran themselves with "!".
        "shell" => {
            b.tool(tool(s("id"), "shell", m), at);
            b.result(s("id"), m.pointer("/output/output").and_then(Value::as_str).unwrap_or(""), m.get("exit").and_then(Value::as_f64).is_some_and(|c| c != 0.0));
        }
        _ => {}
    }
}

fn v1(b: &mut Builder, m: &Value) {
    let g = |p: &str| m.pointer(p).and_then(Value::as_str).unwrap_or("");
    let at = when(m.pointer("/info/time/created"));
    let user = g("/info/role") == "user";
    let mut said = vec![];
    for p in m.get("parts").and_then(Value::as_array).into_iter().flatten() {
        let s = |k: &str| p.pointer(k).and_then(Value::as_str).unwrap_or("");
        if p.get("synthetic").and_then(Value::as_bool).unwrap_or(false) { continue; }
        match s("/type") {
            "text" if user => said.push(s("/text").to_string()),
            "file" if user => said.push(format!("[Attached file: {}]", s("/filename"))),
            "text" => b.text(s("/text"), at),
            "reasoning" => b.thinking(s("/text"), at),
            "tool" => {
                b.tool(tool(s("/callID"), s("/tool"), p.pointer("/state/input").unwrap_or(&Value::Null)), at);
                let status = s("/state/status");
                if matches!(status, "completed" | "error") { b.result(s("/callID"), if status == "error" { s("/state/error") } else { s("/state/output") }, status == "error"); }
            }
            _ => {}
        }
    }
    if user { return b.user(&said.join("\n\n"), at); }
    fail(b, m.pointer("/info/error"), at);
    if b.messages.last().is_some_and(|m| m.role == "assistant") { b.model("opencode", &format!("{}/{}", g("/info/providerID"), g("/info/modelID")), at); }
}

fn payload(s: &Session) -> Value {
    let dir = workspace::show(&super::export_folder(s));
    let run = uuid::Uuid::new_v4().simple().to_string();
    let messages: Vec<Value> = plain_messages(s).into_iter().enumerate().map(|(i, (m, text))| {
        let id = format!("msg_{i:08}{}", &run[..18]); // sorts in chat order
        if m.role == "user" { return json!({"id": id, "type": "user", "time": {"created": m.created_at}, "text": text}); }
        let (provider, model) = match m.model_key.as_deref().and_then(|k| k.strip_prefix("opencode:")).and_then(|k| k.split_once('/')) {
            Some((p, m)) => (p.to_string(), m.to_string()),
            None => ("imported".into(), m.model_name.clone().unwrap_or_else(|| "imported".into())),
        };
        json!({"id": id, "type": "assistant", "time": {"created": m.created_at, "completed": m.created_at + m.duration_ms.unwrap_or(0) as i64}, "agent": "build",
            "model": {"id": model, "providerID": provider}, "content": [{"type": "text", "text": text}], "finish": "stop"})
    }).collect();
    json!({"info": {"id": format!("ses_{}", &run[..26]), "projectID": "global", "cost": 0, "tokens": {"input": 0, "output": 0, "reasoning": 0, "cache": {"read": 0, "write": 0}},
        "time": {"created": s.meta.created_at, "updated": s.meta.updated_at}, "title": s.meta.title, "location": {"directory": dir}}, "messages": messages, "location": {"directory": dir}})
}

pub fn export(s: &Session) -> Result<String, String> { export_with(s, &[]) }

fn export_with(s: &Session, env: &[(&str, String)]) -> Result<String, String> {
    let p = payload(s);
    if let Some(home) = std::env::var_os("USERPROFILE") { super::need_space(&PathBuf::from(home), p.to_string().len() as u64 * 2)?; }
    Server::start(env)?.post("/api/experimental/session/import", &p)?;
    Ok(format!("Added to OpenCode as a new chat in {}.", p.pointer("/location/directory").and_then(Value::as_str).unwrap_or("")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Message, Part, SessionMeta};

    #[test]
    fn current_format() {
        let v = json!({"info": {"id": "ses_1", "title": "T", "time": {"created": 1000, "updated": 9000}, "location": {"directory": "Z:\\x"}}, "messages": [
            {"id": "m0", "type": "model-switched", "time": {"created": 1}},
            {"id": "m1", "type": "user", "time": {"created": 1767225600000i64}, "text": "go", "files": [{"name": "a.png", "data": "AAAA"}]},
            {"id": "m2", "type": "synthetic", "time": {"created": 2}, "text": "hidden"},
            {"id": "m3", "type": "assistant", "time": {"created": 1767225601000i64, "completed": 1767225605000i64}, "model": {"id": "deepseek-v4.1-flash", "providerID": "opencode-go"}, "content": [
                {"type": "reasoning", "text": "hm"}, {"type": "tool", "id": "c", "name": "edit", "state": {"status": "completed", "input": {"path": "a", "oldString": "1", "newString": "2"}, "content": [{"type": "text", "text": "ok"}]}}]},
            {"id": "m4", "type": "assistant", "time": {"created": 1767225606000i64}, "model": {"id": "deepseek-v4.1-flash", "providerID": "opencode-go"}, "content": [
                {"type": "tool", "id": "c", "name": "shell", "state": {"status": "error", "input": {"command": "x"}, "error": {"type": "e", "message": "nope"}}}, {"type": "text", "text": "done"}]},
            {"id": "m5", "type": "idle", "time": {"created": 3}}]});
        let f = convert(&v).unwrap();
        assert_eq!((f.title.as_str(), f.created, f.updated, f.messages.len()), ("T", 1_000_000, 9_000_000, 2));
        let a = &f.messages[1];
        assert_eq!((a.parts.len(), a.model_key.as_deref(), a.brand.as_deref()), (4, Some("opencode:opencode-go/deepseek-v4.1-flash"), Some("deepseek")));
        assert!(f.messages[0].text().contains("[Attached file: a.png]"));
        assert!(matches!(&a.parts[1], Part::Tool { tool } if tool.status == "done" && tool.diff.is_some() && tool.output.as_deref() == Some("ok")));
        assert!(matches!(&a.parts[2], Part::Tool { tool } if tool.status == "failed" && tool.output.as_deref() == Some("nope")));
    }

    #[test]
    fn version_one_format() {
        let v = json!({"info": {"id": "s", "title": "Old", "directory": "Z:\\x", "time": {"created": 1767225600000i64, "updated": 1767225609000i64}}, "messages": [
            {"info": {"role": "user", "time": {"created": 1767225600000i64}}, "parts": [{"type": "text", "text": "hi"}, {"type": "text", "synthetic": true, "text": "hidden"}]},
            {"info": {"role": "assistant", "providerID": "p", "modelID": "gpt-x", "time": {"created": 1767225601000i64}}, "parts": [{"type": "tool", "callID": "1", "tool": "read", "state": {"status": "completed", "input": {"filePath": "a"}, "output": "o"}}, {"type": "text", "text": "yo"}]}]});
        let f = convert(&v).unwrap();
        assert_eq!((f.messages.len(), f.messages[0].text().as_str(), f.messages[1].parts.len(), f.messages[1].brand.as_deref()), (2, "hi", 2, Some("openai")));
        assert!(convert(&json!({"x": 1})).is_none());
    }

    fn sample() -> Session {
        let msg = |role: &str, text: &str, at: i64| Message { id: at.to_string(), role: role.into(), created_at: at, parts: vec![Part::Text { text: text.into() }], ..Default::default() };
        Session { meta: SessionMeta { id: "x".into(), title: "Synthetic".into(), project: Some(env!("CARGO_MANIFEST_DIR").into()), created_at: 1767225600000, updated_at: 1767225609000, ..Default::default() },
            messages: vec![msg("user", "hello", 1767225600000), msg("assistant", "hi", 1767225601000), msg("user", "bye", 1767225602000)], ..Default::default() }
    }

    #[test]
    fn export_is_readable_again() {
        let f = convert(&payload(&sample())).unwrap();
        assert_eq!(f.messages.iter().map(|m| m.text()).collect::<Vec<_>>(), ["hello", "hi", "bye"]);
    }

    /// Real OpenCode, empty private data folder. Run with: cargo test -- --ignored opencode_round_trip
    #[test]
    #[ignore = "starts the installed OpenCode"]
    fn opencode_round_trip() {
        let d = std::env::temp_dir().join(format!("vc-oc-{}", uuid::Uuid::new_v4().simple()));
        let env: Vec<(&str, String)> = ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "USERPROFILE", "HOME"].iter().map(|k| (*k, d.join(k).display().to_string())).collect();
        for (_, p) in &env { std::fs::create_dir_all(p).unwrap(); }
        let r = (|| {
            if !Server::start(&env)?.sessions()?.is_empty() { return Err("not isolated".to_string()); }
            export_with(&sample(), &env)?;
            let s = Server::start(&env)?;
            let l = s.sessions()?;
            Ok((l.len(), s.one(&l[0].id)?))
        })();
        let _ = std::fs::remove_dir_all(&d);
        let (n, f) = r.unwrap();
        assert_eq!((n, f.title.as_str(), f.created), (1, "Synthetic", 1767225600000));
        assert_eq!(f.messages.iter().map(|m| m.text()).collect::<Vec<_>>(), ["hello", "hi", "bye"]);
    }

    #[test]
    #[ignore = "reads the real list; prints counts only"]
    fn real_scan_counts() {
        let l = scan().unwrap();
        println!("opencode: {} chats, {} titled, {} with a folder", l.len(), l.iter().filter(|s| !s.title.is_empty()).count(), l.iter().filter(|s| s.project.is_some()).count());
    }
}
