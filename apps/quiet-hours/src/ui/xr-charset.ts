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
