//! What happens when an AI asks to do something: blocked, asked, or allowed.
//! When in doubt the answer is "ask". Deny and ask rules match generously, allow rules strictly.
use crate::store::{Access, Capabilities, Effect, PermissionRule, RuleKind, Space};
use crate::workspace::plain;
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Verdict {
    Allow,
    Reject,
    AskUser,
}

/// One request, reduced to what rules look at.
#[derive(Debug, Default)]
pub struct Request {
    pub name: String,
    /// A script that goes online by itself.
    fetches: bool,
    kind: String,
    pub command: Option<String>,
    /// The command runs somewhere else than in the project.
    away: bool,
    paths: Vec<String>,
    urls: Vec<String>,
    web: bool,
}

const PATH_KEYS: [&str; 17] = [
    "path",
    "filepath",
    "absolutepath",
    "targetfile",
    "file",
    "filename",
    "destination",
    "newpath",
    "oldpath",
    "source",
    "target",
    "notebookpath",
    "directory",
    "dir",
    "folder",
    "dirpath",
    "parentdir",
];

/// `call` is the engine's own description of the tool call.
pub fn read(call: &Value) -> Request {
    let s = |k: &str| call[k].as_str().unwrap_or_default().trim().to_owned();
    let mut r = Request { name: s("name"), kind: s("kind").to_lowercase(), ..Default::default() };
    let mut dirs = vec![];
    for input in [&call["rawInput"], &call["args"]] {
        gather(input, &mut r, &mut dirs, 0);
    }
    let low = r.name.to_lowercase();
    if r.command.is_none() && (r.kind == "execute" || matches!(low.as_str(), "bash" | "shell" | "run_command")) {
        r.command = Some(s("title"));
    }
    if r.command.is_some() {
        // For commands these are folders, not files.
        r.paths.clear();
    } else {
        let l = |v: &Value| v["path"].as_str().map(str::to_owned);
        r.paths.extend(call["locations"].as_array().into_iter().flatten().filter_map(l));
        r.paths.extend(call["content"].as_array().into_iter().flatten().filter_map(l));
    }
    r.paths.sort();
    r.paths.dedup();
    r.urls.sort();
    r.urls.dedup();
    r.web = r.kind == "fetch" || ["web", "url", "browser", "fetch"].iter().any(|w| low.contains(w));
    r.away = !dirs.is_empty();
    r.fetches = call["rawInput"]["code"].as_str().is_some_and(|c| c.contains("fetch"));
    r.paths.extend(dirs.into_iter().filter(|_| r.command.is_some()));
    r
}

fn gather(v: &Value, r: &mut Request, dirs: &mut Vec<String>, depth: u8) {
    match v {
        Value::Object(m) if depth < 6 => {
            for (k, x) in m {
                let key = k.to_lowercase().replace(['_', '-'], "");
                match x.as_str() {
                    Some(t) if matches!(key.as_str(), "command" | "commandline" | "cmd" | "script") => r.command = Some(t.to_owned()),
                    Some(t) if matches!(key.as_str(), "cwd" | "workdir" | "workingdirectory") => dirs.extend(Some(t.to_owned()).filter(|t| !t.is_empty())),
                    Some(t) if matches!(key.as_str(), "url" | "uri" | "href") => r.urls.push(t.to_owned()),
                    Some(t) if PATH_KEYS.contains(&key.as_str()) => r.paths.push(t.to_owned()),
                    Some(t) if matches!(key.as_str(), "patch" | "patchtext" | "input" | "diff") => r.paths.extend(patched(t)),
                    Some(_) => {}
                    None => gather(x, r, dirs, depth + 1),
                }
            }
        }
        Value::Array(l) if depth < 6 => l.iter().for_each(|x| gather(x, r, dirs, depth + 1)),
        _ => {}
    }
}

/// Files named inside a patch.
fn patched(text: &str) -> Vec<String> {
    const MARKS: [&str; 6] = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: ", "+++ ", "--- "];
    text.lines().filter_map(|l| MARKS.iter().find_map(|m| l.strip_prefix(m)).map(|p| p.trim().to_owned())).filter(|p| p != "/dev/null").collect()
}

/// Everything a decision depends on.
#[derive(Clone, Copy)]
pub struct Case<'a> {
    pub space: Space,
    pub access: Access,
    pub caps: Capabilities,
    pub rules: &'a [PermissionRule],
    /// The project the chat belongs to; rules may be limited to one.
    pub project: Option<&'a str>,
    /// The folder the AI works in: the project or its separate copy.
    pub root: &'a Path,
}

pub fn verdict(c: &Case, r: &Request) -> Verdict {
    if (r.web && !c.caps.web_search) || (r.name == "execute" && !c.caps.web_search && r.fetches) || (!c.caps.mcp && r.name.to_lowercase().starts_with("mcp")) {
        return Verdict::Reject;
    }
    if c.space == Space::Chat || c.access == Access::Read {
        return Verdict::Reject;
    }
    let on = |e: Effect| c.rules.iter().filter(move |x| x.effect == e && x.project.as_deref().is_none_or(|p| c.project.is_some_and(|q| same_folder(p, q))));
    if on(Effect::Deny).any(|x| caught(x, r, c.root)) {
        return Verdict::Reject;
    }
    if on(Effect::Ask).any(|x| caught(x, r, c.root)) {
        return Verdict::AskUser;
    }
    if on(Effect::Allow).any(|x| permitted(x, r, c.root)) {
        return Verdict::Allow;
    }
    match c.access {
        Access::Full => Verdict::Allow,
        Access::Edits if plain_edit(r, c.root).is_some() => Verdict::Allow,
        _ => Verdict::AskUser,
    }
}

fn same_folder(a: &str, b: &str) -> bool {
    let n = |s: &str| s.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    n(a) == n(b)
}

/// The rule "Always allow" would save. None when a narrow and safe one can't be made.
pub fn suggest(r: &Request, root: &Path, project: Option<&str>) -> Option<PermissionRule> {
    if r.name.eq_ignore_ascii_case("external_directory") {
        return None;
    }
    let (kind, pattern) = if let Some(c) = &r.command {
        let c = c.trim();
        (RuleKind::Command, Some(c.to_owned()).filter(|c| !c.contains('*') && in_place(r, root) && simple(c) && !risky(c))?)
    } else if let Some(rels) = plain_edit(r, root) {
        let [one] = rels.as_slice() else { return None };
        (RuleKind::Edit, one.clone())
    } else if r.web {
        let [one] = r.urls.as_slice() else { return None };
        (RuleKind::Web, host(one)?)
    } else if matches!(r.kind.as_str(), "" | "other") && !r.name.is_empty() && !r.name.contains('*') && r.paths.is_empty() {
        (RuleKind::Tool, r.name.clone())
    } else {
        return None;
    };
    let rule = PermissionRule { id: String::new(), effect: Effect::Allow, kind, pattern, project: Some(project?.to_owned()) };
    // Never offer something that would not work or is refused when saved.
    (rule.problem().is_none() && permitted(&rule, r, root)).then_some(rule)
}

// ---------- rules ----------

/// Deny and ask: any way of reading the request counts.
fn caught(x: &PermissionRule, r: &Request, root: &Path) -> bool {
    let p = x.pattern.trim();
    match x.kind {
        RuleKind::Command => r.command.as_deref().is_some_and(|c| parts(c).iter().any(|c| command_like(p, c))),
        RuleKind::Edit => r.command.is_none() && !r.web && !matches!(r.kind.as_str(), "read" | "search" | "think") && r.paths.iter().any(|f| edit_like(p, f, root)),
        RuleKind::Web => {
            let p = site(p);
            let under = |h: &str| wild(&p, h, false) || h.ends_with(&format!(".{p}"));
            (r.web || !r.urls.is_empty()) && (p == "*" || r.urls.iter().any(|u| host(u).is_none_or(|h| under(&h))))
        }
        RuleKind::Tool => wild(&p.to_lowercase(), &r.name.to_lowercase(), false),
    }
}

/// Allow: the whole request must be exactly what the rule describes.
fn permitted(x: &PermissionRule, r: &Request, root: &Path) -> bool {
    let p = x.pattern.trim();
    if x.problem().is_some() {
        return false;
    }
    match x.kind {
        RuleKind::Command => r.command.as_deref().map(str::trim).is_some_and(|c| simple(c) && in_place(r, root) && wild(p, c, false)),
        RuleKind::Edit => plain_edit(r, root).is_some_and(|l| l.iter().all(|f| wild(&p.to_lowercase(), &f.to_lowercase(), true))),
        RuleKind::Web => {
            let p = site(p);
            r.command.is_none() && r.web && (p == "*" || (!r.urls.is_empty() && r.urls.iter().all(|u| host(u).is_some_and(|h| wild(&p, &h, false)))))
        }
        // A tool rule must not become a way around the command, file and site rules.
        RuleKind::Tool => r.command.is_none() && !r.web && matches!(r.kind.as_str(), "" | "other") && !r.name.is_empty() && wild(p, &r.name, false),
    }
}

/// `*` matches anything. In paths it stops at "/", `**` does not, and `**/` may match nothing.
fn wild(pattern: &str, text: &str, path: bool) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    // reach[j]: the pattern so far can match the first j characters.
    let mut reach = vec![false; t.len() + 1];
    reach[0] = true;
    let mut i = 0;
    while i < p.len() {
        let mut next = vec![false; t.len() + 1];
        if p[i] != '*' {
            for j in 0..t.len() {
                next[j + 1] = reach[j] && t[j] == p[i];
            }
            i += 1;
        } else {
            let mut n = 1;
            while p.get(i + n) == Some(&'*') {
                n += 1;
            }
            let deep = !path || n > 1;
            let folders = path && n > 1 && p.get(i + n) == Some(&'/');
            let mut open = false;
            for j in 0..=t.len() {
                if j > 0 && !deep && t[j - 1] == '/' {
                    open = false;
                }
                open |= reach[j];
                next[j] = if folders { reach[j] || (open && j > 0 && t[j - 1] == '/') } else { open };
            }
            i += n + folders as usize;
        }
        reach = next;
    }
    reach[t.len()]
}

// ---------- commands ----------

const SHELLS: [&str; 14] = ["cmd", "command", "powershell", "pwsh", "bash", "sh", "zsh", "dash", "ksh", "fish", "wsl", "busybox", "invoke-expression", "iex"];
/// These run the rest of the line as another command.
const RUNNERS: [&str; 18] = ["start", "start-process", "saps", "call", "env", "xargs", "sudo", "gsudo", "runas", "eval", "exec", "source", ".", "nohup", "time", "invoke-command", "icm", "forfiles"];

/// "C:\bin\Git.exe" -> "git"
fn program(word: &str) -> String {
    let w = word.trim_matches(['"', '\'']).to_lowercase();
    let w = w.rsplit(['/', '\\']).next().unwrap_or_default().trim_start_matches('@');
    [".exe", ".cmd", ".bat", ".com", ".ps1"].iter().find_map(|e| w.strip_suffix(e)).unwrap_or(w).to_owned()
}

/// One plain program call: nothing chained, piped, redirected, substituted or handed to another shell.
fn simple(c: &str) -> bool {
    let odd = |ch: char| ch.is_control() || ";|&<>`$(){}%^!\u{2028}\u{2029}\u{201c}\u{201d}\u{201e}\u{2018}\u{2019}\u{201a}\u{201b}".contains(ch);
    if c.is_empty() || c.chars().any(odd) {
        return false;
    }
    let words: Vec<String> = c.split_whitespace().map(program).collect();
    let nested = words.iter().any(|w| SHELLS.contains(&w.as_str()) || matches!(w.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir"));
    // "FOO=1 program" and a quoted program name hide what really runs.
    let first = c.split_whitespace().next().unwrap_or_default();
    !nested && !RUNNERS.contains(&words[0].as_str()) && !first.contains(['=', '"', '\''])
}

/// Too much to allow for good with one click.
fn risky(c: &str) -> bool {
    let words: Vec<String> = c.split_whitespace().map(program).collect();
    let has = |l: &[&str]| words.iter().any(|w| l.contains(&w.as_str()));
    let first = words.first().map_or("", String::as_str);
    if has(&["rm", "del", "erase", "rd", "rmdir", "ri", "remove-item", "unlink", "shred", "format", "diskpart", "mkfs", "dd", "-delete", "rimraf", "trash", "clear-content", "reg", "taskkill", "shutdown"]) {
        return true;
    }
    if first == "git" && has(&["push", "clean", "reset", "-c", "config"]) {
        return true;
    }
    if has(&["install", "i", "add", "ci", "update", "upgrade", "uninstall", "remove", "publish", "dlx", "npx", "bunx", "pnpx", "uvx", "pipx", "x", "msiexec", "winget", "choco", "scoop", "setup", "installer", "create", "init"]) && first != "git" {
        return true;
    }
    let runs_code = ["python", "py", "node", "bun", "deno", "ruby", "perl", "php", "lua", "osascript", "wscript", "cscript", "mshta", "rundll32"].iter().any(|p| first.strip_prefix(p).is_some_and(|rest| rest.chars().all(|c| c.is_ascii_digit() || c == '.' || c == 'w')));
    let inline = |w: &String| w == "-" || w == "eval" || w.starts_with("--eval") || w.starts_with("--print") || (w.starts_with('-') && !w.starts_with("--") && w.contains(['c', 'e', 'p', 'r']));
    runs_code && (words.len() == 1 || words.iter().skip(1).any(inline)) || matches!(first, "wscript" | "cscript" | "mshta" | "rundll32" | "osascript")
}

/// Every command hidden in a line, for deny and ask rules. Quotes are ignored on purpose: better one question too many.
fn parts(c: &str) -> Vec<String> {
    let mut out = vec![c.trim().to_owned()];
    // Escape characters can be used to split a word: g^it, r`m, "de"l
    let bare = c.replace(['^', '"', '\''], "");
    for text in [c.to_owned(), bare.clone(), bare.replace('`', "")] {
        for piece in text.split([';', '|', '&', '<', '>', '`', '$', '(', ')', '{', '}', '\n', '\r', '\u{2028}', '\u{2029}', '\u{85}']) {
            let words: Vec<&str> = piece.split_whitespace().collect();
            let at = words.iter().position(|w| !w.contains('=') || w.starts_with('-')).unwrap_or(words.len());
            let Some(first) = words.get(at) else { continue };
            let from = |i: usize| [words[i..].join(" "), format!("{} {}", program(words[i]), words[i + 1..].join(" ")).trim().to_owned()];
            out.extend(from(at));
            let name = program(first);
            if SHELLS.contains(&name.as_str()) || RUNNERS.contains(&name.as_str()) {
                // Whatever follows may be the command that really runs.
                out.extend((at + 1..words.len().min(at + 300)).flat_map(from));
            }
        }
    }
    out.retain(|p| !p.is_empty());
    out.sort();
    out.dedup();
    out
}

fn command_like(pattern: &str, c: &str) -> bool {
    let n = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let (p, c) = (n(pattern), n(c));
    // "git push *" also means a bare "git push".
    wild(&p, &c, false) || p.strip_suffix(" *").is_some_and(|p| wild(p, &c, false))
}

fn in_place(r: &Request, root: &Path) -> bool {
    !r.away || r.paths.iter().all(|d| inside(d, root).is_some())
}

// ---------- files ----------

/// The project-relative names ('/' between folders) if this only edits ordinary files inside the project.
fn plain_edit(r: &Request, root: &Path) -> Option<Vec<String>> {
    if r.kind != "edit" || r.name.eq_ignore_ascii_case("external_directory") || r.command.is_some() || r.web || !r.urls.is_empty() || r.paths.is_empty() {
        return None;
    }
    let mut l = r.paths.iter().map(|p| inside(p, root).filter(|rel| !rel.is_empty() && !guarded(rel))).collect::<Option<Vec<_>>>()?;
    l.sort();
    l.dedup();
    Some(l)
}

/// Where a path really ends up, following "..", links and junctions; None when that is outside the project or unclear.
fn inside(path: &str, root: &Path) -> Option<String> {
    let root = plain(&root.canonicalize().ok()?);
    let path = path.strip_prefix("file:///").unwrap_or(path).replace('/', "\\");
    if path.is_empty() || path.starts_with("\\\\") || path.chars().any(char::is_control) || path.contains(['*', '?', '"', '<', '>', '|', '%', '~']) && !Path::new(&path).is_absolute() {
        return None;
    }
    let mut full = PathBuf::new();
    for c in root.join(&path).components() {
        match c {
            Component::ParentDir => {
                if !full.pop() {
                    return None;
                }
            }
            Component::CurDir => {}
            Component::Normal(n) => {
                let n = n.to_str()?;
                // Windows drops trailing dots and spaces, and ":" names a hidden stream of another file.
                if n.ends_with(['.', ' ']) || n.contains(':') {
                    return None;
                }
                full.push(n);
            }
            c => full.push(c),
        }
    }
    if !full.is_absolute() {
        return None;
    }
    // The deepest part that exists says where links lead; the rest is new.
    let mut have = full.as_path();
    while std::fs::symlink_metadata(have).is_err() {
        have = have.parent()?;
    }
    let real = plain(&have.canonicalize().ok()?).join(full.strip_prefix(have).ok()?);
    let low = |p: &Path| p.components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect::<Vec<_>>();
    let (a, b) = (low(&real), low(&root));
    a.starts_with(&b).then(|| real.components().skip(b.len()).map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
}

/// Files that hold secrets or decide what AIs and tools may do. These always ask.
fn guarded(rel: &str) -> bool {
    const FOLDERS: [&str; 13] = [".git", ".vscode", ".claude", ".opencode", ".gemini", ".antigravity", ".agents", ".agent", ".cursor", ".husky", ".ssh", ".aws", ".gnupg"];
    const FILES: [&str; 17] = ["agents.md", "claude.md", "claude.local.md", "gemini.md", "opencode.json", "opencode.jsonc", "mcp.json", ".mcp.json", ".gitmodules", ".gitconfig", ".npmrc", ".netrc", ".pypirc", ".cursorrules", "auth.json", "credentials.json", "credentials"];
    const KEYS: [&str; 10] = [".pem", ".key", ".pfx", ".p12", ".ppk", ".jks", ".keystore", ".kdbx", ".asc", ".gpg"];
    let low = rel.to_lowercase();
    let file = low.rsplit('/').next().unwrap_or_default();
    low.split('/').any(|p| FOLDERS.contains(&p) || p.starts_with(".env")) || FILES.contains(&file) || KEYS.iter().any(|k| file.ends_with(k)) || ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"].iter().any(|k| file.starts_with(k))
}

/// For deny and ask rules: a folder covers what is in it, a bare name matches at any depth.
fn edit_like(pattern: &str, file: &str, root: &Path) -> bool {
    let n = |s: &str| s.replace('\\', "/").to_lowercase();
    let p = n(pattern);
    let p = p.trim_start_matches("./").trim_end_matches('/');
    let mut names = vec![n(file)];
    names.extend(inside(file, root).map(|r| n(&r)));
    let base = n(&plain(root).to_string_lossy());
    if let Some(r) = names[0].strip_prefix(&format!("{}/", base.trim_end_matches('/'))) {
        names.push(r.to_owned());
    }
    names.iter().any(|f| {
        let f = f.trim_start_matches("./");
        wild(p, f, true) || wild(&format!("{p}/**"), f, true) || (!p.contains('/') && f.split('/').any(|part| wild(p, part.trim_end_matches(['.', ' ']), true)))
    })
}

// ---------- sites ----------

fn site(p: &str) -> String {
    let p = p.trim().to_lowercase();
    let p = p.split_once("://").map_or(p.as_str(), |x| x.1);
    p.split(['/', '?', '#']).next().unwrap_or_default().trim_end_matches('.').to_owned()
}

fn host(url: &str) -> Option<String> {
    let u = tauri::Url::parse(url.trim()).or_else(|_| tauri::Url::parse(&format!("https://{}", url.trim()))).ok()?;
    matches!(u.scheme(), "http" | "https").then(|| u.host_str().map(|h| h.trim_end_matches('.').to_lowercase()))?.filter(|h| !h.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rule(effect: Effect, kind: RuleKind, pattern: &str) -> PermissionRule {
        PermissionRule { id: "r".into(), effect, kind, pattern: pattern.into(), project: None }
    }
    fn cmd(c: &str) -> Request {
        read(&json!({"name":"shell","kind":"execute","title":c,"rawInput":{"command":c}}))
    }
    fn edit(p: &str) -> Request {
        read(&json!({"name":"write","kind":"edit","title":p,"rawInput":{"path":p,"content":"x"},"locations":[{"path":p}]}))
    }
    fn web(u: &str) -> Request {
        read(&json!({"name":"webfetch","kind":"fetch","rawInput":{"url":u}}))
    }
    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Folder {
            let p = std::env::temp_dir().join(format!("vc-rules-{}", crate::store::new_id()));
            std::fs::create_dir_all(p.join("proj/src")).unwrap();
            std::fs::create_dir_all(p.join("out")).unwrap();
            std::fs::write(p.join("proj/src/a.txt"), "a").unwrap();
            Folder(p)
        }
        fn root(&self) -> PathBuf {
            self.0.join("proj")
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn decide(root: &Path, access: Access, rules: &[PermissionRule], r: &Request) -> Verdict {
        verdict(&Case { space: Space::Code, access, caps: Capabilities::default(), rules, project: Some("E:\\Work\\App"), root }, r)
    }

    #[test]
    fn wildcards() {
        for (p, t, path, want) in [("npm run *", "npm run build", false, true), ("npm run *", "npm runx", false, false), ("*", "", false, true), ("a*b*c", "aXbbYc", false, true), ("a*b*c", "aXc", false, false), ("src/*", "src/a", true, true), ("src/*", "src/a/b", true, false), ("src/**", "src/a/b", true, true), ("**/a.rs", "a.rs", true, true), ("**/a.rs", "x/y/a.rs", true, true), ("**/a.rs", "xa.rs", true, false), ("src/**/*.ts", "src/a.ts", true, true), ("src/**/*.ts", "src/q/r/a.ts", true, true), ("é*", "éa", false, true)] {
            assert_eq!(wild(p, t, path), want, "{p} {t}");
        }
    }

    #[test]
    fn mode_table() {
        let f = Folder::new();
        let root = f.root();
        let (e, c, w) = (edit("src/a.txt"), cmd("npm test"), web("https://example.com/x"));
        let odd = read(&json!({"name":"something","kind":"weird"}));
        let delete = read(&json!({"name":"rm","kind":"delete","rawInput":{"path":"src/a.txt"}}));
        use Verdict::*;
        for (access, want) in [(Access::Read, [Reject; 5]), (Access::Ask, [AskUser; 5]), (Access::Edits, [Allow, AskUser, AskUser, AskUser, AskUser]), (Access::Full, [Allow; 5])] {
            assert_eq!([&e, &c, &w, &odd, &delete].map(|r| decide(&root, access, &[], r)), want, "{access:?}");
        }
    }

    #[test]
    fn order_of_rules() {
        let f = Folder::new();
        let root = f.root();
        let (d, a, y) = (rule(Effect::Deny, RuleKind::Command, "npm *"), rule(Effect::Ask, RuleKind::Command, "npm *"), rule(Effect::Allow, RuleKind::Command, "npm *"));
        let c = cmd("npm test");
        assert_eq!(decide(&root, Access::Full, &[y.clone(), a.clone(), d.clone()], &c), Verdict::Reject);
        assert_eq!(decide(&root, Access::Full, &[y.clone(), a], &c), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Ask, std::slice::from_ref(&y), &c), Verdict::Allow);
        // Plan, Chat and the switches come before any allow rule.
        assert_eq!(decide(&root, Access::Read, std::slice::from_ref(&y), &c), Verdict::Reject);
        let chat = Case { space: Space::Chat, access: Access::Full, caps: Capabilities::default(), rules: std::slice::from_ref(&y), project: None, root: &root };
        assert_eq!(verdict(&chat, &c), Verdict::Reject);
        let sites = [rule(Effect::Allow, RuleKind::Web, "*")];
        let off = Case { space: Space::Code, access: Access::Full, caps: Capabilities { web_search: false, ..Default::default() }, rules: &sites, project: None, root: &root };
        assert_eq!(verdict(&off, &web("https://example.com")), Verdict::Reject);
        assert_eq!(verdict(&off, &cmd("npm test")), Verdict::Allow);
        // Limited to one project.
        let scoped = |p: &str| [PermissionRule { project: Some(p.into()), ..y.clone() }];
        assert_eq!(decide(&root, Access::Ask, &scoped("e:/work/app/"), &c), Verdict::Allow);
        assert_eq!(decide(&root, Access::Ask, &scoped("E:\\Work\\Other"), &c), Verdict::AskUser);
    }

    #[test]
    fn allow_rules_cannot_be_stretched() {
        let f = Folder::new();
        let root = f.root();
        let l = [rule(Effect::Allow, RuleKind::Command, "npm test*"), rule(Effect::Allow, RuleKind::Command, "npm run *"), rule(Effect::Allow, RuleKind::Command, "find *"), rule(Effect::Allow, RuleKind::Command, "cmd *"), rule(Effect::Allow, RuleKind::Command, "start *")];
        for ok in ["npm test", "npm run start", "npm run build --prod", " npm test ", "find . -name x"] {
            assert_eq!(decide(&root, Access::Ask, &l, &cmd(ok)), Verdict::Allow, "{ok}");
        }
        for bad in ["npm test && del x", "npm test & del x", "npm test | sh", "npm test; rm x", "npm test $(rm x)", "npm test `rm x`", "npm test\ndel x", "npm test\r\ndel x", "npm test > x", "npm test < x", "npm test || rm x", "npm test %COMSPEC%", "npm test ^& del", "npm test (rm x)", "npm test ${x}", "npm test\u{2028}rm x", "npm run bash", "npm run C:\\Windows\\System32\\cmd.exe /c del", "npm run \"powershell\" x", "find . -exec rm x", "cmd /c del x", "start calc", "FOO=1 npm test", "xnpm test", ""] {
            assert_eq!(decide(&root, Access::Ask, &l, &cmd(bad)), Verdict::AskUser, "{bad:?}");
        }
        // The same words, but run somewhere else.
        let away = |d: &str| read(&json!({"name":"shell","kind":"execute","rawInput":{"command":"npm test","cwd":d}}));
        assert_eq!(decide(&root, Access::Ask, &l, &away("C:\\Windows")), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Ask, &l, &away(&root.to_string_lossy())), Verdict::Allow);
        // Anything goes is not a rule, and a tool rule is no way around command rules.
        for x in [rule(Effect::Allow, RuleKind::Command, "*"), rule(Effect::Allow, RuleKind::Command, " ** *"), rule(Effect::Allow, RuleKind::Tool, "*"), rule(Effect::Allow, RuleKind::Tool, "shell")] {
            assert_eq!(decide(&root, Access::Ask, &[x], &cmd("npm test")), Verdict::AskUser);
        }
    }

    #[test]
    fn deny_rules_see_through_disguises() {
        let f = Folder::new();
        let root = f.root();
        let l = [rule(Effect::Deny, RuleKind::Command, "git push *"), rule(Effect::Deny, RuleKind::Command, "del *")];
        for bad in ["git push", "git push origin main", "GIT  Push", "npm test && git push", "npm test&git push", "echo x | git push", "echo $(git push)", "echo `git push`", "npm test\ngit push", "\"git\" push", "g^it push", "C:\\bin\\git.exe push", "cmd /c del x", "cmd.exe /c \"del x\"", "powershell -Command \"git push\"", "bash -c 'npm test; git push'", "A=1 git push", "start git push", "sudo git push", "(del x)", "del x > nul", "& git push", "if (1) { git push }"] {
            assert_eq!(decide(&root, Access::Full, &l, &cmd(bad)), Verdict::Reject, "{bad:?}");
        }
        for ok in ["git pull", "npm run del-old", "echo push", "git pushx"] {
            assert_eq!(decide(&root, Access::Full, &l, &cmd(ok)), Verdict::Allow, "{ok:?}");
        }
    }

    #[test]
    fn edits_stay_in_the_project() {
        let f = Folder::new();
        let root = f.root();
        let go = |p: &str| decide(&root, Access::Edits, &[], &edit(p));
        let abs = root.join("src/new/deep.txt").to_string_lossy().into_owned();
        for ok in ["src/a.txt", "SRC\\A.TXT", "src/../b.txt", "./x.txt", "src/environment.ts", "keys.md", abs.as_str(), abs.to_uppercase().as_str()] {
            assert_eq!(go(ok), Verdict::Allow, "{ok}");
        }
        let out = f.0.join("out/x.txt").to_string_lossy().into_owned();
        let near = format!("{}-other\\x.txt", root.to_string_lossy());
        for bad in ["../out/x.txt", "src/../../out/x.txt", out.as_str(), near.as_str(), "C:\\Windows\\x.txt", "\\\\server\\share\\x", "\\\\?\\C:\\x", "C:x.txt", "\\x.txt", "~/x.txt", "", ".", ".git/config", ".GIT\\hooks\\pre-commit", ".git./config", ".git /config", "src/.env", ".env.local", ".env:x", "a.txt::$DATA", "deploy.pem", "id_ed25519", ".vscode/settings.json", ".claude/settings.json", ".opencode/x", "AGENTS.md", "src/claude.md", "opencode.json"] {
            assert_eq!(go(bad), Verdict::AskUser, "{bad}");
        }
        // Every file counts, also those only named inside a patch.
        let two = read(&json!({"name":"patch","kind":"edit","locations":[{"path":"src/a.txt"}],"rawInput":{"patchText":"*** Begin Patch\n*** Update File: src/a.txt\n*** Add File: ../out/x.txt\n"}}));
        assert_eq!(decide(&root, Access::Edits, &[], &two), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Edits, &[], &read(&json!({"name":"write","kind":"edit"}))), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Edits, &[], &read(&json!({"name":"x","kind":"edit","rawInput":{"path":"src/a.txt","command":"del x"}}))), Verdict::AskUser);
        // A junction that leads out.
        let mut c = std::process::Command::new("cmd");
        c.args(["/c", "mklink", "/J"]).arg(root.join("link")).arg(f.0.join("out"));
        crate::workspace::no_window(&mut c);
        assert!(c.output().unwrap().status.success());
        for bad in ["link/x.txt", "link/new/x.txt", "src/../link/x.txt"] {
            assert_eq!(go(bad), Verdict::AskUser, "{bad}");
        }
        let _ = std::fs::remove_dir(root.join("link"));
    }

    #[test]
    fn file_rules() {
        let f = Folder::new();
        let root = f.root();
        let allow = [rule(Effect::Allow, RuleKind::Edit, "src/**")];
        let go = |l: &[PermissionRule], a, p: &str| decide(&root, a, l, &edit(p));
        assert_eq!(go(&allow, Access::Ask, "src/x/y.ts"), Verdict::Allow);
        assert_eq!(go(&allow, Access::Ask, &root.join("src/x.ts").to_string_lossy()), Verdict::Allow);
        for bad in ["src/../b.txt", "b.txt", "src/.env", "src/../../out/x"] {
            assert_eq!(go(&allow, Access::Ask, bad), Verdict::AskUser, "{bad}");
        }
        for (p, file) in [("src", "src/a.txt"), ("src/", "SRC/a.txt"), ("*.txt", "src/a.txt"), ("a.txt", "src/a.txt"), ("src/**", "x/../src/a.txt"), (".env*", ".env.local"), ("src/a.txt", "src/a.txt.")] {
            let hit = go(&[rule(Effect::Deny, RuleKind::Edit, p)], Access::Full, file);
            assert_eq!(hit, if file.ends_with('.') { hit } else { Verdict::Reject }, "{p} {file}");
        }
        assert_eq!(go(&[rule(Effect::Deny, RuleKind::Edit, "src/**")], Access::Full, &root.join("src/a.txt").to_string_lossy()), Verdict::Reject);
        assert_eq!(go(&[rule(Effect::Deny, RuleKind::Edit, "docs/**")], Access::Full, "src/a.txt"), Verdict::Allow);
    }

    #[test]
    fn site_rules() {
        let f = Folder::new();
        let root = f.root();
        let go = |e, p: &str, a, u: &str| decide(&root, a, &[rule(e, RuleKind::Web, p)], &web(u));
        assert_eq!(go(Effect::Allow, "example.com", Access::Ask, "https://Example.com/a?b"), Verdict::Allow);
        for bad in ["https://example.com.evil.net/", "https://example.com@evil.net/", "https://evil.net/example.com", "https://evil.net\\@example.com", "https://sub.example.com", "file:///c:/x", "notexample.com"] {
            assert_eq!(go(Effect::Allow, "example.com", Access::Ask, bad), Verdict::AskUser, "{bad}");
        }
        assert_eq!(go(Effect::Allow, "*.example.com", Access::Ask, "https://a.example.com"), Verdict::Allow);
        for bad in ["https://example.com", "http://a.b.example.com:8080/x", "example.com/x"] {
            assert_eq!(go(Effect::Deny, "example.com", Access::Full, bad), Verdict::Reject, "{bad}");
        }
        assert_eq!(go(Effect::Deny, "example.com", Access::Full, "https://notexample.com"), Verdict::Allow);
        let search = read(&json!({"name":"websearch","kind":"other","rawInput":{"query":"x"}}));
        assert_eq!(decide(&root, Access::Full, &[rule(Effect::Deny, RuleKind::Web, "*")], &search), Verdict::Reject);
        assert_eq!(decide(&root, Access::Ask, &[rule(Effect::Allow, RuleKind::Web, "example.com")], &search), Verdict::AskUser);
    }

    #[test]
    fn offers_only_safe_rules() {
        let f = Folder::new();
        let root = f.root();
        let s = |r: &Request| suggest(r, &root, Some("E:\\Work\\App"));
        let x = s(&cmd("npm run build")).unwrap();
        assert_eq!((x.kind, x.effect, x.pattern.as_str(), x.project.as_deref()), (RuleKind::Command, Effect::Allow, "npm run build", Some("E:\\Work\\App")));
        assert_eq!(s(&edit(&root.join("src/a.txt").to_string_lossy())).unwrap().pattern, "src/a.txt");
        assert_eq!(s(&web("https://Docs.rs/x")).unwrap().pattern, "docs.rs");
        assert_eq!(s(&read(&json!({"name":"mcp_notes_add","kind":"other"}))).unwrap().pattern, "mcp_notes_add");
        for bad in ["npm test && x", "echo a | sort", "echo $(x)", "a\nb", "cmd /c x", "del x", "rm -rf x", "Remove-Item x", "git push", "git -C x push", "npm install", "npm i x", "pip install x", "winget install x", "python -c x", "node -e x", "node --eval x", "py -Ic x", "python", "ls *.txt", "npx x"] {
            assert!(s(&cmd(bad)).is_none(), "{bad}");
        }
        for none in [edit("../x"), edit(".env"), web("file:///x"), read(&json!({"name":"read","kind":"read","rawInput":{"path":"C:/x"}})), read(&json!({"kind":"other"})), read(&json!({"name":"websearch"}))] {
            assert!(s(&none).is_none(), "{none:?}");
        }
        assert!(suggest(&cmd("npm test"), &root, None).is_none());
    }

    #[test]
    fn external_directory_always_asks_and_never_suggests_always() {
        let f = Folder::new();
        let root = f.root();
        let ext_dir = read(&json!({
            "name": "external_directory",
            "kind": "other",
            "rawInput": { "directory": f.0.join("out").to_string_lossy() }
        }));
        assert!(!ext_dir.paths.is_empty());
        assert_eq!(decide(&root, Access::Ask, &[], &ext_dir), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Edits, &[], &ext_dir), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Read, &[], &ext_dir), Verdict::Reject);
        assert!(suggest(&ext_dir, &root, Some("E:\\Work\\App")).is_none());

        let bare = read(&json!({ "name": "external_directory", "kind": "other" }));
        assert_eq!(decide(&root, Access::Ask, &[], &bare), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Read, &[], &bare), Verdict::Reject);
        assert!(suggest(&bare, &root, Some("E:\\Work\\App")).is_none());

        let parent_dir = read(&json!({
            "name": "external_directory",
            "kind": "other",
            "rawInput": { "parentDir": f.0.join("out").to_string_lossy() }
        }));
        assert!(!parent_dir.paths.is_empty());
        assert_eq!(decide(&root, Access::Ask, &[], &parent_dir), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Edits, &[], &parent_dir), Verdict::AskUser);
        assert_eq!(decide(&root, Access::Read, &[], &parent_dir), Verdict::Reject);
        assert!(suggest(&parent_dir, &root, Some("E:\\Work\\App")).is_none());
    }

    #[test]
    fn real_requests() {
        let r = read(&json!({"name":"run_command","args":{"CommandLine":"echo done","toolSummary":"x"},"kind":"execute","title":"echo done","rawInput":{"CommandLine":"echo done"}}));
        assert_eq!((r.command.as_deref(), r.away), (Some("echo done"), false));
        let r = read(&json!({"name":"write_file","args":{"Content":"hi","Path":"E:\\p\\f.txt"},"kind":"edit","title":"File f.txt","locations":[{"path":"E:\\p\\f.txt"}],"rawInput":{"Content":"hi","Path":"E:\\p\\f.txt"},"content":[{"type":"diff","path":"E:\\p\\f.txt","newText":"hi"}]}));
        assert_eq!(r.paths, ["E:\\p\\f.txt"]);
    }
}
