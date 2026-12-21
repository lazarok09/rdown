import type { SessionSummary, SkillPathStatus } from "../api";
import type { TtsStatus } from "../tts_player";

export interface TopbarProps {
  connected: boolean;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  followActiveSession: boolean;
  followPaused: boolean;
  showPrompts: boolean;
  showToc: boolean;
  ttsStatus: TtsStatus;
  ttsError: string | null;
  skillStatus: SkillPathStatus;
  onSelectSession: (sessionId: string) => void;
  onToggleFollow: () => void;
  onTogglePrompts: () => void;
  onToggleToc: () => void;
  onReadAloudMouseDown?: () => void;
  onReadAloud: () => void;
  onOpenSettings: () => void;
}

export function renderTopbar(container: HTMLElement, props: TopbarProps): void {
  container.innerHTML = "";

  const left = document.createElement("div");
  left.className = "topbar-left";

  const brand = document.createElement("div");
  brand.className = "brand-badge";
  brand.innerHTML = `<img src="/icon.svg" class="brand-icon" alt="" width="16" height="16" /><span>RDOWN</span>`;
  left.appendChild(brand);

  const livePill = document.createElement("div");
  livePill.className = props.connected ? "live-pill is-live" : "live-pill is-offline";
  livePill.innerHTML = `<span class="live-dot"></span><span>${props.connected ? "LIVE" : "RECONNECTING"}</span>`;
  left.appendChild(livePill);

  const selectWrap = document.createElement("div");
  selectWrap.className = "session-select-wrap";
  const select = document.createElement("select");
  select.className = "session-select";
  select.setAttribute("aria-label", "Select session");

  if (props.sessions.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No Antigravity sessions found";
    select.appendChild(opt);
  } else {
    for (const s of props.sessions) {
      const opt = document.createElement("option");
      opt.value = s.id;
      const prefix = s.status === "active" ? "● " : "";
      const turns = s.interaction_count > 0 ? ` (${s.interaction_count}t)` : "";
      opt.textContent = `${prefix}${s.title}${turns}`;
      if (s.id === props.activeSessionId) {
        opt.selected = true;
      }
      select.appendChild(opt);
    }
  }

  select.addEventListener("change", () => {
    select.blur();
    if (select.value) {
      props.onSelectSession(select.value);
    }
  });
  select.addEventListener("wheel", (ev) => {
    // Prevent mouse-wheel scrolling over the dropdown from accidentally switching sessions.
    if (document.activeElement === select) {
      ev.preventDefault();
      select.blur();
    }
  }, { passive: false });
  selectWrap.appendChild(select);
  left.appendChild(selectWrap);

  if (props.followActiveSession) {
    const followBtn = document.createElement("button");
    followBtn.type = "button";
    followBtn.className = props.followPaused
      ? "instrument-pill follow-pill is-amber"
      : "instrument-pill follow-pill is-cyan";
    followBtn.title = props.followPaused
      ? "Auto-switch paused (pinned to current session). New Antigravity sessions still update the list. Click to resume auto-follow."
      : "Auto-follow active on Antigravity hooks. Switching sessions manually pauses auto-switch. Click to pin current session.";
    followBtn.innerHTML = props.followPaused
      ? `<span>PINNED</span>`
      : `<span>AUTO</span>`;
    followBtn.addEventListener("click", props.onToggleFollow);
    left.appendChild(followBtn);
  }

  const right = document.createElement("div");
  right.className = "topbar-right";

  // Prompts On/Off pill
  const promptsBtn = document.createElement("button");
  promptsBtn.type = "button";
  promptsBtn.className = props.showPrompts ? "instrument-pill is-active" : "instrument-pill";
  promptsBtn.title = "Toggle user prompts visibility (shortcut: p)";
  promptsBtn.innerHTML = `<span>PROMPTS: <strong>${props.showPrompts ? "ON" : "OFF"}</strong></span><kbd class="keycap">p</kbd>`;
  promptsBtn.addEventListener("click", props.onTogglePrompts);
  right.appendChild(promptsBtn);

  // Skill status pill
  const skillBtn = document.createElement("button");
  skillBtn.type = "button";
  let skillLabel = "BUILT-IN";
  let skillClass = "instrument-pill skill-pill";
  if (props.skillStatus.status === "found") {
    skillLabel = props.skillStatus.display_name;
    skillClass += " is-amber";
  } else if (props.skillStatus.status === "not_found") {
    skillLabel = "MISSING";
    skillClass += " is-error";
  }
  skillBtn.className = skillClass;
  skillBtn.title = "Configure linked SKILL.md for 1-click Refine";
  skillBtn.innerHTML = `<span>SKILL: <strong>${escapeText(skillLabel)}</strong></span>`;
  skillBtn.addEventListener("click", props.onOpenSettings);
  right.appendChild(skillBtn);

  // TOC toggle
  const tocBtn = document.createElement("button");
  tocBtn.type = "button";
  tocBtn.className = props.showToc ? "instrument-pill is-cyan" : "instrument-pill";
  tocBtn.title = "Toggle Table of Contents rail (shortcut: t)";
  tocBtn.innerHTML = `<span>TOC</span><kbd class="keycap">t</kbd>`;
  tocBtn.addEventListener("click", props.onToggleToc);
  right.appendChild(tocBtn);

  // Read Aloud: precision status pill top-right (same instrument-pill system)
  const ttsBtn = document.createElement("button");
  ttsBtn.type = "button";
  const ttsPlaying = props.ttsStatus === "playing";
  const ttsLoading = props.ttsStatus === "loading";
  const ttsPaused = props.ttsStatus === "paused";
  const ttsActive = ttsPlaying || ttsLoading || ttsPaused;
  ttsBtn.className = [
    "instrument-pill icon-pill tts-pill",
    ttsPlaying || ttsLoading ? "is-active" : "",
    ttsPaused ? "is-amber" : "",
    ttsLoading ? "is-loading" : "",
    props.ttsStatus === "error" ? "is-error" : "",
  ]
    .filter(Boolean)
    .join(" ");
  ttsBtn.title = ttsPlaying
    ? "Pause reading aloud (or read new selection) · shortcut: r"
    : ttsLoading
    ? "Buffering speech… click to pause · shortcut: r"
    : ttsPaused
    ? "Resume reading aloud from where you stopped (or read new selection) · shortcut: r"
    : props.ttsStatus === "error" && props.ttsError
    ? props.ttsError
    : "Read aloud selected text or visible turns · shortcut: r";
  ttsBtn.setAttribute(
    "aria-label",
    ttsPlaying
      ? "Pause reading aloud"
      : ttsPaused
      ? "Resume reading aloud"
      : "Read aloud"
  );
  ttsBtn.setAttribute("aria-pressed", ttsActive ? "true" : "false");
  ttsBtn.innerHTML = ttsPlaying
    ? `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3" width="3.2" height="10" rx="1"/><rect x="9.3" y="3" width="3.2" height="10" rx="1"/></svg>`
    : ttsPaused
    ? `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.2 2.86a.75.75 0 0 1 .78.04l7.5 4.5a.75.75 0 0 1 0 1.28l-7.5 4.5A.75.75 0 0 1 3.85 12.5v-9a.75.75 0 0 1 .35-.64Z"/></svg>`
    : `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.56 2.22a.75.75 0 0 1 .44.68v10.2a.75.75 0 0 1-1.24.57L3.7 11H1.75A.75.75 0 0 1 1 10.25v-4.5A.75.75 0 0 1 1.75 5H3.7l3.06-2.67a.75.75 0 0 1 .8-.11Zm2.63 2.5a.75.75 0 0 1 1.06.03 4.75 4.75 0 0 1 0 6.5.75.75 0 1 1-1.09-1.03 3.25 3.25 0 0 0 0-4.44.75.75 0 0 1 .03-1.06Zm2.22-2.16a.75.75 0 0 1 1.06.04 7.75 7.75 0 0 1 0 10.8.75.75 0 1 1-1.1-1.02 6.25 6.25 0 0 0 0-8.76.75.75 0 0 1 .04-1.06Z"/></svg>`;
  ttsBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    props.onReadAloudMouseDown?.();
  });
  ttsBtn.addEventListener("click", props.onReadAloud);
  right.appendChild(ttsBtn);

  // Settings trigger
  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "instrument-pill icon-pill";
  settingsBtn.title = "Settings";
  settingsBtn.innerHTML = `<span>⚙</span><span class="hide-narrow">Settings</span>`;
  settingsBtn.addEventListener("click", props.onOpenSettings);
  right.appendChild(settingsBtn);

  container.appendChild(left);
  container.appendChild(right);
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
