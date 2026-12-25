//! Serves HTML artifacts to the preview frame at http://vcpreview.localhost/<id>/<version>.
//! The page gets its own origin and policy: its scripts run, but it reaches neither the app, the disk nor the internet.
use tauri::http::{header, Request, Response, StatusCode};

/// Keep the first part the same as PAGE_CSP in src/chat/ArtifactPreview.tsx.
const CSP: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; form-action 'none'; base-uri 'none'; sandbox allow-scripts";

fn target(path: &str) -> Option<(&str, u64)> {
    let (id, version) = path.trim_start_matches('/').split_once('/')?;
    let ok = !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then_some(())?;
    Some((id, version.parse().ok()?))
}

fn reply(status: StatusCode, body: String) -> Response<Vec<u8>> {
    Response::builder().status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "no-store")
        .body(body.into_bytes()).expect("fixed headers are valid")
}

/// `label` is the webview asking: only the app's own window may, never a page in the built-in browser.
pub async fn serve(label: String, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let missing = || reply(StatusCode::NOT_FOUND, "<p>This artifact is not available.</p>".into());
    let Some((id, version)) = target(req.uri().path()).filter(|_| label == "main") else { return missing() };
    match crate::artifacts::artifact_versions(id.to_string()).await {
        Ok(l) => l.into_iter().find(|a| a.version as u64 == version).map_or_else(missing, |a| reply(StatusCode::OK, a.content)),
        Err(_) => missing(),
    }
}

/// Ports on this PC that accept a connection, in the order given.
#[tauri::command]
pub async fn local_sites(ports: Vec<u16>) -> Result<Vec<u16>, String> {
    let checks: Vec<_> = ports.into_iter().take(40).map(|p| tauri::async_runtime::spawn(async move {
        // Dev servers listen on IPv4 or IPv6 depending on the tool.
        for host in ["127.0.0.1", "::1"] {
            let c = tokio::net::TcpStream::connect((host, p));
            if matches!(tokio::time::timeout(std::time::Duration::from_millis(400), c).await, Ok(Ok(_))) { return Some(p); }
        }
        None
    })).collect();
    let mut open = vec![];
    for c in checks { if let Ok(Some(p)) = c.await { open.push(p); } }
    Ok(open)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_plain_ids_and_versions() {
        assert_eq!(target("/a1-b_2/3"), Some(("a1-b_2", 3)));
        for bad in ["", "/", "/a", "/a/", "/a/x", "//1", "/../1", "/a%2f/1", "/a/1/2"] { assert_eq!(target(bad), None, "{bad}"); }
    }
    #[test]
    fn finds_only_listening_ports() {
        let a = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let shut = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let up = a.local_addr().unwrap().port();
        assert_eq!(tauri::async_runtime::block_on(local_sites(vec![shut, up])).unwrap(), vec![up]);
    }
    #[test]
    fn pages_are_sandboxed() {
        let r = reply(StatusCode::OK, "<h1>hi</h1>".into());
        let csp = r.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
        assert!(csp.contains("default-src 'none'") && csp.ends_with("sandbox allow-scripts") && !csp.contains("allow-same-origin"));
    }
}
