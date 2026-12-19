import type { ApiClient, TtsVoice } from "./api";

export type TtsStatus = "idle" | "loading" | "playing" | "error";

export interface TtsCue {
  text: string;
  element?: HTMLElement | null;
}

export interface TtsSnapshot {
  status: TtsStatus;
  errorMessage: string | null;
  voice: string;
  speed: number;
  skipCodeBlocks: boolean;
  voices: TtsVoice[];
}

export const FALLBACK_VOICES: TtsVoice[] = [
  { id: "alba", name: "Alba", gender: "Female", description: "Warm, conversational narrator" },
  { id: "marius", name: "Marius", gender: "Male", description: "Clear, balanced studio tone" },
  { id: "javert", name: "Javert", gender: "Male", description: "Deep, authoritative delivery" },
  { id: "jean", name: "Jean", gender: "Male", description: "Natural, relaxed pace" },
  { id: "fantine", name: "Fantine", gender: "Female", description: "Soft, expressive reading" },
  { id: "cosette", name: "Cosette", gender: "Female", description: "Bright, crisp articulation" },
  { id: "eponine", name: "Eponine", gender: "Female", description: "Direct, focused technical tone" },
  { id: "azelma", name: "Azelma", gender: "Female", description: "Calm, measured cadence" },
];

/**
 * Minimal Read Aloud player: `play(cues)` reads cues in order through the local
 * Rust Pocket TTS stream, `stop()` cancels. No transport UI, no queues to manage.
 */
export class TtsPlayer {
  private api: ApiClient;
  private onChange: (snap: TtsSnapshot) => void;
  private audioCtx: AudioContext | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private abort: AbortController | null = null;
  private highlighted: HTMLElement | null = null;
  private runId = 0;

  private snap: TtsSnapshot = {
    status: "idle",
    errorMessage: null,
    voice: "alba",
    speed: 1.0,
    skipCodeBlocks: true,
    voices: FALLBACK_VOICES,
  };

  constructor(api: ApiClient, onChange: (snap: TtsSnapshot) => void) {
    this.api = api;
    this.onChange = onChange;
  }

  public getSnapshot(): TtsSnapshot {
    return { ...this.snap };
  }

  public isActive(): boolean {
    return this.snap.status === "loading" || this.snap.status === "playing";
  }

  public applyConfig(opts: {
    voice?: string;
    speed?: number;
    skipCodeBlocks?: boolean;
    voices?: TtsVoice[];
  }): void {
    if (opts.voices && opts.voices.length > 0) this.snap.voices = opts.voices;
    if (opts.voice) this.snap.voice = opts.voice;
    if (typeof opts.speed === "number" && Number.isFinite(opts.speed)) {
      this.snap.speed = Math.max(0.5, Math.min(2.0, opts.speed));
    }
    if (typeof opts.skipCodeBlocks === "boolean") {
      this.snap.skipCodeBlocks = opts.skipCodeBlocks;
    }
  }

  public play(cues: TtsCue[]): void {
    this.cancel();
    if (cues.length === 0) {
      this.setStatus("error", "Nothing readable on screen.");
      return;
    }
    const myRun = this.runId;
    void this.runQueue(cues, myRun);
  }

  public stop(): void {
    this.cancel();
    this.setStatus("idle", null);
  }

  private setStatus(status: TtsStatus, errorMessage: string | null): void {
    this.snap.status = status;
    this.snap.errorMessage = errorMessage;
    this.onChange(this.getSnapshot());
  }

  private cancel(): void {
    this.runId += 1;
    this.abort?.abort();
    this.abort = null;
    for (const src of this.sources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already ended
      }
    }
    this.sources.clear();
    this.highlight(null);
  }

  private highlight(el: HTMLElement | null | undefined): void {
    if (this.highlighted) {
      this.highlighted.classList.remove("tts-reading-active");
      this.highlighted = null;
    }
    if (el && el.isConnected) {
      el.classList.add("tts-reading-active");
      this.highlighted = el;
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  private ctx(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === "closed") {
      this.audioCtx = new AudioContext();
    }
    if (this.audioCtx.state === "suspended") void this.audioCtx.resume();
    return this.audioCtx;
  }

  private async runQueue(cues: TtsCue[], myRun: number): Promise<void> {
    this.setStatus("loading", null);
    try {
      for (const cue of cues) {
        if (this.runId !== myRun) return;
        this.highlight(cue.element);
        await this.speak(cue.text, myRun);
      }
      if (this.runId !== myRun) return;
      this.highlight(null);
      this.setStatus("idle", null);
    } catch (err) {
      if (this.runId !== myRun) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      this.highlight(null);
      this.setStatus("error", err instanceof Error ? err.message : String(err));
    }
  }

  /** Streams one cue's PCM16LE audio and resolves once it finished playing. */
  private async speak(text: string, myRun: number): Promise<void> {
    const controller = new AbortController();
    this.abort = controller;
    const resp = await this.api.streamTts(
      {
        text,
        voice: this.snap.voice,
        normalize_markdown: false,
        skip_code_blocks: this.snap.skipCodeBlocks,
      },
      controller.signal
    );
    const reader = resp.body?.getReader();
    if (!reader) throw new Error("Audio stream unavailable");

    const sampleRate = Number(resp.headers.get("X-TTS-Sample-Rate")) || 24_000;
    const ctx = this.ctx();
    const speed = this.snap.speed;
    let nextStart = ctx.currentTime + 0.04;
    let carry: number | null = null;
    let last: AudioBufferSourceNode | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (this.runId !== myRun) {
        void reader.cancel();
        return;
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      let bytes = value;
      if (carry !== null) {
        bytes = new Uint8Array(value.byteLength + 1);
        bytes[0] = carry;
        bytes.set(value, 1);
        carry = null;
      }
      const usable = bytes.byteLength - (bytes.byteLength % 2);
      if (bytes.byteLength % 2 === 1) carry = bytes[bytes.byteLength - 1];
      if (usable < 2) continue;

      const count = usable / 2;
      const samples = new Float32Array(count);
      const view = new DataView(bytes.buffer, bytes.byteOffset, usable);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;

      const buffer = ctx.createBuffer(1, count, sampleRate);
      buffer.copyToChannel(samples, 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = speed;
      src.connect(ctx.destination);
      nextStart = Math.max(nextStart, ctx.currentTime + 0.015);
      src.start(nextStart);
      nextStart += buffer.duration / speed;
      this.sources.add(src);
      src.onended = () => this.sources.delete(src);
      last = src;

      if (this.snap.status === "loading") this.setStatus("playing", null);
    }

    if (last && this.runId === myRun) {
      const node = last;
      await new Promise<void>((resolve) => {
        node.onended = () => {
          this.sources.delete(node);
          resolve();
        };
      });
    }
  }
}

const BLOCK_SELECTOR = "h1, h2, h3, h4, p, li, blockquote, tr";

/**
 * Builds cues from every turn currently rendered in the reader, top to bottom
 * (e.g. turns 6 → 7 → 8, or just 8). Only AI output is read: prompts, progress
 * notes, code blocks, and diagrams are skipped.
 */
export function cuesFromVisibleTurns(readerEl: HTMLElement): TtsCue[] {
  const turns = Array.from(readerEl.querySelectorAll<HTMLElement>(".interaction-block"));
  const roots =
    turns.length > 0
      ? turns.flatMap((t) => Array.from(t.querySelectorAll<HTMLElement>(".section-body")))
      : Array.from(readerEl.querySelectorAll<HTMLElement>(".section-body"));

  const cues: TtsCue[] = [];
  for (const root of roots) {
    root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR).forEach((el) => {
      if (el.closest(".code-block, .mermaid-block, pre")) return;
      // Avoid reading a container and its nested paragraph twice.
      if ((el.tagName === "BLOCKQUOTE" || el.tagName === "LI") && el.querySelector("p, li")) {
        return;
      }
      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("button, kbd, pre, .code-block").forEach((n) => n.remove());
      const text = (clone.textContent || "").replace(/\s+/g, " ").trim();
      if (!text) return;
      for (const chunk of splitSentences(text)) cues.push({ text: chunk, element: el });
    });
  }
  return cues;
}

export function cuesFromSelection(text: string): TtsCue[] {
  return splitSentences(text.replace(/\s+/g, " ").trim()).map((t) => ({ text: t }));
}

function splitSentences(text: string): string[] {
  if (!text) return [];
  if (text.length <= 240) return [text];
  const parts = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let buf = "";
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    if (buf && buf.length + p.length + 1 > 240) {
      out.push(buf);
      buf = p;
    } else {
      buf = buf ? `${buf} ${p}` : p;
    }
  }
  if (buf) out.push(buf);
  return out;
}
