//! OpenCode agent discovery (built-in, project, and global) with strict path confinement.
use super::project_rules::{
    confine_dir, confine_file, path_starts_with, read_capped_utf8, rel_path, upwards, ConfigWarning,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

const MAX_CONFIG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_AGENT_MD_BYTES: u64 = 512 * 1024;
const MAX_PROMPT_FILE_BYTES: u64 = 256 * 1024;
const MAX_AGENT_WALK_DEPTH: usize = 16;
const MAX_AGENT_WALK_ENTRIES: usize = 2000;

const BUILD_DESC: &str = "Executes tools based on configured permissions.";
const PLAN_DESC: &str = "Read-only agent for exploring the codebase and planning before changes.";
const PLAN_PROMPT: &str = "You are in Plan mode. Share and discuss the plan in the conversation. Do not modify any files or run commands that change anything, and do not ask a subagent to modify files. Wait for the user to switch modes before making changes.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentScope {
    Builtin,
    Project,
    Global,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeAgent {
    pub id: String,
    pub name: String,
    pub description: String,
    pub scope: AgentScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Works for another agent; can't lead a chat itself.
    #[serde(default)]
    pub helper: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentsReport {
    pub agents: Vec<OpenCodeAgent>,
    /// The one the folder's settings start with, when it is not the usual one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_agent: Option<String>,
    pub warnings: Vec<ConfigWarning>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedAgent {
    pub id: String,
    pub name: String,
    pub description: String,
    pub prompt: String,
    pub model: Option<String>,
    pub is_subagent: bool,
}

#[derive(Debug, Clone)]
struct Entry {
    id: String,
    name: String,
    description: String,
    prompt: String,
    model: Option<String>,
    path: Option<String>,
    scope: AgentScope,
    mode: Option<String>,
    disable: bool,
    hidden: bool,
}

#[derive(Default)]
struct AgentPatch {
    name: Option<String>,
    description: Option<String>,
    prompt: Option<String>,
    model: Option<String>,
    mode: Option<String>,
    disable: Option<bool>,
    hidden: Option<bool>,
    path: String,
}

pub(super) fn global_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("OPENCODE_CONFIG_DIR").filter(|s| !s.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    std::env::var_os("USERPROFILE")
        .filter(|s| !s.is_empty())
        .map(|home| PathBuf::from(home).join(".config").join("opencode"))
}

/// Discovers OpenCode agents for `project` plus the user's global OpenCode config directory.
pub fn discover(project: &Path) -> (AgentsReport, Vec<ResolvedAgent>, Vec<String>) {
    let global = global_dir();
    discover_with_global(project, global.as_deref())
}

/// Testable agent discovery accepting an explicit global config directory.
pub fn discover_with_global(project: &Path, global_dir: Option<&Path>) -> (AgentsReport, Vec<ResolvedAgent>, Vec<String>) {
    let mut warnings = Vec::new();
    let mut all_ids_set = BTreeSet::new();

    for builtin_id in ["build", "plan", "explore", "general", "compaction", "title", "summary"] {
        all_ids_set.insert(builtin_id.to_string());
    }

    let mut builtins = seed_builtins();
    let mut global_map: HashMap<String, Entry> = HashMap::new();
    let mut project_map: HashMap<String, Entry> = HashMap::new();
    let mut wanted: Option<String> = None;

    if let Some(gdir) = global_dir {
        if let Some(canon_global) = canon_dir(gdir) {
            load_scope(
                &canon_global,
                AgentScope::Global,
                &["opencode.json", "opencode.jsonc"],
                &["mode", "modes", "agent", "agents"],
                &mut builtins,
                &mut global_map,
                &mut all_ids_set,
                &mut warnings,
                &mut wanted,
            );
        }
    }

    if let Some(canon_proj) = canon_dir(project) {
        // As OpenCode does: every folder up to the drive, the nearest last so that it wins, `.opencode` after the rest.
        let up = upwards(&canon_proj);
        for (configs, dirs) in [
            (&["opencode.json", "opencode.jsonc"][..], &[][..]),
            (&[".opencode/opencode.json", ".opencode/opencode.jsonc"][..], &[".opencode/mode", ".opencode/modes", ".opencode/agent", ".opencode/agents"][..]),
        ] {
            for dir in up.iter().rev() {
                load_scope(dir, AgentScope::Project, configs, dirs, &mut builtins, &mut project_map, &mut all_ids_set, &mut warnings, &mut wanted);
            }
        }
    }

    let mut ui_agents = Vec::new();
    let mut resolved = Vec::new();

    for key in ["build", "plan"] {
        if let Some(entry) = builtins.get(key) {
            if !is_excluded(key, entry) {
                push_entry(entry, &mut ui_agents, &mut resolved);
            }
        }
    }

    let proj_keys: BTreeSet<String> = project_map.keys().cloned().collect();
    let mut proj_entries: Vec<(String, Entry)> = project_map
        .into_iter()
        .filter(|(k, e)| !is_excluded(k, e))
        .collect();
    proj_entries.sort_by_key(|x| sort_key(&x.1));
    for (_, entry) in &proj_entries {
        push_entry(entry, &mut ui_agents, &mut resolved);
    }

    let mut global_entries: Vec<(String, Entry)> = global_map
        .into_iter()
        .filter(|(k, e)| !proj_keys.contains(k) && !is_excluded(k, e))
        .collect();
    global_entries.sort_by_key(|x| sort_key(&x.1));
    for (_, entry) in global_entries {
        push_entry(&entry, &mut ui_agents, &mut resolved);
    }

    let all_ids: Vec<String> = all_ids_set.into_iter().collect();
    // By file name or by the name written inside; one that can't lead a chat doesn't count.
    let default_agent = wanted.filter(|w| !w.eq_ignore_ascii_case("build")).and_then(|w| ui_agents.iter().find(|a| !a.helper && (a.id.eq_ignore_ascii_case(&w) || a.name.eq_ignore_ascii_case(&w))).map(|a| a.id.clone()));
    (AgentsReport { agents: ui_agents, default_agent, warnings }, resolved, all_ids)
}

fn canon_dir(p: &Path) -> Option<PathBuf> {
    let c = crate::workspace::plain(&p.canonicalize().ok()?);
    let meta = std::fs::symlink_metadata(&c).ok()?;
    (meta.is_dir() && !meta.file_type().is_symlink()).then_some(c)
}

fn seed_builtins() -> HashMap<String, Entry> {
    let mut m = HashMap::new();
    m.insert(
        "build".to_string(),
        Entry {
            id: "build".to_string(),
            name: "Build".to_string(),
            description: BUILD_DESC.to_string(),
            prompt: String::new(),
            model: None,
            path: None,
            scope: AgentScope::Builtin,
            mode: Some("primary".to_string()),
            disable: false,
            hidden: false,
        },
    );
    m.insert(
        "plan".to_string(),
        Entry {
            id: "plan".to_string(),
            name: "Plan".to_string(),
            description: PLAN_DESC.to_string(),
            prompt: PLAN_PROMPT.to_string(),
            model: None,
            path: None,
            scope: AgentScope::Builtin,
            mode: Some("primary".to_string()),
            disable: false,
            hidden: false,
        },
    );
    m
}

fn sort_key(e: &Entry) -> (String, String) {
    (e.name.to_lowercase(), e.id.to_lowercase())
}

fn is_excluded(id_key: &str, e: &Entry) -> bool {
    matches!(id_key, "compaction" | "title" | "summary") || e.disable || e.hidden
}

/// OpenCode's own "explore" and "general" are helpers unless the settings say otherwise.
fn helper(e: &Entry) -> bool {
    match e.mode.as_deref() {
        Some(m) => m == "subagent",
        None => matches!(e.id.to_ascii_lowercase().as_str(), "explore" | "general"),
    }
}

fn push_entry(entry: &Entry, ui: &mut Vec<OpenCodeAgent>, resolved: &mut Vec<ResolvedAgent>) {
    let is_subagent = helper(entry);
    ui.push(OpenCodeAgent {
        id: entry.id.clone(),
        name: entry.name.clone(),
        description: entry.description.clone(),
        scope: entry.scope,
        model: entry.model.clone(),
        path: entry.path.clone(),
        helper: is_subagent,
    });
    resolved.push(ResolvedAgent {
        id: entry.id.clone(),
        name: entry.name.clone(),
        description: entry.description.clone(),
        prompt: entry.prompt.clone(),
        model: entry.model.clone(),
        is_subagent,
    });
}

#[allow(clippy::too_many_arguments)]
fn load_scope(
    scope_root: &Path,
    scope: AgentScope,
    config_rels: &[&str],
    agent_dirs: &[&str],
    builtins: &mut HashMap<String, Entry>,
    scoped: &mut HashMap<String, Entry>,
    all_ids: &mut BTreeSet<String>,
    warnings: &mut Vec<ConfigWarning>,
    wanted: &mut Option<String>,
) {
    for cfg_rel in config_rels {
        let Some(cfg_canon) = confine_file(scope_root, &scope_root.join(cfg_rel)) else {
            continue;
        };
        let cfg_path = crate::workspace::show(&cfg_canon);
        let actual_rel = rel_path(scope_root, &cfg_canon).unwrap_or_else(|| (*cfg_rel).to_string());
        let text = match read_capped_utf8(&cfg_canon, MAX_CONFIG_BYTES) {
            Ok(t) => t,
            Err(e) => {
                warnings.push(ConfigWarning {
                    path: cfg_path,
                    rel: actual_rel.clone(),
                    message: e.message(&actual_rel),
                });
                continue;
            }
        };
        let val = match super::jsonc::parse(&text) {
            Ok(v) => v,
            Err(e) => {
                warnings.push(ConfigWarning {
                    path: cfg_path,
                    rel: actual_rel.clone(),
                    message: format!("{actual_rel}: {e}"),
                });
                continue;
            }
        };
        let cfg_dir = cfg_canon.parent().unwrap_or(scope_root);
        if let Some(d) = val.get("default_agent").and_then(Value::as_str).map(str::trim).filter(|d| !d.is_empty()) {
            *wanted = Some(d.to_string());
        }
        for key in ["mode", "agent", "agents"] {
            let Some(obj) = val.get(key).and_then(Value::as_object) else {
                continue;
            };
            for (raw_id, item) in obj {
                let id = raw_id.trim();
                if id.is_empty() || id.chars().any(char::is_control) {
                    continue;
                }
                if !raw_id.chars().any(char::is_control) {
                    all_ids.insert(raw_id.to_string());
                }
                let Some(map) = item.as_object() else {
                    continue;
                };
                let str_field = |k: &str| {
                    map.get(k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                };
                // "system" and "disabled" are what OpenCode 2 calls "prompt" and "disable".
                let prompt = map
                    .get("system")
                    .or_else(|| map.get("prompt"))
                    .and_then(Value::as_str)
                    .map(|p| expand_file_refs(p, cfg_dir, scope_root, &cfg_path, &actual_rel, warnings).trim().to_string());
                let patch = AgentPatch {
                    name: str_field("name"),
                    description: map.get("description").and_then(Value::as_str).map(|s| s.trim().to_string()),
                    prompt,
                    model: str_field("model"),
                    mode: str_field("mode").map(|s| s.to_ascii_lowercase()),
                    disable: map.get("disabled").or_else(|| map.get("disable")).and_then(Value::as_bool),
                    hidden: map.get("hidden").and_then(Value::as_bool),
                    path: cfg_path.clone(),
                };
                apply_patch(id, patch, scope, builtins, scoped, all_ids);
            }
        }
    }

    for dir_rel in agent_dirs {
        let Some(dir_canon) = confine_dir(scope_root, &scope_root.join(dir_rel)) else {
            continue;
        };
        let mut found = Vec::new();
        let mut stack = vec![(dir_canon.clone(), 0usize)];
        let mut visited = 0usize;

        while let Some((cur_dir, depth)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&cur_dir) else { continue };
            for entry in rd.flatten() {
                visited += 1;
                if visited > MAX_AGENT_WALK_ENTRIES {
                    break;
                }
                let Ok(ft) = entry.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                let p = entry.path();
                if ft.is_dir() {
                    if depth < MAX_AGENT_WALK_DEPTH {
                        if let Some(sub) = confine_dir(scope_root, &p) {
                            stack.push((sub, depth + 1));
                        }
                    }
                } else if ft.is_file() && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) {
                    let Some(canon) = confine_file(scope_root, &p) else {
                        continue;
                    };
                    let Some(scope_rel) = rel_path(scope_root, &canon) else {
                        continue;
                    };
                    if let Some(inner) = rel_path(&dir_canon, &canon) {
                        found.push((canon, scope_rel, strip_md_ext(&inner)));
                    }
                }
            }
            if visited > MAX_AGENT_WALK_ENTRIES {
                break;
            }
        }

        found.sort_by(|a, b| (a.1.to_lowercase(), &a.1).cmp(&(b.1.to_lowercase(), &b.1)));

        // "team/reviewer.md" is the agent "team/reviewer".
        for (md_canon, md_rel, stem) in found {
            if stem.trim().is_empty() || stem.chars().any(char::is_control) {
                continue;
            }
            all_ids.insert(stem.clone());
            let md_path = crate::workspace::show(&md_canon);
            let text = match read_capped_utf8(&md_canon, MAX_AGENT_MD_BYTES) {
                Ok(t) => t,
                Err(e) => {
                    warnings.push(ConfigWarning {
                        path: md_path,
                        rel: md_rel.clone(),
                        message: e.message(&md_rel),
                    });
                    continue;
                }
            };
            let (meta, body) = frontmatter(&text);
            let get = |k: &str| meta.get(k).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            let fm_name = get("name").filter(|n| !n.chars().any(char::is_control));
            if let Some(n) = &fm_name {
                all_ids.insert(n.clone());
            }
            let md_dir = md_canon.parent().unwrap_or(scope_root);
            let expanded = expand_file_refs(&body, md_dir, scope_root, &md_path, &md_rel, warnings);
            let trimmed_body = expanded.trim().to_string();
            let patch = AgentPatch {
                name: fm_name,
                description: meta.get("description").map(|s| s.trim().to_string()),
                prompt: (!trimmed_body.is_empty()).then_some(trimmed_body),
                model: get("model"),
                mode: get("mode").map(|s| s.to_ascii_lowercase()),
                disable: get("disabled").or_else(|| get("disable")).and_then(|s| parse_bool(&s)),
                hidden: get("hidden").and_then(|s| parse_bool(&s)),
                path: md_path,
            };
            apply_patch(&stem, patch, scope, builtins, scoped, all_ids);
        }
    }
}

fn strip_md_ext(rel: &str) -> String {
    if rel.len() >= 3 && rel[rel.len() - 3..].eq_ignore_ascii_case(".md") {
        rel[..rel.len() - 3].to_string()
    } else {
        rel.to_string()
    }
}

fn apply_patch(
    id: &str,
    patch: AgentPatch,
    scope: AgentScope,
    builtins: &mut HashMap<String, Entry>,
    scoped: &mut HashMap<String, Entry>,
    all_ids: &mut BTreeSet<String>,
) {
    let key = id.to_ascii_lowercase();
    all_ids.insert(id.to_string());

    if matches!(key.as_str(), "build" | "plan") {
        if let Some(entry) = builtins.get_mut(&key) {
            if let Some(n) = patch.name.filter(|n| !n.eq_ignore_ascii_case(id)) {
                entry.name = n;
            }
            if let Some(d) = patch.description {
                entry.description = d;
            }
            if let Some(p) = patch.prompt {
                entry.prompt = p;
            }
            if let Some(m) = patch.model {
                entry.model = Some(m);
            }
            if let Some(mode) = patch.mode {
                entry.mode = Some(mode);
            }
            if let Some(dis) = patch.disable {
                entry.disable = dis;
            }
            if let Some(hid) = patch.hidden {
                entry.hidden = hid;
            }
            entry.path = Some(patch.path);
        }
        return;
    }

    if let Some(entry) = scoped.get_mut(&key) {
        if let Some(n) = patch.name {
            entry.name = n;
        }
        if let Some(d) = patch.description {
            entry.description = d;
        }
        if let Some(p) = patch.prompt {
            entry.prompt = p;
        }
        if let Some(m) = patch.model {
            entry.model = Some(m);
        }
        if let Some(mode) = patch.mode {
            entry.mode = Some(mode);
        }
        if let Some(dis) = patch.disable {
            entry.disable = dis;
        }
        if let Some(hid) = patch.hidden {
            entry.hidden = hid;
        }
        entry.path = Some(patch.path);
        return;
    }

    scoped.insert(
        key,
        Entry {
            id: id.to_string(),
            name: patch.name.unwrap_or_else(|| id.to_string()),
            description: patch.description.unwrap_or_default(),
            prompt: patch.prompt.unwrap_or_default(),
            model: patch.model,
            path: Some(patch.path),
            scope,
            mode: patch.mode,
            disable: patch.disable.unwrap_or(false),
            hidden: patch.hidden.unwrap_or(false),
        },
    );
}

fn parse_bool(s: &str) -> Option<bool> {
    match s.trim().to_ascii_lowercase().as_str() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

/// (frontmatter, body). Uses `serde_yaml_ng` with a line-based fallback matching `extend.rs`.
fn frontmatter(text: &str) -> (BTreeMap<String, String>, String) {
    let t = text.strip_prefix('\u{feff}').unwrap_or(text).replace("\r\n", "\n");
    let t = t.trim_start_matches('\n');
    let mut meta = BTreeMap::new();
    let Some(rest) = t.strip_prefix("---").and_then(|r| r.trim_start_matches([' ', '\t']).strip_prefix('\n')) else {
        return (meta, t.to_string());
    };
    let mut end = None;
    let mut at = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            end = Some((at, at + line.len()));
            break;
        }
        at += line.len();
    }
    let Some((stop, body)) = end else {
        return (meta, t.to_string());
    };
    let head = &rest[..stop];
    if let Ok(serde_yaml_ng::Value::Mapping(m)) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(head) {
        for (k, v) in m {
            let v = match v {
                serde_yaml_ng::Value::String(s) => s,
                serde_yaml_ng::Value::Number(n) => n.to_string(),
                serde_yaml_ng::Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            if let Some(k) = k.as_str() {
                meta.insert(k.to_lowercase(), v.trim().to_string());
            }
        }
    } else {
        let mut last: Option<String> = None;
        for line in head.lines() {
            if line.starts_with([' ', '\t']) {
                if let Some(v) = last.as_ref().and_then(|k| meta.get_mut(k)) {
                    if !v.is_empty() {
                        v.push(' ');
                    }
                    v.push_str(line.trim());
                }
            } else if let Some((k, v)) = line.split_once(':') {
                let v = v.trim();
                let v = if matches!(v, "|" | ">" | "|-" | ">-") { "" } else { v.trim_matches(['"', '\'']) };
                let k = k.trim().to_lowercase();
                meta.insert(k.clone(), v.to_string());
                last = Some(k);
            }
        }
    }
    (meta, rest[body..].trim_start_matches('\n').to_string())
}

fn is_forbidden_secret(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let ext = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    matches!(
        name.as_str(),
        "auth.json" | "credentials.json" | "credentials" | ".npmrc" | ".netrc" | ".pypirc"
    ) || name == ".env"
        || name.starts_with(".env.")
        || matches!(
            ext.as_str(),
            "pem" | "key" | "pfx" | "p12" | "ppk" | "jks" | "keystore" | "kdbx" | "asc" | "gpg"
        )
}

fn resolve_file_ref(spec: &str, source_dir: &Path, scope_root: &Path) -> Option<String> {
    let s = spec.trim();
    if s.is_empty()
        || s.contains("://")
        || s.starts_with("http:")
        || s.starts_with("https:")
        || s.starts_with("file:")
        || s.starts_with('~')
        || s.starts_with("\\\\")
        || s.chars().any(|c| c.is_control() || matches!(c, '*' | '?' | '<' | '>' | '|' | '"'))
    {
        return None;
    }

    let p = Path::new(s);
    let mut candidates = Vec::new();
    if p.is_absolute() {
        candidates.push(p.to_path_buf());
    } else if !(s.starts_with('/') || s.starts_with('\\')) {
        if path_starts_with(source_dir, scope_root) {
            candidates.push(source_dir.join(p));
        }
        candidates.push(scope_root.join(p));
    }

    for cand in candidates {
        let Some(canon) = confine_file(scope_root, &cand) else {
            continue;
        };
        if is_forbidden_secret(&canon) {
            return None;
        }
        if let Ok(text) = read_capped_utf8(&canon, MAX_PROMPT_FILE_BYTES) {
            return Some(text);
        }
    }
    None
}

fn expand_file_refs(
    prompt: &str,
    source_dir: &Path,
    scope_root: &Path,
    cfg_path: &str,
    cfg_rel: &str,
    warnings: &mut Vec<ConfigWarning>,
) -> String {
    let mut out = String::with_capacity(prompt.len());
    let mut rest = prompt;

    while let Some(start) = rest.find("{file:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 6..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let spec = &after[..end];
        if spec.contains(['\n', '\r']) {
            out.push_str(&rest[start..start + 6 + end + 1]);
            rest = &after[end + 1..];
            continue;
        }
        match resolve_file_ref(spec, source_dir, scope_root) {
            Some(content) => out.push_str(content.trim_end()),
            None => warnings.push(ConfigWarning {
                path: cfg_path.to_string(),
                rel: cfg_rel.to_string(),
                message: "Skipped an agent prompt {file:...} reference that is missing, restricted, or outside the allowed folder.".into(),
            }),
        }
        rest = &after[end + 1..];
    }

    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::testing::Temp;

    #[test]
    fn discovers_markdown_jsonc_file_refs_and_excludes_outside_or_auth() {
        let outside = Temp::new();
        outside.put("outside.md", "OUTSIDE_SECRET");
        let global = Temp::new();
        global.put("auth.json", r#"{"token":"DO_NOT_READ"}"#);
        global.put("agent/global-helper.md", "---\nname: Global Helper\ndescription: Helps globally\nmodel: openai/gpt-5\n---\nBe concise.");
        global.put("opencode.json", r#"{"agent":{"from-global":{"description":"Global JSON","prompt":"{file:./auth.json}Hi"}}}"#);

        let proj = Temp::new();
        proj.put("prompts/system.md", "Follow strict types.");
        proj.put(
            ".opencode/agents/reviewer.md",
            "---\nname: Reviewer\ndescription: Reviews code: carefully\nmode: primary\nmodel: anthropic/claude-sonnet\n---\nReview PRs.",
        );
        proj.put(".opencode/agent/architect.md", "---\ndescription: Designs systems\n---\nDesign carefully.");
        proj.put(".opencode/agents/helper.md", "---\nname: Helper\nmode: subagent\n---\nSubagent body.");
        proj.put(".opencode/agents/wild-file.md", "---\nname: WildSub\nmode: subagent\n---\nWild subagent.");
        proj.put(".opencode/agents/sub/nested-sub.md", "---\nmode: subagent\n---\nNested subagent.");
        proj.put(".opencode/agents/sub/named-nested.md", "---\nname: NestedNamed\nmode: subagent\n---\nNamed nested subagent.");
        proj.put(".opencode/agents/disabled.md", "---\ndisable: true\n---\nDisabled body.");
        proj.put(
            "opencode.json",
            "\u{feff}{\n  // JSONC agent config\n  \"agent\": {\n    \"json-agent\": {\n      \"description\": \"From JSON\",\n      \"prompt\": \"{file:./prompts/system.md}\\n{file:../outside.md}\",\n      \"model\": \"opencode-go/deepseek-v4.1-flash\",\n    },\n    \"explore\": {\n      \"description\": \"Custom explore\"\n    },\n  },\n}",
        );

        let (report, resolved, all_ids) = discover_with_global(&proj.0, Some(&global.0));
        let ui_ids: Vec<&str> = report.agents.iter().filter(|a| !a.helper).map(|a| a.id.as_str()).collect();
        assert!(["helper", "sub/nested-sub", "explore"].iter().all(|id| report.agents.iter().any(|a| a.id == *id && a.helper)));
        assert_eq!(ui_ids[0], "build");
        assert_eq!(ui_ids[1], "plan");
        assert!(ui_ids.contains(&"reviewer"));
        assert!(ui_ids.contains(&"architect"));
        assert!(ui_ids.contains(&"json-agent"));
        assert!(ui_ids.contains(&"global-helper"));
        assert!(ui_ids.contains(&"from-global"));
        assert!(!ui_ids.contains(&"helper"), "subagent hidden from UI");
        assert!(!ui_ids.contains(&"disabled"), "disabled hidden from UI");
        assert!(!ui_ids.contains(&"explore"), "explore stays subagent by default");

        // All discovered IDs including subagents, frontmatter names, nested paths, and disabled are present for permission locking.
        for id in [
            "build",
            "plan",
            "explore",
            "general",
            "compaction",
            "title",
            "summary",
            "helper",
            "Helper",
            "wild-file",
            "WildSub",
            "sub/nested-sub",
            "sub/named-nested",
            "NestedNamed",
            "disabled",
            "reviewer",
            "Reviewer",
            "json-agent",
        ] {
            assert!(all_ids.iter().any(|x| x == id), "missing {id} in all_ids");
        }
        assert!(!ui_ids.contains(&"sub/nested-sub"));

        let json_agent = resolved.iter().find(|a| a.id == "json-agent").unwrap();
        assert!(json_agent.prompt.contains("Follow strict types."));
        assert!(!json_agent.prompt.contains("OUTSIDE_SECRET"));
        assert_eq!(json_agent.model.as_deref(), Some("opencode-go/deepseek-v4.1-flash"));

        let from_global = resolved.iter().find(|a| a.id == "from-global").unwrap();
        assert!(!from_global.prompt.contains("DO_NOT_READ"));
        assert_eq!(from_global.prompt, "Hi");
        assert!(!report.warnings.is_empty());

        let ui_reviewer = report.agents.iter().find(|a| a.id == "reviewer").unwrap();
        assert_eq!(ui_reviewer.scope, AgentScope::Project);
        assert_eq!(ui_reviewer.model.as_deref(), Some("anthropic/claude-sonnet"));
        assert_eq!(ui_reviewer.description, "Reviews code: carefully");

        let ui_global = report.agents.iter().find(|a| a.id == "global-helper").unwrap();
        assert_eq!(ui_global.scope, AgentScope::Global);
    }

    #[test]
    fn build_and_plan_overrides_update_builtins_and_project_shadows_global() {
        let global = Temp::new();
        global.put("agents/shared.md", "---\nname: Global Shared\ndescription: Global desc\n---\nGlobal body");
        global.put("agents/global-cut.md", "---\nname: Global Cut\n---\nGlobal cut body");
        global.put("opencode.json", r#"{"agent":{"plan":{"model":"global/plan-model"}}}"#);

        let proj = Temp::new();
        proj.put(".opencode/agents/global-cut.md", "---\ndisable: true\n---\nDisabled in project");
        proj.put(
            "opencode.jsonc",
            r#"{
                "agent": {
                    "build": { "description": "Custom Build", "prompt": "Be strict.", "model": "anthropic/opus" },
                    "plan": { "description": "Custom Plan" },
                    "shared": { "name": "Project Shared", "description": "Project desc", "prompt": "Project body" },
                    "general": { "mode": "primary", "description": "Promoted general" }
                }
            }"#,
        );

        let (report, resolved, all_ids) = discover_with_global(&proj.0, Some(&global.0));
        assert!(!report.agents.iter().any(|a| a.id == "global-cut"));
        assert!(all_ids.iter().any(|id| id == "global-cut"));
        assert_eq!(report.agents.iter().filter(|a| a.id == "build").count(), 1);
        assert_eq!(report.agents.iter().filter(|a| a.id == "plan").count(), 1);
        assert_eq!(report.agents.iter().filter(|a| a.id == "shared").count(), 1);

        let build = &report.agents[0];
        assert_eq!((build.id.as_str(), build.name.as_str(), build.scope, build.description.as_str()), ("build", "Build", AgentScope::Builtin, "Custom Build"));
        assert_eq!(build.model.as_deref(), Some("anthropic/opus"));
        assert_eq!(resolved[0].prompt, "Be strict.");

        let plan = &report.agents[1];
        assert_eq!((plan.id.as_str(), plan.name.as_str(), plan.scope, plan.description.as_str()), ("plan", "Plan", AgentScope::Builtin, "Custom Plan"));
        assert_eq!(plan.model.as_deref(), Some("global/plan-model"));
        assert!(resolved[1].prompt.contains("Plan mode"));

        let shared = report.agents.iter().find(|a| a.id == "shared").unwrap();
        assert_eq!((shared.scope, shared.name.as_str()), (AgentScope::Project, "Project Shared"));
        assert_eq!(resolved.iter().find(|a| a.id == "shared").unwrap().prompt, "Project body");

        assert!(report.agents.iter().any(|a| a.id == "general"));
    }

    #[test]
    fn agents_above_the_folder_in_subfolders_and_in_the_new_format() {
        let t = Temp::new();
        t.put("opencode.json", r#"{"default_agent":"lead","agents":{"lead":{"system":"Old words","mode":"all"},"far":{"system":"Far"}}}"#);
        t.put(".opencode/agents/team/reviewer.md", "---\ndescription: Team review\n---\nReview.");
        t.put(".opencode/agents/off.md", "---\ndisabled: true\n---\nOff.");
        t.put(".opencode/modes/quick.md", "Be quick.");
        t.put("apps/web/opencode.jsonc", r#"{"agents":{"lead":{"system":"Near words"},"far":{"disabled":true}}}"#);
        let (r, resolved, ids) = discover_with_global(&t.0.join("apps/web"), None);
        let by = |id: &str| resolved.iter().find(|a| a.id == id);
        assert_eq!(by("lead").unwrap().prompt, "Near words");
        assert_eq!(by("team/reviewer").unwrap().prompt, "Review.");
        assert!(by("quick").is_some() && by("off").is_none() && by("far").is_none());
        assert_eq!(r.default_agent.as_deref(), Some("lead"));
        assert!(["far", "off", "team/reviewer"].iter().all(|i| ids.iter().any(|x| x == i)), "every one is locked to the app's permissions");
        t.put("apps/web/.opencode/opencode.json", r#"{"default_agent":"build"}"#);
        assert_eq!(discover_with_global(&t.0.join("apps/web"), None).0.default_agent, None);
    }
}
