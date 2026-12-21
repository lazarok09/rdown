/**
 * Pure TypeScript implementation of Bill Cox's Sonic (PICOLA / Pitch-Synchronous
 * Overlap-Add) speech time-stretching algorithm — the same algorithm used by
 * Android TalkBack, ChromeVox, Orca, and eSpeak-NG for crystal-clear accelerated speech.
 *
 * Why Sonic instead of HTMLAudioElement's built-in WSOLA?
 * Chromium's AudioRendererAlgorithm runs fixed 20ms music-oriented WSOLA across
 * 100% of the signal whenever playbackRate != 1.0, which produces robotic/radio-like
 * phase artifacts on 24 kHz mono neural TTS voices even at 1.10x.
 * Sonic locks onto the speaker's exact vocal pitch period (65–400 Hz) via AMDF,
 * preserves untouched cycles between splices (e.g. 90% untouched at 1.10x), and
 * splices single glottal cycles with C1-smooth raised-cosine crossfades.
 */

const SONIC_MIN_PITCH_HZ = 65;
const SONIC_MAX_PITCH_HZ = 400;

interface PitchMatch {
  period: number;
  minDiff: number;
  maxDiff: number;
}

/**
 * Time-stretches mono Float32 PCM speech at `sampleRate` by `speed` (e.g. 0.5–2.5)
 * while preserving vocal pitch and consonant clarity.
 * Returns the original buffer untouched when `speed ≈ 1.0`.
 */
export function sonicTimeStretch(
  input: Float32Array,
  sampleRate: number,
  speed: number
): Float32Array {
  if (input.length === 0 || !Number.isFinite(speed) || speed <= 0) {
    return input;
  }
  if (Math.abs(speed - 1.0) < 0.005) {
    return input;
  }

  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 24_000;
  const minPeriod = Math.max(4, Math.floor(rate / SONIC_MAX_PITCH_HZ));
  const maxPeriod = Math.max(minPeriod + 1, Math.floor(rate / SONIC_MIN_PITCH_HZ));
  const maxRequired = 2 * maxPeriod;

  if (input.length < maxRequired) {
    return input;
  }

  const skip = rate > 4000 ? Math.max(1, Math.floor(rate / 4000)) : 1;
  const downBuf = new Float32Array(Math.ceil(maxRequired / skip) + 2);

  let outCap = Math.max(
    maxRequired * 2,
    Math.ceil(input.length / speed) + maxRequired * 2
  );
  let out = new Float32Array(outCap);
  let outPos = 0;

  const ensureCapacity = (extra: number) => {
    const needed = outPos + extra;
    if (needed <= out.length) return;
    while (outCap < needed) {
      outCap = Math.ceil(outCap * 1.5) + maxRequired;
    }
    const next = new Float32Array(outCap);
    next.set(out.subarray(0, outPos), 0);
    out = next;
  };

  let pos = 0;
  let remainingInputToCopy = 0;
  let prevPeriod = 0;
  let prevMinDiff = 0;

  while (pos + maxRequired <= input.length) {
    if (remainingInputToCopy > 0) {
      const toCopy = Math.min(remainingInputToCopy, input.length - pos);
      ensureCapacity(toCopy);
      out.set(input.subarray(pos, pos + toCopy), outPos);
      pos += toCopy;
      outPos += toCopy;
      remainingInputToCopy -= toCopy;
      continue;
    }

    const match = findPitchPeriod(
      input,
      pos,
      minPeriod,
      maxPeriod,
      skip,
      downBuf,
      prevPeriod,
      prevMinDiff,
      speed > 1.0
    );
    const period = match.period;
    prevPeriod = match.rawPeriod;
    prevMinDiff = match.minDiff;

    if (speed > 1.0) {
      if (speed >= 2.0) {
        const newSamples = Math.max(1, Math.round(period / (speed - 1.0)));
        ensureCapacity(newSamples);
        overlapAddRaisedCosine(newSamples, out, outPos, input, pos, pos + period);
        outPos += newSamples;
        pos += period + newSamples;
      } else {
        remainingInputToCopy = Math.max(
          0,
          Math.round((period * (2.0 - speed)) / (speed - 1.0))
        );
        ensureCapacity(period);
        overlapAddRaisedCosine(period, out, outPos, input, pos, pos + period);
        outPos += period;
        pos += 2 * period;
      }
    } else {
      if (speed < 0.5) {
        const newSamples = Math.max(
          1,
          Math.round((period * speed) / (1.0 - speed))
        );
        ensureCapacity(period + newSamples);
        out.set(input.subarray(pos, pos + period), outPos);
        overlapAddRaisedCosine(
          newSamples,
          out,
          outPos + period,
          input,
          pos + period,
          pos
        );
        outPos += period + newSamples;
        pos += newSamples;
      } else {
        remainingInputToCopy = Math.max(
          0,
          Math.round((period * (2.0 * speed - 1.0)) / (1.0 - speed))
        );
        ensureCapacity(2 * period);
        out.set(input.subarray(pos, pos + period), outPos);
        overlapAddRaisedCosine(
          period,
          out,
          outPos + period,
          input,
          pos + period,
          pos
        );
        outPos += 2 * period;
        pos += period;
      }
    }
  }

  // Append remaining tail samples cleanly without truncation.
  const tail = input.length - pos;
  if (tail > 0) {
    ensureCapacity(tail);
    out.set(input.subarray(pos), outPos);
    outPos += tail;
  }

  return out.subarray(0, outPos);
}

function downsample(
  input: Float32Array,
  offset: number,
  skip: number,
  numOut: number,
  outBuf: Float32Array
): void {
  const invSkip = 1.0 / skip;
  for (let i = 0; i < numOut; i++) {
    let sum = 0;
    const base = offset + i * skip;
    for (let j = 0; j < skip; j++) {
      sum += input[base + j];
    }
    outBuf[i] = sum * invSkip;
  }
}

function findPitchPeriodInRange(
  samples: Float32Array,
  offset: number,
  minPeriod: number,
  maxPeriod: number
): PitchMatch {
  let bestPeriod = minPeriod;
  let minNormDiff = Number.POSITIVE_INFINITY;
  let maxNormDiff = 0;

  for (let period = minPeriod; period <= maxPeriod; period++) {
    let diff = 0;
    const secondStart = offset + period;
    for (let i = 0; i < period; i++) {
      const d = samples[offset + i] - samples[secondStart + i];
      diff += d < 0 ? -d : d;
    }
    const normDiff = diff / period;

    // Prevent octave/sub-harmonic errors (2x/3x period): only replace a shorter
    // period with a much longer one if the longer period is meaningfully better.
    const isSubharmonicRange = period >= bestPeriod * 1.5;
    const threshold = isSubharmonicRange ? minNormDiff * 0.9 : minNormDiff;
    if (normDiff < threshold) {
      minNormDiff = normDiff;
      bestPeriod = period;
    }
    if (normDiff > maxNormDiff) {
      maxNormDiff = normDiff;
    }
  }

  return {
    period: bestPeriod,
    minDiff: Number.isFinite(minNormDiff) ? minNormDiff : 0,
    maxDiff: maxNormDiff,
  };
}

function prevPeriodBetter(
  minDiff: number,
  maxDiff: number,
  prevPeriod: number,
  prevMinDiff: number,
  preferNewPeriod: boolean
): boolean {
  if (minDiff === 0 || prevPeriod === 0) {
    return false;
  }
  if (preferNewPeriod) {
    if (maxDiff > minDiff * 3) {
      // Strong periodic match on the new frame.
      return false;
    }
    if (minDiff * 2 <= prevMinDiff * 3) {
      // Match did not degrade sharply compared to previous frame.
      return false;
    }
  } else {
    if (minDiff <= prevMinDiff) {
      return false;
    }
  }
  return true;
}

function findPitchPeriod(
  input: Float32Array,
  offset: number,
  minPeriod: number,
  maxPeriod: number,
  skip: number,
  downBuf: Float32Array,
  prevPeriod: number,
  prevMinDiff: number,
  preferNewPeriod: boolean
): { period: number; rawPeriod: number; minDiff: number } {
  let match: PitchMatch;

  if (skip === 1) {
    match = findPitchPeriodInRange(input, offset, minPeriod, maxPeriod);
  } else {
    const downCount = Math.floor((2 * maxPeriod) / skip);
    downsample(input, offset, skip, downCount, downBuf);
    const coarseMin = Math.max(2, Math.floor(minPeriod / skip));
    const coarseMax = Math.max(coarseMin, Math.floor(maxPeriod / skip));
    const coarse = findPitchPeriodInRange(downBuf, 0, coarseMin, coarseMax);

    const fineMin = Math.max(minPeriod, coarse.period * skip - 4 * skip);
    const fineMax = Math.min(maxPeriod, coarse.period * skip + 4 * skip);
    match = findPitchPeriodInRange(input, offset, fineMin, fineMax);
  }

  const chosenPeriod = prevPeriodBetter(
    match.minDiff,
    match.maxDiff,
    prevPeriod,
    prevMinDiff,
    preferNewPeriod
  )
    ? prevPeriod
    : match.period;

  return {
    period: chosenPeriod,
    rawPeriod: match.period,
    minDiff: match.minDiff,
  };
}

/**
 * C1-smooth raised-cosine overlap-add crossfade.
 * At i = 0: wDown = 1, wUp = 0 (continuous with preceding sample).
 * At i -> n: wDown -> 0, wUp -> 1 (continuous with following sample).
 * Constant sum (wDown + wUp === 1) guarantees zero amplitude dips on phase-locked speech.
 */
function overlapAddRaisedCosine(
  n: number,
  out: Float32Array,
  outPos: number,
  src: Float32Array,
  rampDownPos: number,
  rampUpPos: number
): void {
  if (n <= 0) return;
  const inv = Math.PI / n;
  for (let i = 0; i < n; i++) {
    const wUp = 0.5 * (1.0 - Math.cos(i * inv));
    const wDown = 1.0 - wUp;
    const v = src[rampDownPos + i] * wDown + src[rampUpPos + i] * wUp;
    out[outPos + i] = v > 1.0 ? 1.0 : v < -1.0 ? -1.0 : v;
  }
}

/**
 * Decodes raw mono 16-bit signed little-endian PCM byte chunks into a contiguous Float32Array [-1, 1].
 */
export function decodePcm16LeToFloat32(chunks: Uint8Array[]): Float32Array {
  let totalBytes = 0;
  for (const c of chunks) totalBytes += c.byteLength;
  const usableBytes = totalBytes - (totalBytes % 2);
  if (usableBytes < 2) return new Float32Array(0);

  const sampleCount = usableBytes / 2;
  const out = new Float32Array(sampleCount);
  let outIdx = 0;
  let carry: number | null = null;
  let remaining = usableBytes;

  for (const chunk of chunks) {
    if (remaining <= 0 || chunk.byteLength === 0) continue;
    let bytes = chunk;
    if (carry !== null) {
      const merged = new Uint8Array(chunk.byteLength + 1);
      merged[0] = carry;
      merged.set(chunk, 1);
      bytes = merged;
      carry = null;
    }
    const take = Math.min(remaining, bytes.byteLength - (bytes.byteLength % 2));
    if (bytes.byteLength % 2 === 1 && take < remaining) {
      carry = bytes[bytes.byteLength - 1];
    }
    const count = take / 2;
    const view = new DataView(bytes.buffer, bytes.byteOffset, take);
    for (let i = 0; i < count; i++) {
      out[outIdx++] = view.getInt16(i * 2, true) / 32768;
    }
    remaining -= take;
  }

  return out;
}
