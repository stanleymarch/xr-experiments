/**
 * WEATHER//ROOM language detection — plain Node (`node --test`).
 *
 * `i18n.ts` detects the language once, while the module evaluates, so every case
 * imports a fresh module instance: the TypeScript is bundled once with the app's
 * own esbuild and re-imported with a cache-busting query. `navigator`,
 * `localStorage` and `location` are stand-ins installed before each import.
 */
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const testDir = fileURLToPath(new URL('.', import.meta.url));
const appRoot = path.resolve(testDir, '..');
const require = createRequire(path.join(appRoot, 'package.json'));
const esbuild = require('esbuild');

// ---------------------------------------------------------------------------
// Bundling (self-contained on purpose: no shared helper file in this folder).
// ---------------------------------------------------------------------------

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weather-room-language-'));
const bundleUrl = pathToFileURL(path.join(tempDir, 'bundle.mjs')).href;

after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

async function bundledUrl() {
  if (bundledUrl.done) return bundleUrl;
  await esbuild.build({
    stdin: {
      contents: "export * from './weather/i18n.ts';\n",
      loader: 'ts',
      resolveDir: path.join(appRoot, 'src'),
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: fileURLToPath(bundleUrl),
    write: true,
    logLevel: 'silent',
    absWorkingDir: appRoot,
  });
  bundledUrl.done = true;
  return bundleUrl;
}

// ---------------------------------------------------------------------------
// Browser stand-ins.
// ---------------------------------------------------------------------------

/** Node's `navigator` is a getter without a setter, so globals are defined property-wise. */
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const define = (name, value) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

after(() => {
  delete globalThis.localStorage;
  delete globalThis.location;
  if (originalNavigator == null) delete globalThis.navigator;
  else Object.defineProperty(globalThis, 'navigator', originalNavigator);
});

function storage(initial) {
  const values = new Map(initial == null ? [] : [['weather-room.lang', initial]]);
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

const cases = { ran: 0 };

/**
 * Import a fresh `i18n.ts` under a device configuration.
 * `navigator: null` means no navigator at all; `navigator.languages` is left out
 * on purpose for the "no languages list" cases.
 */
async function loadFresh({ navigator: nav, search = '', stored } = {}) {
  if (nav === null) define('navigator', undefined);
  else define('navigator', nav);
  define('location', { search });
  define('localStorage', storage(stored));
  cases.ran += 1;
  return import(`${await bundledUrl()}?case=${cases.ran}`);
}

const device = (languages, language = languages?.[0]) => (languages == null ? { language } : { language, languages });

describe('language detection follows the device language list in order', () => {
  test("['ru-RU'] selects Russian", async () => {
    const i18n = await loadFresh({ navigator: device(['ru-RU']) });
    assert.equal(i18n.getLanguage(), 'ru');
  });

  test("['de-DE','ru-RU','en'] selects Russian: the first supported entry wins, not the first entry", async () => {
    const i18n = await loadFresh({ navigator: device(['de-DE', 'ru-RU', 'en']) });
    assert.equal(i18n.getLanguage(), 'ru');
  });

  test("['en-US','ru'] selects English", async () => {
    const i18n = await loadFresh({ navigator: device(['en-US', 'ru']) });
    assert.equal(i18n.getLanguage(), 'en');
  });

  test("['fr-FR'] selects English (unsupported language)", async () => {
    const i18n = await loadFresh({ navigator: device(['fr-FR']) });
    assert.equal(i18n.getLanguage(), 'en');
  });

  test("['tr-TR', 'ja-JP'] with language 'ru-RU' selects English: only the list is walked", async () => {
    // `navigator.language` is the fallback for a missing list, not an extra
    // vote after it (the two never disagree in a real browser).
    const i18n = await loadFresh({ navigator: device(['tr-TR', 'ja-JP'], 'ru-RU') });
    assert.equal(i18n.getLanguage(), 'en');
  });

  test('an empty languages list falls back to navigator.language', async () => {
    const i18n = await loadFresh({ navigator: { language: 'ru', languages: [] } });
    assert.equal(i18n.getLanguage(), 'ru');
  });

  test('no languages list but language "ru" selects Russian', async () => {
    const i18n = await loadFresh({ navigator: { language: 'ru' } });
    assert.equal(i18n.getLanguage(), 'ru');
  });

  test('no languages list and an unrelated language selects English', async () => {
    const i18n = await loadFresh({ navigator: { language: 'sv-SE' } });
    assert.equal(i18n.getLanguage(), 'en');
  });

  test('no navigator at all selects English', async () => {
    const i18n = await loadFresh({ navigator: null });
    assert.equal(i18n.getLanguage(), 'en');
    assert.equal(i18n.detectedLocale(), '');
  });

  test('the primary subtag is matched case-insensitively and the rest of the tag is ignored', async () => {
    const upper = await loadFresh({ navigator: device(['EN-gb']) });
    assert.equal(upper.getLanguage(), 'en');
    const scriptSubtag = await loadFresh({ navigator: device(['zh-Hant', 'RU-Cyrl-RU']) });
    assert.equal(scriptSubtag.getLanguage(), 'ru');
  });

  test('a tag whose primary subtag merely starts with "ru" is not Russian', async () => {
    // 'rue' is Rusyn. The previous rule (`language.toLowerCase().startsWith('ru')`)
    // would have picked Russian for it.
    const i18n = await loadFresh({ navigator: device(['rue-SK']) });
    assert.equal(i18n.getLanguage(), 'en');
  });
});

describe('overrides: URL parameter, then stored choice, then device', () => {
  test('a stored override beats the device language', async () => {
    const storedRu = await loadFresh({ navigator: device(['en-US']), stored: 'ru' });
    assert.equal(storedRu.getLanguage(), 'ru');
    const storedEn = await loadFresh({ navigator: device(['ru-RU']), stored: 'en' });
    assert.equal(storedEn.getLanguage(), 'en');
  });

  test('?lang=ru on an English device selects Russian and persists it', async () => {
    const i18n = await loadFresh({ navigator: device(['en-US']), search: '?lang=ru' });
    assert.equal(i18n.getLanguage(), 'ru');
    assert.equal(localStorage.getItem(i18n.LANG_STORAGE_KEY), 'ru');
    assert.equal(i18n.LANG_STORAGE_KEY, 'weather-room.lang');
  });

  test('?lang=en on a Russian device selects English and persists it', async () => {
    const i18n = await loadFresh({ navigator: device(['ru-RU']), search: '?lang=en' });
    assert.equal(i18n.getLanguage(), 'en');
    assert.equal(localStorage.getItem(i18n.LANG_STORAGE_KEY), 'en');
  });

  test('?lang=ru wins over a stored "en" and replaces it', async () => {
    const i18n = await loadFresh({ navigator: device(['en-US']), search: '?lang=ru', stored: 'en' });
    assert.equal(i18n.getLanguage(), 'ru');
    assert.equal(localStorage.getItem(i18n.LANG_STORAGE_KEY), 'ru');
  });

  test('?lang=RU is accepted case-insensitively, also next to other parameters', async () => {
    const upper = await loadFresh({ navigator: device(['en-US']), search: '?lang=RU' });
    assert.equal(upper.getLanguage(), 'ru');
    const mixed = await loadFresh({ navigator: device(['en-US']), search: '?occlusion=1&lang=Ru&x=1' });
    assert.equal(mixed.getLanguage(), 'ru');
  });

  test('?lang=xx is ignored: the device decides and nothing is persisted', async () => {
    const english = await loadFresh({ navigator: device(['en-US']), search: '?lang=xx' });
    assert.equal(english.getLanguage(), 'en');
    assert.equal(localStorage.getItem(english.LANG_STORAGE_KEY), null);
    const russian = await loadFresh({ navigator: device(['ru-RU']), search: '?lang=xx' });
    assert.equal(russian.getLanguage(), 'ru');
    assert.equal(localStorage.getItem(russian.LANG_STORAGE_KEY), null);
  });

  test('an empty or absent lang parameter is ignored and does not touch the stored choice', async () => {
    const empty = await loadFresh({ navigator: device(['en-US']), search: '?lang=', stored: 'ru' });
    assert.equal(empty.getLanguage(), 'ru', 'the stored choice still applies');
    assert.equal(localStorage.getItem(empty.LANG_STORAGE_KEY), 'ru');
    const other = await loadFresh({ navigator: device(['en-US']), search: '?occlusion=1' });
    assert.equal(other.getLanguage(), 'en');
    const invalidKeepsStored = await loadFresh({ navigator: device(['ru-RU']), search: '?lang=xx', stored: 'en' });
    assert.equal(invalidKeepsStored.getLanguage(), 'en', 'an unknown value does not clear a stored choice');
  });

  test('?lang still selects a language when storage is unavailable (private mode)', async () => {
    define('navigator', device(['en-US']));
    define('location', { search: '?lang=ru' });
    define('localStorage', {
      getItem: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    cases.ran += 1;
    const i18n = await import(`${await bundledUrl()}?case=${cases.ran}`);
    assert.equal(i18n.getLanguage(), 'ru');
  });

  test('a corrupted stored value is ignored in favour of the device', async () => {
    const i18n = await loadFresh({ navigator: device(['ru-RU']), stored: 'klingon' });
    assert.equal(i18n.getLanguage(), 'ru');
  });
});

describe('detectedLocale reports the raw device locale for diagnostics', () => {
  test('it is navigator.language whatever the selected language is', async () => {
    const i18n = await loadFresh({ navigator: device(['de-DE', 'ru-RU']), search: '?lang=en', stored: 'ru' });
    assert.equal(i18n.detectedLocale(), 'de-DE');
    assert.equal(i18n.getLanguage(), 'en');
  });

  test('it is the empty string when the device reports no locale', async () => {
    const blank = await loadFresh({ navigator: { language: '' } });
    assert.equal(blank.detectedLocale(), '');
    const missing = await loadFresh({ navigator: { languages: ['ru-RU'] } });
    assert.equal(missing.detectedLocale(), '');
    assert.equal(missing.getLanguage(), 'ru');
  });
});

describe('the existing language API is unchanged', () => {
  test('setLanguage persists and notifies, toggleLanguage flips, listeners can unsubscribe', async () => {
    const i18n = await loadFresh({ navigator: device(['en-US']) });
    assert.equal(i18n.getLanguage(), 'en');
    assert.equal(i18n.t('enterAr'), 'Enter AR');

    const seen = [];
    const stop = i18n.onLanguageChange((lang) => seen.push(lang));
    const stopTwice = i18n.onLanguageChange((lang) => seen.push(`second:${lang}`));
    assert.equal(i18n.toggleLanguage(), 'ru');
    assert.equal(i18n.t('enterAr'), 'Войти в AR');
    assert.equal(localStorage.getItem(i18n.LANG_STORAGE_KEY), 'ru');
    assert.equal(i18n.toggleLanguage(), 'en');
    stop();
    stopTwice();
    i18n.setLanguage('ru');
    assert.deepEqual(seen, ['ru', 'second:ru', 'en', 'second:en']);

    i18n.setLanguage('xx');
    assert.equal(i18n.getLanguage(), 'ru', 'an unknown language is refused');
  });

  test('tIn, STRING_KEYS and the localize helpers still answer in both languages', async () => {
    const i18n = await loadFresh({ navigator: device(['en-US']) });
    assert.ok(i18n.STRING_KEYS.length > 80);
    for (const key of i18n.STRING_KEYS) {
      assert.equal(typeof i18n.tIn('en', key), 'string', `en:${key}`);
      assert.equal(typeof i18n.tIn('ru', key), 'string', `ru:${key}`);
    }
    assert.equal(i18n.weatherCodeName(0, 'ru'), 'Ясно');
    assert.equal(i18n.weatherCodeName(95), 'Thunder');
    assert.equal(i18n.localizePresetLabel('Tokyo', 'ru'), 'Токио');
    assert.equal(i18n.localizePresetLabel('Tokyo', 'en'), 'Tokyo');
    assert.equal(i18n.localizeLoadingLabel('Reloading weather', 'ru'), 'Обновление погоды');
    assert.equal(i18n.localizeDataPhrase('Moscow (fallback)', 'ru'), 'Москва (запасная)');
    assert.equal(i18n.formatMissing('mm/h'), '-- mm/h');
    assert.equal(i18n.providerOf('met-no-manual-location'), 'met-no');
    assert.equal(i18n.sourceStatus('Met.no', ''), 'Source: Met.no');
  });
});
