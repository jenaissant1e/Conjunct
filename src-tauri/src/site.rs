//! Shows a page an AI made in Eye, the built-in browser. Files are served from this PC to this PC only, so that a
//! page's styles, scripts and pictures load as they would on a real site.
use crate::store;
use crate::workspace::{self, blocking};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const MAX_FILE: u64 = 200 * 1024 * 1024;
/// Folder -> the port it is served on, for as long as the app runs.
static SITES: Mutex<Option<HashMap<PathBuf, u16>>> = Mutex::new(None);

#[derive(Debug, PartialEq, Serialize)]
pub struct Shown {
    pub url: String,
    /// On this PC: may open by itself. Anything else waits for a click.
    pub local: bool,
}

/// An address on this PC, such as a dev server.
fn on_this_pc(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")) else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let name = if let Some(v6) = host.strip_prefix('[') { v6.split(']').next().unwrap_or_default() } else { host.split(':').next().unwrap_or_default() };
    !host.contains('@') && matches!(name.to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "::1")
}

/// The page inside `root` that is meant, as (folder to serve, path below it). A folder means its index.html.
fn page(root: &Path, target: &str) -> Result<(PathBuf, String), String> {
    let missing = || format!("{target} is not a page in this project.");
    let root = root.canonicalize().map_err(|_| "The project folder is gone.")?;
    let t = target.trim().trim_matches(['"', '\'', '`']).strip_prefix("file:///").unwrap_or(target.trim().trim_matches(['"', '\'', '`']));
    let mut p = root.join(t.replace('/', "\\")).canonicalize().map_err(|_| missing())?;
    if p.is_dir() { p = p.join("index.html"); }
    let html = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
    let rel = p.strip_prefix(&root).map_err(|_| missing())?;
    if !html || !p.is_file() || hidden(rel) { return Err(missing()); }
    // Pages usually expect their own folder to be the top of the site.
    let top = p.parent().unwrap_or(&root).to_path_buf();
    let name = p.file_name().map(|n| encode(&n.to_string_lossy())).unwrap_or_default();
    Ok((top, name))
}

/// ".env", ".git" and the like are never served.
fn hidden(rel: &Path) -> bool {
    rel.components().any(|c| !matches!(c, Component::Normal(n) if !n.to_string_lossy().starts_with('.')))
}

fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn decode(s: &str) -> Option<String> {
    let (b, mut out, mut i) = (s.as_bytes(), vec![], 0);
    while i < b.len() {
        if b[i] == b'%' {
            out.push(u8::from_str_radix(s.get(i + 1..i + 3)?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The file for a request, or None. `root` is canonical.
fn file(root: &Path, path: &str) -> Option<PathBuf> {
    let clean = decode(path.split(['?', '#']).next()?)?;
    let rel = clean.trim_start_matches('/');
    if rel.contains(['\\', ':', '\0']) { return None; }
    let rel = Path::new(rel);
    if hidden(rel) { return None; }
    let mut p = root.join(rel).canonicalize().ok()?;
    if p.is_dir() { p = p.join("index.html").canonicalize().ok()?; }
    // Checked after links were followed.
    (p.is_file() && !hidden(p.strip_prefix(root).ok()?)).then_some(p)
}

fn kind(p: &Path) -> &'static str {
    match p.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("wasm") => "application/wasm",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn answer(root: &Path, port: u16, mut c: TcpStream) {
    let _ = c.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(copy) = c.try_clone() else { return };
    let mut r = BufReader::new(copy.take(16 * 1024));
    let (mut first, mut host) = (String::new(), String::new());
    if r.read_line(&mut first).is_err() { return; }
    loop {
        let mut l = String::new();
        match r.read_line(&mut l) { Ok(n) if n > 2 => {} _ => break }
        if let Some((k, v)) = l.split_once(':') { if k.eq_ignore_ascii_case("host") { host = v.trim().to_ascii_lowercase(); } }
    }
    let mut words = first.split_whitespace();
    let (method, path) = (words.next().unwrap_or_default(), words.next().unwrap_or_default());
    let mut say = |code: &str, kind: &str, len: u64| write!(c, "HTTP/1.1 {code}\r\nContent-Type: {kind}\r\nContent-Length: {len}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n");
    // Another site that points its name at this PC must not read the project.
    let ours = host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}");
    let found = if ours && matches!(method, "GET" | "HEAD") { file(root, path) } else { None };
    let opened = found.and_then(|p| Some((std::fs::File::open(&p).ok()?, p))).and_then(|(f, p)| Some((f.metadata().ok()?.len(), f, p))).filter(|x| x.0 <= MAX_FILE);
    match opened {
        Some((len, f, p)) => {
            if say("200 OK", kind(&p), len).is_ok() && method == "GET" { let _ = std::io::copy(&mut f.take(len), &mut c); }
        }
        None => {
            let t = "This file is not part of the preview.";
            if say("404 Not Found", "text/plain; charset=utf-8", t.len() as u64).is_ok() { let _ = c.write_all(t.as_bytes()); }
        }
    }
}

fn serve(root: PathBuf) -> Result<u16, String> {
    let mut all = workspace::lock(&SITES);
    let all = all.get_or_insert_with(HashMap::new);
    if let Some(p) = all.get(&root) { return Ok(*p); }
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("The preview couldn't start: {e}"))?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    all.insert(root.clone(), port);
    std::thread::spawn(move || for c in l.incoming().flatten() { let root = root.clone(); std::thread::spawn(move || answer(&root, port, c)); });
    Ok(port)
}

fn show(root: &Path, target: &str) -> Result<Shown, String> {
    let t = target.trim();
    if t.starts_with("http://") || t.starts_with("https://") {
        let url = crate::browser::web_address(t)?;
        return Ok(Shown { local: on_this_pc(&url), url });
    }
    let (top, name) = page(root, t)?;
    let port = serve(top)?;
    Ok(Shown { url: format!("http://127.0.0.1:{port}/{name}"), local: true })
}

/// Where Eye finds the page an AI named: a file of the chat's project, or an address.
#[tauri::command]
pub async fn site_show(session_id: String, target: String) -> Result<Shown, String> {
    blocking(move || {
        let m = store::session_meta(&session_id).ok_or("That chat no longer exists.")?;
        let root = m.worktree.map(|w| w.path).or(m.project).ok_or("This chat has no project folder.")?;
        show(&workspace::check_in_project(Path::new(&root))?, &target)
    })
    .await
}

/// What a command would open in the PC's own browser, if that is all it does: a page of the project or an address on this PC.
pub fn opener(command: &str) -> Option<String> {
    let c = command.trim();
    if c.chars().any(|x| ";|&<>`$(){}\n\r%^".contains(x)) { return None; }
    let mut words: Vec<String> = vec![];
    let (mut cur, mut quote, mut any) = (String::new(), None, false);
    for x in c.chars() {
        match quote {
            Some(q) if x == q => quote = None,
            Some(_) => cur.push(x),
            None if x == '"' || x == '\'' => { quote = Some(x); any = true; }
            None if x.is_whitespace() => { if any || !cur.is_empty() { words.push(std::mem::take(&mut cur)); any = false; } }
            None => cur.push(x),
        }
    }
    if quote.is_some() { return None; }
    if any || !cur.is_empty() { words.push(cur); }
    let name = |w: &str| w.rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase().trim_end_matches(".exe").to_owned();
    let browser = |w: &str| matches!(name(w).as_str(), "msedge" | "chrome" | "firefox" | "brave" | "opera" | "microsoft-edge:");
    let mut l: Vec<&str> = words.iter().map(String::as_str).collect();
    if l.first().is_some_and(|w| name(w) == "cmd") && l.get(1).is_some_and(|w| w.eq_ignore_ascii_case("/c")) { l.drain(..2); }
    let first = l.first().copied()?;
    if !browser(first) && !matches!(name(first).as_str(), "start" | "start-process" | "saps" | "ii" | "invoke-item" | "explorer" | "open" | "xdg-open") { return None; }
    let rest: Vec<&str> = l[1..].iter().copied().filter(|w| !w.is_empty() && !browser(w) && !matches!(w.to_lowercase().as_str(), "-filepath" | "-argumentlist" | "-path")).collect();
    let [one] = rest.as_slice() else { return None };
    let low = one.to_lowercase();
    (on_this_pc(&low) || low.starts_with("file:///") && low.ends_with(".html") || !low.contains("://") && (low.ends_with(".html") || low.ends_with(".htm"))).then(|| (*one).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    #[test]
    fn only_this_pc_opens_by_itself() {
        for u in ["http://localhost:5173/", "http://127.0.0.1:3000/a?b", "https://LOCALHOST", "http://[::1]:8080/"] { assert!(on_this_pc(u), "{u}"); }
        for u in ["https://example.com", "http://localhost.evil.test/", "http://127.0.0.1@evil.test/", "http://localhost:1@evil.test", "ftp://localhost", "localhost:3000"] { assert!(!on_this_pc(u), "{u}"); }
    }

    #[test]
    fn commands_that_only_open_a_page() {
        for (c, want) in [("start index.html", "index.html"), ("start \"\" \"my site/index.html\"", "my site/index.html"), ("Start-Process http://localhost:5173", "http://localhost:5173"), ("Start-Process msedge \"C:\\p\\a.html\"", "C:\\p\\a.html"), ("Invoke-Item .\\dist\\index.htm", ".\\dist\\index.htm"), ("cmd /c start chrome http://127.0.0.1:80/", "http://127.0.0.1:80/"), ("explorer.exe page.html", "page.html")] {
            assert_eq!(opener(c).as_deref(), Some(want), "{c}");
        }
        for c in ["start index.html && del x", "start notepad", "start https://example.com", "npm start", "Start-Process setup.exe", "start a.html b.html", "del index.html", "start $(x).html", "start \"index.html", ""] { assert_eq!(opener(c), None, "{c}"); }
    }

    fn get(port: u16, path: &str, host: &str) -> String {
        let mut c = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(c, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut s = String::new();
        let _ = c.read_to_string(&mut s);
        s
    }

    #[test]
    fn a_page_and_its_files_but_nothing_private() {
        let t = Temp::new();
        t.put("web/my page.html", "<h1>Hi</h1>");
        t.put("web/css/a.css", "h1{}");
        t.put("web/.env", "KEY=1");
        t.put("web/.git/config", "x");
        t.put("secret.txt", "no");
        t.put("web/run.exe", "x");
        let s = show(&t.0, "web/my page.html").unwrap();
        assert!(s.local && s.url.ends_with("/my%20page.html"));
        assert_eq!(show(&t.0, "web/my page.html").unwrap(), s, "the same folder keeps its address");
        let port: u16 = s.url.split([':', '/']).nth(4).unwrap().parse().unwrap();
        let host = format!("127.0.0.1:{port}");
        assert!(get(port, "/my%20page.html?x=1", &host).ends_with("<h1>Hi</h1>"));
        let css = get(port, "/css/a.css", &host);
        assert!(css.starts_with("HTTP/1.1 200") && css.contains("text/css"));
        for bad in ["/.env", "/%2eenv", "/.git/config", "/../secret.txt", "/%2e%2e/secret.txt", "/..%5csecret.txt", "/nothing", "/C:/Windows/win.ini"] { assert!(get(port, bad, &host).starts_with("HTTP/1.1 404"), "{bad}"); }
        assert!(get(port, "/css/a.css", "evil.test").starts_with("HTTP/1.1 404"), "another name for this PC");
        for bad in ["web/run.exe", "../x.html", "web/.env", "missing.html", "web"] { assert!(show(&t.0, bad).is_err(), "{bad}"); }
        assert!(!show(&t.0, "https://example.com/").unwrap().local);
        assert!(show(&t.0, "javascript:alert(1)").is_err());
    }
}
