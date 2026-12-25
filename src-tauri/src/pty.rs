//! Terminals: PowerShell in a pseudo console.
use crate::workspace::{blocking, check_in_project, lock};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
struct PtyEvent {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit: Option<u32>,
}

struct Pty {
    master: Box<dyn MasterPty + Send>,
    input: mpsc::Sender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

static OPEN: Mutex<Option<HashMap<String, Pty>>> = Mutex::new(None);
const GONE: &str = "This terminal has ended. Open a new one.";

fn with<T>(f: impl FnOnce(&mut HashMap<String, Pty>) -> T) -> T {
    f(lock(&OPEN).get_or_insert_with(HashMap::new))
}

/// Joins characters that were split between two reads.
#[derive(Default)]
struct Utf8(Vec<u8>);

impl Utf8 {
    fn push(&mut self, bytes: &[u8]) -> String {
        self.0.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.0) {
                Ok(s) => {
                    out.push_str(s);
                    self.0.clear();
                    return out;
                }
                Err(e) => {
                    let ok = e.valid_up_to();
                    out.push_str(&String::from_utf8_lossy(&self.0[..ok]));
                    match e.error_len() {
                        Some(n) => {
                            out.push('\u{fffd}');
                            self.0.drain(..ok + n);
                        }
                        None => {
                            self.0.drain(..ok);
                            return out;
                        }
                    }
                }
            }
        }
    }
}

const ASK_CURSOR: &str = "\x1b[6n";

fn open(cwd: &Path, cols: u16, rows: u16, emit: impl Fn(PtyEvent) + Send + 'static) -> Result<String, String> {
    let fail = |e: &dyn std::fmt::Display| format!("Couldn't start the terminal: {e}");
    let size = PtySize { rows: rows.clamp(2, 1000), cols: cols.clamp(2, 1000), pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(|e| fail(&e))?;
    let mut cmd = CommandBuilder::new("powershell.exe");
    cmd.arg("-NoLogo");
    cmd.cwd(cwd);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| fail(&e))?;
    drop(pair.slave);
    let killer = child.clone_killer();
    let io = pair.master.try_clone_reader().and_then(|r| pair.master.take_writer().map(|w| (r, w)));
    let (mut reader, mut writer) = match io {
        Ok(io) => io,
        Err(e) => {
            let _ = child.kill();
            return Err(fail(&e));
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    let (input, typed) = mpsc::channel::<Vec<u8>>();
    let replies = input.clone();
    with(|m| m.insert(id.clone(), Pty { master: pair.master, input, killer }));

    std::thread::spawn(move || {
        while let Ok(b) = typed.recv() {
            if writer.write_all(&b).and_then(|_| writer.flush()).is_err() {
                break;
            }
        }
    });
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let code = Arc::new(Mutex::new(0));
    let (waiter_code, waiter_id) = (code.clone(), id.clone());
    std::thread::spawn(move || {
        let c = child.wait().map(|s| s.exit_code()).unwrap_or(1);
        *lock(&waiter_code) = c;
        // Let the last output through, then close the console; that ends the reader and any leftover programs.
        std::thread::sleep(Duration::from_millis(150));
        let gone = with(|m| m.remove(&waiter_id));
        drop(gone);
    });
    let name = id.clone();
    std::thread::spawn(move || {
        let mut utf8 = Utf8::default();
        let mut replies = Some(replies);
        while let Ok(mut chunk) = rx.recv() {
            let start = Instant::now();
            while chunk.len() < 64 * 1024 {
                match rx.recv_timeout(Duration::from_millis(12).saturating_sub(start.elapsed())) {
                    Ok(more) => chunk.extend(more),
                    Err(_) => break,
                }
            }
            let mut text = utf8.push(&chunk);
            // Windows asks where the cursor is before it shows anything; answer even if no screen is attached yet.
            if replies.is_some() && text.contains(ASK_CURSOR) {
                text = text.replacen(ASK_CURSOR, "", 1);
                if let Some(r) = replies.take() {
                    let _ = r.send(b"\x1b[1;1R".to_vec());
                }
            }
            if !text.is_empty() {
                emit(PtyEvent { id: name.clone(), data: Some(text), exit: None });
            }
        }
        let exit = *lock(&code);
        emit(PtyEvent { id: name, data: None, exit: Some(exit) });
    });
    Ok(id)
}

#[tauri::command]
pub async fn pty_open(app: AppHandle, cwd: String, cols: u16, rows: u16) -> Result<String, String> {
    blocking(move || {
        let dir = check_in_project(Path::new(&cwd))?;
        if !dir.is_dir() {
            return Err(format!("{cwd} is not a folder."));
        }
        open(&dir, cols, rows, move |e| drop(app.emit("vc:pty", e)))
    })
    .await
}

/// Not async on purpose: it only queues the keys, and running in order keeps fast typing in order.
#[tauri::command]
pub fn pty_write(id: String, data: String) -> Result<(), String> {
    with(|m| m.get(&id).and_then(|p| p.input.send(data.into_bytes()).ok())).ok_or_else(|| GONE.into())
}

#[tauri::command]
pub async fn pty_resize(id: String, cols: u16, rows: u16) -> Result<(), String> {
    blocking(move || {
        with(|m| {
            let p = m.get(&id).ok_or(GONE)?;
            p.master.resize(PtySize { rows: rows.clamp(2, 1000), cols: cols.clamp(2, 1000), pixel_width: 0, pixel_height: 0 }).map_err(|e| format!("Couldn't resize the terminal: {e}"))
        })
    })
    .await
}

/// Ends the shell; the usual exit event follows.
#[tauri::command]
pub async fn pty_close(id: String) -> Result<(), String> {
    blocking(move || {
        with(|m| m.get_mut(&id).map(|p| drop(p.killer.kill())));
        Ok(())
    })
    .await
}

/// End every terminal. Call when the app exits.
pub fn kill_all() {
    let all: Vec<Pty> = with(|m| m.drain().map(|(_, p)| p).collect());
    if all.is_empty() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for mut p in all {
            let _ = p.killer.kill();
            drop(p); // closing the console also ends programs started from the shell
        }
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_secs(2));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    #[test]
    fn split_characters_are_joined() {
        let mut u = Utf8::default();
        let mut out = String::new();
        for b in "a😀é漢".as_bytes() {
            out += &u.push(&[*b]);
        }
        assert_eq!(out, "a😀é漢");
        assert_eq!(u.push(b"x\xffy"), "x\u{fffd}y");
    }

    #[test]
    fn echo_and_exit() {
        let t = Temp::new();
        let (tx, rx) = mpsc::channel();
        let id = open(&t.0, 100, 30, move |e| drop(tx.send(e))).unwrap();
        let wait = |want: &str| {
            let (mut seen, start) = (String::new(), Instant::now());
            while !seen.contains(want) {
                let e: PtyEvent = rx.recv_timeout(Duration::from_secs(40).saturating_sub(start.elapsed())).unwrap_or_else(|_| panic!("no {want:?} in {seen:?}"));
                seen += &e.data.unwrap_or_default();
            }
        };
        wait("PS ");
        pty_write(id.clone(), "Write-Output ('caf' + [char]0xE9 + (40+2))\r".into()).unwrap();
        wait("café42");
        pty_write(id.clone(), "exit 7\r".into()).unwrap();
        let code = loop {
            let e = rx.recv_timeout(Duration::from_secs(20)).unwrap();
            if e.exit.is_some() {
                break e.exit;
            }
        };
        assert_eq!(code, Some(7));
        assert!(pty_write(id, "x".into()).is_err());
    }
}
