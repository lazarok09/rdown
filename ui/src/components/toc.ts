import type { TocEntry } from "../api";

export interface TocProps {
  toc: TocEntry[];
  visibleStartIndex: number;
  activeTurnId: string | null;
  activeHeadingId: string | null;
  onJumpToTurn: (interactionIndex: number, turnId: string) => void;
  onJumpToHeading: (interactionIndex: number, turnId: string, slug: string) => void;
}

export function renderToc(container: HTMLElement, props: TocProps): void {
  container.innerHTML = "";

  const header = document.createElement("div");
  header.className = "toc-header";
  header.innerHTML = `
    <span class="toc-kicker">INDEX // ${props.toc.length} ${props.toc.length === 1 ? "TURN" : "TURNS"}</span>
    <span class="toc-range">${
      props.toc.length === 0
        ? "EMPTY"
        : `SHOWING ${props.visibleStartIndex + 1}–${props.toc.length}`
    }</span>
  `;
  container.appendChild(header);

  const list = document.createElement("nav");
  list.className = "toc-list";
  list.setAttribute("aria-label", "Session Table of Contents");

  if (props.toc.length === 0) {
    const empty = document.createElement("div");
    empty.className = "toc-empty";
    empty.textContent = "Waiting for responses…";
    list.appendChild(empty);
    container.appendChild(list);
    return;
  }

  for (const entry of props.toc) {
    const isLoaded = entry.interaction_index >= props.visibleStartIndex;
    const isActiveTurn = props.activeTurnId === entry.turn_id;

    const item = document.createElement("div");
    item.className = [
      "toc-turn",
      isLoaded ? "is-loaded" : "is-unloaded",
      isActiveTurn ? "is-active" : "",
    ]
      .filter(Boolean)
      .join(" ");
    item.dataset.turnId = entry.turn_id;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toc-turn-btn";
    btn.title = isLoaded
      ? entry.title
      : `${entry.title} (click to load and jump)`;

    const idxLabel = String(entry.interaction_index + 1).padStart(2, "0");
    const badges: string[] = [];
    if (entry.is_streaming) {
      badges.push(`<span class="toc-dot is-live" title="Streaming"></span>`);
    } else if (entry.has_refinement) {
      badges.push(`<span class="toc-dot is-amber" title="Has refined view"></span>`);
    }
    if (!isLoaded) {
      badges.push(`<span class="toc-unloaded-tag">↑</span>`);
    }

    btn.innerHTML = `
      <span class="toc-num">${idxLabel}</span>
      <span class="toc-title">${escapeHtml(entry.title)}</span>
      <span class="toc-badges">${badges.join("")}</span>
    `;

    btn.addEventListener("click", () => {
      props.onJumpToTurn(entry.interaction_index, entry.turn_id);
    });
    item.appendChild(btn);

    // Show H2/H3 sub-headings for loaded turns
    if (isLoaded && entry.headings.length > 0) {
      const subList = document.createElement("div");
      subList.className = "toc-subheadings";
      for (const h of entry.headings) {
        const headingDomId = `${entry.turn_id}--${h.slug}`;
        const subBtn = document.createElement("button");
        subBtn.type = "button";
        subBtn.className = [
          "toc-sub-btn",
          h.level === 3 ? "is-h3" : "is-h2",
          props.activeHeadingId === headingDomId ? "is-active" : "",
        ]
          .filter(Boolean)
          .join(" ");
        subBtn.textContent = h.text;
        subBtn.addEventListener("click", () => {
          props.onJumpToHeading(entry.interaction_index, entry.turn_id, h.slug);
        });
        subList.appendChild(subBtn);
      }
      item.appendChild(subList);
    }

    list.appendChild(item);
  }

  container.appendChild(list);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
