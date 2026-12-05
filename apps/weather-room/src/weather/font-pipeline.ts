/**
 * Framework-neutral owner of the baked-font decision logic.
 *
 * Why this module exists: the measured failure on the production build (probe
 * `D:/tmp/weather-checks/out/before-ru-slow.json`, headless Chromium, locale
 * ru-RU, baked-atlas JSON delayed by 7 s) was that the app's own 5 s fetch limit
 * aborted all four baked glyph-JSON requests at 8.0 s and then handed the
 * request to the stock `TTFLoader` with a plain URL string. The stock loader
 * generates its atlas with its DEFAULT charset — ASCII printables only
 * (`node_modules/@pmndrs/uikit/dist/loaders/ttf.js` `DEFAULT_OPTIONS.charset`) —
 * so every Cyrillic letter on the spatial panel rendered as a solid box
 * (`MISSING_GLYPH` with `renderSolid: true`,
 * `node_modules/@pmndrs/uikit/dist/text/font.js`).
 *
 * The rules implemented here:
 * - the baked atlas (glyph JSON AND its PNG page, per face) is fetched by this
 *   module with `fetch`; every request is bounded by a stall window (abort only
 *   when no byte has arrived for `stallMs`) with at most `attempts` attempts per
 *   URL, so one slow attempt never abandons a request that keeps making
 *   progress;
 * - the page is handed to the caller as a `data:` URL, so UIKit's own texture
 *   load (`loadCachedFont` in `node_modules/@pmndrs/uikit/dist/text/cache.js`
 *   does `textureLoader.loadAsync(new URL(info.pages[0], …).href)`) can never
 *   touch the network;
 * - if and only if the baked atlas stays unusable after all attempts, the
 *   caller's generator runs — and it is invoked with the face's full atlas
 *   options (`face.atlas` carries the full charset), never the stock default;
 *   generation runs strictly sequentially, in face order (one MSDF worker);
 * - status is reported through one `onStatus` callback: `ready` only when every
 *   face has BOTH its glyph data and its page (or an on-device generated
 *   replacement), `fallback` as soon as a face needs generation, and `failed`
 *   when a face could not be resolved by any route.
 *
 * No SDK, three.js or DOM import: the module takes resolved absolute URLs, a
 * `fetch`, and a page encoder, and treats resolved faces as opaque payloads
 * (UIKit's `MSDFBitmapFont` in the app). That keeps the decision logic
 * unit-testable in plain Node. `import.meta.env.BASE_URL` and `UIKit.TTFLoader`
 * stay in `font-atlas.ts`, the thin adapter.
 */

import { SPATIAL_ATLAS_OPTIONS } from './font-charset.js';

/** Re-exported so the adapter and the tests share one definition of the options. */
export { SPATIAL_ATLAS_OPTIONS };

/** One baked face from `font-atlas-manifest.json`, with URLs already resolved. */
export interface FontFaceSpec {
  /** `<family>-<weight>`, the manifest's own identity for diagnostics. */
  id: string;
  family: string;
  weight: number;
  /** The TTF URL exactly as the UIKitML parser resolves it (generation input). */
  ttfUrl: string;
  jsonUrl: string;
  pageUrl: string;
  /** Atlas options for on-device generation: the ones the generator recorded. */
  atlas: Record<string, unknown>;
}

/**
 * A resolved face (baked, with its page replaced by a `data:` URL, or generated
 * on device). Opaque here on purpose: the app types it as UIKit's
 * `MSDFBitmapFont`, the tests use simple stubs.
 */
export type ResolvedFace = unknown;

/** `generate(face, bakedError)` must produce one resolved face (not a family map). */
export type FontGenerator = (
  face: FontFaceSpec,
  bakedError: unknown,
) => Promise<ResolvedFace> | ResolvedFace;

/** Binary body → `data:` URL, so UIKit's TextureLoader never hits the network. */
export type PageEncoder = (bytes: Uint8Array) => string;

export interface FontPipelineTiming {
  /**
   * Abort a request only after this much time WITHOUT a received byte. A total
   * deadline would abandon a slow-but-alive download of the measured payload
   * (four faces totalling 2,753,246 B of JSON+PNG in this build); a stall
   * window does not. 20 s leaves ample margin over the probe's local service
   * times (glyph JSON at 3.1 s, PNG pages at 5.3 s) while still bounding a
   * dead connection.
   */
  stallMs: number;
  /** Fetch attempts per URL (each attempt gets its own stall window). */
  attempts: number;
  /** Pause between attempts; short — the next attempt is the same URL. */
  retryDelayMs: number;
}

export const DEFAULT_FONT_PIPELINE_TIMING: FontPipelineTiming = Object.freeze({
  stallMs: 20_000,
  attempts: 3,
  retryDelayMs: 400,
});

export type FontPipelineState = 'loading' | 'ready' | 'fallback' | 'failed';

export interface FontPipelineSnapshot {
  state: FontPipelineState;
  readyFaces: number;
  totalFaces: number;
  generatedFaces: number;
}

export type FontStatusListener = (state: FontPipelineState, detail?: string) => void;

interface FontFaceRecord {
  face: FontFaceSpec;
  /** `pending` → `baked-failed` → `resolved` (baked or generated) or `failed`. */
  status: 'pending' | 'baked-failed' | 'resolved' | 'failed';
  generated: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/**
 * Resolve every manifest font entry against the UIKitML document URL. The SDK
 * resolves `@font-face` srcs with `new URL(fontFace.src, sourceURL)` where
 * `sourceURL` is the UIKitML document URL (`@iwsdk/core/dist/ui/uikitml.js`
 * `resolveFontFaceURLs`); this app's panel declares `url("../fonts/X.ttf")`,
 * so every manifest path sits exactly one level above that document.
 * `documentUrl` is that resolved document URL.
 */
export function buildFontFaces(
  manifest: {
    fonts: Array<{ family: string; weight: string; src: string; json: string; page: string }>;
  },
  options: { documentUrl: string; atlas: Record<string, unknown> },
): FontFaceSpec[] {
  const fromDocument = (path: string): string =>
    new URL(`../${path.replace(/^\.\/|^\//u, '')}`, options.documentUrl).href;
  return manifest.fonts.map((entry) => ({
    id: `${entry.family}-${entry.weight}`,
    family: entry.family,
    weight: Number(entry.weight),
    ttfUrl: fromDocument(entry.src),
    jsonUrl: fromDocument(entry.json),
    pageUrl: fromDocument(entry.page),
    atlas: options.atlas,
  }));
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Whole-face budget for on-device MSDF generation. Measured context: in the
 * acceptance run on software Chromium (this repo, 2026-11-29) all four
 * full-charset faces were generated within ~26 s of the baked path failing;
 * the budget sits far above that while still converting a hung worker into
 * the terminal `failed` state instead of an endless "generating" claim
 * (three's FileLoader has no timeout and the MSDF worker neither — both
 * verified in the installed sources).
 */
const GENERATION_WATCHDOG_MS = 180_000;

/**
 * One stall-bounded fetch. The abort controller arms at fetch() and re-arms on
 * every received chunk, so a body that keeps trickling is never cut off, while
 * a silent one (dead connection, stalled proxy) is abandoned within `stallMs`.
 */
async function fetchBytesOnce(
  url: string,
  timing: FontPipelineTiming,
  fetchImpl: typeof fetch,
): Promise<Uint8Array> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), timing.stallMs);
    // Node-only hygiene so a stray timer never keeps a test process alive.
    (timer as unknown as { unref?: () => void }).unref?.();
  };
  arm();
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    const body = response.body;
    if (body == null || typeof body.getReader !== 'function') {
      // No stream (opaque response): one stall window bounds the whole read.
      const buffer = await response.arrayBuffer();
      return new Uint8Array(buffer);
    }
    const reader = body.getReader();
    const parts: Uint8Array[] = [];
    for (;;) {
      arm();
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Bounded retries per URL. Validation failures never enter here (see below). */
async function fetchWithRecovery(
  url: string,
  timing: FontPipelineTiming,
  fetchImpl: typeof fetch,
): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= timing.attempts; attempt += 1) {
    if (attempt > 1) await delay(timing.retryDelayMs);
    try {
      return await fetchBytesOnce(url, timing, fetchImpl);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`${url} failed after ${timing.attempts} attempts: ${String(lastError)}`);
}

interface ParsedAtlas {
  pages: [string];
  [key: string]: unknown;
}

/**
 * A baked glyph JSON is trusted only if UIKit's `Font` can consume it: exactly
 * one page reference, at least one glyph, the `common.scaleW/scaleH` and
 * `info.size` fields the constructor reads (`dist/text/font.js`). Validation
 * failures are NOT retried — a corrupt body stays corrupt.
 */
function parseAndValidateAtlas(jsonBytes: Uint8Array, face: FontFaceSpec): ParsedAtlas {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch (error) {
    throw new Error(`Font atlas ${face.jsonUrl} is not valid JSON: ${String(error)}`);
  }
  if (parsed == null || typeof parsed !== 'object') {
    throw new Error(`Font atlas ${face.jsonUrl} is not a JSON object.`);
  }
  const info = parsed as Record<string, unknown>;
  const pages = info.pages;
  if (!Array.isArray(pages) || pages.length !== 1 || typeof pages[0] !== 'string') {
    throw new Error(`Font atlas ${face.jsonUrl} must reference exactly one page.`);
  }
  if (!Array.isArray(info.chars) || info.chars.length === 0) {
    throw new Error(`Font atlas ${face.jsonUrl} carries no glyphs.`);
  }
  const common = info.common;
  if (common == null || typeof common !== 'object'
    || typeof (common as Record<string, unknown>).scaleW !== 'number'
    || typeof (common as Record<string, unknown>).scaleH !== 'number') {
    throw new Error(`Font atlas ${face.jsonUrl} is missing common.scaleW/scaleH, which UIKit's Font reads.`);
  }
  const meta = info.info;
  if (meta == null || typeof meta !== 'object' || typeof (meta as Record<string, unknown>).size !== 'number') {
    throw new Error(`Font atlas ${face.jsonUrl} is missing info.size.`);
  }
  return parsed as ParsedAtlas;
}

/** Measured generator pages start with this PNG signature (the generator asserts it too). */
function hasPngSignature(bytes: Uint8Array): boolean {
  return bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** The pipeline instance `readFontPipeline()` reports; the adapter installs it. */
let activePipeline: FontPipeline | null = null;

/** Pure read API for HUD gates: no timers, no promises, safe from any system. */
export function readFontPipeline(): FontPipelineSnapshot {
  return activePipeline == null
    ? { state: 'loading', readyFaces: 0, totalFaces: 0, generatedFaces: 0 }
    : activePipeline.read();
}

/** The adapter calls this once, right after constructing its pipeline. */
export function setActivePipeline(pipeline: FontPipeline | null): void {
  activePipeline = pipeline;
}

export interface FontPipelineOptions {
  faces: FontFaceSpec[];
  generate: FontGenerator;
  encodePage: PageEncoder;
  fetch: typeof fetch;
  timing: FontPipelineTiming;
  onStatus?: FontStatusListener;
}

export class FontPipeline {
  private readonly records: FontFaceRecord[];
  private readonly promises = new Map<string, Promise<ResolvedFace>>();
  private readonly generate: FontGenerator;
  private readonly encodePage: PageEncoder;
  private readonly fetchImpl: typeof fetch;
  private readonly timing: FontPipelineTiming;
  private readonly onStatus: FontStatusListener | undefined;
  /** On-device generation is strictly sequential: one MSDF worker, face order. */
  private queue: Promise<unknown> = Promise.resolve();
  private lastReportedState: FontPipelineState = 'loading';
  private lastReportedDetail = '';

  constructor(options: FontPipelineOptions) {
    this.generate = options.generate;
    this.encodePage = options.encodePage;
    this.fetchImpl = options.fetch;
    this.timing = options.timing;
    this.onStatus = options.onStatus;
    this.records = options.faces.map((face) => ({ face, status: 'pending', generated: false }));
  }

  /** Start every face now so per-face preload calls resolve from warm promises. */
  prewarm(): void {
    for (const record of this.records) {
      // Attach a no-op catch so a face that fails by itself (headset offline)
      // never becomes an unhandled rejection; loadFace callers still see it.
      void this.loadFace(record.face).catch(() => undefined);
    }
  }

  /** One memoised promise per face: repeated preload calls share the work. */
  loadFace(face: FontFaceSpec): Promise<ResolvedFace> {
    const memoised = this.promises.get(face.id);
    if (memoised != null) return memoised;
    const promise = this.resolveFace(face);
    this.promises.set(face.id, promise);
    return promise;
  }

  read(): FontPipelineSnapshot {
    const total = this.records.length;
    let readyFaces = 0;
    let generatedFaces = 0;
    let fallbackPending = false;
    let failed = false;
    for (const record of this.records) {
      if (record.status === 'resolved') {
        readyFaces += 1;
        if (record.generated) generatedFaces += 1;
      } else if (record.status === 'failed') {
        failed = true;
      } else if (record.status === 'baked-failed') {
        fallbackPending = true;
      }
    }
    const state: FontPipelineState = failed
      ? 'failed'
      : readyFaces === total
        ? 'ready'
        : fallbackPending
          ? 'fallback'
          : 'loading';
    return { state, readyFaces, totalFaces: total, generatedFaces };
  }

  private report(): void {
    const snapshot = this.read();
    // 'ready' is reported bare (the boot overlay and HUD gates branch on the
    // state); 'fallback'/'failed' carry the "N of M baked faces unavailable"
    // detail, including every count step while the state stays 'fallback'.
    const detail = snapshot.state === 'ready' ? undefined : this.detailFor(snapshot);
    if (snapshot.state === this.lastReportedState && snapshot.state !== 'fallback') return;
    if (snapshot.state === this.lastReportedState && detail === this.lastReportedDetail) return;
    this.lastReportedState = snapshot.state;
    this.lastReportedDetail = detail ?? '';
    this.onStatus?.(snapshot.state, detail);
  }

  /** The brief's fixed detail shape, counting every face that left the baked path. */
  private detailFor(snapshot: FontPipelineSnapshot): string {
    let unavailable = 0;
    for (const record of this.records) {
      if (record.status === 'baked-failed' || record.status === 'failed'
        || (record.status === 'resolved' && record.generated)) unavailable += 1;
    }
    return `${unavailable} of ${snapshot.totalFaces} baked faces unavailable`;
  }

  private markAndReport(face: FontFaceSpec, status: FontFaceRecord['status'], generated: boolean): void {
    const record = this.records.find((entry) => entry.face.id === face.id);
    if (record != null) {
      record.status = status;
      record.generated = generated;
    }
    this.report();
  }

  private async resolveFace(face: FontFaceSpec): Promise<ResolvedFace> {
    try {
      const baked = await this.loadBakedFace(face);
      this.markAndReport(face, 'resolved', false);
      return baked;
    } catch (bakedError) {
      this.markAndReport(face, 'baked-failed', false);
      // Strictly sequential generation, in face order: MSDF runs one worker.
      const next = this.queue.then(() => this.generate(face, bakedError));
      this.queue = next.catch(() => undefined);
      try {
        // The generation path has no stall window of its own (three's
        // FileLoader has no timeout, the MSDF worker neither), so a hung
        // worker would leave the pipeline claiming "generating" forever.
        // The whole-face watchdog turns that hang into the honest `failed`.
        const generated = await Promise.race([
          next,
          delay(GENERATION_WATCHDOG_MS).then(() => {
            throw new Error(`on-device generation for ${face.id} exceeded ${GENERATION_WATCHDOG_MS} ms`);
          }),
        ]);
        this.markAndReport(face, 'resolved', true);
        return generated;
      } catch (generationError) {
        this.markAndReport(face, 'failed', false);
        throw generationError;
      }
    }
  }

  /** Glyph JSON, then the page — both validated before the face is usable. */
  private async loadBakedFace(face: FontFaceSpec): Promise<ResolvedFace> {
    const jsonBytes = await fetchWithRecovery(face.jsonUrl, this.timing, this.fetchImpl);
    const atlas = parseAndValidateAtlas(jsonBytes, face);
    const pageBytes = await fetchWithRecovery(face.pageUrl, this.timing, this.fetchImpl);
    if (!hasPngSignature(pageBytes)) {
      throw new Error(`Font atlas page ${face.pageUrl} is not a PNG (bad signature).`);
    }
    // UIKit loads the page itself from `info.pages[0]` (text/cache.js); a
    // data: URL keeps that load off the network entirely.
    atlas.pages = [this.encodePage(pageBytes)];
    return atlas;
  }
}
