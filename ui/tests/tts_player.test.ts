import { describe, expect, test } from "bun:test";
import {
  clampSpeed,
  cuesFromSelection,
  formatSpeedLabel,
  splitSentences,
  TtsPlayer,
  type PcmAudioEngine,
  type TtsCue,
  type TtsSnapshot,
} from "../src/tts_player";

class FakePcmEngine implements PcmAudioEngine {
  public unlockCalls = 0;
  public playCalls = 0;
  public stopCalls = 0;
  public lastSamples: Float32Array = new Float32Array(0);
  public lastSampleRate = 24_000;
  public lastOffsetSec = 0;
  public lastCrossfadeMs = 0;
  public currentOffsetSec = 0;
  public playing = false;
  public volume = 1.0;
  public muted = false;
  private onEndedCb: (() => void) | null = null;

  public unlock(): void {
    this.unlockCalls += 1;
  }

  public async playBuffer(
    samples: Float32Array,
    sampleRate: number,
    offsetSec: number,
    opts?: { crossfadeMs?: number; onEnded?: () => void }
  ): Promise<void> {
    this.playCalls += 1;
    this.lastSamples = samples;
    this.lastSampleRate = sampleRate;
    this.lastOffsetSec = offsetSec;
    this.currentOffsetSec = offsetSec;
    this.lastCrossfadeMs = opts?.crossfadeMs ?? 0;
    this.onEndedCb = opts?.onEnded ?? null;
    this.playing = true;
  }

  public stopBuffer(): void {
    this.stopCalls += 1;
    this.playing = false;
    this.onEndedCb = null;
  }

  public getCurrentOffsetSec(): number {
    return this.currentOffsetSec;
  }

  public setOutputGain(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
  }

  public dispose(): void {
    this.stopBuffer();
  }

  public triggerEnded(): void {
    if (!this.playing) return;
    this.playing = false;
    const cb = this.onEndedCb;
    this.onEndedCb = null;
    cb?.();
  }
}

function makePcmVoiceResponse(durationSec: number, sampleRate = 24_000): Response {
  const sampleCount = Math.round(durationSec * sampleRate);
  const bytes = new Uint8Array(sampleCount * 2);
  const view = new DataView(bytes.buffer);
  const twoPi = 2 * Math.PI;
  for (let i = 0; i < sampleCount; i++) {
    const s = Math.sin((twoPi * 160 * i) / sampleRate) * 0.6;
    view.setInt16(i * 2, Math.round(s * 32767), true);
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-TTS-Sample-Rate": String(sampleRate),
    },
  });
}

async function flushAsync(ms = 20): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("splitSentences & formatting helpers", () => {
  test("keeps first cue concise and splits long unpunctuated text cleanly", () => {
    const firstSentence = "First concise sentence for fast startup.";
    const secondSentence = "Second sentence follows immediately after the first one.";
    const res = splitSentences(`${firstSentence} ${secondSentence}`, {
      shortFirst: true,
    });
    expect(res.length).toBe(2);
    expect(res[0]).toBe(firstSentence);
    expect(res[1]).toBe(secondSentence);

    const longRunOn = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const chunks = splitSentences(longRunOn, { maxLen: 80 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(80);
    }
  });

  test("clamps and formats speed across 0.5x – 2.5x", () => {
    expect(clampSpeed(0.1)).toBe(0.5);
    expect(clampSpeed(3.9)).toBe(2.5);
    expect(clampSpeed(1.35)).toBe(1.35);
    expect(formatSpeedLabel(1)).toBe("1.0×");
    expect(formatSpeedLabel(1.5)).toBe("1.5×");
    expect(formatSpeedLabel(1.25)).toBe("1.25×");
  });
});

describe("TtsPlayer with WebAudio + Sonic DSP engine", () => {
  const sampleCues: TtsCue[] = [
    { text: "Heading introduction.", blockIndex: 0, blockTag: "H1", isHeading: true },
    { text: "Paragraph one, sentence one.", blockIndex: 1, blockTag: "P" },
    { text: "Paragraph one, sentence two.", blockIndex: 1, blockTag: "P" },
    { text: "Paragraph two starts here.", blockIndex: 2, blockTag: "P" },
  ];

  function createHarness(durationSec = 4.0) {
    const engine = new FakePcmEngine();
    const calls: Array<{ text: string; voice?: string }> = [];
    const snapshots: TtsSnapshot[] = [];

    const api = {
      streamTts: async (
        payload: { text: string; voice?: string },
        _signal?: AbortSignal
      ): Promise<Response> => {
        calls.push({ text: payload.text, voice: payload.voice });
        return makePcmVoiceResponse(durationSec);
      },
    };

    const player = new TtsPlayer(
      api,
      (snap) => {
        snapshots.push(snap);
      },
      { engine }
    );

    return { player, engine, calls, snapshots };
  }

  test("pause and resume continue from the EXACT millisecond and cue without restarting", async () => {
    const { player, engine, calls } = createHarness(6.0);

    player.play(sampleCues, { sourceMode: "document", startIndex: 1 });
    await flushAsync();

    expect(player.getSnapshot().status).toBe("playing");
    expect(player.getSnapshot().cueIndex).toBe(1);
    expect(engine.playing).toBe(true);

    // Advance partway into cue 1 (2.45s) and pause
    engine.currentOffsetSec = 2.45;
    player.pause();

    expect(player.getSnapshot().status).toBe("paused");
    expect(player.getSnapshot().cueIndex).toBe(1);
    expect(player.getSnapshot().cueCurrentTime).toBeCloseTo(2.45, 2);
    expect(engine.playing).toBe(false);

    // Resume via togglePlayPause -> must resume from cue 1 at 2.45s, NOT cue 0 or 0s!
    const handled = player.togglePlayPause();
    expect(handled).toBe(true);
    await flushAsync();

    expect(player.getSnapshot().status).toBe("playing");
    expect(player.getSnapshot().cueIndex).toBe(1);
    expect(engine.playing).toBe(true);
    expect(engine.lastOffsetSec).toBeCloseTo(2.45, 2);
    // Cue 1 must NEVER be re-synthesized on resume!
    expect(calls.filter((c) => c.text === sampleCues[1].text).length).toBe(1);

    player.dispose();
  });

  test("changing speech speed crossfades cleanly into Sonic-stretched PCM at exact position", async () => {
    const { player, engine, calls } = createHarness(6.0);

    player.play(sampleCues, { sourceMode: "document" });
    await flushAsync();

    engine.currentOffsetSec = 2.0; // 1/3 through 6.0s original cue
    const remAt1x = player.getSnapshot().estimatedRemainingSec;
    const callsBefore = calls.length;

    // Live speed boost to 2.0x while playing
    player.setSpeed(2.0);
    await flushAsync(50);

    expect(player.getSnapshot().status).toBe("playing");
    expect(player.getSnapshot().speed).toBe(2.0);
    // Re-stretched 6.0s cue at 2.0x -> ~3.0s buffer, resuming at ~1.0s (same 1/3 spoken point!)
    const stretchedDur = engine.lastSamples.length / engine.lastSampleRate;
    expect(stretchedDur).toBeCloseTo(3.0, 1);
    expect(engine.lastOffsetSec).toBeCloseTo(1.0, 1);
    expect(engine.lastCrossfadeMs).toBeGreaterThanOrEqual(8);
    // No re-synthesis from backend!
    expect(calls.length).toBe(callsBefore);
    // Remaining time dynamically halved at 2.0x
    expect(player.getSnapshot().estimatedRemainingSec).toBeCloseTo(remAt1x / 2, 1);

    // Next cue transition also plays Sonic-stretched at 2.0x
    engine.triggerEnded();
    await flushAsync();
    expect(player.getSnapshot().cueIndex).toBe(1);
    expect(engine.lastSamples.length / engine.lastSampleRate).toBeCloseTo(3.0, 1);

    player.dispose();
  });

  test("prefetches next cue so advancing is instant without duplicate fetches", async () => {
    const { player, engine, calls } = createHarness(4.0);

    player.play(sampleCues, { sourceMode: "document" });
    await flushAsync();

    expect(calls.map((c) => c.text)).toEqual([sampleCues[0].text, sampleCues[1].text]);
    expect(player.getSnapshot().nextCueBuffered).toBe(true);

    engine.triggerEnded();
    await flushAsync();

    expect(player.getSnapshot().cueIndex).toBe(1);
    expect(calls.map((c) => c.text)).toEqual([
      sampleCues[0].text,
      sampleCues[1].text,
      sampleCues[2].text,
    ]);

    player.dispose();
  });

  test("supports paragraph/block navigation, +/-5s seek across boundaries, and live voice switching", async () => {
    const { player, engine, calls } = createHarness(4.0);

    player.play(sampleCues, { sourceMode: "document" });
    await flushAsync();

    player.nextBlock();
    await flushAsync();
    expect(player.getSnapshot().cueIndex).toBe(1);
    expect(player.getSnapshot().blockIndex).toBe(1);

    player.nextBlock();
    await flushAsync();
    expect(player.getSnapshot().cueIndex).toBe(3);
    expect(player.getSnapshot().blockIndex).toBe(2);

    player.prevBlock();
    await flushAsync();
    expect(player.getSnapshot().cueIndex).toBe(1);

    // Seek +5s on a 4s cue crosses cleanly to cue 2
    engine.currentOffsetSec = 1.0;
    player.seekRelative(5);
    await flushAsync();
    expect(player.getSnapshot().cueIndex).toBe(2);

    // Live voice switch re-synthesizes CURRENT cue (cue 2), not cue 0!
    calls.length = 0;
    player.setVoice("marius");
    await flushAsync();
    expect(player.getSnapshot().cueIndex).toBe(2);
    expect(player.getSnapshot().voice).toBe("marius");
    expect(calls[0]).toEqual({ text: sampleCues[2].text, voice: "marius" });

    // Reading a new selection immediately interrupts and plays the selection
    const selCues = cuesFromSelection("Selected text to read right now.");
    player.play(selCues, { sourceMode: "selection" });
    await flushAsync();
    expect(player.getSnapshot().sourceMode).toBe("selection");
    expect(player.getSnapshot().status).toBe("playing");
    expect(player.getSnapshot().currentText).toBe("Selected text to read right now.");

    player.dispose();
  });

  test("volume and mute apply immediately to the Web Audio gain node", async () => {
    const { player, engine } = createHarness(4.0);

    player.setVolume(0.4);
    expect(engine.volume).toBe(0.4);
    expect(engine.muted).toBe(false);

    player.toggleMute();
    expect(engine.muted).toBe(true);

    player.setVolume(0.75);
    expect(engine.muted).toBe(false);
    expect(engine.volume).toBe(0.75);

    player.dispose();
  });
});
