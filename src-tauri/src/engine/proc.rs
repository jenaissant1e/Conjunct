//! Finding and starting the engines' own programs.
use super::job::{adopt, Job};
use crate::workspace::{lock, no_window};
use crate::paths;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

pub fn name(provider: &str) -> &'static str {
    match provider {
        "antigravity" => "Antigravity",
        "claude" => "Claude Code",
        "codex" => "Codex",
        _ => "OpenCode",
    }
}

fn on_path(exe: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(exe)).find(|p| p.is_file())
}

pub fn exe(provider: &str) -> Option<PathBuf> {
    if provider == "claude" {
        let own = std::env::var_os("USERPROFILE").map(|d| PathBuf::from(d).join(".local").join("bin").join("claude.exe"));
        return super::claude::exe().or_else(|| own.filter(|p| p.is_file())).or_else(|| on_path("claude.exe"));
    }
    if provider == "codex" {
        return super::codex::exe().or_else(|| on_path("codex.exe"));
    }
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let (list, file) = if provider == "antigravity" {
        (vec![paths::source_dir().map(|d| d.join("tools").join("agy.exe")), env("LOCALAPPDATA").map(|d| d.join("agy").join("bin").join("agy.exe"))], "agy.exe")
    } else {
        (vec![env("LOCALAPPDATA").map(|d| d.join("Programs").join("ai.opencode.desktop").join("opencode-cli.exe")), env("USERPROFILE").map(|d| d.join(".opencode").join("bin").join("opencode.exe")),
            // Installed with npm, Bun, Scoop or Chocolatey: the program itself, not the script in front of it.
            env("APPDATA").map(|d| d.join("npm/node_modules/opencode-ai/bin/opencode.exe")),
            env("APPDATA").map(|d| d.join("npm/node_modules/opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe")),
            env("USERPROFILE").map(|d| d.join(".bun/install/global/node_modules/opencode-windows-x64/bin/opencode.exe")),
            env("USERPROFILE").map(|d| d.join("scoop/apps/opencode/current/opencode.exe")),
            env("ProgramData").map(|d| d.join("chocolatey/lib/opencode/tools/opencode.exe"))], "opencode.exe")
    };
    list.into_iter().flatten().find(|p| p.is_file()).or_else(|| on_path(file))
}

/// What to tell someone whose AI can't be found. The desktop apps of Claude and Antigravity don't bring the
/// command-line program we work with, so "not installed" alone would be wrong for them.
pub fn missing(provider: &str) -> &'static str {
    let has = |d: &str| std::env::var_os("LOCALAPPDATA").is_some_and(|l| PathBuf::from(l).join(d).exists());
    match provider {
        "antigravity" if has("Programs/antigravity/Antigravity.exe") => "You have the Antigravity app. Conjunct also needs Google's free command-line program for it.",
        "antigravity" => "Needs Google's free Antigravity command-line program.",
        "claude" => "Needs Anthropic's free Claude Code program.",
        "codex" => "Needs OpenAI's free Codex program.",
        _ => "Not installed on this PC",
    }
}

/// The company's own installer, exactly as its site gives it. OpenCode has a normal setup to download instead.
pub fn installer(provider: &str) -> Option<&'static str> {
    match provider {
        "antigravity" => Some("https://antigravity.google/cli/install.ps1"),
        "claude" => Some("https://claude.ai/install.ps1"),
        "codex" => Some("https://chatgpt.com/codex/install.ps1"),
        _ => None,
    }
}

pub fn need(provider: &str) -> Result<PathBuf, String> {
    exe(provider).ok_or_else(|| format!("{} is not installed on this PC. Install it, then check again in Connections.", name(provider)))
}

/// An empty folder: what an AI sees when it has no project.
pub fn scratch() -> PathBuf {
    let d = paths::data_dir().join("engine").join("chat");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// A running engine. Dropping it ends the program and everything it started.
pub struct Running {
    pub child: Child,
    job: Option<Job>,
    /// The last of what it wrote to stderr, for error messages only.
    pub errors: Arc<Mutex<String>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(j) = &self.job {
            j.kill();
        }
        let _ = self.child.start_kill();
    }
}

impl Running {
    pub fn last_error(&self) -> String {
        last_line(&lock(&self.errors))
    }
}

pub fn last_line(s: &str) -> String {
    s.lines().rev().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(240).collect()).unwrap_or_default()
}

pub fn start(exe: &Path, args: &[&str], cwd: &Path, env: &[(&str, &str)]) -> Result<(Running, ChildStdin, ChildStdout), String> {
    let mut c = Command::new(exe);
    c.args(args).current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if super::claude::is(exe) {
        super::claude::clean(c.as_std_mut());
    }
    if super::codex::is(exe) {
        super::codex::clean(c.as_std_mut());
    }
    c.envs(env.iter().copied());
    no_window(c.as_std_mut());
    let mut child = c.spawn().map_err(|e| format!("Couldn't start {}: {}", exe.display(), crate::workspace::io_reason(&e)))?;
    let job = adopt(&child);
    let (Some(i), Some(o), Some(mut e)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else { return Err("Couldn't talk to the AI's program.".into()) };
    let errors = Arc::new(Mutex::new(String::new()));
    let keep = errors.clone();
    // Always drained, or the program would stop once the pipe is full.
    tauri::async_runtime::spawn(async move {
        let mut b = [0u8; 4096];
        while let Ok(n @ 1..) = e.read(&mut b).await {
            let mut s = lock(&keep);
            s.push_str(&String::from_utf8_lossy(&b[..n]));
            if s.len() > 8192 {
                let cut = (s.len() - 4096..s.len()).find(|i| s.is_char_boundary(*i)).unwrap_or(0);
                s.drain(..cut);
            }
        }
    });
    Ok((Running { child, job, errors }, i, o))
}

/// Calls `each` for every line until the program closes its output.
pub async fn lines(out: ChildStdout, mut each: impl FnMut(&str)) {
    let mut r = BufReader::with_capacity(64 * 1024, out);
    let mut buf = vec![];
    loop {
        buf.clear();
        match r.read_until(b'\n', &mut buf).await {
            Ok(1..) => {
                let l = String::from_utf8_lossy(&buf);
                let l = l.trim();
                if !l.is_empty() {
                    each(l);
                }
            }
            _ => return,
        }
    }
}

pub struct Done {
    pub ok: bool,
    pub out: String,
    pub err: String,
}

/// Runs a short command to the end, or gives up after `secs`.
pub async fn run(provider: &str, args: &[&str], secs: u64) -> Result<Done, String> {
    let (mut p, stdin, mut stdout) = start(&need(provider)?, args, &scratch(), &[])?;
    drop(stdin);
    let mut out = vec![];
    let work = async {
        let _ = stdout.read_to_end(&mut out).await;
        p.child.wait().await
    };
    match tokio::time::timeout(Duration::from_secs(secs), work).await {
        Ok(Ok(s)) => Ok(Done { ok: s.success(), out: String::from_utf8_lossy(&out).into_owned(), err: lock(&p.errors).clone() }),
        Ok(Err(e)) => Err(format!("{} could not finish: {e}", name(provider))),
        Err(_) => Err(format!("{} took too long to answer. Check your internet connection and try again.", name(provider))),
    }
}
