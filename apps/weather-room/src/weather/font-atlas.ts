/**
 * Thin adapter between the baked-font pipeline and UIKit.
 *
 * `@pmndrs/uikit` normally builds MSDF atlases in a worker at runtime. With its
 * default input — a plain URL string — the charset is the ASCII default
 * (`dist/loaders/ttf.js` `DEFAULT_OPTIONS.charset`), which renders every
 * Cyrillic letter as a solid box (`dist/text/font.js` `MISSING_GLYPH`,
 * `renderSolid: true`). The panel's four faces are therefore baked at build
 * time (`scripts/generate-font-atlases.mjs`, 2,753,246 B of glyph JSON + 1024 px
 * PNG pages measured in this build) and served by `font-pipeline.ts`, which is
 * framework-neutral and owns the patient-fetch/retry/fallback logic.
 *
 * This module only:
 * - patches `TTFLoader.prototype.loadAsync` so both the SDK's `@font-face`
 *   preload (`@drawcall/uikitml/dist/fonts.js` `loadTTF` calls `loadAsync(src)`
 *   with a plain URL string) and any explicit loader receive the baked face;
 * - passes unknown font sources and requests that carry explicit generator
 *   options through to the stock loader untouched;
 * - generates on device — ONLY after the baked atlas failed all attempts, and
 *   ALWAYS with `SPATIAL_ATLAS_OPTIONS` (the full charset), never the default;
 * - reports pipeline status through `onFontPipelineStatus` and the inline boot
 *   overlay's `window.__weatherFontStatus` hook, and re-exports
 *   `readFontPipeline` for HUD gates.
 *
 * The stock loader is never invoked for a panel face as a plain URL: a failed
 * face rejects instead, so UIKit keeps the text unresolved (its `computedFont`
 * holds the previous font) rather than drawing ASCII-only tofu.
 */

import { UIKit } from '@iwsdk/core';
import manifest from './font-atlas-manifest.json';
import {
  DEFAULT_FONT_PIPELINE_TIMING,
  FontPipeline,
  buildFontFaces,
  setActivePipeline,
} from './font-pipeline.js';
import type {
  FontFaceSpec,
  FontPipelineState,
  FontPipelineTiming,
} from './font-pipeline.js';
import { SPATIAL_ATLAS_OPTIONS } from './font-charset.js';

export { readFontPipeline } from './font-pipeline.js';
export type { FontPipelineState, FontPipelineSnapshot } from './font-pipeline.js';

interface FontAtlasEntry {
  family: string;
  weight: string;
  src: string;
  json: string;
  page: string;
}

interface FontAtlasManifest {
  version: number;
  generatorVersion: number;
  buildId: string;
  fonts: FontAtlasEntry[];
}

type LoadAsyncInput = Parameters<UIKit.TTFLoader['loadAsync']>[0];
type LoadAsyncProgress = Parameters<UIKit.TTFLoader['loadAsync']>[1];

interface PatchableTTFLoader {
  loadAsync(input: LoadAsyncInput, onProgress?: LoadAsyncProgress): Promise<UIKit.MSDFResult>;
  __weatherPreGeneratedFonts?: boolean;
}

const atlasManifest = manifest as FontAtlasManifest;
const atlasBase = import.meta.env.BASE_URL;

/** The UIKitML document the panel's @font-face srcs resolve against (assets.ts). */
const PANEL_DOCUMENT_PATH = 'ui/weather.uikitml';

function panelDocumentUrl(): string {
  return new URL(`${atlasBase}${PANEL_DOCUMENT_PATH}`, window.location.href).href;
}

/** TTF URL → baked face: exact URL first, then the file name as path suffix. */
function faceBySource(faces: FontFaceSpec[], url: string): FontFaceSpec | null {
  const exact = faces.find((face) => face.ttfUrl === url);
  if (exact != null) return exact;
  let pathname: string;
  try {
    pathname = new URL(url, window.location.href).pathname;
  } catch {
    return null;
  }
  return (
    faces.find((face) => pathname.endsWith(`/${face.ttfUrl.split('/').pop() ?? ''}`)) ?? null
  );
}

/** True when a request carries its own generator options: not our baked path. */
function hasExplicitAtlasOptions(item: unknown): boolean {
  if (item == null || typeof item !== 'object') return false;
  const candidate = item as { charset?: unknown; fontSize?: unknown; textureSize?: unknown };
  return candidate.charset != null || candidate.fontSize != null || candidate.textureSize != null;
}

/**
 * Classify a `loadAsync` input against the baked manifest:
 * `{ specs }` — serve from the pipeline; `{ passthrough: true }` — unknown font
 * or explicit options, hand the ORIGINAL input to the stock loader; `null` —
 * not URL-shaped at all, also stock.
 */
function inputFaceSpecs(
  faces: FontFaceSpec[],
  input: LoadAsyncInput,
): { specs: FontFaceSpec[] } | { passthrough: true } | null {
  const items: unknown[] = Array.isArray(input) ? input : [input];
  if (items.some((item) => hasExplicitAtlasOptions(item))) return { passthrough: true };
  const urls: string[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      urls.push(item);
      continue;
    }
    if (item != null && typeof item === 'object') {
      const url = (item as { url?: unknown }).url;
      if (typeof url === 'string') {
        urls.push(url);
        continue;
      }
    }
    return null;
  }
  const specs: FontFaceSpec[] = [];
  for (const url of urls) {
    const face = faceBySource(faces, url);
    if (face == null) return { passthrough: true };
    specs.push(face);
  }
  return { specs };
}

/** One resolved MSDF face: the non-URL member of the SDK's own family map. */
type UIKitFace = Exclude<UIKit.MSDFResult[string][number], string>;
export type SpatialFontFace = UIKitFace;

/** First resolved face of a loader result — the non-URL member of the family map. */
export function firstFontOf(loaded: UIKit.MSDFResult, source: string): UIKitFace {
  const firstFamily = Object.values(loaded)[0];
  const font =
    firstFamily == null
      ? undefined
      : Object.values(firstFamily).find(
          (entry): entry is UIKitFace => typeof entry !== 'string',
        );
  if (font == null) throw new Error(`Spatial font "${source}" produced no font face.`);
  return font;
}

/**
 * Measured largest baked page in this build: 687,940 B (Unbounded-700), i.e. a
 * 917,278-char data URL. 32 KiB chunks keep each `fromCharCode` call's argument
 * list small on the headset browser.
 */
const DATA_URL_CHUNK = 32_768;

/** Binary page → `data:` URL so UIKit's TextureLoader never hits the network. */
function encodePage(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += DATA_URL_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + DATA_URL_CHUNK));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

const pipelineListeners = new Set<(state: FontPipelineState, detail?: string) => void>();

/**
 * Module-level subscription for the baked-atlas pipeline state. The spatial
 * panel is deliberately not wired: its status line is owned by the weather
 * loader and would fight the 2 Hz text throttle.
 */
export function onFontPipelineStatus(
  listener: (state: FontPipelineState, detail?: string) => void,
): () => void {
  pipelineListeners.add(listener);
  return () => {
    pipelineListeners.delete(listener);
  };
}

function reportStatus(state: FontPipelineState, detail?: string): void {
  // The DOM boot overlay (inline script) is the primary channel: it exists
  // before modules run, so even an early failure is reported.
  try {
    window.__weatherFontStatus?.(state, detail);
  } catch {
    // A broken overlay hook must never break the font path itself.
  }
  for (const listener of pipelineListeners) {
    try {
      listener(state, detail);
    } catch {
      // Same rule for module listeners.
    }
  }
}

declare global {
  interface Window {
    __weatherFontStatus?: (state: FontPipelineState, detail?: string) => void;
  }
}

/**
 * Install the baked-atlas loader. Must run before `World.create()` so the
 * UIKitML `@font-face` preload already uses it. `timing` overrides exist for
 * the Node tests; production uses {@link DEFAULT_FONT_PIPELINE_TIMING}.
 */
export function installPreGeneratedFonts(timing?: Partial<FontPipelineTiming>): void {
  if (atlasManifest.fonts.length === 0) return;

  const proto = UIKit.TTFLoader.prototype as unknown as PatchableTTFLoader;
  if (proto.__weatherPreGeneratedFonts === true) return;
  proto.__weatherPreGeneratedFonts = true;
  const original = proto.loadAsync;

  const faces = buildFontFaces(atlasManifest, {
    documentUrl: panelDocumentUrl(),
    atlas: SPATIAL_ATLAS_OPTIONS,
  });

  const generateWithFullCharset = async (
    face: FontFaceSpec,
    bakedError: unknown,
  ): Promise<UIKitFace> => {
    // One diagnostic per face that left the baked path; the probe greps for it.
    // The full charset is the whole point: the stock default would draw
    // Cyrillic as boxes.
    console.warn(
      `[weather-room] baked font atlas unavailable for ${face.id}; generating the full-charset atlas on device.`,
      bakedError,
    );
    const loaded = await new UIKit.TTFLoader().loadAsync([
      {
        url: face.ttfUrl,
        charset: face.atlas.charset as string,
        fontSize: face.atlas.fontSize as number,
        textureSize: face.atlas.textureSize as [number, number],
        fieldRange: face.atlas.fieldRange as number,
        padding: face.atlas.padding as number,
        fixOverlaps: face.atlas.fixOverlaps as boolean,
      },
    ]);
    return firstFontOf(loaded, face.ttfUrl);
  };

  const pipeline = new FontPipeline({
    faces,
    generate: generateWithFullCharset,
    encodePage,
    fetch: (input, init) => fetch(input, init),
    timing: { ...DEFAULT_FONT_PIPELINE_TIMING, ...timing },
    onStatus: reportStatus,
  });
  setActivePipeline(pipeline);

  proto.loadAsync = function (
    this: UIKit.TTFLoader,
    input: LoadAsyncInput,
    onProgress?: LoadAsyncProgress,
  ): Promise<UIKit.MSDFResult> {
    const match = inputFaceSpecs(faces, input);
    if (match == null || 'passthrough' in match) return original.call(this, input, onProgress);
    // No catch into the stock loader: if the baked atlas AND the on-device
    // full-charset generation both fail, the promise rejects. Through the
    // SDK preload path that rejection aborts World.create and surfaces the
    // boot-error card; through the lazy installSpatialFonts loaders UIKit
    // logs it and keeps the previous font. Either way: never an ASCII face.
    return Promise.all(
      match.specs.map((spec) =>
        pipeline.loadFace(spec).then((payload) => ({ spec, face: payload as UIKitFace })),
      ),
    ).then((pairs) => {
      const merged: UIKit.MSDFResult = {};
      for (const { spec, face } of pairs) {
        merged[spec.family] = { ...(merged[spec.family] ?? {}), [spec.weight]: face };
      }
      return merged;
    });
  };

  // The SDK preload is sequential; start every face now (glyph JSON + page)
  // so each preload resolves from an already-warm promise.
  pipeline.prewarm();
}
