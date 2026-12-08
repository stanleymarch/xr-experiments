import type { Language, Notice } from '../../runtime/contracts.js';
import { en } from './en.js';
import { ru } from './ru.js';

export { en, ru };
export type TranslationKey = keyof typeof en;
export const NOTICE_CODES = Object.keys(en).filter((key): key is TranslationKey =>
  (key.startsWith('notice.') && key !== 'notice.unknown') || [
    'device-unsupported', 'model-not-ready', 'remote-unavailable', 'recording-missing',
    'storage-blocked', 'too-large', 'invalid-json', 'unsupported-version', 'invalid',
    'too-many-events', 'layout-mismatch',
  ].includes(key),
);

export function translate(language: Language, key: TranslationKey, params: Record<string, string | number> = {}): string {
  return (language === 'ru' ? ru[key] : en[key]).replace(/\{(\w+)\}/gu, (token, name: string) => String(params[name] ?? token));
}

export function noticeText(language: Language, notice: Pick<Notice, 'code' | 'params'>): string {
  if (Object.prototype.hasOwnProperty.call(en, notice.code)) {
    return translate(language, notice.code as TranslationKey, notice.params);
  }
  return translate(language, 'notice.unknown', { code: notice.code });
}

/** Room-interaction rejection codes (`reach.rejected`, ...) map onto `notice.<code>`. */
export function interactionNoticeKey(code: string): TranslationKey {
  const key = `notice.${code}`;
  return Object.prototype.hasOwnProperty.call(en, key) ? (key as TranslationKey) : 'notice.action.rejected';
}
