//! Antigravity's streaming print mode: the only one of its modes that truly blocks tools (checked), so Chat uses it.
//! One process holds one conversation with one model; it stays open for the next message.
use super::acp::explain;
use super::parse::{minus, print_step, print_tokens, Ev};
use super::proc::{self, Running};
use crate::store::Tokens;
use crate::workspace::{lock, now_ms};
use crate::paths;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::ChildStdin;
use tokio::sync::mpsc;

/// Idle conversations kept open. Each costs about 100 MB.
const KEEP: usize = 2;
const IDLE_MS: i64 = 2 * 60_000;

#[derive(Clone, PartialEq, Debug)]
pub struct Setup {
    /// Model slug including the effort, e.g. "gemini-4-hydrogen-low".
    pub slug: String,
    pub cwd: PathBuf,
    /// Code "read only" may look at files; Chat may not.
    pub can_read: bool,
    /// May read web pages.
    pub web: bool,
}

pub struct Proc {
    setup: Setup,
    run: Running,
    stdin: ChildStdin,
    lines: mpsc::UnboundedReceiver<Value>,
    /// The conversation on Antigravity's side, known once it has started.
    pub conversation: Option<String>,
    counted: Tokens,
    used_at: i64,
}

#[derive(Default)]
struct Pool {
    chats: HashMap<String, Proc>,
    spare: Option<Proc>,
}

static POOL: Mutex<Option<Pool>> = Mutex::new(None);

fn pool<R>(f: impl FnOnce(&mut Pool) -> R) -> R {
    f(lock(&POOL).get_or_insert_with(Default::default))
}

/// Deny rules win over everything else, also in Antigravity's automatic mode.
fn rules(can_read: bool, web: bool) -> Value {
    let mut deny = vec!["command(*)", "write_file(*)", "mcp(*)", "execute_url(*)", "download_url(*)"];
    if !can_read {
        deny.push("read_file(*)");
    }
    if !web {
        deny.push("read_url(*)");
    }
    let allow = if web { vec!["read_url(*)"] } else { vec![] };
    json!({"toolPermission":"request-review","showThinking":true,"disableSlashCommands":true,"permissions":{"allow":allow,"deny":deny}})
}

/// For the engine that works in the project: ask us before anything but looking at it. Without this it edits
/// files on its own; with it, our permission mode and rules decide.
pub fn code_rules() -> Result<String, String> {
    let ask = ["write_file(*)", "command(*)", "unsandboxed(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"];
    let text = json!({"toolPermission":"request-review","agentMode":"","permissions":{"allow":[],"ask":ask,"deny":[]}}).to_string();
    keep("antigravity-code.json", &text)
}

fn keep(name: &str, text: &str) -> Result<String, String> {
    let dir = paths::data_dir().join("engine");
    let p = dir.join(name);
    if std::fs::read_to_string(&p).ok().as_deref() != Some(text) {
        let _ = std::fs::create_dir_all(&dir);
        crate::workspace::write_atomic(&p, text.as_bytes())?;
    }
    Ok(p.to_string_lossy().into_owned())
}

fn rules_file(s: &Setup) -> Result<String, String> {
    let name = format!("antigravity-{}{}.json", if s.can_read { "read" } else { "chat" }, if s.web { "" } else { "-offline" });
    keep(&name, &rules(s.can_read, s.web).to_string())
}

fn print_args(settings: &str, conv: Option<&str>, model: &str) -> Vec<String> {
    let mut args = vec![
        "--no-server".to_owned(),
        "--disable-slash-commands".to_owned(),
        "--settings".to_owned(),
        settings.to_owned(),
        "--input-format".to_owned(),
        "stream-json".to_owned(),
        "--output-format".to_owned(),
        "stream-json".to_owned(),
        "--model".to_owned(),
        model.to_owned(),
    ];
    if let Some(c) = conv {
        args.push("--conversation".to_owned());
        args.push(c.to_owned());
    }
    args
}

impl Proc {
    pub fn start(setup: Setup, conversation: Option<&str>) -> Result<Proc, String> {
        let exe = proc::need("antigravity")?;
        let rules = rules_file(&setup)?;
        let args = print_args(&rules, conversation, &setup.slug);
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let (run, stdin, out) = proc::start(&exe, &arg_refs, &setup.cwd, &[])?;
        let (tx, lines) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(proc::lines(out, move |l| {
            if let Ok(v) = serde_json::from_str::<Value>(l) {
                #[cfg(test)]
                super::live_test::trace(l);
                let _ = tx.send(v);
            }
        }));
        Ok(Proc { run, stdin, lines, conversation: conversation.map(Into::into), counted: Tokens::default(), used_at: now_ms(), setup })
    }

    /// One message and its whole reply. Dropping the future and the process stops it at once.
    pub async fn turn(&mut self, text: &str, out: &mpsc::UnboundedSender<Ev>) -> Result<Option<Tokens>, String> {
        let line = format!("{}\n", json!({"event":"user","message":{"content":text}}));
        let sent = self.stdin.write_all(line.as_bytes()).await.is_ok() && self.stdin.flush().await.is_ok();
        let mut said = false;
        loop {
            let Some(v) = self.lines.recv().await else {
                let why = self.run.last_error();
                return Err(if why.is_empty() && !sent { "Antigravity could not start. Try again.".into() } else { explain("antigravity", &why) });
            };
            let id = |x: &Value| x["conversation_id"].as_str().map(str::to_owned);
            match v["event"].as_str().unwrap_or_default() {
                "init" => self.conversation = id(&v).or_else(|| id(&v["init"])).or(self.conversation.take()),
                "step_update" => {
                    let u = if v["step_update"].is_object() { &v["step_update"] } else { &v };
                    for e in print_step(u) {
                        said |= matches!(e, Ev::Text { .. });
                        let _ = out.send(e);
                    }
                }
                "result" => {
                    let r = if v["result"].is_object() { &v["result"] } else { &v };
                    self.conversation = id(r).or(self.conversation.take());
                    self.used_at = now_ms();
                    let tokens = r.get("usage").and_then(print_tokens).map(|now| minus(now, std::mem::replace(&mut self.counted, now)));
                    let status = r["status"].as_str().unwrap_or("SUCCESS");
                    if status != "SUCCESS" {
                        let why = r["error"].as_str().filter(|e| !e.is_empty()).map(str::to_owned).unwrap_or_else(|| self.run.last_error());
                        return Err(explain("antigravity", if why.is_empty() { status } else { &why }));
                    }
                    if let Some(t) = r["response"].as_str().filter(|t| !said && !t.trim().is_empty()) {
                        let _ = out.send(Ev::Text { seg: "result".into(), text: t.into() });
                    }
                    return Ok(tokens);
                }
                _ => {}
            }
        }
    }

    fn alive(&mut self) -> bool {
        matches!(self.run.child.try_wait(), Ok(None)) && !self.lines.is_closed()
    }
}

/// The process for this chat: the open one if it fits, a warm spare for a new chat, else a new one.
pub fn take(session: &str, setup: Setup, conversation: Option<&str>) -> Result<Proc, String> {
    let ready = pool(|p| {
        if let Some(mut c) = p.chats.remove(session) {
            if conversation.is_some() && c.conversation.as_deref() == conversation && c.setup == setup && c.alive() {
                return Some(c);
            }
        }
        if conversation.is_none() && p.spare.as_mut().is_some_and(|s| s.setup == setup && s.alive()) { p.spare.take() } else { None }
    });
    match ready {
        Some(p) => Ok(p),
        None => Proc::start(setup, conversation),
    }
}

/// Keeps the process for the next message, closing the ones used longest ago.
pub fn give_back(session: &str, proc: Proc) {
    pool(|p| {
        p.chats.insert(session.into(), proc);
        while p.chats.len() > KEEP {
            let Some(old) = p.chats.iter().min_by_key(|(_, c)| c.used_at).map(|(k, _)| k.clone()) else { break };
            p.chats.remove(&old);
        }
    });
}

pub fn forget(session: &str) {
    let gone = pool(|p| p.chats.remove(session));
    drop(gone);
}

pub fn stop_all() {
    let gone = lock(&POOL).take();
    drop(gone);
}

pub fn sweep() {
    let now = now_ms();
    pool(|p| {
        p.chats.retain(|_, c| now - c.used_at < IDLE_MS && c.alive());
        if p.spare.as_mut().is_some_and(|s| now - s.used_at >= IDLE_MS || !s.alive()) {
            p.spare = None;
        }
    });
}

/// Starts a process ahead of time so the first reply in a new chat is quick.
pub fn warm(slug: &str, web: bool) {
    let setup = Setup { slug: slug.into(), cwd: proc::scratch(), can_read: false, web };
    if pool(|p| p.spare.as_mut().is_some_and(|s| s.setup == setup && s.alive())) {
        return;
    }
    if let Ok(new) = Proc::start(setup, None) {
        pool(|p| p.spare = Some(new));
    }
}

/// One question, no tools, nothing kept open.
pub async fn once(slug: &str, prompt: &str) -> Result<String, String> {
    let setup = Setup { slug: slug.into(), cwd: proc::scratch(), can_read: false, web: false };
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut p = take("", setup, None)?;
    tokio::time::timeout(Duration::from_secs(120), p.turn(prompt, &tx)).await.map_err(|_| "Antigravity took too long to answer. Try again.")??;
    let mut out = String::new();
    while let Ok(e) = rx.try_recv() {
        if let Ev::Text { text, .. } = e {
            out += &text;
        }
    }
    Ok(out)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_follow_the_space_and_the_web_switch() {
        for read in [true, false] {
            for web in [true, false] {
                let v = rules(read, web);
                let has = |k: &str, r: &str| v["permissions"][k].as_array().unwrap().iter().any(|x| x == r);
                for always in ["command(*)", "write_file(*)", "mcp(*)", "execute_url(*)", "download_url(*)"] {
                    assert!(has("deny", always));
                }
                assert_eq!(has("deny", "read_file(*)"), !read);
                assert_eq!((has("deny", "read_url(*)"), has("allow", "read_url(*)")), (!web, web));
            }
        }
    }

    #[test]
    fn print_args_include_slash_disable_and_settings() {
        let a = print_args("/tmp/rules.json", Some("conv-1"), "gemini-4-neon-low");
        assert!(a.contains(&"--no-server".to_owned()));
        assert!(a.contains(&"--disable-slash-commands".to_owned()));
        let s_idx = a.iter().position(|x| x == "--settings").unwrap();
        assert_eq!(a[s_idx + 1], "/tmp/rules.json");
        let c_idx = a.iter().position(|x| x == "--conversation").unwrap();
        assert_eq!(a[c_idx + 1], "conv-1");
        let m_idx = a.iter().position(|x| x == "--model").unwrap();
        assert_eq!(a[m_idx + 1], "gemini-4-neon-low");
        let no_conv = print_args("/tmp/rules.json", None, "gemini-4-neon-low");
        assert!(!no_conv.contains(&"--conversation".to_owned()));
    }
}
