use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("failed to read config file {path}: {source}")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("failed to parse config TOML: {0}")]
    Parse(#[from] toml::de::Error),
    #[error("failed to serialize config TOML: {0}")]
    Serialize(#[from] toml::ser::Error),
    #[error("failed to write config file {path}: {source}")]
    Write {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RdownConfig {
    /// Single manually configured SKILL.md path for 1-click Refine.
    /// Leave empty to use the built-in readability prompt.
    pub refine_skill_path: String,

    /// Model alias or ID passed to `agy -p --model ...` during Refine.
    /// Leave empty to let `agy` use its default model.
    pub refine_model: String,

    /// Living-documentation default: hide user prompts unless toggled on.
    pub show_prompts_by_default: bool,

    /// Collapse short intermediate progress notes emitted alongside tool calls.
    pub collapse_progress_notes: bool,

    /// Automatically switch the open window when an Antigravity hook fires.
    pub follow_active_session: bool,

    /// Preferred daemon loopback port (falls back to an ephemeral port if occupied).
    pub port: u16,

    /// Window launcher mode: "auto" | "edge" | "chrome" | "wry" | "browser" | "none"
    pub window_mode: String,

    /// Dark-only UI preset: "obsidian" (default V1+V3 fusion) | "pitch" (ultra-dark OLED)
    pub theme: String,

    /// Optional override for Antigravity data dir (default: ~/.gemini/antigravity-cli).
    pub antigravity_data_dir: String,

    /// Built-in Pocket TTS voice ID ("alba", "marius", "javert", "jean", "fantine", "cosette", "eponine", "azelma").
    pub tts_voice: String,

    /// Read Aloud playback speed multiplier (0.5 ..= 2.5).
    pub tts_speed: f32,

    /// Skip fenced code blocks when reading Markdown sections aloud.
    pub tts_skip_code_blocks: bool,

    /// Optional local directory containing SHA-256 verified Pocket TTS weights.
    /// Empty = ~/.local/share/rdown/tts/pocket-tts. Auto-download is never performed.
    pub tts_model_dir: String,

    /// Optional reader column max-width override in CSS pixels.
    /// None = default reading width (72ch). Minimum enforced in UI is always 72ch.
    pub reader_max_width_px: Option<u32>,
}

impl Default for RdownConfig {
    fn default() -> Self {
        Self {
            refine_skill_path: String::new(),
            refine_model: "gemini-4-carbon-low".to_string(),
            show_prompts_by_default: false,
            collapse_progress_notes: true,
            follow_active_session: true,
            port: 47890,
            window_mode: "auto".to_string(),
            theme: "obsidian".to_string(),
            antigravity_data_dir: String::new(),
            tts_voice: crate::tts::DEFAULT_VOICE_ID.to_string(),
            tts_speed: 1.0,
            tts_skip_code_blocks: true,
            tts_model_dir: String::new(),
            reader_max_width_px: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SkillPathStatus {
    BuiltInDefault,
    Found {
        resolved_path: String,
        display_name: String,
    },
    NotFound {
        configured_path: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigResponse {
    pub config: RdownConfig,
    pub config_path: String,
    pub skill_path_status: SkillPathStatus,
}

impl RdownConfig {
    pub fn default_config_path() -> PathBuf {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("rdown").join("config.toml");
            }
        }
        dirs::config_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("rdown")
            .join("config.toml")
    }

    pub fn load_default() -> Result<Self, ConfigError> {
        Self::load_from(&Self::default_config_path())
    }

    pub fn load_from(path: &Path) -> Result<Self, ConfigError> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path).map_err(|source| ConfigError::Read {
            path: path.to_path_buf(),
            source,
        })?;
        let mut cfg: Self = toml::from_str(&raw)?;
        cfg.normalize();
        Ok(cfg)
    }

    pub fn save_to(&self, path: &Path) -> Result<(), ConfigError> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| ConfigError::Write {
                path: path.to_path_buf(),
                source,
            })?;
        }
        let mut normalized = self.clone();
        normalized.normalize();
        let serialized = toml::to_string_pretty(&normalized)?;
        fs::write(path, serialized).map_err(|source| ConfigError::Write {
            path: path.to_path_buf(),
            source,
        })
    }

    pub fn normalize(&mut self) {
        self.refine_skill_path = self.refine_skill_path.trim().to_string();
        self.refine_model = self.refine_model.trim().to_string();
        self.antigravity_data_dir = self.antigravity_data_dir.trim().to_string();
        if self.theme != "obsidian" && self.theme != "pitch" {
            self.theme = "obsidian".to_string();
        }
        let valid_modes = ["auto", "edge", "chrome", "wry", "browser", "none"];
        if !valid_modes.contains(&self.window_mode.as_str()) {
            self.window_mode = "auto".to_string();
        }
        self.tts_model_dir = self.tts_model_dir.trim().to_string();
        self.tts_voice = crate::tts::sanitize_voice_id(Some(&self.tts_voice));
        if !self.tts_speed.is_finite() {
            self.tts_speed = 1.0;
        } else {
            self.tts_speed = (self.tts_speed.clamp(0.5, 2.5) * 100.0).round() / 100.0;
        }
        self.reader_max_width_px = self
            .reader_max_width_px
            .filter(|&px| px > 0)
            .map(|px| px.clamp(320, 4000));
    }

    pub fn resolved_antigravity_data_dir(&self) -> PathBuf {
        if !self.antigravity_data_dir.is_empty() {
            return expand_tilde(&self.antigravity_data_dir);
        }
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".gemini")
            .join("antigravity-cli")
    }

    pub fn resolved_tts_model_dir(&self) -> PathBuf {
        if !self.tts_model_dir.is_empty() {
            return expand_tilde(&self.tts_model_dir);
        }
        crate::tts::default_model_dir()
    }

    pub fn validate_skill_path(&self) -> SkillPathStatus {
        let trimmed = self.refine_skill_path.trim();
        if trimmed.is_empty() {
            return SkillPathStatus::BuiltInDefault;
        }
        let resolved = expand_tilde(trimmed);
        if resolved.is_file() {
            let display_name = derive_skill_display_name(&resolved);
            SkillPathStatus::Found {
                resolved_path: resolved.to_string_lossy().to_string(),
                display_name,
            }
        } else {
            SkillPathStatus::NotFound {
                configured_path: trimmed.to_string(),
            }
        }
    }

    pub fn to_response(&self, path: &Path) -> ConfigResponse {
        ConfigResponse {
            config: self.clone(),
            config_path: path.to_string_lossy().to_string(),
            skill_path_status: self.validate_skill_path(),
        }
    }
}

pub fn expand_tilde(raw: &str) -> PathBuf {
    if raw == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from(raw));
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

fn derive_skill_display_name(path: &Path) -> String {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("SKILL.md");
    if file_name.eq_ignore_ascii_case("SKILL.md") {
        if let Some(parent_name) = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
        {
            return parent_name.to_string();
        }
    }
    file_name.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn config_round_trip_and_skill_validation() {
        let dir = tempdir().unwrap();
        let cfg_path = dir.path().join("config.toml");
        let skill_dir = dir.path().join("rdown-readability");
        fs::create_dir_all(&skill_dir).unwrap();
        let skill_file = skill_dir.join("SKILL.md");
        fs::write(&skill_file, "# Skill").unwrap();

        let mut cfg = RdownConfig::default();
        assert_eq!(cfg.validate_skill_path(), SkillPathStatus::BuiltInDefault);

        cfg.refine_skill_path = skill_file.to_string_lossy().to_string();
        cfg.theme = "pitch".to_string();
        cfg.save_to(&cfg_path).unwrap();

        let loaded = RdownConfig::load_from(&cfg_path).unwrap();
        assert_eq!(loaded, cfg);
        match loaded.validate_skill_path() {
            SkillPathStatus::Found { display_name, .. } => {
                assert_eq!(display_name, "rdown-readability");
            }
            other => panic!("expected Found, got {:?}", other),
        }

        let mut missing = loaded.clone();
        missing.refine_skill_path = dir.path().join("nope.md").to_string_lossy().to_string();
        assert!(matches!(
            missing.validate_skill_path(),
            SkillPathStatus::NotFound { .. }
        ));
    }

    #[test]
    fn reader_max_width_round_trip_and_normalization() {
        let dir = tempdir().unwrap();
        let cfg_path = dir.path().join("config.toml");

        // Default is None (72ch)
        let mut cfg = RdownConfig::default();
        assert_eq!(cfg.reader_max_width_px, None);
        cfg.save_to(&cfg_path).unwrap();
        let loaded_default = RdownConfig::load_from(&cfg_path).unwrap();
        assert_eq!(loaded_default.reader_max_width_px, None);

        // Custom pixel width persists cleanly
        cfg.reader_max_width_px = Some(1080);
        cfg.save_to(&cfg_path).unwrap();
        let loaded_wide = RdownConfig::load_from(&cfg_path).unwrap();
        assert_eq!(loaded_wide.reader_max_width_px, Some(1080));

        // Resetting back to None persists default cleanly
        cfg.reader_max_width_px = None;
        cfg.save_to(&cfg_path).unwrap();
        let loaded_reset = RdownConfig::load_from(&cfg_path).unwrap();
        assert_eq!(loaded_reset.reader_max_width_px, None);

        // Normalization: 0 -> None, huge values clamped to 4000
        cfg.reader_max_width_px = Some(0);
        cfg.normalize();
        assert_eq!(cfg.reader_max_width_px, None);

        cfg.reader_max_width_px = Some(99999);
        cfg.normalize();
        assert_eq!(cfg.reader_max_width_px, Some(4000));

        // JSON round-trip with null and numeric values
        let json_null = serde_json::to_string(&RdownConfig::default()).unwrap();
        assert!(json_null.contains("\"reader_max_width_px\":null"));
        let from_json: RdownConfig = serde_json::from_str(&json_null).unwrap();
        assert_eq!(from_json.reader_max_width_px, None);
    }

    #[test]
    fn tts_speed_normalization_supports_screen_reader_range() {
        let mut cfg = RdownConfig::default();
        cfg.tts_speed = 2.25;
        cfg.normalize();
        assert!((cfg.tts_speed - 2.25).abs() < 1e-6);

        cfg.tts_speed = 5.0;
        cfg.normalize();
        assert!((cfg.tts_speed - 2.5).abs() < 1e-6);

        cfg.tts_speed = 0.1;
        cfg.normalize();
        assert!((cfg.tts_speed - 0.5).abs() < 1e-6);

        cfg.tts_speed = f32::NAN;
        cfg.normalize();
        assert!((cfg.tts_speed - 1.0).abs() < 1e-6);
    }
}
