import { UIKit } from '@iwsdk/core';
import { PANEL_DEFAULT_CHARSET, XR_FONT_CHARSET, XR_PANEL_FONTS } from './xr-charset.js';

type TtfLoadInput = Parameters<UIKit.TTFLoader['loadAsync']>[0];
type FontFamilies = Awaited<ReturnType<UIKit.TTFLoader['loadAsync']>>;

/** The panel font a URL names, by the file it ends with: the published page serves it under its base path. */
function panelFont(url: string): { family: string; weight: number; baked: string } | undefined {
  return [...XR_PANEL_FONTS].find(([file]) => url.endsWith(file))?.[1];
}

/** The baked atlases, fetched once per page while each request succeeds. */
const baked = new Map<string, Promise<unknown>>();

function bakedAtlas(fileName: string): Promise<unknown> {
  let loading = baked.get(fileName);
  if (loading === undefined) {
    loading = fetch(`${import.meta.env.BASE_URL}assets/fonts/${fileName}`).then((response) => {
      if (!response.ok) throw new Error(`${fileName}: HTTP ${response.status}`);
      return response.json();
    });
    baked.set(fileName, loading);
    loading.catch(() => baked.delete(fileName));
  }
  return loading;
}

/**
 * The world-space panels' fonts do not wait on a device: UIKit's TTF loader
 * rasterises an ASCII-only charset, and rasterising the whole charset of the
 * two panel fonts at run time took this desktop fourteen seconds, the panel
 * standing without its text until then. Each panel font is answered from its
 * baked atlas, the whole charset in a larger page; a baked atlas that cannot be
 * fetched falls back to the loader itself, with the whole charset and a larger
 * page. Install before the world loads its UIKitML panels.
 */
export function installXrFontCharset(): () => void {
  const original = UIKit.TTFLoader.prototype.loadAsync;
  const patched: UIKit.TTFLoader['loadAsync'] = function (this: UIKit.TTFLoader, input, onProgress) {
    const entries = (Array.isArray(input) ? input : [input]).map((entry) => (typeof entry === 'string' ? { url: entry } : entry));
    if (!entries.every((entry) => panelFont(String(entry.url)) !== undefined)) return original.call(this, entries as TtfLoadInput, onProgress);
    return Promise.all(entries.map(async (entry) => {
      const font = panelFont(String(entry.url))!;
      try {
        return { [font.family]: { [font.weight]: await bakedAtlas(font.baked) } } as FontFamilies;
      } catch {
        const charset = font.family === 'Geologica' ? XR_FONT_CHARSET : PANEL_DEFAULT_CHARSET;
        return original.call(this, [{ ...entry, charset, textureSize: [1024, 1024] as [number, number] }], onProgress);
      }
    })).then((families) => Object.assign({}, ...families) as FontFamilies);
  };
  UIKit.TTFLoader.prototype.loadAsync = patched;
  return () => {
    if (UIKit.TTFLoader.prototype.loadAsync === patched) UIKit.TTFLoader.prototype.loadAsync = original;
  };
}
