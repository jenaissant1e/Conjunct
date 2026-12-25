//! Writes the IPC types for both sides from the one schema in `schema/ipc.json`.
use serde::Deserialize;
use serde_json::{Map, Value};
use std::fmt::Write;

pub const SCHEMA: &str = include_str!("../schema/ipc.json");

#[derive(Deserialize)]
pub struct Extern {
    pub rust: String,
    pub ts: String,
}

#[derive(Deserialize)]
pub struct Command {
    pub args: Map<String, Value>,
    pub result: String,
}

/// `serde_json` maps are sorted by name, so the output never depends on the order in the file.
#[derive(Deserialize)]
pub struct Schema {
    pub externs: std::collections::BTreeMap<String, Extern>,
    pub enums: std::collections::BTreeMap<String, Vec<String>>,
    pub structs: std::collections::BTreeMap<String, Map<String, Value>>,
    pub commands: std::collections::BTreeMap<String, Command>,
    pub events: std::collections::BTreeMap<String, String>,
}

pub fn read() -> Result<Schema, String> {
    serde_json::from_str(SCHEMA).map_err(|e| format!("schema/ipc.json: {e}"))
}

impl Schema {
    fn rust_type(&self, t: &str) -> String {
        if let Some(t) = t.strip_suffix('?') {
            return format!("Option<{}>", self.rust_type(t));
        }
        if let Some(t) = t.strip_suffix("[]") {
            return format!("Vec<{}>", self.rust_type(t));
        }
        match t {
            "string" => "String".into(),
            t => self.externs.get(t).map_or_else(|| t.to_owned(), |x| x.rust.clone()),
        }
    }

    fn ts_type(&self, t: &str) -> String {
        if let Some(t) = t.strip_suffix("[]") {
            return format!("{}[]", self.ts_type(t));
        }
        match t {
            "bool" => "boolean".into(),
            "u32" => "number".into(),
            t => self.externs.get(t).map_or_else(|| t.to_owned(), |x| x.ts.clone()),
        }
    }

    fn ts_field(&self, name: &str, t: &Value) -> String {
        let t = t.as_str().unwrap_or_default();
        match t.strip_suffix('?') {
            Some(t) => format!("{name}?: {}", self.ts_type(t)),
            None => format!("{name}: {}", self.ts_type(t)),
        }
    }

    pub fn rust(&self) -> String {
        let mut o = String::from("// Generated from schema/ipc.json by `cargo run --bin gen_ipc`. Do not edit.\nuse serde::{Deserialize, Serialize};\n");
        for (name, l) in &self.enums {
            let _ = write!(o, "\n#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]\n#[serde(rename_all = \"lowercase\")]\npub enum {name} {{\n");
            for v in l {
                let _ = writeln!(o, "    {}{},", v[..1].to_uppercase(), &v[1..]);
            }
            o += "}\n";
        }
        for (name, fields) in &self.structs {
            let _ = write!(o, "\n#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]\npub struct {name} {{\n");
            for (f, t) in fields {
                let t = t.as_str().unwrap_or_default();
                if t.ends_with('?') {
                    o += "    #[serde(default, skip_serializing_if = \"Option::is_none\")]\n";
                }
                let _ = writeln!(o, "    pub {f}: {},", self.rust_type(t));
            }
            o += "}\n";
        }
        let list = |o: &mut String, name: &str, l: Vec<&String>| {
            let _ = write!(o, "\npub const {name}: &[&str] = &[\n");
            for c in l {
                let _ = writeln!(o, "    \"{c}\",");
            }
            *o += "];\n";
        };
        list(&mut o, "COMMANDS", self.commands.keys().collect());
        list(&mut o, "EVENTS", self.events.keys().collect());
        o
    }

    pub fn ts(&self) -> String {
        let mut o = String::from("// Generated from core/vision-core/schema/ipc.json by `cargo run --bin gen_ipc`. Do not edit.\n");
        for (name, l) in &self.enums {
            let _ = writeln!(o, "export type {name} = {}", l.iter().map(|v| format!("'{v}'")).collect::<Vec<_>>().join(" | "));
        }
        for (name, fields) in &self.structs {
            let _ = writeln!(o, "export interface {name} {{ {} }}", fields.iter().map(|(f, t)| self.ts_field(f, t)).collect::<Vec<_>>().join("; "));
        }
        o += "export interface Commands {\n";
        for (name, c) in &self.commands {
            let args = c.args.iter().map(|(f, t)| self.ts_field(f, t)).collect::<Vec<_>>().join("; ");
            let args = if args.is_empty() { "Record<string, never>".into() } else { format!("{{ {args} }}") };
            let _ = writeln!(o, "  {name}: {{ args: {args}; result: {} }}", self.ts_type(&c.result));
        }
        o += "}\nexport interface Events {\n";
        for (name, t) in &self.events {
            let _ = writeln!(o, "  '{name}': {}", self.ts_type(t));
        }
        o + "}\n"
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn both_sides_are_up_to_date_with_the_schema() {
        let (s, root) = (super::read().unwrap(), std::path::Path::new(env!("CARGO_MANIFEST_DIR")));
        let same = |p: &str, want: String| assert_eq!(std::fs::read_to_string(root.join(p)).unwrap().replace("\r\n", "\n"), want, "run `cargo run --bin gen_ipc`");
        same("src/ipc.rs", s.rust());
        same("../../src/lib/ipc.ts", s.ts());
    }
}
