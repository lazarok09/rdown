import type { ConfigResponse, RdownConfig, TtsVoice } from "../api";
import {
  FALLBACK_VOICES,
  formatSpeedLabel,
  TTS_MAX_SPEED,
  TTS_MIN_SPEED,
  TTS_SPEED_STEP,
} from "../tts_player";

export interface SettingsDrawerProps {
  open: boolean;
  configResp: ConfigResponse | null;
  ttsVoices: TtsVoice[];
  defaultMinWidthPx: number;
  availableWidthPx: number;
  saving: boolean;
  saveError: string | null;
  onClose: () => void;
  onPreviewReaderMaxWidth: (widthPx: number | null) => void;
  onRestoreDefaultReaderMaxWidth: () => void;
  onPreviewTtsSpeed?: (speed: number) => void;
  onPreviewTtsVoice?: (voiceId: string) => void;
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

  // Quick-jump section navigation bar
  const navSections = [
    { id: "settings-section-appearance", label: "Appearance" },
    { id: "settings-section-reading", label: "Reading" },
    { id: "settings-section-tts", label: "Read Aloud" },
    { id: "settings-section-refine", label: "AI Refine" },
  ];

  const nav = document.createElement("nav");
  nav.className = "settings-nav";
  nav.setAttribute("aria-label", "Settings sections");
  nav.innerHTML = navSections
    .map(
      (sec, idx) =>
        `<button type="button" class="settings-nav-btn ${
          idx === 0 ? "is-active" : ""
        }" data-target="${sec.id}">${escapeHtml(sec.label)}</button>`
    )
    .join("");
  drawer.appendChild(nav);

  const scrollBody = document.createElement("div");
  scrollBody.className = "settings-scroll-body";

  // Helper to build a framed settings section card
  const createSection = (opts: {
    id: string;
    title: string;
    subtitle: string;
    accent?: "primary" | "live" | "editorial";
    badgeHtml?: string;
  }): { section: HTMLElement; body: HTMLElement } => {
    const section = document.createElement("section");
    section.className = "settings-section";
    section.id = opts.id;
    if (opts.accent) {
      section.dataset.accent = opts.accent;
    }

    const secHeader = document.createElement("div");
    secHeader.className = "settings-section-header";
    secHeader.innerHTML = `
      <div class="settings-section-heading">
        <div class="settings-section-title-row">
          <span class="settings-section-dot" aria-hidden="true"></span>
          <h3 class="settings-section-title">${escapeHtml(opts.title)}</h3>
        </div>
        <p class="settings-section-subtitle">${escapeHtml(opts.subtitle)}</p>
      </div>
      ${opts.badgeHtml ? `<div class="settings-section-badge">${opts.badgeHtml}</div>` : ""}
    `;

    const body = document.createElement("div");
    body.className = "settings-section-body";

    section.appendChild(secHeader);
    section.appendChild(body);
    return { section, body };
  };

  // =========================================================================
  // Section 1: Appearance & Layout
  // =========================================================================
  const appearanceSec = createSection({
    id: "settings-section-appearance",
    title: "Appearance & Layout",
    subtitle: "Dark theme palette and reading column width",
    accent: "primary",
  });

  // 1a. Dark-only Theme Preset
  const themeGroup = document.createElement("div");
  themeGroup.className = "field-group settings-item";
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
  appearanceSec.body.appendChild(themeGroup);

  // 1b. Reading Column Width (Responsive Layout)
  const defaultMinPx = Math.max(320, Math.round(props.defaultMinWidthPx));
  const initialWidthPx =
    typeof cfg.reader_max_width_px === "number" &&
    Number.isFinite(cfg.reader_max_width_px) &&
    cfg.reader_max_width_px > defaultMinPx + 4
      ? Math.round(cfg.reader_max_width_px)
      : null;
  let selectedReaderWidthPx: number | null = initialWidthPx;

  const fullWidthTargetPx = Math.max(
    defaultMinPx + 200,
    Math.round(props.availableWidthPx)
  );
  const sliderMaxPx = Math.ceil(
    Math.max(defaultMinPx + 600, fullWidthTargetPx, initialWidthPx ?? defaultMinPx) / 10
  ) * 10;

  const widthPresets: Array<{ label: string; value: number }> = [];
  if (920 > defaultMinPx + 24) {
    widthPresets.push({ label: "Wide (920px)", value: 920 });
  }
  if (1160 > defaultMinPx + 24) {
    widthPresets.push({ label: "Extra Wide (1160px)", value: 1160 });
  }
  widthPresets.push({ label: "Full", value: fullWidthTargetPx });

  const widthGroup = document.createElement("div");
  widthGroup.className = "field-group settings-item";
  widthGroup.innerHTML = `
    <div class="field-label-row">
      <label class="field-label" for="cfg-reader-width">Reading Column Max-Width</label>
      <span id="cfg-reader-width-badge" class="skill-status ${
        selectedReaderWidthPx === null ? "is-default" : "is-found"
      }">${
        selectedReaderWidthPx === null
          ? `Default (72ch · ${defaultMinPx}px)`
          : `${selectedReaderWidthPx}px`
      }</span>
    </div>
    <input
      id="cfg-reader-width"
      type="range"
      class="tts-speed-slider"
      min="${defaultMinPx}"
      max="${sliderMaxPx}"
      step="10"
      value="${selectedReaderWidthPx ?? defaultMinPx}"
    />
    <div class="width-controls-row">
      <div class="width-presets-group">
        ${widthPresets
          .map(
            (p) =>
              `<button type="button" class="width-preset-btn" data-width-preset="${p.value}">${escapeHtml(p.label)}</button>`
          )
          .join("")}
      </div>
      <button
        type="button"
        id="cfg-reader-width-reset"
        class="btn btn-secondary width-reset-btn"
        ${selectedReaderWidthPx === null && cfg.reader_max_width_px === null ? "disabled" : ""}
      >↺ Restore Default</button>
    </div>
    <p class="field-help">Drag the left or right edge of the Markdown column (or double-click an edge) to resize anytime. Minimum width stays locked to the default <code>72ch</code> measure.</p>
  `;

  const widthSlider = widthGroup.querySelector<HTMLInputElement>("#cfg-reader-width")!;
  const widthBadge = widthGroup.querySelector<HTMLElement>("#cfg-reader-width-badge")!;
  const widthResetBtn = widthGroup.querySelector<HTMLButtonElement>(
    "#cfg-reader-width-reset"
  )!;
  const presetBtns = Array.from(
    widthGroup.querySelectorAll<HTMLButtonElement>("[data-width-preset]")
  );

  const syncWidthUi = (nextPx: number | null, savedPx: number | null) => {
    selectedReaderWidthPx = nextPx;
    widthSlider.value = String(nextPx ?? defaultMinPx);
    if (nextPx === null) {
      widthBadge.textContent = `Default (72ch · ${defaultMinPx}px)`;
      widthBadge.className = "skill-status is-default";
    } else {
      widthBadge.textContent = `${nextPx}px`;
      widthBadge.className = "skill-status is-found";
    }
    widthResetBtn.disabled = nextPx === null && savedPx === null;
    for (const btn of presetBtns) {
      const presetVal = Number(btn.dataset.widthPreset);
      btn.classList.toggle(
        "is-active",
        nextPx !== null && Math.abs(nextPx - presetVal) <= 10
      );
    }
  };

  syncWidthUi(selectedReaderWidthPx, cfg.reader_max_width_px ?? null);

  widthSlider.addEventListener("input", () => {
    const raw = Math.round(Number(widthSlider.value));
    const nextPx = raw <= defaultMinPx + 4 ? null : raw;
    syncWidthUi(nextPx, cfg.reader_max_width_px ?? null);
    props.onPreviewReaderMaxWidth(nextPx);
  });

  for (const btn of presetBtns) {
    btn.addEventListener("click", () => {
      const presetVal = Math.round(Number(btn.dataset.widthPreset));
      const clamped = Math.min(sliderMaxPx, Math.max(defaultMinPx, presetVal));
      const nextPx = clamped <= defaultMinPx + 4 ? null : clamped;
      syncWidthUi(nextPx, cfg.reader_max_width_px ?? null);
      props.onPreviewReaderMaxWidth(nextPx);
    });
  }

  widthResetBtn.addEventListener("click", () => {
    cfg.reader_max_width_px = null;
    syncWidthUi(null, null);
    props.onRestoreDefaultReaderMaxWidth();
  });

  appearanceSec.body.appendChild(widthGroup);
  scrollBody.appendChild(appearanceSec.section);

  // =========================================================================
  // Section 2: Reading & Session Behavior
  // =========================================================================
  const readingSec = createSection({
    id: "settings-section-reading",
    title: "Reading & Session",
    subtitle: "Default document visibility and live session following",
    accent: "live",
  });

  const togglesGroup = document.createElement("div");
  togglesGroup.className = "field-group toggle-list settings-item";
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
  `;
  readingSec.body.appendChild(togglesGroup);
  scrollBody.appendChild(readingSec.section);

  // =========================================================================
  // Section 3: Read Aloud (Pocket TTS)
  // =========================================================================
  const voices = props.ttsVoices.length > 0 ? props.ttsVoices : FALLBACK_VOICES;
  const ttsSec = createSection({
    id: "settings-section-tts",
    title: "Read Aloud",
    subtitle: "100% local Rust synthesis via Pocket TTS",
    accent: "primary",
    badgeHtml: `<span class="skill-status is-default">${voices.length} built-in voices</span>`,
  });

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

  const ttsVoiceGroup = document.createElement("div");
  ttsVoiceGroup.className = "field-group settings-item";
  ttsVoiceGroup.innerHTML = `
    <label class="field-label" for="cfg-tts-voice">Voice</label>
    <select id="cfg-tts-voice" class="field-select">
      ${voiceOptionsHtml}
    </select>
  `;
  const voiceSelectEl = ttsVoiceGroup.querySelector<HTMLSelectElement>("#cfg-tts-voice")!;
  voiceSelectEl.addEventListener("change", () => {
    props.onPreviewTtsVoice?.(voiceSelectEl.value);
  });
  ttsSec.body.appendChild(ttsVoiceGroup);

  const ttsSpeedGroup = document.createElement("div");
  ttsSpeedGroup.className = "field-group settings-item";
  ttsSpeedGroup.innerHTML = `
    <div class="field-label-row">
      <label class="field-label" for="cfg-tts-speed">Speech Speed (real-time)</label>
      <span id="cfg-tts-speed-val" class="skill-status is-default mono">${formatSpeedLabel(currentSpeed)}</span>
    </div>
    <input id="cfg-tts-speed" type="range" class="tts-speed-slider" min="${TTS_MIN_SPEED}" max="${TTS_MAX_SPEED}" step="${TTS_SPEED_STEP}" value="${currentSpeed}" />
  `;
  const speedSlider = ttsSpeedGroup.querySelector<HTMLInputElement>("#cfg-tts-speed")!;
  const speedLabel = ttsSpeedGroup.querySelector<HTMLElement>("#cfg-tts-speed-val")!;
  speedSlider.addEventListener("input", () => {
    const val = parseFloat(speedSlider.value);
    if (Number.isFinite(val)) {
      speedLabel.textContent = formatSpeedLabel(val);
      props.onPreviewTtsSpeed?.(val);
    }
  });
  ttsSec.body.appendChild(ttsSpeedGroup);

  const ttsOptionsGroup = document.createElement("div");
  ttsOptionsGroup.className = "field-group settings-item";
  ttsOptionsGroup.innerHTML = `
    <label class="toggle-row">
      <input id="cfg-tts-skip-code" type="checkbox" ${cfg.tts_skip_code_blocks ? "checked" : ""} />
      <span>
        <strong>Skip fenced code blocks when reading aloud</strong>
        <small>Reads prose, headings, lists, and callouts without reciting raw code</small>
      </span>
    </label>
    <p class="field-help">Never uses browser/Edge TTS and performs no auto-downloads. Run <code>rdown tts install</code> once in your terminal to install SHA-256 verified weights.</p>
  `;
  ttsSec.body.appendChild(ttsOptionsGroup);
  scrollBody.appendChild(ttsSec.section);

  // =========================================================================
  // Section 4: AI Refine
  // =========================================================================
  const skillBadgeHtml =
    status.status === "found"
      ? `<span class="skill-status is-found">✓ Found: ${escapeHtml(status.display_name)}</span>`
      : status.status === "not_found"
      ? `<span class="skill-status is-missing">✗ File not found</span>`
      : `<span class="skill-status is-default">Built-in prompt</span>`;

  const refineSec = createSection({
    id: "settings-section-refine",
    title: "AI Refine",
    subtitle: "1-click readability prompt and CLI model override",
    accent: "editorial",
    badgeHtml: skillBadgeHtml,
  });

  // 4a. Linked SKILL.md Path
  const skillGroup = document.createElement("div");
  skillGroup.className = "field-group settings-item";
  skillGroup.innerHTML = `
    <label class="field-label" for="cfg-skill-path">Linked SKILL.md Path</label>
    <input
      id="cfg-skill-path"
      type="text"
      class="field-input mono"
      placeholder="~/.gemini/config/plugins/rdown/skills/rdown-readability/SKILL.md"
      value="${escapeAttr(cfg.refine_skill_path)}"
    />
    <p class="field-help">Leave empty to use the built-in readability prompt. Supports <code>~/</code> paths and strips YAML frontmatter automatically.</p>
  `;
  refineSec.body.appendChild(skillGroup);

  // 4b. Refine Model
  const modelGroup = document.createElement("div");
  modelGroup.className = "field-group settings-item";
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
  refineSec.body.appendChild(modelGroup);
  scrollBody.appendChild(refineSec.section);

  form.appendChild(scrollBody);

  // Wire quick-jump navigation & scroll spy
  const navBtns = Array.from(
    nav.querySelectorAll<HTMLButtonElement>(".settings-nav-btn")
  );
  const sectionEls = navSections
    .map((s) => scrollBody.querySelector<HTMLElement>(`#${s.id}`))
    .filter((el): el is HTMLElement => el !== null);

  const setActiveNav = (targetId: string) => {
    for (const btn of navBtns) {
      btn.classList.toggle("is-active", btn.dataset.target === targetId);
    }
  };

  for (const btn of navBtns) {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.target;
      if (!targetId) return;
      const targetEl = scrollBody.querySelector<HTMLElement>(`#${targetId}`);
      if (!targetEl) return;
      setActiveNav(targetId);
      const top = Math.max(0, targetEl.offsetTop - 12);
      scrollBody.scrollTo({ top, behavior: "smooth" });
    });
  }

  let scrollSpyRaf = 0;
  scrollBody.addEventListener("scroll", () => {
    if (scrollSpyRaf) return;
    scrollSpyRaf = window.requestAnimationFrame(() => {
      scrollSpyRaf = 0;
      const atBottom =
        scrollBody.scrollTop + scrollBody.clientHeight >=
        scrollBody.scrollHeight - 16;
      if (atBottom && sectionEls.length > 0) {
        setActiveNav(sectionEls[sectionEls.length - 1].id);
        return;
      }
      const anchorY = scrollBody.scrollTop + 48;
      let activeId = sectionEls[0]?.id ?? "";
      for (const secEl of sectionEls) {
        if (secEl.offsetTop <= anchorY) {
          activeId = secEl.id;
        }
      }
      if (activeId) {
        setActiveNav(activeId);
      }
    });
  });

  const footer = document.createElement("div");
  footer.className = "settings-footer";
  if (props.saveError) {
    const err = document.createElement("div");
    err.className = "refine-error-banner";
    err.textContent = props.saveError;
    footer.appendChild(err);
  }
  const footerRow = document.createElement("div");
  footerRow.className = "settings-footer-row";
  footerRow.innerHTML = `
    <span class="settings-path mono" title="${escapeAttr(props.configResp.config_path)}">${escapeHtml(props.configResp.config_path)}</span>
    <div class="refine-btn-group">
      <button type="button" class="btn btn-secondary" data-action="cancel">Cancel</button>
      <button type="submit" class="btn btn-primary" ${props.saving ? "disabled" : ""}>${
        props.saving ? "Saving…" : "Save Settings"
      }</button>
    </div>
  `;
  footerRow
    .querySelector("[data-action='cancel']")
    ?.addEventListener("click", props.onClose);
  footer.appendChild(footerRow);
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
      reader_max_width_px: selectedReaderWidthPx,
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
