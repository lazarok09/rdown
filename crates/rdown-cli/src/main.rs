mod launcher;
mod mcp;
mod plugin;

use chrono::Utc;
use clap::{Parser, Subcommand};
use rdown_core::config::{ConfigResponse, RdownConfig};
use rdown_core::model::DaemonRuntimeInfo;
use rdown_core::server::{bind_loopback, build_router, generate_bearer_token, AppState};
use rdown_core::store::{
    read_runtime_info, remove_runtime_info, runtime_info_path, write_runtime_info, SidecarStore,
};
use serde_json::json;
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

#[derive(Parser, Debug)]
#[command(
    name = "rdown",
    version,
    about = "Live Rust Markdown companion for AI coding agents"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Open (or focus) the rdown living-documentation desktop reader
    Open {
        /// Target conversation/session ID (defaults to latest active session)
        #[arg(long, short = 's')]
        session: Option<String>,
        /// Preferred localhost port for the daemon
        #[arg(long, short = 'p')]
        port: Option<u16>,
        /// Start daemon and select session without launching a desktop window
        #[arg(long)]
        no_window: bool,
    },
    /// Run the rdown localhost daemon in the foreground
    Daemon {
        /// Preferred localhost port (falls back to an ephemeral port if occupied)
        #[arg(long, short = 'p')]
        port: Option<u16>,
    },
    /// Push a Markdown file (or `-` for stdin) directly into the live reader
    Push {
        /// Path to a Markdown file, or `-` to read from stdin
        source: String,
        /// Optional display title for the pushed note
        #[arg(long, short = 't')]
        title: Option<String>,
        /// Target session ID (defaults to active or latest session)
        #[arg(long, short = 's')]
        session: Option<String>,
        /// Do not auto-open the desktop window if none is connected
        #[arg(long)]
        no_window: bool,
    },
    /// Handle Antigravity lifecycle hook payload on stdin (fast non-blocking notify)
    HookNotify,
    /// Run the MCP stdio JSON-RPC 2.0 server
    Mcp,
    /// Manage the bundled Antigravity plugin (hooks, MCP server, readability skill)
    Plugin {
        #[command(subcommand)]
        action: PluginCommands,
    },
    /// Manage offline SHA-256 verified Pocket TTS local model weights & voices
    Tts {
        #[command(subcommand)]
        action: TtsCommands,
    },
    /// Print daemon health, active session, and linked SKILL.md status
    Status,
    /// Stop the running background daemon cleanly
    Stop,
}

#[derive(Subcommand, Debug)]
enum TtsCommands {
    /// Explicitly download & SHA-256 verify pinned Pocket TTS weights + 8 built-in voices
    Install,
    /// Verify SHA-256 integrity of installed local Pocket TTS weights & voices
    Verify,
    /// Show local Pocket TTS model directory, status, and available voices
    Status,
}

#[derive(Subcommand, Debug)]
enum PluginCommands {
    /// Install the embedded Antigravity plugin into ~/.gemini/config/plugins/rdown
    Install,
    /// Remove the Antigravity plugin from ~/.gemini/config/plugins/rdown
    Uninstall,
    /// Show Antigravity plugin installation status
    Status,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();

    // Keep stdout completely clean for `hook-notify` and `mcp` JSON protocols.
    if !matches!(cli.command, Commands::HookNotify | Commands::Mcp) {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "rdown=info,rdown_core=info".into()),
            )
            .with_writer(std::io::stderr)
            .try_init();
    }

    let result = match cli.command {
        Commands::Open {
            session,
            port,
            no_window,
        } => cmd_open(session, port, no_window).await,
        Commands::Daemon { port } => cmd_daemon(port).await,
        Commands::Push {
            source,
            title,
            session,
            no_window,
        } => cmd_push(source, title, session, no_window).await,
        Commands::HookNotify => {
            cmd_hook_notify().await;
            Ok(())
        }
        Commands::Mcp => mcp::run_stdio_server(mcp::McpOptions::default()).await,
        Commands::Plugin { action } => cmd_plugin(action),
        Commands::Tts { action } => cmd_tts(action).await,
        Commands::Status => cmd_status().await,
        Commands::Stop => cmd_stop().await,
    };

    if let Err(err) = result {
        eprintln!("rdown error: {err}");
        std::process::exit(1);
    }
}

async fn cmd_daemon(port_override: Option<u16>) -> Result<(), String> {
    let config_path = RdownConfig::default_config_path();
    let config = RdownConfig::load_from(&config_path).unwrap_or_default();
    let preferred_port = port_override.unwrap_or(config.port);

    let (listener, addr) = bind_loopback(preferred_port)
        .await
        .map_err(|e| format!("failed to bind loopback listener: {e}"))?;

    let token = generate_bearer_token();
    let store = SidecarStore::new(SidecarStore::default_root());
    let state = AppState::new(token.clone(), config, config_path, store);
    let router = build_router(state);

    let info_path = runtime_info_path();
    let runtime_info = DaemonRuntimeInfo {
        pid: std::process::id(),
        port: addr.port(),
        token,
        started_at: Utc::now().to_rfc3339(),
    };
    write_runtime_info(&info_path, &runtime_info)
        .map_err(|e| format!("failed to write runtime daemon.json: {e}"))?;

    tracing::info!(
        port = addr.port(),
        pid = runtime_info.pid,
        "rdown daemon listening on 127.0.0.1"
    );

    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    let serve_res = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown)
        .await;

    remove_runtime_info(&info_path);
    serve_res.map_err(|e| format!("server exited with error: {e}"))
}

async fn cmd_open(
    session: Option<String>,
    port: Option<u16>,
    no_window: bool,
) -> Result<(), String> {
    let config = RdownConfig::load_default().unwrap_or_default();
    let info = launcher::ensure_daemon_running(port.or(Some(config.port))).await?;

    let target_session = session.or_else(|| {
        std::env::var("ANTIGRAVITY_CONVERSATION_ID")
            .ok()
            .filter(|s| !s.trim().is_empty())
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(format!("http://127.0.0.1:{}/api/control/open", info.port))
        .bearer_auth(&info.token)
        .json(&json!({ "session_id": target_session }))
        .send()
        .await
        .map_err(|e| format!("failed to contact rdown daemon: {e}"))?;

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let connected_clients = body
        .get("connected_clients")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let active_session = body
        .get("session_id")
        .and_then(|v| v.as_str())
        .unwrap_or("none");

    let url = format!("http://127.0.0.1:{}/#token={}", info.port, info.token);

    if no_window {
        println!("rdown daemon running on http://127.0.0.1:{}", info.port);
        println!("session: {active_session}");
        println!("url: {url}");
        return Ok(());
    }

    if connected_clients > 0 {
        println!(
            "rdown switched existing window to session `{active_session}` (http://127.0.0.1:{})",
            info.port
        );
        return Ok(());
    }

    let launched = launcher::open_window(&url, &config.window_mode)?;
    if launched {
        println!(
            "rdown opened desktop window on session `{active_session}` (http://127.0.0.1:{})",
            info.port
        );
    } else {
        println!("rdown ready at {url} (window_mode=none)");
    }
    Ok(())
}

async fn cmd_push(
    source: String,
    title: Option<String>,
    session: Option<String>,
    no_window: bool,
) -> Result<(), String> {
    let (markdown, inferred_title) = if source == "-" {
        let mut buf = String::new();
        std::io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| format!("failed to read stdin: {e}"))?;
        (buf, Some("Stdin Note".to_string()))
    } else {
        let path = PathBuf::from(&source);
        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("failed to read `{}`: {e}", path.display()))?;
        let fname = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_string);
        (content, fname)
    };

    let config = RdownConfig::load_default().unwrap_or_default();
    let info = launcher::ensure_daemon_running(Some(config.port)).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let final_title = title.or(inferred_title);
    let target_session = session.or_else(|| {
        std::env::var("ANTIGRAVITY_CONVERSATION_ID")
            .ok()
            .filter(|s| !s.trim().is_empty())
    });

    let resp = client
        .post(format!("http://127.0.0.1:{}/api/control/push", info.port))
        .bearer_auth(&info.token)
        .json(&json!({
            "session_id": target_session,
            "title": final_title,
            "markdown": markdown,
        }))
        .send()
        .await
        .map_err(|e| format!("failed to push markdown to daemon: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("daemon returned HTTP {}", resp.status()));
    }

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let sid = body
        .get("session_id")
        .and_then(|v| v.as_str())
        .unwrap_or("scratchpad");

    if !no_window {
        if let Some((_, health)) = launcher::check_running_daemon().await {
            if health.connected_clients == 0 {
                let url = format!("http://127.0.0.1:{}/#token={}", info.port, info.token);
                let _ = launcher::open_window(&url, &config.window_mode);
            }
        }
    }

    println!(
        "Pushed `{}` to rdown session `{sid}`.",
        final_title.as_deref().unwrap_or("Markdown")
    );
    Ok(())
}

/// Fast non-blocking Antigravity lifecycle hook handler.
/// Always emits `{}` on stdout and exits `0` so it never blocks the agent loop.
async fn cmd_hook_notify() {
    if std::env::var_os("RDOWN_SUPPRESS_HOOKS").is_some() {
        println!("{{}}");
        return;
    }

    let mut raw = String::new();
    let _ = std::io::stdin().read_to_string(&mut raw);

    if let Some(info) = read_runtime_info(&runtime_info_path()) {
        if let Ok(payload) = serde_json::from_str::<serde_json::Value>(raw.trim()) {
            let conv_id = payload.get("conversationId").and_then(|v| v.as_str());
            let transcript_path = payload.get("transcriptPath").and_then(|v| v.as_str());
            let hook_event_name = payload.get("hookEventName").and_then(|v| v.as_str());

            if let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_millis(150))
                .build()
            {
                let _ = client
                    .post(format!(
                        "http://127.0.0.1:{}/api/control/hook-notify",
                        info.port
                    ))
                    .bearer_auth(&info.token)
                    .json(&json!({
                        "conversationId": conv_id,
                        "transcriptPath": transcript_path,
                        "hookEventName": hook_event_name,
                    }))
                    .send()
                    .await;
            }
        }
    }

    println!("{{}}");
}

async fn cmd_status() -> Result<(), String> {
    let config_path = RdownConfig::default_config_path();
    let local_cfg = RdownConfig::load_from(&config_path).unwrap_or_default();

    match launcher::check_running_daemon().await {
        Some((info, health)) => {
            println!("status:            running");
            println!("pid:               {}", health.pid);
            println!("address:           http://127.0.0.1:{}", info.port);
            println!("version:           {}", health.version);
            println!("connected_windows: {}", health.connected_clients);
            println!(
                "active_session:    {}",
                health.active_session_id.as_deref().unwrap_or("(none)")
            );

            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(2))
                .build()
                .map_err(|e| e.to_string())?;
            if let Ok(resp) = client
                .get(format!("http://127.0.0.1:{}/api/config", info.port))
                .bearer_auth(&info.token)
                .send()
                .await
            {
                if let Ok(cfg_resp) = resp.json::<ConfigResponse>().await {
                    println!("config_path:       {}", cfg_resp.config_path);
                    println!("refine_skill_path: {:?}", cfg_resp.config.refine_skill_path);
                    println!("skill_status:      {:?}", cfg_resp.skill_path_status);
                    println!("refine_model:      {}", cfg_resp.config.refine_model);
                    return Ok(());
                }
            }
        }
        None => {
            println!("status:            stopped");
            println!("config_path:       {}", config_path.display());
            println!("refine_skill_path: {:?}", local_cfg.refine_skill_path);
            println!("skill_status:      {:?}", local_cfg.validate_skill_path());
        }
    }
    Ok(())
}

async fn cmd_stop() -> Result<(), String> {
    let path = runtime_info_path();
    let Some(info) = read_runtime_info(&path) else {
        println!("rdown daemon is not running.");
        return Ok(());
    };

    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        const SIGTERM: i32 = 15;
        let rc = unsafe { kill(info.pid as i32, SIGTERM) };
        if rc == 0 {
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                if launcher::check_running_daemon().await.is_none() {
                    break;
                }
            }
            remove_runtime_info(&path);
            println!("Stopped rdown daemon (pid {}).", info.pid);
            return Ok(());
        }
    }

    remove_runtime_info(&path);
    println!("Cleaned up stale rdown runtime state.");
    Ok(())
}

fn cmd_plugin(action: PluginCommands) -> Result<(), String> {
    let dir = plugin::default_plugin_dir()?;
    match action {
        PluginCommands::Install => {
            let skill_path = plugin::install_plugin_to(&dir)?;
            println!("Installed Antigravity plugin to {}", dir.display());
            println!("Bundled readability skill: {}", skill_path.display());
            println!("Run `agy plugin list` to verify activation.");
            Ok(())
        }
        PluginCommands::Uninstall => {
            if plugin::uninstall_plugin_from(&dir)? {
                println!("Removed Antigravity plugin from {}", dir.display());
            } else {
                println!("Antigravity plugin is not installed at {}", dir.display());
            }
            Ok(())
        }
        PluginCommands::Status => {
            plugin::print_plugin_status(&dir);
            Ok(())
        }
    }
}

async fn cmd_tts(action: TtsCommands) -> Result<(), String> {
    let cfg = RdownConfig::load_default().unwrap_or_default();
    let model_dir = cfg.resolved_tts_model_dir();

    match action {
        TtsCommands::Install => {
            println!("Installing SHA-256 verified Pocket TTS assets into {}", model_dir.display());
            println!("Pinned commit: {}", rdown_core::tts::POCKET_TTS_PINNED_REV);
            rdown_core::tts::install_verified_assets(&model_dir, |msg| println!("  {msg}")).await?;
            println!("\nAll Pocket TTS weights and 8 built-in voices verified and installed locally.");
            println!("rdown will now synthesize speech 100% offline in pure Rust.");
            Ok(())
        }
        TtsCommands::Verify => {
            println!("Verifying local Pocket TTS assets in {}...", model_dir.display());
            let mut failed = 0usize;
            for (asset, res) in rdown_core::tts::verify_all_assets(&model_dir) {
                match res {
                    Ok(_) => println!("  ✓ {} (SHA-256 ok)", asset.rel_path),
                    Err(err) => {
                        eprintln!("  ✗ {}: {err}", asset.rel_path);
                        failed += 1;
                    }
                }
            }
            if failed > 0 {
                Err(format!("{failed} Pocket TTS asset(s) failed verification"))
            } else {
                println!("All 10 Pocket TTS assets passed SHA-256 verification.");
                Ok(())
            }
        }
        TtsCommands::Status => {
            let installed = rdown_core::tts::core_assets_present(&model_dir);
            println!("engine:            pocket-tts (pure Rust / Candle, offline-only)");
            println!("model_dir:         {}", model_dir.display());
            println!("pinned_revision:   {}", rdown_core::tts::POCKET_TTS_PINNED_REV);
            println!("auto_download:     disabled (explicit `rdown tts install` required)");
            println!("core_installed:    {}", if installed { "yes" } else { "no" });
            println!("default_voice:     {}", cfg.tts_voice);
            println!("default_speed:     {:.2}x", cfg.tts_speed);
            println!("built_in_voices:");
            for v in rdown_core::tts::builtin_voices() {
                let marker = if v.id == cfg.tts_voice { "*" } else { " " };
                println!("  {marker} {:<8} ({:<6}) — {}", v.id, v.gender, v.description);
            }
            if !installed {
                println!("\nRun `rdown tts install` to download and SHA-256 verify local weights.");
            }
            Ok(())
        }
    }
}
