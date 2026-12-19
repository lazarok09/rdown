import type { Interaction, RefineMode, Section, SectionView } from "../api";
import { enhanceRenderedMarkdown, renderMarkdownHtml } from "../markdown";
import {
  createInlineRefineBar,
  type RefineJobState,
} from "./refine_popover";

export type TurnEnterDirection = "forward" | "backward" | "fade";

export interface ReaderProps {
  interactions: Interaction[];
  pushedDocs: Section[];
  totalInteractions: number;
  visibleStartIndex: number;
  loadingEarlier: boolean;
  showPrompts: boolean;
  collapseProgressNotes: boolean;
  openRefineSectionId: string | null;
  refineDrafts: Map<string, string>;
  refineJobs: Map<string, RefineJobState>;
  enteringTurns?: Map<string, TurnEnterDirection>;
  highlightedTurnId?: string | null;
  swappingSectionId?: string | null;
  animateSessionEnter?: boolean;
  skillLabel: string;
  onLoadPrevious: () => void;
  onSetSectionView: (sectionId: string, view: SectionView) => void;
  onToggleRefineBar: (sectionId: string) => void;
  onRefineDraftChange: (sectionId: string, text: string) => void;
  onStartRefine: (section: Section, mode: RefineMode, prompt: string) => void;
  onCancelRefine: (jobId: string) => void;
}

export function renderReader(container: HTMLElement, props: ReaderProps): void {
  container.innerHTML = "";

  const doc = document.createElement("div");
  doc.className = props.animateSessionEnter
    ? "reader-column is-session-entering"
    : "reader-column";

  // 1. Upward chunk-loading bar (+1 interaction at a time)
  if (props.visibleStartIndex > 0) {
    const loadBar = document.createElement("button");
    loadBar.type = "button";
    loadBar.className = "load-previous-bar";
    loadBar.disabled = props.loadingEarlier;
    loadBar.innerHTML = `
      <span class="load-prev-left">
        <span class="load-arrow">↑</span>
        <span>${
          props.loadingEarlier
            ? "Loading previous interaction…"
            : `Load previous interaction <span class="load-count">(${props.visibleStartIndex} earlier)</span>`
        }</span>
      </span>
      <kbd class="keycap">[</kbd>
    `;
    loadBar.addEventListener("click", props.onLoadPrevious);
    doc.appendChild(loadBar);
  }

  // 2. Empty state when neither transcript interactions nor pushed docs exist
  if (props.interactions.length === 0 && props.pushedDocs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-canvas";
    empty.innerHTML = `
      <div class="empty-kicker">LIVING DOCUMENTATION READY</div>
      <h2>Waiting for agent output…</h2>
      <p>Send a prompt in your Antigravity terminal on the left, or push any Markdown note with <code>rdown push README.md</code>.</p>
    `;
    doc.appendChild(empty);
    container.appendChild(doc);
    return;
  }

  // 3. Render loaded interactions (chronological order, anchored on latest)
  for (const interaction of props.interactions) {
    const article = document.createElement("article");
    const enterDir = props.enteringTurns?.get(interaction.turn_id);
    const isHighlighted = props.highlightedTurnId === interaction.turn_id;
    article.className = [
      "interaction-block",
      enterDir ? `is-entering-${enterDir}` : "",
      isHighlighted ? "is-turn-highlight" : "",
    ]
      .filter(Boolean)
      .join(" ");
    article.id = `turn-${interaction.index}`;
    article.dataset.turnId = interaction.turn_id;

    // Subtle Swiss turn divider header
    const turnMeta = document.createElement("div");
    turnMeta.className = "turn-divider";
    const turnNum = String(interaction.index + 1).padStart(2, "0");
    turnMeta.innerHTML = `
      <span class="turn-tag">TURN ${turnNum}</span>
      <span class="turn-rule"></span>
      <span class="turn-time">${formatShortTime(interaction.created_at)}</span>
    `;
    article.appendChild(turnMeta);

    // Optional user prompt block (hidden by default!)
    if (props.showPrompts && interaction.user_prompt.trim().length > 0) {
      const promptBox = document.createElement("div");
      promptBox.className = "user-prompt-callout";
      promptBox.innerHTML = `
        <div class="prompt-label">USER PROMPT</div>
        <div class="prompt-text">${escapeHtml(interaction.user_prompt)}</div>
      `;
      article.appendChild(promptBox);
    }

    // Intermediate progress notes (shown expanded while streaming with no primary output yet,
    // collapsed under `▸ N progress updates` once primary response exists)
    if (interaction.progress_notes.length > 0) {
      const details = document.createElement("details");
      details.className = "progress-disclosure";
      const hasPrimary = interaction.sections.length > 0;
      details.open = !hasPrimary || !props.collapseProgressNotes;

      const summary = document.createElement("summary");
      summary.className = "progress-summary";
      const count = interaction.progress_notes.length;
      summary.innerHTML = `
        <span class="progress-caret">▸</span>
        <span>${count} intermediate progress ${count === 1 ? "update" : "updates"}</span>
        ${!hasPrimary ? `<span class="streaming-tag">● WORKING</span>` : ""}
      `;
      details.appendChild(summary);

      const notesBody = document.createElement("div");
      notesBody.className = "progress-notes-body";
      for (const note of interaction.progress_notes) {
        const noteEl = document.createElement("div");
        noteEl.className = "progress-note-item markdown-body";
        noteEl.innerHTML = renderMarkdownHtml(note.raw_markdown, interaction.turn_id);
        notesBody.appendChild(noteEl);
      }
      details.appendChild(notesBody);
      article.appendChild(details);
    }

    // Primary AI Markdown sections
    for (const section of interaction.sections) {
      article.appendChild(renderSectionCard(section, interaction.turn_id, props));
    }

    doc.appendChild(article);
  }

  // 4. Pushed docs (from `rdown push` or MCP `rdown_publish`)
  if (props.pushedDocs.length > 0) {
    const pushedWrap = document.createElement("section");
    pushedWrap.className = "pushed-docs-group";

    const divider = document.createElement("div");
    divider.className = "turn-divider";
    divider.innerHTML = `
      <span class="turn-tag is-cyan">PUBLISHED NOTES (${props.pushedDocs.length})</span>
      <span class="turn-rule"></span>
    `;
    pushedWrap.appendChild(divider);

    for (const pushed of props.pushedDocs) {
      pushedWrap.appendChild(renderSectionCard(pushed, pushed.id, props));
    }
    doc.appendChild(pushedWrap);
  }

  container.appendChild(doc);
  void enhanceRenderedMarkdown(doc);
}

function renderSectionCard(
  section: Section,
  turnId: string,
  props: ReaderProps
): HTMLElement {
  const card = document.createElement("div");
  card.className = "section-card";
  card.dataset.sectionId = section.id;

  const job = props.refineJobs.get(section.id);
  const isStreamingRefine =
    job?.status === "running" && job.mode === "in_place";
  const hasRefined = Boolean(section.refined_markdown && section.refined_markdown.trim().length > 0);
  const showingRefined =
    isStreamingRefine || (hasRefined && section.active_view === "refined");

  if (showingRefined) {
    card.classList.add("is-refined-active");
  }

  // Section chrome bar
  const header = document.createElement("div");
  header.className = "section-toolbar";

  const left = document.createElement("div");
  left.className = "section-toolbar-left";

  if (section.source === "mcp_pushed") {
    const badge = document.createElement("span");
    badge.className = "source-pill is-cyan";
    badge.textContent = "PUBLISHED";
    left.appendChild(badge);
    if (section.title) {
      const titleSpan = document.createElement("span");
      titleSpan.className = "section-pushed-title";
      titleSpan.textContent = section.title;
      left.appendChild(titleSpan);
    }
  } else if (showingRefined) {
    const badge = document.createElement("span");
    badge.className = "source-pill is-amber";
    badge.textContent = isStreamingRefine ? "✦ REFINING…" : "✦ REFINED";
    left.appendChild(badge);
  }

  header.appendChild(left);

  const right = document.createElement("div");
  right.className = "section-toolbar-right";

  // Original | Refined segmented toggle (shown once a refinement exists)
  if (hasRefined && !isStreamingRefine) {
    const seg = document.createElement("div");
    seg.className = "view-segment";

    const origBtn = document.createElement("button");
    origBtn.type = "button";
    origBtn.className =
      section.active_view === "original" ? "seg-btn is-active" : "seg-btn";
    origBtn.textContent = "Original";
    origBtn.addEventListener("click", () => {
      if (section.active_view !== "original") {
        props.onSetSectionView(section.id, "original");
      }
    });

    const refBtn = document.createElement("button");
    refBtn.type = "button";
    refBtn.className =
      section.active_view === "refined"
        ? "seg-btn is-active is-amber"
        : "seg-btn";
    refBtn.textContent = "Refined";
    refBtn.addEventListener("click", () => {
      if (section.active_view !== "refined") {
        props.onSetSectionView(section.id, "refined");
      }
    });

    seg.appendChild(origBtn);
    seg.appendChild(refBtn);
    right.appendChild(seg);
  }

  const refineOpen = props.openRefineSectionId === section.id || Boolean(job);
  const refineBtn = document.createElement("button");
  refineBtn.type = "button";
  refineBtn.className = refineOpen
    ? "section-refine-btn is-open"
    : "section-refine-btn";
  refineBtn.innerHTML = `<span>✦</span><span>Refine</span>`;
  refineBtn.addEventListener("click", () => props.onToggleRefineBar(section.id));
  right.appendChild(refineBtn);

  header.appendChild(right);
  card.appendChild(header);

  // Inline non-overlapping Refine bar (expands cleanly above prose)
  if (refineOpen) {
    const bar = createInlineRefineBar({
      sectionId: section.id,
      draftPrompt: props.refineDrafts.get(section.id) ?? "",
      skillLabel: props.skillLabel,
      activeJob: job,
      onDraftChange: (text) => props.onRefineDraftChange(section.id, text),
      onRunRefine: (mode, prompt) => props.onStartRefine(section, mode, prompt),
      onCancel: props.onCancelRefine,
      onClose: () => props.onToggleRefineBar(section.id),
    });
    card.appendChild(bar);
  }

  // Markdown body
  const body = document.createElement("div");
  body.className =
    props.swappingSectionId === section.id
      ? "section-body markdown-body is-view-swapping"
      : "section-body markdown-body";
  body.dataset.sectionBody = section.id;

  const activeMarkdown = isStreamingRefine
    ? job.streamingText || "_Starting refinement…_"
    : showingRefined && section.refined_markdown
    ? section.refined_markdown
    : section.raw_markdown;

  body.innerHTML = renderMarkdownHtml(activeMarkdown, turnId);
  card.appendChild(body);

  return card;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
