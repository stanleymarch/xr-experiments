import { UIKit } from '@iwsdk/core';
import { XR_FONT_CHARSET, XR_PANEL_FONT_FILE } from './xr-charset.js';

type TtfLoadInput = Parameters<UIKit.TTFLoader['loadAsync']>[0];

/**
 * UIKit's TTF loader rasterises an ASCII-only charset, so a Cyrillic TTF
 * declared through @font-face still cannot draw Cyrillic. Route the panel
 * font through the same loader with the full charset and a larger page.
 * Install before the world loads its UIKitML panels.
 */
export function installXrFontCharset(): () => void {
  const original = UIKit.TTFLoader.prototype.loadAsync;
  const patched: UIKit.TTFLoader['loadAsync'] = function (this: UIKit.TTFLoader, input, onProgress) {
    const entries = (Array.isArray(input) ? input : [input]).map((entry) => {
      const source = typeof entry === 'string' ? { url: entry } : entry;
      if (!source.url.endsWith(XR_PANEL_FONT_FILE)) return entry;
      return { ...source, charset: XR_FONT_CHARSET, textureSize: [1024, 1024] as [number, number] };
    });
    return original.call(this, entries as TtfLoadInput, onProgress);
  };
  UIKit.TTFLoader.prototype.loadAsync = patched;
  return () => {
    if (UIKit.TTFLoader.prototype.loadAsync === patched) UIKit.TTFLoader.prototype.loadAsync = original;
  };
}
