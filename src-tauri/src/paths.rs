//! Where Conjunct keeps things: in the user's own profile, so every person on a PC has their own.
use std::path::PathBuf;

/// This edition is installed, never run from its source.
pub fn source_dir() -> Option<PathBuf> {
    None
}

pub fn data_dir() -> PathBuf {
    if let Some(p) = std::env::var_os("VISION_DATA_DIR").map(PathBuf::from) {
        let _ = std::fs::create_dir_all(&p);
        return p;
    }
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    let p = DIR.get_or_init(|| home(&PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()))).clone();
    let _ = std::fs::create_dir_all(&p);
    p
}

/// Conjunct was called "VisionCode" before 1.3.0, and "Vision Code Friends" in its first test version.
/// Their data is used where it is: settings, sessions and worktrees store full paths into that folder.
fn home(local: &std::path::Path) -> PathBuf {
    ["Conjunct", "VisionCode", "Vision Code Friends"].iter().map(|n| local.join(n).join("data")).find(|p| p.is_dir()).unwrap_or_else(|| local.join("Conjunct").join("data"))
}

pub fn default_vault_root() -> PathBuf {
    data_dir().join("vaults")
}

#[cfg(test)]
mod tests {
    #[test]
    fn data_from_before_the_rename_is_used_where_it_is() {
        let t = crate::workspace::testing::Temp::new();
        assert_eq!(super::home(&t.0), t.0.join("Conjunct").join("data"));
        t.put("Vision Code Friends/data/sessions/a.json", "1");
        assert_eq!(super::home(&t.0), t.0.join("Vision Code Friends").join("data"));
        t.put("VisionCode/data/sessions/a.json", "1");
        assert_eq!(super::home(&t.0), t.0.join("VisionCode").join("data"));
        assert!(t.0.join("VisionCode/data/sessions/a.json").is_file());
        t.put("Conjunct/data/sessions/b.json", "1");
        assert_eq!(super::home(&t.0), t.0.join("Conjunct").join("data"));
    }
}
