pub mod antigravity;

use crate::model::{SessionData, SessionSummary};
use async_trait::async_trait;
use std::path::PathBuf;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AdapterError {
    #[error("session not found: {0}")]
    NotFound(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("failed to parse transcript: {0}")]
    Parse(String),
}

/// Agent-agnostic transcript adapter trait.
///
/// v1 ships `AntigravityAdapter`; future versions can implement this trait for
/// Claude Code, Codex, and OpenCode without changing the daemon or UI.
#[async_trait]
pub trait TranscriptAdapter: Send + Sync {
    async fn list_sessions(&self) -> Result<Vec<SessionSummary>, AdapterError>;
    async fn load_session(&self, session_id: &str) -> Result<SessionData, AdapterError>;
    fn resolve_transcript_path(&self, session_id: &str) -> Option<PathBuf>;
}
