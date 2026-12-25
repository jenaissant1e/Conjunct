//! The phone companion: a page for the user's phone, served from this PC to the same home network. Off until switched on.
//! The key travels only inside the QR code (behind the # of its address, which a browser never sends). Every question and answer is
//! sealed with it, so others on the network see noise, and a sealed message works once. What a phone may do is decided in src/phone.
use crate::engine::apis::vault;
use crate::workspace::{self, blocking};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use crypto_secretbox::{aead::{Aead, AeadCore, OsRng}, KeyInit, XSalsa20Poly1305};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Shutdown, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const SLOT: &str = "phone";
const PORTS: std::ops::Range<u16> = 47610..47630;
const BODY: u64 = 256 * 1024;
const PAGE: &str = include_str!("../phone/index.html");
const NACL: &str = include_str!("../phone/nacl.js");
const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");
const MARK: &str = include_str!("../../public/icon.svg");
/// The marks of the AIs, the same files the window uses.
const LOGOS: &[(&str, &str)] = &[
    ("/logos/antigravity.svg", include_str!("../../public/logos/antigravity.svg")),
    ("/logos/api.svg", include_str!("../../public/logos/api.svg")),
    ("/logos/claude.svg", include_str!("../../public/logos/claude.svg")),
    ("/logos/deepseek.svg", include_str!("../../public/logos/deepseek.svg")),
    ("/logos/gemini.svg", include_str!("../../public/logos/gemini.svg")),
    ("/logos/grok.svg", include_str!("../../public/logos/grok.svg")),
    ("/logos/hunyuan.svg", include_str!("../../public/logos/hunyuan.svg")),
    ("/logos/kimi.svg", include_str!("../../public/logos/kimi.svg")),
    ("/logos/longcat.svg", include_str!("../../public/logos/longcat.svg")),
    ("/logos/meta.svg", include_str!("../../public/logos/meta.svg")),
    ("/logos/minimax.svg", include_str!("../../public/logos/minimax.svg")),
    ("/logos/nvidia.svg", include_str!("../../public/logos/nvidia.svg")),
    ("/logos/openai.svg", include_str!("../../public/logos/openai.svg")),
    ("/logos/opencode.svg", include_str!("../../public/logos/opencode.svg")),
    ("/logos/qwen.svg", include_str!("../../public/logos/qwen.svg")),
    ("/logos/stepfun.svg", include_str!("../../public/logos/stepfun.svg")),
    ("/logos/xiaomimimo.svg", include_str!("../../public/logos/xiaomimimo.svg")),
    ("/logos/zai.svg", include_str!("../../public/logos/zai.svg")),
];

struct Server { port: u16, stop: Arc<AtomicBool> }
static SERVER: Mutex<Option<Server>> = Mutex::new(None);
/// Questions on their way to the window, which knows the chats.
static ASKED: Mutex<Option<HashMap<u64, mpsc::Sender<Value>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);
static BUSY: AtomicUsize = AtomicUsize::new(0);
static SEEN: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Debug, Serialize)]
pub struct Link { pub on: bool, pub url: Option<String>, /// A phone asked something in the last half minute.
    pub connected: bool }

/// What is inside a sealed question. `s` changes with every start of the server and `n` only grows, so nothing can be played back.
#[derive(Deserialize)]
struct Ask { c: String, n: u64, #[serde(default)] s: String, q: Value }

struct Gate { key: [u8; 32], start: String, last: Mutex<HashMap<String, u64>> }
impl Gate {
    fn new(key: [u8; 32]) -> Self { Gate { key, start: URL_SAFE_NO_PAD.encode(&XSalsa20Poly1305::generate_nonce(&mut OsRng)[..16]), last: Mutex::new(HashMap::new()) } }
    fn open(&self, sealed: &[u8]) -> Option<Ask> {
        let (nonce, text) = sealed.split_at_checked(24)?;
        let nonce: [u8; 24] = nonce.try_into().ok()?;
        serde_json::from_slice(&XSalsa20Poly1305::new(&self.key.into()).decrypt(&nonce.into(), text).ok()?).ok()
    }
    fn seal(&self, v: &Value) -> Vec<u8> {
        let nonce = XSalsa20Poly1305::generate_nonce(&mut OsRng);
        let mut out = nonce.to_vec();
        out.extend(XSalsa20Poly1305::new(&self.key.into()).encrypt(&nonce, v.to_string().as_bytes()).unwrap_or_default());
        out
    }
    /// The answer for a sealed question; None when it was not made with our key.
    fn answer(&self, sealed: &[u8], work: impl FnOnce(Value) -> Result<Value, String>) -> Option<Vec<u8>> {
        let a = self.open(sealed)?;
        if a.s != self.start { return Some(self.seal(&json!({ "n": a.n, "s": self.start, "again": true }))); }
        {
            let mut last = workspace::lock(&self.last);
            if last.len() > 64 || a.c.len() > 40 { last.clear(); return Some(self.seal(&json!({ "n": a.n, "e": "Too many phones. Try again." }))); }
            let seen = last.entry(a.c).or_insert(0);
            if a.n <= *seen { return None; }
            *seen = a.n;
        }
        *workspace::lock(&SEEN) = Some(Instant::now());
        Some(self.seal(&match work(a.q) { Ok(v) => json!({ "n": a.n, "a": v }), Err(e) => json!({ "n": a.n, "e": e }) }))
    }
}

/// Only the home network and this PC itself.
fn near(ip: IpAddr) -> bool { match ip { IpAddr::V4(i) => i.is_private() || i.is_loopback() || i.is_link_local(), IpAddr::V6(i) => i.is_loopback() } }

fn ask_window(app: &AppHandle, q: Value) -> Result<Value, String> {
    let (id, (tx, rx)) = (NEXT.fetch_add(1, SeqCst), mpsc::channel());
    workspace::lock(&ASKED).get_or_insert_with(HashMap::new).insert(id, tx);
    let sent = app.emit("vc:phone", json!({ "id": id, "q": q }));
    let got = if sent.is_ok() { rx.recv_timeout(Duration::from_secs(20)).ok() } else { None };
    if let Some(m) = workspace::lock(&ASKED).as_mut() { m.remove(&id); }
    match got { Some(v) if v["e"].is_string() => Err(v["e"].as_str().unwrap_or_default().into()), Some(v) => Ok(v["a"].clone()), None => Err("Conjunct on the PC did not answer. Is it open?".into()) }
}

fn serve(gate: &Gate, app: Option<&AppHandle>, c: &mut TcpStream) {
    let _ = c.set_read_timeout(Some(Duration::from_secs(8)));
    let _ = c.set_write_timeout(Some(Duration::from_secs(15)));
    let Ok(copy) = c.try_clone() else { return };
    let mut r = BufReader::new(copy.take(BODY + 16 * 1024));
    let (mut first, mut len) = (String::new(), 0u64);
    if r.read_line(&mut first).is_err() { return; }
    loop {
        let mut l = String::new();
        match r.read_line(&mut l) { Ok(n) if n > 2 => {} _ => break }
        if let Some((k, v)) = l.split_once(':') { if k.eq_ignore_ascii_case("content-length") { len = v.trim().parse().unwrap_or(0); } }
    }
    let mut w = first.split_whitespace();
    let what = (w.next().unwrap_or_default(), w.next().unwrap_or_default().split('?').next().unwrap_or_default());
    let (code, kind, body): (&str, &str, Vec<u8>) = match what {
        ("GET", "/") => ("200 OK", "text/html; charset=utf-8", PAGE.into()),
        ("GET", "/nacl.js") => ("200 OK", "text/javascript; charset=utf-8", NACL.into()),
        // Only says that the PC is there, so that the phone can time the way.
        ("GET", "/ping") => ("200 OK", "text/plain", b"1".to_vec()),
        ("GET", "/icon.png") => ("200 OK", "image/png", ICON.into()),
        ("GET", "/icon.svg") => ("200 OK", "image/svg+xml", MARK.into()),
        ("GET", path) if path.starts_with("/logos/") => match LOGOS.iter().find(|l| l.0 == path) { Some(l) => ("200 OK", "image/svg+xml", l.1.into()), None => ("404 Not Found", "text/plain", b"no".to_vec()) },
        ("POST", "/api") if (24..=BODY).contains(&len) => {
            let mut b = vec![0; len as usize];
            let ok = r.read_exact(&mut b).is_ok();
            match ok.then(|| gate.answer(&b, |q| app.map_or_else(|| Ok(q.clone()), |a| ask_window(a, q.clone())))).flatten() { Some(a) => ("200 OK", "application/octet-stream", a), None => ("403 Forbidden", "text/plain", b"no".to_vec()) }
        }
        _ => ("404 Not Found", "text/plain", b"no".to_vec()),
    };
    let head = format!("HTTP/1.1 {code}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:\r\nConnection: close\r\n\r\n", body.len());
    let _ = c.write_all(head.as_bytes()).and_then(|_| c.write_all(&body));
    // Closing at once would cut off an answer that is still on its way: say that this is all, then wait a moment for the phone to hang up.
    let _ = c.shutdown(Shutdown::Write);
    // On the reader's own handle: Windows keeps this limit per handle.
    let _ = r.get_ref().get_ref().set_read_timeout(Some(Duration::from_millis(700)));
    let (until, mut rest) = (Instant::now() + Duration::from_secs(2), [0; 4096]);
    while Instant::now() < until && r.read(&mut rest).is_ok_and(|n| n > 0) {}
}

/// This PC's address in the home network. Choosing a way out sends nothing.
fn address() -> Option<IpAddr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    s.local_addr().ok().map(|a| a.ip()).filter(|i| near(*i) && !i.is_loopback())
}

fn key(fresh: bool) -> Result<[u8; 32], String> {
    let old = if fresh { None } else { vault::get(SLOT).and_then(|k| URL_SAFE_NO_PAD.decode(k).ok()).and_then(|k| <[u8; 32]>::try_from(k).ok()) };
    if let Some(k) = old { return Ok(k); }
    let k: [u8; 32] = XSalsa20Poly1305::generate_key(&mut OsRng).into();
    vault::set(SLOT, &URL_SAFE_NO_PAD.encode(k))?;
    Ok(k)
}

fn halt() { if let Some(s) = workspace::lock(&SERVER).take() { s.stop.store(true, SeqCst); let _ = TcpStream::connect_timeout(&([127, 0, 0, 1], s.port).into(), Duration::from_millis(300)); } }

fn start(app: AppHandle, fresh: bool) -> Result<(), String> {
    let gate = Arc::new(Gate::new(key(fresh)?));
    if fresh { halt(); }
    let mut now = workspace::lock(&SERVER);
    if now.is_some() { return Ok(()); }
    let l = PORTS.into_iter().find_map(|p| TcpListener::bind(("0.0.0.0", p)).ok()).ok_or("The phone page couldn't start, because every address for it is taken.")?;
    let (port, stop) = (l.local_addr().map_err(|e| e.to_string())?.port(), Arc::new(AtomicBool::new(false)));
    *now = Some(Server { port, stop: stop.clone() });
    std::thread::spawn(move || for c in l.incoming() {
        if stop.load(SeqCst) { break; }
        let Ok(mut c) = c else { continue };
        if !c.peer_addr().is_ok_and(|a| near(a.ip())) || BUSY.load(SeqCst) >= 24 { continue; }
        BUSY.fetch_add(1, SeqCst);
        let (gate, app) = (gate.clone(), app.clone());
        std::thread::spawn(move || { serve(&gate, Some(&app), &mut c); BUSY.fetch_sub(1, SeqCst); });
    });
    Ok(())
}

fn link() -> Result<Link, String> {
    let Some(port) = workspace::lock(&SERVER).as_ref().map(|s| s.port) else { return Ok(Link { on: false, url: None, connected: false }) };
    let ip = address().ok_or("This PC is not in a home network right now. Connect it to the same Wi-Fi as your phone.")?;
    let connected = workspace::lock(&SEEN).is_some_and(|t| t.elapsed() < Duration::from_secs(30));
    Ok(Link { on: true, url: Some(format!("http://{ip}:{port}/#k={}", URL_SAFE_NO_PAD.encode(key(false)?))), connected })
}

/// Switches the phone page on or off. `fresh` makes a new key, so phones that were connected are out.
#[tauri::command]
pub async fn phone_set(app: AppHandle, on: bool, fresh: bool) -> Result<Link, String> {
    blocking(move || { if on { start(app, fresh)?; } else { halt(); *workspace::lock(&SEEN) = None; } link() }).await
}
#[tauri::command]
pub async fn phone_link() -> Result<Link, String> { blocking(link).await }
/// The window's answer to a question from a phone.
#[tauri::command]
pub fn phone_answer(id: u64, answer: Value) { if let Some(tx) = workspace::lock(&ASKED).as_mut().and_then(|m| m.remove(&id)) { let _ = tx.send(answer); } }

#[cfg(test)]
mod tests {
    use super::*;

    fn sealed(g: &Gate, v: Value) -> Vec<u8> { g.seal(&v) }
    fn read(g: &Gate, b: &[u8]) -> Value { let (n, t) = b.split_at(24); serde_json::from_slice(&XSalsa20Poly1305::new(&g.key.into()).decrypt(&<[u8; 24]>::try_from(n).unwrap().into(), t).unwrap()).unwrap() }

    #[test]
    fn only_our_key_opens_and_nothing_works_twice() {
        let g = Gate::new([7; 32]);
        let ask = |n: u64, s: &str| json!({ "c": "p", "n": n, "s": s, "q": "hi" });
        // A phone first learns this start's number.
        assert_eq!(read(&g, &g.answer(&sealed(&g, ask(1, "")), Ok).unwrap())["again"], true);
        let good = sealed(&g, ask(2, &g.start));
        assert_eq!(read(&g, &g.answer(&good, Ok).unwrap()), json!({ "n": 2, "a": "hi" }));
        assert!(g.answer(&good, |_| panic!("played back")).is_none());
        assert!(g.answer(&sealed(&Gate::new([8; 32]), ask(9, &g.start)), Ok).is_none());
        let mut bent = sealed(&g, ask(3, &g.start)); *bent.last_mut().unwrap() ^= 1;
        assert!(g.answer(&bent, Ok).is_none() && g.answer(b"short", Ok).is_none());
        // After a restart the old number is no good.
        assert_eq!(read(&g, &Gate { key: [7; 32], ..Gate::new([7; 32]) }.answer(&sealed(&g, ask(4, &g.start)), |_| panic!("old start")).unwrap())["again"], true);
        assert_eq!(read(&g, &g.answer(&sealed(&g, ask(5, &g.start)), |_| Err("no".into())).unwrap())["e"], "no");
    }

    #[test]
    fn strangers_are_far() { for (ip, ok) in [("192.168.1.5", true), ("10.0.0.2", true), ("172.16.3.4", true), ("127.0.0.1", true), ("8.8.8.8", false), ("2001:db8::1", false)] { assert_eq!(near(ip.parse().unwrap()), ok, "{ip}"); } }

    #[test]
    fn speaks_http() {
        let (l, g) = (TcpListener::bind("127.0.0.1:0").unwrap(), Gate::new([3; 32]));
        let to = l.local_addr().unwrap();
        let ask = |req: Vec<u8>, slow: Duration| { let mut c = TcpStream::connect(to).unwrap(); c.write_all(&req).unwrap(); std::thread::scope(|t| { t.spawn(|| { let mut s = l.accept().unwrap().0; serve(&g, None, &mut s); }); std::thread::sleep(slow); let mut out = vec![]; c.read_to_end(&mut out).unwrap(); out }) };
        let go = |req| ask(req, Duration::ZERO);
        let page = String::from_utf8_lossy(&go(b"GET /?x HTTP/1.1\r\nHost: a\r\n\r\n".to_vec())).into_owned();
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("Content-Security-Policy") && page.contains("Conjunct"));
        assert!(String::from_utf8_lossy(&go(b"GET /logos/claude.svg HTTP/1.1\r\n\r\n".to_vec())).contains("<svg") && String::from_utf8_lossy(&go(b"GET /logos/../x HTTP/1.1\r\n\r\n".to_vec())).starts_with("HTTP/1.1 404") && go(b"GET /ping HTTP/1.1\r\n\r\n".to_vec()).ends_with(b"1"));
        assert!(String::from_utf8_lossy(&go(b"GET /../secret HTTP/1.1\r\n\r\n".to_vec())).starts_with("HTTP/1.1 404"));
        let b = g.seal(&json!({ "c": "p", "n": 1, "s": g.start, "q": 5 }));
        let mut req = format!("POST /api HTTP/1.1\r\nContent-Length: {}\r\n\r\n", b.len()).into_bytes(); req.extend(&b);
        let out = go(req); let at = out.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        assert_eq!(read(&g, &out[at..]), json!({ "n": 1, "a": 5 }));
        assert!(String::from_utf8_lossy(&go(b"POST /api HTTP/1.1\r\nContent-Length: 30\r\n\r\n012345678901234567890123456789".to_vec())).starts_with("HTTP/1.1 403"));
        // Something left unread and a phone that is slow to listen: the answer still arrives whole.
        let mut long = b"GET /ping HTTP/1.1\r\n\r\n".to_vec(); long.resize(40_000, b' ');
        let t = Instant::now();
        assert!(ask(long, Duration::from_millis(400)).ends_with(b"1"));
        // A phone that never hangs up doesn't hold a place for long.
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
    }
}
