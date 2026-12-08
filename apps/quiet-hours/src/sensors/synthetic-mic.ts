/**
 * QUIET//HOURS — the deterministic synthetic DEMO microphone.
 *
 * An explicitly labelled `synthetic-demo` input for visitors whose microphone
 * is denied, missing or revoked. It is a pure script: it synthesizes PCM
 * frames and feeds them through the same aggregation path as the real
 * microphone, produces no audible output, and touches no device API.
 *
 * The script `sound-then-silence` loops an 8 s period at the 100 ms frame
 * cadence: 3 s of shaped noise bursts (a 180 Hz tone plus broadband hiss in
 * three raised-edge bursts), then 5 s of silence. Frame content derives only
 * from the frame index (envelope from the loop position, noise from a
 * frame-seeded PRNG), so every run produces the identical sequence. The
 * frame clock is the script clock: tick `i` is timestamped `i * tickMs`.
 */

import { MIC } from './mic-analysis.js';

export const SYNTH_MIC = {
  sampleRateHz: 16000,
  periodSec: 8,
  soundSec: 3,
  /** Linear 20 ms attack/release edges per burst. */
  edgeSec: 0.02,
  amplitude: 0.35,
  toneHz: 180,
  bursts: [
    [0, 0.3],
    [1.0, 1.35],
    [2.0, 2.5],
  ],
} as const;

export type SyntheticScript = 'sound-then-silence';

/** Deterministic PRNG (mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleAt(t: number, rand: () => number): number {
  const phase = t % SYNTH_MIC.periodSec;
  if (phase >= SYNTH_MIC.soundSec) return 0;
  for (const [from, to] of SYNTH_MIC.bursts) {
    if (phase >= from && phase < to) {
      const env = Math.min((phase - from) / SYNTH_MIC.edgeSec, (to - phase) / SYNTH_MIC.edgeSec, 1);
      const tone = Math.sin(2 * Math.PI * SYNTH_MIC.toneHz * t);
      const hiss = rand() * 2 - 1;
      return SYNTH_MIC.amplitude * env * (0.65 * tone + 0.35 * hiss);
    }
  }
  return 0;
}

/**
 * Writes frame `frameIndex` of the script into `out` (length `MIC.fftSize`,
 * sample rate `SYNTH_MIC.sampleRateHz`). Each frame covers 128 ms of script
 * time starting at `frameIndex * tickMs`.
 */
export function fillSyntheticFrame(script: SyntheticScript, frameIndex: number, out: Float32Array): void {
  if (script !== 'sound-then-silence') {
    throw new Error(`unknown synthetic script: ${script as string}`);
  }
  const rand = mulberry32(frameIndex);
  const startSec = frameIndex * (MIC.tickMs / 1000);
  for (let i = 0; i < out.length; i++) {
    out[i] = sampleAt(startSec + i / SYNTH_MIC.sampleRateHz, rand);
  }
}

/**
 * The ticking DEMO source. Owns one scratch frame buffer; frames are handed
 * to the same `onFrame` sink the real microphone uses.
 */
export class SyntheticMicrophone {
  /** DOM interval id (`number` per lib.dom). */
  private timer: number | null = null;
  private stopped = false;
  private frameIndex = 0;
  private readonly scratch: Float32Array<ArrayBuffer>;

  constructor(
    private readonly script: SyntheticScript,
    private readonly onFrame: (samples: Float32Array, sampleRate: number, tMs: number) => void,
  ) {
    this.scratch = new Float32Array(MIC.fftSize);
    this.startTimer();
  }

  private readonly tick = (): void => {
    const index = this.frameIndex++;
    fillSyntheticFrame(this.script, index, this.scratch);
    // Script clock: reproducible silence and window timing, decoupled from wall time.
    this.onFrame(this.scratch, SYNTH_MIC.sampleRateHz, index * MIC.tickMs);
  };

  private startTimer(): void {
    if (this.timer !== null || this.stopped) return;
    this.timer = globalThis.setInterval(this.tick, MIC.tickMs) as unknown as number;
  }

  /** Pauses and resumes ticking (hidden tab) without discarding the script position. */
  setTicking(enabled: boolean): void {
    if (enabled) {
      this.startTimer();
      return;
    }
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  stop(): void {
    this.setTicking(false);
    this.stopped = true;
    this.scratch.fill(0);
  }
}
