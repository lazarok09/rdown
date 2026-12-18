# Market & Ecosystem Research: Live Agent Markdown Companion ("Living Documentation")

## Core Concept Summary

A lightweight **Rust desktop companion app** sitting between raw terminal CLIs (Antigravity CLI, Codex, Claude Code, etc.) and heavy desktop/IDE apps:

1. **Multi-agent live companion**: Opens and is controlled during an active CLI agent session (Antigravity, Codex, Claude Code, etc.) to turn agent outputs into clean, human-readable Markdown.
2. **Documentation-first (prompts hidden by default)**: Excludes user prompts unless toggled on, presenting AI output as clean, readable notes/docs rather than a chat thread.
3. **Latest-first with chunked upward loading**: Always starts focused on the latest interaction (the latest turn before/after your last prompt). Clicking a single button at the top loads earlier content **one interaction chunk at a time** (delimited by each prompt turn), rather than dumping the entire history at once.
4. **Top-right Table of Contents (TOC)**: Indexes the session by prompt/interaction topics in the top-right corner for quick jumping across topics like living documentation.
5. **Per-section "Refine" loop**: Each section has a refine button with a textbox to send instructions back to the model (summarize, resume that topic, modify, etc.), with a **1-click default** that runs a linked skill/prompt to rewrite that conversation section so it is easier to read.

---

## Does an App Like This Already Exist?

**Short answer: No single tool combines all of these pieces.**
Several tools solve *individual slices* of this workflow (live browser previews, Rust IPC markdown viewers, plan annotators, or Claude-only transcript dashboards), so you have strong proof of demand—and clear inspiration/building blocks—without a direct duplicate of your exact concept.

### Closest Existing Tools

| Tool | Stack / Surface | What It Does Well | What It Is Missing vs. Your Concept |
| :--- | :--- | :--- | :--- |
| **`agent-markdown-preview`** (`omaclaren`) | Node/npm + local browser UI | Multi-agent (Claude Code, Codex, Pi, OpenCode); zero-config reading of native session logs; live activity tracking; renders Markdown, LaTeX, Mermaid, diffs; tabbed session index. | Browser-based (not a lightweight Rust desktop app); shows chat/tool timeline rather than prompt-hidden living docs; no chunked turn-by-turn upward loader; no per-section "Refine" with linked skills back to the model. |
| **`minchenlee/rmdv`** | Pure Rust (`Iced`) native desktop app | Ultra-fast (~150ms cold start), zero Electron/WebView; native Markdown, Mermaid, LaTeX, Tree-sitter; exposes a **scriptable local IPC socket** so AI agents (Claude Code, Codex, Cursor) can drive the window programmatically. | File/folder viewer only—not session-turn aware; no prompt-hidden transcript streaming; no chunked interaction pagination; no bidirectional per-section refine textbox/skill dispatch. |
| **`Plannotator`** (`plannotator.ai`) | Local binary + browser UI | Works with Claude Code, Codex, OpenCode, Pi; intercepts Markdown plans/docs & diffs; lets you highlight/comment on specific sections and send structured feedback straight back to the agent session. | Focused on plan/diff approval gates (intercepting `ExitPlanMode`), not continuous live-session reading as living documentation; browser UI rather than lightweight Rust desktop; no chunked turn-by-turn reader or 1-click skill rewrite per section. |
| **`claude-transcript-viewer`** (`WiseeCarrot`) | Tauri (Rust + WebView) desktop app | Lightweight desktop app that parses local JSONL session logs into a clean Markdown timeline with paired tool outputs. | Claude Code only; chat/transcript-centric (not living docs with hidden prompts); read-only (no per-section refine loop back to the model). |
| **`claude-code-viewer`** (`esc5221`) | Desktop app | Auto-discovers local Claude Code sessions and supports resuming back in the terminal. | Claude Code only; session browser/chat UI rather than a stripped, living-doc reader with chunked turn loading and per-section skill refinement. |
| **`tombelieber/claude-view`** / **`terryso/cc-live`** / **`satabd/claude-watch`** | Rust+React / Web SSE / Remote tailer | Real-time live-streaming/tailing of active Claude Code sessions (costs, tool calls, SSE updates, inline review chat in `claude-watch`). | Claude Code only; telemetry/monitoring or chat-mirror focus rather than clean, prompt-free human documentation with TOC + per-section skill refinement. |
| **`Claudia`** / **`Nimbalyst`** | Tauri (Rust+React) / Desktop | Full desktop GUIs for managing Claude Code / Codex sessions, plans, and files. | Heavy full-wrapper desktop apps—closer to the Antigravity Desktop experience you explicitly want to avoid. |
| **`mdwow`** / **`glow`** / **`MacMD Viewer`** | TUI / macOS native | Clean live-reloading Markdown rendering for static `.md` files (`PLAN.md`, notes). | Passive single-file viewers; no awareness of agent turns/interactions, no prompt filtering, no TOC-by-interaction, and no model refine feedback loop. |

---

## Key Gaps Your App Uniquely Fills

1. **Living-doc UX instead of chat/log UX**: Almost every session viewer (`agent-markdown-preview`, `claude-transcript-viewer`, `cc-live`) mirrors a *chat timeline* full of user prompts and tool-call noise. Hiding user prompts by default and treating the AI's output as a structured, readable document—with prompts acting purely as invisible turn boundaries and top-right TOC anchors—is genuinely distinct.
2. **Latest-first + chunked turn-by-turn upward expansion**: Existing viewers either dump the whole transcript at once or paginate entire sessions. Anchoring to the latest turn and pulling prior turns one interaction chunk at a time keeps focus sharp during long sessions.
3. **Skill-powered per-section "Refine" loop**: `Plannotator` proves the value of localized feedback on Markdown, but it is built around plan-mode interception. Having an inline **Refine** button on *any* response section—with a 1-click default that runs your linked readability/reprompt skill, or custom instructions (summarize, modify, resume)—creates a true two-way reading/editing loop with CLI agents.
4. **Lightweight Rust desktop + agent-agnostic bridge**: Combining a native Rust shell (e.g., `Iced`, `GPUI`, or `Tauri`/`wry`) with an agent-agnostic control layer (MCP server, local IPC socket like `rmdv`, and/or transcript adapters for Antigravity, Codex, and Claude Code) hits the exact sweet spot between terminal misery and heavyweight desktop IDEs.
