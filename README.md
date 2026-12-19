<div align="center">

<img src="./assets/icon-192.png" alt="rdown icon" width="80" height="80" />

# `rdown`

**A live Rust Markdown companion that sits beside your terminal coding agent.**

Turn long terminal AI outputs into clean, readable notes — prompts hidden by default, latest turn first, sticky TOC, and 1-click per-section Refine.

[![Antigravity Only](https://img.shields.io/badge/Works_With-Antigravity_CLI_Only_(v0.1)-f5b942?style=for-the-badge&labelColor=11141c)](#agent-support)
[![Live Showcase](https://img.shields.io/badge/Live_UI_Showcase-lazarok09.github.io%2Frdown-22d3ee?style=for-the-badge&labelColor=11141c)](https://lazarok09.github.io/rdown/)
[![Pure Rust](https://img.shields.io/badge/Pure_Rust-Zero_GTK_Deps-34d399?style=for-the-badge&labelColor=11141c)](#install)
[![License](https://img.shields.io/badge/License-Reciprocal_Commercial-eceef4?style=for-the-badge&labelColor=11141c)](./LICENSE)

> **Note:** `rdown` currently supports **Antigravity CLI (`agy`) only**. Claude Code, Codex, and OpenCode adapters are planned via the `TranscriptAdapter` trait (and you can already push any local Markdown file via `rdown push`).

<br />

<img src="./assets/rdown_live_screenshot.png" alt="Real live screenshot of rdown running — Obsidian dark living-doc reader, sticky TOC, Refined toggle, and syntax highlighting" width="100%" />

<sub><em>Antigravity terminal on the left · <code>rdown</code> living-doc reader on the right. Try the interactive preview at <a href="https://lazarok09.github.io/rdown/">lazarok09.github.io/rdown</a>.</em></sub>

</div>

---

## Split-Screen Workflow Concepts

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./mockups/v3_swiss_precision.jpg">
        <img src="./mockups/v3_swiss_precision.jpg" alt="Swiss Precision split-screen concept" width="100%" />
      </a>
      <br /><br />
      <strong>WSL2 Split-Screen + Inline Refine</strong><br />
      Snap <code>rdown</code> beside Windows Terminal (<code>Win + →</code>). Expand <code>✦ Refine</code> inline above any section without covering the prose you're reading.
    </td>
    <td width="50%" valign="top">
      <a href="./mockups/v1_obsidian_editorial.jpg">
        <img src="./mockups/v1_obsidian_editorial.jpg" alt="Obsidian Editorial split-screen concept" width="100%" />
      </a>
      <br /><br />
      <strong>Obsidian Editorial Reading Canvas</strong><br />
      Prompts hidden by default, <code>72ch</code> reading width, amber editorial callouts, syntax-highlighted code with Copy buttons, and lazy Mermaid diagrams.
    </td>
  </tr>
</table>

---

## What It Does

- **Prompts hidden by default** — Read AI output like clean documentation instead of a chat log. Press `p` anytime to show prompts.
- **Latest turn first + `+1` upward loading** — Opens on the latest response. Press `[` (or click **↑ Load previous interaction**) to load one earlier turn at a time without losing your scroll position.
- **Sticky top-right TOC** — Every turn and `##` / `###` heading stays indexed. Click an earlier turn to load and jump straight to it.
- **Per-section `✦ Refine`** — 1-click background rewrite using your own `SKILL.md` (with **Original | Refined** toggle), or **Send to Session** to keep talking in your live Antigravity session.
- **Built-in offline Read Aloud (Pocket TTS)** — Pure-Rust local neural speech synthesis with **8 built-in voices** (`alba`, `marius`, `javert`, `jean`, `fantine`, `cosette`, `eponine`, `azelma`). Click the top-right audio icon (or press `r`) to read visible turns top-to-bottom, or hover over any highlighted text selection to read only that passage. No cloud TTS and no silent auto-downloads.
- **Zero extra output cost** — Reads local Antigravity transcripts straight from disk in real time.

---

## Install

### Option 1: Prebuilt Binary *(Linux / WSL2 / macOS — once a `v*` release tag is published)*

No Rust or Node/Bun required:

```bash
curl -fsSL https://raw.githubusercontent.com/lazarok09/rdown/main/install.sh | sh

# Activate Antigravity hooks, MCP server & bundled readability skill
rdown plugin install

# Optional: install SHA-256 verified local Pocket TTS weights + 8 voices (offline after setup)
rdown tts install

# Launch beside your terminal
rdown open
```

*(The installer requires and verifies `SHA256SUMS.txt` before extracting. Each GitHub Release also publishes a Homebrew formula `rdown.rb` for `linux-x86_64`, `linux-aarch64`, `macos-arm64`, and `macos-x86_64`.)*

---

### Option 2: Build From Source (Self-Builders)

#### Prerequisites
- **Antigravity CLI (`agy`)** — required for live session tailing and `✦ Refine`
- **Rust toolchain** (`rustup` / `cargo`, Rust 1.85+; CI pinned to `1.92.0`)
- **Bun** (`bun` `1.3.5`) — or **Node.js (`npm`)** to bundle the embedded web UI once
- **Linux build tools** (`cc`/`gcc`, `perl`, `make`) — used to compile vendored OpenSSL automatically
- **No GTK / WebKit / `libssl-dev` `sudo apt install` packages needed** — builds as a single self-contained binary with pinned lockfiles (`cargo --locked`, `bun install --frozen-lockfile --ignore-scripts`)

#### 1. Clone, Build & Install

```bash
git clone https://github.com/lazarok09/rdown.git
cd rdown

make build     # builds embedded UI (frozen, --ignore-scripts) + locked release binary
make test      # optional: run Rust unit & integration tests (--locked)
make install   # atomically installs binary to ~/.local/bin/rdown
```

<details>
<summary>Using <code>npm</code> instead of <code>bun</code>?</summary>

```bash
cd ui && npm install --ignore-scripts && npm run build && cd ..
cargo build --release --locked
mkdir -p ~/.local/bin && install -m 755 target/release/rdown ~/.local/bin/rdown
```

</details>

Make sure `~/.local/bin` is on your `PATH` (add to `~/.bashrc` or `~/.zshrc` if `which rdown` is empty):

```bash
export PATH="$HOME/.local/bin:$PATH"
```

#### 2. Activate the Antigravity Plugin *(Optional, Recommended)*

Installs lifecycle hooks (auto-follow active session), MCP tools (`rdown_open`, `rdown_publish`), and the starter readability `SKILL.md` directly from the binary (no repo symlink needed):

```bash
rdown plugin install
rdown plugin status
agy plugin list   # should show: rdown (enabled)
```

*(For local plugin development against the git repo, `make plugin` symlinks instead.)*

#### 3. Enable Offline Read Aloud *(Optional)*

`rdown` never auto-downloads model weights in the background. To enable local Pocket TTS (8 built-in voices, pure Rust / Candle), run the explicit SHA-256 verified installer once:

```bash
rdown tts install   # downloads & SHA-256 verifies pinned weights + 8 voices (~240 MB total)
rdown tts verify    # re-verify SHA-256 checksums of local files anytime
rdown tts status    # check install status, model directory & available voices
```

#### 4. Verify & Launch

```bash
rdown open        # starts daemon & opens chromeless window
rdown status      # checks daemon health, active session & linked SKILL.md
```

**Platform Window Support:**
- **WSL2 (Windows 11)**: Automatically launches a chromeless `msedge.exe --app` (or `chrome.exe --app`) window with its own isolated profile (with Edge's native text-selection Mini Menu disabled so selection reading stays clean) — snap it beside Windows Terminal with `Win + →`.
- **Linux / macOS**: Launches Chrome/Chromium/Edge/Brave in `--app` mode (falls back to `xdg-open` / `open`).
- **Headless / SSH**: Run `rdown open --no-window` and open the printed localhost URL in any browser.

#### Uninstall

```bash
rdown stop
rdown plugin uninstall
rm -f ~/.local/bin/rdown
# Optional: remove config, cached refinements & local TTS weights
rm -rf ~/.config/rdown ~/.local/share/rdown
```

---

## Usage Examples

### Open beside your terminal
```bash
rdown open
```

### Push any Markdown file or piped output
```bash
# Render a local Markdown file in the live reader
rdown push docs/PLAN.md --title "Implementation Plan"

# Pipe command output straight into rdown
git log -n 10 --stat | rdown push - --title "Recent Commits"
```

### Manage offline Read Aloud (Pocket TTS)
```bash
rdown tts install   # download & SHA-256 verify pinned weights + 8 built-in voices
rdown tts verify    # verify SHA-256 integrity of installed local weights
rdown tts status    # show local status and built-in voices
```

### Target a specific session or manage the daemon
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
| `r` | Read aloud visible turns (or selected text) / stop reading |
| `Ctrl+↵` | Run `✦ Refine` from the inline drawer |
| `Esc` | Stop reading aloud, or close Refine drawer / Settings |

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

# Built-in offline Pocket TTS (run `rdown tts install` once; auto-download is disabled)
tts_voice = "alba"          # "alba" | "marius" | "javert" | "jean" | "fantine" | "cosette" | "eponine" | "azelma"
tts_speed = 1.0             # 0.5 ..= 2.0
tts_skip_code_blocks = true
tts_model_dir = ""          # empty = ~/.local/share/rdown/tts/pocket-tts
```

---

## Agent Support

Built around a clean [`TranscriptAdapter`](./crates/rdown-core/src/adapter/mod.rs) trait:

| Agent | Status | Notes |
| :--- | :--- | :--- |
| **Antigravity CLI (`agy`)** | **Supported (v0.1)** | Live transcript tailing, [plugin hooks](./plugin/antigravity/hooks.json), [MCP tools](./plugin/antigravity/mcp_config.json), and hybrid `✦ Refine`. |
| **Claude Code** | Planned | JSONL transcript adapter (`~/.claude/projects/...`). |
| **Codex CLI** | Planned | Session transcript adapter. |
| **OpenCode** | Planned | Session transcript adapter. |
| **Any CLI / Script** | **Supported via `rdown push`** | Pipe or push any `.md` file straight into the reader. |

---

## License

Licensed under the [**rdown Source-Available Reciprocal Commercial License v1.0**](./LICENSE).

- **Personal / non-commercial use**: Free to use, modify, and share with credit.
- **Commercial use**: Permitted **only if** your company:
  1. **Open-sources any updates/modifications** made to `rdown` under this same license;
  2. **Credits `lazarok09` and links to** `https://github.com/lazarok09/rdown`; and
  3. **Emails `lazarok09@gmail.com`** (*"rdown Commercial Usage Notice"*) confirming your company is using `rdown` (with a link to your public updates repo, if modified).

Need a private closed-source commercial license? Contact `lazarok09@gmail.com`.
