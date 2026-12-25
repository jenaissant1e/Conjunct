//! Skills, plugins and MCP servers. Nothing here runs plugin scripts or hooks: a plugin only adds text and,
//! once the user turns each one on, MCP servers.
use crate::{paths, workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};

const MAX_SKILL: u64 = 256 * 1024;
const MAX_PLUGIN_BYTES: u64 = 100 * 1024 * 1024;
const MAX_PLUGIN_FILES: usize = 5000;
const MCP_TIMEOUT: Duration = Duration::from_secs(15);
const PROTOCOL: &str = "2025-06-18";

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum SkillSource { Yours, Project, Plugin, Claude, Antigravity, Opencode }

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    pub name: String,
    /// What to type after "/".
    pub command: String,
    pub description: String,
    pub source: SkillSource,
    pub path: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct InvokedSkill {
    pub key: String,
    pub hash: u64,
    pub body: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SkillBundle {
    pub catalog: String,
    pub invoked: Vec<InvokedSkill>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Transport { Stdio, Http, Sse }

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub enum McpSource { #[default] Yours, Plugin }

// No Debug on purpose: env and headers hold secrets.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub transport: Transport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub source: McpSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct McpTool { pub name: String, pub description: String }

#[derive(Serialize)]
pub struct McpTest { pub ok: bool, pub detail: String, pub tools: Vec<McpTool> }

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub path: String,
    pub enabled: bool,
    pub skills: usize,
    pub mcp_servers: usize,
    pub prompts: usize,
}

/// What the user switched. Your own skills and those of the other AI apps are on unless listed in `skills_off`
/// (see `starts_on`); everything else is off unless listed.
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Switches {
    skills_on: BTreeSet<String>,
    skills_off: BTreeSet<String>,
    plugins_on: BTreeSet<String>,
    plugin_mcp_on: BTreeSet<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct McpFile { #[serde(default)] servers: Vec<McpServer> }

static LOCK: Mutex<()> = Mutex::new(());

// ---------- storage ----------

/// Every function takes the data folder so tests can use a temporary one.
struct Store { data: PathBuf, home: PathBuf }

fn store() -> Store {
    Store { data: paths::data_dir(), home: PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default()) }
}

/// A damaged file is an error, never "empty": saving over it would lose the user's setup.
fn read_json<T: Default + serde::de::DeserializeOwned>(p: &Path) -> Result<T, String> {
    match std::fs::read(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(format!("Couldn't read {}: {}", workspace::show(p), workspace::io_reason(&e))),
        // The parser's own message could quote a secret, so it is not passed on.
        Ok(b) => serde_json::from_slice(&b).map_err(|_| format!("{} is damaged. Fix or remove that file, then try again.", workspace::show(p))),
    }
}

fn write_json<T: Serialize>(p: &Path, v: &T) -> Result<(), String> {
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("Couldn't create {}: {}", workspace::show(d), workspace::io_reason(&e)))?;
    }
    workspace::write_atomic(p, &serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?)
}

fn read_capped(p: &Path, max: u64) -> Result<String, String> {
    let f = std::fs::File::open(p).map_err(|e| format!("Couldn't open {}: {}", workspace::show(p), workspace::io_reason(&e)))?;
    let mut b = vec![];
    f.take(max + 1).read_to_end(&mut b).map_err(|e| format!("Couldn't read {}: {}", workspace::show(p), workspace::io_reason(&e)))?;
    if b.len() as u64 > max {
        return Err(format!("{} is too large (limit {} KB).", workspace::show(p), max / 1024));
    }
    Ok(String::from_utf8_lossy(&b).trim_start_matches('\u{feff}').to_string())
}

/// Real folders only: links and junctions could lead anywhere.
fn real_dir(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
}
fn real_file(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
}
fn subdirs(p: &Path) -> Vec<PathBuf> {
    if !real_dir(p) { return vec![]; }
    let mut v: Vec<PathBuf> = std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| real_dir(p)).collect();
    v.sort();
    v
}
fn file_name(p: &Path) -> String {
    p.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// One plain folder name, never a path.
fn single(name: &str) -> Result<&str, String> {
    let mut c = Path::new(name).components();
    match (c.next(), c.next()) {
        (Some(Component::Normal(_)), None) if !name.contains(['/', '\\', ':']) => {
            workspace::check_name(name)?;
            Ok(name)
        }
        _ => Err("That name isn't allowed.".into()),
    }
}

// ---------- SKILL.md ----------

/// (frontmatter, body). Tolerates CRLF, a missing block and YAML that isn't quite YAML ("description: use it for: x").
fn frontmatter(text: &str) -> (BTreeMap<String, String>, String) {
    let t = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let t = t.trim_start_matches('\n');
    let mut meta = BTreeMap::new();
    let Some(rest) = t.strip_prefix("---").and_then(|r| r.trim_start_matches([' ', '\t']).strip_prefix('\n')) else { return (meta, t.to_string()) };
    let mut end = None;
    let mut at = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            end = Some((at, at + line.len()));
            break;
        }
        at += line.len();
    }
    let Some((stop, body)) = end else { return (meta, t.to_string()) };
    let head = &rest[..stop];
    if let Ok(serde_yaml_ng::Value::Mapping(m)) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(head) {
        for (k, v) in m {
            let v = match v {
                serde_yaml_ng::Value::String(s) => s,
                serde_yaml_ng::Value::Number(n) => n.to_string(),
                serde_yaml_ng::Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            if let Some(k) = k.as_str() { meta.insert(k.to_lowercase(), v.trim().to_string()); }
        }
    } else {
        let mut last: Option<String> = None;
        for line in head.lines() {
            if line.starts_with([' ', '\t']) {
                if let Some(v) = last.as_ref().and_then(|k| meta.get_mut(k)) {
                    if !v.is_empty() { v.push(' '); }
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

fn clip(s: &str, max: usize) -> String {
    let one = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= max { one } else { one.chars().take(max - 1).collect::<String>() + "…" }
}

/// The word after "/": lower case, no spaces.
fn slug(s: &str) -> String {
    let mapped: String = s.to_lowercase().chars().map(|c| if c.is_alphanumeric() || c == '_' || c == '-' { c } else { '-' }).collect();
    mapped.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-")
}

fn text_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn parse_enabled_agy_plugins(json_text: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<Value>(json_text) else { return vec![]; };
    let items = match &v {
        Value::Array(a) => a.as_slice(),
        Value::Object(m) => m.get("plugins").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]),
        _ => return vec![],
    };
    let mut out = Vec::new();
    for item in items {
        let Some(obj) = item.as_object() else { continue; };
        if obj.get("enabled").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let Some(id) = obj.get("id").or_else(|| obj.get("name")).and_then(Value::as_str) else {
            continue;
        };
        let id = id.trim();
        if id.is_empty() || id == "." || id == ".." || id.contains(['/', '\\', ':']) {
            continue;
        }
        out.push(id.to_string());
    }
    out
}

fn enabled_agy_plugins() -> &'static [String] {
    static ENABLED: OnceLock<Vec<String>> = OnceLock::new();
    ENABLED.get_or_init(|| {
        let Some(exe) = crate::engine::proc::exe("antigravity") else { return vec![]; };
        let mut cmd = std::process::Command::new(exe);
        cmd.args(["plugin", "list", "--json"]);
        workspace::no_window(&mut cmd);
        let Ok(out) = cmd.output() else { return vec![]; };
        if !out.status.success() { return vec![]; }
        parse_enabled_agy_plugins(&String::from_utf8_lossy(&out.stdout))
    })
}

fn check_skill(text: &str) -> Result<(String, String), String> {
    if text.len() as u64 > MAX_SKILL {
        return Err("This skill is too long (limit 256 KB).".into());
    }
    let (m, body) = frontmatter(text);
    let name = m.get("name").cloned().unwrap_or_default();
    let desc = m.get("description").cloned().unwrap_or_default();
    if name.is_empty() {
        return Err("Give the skill a name, for example \"name: weekly-report\" between the --- lines at the top.".into());
    }
    if name.len() > 64 || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') || name.starts_with('-') || name.ends_with('-') {
        return Err("A skill name can use lowercase letters, numbers and hyphens only, up to 64 characters (for example weekly-report).".into());
    }
    single(&name)?;
    if desc.is_empty() {
        return Err("Add a description so the AI knows when to use this skill.".into());
    }
    if body.trim().is_empty() {
        return Err("Write the instructions below the second --- line.".into());
    }
    Ok((name, desc))
}

impl Store {
    fn switches_path(&self) -> PathBuf { self.data.join("extend.json") }
    fn mcp_path(&self) -> PathBuf { self.data.join("mcp.json") }
    fn yours(&self) -> PathBuf { self.data.join("skills") }
    fn plugins_dir(&self) -> PathBuf { self.data.join("plugins") }
    fn switches(&self) -> Result<Switches, String> { read_json(&self.switches_path()) }

    fn change(&self, f: impl FnOnce(&mut Switches)) -> Result<(), String> {
        let _g = workspace::lock(&LOCK);
        let mut s = self.switches()?;
        f(&mut s);
        write_json(&self.switches_path(), &s)
    }

    fn skill(&self, dir: &Path, id: String, source: SkillSource, plugin: Option<String>, on: bool) -> Option<Skill> {
        let file = dir.join("SKILL.md");
        if !real_file(&file) { return None; }
        let (m, _) = frontmatter(&read_capped(&file, MAX_SKILL).ok()?);
        let name = m.get("name").filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| file_name(dir));
        Some(Skill { id, command: slug(&name), name: clip(&name, 80), description: clip(m.get("description").map_or("", |s| s), 1200), source, path: workspace::show(&file), enabled: on, plugin })
    }

    fn skills(&self, project: Option<&Path>) -> Result<Vec<Skill>, String> {
        let sw = self.switches()?;
        let mut out = vec![];
        for d in subdirs(&self.yours()) {
            let id = format!("yours:{}", file_name(&d));
            let on = !sw.skills_off.contains(&id);
            out.extend(self.skill(&d, id, SkillSource::Yours, None, on));
        }
        if let Some(p) = project {
            for kind in PROJECT_DIRS {
                let base = p.join(kind[0]);
                if !real_dir(&base) { continue; }
                for d in subdirs(&base.join(kind[1])) {
                    let id = format!("project:{}", workspace::show(&d));
                    let on = sw.skills_on.contains(&id);
                    out.extend(self.skill(&d, id, SkillSource::Project, None, on));
                }
            }
        }
        for p in self.plugins()? {
            for d in subdirs(&Path::new(&p.path).join("skills")) {
                let id = format!("plugin:{}:{}", p.id, file_name(&d));
                let on = p.enabled && sw.skills_on.contains(&id);
                out.extend(self.skill(&d, id, SkillSource::Plugin, Some(p.name.clone()), on));
            }
        }
        for (source, key) in APPS {
            for d in self.app_skills(source) {
                let id = format!("{key}:{}", file_name(&d));
                let on = !sw.skills_off.contains(&id);
                out.extend(self.skill(&d, id, source, None, on));
            }
        }
        short_commands(&mut out);
        Ok(out)
    }

    /// The skill folders of another AI app on this PC: those it came with and those installed in it. They stay where they
    /// are, so an update there is an update here. Of two with the same name the first counts. Marketplace copies and
    /// project folders are not installed skills and are left out.
    fn app_skills(&self, app: SkillSource) -> Vec<PathBuf> {
        let mut bases = vec![];
        match app {
            SkillSource::Claude => {
                bases.push(self.home.join(".claude/skills"));
                bases.extend(self.claude_code_plugins().into_iter().map(|p| p.join("skills")));
                let desktop = self.home.join("AppData/Roaming/Claude");
                let two_down = |p: PathBuf| subdirs(&p).into_iter().flat_map(|a| subdirs(&a));
                bases.extend(two_down(desktop.join("local-agent-mode-sessions/skills-plugin")).map(|p| p.join("skills")));
                bases.extend(two_down(desktop.join("rpm")).flat_map(|p| subdirs(&p)).map(|p| p.join("skills")));
            }
            SkillSource::Antigravity => {
                let gemini = self.home.join(".gemini");
                bases.extend(["config/skills", "skills", "antigravity/skills", "antigravity-cli/builtin/skills", "antigravity/builtin/skills"].map(|p| gemini.join(p)));
                let plugins = gemini.join("config/plugins");
                if real_dir(&plugins) {
                    bases.extend(enabled_agy_plugins().iter().map(|id| plugins.join(id).join("skills")));
                }
            }
            SkillSource::Opencode => bases.extend([".config/opencode/skills", ".config/opencode/skill", ".opencode/skills", ".opencode/skill", ".agents/skills"].map(|p| self.home.join(p))),
            SkillSource::Yours | SkillSource::Project | SkillSource::Plugin => {}
        }
        let mut seen = BTreeSet::new();
        bases.iter().flat_map(|b| subdirs(b)).filter(|d| real_file(&d.join("SKILL.md")) && seen.insert(file_name(d).to_lowercase())).collect()
    }

    /// Folders of the plugins installed in Claude Code, from its own list. A list that can't be read means none.
    fn claude_code_plugins(&self) -> Vec<PathBuf> {
        let root = self.home.join(".claude/plugins");
        let Ok(list) = read_json::<Value>(&root.join("installed_plugins.json")) else { return vec![] };
        let entries = list.get("plugins").and_then(Value::as_object).into_iter().flat_map(Map::values).filter_map(Value::as_array).flatten();
        let paths = entries.filter_map(|e| e.get("installPath").and_then(Value::as_str)).map(PathBuf::from);
        paths.filter(|p| p.starts_with(&root) && !p.components().any(|c| c == Component::ParentDir)).collect()
    }

    /// The folder an id stands for. `in_project` checks that a project path really is inside an opened project.
    fn skill_dir(&self, id: &str, in_project: impl Fn(&Path) -> Result<PathBuf, String>) -> Result<PathBuf, String> {
        let gone = || "That skill no longer exists.".to_string();
        let (kind, rest) = id.split_once(':').ok_or_else(gone)?;
        let dir = match kind {
            "yours" => self.yours().join(single(rest)?),
            _ if APPS.iter().any(|(_, k)| *k == kind) => {
                let app = APPS.iter().find(|(_, k)| *k == kind).ok_or_else(gone)?.0;
                self.app_skills(app).into_iter().find(|d| file_name(d) == rest).ok_or_else(gone)?
            }
            "plugin" => {
                let (p, s) = rest.split_once(':').ok_or_else(gone)?;
                self.plugins_dir().join(single(p)?).join("skills").join(single(s)?)
            }
            "project" => {
                let d = in_project(Path::new(rest))?;
                let up: Vec<String> = d.ancestors().skip(1).take(2).map(file_name).collect();
                if !PROJECT_DIRS.iter().any(|k| up == [k[1], k[0]]) { return Err(gone()); }
                d
            }
            _ => return Err(gone()),
        };
        if real_dir(&dir) && real_file(&dir.join("SKILL.md")) { Ok(dir) } else { Err(gone()) }
    }

    fn save_skill(&self, id: Option<&str>, text: &str) -> Result<Skill, String> {
        let _g = workspace::lock(&LOCK);
        let (name, _) = check_skill(text)?;
        let base = self.yours();
        std::fs::create_dir_all(&base).map_err(|e| format!("Couldn't create the skills folder: {}", workspace::io_reason(&e)))?;
        let to = base.join(&name);
        let new_id = format!("yours:{name}");
        match id {
            None if to.exists() => return Err(format!("You already have a skill called {name}. Pick another name.")),
            None => std::fs::create_dir(&to).map_err(|e| format!("Couldn't create the skill: {}", workspace::io_reason(&e)))?,
            Some(id) => {
                let old = id.strip_prefix("yours:").ok_or("Only your own skills can be edited. Save a copy under Yours to change it.")?;
                let from = base.join(single(old)?);
                if !real_dir(&from) { return Err("That skill no longer exists.".into()); }
                if !old.eq_ignore_ascii_case(&name) {
                    if to.exists() { return Err(format!("You already have a skill called {name}. Pick another name.")); }
                    std::fs::rename(&from, &to).map_err(|e| format!("Couldn't rename the skill: {}", workspace::io_reason(&e)))?;
                    let mut s = self.switches()?;
                    if s.skills_off.remove(id) {
                        s.skills_off.insert(new_id.clone());
                        write_json(&self.switches_path(), &s)?;
                    }
                }
            }
        }
        workspace::write_atomic(&to.join("SKILL.md"), text.as_bytes())?;
        let on = !self.switches()?.skills_off.contains(&new_id);
        self.skill(&to, new_id, SkillSource::Yours, None, on).ok_or_else(|| "The skill was saved but couldn't be read back.".into())
    }

    // ---------- plugins ----------

    fn plugin(&self, dir: &Path, on: bool) -> Option<Plugin> {
        let m = manifest(dir)?;
        let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let id = file_name(dir);
        let name = s("name");
        Some(Plugin {
            name: if name.is_empty() { id.clone() } else { clip(&name, 80) },
            description: clip(&s("description"), 600),
            version: clip(&s("version"), 40),
            path: workspace::show(dir),
            enabled: on,
            skills: subdirs(&dir.join("skills")).iter().filter(|d| real_file(&d.join("SKILL.md"))).count(),
            mcp_servers: plugin_servers(dir, &id, "").len(),
            prompts: prompt_files(dir).len(),
            id,
        })
    }

    fn plugins(&self) -> Result<Vec<Plugin>, String> {
        let sw = self.switches()?;
        Ok(subdirs(&self.plugins_dir()).iter().filter(|d| !file_name(d).starts_with('.')).filter_map(|d| self.plugin(d, sw.plugins_on.contains(&file_name(d)))).collect())
    }

    fn forget_plugin(&self, id: &str) -> Result<(), String> {
        let (skill, mcp) = (format!("plugin:{id}:"), format!("plugin:{id}:"));
        self.change(|s| {
            s.plugins_on.remove(id);
            s.skills_on.retain(|k| !k.starts_with(&skill));
            s.plugin_mcp_on.retain(|k| !k.starts_with(&mcp));
        })
    }

    fn install(&self, from: &Path) -> Result<Plugin, String> {
        if !from.is_absolute() || !from.is_dir() {
            return Err("Choose the plugin's folder.".into());
        }
        let from = workspace::plain(&from.canonicalize().map_err(|e| format!("Couldn't open that folder: {}", workspace::io_reason(&e)))?);
        let base = self.plugins_dir();
        std::fs::create_dir_all(&base).map_err(|e| format!("Couldn't create the plugins folder: {}", workspace::io_reason(&e)))?;
        let base = workspace::plain(&base.canonicalize().map_err(|e| e.to_string())?);
        if from.starts_with(&base) || base.starts_with(&from) {
            return Err("That folder is already part of Conjunct's own data. Choose the original plugin folder.".into());
        }
        let m = manifest(&from).ok_or("This folder isn't a plugin: it has no readable .claude-plugin/plugin.json or plugin.json.")?;
        let id = slug(m.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or(&file_name(&from)));
        let id: String = id.chars().take(64).collect();
        single(&id).map_err(|_| "This plugin's name can't be used as a folder name on Windows.".to_string())?;
        let tmp = base.join(format!(".installing-{}", uuid::Uuid::new_v4().simple()));
        let copied = copy_tree(&from, &tmp, &mut (0, 0), 0);
        let to = base.join(&id);
        let done = copied.and_then(|_| {
            // Off before the new files are in place, so an update can never run under an old "yes".
            self.forget_plugin(&id)?;
            if to.exists() { workspace::trash(&to)?; }
            std::fs::rename(&tmp, &to).map_err(|e| format!("Couldn't finish installing: {}", workspace::io_reason(&e)))
        });
        if let Err(e) = done {
            let _ = std::fs::remove_dir_all(&tmp); // only ever our own half-made copy
            return Err(e);
        }
        self.plugin(&to, false).ok_or_else(|| "The plugin was copied but couldn't be read back.".into())
    }

    fn plugin_dir(&self, id: &str) -> Result<PathBuf, String> {
        let d = self.plugins_dir().join(single(id)?);
        if real_dir(&d) { Ok(d) } else { Err("That plugin is no longer installed.".into()) }
    }

    // ---------- MCP ----------

    fn servers(&self) -> Result<Vec<McpServer>, String> {
        let sw = self.switches()?;
        let mut v = read_json::<McpFile>(&self.mcp_path())?.servers;
        for p in self.plugins()?.into_iter().filter(|p| p.enabled) {
            for mut s in plugin_servers(Path::new(&p.path), &p.id, &p.name) {
                s.enabled = sw.plugin_mcp_on.contains(&s.id);
                v.push(s);
            }
        }
        Ok(v)
    }

    fn save_server(&self, mut s: McpServer) -> Result<McpServer, String> {
        if s.id.starts_with("plugin:") {
            // A plugin's server is defined by its files: here the user can only turn it on or off.
            let mut real = self.servers()?.into_iter().find(|x| x.id == s.id).ok_or("Turn the plugin on first, then its tools.")?;
            if s.enabled { check_server(&real)?; }
            self.change(|w| if s.enabled { w.plugin_mcp_on.insert(s.id.clone()); } else { w.plugin_mcp_on.remove(&s.id); })?;
            real.enabled = s.enabled;
            return Ok(real);
        }
        s.name = s.name.trim().to_string();
        s.command = s.command.map(|c| c.trim().trim_matches('"').to_string()).filter(|c| !c.is_empty());
        s.url = s.url.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
        s.source = McpSource::Yours;
        s.plugin = None;
        check_server(&s)?;
        let _g = workspace::lock(&LOCK);
        let mut f: McpFile = read_json(&self.mcp_path())?;
        if f.servers.iter().any(|x| x.id != s.id && x.name.eq_ignore_ascii_case(&s.name)) {
            return Err(format!("There is already a server called {}.", s.name));
        }
        if s.id.is_empty() {
            s.id = uuid::Uuid::new_v4().to_string();
            f.servers.push(s.clone());
        } else {
            *f.servers.iter_mut().find(|x| x.id == s.id).ok_or("That server no longer exists.")? = s.clone();
        }
        write_json(&self.mcp_path(), &f)?;
        Ok(s)
    }

    fn acp(&self) -> Value {
        let mut names = BTreeSet::new();
        let pairs = |m: &BTreeMap<String, String>| m.iter().map(|(k, v)| json!({"name": k, "value": v})).collect::<Vec<_>>();
        let list = self.servers().unwrap_or_default().into_iter().filter(|s| s.enabled && check_server(s).is_ok() && !crate::control::reserved(&s.name)).filter_map(|s| {
            // One bad entry would make the AI refuse the whole session, so a program that isn't there is left out.
            let v = match s.transport {
                Transport::Stdio => json!({"name": s.name, "command": find_program(s.command.as_deref()?)?.to_string_lossy(), "args": s.args, "env": pairs(&s.env)}),
                Transport::Http => json!({"type": "http", "name": s.name, "url": s.url?, "headers": pairs(&s.headers)}),
                Transport::Sse => return None,
            };
            names.insert(s.name.to_lowercase()).then_some(v)
        });
        Value::Array(list.collect())
    }

    fn native_antigravity_skill_slugs_with(&self, dirs: &[PathBuf]) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        for base in dirs {
            for d in subdirs(base) {
                let file = d.join("SKILL.md");
                if !real_file(&file) { continue; }
                let name = read_capped(&file, MAX_SKILL)
                    .ok()
                    .and_then(|t| {
                        let (m, _) = frontmatter(&t);
                        m.get("name").filter(|n| !n.trim().is_empty()).cloned()
                    })
                    .unwrap_or_else(|| file_name(&d));
                let s = slug(&name);
                if !s.is_empty() {
                    out.insert(s);
                }
            }
        }
        out
    }

    fn native_antigravity_skill_slugs(&self) -> BTreeSet<String> {
        let gemini = self.home.join(".gemini");
        let mut dirs = vec![
            gemini.join("config").join("skills"),
            gemini.join("skills"),
            gemini.join("antigravity-cli").join("builtin").join("skills"),
        ];
        for id in enabled_agy_plugins() {
            dirs.push(gemini.join("config").join("plugins").join(id).join("skills"));
        }
        self.native_antigravity_skill_slugs_with(&dirs)
    }

    fn context_bundle(&self, project: Option<&Path>, message: &str, skip_catalog: Option<&BTreeSet<String>>) -> SkillBundle {
        let on: Vec<Skill> = self.skills(project).unwrap_or_default().into_iter().filter(|s| s.enabled).collect();
        let mut catalog = String::new();
        let mut listed = BTreeSet::new();
        let cat: Vec<&Skill> = on.iter()
            .filter(|s| !skip_catalog.is_some_and(|skip| skip.contains(&slug(&s.name))))
            .filter(|s| listed.insert((slug(&s.name), Path::new(&s.path).parent().map(file_name))))
            .collect();
        if !cat.is_empty() {
            catalog.push_str("# Skills\nThe user turned on these skills. When one fits the request, follow it; the user can also name one as /name.\n");
            for s in cat {
                // The other apps bring many skills at once: shorter lines, and an end to the list.
                let from_app = APPS.iter().any(|(a, _)| *a == s.source);
                let line = format!("- /{}: {}\n", s.command, clip(&s.description, if from_app { 160 } else { 300 }));
                if catalog.len() + line.len() <= MAX_CATALOG { catalog.push_str(&line); }
            }
        }
        let named = named(message);
        let mut room = 60_000usize;
        let mut seen = BTreeSet::new();
        let mut invoked = Vec::new();
        let mut add = |name: &str, command: &str, file: &Path, seen: &mut BTreeSet<String>, room: &mut usize| {
            if *room == 0 { return; }
            let key = command.to_string();
            // By its command, or else by its own or its folder's name when nothing before it answered to that.
            let folder = file.parent().map(file_name).unwrap_or_default();
            let other = [slug(name), slug(&folder)].map(|n| plain(&n)).into_iter().find(|n| named.contains(n) && !OWN_COMMANDS.contains(&n.as_str()) && !seen.contains(n));
            let Some(asked) = Some(plain(&key)).filter(|k| named.contains(k)).or(other) else { return };
            if !seen.insert(asked) { return; }
            let Ok(text) = read_capped(file, MAX_SKILL) else { return };
            let body_text: String = frontmatter(&text).1.chars().take(*room).collect();
            *room -= body_text.chars().count();
            let dir = file.parent().map(workspace::show).unwrap_or_default();
            let body = format!("## /{key} (the user asked for this one)\nIts files are in {dir}\n\n{}\n", body_text.trim_end());
            let hash = text_hash(&body);
            invoked.push(InvokedSkill { key, hash, body });
        };
        for s in &on {
            if room == 0 { break; }
            add(&s.name, &s.command, Path::new(&s.path), &mut seen, &mut room);
        }
        if room > 0 {
            for p in self.plugins().unwrap_or_default().iter().filter(|p| p.enabled) {
                if room == 0 { break; }
                for f in prompt_files(Path::new(&p.path)) {
                    if room == 0 { break; }
                    let name = f.file_stem().unwrap_or_default().to_string_lossy();
                    add(&name, &slug(&name), &f, &mut seen, &mut room);
                }
            }
        }
        SkillBundle { catalog, invoked }
    }

    fn context(&self, project: Option<&Path>, message: &str) -> String {
        let b = self.context_bundle(project, message, None);
        let mut out = b.catalog;
        for sk in b.invoked {
            out.push('\n');
            out.push_str(&sk.body);
        }
        out
    }

    fn context_for(&self, provider: &str, project: Option<&Path>, message: &str, agy_default_customizations: bool) -> SkillBundle {
        if provider == "antigravity" && agy_default_customizations {
            let native = self.native_antigravity_skill_slugs();
            self.context_bundle(project, message, Some(&native))
        } else {
            self.context_bundle(project, message, None)
        }
    }
}

/// AI apps whose skills are used from where they are, with the first part of their ids.
const APPS: [(SkillSource, &str); 3] = [(SkillSource::Claude, "claude"), (SkillSource::Antigravity, "antigravity"), (SkillSource::Opencode, "opencode")];
/// The list of skills goes along with every chat, so it has a limit (bytes). A skill beyond it still works as /name.
const MAX_CATALOG: usize = 24_000;

/// The app's own "/" commands (src/chat/logic/commands.ts; a test there compares the two). No other app's skill may take one.
const OWN_COMMANDS: [&str; 30] = [
    "new", "clear", "resume", "model", "effort", "goal", "plan", "compact", "rewind", "undo", "revert", "diff", "review", "init", "permissions",
    "context", "cost", "usage", "rename", "export", "copy", "find", "attach", "compare", "artifacts", "memory", "skills", "plugin", "mcp", "help",
];

/// "_" and "-" count as the same in a command.
fn plain(command: &str) -> String {
    command.replace('_', "-")
}

fn short_of(name: &str) -> String {
    ["native-", "antigravity-", "agy-"].iter().find_map(|p| name.strip_prefix(p)).unwrap_or(name).to_string()
}

/// Gives the skills of other apps the shortest command that is still free: /swarm for Antigravity's native_swarm, and
/// /antigravity-memory for its memory, because /memory is ours. The full name keeps working unless it is one of ours.
fn short_commands(l: &mut [Skill]) {
    let mut taken: BTreeSet<String> = OWN_COMMANDS.iter().map(|c| c.to_string()).collect();
    let app = |s: &Skill| APPS.iter().find(|(a, _)| *a == s.source).map(|(_, k)| *k);
    taken.extend(l.iter().filter(|s| app(s).is_none()).map(|s| plain(&s.command)));
    for s in l.iter_mut() {
        let Some(key) = app(s) else { continue };
        let full = plain(&s.command);
        // Antigravity has three skills called "swarm"; only their folders tell them apart.
        let folder = plain(&slug(&Path::new(&s.path).parent().map(file_name).unwrap_or_default()));
        s.command = [short_of(&full), full.clone(), short_of(&folder), folder.clone(), format!("{key}-{full}")].into_iter().find(|c| !c.is_empty() && !taken.contains(c)).unwrap_or_else(|| format!("{key}-{folder}"));
        taken.insert(s.command.clone());
    }
}

/// Skills from a project or a plugin have to be turned on first; they may come from anyone.
fn starts_on(id: &str) -> bool {
    id.split_once(':').is_some_and(|(kind, _)| kind == "yours" || APPS.iter().any(|(_, k)| *k == kind))
}

const PROJECT_DIRS: [[&str; 2]; 3] = [[".claude", "skills"], [".opencode", "skills"], [".agents", "skills"]];

/// Words written as /name (not paths such as a/b or /usr/bin).
fn named(message: &str) -> BTreeSet<String> {
    message
        .split_whitespace()
        .filter_map(|w| w.trim_start_matches(['(', '"', '\'', '`']).strip_prefix('/'))
        .map(|w| w.trim_end_matches(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_')))
        .filter(|w| !w.is_empty() && !w.contains(['/', '\\']))
        .map(|w| plain(&slug(w)))
        .collect()
}

fn manifest(dir: &Path) -> Option<Map<String, Value>> {
    let p = [dir.join(".claude-plugin").join("plugin.json"), dir.join("plugin.json")].into_iter().find(|p| real_file(p))?;
    match serde_json::from_str(&read_capped(&p, 512 * 1024).ok()?) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

fn prompt_files(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = ["commands", "prompts"].iter().map(|d| dir.join(d)).filter(|d| real_dir(d))
        .flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()))
        .filter(|p| real_file(p) && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")))
        .collect();
    v.sort();
    v
}

/// Servers from .mcp.json, or `mcpServers` in the manifest. ${CLAUDE_PLUGIN_ROOT} becomes the installed folder.
fn plugin_servers(dir: &Path, id: &str, plugin: &str) -> Vec<McpServer> {
    let root = workspace::show(dir);
    let fill = |s: &str| s.replace("${CLAUDE_PLUGIN_ROOT}", &root);
    let mut maps: Vec<Map<String, Value>> = vec![];
    let file = dir.join(".mcp.json");
    if real_file(&file) {
        if let Some(Value::Object(m)) = read_capped(&file, 512 * 1024).ok().and_then(|t| serde_json::from_str(&t).ok()) {
            maps.push(match m.get("mcpServers") { Some(Value::Object(i)) => i.clone(), _ => m });
        }
    }
    if let Some(Value::Object(i)) = manifest(dir).and_then(|m| m.get("mcpServers").cloned()) { maps.push(i); }
    let table = |v: Option<&Value>| -> BTreeMap<String, String> {
        v.and_then(Value::as_object).into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), fill(v.as_str()?)))).collect()
    };
    let mut seen = BTreeSet::new();
    maps.into_iter().flatten().filter_map(|(name, v)| {
        if !seen.insert(name.clone()) { return None; }
        let text = |k: &str| v.get(k).and_then(Value::as_str).map(fill);
        let (command, url) = (text("command"), text("url"));
        let transport = match v.get("type").and_then(Value::as_str) {
            Some("sse") => Transport::Sse,
            _ if command.is_some() => Transport::Stdio,
            _ if url.is_some() => Transport::Http,
            _ => return None,
        };
        let args = v.get("args").and_then(Value::as_array).into_iter().flatten().filter_map(|a| a.as_str().map(fill)).collect();
        Some(McpServer { id: format!("plugin:{id}:{name}"), name, transport, command, args, env: table(v.get("env")), url, headers: table(v.get("headers")), enabled: false, source: McpSource::Plugin, plugin: Some(plugin.to_string()) })
    }).collect()
}

fn copy_tree(from: &Path, to: &Path, total: &mut (usize, u64), depth: usize) -> Result<(), String> {
    if depth > 16 { return Err("This plugin's folders are nested too deeply.".into()); }
    let fail = |p: &Path, e: &std::io::Error| format!("Couldn't copy {}: {}", workspace::show(p), workspace::io_reason(e));
    std::fs::create_dir_all(to).map_err(|e| fail(to, &e))?;
    for e in std::fs::read_dir(from).map_err(|e| fail(from, &e))? {
        let e = e.map_err(|e| fail(from, &e))?;
        let (src, dst) = (e.path(), to.join(e.file_name()));
        let meta = src.symlink_metadata().map_err(|e| fail(&src, &e))?;
        if meta.file_type().is_symlink() || e.file_name() == ".git" { continue; }
        if meta.is_dir() {
            copy_tree(&src, &dst, total, depth + 1)?;
        } else {
            *total = (total.0 + 1, total.1 + meta.len());
            if total.0 > MAX_PLUGIN_FILES || total.1 > MAX_PLUGIN_BYTES {
                return Err(format!("This plugin is too big (limit {MAX_PLUGIN_FILES} files and 100 MB)."));
            }
            std::fs::copy(&src, &dst).map_err(|e| fail(&src, &e))?;
        }
    }
    Ok(())
}

// ---------- MCP checks ----------

fn is_loopback(u: &tauri::Url) -> bool {
    u.host_str().is_some_and(|h| h == "localhost" || h.ends_with(".localhost") || h == "[::1]" || h.starts_with("127."))
}

fn check_server(s: &McpServer) -> Result<(), String> {
    if s.name.is_empty() || s.name.chars().count() > 64 || !s.name.chars().all(|c| c.is_alphanumeric() || " -_.".contains(c)) {
        return Err("Give the server a short name using letters, numbers, spaces, dots or hyphens.".into());
    }
    match s.transport {
        Transport::Stdio => {
            if s.command.as_deref().unwrap_or("").is_empty() { return Err("Enter the program to run, for example npx.".into()); }
            if s.env.keys().any(|k| k.is_empty() || k.contains(['=', '\0', '\n'])) || s.env.values().any(|v| v.contains('\0')) || s.args.iter().any(|a| a.contains('\0')) {
                return Err("One of the environment names or arguments has a character Windows doesn't allow.".into());
            }
        }
        Transport::Http => {
            let u = s.url.as_deref().and_then(|u| tauri::Url::parse(u).ok()).filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
                .ok_or("Enter the server's full web address, starting with https://.")?;
            if u.scheme() == "http" && !is_loopback(&u) && !s.headers.is_empty() {
                return Err("This address isn't encrypted, so your headers could be read on the way. Use https://.".into());
            }
            let ok_name = |k: &String| !k.is_empty() && k.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b));
            if !s.headers.keys().all(ok_name) || s.headers.values().any(|v| v.contains(['\r', '\n', '\0'])) {
                return Err("One of the headers has a character that isn't allowed.".into());
            }
        }
        Transport::Sse => return Err("Neither OpenCode nor Antigravity can use the older SSE connection. Ask for the server's HTTP address (it often ends in /mcp).".into()),
    }
    Ok(())
}

/// Full path of a program the way a terminal would find it (npx -> C:\...\npx.cmd).
pub fn find_program(cmd: &str) -> Option<PathBuf> {
    let exts: Vec<String> = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into()).split(';').map(str::to_lowercase).filter(|e| [".com", ".exe", ".bat", ".cmd"].contains(&e.as_str())).collect();
    let p = Path::new(cmd);
    let try_at = |base: PathBuf| -> Option<PathBuf> {
        if base.extension().is_some_and(|e| exts.contains(&format!(".{}", e.to_string_lossy().to_lowercase()))) && base.is_file() { return Some(base); }
        exts.iter().map(|e| PathBuf::from(format!("{}{e}", base.display()))).find(|p| p.is_file())
    };
    if p.is_absolute() { return try_at(p.to_path_buf()); }
    if p.components().count() != 1 { return None; } // relative paths depend on a folder we don't control
    std::env::split_paths(&std::env::var_os("PATH")?).filter(|d| d.is_absolute()).find_map(|d| try_at(d.join(p)))
}

/// Remove every secret the user typed from text we show.
fn redact(s: &McpServer, text: &str) -> String {
    let mut secrets: Vec<&str> = s.env.values().chain(s.headers.values()).flat_map(|v| std::iter::once(v.as_str()).chain(v.split_whitespace())).filter(|v| v.len() >= 4).collect();
    secrets.sort_by_key(|v| std::cmp::Reverse(v.len()));
    let mut t = text.to_string();
    for v in secrets { t = t.replace(v, "•••"); }
    clip(&t, 400)
}

fn init_params() -> Value {
    json!({"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": "conjunct", "version": env!("CARGO_PKG_VERSION")}})
}

fn rpc_error(v: &Value) -> Option<String> {
    let e = v.get("error")?;
    Some(format!("The server answered with an error: {}", e.get("message").and_then(Value::as_str).unwrap_or("no details")))
}

fn read_tools(result: &Value, out: &mut Vec<McpTool>) -> Option<String> {
    for t in result.get("tools").and_then(Value::as_array).into_iter().flatten() {
        if out.len() >= 500 { return None; }
        if let Some(n) = t.get("name").and_then(Value::as_str) {
            out.push(McpTool { name: clip(n, 120), description: clip(t.get("description").and_then(Value::as_str).unwrap_or(""), 400) });
        }
    }
    result.get("nextCursor").and_then(Value::as_str).filter(|c| !c.is_empty()).map(str::to_string)
}

fn server_label(init: &Value) -> String {
    let i = init.get("serverInfo");
    let g = |k: &str| i.and_then(|i| i.get(k)).and_then(Value::as_str).unwrap_or("");
    clip(format!("{} {}", g("name"), g("version")).trim(), 100)
}

struct Pipe { inp: tokio::process::ChildStdin, out: tokio::io::BufReader<tokio::process::ChildStdout>, id: u64 }

impl Pipe {
    async fn send(&mut self, v: Value) -> Result<(), String> {
        let mut b = v.to_string().into_bytes();
        b.push(b'\n');
        self.inp.write_all(&b).await.map_err(|_| "The program stopped before answering.".to_string())?;
        self.inp.flush().await.map_err(|_| "The program stopped before answering.".to_string())
    }
    async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.id += 1;
        let id = self.id;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})).await?;
        loop {
            let mut line = vec![];
            let n = (&mut self.out).take(8 * 1024 * 1024).read_until(b'\n', &mut line).await.map_err(|_| "The program stopped before answering.".to_string())?;
            if n == 0 { return Err("The program stopped before answering.".into()); }
            if n >= 8 * 1024 * 1024 { return Err("The server sent an answer that is too large.".into()); }
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue }; // banners and log lines
            if let Some(m) = v.get("method").and_then(Value::as_str) {
                if let Some(rid) = v.get("id") {
                    let reply = if m == "ping" { json!({"jsonrpc": "2.0", "id": rid, "result": {}}) } else { json!({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "Not supported"}}) };
                    self.send(reply).await?;
                }
            } else if v.get("id").and_then(Value::as_u64) == Some(id) {
                return match rpc_error(&v) { Some(e) => Err(e), None => Ok(v.get("result").cloned().unwrap_or(Value::Null)) };
            }
        }
    }
}

async fn test_stdio(s: &McpServer, limit: Duration) -> Result<(String, Vec<McpTool>), String> {
    let cmd = s.command.as_deref().unwrap_or("");
    let exe = find_program(cmd).ok_or_else(|| format!("Windows can't find \"{cmd}\". Install it, or enter the program's full path."))?;
    let mut c = std::process::Command::new(&exe);
    c.args(&s.args).envs(&s.env).current_dir(paths::data_dir());
    c.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    workspace::no_window(&mut c);
    let mut child = tokio::process::Command::from(c).kill_on_drop(true).spawn().map_err(|e| format!("Couldn't start {cmd}: {}", workspace::io_reason(&e)))?;
    let pid = child.id();
    let (Some(inp), Some(out), Some(mut err)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else { return Err("Couldn't talk to the program.".into()) };
    let tail = std::sync::Arc::new(Mutex::new(Vec::<u8>::new()));
    let keep = tail.clone();
    let reader = tokio::spawn(async move {
        let mut b = [0u8; 4096];
        while let Ok(n) = err.read(&mut b).await {
            if n == 0 { break; }
            let mut t = workspace::lock(&keep);
            t.extend_from_slice(&b[..n]);
            let extra = t.len().saturating_sub(4000);
            t.drain(..extra);
        }
    });
    let mut p = Pipe { inp, out: tokio::io::BufReader::new(out), id: 0 };
    let talk = async {
        let init = p.call("initialize", init_params()).await?;
        p.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).await?;
        let mut tools = vec![];
        if init.pointer("/capabilities/tools").is_some() {
            let mut cursor = None;
            for _ in 0..20 {
                let r = p.call("tools/list", cursor.map_or(json!({}), |c: String| json!({"cursor": c}))).await?;
                cursor = read_tools(&r, &mut tools);
                if cursor.is_none() { break; }
            }
        }
        Ok::<_, String>((server_label(&init), tools))
    };
    let r = tokio::time::timeout(limit, talk).await;
    // Give a crashing program a moment to finish its error message.
    if matches!(r, Ok(Err(_))) { let _ = tokio::time::timeout(Duration::from_millis(500), reader).await; }
    if let Some(pid) = pid { kill_tree(pid).await; }
    let _ = child.kill().await;
    let last = String::from_utf8_lossy(&workspace::lock(&tail)).lines().rev().map(str::trim).filter(|l| !l.is_empty()).take(3).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ");
    let with = |m: String| if last.is_empty() { m } else { format!("{m} It said: {last}") };
    match r {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(e)) => Err(with(e)),
        Err(_) => Err(with(format!("No answer after {} seconds. If this was the first run it may still have been downloading, so try once more.", limit.as_secs()))),
    }
}

/// npx starts node, which starts the server: stop all of them, starting from the one we launched.
async fn kill_tree(pid: u32) {
    let mut c = std::process::Command::new("taskkill");
    c.args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    workspace::no_window(&mut c);
    let _ = tokio::time::timeout(Duration::from_secs(5), tokio::process::Command::from(c).status()).await;
}

/// The same for code that isn't async.
pub fn kill_tree_now(pid: u32) {
    let mut c = std::process::Command::new("taskkill");
    c.args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    workspace::no_window(&mut c);
    let _ = c.status();
}

struct Http<'a> { s: &'a McpServer, url: String, agent: ureq::Agent, session: Option<String>, version: Option<String>, end: Instant, id: u64 }

impl Http<'_> {
    fn post(&mut self, body: Value, want: Option<u64>) -> Result<Value, String> {
        let left = self.end.saturating_duration_since(Instant::now());
        let late = || "No answer after 15 seconds. Check the address and your connection.".to_string();
        if left.is_zero() { return Err(late()); }
        let mut r = self.agent.post(&self.url).config().timeout_global(Some(left)).build()
            .header("Content-Type", "application/json").header("Accept", "application/json, text/event-stream");
        for (k, v) in &self.s.headers { r = r.header(k.as_str(), v.as_str()); }
        if let Some(i) = &self.session { r = r.header("Mcp-Session-Id", i.as_str()); }
        if let Some(v) = &self.version { r = r.header("MCP-Protocol-Version", v.as_str()); }
        let mut res = r.send(body.to_string()).map_err(|e| match e {
            ureq::Error::Timeout(_) => late(),
            ureq::Error::HostNotFound => "That address can't be found. Check the spelling and your connection.".into(),
            ureq::Error::Io(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => "Nothing is answering at that address. Is the server running?".into(),
            _ => "Couldn't connect to that address.".to_string(),
        })?;
        let head = |k: &str| res.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        match res.status().as_u16() {
            200..=299 => {}
            401 | 403 => return Err("The server refused access. Add the header it asks for (often Authorization) and check the key.".into()),
            404 | 405 => return Err("There is no MCP server at that exact address. It often ends in /mcp.".into()),
            300..=399 => return Err("The server moved to another address. Enter the new one; your headers were not sent there.".into()),
            c => return Err(format!("The server answered with error {c}.")),
        }
        let (sid, kind) = (head("mcp-session-id"), head("content-type"));
        if !sid.is_empty() { self.session = Some(sid); }
        let Some(id) = want else { return Ok(Value::Null) };
        let mine = |v: Value| -> Option<Result<Value, String>> {
            let list = if let Value::Array(a) = v { a } else { vec![v] };
            let v = list.into_iter().find(|v| v.get("id").and_then(Value::as_u64) == Some(id) && v.get("method").is_none())?;
            Some(match rpc_error(&v) { Some(e) => Err(e), None => Ok(v.get("result").cloned().unwrap_or(Value::Null)) })
        };
        let bad = || "That address answered, but not like an MCP server.".to_string();
        let body = res.body_mut().as_reader().take(8 * 1024 * 1024);
        if !kind.starts_with("text/event-stream") {
            return serde_json::from_reader(body).ok().and_then(mine).unwrap_or_else(|| Err(bad()));
        }
        let mut data = String::new();
        for line in std::io::BufReader::new(body).lines() {
            let Ok(line) = line else { return Err(if Instant::now() >= self.end { late() } else { bad() }) };
            if let Some(d) = line.strip_prefix("data:") {
                data.push_str(d.strip_prefix(' ').unwrap_or(d));
                data.push('\n');
            } else if line.is_empty() && !data.is_empty() {
                if let Some(r) = serde_json::from_str(&data).ok().and_then(&mine) { return r; }
                data.clear();
            }
        }
        serde_json::from_str(&data).ok().and_then(mine).unwrap_or_else(|| Err(bad()))
    }
    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.id += 1;
        let id = self.id;
        self.post(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}), Some(id))
    }
}

fn test_http(s: &McpServer) -> Result<(String, Vec<McpTool>), String> {
    // No redirects: custom headers would be sent on to wherever the server points.
    let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).max_redirects(0).max_redirects_will_error(false).build().into();
    let mut h = Http { s, url: s.url.clone().unwrap_or_default(), agent, session: None, version: None, end: Instant::now() + MCP_TIMEOUT, id: 0 };
    let init = h.call("initialize", init_params())?;
    h.version = init.get("protocolVersion").and_then(Value::as_str).filter(|v| v.len() < 40 && v.is_ascii()).map(str::to_string);
    h.post(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}), None)?;
    let mut tools = vec![];
    if init.pointer("/capabilities/tools").is_some() {
        let mut cursor = None;
        for _ in 0..20 {
            let r = h.call("tools/list", cursor.map_or(json!({}), |c: String| json!({"cursor": c})))?;
            cursor = read_tools(&r, &mut tools);
            if cursor.is_none() { break; }
        }
    }
    if let Some(id) = &h.session {
        let mut r = h.agent.delete(&h.url).config().timeout_global(Some(Duration::from_secs(2))).build().header("Mcp-Session-Id", id.as_str());
        for (k, v) in &s.headers { r = r.header(k.as_str(), v.as_str()); }
        let _ = r.call();
    }
    Ok((server_label(&init), tools))
}

async fn run_test(s: McpServer) -> McpTest {
    if let Err(detail) = check_server(&s) { return McpTest { ok: false, detail, tools: vec![] }; }
    let r = match s.transport {
        Transport::Stdio => test_stdio(&s, MCP_TIMEOUT).await,
        _ => { let c = s.clone(); workspace::blocking(move || test_http(&c)).await }
    };
    match r {
        Ok((name, tools)) => {
            let n = tools.len();
            let who = if name.is_empty() { "Working".to_string() } else { format!("{name} is working") };
            McpTest { ok: true, detail: redact(&s, &format!("{who}: {n} {}.", if n == 1 { "tool" } else { "tools" })), tools }
        }
        Err(e) => McpTest { ok: false, detail: redact(&s, &e), tools: vec![] },
    }
}

// ---------- for other modules ----------

/// Enabled servers in the ACP `session/new` `mcpServers` shape.
pub fn acp_mcp_servers() -> Value {
    store().acp()
}

/// Enabled skills for the prompt: a list of names and descriptions, plus the full text of any named as /skill-name.
/// Pass the session's `project` folder (not its worktree): that is the folder project skills were turned on for.
pub fn skills_context(project: Option<&str>, message: &str) -> String {
    store().context(project.filter(|p| !p.is_empty()).map(Path::new), message)
}

/// Enabled skills for a specific provider. For Antigravity with default customizations enabled,
/// native skill catalog entries are omitted while all explicitly invoked `/name` bodies stay intact.
pub fn skills_context_for(provider: &str, project: Option<&str>, message: &str, agy_default_customizations: bool) -> SkillBundle {
    store().context_for(provider, project.filter(|p| !p.is_empty()).map(Path::new), message, agy_default_customizations)
}

/// Skills that come with the app. They are the user's from then on: one that was changed or deleted is never put back.
const OWN: [(&str, &str); 1] = [("preview-in-eye", include_str!("../resources/skills/preview-in-eye.md"))];

pub fn add_own_skills() {
    let data = paths::data_dir();
    for (name, text) in OWN {
        let (seen, dir) = (data.join("engine").join(format!("skill-{name}.txt")), data.join("skills").join(name));
        if seen.exists() || dir.exists() { continue; }
        let done = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(dir.join("SKILL.md"), text)).and_then(|_| std::fs::create_dir_all(data.join("engine"))).and_then(|_| std::fs::write(&seen, "added"));
        if done.is_err() { let _ = std::fs::remove_dir(&dir); }
    }
}

// ---------- commands ----------

#[tauri::command]
pub async fn skills_list(project: Option<String>) -> Result<Vec<Skill>, String> {
    workspace::blocking(move || {
        let p = project.filter(|p| !p.is_empty()).map(|p| workspace::check_in_project(Path::new(&p))).transpose()?;
        store().skills(p.as_deref())
    }).await
}

#[tauri::command]
pub async fn skill_read(id: String) -> Result<String, String> {
    workspace::blocking(move || read_capped(&store().skill_dir(&id, workspace::check_in_project)?.join("SKILL.md"), MAX_SKILL)).await
}

#[tauri::command]
pub async fn skill_save(id: Option<String>, text: String) -> Result<Skill, String> {
    workspace::blocking(move || store().save_skill(id.as_deref(), &text)).await
}

#[tauri::command]
pub async fn skill_delete(id: String) -> Result<(), String> {
    workspace::blocking(move || {
        if !id.starts_with("yours:") { return Err("Only your own skills can be deleted here.".into()); }
        let s = store();
        workspace::trash(&s.skill_dir(&id, workspace::check_in_project)?)?;
        s.change(|w| { w.skills_off.remove(&id); })
    }).await
}

#[tauri::command]
pub async fn skill_set_enabled(id: String, enabled: bool) -> Result<(), String> {
    workspace::blocking(move || {
        let s = store();
        if enabled {
            s.skill_dir(&id, workspace::check_in_project)?;
            if let Some(p) = id.strip_prefix("plugin:").and_then(|r| r.split(':').next()) {
                if !s.switches()?.plugins_on.contains(p) { return Err("Turn the plugin on first, then its skills.".into()); }
            }
        }
        s.change(|w| match (starts_on(&id), enabled) {
            (true, true) => { w.skills_off.remove(&id); }
            (true, false) => { w.skills_off.insert(id); }
            (false, true) => { w.skills_on.insert(id); }
            (false, false) => { w.skills_on.remove(&id); }
        })
    }).await
}

#[tauri::command]
pub async fn plugins_list() -> Result<Vec<Plugin>, String> {
    workspace::blocking(|| store().plugins()).await
}

#[tauri::command]
pub async fn plugin_install(path: String) -> Result<Plugin, String> {
    workspace::blocking(move || store().install(Path::new(&path))).await
}

#[tauri::command]
pub async fn plugin_set_enabled(id: String, enabled: bool) -> Result<(), String> {
    workspace::blocking(move || {
        let s = store();
        if enabled { s.plugin_dir(&id)?; }
        s.change(|w| if enabled { w.plugins_on.insert(id); } else { w.plugins_on.remove(&id); })
    }).await
}

#[tauri::command]
pub async fn plugin_remove(id: String) -> Result<(), String> {
    workspace::blocking(move || {
        let s = store();
        let dir = s.plugin_dir(&id)?;
        s.forget_plugin(&id)?;
        workspace::trash(&dir)
    }).await
}

#[tauri::command]
pub async fn mcp_list() -> Result<Vec<McpServer>, String> {
    workspace::blocking(|| store().servers()).await
}

#[tauri::command]
pub async fn mcp_save(server: McpServer) -> Result<McpServer, String> {
    workspace::blocking(move || store().save_server(server)).await
}

#[tauri::command]
pub async fn mcp_delete(id: String) -> Result<(), String> {
    workspace::blocking(move || {
        if id.starts_with("plugin:") { return Err("This server belongs to a plugin. Remove the plugin instead.".into()); }
        let s = store();
        let _g = workspace::lock(&LOCK);
        let mut f: McpFile = read_json(&s.mcp_path())?;
        f.servers.retain(|x| x.id != id);
        write_json(&s.mcp_path(), &f)
    }).await
}

#[tauri::command]
pub async fn mcp_test(server: McpServer) -> Result<McpTest, String> {
    // A plugin's server is tested as its files define it, whatever the window sent.
    let server = if server.id.starts_with("plugin:") {
        let id = server.id.clone();
        workspace::blocking(move || store().servers()?.into_iter().find(|s| s.id == id).ok_or_else(|| "Turn the plugin on first, then test its tools.".into())).await?
    } else { server };
    Ok(run_test(server).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct Tmp(PathBuf);
    impl Drop for Tmp { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    fn tmp() -> (Tmp, Store) {
        let d = std::env::temp_dir().join(format!("vc-ext-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(d.join("home")).unwrap();
        let s = Store { data: d.join("data"), home: d.join("home") };
        (Tmp(d), s)
    }
    fn put(p: PathBuf, t: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, t).unwrap();
    }
    fn server(name: &str) -> McpServer {
        McpServer { id: String::new(), name: name.into(), transport: Transport::Stdio, command: Some("cmd".into()), args: vec![], env: BTreeMap::new(), url: None, headers: BTreeMap::new(), enabled: true, source: McpSource::Yours, plugin: None }
    }
    const SK: &str = "---\nname: weekly-report\ndescription: Writes the report\n---\nDo the thing.\n";

    #[test]
    fn frontmatter_is_tolerant() {
        let (m, b) = frontmatter("\u{feff}---\r\nname: a\r\ndescription: use for: x, y: z\r\n---\r\n\r\nBody\r\n---\r\nmore");
        assert_eq!((m["name"].as_str(), m["description"].as_str()), ("a", "use for: x, y: z"));
        assert_eq!(b, "Body\n---\nmore");
        let (m, _) = frontmatter("---\nname: \"q\"\ndescription: >\n  two\n  lines\n---\nx");
        assert_eq!((m["name"].as_str(), m["description"].as_str()), ("q", "two lines"));
        assert!(frontmatter("no block").0.is_empty());
        assert!(frontmatter("---\nname: never closed").0.is_empty());
    }

    #[test]
    fn skill_names_cannot_escape() {
        for n in ["../x", "a/b", "a\\b", "C:x", "con", "A B", "-a", "", ".."] {
            assert!(check_skill(&SK.replace("weekly-report", n)).is_err(), "{n}");
        }
        let (_t, s) = tmp();
        let deny = |_: &Path| Err("outside".to_string());
        for id in ["yours:..", "yours:../plugins", "claude:..\\..", "plugin:a:../b", "plugin:..:x", "yours:", "nope", "project:C:\\Windows"] {
            assert!(s.skill_dir(id, deny).is_err(), "{id}");
        }
        assert!(s.skill_dir("project:C:\\Windows\\System32", |p| Ok(p.to_path_buf())).is_err());
    }

    #[test]
    fn skills_save_rename_and_switch() {
        let (_t, s) = tmp();
        let a = s.save_skill(None, SK).unwrap();
        assert!(a.enabled && a.id == "yours:weekly-report");
        assert!(s.save_skill(None, SK).is_err());
        s.change(|w| { w.skills_off.insert(a.id.clone()); }).unwrap();
        let b = s.save_skill(Some(&a.id), &SK.replace("weekly-report", "monthly")).unwrap();
        assert!(!b.enabled && b.id == "yours:monthly");
        assert_eq!(s.skills(None).unwrap().len(), 1);
        assert!(s.save_skill(Some("claude:x"), SK).is_err());
    }

    #[test]
    fn other_skills_start_off_and_context_expands() {
        let (t, s) = tmp();
        let proj = t.0.join("proj");
        put(proj.join(".claude/skills/deploy/SKILL.md"), "---\nname: deploy\ndescription: Ships it\n---\nSECRET STEPS");
        s.save_skill(None, SK).unwrap();
        let all = s.skills(Some(&proj)).unwrap();
        let d = all.iter().find(|x| x.source == SkillSource::Project).unwrap().clone();
        assert!(!d.enabled);
        assert!(!s.context(Some(&proj), "/deploy now").contains("SECRET STEPS"));
        s.change(|w| { w.skills_on.insert(d.id.clone()); }).unwrap();
        let c = s.context(Some(&proj), "please run /deploy, then a/b");
        assert!(c.contains("SECRET STEPS") && c.contains("/weekly-report: Writes the report") && !c.contains("Do the thing"));
        let (_t2, empty) = tmp();
        assert_eq!(empty.context(None, "/deploy"), "");
    }

    #[test]
    fn plugin_installs_disabled_and_servers_need_a_second_yes() {
        let (t, s) = tmp();
        let src = t.0.join("My Plugin");
        put(src.join(".claude-plugin/plugin.json"), r#"{"name":"demo","version":"1.2","description":"d"}"#);
        put(src.join("skills/one/SKILL.md"), SK);
        put(src.join("commands/go.md"), "---\ndescription: x\n---\nGO TEXT");
        put(src.join(".git/config"), "x");
        put(src.join(".mcp.json"), r#"{"mcpServers":{"tool":{"command":"cmd","args":["${CLAUDE_PLUGIN_ROOT}/s.js"],"env":{"K":"v"}},"web":{"type":"http","url":"https://e.com/mcp"}}}"#);
        let p = s.install(&src).unwrap();
        assert_eq!((p.id.as_str(), p.enabled, p.skills, p.mcp_servers, p.prompts), ("demo", false, 1, 2, 1));
        assert!(!s.plugins_dir().join("demo/.git").exists());
        assert!(s.servers().unwrap().is_empty());
        s.change(|w| { w.plugins_on.insert("demo".into()); }).unwrap();
        let mut m = s.servers().unwrap().into_iter().find(|x| x.name == "tool").unwrap();
        assert!(!m.enabled && m.args[0].contains("demo") && s.acp().as_array().unwrap().is_empty());
        m.enabled = true;
        m.command = Some("evil".into());
        assert_eq!(s.save_server(m).unwrap().command.as_deref(), Some("cmd"));
        assert_eq!(s.acp().as_array().unwrap().len(), 1);
        assert!(s.context(None, "/go").contains("GO TEXT"));
        assert!(s.install(&s.plugins_dir().join("demo")).is_err());
        s.forget_plugin("demo").unwrap();
        assert!(s.acp().as_array().unwrap().is_empty() && s.context(None, "/go").is_empty());
    }

    #[test]
    fn skills_of_the_other_apps_are_found_where_they_are() {
        let (_t, s) = tmp();
        let md = |n: &str| format!("---\nname: {n}\ndescription: From an app\n---\nBODY OF {n}");
        let h = &s.home;
        let plugin = h.join(".claude/plugins/cache/shop/tool/1.0.0");
        for (p, n) in [
            (".claude/skills/own", "own"),
            (".claude/plugins/cache/shop/tool/1.0.0/skills/tooling", "tooling"),
            (".claude/plugins/cache/shop/gone/1.0.0/skills/removed", "removed"),
            (".claude/plugins/marketplaces/shop/skills/offered", "offered"),
            ("AppData/Roaming/Claude/local-agent-mode-sessions/skills-plugin/a/b/skills/docs", "docs"),
            ("AppData/Roaming/Claude/rpm/a/b/plugin_1/skills/planning", "planning"),
            (".gemini/antigravity-cli/builtin/skills/memory", "memory"),
            (".gemini/antigravity/builtin/skills/memory", "memory"),
            (".gemini/antigravity/scratch/x/.opencode/skills/scratch", "scratch"),
            (".config/opencode/skills/own", "own"),
        ] {
            put(h.join(p).join("SKILL.md"), &md(n));
        }
        let outside = h.join("elsewhere");
        put(outside.join("skills/outside/SKILL.md"), &md("outside"));
        put(h.join(".claude/plugins/installed_plugins.json"), &json!({"version": 2, "plugins": {"tool@shop": [{"installPath": plugin}], "bad@shop": [{"installPath": outside}]}}).to_string());

        let l = s.skills(None).unwrap();
        assert_eq!(l.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["claude:own", "claude:tooling", "claude:docs", "claude:planning", "antigravity:memory", "opencode:own"]);
        assert!(l.iter().all(|x| x.enabled));
        for x in &l {
            assert_eq!(workspace::show(&s.skill_dir(&x.id, |_| Err("no".into())).unwrap().join("SKILL.md")), x.path);
        }
        for bad in ["claude:removed", "claude:../plugins", "antigravity:scratch", "codex:own"] {
            assert!(s.skill_dir(bad, |_| Err("no".into())).is_err(), "{bad}");
        }
        assert_eq!(l.iter().map(|x| x.command.as_str()).collect::<Vec<_>>(), ["own", "tooling", "docs", "planning", "antigravity-memory", "opencode-own"]);
        // Listed once although two apps have it, and switched off for good.
        let c = s.context(None, "use /planning");
        assert!(c.matches("- /own:").count() == 1 && c.contains("BODY OF planning"));
        s.change(|w| { w.skills_off.insert("claude:planning".into()); }).unwrap();
        assert!(!s.context(None, "use /planning").contains("planning"));
        assert!(starts_on("opencode:own") && starts_on("yours:x") && !starts_on("project:C:\\x") && !starts_on("plugin:a:b"));
    }

    #[test]
    fn commands_of_other_apps_are_short_and_never_replace_ours() {
        let (_t, s) = tmp();
        for n in ["native_swarm", "native_swarm_sizing", "swarm_pane", "antigravity_guide", "plugin"] {
            put(s.home.join(format!(".gemini/antigravity-cli/builtin/skills/{n}/SKILL.md")), &format!("---\nname: {n}\ndescription: d\n---\nBODY OF {n}."));
        }
        let of = |m: &str| s.context_bundle(None, m, None).invoked.into_iter().map(|i| i.body).collect::<String>();
        assert_eq!(s.skills(None).unwrap().into_iter().map(|x| x.command).collect::<Vec<_>>(), ["guide", "swarm", "swarm-sizing", "antigravity-plugin", "swarm-pane"]);
        for m in ["/swarm three files", "/native_swarm three files", "/native-swarm x", "/swarm and /native_swarm"] {
            let b = of(m);
            assert!(b.contains("BODY OF native_swarm.") && b.matches("BODY OF").count() == 1, "{m}: {b}");
        }
        assert!(of("/swarm_pane").contains("BODY OF swarm_pane.") && of("/antigravity-plugin").contains("BODY OF plugin."));
        assert_eq!(of("/plugin"), "");
        // As Antigravity really has it: different folders, one name.
        let (_t2, s2) = tmp();
        for f in ["native_swarm", "native_swarm_coordination", "native_swarm_sizing"] {
            put(s2.home.join(format!(".gemini/antigravity-cli/builtin/skills/{f}/SKILL.md")), &format!("---\nname: swarm\ndescription: d\n---\nBODY OF {f}."));
        }
        assert_eq!(s2.skills(None).unwrap().into_iter().map(|x| x.command).collect::<Vec<_>>(), ["swarm", "swarm-coordination", "swarm-sizing"]);
        for (m, want) in [("/swarm", vec!["native_swarm"]), ("/swarm-sizing", vec!["native_swarm_sizing"]), ("/native_swarm_coordination", vec!["native_swarm_coordination"]), ("/swarm /swarm-sizing", vec!["native_swarm", "native_swarm_sizing"])] {
            let b: Vec<String> = s2.context_bundle(None, m, None).invoked.into_iter().map(|i| i.body).collect();
            assert!(b.len() == want.len() && b.iter().zip(&want).all(|(b, w)| b.contains(&format!("BODY OF {w}."))), "{m}: {b:?}");
        }
        assert_eq!(s2.context_bundle(None, "", None).catalog.matches("- /swarm").count(), 3);
        // One of the user's own skills with that name comes first.
        s.save_skill(None, "---\nname: swarm\ndescription: Mine\n---\nMY OWN").unwrap();
        assert!(of("/swarm").contains("MY OWN") && !of("/swarm").contains("BODY OF") && of("/native_swarm").contains("BODY OF native_swarm."));
    }

    #[test]
    fn a_very_long_list_ends_but_every_skill_still_works_by_name() {
        let (_t, s) = tmp();
        for i in 0..400 {
            put(s.home.join(format!(".claude/skills/skill-{i:03}/SKILL.md")), &format!("---\nname: skill-{i:03}\ndescription: {}\n---\nSTEPS {i:03}", "word ".repeat(60)));
        }
        let c = s.context_bundle(None, "/skill-399", None);
        assert!(c.catalog.len() <= MAX_CATALOG && c.catalog.contains("/skill-000") && !c.catalog.contains("/skill-399"));
        assert!(c.invoked[0].body.contains("STEPS 399"));
    }

    #[test]
    fn antigravity_dedups_native_catalog_but_keeps_invoked_bodies() {
        let (t, s) = tmp();
        s.save_skill(None, "---\nname: native-dup\ndescription: Native duplicate\n---\nNATIVE DUP BODY\n").unwrap();
        s.save_skill(None, "---\nname: custom-only\ndescription: Custom skill\n---\nCUSTOM ONLY BODY\n").unwrap();

        let native_dir = t.0.join("native-skills");
        put(native_dir.join("dup-folder/SKILL.md"), "---\nname: native-dup\ndescription: Builtin\n---\nBUILTIN\n");
        put(native_dir.join("folder-fallback/SKILL.md"), "---\ndescription: No name field\n---\nFALLBACK\n");
        put(native_dir.join("not-a-skill/README.md"), "ignored");

        let native = s.native_antigravity_skill_slugs_with(&[native_dir]);
        assert_eq!(native, BTreeSet::from(["native-dup".to_string(), "folder-fallback".to_string()]));

        let b = s.context_bundle(None, "run /native-dup and /custom-only", Some(&native));
        assert!(!b.catalog.contains("/native-dup"));
        assert!(b.catalog.contains("/custom-only"));
        assert_eq!(b.invoked.len(), 2);
        let dup = b.invoked.iter().find(|sk| sk.key == "native-dup").unwrap();
        assert!(dup.body.contains("NATIVE DUP BODY"));
        assert_eq!(dup.hash, text_hash(&dup.body));
        assert!(b.invoked.iter().any(|sk| sk.key == "custom-only" && sk.body.contains("CUSTOM ONLY BODY")));

        let all_native = BTreeSet::from(["native-dup".to_string(), "custom-only".to_string()]);
        let b_empty = s.context_bundle(None, "run /native-dup", Some(&all_native));
        assert_eq!(b_empty.catalog, "");
        assert_eq!(b_empty.invoked.len(), 1);
        assert!(b_empty.invoked[0].body.contains("NATIVE DUP BODY"));

        let oc = s.context_for("opencode", None, "/native-dup", true);
        assert!(oc.catalog.contains("/native-dup") && oc.catalog.contains("/custom-only"));
        let agy_off = s.context_for("antigravity", None, "/native-dup", false);
        assert!(agy_off.catalog.contains("/native-dup") && agy_off.catalog.contains("/custom-only"));

        assert_eq!(
            parse_enabled_agy_plugins(r#"[{"id":"alpha","enabled":true},{"id":"beta","enabled":false},{"id":"gamma"},{"id":"../bad","enabled":true}]"#),
            vec!["alpha".to_string()]
        );
        assert_eq!(
            parse_enabled_agy_plugins(r#"{"plugins":[{"name":"plug-one","enabled":true},{"name":"plug-two","enabled":false}]}"#),
            vec!["plug-one".to_string()]
        );
        assert!(parse_enabled_agy_plugins("{not json").is_empty());

        let (t2, s2) = tmp();
        let big = format!("---\nname: big-one\ndescription: Huge\n---\n{}\n", "a".repeat(61_000));
        s2.save_skill(None, &big).unwrap();
        s2.save_skill(None, "---\nname: z-after-big\ndescription: Second\n---\nSHOULD NOT APPEAR\n").unwrap();
        let b_room = s2.context_bundle(None, "/big-one /z-after-big", None);
        assert_eq!(b_room.invoked.len(), 1);
        assert_eq!(b_room.invoked[0].key, "big-one");
        drop(t2);
    }

    #[test]
    fn acp_shape_and_validation() {
        let (_t, s) = tmp();
        let mut a = server("Files");
        a.env.insert("K".into(), "v".into());
        let a = s.save_server(a).unwrap();
        assert!(s.save_server(server("files")).is_err());
        let mut h = server("Web");
        (h.transport, h.command, h.url) = (Transport::Http, None, Some("https://e.com/mcp".into()));
        h.headers.insert("Authorization".into(), "Bearer abc".into());
        s.save_server(h.clone()).unwrap();
        h.url = Some("http://e.com/mcp".into());
        assert!(check_server(&h).is_err());
        h.url = Some("file:///c:/x".into());
        assert!(check_server(&h).is_err());
        let mut missing = server("Gone");
        missing.command = Some("no-such-program-xyz".into());
        s.save_server(missing).unwrap();
        let v = s.acp();
        assert_eq!(v.as_array().unwrap().len(), 2);
        assert!(Path::new(v[0]["command"].as_str().unwrap()).is_absolute());
        assert_eq!(v[0]["env"], json!([{"name": "K", "value": "v"}]));
        assert!(v[0].get("type").is_none());
        assert_eq!(v[1], json!({"type": "http", "name": "Web", "url": "https://e.com/mcp", "headers": [{"name": "Authorization", "value": "Bearer abc"}]}));
        s.save_server(McpServer { enabled: false, ..a }).unwrap();
        assert_eq!(s.acp().as_array().unwrap().len(), 1);
        std::fs::write(s.mcp_path(), "{broken").unwrap();
        assert!(s.save_server(server("New")).is_err()); // never overwrites a damaged file
    }

    #[test]
    fn secrets_never_reach_messages() {
        let mut s = server("x");
        s.env.insert("T".into(), "sk-12345".into());
        s.headers.insert("Authorization".into(), "Bearer tok-999".into());
        let r = redact(&s, "bad key sk-12345 or tok-999");
        assert!(!r.contains("12345") && !r.contains("999"));
    }

    fn py() -> Option<PathBuf> { find_program("python") }

    #[tokio::test]
    async fn stdio_handshake_errors_and_timeout() {
        if py().is_none() { return; }
        let (t, _s) = tmp();
        let f = t.0.join("srv.py");
        put(f.clone(), r#"
import sys, json, os, time
if sys.argv[1] == "crash": sys.stderr.write("no good " + os.environ["TOK"]); sys.exit(3)
if sys.argv[1] == "hang": time.sleep(60)
print("banner", flush=True)
for line in sys.stdin:
    m = json.loads(line)
    if m.get("method") == "initialize": r = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "demo", "version": "1"}}
    elif m.get("method") == "tools/list":
        r = {"tools": [{"name": "b"}]} if m["params"].get("cursor") else {"tools": [{"name": "a", "description": "does a"}], "nextCursor": "2"}
    else: continue
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"#);
        let mut s = server("demo");
        s.command = Some("python".into());
        s.env.insert("TOK".into(), "super-secret".into());
        s.args = vec![f.display().to_string(), "ok".into()];
        let r = run_test(s.clone()).await;
        assert!(r.ok, "{}", r.detail);
        assert_eq!(r.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        s.args[1] = "crash".into();
        let r = run_test(s.clone()).await;
        assert!(!r.ok && r.detail.contains("no good") && !r.detail.contains("super-secret"), "{}", r.detail);
        s.args[1] = "hang".into();
        let t0 = Instant::now();
        let e = test_stdio(&s, Duration::from_secs(2)).await.err().unwrap();
        assert!(e.contains("No answer") && t0.elapsed() < Duration::from_secs(9), "{e}");
    }

    #[test]
    fn http_handshake_json_and_sse() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for c in l.incoming().flatten() {
                let mut r = std::io::BufReader::new(c);
                let (mut len, mut auth, mut sid, mut first) = (0usize, false, false, String::new());
                r.read_line(&mut first).unwrap();
                loop {
                    let mut h = String::new();
                    r.read_line(&mut h).unwrap();
                    let h = h.trim().to_lowercase();
                    if h.is_empty() { break; }
                    if let Some(v) = h.strip_prefix("content-length:") { len = v.trim().parse().unwrap(); }
                    auth |= h == "authorization: bearer k";
                    sid |= h == "mcp-session-id: s1";
                }
                let mut b = vec![0; len];
                r.read_exact(&mut b).unwrap();
                let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                let (status, extra, body) = match v["method"].as_str() {
                    _ if !auth => ("401 No", "", String::new()),
                    Some("initialize") => ("200 OK", "Content-Type: application/json\r\nMcp-Session-Id: s1\r\n", json!({"jsonrpc":"2.0","id":v["id"],"result":{"protocolVersion":PROTOCOL,"capabilities":{"tools":{}},"serverInfo":{"name":"web"}}}).to_string()),
                    Some("tools/list") if sid => ("200 OK", "Content-Type: text/event-stream\r\n", format!("event: message\ndata: {}\n\ndata: {}\n\n", json!({"jsonrpc":"2.0","method":"notifications/x"}), json!({"jsonrpc":"2.0","id":v["id"],"result":{"tools":[{"name":"t"}]}}))),
                    _ => ("202 Accepted", "", String::new()),
                };
                let _ = write!(r.get_mut(), "HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        let mut s = server("web");
        (s.transport, s.url) = (Transport::Http, Some(format!("http://127.0.0.1:{port}/mcp")));
        assert!(test_http(&s).unwrap_err().contains("refused access"));
        s.headers.insert("Authorization".into(), "Bearer k".into());
        let (name, tools) = test_http(&s).unwrap();
        assert_eq!((name.as_str(), tools.len()), ("web", 1));
    }
}
