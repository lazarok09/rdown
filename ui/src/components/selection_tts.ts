export interface SelectionAnchor {
  visible: boolean;
  text: string;
  x: number;
  y: number;
}

export const HIDDEN_SELECTION: SelectionAnchor = { visible: false, text: "", x: 0, y: 0 };

const SPEAKER_SVG = `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.56 2.22a.75.75 0 0 1 .44.68v10.2a.75.75 0 0 1-1.24.57L3.7 11H1.75A.75.75 0 0 1 1 10.25v-4.5A.75.75 0 0 1 1.75 5H3.7l3.06-2.67a.75.75 0 0 1 .8-.11Zm2.63 2.5a.75.75 0 0 1 1.06.03 4.75 4.75 0 0 1 0 6.5.75.75 0 1 1-1.09-1.03 3.25 3.25 0 0 0 0-4.44.75.75 0 0 1 .03-1.06Z"/></svg>`;

/** Small speaker icon (same instrument-pill style as the topbar) next to a text selection. */
export function renderSelectionSpeaker(
  container: HTMLElement,
  anchor: SelectionAnchor,
  onRead: (text: string) => void
): void {
  container.innerHTML = "";
  container.className = anchor.visible ? "selection-speaker is-visible" : "selection-speaker";
  if (!anchor.visible) return;

  container.style.left = `${Math.round(anchor.x)}px`;
  container.style.top = `${Math.round(anchor.y)}px`;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "instrument-pill icon-pill";
  btn.title = "Read selection aloud (r)";
  btn.setAttribute("aria-label", "Read selection aloud");
  btn.innerHTML = SPEAKER_SVG;
  // Keep the selection alive when clicking.
  btn.addEventListener("mousedown", (ev) => ev.preventDefault());
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onRead(anchor.text);
  });
  container.appendChild(btn);
}

/** Returns the selected reader text and an anchor point just past the selection end. */
export function readSelectionAnchor(readerEl: HTMLElement): SelectionAnchor {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return HIDDEN_SELECTION;

  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (text.length < 2) return HIDDEN_SELECTION;

  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  if (!el || !readerEl.contains(el) || el.closest("textarea, input, .inline-refine-bar")) {
    return HIDDEN_SELECTION;
  }

  const rects = range.getClientRects();
  const lastRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
  if (lastRect.width === 0 && lastRect.height === 0) return HIDDEN_SELECTION;

  const x = Math.min(window.innerWidth - 40, lastRect.right + 6);
  const y = Math.max(56, lastRect.top + lastRect.height / 2);
  return { visible: true, text, x, y };
}

/** True when cursor (clientX, clientY) is hovering over the active selection or its speaker button. */
export function isHoveringSelection(
  clientX: number,
  clientY: number,
  readerEl: HTMLElement,
  speakerEl: HTMLElement
): boolean {
  const btnRect = speakerEl.getBoundingClientRect();
  if (
    btnRect.width > 0 &&
    clientX >= btnRect.left - 8 &&
    clientX <= btnRect.right + 8 &&
    clientY >= btnRect.top - 8 &&
    clientY <= btnRect.bottom + 8
  ) {
    return true;
  }

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  if (!el || !readerEl.contains(el)) return false;

  const rects = range.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (
      clientX >= r.left - 12 &&
      clientX <= r.right + 36 &&
      clientY >= r.top - 10 &&
      clientY <= r.bottom + 10
    ) {
      return true;
    }
  }
  return false;
}
