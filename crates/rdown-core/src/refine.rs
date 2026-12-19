use crate::config::{expand_tilde, RdownConfig};
use crate::model::{RefineMode, SectionView, WsEvent};
use crate::store::SidecarStore;
use std::collections::HashMap;
use std::fs;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, Mutex};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const BUILTIN_READABILITY_PROMPT: &str = "\
Transform the provided AI output into clear, scannable Markdown ready for human review. \
Use concise headings (## / ###), clean bullet lists, tables where helpful, and properly fenced code blocks. \
Preserve every technical fact, file path, command, and code snippet accurately. \
NEVER include or repeat the user's prompt unless explicitly requested. \
Output ONLY the improved Markdown with no preamble or commentary.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamChunk {
    Delta(String),
    Final(String),
    Error(String),
}

#[derive(Debug, Clone)]
pub struct LoadedSkill {
    pub instructions: String,
    pub source_path: Option<String>,
}

/// Loads instructions from `config.refine_skill_path` (stripping optional YAML frontmatter)
/// or falls back to `BUILTIN_READABILITY_PROMPT`.
pub fn load_skill_instructions(config: &RdownConfig) -> LoadedSkill {
    let trimmed = config.refine_skill_path.trim();
    if !trimmed.is_empty() {
        let resolved = expand_tilde(trimmed);
        if let Ok(raw) = fs::read_to_string(&resolved) {
            let stripped = strip_yaml_frontmatter(&raw).trim().to_string();
            if !stripped.is_empty() {
                return LoadedSkill {
                    instructions: stripped,
                    source_path: Some(resolved.to_string_lossy().to_string()),
                };
            }
        }
    }

    LoadedSkill {
        instructions: BUILTIN_READABILITY_PROMPT.to_string(),
        source_path: None,
    }
}

/// Strips leading YAML frontmatter delimited by `---` lines if present.
pub fn strip_yaml_frontmatter(input: &str) -> &str {
    let trimmed = input.trim_start_matches('\u{feff}');
    let Some(after_open) = trimmed
        .strip_prefix("---\n")
        .or_else(|| trimmed.strip_prefix("---\r\n"))
    else {
        return input;
    };

    let mut offset = 0usize;
    for line in after_open.split_inclusive('\n') {
        let bare = line.trim_end_matches(&['\r', '\n'][..]);
        offset += line.len();
        if bare == "---" || bare == "..." {
            return after_open[offset..].trim_start_matches(&['\r', '\n'][..]);
        }
    }
    input
}

/// Assembles the in-place background rewrite prompt for `agy -p`.
pub fn build_in_place_prompt(
    skill_instructions: &str,
    custom_prompt: Option<&str>,
    raw_markdown: &str,
) -> String {
    let mut out = String::new();
    out.push_str(skill_instructions.trim());
    out.push_str("\n\n");

    if let Some(custom) = custom_prompt.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("Additional user instruction for this refinement:\n");
        out.push_str(custom);
        out.push_str("\n\n");
    }

    out.push_str("Return ONLY the refined Markdown document. Do not wrap the whole document in outer code fences or add meta-commentary.\n\n");
    out.push_str("<SOURCE_MARKDOWN>\n");
    out.push_str(raw_markdown.trim());
    out.push_str("\n</SOURCE_MARKDOWN>\n");
    out
}

/// Assembles the focused contextual prompt for `SendToSession` (`agy -r <id> -p ...`).
pub fn build_send_to_session_prompt(
    section_id: &str,
    section_title: Option<&str>,
    custom_prompt: Option<&str>,
    raw_markdown: &str,
) -> String {
    let label = section_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|t| format!("section \"{t}\" ({section_id})"))
        .unwrap_or_else(|| format!("section {section_id}"));

    let instruction = custom_prompt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Refine and clarify this section for easier reading, keeping all technical accuracy.");

    // Include a concise excerpt so the agent has immediate anchor context even in long sessions.
    let excerpt: String = raw_markdown.trim().chars().take(1200).collect();
    let ellipsis = if raw_markdown.trim().chars().count() > 1200 {
        "\n...[truncated]"
    } else {
        ""
    };

    format!(
        "Regarding your previous output in {label}:\n\nInstruction: {instruction}\n\nExcerpt for context:\n```markdown\n{excerpt}{ellipsis}\n```"
    )
}

/// Parses one NDJSON line emitted by `agy -p ... --output-format stream-json`.
pub fn parse_agy_stream_json_line(line: &str) -> Option<StreamChunk> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let event = val.get("event").and_then(|v| v.as_str()).unwrap_or("");

    match event {
        "step_update" => {
            let su = val.get("step_update")?;
            let step_type = su.get("step_type").and_then(|v| v.as_str()).unwrap_or("");
            if step_type == "agent_response" {
                if let Some(delta) = su.get("text_delta").and_then(|v| v.as_str()) {
                    if !delta.is_empty() {
                        return Some(StreamChunk::Delta(delta.to_string()));
                    }
                }
            }
            None
        }
        "result" => {
            let res = val.get("result")?;
            let status = res.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if status.eq_ignore_ascii_case("SUCCESS") {
                let response = res
                    .get("response")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                return Some(StreamChunk::Final(response));
            }
            let err = res
                .get("error")
                .and_then(|v| v.as_str())
                .or_else(|| res.get("message").and_then(|v| v.as_str()))
                .unwrap_or("Antigravity CLI returned an error status");
            Some(StreamChunk::Error(err.to_string()))
        }
        "error" => {
            let msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .or_else(|| val.get("message").and_then(|v| v.as_str()))
                .unwrap_or("Antigravity CLI emitted an error event");
            Some(StreamChunk::Error(msg.to_string()))
        }
        _ => None,
    }
}

#[derive(Debug, Clone)]
pub struct RefineRequest {
    pub session_id: String,
    pub section_id: String,
    pub section_title: Option<String>,
    pub raw_markdown: String,
    pub mode: RefineMode,
    pub custom_prompt: Option<String>,
}

/// Manages concurrent per-section Refine jobs with cooperative cancellation.
#[derive(Clone)]
pub struct RefineEngine {
    jobs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    events: broadcast::Sender<WsEvent>,
    store: SidecarStore,
}

impl RefineEngine {
    pub fn new(events: broadcast::Sender<WsEvent>, store: SidecarStore) -> Self {
        Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            events,
            store,
        }
    }

    pub async fn start_job(&self, req: RefineRequest, config: RdownConfig) -> String {
        let job_id = format!("refine-{}", Uuid::new_v4().simple());
        let cancel = CancellationToken::new();
        {
            let mut guard = self.jobs.lock().await;
            guard.insert(job_id.clone(), cancel.clone());
        }

        let engine = self.clone();
        let job_id_clone = job_id.clone();
        tokio::spawn(async move {
            engine.run_job(job_id_clone.clone(), req, config, cancel).await;
            let mut guard = engine.jobs.lock().await;
            guard.remove(&job_id_clone);
        });

        job_id
    }

    pub async fn cancel(&self, job_id: &str) -> bool {
        let guard = self.jobs.lock().await;
        if let Some(token) = guard.get(job_id) {
            token.cancel();
            true
        } else {
            false
        }
    }

    async fn run_job(
        &self,
        job_id: String,
        req: RefineRequest,
        config: RdownConfig,
        cancel: CancellationToken,
    ) {
        let _ = self.events.send(WsEvent::RefineStarted {
            job_id: job_id.clone(),
            session_id: req.session_id.clone(),
            section_id: req.section_id.clone(),
            mode: req.mode.clone(),
        });

        let (prompt, skill_path, suggested_prompt, mut cmd) = match req.mode {
            RefineMode::InPlace => {
                let skill = load_skill_instructions(&config);
                let assembled = build_in_place_prompt(
                    &skill.instructions,
                    req.custom_prompt.as_deref(),
                    &req.raw_markdown,
                );
                let mut c = Command::new("agy");
                c.arg("--output-format")
                    .arg("stream-json")
                    .arg("--disable-slash-commands");
                if !config.refine_model.trim().is_empty() {
                    c.arg("--model").arg(config.refine_model.trim());
                }
                c.arg("-p").arg(&assembled);
                (assembled, skill.source_path, None, c)
            }
            RefineMode::SendToSession => {
                let contextual = build_send_to_session_prompt(
                    &req.section_id,
                    req.section_title.as_deref(),
                    req.custom_prompt.as_deref(),
                    &req.raw_markdown,
                );
                let mut c = Command::new("agy");
                c.arg("-r")
                    .arg(&req.session_id)
                    .arg("--output-format")
                    .arg("stream-json")
                    .arg("-p")
                    .arg(&contextual);
                (contextual.clone(), None, Some(contextual), c)
            }
        };

        let _ = prompt;
        cmd.env("RDOWN_SUPPRESS_HOOKS", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let _ = self.events.send(WsEvent::RefineError {
                    job_id,
                    session_id: req.session_id,
                    section_id: req.section_id,
                    message: format!("Failed to launch `agy`: {err}"),
                    suggested_prompt,
                });
                return;
            }
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = self.events.send(WsEvent::RefineError {
                job_id,
                session_id: req.session_id,
                section_id: req.section_id,
                message: "Could not capture `agy` stdout".to_string(),
                suggested_prompt,
            });
            return;
        };

        let stderr_handle = child.stderr.take().map(|mut stderr| {
            tokio::spawn(async move {
                let mut buf = String::new();
                let _ = stderr.read_to_string(&mut buf).await;
                buf
            })
        });

        let mut reader = BufReader::new(stdout).lines();
        let mut accumulated = String::new();
        let mut final_from_result: Option<String> = None;
        let mut stream_error: Option<String> = None;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = child.kill().await;
                    let _ = self.events.send(WsEvent::RefineError {
                        job_id,
                        session_id: req.session_id,
                        section_id: req.section_id,
                        message: "Refinement cancelled.".to_string(),
                        suggested_prompt: None,
                    });
                    return;
                }
                line_res = reader.next_line() => {
                    match line_res {
                        Ok(Some(line)) => {
                            if let Some(chunk) = parse_agy_stream_json_line(&line) {
                                match chunk {
                                    StreamChunk::Delta(delta) => {
                                        accumulated.push_str(&delta);
                                        let _ = self.events.send(WsEvent::RefineDelta {
                                            job_id: job_id.clone(),
                                            session_id: req.session_id.clone(),
                                            section_id: req.section_id.clone(),
                                            chunk: delta,
                                        });
                                    }
                                    StreamChunk::Final(resp) => {
                                        if !resp.trim().is_empty() {
                                            final_from_result = Some(resp);
                                        }
                                    }
                                    StreamChunk::Error(err) => {
                                        stream_error = Some(err);
                                    }
                                }
                            }
                        }
                        Ok(None) => break,
                        Err(err) => {
                            stream_error = Some(format!("Error reading `agy` stream: {err}"));
                            break;
                        }
                    }
                }
            }
        }

        let status = child.wait().await;
        let stderr_text = match stderr_handle {
            Some(handle) => handle.await.unwrap_or_default(),
            None => String::new(),
        };

        let exit_ok = status.map(|s| s.success()).unwrap_or(false);
        if let Some(err_msg) = stream_error {
            let formatted = format_refine_error(&req.mode, &err_msg, &stderr_text);
            let _ = self.events.send(WsEvent::RefineError {
                job_id,
                session_id: req.session_id,
                section_id: req.section_id,
                message: formatted,
                suggested_prompt,
            });
            return;
        }

        let final_markdown = final_from_result
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| accumulated.clone())
            .trim()
            .to_string();

        if !exit_ok && final_markdown.is_empty() {
            let raw_err = if stderr_text.trim().is_empty() {
                "`agy` exited with a non-zero status".to_string()
            } else {
                stderr_text.trim().to_string()
            };
            let formatted = format_refine_error(&req.mode, &raw_err, &stderr_text);
            let _ = self.events.send(WsEvent::RefineError {
                job_id,
                session_id: req.session_id,
                section_id: req.section_id,
                message: formatted,
                suggested_prompt,
            });
            return;
        }

        if req.mode == RefineMode::InPlace && !final_markdown.is_empty() {
            if let Err(err) = self.store.save_refinement(
                &req.session_id,
                &req.section_id,
                &final_markdown,
                skill_path,
                req.custom_prompt.clone(),
                SectionView::Refined,
            ) {
                tracing::warn!(error = %err, "failed to persist refinement sidecar");
            }
        }

        let _ = self.events.send(WsEvent::RefineDone {
            job_id,
            session_id: req.session_id,
            section_id: req.section_id,
            markdown: final_markdown,
        });
    }
}

fn format_refine_error(mode: &RefineMode, message: &str, stderr: &str) -> String {
    let combined = format!("{message} {stderr}").to_lowercase();
    if *mode == RefineMode::SendToSession
        && (combined.contains("lock")
            || combined.contains("busy")
            || combined.contains("in use")
            || combined.contains("already active")
            || combined.contains("running"))
    {
        return "This Antigravity session appears active in your terminal TUI (session lock). Copy the contextual prompt below and paste it directly into your terminal.".to_string();
    }
    message.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn refine_prompt_builder_reads_manual_skill_path_and_strips_frontmatter() {
        // 1. Empty skill path -> built-in default
        let default_cfg = RdownConfig::default();
        let loaded_default = load_skill_instructions(&default_cfg);
        assert!(loaded_default.source_path.is_none());
        assert!(loaded_default
            .instructions
            .contains("NEVER include or repeat the user's prompt"));

        // 2. Explicit SKILL.md with YAML frontmatter -> strips frontmatter
        let dir = tempdir().unwrap();
        let skill_path = dir.path().join("SKILL.md");
        fs::write(
            &skill_path,
            "---\nname: readability\ndescription: Clean markdown\n---\n\n# Readability Skill\n\nRewrite into crisp executive bullet points.",
        )
        .unwrap();

        let mut custom_cfg = RdownConfig::default();
        custom_cfg.refine_skill_path = skill_path.to_string_lossy().to_string();
        let loaded = load_skill_instructions(&custom_cfg);
        assert_eq!(
            loaded.source_path.as_deref(),
            Some(skill_path.to_string_lossy().as_ref())
        );
        assert!(!loaded.instructions.contains("name: readability"));
        assert!(loaded.instructions.contains("# Readability Skill"));

        let prompt = build_in_place_prompt(
            &loaded.instructions,
            Some("Add a summary table"),
            "Raw paragraph text",
        );
        assert!(prompt.contains("Rewrite into crisp executive bullet points."));
        assert!(prompt.contains("Add a summary table"));
        assert!(prompt.contains("<SOURCE_MARKDOWN>\nRaw paragraph text\n</SOURCE_MARKDOWN>"));
    }

    #[test]
    fn parses_agy_stream_json_events() {
        let delta_line = r###"{"event":"step_update","step_update":{"conversation_id":"abc","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"## Hello"}}"###;
        assert_eq!(
            parse_agy_stream_json_line(delta_line),
            Some(StreamChunk::Delta("## Hello".to_string()))
        );

        let user_line = r###"{"event":"step_update","step_update":{"conversation_id":"abc","step_index":0,"state":"DONE","step_type":"user_input"}}"###;
        assert_eq!(parse_agy_stream_json_line(user_line), None);

        let result_line = r###"{"event":"result","result":{"conversation_id":"abc","status":"SUCCESS","response":"## Hello World\n"}}"###;
        assert_eq!(
            parse_agy_stream_json_line(result_line),
            Some(StreamChunk::Final("## Hello World\n".to_string()))
        );
    }
}
