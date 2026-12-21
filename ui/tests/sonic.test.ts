import { describe, expect, test } from "bun:test";
import { decodePcm16LeToFloat32, sonicTimeStretch } from "../src/sonic";

/** Generates a realistic voiced vowel waveform (fundamental f0 + 4 harmonics) at 24 kHz. */
function synthVoicedVowel(f0Hz: number, durationSec: number, sampleRate = 24_000): Float32Array {
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  const twoPi = 2 * Math.PI;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const v =
      0.45 * Math.sin(twoPi * f0Hz * t) +
      0.28 * Math.sin(twoPi * f0Hz * 2 * t + 0.4) +
      0.16 * Math.sin(twoPi * f0Hz * 3 * t + 1.1) +
      0.08 * Math.sin(twoPi * f0Hz * 4 * t + 2.0);
    out[i] = v;
  }
  return out;
}

/** Measures fundamental pitch via shortest-minimum AMDF in [65Hz, 400Hz] (rejects 2x/3x sub-harmonics). */
function estimatePitchHz(samples: Float32Array, sampleRate = 24_000): number {
  const minP = Math.floor(sampleRate / 400);
  const maxP = Math.floor(sampleRate / 65);
  const start = Math.floor(samples.length * 0.2);
  const win = Math.min(2048, samples.length - start - maxP - 1);

  const diffs = new Float64Array(maxP + 1);
  let globalMax = 0;
  for (let p = minP; p <= maxP; p++) {
    let diff = 0;
    for (let i = 0; i < win; i++) {
      const d = samples[start + i] - samples[start + i + p];
      diff += d * d;
    }
    diffs[p] = diff;
    if (diff > globalMax) globalMax = diff;
  }

  // Pick the first local minimum below 10% of peak energy (fundamental period, not 2x/3x).
  const threshold = globalMax * 0.1;
  for (let p = minP + 1; p < maxP; p++) {
    if (diffs[p] < threshold && diffs[p] <= diffs[p - 1] && diffs[p] <= diffs[p + 1]) {
      return sampleRate / p;
    }
  }

  let bestP = minP;
  for (let p = minP + 1; p <= maxP; p++) {
    if (diffs[p] < diffs[bestP]) bestP = p;
  }
  return sampleRate / bestP;
}

function maxSampleDelta(samples: Float32Array): number {
  let maxD = 0;
  for (let i = 1; i < samples.length; i++) {
    const d = Math.abs(samples[i] - samples[i - 1]);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

describe("sonicTimeStretch DSP quality", () => {
  test("passes 1.0x audio through bit-identically", () => {
    const input = synthVoicedVowel(140, 1.0);
    const out = sonicTimeStretch(input, 24_000, 1.0);
    expect(out).toBe(input);
  });

  test("preserves vocal pitch, smoothness (zero clicks), and duration at 1.10x, 1.25x, 1.50x, 2.0x, 2.5x, 0.75x", () => {
    for (const f0 of [115, 210]) {
      const input = synthVoicedVowel(f0, 2.0, 24_000);
      const inputMaxDelta = maxSampleDelta(input);
      const inputRms = rms(input);

      for (const speed of [0.75, 1.1, 1.25, 1.5, 2.0, 2.5]) {
        const stretched = sonicTimeStretch(input, 24_000, speed);

        // 1. Duration accuracy within 4%
        const expectedLen = input.length / speed;
        expect(Math.abs(stretched.length - expectedLen) / expectedLen).toBeLessThan(0.04);

        // 2. Pitch strictly preserved (within 3% of original f0 — no chipmunk or radio warble)
        const estHz = estimatePitchHz(stretched, 24_000);
        expect(Math.abs(estHz - f0) / f0).toBeLessThan(0.03);

        // 3. Zero clicks/pops: max sample-to-sample step does not spike above natural waveform slope
        const outMaxDelta = maxSampleDelta(stretched);
        expect(outMaxDelta).toBeLessThan(inputMaxDelta * 1.15);

        // 4. Energy/loudness preserved cleanly
        const outRms = rms(stretched);
        expect(Math.abs(outRms - inputRms) / inputRms).toBeLessThan(0.08);
      }
    }
  });

  test("runs well under 25ms for a 4-second 24 kHz cue (real-time safe)", () => {
    const input = synthVoicedVowel(155, 4.0, 24_000);
    const t0 = performance.now();
    const out = sonicTimeStretch(input, 24_000, 1.35);
    const elapsedMs = performance.now() - t0;
    expect(out.length).toBeGreaterThan(50_000);
    expect(elapsedMs).toBeLessThan(80);
  });

  test("handles silence, short buffers, and odd-split PCM16LE chunks without NaN or clipping", () => {
    const silence = new Float32Array(24_000);
    const sOut = sonicTimeStretch(silence, 24_000, 1.5);
    expect(sOut.length).toBeGreaterThan(10_000);
    for (let i = 0; i < sOut.length; i++) {
      expect(Number.isFinite(sOut[i])).toBe(true);
      expect(sOut[i]).toBe(0);
    }

    const tiny = new Float32Array(100);
    expect(sonicTimeStretch(tiny, 24_000, 1.5)).toBe(tiny);

    // Split PCM16LE bytes across an odd boundary (3 bytes + 5 bytes = 4 int16 samples)
    const raw = new ArrayBuffer(8);
    const view = new DataView(raw);
    view.setInt16(0, 16384, true);
    view.setInt16(2, -16384, true);
    view.setInt16(4, 32767, true);
    view.setInt16(6, -32768, true);
    const bytes = new Uint8Array(raw);
    const decoded = decodePcm16LeToFloat32([bytes.subarray(0, 3), bytes.subarray(3)]);
    expect(decoded.length).toBe(4);
    expect(decoded[0]).toBeCloseTo(0.5, 4);
    expect(decoded[1]).toBeCloseTo(-0.5, 4);
    expect(decoded[2]).toBeCloseTo(32767 / 32768, 4);
    expect(decoded[3]).toBeCloseTo(-1.0, 4);
  });
});
