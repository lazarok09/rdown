use crate::adapter::{AdapterError, TranscriptAdapter};
use crate::model::{
    slugify, AgentKind, HeadingAnchor, Interaction, Section, SectionSource, SectionView,
    SessionData, SessionStatus, SessionSummary, TocEntry,
};
use crate::store::RefinementRecord;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Deserialize)]
struct RawTranscriptStep {
    step_index: Option<u64>,
    source: Option<String>,
    #[serde(rename = "type")]
    step_type: Option<String>,
    status: Option<String>,
    created_at: Option<String>,
    content: Option<String>,
    #[serde(default)]
    tool_calls: Vec<serde_json::Value>,
}

#[derive(Debug, Clone)]
struct AgyConversationMeta {
    title: String,
    status: SessionStatus,
}

/// Incremental byte-offset parser/tailer for a single Antigravity JSONL transcript.
#[derive(Debug, Clone)]
pub struct AntigravityTailer {
    path: PathBuf,
    inode: Option<u64>,
    byte_offset: u64,
    interactions: Vec<Interaction>,
    seen_step_indices: HashMap<u64, ()>,
    synthetic_step_counter: u64,
}

impl AntigravityTailer {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            inode: None,
            byte_offset: 0,
            interactions: Vec::new(),
            seen_step_indices: HashMap::new(),
            synthetic_step_counter: 0,
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn byte_offset(&self) -> u64 {
        self.byte_offset
    }

    pub fn interactions(&self) -> &[Interaction] {
        &self.interactions
    }

    /// Reads newly appended complete JSONL lines from disk.
    ///
    /// - Tracks `(inode, byte_offset)` to avoid re-parsing prior turns.
    /// - Resets cleanly on truncation or file rotation.
    /// - Leaves `byte_offset` at the last `\n` if a partial mid-write line is encountered.
    ///
    /// Returns `Ok(true)` if at least one new turn or section was ingested.
    pub fn poll(&mut self) -> Result<bool, AdapterError> {
        let meta = fs::metadata(&self.path)?;
        let current_len = meta.len();
        let current_inode = file_inode(&meta);

        let rotated = match (self.inode, current_inode) {
            (Some(prev), Some(curr)) => prev != curr,
            _ => false,
        };

        if rotated || current_len < self.byte_offset {
            self.byte_offset = 0;
            self.interactions.clear();
            self.seen_step_indices.clear();
            self.synthetic_step_counter = 0;
        }
        self.inode = current_inode;

        if current_len == self.byte_offset {
            return Ok(false);
        }

        let mut file = File::open(&self.path)?;
        file.seek(SeekFrom::Start(self.byte_offset))?;
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)?;

        // Only consume up to and including the last newline so partial mid-write JSON lines
        // stay unread until the writer finishes flushing '\n'.
        let Some(last_newline) = buf.iter().rposition(|&b| b == b'\n') else {
            return Ok(false);
        };

        let complete_slice = &buf[..=last_newline];
        self.byte_offset += complete_slice.len() as u64;

        let text = String::from_utf8_lossy(complete_slice);
        let mut changed = false;
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            match serde_json::from_str::<RawTranscriptStep>(trimmed) {
                Ok(step) => {
                    if self.ingest_step(step) {
                        changed = true;
                    }
                }
                Err(err) => {
                    tracing::debug!(
                        path = %self.path.display(),
                        error = %err,
                        "skipping unparseable transcript line"
                    );
                }
            }
        }

        Ok(changed)
    }

    fn ingest_step(&mut self, step: RawTranscriptStep) -> bool {
        let step_index = match step.step_index {
            Some(idx) => {
                if self.seen_step_indices.contains_key(&idx) {
                    return false;
                }
                self.seen_step_indices.insert(idx, ());
                idx
            }
            None => {
                let idx = self.synthetic_step_counter;
                self.synthetic_step_counter += 1;
                idx
            }
        };

        let source = step.source.as_deref().unwrap_or("");
        let step_type = step.step_type.as_deref().unwrap_or("");
        let created_at = step
            .created_at
            .clone()
            .unwrap_or_else(|| Utc::now().to_rfc3339());

        if source == "USER_EXPLICIT" && step_type == "USER_INPUT" {
            let raw = step.content.as_deref().unwrap_or("");
            let user_prompt = extract_user_request(raw);
            let index = self.interactions.len();
            self.interactions.push(Interaction {
                index,
                turn_id: format!("turn-{step_index}"),
                user_prompt,
                created_at,
                sections: Vec::new(),
                progress_notes: Vec::new(),
            });
            return true;
        }

        if source == "MODEL" && step_type == "PLANNER_RESPONSE" {
            let content = step.content.as_deref().unwrap_or("").trim();
            if content.is_empty() {
                return false;
            }

            // Ensure there is an interaction to attach to (e.g., system-initiated subagent transcripts).
            if self.interactions.is_empty() {
                self.interactions.push(Interaction {
                    index: 0,
                    turn_id: "turn-0".to_string(),
                    user_prompt: String::new(),
                    created_at: created_at.clone(),
                    sections: Vec::new(),
                    progress_notes: Vec::new(),
                });
            }

            let is_progress = is_progress_note(content, !step.tool_calls.is_empty());
            let section = Section {
                id: format!("step-{step_index}"),
                step_index: Some(step_index),
                title: extract_first_heading(content),
                raw_markdown: content.to_string(),
                refined_markdown: None,
                active_view: SectionView::Original,
                source: SectionSource::Transcript,
                created_at,
            };

            let current = self.interactions.last_mut().expect("non-empty interactions");
            if is_progress {
                current.progress_notes.push(section);
            } else {
                current.sections.push(section);
            }
            return true;
        }

        let _ = step.status;
        false
    }

    pub fn build_interactions_with_refinements(
        &self,
        refinements: &HashMap<String, RefinementRecord>,
    ) -> Vec<Interaction> {
        let mut interactions = self.interactions.clone();
        apply_refinements(&mut interactions, refinements);
        interactions
    }
}

pub fn apply_refinements(
    interactions: &mut [Interaction],
    refinements: &HashMap<String, RefinementRecord>,
) {
    for interaction in interactions {
        for section in &mut interaction.sections {
            if let Some(rec) = refinements.get(&section.id) {
                section.refined_markdown = Some(rec.refined_markdown.clone());
                section.active_view = rec.active_view.clone();
            }
        }
        for note in &mut interaction.progress_notes {
            if let Some(rec) = refinements.get(&note.id) {
                note.refined_markdown = Some(rec.refined_markdown.clone());
                note.active_view = rec.active_view.clone();
            }
        }
    }
}

/// Parses an entire JSONL string in memory (handy for tests and one-shot loads).
pub fn parse_antigravity_jsonl(raw_jsonl: &str) -> Vec<Interaction> {
    let mut tailer = AntigravityTailer::new(PathBuf::from("<memory>"));
    for line in raw_jsonl.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(step) = serde_json::from_str::<RawTranscriptStep>(trimmed) {
            tailer.ingest_step(step);
        }
    }
    tailer.interactions
}

/// Builds the full top-right Table of Contents across all interactions in a session.
pub fn build_toc(interactions: &[Interaction], is_active_session: bool) -> Vec<TocEntry> {
    let total = interactions.len();
    interactions
        .iter()
        .enumerate()
        .map(|(idx, interaction)| {
            let mut headings = Vec::new();
            let mut primary_title: Option<String> = None;
            let mut has_refinement = false;

            for section in &interaction.sections {
                if section.refined_markdown.is_some() {
                    has_refinement = true;
                }
                let active_md = match (&section.active_view, &section.refined_markdown) {
                    (SectionView::Refined, Some(refined)) => refined.as_str(),
                    _ => section.raw_markdown.as_str(),
                };
                if primary_title.is_none() {
                    primary_title = extract_first_heading(active_md);
                }
                headings.extend(extract_h2_h3_anchors(active_md));
            }

            let title = primary_title
                .or_else(|| summarize_prompt(&interaction.user_prompt, 56))
                .unwrap_or_else(|| format!("Interaction #{}", idx + 1));

            let is_streaming = is_active_session
                && idx + 1 == total
                && interaction.sections.is_empty()
                && !interaction.progress_notes.is_empty();

            TocEntry {
                interaction_index: interaction.index,
                turn_id: interaction.turn_id.clone(),
                title,
                created_at: interaction.created_at.clone(),
                headings,
                has_refinement,
                is_streaming,
            }
        })
        .collect()
}

/// Extracts strictly the text inside `<USER_REQUEST>...</USER_REQUEST>`, discarding
/// `<ADDITIONAL_METADATA>` and slash-command expansion wrappers.
pub fn extract_user_request(raw: &str) -> String {
    let candidate = if let Some(start) = raw.find("<USER_REQUEST>") {
        let after = &raw[start + "<USER_REQUEST>".len()..];
        if let Some(end) = after.find("</USER_REQUEST>") {
            &after[..end]
        } else {
            after
        }
    } else if let Some(meta_start) = raw.find("<ADDITIONAL_METADATA>") {
        &raw[..meta_start]
    } else {
        raw
    };

    // Strip any embedded slash-command expansion wrapper blocks if present.
    let cleaned = strip_tag_block(candidate, "<SLASH_COMMAND_EXPANSION>", "</SLASH_COMMAND_EXPANSION>");
    let cleaned = strip_tag_block(&cleaned, "<ADDITIONAL_METADATA>", "</ADDITIONAL_METADATA>");
    cleaned.trim().to_string()
}

fn strip_tag_block(input: &str, open_tag: &str, close_tag: &str) -> String {
    let mut result = input.to_string();
    while let Some(start) = result.find(open_tag) {
        if let Some(rel_end) = result[start..].find(close_tag) {
            let end = start + rel_end + close_tag.len();
            result.replace_range(start..end, "");
        } else {
            result.truncate(start);
            break;
        }
    }
    result
}

/// Classifies short intermediate narration emitted alongside tool calls as `progress_notes`.
fn is_progress_note(content: &str, has_tool_calls: bool) -> bool {
    if !has_tool_calls {
        return false;
    }
    if content.chars().count() >= 600 {
        return false;
    }
    if content.contains("```") {
        return false;
    }
    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("## ") || trimmed.starts_with("### ") || trimmed.starts_with("# ") {
            return false;
        }
    }
    true
}

/// Returns the first Markdown heading (`#`, `##`, `###`) outside fenced code blocks.
pub fn extract_first_heading(markdown: &str) -> Option<String> {
    let mut in_fence = false;
    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(text) = parse_heading_line(trimmed, 1..=3) {
            return Some(text);
        }
    }
    None
}

/// Extracts `H2` and `H3` heading anchors outside fenced code blocks, deduplicating slugs.
pub fn extract_h2_h3_anchors(markdown: &str) -> Vec<HeadingAnchor> {
    let mut anchors = Vec::new();
    let mut slug_counts: HashMap<String, usize> = HashMap::new();
    let mut in_fence = false;

    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
        if (hashes == 2 || hashes == 3)
            && trimmed.as_bytes().get(hashes) == Some(&b' ')
        {
            let text = clean_heading_text(trimmed[hashes + 1..].trim());
            if text.is_empty() {
                continue;
            }
            let base = slugify(&text);
            let count = slug_counts.entry(base.clone()).or_insert(0);
            let slug = if *count == 0 {
                base
            } else {
                format!("{base}-{}", *count)
            };
            *count += 1;
            anchors.push(HeadingAnchor {
                level: hashes as u8,
                text,
                slug,
            });
        }
    }

    anchors
}

fn parse_heading_line(trimmed: &str, levels: std::ops::RangeInclusive<usize>) -> Option<String> {
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if levels.contains(&hashes) && trimmed.as_bytes().get(hashes) == Some(&b' ') {
        let text = clean_heading_text(trimmed[hashes + 1..].trim());
        if !text.is_empty() {
            return Some(text);
        }
    }
    None
}

fn clean_heading_text(text: &str) -> String {
    let stripped = text.trim_end_matches('#').trim();
    // Strip basic inline formatting characters (`*`, `` ` ``) for clean TOC titles.
    stripped.replace("**", "").replace('`', "").trim().to_string()
}

fn summarize_prompt(prompt: &str, max_chars: usize) -> Option<String> {
    let single_line: String = prompt
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = single_line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let char_count = trimmed.chars().count();
    if char_count <= max_chars {
        Some(trimmed.to_string())
    } else {
        let prefix: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        Some(format!("{}…", prefix.trim_end()))
    }
}

#[cfg(unix)]
fn file_inode(meta: &fs::Metadata) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    Some(meta.ino())
}

#[cfg(not(unix))]
fn file_inode(_meta: &fs::Metadata) -> Option<u64> {
    None
}

/// Antigravity CLI transcript adapter.
#[derive(Debug, Clone)]
pub struct AntigravityAdapter {
    data_dir: PathBuf,
    use_cli_enrichment: bool,
}

impl AntigravityAdapter {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            use_cli_enrichment: true,
        }
    }

    pub fn without_cli_enrichment(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            use_cli_enrichment: false,
        }
    }

    pub fn brain_dir(&self) -> PathBuf {
        self.data_dir.join("brain")
    }

    /// Queries `agy conversations list --limit 0 --sort age` with a fast fallback.
    fn fetch_cli_metadata(&self) -> HashMap<String, AgyConversationMeta> {
        if !self.use_cli_enrichment {
            return HashMap::new();
        }
        let output = Command::new("agy")
            .args(["conversations", "list", "--limit", "0", "--sort", "age"])
            .output();
        let Ok(output) = output else {
            return HashMap::new();
        };
        if !output.status.success() {
            return HashMap::new();
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        parse_agy_conversations_list(&stdout)
    }

    pub fn load_session_with_refinements(
        &self,
        session_id: &str,
        refinements: &HashMap<String, RefinementRecord>,
    ) -> Result<SessionData, AdapterError> {
        let path = self
            .resolve_transcript_path(session_id)
            .ok_or_else(|| AdapterError::NotFound(session_id.to_string()))?;

        let mut tailer = AntigravityTailer::new(path.clone());
        tailer.poll()?;
        let interactions = tailer.build_interactions_with_refinements(refinements);

        let cli_meta = self.fetch_cli_metadata();
        let meta_entry = cli_meta.get(session_id);

        let modified_at = fs::metadata(&path)
            .and_then(|m| m.modified())
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
            .unwrap_or_else(|_| Utc::now().to_rfc3339());

        let status = meta_entry
            .map(|m| m.status.clone())
            .unwrap_or_else(|| infer_status_from_mtime(&path));

        let toc = build_toc(&interactions, status == SessionStatus::Active);

        let title = meta_entry
            .map(|m| m.title.clone())
            .filter(|t| !t.trim().is_empty())
            .or_else(|| toc.first().map(|t| t.title.clone()))
            .unwrap_or_else(|| short_id(session_id));

        let summary = SessionSummary {
            id: session_id.to_string(),
            agent: AgentKind::Antigravity,
            title,
            status,
            modified_at,
            transcript_path: Some(path),
            interaction_count: interactions.len(),
        };

        Ok(SessionData {
            summary,
            interactions,
            toc,
        })
    }
}

#[async_trait]
impl TranscriptAdapter for AntigravityAdapter {
    async fn list_sessions(&self) -> Result<Vec<SessionSummary>, AdapterError> {
        let brain = self.brain_dir();
        if !brain.exists() {
            return Ok(Vec::new());
        }

        let cli_meta = self.fetch_cli_metadata();
        let mut sessions = Vec::new();

        for entry in fs::read_dir(&brain)? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(id) = path.file_name().and_then(|s| s.to_str()).map(str::to_string) else {
                continue;
            };
            let Some(transcript_path) = self.resolve_transcript_path(&id) else {
                continue;
            };

            let modified_at = fs::metadata(&transcript_path)
                .and_then(|m| m.modified())
                .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
                .unwrap_or_else(|_| Utc::now().to_rfc3339());

            let meta_entry = cli_meta.get(&id);
            let status = meta_entry
                .map(|m| m.status.clone())
                .unwrap_or_else(|| infer_status_from_mtime(&transcript_path));

            // Lightweight count/title fallback if CLI metadata doesn't have a title.
            let (interaction_count, fallback_title) = quick_scan_transcript(&transcript_path);
            let title = meta_entry
                .map(|m| m.title.clone())
                .filter(|t| !t.trim().is_empty())
                .or(fallback_title)
                .unwrap_or_else(|| short_id(&id));

            sessions.push(SessionSummary {
                id,
                agent: AgentKind::Antigravity,
                title,
                status,
                modified_at,
                transcript_path: Some(transcript_path),
                interaction_count,
            });
        }

        // Most recently modified first, with active sessions bubbled to the top.
        sessions.sort_by(|a, b| {
            let active_ord = (b.status == SessionStatus::Active)
                .cmp(&(a.status == SessionStatus::Active));
            active_ord.then_with(|| b.modified_at.cmp(&a.modified_at))
        });

        Ok(sessions)
    }

    async fn load_session(&self, session_id: &str) -> Result<SessionData, AdapterError> {
        let empty = HashMap::new();
        self.load_session_with_refinements(session_id, &empty)
    }

    fn resolve_transcript_path(&self, session_id: &str) -> Option<PathBuf> {
        let logs_dir = self
            .brain_dir()
            .join(session_id)
            .join(".system_generated")
            .join("logs");
        let full = logs_dir.join("transcript_full.jsonl");
        if full.is_file() {
            return Some(full);
        }
        let compact = logs_dir.join("transcript.jsonl");
        if compact.is_file() {
            return Some(compact);
        }
        None
    }
}

fn infer_status_from_mtime(path: &Path) -> SessionStatus {
    let Ok(meta) = fs::metadata(path) else {
        return SessionStatus::Idle;
    };
    let Ok(modified) = meta.modified() else {
        return SessionStatus::Idle;
    };
    match modified.elapsed() {
        Ok(elapsed) if elapsed.as_secs() < 120 => SessionStatus::Active,
        _ => SessionStatus::Idle,
    }
}

fn quick_scan_transcript(path: &Path) -> (usize, Option<String>) {
    let Ok(raw) = fs::read_to_string(path) else {
        return (0, None);
    };
    let mut turns = 0usize;
    let mut first_prompt: Option<String> = None;

    for line in raw.lines() {
        if !line.contains("\"USER_INPUT\"") || !line.contains("\"USER_EXPLICIT\"") {
            continue;
        }
        if let Ok(step) = serde_json::from_str::<RawTranscriptStep>(line) {
            if step.source.as_deref() == Some("USER_EXPLICIT")
                && step.step_type.as_deref() == Some("USER_INPUT")
            {
                turns += 1;
                if first_prompt.is_none() {
                    if let Some(content) = step.content.as_deref() {
                        first_prompt = summarize_prompt(&extract_user_request(content), 56);
                    }
                }
            }
        }
    }

    (turns, first_prompt)
}

fn short_id(id: &str) -> String {
    id.chars().take(8).collect()
}

/// Parses tabular output from `agy conversations list`:
/// `ID  SIZE  MODIFIED  STATUS  TITLE`
fn parse_agy_conversations_list(output: &str) -> HashMap<String, AgyConversationMeta> {
    let mut map = HashMap::new();
    let mut in_table = false;

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("ID") && trimmed.contains("STATUS") && trimmed.contains("TITLE") {
            in_table = true;
            continue;
        }
        if !in_table {
            continue;
        }
        if trimmed.starts_with("Showing ") {
            break;
        }
        // Columns are separated by 2+ spaces:
        // <uuid>   <size>   <YYYY-MM-DD HH:MM>   <active|idle>   <title...>
        let parts: Vec<&str> = split_columns(trimmed);
        if parts.len() >= 4 {
            let id = parts[0].to_string();
            let status = if parts[3].eq_ignore_ascii_case("active")
                || parts[3].eq_ignore_ascii_case("running")
            {
                SessionStatus::Active
            } else {
                SessionStatus::Idle
            };
            let title = if parts.len() >= 5 {
                parts[4..].join("  ")
            } else {
                String::new()
            };
            map.insert(id, AgyConversationMeta { title, status });
        }
    }

    map
}

fn split_columns(line: &str) -> Vec<&str> {
    let mut cols = Vec::new();
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i] == b' ' {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let start = i;
        while i < bytes.len() {
            if bytes[i] == b' ' && i + 1 < bytes.len() && bytes[i + 1] == b' ' {
                break;
            }
            i += 1;
        }
        cols.push(line[start..i].trim());
    }
    cols
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    #[test]
    fn antigravity_parser_splits_turns_and_strips_wrappers() {
        let jsonl = concat!(
            r###"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:00:00Z","content":"<USER_REQUEST>\nBuild a Rust daemon\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-18\n</ADDITIONAL_METADATA>"}"###,
            "\n",
            r###"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:05Z","content":"## Architecture\n\nHere is the pure-Rust daemon plan."}"###,
            "\n",
            r###"{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:01:00Z","content":"<USER_REQUEST>\nAdd WebSocket streaming\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nExtra stuff\n</ADDITIONAL_METADATA>"}"###,
            "\n",
            r###"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:01:08Z","content":"## WebSocket Hub\n\nBroadcasts typed events."}"###,
            "\n"
        );

        let interactions = parse_antigravity_jsonl(jsonl);
        assert_eq!(interactions.len(), 2);
        assert_eq!(interactions[0].turn_id, "turn-0");
        assert_eq!(interactions[0].user_prompt, "Build a Rust daemon");
        assert!(!interactions[0].user_prompt.contains("ADDITIONAL_METADATA"));
        assert_eq!(interactions[0].sections.len(), 1);
        assert_eq!(interactions[1].turn_id, "turn-2");
        assert_eq!(interactions[1].user_prompt, "Add WebSocket streaming");
        assert_eq!(interactions[1].sections.len(), 1);
    }

    #[test]
    fn antigravity_parser_classifies_progress_notes_vs_primary_sections() {
        let jsonl = concat!(
            r###"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:00:00Z","content":"<USER_REQUEST>\nInvestigate parser\n</USER_REQUEST>"}"###,
            "\n",
            r###"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:01Z","content":"","tool_calls":[{"id":"1"}]}"###,
            "\n",
            r###"{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:02Z","content":"Checking your Cargo.toml and transcript schema now.","tool_calls":[{"id":"2"}]}"###,
            "\n",
            r###"{"step_index":3,"source":"MODEL","type":"GENERIC","created_at":"2026-12-18T01:00:03Z","content":"tool output ignored"}"###,
            "\n",
            r###"{"step_index":4,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:05Z","content":"## Findings\n\nEverything looks clean.","tool_calls":[]}"###,
            "\n"
        );

        let interactions = parse_antigravity_jsonl(jsonl);
        assert_eq!(interactions.len(), 1);
        assert_eq!(interactions[0].progress_notes.len(), 1);
        assert_eq!(
            interactions[0].progress_notes[0].raw_markdown,
            "Checking your Cargo.toml and transcript schema now."
        );
        assert_eq!(interactions[0].sections.len(), 1);
        assert_eq!(interactions[0].sections[0].id, "step-4");
    }

    #[test]
    fn incremental_tailer_handles_appends_and_partial_lines() {
        let mut tmp = NamedTempFile::new().unwrap();
        let line1 = r#"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:00:00Z","content":"<USER_REQUEST>\nFirst turn\n</USER_REQUEST>"}"#;
        writeln!(tmp, "{line1}").unwrap();
        tmp.flush().unwrap();

        let mut tailer = AntigravityTailer::new(tmp.path().to_path_buf());
        assert!(tailer.poll().unwrap());
        assert_eq!(tailer.interactions().len(), 1);
        let offset_after_1 = tailer.byte_offset();

        // Write a partial JSON line without trailing newline.
        let line2_part_a = r###"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:05Z","content":"## Partial "###;
        let line2_part_b = r###"Complete"}"###;
        write!(tmp, "{line2_part_a}").unwrap();
        tmp.flush().unwrap();

        // Should not advance byte offset or emit partial data.
        assert!(!tailer.poll().unwrap());
        assert_eq!(tailer.byte_offset(), offset_after_1);
        assert_eq!(tailer.interactions()[0].sections.len(), 0);

        // Finish writing line2 + newline.
        writeln!(tmp, "{line2_part_b}").unwrap();
        tmp.flush().unwrap();

        assert!(tailer.poll().unwrap());
        assert_eq!(tailer.interactions().len(), 1);
        assert_eq!(tailer.interactions()[0].sections.len(), 1);
        assert_eq!(
            tailer.interactions()[0].sections[0].raw_markdown,
            "## Partial Complete"
        );

        // Polling again with no new data produces no duplicates.
        assert!(!tailer.poll().unwrap());
        assert_eq!(tailer.interactions()[0].sections.len(), 1);
    }

    #[test]
    fn toc_builder_extracts_titles_and_h2_h3_anchors() {
        let jsonl = concat!(
            r###"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:00:00Z","content":"<USER_REQUEST>\nExplain the storage layer\n</USER_REQUEST>"}"###,
            "\n",
            r###"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:05Z","content":"## Sidecar Storage\n\nIntro\n\n```md\n## Ignored Inside Fence\n```\n\n### Refinements\n\nDetails\n\n### Pushed Docs\n\nMore"}"###,
            "\n",
            r###"{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:02:00Z","content":"<USER_REQUEST>\nFallback title prompt with no heading in reply\n</USER_REQUEST>"}"###,
            "\n",
            r###"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:02:05Z","content":"Plain paragraph response with no headings at all."}"###,
            "\n"
        );

        let interactions = parse_antigravity_jsonl(jsonl);
        let toc = build_toc(&interactions, false);
        assert_eq!(toc.len(), 2);
        assert_eq!(toc[0].title, "Sidecar Storage");
        assert_eq!(toc[0].headings.len(), 3);
        assert_eq!(toc[0].headings[0].slug, "sidecar-storage");
        assert_eq!(toc[0].headings[1].text, "Refinements");
        assert_eq!(toc[0].headings[2].text, "Pushed Docs");

        assert_eq!(toc[1].title, "Fallback title prompt with no heading in reply");
        assert!(toc[1].headings.is_empty());
    }

    #[test]
    fn parses_agy_conversations_list_table() {
        let sample = "\
Saved conversations: 2 (total 1.6 MB)

ID                                    SIZE      MODIFIED          STATUS  TITLE
043813d2-c26d-42dc-9251-32933c8915c5  1.0 MB    2026-12-14 16:07  idle    Find Broken File References
5bd3bde6-c825-46aa-b2a8-87be526cbbed  672.0 KB  2026-12-18 00:56  active  Living Doc Companion

Showing 2 of 2 conversations.
";
        let map = parse_agy_conversations_list(sample);
        assert_eq!(map.len(), 2);
        assert_eq!(
            map["043813d2-c26d-42dc-9251-32933c8915c5"].title,
            "Find Broken File References"
        );
        assert_eq!(
            map["043813d2-c26d-42dc-9251-32933c8915c5"].status,
            SessionStatus::Idle
        );
        assert_eq!(
            map["5bd3bde6-c825-46aa-b2a8-87be526cbbed"].status,
            SessionStatus::Active
        );
    }
}
