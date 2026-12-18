<div align="center">

<img src="./assets/icon-192.png" alt="rdown icon" width="84" height="84" />

# `rdown`

### **Live Rust Markdown Companion for AI Coding Agents**

*Turn noisy terminal agent sessions into crisp, prompt-free living documentation — right beside your terminal.*

[![Live Showcase](https://img.shields.io/badge/Live_Showcase-lazarok09.github.io%2Frdown-22d3ee?style=for-the-badge&labelColor=11141c)](https://lazarok09.github.io/rdown/)
[![Pure Rust](https://img.shields.io/badge/Rust-Pure_Rust_Daemon-34d399?style=for-the-badge&logo=rust&logoColor=eceef4&labelColor=11141c)](#architecture)
[![Dark Only](https://img.shields.io/badge/UI-Obsidian_%2B_Pitch_Dark-f5b942?style=for-the-badge&labelColor=11141c)](#ui-showcase)
[![Antigravity v1](https://img.shields.io/badge/Agent_v1-Antigravity_CLI-22d3ee?style=for-the-badge&labelColor=11141c)](#antigravity-plugin)

<br />

<img src="./mockups/v3_swiss_precision.jpg" alt="rdown split-screen beside WSL2 Antigravity terminal — Swiss Precision Grid & Inline Refine" width="100%" />

<sub><em>WSL2 Antigravity terminal on the left · Native chromeless <code>rdown</code> window on the right (Swiss Precision chrome, inline Refine bar, sticky TOC rail).</em></sub>

</div>

---

## Why `rdown`?

Terminal coding agents (**Antigravity CLI**, **Claude Code**, **Codex**, **OpenCode**) are fast — until they output a 200-line architecture spec, comparison table, or Mermaid diagram inside a cramped terminal scrollback. Heavy desktop IDEs break terminal flow, while standard chat viewers dump raw user prompts and tool noise back on screen.

**`rdown`** sits in the sweet spot: a **single pure-Rust binary** with an embedded dark-only reader that snaps right beside your terminal and turns AI output into **clean, human-reviewable living documentation**.

---

## UI Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./mockups/v3_swiss_precision.jpg">
        <img src="./mockups/v3_swiss_precision.jpg" alt="rdown Swiss Precision Grid UI" width="100%" />
      </a>
      <br /><br />
      <strong>Swiss Precision Chrome + Inline Refine</strong><br />
      Instrument topbar (<code>● LIVE</code>, <code>[PROMPTS: OFF]</code>, <code>[SKILL]</code>), <code>1px</code> architectural dividers, keycap shortcuts (<code>[</code>, <code>p</code>, <code>t</code>), and an <strong>inline non-overlapping Refine bar</strong> that pushes prose down instead of covering the paragraph you are reading.
    </td>
    <td width="50%" valign="top">
      <a href="./mockups/v1_obsidian_editorial.jpg">
        <img src="./mockups/v1_obsidian_editorial.jpg" alt="rdown Obsidian Editorial UI" width="100%" />
      </a>
      <br /><br />
      <strong>Obsidian Editorial Reading Canvas</strong><br />
      Deep <code>#0b0d12</code> canvas with zero white-theme glare, <code>72ch</code> editorial measure, warm amber callouts &amp; <code>Refined</code> highlights, syntax-highlighted code blocks with 1-click Copy, lazy-rendered Mermaid diagrams, and collapsible tool-call progress updates.
    </td>
  </tr>
</table>

> **Explore the interactive UI demo:** Open the [GitHub Pages Live Showcase](https://lazarok09.github.io/rdown/) to test `+1` upward turn loading, `[PROMPTS: OFF/ON]`, sticky TOC navigation, inline streaming `✦ Refine`, and the `Obsidian` / `Pitch` dark presets directly in your browser.

---

## Core UI & Workflow Pillars

| Capability | How It Works in `rdown` |
| :--- | :--- |
| **Living Documentation (Prompts Hidden)** | User prompts are hidden by default (`[PROMPTS: OFF]`) so AI output reads like clean technical docs. Toggle prompts anytime with `p`. |
| **Latest-First + `+1` Chunked Upward Loading** | Always opens anchored on your **latest turn**. Press `[` or click **`↑ Load previous interaction`** to pull strictly **one** earlier turn at a time while preserving exact `scrollTop` position. |
| **Sticky Top-Right TOC Rail** | Indexes **every** turn in the session (`INDEX // N TURNS`) plus `##` / `###` sub-headings with live electric-cyan scroll-spy. Clicking an unloaded earlier turn expands up to it and scrolls smoothly. |
| **Hybrid Per-Section `✦ Refine`** | **1-click `✦ Refine`** streams a background `agy -p` rewrite directly into the section using your configured `SKILL.md` (with persistent **`Original \| Refined`** toggle — never cluttering your live terminal). **`Send to Session`** continues the real conversation via `agy -r`, with automatic session-lock detection and a 1-click **Copy Contextual Prompt** fallback. |
| **Collapsible Progress Updates** | Short intermediate narration emitted alongside tool calls displays live while working and folds cleanly under `▸ N intermediate progress updates` once the main response lands. |
| **Dark-Only Presets** | Ships with **Obsidian** (`#0b0d12` warm slate) and **Pitch** (`#09090b` ultra-dark OLED) — switchable live inside **⚙ Settings**. |

---

## Architecture

Zero GTK, zero WebKitGTK, zero C compile dependencies. Everything ships inside one self-contained Rust binary with `ui/dist/` embedded via `rust-embed`.

```mermaid
flowchart LR
    subgraph Term["WSL2 / Local Terminal"]
        AGY["Antigravity CLI (agy)"]
        JSONL["transcript_full.jsonl"]
        HOOK["hooks.json (SessionStart / PostInvocation / Stop)"]
        MCP["MCP Client"]
    end

    subgraph Core["rdown Single Pure-Rust Binary"]
        DAEMON["Axum Loopback Server (127.0.0.1:47890)"]
        TAILER["Incremental Byte-Offset Tailer + inotify"]
        REFINE["Hybrid Refine Engine (agy -p / agy -r)"]
        EMBED["rust-embed Dark UI (TS + marked + hljs + mermaid)"]
        STORE["Sidecar Store (~/.local/share/rdown/)"]
    end

    subgraph Win["Native Desktop Surface"]
        APP["Chromeless Window (Edge/Chrome --app or optional wry)"]
    end

    AGY --> JSONL
    AGY --> HOOK
    AGY --> MCP
    JSONL -->|"inotify + byte offset"| TAILER --> DAEMON
    HOOK -->|"rdown hook-notify (150ms)"| DAEMON
    MCP -->|"rdown mcp (stdio JSON-RPC)"| DAEMON
    DAEMON <-->|"REST + /ws (Bearer Token)"| APP
    EMBED --> APP
    DAEMON --> REFINE -->|"stream-json deltas"| AGY
    DAEMON <--> STORE
```

### Security Model
- Binds strictly to **`127.0.0.1`** (never exposed to LAN).
- Generates a fresh **256-bit bearer token** on every startup in `$XDG_RUNTIME_DIR/rdown/daemon.json` (`0600`).
- Passes the token via `#token=...` fragment and immediately strips it from the URL bar with `history.replaceState`.
- Enforces strict `Origin` header validation (`127.0.0.1` / `localhost` only) on WebSocket upgrades.

---

## Quickstart

### Prerequisites
- **Rust** (`cargo`) + **Bun** (to build the tiny TypeScript frontend bundle)
- **Antigravity CLI (`agy`)** for v1 transcript streaming & Refine
- **Zero `sudo apt install` packages required** — on WSL2, `rdown` launches a native Windows 11 chromeless window (`msedge.exe --app=...` / `chrome.exe --app=...`) with dedicated profile storage and crisp ClearType HiDPI fonts.

### Build, Test & Install

```bash
git clone https://github.com/lazarok09/rdown.git
cd rdown

# Build embedded UI + optimized pure-Rust release binary
make build

# Run all Rust unit & integration tests
make test

# Install ~/.local/bin/rdown and activate the Antigravity plugin
make install
make plugin
```

### Launch Split-Screen

```bash
# Start daemon (if needed) and open the chromeless desktop window
rdown open
```

Snap Windows Terminal left (`Win + ←`) and `rdown` right (`Win + →`).

---

## CLI & Keyboard Shortcuts

### Commands

```bash
rdown open [--session <id>] [--port <p>] [--no-window]   # Auto-start daemon + open/focus window
rdown push <file.md | -> [--title "..."] [--session <id>] # Push any Markdown file or stdin live
rdown status                                              # Show daemon health, active session & SKILL.md
rdown stop                                                # Stop background daemon cleanly
rdown daemon [--port <p>]                                 # Run loopback server in foreground
rdown hook-notify                                         # Non-blocking Antigravity hook entrypoint
rdown mcp                                                 # Stdio JSON-RPC 2.0 MCP server
```

### Keyboard Shortcuts

| Key | Action |
| :---: | :--- |
| `[` | Load previous interaction (`+1` earlier turn, scroll-anchored) |
| `p` | Toggle user prompts (`OFF` by default) |
| `t` | Toggle sticky top-right TOC rail |
| `Ctrl+↵` | Run 1-click in-place `✦ Refine` from the inline Refine bar |
| `Esc` | Close active Refine bar or Settings drawer |

---

## Antigravity Plugin

`make plugin` symlinks [`plugin/antigravity`](./plugin/antigravity) to `~/.gemini/config/plugins/rdown`, enabling:

- **Lifecycle Hooks** ([`hooks.json`](./plugin/antigravity/hooks.json)): Syncs `SessionStart`, `PostInvocation`, and `Stop` via `rdown hook-notify` (150ms timeout; silent no-op if daemon is stopped).
- **MCP Server** ([`mcp_config.json`](./plugin/antigravity/mcp_config.json)): Exposes `rdown_open`, `rdown_publish`, and `rdown_status` over stdio JSON-RPC 2.0 so agents can push clean, review-ready Markdown straight into your reader.
- **Readability Skill** ([`SKILL.md`](./plugin/antigravity/skills/rdown-readability/SKILL.md)): Ready-to-link skill template for 1-click `✦ Refine`.

### Configuration (`~/.config/rdown/config.toml`)

Editable directly or live inside the **⚙ Settings** drawer:

```toml
refine_skill_path = "~/.gemini/config/plugins/rdown/skills/rdown-readability/SKILL.md"
refine_model = "gemini-4-carbon-low"
show_prompts_by_default = false
collapse_progress_notes = true
follow_active_session = true
port = 47890
window_mode = "auto" # auto | edge | chrome | wry | browser | none
theme = "obsidian"   # obsidian | pitch
antigravity_data_dir = ""
```

---

## Multi-Agent Roadmap

`rdown-core` isolates transcript formats behind a clean `TranscriptAdapter` trait (`crates/rdown-core/src/adapter/mod.rs`):

- [x] **Antigravity CLI** (`transcript_full.jsonl` incremental byte-offset tailer, hooks, MCP, hybrid `agy` Refine)
- [ ] **Claude Code** adapter (`~/.claude/projects/.../*.jsonl`)
- [ ] **Codex CLI** adapter
- [ ] **OpenCode** adapter

---

<div align="center">
  <sub>Built with Rust, Axum, TypeScript, and zero bloated desktop frameworks · <a href="https://lazarok09.github.io/rdown/">Live Showcase</a></sub>
</div>
