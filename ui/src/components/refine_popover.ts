import type { RefineMode } from "../api";

export interface RefineJobState {
  jobId: string;
  sectionId: string;
  mode: RefineMode;
  streamingText: string;
  status: "running" | "error" | "sent";
  errorMessage?: string;
  suggestedPrompt?: string | null;
}

export interface RefineBarProps {
  sectionId: string;
  draftPrompt: string;
  skillLabel: string;
  activeJob?: RefineJobState;
  onDraftChange: (text: string) => void;
  onRunRefine: (mode: RefineMode, prompt: string) => void;
  onCancel: (jobId: string) => void;
  onClose: () => void;
}

/**
 * Inline non-overlapping Refine bar (V3 Swiss Precision Grid pattern).
 * Pushes section prose down smoothly so the user can read the exact section
 * while typing instructions or watching tokens stream.
 */
export function createInlineRefineBar(props: RefineBarProps): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "inline-refine-bar";
  bar.dataset.sectionId = props.sectionId;

  const isRunning = props.activeJob?.status === "running";

  const topRow = document.createElement("div");
  topRow.className = "refine-bar-header";
  topRow.innerHTML = `
    <div class="refine-bar-title">
      <span class="refine-spark">✦</span>
      <span>REFINE SECTION</span>
      <span class="refine-skill-tag">${escapeHtml(props.skillLabel)}</span>
    </div>
    <button type="button" class="refine-close-btn" title="Close (Esc)">✕</button>
  `;
  topRow
    .querySelector(".refine-close-btn")
    ?.addEventListener("click", props.onClose);
  bar.appendChild(topRow);

  const textarea = document.createElement("textarea");
  textarea.className = "refine-textarea";
  textarea.rows = 2;
  textarea.disabled = isRunning;
  textarea.value = props.draftPrompt;
  textarea.placeholder =
    "Optional instruction (leave empty for 1-click Skill readability rewrite — e.g. 'turn into checklist', 'summarize tradeoffs', 'resume this topic')…";
  textarea.addEventListener("input", () => {
    props.onDraftChange(textarea.value);
  });
  textarea.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter" && !isRunning) {
      ev.preventDefault();
      props.onRunRefine("in_place", textarea.value);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      props.onClose();
    }
  });
  bar.appendChild(textarea);

  const actions = document.createElement("div");
  actions.className = "refine-actions";

  if (isRunning && props.activeJob) {
    const runningBadge = document.createElement("span");
    runningBadge.className = "refine-running-indicator";
    runningBadge.innerHTML = `<span class="live-dot"></span><span>${
      props.activeJob.mode === "in_place"
        ? "Streaming refined Markdown…"
        : "Sending to Antigravity session…"
    }</span>`;
    actions.appendChild(runningBadge);

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-danger";
    cancelBtn.textContent = "Cancel";
    const jobId = props.activeJob.jobId;
    cancelBtn.addEventListener("click", () => props.onCancel(jobId));
    actions.appendChild(cancelBtn);
  } else {
    const leftHint = document.createElement("span");
    leftHint.className = "refine-hint";
    leftHint.innerHTML = `<kbd class="keycap">Ctrl+↵</kbd> In-place rewrite (never clutters terminal)`;
    actions.appendChild(leftHint);

    const btnGroup = document.createElement("div");
    btnGroup.className = "refine-btn-group";

    const sendSessionBtn = document.createElement("button");
    sendSessionBtn.type = "button";
    sendSessionBtn.className = "btn btn-secondary";
    sendSessionBtn.title = "Continue the live Antigravity session via agy -r";
    sendSessionBtn.textContent = "Send to Session";
    sendSessionBtn.addEventListener("click", () => {
      props.onRunRefine("send_to_session", textarea.value);
    });

    const refineBtn = document.createElement("button");
    refineBtn.type = "button";
    refineBtn.className = "btn btn-primary";
    refineBtn.innerHTML = `<span>✦ Refine</span>`;
    refineBtn.addEventListener("click", () => {
      props.onRunRefine("in_place", textarea.value);
    });

    btnGroup.appendChild(sendSessionBtn);
    btnGroup.appendChild(refineBtn);
    actions.appendChild(btnGroup);
  }

  bar.appendChild(actions);

  if (props.activeJob?.status === "error" && props.activeJob.errorMessage) {
    const notice = document.createElement("div");
    notice.className = "refine-error-banner";

    const msg = document.createElement("div");
    msg.className = "refine-error-msg";
    msg.textContent = props.activeJob.errorMessage;
    notice.appendChild(msg);

    if (props.activeJob.suggestedPrompt) {
      const promptText = props.activeJob.suggestedPrompt;
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-amber";
      copyBtn.textContent = "Copy Contextual Prompt";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(promptText);
          copyBtn.textContent = "Copied for Terminal ✓";
        } catch {
          copyBtn.textContent = "Copy failed";
        }
      });
      notice.appendChild(copyBtn);
    }

    bar.appendChild(notice);
  } else if (props.activeJob?.status === "sent") {
    const sent = document.createElement("div");
    sent.className = "refine-success-banner";
    sent.textContent =
      "Sent to Antigravity session — the new turn will stream in automatically.";
    bar.appendChild(sent);
  }

  return bar;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
