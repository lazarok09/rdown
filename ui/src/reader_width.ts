export const DEFAULT_READER_WIDTH_FALLBACK_PX = 648;
export const READER_WIDTH_STORAGE_KEY = "rdown_reader_max_width_px";
const DEFAULT_SNAP_THRESHOLD_PX = 4;
const KEYBOARD_STEP_PX = 24;
const KEYBOARD_LARGE_STEP_PX = 64;

export type ResizeSide = "left" | "right";

export function normalizeReaderWidthPx(
  value: number | null | undefined
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(Math.min(4000, value));
}

export function readCachedReaderMaxWidthPx(): number | null {
  try {
    const raw = window.localStorage.getItem(READER_WIDTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return normalizeReaderWidthPx(parsed);
  } catch {
    return null;
  }
}

export function writeCachedReaderMaxWidthPx(widthPx: number | null): void {
  try {
    const normalized = normalizeReaderWidthPx(widthPx);
    if (normalized === null) {
      window.localStorage.removeItem(READER_WIDTH_STORAGE_KEY);
    } else {
      window.localStorage.setItem(READER_WIDTH_STORAGE_KEY, String(normalized));
    }
  } catch {
    // ignore storage failures (e.g. private mode)
  }
}

/**
 * Applies the reader column max-width CSS variable.
 * CSS wraps this in `max(72ch, var(--reader-max-width, 72ch))` so the column
 * can never shrink below the default 72ch reading measure.
 */
export function applyReaderMaxWidth(widthPx: number | null): void {
  const normalized = normalizeReaderWidthPx(widthPx);
  if (normalized === null) {
    document.documentElement.style.removeProperty("--reader-max-width");
  } else {
    document.documentElement.style.setProperty(
      "--reader-max-width",
      `${normalized}px`
    );
  }
}

/**
 * Measures the exact rendered pixel width of the default `72ch` column
 * inside the scroll pane, respecting active fonts and browser zoom.
 */
export function measureDefaultMinWidthPx(scrollPane: HTMLElement): number {
  let probe = scrollPane.querySelector<HTMLElement>(
    ".reader-default-width-probe"
  );
  if (!probe) {
    probe = document.createElement("div");
    probe.className = "reader-default-width-probe";
    probe.setAttribute("aria-hidden", "true");
    scrollPane.appendChild(probe);
  }
  const rect = probe.getBoundingClientRect();
  return rect.width > 0 ? Math.round(rect.width) : DEFAULT_READER_WIDTH_FALLBACK_PX;
}

/**
 * Measures the inner horizontal width available to `.reader-stage` inside `.scroll-pane`.
 */
export function measureAvailableWidthPx(scrollPane: HTMLElement): number {
  const styles = window.getComputedStyle(scrollPane);
  const padLeft = parseFloat(styles.paddingLeft) || 0;
  const padRight = parseFloat(styles.paddingRight) || 0;
  return Math.max(0, Math.floor(scrollPane.clientWidth - padLeft - padRight));
}

/**
 * Clamps a candidate width in pixels so it never drops below `defaultMinPx` (72ch)
 * or exceeds `max(defaultMinPx, availablePx)`. Returns `null` when snapped to default.
 */
export function clampReaderMaxWidthPx(
  candidatePx: number,
  defaultMinPx: number,
  availablePx: number
): number | null {
  const upper = Math.max(defaultMinPx, availablePx);
  const clamped = Math.max(defaultMinPx, Math.min(upper, Math.round(candidatePx)));
  if (clamped <= defaultMinPx + DEFAULT_SNAP_THRESHOLD_PX) {
    return null;
  }
  return clamped;
}

export function formatReaderWidthLabel(
  widthPx: number | null,
  defaultMinPx: number,
  availablePx?: number
): string {
  if (widthPx === null || widthPx <= defaultMinPx + DEFAULT_SNAP_THRESHOLD_PX) {
    return `DEFAULT · 72ch (${defaultMinPx}px)`;
  }
  if (
    typeof availablePx === "number" &&
    availablePx > defaultMinPx &&
    widthPx >= availablePx - 2
  ) {
    return `FULL · ${widthPx}px`;
  }
  return `${widthPx}px`;
}

export interface ReaderWidthResizerOptions {
  scrollPane: HTMLElement;
  readerStage: HTMLElement;
  hudEl: HTMLElement;
  getSavedWidthPx: () => number | null;
  onCommitWidth: (widthPx: number | null) => void;
}

export interface ReaderWidthResizerHandle {
  syncLayoutState: () => void;
  showHudBriefly: (widthPx: number | null) => void;
  destroy: () => void;
}

export function attachReaderWidthResizer(
  opts: ReaderWidthResizerOptions
): ReaderWidthResizerHandle {
  const handles = Array.from(
    opts.readerStage.querySelectorAll<HTMLElement>(".reader-resize-handle")
  );
  let hudHideTimer: number | undefined;
  let keyboardCommitTimer: number | undefined;
  let activeDrag: {
    side: ResizeSide;
    pointerId: number;
    handle: HTMLElement;
    startX: number;
    startWidthPx: number;
    defaultMinPx: number;
    availablePx: number;
    initialSaved: number | null;
    currentCandidate: number | null;
    moved: boolean;
  } | null = null;

  const updateHudPosition = () => {
    const rect = opts.scrollPane.getBoundingClientRect();
    const centerX = Math.round(rect.left + rect.width / 2);
    const topY = Math.round(rect.top + 12);
    opts.hudEl.style.left = `${centerX}px`;
    opts.hudEl.style.top = `${topY}px`;
  };

  const showHud = (widthPx: number | null, persistent: boolean) => {
    const defaultMinPx = measureDefaultMinWidthPx(opts.scrollPane);
    const availablePx = measureAvailableWidthPx(opts.scrollPane);
    updateHudPosition();
    opts.hudEl.textContent = `WIDTH · ${formatReaderWidthLabel(
      widthPx,
      defaultMinPx,
      availablePx
    )}`;
    opts.hudEl.classList.add("is-visible");
    if (hudHideTimer !== undefined) {
      window.clearTimeout(hudHideTimer);
      hudHideTimer = undefined;
    }
    if (!persistent) {
      hudHideTimer = window.setTimeout(() => {
        opts.hudEl.classList.remove("is-visible");
        hudHideTimer = undefined;
      }, 900);
    }
  };

  const syncAriaAndAvailability = (previewWidthPx?: number | null) => {
    const defaultMinPx = measureDefaultMinWidthPx(opts.scrollPane);
    const availablePx = measureAvailableWidthPx(opts.scrollPane);
    const canExpand = availablePx > defaultMinPx + 1;
    opts.readerStage.classList.toggle("is-resize-disabled", !canExpand);

    const activePx =
      previewWidthPx !== undefined ? previewWidthPx : opts.getSavedWidthPx();
    const effectiveNow =
      activePx !== null ? Math.max(defaultMinPx, activePx) : defaultMinPx;
    const maxVal = Math.max(defaultMinPx, availablePx);
    const valueText = formatReaderWidthLabel(activePx, defaultMinPx, availablePx);

    for (const handle of handles) {
      handle.setAttribute("aria-valuemin", String(defaultMinPx));
      handle.setAttribute("aria-valuemax", String(maxVal));
      handle.setAttribute("aria-valuenow", String(Math.min(effectiveNow, maxVal)));
      handle.setAttribute("aria-valuetext", valueText);
    }
  };

  const finishDrag = (commit: boolean) => {
    if (!activeDrag) return;
    const drag = activeDrag;
    activeDrag = null;

    if (drag.handle.hasPointerCapture(drag.pointerId)) {
      try {
        drag.handle.releasePointerCapture(drag.pointerId);
      } catch {
        // ignore if already released
      }
    }

    opts.readerStage.classList.remove("is-resizing");
    document.body.classList.remove("is-resizing-reader");

    if (commit && drag.moved) {
      applyReaderMaxWidth(drag.currentCandidate);
      syncAriaAndAvailability(drag.currentCandidate);
      showHud(drag.currentCandidate, false);
      if (drag.currentCandidate !== drag.initialSaved) {
        opts.onCommitWidth(drag.currentCandidate);
      }
    } else {
      applyReaderMaxWidth(drag.initialSaved);
      syncAriaAndAvailability(drag.initialSaved);
      opts.hudEl.classList.remove("is-visible");
    }
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    const handle = ev.currentTarget as HTMLElement | null;
    if (!handle) return;
    const side = handle.dataset.resizeSide as ResizeSide | undefined;
    if (side !== "left" && side !== "right") return;

    const defaultMinPx = measureDefaultMinWidthPx(opts.scrollPane);
    const availablePx = measureAvailableWidthPx(opts.scrollPane);
    if (availablePx <= defaultMinPx + 1) {
      return;
    }

    ev.preventDefault();
    const currentRenderedPx = Math.round(
      opts.readerStage.getBoundingClientRect().width
    );
    const startWidthPx = Math.max(defaultMinPx, currentRenderedPx);
    const initialSaved = opts.getSavedWidthPx();

    activeDrag = {
      side,
      pointerId: ev.pointerId,
      handle,
      startX: ev.clientX,
      startWidthPx,
      defaultMinPx,
      availablePx,
      initialSaved,
      currentCandidate: initialSaved,
      moved: false,
    };

    try {
      handle.setPointerCapture(ev.pointerId);
    } catch {
      // ignore if capture unavailable
    }

    opts.readerStage.classList.add("is-resizing");
    document.body.classList.add("is-resizing-reader");
    showHud(
      clampReaderMaxWidthPx(startWidthPx, defaultMinPx, availablePx),
      true
    );
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
    const dx = ev.clientX - activeDrag.startX;
    if (!activeDrag.moved && Math.abs(dx) < 2) {
      return;
    }
    activeDrag.moved = true;

    // Symmetrical resize because `.reader-stage` is centered with `margin: 0 auto`.
    const signedDelta = activeDrag.side === "right" ? dx : -dx;
    const rawTarget = activeDrag.startWidthPx + signedDelta * 2;
    const nextWidth = clampReaderMaxWidthPx(
      rawTarget,
      activeDrag.defaultMinPx,
      activeDrag.availablePx
    );
    activeDrag.currentCandidate = nextWidth;
    applyReaderMaxWidth(nextWidth);
    syncAriaAndAvailability(nextWidth);
    showHud(nextWidth, true);
  };

  const onPointerUp = (ev: PointerEvent) => {
    if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
    finishDrag(true);
  };

  const onPointerCancel = (ev: PointerEvent) => {
    if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
    finishDrag(false);
  };

  const onDoubleClick = (ev: MouseEvent) => {
    ev.preventDefault();
    const initialSaved = opts.getSavedWidthPx();
    applyReaderMaxWidth(null);
    syncAriaAndAvailability(null);
    showHud(null, false);
    if (initialSaved !== null) {
      opts.onCommitWidth(null);
    }
  };

  const scheduleKeyboardCommit = (nextWidth: number | null) => {
    if (keyboardCommitTimer !== undefined) {
      window.clearTimeout(keyboardCommitTimer);
    }
    keyboardCommitTimer = window.setTimeout(() => {
      keyboardCommitTimer = undefined;
      opts.onCommitWidth(nextWidth);
    }, 250);
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const handle = ev.currentTarget as HTMLElement | null;
    if (!handle) return;
    const side = handle.dataset.resizeSide as ResizeSide | undefined;
    if (side !== "left" && side !== "right") return;

    const defaultMinPx = measureDefaultMinWidthPx(opts.scrollPane);
    const availablePx = measureAvailableWidthPx(opts.scrollPane);
    if (availablePx <= defaultMinPx + 1) return;

    if (ev.key === "Home" || ev.key === "Backspace" || ev.key === "0") {
      ev.preventDefault();
      applyReaderMaxWidth(null);
      syncAriaAndAvailability(null);
      showHud(null, false);
      scheduleKeyboardCommit(null);
      return;
    }

    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    ev.preventDefault();

    const step = ev.shiftKey ? KEYBOARD_LARGE_STEP_PX : KEYBOARD_STEP_PX;
    const widen =
      (side === "right" && ev.key === "ArrowRight") ||
      (side === "left" && ev.key === "ArrowLeft");
    const currentRenderedPx = Math.round(
      opts.readerStage.getBoundingClientRect().width
    );
    const basePx = Math.max(defaultMinPx, currentRenderedPx);
    const nextWidth = clampReaderMaxWidthPx(
      basePx + (widen ? step : -step),
      defaultMinPx,
      availablePx
    );

    applyReaderMaxWidth(nextWidth);
    syncAriaAndAvailability(nextWidth);
    showHud(nextWidth, false);
    scheduleKeyboardCommit(nextWidth);
  };

  for (const handle of handles) {
    handle.addEventListener("pointerdown", onPointerDown);
    handle.addEventListener("pointermove", onPointerMove);
    handle.addEventListener("pointerup", onPointerUp);
    handle.addEventListener("pointercancel", onPointerCancel);
    handle.addEventListener("dblclick", onDoubleClick);
    handle.addEventListener("keydown", onKeyDown);
  }

  const onWindowResize = () => {
    syncAriaAndAvailability();
  };

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(onWindowResize);
    resizeObserver.observe(opts.scrollPane);
  } else {
    window.addEventListener("resize", onWindowResize);
  }

  syncAriaAndAvailability();

  return {
    syncLayoutState: () => syncAriaAndAvailability(),
    showHudBriefly: (widthPx: number | null) => showHud(widthPx, false),
    destroy: () => {
      if (hudHideTimer !== undefined) window.clearTimeout(hudHideTimer);
      if (keyboardCommitTimer !== undefined) {
        window.clearTimeout(keyboardCommitTimer);
      }
      for (const handle of handles) {
        handle.removeEventListener("pointerdown", onPointerDown);
        handle.removeEventListener("pointermove", onPointerMove);
        handle.removeEventListener("pointerup", onPointerUp);
        handle.removeEventListener("pointercancel", onPointerCancel);
        handle.removeEventListener("dblclick", onDoubleClick);
        handle.removeEventListener("keydown", onKeyDown);
      }
      resizeObserver?.disconnect();
      window.removeEventListener("resize", onWindowResize);
    },
  };
}
