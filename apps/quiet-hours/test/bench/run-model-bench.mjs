#!/usr/bin/env node
/**
 * Model benchmark orchestrator for QUIET//HOURS local intelligence.
 *
 *   npm run bench:model -- --model lfm --cases 12 --max-new-tokens 192|384|both
 *   npm run bench:model -- --cache-only            (download/verify/reload/clear, no inference)
 *
 * What it does, in order: builds the benchmark page with Vite (the production
 * model worker, bundled the way the app bundles it), serves that build under the
 * GitHub Pages prefix, starts a real Chromium, and lets the page run the fixed
 * cases through the production provider. Every request to the Hub is counted
 * per phase, so "nothing was downloaded" is an observation, not an assumption.
 *
 * What it refuses to do: force WebGPU. The browser is launched without
 * `--enable-unsafe-webgpu`, without SwiftShader/Vulkan flags and without any
 * other switch that would make an unsupported GPU look supported. If the
 * browser exposes no adapter, the model benchmark is reported NOT VERIFIED and
 * the process exits with code 3. Exit code 4 means the run itself failed.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromium } from '@playwright/test';
import { startServer, DEFAULT_PORT, DEFAULT_PREFIX } from './serve.mjs';

const HERE = fileURLToPath(new URL('./', import.meta.url));
const APP_ROOT = new URL('../../', import.meta.url).pathname;
const HUB_ORIGIN = 'https://huggingface.co/';
/** The plan's fallback criterion: Qwen is only run when LFM scores below this. */
const QWEN_GATE_PERCENT = 90;

const USAGE = `Usage: node test/bench/run-model-bench.mjs [--model lfm|qwen] [--cases 12]
       [--max-new-tokens 192|384|both] [--cache-only] [--headed] [--browser-path <path>]
       [--port 4183] [--lfm-result <file>] [--out <dir>] [--skip-build]`;

function parseArguments(argv) {
  const options = {
    model: 'lfm', cases: 12, maxNewTokens: 'both', cacheOnly: false, headed: false,
    browserPath: null, port: DEFAULT_PORT, lfmResult: null, out: 'artifacts/bench', skipBuild: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`"${argument}" needs a value.`);
      index += 1;
      return value;
    };
    switch (argument) {
      case '--model': {
        const value = next();
        if (value !== 'lfm' && value !== 'qwen') throw new Error(`--model must be lfm or qwen, got "${value}".`);
        options.model = value;
        break;
      }
      case '--cases': {
        const value = Number(next());
        if (!Number.isInteger(value) || value < 1 || value > 12) throw new Error('--cases must be an integer from 1 to 12.');
        options.cases = value;
        break;
      }
      case '--max-new-tokens': {
        const value = next();
        if (value !== '192' && value !== '384' && value !== 'both') throw new Error('--max-new-tokens must be 192, 384 or both.');
        options.maxNewTokens = value;
        break;
      }
      case '--cache-only': options.cacheOnly = true; break;
      case '--headed': options.headed = true; break;
      case '--skip-build': options.skipBuild = true; break;
      case '--browser-path': options.browserPath = next(); break;
      case '--port': {
        const value = Number(next());
        if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('--port must be a TCP port.');
        options.port = value;
        break;
      }
      case '--lfm-result': options.lfmResult = next(); break;
      case '--out': options.out = next(); break;
      case '--help': case '-h': console.log(USAGE); process.exit(0); break;
      default: throw new Error(`Unknown argument "${argument}".\n${USAGE}`);
    }
  }
  return options;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The Qwen fallback is only legitimate with evidence that the primary model fell short. */
function assertQwenIsAllowed(options) {
  if (options.model !== 'qwen') return;
  if (options.lfmResult === null) {
    throw new Error(`--model qwen is the fallback candidate. It runs only when the LFM validity after one repair is below ${QWEN_GATE_PERCENT} %. Pass that run's result with --lfm-result <file>.`);
  }
}

async function readLfmValidity(path) {
  const text = await readFile(path, 'utf8');
  let parsed;
  try {

    parsed = JSON.parse(text);
  } catch {
    throw new Error(`--lfm-result "${path}" is not JSON.`);
  }
  const summary = parsed && typeof parsed === 'object' ? parsed.summary : null;
  const percent = summary && typeof summary === 'object' ? summary.validAfterRepairPct : undefined;
  if (typeof percent !== 'number') {
    throw new Error(`--lfm-result "${path}" carries no summary.validAfterRepairPct; it is not a completed LFM benchmark.`);
  }
  return percent;
}

async function buildBench() {
  console.log('bench: building test/bench (production model worker, no IWSDK plugin)');
  const outDir = await build({ configFile: `${HERE}vite.config.mjs`, logLevel: 'warn' });
  return Array.isArray(outDir) ? outDir.flat()[0] : outDir;
}

function formatTiming(block) {
  return block === null ? 'n/a' : `median ${block.median} ms, p95 ${block.p95} ms (min ${block.min}, max ${block.max})`;
}

function printSummary(report) {
  console.log('');
  console.log(`mode            ${report.mode}${report.mode === 'cache-only' ? '  (cache round trip only: NO inference was performed)' : ''}`);
  console.log(`model           ${report.modelId} @ ${report.revision.slice(0, 12)} (${report.dtype})`);
  console.log(`download size   ${report.totalBytes} bytes = ${(report.totalBytes / 1048576).toFixed(2)} MiB`);
  console.log(`license         ${report.license.name}: ${report.license.notice}`);
  const env = report.environment;
  console.log(`user agent      ${env.userAgent}`);
  console.log(`WebGPU          ${env.webgpu}${env.webgpuReason ? ` (${env.webgpuReason})` : ''}`);
  console.log(`adapter         ${env.adapter === null ? 'none' : JSON.stringify(env.adapter)}`);
  console.log(`shader-f16      ${env.shaderF16 === null ? 'unknown' : env.shaderF16}`);
  console.log(`versions        ${env.versions ? `transformers.js ${env.versions.transformers}, onnxruntime-web ${env.versions.ort}` : 'not reported'}`);
  console.log(`cross-origin    isolated=${env.crossOriginIsolated} (ORT runs single-threaded either way)`);
  console.log(`deviceMemory    ${env.deviceMemoryGiB === 'unavailable' ? 'not exposed by this browser' : `${env.deviceMemoryGiB} GiB`}`);
  console.log(`JS heap         ${env.jsHeap === 'unavailable' ? 'not exposed by this browser' : `limit ${(env.jsHeap.limit / 1048576).toFixed(0)} MiB, used ${(env.jsHeap.used / 1048576).toFixed(1)} MiB`}`);
  if (report.download) console.log(`download        ${report.download.fromCache ? 'already cached (0 bytes fetched)' : `${report.download.bytes} bytes in ${report.download.ms} ms`}`);
  if (report.compile) console.log(`compile         ${report.compile.ms} ms`);
  for (const phase of report.cachePhases) console.log(`cache phase     ${phase.name.padEnd(22)} ${phase.status.padEnd(10)} ${phase.ms} ms${phase.cachedBytes === null ? '' : `, ${phase.cachedBytes} bytes`}${phase.error ? ` ERROR ${phase.error}` : ''}`);
  for (const error of report.errors) console.log(`ERROR           ${error}`);
  if (report.summary !== null) {
    const summary = report.summary;
    console.log('');
    console.log(`turns           ${summary.cases}`);
    console.log(`raw parse       ${summary.rawParsePct === null ? 'n/a' : `${summary.rawParsePct} %`}`);
    console.log(`valid (repair)  ${summary.validAfterRepairPct === null ? 'n/a' : `${summary.validAfterRepairPct} %`}   repairs used: ${summary.repairCount}`);
    console.log(`finish reasons  ${JSON.stringify(summary.finishReasons)}`);
    for (const [budget, bucket] of Object.entries(summary.byMaxNewTokens)) {
      console.log(`@${budget.padEnd(4)}          turns ${bucket.turns}, truncated ${bucket.truncated}, completion tokens ${JSON.stringify(bucket.completionTokens)}`);
    }
    console.log(`wall clock      ${formatTiming(summary.wallClockMs)}`);
    console.log(`worker time     ${formatTiming(summary.workerInferenceMs)}`);
    console.log(`first token     ${formatTiming(summary.firstTokenMs)}`);
    console.log(`decode speed    ${summary.tokensPerSecond === null ? 'n/a' : `median ${summary.tokensPerSecond.median} tok/s, p95 ${summary.tokensPerSecond.p95} tok/s`}`);
  }
  console.log('');
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  assertQwenIsAllowed(options);
  if (options.model === 'qwen') {
    const lfmPercent = await readLfmValidity(options.lfmResult);
    if (lfmPercent >= QWEN_GATE_PERCENT) {
      console.error(`bench: refusing --model qwen. The LFM run at ${options.lfmResult} reached ${lfmPercent} % validity after repair, at or above the ${QWEN_GATE_PERCENT} % criterion, so the fallback does not apply.`);
      process.exit(2);
    }
    console.log(`bench: LFM validity after repair was ${lfmPercent} % (< ${QWEN_GATE_PERCENT} %), so the Qwen fallback candidate may run.`);
  }
  if (options.headed && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    console.error('bench: --headed needs a display (DISPLAY or WAYLAND_DISPLAY); none is set.');
    process.exit(4);
  }

  if (!options.skipBuild) await buildBench();
  const served = await startServer({ port: options.port });
  const hubRequests = [];
  let phase = 'startup';
  const hubAccounting = [];
  let browser = null;
  try {
    const launch = { headless: !options.headed, args: [], ...(options.browserPath ? { executablePath: options.browserPath } : { channel: 'chromium' }) };
    console.log(`bench: launching Chromium ${launch.headless ? 'headless' : 'headed'} with args ${JSON.stringify(launch.args)} (no WebGPU or software-GPU flags)`);
    browser = await chromium.launch(launch);
    const version = browser.version();
    const page = await browser.newPage();
    const consoleErrors = [];
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(HUB_ORIGIN)) return;
      hubRequests.push({ phase, method: request.method(), url });
      hubAccounting.push(`[${phase}] ${request.method()} ${url}`);
    });
    await page.goto(served.url, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof window.__qhBench?.run === 'function', null, { timeout: 30000 });
    console.log(`bench: page ready (Chromium ${version}) at ${served.url}`);

    const maxNewTokens = options.maxNewTokens === 'both' ? [192, 384] : [Number(options.maxNewTokens)];
    const config = { mode: options.cacheOnly ? 'cache-only' : 'full', manifestKey: options.model, maxNewTokens, caseCount: options.cases };
    // The phase label is advanced from the page's own progress notes so Hub requests are attributed correctly.
    phase = options.cacheOnly ? 'cache-only' : 'full';
    const report = await page.evaluate((benchConfig) => window.__qhBench.run(benchConfig), config);
    const progress = await page.evaluate(() => [...window.__qhBench.progress]);
    for (const line of progress) console.log(`  ${line}`);

    const result = {
      ...report,
      browser: { version, headless: launch.headless, launchArgs: launch.args, executable: options.browserPath ?? 'playwright chromium (channel "chromium")' },
      hubRequests,
      consoleErrors,
      verified: report.mode === 'full' && report.complete && report.environment.webgpu === 'available',
      note: report.mode === 'cache-only'
        ? 'Cache round trip only. No inference ran; this is not a model benchmark and says nothing about WebGPU support or output validity.'
        : report.environment.webgpu === 'unavailable'
          ? 'NOT VERIFIED: the browser exposed no WebGPU adapter without forced flags, so no inference ran.'
          : 'Real WebGPU inference through the production worker. Timings are from this browser on this host, not from a headset.',
    };

    const outDir = new URL(`./${options.out}/`, `file://${APP_ROOT}`);
    await mkdir(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `${options.model}-${options.cacheOnly ? 'cache-only' : maxNewTokens.join('x')}-${stamp}`;
    const resultPath = new URL(`${base}.json`, outDir).pathname;
    await writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`bench: wrote ${resultPath}`);
    console.log(`bench: ${hubRequests.length} Hub request(s) in total`);
    for (const line of hubAccounting) console.log(`  ${line}`);
    if (consoleErrors.length > 0) console.log(`bench: ${consoleErrors.length} console error(s) during the run (see result file)`);

    printSummary(report);

    if (report.mode === 'full' && report.environment.webgpu === 'unavailable') {
      console.log('RESULT: MODEL BENCHMARK NOT VERIFIED on this host (no WebGPU adapter without forced flags).');
      process.exitCode = 3;
    } else if (!report.complete) {
      console.log('RESULT: run incomplete, see errors above.');
      process.exitCode = 4;
    } else if (report.mode === 'cache-only') {
      console.log('RESULT: cache round trip complete. MODEL BENCHMARK NOT VERIFIED (no inference was performed).');
      process.exitCode = 3;
    } else {
      console.log('RESULT: model benchmark completed.');
    }
  } finally {
    await browser?.close().catch(() => undefined);
    await served.close();
  }
}

main().catch((error) => {
  console.error(`bench: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(4);
});
