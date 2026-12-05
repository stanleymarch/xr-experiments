/**
 * WEATHER//ROOM font pipeline — logic tests in plain Node (`node --test`).
 *
 * Two layers, both bundled from the real TypeScript with the app's own esbuild:
 *
 * 1. `src/weather/font-pipeline.ts` (framework-neutral decision logic) is driven
 *    directly with a scripted `fetch`, tiny timeouts and a recording generator.
 * 2. `src/weather/font-atlas.ts` + `spatial-fonts.ts` (the thin adapter) run for
 *    real, but `@iwsdk/core` is replaced at bundle time by a recording stand-in
 *    for `UIKit.TTFLoader`. The stand-in plays the library's stock loader: it
 *    records every call and answers with whatever the test scripts. What this
 *    cannot prove is the stock loader's own behaviour (it needs XHR, a worker and
 *    wasm); those claims rest on reading
 * `node_modules/@pmndrs/uikit/dist/loaders/ttf.js` and `text/cache.js`.
 *
 * Every adapter test re-imports a fresh module instance with a cache-busting
 * query, so module-level state (the patched prototype, the pipeline) never leaks
 * between cases. The real baked atlas files under `public/fonts/msdf/` are served
 * by the scripted fetch, so the runtime validators are proven against real data.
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

const tempDirs = [];
const savedGlobals = new Map();
const realWarn = console.warn;

/** Bundle one TypeScript entry to a temporary ESM file; returns its file URL. */
async function bundle(contents, plugins = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weather-room-font-pipeline-'));
  tempDirs.push(dir);
  const outfile = path.join(dir, 'bundle.mjs');
  await esbuild.build({
    stdin: { contents, loader: 'ts', resolveDir: path.join(appRoot, 'src') },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    write: true,
    logLevel: 'silent',
    absWorkingDir: appRoot,
    plugins,
    // Vite's replacement for the adapter's `import.meta.env.BASE_URL`
    // (`vite.config.ts` sets `base: './'`).
    define: { 'import.meta.env.BASE_URL': JSON.stringify(BASE_URL) },
  });
  return pathToFileURL(outfile).href;
}

/** Memoised bundle so a failing build fails only the tests that need it. */
function lazyBundle(contents, plugins) {
  let promise = null;
  return () => (promise ??= bundle(contents, plugins));
}

/** Define a global for this process and remember how to restore it. */
function setGlobal(name, value) {
  if (!savedGlobals.has(name)) savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

after(() => {
  console.warn = realWarn;
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor == null) delete globalThis[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The app's URL layout, mirroring `font-atlas.ts` and the UIKitML parser.
// ---------------------------------------------------------------------------

const DOCUMENT = 'https://example.test/weather-room/index.html';
const BASE_URL = './';
const UIKITML_DOCUMENT = 'https://example.test/weather-room/ui/weather.uikitml';
const PNG_PREFIX = 'data:image/png;base64,';

const manifest = JSON.parse(
  fs.readFileSync(path.join(appRoot, 'src', 'weather', 'font-atlas-manifest.json'), 'utf8'),
);

const absolute = (file) => new URL(`${BASE_URL}${file.replace(/^\/+/, '')}`, DOCUMENT).href;
/** Absolute TTF URL as `resolveFontFaceURLs` (SDK `ui/uikitml.js`) derives it from `url("../fonts/X.ttf")`. */
const uikitmlTtfUrl = (entry) => new URL(`../${entry.src}`, UIKITML_DOCUMENT).href;
const jsonUrl = (entry) => absolute(entry.json);
const pageUrl = (entry) => absolute(entry.page);

const readPublic = (url) =>
  new Uint8Array(
    fs.readFileSync(
      path.join(appRoot, 'public', decodeURIComponent(new URL(url).pathname).replace(/^\/weather-room\//, '')),
    ),
  );
const bytesOf = (dataUrl) => Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64');

/** Tiny timings: every stall/abort/retry path runs in milliseconds. */
const TINY = Object.freeze({ stallMs: 40, attempts: 3, retryDelayMs: 5 });
/** Retry once, as fast as possible. */
const RETRY_ONCE = Object.freeze({ stallMs: 40, attempts: 2, retryDelayMs: 5 });
/** No attempt limit worth waiting for. */
const NO_RETRY = Object.freeze({ stallMs: 40, attempts: 1, retryDelayMs: 1 });

// ---------------------------------------------------------------------------
// Scripted fetch: real files, stalls, errors, slow bodies and held responses.
// ---------------------------------------------------------------------------

const FILE = Symbol('serve the real file from public/');
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
const networkDown = () => new TypeError('Failed to fetch');

function split(bytes, size) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += size) chunks.push(bytes.subarray(offset, offset + size));
  return chunks;
}

/** Consume a body stream to the end (a ReadableStream accepts one reader). */
async function readBody(body) {
  const reader = body.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

/** The slice of the fetch `Response` that font code uses; a body can be read once, as in a browser. */
const asResponse = (body) => ({
  ok: true,
  status: 200,
  body,
  async arrayBuffer() {
    const bytes = await readBody(body);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  },
  async json() {
    return JSON.parse((await readBody(body)).toString('utf8'));
  },
  async text() {
    return (await readBody(body)).toString('utf8');
  },
});

function fileResponse(bytes, chunkSize = 64 * 1024) {
  const chunks = split(bytes, chunkSize);
  let index = 0;
  return asResponse(
    new ReadableStream({
      pull(controller) {
        if (index < chunks.length) controller.enqueue(chunks[index++]);
        else controller.close();
      },
    }),
  );
}

const httpErrorResponse = (status) => ({ ok: false, status, body: null });

/** Never answers; rejects when the request is aborted. */
function stalledRequest(signal) {
  return new Promise((_, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Headers arrived, then the body stops forever (the stream errors on abort). */
function stalledBody(signal) {
  let controller;
  const body = new ReadableStream({ start(streamController) { controller = streamController; } });
  signal.addEventListener('abort', () => controller.error(abortError()), { once: true });
  return Promise.resolve(asResponse(body));
}

/** The body keeps arriving in small pieces for far longer than one stall window. */
function trickle(signal, bytes, chunkSize, intervalMs) {
  const chunks = split(bytes, chunkSize);
  let index = 0;
  let timer;
  const body = new ReadableStream({
    start(controller) {
      timer = setInterval(() => {
        if (signal.aborted) {
          clearInterval(timer);
          controller.error(abortError());
        } else if (index < chunks.length) controller.enqueue(chunks[index++]);
        else {
          clearInterval(timer);
          controller.close();
        }
      }, intervalMs);
    },
    cancel() { clearInterval(timer); },
  });
  return Promise.resolve(asResponse(body));
}

/** A response whose body the test releases by hand. */
function heldResponse() {
  let controller;
  const body = new ReadableStream({ start(streamController) { controller = streamController; } });
  return {
    response: asResponse(body),
    release(bytes) {
      controller.enqueue(bytes);
      controller.close();
    },
  };
}

/**
 * `handler(url, attempt, signal)` returns FILE, an Error (network failure), or a
 * thunk returning the response. Records every request with its abort state.
 */
function scriptedFetch(handler) {
  const calls = [];
  const attempts = new Map();
  const fetch = async (url, init) => {
    const { signal } = init;
    const attempt = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, attempt);
    const call = { url, attempt, signal, aborted: false };
    signal.addEventListener('abort', () => { call.aborted = true; }, { once: true });
    calls.push(call);
    const action = handler(url, attempt, signal);
    if (action === FILE) return fileResponse(readPublic(url));
    if (action instanceof Error) throw action;
    return action();
  };
  return { fetch, calls, forUrl: (url) => calls.filter((call) => call.url === url) };
}

// ---------------------------------------------------------------------------
// Generator / encoder stand-ins.
// ---------------------------------------------------------------------------

/** A face as the on-device generator returns it: the page is already a data URL. */
function generatedFace(id) {
  return {
    pages: [`${PNG_PREFIX}${Buffer.from(`generated page of ${id}`).toString('base64')}`],
    chars: [{ char: 'Я' }, { char: 'A' }],
    info: { face: id, size: 48 },
    common: { lineHeight: 60, scaleW: 1024, scaleH: 1024 },
    distanceField: { fieldType: 'msdf', distanceRange: 4 },
    kernings: [],
  };
}

/** Records every generation, including how many ran at once and what they returned. */
function recordingGenerator(options = {}) {
  const log = { calls: [], order: [], results: new Map(), active: 0, maxActive: 0 };
  const generate = async (face, bakedError) => {
    log.calls.push({ face, bakedError });
    log.order.push(`start:${face.id}`);
    log.active += 1;
    log.maxActive = Math.max(log.maxActive, log.active);
    await new Promise((resolve) => setTimeout(resolve, options.durationMs?.(face) ?? 6));
    log.active -= 1;
    log.order.push(`end:${face.id}`);
    if (options.failFor?.includes(face.id)) throw new Error(`MSDF generation failed for ${face.id}`);
    const result = generatedFace(face.id);
    log.results.set(face.id, result);
    return result;
  };
  return { generate, log };
}

/** The browser's btoa, spelled the Node way. */
const encodePage = (bytes) => `${PNG_PREFIX}${Buffer.from(bytes).toString('base64')}`;

/** Let timers and microtasks settle without depending on exact timing. */
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// ===========================================================================
// 1. Framework-neutral pipeline (`src/weather/font-pipeline.ts`).
// ===========================================================================

const logicBundle = lazyBundle(
  "export * from './weather/font-pipeline.ts';\nexport * from './weather/font-charset.ts';\n",
);

const loadLogic = async () => import(await logicBundle());

/** The real manifest + the real charset module, i.e. exactly what the adapter builds. */
async function realFaces() {
  const logic = await loadLogic();
  const faces = logic.buildFontFaces(manifest, {
    documentUrl: UIKITML_DOCUMENT,
    atlas: logic.SPATIAL_ATLAS_OPTIONS,
  });
  return { ...logic, faces };
}

const faceIdAt = (faces, url) => faces.find((face) => face.jsonUrl === url || face.pageUrl === url)?.id;

describe('font-pipeline: faces are built from the manifest', () => {
  test('every manifest face becomes a spec whose fallback atlas options are the ones the generator recorded', async () => {
    const { faces, SPATIAL_ATLAS_OPTIONS, SPATIAL_FONT_CHARSET } = await realFaces();
    assert.equal(faces.length, 4);
    assert.deepEqual(
      faces.map((face) => face.id),
      ['Geologica-500', 'Geologica-600', 'Geologica-700', 'Unbounded-700'],
    );
    for (const [index, face] of faces.entries()) {
      const entry = manifest.fonts[index];
      // The adapter can only recognise a request if its TTF URL is the one the
      // UIKitML parser hands to the stock loader.
      assert.equal(face.ttfUrl, uikitmlTtfUrl(entry), `ttfUrl of ${face.id}`);
      assert.equal(face.jsonUrl, jsonUrl(entry));
      assert.equal(face.pageUrl, pageUrl(entry));
      assert.equal(face.family, entry.family);
      assert.equal(face.weight, Number(entry.weight));
      // "Same atlas options the generator used": the generator writes them into
      // the manifest next to the files it produced.
      assert.deepEqual(face.atlas, {
        charset: SPATIAL_FONT_CHARSET,
        fontSize: manifest.fontSize,
        textureSize: manifest.textureSize,
        fieldRange: manifest.fieldRange,
        padding: manifest.padding,
        fixOverlaps: manifest.fixOverlaps,
      });
    }
    assert.equal(manifest.charsetLength, SPATIAL_FONT_CHARSET.length);
    assert.deepEqual(Object.keys(SPATIAL_ATLAS_OPTIONS).sort(), [
      'charset', 'fieldRange', 'fixOverlaps', 'fontSize', 'padding', 'textureSize',
    ]);
  });
});

describe('font-pipeline: baked atlas fetches are patient and bounded', () => {
  test('a glyph JSON slower than one attempt is retried, and the generator is never called', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[0];
    const generator = recordingGenerator();
    const http = scriptedFetch((url, attempt, signal) =>
      url === face.jsonUrl && attempt === 1 ? () => stalledRequest(signal) : FILE,
    );
    const pipeline = new FontPipeline({
      faces,
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      timing: TINY,
    });

    const info = await pipeline.loadFace(face);

    assert.match(info.pages[0], /^data:image\/png;base64,/);
    assert.deepEqual(
      bytesOf(info.pages[0]),
      Buffer.from(readPublic(face.pageUrl)),
      'the data URL must carry the real baked page',
    );
    assert.equal(generator.log.calls.length, 0, 'no on-device generation for a slow-but-alive JSON');
    assert.deepEqual(
      http.forUrl(face.jsonUrl).map((call) => call.aborted),
      [true, false],
      'attempt 1 is aborted at the stall limit, attempt 2 succeeds',
    );
    assert.equal(http.forUrl(face.pageUrl).length, 1);
  });

  test('a page that fails once with a network error is retried and then succeeds', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[1];
    const generator = recordingGenerator();
    const http = scriptedFetch((url, attempt) => (url === face.pageUrl && attempt === 1 ? networkDown() : FILE));
    const pipeline = new FontPipeline({ faces, generate: generator.generate, encodePage, fetch: http.fetch, timing: TINY });

    const info = await pipeline.loadFace(face);

    assert.equal(generator.log.calls.length, 0);
    assert.equal(http.forUrl(face.pageUrl).length, 2);
    assert.deepEqual(bytesOf(info.pages[0]), Buffer.from(readPublic(face.pageUrl)));
  });

  test('a page that answers HTTP 503 once is retried and then succeeds', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[2];
    const generator = recordingGenerator();
    const http = scriptedFetch((url, attempt) =>
      url === face.pageUrl && attempt === 1 ? () => Promise.resolve(httpErrorResponse(503)) : FILE,
    );
    const pipeline = new FontPipeline({ faces, generate: generator.generate, encodePage, fetch: http.fetch, timing: TINY });

    await pipeline.loadFace(face);

    assert.equal(generator.log.calls.length, 0);
    assert.equal(http.forUrl(face.pageUrl).length, 2);
  });

  test('a page whose body stalls half-way is aborted and retried from the start', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[3];
    const generator = recordingGenerator();
    const http = scriptedFetch((url, attempt, signal) =>
      url === face.pageUrl && attempt === 1 ? () => stalledBody(signal) : FILE,
    );
    const pipeline = new FontPipeline({ faces, generate: generator.generate, encodePage, fetch: http.fetch, timing: TINY });

    const info = await pipeline.loadFace(face);

    assert.equal(generator.log.calls.length, 0);
    assert.deepEqual(
      http.forUrl(face.pageUrl).map((call) => call.aborted),
      [true, false],
    );
    assert.deepEqual(bytesOf(info.pages[0]), Buffer.from(readPublic(face.pageUrl)));
  });

  test('a page that keeps arriving slowly for many stall windows is never abandoned', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[3]; // the largest page: 687,940 bytes
    const page = readPublic(face.pageUrl);
    const generator = recordingGenerator();
    // 42 chunks every 10 ms = ~420 ms of continuous progress against a 60 ms
    // stall limit. A total-deadline timeout would have killed this download.
    const http = scriptedFetch((url, attempt, signal) =>
      url === face.pageUrl ? () => trickle(signal, page, 16 * 1024, 10) : FILE,
    );
    const pipeline = new FontPipeline({
      faces,
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      timing: { stallMs: 60, attempts: 3, retryDelayMs: 5 },
    });

    const info = await pipeline.loadFace(face);

    assert.equal(generator.log.calls.length, 0);
    assert.equal(http.forUrl(face.pageUrl).length, 1, 'one request, no restart');
    assert.equal(http.forUrl(face.pageUrl)[0].aborted, false);
    assert.deepEqual(bytesOf(info.pages[0]), Buffer.from(page));
  });
});

describe('font-pipeline: readiness means usable', () => {
  test('ready is reported only after glyph data AND page of all four faces', async () => {
    const { faces, FontPipeline } = await realFaces();
    const slow = faces[3];
    const held = heldResponse();
    const generator = recordingGenerator();
    const http = scriptedFetch((url) => (url === slow.pageUrl ? () => Promise.resolve(held.response) : FILE));
    const events = [];
    const pipeline = new FontPipeline({
      faces,
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      // Generous: nothing here should time out, the test controls the slow page.
      timing: { stallMs: 5_000, attempts: 2, retryDelayMs: 5 },
      onStatus: (state, detail) => events.push([state, detail ?? null]),
    });
    pipeline.prewarm();

    await Promise.all(faces.slice(0, 3).map((face) => pipeline.loadFace(face)));
    await settle();

    assert.ok(http.calls.some((call) => call.url === slow.jsonUrl), 'the slow face glyph JSON was requested');
    assert.ok(http.calls.some((call) => call.url === slow.pageUrl), 'the slow face page was requested');
    assert.deepEqual(
      pipeline.read(),
      { state: 'loading', readyFaces: 3, totalFaces: 4, generatedFaces: 0 },
      'three faces plus one glyph JSON is not ready',
    );
    assert.deepEqual(events, [], 'no status report while a page is missing');

    held.release(readPublic(slow.pageUrl));
    await pipeline.loadFace(slow);

    assert.deepEqual(pipeline.read(), { state: 'ready', readyFaces: 4, totalFaces: 4, generatedFaces: 0 });
    assert.deepEqual(events, [['ready', null]]);
    assert.equal(generator.log.calls.length, 0);
  });

  test('after a forced baked failure and a successful fallback, ready is reported again and generatedFaces reflects it', async () => {
    const { faces, FontPipeline } = await realFaces();
    const broken = new Set(['Geologica-600', 'Unbounded-700']);
    const generator = recordingGenerator({ durationMs: (face) => (face.id === 'Geologica-600' ? 14 : 4) });
    const http = scriptedFetch((url) => (broken.has(faceIdAt(faces, url)) ? networkDown() : FILE));
    const events = [];
    const seen = [];
    const pipeline = new FontPipeline({
      faces,
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      timing: RETRY_ONCE,
      onStatus: (state, detail) => {
        events.push([state, detail ?? null]);
        seen.push(pipeline.read());
      },
    });
    pipeline.prewarm();

    const loaded = await Promise.all(faces.map((face) => pipeline.loadFace(face)));

    assert.deepEqual(
      events,
      [
        ['fallback', '1 of 4 baked faces unavailable'],
        ['fallback', '2 of 4 baked faces unavailable'],
        ['ready', null],
      ],
    );
    assert.deepEqual(
      seen.map((status) => status.state),
      ['fallback', 'fallback', 'ready'],
      'fallback is reported while generating, ready once every face resolved by any route',
    );
    assert.deepEqual(pipeline.read(), { state: 'ready', readyFaces: 4, totalFaces: 4, generatedFaces: 2 });
    assert.deepEqual(
      generator.log.calls.map((call) => call.face.id),
      ['Geologica-600', 'Unbounded-700'],
      'exactly the faces whose baked atlas failed are generated, in face order',
    );
    for (const call of generator.log.calls) {
      assert.match(String(call.bakedError?.message ?? call.bakedError), /after 2 attempts/);
    }
    assert.equal(generator.log.maxActive, 1, 'on-device generation runs one face at a time');
    assert.deepEqual(generator.log.order, [
      'start:Geologica-600', 'end:Geologica-600', 'start:Unbounded-700', 'end:Unbounded-700',
    ]);
    assert.equal(loaded[1], generator.log.results.get('Geologica-600'), 'the generated face is the one handed out');
    assert.equal(loaded[3], generator.log.results.get('Unbounded-700'));
    assert.equal(loaded[0], await pipeline.loadFace(faces[0]), 'baked faces are memoised');
    assert.equal(loaded[0].pages[0], encodePage(readPublic(faces[0].pageUrl)), 'baked page travels as a data URL of the real file');
    assert.equal(loaded[2].pages[0], encodePage(readPublic(faces[2].pageUrl)));
  });

  test('every face is loaded once: repeated requests share one promise and one generation', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[2];
    const generator = recordingGenerator();
    const http = scriptedFetch(() => networkDown());
    const pipeline = new FontPipeline({
      faces: [face],
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      timing: NO_RETRY,
    });
    const first = pipeline.loadFace(face);
    const second = pipeline.loadFace(face);
    assert.equal(first, second, 'the same promise object for the same face');
    const [a, b] = await Promise.all([first, second, pipeline.loadFace(face)]);
    assert.equal(a, b);
    assert.equal(generator.log.calls.length, 1);
    // The page is only fetched once the glyph JSON validated; a terminally
    // failed JSON goes straight to the generator, so exactly one request.
    assert.equal(http.calls.length, 1);
    assert.equal(http.calls[0].url, face.jsonUrl);
  });
});

describe('font-pipeline: unusable data is never reported ready', () => {
  const glyphCorruptions = [
    ['a glyph JSON with two pages', (info) => ({ ...info, pages: ['a.png', 'b.png'] })],
    ['a glyph JSON without glyphs', (info) => ({ ...info, chars: [] })],
    ['a glyph JSON without the page list', (info) => ({ ...info, pages: undefined })],
    [
      'a glyph JSON missing common.scaleW that UIKit Font reads',
      (info) => ({ ...info, common: { ...info.common, scaleW: undefined } }),
    ],
    ['an HTML error page served with HTTP 200', () => '<!doctype html><title>404</title>'],
  ];

  for (const [label, corrupt] of glyphCorruptions) {
    test(`${label} is rejected and the face is generated on device instead`, async () => {
      const { faces, FontPipeline } = await realFaces();
      const face = faces[0];
      const generator = recordingGenerator();
      const http = scriptedFetch((url) => {
        if (url !== face.jsonUrl) return FILE;
        const body = corrupt(JSON.parse(Buffer.from(readPublic(url)).toString('utf8')));
        return () => Promise.resolve(fileResponse(new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body))));
      });
      const pipeline = new FontPipeline({
        faces: [face],
        generate: generator.generate,
        encodePage,
        fetch: http.fetch,
        timing: NO_RETRY,
      });

      const info = await pipeline.loadFace(face);

      assert.equal(generator.log.calls.length, 1);
      assert.match(info.info.face, /Geologica-500/);
      assert.deepEqual(pipeline.read(), { state: 'ready', readyFaces: 1, totalFaces: 1, generatedFaces: 1 });
    });
  }

  test('a page without a PNG signature is rejected and the face is generated on device instead', async () => {
    const { faces, FontPipeline } = await realFaces();
    const face = faces[0];
    const generator = recordingGenerator();
    const html = new TextEncoder().encode('<!doctype html><title>404</title>');
    const http = scriptedFetch((url) => (url === face.pageUrl ? () => Promise.resolve(fileResponse(html)) : FILE));
    const pipeline = new FontPipeline({
      faces: [face],
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      timing: NO_RETRY,
    });

    const info = await pipeline.loadFace(face);

    assert.equal(generator.log.calls.length, 1);
    assert.match(info.pages[0], /^data:image\/png;base64,/);
    assert.deepEqual(pipeline.read(), { state: 'ready', readyFaces: 1, totalFaces: 1, generatedFaces: 1 });
  });
});

describe('font-pipeline: terminal failure is reported, never disguised', () => {
  test('a face whose on-device generation also fails rejects and moves the pipeline to failed', async () => {
    const { faces, FontPipeline } = await realFaces();
    const generator = recordingGenerator({ failFor: ['Unbounded-700'] });
    const broken = faces[3];
    const http = scriptedFetch((url) => (url === broken.jsonUrl || url === broken.pageUrl ? networkDown() : FILE));
    const events = [];
    const pipeline = new FontPipeline({
      faces,
      generate: generator.generate,
      encodePage,
      fetch: http.fetch,
      timing: NO_RETRY,
      onStatus: (state, detail) => events.push([state, detail ?? null]),
    });
    pipeline.prewarm();

    await assert.rejects(pipeline.loadFace(broken), /MSDF generation failed for Unbounded-700/);
    await assert.rejects(pipeline.loadFace(broken), /MSDF generation failed for Unbounded-700/, 'the rejection is memoised');
    await Promise.all(faces.slice(0, 3).map((face) => pipeline.loadFace(face)));

    assert.deepEqual(pipeline.read(), { state: 'failed', readyFaces: 3, totalFaces: 4, generatedFaces: 0 });
    assert.equal(events.at(-1)?.[0], 'failed');
    assert.equal(events.some(([state]) => state === 'ready'), false, 'a missing face is never ready');
  });

  test('prewarming does not leave an unhandled rejection behind', async () => {
    const { faces, FontPipeline } = await realFaces();
    const generator = recordingGenerator({ failFor: ['Geologica-500'] });
    const http = scriptedFetch(() => networkDown());
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const pipeline = new FontPipeline({
        faces,
        generate: generator.generate,
        encodePage,
        fetch: http.fetch,
        timing: NO_RETRY,
      });
      pipeline.prewarm();
      await Promise.allSettled(faces.map((face) => pipeline.loadFace(face)));
      await settle(20);

      assert.deepEqual(unhandled, []);
      assert.equal(generator.log.calls.length, 4);
      // Faces 1-3 fall back to generation and succeed; face 0 fails both
      // routes, which is what keeps the state at 'failed'.
      assert.deepEqual(pipeline.read(), { state: 'failed', readyFaces: 3, totalFaces: 4, generatedFaces: 3 });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

// ===========================================================================
// 2. The adapter (`font-atlas.ts`, `spatial-fonts.ts`) against a recording
//    stand-in for `UIKit.TTFLoader`.
// ===========================================================================

/** Global through which the bundled stand-in reports to the test. */
const STOCK = '__weatherRoomTestStockLoader';

const standInSdk = {
  name: 'weather-room-test-iwsdk-core-stand-in',
  setup(build) {
    build.onResolve({ filter: /^@iwsdk\/core$/ }, () => ({ path: 'iwsdk-core-stand-in', namespace: 'weather-room-test' }));
    build.onLoad({ filter: /.*/, namespace: 'weather-room-test' }, () => ({
      loader: 'js',
      contents: `
        // Plays the library's stock TTFLoader: every call is recorded and answered
        // by the test. Bundled fresh with each adapter import.
        export class TTFLoader {
          loadAsync(input, onProgress) {
            const call = { input, onProgress: onProgress ?? null, loader: this };
            globalThis.${STOCK}.calls.push(call);
            return globalThis.${STOCK}.respond(input, call);
          }
        }
        export const UIKit = { TTFLoader };
      `,
    }));
  },
};

const adapterBundle = lazyBundle(
  "export * from './weather/font-atlas.ts';\n" +
    "export { installSpatialFonts, SPATIAL_FONT_CHARSET } from './weather/spatial-fonts.js';\n" +
    "export { UIKit } from '@iwsdk/core';\n",
  [standInSdk],
);

let adapterCases = 0;

/** The result the stock loader would produce for one TTF URL (or a plain string, as the stock path is called today). */
function stockResultFor(input) {
  const url = typeof input === 'string' ? input : input?.[0]?.url;
  const entry = manifest.fonts.find((candidate) => uikitmlTtfUrl(candidate) === url);
  if (entry == null) throw new Error(`stand-in: unexpected font source ${JSON.stringify(input)}`);
  return { [entry.family]: { [Number(entry.weight)]: generatedFace(`${entry.family}-${entry.weight}`) } };
}

const stock = () => globalThis[STOCK];

/**
 * Import a fresh adapter with browser stand-ins in place. `window.location.href`
 * is read while the module evaluates, so it must exist before the import.
 */
async function loadAdapter({ fetch, search = '' } = {}) {
  const events = [];
  const warnings = [];
  setGlobal('window', {
    location: { href: DOCUMENT, search },
    __weatherFontStatus: (state, detail) => events.push([state, detail ?? null]),
  });
  setGlobal('fetch', fetch);
  setGlobal('btoa', (binary) => Buffer.from(binary, 'latin1').toString('base64'));
  setGlobal(STOCK, { calls: [], respond: (input) => Promise.resolve(stockResultFor(input)) });
  console.warn = (...args) => warnings.push(args.map(String).join(' '));

  adapterCases += 1;
  const module = await import(`${await adapterBundle()}?case=${adapterCases}`);
  return { ...module, events, warnings };
}

/** Face lookup in a loader result: `{ family: { weight: face } }`. */
const faceOf = (result, family, weight) => result[family][weight];

describe('font-atlas adapter: unknown and explicit font requests are left alone', () => {
  test('an unknown font source is passed through to the original loader untouched', async () => {
    const http = scriptedFetch(() => FILE);
    const app = await loadAdapter({ fetch: http.fetch });
    app.installPreGeneratedFonts({ ...TINY });
    const loader = new app.UIKit.TTFLoader();
    const onProgress = () => {};
    const sentinel = { other: { 400: generatedFace('other') } };
    stock().respond = () => Promise.resolve(sentinel);

    const result = await loader.loadAsync('https://example.test/other/Roboto.ttf', onProgress);

    assert.equal(result, sentinel, 'the original result object is returned as-is');
    assert.equal(stock().calls.length, 1);
    assert.equal(stock().calls[0].input, 'https://example.test/other/Roboto.ttf');
    assert.equal(stock().calls[0].onProgress, onProgress);
    assert.equal(stock().calls[0].loader, loader, 'the original runs on the caller`s loader instance');
    assert.equal(
      http.calls.filter((call) => call.url.includes('/other/')).length,
      0,
      'nothing is fetched for a font the app does not own',
    );
    assert.equal(app.readFontPipeline().totalFaces, 4, 'the pipeline only tracks its own faces');
  });

  test('a known TTF requested with explicit atlas options is passed through untouched', async () => {
    const http = scriptedFetch(() => FILE);
    const app = await loadAdapter({ fetch: http.fetch });
    app.installPreGeneratedFonts({ ...TINY });
    const input = [{ url: uikitmlTtfUrl(manifest.fonts[0]), charset: 'ab', fontSize: 64 }];
    const sentinel = { custom: { 500: generatedFace('custom') } };
    stock().respond = () => Promise.resolve(sentinel);

    const result = await new app.UIKit.TTFLoader().loadAsync(input);

    assert.equal(result, sentinel);
    assert.equal(stock().calls.length, 1);
    assert.equal(stock().calls[0].input, input, 'the very same input object');
  });
});

describe('font-atlas adapter: baked first, full-charset generation second, stock ASCII never', () => {
  test('a glyph JSON slower than one attempt is retried and the stock loader is never called with a plain URL', async () => {
    const entry = manifest.fonts[0];
    const slow = jsonUrl(entry);
    const http = scriptedFetch((url, attempt, signal) =>
      url === slow && attempt === 1 ? () => stalledRequest(signal) : FILE,
    );
    const app = await loadAdapter({ fetch: http.fetch });
    app.installPreGeneratedFonts({ ...TINY });

    const result = await new app.UIKit.TTFLoader().loadAsync(uikitmlTtfUrl(entry));

    const face = faceOf(result, 'Geologica', 500);
    assert.ok(face != null, 'the result is keyed by family and weight like the stock loader');
    assert.equal(
      stock().calls.filter((call) => typeof call.input === 'string').length,
      0,
      'the stock loader was never handed a bare URL (that is the ASCII-only default-charset path)',
    );
    assert.equal(stock().calls.length, 0, 'nothing had to be generated');
    assert.deepEqual(
      http.forUrl(slow).map((call) => call.aborted),
      [true, false],
    );
    assert.match(face.pages[0], /^data:image\/png;base64,/);
    assert.deepEqual(bytesOf(face.pages[0]), Buffer.from(readPublic(pageUrl(entry))));
    assert.equal(face.pages.length, 1);
    assert.equal(face.chars.length, manifest.charsetLength);
    assert.ok(http.forUrl(pageUrl(entry)).length === 1, 'the page itself was fetched by the app');
  });

  test('when the baked atlas fails, the stock loader is invoked WITH the full charset, never as a plain URL', async () => {
    const http = scriptedFetch(() => networkDown());
    const app = await loadAdapter({ fetch: http.fetch });
    const listenerEvents = [];
    app.onFontPipelineStatus((state, detail) => listenerEvents.push([state, detail ?? null]));
    app.installPreGeneratedFonts({ ...RETRY_ONCE });

    const bold = manifest.fonts[2];
    const result = await new app.UIKit.TTFLoader().loadAsync(uikitmlTtfUrl(bold));
    // Generation is sequential in face order, so the last face (Unbounded-700)
    // resolves only after the fourth generation — await it before counting.
    await new app.UIKit.TTFLoader().loadAsync(uikitmlTtfUrl(manifest.fonts[3]));

    const generated = faceOf(result, 'Geologica', 700);
    assert.match(generated.pages[0], /^data:image\/png;base64,/);
    assert.equal(generated.info.face, 'Geologica-700', 'the generated face of THIS ttf is returned');
    assert.deepEqual(
      stock().calls.filter((call) => typeof call.input === 'string'),
      [],
      'no call may use the stock default charset',
    );
    assert.equal(stock().calls.length, 4, 'one full-charset generation per face');
    for (const [index, entry] of manifest.fonts.entries()) {
      const call = stock().calls[index];
      assert.ok(Array.isArray(call.input), `call ${index} carries the library's option-object input`);
      assert.equal(call.input.length, 1);
      assert.deepEqual(call.input[0], {
        url: uikitmlTtfUrl(entry),
        charset: app.SPATIAL_FONT_CHARSET,
        fontSize: manifest.fontSize,
        textureSize: manifest.textureSize,
        fieldRange: manifest.fieldRange,
        padding: manifest.padding,
        fixOverlaps: manifest.fixOverlaps,
      });
    }
    assert.deepEqual(app.readFontPipeline(), { state: 'ready', readyFaces: 4, totalFaces: 4, generatedFaces: 4 });
    assert.equal(listenerEvents.at(-1)?.[0], 'ready', JSON.stringify(listenerEvents));
    assert.equal(
      listenerEvents.some(([state, detail]) => state === 'fallback' && detail === '4 of 4 baked faces unavailable'),
      true,
      JSON.stringify(listenerEvents),
    );
    assert.deepEqual(app.events.at(-1), ['ready', null], 'the boot-overlay hook sees ready again');
    assert.equal(
      app.warnings.filter((line) => /baked font atlas/.test(line)).length,
      4,
      'one diagnostic line per face that fell back',
    );
  });

  test('ready is reported only after data AND page of all four faces', async () => {
    const slow = manifest.fonts[3];
    const held = heldResponse();
    const http = scriptedFetch((url) => (url === pageUrl(slow) ? () => Promise.resolve(held.response) : FILE));
    const app = await loadAdapter({ fetch: http.fetch });
    app.installPreGeneratedFonts({ stallMs: 5_000, attempts: 2, retryDelayMs: 5 });
    const loader = new app.UIKit.TTFLoader();

    await Promise.all(manifest.fonts.slice(0, 3).map((entry) => loader.loadAsync(uikitmlTtfUrl(entry))));
    await settle();

    assert.ok(http.calls.some((call) => call.url === pageUrl(slow)), 'the page of the fourth face was requested');
    assert.deepEqual(
      app.readFontPipeline(),
      { state: 'loading', readyFaces: 3, totalFaces: 4, generatedFaces: 0 },
    );
    assert.deepEqual(
      app.events.filter(([state]) => state === 'ready'),
      [],
      'ready must not be reported while one page is missing',
    );

    held.release(readPublic(pageUrl(slow)));
    await loader.loadAsync(uikitmlTtfUrl(slow));

    assert.deepEqual(app.readFontPipeline(), { state: 'ready', readyFaces: 4, totalFaces: 4, generatedFaces: 0 });
    assert.deepEqual(app.events, [['ready', null]]);
    assert.equal(stock().calls.length, 0);
  });

  test('the loaders installed by installSpatialFonts resolve to the very same faces as the SDK preload', async () => {
    const http = scriptedFetch(() => FILE);
    const app = await loadAdapter({ fetch: http.fetch });
    app.installPreGeneratedFonts({ ...TINY });
    assert.equal(app.installSpatialFonts(null), false);
    assert.equal(app.installSpatialFonts(undefined), false);
    let properties = null;
    const panel = { document: { rootElement: { setProperties(props) { properties = props; } } } };

    assert.equal(app.installSpatialFonts(panel), true);
    const families = properties.fontFamilies;
    assert.deepEqual(Object.keys(families).sort(), ['Geologica', 'Unbounded']);
    assert.deepEqual(Object.keys(families.Geologica), ['500', '600', '700']);
    assert.deepEqual(Object.keys(families.Unbounded), ['700']);
    assert.equal(app.SPATIAL_FONT_CHARSET.length, manifest.charsetLength);
    assert.ok(app.SPATIAL_FONT_CHARSET.includes('Я'));

    const loader = new app.UIKit.TTFLoader();
    for (const entry of manifest.fonts) {
      const family = entry.family;
      const weight = entry.weight;
      assert.equal(typeof families[family][weight], 'function');
      const viaSdk = faceOf(await loader.loadAsync(uikitmlTtfUrl(entry)), family, Number(weight));
      assert.equal(await families[family][weight](), viaSdk, `one owner for ${family} ${weight}`);
      assert.match(viaSdk.pages[0], /^data:image\/png;base64,/);
    }
    assert.equal(stock().calls.length, 0);
  });
});
