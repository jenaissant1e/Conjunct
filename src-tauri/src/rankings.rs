//! How AIs rank right now. Scores come from Arena's public dataset (CC BY 4.0), context and prices from OpenRouter's public list.
//! Only these public lists are asked for; nothing about the user goes out.
use crate::paths;
use crate::workspace::blocking;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

const ROWS: &str = "https://datasets-server.huggingface.co/filter?dataset=lmarena-ai%2Fleaderboard-dataset&split=latest&length=100";
const HOURS: i64 = 6;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Row { pub name: String, pub org: String, pub open: bool, pub score: f64, pub votes: u64 }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Listed { pub name: String, pub context: u64, pub input: f64, pub output: f64, pub created: i64 }

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Rankings {
    /// When it was fetched, in milliseconds, and the day Arena published it.
    pub at: i64,
    pub date: String,
    pub overall: Vec<Row>,
    pub reasoning: Vec<Row>,
    pub coding: Vec<Row>,
    pub web: Vec<Row>,
    pub agent: Vec<Row>,
    pub image: Vec<Row>,
    pub video: Vec<Row>,
    pub models: Vec<Listed>,
}

fn get(url: &str, seconds: u64) -> Result<Value, String> {
    let bad = "The rankings couldn't be loaded. Check your internet connection and try again.";
    let mut r = ureq::get(url).header("User-Agent", "Conjunct").config().timeout_global(Some(Duration::from_secs(seconds))).build().call().map_err(|_| bad)?;
    r.body_mut().with_config().limit(12 * 1024 * 1024).read_json().map_err(|_| bad.into())
}

fn rows(v: &Value) -> (Vec<Row>, String) {
    let l = v["rows"].as_array().into_iter().flatten().map(|r| &r["row"]);
    let date = l.clone().find_map(|r| r["leaderboard_publish_date"].as_str()).unwrap_or_default().to_string();
    let out = l.filter_map(|r| {
        // Agents are scored from about -1 to 1; the others with chess-like points.
        let score = r["rating"].as_f64().or_else(|| r["score"].as_f64().map(|s| s * 100.0)).filter(|s| s.is_finite())?;
        let votes = r["vote_count"].as_f64().or_else(|| r["session_count"].as_f64()).unwrap_or(0.0) as u64;
        let license = r["license"].as_str().unwrap_or_default();
        Some(Row { name: r["model_name"].as_str()?.chars().take(80).collect(), org: r["organization"].as_str().unwrap_or_default().chars().take(40).collect(), open: !license.is_empty() && !license.eq_ignore_ascii_case("proprietary"), score, votes })
    });
    (out.collect(), date)
}

fn listed(v: &Value) -> Vec<Listed> {
    let price = |m: &Value, k: &str| m["pricing"][k].as_str().and_then(|s| s.parse::<f64>().ok()).filter(|x| x.is_finite() && *x >= 0.0).map(|x| (x * 1e6 * 1e4).round() / 1e4);
    v["data"].as_array().into_iter().flatten().filter_map(|m| Some(Listed { name: m["name"].as_str()?.into(), context: m["context_length"].as_u64().unwrap_or(0), input: price(m, "prompt")?, output: price(m, "completion")?, created: m["created"].as_i64().unwrap_or(0) })).collect()
}

fn board(config: &str, category: &str) -> Result<(Vec<Row>, String), String> {
    // Mostly it answers within a second; now and then a request hangs, and a second one goes through.
    let url = format!("{ROWS}&config={config}&where=%22category%22%3D%27{category}%27&orderby=%22rank%22");
    get(&url, 8).or_else(|_| get(&url, 8)).or_else(|_| get(&url, 15)).map(|v| rows(&v))
}

fn fetch(old: Option<&Rankings>) -> Result<Rankings, String> {
    // The main list has to be there; a side list that is missing stays as it was.
    let (overall, date) = board("text", "overall")?;
    if overall.is_empty() { return Err("The rankings are being updated right now. Try again in a few minutes.".into()); }
    let side = |c: &str, k: &str| board(c, k).map(|x| x.0).unwrap_or_default();
    fn or_old<T: Clone>(new: Vec<T>, old: Option<&Vec<T>>) -> Vec<T> { if new.is_empty() { old.cloned().unwrap_or_default() } else { new } }
    std::thread::scope(|s| {
        let (a, b, c, d, e, f) = (s.spawn(|| side("text", "hard_prompts")), s.spawn(|| side("text", "coding")), s.spawn(|| side("webdev", "overall")), s.spawn(|| side("agent", "overall")), s.spawn(|| side("text_to_image", "overall")), s.spawn(|| side("text_to_video", "overall")));
        let models = get("https://openrouter.ai/api/v1/models", 25).map(|v| listed(&v)).unwrap_or_default();
        let take = |h: std::thread::ScopedJoinHandle<Vec<Row>>| h.join().unwrap_or_default();
        Ok(Rankings { at: chrono::Utc::now().timestamp_millis(), date, overall, reasoning: or_old(take(a), old.map(|o| &o.reasoning)), coding: or_old(take(b), old.map(|o| &o.coding)), web: or_old(take(c), old.map(|o| &o.web)), agent: or_old(take(d), old.map(|o| &o.agent)), image: or_old(take(e), old.map(|o| &o.image)), video: or_old(take(f), old.map(|o| &o.video)), models: or_old(models, old.map(|o| &o.models)) })
    })
}

/// The rankings; from this PC when they are younger than six hours, or when the internet is gone.
#[tauri::command]
pub async fn rankings_get(fresh: bool) -> Result<Rankings, String> {
    blocking(move || {
        let file = paths::data_dir().join("rankings.json");
        let kept = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Rankings>(&b).ok()).filter(|r| !r.overall.is_empty());
        let age = |r: &Rankings| chrono::Utc::now().timestamp_millis() - r.at;
        if let Some(r) = kept.as_ref().filter(|r| !fresh && (0..HOURS * 3_600_000).contains(&age(r))) { return Ok(r.clone()); }
        match fetch(kept.as_ref()) {
            Ok(r) => { let _ = std::fs::write(&file, serde_json::to_vec(&r).unwrap_or_default()); Ok(r) }
            Err(e) => if fresh { Err(e) } else { kept.ok_or(e) },
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_both_kinds_of_scores() {
        let (l, date) = rows(&json!({ "rows": [
            { "row": { "model_name": "A (High)", "organization": "x", "license": "Proprietary", "rating": 1500.5, "vote_count": 12.0, "leaderboard_publish_date": "2026-12-24" } },
            { "row": { "model_name": "B", "organization": "y", "license": "MIT", "score": 0.35, "session_count": 7.0 } },
            { "row": { "model_name": "C", "license": null, "rating": null } } ] }));
        assert_eq!((l.len(), date.as_str(), l[0].score, l[0].open, l[1].score, l[1].open, l[1].votes), (2, "2026-12-24", 1500.5, false, 35.0, true, 7));
        assert!(rows(&json!({ "error": "?" })).0.is_empty());
    }

    #[test]
    fn prices_are_per_million() {
        let l = listed(&json!({ "data": [{ "name": "Z: M", "context_length": 1000, "pricing": { "prompt": "0.000003", "completion": "0.000015" }, "created": 5 }, { "name": "auto", "pricing": { "prompt": "-1", "completion": "-1" } }] }));
        assert_eq!((l.len(), l[0].input, l[0].output), (1, 3.0, 15.0));
    }

    /// The real lists. Run by hand: cargo test rankings_for_real -- --ignored
    #[test]
    #[ignore]
    fn rankings_for_real() {
        let r = fetch(None).unwrap();
        println!("{} overall {} reasoning {} coding {} web {} agent {} image {} video {} listed {}", r.date, r.overall.len(), r.reasoning.len(), r.coding.len(), r.web.len(), r.agent.len(), r.image.len(), r.video.len(), r.models.len());
        assert!(r.overall.len() == 100 && r.coding.len() == 100 && r.agent.len() > 10 && r.models.len() > 100 && r.overall[0].score >= r.overall[99].score);
    }
}
