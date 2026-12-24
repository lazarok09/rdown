# rdown

`rdown` is a Markdown reader app that spends zero extra tokens—it mirrors what is already in your **Antigravity CLI (`agy`)** session and makes it effortless to read.

![rdown running beside Antigravity CLI](./assets/rdown_live_screenshot.png)

*Interactive preview at [lazarok09.github.io/rdown](https://lazarok09.github.io/rdown/).*

## How it works

- **Zero extra tokens.** It tails Antigravity's local JSONL transcript straight from disk and renders it.
- **Live updates.** Streams messages automatically.
- **Keep multiple sessions.** Switch between coding sessions to read what you want.
- **Read aloud.** Offline text-to-speech powered by Pocket TTS.

*Built for Antigravity CLI. Works with any Markdown file too.*

## Install

### Prebuilt binary *(Linux / WSL2 / macOS)*

No Rust or Node/Bun required:

```bash
curl -fsSL https://raw.githubusercontent.com/lazarok09/rdown/main/install.sh | sh

# Enable Antigravity hooks, MCP server & bundled readability skill
rdown plugin install

# Optional: SHA-256 verified offline Read Aloud (Pocket TTS, 8 voices, ~240 MB)
rdown tts install

# Launch beside your terminal
rdown open
```

*(The installer verifies `SHA256SUMS.txt` before extracting. GitHub Releases also publish a Homebrew formula `rdown.rb`.)*

### Build from source

Requires **Antigravity CLI (`agy`)**, **Rust 1.85+**, **Bun** (or **npm**), and standard C build tools (`cc`, `perl`, `make`). No GTK or WebKit system packages needed.

```bash
git clone https://github.com/lazarok09/rdown.git
cd rdown

make build     # builds embedded UI + locked release binary
make install   # installs to ~/.local/bin/rdown
```

<details>
<summary>Using <code>npm</code> instead of <code>bun</code></summary>

```bash
cd ui && npm install --ignore-scripts && npm run build && cd ..
cargo build --release --locked
mkdir -p ~/.local/bin && install -m 755 target/release/rdown ~/.local/bin/rdown
```

</details>

Make sure `~/.local/bin` is on your `PATH`, then activate the Antigravity plugin (and optionally offline TTS):

```bash
rdown plugin install
rdown tts install   # optional
rdown open
```

<details>
<summary>Uninstall</summary>

```bash
rdown stop
rdown plugin uninstall
rm -f ~/.local/bin/rdown
rm -rf ~/.config/rdown ~/.local/share/rdown
```

</details>

## Use it

```bash
rdown open                                         # mirror your active Antigravity session
rdown push docs/PLAN.md --title "Plan"             # render any local Markdown file
git log -n 10 --stat | rdown push - --title "Log"  # pipe any command output
```

Press `p` to toggle prompts, `[` to load the previous turn, `t` for the TOC, and `r` to read aloud.

## License

Licensed under the [**rdown Source-Available Reciprocal Commercial License v1.0**](./LICENSE).

- **Personal / non-commercial use**: Free to use, modify, and share with credit.
- **Commercial use**: Permitted **only if** your company:
  1. **Open-sources any updates/modifications** made to `rdown` under this same license;
  2. **Credits `lazarok09` and links to** `https://github.com/lazarok09/rdown`; and
  3. **Emails `lazarok09@gmail.com`** (*"rdown Commercial Usage Notice"*) confirming your company is using `rdown` (with a link to your public updates repo, if modified).

Need a private closed-source commercial license? Contact `lazarok09@gmail.com`.
