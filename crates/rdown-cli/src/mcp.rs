use crate::launcher;
use rdown_core::config::{ConfigResponse, RdownConfig};
use rdown_core::model::{DaemonRuntimeInfo, HealthResponse};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

#[derive(Debug, Clone, Default)]
pub struct McpOptions {
    /// Override daemon connection info (used in deterministic tests).
    pub daemon_override: Option<DaemonRuntimeInfo>,
    /// Disable spawning a desktop window (used in headless tests).
    pub disable_window_launch: bool,
}

pub async fn run_stdio_server(options: McpOptions) -> Result<(), String> {
    let stdin = tokio::io::stdin();
    let stdout = tokio::io::stdout();
    serve_mcp_streams(BufReader::new(stdin), stdout, options).await
}

pub async fn serve_mcp_streams<R, W>(
    mut reader: R,
    mut writer: W,
    options: McpOptions,
) -> Result<(), String>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader
            .read_line(&mut line)
            .await
            .map_err(|e| format!("MCP stdin read error: {e}"))?;
        if bytes == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let req: JsonRpcRequest = match serde_json::from_str(trimmed) {
            Ok(req) => req,
            Err(err) => {
                let err_resp = JsonRpcResponse {
                    jsonrpc: "2.0",
                    id: Value::Null,
                    result: None,
                    error: Some(JsonRpcError {
                        code: -32700,
                        message: format!("Parse error: {err}"),
                    }),
                };
                write_json_line(&mut writer, &err_resp).await?;
                continue;
            }
        };

        // Notifications have no `id` and must not receive a response.
        let Some(id) = req.id.clone() else {
            continue;
        };

        let response = handle_request(id, &req.method, req.params, &options).await;
        write_json_line(&mut writer, &response).await?;
    }
    Ok(())
}

async fn write_json_line<W: AsyncWrite + Unpin>(
    writer: &mut W,
    resp: &JsonRpcResponse,
) -> Result<(), String> {
    let mut serialized =
        serde_json::to_string(resp).map_err(|e| format!("MCP serialize error: {e}"))?;
    serialized.push('\n');
    writer
        .write_all(serialized.as_bytes())
        .await
        .map_err(|e| format!("MCP stdout write error: {e}"))?;
    writer
        .flush()
        .await
        .map_err(|e| format!("MCP stdout flush error: {e}"))?;
    Ok(())
}

async fn handle_request(
    id: Value,
    method: &str,
    params: Value,
    options: &McpOptions,
) -> JsonRpcResponse {
    match method {
        "initialize" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "rdown",
                    "version": env!("CARGO_PKG_VERSION")
                }
            })),
            error: None,
        },
        "ping" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({})),
            error: None,
        },
        "tools/list" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({
                "tools": tool_definitions()
            })),
            error: None,
        },
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match call_tool(name, args, options).await {
                Ok(text) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "content": [
                            { "type": "text", "text": text }
                        ],
                        "isError": false
                    })),
                    error: None,
                },
                Err(err) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "content": [
                            { "type": "text", "text": err }
                        ],
                        "isError": true
                    })),
                    error: None,
                },
            }
        }
        _ => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32601,
                message: format!("Method not found: {method}"),
            }),
        },
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "rdown_open",
            "description": "Open or focus the rdown living-documentation desktop reader on the current Antigravity conversation (auto-detects ANTIGRAVITY_CONVERSATION_ID if omitted).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conversation_id": {
                        "type": "string",
                        "description": "Optional conversation ID to display in rdown."
                    }
                }
            }
        },
        {
            "name": "rdown_publish",
            "description": "Publish clean, human-review-ready Markdown directly into the live rdown reader window. Transform the output into clean, scannable Markdown ready for human review. Do NOT include the user's prompt unless explicitly asked.",
            "inputSchema": {
                "type": "object",
                "required": ["title", "markdown"],
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Concise section title shown in the rdown reader."
                    },
                    "markdown": {
                        "type": "string",
                        "description": "Clean, scannable Markdown ready for human review (omit the user's prompt unless explicitly requested)."
                    },
                    "conversation_id": {
                        "type": "string",
                        "description": "Optional conversation ID to attach this published note to."
                    },
                    "open_window": {
                        "type": "boolean",
                        "description": "Whether to open the rdown window if no reader window is currently connected (defaults to true)."
                    }
                }
            }
        },
        {
            "name": "rdown_status",
            "description": "Check rdown daemon health, active tracked session, connected reader windows, and configured refine SKILL.md path.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        }
    ])
}

async fn resolve_daemon(options: &McpOptions) -> Result<DaemonRuntimeInfo, String> {
    if let Some(ref info) = options.daemon_override {
        return Ok(info.clone());
    }
    let cfg = RdownConfig::load_default().unwrap_or_default();
    launcher::ensure_daemon_running(Some(cfg.port)).await
}

fn resolve_conversation_id(explicit: Option<&str>) -> Option<String> {
    explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("ANTIGRAVITY_CONVERSATION_ID")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
}

async fn call_tool(name: &str, args: Value, options: &McpOptions) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    match name {
        "rdown_open" => {
            let info = resolve_daemon(options).await?;
            let conv_id = resolve_conversation_id(
                args.get("conversation_id").and_then(|v| v.as_str()),
            );
            let resp = client
                .post(format!("http://127.0.0.1:{}/api/control/open", info.port))
                .bearer_auth(&info.token)
                .json(&json!({ "session_id": conv_id }))
                .send()
                .await
                .map_err(|e| format!("Failed to reach rdown daemon: {e}"))?;

            let body: Value = resp.json().await.map_err(|e| e.to_string())?;
            let connected = body
                .get("connected_clients")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let session_id = body
                .get("session_id")
                .and_then(|v| v.as_str())
                .unwrap_or("none");

            let mut window_note = "reused connected window";
            if connected == 0 && !options.disable_window_launch {
                let cfg = RdownConfig::load_default().unwrap_or_default();
                let url = format!("http://127.0.0.1:{}/#token={}", info.port, info.token);
                launcher::open_window(&url, &cfg.window_mode)?;
                window_note = "launched desktop window";
            }

            Ok(format!(
                "rdown is open on session `{session_id}` ({window_note}, port {}).",
                info.port
            ))
        }
        "rdown_publish" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Published Note")
                .to_string();
            let markdown = args
                .get("markdown")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `markdown`".to_string())?
                .to_string();
            let conv_id = resolve_conversation_id(
                args.get("conversation_id").and_then(|v| v.as_str()),
            );
            let should_open = args
                .get("open_window")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);

            let info = resolve_daemon(options).await?;
            let resp = client
                .post(format!("http://127.0.0.1:{}/api/control/push", info.port))
                .bearer_auth(&info.token)
                .json(&json!({
                    "session_id": conv_id,
                    "title": title,
                    "markdown": markdown,
                }))
                .send()
                .await
                .map_err(|e| format!("Failed to publish to rdown daemon: {e}"))?;

            if !resp.status().is_success() {
                return Err(format!("rdown daemon returned HTTP {}", resp.status()));
            }
            let body: Value = resp.json().await.map_err(|e| e.to_string())?;
            let session_id = body
                .get("session_id")
                .and_then(|v| v.as_str())
                .unwrap_or("scratchpad");
            let section_id = body
                .pointer("/section/id")
                .and_then(|v| v.as_str())
                .unwrap_or("pushed");

            if should_open && !options.disable_window_launch {
                if let Ok(health) = client
                    .get(format!("http://127.0.0.1:{}/api/health", info.port))
                    .send()
                    .await
                {
                    if let Ok(h) = health.json::<HealthResponse>().await {
                        if h.connected_clients == 0 {
                            let cfg = RdownConfig::load_default().unwrap_or_default();
                            let url =
                                format!("http://127.0.0.1:{}/#token={}", info.port, info.token);
                            let _ = launcher::open_window(&url, &cfg.window_mode);
                        }
                    }
                }
            }

            Ok(format!(
                "Published \"{title}\" ({section_id}) to rdown session `{session_id}`."
            ))
        }
        "rdown_status" => {
            let running = if let Some(ref info) = options.daemon_override {
                let h = client
                    .get(format!("http://127.0.0.1:{}/api/health", info.port))
                    .send()
                    .await
                    .ok();
                match h {
                    Some(resp) => resp
                        .json::<HealthResponse>()
                        .await
                        .ok()
                        .map(|health| (info.clone(), health)),
                    None => None,
                }
            } else {
                launcher::check_running_daemon().await
            };

            match running {
                Some((info, health)) => {
                    let cfg_resp = client
                        .get(format!("http://127.0.0.1:{}/api/config", info.port))
                        .bearer_auth(&info.token)
                        .send()
                        .await
                        .ok();
                    let skill_line = match cfg_resp {
                        Some(r) => match r.json::<ConfigResponse>().await {
                            Ok(c) => format!(
                                "refine_skill_path: {:?} ({:?})",
                                c.config.refine_skill_path, c.skill_path_status
                            ),
                            Err(_) => "refine_skill_path: unknown".to_string(),
                        },
                        None => "refine_skill_path: unknown".to_string(),
                    };
                    Ok(format!(
                        "rdown daemon is RUNNING on 127.0.0.1:{} (pid {})\nactive_session: {}\nconnected_windows: {}\n{}",
                        info.port,
                        health.pid,
                        health.active_session_id.as_deref().unwrap_or("none"),
                        health.connected_clients,
                        skill_line
                    ))
                }
                None => Ok("rdown daemon is STOPPED. Call `rdown_open` or run `rdown open` to start it.".to_string()),
            }
        }
        _ => Err(format!("Unknown MCP tool: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rdown_core::server::{bind_loopback, build_router, AppState};
    use rdown_core::store::SidecarStore;
    use tempfile::tempdir;

    #[tokio::test]
    async fn mcp_stdio_handles_initialize_list_and_publish() {
        let dir = tempdir().unwrap();
        let cfg = RdownConfig::default();
        let cfg_path = dir.path().join("config.toml");
        let store = SidecarStore::new(dir.path().join("store"));
        let token = "mcp-test-token".to_string();

        let state = AppState::new_with_options(token.clone(), cfg, cfg_path, store.clone(), false);
        let router = build_router(state);
        let (listener, addr) = bind_loopback(0).await.unwrap();
        let server_task = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });

        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
            "\n",
            r###"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rdown_publish","arguments":{"title":"Architecture Summary","markdown":"## Pure Rust\n\nZero C deps.","conversation_id":"conv-mcp","open_window":false}}}"###,
            "\n"
        );

        let mut output = Vec::new();
        let opts = McpOptions {
            daemon_override: Some(DaemonRuntimeInfo {
                pid: std::process::id(),
                port: addr.port(),
                token,
                started_at: chrono::Utc::now().to_rfc3339(),
            }),
            disable_window_launch: true,
        };

        serve_mcp_streams(BufReader::new(input.as_bytes()), &mut output, opts)
            .await
            .unwrap();

        let out_str = String::from_utf8(output).unwrap();
        let responses: Vec<Value> = out_str
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();

        // Notification produces no response -> 3 responses for ids 1, 2, 3.
        assert_eq!(responses.len(), 3);
        assert_eq!(responses[0]["id"], 1);
        assert_eq!(responses[0]["result"]["serverInfo"]["name"], "rdown");

        assert_eq!(responses[1]["id"], 2);
        let tools = responses[1]["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(names, vec!["rdown_open", "rdown_publish", "rdown_status"]);

        assert_eq!(responses[2]["id"], 3);
        assert_eq!(responses[2]["result"]["isError"], false);
        let text = responses[2]["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(text.contains("Architecture Summary"));

        let pushed = store.load_pushed_docs("conv-mcp").unwrap();
        assert_eq!(pushed.len(), 1);
        assert_eq!(pushed[0].raw_markdown, "## Pure Rust\n\nZero C deps.");

        server_task.abort();
    }
}
