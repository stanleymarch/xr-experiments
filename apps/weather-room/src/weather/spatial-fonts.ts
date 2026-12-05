/**
 * Spatial-font (UIKit MSDF atlas) coverage for WEATHER//ROOM.
 *
 * Exact cause (measured in the local SDK corpus, not a guess):
 * `@pmndrs/uikit`'s `TTFLoader` generates its MSDF atlas at runtime with a
 * charset default of ASCII printables plus `°ÄÖÜäöüß§`
 * (`@pmndrs/uikit/dist/loaders/ttf.js` `DEFAULT_OPTIONS`). `@drawcall/uikitml`
 * calls `loadAsync(src)` with a plain URL string (`dist/fonts.js` `loadTTF`),
 * so every custom TTF gets an ASCII-only atlas even when the source font
 * contains full Cyrillic outlines. Any glyph outside that atlas hits
 * `Font.getGlyphInfo` → `console.warn('Missing glyph info for character …')`
 * and renders as a tofu box (`@pmndrs/uikit/dist/text/font.js`).
 *
 * No `@font-face` descriptor can fix this: the UIKitML parser accepts only
 * `font-family`/`src`/`font-weight` with a `.ttf` URL (`dist/css.js`
 * `parseFontFace`), and `InstantiateOptions` carries no font passthrough.
 * The only app-owned seam is replacing the resolved `fontFamilies` loader
 * functions on the instantiated panel root; children inherit them through
 * UIKit's `computedFontFamilies`, and swapping the map re-fires each text
 * node's `computedFont` effect so the fuller atlas is generated once and
 * then shared from UIKit's font cache.
 *
 * `weather.uikitml` keeps its four used `.ttf` declarations untouched (they
 * build the family map this module overrides). If a face is added/renamed
 * there, update `SPATIAL_FONT_FILES` below and regenerate the atlases.
 *
 * One owner for the fallback: `font-atlas.ts` patches
 * `UIKit.TTFLoader.prototype.loadAsync` before `World.create()`, so the loaders
 * installed here simply call that patched loader with the face's TTF URL. The
 * baked full-charset face (or, when the baked atlas is unavailable, an
 * on-device generation with `SPATIAL_ATLAS_OPTIONS` — never the stock ASCII
 * default) comes back through the same memoised pipeline promise as the SDK's
 * `@font-face` preload.
 */

import { UIKit } from '@iwsdk/core';
import type { UIKitMLAsset } from '@iwsdk/core';
import { firstFontOf } from './font-atlas.js';
import type { SpatialFontFace } from './font-atlas.js';
import { SPATIAL_FONT_CHARSET } from './font-charset.js';

/** Family → weight → TTF file, mirroring the used faces in weather.uikitml. */
const SPATIAL_FONT_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Geologica: {
    '500': 'fonts/Geologica-Medium.ttf',
    '600': 'fonts/Geologica-SemiBold.ttf',
    '700': 'fonts/Geologica-Bold.ttf',
  },
  Unbounded: {
    '700': 'fonts/Unbounded-Bold.ttf',
  },
};

export { SPATIAL_FONT_CHARSET };

const absoluteFontUrl = (file: string): string =>
  new URL(`${import.meta.env.BASE_URL}${file.replace(/^\/+/u, '')}`, window.location.href).href;

/** One resolved MSDF face: the non-URL member of the SDK's own family map. */
type FontLoaderFn = () => Promise<SpatialFontFace>;

/**
 * Resolve a face through the patched baked loader (see module header). A failed
 * face rejects (UIKit logs it and leaves the face unresolved) instead of
 * rendering tofu boxes — the ASCII path no longer exists anywhere.
 */
function charsetLoader(url: string): FontLoaderFn {
  return () => new UIKit.TTFLoader().loadAsync(url).then((loaded) => firstFontOf(loaded, url));
}

/**
 * Replace the panel root's MSDF loaders with ones that resolve through the
 * baked pipeline. Safe to call once the `weather-panel` scene object exists;
 * returns `false` (leaving the preloaded atlas in place) when the panel or its
 * UIKit root is not ready yet.
 */
export function installSpatialFonts(panel: UIKitMLAsset | null | undefined): boolean {
  // Component.setProperties merges over the existing base layer
  // (resetProperties({...this.inputProperties, ...inputProperties}) in the
  // SDK corpus), so passing only fontFamilies preserves every other root
  // base property. No public getProperties() exists in the corpus
  // (component.d.ts exposes set/resetProperties only), and none is needed.
  const root = panel?.document?.rootElement;
  if (root == null) return false;
  const fontFamilies: Record<string, Record<string, FontLoaderFn>> = {};
  for (const [family, weights] of Object.entries(SPATIAL_FONT_FILES)) {
    const loaders: Record<string, FontLoaderFn> = {};
    for (const [weight, file] of Object.entries(weights)) {
      loaders[weight] = charsetLoader(absoluteFontUrl(file));
    }
    fontFamilies[family] = loaders;
  }
  root.setProperties({ fontFamilies });
  return true;
}
