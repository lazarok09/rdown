use crate::adapter::antigravity::{
    apply_refinements, build_toc, AntigravityAdapter, AntigravityTailer,
};
use crate::adapter::TranscriptAdapter;
use crate::config::{ConfigResponse, RdownConfig};
use crate::model::{
    HealthResponse, Interaction, RefineMode, Section, SectionView, SessionBootstrap, SessionStatus,
    SessionSummary, WsEvent,
};
use crate::refine::{RefineEngine, RefineRequest};
use crate::store::SidecarStore;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use notify_debouncer_mini::new_debouncer;
use rand::RngCore;
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, Mutex, RwLock};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

#[derive(Embed)]
#[folder = "../../ui/dist"]
struct UiAssets;

struct WatcherHandle {
    session_id: String,
    cancel: CancellationToken,
    _task: JoinHandle<()>,
}

pub struct AppState {
    pub token: String,
    pub config_path: PathBuf,
    pub config: RwLock<RdownConfig>,
    pub store: SidecarStore,
    pub events: broadcast::Sender<WsEvent>,
    pub refine: RefineEngine,
    pub active_session_id: RwLock<Option<String>>,
    pub connected_clients: AtomicUsize,
    pub use_cli_enrichment: bool,
    watcher: Mutex<Option<WatcherHandle>>,
}

impl AppState {
    pub fn new(
        token: String,
        config: RdownConfig,
        config_path: PathBuf,
        store: SidecarStore,
    ) -> Arc<Self> {
        Self::new_with_options(token, config, config_path, store, true)
    }

    pub fn new_with_options(
        token: String,
        config: RdownConfig,
        config_path: PathBuf,
        store: SidecarStore,
        use_cli_enrichment: bool,
    ) -> Arc<Self> {
        let (events, _) = broadcast::channel(512);
        let refine = RefineEngine::new(events.clone(), store.clone());
        Arc::new(Self {
            token,
            config_path,
            config: RwLock::new(config),
            store,
            events,
            refine,
            active_session_id: RwLock::new(None),
            connected_clients: AtomicUsize::new(0),
            use_cli_enrichment,
            watcher: Mutex::new(None),
        })
    }

    pub async fn adapter(&self) -> AntigravityAdapter {
        let data_dir = self.config.read().await.resolved_antigravity_data_dir();
        if self.use_cli_enrichment {
            AntigravityAdapter::new(data_dir)
        } else {
            AntigravityAdapter::without_cli_enrichment(data_dir)
        }
    }

    /// Switches the active tracked session and starts live inotify tailing on its transcript.
    pub async fn watch_session(
        self: &Arc<Self>,
        session_id: String,
        transcript_override: Option<PathBuf>,
        broadcast_switch: bool,
    ) {
        let previous = {
            let mut active = self.active_session_id.write().await;
            let prev = active.clone();
            *active = Some(session_id.clone());
            prev
        };

        if broadcast_switch && previous.as_deref() != Some(session_id.as_str()) {
            let _ = self.events.send(WsEvent::SessionSwitched {
                session_id: session_id.clone(),
            });
        }

        let transcript_path = match transcript_override {
            Some(p) if p.is_file() => Some(p),
            _ => self.adapter().await.resolve_transcript_path(&session_id),
        };

        let mut watcher_guard = self.watcher.lock().await;
        if let Some(existing) = watcher_guard.as_ref() {
            if existing.session_id == session_id {
                return;
            }
        }
        if let Some(old) = watcher_guard.take() {
            old.cancel.cancel();
        }

        let Some(transcript_path) = transcript_path else {
            return;
        };

        let cancel = CancellationToken::new();
        let cancel_child = cancel.clone();
        let state = Arc::clone(self);
        let watched_session = session_id.clone();

        let task = tokio::spawn(async move {
            run_transcript_watcher(state, watched_session, transcript_path, cancel_child).await;
        });

        *watcher_guard = Some(WatcherHandle {
            session_id,
            cancel,
            _task: task,
        });
    }
}

async fn run_transcript_watcher(
    state: Arc<AppState>,
    session_id: String,
    transcript_path: PathBuf,
    cancel: CancellationToken,
) {
    let mut tailer = AntigravityTailer::new(transcript_path.clone());
    if let Err(err) = tailer.poll() {
        tracing::debug!(error = %err, path = %transcript_path.display(), "initial tailer poll failed");
    }

    let (tx, mut rx) = tokio::sync::mpsc::channel::<()>(32);

    let watch_dir = transcript_path
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let target_name = transcript_path.file_name().map(|n| n.to_os_string());

    let debouncer = new_debouncer(Duration::from_millis(80), move |res: notify_debouncer_mini::DebounceEventResult| {
        if let Ok(events) = res {
            let relevant = events.iter().any(|ev| {
                target_name
                    .as_ref()
                    .map(|name| ev.path.file_name() == Some(name.as_os_str()))
                    .unwrap_or(true)
            });
            if relevant {
                let _ = tx.try_send(());
            }
        }
    });

    let mut _watcher_guard = match debouncer {
        Ok(mut deb) => {
            if let Err(err) = deb
                .watcher()
                .watch(&watch_dir, notify::RecursiveMode::NonRecursive)
            {
                tracing::warn!(error = %err, dir = %watch_dir.display(), "failed to watch transcript dir");
            }
            Some(deb)
        }
        Err(err) => {
            tracing::warn!(error = %err, "failed to create notify debouncer");
            None
        }
    };

    // Also include a lightweight fallback poll every 2s in case WSL2/network FS misses an event.
    let mut fallback_tick = tokio::time::interval(Duration::from_secs(2));
    fallback_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            Some(_) = rx.recv() => {
                poll_and_broadcast(&state, &session_id, &mut tailer);
            }
            _ = fallback_tick.tick() => {
                poll_and_broadcast(&state, &session_id, &mut tailer);
            }
        }
    }
}

fn poll_and_broadcast(state: &Arc<AppState>, session_id: &str, tailer: &mut AntigravityTailer) {
    let prev_len = tailer.interactions().len();
    let prev_last_counts = tailer
        .interactions()
        .last()
        .map(|i| (i.sections.len(), i.progress_notes.len()));

    match tailer.poll() {
        Ok(true) => {
            let refinements = state.store.load_refinements(session_id).unwrap_or_default();
            let interactions = tailer.build_interactions_with_refinements(&refinements);
            let toc = build_toc(&interactions, true);

            let _ = state.events.send(WsEvent::TocUpdated {
                session_id: session_id.to_string(),
                toc,
            });

            // Broadcast any newly created interactions or the updated latest interaction.
            let start_idx = if interactions.len() > prev_len {
                prev_len.saturating_sub(1)
            } else {
                interactions.len().saturating_sub(1)
            };

            let curr_last_counts = interactions
                .last()
                .map(|i| (i.sections.len(), i.progress_notes.len()));

            if interactions.len() != prev_len || curr_last_counts != prev_last_counts {
                for interaction in interactions.iter().skip(start_idx) {
                    let _ = state.events.send(WsEvent::InteractionUpdated {
                        session_id: session_id.to_string(),
                        interaction: interaction.clone(),
                    });
                }
            }
        }
        Ok(false) => {}
        Err(err) => {
            tracing::debug!(error = %err, "transcript poll failed");
        }
    }
}

pub fn generate_bearer_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/", get(serve_index))
        .route("/assets/{*path}", get(serve_asset_nested))
        .route("/api/health", get(health_handler))
        .route("/api/sessions", get(list_sessions_handler))
        .route("/api/sessions/{id}/bootstrap", get(bootstrap_handler))
        .route("/api/sessions/{id}/interactions", get(interactions_handler))
        .route(
            "/api/sessions/{id}/sections/{sec_id}/view",
            post(set_section_view_handler),
        )
        .route("/api/sessions/{id}/refine", post(start_refine_handler))
        .route("/api/refine/{job_id}", delete(cancel_refine_handler))
        .route("/api/config", get(get_config_handler).put(put_config_handler))
        .route("/api/control/open", post(control_open_handler))
        .route("/api/control/hook-notify", post(control_hook_notify_handler))
        .route("/api/control/push", post(control_push_handler))
        .route("/ws", get(ws_handler))
        .fallback(get(serve_static_fallback))
        .with_state(state)
}

/// Binds strictly to `127.0.0.1:<preferred_port>`, falling back to `127.0.0.1:0` if occupied.
pub async fn bind_loopback(preferred_port: u16) -> std::io::Result<(TcpListener, SocketAddr)> {
    let preferred = SocketAddr::from(([127, 0, 0, 1], preferred_port));
    match TcpListener::bind(preferred).await {
        Ok(listener) => {
            let addr = listener.local_addr()?;
            Ok((listener, addr))
        }
        Err(_) if preferred_port != 0 => {
            let ephemeral = SocketAddr::from(([127, 0, 0, 1], 0));
            let listener = TcpListener::bind(ephemeral).await?;
            let addr = listener.local_addr()?;
            Ok((listener, addr))
        }
        Err(err) => Err(err),
    }
}

fn check_bearer_auth(state: &AppState, headers: &HeaderMap) -> Result<(), StatusCode> {
    let auth = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let Some(provided) = auth.strip_prefix("Bearer ") else {
        return Err(StatusCode::UNAUTHORIZED);
    };
    if constant_time_eq(provided.as_bytes(), state.token.as_bytes()) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

fn check_ws_origin(headers: &HeaderMap) -> Result<(), StatusCode> {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        // Non-browser local clients (CLI/tests) may omit Origin.
        return Ok(());
    };
    let lower = origin.to_ascii_lowercase();
    let allowed = lower.starts_with("http://127.0.0.1:")
        || lower == "http://127.0.0.1"
        || lower.starts_with("http://localhost:")
        || lower == "http://localhost"
        || lower.starts_with("https://127.0.0.1:")
        || lower.starts_with("https://localhost:");
    if allowed {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN)
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

// --- Static UI Serving ---

async fn serve_index() -> Response {
    serve_embedded_path("index.html")
}

async fn serve_asset_nested(AxumPath(path): AxumPath<String>) -> Response {
    serve_embedded_path(&format!("assets/{path}"))
}

async fn serve_static_fallback(uri: axum::http::Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path == "ws" {
        return StatusCode::NOT_FOUND.into_response();
    }
    if UiAssets::get(path).is_some() {
        serve_embedded_path(path)
    } else {
        serve_embedded_path("index.html")
    }
}

fn serve_embedded_path(path: &str) -> Response {
    match UiAssets::get(path) {
        Some(file) => {
            let mime = if path.ends_with(".webmanifest") {
                "application/manifest+json".to_string()
            } else {
                mime_guess::from_path(path)
                    .first_or_octet_stream()
                    .as_ref()
                    .to_string()
            };
            ([(header::CONTENT_TYPE, mime)], file.data).into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            "UI asset not found. Build the frontend with `make ui`.",
        )
            .into_response(),
    }
}

// --- Public Health Endpoint ---

async fn health_handler(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    let active_session_id = state.active_session_id.read().await.clone();
    Json(HealthResponse {
        ok: true,
        pid: std::process::id(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        connected_clients: state.connected_clients.load(Ordering::Relaxed),
        active_session_id,
    })
}

// --- Protected REST Endpoints ---

async fn list_sessions_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Vec<SessionSummary>>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let adapter = state.adapter().await;
    let sessions = adapter
        .list_sessions()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(sessions))
}

async fn bootstrap_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(session_id): AxumPath<String>,
) -> Result<Json<SessionBootstrap>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let adapter = state.adapter().await;
    let refinements = state.store.load_refinements(&session_id).unwrap_or_default();
    let pushed_docs = state.store.load_pushed_docs(&session_id).unwrap_or_default();

    let session_data = match adapter.load_session_with_refinements(&session_id, &refinements) {
        Ok(data) => data,
        Err(_) if !pushed_docs.is_empty() => {
            // Allow custom/MCP-pushed virtual sessions without a transcript file.
            let summary = SessionSummary {
                id: session_id.clone(),
                agent: crate::model::AgentKind::CustomMcp,
                title: pushed_docs
                    .first()
                    .and_then(|d| d.title.clone())
                    .unwrap_or_else(|| session_id.clone()),
                status: SessionStatus::Active,
                modified_at: chrono::Utc::now().to_rfc3339(),
                transcript_path: None,
                interaction_count: 0,
            };
            crate::model::SessionData {
                summary,
                interactions: Vec::new(),
                toc: Vec::new(),
            }
        }
        Err(_) => return Err(StatusCode::NOT_FOUND),
    };

    // Start watching this session live.
    state
        .watch_session(
            session_id.clone(),
            session_data.summary.transcript_path.clone(),
            false,
        )
        .await;

    let visible_start_index = session_data.interactions.len().saturating_sub(1);
    let latest_interaction = session_data.interactions.last().cloned();

    Ok(Json(SessionBootstrap {
        summary: session_data.summary,
        toc: session_data.toc,
        latest_interaction,
        visible_start_index,
        pushed_docs,
    }))
}

#[derive(Debug, Deserialize)]
struct InteractionsQuery {
    start: usize,
    end: usize,
}

async fn interactions_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(session_id): AxumPath<String>,
    Query(query): Query<InteractionsQuery>,
) -> Result<Json<Vec<Interaction>>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let adapter = state.adapter().await;
    let refinements = state.store.load_refinements(&session_id).unwrap_or_default();
    let session_data = adapter
        .load_session_with_refinements(&session_id, &refinements)
        .map_err(|_| StatusCode::NOT_FOUND)?;

    let len = session_data.interactions.len();
    if len == 0 || query.start >= len {
        return Ok(Json(Vec::new()));
    }
    let end_inclusive = query.end.min(len - 1);
    if query.start > end_inclusive {
        return Ok(Json(Vec::new()));
    }

    Ok(Json(
        session_data.interactions[query.start..=end_inclusive].to_vec(),
    ))
}

#[derive(Debug, Deserialize)]
struct SetViewBody {
    view: SectionView,
}

#[derive(Debug, Serialize)]
struct SetViewResponse {
    ok: bool,
    section_id: String,
    active_view: SectionView,
}

async fn set_section_view_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath((session_id, sec_id)): AxumPath<(String, String)>,
    Json(body): Json<SetViewBody>,
) -> Result<Json<SetViewResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    state
        .store
        .set_active_view(&session_id, &sec_id, body.view.clone())
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(SetViewResponse {
        ok: true,
        section_id: sec_id,
        active_view: body.view,
    }))
}

#[derive(Debug, Deserialize)]
struct StartRefineBody {
    section_id: String,
    #[serde(default)]
    mode: RefineMode,
    custom_prompt: Option<String>,
    raw_markdown: Option<String>,
    section_title: Option<String>,
}

#[derive(Debug, Serialize)]
struct StartRefineResponse {
    job_id: String,
}

async fn start_refine_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(session_id): AxumPath<String>,
    Json(body): Json<StartRefineBody>,
) -> Result<Json<StartRefineResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;

    let (raw_markdown, section_title) = match body.raw_markdown {
        Some(md) if !md.trim().is_empty() => (md, body.section_title),
        _ => find_section_content(&state, &session_id, &body.section_id)
            .await
            .ok_or(StatusCode::NOT_FOUND)?,
    };

    let config = state.config.read().await.clone();
    let job_id = state
        .refine
        .start_job(
            RefineRequest {
                session_id,
                section_id: body.section_id,
                section_title,
                raw_markdown,
                mode: body.mode,
                custom_prompt: body.custom_prompt,
            },
            config,
        )
        .await;

    Ok(Json(StartRefineResponse { job_id }))
}

async fn find_section_content(
    state: &Arc<AppState>,
    session_id: &str,
    section_id: &str,
) -> Option<(String, Option<String>)> {
    // Check pushed docs first.
    if let Ok(pushed) = state.store.load_pushed_docs(session_id) {
        if let Some(sec) = pushed.into_iter().find(|s| s.id == section_id) {
            return Some((sec.raw_markdown, sec.title));
        }
    }
    let adapter = state.adapter().await;
    let refinements = state.store.load_refinements(session_id).unwrap_or_default();
    let mut data = adapter
        .load_session_with_refinements(session_id, &refinements)
        .ok()?;
    apply_refinements(&mut data.interactions, &refinements);
    for interaction in data.interactions {
        for sec in interaction.sections {
            if sec.id == section_id {
                return Some((sec.raw_markdown, sec.title));
            }
        }
    }
    None
}

#[derive(Debug, Serialize)]
struct CancelRefineResponse {
    cancelled: bool,
}

async fn cancel_refine_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(job_id): AxumPath<String>,
) -> Result<Json<CancelRefineResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let cancelled = state.refine.cancel(&job_id).await;
    Ok(Json(CancelRefineResponse { cancelled }))
}

async fn get_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<ConfigResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let cfg = state.config.read().await.clone();
    Ok(Json(cfg.to_response(&state.config_path)))
}

async fn put_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut new_cfg): Json<RdownConfig>,
) -> Result<Json<ConfigResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    new_cfg.normalize();
    new_cfg
        .save_to(&state.config_path)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    {
        let mut guard = state.config.write().await;
        *guard = new_cfg.clone();
    }
    Ok(Json(new_cfg.to_response(&state.config_path)))
}

// --- Control Endpoints (CLI, Hooks, MCP) ---

#[derive(Debug, Deserialize)]
pub struct ControlOpenBody {
    pub session_id: Option<String>,
    pub transcript_path: Option<PathBuf>,
}

#[derive(Debug, Serialize)]
pub struct ControlOpenResponse {
    pub ok: bool,
    pub session_id: Option<String>,
    pub connected_clients: usize,
}

async fn control_open_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ControlOpenBody>,
) -> Result<Json<ControlOpenResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let target_session = match body.session_id.filter(|s| !s.trim().is_empty()) {
        Some(id) => Some(id),
        None => state
            .adapter()
            .await
            .list_sessions()
            .await
            .ok()
            .and_then(|list| list.into_iter().next().map(|s| s.id)),
    };

    if let Some(ref sid) = target_session {
        state
            .watch_session(sid.clone(), body.transcript_path, true)
            .await;
    }

    Ok(Json(ControlOpenResponse {
        ok: true,
        session_id: target_session,
        connected_clients: state.connected_clients.load(Ordering::Relaxed),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookNotifyBody {
    pub conversation_id: Option<String>,
    pub transcript_path: Option<PathBuf>,
    pub hook_event_name: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HookNotifyResponse {
    pub ok: bool,
    pub switched: bool,
}

async fn control_hook_notify_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<HookNotifyBody>,
) -> Result<Json<HookNotifyResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;
    let follow = state.config.read().await.follow_active_session;
    let mut switched = false;

    if follow {
        if let Some(conv_id) = body.conversation_id.filter(|s| !s.trim().is_empty()) {
            // Prefer transcript_full.jsonl next to transcript.jsonl if Antigravity sent compact path.
            let resolved_path = body.transcript_path.map(|p| {
                if p.file_name().and_then(|n| n.to_str()) == Some("transcript.jsonl") {
                    let full = p.with_file_name("transcript_full.jsonl");
                    if full.is_file() {
                        return full;
                    }
                }
                p
            });
            state.watch_session(conv_id, resolved_path, true).await;
            switched = true;
        }
    }

    let _ = body.hook_event_name;
    Ok(Json(HookNotifyResponse { ok: true, switched }))
}

#[derive(Debug, Deserialize)]
pub struct ControlPushBody {
    pub session_id: Option<String>,
    pub title: Option<String>,
    pub markdown: String,
}

#[derive(Debug, Serialize)]
pub struct ControlPushResponse {
    pub ok: bool,
    pub session_id: String,
    pub section: Section,
}

async fn control_push_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ControlPushBody>,
) -> Result<Json<ControlPushResponse>, StatusCode> {
    check_bearer_auth(&state, &headers)?;

    let session_id = match body.session_id.filter(|s| !s.trim().is_empty()) {
        Some(id) => id,
        None => {
            if let Some(active) = state.active_session_id.read().await.clone() {
                active
            } else {
                state
                    .adapter()
                    .await
                    .list_sessions()
                    .await
                    .ok()
                    .and_then(|list| list.into_iter().next().map(|s| s.id))
                    .unwrap_or_else(|| "scratchpad".to_string())
            }
        }
    };

    let section = state
        .store
        .save_pushed_doc(&session_id, body.title, &body.markdown)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Ensure the active session is selected so connected windows see the push.
    if state.active_session_id.read().await.as_deref() != Some(session_id.as_str()) {
        state.watch_session(session_id.clone(), None, true).await;
    }

    let _ = state.events.send(WsEvent::PushedDoc {
        session_id: session_id.clone(),
        section: section.clone(),
    });

    Ok(Json(ControlPushResponse {
        ok: true,
        session_id,
        section,
    }))
}

// --- WebSocket Endpoint ---

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, StatusCode> {
    check_ws_origin(&headers)?;

    let authorized = check_bearer_auth(&state, &headers).is_ok()
        || params
            .get("token")
            .map(|t| constant_time_eq(t.as_bytes(), state.token.as_bytes()))
            .unwrap_or(false);

    if !authorized {
        return Err(StatusCode::UNAUTHORIZED);
    }

    Ok(ws.on_upgrade(move |socket| handle_ws_connection(socket, state)))
}

async fn handle_ws_connection(socket: WebSocket, state: Arc<AppState>) {
    state.connected_clients.fetch_add(1, Ordering::Relaxed);
    let mut rx = state.events.subscribe();
    let (mut sender, mut receiver) = socket.split();

    let send_task = tokio::spawn(async move {
        while let Ok(event) = rx.recv().await {
            if let Ok(json) = serde_json::to_string(&event) {
                if sender.send(Message::Text(json.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    let recv_task = tokio::spawn(async move {
        while let Some(Ok(msg)) = receiver.next().await {
            if matches!(msg, Message::Close(_)) {
                break;
            }
        }
    });

    tokio::select! {
        _ = send_task => {},
        _ = recv_task => {},
    }

    state.connected_clients.fetch_sub(1, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;
    use std::fs;
    use tempfile::tempdir;
    use tokio_tungstenite::connect_async;

    #[tokio::test]
    async fn http_and_ws_api_enforces_token_and_streams_events() {
        let dir = tempdir().unwrap();
        let data_dir = dir.path().join("antigravity-cli");
        let logs_dir = data_dir
            .join("brain")
            .join("sess-alpha")
            .join(".system_generated")
            .join("logs");
        fs::create_dir_all(&logs_dir).unwrap();

        let transcript = logs_dir.join("transcript_full.jsonl");
        let sample = concat!(
            r###"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:00:00Z","content":"<USER_REQUEST>\nFirst topic\n</USER_REQUEST>"}"###,
            "\n",
            r###"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:00:05Z","content":"## First Section\n\nBody one."}"###,
            "\n",
            r###"{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-18T01:01:00Z","content":"<USER_REQUEST>\nSecond topic\n</USER_REQUEST>"}"###,
            "\n",
            r###"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-18T01:01:05Z","content":"## Latest Section\n\nBody two."}"###,
            "\n"
        );
        fs::write(&transcript, sample).unwrap();

        let mut cfg = RdownConfig::default();
        cfg.antigravity_data_dir = data_dir.to_string_lossy().to_string();
        let cfg_path = dir.path().join("config.toml");
        let store = SidecarStore::new(dir.path().join("store"));
        let token = "secret-test-token-123".to_string();

        let state = AppState::new_with_options(token.clone(), cfg, cfg_path, store, false);
        let router = build_router(state);
        let (listener, addr) = bind_loopback(0).await.unwrap();
        let server_task = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });

        let base = format!("http://127.0.0.1:{}", addr.port());
        let client = reqwest::Client::new();

        // Health is public
        let health: HealthResponse = client
            .get(format!("{base}/api/health"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(health.ok);

        // Unauthorized without bearer token -> 401
        let unauth = client
            .get(format!("{base}/api/sessions"))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // Bootstrap returns latest interaction + full TOC (2 entries)
        let boot: SessionBootstrap = client
            .get(format!("{base}/api/sessions/sess-alpha/bootstrap"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(boot.toc.len(), 2);
        assert_eq!(boot.visible_start_index, 1);
        assert_eq!(
            boot.latest_interaction.as_ref().unwrap().turn_id,
            "turn-2"
        );

        // Upward pagination loads strictly interaction #0
        let earlier: Vec<Interaction> = client
            .get(format!(
                "{base}/api/sessions/sess-alpha/interactions?start=0&end=0"
            ))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(earlier.len(), 1);
        assert_eq!(earlier[0].turn_id, "turn-0");

        // Connect WebSocket with query token and assert live PushedDoc event delivery
        let ws_url = format!("ws://127.0.0.1:{}/ws?token={token}", addr.port());
        let (mut ws_stream, _) = connect_async(&ws_url).await.unwrap();

        let push_res = client
            .post(format!("{base}/api/control/push"))
            .bearer_auth(&token)
            .json(&serde_json::json!({
                "session_id": "sess-alpha",
                "title": "Live Pushed Note",
                "markdown": "## Hello WS"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(push_res.status(), StatusCode::OK);

        let next_msg = tokio::time::timeout(Duration::from_secs(3), ws_stream.next())
            .await
            .expect("timed out waiting for WS event")
            .unwrap()
            .unwrap();
        let text = next_msg.into_text().unwrap();
        let parsed: WsEvent = serde_json::from_str(&text).unwrap();
        match parsed {
            WsEvent::PushedDoc {
                session_id,
                section,
            } => {
                assert_eq!(session_id, "sess-alpha");
                assert_eq!(section.title.as_deref(), Some("Live Pushed Note"));
                assert_eq!(section.raw_markdown, "## Hello WS");
            }
            other => panic!("expected PushedDoc event, got {:?}", other),
        }

        server_task.abort();
    }
}
