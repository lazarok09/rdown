use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentKind {
    Antigravity,
    ClaudeCode,
    Codex,
    CustomMcp,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Active,
    Idle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionSummary {
    pub id: String,
    pub agent: AgentKind,
    pub title: String,
    pub status: SessionStatus,
    pub modified_at: String,
    pub transcript_path: Option<PathBuf>,
    pub interaction_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HeadingAnchor {
    pub level: u8,
    pub text: String,
    pub slug: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TocEntry {
    pub interaction_index: usize,
    pub turn_id: String,
    pub title: String,
    pub created_at: String,
    pub headings: Vec<HeadingAnchor>,
    pub has_refinement: bool,
    pub is_streaming: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SectionView {
    Original,
    Refined,
}

impl Default for SectionView {
    fn default() -> Self {
        Self::Original
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SectionSource {
    Transcript,
    McpPushed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Section {
    pub id: String,
    pub step_index: Option<u64>,
    pub title: Option<String>,
    pub raw_markdown: String,
    pub refined_markdown: Option<String>,
    pub active_view: SectionView,
    pub source: SectionSource,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Interaction {
    pub index: usize,
    pub turn_id: String,
    pub user_prompt: String,
    pub created_at: String,
    pub sections: Vec<Section>,
    pub progress_notes: Vec<Section>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionData {
    pub summary: SessionSummary,
    pub interactions: Vec<Interaction>,
    pub toc: Vec<TocEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RefineMode {
    InPlace,
    SendToSession,
}

impl Default for RefineMode {
    fn default() -> Self {
        Self::InPlace
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsEvent {
    SessionSwitched {
        session_id: String,
    },
    SessionsUpdated {
        latest_session_id: Option<String>,
    },
    FollowStateChanged {
        paused: bool,
    },
    TocUpdated {
        session_id: String,
        toc: Vec<TocEntry>,
    },
    InteractionUpdated {
        session_id: String,
        interaction: Interaction,
    },
    PushedDoc {
        session_id: String,
        section: Section,
    },
    RefineStarted {
        job_id: String,
        session_id: String,
        section_id: String,
        mode: RefineMode,
    },
    RefineDelta {
        job_id: String,
        session_id: String,
        section_id: String,
        chunk: String,
    },
    RefineDone {
        job_id: String,
        session_id: String,
        section_id: String,
        markdown: String,
    },
    RefineError {
        job_id: String,
        session_id: String,
        section_id: String,
        message: String,
        suggested_prompt: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionBootstrap {
    pub summary: SessionSummary,
    pub toc: Vec<TocEntry>,
    pub latest_interaction: Option<Interaction>,
    pub visible_start_index: usize,
    pub pushed_docs: Vec<Section>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub ok: bool,
    pub pid: u32,
    pub version: String,
    pub connected_clients: usize,
    pub active_session_id: Option<String>,
    #[serde(default)]
    pub follow_paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonRuntimeInfo {
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub started_at: String,
}

/// Generates a URL/HTML-safe slug from a heading string.
pub fn slugify(text: &str) -> String {
    let mut slug = String::with_capacity(text.len());
    let mut prev_dash = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        "section".to_string()
    } else {
        slug
    }
}
