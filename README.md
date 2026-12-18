# `rdown` — Live Rust Markdown Companion for AI Coding Agents

A lightweight, pure-Rust daemon, embedded dark-only Living Documentation UI, and thin native desktop window designed to sit side-by-side in split-screen with terminal coding agents (**Antigravity CLI** in v1, architected via `TranscriptAdapter` for Claude Code, Codex, and OpenCode).

## Key Features

- **Living Documentation (Prompts Hidden by Default)**: Treats AI output as clean, scannable documentation instead of a chat log. Toggle prompts anytime with `p`.
- **Latest-First + Chunked Upward Loading**: Opens directly on your latest turn. Press `[` or click **↑ Load previous interaction** to pull strictly one earlier turn at a time without scroll jump.
- **Sticky Top-Right Table of Contents**: Indexes every turn and `##` / `###` heading with live scroll-spy. Clicking an unloaded earlier turn expands up to it and scrolls smoothly.
- **Hybrid Per-Section Refine**:
  - **1-click `✦ Refine`** streams a background `agy -p` rewrite directly into the section using your configured `SKILL.md` (with `Original | Refined` toggle, never cluttering your live terminal).
  - **`Send to Session`** sends a focused contextual follow-up into the real Antigravity session via `agy -r` (with graceful session-lock detection + 1-click Copy Prompt fallback).
- **Dark-Only V1+V3 Design System**: Deep Obsidian (`#0b0d12`) default + ultra-dark Pitch (`#09090b`) OLED preset, Swiss `1px` borders, syntax highlighting, copy-code buttons, and lazy-loaded Mermaid diagrams.
- **Zero C/GTK Dependencies**: Compiles cleanly with `cargo build --release` and launches a crisp native Windows 11 chromeless window (`msedge.exe --app=...` / `chrome.exe --app=...`) straight from WSL2.

## Quickstart

```bash
# Build embedded UI + pure-Rust release binary
make build

# Run all automated tests
make test

# Install ~/.local/bin/rdown and symlink the Antigravity plugin
make install
make plugin
```

## CLI Commands

```bash
rdown open [--session <id>] [--port <p>] [--no-window]
rdown push <file.md | -> [--title "Notes"] [--session <id>]
rdown status
rdown stop
rdown daemon [--port <p>]
rdown hook-notify
rdown mcp
```

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `[` | Load previous interaction (+1 earlier chunk) |
| `p` | Toggle user prompts visibility (`OFF` by default) |
| `t` | Toggle top-right TOC rail |
| `Esc` | Close active Refine bar or Settings drawer |

## Configuration

Stored at `~/.config/rdown/config.toml` (also editable live from the **⚙ Settings** drawer):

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

## Antigravity Plugin Integration

Linking `plugin/antigravity` → `~/.gemini/config/plugins/rdown` activates:

- **Lifecycle Hooks** (`hooks.json`): `SessionStart`, `PostInvocation`, and `Stop` invoke `rdown hook-notify` (150ms non-blocking loopback POST; silent no-op if daemon is stopped).
- **MCP Server** (`mcp_config.json`): Exposes `rdown_open`, `rdown_publish`, and `rdown_status` over stdio JSON-RPC 2.0.
- **Starter Readability Skill** (`skills/rdown-readability/SKILL.md`): Ready-to-use `SKILL.md` you can point `refine_skill_path` to.
