/**
 * QUIET//HOURS — microphone analysis math.
 *
 * Pure, deterministic, shared by the real microphone pipeline and the
 * synthetic DEMO source, so both exercise exactly the same aggregation path.
 *
 * All values are relative amplitude in [0, 1] (full-scale), never dB SPL.
 * Frequency bands are per-band RMS energies over the fixed bands
 * 80-300 / 300-2000 / 2000-8000 Hz. Bands entirely above the Nyquist
 * frequency are unmeasurable and report 0; a band straddling Nyquist is
 * truncated at Nyquist. Bin centres `k * sampleRate / n` inside
 * `[lo, hi)` are attributed to the band.
 */

import type { FreqBand } from '../simulation/types.js';

/** Single source of the microphone thresholds; documented and test-facing. */
export const MIC = {
  fftSize: 2048,
  tickMs: 100,
  /** Rolling window averaged into observations. */
  windowMs: 2000,
  noiseFloorInit: 0.002,
  noiseFloorMin: 0.0005,
  noiseFloorMax: 0.5,
  /** Exponential rise of the adaptive noise floor per frame (about 20 s to converge). */
  noiseFloorRiseAlpha: 0.005,
  /** A frame is an activity event when RMS >= max(floor * ratio, absolute). */
  activityFloorRatio: 3,
  activityAbsRms: 0.003,
  bands: {
    low: [80, 300],
    mid: [300, 2000],
    high: [2000, 8000],
  },
} as const;

export type BandValues = Record<FreqBand, number>;

export interface MicFrameValues {
  rms: number;
  bands: BandValues;
}

export const BAND_KEYS = ['low', 'mid', 'high'] as const;

/** Reused FFT work memory; the hub clears it when sensing stops. */
export interface MicAnalysisBuffers {
  real: Float64Array;
  imaginary: Float64Array;
  magnitudes: Float64Array;
}

/**
 * Magnitude spectrum |X_k| for k = 0..n/2 of a real signal (unnormalized DFT).
 * Iterative radix-2 Cooley-Tukey; `input` must have a power-of-two length.
 */
function fftMagnitudes(input: Float32Array, buffers?: MicAnalysisBuffers): Float64Array {
  const n = input.length;
  if (n < 2 || (n & (n - 1)) !== 0) {
    throw new Error('mic analysis requires a power-of-two frame length');
  }
  const re = buffers?.real ?? new Float64Array(n);
  const im = buffers?.imaginary ?? new Float64Array(n);
  re.set(input);
  im.fill(0);

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j |= bit;
    if (i < j) {
      const tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
    }
  }

  // Butterflies.
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = (-2 * Math.PI) / len;
    const wr = Math.cos(step);
    const wi = Math.sin(step);
    for (let base = 0; base < n; base += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const ar = re[base + k];
        const ai = im[base + k];
        const br = re[base + k + half] * cr - im[base + k + half] * ci;
        const bi = re[base + k + half] * ci + im[base + k + half] * cr;
        re[base + k] = ar + br;
        im[base + k] = ai + bi;
        re[base + k + half] = ar - br;
        im[base + k + half] = ai - bi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }

  const half = n >> 1;
  const mags = buffers?.magnitudes ?? new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) mags[k] = Math.hypot(re[k], im[k]);
  return mags;
}

/** RMS 0..1 and the three normalized band RMS values of one analysis frame. */
export function analyzeFrame(samples: Float32Array, sampleRate: number, buffers?: MicAnalysisBuffers): MicFrameValues {
  const n = samples.length;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  const rms = Math.min(1, Math.sqrt(sumSq / n));

  const mags = fftMagnitudes(samples, buffers);
  const nyquist = sampleRate / 2;
  const half = n >> 1;
  const bands: BandValues = { low: 0, mid: 0, high: 0 };

  for (const band of BAND_KEYS) {
    const [lo, hi] = MIC.bands[band];
    if (lo >= nyquist) continue; // entirely above Nyquist: nothing measurable
    const hiEff = Math.min(hi, nyquist);
    const kLo = Math.max(1, Math.ceil((lo * n) / sampleRate));
    const kHi = Math.min(half, Math.ceil((hiEff * n) / sampleRate) - 1);
    if (kHi < kLo) continue;
    let acc = 0;
    for (let k = kLo; k <= kHi; k++) {
      // Bins 0 and Nyquist have no conjugate partner.
      const w = k === half ? 1 : 2;
      acc += w * mags[k] * mags[k];
    }
    // Mean-square contribution of the band (Parseval); reported as band RMS.
    bands[band] = Math.min(1, Math.sqrt(acc / (n * n)));
  }
  return { rms, bands };
}

export interface MicAggregate {
  /** Mean RMS over the rolling window, relative amplitude 0..1. */
  rms: number;
  /** Mean band RMS values over the rolling window. */
  bands: BandValues;
  /** Seconds below absolute quiet threshold 0.003, not absence of new events. */
  silenceSec: number;
  /** Latest frame above the adaptive noise floor. */
  active: boolean;
}

interface WindowFrame {
  tMs: number;
  values: MicFrameValues;
}

/**
 * Rolling aggregation of mic frames: adaptive noise floor, activity events,
 * silence duration and the 2 s window exposed to observations.
 */
export class MicAggregator {
  private frames: WindowFrame[] = [];
  private noiseFloor: number = MIC.noiseFloorInit;
  private firstFrameMs: number | null = null;
  private lastFrameMs: number | null = null;
  private lastLoudMs: number | null = null;
  private active = false;

  push(values: MicFrameValues, tMs: number): void {
    // Adaptive noise floor: adopts quieter frames immediately, rises toward
    // louder frames with a slow exponential so sustained sound eventually
    // stops counting as an event (events are changes, not plateaus).
    const next =
      values.rms < this.noiseFloor
        ? values.rms
        : this.noiseFloor + (values.rms - this.noiseFloor) * MIC.noiseFloorRiseAlpha;
    this.noiseFloor = Math.min(MIC.noiseFloorMax, Math.max(MIC.noiseFloorMin, next));

    this.active = values.rms >= Math.max(this.noiseFloor * MIC.activityFloorRatio, MIC.activityAbsRms);
    // Constant audible sound is not silence, even after the event detector
    // adapts to it as background.
    if (values.rms >= MIC.activityAbsRms) this.lastLoudMs = tMs;
    if (this.firstFrameMs === null) this.firstFrameMs = tMs;
    this.lastFrameMs = tMs;
    this.frames.push({ tMs, values });
    const cutoff = tMs - MIC.windowMs;
    while (this.frames.length > 0 && this.frames[0].tMs < cutoff) this.frames.shift();
  }

  /** Windowed aggregates, or null when no frame was pushed since the last reset. */
  features(): MicAggregate | null {
    if (this.frames.length === 0) return null;
    const count = this.frames.length;
    let rms = 0;
    const bands: BandValues = { low: 0, mid: 0, high: 0 };
    for (const frame of this.frames) {
      rms += frame.values.rms;
      for (const key of BAND_KEYS) bands[key] += frame.values.bands[key];
    }
    const sinceActive = this.lastLoudMs !== null ? this.lastLoudMs : this.firstFrameMs;
    return {
      rms: rms / count,
      bands: {
        low: bands.low / count,
        mid: bands.mid / count,
        high: bands.high / count,
      },
      silenceSec: ((this.lastFrameMs ?? 0) - (sinceActive ?? 0)) / 1000,
      active: this.active,
    };
  }

  reset(): void {
    this.frames = [];
    this.noiseFloor = MIC.noiseFloorInit;
    this.firstFrameMs = null;
    this.lastFrameMs = null;
    this.lastLoudMs = null;
    this.active = false;
  }
}
