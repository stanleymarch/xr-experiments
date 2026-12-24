#!/usr/bin/env node
/**
 * Bakes the MSDF atlases of the world-space panels' fonts, so no device
 * rasterises a font at run time: UIKit's TTF loader generates its atlas in a
 * worker with WebAssembly, and rasterising the whole charset of the two panel
 * fonts took this desktop fourteen seconds, the panel standing without its text
 * until then.
 *
 *   node tools/fonts/build-panel-fonts.mjs
 *
 * Reads the panel fonts and the charset of src/ui/xr-charset.ts, generates the
 * same result the loader would (font size, field range and padding of the
 * loader's defaults; a 1024 page for the one with Cyrillic), and writes one JSON
 * per font next to the font file: public/assets/fonts/<name>.msdf.json, the
 * BMFont-shaped object src/ui/xr-fonts.ts hands to UIKit instead of the TTF.
 * A character of the charset the atlas lacks fails the build: add the character
 * to the dictionary and run this again.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '..', '..');
/** The packages export no `require` condition: their entry files are named by path. */
const generatorEntry = resolve(workspace, 'node_modules', '@zappar', 'msdf-generator', 'dist', 'index.js');
const workerEntry = resolve(workspace, 'node_modules', '@pmndrs', 'uikit', 'dist', 'loaders', 'msdf-worker.js');

/** The loader's own defaults, copied from @pmndrs/uikit's TTFLoader. */
const LOADER = { fontSize: 48, fieldRange: 4, padding: 4, fixOverlaps: true };
const PANEL_FONTS = [
  { file: 'Geologica-Regular.ttf', out: 'geologica.msdf.json', charset: 'charset', textureSize: [1024, 1024] },
  { file: 'unbounded-bold-latin.ttf', out: 'unbounded-bold.msdf.json', charset: 'default', textureSize: [512, 512] },
];
const DEFAULT_CHARSET = ' \tABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!?.,;:\'"()-[]{}@#$%&*+=/\\<>';

const server = await createServer({ root: workspace, logLevel: 'silent', // No watcher: the baked files land in public/, and a watched server would reload the page mid-run.
  server: { port: 0, host: '127.0.0.1', open: false, watch: null, preTransformRequests: false },
  // Nothing is optimized or scanned: two packages are imported by file path and one module of the app.
  optimizeDeps: { noDiscovery: true, include: [] },
  configFile: false,
});
let browser;
try {
  await server.listen();
  const port = server.config.server.port;
  const base = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`${base}/@vite/client`);
  for (const font of PANEL_FONTS) {
    const charset = font.charset === 'default' ? DEFAULT_CHARSET : await page.evaluate(async () => {
      const module = await import('/src/ui/xr-charset.ts');
      return module.XR_FONT_CHARSET;
    });
    const result = await page.evaluate(async ({ generatorEntry, workerEntry, fontUrl, charset, textureSize, loader }) => {
      const { MSDF } = await import(generatorEntry);
      const { workerSource, wasmUrl } = await import(workerEntry);
      const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
      const generator = new MSDF({ workerUrl, wasmUrl });
      try {
        await generator.initialize();
        const font = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer());
        return await generator.generate({ font, charset, textureSize, ...loader });
      } finally {
        await generator.dispose();
        URL.revokeObjectURL(workerUrl);
      }
    }, { generatorEntry: `/@fs${generatorEntry}`, workerEntry: `/@fs${workerEntry}`, fontUrl: `${base}/assets/fonts/${font.file}`, charset, textureSize: font.textureSize, loader: LOADER });
    // generate() answers as the loader does: { family: { weight: bitmap font } }; one weight per file is baked.
    const family = Object.values(result)[0];
    const weight = Object.keys(family)[0];
    const bitmap = family[weight];
    if (typeof bitmap !== 'object' || bitmap === null) throw new Error(`${font.file}: no bitmap font came back (${typeof bitmap}).`);
    const chars = new Set((bitmap.chars ?? []).map((info) => info.char));
    const missing = [...charset].filter((character) => !chars.has(character));
    if (missing.length > 0) throw new Error(`${font.file}: the atlas lacks ${missing.length} character(s) of the charset: ${JSON.stringify(missing.slice(0, 20))}`);
    const out = resolve(workspace, 'public', 'assets', 'fonts', font.out);
    const json = JSON.stringify(bitmap);
    await writeFile(out, json);
    console.log(`${font.out}: ${chars.size} glyphs, weight ${weight}, ${bitmap.pages.length} page(s), ${(json.length / 1024).toFixed(0)} KiB`);
  }
} finally {
  await browser?.close();
  await server.close();
}
