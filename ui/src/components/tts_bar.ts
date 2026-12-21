import {
  formatDurationShort,
  formatSpeedLabel,
  TTS_MAX_SPEED,
  TTS_MIN_SPEED,
  TTS_SPEED_PRESETS,
  TTS_SPEED_STEP,
  type TtsSnapshot,
} from "../tts_player";

export interface TtsDockCallbacks {
  onTogglePlayPause: () => void;
  onStop: () => void;
  onPrevCue: () => void;
  onNextCue: () => void;
  onPrevBlock: () => void;
  onNextBlock: () => void;
  onSeekRelative: (deltaSec: number) => void;
  onSeekToFraction: (fraction: number) => void;
  onSetSpeed: (speed: number) => void;
  onNudgeSpeed: (delta: number) => void;
  onSetVoice: (voiceId: string) => void;
  onSetVolume: (volume: number) => void;
  onToggleMute: () => void;
  onToggleAutoScroll: () => void;
  onLocateActive: () => void;
  onToggleSkipCode: () => void;
}

export interface TtsDockHandle {
  update: (snap: TtsSnapshot) => void;
  closePopovers: () => void;
}

const ICONS = {
  prevBlock: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3 3.25a.75.75 0 0 1 1.5 0v9.5a.75.75 0 0 1-1.5 0v-9.5Zm9.67.14a.75.75 0 0 1 .33.61v8a.75.75 0 0 1-1.2.6L6.47 8.6a.75.75 0 0 1 0-1.2L11.8 3.4a.75.75 0 0 1 .87-.01Z"/></svg>`,
  nextBlock: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.5 3.25a.75.75 0 0 1 1.5 0v9.5a.75.75 0 0 1-1.5 0v-9.5Zm-8.17.14a.75.75 0 0 1 .87.01l5.33 4a.75.75 0 0 1 0 1.2l-5.33 4A.75.75 0 0 1 3 12V4a.75.75 0 0 1 .33-.61Z"/></svg>`,
  prevSentence: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M10.53 3.47a.75.75 0 0 1 0 1.06L7.06 8l3.47 3.47a.75.75 0 1 1-1.06 1.06l-4-4a.75.75 0 0 1 0-1.06l4-4a.75.75 0 0 1 1.06 0Z"/></svg>`,
  nextSentence: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.47 3.47a.75.75 0 0 1 1.06 0l4 4a.75.75 0 0 1 0 1.06l-4 4a.75.75 0 0 1-1.06-1.06L8.94 8 5.47 4.53a.75.75 0 0 1 0-1.06Z"/></svg>`,
  play: `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.2 2.86a.75.75 0 0 1 .78.04l7.5 4.5a.75.75 0 0 1 0 1.28l-7.5 4.5A.75.75 0 0 1 3.85 12.5v-9a.75.75 0 0 1 .35-.64Z"/></svg>`,
  pause: `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.75" width="3.2" height="10.5" rx="1"/><rect x="9.3" y="2.75" width="3.2" height="10.5" rx="1"/></svg>`,
  loading: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke-opacity="0.25"/><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke-linecap="round"/></svg>`,
  volHigh: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.56 2.22a.75.75 0 0 1 .44.68v10.2a.75.75 0 0 1-1.24.57L3.7 11H1.75A.75.75 0 0 1 1 10.25v-4.5A.75.75 0 0 1 1.75 5H3.7l3.06-2.67a.75.75 0 0 1 .8-.11Zm2.63 2.5a.75.75 0 0 1 1.06.03 4.75 4.75 0 0 1 0 6.5.75.75 0 1 1-1.09-1.03 3.25 3.25 0 0 0 0-4.44.75.75 0 0 1 .03-1.06Zm2.22-2.16a.75.75 0 0 1 1.06.04 7.75 7.75 0 0 1 0 10.8.75.75 0 1 1-1.1-1.02 6.25 6.25 0 0 0 0-8.76.75.75 0 0 1 .04-1.06Z"/></svg>`,
  volLow: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.56 2.22a.75.75 0 0 1 .44.68v10.2a.75.75 0 0 1-1.24.57L3.7 11H1.75A.75.75 0 0 1 1 10.25v-4.5A.75.75 0 0 1 1.75 5H3.7l3.06-2.67a.75.75 0 0 1 .8-.11Zm2.63 2.5a.75.75 0 0 1 1.06.03 4.75 4.75 0 0 1 0 6.5.75.75 0 1 1-1.09-1.03 3.25 3.25 0 0 0 0-4.44.75.75 0 0 1 .03-1.06Z"/></svg>`,
  volMuted: `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.56 2.22a.75.75 0 0 1 .44.68v10.2a.75.75 0 0 1-1.24.57L3.7 11H1.75A.75.75 0 0 1 1 10.25v-4.5A.75.75 0 0 1 1.75 5H3.7l3.06-2.67a.75.75 0 0 1 .8-.11Zm2.97 3.25a.75.75 0 0 1 1.06 0L12.75 6.63l1.16-1.16a.75.75 0 1 1 1.06 1.06L13.81 7.7l1.16 1.16a.75.75 0 1 1-1.06 1.06l-1.16-1.16-1.16 1.16a.75.75 0 0 1-1.06-1.06l1.16-1.16-1.16-1.16a.75.75 0 0 1 0-1.06Z"/></svg>`,
  locate: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="4.2"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" stroke-linecap="round"/></svg>`,
  close: `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 1 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 1 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 0 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"/></svg>`,
};

/**
 * Stateful, zero-flicker Read Aloud transport dock inspired by modern screen readers
 * (Speechify, Edge Read Aloud, VoiceOver/NVDA).
 * Mounts its DOM once and applies surgical updates on every audio tick so sliders,
 * scrubbers, and voice dropdowns stay smooth and uninterrupted while audio plays.
 */
export function createTtsDock(
  container: HTMLElement,
  cb: TtsDockCallbacks
): TtsDockHandle {
  container.className = "tts-dock-host";
  container.innerHTML = `
    <section class="tts-dock" role="region" aria-label="Read Aloud controls">
      <div
        class="tts-scrubber"
        role="slider"
        tabindex="0"
        aria-label="Reading progress"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow="0"
        title="Click or drag to jump anywhere in the reading queue"
      >
        <div class="tts-scrubber-track">
          <div class="tts-scrubber-fill"></div>
          <div class="tts-scrubber-thumb"></div>
        </div>
      </div>

      <div class="tts-dock-caption-row">
        <div class="tts-caption-left">
          <span class="tts-state-badge" data-role="state-badge">
            <span class="tts-eq" aria-hidden="true"><i></i><i></i><i></i></span>
            <span data-role="state-text">PLAYING</span>
          </span>
          <span class="tts-source-chip" data-role="source-chip">P</span>
          <button
            type="button"
            class="tts-caption-text"
            data-role="caption-text"
            title="Click to scroll to the currently spoken paragraph"
          ></button>
        </div>
        <div class="tts-caption-right mono">
          <span class="tts-pos-counter" data-role="pos-counter">0/0</span>
          <span class="tts-meta-sep" aria-hidden="true">·</span>
          <span class="tts-time-readout" data-role="time-readout">0:00</span>
        </div>
      </div>

      <div class="tts-dock-controls-row">
        <div class="tts-transport-group" role="group" aria-label="Playback navigation">
          <button type="button" class="tts-ctrl-btn" data-action="prev-block" title="Previous paragraph / heading (Shift+←)" aria-label="Previous paragraph">${ICONS.prevBlock}</button>
          <button type="button" class="tts-ctrl-btn" data-action="prev-cue" title="Previous sentence (←)" aria-label="Previous sentence">${ICONS.prevSentence}</button>
          <button type="button" class="tts-ctrl-btn tts-skip-sec-btn mono" data-action="rew-5" title="Rewind 5 seconds (j)" aria-label="Rewind 5 seconds">-5s</button>
          <button type="button" class="tts-play-btn" data-action="toggle-play" title="Pause / Resume (Space or r)" aria-label="Pause reading">${ICONS.pause}</button>
          <button type="button" class="tts-ctrl-btn tts-skip-sec-btn mono" data-action="fwd-5" title="Forward 5 seconds (l)" aria-label="Forward 5 seconds">+5s</button>
          <button type="button" class="tts-ctrl-btn" data-action="next-cue" title="Next sentence (→)" aria-label="Next sentence">${ICONS.nextSentence}</button>
          <button type="button" class="tts-ctrl-btn" data-action="next-block" title="Next paragraph / heading (Shift+→)" aria-label="Next paragraph">${ICONS.nextBlock}</button>
        </div>

        <span class="tts-dock-divider" aria-hidden="true"></span>

        <div class="tts-speed-group" role="group" aria-label="Speech speed">
          <button type="button" class="tts-ctrl-btn tts-speed-step mono" data-action="speed-down" title="Slower (-0.1×, shortcut: -)" aria-label="Decrease speed">−</button>
          <div class="tts-speed-popover-wrap">
            <button
              type="button"
              class="tts-speed-pill mono"
              data-action="toggle-speed-popover"
              aria-haspopup="true"
              aria-expanded="false"
              title="Adjust speech speed in real time (0.5× – 2.5×)"
            >1.0×</button>
            <div class="tts-speed-popover" data-role="speed-popover" hidden>
              <div class="tts-speed-popover-head">
                <span class="tts-speed-popover-title">SPEECH RATE</span>
                <span class="tts-speed-popover-val mono" data-role="speed-popover-val">1.0×</span>
              </div>
              <input
                type="range"
                class="tts-speed-slider"
                data-role="speed-slider"
                min="${TTS_MIN_SPEED}"
                max="${TTS_MAX_SPEED}"
                step="${TTS_SPEED_STEP}"
                value="1"
                aria-label="Speech speed multiplier"
              />
              <div class="tts-speed-presets" data-role="speed-presets">
                ${TTS_SPEED_PRESETS.map(
                  (preset) =>
                    `<button type="button" class="tts-preset-chip mono" data-speed-preset="${preset}">${formatSpeedLabel(preset)}</button>`
                ).join("")}
              </div>
            </div>
          </div>
          <button type="button" class="tts-ctrl-btn tts-speed-step mono" data-action="speed-up" title="Faster (+0.1×, shortcut: =)" aria-label="Increase speed">+</button>
        </div>

        <span class="tts-dock-divider" aria-hidden="true"></span>

        <div class="tts-aux-group">
          <select
            class="tts-voice-select"
            data-role="voice-select"
            aria-label="Narrator voice"
            title="Switch Pocket TTS voice on the fly"
          ></select>

          <div class="tts-volume-group" role="group" aria-label="Audio volume">
            <button type="button" class="tts-ctrl-btn" data-action="toggle-mute" title="Mute / Unmute (m)" aria-label="Toggle mute">${ICONS.volHigh}</button>
            <input
              type="range"
              class="tts-volume-slider"
              data-role="volume-slider"
              min="0"
              max="1"
              step="0.05"
              value="1"
              aria-label="Volume"
              title="Volume"
            />
          </div>

          <button type="button" class="tts-toggle-pill" data-action="toggle-autoscroll" title="Automatically scroll the page to follow the active paragraph" aria-pressed="true">Follow</button>
          <button type="button" class="tts-ctrl-btn" data-action="locate" title="Jump viewport to the currently spoken paragraph" aria-label="Locate active paragraph">${ICONS.locate}</button>
          <button type="button" class="tts-toggle-pill hide-compact" data-action="toggle-skip-code" title="Skip fenced code blocks when reading documents" aria-pressed="true">Skip Code</button>
          <button type="button" class="tts-ctrl-btn tts-close-btn" data-action="stop" title="Stop reading and close controls (Esc)" aria-label="Stop and close">${ICONS.close}</button>
        </div>
      </div>
    </section>
  `;

  const dockEl = container.querySelector<HTMLElement>(".tts-dock")!;
  const scrubberEl = container.querySelector<HTMLElement>(".tts-scrubber")!;
  const scrubberFill = container.querySelector<HTMLElement>(".tts-scrubber-fill")!;
  const scrubberThumb = container.querySelector<HTMLElement>(".tts-scrubber-thumb")!;
  const stateBadge = container.querySelector<HTMLElement>('[data-role="state-badge"]')!;
  const stateText = container.querySelector<HTMLElement>('[data-role="state-text"]')!;
  const sourceChip = container.querySelector<HTMLElement>('[data-role="source-chip"]')!;
  const captionBtn = container.querySelector<HTMLButtonElement>('[data-role="caption-text"]')!;
  const posCounter = container.querySelector<HTMLElement>('[data-role="pos-counter"]')!;
  const timeReadout = container.querySelector<HTMLElement>('[data-role="time-readout"]')!;

  const prevBlockBtn = container.querySelector<HTMLButtonElement>('[data-action="prev-block"]')!;
  const prevCueBtn = container.querySelector<HTMLButtonElement>('[data-action="prev-cue"]')!;
  const rewBtn = container.querySelector<HTMLButtonElement>('[data-action="rew-5"]')!;
  const playBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-play"]')!;
  const fwdBtn = container.querySelector<HTMLButtonElement>('[data-action="fwd-5"]')!;
  const nextCueBtn = container.querySelector<HTMLButtonElement>('[data-action="next-cue"]')!;
  const nextBlockBtn = container.querySelector<HTMLButtonElement>('[data-action="next-block"]')!;

  const speedDownBtn = container.querySelector<HTMLButtonElement>('[data-action="speed-down"]')!;
  const speedUpBtn = container.querySelector<HTMLButtonElement>('[data-action="speed-up"]')!;
  const speedPillBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-speed-popover"]')!;
  const speedPopover = container.querySelector<HTMLElement>('[data-role="speed-popover"]')!;
  const speedPopoverVal = container.querySelector<HTMLElement>('[data-role="speed-popover-val"]')!;
  const speedSlider = container.querySelector<HTMLInputElement>('[data-role="speed-slider"]')!;
  const speedPresetBtns = Array.from(
    container.querySelectorAll<HTMLButtonElement>("[data-speed-preset]")
  );

  const voiceSelect = container.querySelector<HTMLSelectElement>('[data-role="voice-select"]')!;
  const muteBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-mute"]')!;
  const volumeSlider = container.querySelector<HTMLInputElement>('[data-role="volume-slider"]')!;
  const autoScrollBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-autoscroll"]')!;
  const locateBtn = container.querySelector<HTMLButtonElement>('[data-action="locate"]')!;
  const skipCodeBtn = container.querySelector<HTMLButtonElement>('[data-action="toggle-skip-code"]')!;
  const stopBtn = container.querySelector<HTMLButtonElement>('[data-action="stop"]')!;

  let speedPopoverOpen = false;
  let draggingScrubber = false;
  let draggingSpeed = false;
  let draggingVolume = false;
  let renderedVoiceKey = "";
  let lastSnap: TtsSnapshot | null = null;

  // Prevent non-input buttons inside the dock from stealing/clearing reader text selection.
  dockEl.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "SELECT" ||
        target.tagName === "OPTION")
    ) {
      return;
    }
    ev.preventDefault();
  });

  const setSpeedPopoverOpen = (open: boolean) => {
    speedPopoverOpen = open;
    speedPopover.hidden = !open;
    speedPillBtn.setAttribute("aria-expanded", open ? "true" : "false");
    speedPillBtn.classList.toggle("is-open", open);
  };

  // Close speed popover when clicking outside it.
  document.addEventListener("pointerdown", (ev) => {
    if (!speedPopoverOpen) return;
    const target = ev.target as Node | null;
    if (target && (speedPopover.contains(target) || speedPillBtn.contains(target))) {
      return;
    }
    setSpeedPopoverOpen(false);
  });

  // Wire scrubber drag & click
  const fractionFromPointer = (clientX: number): number => {
    const rect = scrubberEl.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const paintProgress = (frac: number) => {
    const pct = Math.max(0, Math.min(100, frac * 100));
    scrubberFill.style.width = `${pct.toFixed(2)}%`;
    scrubberThumb.style.left = `${pct.toFixed(2)}%`;
    scrubberEl.setAttribute("aria-valuenow", String(Math.round(pct)));
  };

  scrubberEl.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    draggingScrubber = true;
    scrubberEl.classList.add("is-dragging");
    scrubberEl.setPointerCapture?.(ev.pointerId);
    const frac = fractionFromPointer(ev.clientX);
    paintProgress(frac);
  });

  scrubberEl.addEventListener("pointermove", (ev) => {
    if (!draggingScrubber) return;
    paintProgress(fractionFromPointer(ev.clientX));
  });

  const commitScrub = (ev: PointerEvent) => {
    if (!draggingScrubber) return;
    draggingScrubber = false;
    scrubberEl.classList.remove("is-dragging");
    const frac = fractionFromPointer(ev.clientX);
    paintProgress(frac);
    cb.onSeekToFraction(frac);
  };

  scrubberEl.addEventListener("pointerup", commitScrub);
  scrubberEl.addEventListener("pointercancel", () => {
    draggingScrubber = false;
    scrubberEl.classList.remove("is-dragging");
  });

  scrubberEl.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      cb.onPrevCue();
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      cb.onNextCue();
    } else if (ev.key === "Home") {
      ev.preventDefault();
      cb.onSeekToFraction(0);
    } else if (ev.key === "End") {
      ev.preventDefault();
      cb.onSeekToFraction(1);
    }
  });

  // Wire buttons
  captionBtn.addEventListener("click", cb.onLocateActive);
  prevBlockBtn.addEventListener("click", cb.onPrevBlock);
  prevCueBtn.addEventListener("click", cb.onPrevCue);
  rewBtn.addEventListener("click", () => cb.onSeekRelative(-5));
  playBtn.addEventListener("click", cb.onTogglePlayPause);
  fwdBtn.addEventListener("click", () => cb.onSeekRelative(5));
  nextCueBtn.addEventListener("click", cb.onNextCue);
  nextBlockBtn.addEventListener("click", cb.onNextBlock);

  speedDownBtn.addEventListener("click", () => cb.onNudgeSpeed(-0.1));
  speedUpBtn.addEventListener("click", () => cb.onNudgeSpeed(0.1));
  speedPillBtn.addEventListener("click", () => {
    setSpeedPopoverOpen(!speedPopoverOpen);
  });

  speedSlider.addEventListener("pointerdown", () => {
    draggingSpeed = true;
  });
  speedSlider.addEventListener("pointerup", () => {
    draggingSpeed = false;
  });
  speedSlider.addEventListener("input", () => {
    const val = parseFloat(speedSlider.value);
    if (Number.isFinite(val)) {
      const label = formatSpeedLabel(val);
      speedPillBtn.textContent = label;
      speedPopoverVal.textContent = label;
      cb.onSetSpeed(val);
    }
  });
  speedSlider.addEventListener("change", () => {
    draggingSpeed = false;
  });

  for (const chip of speedPresetBtns) {
    chip.addEventListener("click", () => {
      const val = parseFloat(chip.dataset.speedPreset || "1");
      if (Number.isFinite(val)) {
        cb.onSetSpeed(val);
      }
    });
  }

  voiceSelect.addEventListener("change", () => {
    voiceSelect.blur();
    if (voiceSelect.value) {
      cb.onSetVoice(voiceSelect.value);
    }
  });

  muteBtn.addEventListener("click", cb.onToggleMute);
  volumeSlider.addEventListener("pointerdown", () => {
    draggingVolume = true;
  });
  volumeSlider.addEventListener("pointerup", () => {
    draggingVolume = false;
  });
  volumeSlider.addEventListener("input", () => {
    const val = parseFloat(volumeSlider.value);
    if (Number.isFinite(val)) {
      cb.onSetVolume(val);
    }
  });
  volumeSlider.addEventListener("change", () => {
    draggingVolume = false;
  });

  autoScrollBtn.addEventListener("click", cb.onToggleAutoScroll);
  locateBtn.addEventListener("click", cb.onLocateActive);
  skipCodeBtn.addEventListener("click", cb.onToggleSkipCode);
  stopBtn.addEventListener("click", () => {
    setSpeedPopoverOpen(false);
    cb.onStop();
  });

  const syncVoiceOptions = (snap: TtsSnapshot) => {
    const nextKey = snap.voices.map((v) => `${v.id}:${v.name}`).join("|");
    if (nextKey !== renderedVoiceKey) {
      renderedVoiceKey = nextKey;
      voiceSelect.innerHTML = "";
      for (const v of snap.voices) {
        const opt = document.createElement("option");
        opt.value = v.id;
        opt.textContent = v.name;
        opt.title = `${v.name} (${v.gender}) — ${v.description}`;
        voiceSelect.appendChild(opt);
      }
    }
    if (document.activeElement !== voiceSelect && voiceSelect.value !== snap.voice) {
      voiceSelect.value = snap.voice;
    }
  };

  const update = (snap: TtsSnapshot) => {
    lastSnap = snap;
    const visible = snap.dockOpen && snap.status !== "idle";
    container.classList.toggle("is-visible", visible);
    if (!visible) {
      setSpeedPopoverOpen(false);
      return;
    }

    dockEl.dataset.status = snap.status;

    // Progress bar
    if (!draggingScrubber) {
      paintProgress(snap.progress);
    }

    // Status pill & live caption
    stateBadge.className = `tts-state-badge is-${snap.status}`;
    if (snap.status === "loading") {
      stateText.textContent = "BUFFERING";
    } else if (snap.status === "paused") {
      stateText.textContent = "PAUSED";
    } else if (snap.status === "error") {
      stateText.textContent = "ERROR";
    } else {
      stateText.textContent = "SPEAKING";
    }

    if (snap.sourceMode === "selection") {
      sourceChip.textContent = "SELECTION";
      sourceChip.className = "tts-source-chip is-selection";
    } else {
      sourceChip.textContent = snap.currentTag || "DOC";
      sourceChip.className = "tts-source-chip";
    }

    captionBtn.textContent =
      snap.currentText || (snap.status === "loading" ? "Synthesizing speech…" : "");

    posCounter.textContent = `${snap.cueIndex + 1}/${Math.max(1, snap.cueCount)}`;
    const elapsedStr = formatDurationShort(snap.cueCurrentTime);
    const remStr = formatDurationShort(snap.estimatedRemainingSec);
    timeReadout.textContent = `${elapsedStr} · ~${remStr} left`;

    // Play/Pause primary button
    if (snap.status === "loading") {
      playBtn.innerHTML = ICONS.loading;
      playBtn.className = "tts-play-btn is-loading";
      playBtn.title = "Pause buffering (Space or r)";
      playBtn.setAttribute("aria-label", "Pause buffering");
    } else if (snap.status === "playing") {
      playBtn.innerHTML = ICONS.pause;
      playBtn.className = "tts-play-btn is-playing";
      playBtn.title = "Pause reading (Space or r)";
      playBtn.setAttribute("aria-label", "Pause reading");
    } else {
      playBtn.innerHTML = ICONS.play;
      playBtn.className = "tts-play-btn is-paused";
      playBtn.title = "Resume from where you stopped (Space or r)";
      playBtn.setAttribute("aria-label", "Resume reading");
    }

    prevBlockBtn.disabled = !snap.canPrevBlock;
    nextBlockBtn.disabled = !snap.canNextBlock;
    prevCueBtn.disabled = !snap.canPrevCue;
    nextCueBtn.disabled = !snap.canNextCue;
    rewBtn.disabled = snap.cueCount === 0;
    fwdBtn.disabled = snap.cueCount === 0;

    // Speed controls
    const speedLabel = formatSpeedLabel(snap.speed);
    speedPillBtn.textContent = speedLabel;
    speedPopoverVal.textContent = speedLabel;
    speedDownBtn.disabled = snap.speed <= TTS_MIN_SPEED + 0.001;
    speedUpBtn.disabled = snap.speed >= TTS_MAX_SPEED - 0.001;
    if (!draggingSpeed) {
      speedSlider.value = String(snap.speed);
    }
    for (const chip of speedPresetBtns) {
      const p = parseFloat(chip.dataset.speedPreset || "1");
      chip.classList.toggle("is-active", Math.abs(p - snap.speed) < 0.02);
    }

    // Voice selector
    syncVoiceOptions(snap);

    // Volume & mute
    const effVol = snap.muted ? 0 : snap.volume;
    muteBtn.innerHTML =
      snap.muted || effVol === 0
        ? ICONS.volMuted
        : effVol < 0.5
        ? ICONS.volLow
        : ICONS.volHigh;
    muteBtn.classList.toggle("is-muted", snap.muted || effVol === 0);
    if (!draggingVolume) {
      volumeSlider.value = String(snap.muted ? 0 : snap.volume);
    }

    // Screen-reader mode toggles
    autoScrollBtn.classList.toggle("is-active", snap.autoScroll);
    autoScrollBtn.setAttribute("aria-pressed", snap.autoScroll ? "true" : "false");
    locateBtn.disabled = snap.sourceMode === "selection" && !lastSnap;
    skipCodeBtn.classList.toggle("is-active", snap.skipCodeBlocks);
    skipCodeBtn.setAttribute("aria-pressed", snap.skipCodeBlocks ? "true" : "false");
  };

  return {
    update,
    closePopovers: () => setSpeedPopoverOpen(false),
  };
}
