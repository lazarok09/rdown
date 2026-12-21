export interface ReaderSelectionInfo {
  text: string;
  anchorElement: HTMLElement | null;
}

export interface SelectionAnchor {
  visible: boolean;
  text: string;
  anchorElement: HTMLElement | null;
  x: number;
  y: number;
  placement: "above" | "below";
}

export const HIDDEN_SELECTION: SelectionAnchor = {
  visible: false,
  text: "",
  anchorElement: null,
  x: 0,
  y: 0,
  placement: "above",
};

const READ_SELECTION_SVG = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.56 2.22a.75.75 0 0 1 .44.68v10.2a.75.75 0 0 1-1.24.57L3.7 11H1.75A.75.75 0 0 1 1 10.25v-4.5A.75.75 0 0 1 1.75 5H3.7l3.06-2.67a.75.75 0 0 1 .8-.11Zm2.63 2.5a.75.75 0 0 1 1.06.03 4.75 4.75 0 0 1 0 6.5.75.75 0 1 1-1.09-1.03 3.25 3.25 0 0 0 0-4.44.75.75 0 0 1 .03-1.06Z"/></svg>`;

const READ_FROM_HERE_SVG = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3 3.25a.75.75 0 0 1 1.15-.63l6.5 4.25a.75.75 0 0 1 0 1.26l-6.5 4.25A.75.75 0 0 1 3 11.75v-8.5Zm9.5-.5a.75.75 0 0 1 .75.75v9a.75.75 0 0 1-1.5 0v-9a.75.75 0 0 1 .75-.75Z"/></svg>`;

const EXCLUDED_SELECTOR =
  "textarea, input, select, .inline-refine-bar, .tts-dock, .settings-drawer, .topbar";

const READABLE_BLOCK_SELECTOR = "h1, h2, h3, h4, p, li, blockquote, tr, pre";

function nodeToElement(node: Node | null): HTMLElement | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as HTMLElement)
    : node.parentElement;
}

/**
 * Extracts selected text inside `readerEl` without relying on fragile client-rect
 * checks (so triple-click, multi-paragraph, and edge-dragged selections always work).
 */
export function getReaderSelection(
  readerEl: HTMLElement
): ReaderSelectionInfo | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (text.length === 0) return null;

  const range = sel.getRangeAt(0);
  const commonEl = nodeToElement(range.commonAncestorContainer);
  const startEl = nodeToElement(range.startContainer);
  const endEl = nodeToElement(range.endContainer);

  if (
    startEl?.closest(EXCLUDED_SELECTOR) ||
    endEl?.closest(EXCLUDED_SELECTOR) ||
    commonEl?.closest(EXCLUDED_SELECTOR)
  ) {
    return null;
  }

  const intersectsReader =
    (commonEl !== null && (readerEl.contains(commonEl) || commonEl.contains(readerEl))) ||
    (startEl !== null && readerEl.contains(startEl)) ||
    (endEl !== null && readerEl.contains(endEl)) ||
    (typeof range.intersectsNode === "function" && range.intersectsNode(readerEl));

  if (!intersectsReader) return null;

  const blockFromStart =
    startEl && readerEl.contains(startEl)
      ? startEl.closest<HTMLElement>(READABLE_BLOCK_SELECTOR)
      : null;
  const blockFromEnd =
    endEl && readerEl.contains(endEl)
      ? endEl.closest<HTMLElement>(READABLE_BLOCK_SELECTOR)
      : null;
  const anchorElement = blockFromStart ?? blockFromEnd ?? null;

  return { text, anchorElement };
}

/**
 * Computes a viewport-clamped anchor position for the floating selection reader bar.
 * Scans all client rects to skip zero-sized trailing newline rects.
 */
export function readSelectionAnchor(readerEl: HTMLElement): SelectionAnchor {
  const info = getReaderSelection(readerEl);
  if (!info) return HIDDEN_SELECTION;

  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return HIDDEN_SELECTION;
  const range = sel.getRangeAt(0);

  const validRects: DOMRect[] = [];
  const rawRects = range.getClientRects();
  for (let i = 0; i < rawRects.length; i++) {
    const r = rawRects[i];
    if (r.width > 0 || r.height > 0) {
      validRects.push(r);
    }
  }

  const fallbackRect = range.getBoundingClientRect();
  if (validRects.length === 0) {
    if (fallbackRect.width === 0 && fallbackRect.height === 0) {
      return HIDDEN_SELECTION;
    }
    validRects.push(fallbackRect);
  }

  const firstRect = validRects[0];
  const lastRect = validRects[validRects.length - 1];
  const topY = Math.min(firstRect.top, fallbackRect.top);
  const bottomY = Math.max(lastRect.bottom, fallbackRect.bottom);
  const centerX = (firstRect.left + firstRect.right) / 2;

  const estimatedHalfWidth = 104;
  const x = Math.max(
    estimatedHalfWidth + 12,
    Math.min(window.innerWidth - estimatedHalfWidth - 12, centerX)
  );

  // Place above selection by default; flip below if too close to the 48px topbar.
  const placeBelow = topY < 96;
  const y = placeBelow
    ? Math.min(window.innerHeight - 64, bottomY + 10)
    : Math.max(58, topY - 10);

  return {
    visible: true,
    text: info.text,
    anchorElement: info.anchorElement,
    x,
    y,
    placement: placeBelow ? "below" : "above",
  };
}

/**
 * Floating selection action pill:
 * - "Read": speaks only the highlighted selection
 * - "From here": starts continuous reading from the selected paragraph onward
 * Never disappears on mouse movement; stays clickable until selection clears.
 */
export function renderSelectionSpeaker(
  container: HTMLElement,
  anchor: SelectionAnchor,
  callbacks: {
    onReadSelection: (text: string, anchorElement: HTMLElement | null) => void;
    onReadFromHere: (anchorElement: HTMLElement | null, fallbackText: string) => void;
  }
): void {
  container.innerHTML = "";
  container.className = anchor.visible
    ? `selection-speaker is-visible is-${anchor.placement}`
    : "selection-speaker";

  if (!anchor.visible) return;

  container.style.left = `${Math.round(anchor.x)}px`;
  container.style.top = `${Math.round(anchor.y)}px`;

  const group = document.createElement("div");
  group.className = "selection-speaker-group";
  group.setAttribute("role", "toolbar");
  group.setAttribute("aria-label", "Read selected text");

  const readBtn = document.createElement("button");
  readBtn.type = "button";
  readBtn.className = "selection-speaker-btn is-primary";
  readBtn.title = "Read selected text aloud (r)";
  readBtn.innerHTML = `${READ_SELECTION_SVG}<span>Read</span>`;
  // Keep browser text selection alive during mousedown so click always fires cleanly.
  readBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  readBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    callbacks.onReadSelection(anchor.text, anchor.anchorElement);
  });
  group.appendChild(readBtn);

  if (anchor.anchorElement) {
    const divider = document.createElement("span");
    divider.className = "selection-speaker-divider";
    divider.setAttribute("aria-hidden", "true");
    group.appendChild(divider);

    const fromHereBtn = document.createElement("button");
    fromHereBtn.type = "button";
    fromHereBtn.className = "selection-speaker-btn";
    fromHereBtn.title = "Start continuous reading from this paragraph";
    fromHereBtn.innerHTML = `${READ_FROM_HERE_SVG}<span>From here</span>`;
    fromHereBtn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    fromHereBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      callbacks.onReadFromHere(anchor.anchorElement, anchor.text);
    });
    group.appendChild(fromHereBtn);
  }

  container.appendChild(group);
}
