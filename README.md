<div align="center">

<img src="./assets/icon-192.png" alt="rdown icon" width="80" height="80" />

# `rdown`

**A live Rust Markdown companion that sits beside your terminal coding agent.**

Turn long terminal AI outputs into clean, readable notes — prompts hidden by default, latest turn first, sticky TOC, and 1-click per-section Refine.

[![Live Showcase](https://img.shields.io/badge/Live_UI_Showcase-lazarok09.github.io%2Frdown-22d3ee?style=for-the-badge&labelColor=11141c)](https://lazarok09.github.io/rdown/)
[![Pure Rust](https://img.shields.io/badge/Pure_Rust-Zero_GTK_Deps-34d399?style=for-the-badge&labelColor=11141c)](#install)

<br />

<img src="./mockups/v3_swiss_precision.jpg" alt="rdown split-screen beside WSL2 terminal" width="100%" />

<sub><em>Terminal agent on the left · <code>rdown</code> living-doc reader on the right. Try the interactive UI at <a href="https://lazarok09.github.io/rdown/">lazarok09.github.io/rdown</a>.</em></sub>

</div>

---

## UI Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./mockups/v3_swiss_precision.jpg">
        <img src="./mockups/v3_swiss_precision.jpg" alt="Swiss Precision UI" width="100%" />
      </a>
      <br /><br />
      <strong>Swiss Precision Chrome + Inline Refine</strong><br />
      Expand <code>✦ Refine</code> inline above any section without covering the text you're reading. Rewrite with your linked <code>SKILL.md</code> and flip between <strong>Original</strong> and <strong>Refined</strong>.
    </td>
    <td width="50%" valign="top">
      <a href="./mockups/v1_obsidian_editorial.jpg">
        <img src="./mockups/v1_obsidian_editorial.jpg" alt="Obsidian Editorial UI" width="100%" />
      </a>
      <br /><br />
      <strong>Obsidian Editorial Canvas (Dark-Only)</strong><br />
      Prompts hidden by default, <code>72ch</code> reading width, syntax-highlighted code with Copy buttons, Mermaid diagrams, and collapsible progress notes.
    </td>
  </tr>
</table>

---

## What It Does

- **Prompts hidden by default** — Read AI output like clean documentation instead of a chat log. Press `p` anytime to show prompts.
- **Latest turn first + `+1` upward loading** — Opens on the latest response. Press `[` (or click **↑ Load previous interaction**) to load one earlier turn at a time without losing your scroll position.
- **Sticky top-right TOC** — Every turn and `##` / `###` heading stays indexed. Click an earlier turn to load and jump straight to it.
- **Per-section `✦ Refine`** — 1-click background rewrite using your own `SKILL.md` (with **Original | Refined** toggle), or **Send to Session** to keep talking in your live agent session.
- **Zero extra output cost** — Reads local Antigravity transcripts straight from disk in real time.

---

## Install

Requires **Rust (`cargo`)** and **Bun**. No GTK or system GUI libraries needed.

```bash
git clone https://github.com/lazarok09/rdown.git
cd rdown

make build     # builds embedded UI + release binary
make install   # installs ~/.local/bin/rdown
make plugin    # links ~/.gemini/config/plugins/rdown
```

---

## Usage Examples

### Open beside your terminal
```bash
rdown open
```
On WSL2, this pops open a chromeless Windows 11 window (`Win + →` to snap beside Windows Terminal).

### Push any Markdown file or piped output
```bash
# Render a local Markdown file in the live reader
rdown push PLAN.md --title "Implementation Plan"

# Pipe command output straight into rdown
git log -n 10 --stat | rdown push - --title "Recent Commits"
```

### Target a specific session or check status
```bash
rdown open --session 5bd3bde6-c825-46aa-b2a8-87be526cbbed
rdown status
rdown stop
```

---

## Keyboard Shortcuts

| Key | Action |
| :---: | :--- |
| `[` | Load previous interaction (`+1` turn) |
| `p` | Show / hide user prompts |
| `t` | Show / hide top-right TOC |
| `Ctrl+↵` | Run `✦ Refine` from the inline drawer |
| `Esc` | Close Refine drawer or Settings |

---

## Configuration

Edit `~/.config/rdown/config.toml` or update live from **⚙ Settings**:

```toml
# Optional SKILL.md used when clicking "✦ Refine" (empty = built-in readability prompt)
refine_skill_path = "~/.gemini/config/plugins/rdown/skills/rdown-readability/SKILL.md"
refine_model = "gemini-4-carbon-low"

show_prompts_by_default = false
collapse_progress_notes = true
follow_active_session = true

theme = "obsidian"   # "obsidian" or "pitch" (OLED)
window_mode = "auto" # "auto" | "edge" | "chrome" | "wry" | "browser" | "none"
```

---

## Agent Support

Built around a clean [`TranscriptAdapter`](./crates/rdown-core/src/adapter/mod.rs) trait:

- **Antigravity CLI** — Supported today (live transcript tailing, [plugin hooks](./plugin/antigravity/hooks.json), [MCP tools](./plugin/antigravity/mcp_config.json), and hybrid `✦ Refine`).
- **Claude Code / Codex / OpenCode** — Planned adapters.
