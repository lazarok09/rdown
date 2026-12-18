use std::fs;
use std::path::{Path, PathBuf};

const PLUGIN_JSON: &str = include_str!("../../../plugin/antigravity/plugin.json");
const HOOKS_JSON: &str = include_str!("../../../plugin/antigravity/hooks.json");
const MCP_CONFIG_JSON: &str = include_str!("../../../plugin/antigravity/mcp_config.json");
const SKILL_MD: &str =
    include_str!("../../../plugin/antigravity/skills/rdown-readability/SKILL.md");

pub fn default_plugin_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "could not determine HOME directory".to_string())?;
    Ok(home
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("rdown"))
}

pub fn install_plugin_to(target_dir: &Path) -> Result<PathBuf, String> {
    // If an old symlink exists (e.g. from `make plugin`), replace it cleanly with real files.
    if let Ok(meta) = fs::symlink_metadata(target_dir) {
        if meta.file_type().is_symlink() {
            fs::remove_file(target_dir)
                .map_err(|e| format!("failed to replace existing symlink {}: {e}", target_dir.display()))?;
        }
    }

    let skill_dir = target_dir.join("skills").join("rdown-readability");
    fs::create_dir_all(&skill_dir)
        .map_err(|e| format!("failed to create {}: {e}", skill_dir.display()))?;

    let files = [
        (target_dir.join("plugin.json"), PLUGIN_JSON),
        (target_dir.join("hooks.json"), HOOKS_JSON),
        (target_dir.join("mcp_config.json"), MCP_CONFIG_JSON),
        (skill_dir.join("SKILL.md"), SKILL_MD),
    ];

    for (path, content) in files {
        fs::write(&path, content)
            .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    }

    Ok(skill_dir.join("SKILL.md"))
}

pub fn uninstall_plugin_from(target_dir: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(target_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || meta.is_file() {
                fs::remove_file(target_dir)
                    .map_err(|e| format!("failed to remove {}: {e}", target_dir.display()))?;
            } else {
                fs::remove_dir_all(target_dir)
                    .map_err(|e| format!("failed to remove {}: {e}", target_dir.display()))?;
            }
            Ok(true)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(format!("failed to inspect {}: {err}", target_dir.display())),
    }
}

pub fn print_plugin_status(target_dir: &Path) {
    match fs::symlink_metadata(target_dir) {
        Ok(meta) => {
            let mode = if meta.file_type().is_symlink() {
                match fs::read_link(target_dir) {
                    Ok(dest) => format!("symlink -> {}", dest.display()),
                    Err(_) => "symlink".to_string(),
                }
            } else {
                "installed (self-contained)".to_string()
            };
            let skill = target_dir
                .join("skills")
                .join("rdown-readability")
                .join("SKILL.md");
            println!("plugin:     installed");
            println!("path:       {}", target_dir.display());
            println!("mode:       {mode}");
            println!(
                "skill_md:   {} ({})",
                skill.display(),
                if skill.is_file() { "ok" } else { "missing" }
            );
        }
        Err(_) => {
            println!("plugin:     not installed");
            println!("path:       {}", target_dir.display());
            println!("hint:       run `rdown plugin install` to enable Antigravity hooks, MCP, and readability skill");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn plugin_install_and_uninstall_round_trip() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("plugins").join("rdown");

        let skill_path = install_plugin_to(&target).unwrap();
        assert!(target.join("plugin.json").is_file());
        assert!(target.join("hooks.json").is_file());
        assert!(target.join("mcp_config.json").is_file());
        assert!(skill_path.is_file());

        let hooks: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(target.join("hooks.json")).unwrap()).unwrap();
        assert!(hooks.get("rdown-live-sync").is_some());

        assert!(uninstall_plugin_from(&target).unwrap());
        assert!(!target.exists());
        assert!(!uninstall_plugin_from(&target).unwrap());
    }
}
