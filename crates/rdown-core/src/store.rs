use crate::model::{DaemonRuntimeInfo, Section, SectionSource, SectionView};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefinementRecord {
    pub section_id: String,
    pub refined_markdown: String,
    pub active_view: SectionView,
    pub skill_path: Option<String>,
    pub custom_prompt: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RefinementMetadata {
    section_id: String,
    active_view: SectionView,
    skill_path: Option<String>,
    custom_prompt: Option<String>,
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PushedDocMetadata {
    id: String,
    title: Option<String>,
    created_at: String,
}

#[derive(Debug, Clone)]
pub struct SidecarStore {
    root_dir: PathBuf,
}

impl SidecarStore {
    pub fn default_root() -> PathBuf {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("rdown");
            }
        }
        dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("rdown")
    }

    pub fn new(root_dir: PathBuf) -> Self {
        Self { root_dir }
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    fn session_dir(&self, session_id: &str) -> PathBuf {
        self.root_dir
            .join("sessions")
            .join(sanitize_key(session_id))
    }

    fn refinements_dir(&self, session_id: &str) -> PathBuf {
        self.session_dir(session_id).join("refinements")
    }

    fn pushed_dir(&self, session_id: &str) -> PathBuf {
        self.session_dir(session_id).join("pushed")
    }

    pub fn save_refinement(
        &self,
        session_id: &str,
        section_id: &str,
        refined_markdown: &str,
        skill_path: Option<String>,
        custom_prompt: Option<String>,
        active_view: SectionView,
    ) -> Result<RefinementRecord, StoreError> {
        let dir = self.refinements_dir(session_id);
        fs::create_dir_all(&dir).map_err(|source| StoreError::Io {
            path: dir.clone(),
            source,
        })?;

        let key = sanitize_key(section_id);
        let md_path = dir.join(format!("{key}.md"));
        let meta_path = dir.join(format!("{key}.json"));
        let updated_at = Utc::now().to_rfc3339();

        fs::write(&md_path, refined_markdown).map_err(|source| StoreError::Io {
            path: md_path,
            source,
        })?;

        let meta = RefinementMetadata {
            section_id: section_id.to_string(),
            active_view: active_view.clone(),
            skill_path: skill_path.clone(),
            custom_prompt: custom_prompt.clone(),
            updated_at: updated_at.clone(),
        };
        let meta_json = serde_json::to_string_pretty(&meta)?;
        fs::write(&meta_path, meta_json).map_err(|source| StoreError::Io {
            path: meta_path,
            source,
        })?;

        Ok(RefinementRecord {
            section_id: section_id.to_string(),
            refined_markdown: refined_markdown.to_string(),
            active_view,
            skill_path,
            custom_prompt,
            updated_at,
        })
    }

    pub fn set_active_view(
        &self,
        session_id: &str,
        section_id: &str,
        active_view: SectionView,
    ) -> Result<Option<RefinementRecord>, StoreError> {
        let dir = self.refinements_dir(session_id);
        let key = sanitize_key(section_id);
        let md_path = dir.join(format!("{key}.md"));
        let meta_path = dir.join(format!("{key}.json"));

        if !meta_path.exists() || !md_path.exists() {
            return Ok(None);
        }

        let raw_meta = fs::read_to_string(&meta_path).map_err(|source| StoreError::Io {
            path: meta_path.clone(),
            source,
        })?;
        let mut meta: RefinementMetadata = serde_json::from_str(&raw_meta)?;
        meta.active_view = active_view.clone();
        meta.updated_at = Utc::now().to_rfc3339();

        let meta_json = serde_json::to_string_pretty(&meta)?;
        fs::write(&meta_path, meta_json).map_err(|source| StoreError::Io {
            path: meta_path,
            source,
        })?;

        let refined_markdown = fs::read_to_string(&md_path).map_err(|source| StoreError::Io {
            path: md_path,
            source,
        })?;

        Ok(Some(RefinementRecord {
            section_id: meta.section_id,
            refined_markdown,
            active_view: meta.active_view,
            skill_path: meta.skill_path,
            custom_prompt: meta.custom_prompt,
            updated_at: meta.updated_at,
        }))
    }

    pub fn load_refinements(
        &self,
        session_id: &str,
    ) -> Result<HashMap<String, RefinementRecord>, StoreError> {
        let dir = self.refinements_dir(session_id);
        let mut out = HashMap::new();
        if !dir.exists() {
            return Ok(out);
        }
        let entries = fs::read_dir(&dir).map_err(|source| StoreError::Io {
            path: dir.clone(),
            source,
        })?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw_meta) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(meta) = serde_json::from_str::<RefinementMetadata>(&raw_meta) else {
                continue;
            };
            let md_path = path.with_extension("md");
            let Ok(refined_markdown) = fs::read_to_string(&md_path) else {
                continue;
            };
            out.insert(
                meta.section_id.clone(),
                RefinementRecord {
                    section_id: meta.section_id,
                    refined_markdown,
                    active_view: meta.active_view,
                    skill_path: meta.skill_path,
                    custom_prompt: meta.custom_prompt,
                    updated_at: meta.updated_at,
                },
            );
        }
        Ok(out)
    }

    pub fn save_pushed_doc(
        &self,
        session_id: &str,
        title: Option<String>,
        markdown: &str,
    ) -> Result<Section, StoreError> {
        let dir = self.pushed_dir(session_id);
        fs::create_dir_all(&dir).map_err(|source| StoreError::Io {
            path: dir.clone(),
            source,
        })?;

        let id = format!("pushed-{}", Uuid::new_v4().simple());
        let created_at = Utc::now().to_rfc3339();
        let md_path = dir.join(format!("{id}.md"));
        let meta_path = dir.join(format!("{id}.json"));

        fs::write(&md_path, markdown).map_err(|source| StoreError::Io {
            path: md_path,
            source,
        })?;

        let meta = PushedDocMetadata {
            id: id.clone(),
            title: title.clone(),
            created_at: created_at.clone(),
        };
        fs::write(&meta_path, serde_json::to_string_pretty(&meta)?).map_err(|source| {
            StoreError::Io {
                path: meta_path,
                source,
            }
        })?;

        Ok(Section {
            id,
            step_index: None,
            title,
            raw_markdown: markdown.to_string(),
            refined_markdown: None,
            active_view: SectionView::Original,
            source: SectionSource::McpPushed,
            created_at,
        })
    }

    pub fn load_pushed_docs(&self, session_id: &str) -> Result<Vec<Section>, StoreError> {
        let dir = self.pushed_dir(session_id);
        let mut docs = Vec::new();
        if !dir.exists() {
            return Ok(docs);
        }
        let refinements = self.load_refinements(session_id).unwrap_or_default();
        let entries = fs::read_dir(&dir).map_err(|source| StoreError::Io {
            path: dir.clone(),
            source,
        })?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw_meta) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(meta) = serde_json::from_str::<PushedDocMetadata>(&raw_meta) else {
                continue;
            };
            let md_path = path.with_extension("md");
            let Ok(raw_markdown) = fs::read_to_string(&md_path) else {
                continue;
            };
            let (refined_markdown, active_view) = match refinements.get(&meta.id) {
                Some(rec) => (Some(rec.refined_markdown.clone()), rec.active_view.clone()),
                None => (None, SectionView::Original),
            };
            docs.push(Section {
                id: meta.id,
                step_index: None,
                title: meta.title,
                raw_markdown,
                refined_markdown,
                active_view,
                source: SectionSource::McpPushed,
                created_at: meta.created_at,
            });
        }
        docs.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        Ok(docs)
    }
}

/// Returns the runtime state path: `$XDG_RUNTIME_DIR/rdown/daemon.json`
/// (fallback `/tmp/rdown-<user>/daemon.json`).
pub fn runtime_info_path() -> PathBuf {
    if let Ok(dir) = std::env::var("XDG_RUNTIME_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir).join("rdown").join("daemon.json");
        }
    }
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "user".to_string());
    std::env::temp_dir()
        .join(format!("rdown-{}", sanitize_key(&user)))
        .join("daemon.json")
}

pub fn write_runtime_info(path: &Path, info: &DaemonRuntimeInfo) -> Result<(), StoreError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|source| StoreError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let payload = serde_json::to_string_pretty(info)?;
    fs::write(path, payload).map_err(|source| StoreError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|source| {
            StoreError::Io {
                path: path.to_path_buf(),
                source,
            }
        })?;
    }
    Ok(())
}

pub fn read_runtime_info(path: &Path) -> Option<DaemonRuntimeInfo> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn remove_runtime_info(path: &Path) {
    let _ = fs::remove_file(path);
}

fn sanitize_key(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        "default".to_string()
    } else {
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn sidecar_store_persists_refinements_and_view_toggles() {
        let dir = tempdir().unwrap();
        let store = SidecarStore::new(dir.path().to_path_buf());

        let saved = store
            .save_refinement(
                "sess-123",
                "step-17",
                "## Refined Heading\n\nCrisp prose.",
                Some("/home/user/SKILL.md".to_string()),
                Some("Make it scannable".to_string()),
                SectionView::Refined,
            )
            .unwrap();
        assert_eq!(saved.active_view, SectionView::Refined);

        let all = store.load_refinements("sess-123").unwrap();
        let rec = all.get("step-17").expect("saved refinement missing");
        assert_eq!(rec.refined_markdown, "## Refined Heading\n\nCrisp prose.");
        assert_eq!(rec.active_view, SectionView::Refined);

        let toggled = store
            .set_active_view("sess-123", "step-17", SectionView::Original)
            .unwrap()
            .expect("record should exist");
        assert_eq!(toggled.active_view, SectionView::Original);

        let all_after = store.load_refinements("sess-123").unwrap();
        assert_eq!(all_after["step-17"].active_view, SectionView::Original);

        let pushed = store
            .save_pushed_doc("sess-123", Some("Release Notes".to_string()), "# v0.1.0")
            .unwrap();
        assert_eq!(pushed.source, SectionSource::McpPushed);
        let docs = store.load_pushed_docs("sess-123").unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].title.as_deref(), Some("Release Notes"));
        assert_eq!(docs[0].raw_markdown, "# v0.1.0");
    }
}
