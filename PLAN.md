<!-- READ_ONLY ORIGINAL FILE — DO NOT TOUCH OR MODIFY THIS FILE -->

> [!CAUTION]
> **READ-ONLY ORIGINAL PLAN — DO NOT TOUCH OR EDIT THIS FILE.**
> This file is the frozen original architectural plan exported from the Antigravity planning session (`implementation_plan.md`). Treat it strictly as read-only reference. Any future changes, addendums, or implementation updates must go into separate files (e.g. `CHANGELOG.md`, `docs/`, or PR notes) — never modify this file.

---

# Implementation Plan: `rdown` — Live Rust Markdown Companion for AI Coding Agents (v1: Antigravity)

## Goal Description

Build **`rdown`** (*Rust + Markdown*), a lightweight, zero-C-dependency **pure-Rust daemon + embedded living-documentation UI + thin native desktop window** designed to sit side-by-side in split-screen with your terminal coding agent (**Antigravity CLI** in v1, architected for **Claude Code, Codex, and OpenCode** via a clean `TranscriptAdapter` trait).

### Locked-In Design Decisions

| Decision | Choice | Why |
| :--- | :--- | :--- |
| **Name & CLI** | **`rdown`** | 5 letters, immediately reads as Rust + Markdown, verified free on `crates.io` with zero modern CLI collisions. |
| **Architecture** | **Decoupled Pure-Rust Daemon + Embedded UI + Thin Native Window** | Zero GTK/WebKitGTK compile deps (`cargo install` works anywhere), native Windows 11 split-screen + HiDPI via WSL2 `localhost`, works over SSH, and exposes an open REST + WebSocket protocol for community frontends (TUI/GPUI/Neovim). |
| **Desktop Surface (WSL2)** | **Native Windows 11 Chromeless Window** (`msedge.exe --app=...` / `chrome.exe --app=...`, optional `rdown-window` `wry` crate) | Dedicated profile dir (`%LOCALAPPDATA%\rdown-window`), crisp ClearType HiDPI fonts, persistent size/position, instant `Win + ←` / `Win + →` snap beside Windows Terminal — zero `sudo apt install`. |
| **Reading Mode** | **Living Documentation (Prompts Hidden by Default)** | Latest interaction anchored first; `+1` upward chunk loading button with scroll preservation; sticky top-right TOC across all turns; collapsible intermediate tool-call progress notes. |
| **Per-Section Refine** | **Hybrid Mode** | **1-click default (`Refine`)** streams a background `agy -p` rewrite directly into the section (with `Original \| Refined` toggle, never cluttering your live session); explicit **`Send to Session`** continues/modifies the real session via `agy -r`. |
| **Linked Skill** | **Single Manual `SKILL.md` Path** | One configurable file path in `~/.config/rdown/config.toml` (editable in Settings with live validation), falling back to a clean built-in readability prompt. |
| **Install & Activation** | **Automated After Tests Pass** | Install release binary to `~/.local/bin/rdown` and symlink `plugin/antigravity` → `~/.gemini/config/plugins/rdown`. |

---

## Visual Design System & Color Palette (Dark-Only — V1 + V3 Fusion)

`rdown` ships **dark-only** (no white/light theme bloat), fusing **V1 (Obsidian Editorial)** reading warmth with **V3 (Swiss Precision Grid)** architectural clarity, keycap hints, and an **inline non-overlapping Refine drawer**.

![V1 — Obsidian Editorial: warm obsidian canvas, amber editorial callouts, glowing emerald timeline TOC](./mockups/v1_obsidian_editorial.jpg)

![V3 — Swiss Precision Grid: pitch-black 1px grid, instrument topbar, inline Refine bar & keycap hints](./mockups/v3_swiss_precision.jpg)

*(Saved in `./mockups/`)*

### Core Design Tokens (`ui/src/styles.css`)

```css
:root,
[data-theme="obsidian"] {
  /* Surfaces — Deep Obsidian hierarchy */
  --bg-canvas:        #0b0d12;  /* Primary reading canvas */
  --bg-surface:       #11141c;  /* Topbar, TOC rail, cards, inline Refine bar */
  --bg-elevated:      #171b26;  /* Hover states, inputs, code headers, pills */
  --bg-code:          #0e1118;  /* Code blocks & Mermaid containers */

  /* Swiss 1px Architectural Borders */
  --border-subtle:    #1f2433;  /* Grid dividers, table rules, card outlines */
  --border-strong:    #2e364a;  /* Active pills, focused inputs, keycaps */

  /* Ink — High readability, zero harsh glare */
  --text-primary:     #eceef4;  /* Headings & strong emphasis */
  --text-body:        #c4cad8;  /* Long-form Markdown prose (max-width: 72ch, lh: 1.7) */
  --text-muted:       #7b849b;  /* Metadata, unloaded TOC turns, progress disclosure */
  --text-dim:         #50586e;  /* Line numbers, timestamps, keycap labels */

  /* Semantic Accents — One role per color */
  --accent-live:      #34d399;  /* Acid Mint: ● LIVE indicator, active stream dot */
  --accent-live-bg:   rgba(52, 211, 153, 0.12);
  --accent-primary:   #22d3ee;  /* Electric Cyan: active TOC rule, ✦ Refine, Mermaid edges */
  --accent-primary-bg:rgba(34, 211, 238, 0.12);
  --accent-editorial: #f5b942;  /* Warm Amber: Refined pill highlight, callout bar, linked SKILL */
  --accent-edit-bg:   rgba(245, 185, 66, 0.12);
  --accent-error:     #f87171;  /* Lock/error banners */
}

/* Optional OLED / Ghostty preset (still dark-only) */
[data-theme="pitch"] {
  --bg-canvas:        #09090b;
  --bg-surface:       #0f0f13;
  --bg-elevated:      #16161d;
  --bg-code:          #0b0b0f;
  --border-subtle:    #222229;
  --border-strong:    #32323e;
}
```

### Typography & Layout Rules
- **Instrument chrome / TOC numerals / `[SKILL]` pill / keycaps (`[`) / code**: `JetBrains Mono`, `Cascadia Code`, `ui-monospace`.
- **Body prose**: `Inter`, `system-ui` at `15px`, line-height `1.7`, measure capped at `72ch` for effortless scanning.
- **Inline Refine Drawer (from V3)**: Expanding `✦ Refine` pushes section prose down smoothly instead of floating over text, keeping the exact paragraph you're refining visible while you type.

---

## User Review Required

> [!IMPORTANT]
> **Zero System Packages Required**: Both `msedge.exe` and `chrome.exe` are already accessible from WSL2, and `rdown` compiles purely from Cargo + Bun (for the tiny embedded frontend bundle) with **no `sudo apt install`** needed.

> [!WARNING]
> **Localhost Security Model**: The daemon binds strictly to `127.0.0.1:<port>`, generates a random 256-bit bearer token per daemon startup stored in `$XDG_RUNTIME_DIR/rdown/daemon.json` (`0600` permissions), validates `Origin` headers on WebSocket upgrades (`127.0.0.1` / `localhost` only), and passes the token to the launched window via URL fragment (`#token=...`) before immediately stripping it with `history.replaceState`. External web pages cannot access or control your local `rdown` daemon.

> [!WARNING]
> **`Send to Session` Concurrency Caveat**: When your interactive `agy` terminal runs without a shared `agy server`, `agy -r <id> -p ...` works cleanly on idle sessions but may hit a session lock if an interactive TUI holds the conversation active. `rdown` detects busy/lock failures, shows an inline status notice, and provides a 1-click **Copy Contextual Prompt** button so nothing is lost.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Terminal["WSL2 Terminal (Antigravity CLI)"]
        AGY["agy CLI"]
        HOOK["hooks.json (SessionStart / PostInvocation / Stop)"]
        MCP["Antigravity MCP Client"]
        JSONL["transcript_full.jsonl"]
    end

    subgraph Daemon["rdown Pure-Rust Single Binary (WSL2 / Linux / macOS)"]
        CLI["rdown CLI + MCP Stdio (rdown mcp)"]
        AXUM["Axum Localhost Server (127.0.0.1:47890 REST + /ws)"]
        EMBED["rust-embed Static UI (TS + marked + hljs + mermaid)"]
        ADAPTER["AntigravityAdapter (notify + byte-offset tailer)"]
        REFINE["Hybrid Refine Engine (agy -p / agy -r)"]
        STORE["Sidecar Store + config.toml"]
    end

    subgraph Window["Native Desktop Surface (Windows 11 / macOS / Linux)"]
        SHELL["Chromeless Native Window (Edge/Chrome --app or optional wry)"]
        UI["Living Doc Reader (Latest-first, Top-Right TOC, Refine Popover)"]
    end

    AGY --> JSONL
    AGY --> HOOK
    AGY --> MCP
    HOOK -->|"rdown hook-notify (HTTP POST / 150ms timeout)"| AXUM
    MCP -->|"stdio JSON-RPC 2.0"| CLI
    CLI -->|"Local HTTP API"| AXUM
    JSONL -->|"inotify live tail"| ADAPTER
    ADAPTER --> AXUM
    AXUM <-->|"WebSocket /ws + REST /api"| UI
    EMBED -->|"Serves HTML/JS/CSS"| UI
    AXUM --> REFINE
    REFINE -->|"stream-json stdout"| AGY
    AXUM <--> STORE
    SHELL --- UI
```

### Real-Time Protocol & Interaction Sequence

```mermaid
sequenceDiagram
    participant User as User (Windows Terminal)
    participant Agy as Antigravity CLI
    participant Daemon as rdown Daemon (Rust)
    participant UI as Native Chromeless Window

    User->>Agy: Sends prompt in WSL2 terminal
    Agy->>Daemon: Hook notifies active conversationId + transcriptPath
    Agy->>Daemon: Appends USER_INPUT + PLANNER_RESPONSE to transcript_full.jsonl
    Daemon->>UI: WS Push: toc_updated + interaction_updated
    UI->>UI: Renders latest turn only (prompts hidden by default)
    Note over UI: User clicks "↑ Load previous interaction"
    UI->>Daemon: GET /api/sessions/:id/interactions?start=3&end=3
    Daemon-->>UI: Returns Interaction #3 + saved sidecar refinements
    UI->>UI: Prepends Interaction #3 preserving exact scrollTop offset
    Note over UI: User clicks "✨ Refine" on Section #k
    UI->>Daemon: POST /api/sessions/:id/refine (mode: in_place, custom_prompt)
    Daemon->>Agy: Spawns agy -p --output-format stream-json with configured SKILL.md
    Agy-->>Daemon: NDJSON text deltas on stdout
    Daemon-->>UI: WS Push: refine_delta (streams live into Section #k)
    Daemon->>Daemon: Persists refined markdown sidecar
    Daemon-->>UI: WS Push: refine_done (activates Original | Refined toggle)
```

---

## Proposed Changes

All code lives inside `/home/lazarok/github/rdown/`, alongside `ORIGINAL_INSTRUCTION.txt`, `RESEARCH.md`, and `mockups/`.

### Repository Layout

```text
/home/lazarok/github/rdown/
├── Cargo.toml                            # Rust workspace (default-members: rdown-core, rdown-cli)
├── Makefile                              # `make build`, `make test`, `make install`
├── README.md                             # Quickstart, architecture, CLI & Antigravity plugin guide
├── ui/                                   # Lean TypeScript + CSS frontend (embedded via rust-embed)
│   ├── package.json                      # Vite + TS + marked + dompurify + highlight.js + mermaid
│   ├── index.html
│   ├── tsconfig.json
│   └── src/
│       ├── main.ts                       # App bootstrap, WS reconnect loop, keyboard shortcuts, state store
│       ├── api.ts                        # Typed REST + WebSocket client (bearer token from #hash)
│       ├── markdown.ts                   # marked + DOMPurify + highlight.js + lazy Mermaid + copy-code
│       ├── components/
│       │   ├── topbar.ts                 # Session picker, Live pill, Prompts On/Off toggle, Settings trigger
│       │   ├── reader.ts                 # Latest-first canvas, Load previous button + scroll anchoring, progress notes
│       │   ├── toc.ts                    # Top-right sticky TOC + unloaded jump expansion + scroll-spy
│       │   ├── refine_popover.ts         # Inline Refine bar + 1-click Skill Refine + Send to Session / Copy fallback
│       │   └── settings_drawer.ts        # Manual SKILL.md path (live check), model selector, default toggles, theme
│       └── styles.css                    # Dark-only Obsidian + Pitch design tokens
├── crates/
│   ├── rdown-core/                       # Pure-Rust engine (zero GUI deps)
│   │   ├── Cargo.toml
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── model.rs                  # SessionSummary, TocEntry, Interaction, Section, WsEvent
│   │       ├── config.rs                 # ~/.config/rdown/config.toml load/save + skill path validator
│   │       ├── store.rs                  # Sidecar persistence (~/.local/share/rdown/) + runtime daemon.json
│   │       ├── adapter/
│   │       │   ├── mod.rs                # TranscriptAdapter trait (ready for Claude Code / Codex / OpenCode)
│   │       │   └── antigravity.rs        # Antigravity discovery, JSONL byte-offset tailer, notify watcher
│   │       ├── refine.rs                 # Hybrid Refine runner (agy -p stream-json + agy -r + cancellation)
│   │       └── server.rs                 # Axum REST + WebSocket hub + auth/Origin guard + rust-embed static UI
│   ├── rdown-cli/                        # Single installable binary: `rdown`
│   │   ├── Cargo.toml
│   │   └── src/
│   │       ├── main.rs                   # clap CLI: open, daemon, push, hook-notify, mcp, status, stop
│   │       ├── launcher.rs               # Daemon auto-start + native window launcher (WSL2 Edge/Chrome --app, Linux, macOS)
│   │       └── mcp.rs                    # MCP stdio JSON-RPC 2.0 server (rdown_open, rdown_publish, rdown_status)
│   └── rdown-window/                     # [Optional, excluded from default-members] ~120-line native wry shell
│       ├── Cargo.toml
│       └── src/main.rs
└── plugin/
    └── antigravity/                      # Reversible Antigravity plugin (symlinked to ~/.gemini/config/plugins/rdown)
        ├── plugin.json
        ├── hooks.json
        ├── mcp_config.json
        └── skills/
            └── rdown-readability/
                └── SKILL.md
```

---

### Component 1: Pure-Rust Core Engine (`crates/rdown-core`)

#### [NEW] Cargo.toml & Makefile
- Workspace sets `default-members = ["crates/rdown-core", "crates/rdown-cli"]` so `cargo build` and `cargo test` require zero C/GTK/WebKit libraries.
- Core dependencies: `tokio`, `axum` (`ws`), `tower-http`, `rust-embed`, `mime_guess`, `serde`, `serde_json`, `notify`, `notify-debouncer-mini`, `toml`, `dirs`, `chrono`, `uuid`, `rand`, `thiserror`, `tracing`, `tracing-subscriber`, `reqwest` (plain HTTP to loopback), `async-trait`, `tokio-util` (`CancellationToken`).
- `rdown-core` embeds `ui/dist/` via `rust-embed` (with a clean compile-safe fallback when `ui/dist` is empty during isolated `cargo test`).

#### [NEW] crates/rdown-core/src/model.rs
Defines the open Living-Doc domain model and WebSocket event protocol:
```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentKind {
    Antigravity,
    ClaudeCode,
    Codex,
    CustomMcp,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionSummary {
    pub id: String,
    pub agent: AgentKind,
    pub title: String,
    pub status: SessionStatus, // Active | Idle
    pub modified_at: String,
    pub transcript_path: Option<PathBuf>,
    pub interaction_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TocEntry {
    pub interaction_index: usize,
    pub turn_id: String,              // Deterministic: "turn-<user_step_index>"
    pub title: String,                // First markdown heading or sanitized prompt snippet
    pub created_at: String,
    pub headings: Vec<HeadingAnchor>, // Extracted H2/H3 slugs
    pub has_refinement: bool,
    pub is_streaming: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Interaction {
    pub index: usize,
    pub turn_id: String,
    pub user_prompt: String,          // Extracted from <USER_REQUEST>...</USER_REQUEST>, hidden by default
    pub created_at: String,
    pub sections: Vec<Section>,       // Primary AI Markdown responses + MCP-pushed docs
    pub progress_notes: Vec<Section>, // Short intermediate tool-call narration steps (collapsed by default)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Section {
    pub id: String,                   // "step-<step_index>" or "pushed-<uuid>"
    pub step_index: Option<u64>,
    pub title: Option<String>,
    pub raw_markdown: String,
    pub refined_markdown: Option<String>,
    pub active_view: SectionView,     // Original | Refined
    pub source: SectionSource,        // Transcript | McpPushed
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsEvent {
    SessionSwitched { session_id: String },
    TocUpdated { session_id: String, toc: Vec<TocEntry> },
    InteractionUpdated { session_id: String, interaction: Interaction },
    PushedDoc { session_id: String, section: Section },
    RefineStarted { job_id: String, session_id: String, section_id: String, mode: RefineMode },
    RefineDelta { job_id: String, session_id: String, section_id: String, chunk: String },
    RefineDone { job_id: String, session_id: String, section_id: String, markdown: String },
    RefineError { job_id: String, session_id: String, section_id: String, message: String, suggested_prompt: Option<String> },
}
```

#### [NEW] crates/rdown-core/src/config.rs
Persists `~/.config/rdown/config.toml` and validates `refine_skill_path`:
```toml
# Single manually configured SKILL.md path for 1-click Refine.
# Leave empty to use the built-in readability prompt.
refine_skill_path = ""

# Model alias or ID passed to `agy -p --model ...` during Refine.
refine_model = "flash"

# Living-documentation default: hide user prompts unless toggled on.
show_prompts_by_default = false

# Collapse short intermediate progress notes emitted alongside tool calls.
collapse_progress_notes = true

# Automatically switch the open window when an Antigravity hook fires.
follow_active_session = true

# Preferred daemon loopback port (falls back to an ephemeral port if occupied).
port = 47890

# Window launcher mode: "auto" | "edge" | "chrome" | "wry" | "browser" | "none"
window_mode = "auto"

# Dark-only UI preset: "obsidian" (default V1+V3 fusion) | "pitch" (ultra-dark OLED)
theme = "obsidian"

# Optional override for Antigravity data dir (default: ~/.gemini/antigravity-cli).
antigravity_data_dir = ""
```

#### [NEW] crates/rdown-core/src/adapter/mod.rs & crates/rdown-core/src/adapter/antigravity.rs
- **`TranscriptAdapter` trait** (`list_sessions`, `load_session`, `resolve_transcript_path`) isolates all agent-specific formats.
- **`AntigravityAdapter`** grounded in your verified on-disk schema:
  - Discovers sessions under `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl` (falling back to `transcript.jsonl`), enriching titles & `active`/`idle` status via `agy conversations list` (with fast filesystem mtime fallback).
  - **Incremental Byte-Offset Tailer**:
    - Tracks `(inode, byte_offset)` per watched file so rapid appends never re-parse prior turns.
    - Resets cleanly on file truncation/rotation and leaves `byte_offset` at the last `\n` when encountering a partial mid-write JSON line.
  - **Exact Turn & Section Rules**:
    - Splits interactions strictly on `source == "USER_EXPLICIT" && type == "USER_INPUT"`.
    - Extracts user text strictly between `<USER_REQUEST>` and `</USER_REQUEST>` (discarding `<ADDITIONAL_METADATA>` and slash-command expansion wrappers).
    - Collects `source == "MODEL" && type == "PLANNER_RESPONSE"` steps with non-empty `content`.
    - Classifies intermediate steps that have `tool_calls` AND short status text (`< 600` chars with no `##` headings or code fences) into `progress_notes` (shown live while streaming, collapsed under `▸ N progress updates` once a primary response arrives).
    - Derives each `TocEntry.title` from the first Markdown heading (`#`/`##`/`###`) in the turn's primary response, falling back to a cleaned 1-line summary of the prompt (max 56 chars), and extracts `H2`/`H3` sub-heading anchors.
  - **Live Watcher**: `notify` + `notify-debouncer-mini` (80ms debounce) watching the active `transcript_full.jsonl` and broadcasting `WsEvent::TocUpdated` + `WsEvent::InteractionUpdated`.

#### [NEW] crates/rdown-core/src/store.rs
Manages `~/.local/share/rdown/sessions/<conversation-id>/`:
- `refinements/<section-id>.md` + `refinements/<section-id>.json` (skill path used, custom prompt, timestamp, active view `Original | Refined`).
- `pushed/<doc-id>.json` + `.md` (documents pushed via `rdown_publish` MCP tool or `rdown push`).
- Runtime state file at `$XDG_RUNTIME_DIR/rdown/daemon.json` (fallback `/tmp/rdown-<uid>/daemon.json`, mode `0600`) containing `{ pid, port, token, started_at }`.

#### [NEW] crates/rdown-core/src/refine.rs
Implements the **Hybrid Refine Engine** with per-job `CancellationToken`:
1. **Skill Loading**:
   - Reads `config.refine_skill_path` if non-empty (stripping optional YAML frontmatter `---...---`).
   - Falls back to a crisp built-in readability prompt enforcing: *"Transform the provided AI output into clear, scannable Markdown ready for human review. NEVER include or repeat the user's prompt unless explicitly requested. Output only the improved Markdown."*
2. **Mode A — `RefineMode::InPlace` (1-click default)**:
   - Spawns `agy -p --output-format stream-json --model <refine_model>` with the assembled prompt piped via `stdin`.
   - *(Note: During Phase 2 we will run a quick smoke check on `agy -p --output-format stream-json` to lock down the exact NDJSON event schema before finalizing the stream parser and unit-test fixtures.)*
   - Streams `WsEvent::RefineDelta` chunks live over `/ws`, persists the finished Markdown to `store.rs`, switches `active_view` to `Refined`, and emits `WsEvent::RefineDone`.
3. **Mode B — `RefineMode::SendToSession`**:
   - Formats a focused contextual prompt referencing the exact section + user instruction (`resume`, `modify`, etc.).
   - Spawns `agy -r <conversation-id> -p "<prompt>" --output-format stream-json`.
   - If `agy -r` fails due to an active terminal TUI lock, emits `WsEvent::RefineError { message, suggested_prompt: Some(...) }` so the UI shows an inline notice with 1-click **Copy Prompt for Terminal**.

#### [NEW] crates/rdown-core/src/server.rs
Embedded `axum` server bound strictly to `127.0.0.1:<port>`:
- **Auth & Origin Guard**:
  - Public: `/` + static assets (`rust-embed`), and `GET /api/health` (`{ ok, pid, version, connected_clients }`).
  - Protected (`/api/*`, `/ws`): requires `Authorization: Bearer <token>` (or `?token=<token>` on WS upgrade with `Origin` restricted to `127.0.0.1` / `localhost`).
- **REST Endpoints**:
  - `GET /api/sessions` → `Vec<SessionSummary>`
  - `GET /api/sessions/:id/bootstrap` → `{ summary, toc: Vec<TocEntry>, latest_interaction: Option<Interaction>, visible_start_index: usize, pushed_docs: Vec<Section> }`
  - `GET /api/sessions/:id/interactions?start=<n>&end=<m>` → `Vec<Interaction>` (powers both `+1` upward chunk loading and TOC jump expansion)
  - `POST /api/sessions/:id/sections/:sec_id/view` → toggle `Original | Refined`
  - `POST /api/sessions/:id/refine` → starts hybrid Refine job (`{ job_id }`)
  - `DELETE /api/refine/:job_id` → cancels active Refine stream
  - `GET /api/config` & `PUT /api/config` → read/save `config.toml` + live `skill_path_status`
  - `POST /api/control/open` → switches active watched session & broadcasts `SessionSwitched`
  - `POST /api/control/hook-notify` → receives Antigravity hook metadata (`conversationId`, `transcriptPath`, `hookEventName`); switches live watcher when `follow_active_session` is enabled
  - `POST /api/control/push` → stores pushed Markdown and broadcasts `PushedDoc`
- **WebSocket Endpoint**: `GET /ws` — fans out `broadcast::Sender<WsEvent>` and tracks active `connected_clients`.

---

### Component 2: CLI Controller, Window Launcher & MCP Server (`crates/rdown-cli`)

Single fast Rust binary (`rdown`) for terminal commands, daemon management, Antigravity hooks, and MCP.

#### [NEW] crates/rdown-cli/src/main.rs
| Command | Purpose |
| :--- | :--- |
| `rdown open [--session <id>] [--port <p>] [--no-window]` | Auto-starts daemon if needed, selects target or latest active Antigravity session, and opens the chromeless desktop window (reuses open window if already connected). |
| `rdown daemon [--port <p>]` | Runs the `axum` daemon in foreground (spawned detached automatically by `rdown open` / `rdown mcp`). |
| `rdown push <file.md \| -> [--title "..."] [--session <id>]` | Pushes a Markdown file or stdin directly into the live reader. |
| `rdown hook-notify` | Reads Antigravity hook JSON on `stdin`, sends non-blocking HTTP POST (150ms timeout, silent no-op if daemon stopped), prints `{}`, exits `0`. |
| `rdown mcp` | Runs the MCP stdio JSON-RPC 2.0 server (`rdown_open`, `rdown_publish`, `rdown_status`). |
| `rdown status` / `rdown stop` | Shows daemon health, tracked session, linked `SKILL.md`, or stops the background daemon cleanly. |

#### [NEW] crates/rdown-cli/src/mcp.rs
MCP stdio JSON-RPC 2.0 server exposing 3 focused tools:
1. `rdown_open(conversation_id?: string)` — Ensures daemon is up, opens/focuses the desktop reader on the current conversation (auto-reads `ANTIGRAVITY_CONVERSATION_ID` from env).
2. `rdown_publish(title: string, markdown: string, conversation_id?: string, open_window?: bool)` — Publishes transformed, human-review-ready Markdown straight into the live reader. Tool description instructs the model: *"Transform the output into clean, scannable Markdown ready for human review. Do NOT include the user's prompt unless explicitly asked."*
3. `rdown_status()` — Reports daemon connectivity, active tracked session, connected windows, and configured `refine_skill_path`.

#### [NEW] crates/rdown-cli/src/launcher.rs
Cross-platform thin desktop window launcher:
- **WSL2 (`WSL_DISTRO_NAME` present)**:
  - Resolves `msedge.exe` (or `chrome.exe` per `window_mode`), resolves `%LOCALAPPDATA%\rdown-window` via `cmd.exe`, and launches detached:
    ```text
    msedge.exe --app=http://127.0.0.1:<port>/#token=<token> \
      --user-data-dir=<LOCALAPPDATA>\rdown-window \
      --window-size=960,1040
    ```
- **Optional `wry` shell (`window_mode = "wry"`)**: Launches `rdown-window <url>`.
- **Native Linux / macOS**: Launches Chromium/Chrome/Brave `--app=...` or `xdg-open` / `open` fallback.

---

### Component 3: Embedded Living-Doc Web UI (`ui/`)

Zero-bloat **vanilla TypeScript + CSS** bundled with Vite into `ui/dist/` and embedded directly inside the Rust binary (`rust-embed`).

#### [NEW] ui/package.json, index.html, src/*
- **Dependencies**: `marked`, `dompurify`, `highlight.js`, `mermaid` (rendered lazily only when `mermaid` blocks exist).
- **Aesthetic**: Dark-only V1+V3 fusion using the exact CSS tokens above (`obsidian` default + `pitch` OLED preset) — deep `#0b0d12` reading canvas, `1px` `#1f2433` Swiss grid dividers, emerald `● LIVE` badge, electric-cyan active TOC & Mermaid accents, warm amber `Refined` / callout highlights, and inline non-overlapping Refine bar.
- **Interactive Modules**:
  - **`topbar.ts`**: Instrument bar with `RDOWN` mono badge, `● LIVE` pill, session dropdown switcher, `[PROMPTS: OFF/ON]` pill (defaults `OFF`), `[SKILL: <name>]` indicator, and `⚙ Settings` trigger.
  - **`reader.ts`**: Renders **only the latest interaction** initially + any pushed docs; top `↑ Load previous interaction (N earlier)` bar with `[` keycap prepends strictly 1 earlier chunk while preserving `scrollTop += newScrollHeight - prevScrollHeight`; collapsible `▸ N progress updates` footer; section header with `Original | Refined` segmented toggle and `✦ Refine` button.
  - **`toc.ts`**: Sticky top-right `INDEX // N TURNS` rail listing **every** turn in the session; dimmed unloaded turns expand and scroll into view on click; loaded turns show `##`/`###` sub-headings with cyan vertical active scroll-spy (`IntersectionObserver`).
  - **`refine_popover.ts`**: Inline expandable Refine bar (from V3 — never covers body text) with optional instruction textarea, primary 1-click **`✦ Refine`** button (streams live tokens + `Cancel`), and secondary **`Send to Session`** button (with busy-lock inline banner + 1-click Copy fallback).
  - **`settings_drawer.ts`**: Manual `SKILL.md` path input with live `✓ Found` / `✗ Not found` / `Using built-in default` badge, Refine model selector, default toggles, and dark preset selector (`Obsidian` / `Pitch`).
- **Keyboard Shortcuts**: `[` load previous interaction, `p` toggle prompts, `t` toggle TOC rail, `Esc` close popover/drawer.

---

### Component 4: Antigravity Plugin (`plugin/antigravity`)

Packaged cleanly for single-symlink activation at `~/.gemini/config/plugins/rdown`.

#### [NEW] plugin/antigravity/plugin.json, hooks.json, mcp_config.json, skills/rdown-readability/SKILL.md
- **`hooks.json`**: Registers `rdown hook-notify` (timeout `2s`) on `SessionStart`, `PostInvocation`, and `Stop`.
- **`mcp_config.json`**: Registers MCP server `"rdown": { "command": "rdown", "args": ["mcp"] }`.
- **`skills/rdown-readability/SKILL.md`**: Starter readability skill (usable in terminal or as reference template for `refine_skill_path`) enforcing clean human-review Markdown, zero prompt repetition unless asked, and calling `rdown_publish` / `rdown_open` when presenting notes in the desktop reader.

---

### Component 5: Optional Native `wry` Window Crate (`crates/rdown-window`)

#### [NEW] crates/rdown-window/Cargo.toml & src/main.rs
Excluded from `default-members` so normal `cargo build` stays 100% pure-Rust with zero GTK/WebKit deps. Minimal ~120-line `wry` + `tao` wrapper for users who want a standalone WebView2/WKWebView/WebKitGTK binary.

---

## Implementation Phases

1. **Phase 1 — Core Engine & Antigravity Parser (`crates/rdown-core`)**:
   Workspace + `Makefile`, `model.rs`, `config.rs`, `store.rs`, `TranscriptAdapter` + `AntigravityAdapter` (session discovery, `<USER_REQUEST>` extraction, turn/section segmentation, progress-note separation, incremental byte-offset tailer, `notify` watcher), and unit tests.
2. **Phase 2 — Axum Daemon, WebSocket Hub & Hybrid Refine Engine (`server.rs`, `refine.rs`)**:
   Loopback REST + `/ws` server with bearer token + Origin security, verify `agy -p --output-format stream-json` NDJSON format, implement streaming in-place Refine with cancellation + `agy -r` Send-to-Session with lock fallback, and HTTP/WS integration tests.
3. **Phase 3 — Living-Doc Web UI (`ui/`)**:
   Vite + vanilla TS + `marked` + `dompurify` + `highlight.js` + `mermaid`, dark-only V1+V3 Obsidian/Pitch design tokens, latest-first canvas, `+1` upward chunk loading with scroll anchoring & `[` keycap, hidden prompts toggle, sticky top-right TOC with jump expansion + scroll-spy, inline non-overlapping Refine bar, Settings drawer, keyboard shortcuts, and `rust-embed` wiring.
4. **Phase 4 — `rdown` CLI, WSL2 Window Launcher, MCP Server & Antigravity Plugin (`crates/rdown-cli`, `plugin/antigravity`, optional `crates/rdown-window`)**:
   `rdown open/daemon/push/hook-notify/mcp/status/stop`, WSL2 Windows 11 `msedge.exe --app=...` launcher, MCP stdio JSON-RPC server + tests, and `plugin/antigravity/` files.
5. **Phase 5 — Verification, Local Install & Walkthrough**:
   Run full automated test suite + release build, install `~/.local/bin/rdown`, symlink `plugin/antigravity` → `~/.gemini/config/plugins/rdown`, verify live WSL2 split-screen workflow with an actual Antigravity session, and write `README.md` + `walkthrough.md`.

---

## Verification Plan

### Automated Tests
Run via `cd ui && bun run build` and `cargo test --workspace`:
1. **`antigravity_parser_splits_turns_and_strips_wrappers`**: Verifies `USER_INPUT` boundaries, `<USER_REQUEST>` extraction, and `<ADDITIONAL_METADATA>` stripping.
2. **`antigravity_parser_classifies_progress_notes_vs_primary_sections`**: Verifies short tool-call narration goes to `progress_notes` while primary `PLANNER_RESPONSE` blocks become `sections`.
3. **`incremental_tailer_handles_appends_and_partial_lines`**: Appends bytes incrementally (including partial mid-JSON chunks) and verifies zero duplicate turns.
4. **`toc_builder_extracts_titles_and_h2_h3_anchors`**: Verifies heading extraction and fallback titles.
5. **`sidecar_store_persists_refinements_and_view_toggles`**: Round-trips refined Markdown and `Original | Refined` view preference.
6. **`http_and_ws_api_enforces_token_and_streams_events`**: Spins up `axum` on an ephemeral port, asserts `401` without bearer token, verifies `/api/sessions/:id/bootstrap` returns latest interaction + full TOC, verifies upward pagination, and asserts live `/ws` event delivery.
7. **`refine_prompt_builder_reads_manual_skill_path_and_strips_frontmatter`**: Verifies explicit `SKILL.md` path loading vs built-in fallback + optional custom instruction merging.
8. **`mcp_stdio_handles_initialize_list_and_publish`**: Drives `rdown mcp` over stdin/stdout pipes and asserts valid JSON-RPC 2.0 responses for `initialize`, `tools/list`, and `tools/call`.
9. **Release Build & PATH Check**: `make build && cargo test --workspace` with zero errors, and `which rdown` resolving to `~/.local/bin/rdown`.

### Manual Verification (WSL2 + Windows 11 Split-Screen)
1. **Split-Screen Launch**: Run `rdown open` in WSL2 terminal; confirm the native Windows 11 chromeless window opens cleanly beside Windows Terminal (`Win + →`) with crisp HiDPI fonts and zero browser address bar/tabs.
2. **Latest-First + Chunked Upward Loading**: Open a multi-turn Antigravity conversation; confirm prompts are hidden (`Prompts: Off`), only the latest turn renders initially, clicking `↑ Load previous interaction` prepends strictly **one** earlier turn without jumping scroll position, and toggling `Prompts: On` reveals user prompts.
3. **Top-Right TOC Navigation**: Confirm all turns appear in the top-right TOC; click an unloaded earlier turn and verify it expands up to that chunk and smoothly scrolls to it.
4. **Live Streaming**: Send a prompt in `agy` on the left while `rdown` is open on the right; confirm the new turn streams into `rdown` automatically.
5. **Hybrid Per-Section Refine**: Set a `SKILL.md` path in Settings (verify `✓ Found`), click `✨ Refine` with an empty textbox to verify live in-place streaming + `Original | Refined` toggle, and test `Send to Session` (including graceful busy-lock Copy fallback).
6. **Agent-Controlled Push**: Push Markdown via `rdown push` and via MCP `rdown_publish`; confirm it renders immediately without user prompts.
