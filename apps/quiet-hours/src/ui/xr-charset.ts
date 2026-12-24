import { en } from './i18n/en.js';
import { ru } from './i18n/ru.js';

/** Panel font file, as referenced by the @font-face rules in public/ui. */
export const XR_PANEL_FONT_FILE = '/assets/fonts/Geologica-Regular.ttf';

/**
 * Characters rasterised into the Geologica atlas of the world-space panels:
 * the RU/EN alphabets, every character of both UI dictionaries and the
 * characters of dynamic values the panels print (actor IDs, provenance, times).
 */
export const XR_FONT_CHARSET = [...new Set([
  ' \tABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя',
  ...Object.values(en),
  ...Object.values(ru),
].join(''))].join('');

/** What UIKit's TTF loader rasterises when a font asks for nothing more. */
export const PANEL_DEFAULT_CHARSET = ' \tABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!?.,;:\'"()-[]{}@#$%&*+=/\\<>';

/**
 * The panel fonts, by the file each @font-face of public/ui names, and the
 * baked atlas of each in public/assets/fonts (tools/fonts/build-panel-fonts.mjs):
 * rasterising the two at run time took this desktop fourteen seconds, the
 * panel standing without its text until then, so every device draws the baked
 * atlas instead.
 */
export const XR_PANEL_FONTS: ReadonlyMap<string, { family: string; weight: number; baked: string }> = new Map([
  [XR_PANEL_FONT_FILE, { family: 'Geologica', weight: 400, baked: 'geologica.msdf.json' }],
  ['/assets/fonts/unbounded-bold-latin.ttf', { family: 'Unbounded', weight: 700, baked: 'unbounded-bold.msdf.json' }],
]);
