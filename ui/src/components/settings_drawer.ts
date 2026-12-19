import type { ConfigResponse, RdownConfig, TtsVoice } from "../api";
import { FALLBACK_VOICES } from "../tts_player";

export interface SettingsDrawerProps {
  open: boolean;
  configResp: ConfigResponse | null;
  ttsVoices: TtsVoice[];
  saving: boolean;
  saveError: string | null;
  onClose: () => void;
  onSave: (nextConfig: RdownConfig) => void;
}

const MODEL_PRESETS = [
  { value: "", label: "CLI Default (inherit agy config)" },
  { value: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low — Fast)" },
  { value: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
  { value: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
  { value: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  { value: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)" },
];

export function renderSettingsDrawer(
  container: HTMLElement,
  props: SettingsDrawerProps
): void {
  container.innerHTML = "";
  container.className = props.open
    ? "settings-backdrop is-open"
    : "settings-backdrop";

  if (!props.open || !props.configResp) {
    return;
  }

  const cfg = { ...props.configResp.config };
  const status = props.configResp.skill_path_status;

  container.onclick = (ev) => {
    if (ev.target === container) {
      props.onClose();
    }
  };

  const drawer = document.createElement("aside");
  drawer.className = "settings-drawer";
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "rdown Settings");

  const header = document.createElement("div");
  header.className = "settings-header";
  header.innerHTML = `
    <div>
      <div class="settings-kicker">CONFIGURATION</div>
      <h2 class="settings-title">rdown Settings</h2>
    </div>
    <button type="button" class="refine-close-btn" title="Close (Esc)">✕</button>
  `;
  header.querySelector("button")?.addEventListener("click", props.onClose);
  drawer.appendChild(header);

  const form = document.createElement("form");
  form.className = "settings-form";

  // 1. Linked SKILL.md Path
  const skillBadgeHtml =
    status.status === "found"
      ? `<span class="skill-status is-found">✓ Found: ${escapeHtml(status.display_name)}</span>`
      : status.status === "not_found"
      ? `<span class="skill-status is-missing">✗ File not found</span>`
      : `<span class="skill-status is-default">Using built-in readability prompt</span>`;

  const skillGroup = document.createElement("div");
  skillGroup.className = "field-group";
  skillGroup.innerHTML = `
    <div class="field-label-row">
      <label class="field-label" for="cfg-skill-path">Linked SKILL.md Path (1-click Refine)</label>
      ${skillBadgeHtml}
    </div>
    <input
      id="cfg-skill-path"
      type="text"
      class="field-input mono"
      placeholder="~/.gemini/config/plugins/rdown/skills/rdown-readability/SKILL.md"
      value="${escapeAttr(cfg.refine_skill_path)}"
    />
    <p class="field-help">Leave empty to use the built-in readability prompt. Supports <code>~/</code> paths and strips YAML frontmatter automatically.</p>
  `;
  form.appendChild(skillGroup);

  // 2. Refine Model
  const modelGroup = document.createElement("div");
  modelGroup.className = "field-group";
  const hasPreset = MODEL_PRESETS.some((p) => p.value === cfg.refine_model);
  const optionsHtml = MODEL_PRESETS.map(
    (p) =>
      `<option value="${escapeAttr(p.value)}" ${
        p.value === cfg.refine_model ? "selected" : ""
      }>${escapeHtml(p.label)}</option>`
  ).join("");
  modelGroup.innerHTML = `
    <label class="field-label" for="cfg-model-preset">Refine Model (<code>agy -p --model</code>)</label>
    <select id="cfg-model-preset" class="field-select">
      ${optionsHtml}
      ${
        !hasPreset
          ? `<option value="${escapeAttr(cfg.refine_model)}" selected>Custom: ${escapeHtml(cfg.refine_model)}</option>`
          : ""
      }
    </select>
    <input
      id="cfg-model-custom"
      type="text"
      class="field-input mono"
      placeholder="Or type any agy model ID..."
      value="${escapeAttr(cfg.refine_model)}"
    />
  `;
  const presetEl = modelGroup.querySelector<HTMLSelectElement>("#cfg-model-preset")!;
  const customEl = modelGroup.querySelector<HTMLInputElement>("#cfg-model-custom")!;
  presetEl.addEventListener("change", () => {
    customEl.value = presetEl.value;
  });
  form.appendChild(modelGroup);

  // 3. Dark-only Theme Preset
  const themeGroup = document.createElement("div");
  themeGroup.className = "field-group";
  themeGroup.innerHTML = `
    <label class="field-label">Dark Theme Preset</label>
    <div class="theme-picker">
      <label class="theme-option ${cfg.theme === "obsidian" ? "is-selected" : ""}">
        <input type="radio" name="theme" value="obsidian" ${cfg.theme === "obsidian" ? "checked" : ""} />
        <span class="theme-swatch swatch-obsidian"></span>
        <span>
          <strong>Obsidian</strong>
          <small>#0b0d12 warm editorial slate</small>
        </span>
      </label>
      <label class="theme-option ${cfg.theme === "pitch" ? "is-selected" : ""}">
        <input type="radio" name="theme" value="pitch" ${cfg.theme === "pitch" ? "checked" : ""} />
        <span class="theme-swatch swatch-pitch"></span>
        <span>
          <strong>Pitch</strong>
          <small>#09090b ultra-dark OLED</small>
        </span>
      </label>
    </div>
  `;
  themeGroup.querySelectorAll<HTMLInputElement>("input[name='theme']").forEach((radio) => {
    radio.addEventListener("change", () => {
      themeGroup.querySelectorAll(".theme-option").forEach((el) => el.classList.remove("is-selected"));
      radio.closest(".theme-option")?.classList.add("is-selected");
      document.documentElement.dataset.theme = radio.value;
    });
  });
  form.appendChild(themeGroup);

  // 4. Built-in Read Aloud (Pocket TTS)
  const voices = props.ttsVoices.length > 0 ? props.ttsVoices : FALLBACK_VOICES;
  const ttsGroup = document.createElement("div");
  ttsGroup.className = "field-group";
  const voiceOptionsHtml = voices
    .map(
      (v) =>
        `<option value="${escapeAttr(v.id)}" ${
          v.id === cfg.tts_voice ? "selected" : ""
        }>${escapeHtml(v.name)} (${escapeHtml(v.gender)}) — ${escapeHtml(v.description)}</option>`
    )
    .join("");
  const currentSpeed =
    typeof cfg.tts_speed === "number" && Number.isFinite(cfg.tts_speed)
      ? cfg.tts_speed
      : 1.0;
  ttsGroup.innerHTML = `
    <div class="field-label-row">
      <label class="field-label" for="cfg-tts-voice">Read Aloud Voice (Pocket TTS · Local)</label>
      <span class="skill-status is-default">${voices.length} built-in voices</span>
    </div>
    <select id="cfg-tts-voice" class="field-select">
      ${voiceOptionsHtml}
    </select>
    <div class="tts-settings-speed-row">
      <label class="field-label" for="cfg-tts-speed">Default Speed: <strong id="cfg-tts-speed-val" class="mono">${currentSpeed.toFixed(2).replace(/\.00$/, ".0")}×</strong></label>
      <input id="cfg-tts-speed" type="range" class="tts-speed-slider" min="0.5" max="2.0" step="0.05" value="${currentSpeed}" />
    </div>
    <p class="field-help">100% local Rust synthesis via Pocket TTS (never uses browser/Edge TTS, no auto-downloads). Run <code>rdown tts install</code> once in your terminal to install SHA-256 verified weights.</p>
  `;
  const speedSlider = ttsGroup.querySelector<HTMLInputElement>("#cfg-tts-speed")!;
  const speedLabel = ttsGroup.querySelector<HTMLElement>("#cfg-tts-speed-val")!;
  speedSlider.addEventListener("input", () => {
    const val = parseFloat(speedSlider.value);
    speedLabel.textContent = `${val.toFixed(2).replace(/\.00$/, ".0")}×`;
  });
  form.appendChild(ttsGroup);

  // 5. Behavior Toggles
  const togglesGroup = document.createElement("div");
  togglesGroup.className = "field-group toggle-list";
  togglesGroup.innerHTML = `
    <label class="toggle-row">
      <input id="cfg-show-prompts" type="checkbox" ${cfg.show_prompts_by_default ? "checked" : ""} />
      <span>
        <strong>Show user prompts by default</strong>
        <small>Off by default for clean living-documentation reading</small>
      </span>
    </label>
    <label class="toggle-row">
      <input id="cfg-collapse-progress" type="checkbox" ${cfg.collapse_progress_notes ? "checked" : ""} />
      <span>
        <strong>Collapse intermediate progress notes</strong>
        <small>Fold short tool-call narration once primary output arrives</small>
      </span>
    </label>
    <label class="toggle-row">
      <input id="cfg-follow-active" type="checkbox" ${cfg.follow_active_session ? "checked" : ""} />
      <span>
        <strong>Allow auto-follow toggle (AUTO / PINNED)</strong>
        <small>Starts pinned to the default latest session so background terminals never steal focus; click PINNED in the topbar to enable live auto-follow</small>
      </span>
    </label>
    <label class="toggle-row">
      <input id="cfg-tts-skip-code" type="checkbox" ${cfg.tts_skip_code_blocks ? "checked" : ""} />
      <span>
        <strong>Skip fenced code blocks when reading aloud</strong>
        <small>Reads prose, headings, lists, and callouts without reciting raw code</small>
      </span>
    </label>
  `;
  form.appendChild(togglesGroup);

  if (props.saveError) {
    const err = document.createElement("div");
    err.className = "refine-error-banner";
    err.textContent = props.saveError;
    form.appendChild(err);
  }

  const footer = document.createElement("div");
  footer.className = "settings-footer";
  footer.innerHTML = `
    <span class="settings-path mono" title="${escapeAttr(props.configResp.config_path)}">${escapeHtml(props.configResp.config_path)}</span>
    <div class="refine-btn-group">
      <button type="button" class="btn btn-secondary" data-action="cancel">Cancel</button>
      <button type="submit" class="btn btn-primary" ${props.saving ? "disabled" : ""}>${
        props.saving ? "Saving…" : "Save Settings"
      }</button>
    </div>
  `;
  footer
    .querySelector("[data-action='cancel']")
    ?.addEventListener("click", props.onClose);
  form.appendChild(footer);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const skillInput = form.querySelector<HTMLInputElement>("#cfg-skill-path")!;
    const modelInput = form.querySelector<HTMLInputElement>("#cfg-model-custom")!;
    const selectedTheme =
      form.querySelector<HTMLInputElement>("input[name='theme']:checked")?.value ||
      "obsidian";
    const showPrompts =
      form.querySelector<HTMLInputElement>("#cfg-show-prompts")!.checked;
    const collapseProgress = form.querySelector<HTMLInputElement>(
      "#cfg-collapse-progress"
    )!.checked;
    const followActive =
      form.querySelector<HTMLInputElement>("#cfg-follow-active")!.checked;
    const ttsVoice =
      form.querySelector<HTMLSelectElement>("#cfg-tts-voice")!.value;
    const ttsSpeed = parseFloat(
      form.querySelector<HTMLInputElement>("#cfg-tts-speed")!.value
    );
    const ttsSkipCode =
      form.querySelector<HTMLInputElement>("#cfg-tts-skip-code")!.checked;

    props.onSave({
      ...cfg,
      refine_skill_path: skillInput.value.trim(),
      refine_model: modelInput.value.trim(),
      theme: selectedTheme,
      show_prompts_by_default: showPrompts,
      collapse_progress_notes: collapseProgress,
      follow_active_session: followActive,
      tts_voice: ttsVoice,
      tts_speed: Number.isFinite(ttsSpeed) ? ttsSpeed : 1.0,
      tts_skip_code_blocks: ttsSkipCode,
    });
  });

  drawer.appendChild(form);
  container.appendChild(drawer);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}
