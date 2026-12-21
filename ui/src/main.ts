import {
  ApiClient,
  resolveAuthToken,
  type ConfigResponse,
  type Interaction,
  type RdownConfig,
  type RefineMode,
  type Section,
  type SectionView,
  type SessionSummary,
  type SkillPathStatus,
  type TocEntry,
  type WsEvent,
} from "./api";
import { renderReader, type TurnEnterDirection } from "./components/reader";
import type { RefineJobState } from "./components/refine_popover";
import {
  getReaderSelection,
  HIDDEN_SELECTION,
  readSelectionAnchor,
  renderSelectionSpeaker,
  type ReaderSelectionInfo,
  type SelectionAnchor,
} from "./components/selection_tts";
import { renderSettingsDrawer } from "./components/settings_drawer";
import { renderToc } from "./components/toc";
import { renderTopbar } from "./components/topbar";
import { createTtsDock, type TtsDockHandle } from "./components/tts_bar";
import { enhanceRenderedMarkdown, renderMarkdownHtml } from "./markdown";
import {
  applyReaderMaxWidth,
  attachReaderWidthResizer,
  measureAvailableWidthPx,
  measureDefaultMinWidthPx,
  normalizeReaderWidthPx,
  readCachedReaderMaxWidthPx,
  writeCachedReaderMaxWidthPx,
  type ReaderWidthResizerHandle,
} from "./reader_width";
import {
  cuesFromSelection,
  cuesFromVisibleTurns,
  TtsPlayer,
  type TtsSnapshot,
} from "./tts_player";
import "./styles.css";

interface AppState {
  connected: boolean;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  followPaused: boolean;
  toc: TocEntry[];
  interactions: Interaction[];
  pushedDocs: Section[];
  visibleStartIndex: number;
  loadingEarlier: boolean;
  showPrompts: boolean;
  showToc: boolean;
  settingsOpen: boolean;
  savingSettings: boolean;
  saveError: string | null;
  configResp: ConfigResponse | null;
  activeTurnId: string | null;
  activeHeadingId: string | null;
  openRefineSectionId: string | null;
  refineDrafts: Map<string, string>;
  refineJobs: Map<string, RefineJobState>;
  selectionAnchor: SelectionAnchor;
}

const token = resolveAuthToken();
const api = new ApiClient(token);

const state: AppState = {
  connected: false,
  sessions: [],
  activeSessionId: null,
  followPaused: true,
  toc: [],
  interactions: [],
  pushedDocs: [],
  visibleStartIndex: 0,
  loadingEarlier: false,
  showPrompts: false,
  showToc: true,
  settingsOpen: false,
  savingSettings: false,
  saveError: null,
  configResp: null,
  activeTurnId: null,
  activeHeadingId: null,
  openRefineSectionId: null,
  refineDrafts: new Map(),
  refineJobs: new Map(),
  selectionAnchor: HIDDEN_SELECTION,
};

let topbarEl!: HTMLElement;
let selectionTtsEl!: HTMLElement;
let ttsDockEl!: HTMLElement;
let ttsToastEl!: HTMLElement;
let scrollPaneEl!: HTMLElement;
let readerStageEl!: HTMLElement;
let readerEl!: HTMLElement;
let readerWidthHudEl!: HTMLElement;
let tocEl!: HTMLElement;
let settingsEl!: HTMLElement;
let workspaceEl!: HTMLElement;
let ttsDock: TtsDockHandle | null = null;
let readerWidthResizer: ReaderWidthResizerHandle | null = null;
let readerWidthSaveSeq = 0;
let ttsConfigSaveTimer: number | null = null;
let ttsConfigSaveSeq = 0;
let scrollSpyObserver: IntersectionObserver | null = null;
const pendingStreamFrames = new Map<string, number>();
let selectionTimer: number | null = null;
let selectionScrollRaf = 0;
let ttsToastTimer: number | null = null;
let pendingTopbarSelection: ReaderSelectionInfo | null = null;
let lastTopbarTtsKey = "";

const ttsPlayer = new TtsPlayer(api, (snap: TtsSnapshot) => {
  ttsDock?.update(snap);
  const dockActive = snap.dockOpen && snap.status !== "idle";
  if (workspaceEl) {
    workspaceEl.classList.toggle("has-tts-dock", dockActive);
  }
  if (readerEl) {
    readerEl.classList.toggle("tts-mode-active", dockActive);
  }

  const nextTopbarKey = `${snap.status}|${snap.errorMessage ?? ""}`;
  if (topbarEl && nextTopbarKey !== lastTopbarTtsKey) {
    lastTopbarTtsKey = nextTopbarKey;
    renderTopbarOnly();
  }
  if (ttsToastEl) {
    renderTtsToast(snap);
  }
});
let sessionRefreshTimer: number | undefined;
const enteringTurns = new Map<string, TurnEnterDirection>();
let swappingSectionId: string | null = null;
let animateSessionEnter = false;
let pendingTurnExitTimer: number | undefined;
let highlightClearTimer: number | undefined;

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function cancelPendingTurnExit(): void {
  if (pendingTurnExitTimer !== undefined) {
    window.clearTimeout(pendingTurnExitTimer);
    pendingTurnExitTimer = undefined;
  }
}

function pulseTurnElement(interactionIndex: number): void {
  if (prefersReducedMotion()) return;
  const el = document.getElementById(`turn-${interactionIndex}`);
  if (!el) return;
  if (highlightClearTimer !== undefined) {
    window.clearTimeout(highlightClearTimer);
  }
  el.classList.remove("is-turn-highlight");
  void el.offsetWidth;
  el.classList.add("is-turn-highlight");
  highlightClearTimer = window.setTimeout(() => {
    el.classList.remove("is-turn-highlight");
    highlightClearTimer = undefined;
  }, 820);
}

function mountLayout(): void {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div class="app-shell">
      <header id="topbar" class="topbar"></header>
      <div id="workspace" class="workspace">
        <main id="scroll-pane" class="scroll-pane">
          <div id="reader-stage" class="reader-stage">
            <div
              class="reader-resize-handle reader-resize-handle-left"
              data-resize-side="left"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize reading width from left edge"
              title="Drag left or right to resize reading width · Double-click to restore default"
              tabindex="0"
            >
              <span class="reader-resize-rail" aria-hidden="true"></span>
              <span class="reader-resize-grip" aria-hidden="true"></span>
            </div>
            <div id="reader" class="reader-host"></div>
            <div
              class="reader-resize-handle reader-resize-handle-right"
              data-resize-side="right"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize reading width from right edge"
              title="Drag left or right to resize reading width · Double-click to restore default"
              tabindex="0"
            >
              <span class="reader-resize-rail" aria-hidden="true"></span>
              <span class="reader-resize-grip" aria-hidden="true"></span>
            </div>
          </div>
        </main>
        <aside id="toc-rail" class="toc-rail"></aside>
      </div>
      <div id="reader-width-hud" class="reader-width-hud" aria-live="polite"></div>
      <div id="selection-tts-root" class="selection-speaker"></div>
      <div id="tts-dock-root" class="tts-dock-host"></div>
      <div id="tts-toast" class="tts-toast"></div>
      <div id="settings-root" class="settings-backdrop"></div>
    </div>
  `;

  topbarEl = document.getElementById("topbar")!;
  selectionTtsEl = document.getElementById("selection-tts-root")!;
  ttsDockEl = document.getElementById("tts-dock-root")!;
  ttsToastEl = document.getElementById("tts-toast")!;
  workspaceEl = document.getElementById("workspace")!;
  scrollPaneEl = document.getElementById("scroll-pane")!;
  readerStageEl = document.getElementById("reader-stage")!;
  readerEl = document.getElementById("reader")!;
  readerWidthHudEl = document.getElementById("reader-width-hud")!;
  tocEl = document.getElementById("toc-rail")!;
  settingsEl = document.getElementById("settings-root")!;

  ttsDock = createTtsDock(ttsDockEl, {
    onTogglePlayPause: () => {
      if (!ttsPlayer.togglePlayPause()) {
        startReadingDocumentFrom(null);
      }
    },
    onStop: () => ttsPlayer.stop(),
    onPrevCue: () => ttsPlayer.prevCue(),
    onNextCue: () => ttsPlayer.nextCue(),
    onPrevBlock: () => ttsPlayer.prevBlock(),
    onNextBlock: () => ttsPlayer.nextBlock(),
    onSeekRelative: (delta) => ttsPlayer.seekRelative(delta),
    onSeekToFraction: (frac) => ttsPlayer.seekToFraction(frac),
    onSetSpeed: (speed) => applyLiveTtsSpeed(speed),
    onNudgeSpeed: (delta) => applyLiveTtsSpeed(ttsPlayer.nudgeSpeed(delta)),
    onSetVoice: (voiceId) => applyLiveTtsVoice(voiceId),
    onSetVolume: (vol) => ttsPlayer.setVolume(vol),
    onToggleMute: () => ttsPlayer.toggleMute(),
    onToggleAutoScroll: () => ttsPlayer.toggleAutoScroll(),
    onLocateActive: () => ttsPlayer.locateActiveBlock(),
    onToggleSkipCode: () => applyLiveTtsSkipCode(!ttsPlayer.getSnapshot().skipCodeBlocks),
  });
  ttsDock.update(ttsPlayer.getSnapshot());

  applyReaderMaxWidth(readCachedReaderMaxWidthPx());
  readerWidthResizer = attachReaderWidthResizer({
    scrollPane: scrollPaneEl,
    readerStage: readerStageEl,
    hudEl: readerWidthHudEl,
    getSavedWidthPx: () => getSavedReaderMaxWidthPx(),
    onCommitWidth: (nextPx) => {
      void persistReaderMaxWidth(nextPx);
    },
  });

  bindSelectionListeners();
  bindReaderBlockReadListener();
}

function getSkillStatus(): SkillPathStatus {
  return state.configResp?.skill_path_status ?? { status: "built_in_default" };
}

function getSkillLabel(): string {
  const st = getSkillStatus();
  if (st.status === "found") return `SKILL: ${st.display_name}`;
  if (st.status === "not_found") return "SKILL MISSING → BUILT-IN";
  return "BUILT-IN READABILITY";
}

function applyTheme(): void {
  const theme = state.configResp?.config.theme === "pitch" ? "pitch" : "obsidian";
  document.documentElement.dataset.theme = theme;
}

function getSavedReaderMaxWidthPx(): number | null {
  if (state.configResp) {
    return normalizeReaderWidthPx(state.configResp.config.reader_max_width_px);
  }
  return readCachedReaderMaxWidthPx();
}

function applyReaderWidthFromConfig(): void {
  const widthPx = getSavedReaderMaxWidthPx();
  applyReaderMaxWidth(widthPx);
  if (state.configResp) {
    writeCachedReaderMaxWidthPx(widthPx);
  }
  readerWidthResizer?.syncLayoutState();
}

async function persistReaderMaxWidth(nextWidthPx: number | null): Promise<void> {
  const normalized = normalizeReaderWidthPx(nextWidthPx);
  applyReaderMaxWidth(normalized);
  writeCachedReaderMaxWidthPx(normalized);
  readerWidthResizer?.syncLayoutState();

  if (!state.configResp) {
    return;
  }

  const seq = ++readerWidthSaveSeq;
  const nextConfig: RdownConfig = {
    ...state.configResp.config,
    reader_max_width_px: normalized,
  };
  state.configResp = {
    ...state.configResp,
    config: nextConfig,
  };

  try {
    const updated = await api.saveConfig(nextConfig);
    if (seq === readerWidthSaveSeq) {
      state.configResp = updated;
      applyReaderWidthFromConfig();
    }
  } catch (err) {
    console.error("Failed to save reader max-width:", err);
  }
}

function renderAll(): void {
  applyTheme();
  applyReaderWidthFromConfig();
  workspaceEl.classList.toggle("toc-hidden", !state.showToc);
  renderTopbarOnly();
  renderReaderOnly();
  renderTocOnly();
  renderSettingsOnly();
  renderSelectionSpeakerOnly();
}

function renderTopbarOnly(): void {
  const ttsSnap = ttsPlayer.getSnapshot();
  renderTopbar(topbarEl, {
    connected: state.connected,
    sessions: state.sessions,
    activeSessionId: state.activeSessionId,
    followActiveSession: state.configResp?.config.follow_active_session ?? true,
    followPaused: state.followPaused,
    showPrompts: state.showPrompts,
    showToc: state.showToc,
    ttsStatus: ttsSnap.status,
    ttsError: ttsSnap.errorMessage,
    skillStatus: getSkillStatus(),
    onSelectSession: (id) => {
      void loadSession(id, true);
    },
    onToggleFollow: () => {
      void toggleFollowPaused();
    },
    onTogglePrompts: () => {
      state.showPrompts = !state.showPrompts;
      renderTopbarOnly();
      renderReaderOnly();
    },
    onToggleToc: () => {
      state.showToc = !state.showToc;
      workspaceEl.classList.toggle("toc-hidden", !state.showToc);
      readerWidthResizer?.syncLayoutState();
      renderTopbarOnly();
    },
    onReadAloudMouseDown: () => {
      // Snapshot active selection before click in case focus/UI changes collapse it.
      pendingTopbarSelection = getReaderSelection(readerEl);
    },
    onReadAloud: () => {
      triggerReadAloudAction();
    },
    onOpenSettings: () => {
      state.settingsOpen = true;
      state.saveError = null;
      renderSettingsOnly();
    },
  });
}

function renderSelectionSpeakerOnly(): void {
  renderSelectionSpeaker(selectionTtsEl, state.selectionAnchor, {
    onReadSelection: (text, anchorElement) => {
      pendingTopbarSelection = null;
      hideSelectionSpeaker();
      ttsPlayer.play(cuesFromSelection(text, anchorElement), {
        sourceMode: "selection",
      });
    },
    onReadFromHere: (anchorElement, fallbackText) => {
      pendingTopbarSelection = null;
      hideSelectionSpeaker();
      if (anchorElement) {
        startReadingDocumentFrom(anchorElement);
      } else {
        ttsPlayer.play(cuesFromSelection(fallbackText, null), {
          sourceMode: "selection",
        });
      }
    },
  });
}

function schedulePersistTtsConfig(patch: Partial<RdownConfig>): void {
  if (!state.configResp) return;
  const nextConfig: RdownConfig = {
    ...state.configResp.config,
    ...patch,
  };
  state.configResp = {
    ...state.configResp,
    config: nextConfig,
  };
  if (ttsConfigSaveTimer !== null) {
    window.clearTimeout(ttsConfigSaveTimer);
  }
  const seq = ++ttsConfigSaveSeq;
  ttsConfigSaveTimer = window.setTimeout(() => {
    ttsConfigSaveTimer = null;
    if (!state.configResp || seq !== ttsConfigSaveSeq) return;
    const toSave = state.configResp.config;
    void api
      .saveConfig(toSave)
      .then((updated) => {
        if (seq === ttsConfigSaveSeq) {
          state.configResp = updated;
        }
      })
      .catch((err) => {
        console.error("Failed to save TTS preference:", err);
      });
  }, 420);
}

function applyLiveTtsSpeed(speed: number): void {
  const applied = ttsPlayer.setSpeed(speed);
  schedulePersistTtsConfig({ tts_speed: applied });
}

function applyLiveTtsVoice(voiceId: string): void {
  ttsPlayer.setVoice(voiceId);
  schedulePersistTtsConfig({ tts_voice: voiceId });
}

function applyLiveTtsSkipCode(skipCodeBlocks: boolean): void {
  ttsPlayer.setSkipCodeBlocks(skipCodeBlocks);
  schedulePersistTtsConfig({ tts_skip_code_blocks: skipCodeBlocks });
}

function startReadingDocumentFrom(startElement: HTMLElement | null): void {
  const skipCodeBlocks = ttsPlayer.getSnapshot().skipCodeBlocks;
  const { cues, startIndex } = cuesFromVisibleTurns(readerEl, {
    skipCodeBlocks,
    startFromElement: startElement,
  });
  ttsPlayer.play(cues, { sourceMode: "document", startIndex });
}

function renderTtsToast(snap: TtsSnapshot): void {
  if (ttsToastTimer !== null) {
    window.clearTimeout(ttsToastTimer);
    ttsToastTimer = null;
  }
  ttsToastEl.innerHTML = "";
  if (snap.status !== "error" || !snap.errorMessage) {
    ttsToastEl.className = "tts-toast";
    return;
  }

  ttsToastEl.className = "tts-toast is-visible";
  const msg = snap.errorMessage;
  const needsInstall = msg.includes("rdown tts install");

  const text = document.createElement("span");
  text.textContent = needsInstall
    ? "Pocket TTS weights not installed — run: rdown tts install"
    : msg;
  ttsToastEl.appendChild(text);

  if (needsInstall) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "instrument-pill";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard?.writeText("rdown tts install");
      copyBtn.textContent = "Copied";
    });
    ttsToastEl.appendChild(copyBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "tts-toast-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => ttsPlayer.stop());
  ttsToastEl.appendChild(closeBtn);

  ttsToastTimer = window.setTimeout(() => {
    ttsToastEl.className = "tts-toast";
    ttsToastTimer = null;
  }, 8000);
}

function triggerReadAloudAction(): void {
  const liveSel = getReaderSelection(readerEl);
  const sel = liveSel ?? pendingTopbarSelection;
  pendingTopbarSelection = null;

  // 1. If the user has text selected in the reader, ALWAYS read that selection immediately
  //    (even if another cue was currently playing or paused).
  if (sel && sel.text) {
    hideSelectionSpeaker();
    ttsPlayer.play(cuesFromSelection(sel.text, sel.anchorElement), {
      sourceMode: "selection",
    });
    return;
  }

  // 2. If playback is active (playing, loading, or paused), toggle Pause / Resume
  //    preserving exact sentence and millisecond position.
  if (ttsPlayer.togglePlayPause()) {
    return;
  }

  // 3. Otherwise start reading the visible turns from top to bottom.
  startReadingDocumentFrom(null);
}

function hideSelectionSpeaker(): void {
  if (!state.selectionAnchor.visible) return;
  state.selectionAnchor = HIDDEN_SELECTION;
  renderSelectionSpeakerOnly();
}

function syncSelectionSpeaker(): void {
  const next = readSelectionAnchor(readerEl);
  if (
    next.visible !== state.selectionAnchor.visible ||
    next.text !== state.selectionAnchor.text ||
    next.placement !== state.selectionAnchor.placement ||
    Math.abs(next.x - state.selectionAnchor.x) > 3 ||
    Math.abs(next.y - state.selectionAnchor.y) > 3
  ) {
    state.selectionAnchor = next;
    renderSelectionSpeakerOnly();
  }
}

function bindSelectionListeners(): void {
  const scheduleSync = () => {
    if (selectionTimer !== null) window.clearTimeout(selectionTimer);
    selectionTimer = window.setTimeout(() => {
      selectionTimer = null;
      syncSelectionSpeaker();
    }, 35);
  };

  document.addEventListener("mouseup", (ev) => {
    const target = ev.target as Node | null;
    // Do not re-render/clobber the selection toolbar while clicking it.
    if (target && selectionTtsEl.contains(target)) return;
    scheduleSync();
  });
  document.addEventListener("keyup", scheduleSync);
  document.addEventListener("selectionchange", () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      hideSelectionSpeaker();
      return;
    }
    scheduleSync();
  });
  scrollPaneEl.addEventListener(
    "scroll",
    () => {
      if (!state.selectionAnchor.visible) return;
      if (selectionScrollRaf) return;
      selectionScrollRaf = window.requestAnimationFrame(() => {
        selectionScrollRaf = 0;
        syncSelectionSpeaker();
      });
    },
    { passive: true }
  );
}

function bindReaderBlockReadListener(): void {
  // Alt+Click on any readable paragraph/heading/list item starts reading from that block.
  readerEl.addEventListener("click", (ev) => {
    if (!ev.altKey) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("a, button, input, textarea, .inline-refine-bar")) return;
    const block = target.closest<HTMLElement>(
      "h1, h2, h3, h4, p, li, blockquote, tr, pre"
    );
    if (!block || !readerEl.contains(block)) return;
    ev.preventDefault();
    hideSelectionSpeaker();
    startReadingDocumentFrom(block);
  });
}

function renderReaderOnly(preserveScroll = true): void {
  const prevScrollTop = preserveScroll ? scrollPaneEl.scrollTop : 0;
  renderReader(readerEl, {
    interactions: state.interactions,
    pushedDocs: state.pushedDocs,
    totalInteractions: state.toc.length,
    visibleStartIndex: state.visibleStartIndex,
    loadingEarlier: state.loadingEarlier,
    showPrompts: state.showPrompts,
    collapseProgressNotes:
      state.configResp?.config.collapse_progress_notes ?? true,
    openRefineSectionId: state.openRefineSectionId,
    refineDrafts: state.refineDrafts,
    refineJobs: state.refineJobs,
    enteringTurns: enteringTurns.size > 0 ? new Map(enteringTurns) : undefined,
    swappingSectionId,
    animateSessionEnter,
    skillLabel: getSkillLabel(),
    onLoadPrevious: () => {
      void loadPreviousInteraction();
    },
    onSetSectionView: (sectionId, view) => {
      void setSectionView(sectionId, view);
    },
    onToggleRefineBar: (sectionId) => {
      if (state.openRefineSectionId === sectionId) {
        state.openRefineSectionId = null;
        // Clear finished non-running error/sent state when closing
        const job = state.refineJobs.get(sectionId);
        if (job && job.status !== "running") {
          state.refineJobs.delete(sectionId);
        }
      } else {
        state.openRefineSectionId = sectionId;
      }
      renderReaderOnly();
      if (state.openRefineSectionId) {
        const ta = readerEl.querySelector<HTMLTextAreaElement>(
          `.inline-refine-bar[data-section-id="${CSS.escape(sectionId)}"] textarea`
        );
        ta?.focus();
      }
    },
    onRefineDraftChange: (sectionId, text) => {
      state.refineDrafts.set(sectionId, text);
    },
    onStartRefine: (section, mode, prompt) => {
      void startRefine(section, mode, prompt);
    },
    onCancelRefine: (jobId) => {
      void cancelRefine(jobId);
    },
  });

  enteringTurns.clear();
  swappingSectionId = null;
  animateSessionEnter = false;

  if (preserveScroll && prevScrollTop > 0) {
    scrollPaneEl.scrollTop = prevScrollTop;
  }

  ttsPlayer.rebindElements(readerEl);
  setupScrollSpy();
}

function renderTocOnly(): void {
  renderToc(tocEl, {
    toc: state.toc,
    visibleStartIndex: state.visibleStartIndex,
    activeTurnId: state.activeTurnId,
    activeHeadingId: state.activeHeadingId,
    onJumpToTurn: (idx, turnId) => {
      void jumpToTarget(idx, turnId, null);
    },
    onJumpToHeading: (idx, turnId, slug) => {
      void jumpToTarget(idx, turnId, slug);
    },
  });
}

function renderSettingsOnly(): void {
  renderSettingsDrawer(settingsEl, {
    open: state.settingsOpen,
    configResp: state.configResp,
    ttsVoices: ttsPlayer.getSnapshot().voices,
    defaultMinWidthPx: measureDefaultMinWidthPx(scrollPaneEl),
    availableWidthPx: measureAvailableWidthPx(scrollPaneEl),
    saving: state.savingSettings,
    saveError: state.saveError,
    onClose: () => {
      state.settingsOpen = false;
      applyTheme();
      applyReaderWidthFromConfig();
      if (state.configResp) {
        ttsPlayer.setSpeed(state.configResp.config.tts_speed);
        ttsPlayer.setVoice(state.configResp.config.tts_voice);
      }
      renderSettingsOnly();
    },
    onPreviewReaderMaxWidth: (widthPx) => {
      applyReaderMaxWidth(widthPx);
      readerWidthResizer?.syncLayoutState();
    },
    onRestoreDefaultReaderMaxWidth: () => {
      readerWidthResizer?.showHudBriefly(null);
      void persistReaderMaxWidth(null);
    },
    onPreviewTtsSpeed: (speed) => {
      ttsPlayer.setSpeed(speed);
    },
    onPreviewTtsVoice: (voiceId) => {
      ttsPlayer.setVoice(voiceId);
    },
    onSave: (nextConfig) => {
      void saveSettings(nextConfig);
    },
  });
}

function setupScrollSpy(): void {
  if (scrollSpyObserver) {
    scrollSpyObserver.disconnect();
  }

  const targets = readerEl.querySelectorAll<HTMLElement>(
    ".interaction-block, .markdown-body h2[id], .markdown-body h3[id]"
  );
  if (targets.length === 0) return;

  scrollSpyObserver = new IntersectionObserver(
    (entries) => {
      let changed = false;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        if (el.classList.contains("interaction-block")) {
          const tid = el.dataset.turnId || null;
          if (tid && tid !== state.activeTurnId) {
            state.activeTurnId = tid;
            changed = true;
          }
        } else if (el.id) {
          if (el.id !== state.activeHeadingId) {
            state.activeHeadingId = el.id;
            const parentBlock = el.closest<HTMLElement>(".interaction-block");
            if (parentBlock?.dataset.turnId) {
              state.activeTurnId = parentBlock.dataset.turnId;
            }
            changed = true;
          }
        }
      }
      if (changed) {
        renderTocOnly();
      }
    },
    {
      root: scrollPaneEl,
      rootMargin: "-10% 0px -70% 0px",
      threshold: 0.01,
    }
  );

  targets.forEach((el) => scrollSpyObserver!.observe(el));
}

async function loadSession(sessionId: string, manual = false): Promise<void> {
  cancelPendingTurnExit();
  const isSwitchingExisting =
    state.activeSessionId !== null && state.activeSessionId !== sessionId;
  state.activeSessionId = sessionId;
  if (manual && (state.configResp?.config.follow_active_session ?? true)) {
    state.followPaused = true;
  }
  state.openRefineSectionId = null;
  state.refineJobs.clear();
  ttsPlayer.stop();
  hideSelectionSpeaker();

  const shouldAnimateOut = isSwitchingExisting && !prefersReducedMotion();
  const exitDelay = shouldAnimateOut
    ? new Promise<void>((resolve) => {
        const col = readerEl.querySelector<HTMLElement>(".reader-column");
        col?.classList.add("is-session-leaving");
        window.setTimeout(resolve, 110);
      })
    : Promise.resolve();

  try {
    const [boot] = await Promise.all([
      api.getBootstrap(sessionId, manual),
      exitDelay,
    ]);
    state.toc = boot.toc;
    state.interactions = boot.latest_interaction ? [boot.latest_interaction] : [];
    state.pushedDocs = boot.pushed_docs;
    state.visibleStartIndex = boot.visible_start_index;
    state.activeTurnId = boot.latest_interaction?.turn_id ?? null;
    state.activeHeadingId = null;
    if (!prefersReducedMotion()) {
      animateSessionEnter = true;
    }
    renderAll();
    scrollPaneEl.scrollTop = 0;
  } catch (err) {
    console.error("Failed to bootstrap session:", err);
  }
}

async function toggleFollowPaused(): Promise<void> {
  const nextPaused = !state.followPaused;
  state.followPaused = nextPaused;
  renderTopbarOnly();
  try {
    const resp = await api.setFollowPaused(nextPaused);
    state.followPaused = resp.follow_paused;
    renderTopbarOnly();
  } catch (err) {
    console.error("Failed to update auto-follow state:", err);
    state.followPaused = !nextPaused;
    renderTopbarOnly();
  }
}

async function loadPreviousInteraction(): Promise<void> {
  if (!state.activeSessionId || state.visibleStartIndex <= 0 || state.loadingEarlier) {
    return;
  }
  cancelPendingTurnExit();
  const targetIndex = state.visibleStartIndex - 1;
  state.loadingEarlier = true;
  renderReaderOnly();

  try {
    const prevScrollHeight = scrollPaneEl.scrollHeight;
    const prevScrollTop = scrollPaneEl.scrollTop;

    const fetched = await api.getInteractions(
      state.activeSessionId,
      targetIndex,
      targetIndex
    );

    if (fetched.length > 0) {
      for (const item of fetched) {
        enteringTurns.set(item.turn_id, "backward");
      }
      state.interactions = [...fetched, ...state.interactions];
      state.visibleStartIndex = targetIndex;
    }

    state.loadingEarlier = false;
    renderReaderOnly(false);
    renderTocOnly();

    // Preserve exact viewport position when prepending upward content!
    const newScrollHeight = scrollPaneEl.scrollHeight;
    scrollPaneEl.scrollTop = prevScrollTop + (newScrollHeight - prevScrollHeight);
  } catch (err) {
    console.error("Failed to load previous interaction:", err);
    state.loadingEarlier = false;
    renderReaderOnly();
  }
}

async function jumpToTarget(
  interactionIndex: number,
  turnId: string,
  slug: string | null
): Promise<void> {
  if (!state.activeSessionId) return;
  cancelPendingTurnExit();

  if (interactionIndex < state.visibleStartIndex) {
    state.loadingEarlier = true;
    renderReaderOnly();
    try {
      const fetched = await api.getInteractions(
        state.activeSessionId,
        interactionIndex,
        state.visibleStartIndex - 1
      );
      for (const item of fetched) {
        enteringTurns.set(item.turn_id, "backward");
      }
      state.interactions = [...fetched, ...state.interactions];
      state.visibleStartIndex = interactionIndex;
    } catch (err) {
      console.error("Failed to expand turns for TOC jump:", err);
    } finally {
      state.loadingEarlier = false;
      renderReaderOnly();
      renderTocOnly();
    }
  }

  state.activeTurnId = turnId;
  state.activeHeadingId = slug ? `${turnId}--${slug}` : null;
  renderTocOnly();

  const targetEl = slug
    ? document.getElementById(`${turnId}--${slug}`)
    : document.getElementById(`turn-${interactionIndex}`);
  targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
  pulseTurnElement(interactionIndex);
}

function findSectionMut(sectionId: string): { section: Section; turnId: string } | null {
  for (const interaction of state.interactions) {
    for (const sec of interaction.sections) {
      if (sec.id === sectionId) {
        return { section: sec, turnId: interaction.turn_id };
      }
    }
  }
  for (const doc of state.pushedDocs) {
    if (doc.id === sectionId) {
      return { section: doc, turnId: doc.id };
    }
  }
  return null;
}

async function setSectionView(
  sectionId: string,
  view: SectionView
): Promise<void> {
  if (!state.activeSessionId) return;
  const hit = findSectionMut(sectionId);
  if (hit) {
    hit.section.active_view = view;
    if (!prefersReducedMotion()) {
      swappingSectionId = sectionId;
    }
    renderReaderOnly();
  }
  try {
    await api.setSectionView(state.activeSessionId, sectionId, view);
  } catch (err) {
    console.error("Failed to persist view toggle:", err);
  }
}

async function startRefine(
  section: Section,
  mode: RefineMode,
  customPrompt: string
): Promise<void> {
  if (!state.activeSessionId) return;
  try {
    const { job_id } = await api.startRefine(state.activeSessionId, {
      section_id: section.id,
      mode,
      custom_prompt: customPrompt.trim() || undefined,
      raw_markdown: section.raw_markdown,
      section_title: section.title ?? undefined,
    });
    state.refineJobs.set(section.id, {
      jobId: job_id,
      sectionId: section.id,
      mode,
      streamingText: "",
      status: "running",
    });
    renderReaderOnly();
  } catch (err) {
    state.refineJobs.set(section.id, {
      jobId: "",
      sectionId: section.id,
      mode,
      streamingText: "",
      status: "error",
      errorMessage: String(err),
    });
    renderReaderOnly();
  }
}

async function cancelRefine(jobId: string): Promise<void> {
  try {
    await api.cancelRefine(jobId);
  } catch (err) {
    console.error("Failed to cancel refine job:", err);
  }
}

async function saveSettings(nextConfig: RdownConfig): Promise<void> {
  const prevFollow = state.configResp?.config.follow_active_session ?? true;
  readerWidthSaveSeq++;
  state.savingSettings = true;
  state.saveError = null;
  renderSettingsOnly();
  try {
    const updated = await api.saveConfig(nextConfig);
    state.configResp = updated;
    if (!prevFollow && updated.config.follow_active_session) {
      state.followPaused = false;
    }
    ttsPlayer.setSpeed(updated.config.tts_speed);
    ttsPlayer.setVoice(updated.config.tts_voice);
    ttsPlayer.setSkipCodeBlocks(updated.config.tts_skip_code_blocks);
    state.savingSettings = false;
    state.settingsOpen = false;
    renderAll();
  } catch (err) {
    state.savingSettings = false;
    state.saveError = String(err);
    renderSettingsOnly();
  }
}

function scheduleStreamingBodyPatch(sectionId: string, turnId: string, text: string): void {
  if (pendingStreamFrames.has(sectionId)) return;
  const frameId = window.requestAnimationFrame(() => {
    pendingStreamFrames.delete(sectionId);
    const bodyEl = readerEl.querySelector<HTMLElement>(
      `[data-section-body="${CSS.escape(sectionId)}"]`
    );
    if (bodyEl) {
      bodyEl.innerHTML = renderMarkdownHtml(text, turnId);
      void enhanceRenderedMarkdown(bodyEl);
    }
  });
  pendingStreamFrames.set(sectionId, frameId);
}

function handleWsEvent(event: WsEvent): void {
  switch (event.type) {
    case "session_switched": {
      void refreshSessionsAndSwitch(event.session_id);
      break;
    }
    case "sessions_updated": {
      scheduleSessionsRefreshOnly();
      break;
    }
    case "follow_state_changed": {
      state.followPaused = event.paused;
      renderTopbarOnly();
      break;
    }
    case "toc_updated": {
      if (event.session_id !== state.activeSessionId) return;
      state.toc = event.toc;
      renderTocOnly();
      break;
    }
    case "interaction_updated": {
      if (event.session_id !== state.activeSessionId) return;
      const incoming = event.interaction;
      const existingIdx = state.interactions.findIndex(
        (i) => i.index === incoming.index
      );
      if (existingIdx >= 0) {
        state.interactions[existingIdx] = incoming;
        if (pendingTurnExitTimer !== undefined) {
          // Wait for the in-flight outgoing turn transition to finish; it will render the latest state.
          renderTocOnly();
          break;
        }
      } else if (
        state.interactions.length === 0 ||
        incoming.index > state.interactions[state.interactions.length - 1].index
      ) {
        // New latest turn arrived live! Keep latest-first focus if user only had 1 turn open,
        // or append smoothly if user already loaded history.
        if (state.interactions.length === 1) {
          const outgoingEl =
            readerEl.querySelector<HTMLElement>(".interaction-block");
          state.interactions = [incoming];
          state.visibleStartIndex = incoming.index;
          state.activeTurnId = incoming.turn_id;
          renderTocOnly();

          if (outgoingEl && !prefersReducedMotion()) {
            cancelPendingTurnExit();
            outgoingEl.classList.add("is-leaving-forward");
            pendingTurnExitTimer = window.setTimeout(() => {
              pendingTurnExitTimer = undefined;
              const latest = state.interactions[0];
              if (latest) {
                enteringTurns.set(latest.turn_id, "forward");
              }
              renderReaderOnly(false);
              scrollPaneEl.scrollTop = 0;
            }, 130);
            break;
          }

          enteringTurns.set(incoming.turn_id, "forward");
          renderReaderOnly(false);
          scrollPaneEl.scrollTop = 0;
          break;
        }

        if (state.interactions.length === 0) {
          state.interactions = [incoming];
          state.visibleStartIndex = incoming.index;
        } else {
          state.interactions.push(incoming);
        }
        state.activeTurnId = incoming.turn_id;
        enteringTurns.set(incoming.turn_id, "forward");
      }
      renderReaderOnly();
      renderTocOnly();
      break;
    }
    case "pushed_doc": {
      if (event.session_id !== state.activeSessionId) return;
      state.pushedDocs.push(event.section);
      renderReaderOnly();
      break;
    }
    case "refine_started": {
      if (event.session_id !== state.activeSessionId) return;
      state.refineJobs.set(event.section_id, {
        jobId: event.job_id,
        sectionId: event.section_id,
        mode: event.mode,
        streamingText: "",
        status: "running",
      });
      renderReaderOnly();
      break;
    }
    case "refine_delta": {
      if (event.session_id !== state.activeSessionId) return;
      const job = state.refineJobs.get(event.section_id);
      if (job && job.jobId === event.job_id) {
        job.streamingText += event.chunk;
        if (job.mode === "in_place") {
          const hit = findSectionMut(event.section_id);
          if (hit) {
            scheduleStreamingBodyPatch(
              event.section_id,
              hit.turnId,
              job.streamingText
            );
          }
        }
      }
      break;
    }
    case "refine_done": {
      if (event.session_id !== state.activeSessionId) return;
      const job = state.refineJobs.get(event.section_id);
      if (job?.mode === "send_to_session") {
        job.status = "sent";
      } else {
        const hit = findSectionMut(event.section_id);
        if (hit && event.markdown.trim().length > 0) {
          hit.section.refined_markdown = event.markdown;
          hit.section.active_view = "refined";
        }
        state.refineJobs.delete(event.section_id);
        state.openRefineSectionId = null;
        // Mark TOC entry as having refinement
        for (const entry of state.toc) {
          if (
            state.interactions.some(
              (i) =>
                i.turn_id === entry.turn_id &&
                i.sections.some((s) => s.id === event.section_id)
            )
          ) {
            entry.has_refinement = true;
          }
        }
      }
      renderReaderOnly();
      renderTocOnly();
      break;
    }
    case "refine_error": {
      if (event.session_id !== state.activeSessionId) return;
      const prev = state.refineJobs.get(event.section_id);
      state.refineJobs.set(event.section_id, {
        jobId: event.job_id,
        sectionId: event.section_id,
        mode: prev?.mode ?? "in_place",
        streamingText: prev?.streamingText ?? "",
        status: "error",
        errorMessage: event.message,
        suggestedPrompt: event.suggested_prompt ?? null,
      });
      renderReaderOnly();
      break;
    }
  }
}

async function refreshSessionsAndSwitch(sessionId: string): Promise<void> {
  try {
    state.sessions = await api.listSessions();
  } catch {
    // keep current list
  }
  await loadSession(sessionId, false);
}

function scheduleSessionsRefreshOnly(): void {
  if (sessionRefreshTimer !== undefined) {
    window.clearTimeout(sessionRefreshTimer);
  }
  sessionRefreshTimer = window.setTimeout(() => {
    sessionRefreshTimer = undefined;
    void refreshSessionsOnly();
  }, 150);
}

async function refreshSessionsOnly(): Promise<void> {
  try {
    state.sessions = await api.listSessions();
    const active = document.activeElement as HTMLElement | null;
    if (active?.classList.contains("session-select")) {
      active.addEventListener(
        "blur",
        () => {
          renderTopbarOnly();
        },
        { once: true }
      );
      return;
    }
    renderTopbarOnly();
  } catch {
    // keep current list
  }
}

function bindKeyboardShortcuts(): void {
  window.addEventListener("keydown", (ev) => {
    const target = ev.target as HTMLElement | null;
    const isTyping =
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);

    if (ev.key === "Escape") {
      if (state.settingsOpen) {
        state.settingsOpen = false;
        applyTheme();
        applyReaderWidthFromConfig();
        renderSettingsOnly();
        return;
      }
      if (state.openRefineSectionId) {
        state.openRefineSectionId = null;
        renderReaderOnly();
        return;
      }
      if (ttsPlayer.isActive()) {
        ttsDock?.closePopovers();
        ttsPlayer.stop();
        return;
      }
      if (state.selectionAnchor.visible) {
        hideSelectionSpeaker();
        return;
      }
      return;
    }

    if (isTyping || ev.ctrlKey || ev.metaKey || ev.altKey) {
      return;
    }

    if (ev.key === "[") {
      ev.preventDefault();
      void loadPreviousInteraction();
    } else if (ev.key === "p") {
      ev.preventDefault();
      state.showPrompts = !state.showPrompts;
      renderTopbarOnly();
      renderReaderOnly();
    } else if (ev.key === "t") {
      ev.preventDefault();
      state.showToc = !state.showToc;
      workspaceEl.classList.toggle("toc-hidden", !state.showToc);
      readerWidthResizer?.syncLayoutState();
      renderTopbarOnly();
    } else if (ev.key === "r") {
      ev.preventDefault();
      triggerReadAloudAction();
    } else if (ttsPlayer.isActive()) {
      if (ev.code === "Space" || ev.key === " ") {
        ev.preventDefault();
        ttsPlayer.togglePlayPause();
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        if (ev.shiftKey) {
          ttsPlayer.prevBlock();
        } else {
          ttsPlayer.prevCue();
        }
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        if (ev.shiftKey) {
          ttsPlayer.nextBlock();
        } else {
          ttsPlayer.nextCue();
        }
      } else if (ev.key === "j") {
        ev.preventDefault();
        ttsPlayer.seekRelative(-5);
      } else if (ev.key === "l") {
        ev.preventDefault();
        ttsPlayer.seekRelative(5);
      } else if (ev.key === "-" || ev.key === "_") {
        ev.preventDefault();
        applyLiveTtsSpeed(ttsPlayer.nudgeSpeed(-0.1));
      } else if (ev.key === "=" || ev.key === "+") {
        ev.preventDefault();
        applyLiveTtsSpeed(ttsPlayer.nudgeSpeed(0.1));
      } else if (ev.key === "m") {
        ev.preventDefault();
        ttsPlayer.toggleMute();
      }
    }
  });
}

async function bootstrap(): Promise<void> {
  mountLayout();
  bindKeyboardShortcuts();

  try {
    const [cfgResp, sessions, health, ttsStatus] = await Promise.all([
      api.getConfig(),
      api.listSessions(),
      fetch("/api/health").then((r) => r.json()) as Promise<{
        active_session_id?: string | null;
        follow_paused?: boolean;
      }>,
      api.getTtsStatus().catch(() => null),
    ]);

    state.configResp = cfgResp;
    state.showPrompts = cfgResp.config.show_prompts_by_default;
    state.followPaused = health.follow_paused ?? true;
    state.sessions = sessions;
    ttsPlayer.applyConfig({
      voice: cfgResp.config.tts_voice,
      speed: cfgResp.config.tts_speed,
      skipCodeBlocks: cfgResp.config.tts_skip_code_blocks,
      voices: ttsStatus?.voices,
    });
    applyTheme();
    applyReaderWidthFromConfig();

    const initialSession =
      health.active_session_id || sessions[0]?.id || null;

    if (initialSession) {
      await loadSession(initialSession, false);
    } else {
      renderAll();
    }
  } catch (err) {
    console.error("Bootstrap failed:", err);
    renderAll();
  }

  api.connectWs(handleWsEvent, (connected) => {
    state.connected = connected;
    renderTopbarOnly();
  });
}

void bootstrap();
