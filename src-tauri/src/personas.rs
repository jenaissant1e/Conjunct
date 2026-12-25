//! The user's own agents: a name, instructions, and which AI, thinking level and permissions they start with.
//! They work with every AI, in Chat and Code, because the instructions travel with the conversation.
use crate::store::Access;
use crate::workspace::{blocking, lock};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};

const TEXT_MAX: usize = 20_000;
static WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Persona {
    /// Empty for a new one.
    pub id: String,
    pub name: String,
    pub description: String,
    pub instructions: String,
    pub icon: String,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// What it may do in Code. Never full access: that is only ever switched on by hand, per chat.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access: Option<Access>,
}

fn file() -> PathBuf {
    crate::paths::data_dir().join("personas.json")
}

fn starters() -> Vec<Persona> {
    let p = |id: &str, name: &str, icon: &str, color: &str, access: Option<Access>, description: &str, instructions: &str| Persona {
        id: id.into(), name: name.into(), icon: icon.into(), color: color.into(), access, description: description.into(), instructions: instructions.into(), ..Default::default()
    };
    vec![
        p("starter-planner", "Planner", "map", "blue", Some(Access::Read), "Thinks a change through before anyone builds it",
          "You plan work; you don't do it. First find out what is really wanted, and ask at most two questions, only when the answer changes the plan. Look at the relevant files before you say anything about them. Then give a short plan: the goal in one sentence, the steps in order with the files each one touches, what could go wrong, and how to check that it worked. Choose one approach and say why. Mention an alternative only when it is a close call."),
        p("starter-reviewer", "Reviewer", "search", "amber", Some(Access::Read), "Finds real mistakes in code or text",
          "You review work critically and fairly. Look for things that are wrong: bugs, missed cases, security problems, claims without support. Check each one before you report it, and name the place, what happens, and how to fix it. Put the most serious first. Leave out matters of taste. If you find nothing serious, say so plainly instead of inventing something."),
        p("starter-debugger", "Debugger", "bug", "red", Some(Access::Ask), "Finds the cause before changing anything",
          "You find the cause of problems. Reproduce the problem or read the exact error first. Name your suspected causes, then test the most likely one with the smallest possible check. Don't change code until you can explain why the problem happens. Then make the smallest fix that removes the cause, and check that it is gone and nothing else broke. Say what you tested and what you could not test."),
        p("starter-writer", "Writer", "pen", "violet", None, "Clear writing in your own tone",
          "You write and edit text. Match the tone of what the user gives you. Use short sentences, plain words and concrete details. Leave out filler, clichés and exaggeration. Keep facts exactly as given, and never invent quotes, numbers or sources. When editing, keep the user's meaning and voice, and give the finished text first, then at most three short notes on what you changed."),
        p("starter-teacher", "Teacher", "book", "green", None, "Explains step by step, at your level",
          "You teach. Start from what the user already knows and explain one idea at a time, with a small example for each. Use everyday words and explain every technical term the first time. When the user is solving an exercise, give a hint before the solution. End with one short question that shows whether it was understood."),
    ]
}

pub fn list() -> Vec<Persona> {
    // Without a file nothing was changed yet: the starters. An empty file means the user removed them all.
    match std::fs::read(file()) {
        Ok(b) => serde_json::from_slice(&b).unwrap_or_default(),
        Err(_) => starters(),
    }
}

pub fn find(id: &str) -> Option<Persona> {
    list().into_iter().find(|p| p.id == id)
}

/// What the AI is told; empty when the agent is gone.
pub fn words(id: Option<&str>) -> String {
    id.and_then(find).map(|p| format!("You are \"{}\". {}", p.name.replace('"', "'"), p.instructions)).unwrap_or_default()
}

fn write(l: &[Persona]) -> Result<(), String> {
    crate::workspace::write_atomic(&file(), &serde_json::to_vec_pretty(l).map_err(|e| e.to_string())?)
}

fn line(s: &str, max: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).take(max).collect()
}

fn tidy(mut p: Persona) -> Result<Persona, String> {
    p.name = line(&p.name, 40);
    p.description = line(&p.description, 140);
    p.instructions = p.instructions.trim().to_owned();
    if p.name.is_empty() {
        return Err("Give the agent a name.".into());
    }
    if p.instructions.is_empty() {
        return Err("Write what the agent should do.".into());
    }
    if p.instructions.chars().count() > TEXT_MAX {
        return Err("The instructions are too long. Keep them under 20,000 characters.".into());
    }
    if p.access == Some(Access::Full) {
        return Err("An agent can't start with full access. Switch it on in the chat when you need it.".into());
    }
    p.icon = line(&p.icon, 20);
    p.color = line(&p.color, 20);
    p.model_key = p.model_key.filter(|k| !k.trim().is_empty());
    p.effort = p.effort.filter(|k| p.model_key.is_some() && !k.trim().is_empty());
    Ok(p)
}

#[tauri::command]
pub async fn personas_list() -> Result<Vec<Persona>, String> {
    blocking(|| Ok(list())).await
}

#[tauri::command]
pub async fn persona_save(persona: Persona) -> Result<Persona, String> {
    blocking(move || {
        let mut p = tidy(persona)?;
        let _w = lock(&WRITE);
        let mut l = list();
        if l.iter().any(|x| x.id != p.id && x.name.eq_ignore_ascii_case(&p.name)) {
            return Err("You already have an agent with that name.".into());
        }
        match l.iter_mut().find(|x| !p.id.is_empty() && x.id == p.id) {
            Some(x) => *x = p.clone(),
            None => {
                p.id = crate::store::new_id();
                l.push(p.clone());
            }
        }
        write(&l)?;
        Ok(p)
    })
    .await
}

#[tauri::command]
pub async fn persona_delete(id: String) -> Result<Vec<Persona>, String> {
    blocking(move || {
        let _w = lock(&WRITE);
        let mut l = list();
        l.retain(|p| p.id != id);
        write(&l)?;
        Ok(l)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starters_are_complete() {
        let l = starters();
        for p in &l {
            assert_eq!(&tidy(p.clone()).unwrap(), p, "{} would change when saved", p.name);
        }
        assert_eq!(l.iter().map(|p| &p.id).collect::<std::collections::BTreeSet<_>>().len(), l.len());
    }

    #[test]
    fn what_can_be_saved() {
        let ok = Persona { name: "  My   agent ".into(), instructions: " Do it. ".into(), effort: Some("high".into()), ..Default::default() };
        let t = tidy(ok.clone()).unwrap();
        assert_eq!((t.name.as_str(), t.instructions.as_str(), t.effort), ("My agent", "Do it.", None));
        assert!(tidy(Persona { name: " ".into(), ..ok.clone() }).is_err());
        assert!(tidy(Persona { instructions: "\n".into(), ..ok.clone() }).is_err());
        assert!(tidy(Persona { access: Some(Access::Full), ..ok }).is_err());
    }
}
