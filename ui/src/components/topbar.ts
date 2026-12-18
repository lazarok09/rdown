import type { SessionSummary, SkillPathStatus } from "../api";

export interface TopbarProps {
  connected: boolean;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  showPrompts: boolean;
  showToc: boolean;
  skillStatus: SkillPathStatus;
  onSelectSession: (sessionId: string) => void;
  onTogglePrompts: () => void;
  onToggleToc: () => void;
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
    if (select.value) {
      props.onSelectSession(select.value);
    }
  });
  selectWrap.appendChild(select);
  left.appendChild(selectWrap);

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
