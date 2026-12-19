use futures_util::{Stream, StreamExt};
use pocket_tts::{ModelState, TTSModel};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex, RwLock};

pub const DEFAULT_VOICE_ID: &str = "alba";
pub const SAMPLE_RATE_HZ: u32 = 24_000;
pub const POCKET_TTS_PINNED_REV: &str = "d4fdd22ae8c8e1cb3634e150ebeff1dab2d16df3";
pub const POCKET_TTS_HF_BASE: &str =
    "https://huggingface.co/kyutai/pocket-tts-without-voice-cloning/resolve/d4fdd22ae8c8e1cb3634e150ebeff1dab2d16df3";

#[derive(Debug, Clone, Copy)]
pub struct PinnedTtsAsset {
    pub id: &'static str,
    pub rel_path: &'static str,
    pub sha256: &'static str,
    pub size_bytes: u64,
}

pub const WEIGHTS_ASSET: PinnedTtsAsset = PinnedTtsAsset {
    id: "weights",
    rel_path: "tts_b6369a24.safetensors",
    sha256: "58aa704a88faad35f22c34ea1cb55c4c5629de8b8e035c6e4936e2673dc07617",
    size_bytes: 235_738_732,
};

pub const TOKENIZER_ASSET: PinnedTtsAsset = PinnedTtsAsset {
    id: "tokenizer",
    rel_path: "tokenizer.model",
    sha256: "d461765ae179566678c93091c5fa6f2984c31bbe990bf1aa62d92c64d91bc3f6",
    size_bytes: 59_339,
};

pub const VOICE_ASSETS: &[PinnedTtsAsset] = &[
    PinnedTtsAsset {
        id: "alba",
        rel_path: "embeddings/alba.safetensors",
        sha256: "ad234695323e4030336b6afc8a050c97e3110603e11ecd8226d9562488300a50",
        size_bytes: 512_088,
    },
    PinnedTtsAsset {
        id: "marius",
        rel_path: "embeddings/marius.safetensors",
        sha256: "33f75e45fac0005630671f4b1bb632d51b6a083b18417de94855bbd7596a0630",
        size_bytes: 512_088,
    },
    PinnedTtsAsset {
        id: "javert",
        rel_path: "embeddings/javert.safetensors",
        sha256: "2e857904ee76657e083b0e92664d21bd133e37df320af6eb04f752e679422d91",
        size_bytes: 512_088,
    },
    PinnedTtsAsset {
        id: "jean",
        rel_path: "embeddings/jean.safetensors",
        sha256: "329530f87ce503061acefca8669300963420ff97e43647a326aa46bd987b983c",
        size_bytes: 512_088,
    },
    PinnedTtsAsset {
        id: "fantine",
        rel_path: "embeddings/fantine.safetensors",
        sha256: "b6918a2ece002d2d9037ff53c4ea38730175e8798786658b0958443edf49d355",
        size_bytes: 540_760,
    },
    PinnedTtsAsset {
        id: "cosette",
        rel_path: "embeddings/cosette.safetensors",
        sha256: "ca8926c4f234afa9d722173967e7bebdc6269538ca5910d65f41c3c1317717d3",
        size_bytes: 512_088,
    },
    PinnedTtsAsset {
        id: "eponine",
        rel_path: "embeddings/eponine.safetensors",
        sha256: "bb31940f62da665391de139da2e57d740757df26b73d7ec24152c78a3b8ac0c5",
        size_bytes: 573_528,
    },
    PinnedTtsAsset {
        id: "azelma",
        rel_path: "embeddings/azelma.safetensors",
        sha256: "ef33fad34437cb187d2702f0a946d8ba7a01efdb8efbc8088c770d49c181ba73",
        size_bytes: 659_544,
    },
];

pub fn all_pinned_assets() -> Vec<PinnedTtsAsset> {
    let mut all = Vec::with_capacity(2 + VOICE_ASSETS.len());
    all.push(WEIGHTS_ASSET);
    all.push(TOKENIZER_ASSET);
    all.extend_from_slice(VOICE_ASSETS);
    all
}

pub fn voice_asset(voice_id: &str) -> Option<&'static PinnedTtsAsset> {
    VOICE_ASSETS.iter().find(|a| a.id == voice_id)
}

/// Embedded Pocket TTS b6369a24 architecture config (no remote URIs loaded at runtime).
const POCKET_TTS_CONFIG_YAML: &[u8] = br#"# sig: b6369a24
flow_lm:
  dtype: float32
  flow:
    depth: 6
    dim: 512
  transformer:
    d_model: 1024
    hidden_scale: 4
    max_period: 10000
    num_heads: 16
    num_layers: 6
  lookup_table:
    dim: 1024
    n_bins: 4000
    tokenizer: sentencepiece
    tokenizer_path: tokenizer.model

mimi:
  dtype: float32
  sample_rate: 24000
  channels: 1
  frame_rate: 12.5
  seanet:
    dimension: 512
    channels: 1
    n_filters: 64
    n_residual_layers: 1
    ratios:
    - 6
    - 5
    - 4
    kernel_size: 7
    residual_kernel_size: 3
    last_kernel_size: 3
    dilation_base: 2
    pad_mode: constant
    compress: 2
  transformer:
    d_model: 512
    num_heads: 8
    num_layers: 2
    layer_scale: 0.01
    context: 250
    dim_feedforward: 2048
    input_dimension: 512
    output_dimensions:
    - 512
  quantizer:
    dimension: 32
    output_dimension: 512
"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TtsVoice {
    pub id: String,
    pub name: String,
    pub gender: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TtsEngineState {
    NotInstalled,
    Idle,
    Loading,
    Ready,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsStatusResponse {
    pub engine: String,
    pub state: TtsEngineState,
    pub message: Option<String>,
    pub sample_rate: u32,
    pub active_voice: String,
    pub model_dir: String,
    pub assets_installed: bool,
    pub voices: Vec<TtsVoice>,
}

pub fn default_model_dir() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.trim().is_empty() {
            return PathBuf::from(xdg)
                .join("rdown")
                .join("tts")
                .join("pocket-tts");
        }
    }
    dirs::data_local_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join(".local").join("share")))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("rdown")
        .join("tts")
        .join("pocket-tts")
}

pub fn builtin_voices() -> Vec<TtsVoice> {
    vec![
        TtsVoice {
            id: "alba".to_string(),
            name: "Alba".to_string(),
            gender: "Female".to_string(),
            description: "Warm, conversational narrator".to_string(),
        },
        TtsVoice {
            id: "marius".to_string(),
            name: "Marius".to_string(),
            gender: "Male".to_string(),
            description: "Clear, balanced studio tone".to_string(),
        },
        TtsVoice {
            id: "javert".to_string(),
            name: "Javert".to_string(),
            gender: "Male".to_string(),
            description: "Deep, authoritative delivery".to_string(),
        },
        TtsVoice {
            id: "jean".to_string(),
            name: "Jean".to_string(),
            gender: "Male".to_string(),
            description: "Natural, relaxed pace".to_string(),
        },
        TtsVoice {
            id: "fantine".to_string(),
            name: "Fantine".to_string(),
            gender: "Female".to_string(),
            description: "Soft, expressive reading".to_string(),
        },
        TtsVoice {
            id: "cosette".to_string(),
            name: "Cosette".to_string(),
            gender: "Female".to_string(),
            description: "Bright, crisp articulation".to_string(),
        },
        TtsVoice {
            id: "eponine".to_string(),
            name: "Eponine".to_string(),
            gender: "Female".to_string(),
            description: "Direct, focused technical tone".to_string(),
        },
        TtsVoice {
            id: "azelma".to_string(),
            name: "Azelma".to_string(),
            gender: "Female".to_string(),
            description: "Calm, measured cadence".to_string(),
        },
    ]
}

pub fn is_valid_voice_id(voice: &str) -> bool {
    let lower = voice.trim().to_ascii_lowercase();
    VOICE_ASSETS.iter().any(|a| a.id == lower)
}

pub fn sanitize_voice_id(voice: Option<&str>) -> String {
    if let Some(v) = voice {
        let trimmed = v.trim().to_ascii_lowercase();
        if is_valid_voice_id(&trimmed) {
            return trimmed;
        }
    }
    DEFAULT_VOICE_ID.to_string()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn sha256_file(path: &Path) -> Result<(u64, String), String> {
    let mut file =
        std::fs::File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        use std::io::Read;
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok((total, out))
}

/// Verifies an asset on disk strictly by exact byte length and SHA-256 digest.
pub fn verify_asset_on_disk(model_dir: &Path, asset: &PinnedTtsAsset) -> Result<PathBuf, String> {
    let path = model_dir.join(asset.rel_path);
    if !path.is_file() {
        return Err(format!(
            "Missing local Pocket TTS file `{}`. Auto-download is disabled for security; run `rdown tts install` to install SHA-256 verified weights.",
            asset.rel_path
        ));
    }
    let (actual_len, actual_hash) = sha256_file(&path)?;
    if actual_len != asset.size_bytes {
        return Err(format!(
            "Integrity check failed for `{}`: expected {} bytes, found {} bytes. Re-run `rdown tts install`.",
            asset.rel_path, asset.size_bytes, actual_len
        ));
    }
    if actual_hash != asset.sha256 {
        return Err(format!(
            "SHA-256 mismatch for `{}`: expected {}, got {}. Refusing to load unverified file.",
            asset.rel_path, asset.sha256, actual_hash
        ));
    }
    Ok(path)
}

/// Reads and verifies a pinned asset in memory. Never performs network I/O.
pub fn read_verified_asset(model_dir: &Path, asset: &PinnedTtsAsset) -> Result<Vec<u8>, String> {
    let path = model_dir.join(asset.rel_path);
    if !path.is_file() {
        return Err(format!(
            "Local Pocket TTS weights are not installed in {}. Auto-download is disabled for security — run `rdown tts install` once in your terminal.",
            model_dir.display()
        ));
    }
    let meta = std::fs::metadata(&path)
        .map_err(|e| format!("Failed to stat {}: {e}", path.display()))?;
    if meta.len() != asset.size_bytes {
        return Err(format!(
            "Integrity check failed for `{}`: expected {} bytes, found {} bytes. Refusing to load.",
            asset.rel_path,
            asset.size_bytes,
            meta.len()
        ));
    }
    let bytes = std::fs::read(&path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let actual_hash = sha256_hex(&bytes);
    if actual_hash != asset.sha256 {
        return Err(format!(
            "SHA-256 mismatch for `{}`: expected {}, got {}. Refusing to load.",
            asset.rel_path, asset.sha256, actual_hash
        ));
    }
    Ok(bytes)
}

/// Quick presence + size check used by `/api/tts/status` (no full 235MB hash per poll).
pub fn core_assets_present(model_dir: &Path) -> bool {
    let w = model_dir.join(WEIGHTS_ASSET.rel_path);
    let t = model_dir.join(TOKENIZER_ASSET.rel_path);
    let w_ok = std::fs::metadata(&w)
        .map(|m| m.is_file() && m.len() == WEIGHTS_ASSET.size_bytes)
        .unwrap_or(false);
    let t_ok = std::fs::metadata(&t)
        .map(|m| m.is_file() && m.len() == TOKENIZER_ASSET.size_bytes)
        .unwrap_or(false);
    w_ok && t_ok
}

/// Verifies every pinned Pocket TTS model, tokenizer, and voice file on disk.
pub fn verify_all_assets(model_dir: &Path) -> Vec<(PinnedTtsAsset, Result<PathBuf, String>)> {
    all_pinned_assets()
        .into_iter()
        .map(|asset| {
            let res = verify_asset_on_disk(model_dir, &asset);
            (asset, res)
        })
        .collect()
}

/// Explicit user-initiated installer (`rdown tts install`).
/// Downloads ONLY the pinned commit assets and verifies exact byte length + SHA-256
/// before atomically moving each file into `model_dir`. Deletes temp files on any mismatch.
pub async fn install_verified_assets<F>(model_dir: &Path, mut on_event: F) -> Result<(), String>
where
    F: FnMut(&str),
{
    std::fs::create_dir_all(model_dir.join("embeddings"))
        .map_err(|e| format!("Failed to create {}: {e}", model_dir.display()))?;

    let client = reqwest::Client::builder()
        .user_agent(concat!("rdown/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Failed to create HTTPS client: {e}"))?;

    for asset in all_pinned_assets() {
        let dest = model_dir.join(asset.rel_path);
        if verify_asset_on_disk(model_dir, &asset).is_ok() {
            on_event(&format!("✓ {} (verified cached)", asset.rel_path));
            continue;
        }

        let url = format!("{POCKET_TTS_HF_BASE}/{}", asset.rel_path);
        on_event(&format!(
            "↓ Downloading {} ({:.2} MB) from pinned rev {}...",
            asset.rel_path,
            asset.size_bytes as f64 / (1024.0 * 1024.0),
            &POCKET_TTS_PINNED_REV[..10]
        ));

        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Download failed for {}: {e}", asset.rel_path))?;

        if !resp.status().is_success() {
            return Err(format!(
                "HTTP {} downloading {}",
                resp.status(),
                asset.rel_path
            ));
        }

        let tmp_path = dest.with_extension("part");
        let mut file = std::fs::File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;

        let mut hasher = Sha256::new();
        let mut total: u64 = 0;
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp_path);
                    return Err(format!("Stream error downloading {}: {e}", asset.rel_path));
                }
            };
            total += chunk.len() as u64;
            if total > asset.size_bytes {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!(
                    "Aborted {}: response exceeded expected size ({} bytes)",
                    asset.rel_path, asset.size_bytes
                ));
            }
            hasher.update(&chunk);
            if let Err(e) = file.write_all(&chunk) {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!("Write error for {}: {e}", asset.rel_path));
            }
        }
        drop(file);

        if total != asset.size_bytes {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!(
                "Size mismatch for {}: expected {} bytes, got {} bytes",
                asset.rel_path, asset.size_bytes, total
            ));
        }

        let digest = hasher.finalize();
        let mut actual_hash = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write;
            let _ = write!(&mut actual_hash, "{b:02x}");
        }

        if actual_hash != asset.sha256 {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!(
                "SHA-256 verification failed for {}! expected={}, got={}. Deleted unverified file.",
                asset.rel_path, asset.sha256, actual_hash
            ));
        }

        std::fs::rename(&tmp_path, &dest).map_err(|e| {
            let _ = std::fs::remove_file(&tmp_path);
            format!("Failed to finalize {}: {e}", dest.display())
        })?;
        on_event(&format!(
            "✓ {} (SHA-256 verified: {}…)",
            asset.rel_path,
            &actual_hash[..12]
        ));
    }

    Ok(())
}

struct StatusInner {
    state: TtsEngineState,
    message: Option<String>,
}

pub struct TtsEngine {
    status: Arc<RwLock<StatusInner>>,
    init_lock: Arc<Mutex<()>>,
    gen_lock: Arc<Mutex<()>>,
    model: Arc<RwLock<Option<Arc<TTSModel>>>>,
    voice_cache: Arc<std::sync::Mutex<HashMap<String, Arc<ModelState>>>>,
}

impl Default for TtsEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl TtsEngine {
    pub fn new() -> Self {
        Self {
            status: Arc::new(RwLock::new(StatusInner {
                state: TtsEngineState::Idle,
                message: None,
            })),
            init_lock: Arc::new(Mutex::new(())),
            gen_lock: Arc::new(Mutex::new(())),
            model: Arc::new(RwLock::new(None)),
            voice_cache: Arc::new(std::sync::Mutex::new(HashMap::new())),
        }
    }

    pub async fn status(&self, active_voice: String, model_dir: &Path) -> TtsStatusResponse {
        let installed = core_assets_present(model_dir);
        let guard = self.status.read().await;
        let (state, message) = if !installed && guard.state != TtsEngineState::Ready {
            (
                TtsEngineState::NotInstalled,
                Some(
                    "Local Pocket TTS weights not installed. Run `rdown tts install` (SHA-256 verified, offline)."
                        .to_string(),
                ),
            )
        } else {
            (guard.state.clone(), guard.message.clone())
        };

        TtsStatusResponse {
            engine: "pocket-tts".to_string(),
            state,
            message,
            sample_rate: SAMPLE_RATE_HZ,
            active_voice,
            model_dir: model_dir.to_string_lossy().to_string(),
            assets_installed: installed,
            voices: builtin_voices(),
        }
    }

    async fn set_status(&self, state: TtsEngineState, message: impl Into<Option<String>>) {
        let mut guard = self.status.write().await;
        guard.state = state;
        guard.message = message.into();
    }

    async fn ensure_model(&self, model_dir: PathBuf) -> Result<Arc<TTSModel>, String> {
        if let Some(existing) = self.model.read().await.clone() {
            return Ok(existing);
        }

        let _init_guard = self.init_lock.lock().await;
        if let Some(existing) = self.model.read().await.clone() {
            return Ok(existing);
        }

        if !core_assets_present(&model_dir) {
            let msg = format!(
                "Local Pocket TTS model not installed in {}. Auto-download is disabled — run `rdown tts install` to download SHA-256 verified weights.",
                model_dir.display()
            );
            self.set_status(TtsEngineState::NotInstalled, Some(msg.clone()))
                .await;
            return Err(msg);
        }

        self.set_status(
            TtsEngineState::Loading,
            Some("Verifying SHA-256 and loading local Pocket TTS model…".to_string()),
        )
        .await;

        let load_res = tokio::task::spawn_blocking(move || -> Result<TTSModel, String> {
            let weights_bytes = read_verified_asset(&model_dir, &WEIGHTS_ASSET)?;
            let tokenizer_bytes = read_verified_asset(&model_dir, &TOKENIZER_ASSET)?;

            TTSModel::load_from_bytes(POCKET_TTS_CONFIG_YAML, &weights_bytes, &tokenizer_bytes)
                .map_err(|e| format!("Failed to initialize Pocket TTS model: {e}"))
        })
        .await
        .map_err(|e| format!("TTS loader task failed: {e}"))?;

        match load_res {
            Ok(loaded) => {
                let arc = Arc::new(loaded);
                *self.model.write().await = Some(Arc::clone(&arc));
                self.set_status(
                    TtsEngineState::Ready,
                    Some("Local Pocket TTS ready (offline)".to_string()),
                )
                .await;
                Ok(arc)
            }
            Err(err) => {
                self.set_status(TtsEngineState::Error, Some(err.clone()))
                    .await;
                Err(err)
            }
        }
    }

    fn resolve_voice_blocking(
        model: &TTSModel,
        model_dir: &Path,
        voice_cache: &Arc<std::sync::Mutex<HashMap<String, Arc<ModelState>>>>,
        voice_id: &str,
    ) -> Result<Arc<ModelState>, String> {
        if let Ok(guard) = voice_cache.lock() {
            if let Some(cached) = guard.get(voice_id) {
                return Ok(Arc::clone(cached));
            }
        }

        let asset = voice_asset(voice_id)
            .ok_or_else(|| format!("Unknown built-in voice '{voice_id}'"))?;
        let voice_bytes = read_verified_asset(model_dir, asset)?;
        let state = model
            .get_voice_state_from_prompt_bytes(&voice_bytes)
            .map_err(|e| format!("Failed to load voice '{voice_id}': {e}"))?;
        let arc = Arc::new(state);

        if let Ok(mut guard) = voice_cache.lock() {
            guard.insert(voice_id.to_string(), Arc::clone(&arc));
        }

        Ok(arc)
    }

    /// Streams raw 16-bit signed little-endian mono PCM chunks at 24 kHz as Mimi decodes them.
    /// Strictly offline: never initiates network requests.
    pub async fn synthesize_pcm_stream(
        &self,
        raw_text: String,
        voice: Option<String>,
        model_dir: PathBuf,
        normalize_markdown: bool,
        skip_code_blocks: bool,
    ) -> Result<impl Stream<Item = Result<axum::body::Bytes, std::io::Error>> + Send + 'static, String>
    {
        let text = if normalize_markdown {
            normalize_for_speech(&raw_text, skip_code_blocks)
        } else {
            normalize_plain_selection(&raw_text)
        };

        if text.is_empty() {
            return Err("No speakable text provided".to_string());
        }

        let voice_id = sanitize_voice_id(voice.as_deref());
        let model = self.ensure_model(model_dir.clone()).await?;
        let voice_cache = Arc::clone(&self.voice_cache);
        let gen_lock = Arc::clone(&self.gen_lock);

        let (tx, rx) = mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(12);

        tokio::spawn(async move {
            let _guard = gen_lock.lock().await;
            let tx_inner = tx.clone();

            let res = tokio::task::spawn_blocking(move || {
                let voice_state = match Self::resolve_voice_blocking(
                    &model,
                    &model_dir,
                    &voice_cache,
                    &voice_id,
                ) {
                    Ok(vs) => vs,
                    Err(err) => {
                        let _ = tx_inner.blocking_send(Err(std::io::Error::new(
                            std::io::ErrorKind::Other,
                            err,
                        )));
                        return;
                    }
                };

                for chunk_res in model.generate_stream_long(&text, &voice_state) {
                    match chunk_res {
                        Ok(chunk) => {
                            let squeezed = match chunk.squeeze(0) {
                                Ok(t) => t,
                                Err(e) => {
                                    let _ = tx_inner.blocking_send(Err(std::io::Error::new(
                                        std::io::ErrorKind::Other,
                                        format!("Tensor squeeze failed: {e}"),
                                    )));
                                    break;
                                }
                            };
                            let pcm = match pocket_tts::audio::pcm_i16_le_bytes(&squeezed) {
                                Ok(b) => b,
                                Err(e) => {
                                    let _ = tx_inner.blocking_send(Err(std::io::Error::new(
                                        std::io::ErrorKind::Other,
                                        format!("PCM conversion failed: {e}"),
                                    )));
                                    break;
                                }
                            };
                            if !pcm.is_empty()
                                && tx_inner
                                    .blocking_send(Ok(axum::body::Bytes::from(pcm)))
                                    .is_err()
                            {
                                // Client cancelled / closed connection; stop immediately.
                                break;
                            }
                        }
                        Err(e) => {
                            let _ = tx_inner.blocking_send(Err(std::io::Error::new(
                                std::io::ErrorKind::Other,
                                format!("Pocket TTS synthesis error: {e}"),
                            )));
                            break;
                        }
                    }
                }
            })
            .await;

            if let Err(e) = res {
                let _ = tx
                    .send(Err(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        format!("TTS synthesis task panicked: {e}"),
                    )))
                    .await;
            }
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });

        Ok(stream)
    }
}

/// Cleans a plain user selection for speech while keeping exact wording intact.
pub fn normalize_plain_selection(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;
    for ch in input.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

/// Converts Markdown into clean, natural spoken prose for Pocket TTS.
pub fn normalize_for_speech(markdown: &str, skip_code_blocks: bool) -> String {
    let mut result_lines: Vec<String> = Vec::new();
    let mut in_fence = false;
    let mut fence_char: char = '`';
    let mut fence_len: usize = 0;

    for raw_line in markdown.lines() {
        let trimmed = raw_line.trim();

        if !in_fence {
            if let Some((ch, len)) = detect_fence(trimmed) {
                in_fence = true;
                fence_char = ch;
                fence_len = len;
                continue;
            }
        } else {
            if is_closing_fence(trimmed, fence_char, fence_len) {
                in_fence = false;
            } else if !skip_code_blocks && !trimmed.is_empty() {
                result_lines.push(trimmed.to_string());
            }
            continue;
        }

        if trimmed.is_empty() {
            continue;
        }

        if is_horizontal_rule(trimmed) || is_table_divider(trimmed) {
            continue;
        }

        let mut line = trimmed.to_string();
        while let Some(rest) = line.strip_prefix('>') {
            line = rest.trim_start().to_string();
        }
        let is_heading = line.starts_with('#');
        if is_heading {
            line = line.trim_start_matches('#').trim().to_string();
        } else if let Some(rest) = strip_list_prefix(&line) {
            line = rest.to_string();
        }

        if line.starts_with('|') && line.ends_with('|') && line.len() > 2 {
            let cells: Vec<String> = line
                .trim_matches('|')
                .split('|')
                .map(|c| clean_inline_markdown(c.trim()))
                .filter(|c| !c.is_empty())
                .collect();
            if !cells.is_empty() {
                line = cells.join(", ");
            } else {
                continue;
            }
        } else {
            line = clean_inline_markdown(&line);
        }

        let cleaned = line.trim().to_string();
        if cleaned.is_empty() {
            continue;
        }

        let mut final_line = cleaned;
        if let Some(last) = final_line.chars().last() {
            if !matches!(last, '.' | '!' | '?' | ':' | ';') {
                final_line.push('.');
            }
        }
        result_lines.push(final_line);
    }

    result_lines.join(" ")
}

fn detect_fence(trimmed: &str) -> Option<(char, usize)> {
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|&c| c == first).count();
    if count >= 3 {
        Some((first, count))
    } else {
        None
    }
}

fn is_closing_fence(trimmed: &str, ch: char, min_len: usize) -> bool {
    let count = trimmed.chars().take_while(|&c| c == ch).count();
    count >= min_len && trimmed[count * ch.len_utf8()..].trim().is_empty()
}

fn is_horizontal_rule(trimmed: &str) -> bool {
    if trimmed.len() < 3 {
        return false;
    }
    let stripped: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    stripped.len() >= 3
        && (stripped.chars().all(|c| c == '-')
            || stripped.chars().all(|c| c == '*')
            || stripped.chars().all(|c| c == '_'))
}

fn is_table_divider(trimmed: &str) -> bool {
    trimmed.contains('-')
        && trimmed
            .chars()
            .all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
}

fn strip_list_prefix(line: &str) -> Option<&str> {
    for prefix in ["- [ ] ", "- [x] ", "- [X] ", "- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(prefix) {
            return Some(rest.trim_start());
        }
    }
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i > 0
        && i + 1 < bytes.len()
        && (bytes[i] == b'.' || bytes[i] == b')')
        && bytes[i + 1] == b' '
    {
        return Some(line[i + 2..].trim_start());
    }
    None
}

fn clean_inline_markdown(input: &str) -> String {
    let mut s = strip_markdown_links(input);
    s = strip_html_tags(&s);
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '`' | '*' | '~' => {}
            _ => out.push(ch),
        }
    }
    let words: Vec<String> = out
        .split_whitespace()
        .filter(|w| !(w.starts_with("http://") || w.starts_with("https://")))
        .map(|w| w.trim_matches('_').to_string())
        .filter(|w| !w.is_empty())
        .collect();
    words.join(" ")
}

fn strip_markdown_links(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let is_img = chars[i] == '!' && i + 1 < chars.len() && chars[i + 1] == '[';
        let bracket_start = if is_img { i + 1 } else { i };
        if chars[bracket_start] == '[' {
            if let Some(close_bracket) = chars[bracket_start + 1..].iter().position(|&c| c == ']') {
                let close_bracket_idx = bracket_start + 1 + close_bracket;
                if close_bracket_idx + 1 < chars.len() && chars[close_bracket_idx + 1] == '(' {
                    if let Some(close_paren) =
                        chars[close_bracket_idx + 2..].iter().position(|&c| c == ')')
                    {
                        let label: String = chars[bracket_start + 1..close_bracket_idx]
                            .iter()
                            .collect();
                        out.push_str(&label);
                        i = close_bracket_idx + 2 + close_paren + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn exposes_at_least_five_builtin_voices_with_sha256_pins() {
        let voices = builtin_voices();
        assert!(voices.len() >= 5, "expected at least 5 built-in voices");
        assert_eq!(voices.len(), 8);
        for v in &voices {
            let asset = voice_asset(&v.id).expect("voice asset must exist");
            assert_eq!(asset.sha256.len(), 64);
            assert!(asset.size_bytes > 0);
        }
        assert!(is_valid_voice_id("alba"));
        assert!(is_valid_voice_id("MARIUS"));
        assert!(!is_valid_voice_id("nonexistent"));
        assert_eq!(sanitize_voice_id(Some("javert")), "javert");
        assert_eq!(sanitize_voice_id(Some("bad")), DEFAULT_VOICE_ID);
    }

    #[test]
    fn refuses_missing_or_tampered_local_assets() {
        let dir = tempdir().unwrap();
        let err = read_verified_asset(dir.path(), &TOKENIZER_ASSET).unwrap_err();
        assert!(err.contains("rdown tts install"));

        // Write wrong bytes with matching size -> must fail SHA-256 check
        let fake = vec![0u8; TOKENIZER_ASSET.size_bytes as usize];
        std::fs::write(dir.path().join(TOKENIZER_ASSET.rel_path), &fake).unwrap();
        let hash_err = read_verified_asset(dir.path(), &TOKENIZER_ASSET).unwrap_err();
        assert!(hash_err.contains("SHA-256 mismatch"));
    }

    #[test]
    fn normalizes_markdown_and_skips_code_blocks() {
        let md = r#"
## Architecture Overview

Read [the guide](https://example.com/guide) for **fast** `pocket_tts` streaming.

```rust
fn main() {
    println!("skip me");
}
```

- First item
- Second item
"#;

        let spoken = normalize_for_speech(md, true);
        assert!(spoken.contains("Architecture Overview."));
        assert!(spoken.contains("Read the guide for fast pocket_tts streaming."));
        assert!(!spoken.contains("println!"));
        assert!(!spoken.contains("https://example.com"));
        assert!(spoken.contains("First item."));
        assert!(spoken.contains("Second item."));

        let with_code = normalize_for_speech(md, false);
        assert!(with_code.contains("println!"));
    }

    #[test]
    fn plain_selection_collapses_whitespace() {
        assert_eq!(
            normalize_plain_selection("  Hello\n\t world   from rdown!  "),
            "Hello world from rdown!"
        );
    }
}
