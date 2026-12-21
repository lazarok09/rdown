import type { ApiClient, TtsVoice } from "./api";
import { decodePcm16LeToFloat32, sonicTimeStretch } from "./sonic";

export type TtsStatus = "idle" | "loading" | "playing" | "paused" | "error";
export type TtsSourceMode = "document" | "selection";

export const TTS_MIN_SPEED = 0.5;
export const TTS_MAX_SPEED = 2.5;
export const TTS_SPEED_STEP = 0.05;
export const TTS_SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5] as const;

const VOLUME_STORAGE_KEY = "rdown_tts_volume";
const MUTED_STORAGE_KEY = "rdown_tts_muted";
const AUTOSCROLL_STORAGE_KEY = "rdown_tts_autoscroll";
const MAX_AUDIO_CACHE_ENTRIES = 48;
/** Average spoken rate at 1.0x (~15 chars/sec ≈ 180 wpm) for duration estimates. */
const EST_CHARS_PER_SEC_1X = 15;
const LIVE_SPEED_COALESCE_MS = 35;

export interface TtsCue {
  text: string;
  blockIndex: number;
  blockTag?: string;
  isHeading?: boolean;
  element?: HTMLElement | null;
}

export interface TtsSnapshot {
  status: TtsStatus;
  dockOpen: boolean;
  sourceMode: TtsSourceMode;
  errorMessage: string | null;
  voice: string;
  speed: number;
  volume: number;
  muted: boolean;
  autoScroll: boolean;
  skipCodeBlocks: boolean;
  voices: TtsVoice[];
  cueIndex: number;
  cueCount: number;
  blockIndex: number;
  blockCount: number;
  currentText: string;
  currentTag: string;
  cueCurrentTime: number;
  cueDuration: number;
  progress: number;
  estimatedRemainingSec: number;
  nextCueBuffered: boolean;
  canPrevCue: boolean;
  canNextCue: boolean;
  canPrevBlock: boolean;
  canNextBlock: boolean;
}

export interface TtsApiLike {
  streamTts: ApiClient["streamTts"];
}

export interface PcmAudioEngine {
  unlock(): void;
  playBuffer(
    samples: Float32Array,
    sampleRate: number,
    offsetSec: number,
    opts?: { crossfadeMs?: number; onEnded?: () => void }
  ): Promise<void>;
  stopBuffer(fadeOutMs?: number): void;
  getCurrentOffsetSec(): number;
  setOutputGain(volume: number, muted: boolean): void;
  dispose(): void;
}

interface CachedCuePcm {
  key: string;
  samples: Float32Array;
  sampleRate: number;
  origDurationSec: number;
}

interface StretchedBufferCache {
  key: string;
  speed: number;
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
}

interface InFlightSynthesis {
  promise: Promise<CachedCuePcm>;
  abort: AbortController;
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

export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1.0;
  const clamped = Math.max(TTS_MIN_SPEED, Math.min(TTS_MAX_SPEED, speed));
  return Math.round(clamped * 100) / 100;
}

export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1.0;
  return Math.max(0, Math.min(1, Math.round(volume * 100) / 100));
}

export function formatSpeedLabel(speed: number): string {
  const fixed = clampSpeed(speed).toFixed(2);
  if (fixed.endsWith("00")) return `${fixed.slice(0, -1)}×`;
  if (fixed.endsWith("0")) return `${fixed.slice(0, -1)}×`;
  return `${fixed}×`;
}

export function formatDurationShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.max(0, Math.round(seconds));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Web Audio PCM engine that plays Sonic-time-stretched buffers at strict 1.0x
 * playbackRate (bypassing Chromium's artifact-prone HTMLAudioElement WSOLA)
 * with clickless envelope crossfades and smooth GainNode volume control.
 */
export class WebAudioPcmEngine implements PcmAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSrc: AudioBufferSourceNode | null = null;
  private activeEnvGain: GainNode | null = null;
  private startedAtCtxTime = 0;
  private startedAtOffsetSec = 0;
  private bufferDurationSec = 0;
  private playing = false;
  private volume = 1.0;
  private muted = false;

  public unlock(): void {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  }

  public async playBuffer(
    samples: Float32Array,
    sampleRate: number,
    offsetSec: number,
    opts?: { crossfadeMs?: number; onEnded?: () => void }
  ): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 24_000;
    const buffer = ctx.createBuffer(1, Math.max(1, samples.length), rate);
    if (samples.length > 0) {
      // Ensure standard ArrayBuffer-backed Float32Array for copyToChannel.
      const channelData = buffer.getChannelData(0);
      channelData.set(samples);
    }

    const clampedOffset = Math.max(
      0,
      Math.min(Math.max(0, buffer.duration - 0.01), offsetSec)
    );
    const fadeSec = Math.max(0.004, Math.min(0.04, (opts?.crossfadeMs ?? 6) / 1000));
    const now = ctx.currentTime;

    // Fade out any currently playing source smoothly (prevents clicks on live speed change/seek).
    this.fadeOutActiveSource(fadeSec);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    // Always 1.0: Sonic handles pitch-preserving speech time-stretching cleanly in PCM!
    src.playbackRate.value = 1.0;

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(1.0, now + fadeSec);

    src.connect(envGain);
    envGain.connect(this.masterGain!);

    this.activeSrc = src;
    this.activeEnvGain = envGain;
    this.startedAtCtxTime = now;
    this.startedAtOffsetSec = clampedOffset;
    this.bufferDurationSec = buffer.duration;
    this.playing = true;

    src.onended = () => {
      if (this.activeSrc === src) {
        this.activeSrc = null;
        this.activeEnvGain = null;
        this.playing = false;
        this.startedAtOffsetSec = buffer.duration;
        try {
          src.disconnect();
          envGain.disconnect();
        } catch {
          // already disconnected
        }
        opts?.onEnded?.();
      }
    };

    src.start(now, clampedOffset);
  }

  public stopBuffer(fadeOutMs = 6): void {
    const offset = this.getCurrentOffsetSec();
    this.startedAtOffsetSec = offset;
    this.playing = false;
    this.fadeOutActiveSource(Math.max(0.002, fadeOutMs / 1000));
  }

  public getCurrentOffsetSec(): number {
    if (!this.playing || !this.ctx) {
      return this.startedAtOffsetSec;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAtCtxTime);
    return Math.min(this.bufferDurationSec, this.startedAtOffsetSec + elapsed);
  }

  public setOutputGain(volume: number, muted: boolean): void {
    this.volume = clampVolume(volume);
    this.muted = muted;
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted ? 0 : this.volume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.012);
  }

  public dispose(): void {
    this.stopBuffer(0);
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.masterGain = null;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioContext();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private fadeOutActiveSource(fadeSec: number): void {
    const prevSrc = this.activeSrc;
    const prevEnv = this.activeEnvGain;
    this.activeSrc = null;
    this.activeEnvGain = null;
    if (!prevSrc) return;

    prevSrc.onended = null;
    if (!this.ctx || !prevEnv || fadeSec <= 0) {
      try {
        prevSrc.stop();
        prevSrc.disconnect();
        prevEnv?.disconnect();
      } catch {
        // already stopped
      }
      return;
    }

    const now = this.ctx.currentTime;
    try {
      prevEnv.gain.cancelScheduledValues(now);
      prevEnv.gain.setValueAtTime(Math.max(0.0001, prevEnv.gain.value), now);
      prevEnv.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      prevSrc.stop(now + fadeSec + 0.004);
      window.setTimeout(() => {
        try {
          prevSrc.disconnect();
          prevEnv.disconnect();
        } catch {
          // ignore
        }
      }, Math.ceil((fadeSec + 0.04) * 1000));
    } catch {
      try {
        prevSrc.stop();
        prevSrc.disconnect();
        prevEnv.disconnect();
      } catch {
        // ignore
      }
    }
  }
}

function readStoredNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "true";
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export interface TtsPlayerOptions {
  engine?: PcmAudioEngine;
}

/**
 * Screen-reader-grade Read Aloud player over Pocket TTS:
 * - Pitch-preserving Sonic (PICOLA) speech time-stretching (0.5x – 2.5x) played via
 *   Web Audio at native 1.0x — completely eliminating Chromium's WSOLA radio-crackle artifacts
 * - Real-time speed changes with clickless crossfade and exact position preservation
 * - Exact-millisecond pause & resume (never restarts from the beginning)
 * - Sentence, paragraph/block, +/-5s seeking & interactive progress scrubbing
 * - Next-cue background prefetching & LRU PCM cache for instant transitions
 */
export class TtsPlayer {
  private api: TtsApiLike;
  private onChange: (snap: TtsSnapshot) => void;
  private engine: PcmAudioEngine;

  private cues: TtsCue[] = [];
  private cueCharOffsets: number[] = [];
  private totalChars = 0;
  private uniqueBlocks: number[] = [];

  private cueIndex = 0;
  private runId = 0;
  private wantPlay = false;

  /** Current playback cursor in original (1.0x) seconds within the current cue. */
  private savedOrigTimeSec = 0;
  private loadedCueIndex = -1;
  private loadedKey: string | null = null;
  private activeOrigDurationSec = 0;
  private activeStretched: StretchedBufferCache | null = null;

  private pcmCache = new Map<string, CachedCuePcm>();
  private inFlight = new Map<string, InFlightSynthesis>();
  private highlighted: HTMLElement | null = null;
  private lastScrolledBlock = -1;

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private speedSwapTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSpeedSwapAt = 0;

  private status: TtsStatus = "idle";
  private dockOpen = false;
  private sourceMode: TtsSourceMode = "document";
  private errorMessage: string | null = null;
  private voice = "alba";
  private speed = 1.0;
  private volume = clampVolume(readStoredNumber(VOLUME_STORAGE_KEY, 1.0));
  private muted = readStoredBool(MUTED_STORAGE_KEY, false);
  private autoScroll = readStoredBool(AUTOSCROLL_STORAGE_KEY, true);
  private skipCodeBlocks = true;
  private voices: TtsVoice[] = FALLBACK_VOICES;

  constructor(
    api: TtsApiLike,
    onChange: (snap: TtsSnapshot) => void,
    opts?: TtsPlayerOptions
  ) {
    this.api = api;
    this.onChange = onChange;
    this.engine = opts?.engine ?? new WebAudioPcmEngine();
    this.engine.setOutputGain(this.volume, this.muted);
  }

  public getSnapshot(): TtsSnapshot {
    const cue = this.cues[this.cueIndex] ?? null;
    const cueCount = this.cues.length;
    const blockCount = this.uniqueBlocks.length;
    const currentBlockPos = cue
      ? Math.max(0, this.uniqueBlocks.indexOf(cue.blockIndex))
      : 0;

    const origDur = this.getCurrentCueOrigDurationSec();
    const origPos = this.getCurrentOrigTimeSec();

    const effSpeed = Math.max(TTS_MIN_SPEED, this.speed);
    const cueDuration = origDur / effSpeed;
    const cueCurrentTime = Math.max(0, Math.min(cueDuration, origPos / effSpeed));

    const progress = this.computeOverallProgress(origPos, origDur);
    const estimatedRemainingSec = this.computeEstimatedRemainingSec(origPos, origDur);

    const nextCue = this.cues[this.cueIndex + 1];
    const nextCueBuffered = nextCue
      ? this.pcmCache.has(this.cacheKey(this.voice, nextCue.text))
      : false;

    return {
      status: this.status,
      dockOpen: this.dockOpen,
      sourceMode: this.sourceMode,
      errorMessage: this.errorMessage,
      voice: this.voice,
      speed: this.speed,
      volume: this.volume,
      muted: this.muted,
      autoScroll: this.autoScroll,
      skipCodeBlocks: this.skipCodeBlocks,
      voices: this.voices,
      cueIndex: cueCount > 0 ? this.cueIndex : 0,
      cueCount,
      blockIndex: blockCount > 0 ? currentBlockPos : 0,
      blockCount,
      currentText: cue?.text ?? "",
      currentTag: cue?.blockTag ?? "",
      cueCurrentTime,
      cueDuration,
      progress,
      estimatedRemainingSec,
      nextCueBuffered,
      canPrevCue: cueCount > 0 && (this.cueIndex > 0 || cueCurrentTime > 0.5),
      canNextCue: cueCount > 0 && this.cueIndex + 1 < cueCount,
      canPrevBlock: blockCount > 0 && currentBlockPos > 0,
      canNextBlock: blockCount > 0 && currentBlockPos + 1 < blockCount,
    };
  }

  public isActive(): boolean {
    return (
      this.status === "loading" ||
      this.status === "playing" ||
      this.status === "paused"
    );
  }

  public isSpeaking(): boolean {
    return this.status === "loading" || this.status === "playing";
  }

  public isPaused(): boolean {
    return this.status === "paused";
  }

  public hasQueue(): boolean {
    return this.cues.length > 0;
  }

  public applyConfig(opts: {
    voice?: string;
    speed?: number;
    skipCodeBlocks?: boolean;
    voices?: TtsVoice[];
  }): void {
    let changed = false;
    if (opts.voices && opts.voices.length > 0) {
      this.voices = opts.voices;
      changed = true;
    }
    if (opts.voice && opts.voice !== this.voice) {
      this.voice = opts.voice;
      changed = true;
    }
    if (typeof opts.speed === "number" && Number.isFinite(opts.speed)) {
      const next = clampSpeed(opts.speed);
      if (next !== this.speed) {
        this.speed = next;
        changed = true;
      }
    }
    if (
      typeof opts.skipCodeBlocks === "boolean" &&
      opts.skipCodeBlocks !== this.skipCodeBlocks
    ) {
      this.skipCodeBlocks = opts.skipCodeBlocks;
      changed = true;
    }
    if (changed) {
      this.emit();
    }
  }

  /** Starts reading a fresh queue of cues, optionally beginning at `startIndex`. */
  public play(
    cues: TtsCue[],
    opts?: { sourceMode?: TtsSourceMode; startIndex?: number }
  ): void {
    // Unlock AudioContext synchronously inside the user gesture!
    this.engine.unlock();
    this.clearSpeedSwapTimer();
    this.stopTickTimer();
    this.abortAllInFlight();
    this.engine.stopBuffer(4);

    if (cues.length === 0) {
      this.cues = [];
      this.cueCharOffsets = [];
      this.totalChars = 0;
      this.uniqueBlocks = [];
      this.cueIndex = 0;
      this.loadedKey = null;
      this.loadedCueIndex = -1;
      this.activeOrigDurationSec = 0;
      this.activeStretched = null;
      this.savedOrigTimeSec = 0;
      this.wantPlay = false;
      this.status = "error";
      this.dockOpen = false;
      this.errorMessage = "Nothing readable on screen.";
      this.highlight(null, "none");
      this.emit();
      return;
    }

    this.cues = cues;
    this.rebuildCueMetrics();
    this.sourceMode = opts?.sourceMode ?? "document";
    this.cueIndex = Math.max(
      0,
      Math.min(cues.length - 1, opts?.startIndex ?? 0)
    );
    this.savedOrigTimeSec = 0;
    this.loadedKey = null;
    this.loadedCueIndex = -1;
    this.activeOrigDurationSec = 0;
    this.activeStretched = null;
    this.lastScrolledBlock = -1;
    this.errorMessage = null;
    this.dockOpen = true;
    this.wantPlay = true;

    const myRun = ++this.runId;
    void this.loadAndPlayCurrent(myRun, 0, 6);
  }

  /** Pauses playback at the exact current millisecond without losing queue or cursor. */
  public pause(): void {
    if (this.status !== "playing" && this.status !== "loading") return;
    this.clearSpeedSwapTimer();
    this.savedOrigTimeSec = this.getCurrentOrigTimeSec();
    this.wantPlay = false;
    this.stopTickTimer();
    this.engine.stopBuffer(8);
    this.status = "paused";
    this.highlightCurrent("paused");
    this.emit();
  }

  /** Resumes from the exact millisecond & cue where playback was paused. */
  public resume(): void {
    if (this.cues.length === 0) return;
    if (this.status === "playing") return;

    const cue = this.cues[this.cueIndex];
    if (!cue) return;

    // Unlock AudioContext synchronously inside the user gesture!
    this.engine.unlock();
    this.clearSpeedSwapTimer();
    this.dockOpen = true;
    this.errorMessage = null;
    this.wantPlay = true;

    const myRun = ++this.runId;
    const key = this.cacheKey(this.voice, cue.text);
    const cached = this.pcmCache.get(key);

    // Fast path: raw PCM is already in memory -> resume immediately from exact millisecond!
    if (cached) {
      void this.playCachedPcm(cached, myRun, this.savedOrigTimeSec, 6);
      return;
    }

    void this.loadAndPlayCurrent(myRun, this.savedOrigTimeSec, 6);
  }

  /** Toggles between pause and resume when active. Returns true if handled. */
  public togglePlayPause(): boolean {
    if (this.status === "playing" || this.status === "loading") {
      this.pause();
      return true;
    }
    if (this.status === "paused" && this.cues.length > 0) {
      this.resume();
      return true;
    }
    return false;
  }

  /** Stops playback completely, clears highlights, and closes the dock. */
  public stop(): void {
    this.runId += 1;
    this.wantPlay = false;
    this.clearSpeedSwapTimer();
    this.stopTickTimer();
    this.abortAllInFlight();
    this.engine.stopBuffer(6);
    this.cues = [];
    this.cueCharOffsets = [];
    this.totalChars = 0;
    this.uniqueBlocks = [];
    this.cueIndex = 0;
    this.loadedKey = null;
    this.loadedCueIndex = -1;
    this.activeOrigDurationSec = 0;
    this.activeStretched = null;
    this.savedOrigTimeSec = 0;
    this.lastScrolledBlock = -1;
    this.status = "idle";
    this.dockOpen = false;
    this.errorMessage = null;
    this.highlight(null, "none");
    this.emit();
  }

  /**
   * Immediately changes speech speed in real time using Sonic pitch-preserving DSP
   * with a clickless crossfade at the exact current spoken position.
   */
  public setSpeed(nextSpeed: number): number {
    const clamped = clampSpeed(nextSpeed);
    if (clamped === this.speed) return clamped;

    const currentOrigSec = this.getCurrentOrigTimeSec();
    this.speed = clamped;

    if (this.status === "playing") {
      this.savedOrigTimeSec = currentOrigSec;
      this.scheduleLiveSpeedSwap();
    } else if (this.status === "paused") {
      this.savedOrigTimeSec = currentOrigSec;
    }

    this.emit();
    return clamped;
  }

  public nudgeSpeed(delta: number): number {
    return this.setSpeed(this.speed + delta);
  }

  /** Immediately updates volume in real time. */
  public setVolume(nextVolume: number): number {
    const clamped = clampVolume(nextVolume);
    this.volume = clamped;
    if (clamped > 0 && this.muted) {
      this.muted = false;
      writeStored(MUTED_STORAGE_KEY, "false");
    }
    writeStored(VOLUME_STORAGE_KEY, String(clamped));
    this.engine.setOutputGain(this.volume, this.muted);
    this.emit();
    return clamped;
  }

  /** Immediately toggles mute in real time. */
  public toggleMute(): boolean {
    this.muted = !this.muted;
    writeStored(MUTED_STORAGE_KEY, String(this.muted));
    this.engine.setOutputGain(this.volume, this.muted);
    this.emit();
    return this.muted;
  }

  /** Switches voice immediately from the current sentence without restarting from cue 0. */
  public setVoice(voiceId: string): void {
    if (!voiceId || voiceId === this.voice) return;
    this.voice = voiceId;
    this.clearSpeedSwapTimer();
    this.loadedKey = null;
    this.loadedCueIndex = -1;
    this.activeStretched = null;
    this.abortAllInFlight();

    if (this.cues.length === 0) {
      this.emit();
      return;
    }

    if (this.status === "playing" || this.status === "loading") {
      this.stopTickTimer();
      this.engine.stopBuffer(6);
      this.savedOrigTimeSec = 0;
      const myRun = ++this.runId;
      void this.loadAndPlayCurrent(myRun, 0, 6);
    } else if (this.status === "paused") {
      this.engine.stopBuffer(4);
      this.savedOrigTimeSec = 0;
      this.emit();
    } else {
      this.emit();
    }
  }

  public setAutoScroll(enabled: boolean): void {
    this.autoScroll = enabled;
    writeStored(AUTOSCROLL_STORAGE_KEY, String(enabled));
    if (enabled && this.isActive()) {
      this.scrollToActiveElement(true);
    }
    this.emit();
  }

  public toggleAutoScroll(): boolean {
    this.setAutoScroll(!this.autoScroll);
    return this.autoScroll;
  }

  public setSkipCodeBlocks(skip: boolean): void {
    if (skip === this.skipCodeBlocks) return;
    this.skipCodeBlocks = skip;
    this.emit();
  }

  /** Scrolls the viewport back to the paragraph currently being read. */
  public locateActiveBlock(): void {
    this.scrollToActiveElement(true);
  }

  public jumpToCue(
    index: number,
    opts?: { autoPlay?: boolean; seekOrigSec?: number }
  ): void {
    if (this.cues.length === 0) return;
    const targetIdx = Math.max(0, Math.min(this.cues.length - 1, index));
    const shouldPlay =
      opts?.autoPlay ??
      (this.status === "playing" || this.status === "loading");
    const seekOrigSec = Math.max(0, opts?.seekOrigSec ?? 0);

    this.clearSpeedSwapTimer();
    this.stopTickTimer();
    this.cueIndex = targetIdx;
    this.savedOrigTimeSec = seekOrigSec;
    this.loadedKey = null;
    this.loadedCueIndex = -1;
    this.activeStretched = null;
    this.errorMessage = null;
    this.engine.stopBuffer(5);

    if (shouldPlay) {
      this.engine.unlock();
      this.wantPlay = true;
      this.dockOpen = true;
      const myRun = ++this.runId;
      void this.loadAndPlayCurrent(myRun, seekOrigSec, 6);
    } else {
      this.wantPlay = false;
      this.status = "paused";
      this.highlightCurrent("paused", true);
      this.emit();
      const cue = this.cues[targetIdx];
      if (cue) {
        void this.ensureCuePcm(cue, false).catch(() => {});
      }
    }
  }

  public prevCue(): void {
    if (this.cues.length === 0) return;
    if (this.cueIndex > 0) {
      this.jumpToCue(this.cueIndex - 1);
    } else {
      this.jumpToCue(0, { seekOrigSec: 0 });
    }
  }

  public nextCue(): void {
    if (this.cues.length === 0) return;
    if (this.cueIndex + 1 < this.cues.length) {
      this.jumpToCue(this.cueIndex + 1);
    }
  }

  public prevBlock(): void {
    if (this.cues.length === 0 || this.uniqueBlocks.length === 0) return;
    const current = this.cues[this.cueIndex];
    if (!current) return;
    const blockPos = this.uniqueBlocks.indexOf(current.blockIndex);
    if (blockPos <= 0) {
      this.jumpToCue(0);
      return;
    }
    const targetBlock = this.uniqueBlocks[blockPos - 1];
    const targetCueIdx = this.cues.findIndex((c) => c.blockIndex === targetBlock);
    if (targetCueIdx >= 0) {
      this.jumpToCue(targetCueIdx);
    }
  }

  public nextBlock(): void {
    if (this.cues.length === 0 || this.uniqueBlocks.length === 0) return;
    const current = this.cues[this.cueIndex];
    if (!current) return;
    const blockPos = this.uniqueBlocks.indexOf(current.blockIndex);
    if (blockPos < 0 || blockPos + 1 >= this.uniqueBlocks.length) return;
    const targetBlock = this.uniqueBlocks[blockPos + 1];
    const targetCueIdx = this.cues.findIndex((c) => c.blockIndex === targetBlock);
    if (targetCueIdx >= 0) {
      this.jumpToCue(targetCueIdx);
    }
  }

  /**
   * Seeks backward or forward by `deltaListenSec` seconds of real listening time,
   * crossing cue boundaries seamlessly when needed.
   */
  public seekRelative(deltaListenSec: number): void {
    if (this.cues.length === 0) return;
    const cue = this.cues[this.cueIndex];
    if (!cue) return;

    const currentOrig = this.getCurrentOrigTimeSec();
    const origDur = this.getCurrentCueOrigDurationSec();
    const deltaOrig = deltaListenSec * Math.max(TTS_MIN_SPEED, this.speed);
    const targetOrig = currentOrig + deltaOrig;

    if (targetOrig < 0) {
      if (this.cueIndex === 0) {
        this.seekInsideCurrentCue(0);
        return;
      }
      const prevCue = this.cues[this.cueIndex - 1];
      const prevCached = prevCue
        ? this.pcmCache.get(this.cacheKey(this.voice, prevCue.text))
        : undefined;
      const prevSeek = prevCached
        ? Math.max(0, prevCached.origDurationSec + targetOrig)
        : 0;
      this.jumpToCue(this.cueIndex - 1, { seekOrigSec: prevSeek });
      return;
    }

    if (origDur > 0 && targetOrig >= origDur - 0.08) {
      if (this.cueIndex + 1 < this.cues.length) {
        this.jumpToCue(this.cueIndex + 1, { seekOrigSec: 0 });
      } else {
        this.seekInsideCurrentCue(Math.max(0, origDur - 0.1));
      }
      return;
    }

    this.seekInsideCurrentCue(targetOrig);
  }

  /** Scrubs to a normalized 0..1 position across the entire reading queue. */
  public seekToFraction(fraction: number): void {
    if (this.cues.length === 0) return;
    const clamped = Math.max(0, Math.min(1, fraction));

    if (this.cues.length === 1) {
      const origDur = this.getCurrentCueOrigDurationSec();
      if (origDur > 0) {
        this.seekInsideCurrentCue(clamped * Math.max(0, origDur - 0.05));
      }
      return;
    }

    const targetChar = clamped * this.totalChars;
    let targetCueIdx = this.cues.length - 1;
    for (let i = 0; i < this.cues.length; i++) {
      const start = this.cueCharOffsets[i];
      const end = start + this.cues[i].text.length;
      if (targetChar <= end || i === this.cues.length - 1) {
        targetCueIdx = i;
        break;
      }
    }

    if (targetCueIdx === this.cueIndex) {
      const start = this.cueCharOffsets[targetCueIdx];
      const len = Math.max(1, this.cues[targetCueIdx].text.length);
      const localFrac = Math.max(0, Math.min(1, (targetChar - start) / len));
      const origDur = this.getCurrentCueOrigDurationSec();
      if (origDur > 0 && this.loadedCueIndex === targetCueIdx) {
        this.seekInsideCurrentCue(localFrac * Math.max(0, origDur - 0.05));
        return;
      }
    }

    this.jumpToCue(targetCueIdx, { seekOrigSec: 0 });
  }

  /** Re-binds DOM block highlights after the reader re-renders (e.g. toggling prompts). */
  public rebindElements(readerEl: HTMLElement): void {
    if (!this.isActive() || this.cues.length === 0) return;
    const blocks = collectReadableBlocks(readerEl, this.skipCodeBlocks);
    for (const cue of this.cues) {
      if (cue.blockIndex >= 0 && cue.blockIndex < blocks.length) {
        cue.element = blocks[cue.blockIndex];
      }
    }
    this.highlightCurrent(this.status === "paused" ? "paused" : "playing", false);
  }

  /** Releases engine resources and caches. */
  public dispose(): void {
    this.stop();
    this.pcmCache.clear();
    this.engine.dispose();
  }

  private scheduleLiveSpeedSwap(): void {
    const now = Date.now();
    const elapsed = now - this.lastSpeedSwapAt;
    if (elapsed >= LIVE_SPEED_COALESCE_MS && this.speedSwapTimer === null) {
      this.performLiveSpeedSwap();
      return;
    }
    this.clearSpeedSwapTimer();
    this.speedSwapTimer = setTimeout(() => {
      this.speedSwapTimer = null;
      this.performLiveSpeedSwap();
    }, LIVE_SPEED_COALESCE_MS);
  }

  private performLiveSpeedSwap(): void {
    if (this.status !== "playing" || !this.wantPlay) return;
    const cue = this.cues[this.cueIndex];
    if (!cue) return;
    const key = this.cacheKey(this.voice, cue.text);
    const cached = this.pcmCache.get(key);
    if (!cached) return;

    this.lastSpeedSwapAt = Date.now();
    const currentOrigSec = this.getCurrentOrigTimeSec();
    this.savedOrigTimeSec = currentOrigSec;
    const myRun = ++this.runId;
    void this.playCachedPcm(cached, myRun, currentOrigSec, 12);
  }

  private clearSpeedSwapTimer(): void {
    if (this.speedSwapTimer !== null) {
      clearTimeout(this.speedSwapTimer);
      this.speedSwapTimer = null;
    }
  }

  private seekInsideCurrentCue(origTimeSec: number): void {
    const origDur = this.getCurrentCueOrigDurationSec();
    const clamped = Math.max(0, origDur > 0 ? Math.min(origDur, origTimeSec) : origTimeSec);
    this.savedOrigTimeSec = clamped;

    if (this.status === "playing") {
      const cue = this.cues[this.cueIndex];
      const cached = cue ? this.pcmCache.get(this.cacheKey(this.voice, cue.text)) : undefined;
      if (cached) {
        const myRun = ++this.runId;
        void this.playCachedPcm(cached, myRun, clamped, 8);
        return;
      }
    }

    this.emit();
  }

  private async loadAndPlayCurrent(
    myRun: number,
    seekOrigSec: number,
    crossfadeMs: number
  ): Promise<void> {
    const cue = this.cues[this.cueIndex];
    if (!cue) return;

    const key = this.cacheKey(this.voice, cue.text);
    const cachedNow = this.pcmCache.get(key);
    if (cachedNow) {
      await this.playCachedPcm(cachedNow, myRun, seekOrigSec, crossfadeMs);
      return;
    }

    this.status = "loading";
    this.errorMessage = null;
    this.highlightCurrent("playing", true);
    this.emit();

    try {
      const pcm = await this.ensureCuePcm(cue, true);
      if (this.runId !== myRun) return;
      await this.playCachedPcm(pcm, myRun, seekOrigSec, crossfadeMs);
    } catch (err) {
      if (this.runId !== myRun) return;
      if (isAbortError(err)) return;
      this.wantPlay = false;
      this.stopTickTimer();
      this.status = "error";
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.highlight(null, "none");
      this.emit();
    }
  }

  private async playCachedPcm(
    pcm: CachedCuePcm,
    myRun: number,
    seekOrigSec: number,
    crossfadeMs: number
  ): Promise<void> {
    this.loadedKey = pcm.key;
    this.loadedCueIndex = this.cueIndex;
    this.activeOrigDurationSec = pcm.origDurationSec;

    const clampedOrigSeek =
      pcm.origDurationSec > 0
        ? Math.max(0, Math.min(Math.max(0, pcm.origDurationSec - 0.03), seekOrigSec))
        : 0;
    this.savedOrigTimeSec = clampedOrigSeek;

    // User may have clicked Pause while synthesis was in flight.
    if (!this.wantPlay) {
      this.status = "paused";
      this.highlightCurrent("paused", false);
      this.emit();
      return;
    }

    const stretched = this.getOrBuildStretched(pcm, this.speed);
    const stretchedOffset =
      pcm.origDurationSec > 0
        ? (clampedOrigSeek / pcm.origDurationSec) * stretched.durationSec
        : 0;

    this.status = "playing";
    this.errorMessage = null;
    this.highlightCurrent("playing", true);
    this.emit();

    try {
      await this.engine.playBuffer(
        stretched.samples,
        stretched.sampleRate,
        stretchedOffset,
        {
          crossfadeMs,
          onEnded: () => this.handleCueEnded(myRun),
        }
      );
      if (this.runId !== myRun || !this.wantPlay) return;
      this.startTickTimer();
      this.prefetchNextCue();
    } catch (err) {
      if (this.runId !== myRun || !this.wantPlay) return;
      if (isAbortError(err)) return;
      this.wantPlay = false;
      this.stopTickTimer();
      this.status = "error";
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.emit();
    }
  }

  private handleCueEnded(myRun: number): void {
    if (this.runId !== myRun || !this.wantPlay || this.status !== "playing") {
      return;
    }
    this.stopTickTimer();
    if (this.cueIndex + 1 < this.cues.length) {
      this.cueIndex += 1;
      this.savedOrigTimeSec = 0;
      const nextRun = ++this.runId;
      void this.loadAndPlayCurrent(nextRun, 0, 5);
    } else {
      this.wantPlay = false;
      this.savedOrigTimeSec = 0;
      this.loadedKey = null;
      this.loadedCueIndex = -1;
      this.activeOrigDurationSec = 0;
      this.activeStretched = null;
      this.status = "idle";
      this.dockOpen = false;
      this.highlight(null, "none");
      this.emit();
    }
  }

  private getOrBuildStretched(pcm: CachedCuePcm, speed: number): StretchedBufferCache {
    if (
      this.activeStretched &&
      this.activeStretched.key === pcm.key &&
      Math.abs(this.activeStretched.speed - speed) < 0.001
    ) {
      return this.activeStretched;
    }
    const samples = sonicTimeStretch(pcm.samples, pcm.sampleRate, speed);
    const durationSec = samples.length / pcm.sampleRate;
    const built: StretchedBufferCache = {
      key: pcm.key,
      speed,
      samples,
      sampleRate: pcm.sampleRate,
      durationSec,
    };
    this.activeStretched = built;
    return built;
  }

  private async ensureCuePcm(
    cue: TtsCue,
    isPriority: boolean
  ): Promise<CachedCuePcm> {
    const key = this.cacheKey(this.voice, cue.text);
    const cached = this.pcmCache.get(key);
    if (cached) {
      this.pcmCache.delete(key);
      this.pcmCache.set(key, cached);
      return cached;
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing.promise;
    }

    // Abort competing non-matching prefetches so Pocket TTS's gen_lock is free immediately.
    if (isPriority) {
      for (const [k, req] of this.inFlight.entries()) {
        if (k !== key) {
          req.abort.abort();
          this.inFlight.delete(k);
        }
      }
    }

    const abort = new AbortController();
    const promise = this.fetchCuePcm(cue.text, this.voice, key, abort.signal).finally(
      () => {
        if (this.inFlight.get(key)?.abort === abort) {
          this.inFlight.delete(key);
        }
      }
    );
    this.inFlight.set(key, { promise, abort });
    return promise;
  }

  private async fetchCuePcm(
    text: string,
    voice: string,
    key: string,
    signal: AbortSignal
  ): Promise<CachedCuePcm> {
    const resp = await this.api.streamTts(
      {
        text,
        voice,
        normalize_markdown: false,
        skip_code_blocks: this.skipCodeBlocks,
      },
      signal
    );

    const sampleRate = Number(resp.headers.get("X-TTS-Sample-Rate")) || 24_000;
    const chunks: Uint8Array[] = [];

    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (signal.aborted) {
            void reader.cancel();
            throw createAbortError();
          }
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
          }
        }
      } catch (err) {
        void reader.cancel().catch(() => {});
        throw err;
      }
    } else {
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 0) {
        chunks.push(new Uint8Array(buf));
      }
    }

    const samples = decodePcm16LeToFloat32(chunks);
    if (samples.length === 0) {
      throw new Error("Pocket TTS returned empty audio for this selection.");
    }

    const entry: CachedCuePcm = {
      key,
      samples,
      sampleRate,
      origDurationSec: samples.length / sampleRate,
    };
    this.putCache(entry);
    return entry;
  }

  private prefetchNextCue(): void {
    const nextCue = this.cues[this.cueIndex + 1];
    if (!nextCue) return;
    const key = this.cacheKey(this.voice, nextCue.text);
    if (this.pcmCache.has(key) || this.inFlight.has(key)) return;
    void this.ensureCuePcm(nextCue, false)
      .then(() => {
        if (this.isActive()) this.emit();
      })
      .catch(() => {
        // Prefetch errors are silent; foreground load surfaces real errors.
      });
  }

  private putCache(entry: CachedCuePcm): void {
    if (this.pcmCache.has(entry.key)) {
      this.pcmCache.delete(entry.key);
    }
    this.pcmCache.set(entry.key, entry);

    while (this.pcmCache.size > MAX_AUDIO_CACHE_ENTRIES) {
      const oldestKey = this.pcmCache.keys().next().value;
      if (!oldestKey || oldestKey === this.loadedKey) break;
      this.pcmCache.delete(oldestKey);
    }
  }

  private abortAllInFlight(): void {
    for (const req of this.inFlight.values()) {
      req.abort.abort();
    }
    this.inFlight.clear();
  }

  private startTickTimer(): void {
    this.stopTickTimer();
    this.tickTimer = setInterval(() => {
      if (this.status !== "playing") {
        this.stopTickTimer();
        return;
      }
      this.savedOrigTimeSec = this.getCurrentOrigTimeSec();
      this.emit();
    }, 100);
  }

  private stopTickTimer(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private cacheKey(voice: string, text: string): string {
    return `${voice}\0${text}`;
  }

  private rebuildCueMetrics(): void {
    this.cueCharOffsets = [];
    let acc = 0;
    const blocks: number[] = [];
    let prevBlock = -1;
    for (const cue of this.cues) {
      this.cueCharOffsets.push(acc);
      acc += Math.max(1, cue.text.length);
      if (cue.blockIndex !== prevBlock) {
        blocks.push(cue.blockIndex);
        prevBlock = cue.blockIndex;
      }
    }
    this.totalChars = Math.max(1, acc);
    this.uniqueBlocks = blocks;
  }

  private getCurrentOrigTimeSec(): number {
    if (
      this.status === "playing" &&
      this.loadedCueIndex === this.cueIndex &&
      this.activeStretched &&
      this.activeStretched.durationSec > 0 &&
      this.activeOrigDurationSec > 0
    ) {
      const stretchedPos = this.engine.getCurrentOffsetSec();
      const frac = Math.max(
        0,
        Math.min(1, stretchedPos / this.activeStretched.durationSec)
      );
      return frac * this.activeOrigDurationSec;
    }
    return this.savedOrigTimeSec;
  }

  private getCurrentCueOrigDurationSec(): number {
    if (this.loadedCueIndex === this.cueIndex && this.activeOrigDurationSec > 0) {
      return this.activeOrigDurationSec;
    }
    const cue = this.cues[this.cueIndex];
    if (!cue) return 0;
    const cached = this.pcmCache.get(this.cacheKey(this.voice, cue.text));
    if (cached && cached.origDurationSec > 0) return cached.origDurationSec;
    return cue.text.length / EST_CHARS_PER_SEC_1X;
  }

  private computeOverallProgress(origPos: number, origDur: number): number {
    if (this.cues.length === 0) return 0;
    const cue = this.cues[this.cueIndex];
    if (!cue) return 0;
    const cueStart = this.cueCharOffsets[this.cueIndex] ?? 0;
    const cueLen = Math.max(1, cue.text.length);
    const localFrac = origDur > 0 ? Math.max(0, Math.min(1, origPos / origDur)) : 0;
    return Math.max(0, Math.min(1, (cueStart + cueLen * localFrac) / this.totalChars));
  }

  private computeEstimatedRemainingSec(origPos: number, origDur: number): number {
    if (this.cues.length === 0) return 0;
    const currentRem1x = Math.max(0, origDur - origPos);
    let future1x = 0;
    for (let i = this.cueIndex + 1; i < this.cues.length; i++) {
      const c = this.cues[i];
      const cached = this.pcmCache.get(this.cacheKey(this.voice, c.text));
      future1x +=
        cached && cached.origDurationSec > 0
          ? cached.origDurationSec
          : c.text.length / EST_CHARS_PER_SEC_1X;
    }
    return (currentRem1x + future1x) / Math.max(TTS_MIN_SPEED, this.speed);
  }

  private highlightCurrent(mode: "playing" | "paused", allowScroll = false): void {
    const cue = this.cues[this.cueIndex];
    this.highlight(cue?.element ?? null, mode);
    if (allowScroll && this.autoScroll && cue && cue.blockIndex !== this.lastScrolledBlock) {
      this.lastScrolledBlock = cue.blockIndex;
      this.scrollToActiveElement(false);
    }
  }

  private highlight(
    el: HTMLElement | null | undefined,
    mode: "playing" | "paused" | "none"
  ): void {
    if (this.highlighted && this.highlighted !== el) {
      this.highlighted.classList.remove("tts-reading-active", "tts-reading-paused");
      this.highlighted = null;
    }
    if (!el || mode === "none" || !el.isConnected) {
      if (this.highlighted) {
        this.highlighted.classList.remove("tts-reading-active", "tts-reading-paused");
        this.highlighted = null;
      }
      return;
    }
    el.classList.toggle("tts-reading-active", mode === "playing");
    el.classList.toggle("tts-reading-paused", mode === "paused");
    this.highlighted = el;
  }

  private scrollToActiveElement(force: boolean): void {
    const el = this.cues[this.cueIndex]?.element;
    if (!el || !el.isConnected) return;
    if (typeof el.scrollIntoView !== "function") return;
    if (!force && isElementComfortablyVisible(el)) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  private emit(): void {
    this.onChange(this.getSnapshot());
  }
}

function isElementComfortablyVisible(el: HTMLElement): boolean {
  if (typeof window === "undefined") return true;
  const rect = el.getBoundingClientRect();
  const topMargin = 80;
  const bottomMargin = 148;
  return rect.top >= topMargin && rect.bottom <= window.innerHeight - bottomMargin;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Aborted", "AbortError");
  }
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      err instanceof DOMException &&
      err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

const PROSE_BLOCK_SELECTOR = "h1, h2, h3, h4, p, li, blockquote, tr";
const ALL_BLOCK_SELECTOR = "h1, h2, h3, h4, p, li, blockquote, tr, pre";

/**
 * Collects readable DOM blocks in reading order and stamps `data-tts-block-index`
 * on each block so click-to-read-from-here and DOM rebinding work reliably.
 */
export function collectReadableBlocks(
  readerEl: HTMLElement,
  skipCodeBlocks = true
): HTMLElement[] {
  const turns = Array.from(readerEl.querySelectorAll<HTMLElement>(".interaction-block"));
  const roots =
    turns.length > 0
      ? [
          ...turns.flatMap((t) => Array.from(t.querySelectorAll<HTMLElement>(".section-body"))),
          ...Array.from(
            readerEl.querySelectorAll<HTMLElement>(".pushed-docs-group .section-body")
          ),
        ]
      : Array.from(readerEl.querySelectorAll<HTMLElement>(".section-body"));

  const selector = skipCodeBlocks ? PROSE_BLOCK_SELECTOR : ALL_BLOCK_SELECTOR;
  const blocks: HTMLElement[] = [];

  for (const root of roots) {
    root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (el.closest(".mermaid-block")) return;
      if (skipCodeBlocks && el.closest(".code-block, pre")) return;
      if (!skipCodeBlocks && el.tagName !== "PRE" && el.closest(".code-block, pre")) return;
      if ((el.tagName === "BLOCKQUOTE" || el.tagName === "LI") && el.querySelector("p, li")) {
        return;
      }
      const text = extractReadableBlockText(el, skipCodeBlocks);
      if (!text) return;
      el.dataset.ttsBlockIndex = String(blocks.length);
      blocks.push(el);
    });
  }

  return blocks;
}

function extractReadableBlockText(el: HTMLElement, skipCodeBlocks: boolean): string {
  const clone = el.cloneNode(true) as HTMLElement;
  const stripSel = skipCodeBlocks ? "button, kbd, pre, .code-block" : "button, kbd";
  clone.querySelectorAll(stripSel).forEach((n) => n.remove());
  return (clone.textContent || "").replace(/\s+/g, " ").trim();
}

/**
 * Builds cues from every turn currently rendered in the reader, top to bottom.
 * Optionally locates `startFromElement` so callers can "Read from here".
 */
export function cuesFromVisibleTurns(
  readerEl: HTMLElement,
  opts?: { skipCodeBlocks?: boolean; startFromElement?: HTMLElement | null }
): { cues: TtsCue[]; startIndex: number } {
  const skipCodeBlocks = opts?.skipCodeBlocks ?? true;
  const blocks = collectReadableBlocks(readerEl, skipCodeBlocks);
  const cues: TtsCue[] = [];
  let startIndex = 0;

  const targetBlock = opts?.startFromElement
    ? findNearestReadableBlock(opts.startFromElement, blocks)
    : null;

  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
    const el = blocks[blockIdx];
    const text = extractReadableBlockText(el, skipCodeBlocks);
    if (!text) continue;

    if (targetBlock && el === targetBlock) {
      startIndex = cues.length;
    }

    const tag = el.tagName.toUpperCase();
    const isHeading = /^H[1-6]$/.test(tag);
    const sentences = splitSentences(text, { shortFirst: cues.length === startIndex });
    for (const chunk of sentences) {
      cues.push({
        text: chunk,
        blockIndex: blockIdx,
        blockTag: tag,
        isHeading,
        element: el,
      });
    }
  }

  return { cues, startIndex };
}

function findNearestReadableBlock(
  node: HTMLElement,
  blocks: HTMLElement[]
): HTMLElement | null {
  for (const b of blocks) {
    if (b === node || b.contains(node)) return b;
  }
  for (const b of blocks) {
    if (node.contains(b)) return b;
  }
  return null;
}

export function cuesFromSelection(
  text: string,
  anchorElement?: HTMLElement | null
): TtsCue[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  return splitSentences(cleaned, { shortFirst: true }).map((t) => ({
    text: t,
    blockIndex: 0,
    blockTag: anchorElement?.tagName?.toUpperCase() || "SELECTION",
    isHeading: false,
    element: anchorElement ?? null,
  }));
}

/**
 * Splits text into natural spoken sentences/clauses.
 * Keeps the first chunk concise (`shortFirst`) so first-sentence playback starts fast,
 * and breaks long unpunctuated spans on clause boundaries or word boundaries.
 */
export function splitSentences(
  text: string,
  opts?: { maxLen?: number; shortFirst?: boolean }
): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const maxLen = opts?.maxLen ?? 210;
  const firstMaxLen = opts?.shortFirst ? Math.min(maxLen, 150) : maxLen;

  const rawSentences = cleaned.match(/[^.!?…]+(?:[.!?…]+(?:\s+|$)|$)/g) ?? [cleaned];
  const atoms: string[] = [];

  for (const raw of rawSentences) {
    const s = raw.trim();
    if (!s) continue;
    const limit = atoms.length === 0 ? firstMaxLen : maxLen;
    if (s.length <= limit) {
      atoms.push(s);
    } else {
      atoms.push(...splitLongClause(s, limit));
    }
  }

  const out: string[] = [];
  let buf = "";
  for (const part of atoms) {
    if (opts?.shortFirst && out.length === 0 && buf.length >= 24) {
      out.push(buf);
      buf = part;
      continue;
    }
    const limit = out.length === 0 ? firstMaxLen : maxLen;
    if (buf && buf.length + part.length + 1 > limit) {
      out.push(buf);
      buf = part;
    } else {
      buf = buf ? `${buf} ${part}` : part;
    }
  }
  if (buf) out.push(buf);
  return out;
}

function splitLongClause(sentence: string, maxLen: number): string[] {
  const pieces = sentence.split(/(?<=[,;:\u2014])\s+/);
  const out: string[] = [];
  let buf = "";

  const flush = () => {
    if (buf.trim()) out.push(buf.trim());
    buf = "";
  };

  for (const piece of pieces) {
    const p = piece.trim();
    if (!p) continue;
    if (p.length > maxLen) {
      flush();
      out.push(...splitByWords(p, maxLen));
    } else if (buf && buf.length + p.length + 1 > maxLen) {
      flush();
      buf = p;
    } else {
      buf = buf ? `${buf} ${p}` : p;
    }
  }
  flush();
  return out;
}

function splitByWords(text: string, maxLen: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let buf = "";
  for (const w of words) {
    if (!w) continue;
    if (buf && buf.length + w.length + 1 > maxLen) {
      out.push(buf);
      buf = w;
    } else {
      buf = buf ? `${buf} ${w}` : w;
    }
  }
  if (buf) out.push(buf);
  return out;
}
