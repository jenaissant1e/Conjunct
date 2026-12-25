//! Project instruction/rules discovery and strict path confinement for OpenCode and Antigravity.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_CONFIG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_RULE_FILE_BYTES: u64 = 256 * 1024;
const MAX_UNLOADED_TOTAL_BYTES: usize = 120 * 1024;
const MAX_WALK_ENTRIES: usize = 20_000;
const MAX_WALK_DEPTH: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRuleFile {
    pub path: String,
    pub rel: String,
    pub source: String,
    pub loaded_by_ai: bool,
    pub injected_by_app: bool,
    /// Not inside the open folder: a folder above it, the user's own settings, or the web.
    #[serde(default)]
    pub outside: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigWarning {
    pub path: String,
    pub rel: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RulesReport {
    pub files: Vec<ProjectRuleFile>,
    pub warnings: Vec<ConfigWarning>,
}

pub(super) enum ReadErr {
    TooLarge(u64),
    Binary,
    InvalidUtf8,
    Io(std::io::Error),
}

impl ReadErr {
    pub(super) fn message(&self, label: &str) -> String {
        match self {
            ReadErr::TooLarge(max) => format!("{label} is too large (limit {} KB).", max / 1024),
            ReadErr::Binary => format!("{label} appears to be a binary file."),
            ReadErr::InvalidUtf8 => format!("{label} is not valid UTF-8 text."),
            ReadErr::Io(e) => format!("Couldn't read {label}: {}", crate::workspace::io_reason(e)),
        }
    }
}

pub(super) fn read_capped_utf8(path: &Path, max_bytes: u64) -> Result<String, ReadErr> {
    let f = std::fs::File::open(path).map_err(ReadErr::Io)?;
    let mut buf = Vec::new();
    f.take(max_bytes + 1).read_to_end(&mut buf).map_err(ReadErr::Io)?;
    if buf.len() as u64 > max_bytes {
        return Err(ReadErr::TooLarge(max_bytes));
    }
    if crate::workspace::is_binary(&buf) {
        return Err(ReadErr::Binary);
    }
    let clean = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&buf);
    let text = std::str::from_utf8(clean).map_err(|_| ReadErr::InvalidUtf8)?;
    Ok(text.strip_prefix('\u{feff}').unwrap_or(text).to_string())
}

pub(super) fn path_starts_with(path: &Path, root: &Path) -> bool {
    let norm = |p: &Path| -> Vec<String> {
        p.components()
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .collect()
    };
    let (a, b) = (norm(path), norm(root));
    !b.is_empty() && a.len() >= b.len() && a[..b.len()] == b[..]
}

pub(super) fn norm_key(path: &Path) -> String {
    crate::workspace::show(path).replace('\\', "/").to_lowercase()
}

pub(super) fn rel_path(canon_root: &Path, canon_child: &Path) -> Option<String> {
    if !path_starts_with(canon_child, canon_root) {
        return None;
    }
    let skip = canon_root.components().count();
    let parts: Vec<String> = canon_child
        .components()
        .skip(skip)
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    if parts.is_empty() { None } else { Some(parts.join("/")) }
}

pub(super) fn confine_file(canon_root: &Path, candidate: &Path) -> Option<PathBuf> {
    let canon = crate::workspace::plain(&candidate.canonicalize().ok()?);
    if !path_starts_with(&canon, canon_root) {
        return None;
    }
    let meta = std::fs::symlink_metadata(&canon).ok()?;
    (meta.is_file() && !meta.file_type().is_symlink()).then_some(canon)
}

pub(super) fn confine_dir(canon_root: &Path, candidate: &Path) -> Option<PathBuf> {
    let canon = crate::workspace::plain(&candidate.canonicalize().ok()?);
    if !path_starts_with(&canon, canon_root) {
        return None;
    }
    let meta = std::fs::symlink_metadata(&canon).ok()?;
    (meta.is_dir() && !meta.file_type().is_symlink()).then_some(canon)
}

/// The same file is listed once; being loaded by the AI itself wins.
fn push_rule(files: &mut Vec<ProjectRuleFile>, seen: &mut HashMap<String, usize>, item: ProjectRuleFile) {
    let key = norm_key(Path::new(&item.path));
    if let Some(&idx) = seen.get(&key) {
        if item.loaded_by_ai && !files[idx].loaded_by_ai {
            files[idx] = item;
        }
        return;
    }
    seen.insert(key, files.len());
    files.push(item);
}

pub(super) fn home() -> Option<PathBuf> {
    let h = PathBuf::from(std::env::var_os("USERPROFILE").filter(|s| !s.is_empty())?);
    Some(crate::workspace::plain(&h.canonicalize().ok()?))
}

/// The folder and everything above it, nearest first.
pub(super) fn upwards(root: &Path) -> Vec<PathBuf> {
    root.ancestors().filter(|p| !p.as_os_str().is_empty()).map(Path::to_path_buf).collect()
}

/// The folders whose instructions count, nearest first: up to the top of the repository, or, inside the user's
/// profile, everything below it. That is where OpenCode looks as well.
fn levels(root: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let up = upwards(root);
    let repo = up.iter().position(|d| d.join(".git").exists()).unwrap_or(0);
    let own = home.filter(|h| path_starts_with(root, h)).map_or(0, |h| up.iter().take_while(|d| !path_starts_with(h, d)).count().saturating_sub(1));
    up.into_iter().take(repo.max(own) + 1).collect()
}

/// How a file is shown: "docs/a.md" inside the open folder, "../AGENTS.md" above it, "~/x" in the user's profile.
pub(super) fn label(root: &Path, home: Option<&Path>, file: &Path) -> String {
    if let Some(r) = rel_path(root, file) {
        return r;
    }
    for (n, d) in root.ancestors().enumerate().skip(1).take(6) {
        if d.parent().is_none() {
            break;
        }
        if home.is_none_or(|h| !path_starts_with(h, d)) {
            if let Some(r) = rel_path(d, file) {
                return format!("{}{r}", "../".repeat(n));
            }
        }
    }
    match home.and_then(|h| rel_path(h, file)) {
        Some(r) => format!("~/{r}"),
        None => crate::workspace::show(file),
    }
}

/// Every Markdown file below `dir`, in a steady order.
fn markdown_below(top: &Path, dir: &Path) -> Vec<PathBuf> {
    let Some(start) = confine_dir(top, dir) else { return vec![] };
    let (mut stack, mut out, mut visited) = (vec![(start, 0usize)], vec![], 0usize);
    while let Some((d, depth)) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            visited += 1;
            if visited > 2_000 {
                return out;
            }
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() && depth < 8 {
                stack.extend(confine_dir(top, &e.path()).map(|p| (p, depth + 1)));
            } else if t.is_file() && e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("md")) {
                out.extend(confine_file(top, &e.path()));
            }
        }
    }
    out.sort_by_key(|p| p.to_string_lossy().to_lowercase());
    out
}

/// Finds the instruction files that count for `root`, wherever they are, and who loads them.
pub fn discover(root: &Path, provider: &str) -> RulesReport {
    discover_with(root, provider, super::project_agents::global_dir().as_deref(), home().as_deref())
}

pub fn discover_with(root: &Path, provider: &str, global: Option<&Path>, home: Option<&Path>) -> RulesReport {
    let Ok(canon_raw) = root.canonicalize() else {
        return RulesReport::default();
    };
    let canon_root = crate::workspace::plain(&canon_raw);
    if !canon_root.is_dir() {
        return RulesReport::default();
    }
    let (mut files, mut warnings, mut seen) = (Vec::new(), Vec::new(), HashMap::new());
    let dirs = levels(&canon_root, home);
    let global = global.and_then(|g| Some(crate::workspace::plain(&g.canonicalize().ok()?)));
    let item = |canon: &Path, source: &str, loaded: bool| {
        ProjectRuleFile {
            path: crate::workspace::show(canon),
            rel: label(&canon_root, home, canon),
            source: source.to_string(),
            loaded_by_ai: loaded,
            injected_by_app: !loaded,
            outside: !path_starts_with(canon, &canon_root),
        }
    };
    let readable = |d: &Path, name: &str| confine_file(d, &d.join(name)).filter(|c| read_capped_utf8(c, MAX_RULE_FILE_BYTES).is_ok());

    match provider {
        "antigravity" => {
            for name in ["GEMINI.md", "AGENTS.md"] {
                if let Some(c) = confine_file(&canon_root, &canon_root.join(name)) {
                    push_rule(&mut files, &mut seen, item(&c, name, true));
                }
            }
            return RulesReport { files, warnings };
        }
        "claude" => {
            for d in &dirs {
                for name in ["CLAUDE.md", ".claude/CLAUDE.md"] {
                    if let Some(c) = readable(d, name) {
                        push_rule(&mut files, &mut seen, item(&c, "CLAUDE.md", true));
                    }
                }
            }
            return RulesReport { files, warnings };
        }
        // Its own reading is switched off (see codex.rs), so Conjunct hands these over: the override file, else AGENTS.md.
        "codex" => {
            for d in &dirs {
                if let Some((c, n)) = ["AGENTS.override.md", "AGENTS.md"].iter().find_map(|n| Some((readable(d, n)?, *n))) {
                    push_rule(&mut files, &mut seen, item(&c, n, false));
                }
            }
            return RulesReport { files, warnings };
        }
        "opencode" => {}
        _ => return RulesReport::default(),
    }

    // In each folder AGENTS.md wins over CLAUDE.md.
    for d in &dirs {
        if let Some((c, n)) = ["AGENTS.md", "CLAUDE.md"].iter().find_map(|n| Some((readable(d, n)?, *n))) {
            push_rule(&mut files, &mut seen, item(&c, n, true));
        }
    }
    let everywhere = global.as_deref().and_then(|g| readable(g, "AGENTS.md")).or_else(|| home.and_then(|h| readable(h, ".claude/CLAUDE.md")));
    if let Some(c) = everywhere {
        push_rule(&mut files, &mut seen, item(&c, "Your own instructions", true));
    }

    let mut configs: Vec<(PathBuf, &str)> = vec![];
    if let Some(g) = &global {
        configs.extend(["opencode.json", "opencode.jsonc"].map(|n| (g.clone(), n)));
    }
    let up = upwards(&canon_root);
    for names in [["opencode.json", "opencode.jsonc"], [".opencode/opencode.json", ".opencode/opencode.jsonc"]] {
        for d in up.iter().rev() {
            configs.extend(names.map(|n| (d.clone(), n)));
        }
    }
    for (dir, name) in configs {
        let Some(cfg) = confine_file(&dir, &dir.join(name)) else { continue };
        let shown = label(&canon_root, home, &cfg);
        let mut warn = |message: String| warnings.push(ConfigWarning { path: crate::workspace::show(&cfg), rel: shown.clone(), message });
        let val = match read_capped_utf8(&cfg, MAX_CONFIG_BYTES) {
            Err(e) => {
                warn(e.message(&shown));
                continue;
            }
            Ok(t) => match super::jsonc::parse(&t) {
                Err(e) => {
                    warn(format!("{shown}: {e}"));
                    continue;
                }
                Ok(v) => v,
            },
        };
        let patterns: Vec<&str> = match val.get("instructions").filter(|v| !v.is_null()) {
            None => continue,
            Some(Value::String(s)) => vec![s.as_str()],
            Some(Value::Array(l)) => l.iter().filter_map(Value::as_str).collect(),
            Some(_) => {
                warn("Expected \"instructions\" to be a path string or an array of path strings.".into());
                continue;
            }
        };
        for pat in patterns {
            let pat = pat.trim();
            if pat.starts_with("https://") || pat.starts_with("http://") {
                // Only named here. OpenCode is the one that fetches it.
                let web = ProjectRuleFile { path: pat.into(), rel: pat.into(), source: shown.clone(), loaded_by_ai: true, injected_by_app: false, outside: true };
                push_rule(&mut files, &mut seen, web);
                continue;
            }
            for c in instruction_files(&dirs, home, pat) {
                push_rule(&mut files, &mut seen, item(&c, &shown, true));
            }
        }
    }

    // Common places for rules that OpenCode itself passes over. General ones first, the open folder's own last.
    for d in dirs.iter().rev() {
        let mut more = vec![];
        more.extend(confine_file(d, &d.join("opencode.md")).map(|c| (c, "opencode.md")));
        more.extend(confine_file(d, &d.join(".opencode/opencode.md")).map(|c| (c, "opencode.md")));
        for sub in [".opencode/rules", ".opencode/rule", ".opencode/instructions"] {
            more.extend(markdown_below(d, &d.join(sub)).into_iter().map(|c| (c, sub)));
        }
        for (c, source) in more {
            push_rule(&mut files, &mut seen, item(&c, source, false));
        }
    }

    RulesReport { files, warnings }
}

/// The files one entry of "instructions" stands for.
fn instruction_files(dirs: &[PathBuf], home: Option<&Path>, pat: &str) -> Vec<PathBuf> {
    let below = |d: &Path, p: &str| match_instruction_pattern(d, p).into_iter().map(|(c, _)| c).collect::<Vec<_>>();
    if let Some(r) = pat.strip_prefix("~/").or_else(|| pat.strip_prefix("~\\")) {
        return home.map(|h| below(h, r)).unwrap_or_default();
    }
    // "C:\\x\\*.md". Never a network path: only looking at one would sign in to that server.
    if pat.as_bytes().get(1) == Some(&b':') && !pat.starts_with("\\") {
        let p = Path::new(pat);
        let (Some(d), Some(n)) = (p.parent().and_then(|d| d.canonicalize().ok()), p.file_name()) else { return vec![] };
        return below(&crate::workspace::plain(&d), &n.to_string_lossy());
    }
    dirs.iter().flat_map(|d| below(d, pat)).collect()
}

/// Reads and formats project rule files that must be injected by the app (`injected_by_app == true`).
pub fn unloaded_rules_text(root: &Path, provider: &str) -> String {
    let Ok(canon_raw) = root.canonicalize() else {
        return String::new();
    };
    let canon_root = crate::workspace::plain(&canon_raw);
    if !canon_root.is_dir() {
        return String::new();
    }
    unloaded_text(&canon_root, discover(&canon_root, provider))
}

fn unloaded_text(canon_root: &Path, report: RulesReport) -> String {
    let top = levels(canon_root, home().as_deref()).pop().unwrap_or_else(|| canon_root.to_path_buf());
    let mut sections = Vec::new();
    let mut used_bytes = 0usize;

    for file in report.files.into_iter().filter(|f| f.injected_by_app) {
        if used_bytes >= MAX_UNLOADED_TOTAL_BYTES {
            break;
        }
        let Some(canon) = confine_file(&top, Path::new(&file.path)) else {
            continue;
        };
        let Ok(raw) = read_capped_utf8(&canon, MAX_RULE_FILE_BYTES) else {
            continue;
        };
        let body = raw.trim();
        if body.is_empty() {
            continue;
        }
        let header = format!("## {}\n\n", file.rel);
        let sep = if sections.is_empty() { 0 } else { 2 };
        let budget = MAX_UNLOADED_TOTAL_BYTES.saturating_sub(used_bytes + sep);
        if budget <= header.len() + 16 {
            break;
        }
        let max_body = budget - header.len();
        let clipped = clip_utf8(body, max_body);
        if clipped.is_empty() {
            break;
        }
        let block = format!("{header}{clipped}");
        used_bytes += sep + block.len();
        sections.push(block);
    }

    sections.join("\n\n")
}

fn clip_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].trim_end()
}

fn safe_pattern_segments(raw: &str) -> Option<Vec<String>> {
    let s = raw.trim();
    if s.is_empty()
        || s.contains("://")
        || s.starts_with("http:")
        || s.starts_with("https:")
        || s.starts_with("file:")
        || s.starts_with('~')
        || s.starts_with('\\')
        || s.starts_with('/')
        || s.as_bytes().get(1) == Some(&b':')
        || s.chars().any(|c| c.is_control() || matches!(c, '<' | '>' | '|' | '"'))
    {
        return None;
    }
    let mut norm = s.replace('\\', "/");
    while let Some(rest) = norm.strip_prefix("./") {
        norm = rest.to_string();
    }
    let norm = norm.trim_end_matches('/');
    if norm.is_empty() {
        return None;
    }
    let segs: Vec<String> = norm
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .map(str::to_string)
        .collect();
    if segs.is_empty() || segs.iter().any(|p| p == "..") {
        return None;
    }
    Some(segs)
}

fn match_instruction_pattern(canon_root: &Path, raw: &str) -> Vec<(PathBuf, String)> {
    let Some(segs) = safe_pattern_segments(raw) else {
        return Vec::new();
    };
    let has_glob = segs.iter().any(|s| s.contains('*') || s.contains('?'));
    if !has_glob {
        let cand = segs.iter().fold(canon_root.to_path_buf(), |acc, s| acc.join(s));
        return match confine_file(canon_root, &cand)
            .and_then(|c| rel_path(canon_root, &c).map(|r| (c, r)))
            {
                Some(hit) => vec![hit],
                None => Vec::new(),
            };
    }

    let prefix_len = segs.iter().position(|s| s.contains('*') || s.contains('?')).unwrap_or(segs.len());
    let start_dir = segs[..prefix_len].iter().fold(canon_root.to_path_buf(), |acc, s| acc.join(s));
    let Some(start_canon) = confine_dir(canon_root, &start_dir) else {
        return Vec::new();
    };

    let allow_git = segs.iter().any(|s| s.eq_ignore_ascii_case(".git"));
    let allow_node_modules = segs.iter().any(|s| s.eq_ignore_ascii_case("node_modules"));
    let max_rel_depth = if segs.iter().any(|s| s == "**") {
        MAX_WALK_DEPTH
    } else {
        segs.len().saturating_sub(prefix_len).max(1)
    };

    let mut stack = vec![(start_canon, 0usize)];
    let mut visited = 0usize;
    let mut out = Vec::new();

    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for entry in rd.flatten() {
            visited += 1;
            if visited > MAX_WALK_ENTRIES {
                break;
            }
            let Ok(ft) = entry.file_type() else { continue };
            // Never follow symlinks or Windows junctions during walks.
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let p = entry.path();
            if ft.is_dir() {
                if (!allow_git && name.eq_ignore_ascii_case(".git"))
                    || (!allow_node_modules && name.eq_ignore_ascii_case("node_modules"))
                {
                    continue;
                }
                if depth + 1 < max_rel_depth {
                    if let Some(sub) = confine_dir(canon_root, &p) {
                        stack.push((sub, depth + 1));
                    }
                }
            } else if ft.is_file() {
                if let Some(canon) = confine_file(canon_root, &p) {
                    if let Some(rel) = rel_path(canon_root, &canon) {
                        if glob_match_segments(&segs, &rel) {
                            out.push((canon, rel));
                        }
                    }
                }
            }
        }
        if visited > MAX_WALK_ENTRIES {
            break;
        }
    }

    out.sort_by(|a, b| (a.1.to_lowercase(), &a.1).cmp(&(b.1.to_lowercase(), &b.1)));
    out
}

fn glob_match_segments(pat_segs: &[String], rel: &str) -> bool {
    let path_segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    let (p_len, s_len) = (pat_segs.len(), path_segs.len());
    let mut dp = vec![vec![false; s_len + 1]; p_len + 1];
    dp[0][0] = true;
    for i in 0..p_len {
        if pat_segs[i] == "**" {
            dp[i + 1][0] = dp[i][0];
            for j in 0..s_len {
                dp[i + 1][j + 1] = dp[i][j + 1] || dp[i + 1][j];
            }
        } else {
            for j in 0..s_len {
                if dp[i][j] && seg_glob_match(&pat_segs[i], path_segs[j]) {
                    dp[i + 1][j + 1] = true;
                }
            }
        }
    }
    dp[p_len][s_len]
}

fn seg_glob_match(pat: &str, text: &str) -> bool {
    let p: Vec<char> = pat.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let mut dp = vec![false; t.len() + 1];
    dp[0] = true;
    for &pc in &p {
        let mut next = vec![false; t.len() + 1];
        if pc == '*' {
            let mut open = false;
            for j in 0..=t.len() {
                open |= dp[j];
                next[j] = open;
            }
        } else {
            for j in 0..t.len() {
                next[j + 1] = dp[j] && (pc == '?' || pc == t[j]);
            }
        }
        dp = next;
    }
    dp[t.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    fn junction(link: &Path, target: &Path) {
        let mut c = std::process::Command::new("cmd");
        crate::workspace::no_window(&mut c);
        assert!(c.args(["/c", "mklink", "/J"]).arg(link).arg(target).output().unwrap().status.success());
    }

    #[test]
    fn opencode_prefers_agents_over_claude_and_falls_back_when_absent() {
        let t = Temp::new();
        t.put("CLAUDE.md", "claude rules");
        let r1 = discover_with(&t.0, "opencode", None, None);
        assert_eq!(r1.files.len(), 1);
        assert_eq!((r1.files[0].rel.as_str(), r1.files[0].loaded_by_ai, r1.files[0].injected_by_app), ("CLAUDE.md", true, false));

        t.put("AGENTS.md", "agents rules");
        let r2 = discover_with(&t.0, "opencode", None, None);
        assert_eq!(r2.files.len(), 1);
        assert_eq!((r2.files[0].rel.as_str(), r2.files[0].loaded_by_ai, r2.files[0].injected_by_app), ("AGENTS.md", true, false));
    }

    #[test]
    fn instructions_globs_jsonc_bom_and_warnings() {
        let t = Temp::new();
        t.put("docs/a.md", "# A");
        t.put("docs/sub/b.md", "# B");
        t.put("docs/sub/c.txt", "skip");
        t.put("exact.md", "exact");
        t.put("rules/r1.md", "r1");
        t.put("rules/r10.md", "r10");
        t.put("node_modules/pkg/ignored.md", "ignored");
        t.put(".git/hooks/ignored.md", "ignored");
        t.put(
            "opencode.jsonc",
            "\u{feff}{\n  // instruction globs\n  \"instructions\": [\"docs/**/*.md\", \"exact.md\", \"rules/r?.md\", ],\n}",
        );
        t.put(".opencode/opencode.json", "{ broken json");

        let r = discover_with(&t.0, "opencode", None, None);
        let rels: Vec<&str> = r.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, ["docs/a.md", "docs/sub/b.md", "exact.md", "rules/r1.md"]);
        assert!(r.files.iter().all(|f| f.loaded_by_ai && !f.injected_by_app));
        assert_eq!(r.warnings.len(), 1);
        assert_eq!(r.warnings[0].rel, ".opencode/opencode.json");
        assert!(r.warnings[0].message.contains("line 1"));

        // `**` skips `.git` and `node_modules` unless explicitly named, while allowing `.opencode`.
        let t2 = Temp::new();
        t2.put(".git/hooks/skip.md", "skip");
        t2.put("node_modules/pkg/skip.md", "skip");
        t2.put(".opencode/extra/keep.md", "keep");
        t2.put("opencode.json", r#"{"instructions":"**/*.md"}"#);
        let r2 = discover_with(&t2.0, "opencode", None, None);
        let rels2: Vec<&str> = r2.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels2, [".opencode/extra/keep.md"]);
    }

    #[test]
    fn deduplicates_opencode_md_and_rules_with_instructions() {
        let t = Temp::new();
        t.put("opencode.md", "root custom");
        t.put(".opencode/rules/a.md", "rule a");
        t.put(".opencode/rules/b.md", "rule b");
        t.put(".opencode/rules/note.txt", "not markdown");
        t.put(".opencode/rules/sub/nested.md", "deeper rule");
        t.put("opencode.json", r#"{"instructions":["opencode.md",".opencode/rules/a.md"]}"#);

        let r = discover_with(&t.0, "opencode", None, None);
        assert_eq!(r.files.len(), 4);
        let by_rel: HashMap<&str, &ProjectRuleFile> = r.files.iter().map(|f| (f.rel.as_str(), f)).collect();
        assert_eq!((by_rel["opencode.md"].loaded_by_ai, by_rel["opencode.md"].injected_by_app), (true, false));
        assert_eq!((by_rel[".opencode/rules/a.md"].loaded_by_ai, by_rel[".opencode/rules/a.md"].injected_by_app), (true, false));
        assert_eq!((by_rel[".opencode/rules/b.md"].loaded_by_ai, by_rel[".opencode/rules/b.md"].injected_by_app), (false, true));

        let injected = unloaded_text(&t.0, discover_with(&t.0, "opencode", None, None));
        assert!(injected.contains("## .opencode/rules/b.md\n\nrule b"));
        assert!(injected.contains("deeper rule") && !injected.contains("rule a"));
        assert!(!injected.contains("root custom"));
    }

    #[test]
    fn antigravity_discovers_gemini_and_agents_only() {
        let t = Temp::new();
        t.put("GEMINI.md", "gem");
        t.put("AGENTS.md", "ag");
        t.put("CLAUDE.md", "cl");
        t.put("opencode.md", "oc");
        let r = discover_with(&t.0, "antigravity", None, None);
        let rels: Vec<&str> = r.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, ["GEMINI.md", "AGENTS.md"]);
        assert!(r.files.iter().all(|f| f.loaded_by_ai && !f.injected_by_app));
        assert_eq!(unloaded_text(&t.0, discover_with(&t.0, "antigravity", None, None)), "");
    }

    #[test]
    fn path_escapes_and_junctions_are_never_listed_or_read() {
        let outside = Temp::new();
        outside.put("secret.md", "TOP_SECRET_VALUE");
        let t = Temp::new();
        t.put("inside.md", "safe rule");
        let outside_name = outside.0.file_name().unwrap().to_string_lossy().into_owned();
        t.put(
            "opencode.json",
            &serde_json::json!({
                "instructions": [
                    "../secret.md",
                    format!("../{outside_name}/secret.md"),
                    "C:\\Windows\\win.ini",
                    "~/secret.md",
                    "\\\\server\\share\\secret.md",
                    "https://evil.example/rules.md",
                    "file:///C:/Windows/win.ini",
                    "escape_link/*.md",
                    "escape_link/secret.md",
                    "inside.md"
                ]
            })
            .to_string(),
        );
        std::fs::create_dir_all(t.0.join(".opencode")).unwrap();
        junction(&t.0.join("escape_link"), &outside.0);
        junction(&t.0.join(".opencode").join("rules"), &outside.0);

        let r = discover_with(&t.0, "opencode", None, None);
        // Named because OpenCode loads them by itself; never read or sent by us.
        let rels: Vec<&str> = r.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels.len(), 3, "{rels:?}");
        assert!(rels.contains(&"inside.md") && rels.contains(&"https://evil.example/rules.md") && rels.iter().any(|r| r.ends_with("win.ini")));
        assert!(r.files.iter().all(|f| f.loaded_by_ai && f.outside == (f.rel != "inside.md")));
        assert!(!r.files.iter().any(|f| f.path.contains("secret.md")));
        assert!(!unloaded_text(&t.0, discover_with(&t.0, "opencode", None, None)).contains("TOP_SECRET_VALUE"));

        let _ = std::fs::remove_dir(t.0.join("escape_link"));
        let _ = std::fs::remove_dir(t.0.join(".opencode").join("rules"));
    }

    #[test]
    fn a_folder_inside_a_repository_gets_the_rules_above_it() {
        let (t, own, g) = (Temp::new(), Temp::new(), Temp::new());
        t.put("AGENTS.md", "too far up");
        t.put("repo/.git/HEAD", "ref");
        t.put("repo/CLAUDE.md", "repo");
        t.put("repo/docs/style.md", "style");
        t.put("repo/opencode.json", r#"{"instructions":["docs/*.md","~/mine.md"]}"#);
        t.put("repo/.opencode/rules/team.md", "team rule");
        t.put("repo/apps/web/AGENTS.md", "web");
        t.put("repo/apps/web/CLAUDE.md", "not used");
        t.put("repo/apps/web/.opencode/rules/web.md", "web rule");
        own.put("mine.md", "mine");
        g.put("AGENTS.md", "global");
        let web = t.0.join("repo/apps/web");
        let r = discover_with(&web, "opencode", Some(&g.0), Some(&own.0));
        let rels: Vec<&str> = r.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!((rels[0], rels[1]), ("AGENTS.md", "../../CLAUDE.md"));
        assert!(rels[2].ends_with("AGENTS.md") && r.files[2].source == "Your own instructions");
        assert_eq!(rels[3..], ["../../docs/style.md", "~/mine.md", "../../.opencode/rules/team.md", ".opencode/rules/web.md"]);
        let text = unloaded_text(&web, r);
        assert!(text.find("team rule").unwrap() < text.find("web rule").unwrap() && !text.contains("style"));
        let c = discover_with(&web, "claude", None, None);
        assert_eq!(c.files.iter().map(|f| f.rel.as_str()).collect::<Vec<_>>(), ["CLAUDE.md", "../../CLAUDE.md"]);
        // Inside the user's profile a folder without a repository still sees what is above it, but not the profile itself.
        assert_eq!(levels(Path::new(r"Q:\me\a\b\c"), Some(Path::new(r"Q:\me"))).len(), 3);
        assert_eq!(levels(Path::new(r"Q:\x\y"), None).len(), 1);
    }
}
