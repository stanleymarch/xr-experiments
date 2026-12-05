/**
 * WEATHER//ROOM — static glyph-coverage guard for the spatial panel (plain Node).
 *
 * UIKit draws a character that is missing from the active font as a solid box
 * (`MISSING_GLYPH`, `renderSolid: true`, in
 * `node_modules/@pmndrs/uikit/dist/text/font.js`), so one Cyrillic letter that
 * the baked atlases do not carry turns into a visible box on the headset. This
 * is the regression guard for "a new Russian string introduces a glyph the atlas
 * does not have": it fails when a dictionary string, a localized weather name or
 * a preset label contains a character outside the baked Geologica atlases, and
 * when an atlas no longer matches `SPATIAL_FONT_CHARSET` exactly.
 *
 * The dictionary is read through the real module (bundled once with the app's
 * own esbuild). The phrase tables that `i18n.ts` keeps private are read from the
 * TypeScript AST with the compiler already installed for `npm run typecheck`.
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
const publicRoot = path.join(appRoot, 'public');
const require = createRequire(path.join(appRoot, 'package.json'));
const esbuild = require('esbuild');
const ts = require('typescript');

// ---------------------------------------------------------------------------
// Bundle `i18n.ts` + `font-charset.ts` once (self-contained: no shared helper).
// ---------------------------------------------------------------------------

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weather-room-font-atlas-'));
const bundleUrl = pathToFileURL(path.join(tempDir, 'bundle.mjs')).href;
after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

const i18n = await (async () => {
  await esbuild.build({
    stdin: {
      contents: "export * from './weather/i18n.ts';\nexport * from './weather/font-charset.ts';\n",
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
  return import(bundleUrl);
})();

const manifest = JSON.parse(fs.readFileSync(path.join(appRoot, 'src', 'weather', 'font-atlas-manifest.json'), 'utf8'));
const SPATIAL_FONT_CHARSET = i18n.SPATIAL_FONT_CHARSET;

/** The brand lines of the panel: `.brand-kicker` (Geologica) and `.heading` (Unbounded) in weather.uikitml. */
const BRAND = Object.freeze({ kicker: 'STANIVERSE', heading: 'WEATHER//ROOM' });

// ---------------------------------------------------------------------------
// Reading the private tables of i18n.ts from its syntax tree.
// ---------------------------------------------------------------------------

const i18nSource = ts.createSourceFile(
  'i18n.ts',
  fs.readFileSync(path.join(appRoot, 'src', 'weather', 'i18n.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);

function stringLiterals(root) {
  const out = [];
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

function initializerNamed(name) {
  let found;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(i18nSource);
  assert.ok(found != null, `i18n.ts must declare \`${name}\``);
  return found;
}

/** Loader labels + data phrases: their English sources and their Russian display forms. */
const phraseTableLiterals = [
  ...stringLiterals(initializerNamed('LOADER_LABELS')),
  ...stringLiterals(initializerNamed('DATA_PHRASE_BY_EN')),
];
/** English preset names and their Russian display forms. */
const presetTableLiterals = stringLiterals(initializerNamed('table'));

// ---------------------------------------------------------------------------
// Coverage check.
// ---------------------------------------------------------------------------

const codePoint = (ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * UIKit's text layout handles the line break itself and `Font.getGlyphInfo`
 * maps `'\n'` to the space glyph, so it is not a glyph that an atlas must carry.
 */
const needsGlyph = (ch) => ch !== '\n';

/** Every character of `texts` that `atlas.chars` lacks, with the first text it came from. */
function missingGlyphs(chars, texts) {
  const missing = new Map();
  for (const text of texts) {
    for (const ch of text) {
      if (needsGlyph(ch) && !chars.has(ch) && !missing.has(ch)) missing.set(ch, text);
    }
  }
  return [...missing].map(([ch, text]) => `${ch} ${codePoint(ch)} in ${JSON.stringify(text)}`);
}

function loadAtlas(entry) {
  const jsonPath = path.join(publicRoot, entry.json);
  const pagePath = path.join(publicRoot, entry.page);
  assert.ok(fs.existsSync(jsonPath), `glyph JSON ${entry.json} is listed in the manifest but missing on disk`);
  assert.ok(fs.existsSync(pagePath), `page ${entry.page} is listed in the manifest but missing on disk`);
  const info = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.ok(Array.isArray(info.chars), `${entry.json}: chars must be an array`);
  return { entry, info, chars: new Set(info.chars.map((glyph) => glyph.char)) };
}

const atlases = manifest.fonts.map(loadAtlas);
const geologica = atlases.filter((atlas) => atlas.entry.family === 'Geologica');
const unbounded = atlases.filter((atlas) => atlas.entry.family === 'Unbounded');

/** Everything the panel can render from the dictionary, in both languages. */
function dictionaryTexts() {
  const texts = [];
  for (const key of i18n.STRING_KEYS) {
    texts.push(i18n.tIn('en', key), i18n.tIn('ru', key));
  }
  // Every branch of weatherCodeName: clear, clouds, fog, drizzle, rain, snow,
  // showers, thunder, and the unknown-code default.
  for (const code of [0, 1, 3, 45, 51, 61, 71, 80, 95, 123, -1]) {
    texts.push(i18n.weatherCodeName(code, 'en'), i18n.weatherCodeName(code, 'ru'));
  }
  for (const label of presetTableLiterals) {
    texts.push(i18n.localizePresetLabel(label, 'en'), i18n.localizePresetLabel(label, 'ru'));
  }
  texts.push(...phraseTableLiterals);
  return texts;
}

describe('every atlas listed in the manifest is complete and matches the charset', () => {
  test('the manifest lists the four faces the panel uses', () => {
    assert.deepEqual(
      manifest.fonts.map((entry) => `${entry.family}-${entry.weight}`).sort(),
      ['Geologica-500', 'Geologica-600', 'Geologica-700', 'Unbounded-700'],
    );
    assert.equal(geologica.length, 3);
    assert.equal(unbounded.length, 1);
  });

  test('each atlas has exactly one page, and it names the page file the manifest points at', () => {
    for (const { entry, info } of atlases) {
      assert.equal(info.pages.length, 1, `${entry.json}: UIKit loads exactly one page (text/cache.js loadFont)`);
      assert.equal(
        path.basename(info.pages[0]),
        path.basename(entry.page),
        `${entry.json}: pages[0] and the manifest's page disagree`,
      );
    }
  });

  test('each atlas contains exactly the characters of SPATIAL_FONT_CHARSET: none missing, none extra', () => {
    const expected = [...new Set([...SPATIAL_FONT_CHARSET])];
    assert.equal(expected.length, SPATIAL_FONT_CHARSET.length, 'the charset itself has no duplicates');
    assert.equal(manifest.charsetLength, expected.length, 'manifest.charsetLength');
    for (const { entry, chars } of atlases) {
      const missing = expected.filter((ch) => !chars.has(ch));
      const extra = [...chars].filter((ch) => !expected.includes(ch));
      assert.deepEqual(
        missing.map(codePoint),
        [],
        `${entry.json} is missing ${missing.length} charset characters`,
      );
      assert.deepEqual(
        extra.map(codePoint),
        [],
        `${entry.json} carries ${extra.length} characters outside the charset`,
      );
    }
  });

  test('the fallback atlas options equal the options recorded in the manifest', () => {
    // The on-device fallback must regenerate what the generator baked.
    assert.deepEqual(i18n.SPATIAL_ATLAS_OPTIONS, {
      charset: SPATIAL_FONT_CHARSET,
      fontSize: manifest.fontSize,
      textureSize: manifest.textureSize,
      fieldRange: manifest.fieldRange,
      padding: manifest.padding,
      fixOverlaps: manifest.fixOverlaps,
    });
  });
});

describe('the baked Geologica atlases can draw every dictionary string', () => {
  const texts = dictionaryTexts();

  test('the dictionary really is bilingual (the check below is not vacuous)', () => {
    // 96 keys: 91 before the font-note/location-ask strings, +5 on 2026-11-29
    // (fontNoteLoading, fontNoteFallback, askTitle, askAllow, askLater).
    assert.equal(i18n.STRING_KEYS.length, 96);
    const letters = new Set(texts.join(''));
    // 57 distinct Cyrillic letters were counted in the dictionary; do not let a
    // broken bundle or an empty map make the coverage check pass silently.
    assert.equal([...letters].filter((ch) => ch >= '\u0410' && ch <= '\u044f').length, 57);
    // Punctuation the Russian copy relies on beyond ASCII (counted the same way).
    for (const ch of ['Я', 'я', 'ё', '·', '—', '«', '»', '±']) assert.ok(letters.has(ch), `${codePoint(ch)} is used`);
  });

  test('every character of every EN and RU string is in each Geologica atlas (500, 600, 700)', () => {
    for (const atlas of geologica) {
      assert.deepEqual(
        missingGlyphs(atlas.chars, texts),
        [],
        `${atlas.entry.json} cannot draw every dictionary string`,
      );
    }
  });

  test('every non-ASCII string literal in i18n.ts is in each Geologica atlas (covers tables the module keeps private)', () => {
    // ASCII printables are in the charset by construction, so only non-ASCII
    // literals can ever be at risk; everything non-ASCII in this file is UI copy.
    const literals = stringLiterals(i18nSource).filter((text) => [...text].some((ch) => ch.codePointAt(0) > 0x7e));
    assert.ok(literals.length >= 100, `only ${literals.length} non-ASCII literals found (did the scan break?)`);
    for (const atlas of geologica) {
      assert.deepEqual(missingGlyphs(atlas.chars, literals), [], `${atlas.entry.json}`);
    }
  });
});

describe('the baked Unbounded atlas can draw the brand lines', () => {
  test('it contains every character of WEATHER//ROOM and STANIVERSE', () => {
    for (const atlas of unbounded) {
      assert.deepEqual(missingGlyphs(atlas.chars, [BRAND.heading, BRAND.kicker]), [], `${atlas.entry.json}`);
    }
  });
});

describe('the coverage check itself can fail', () => {
  test('a character the atlases do not have (→ U+2192) is reported missing', () => {
    for (const atlas of atlases) {
      assert.deepEqual(missingGlyphs(atlas.chars, ['Погода →']), ['→ U+2192 in "Погода →"']);
      assert.deepEqual(missingGlyphs(atlas.chars, ['Погода→']), ['→ U+2192 in "Погода→"']);
    }
    assert.deepEqual(missingGlyphs(geologica[0].chars, ['Ясно\nОблака']), [], 'a line break is not a glyph');
  });

  test('an ASCII-only atlas (what the stock loader generates by default) is reported as missing every Cyrillic letter', () => {
    // DEFAULT_OPTIONS.charset of @pmndrs/uikit/dist/loaders/ttf.js.
    const stockAscii = new Set([..." \tABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!?.,;:'\"()-[]{}@#$%&*+=/\\<>"]);
    const missing = missingGlyphs(stockAscii, dictionaryTexts());
    assert.ok(missing.length >= 30, `only ${missing.length} missing characters reported`);
    assert.ok(missing.some((line) => line.startsWith('Я ')), 'Я reported');
    assert.ok(missing.some((line) => line.startsWith('д ')), 'д reported');
    assert.deepEqual(missingGlyphs(stockAscii, ['LIVE', 'Clouds 12.3 mm/h (40 %)']), [], 'ASCII copy itself passes');
  });
});
