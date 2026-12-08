/**
 * In-page half of the model benchmark. Everything here runs through production
 * code: the LocalWebGPUProvider, its module worker, the production prompt
 * builder and the production revision parser. This file only orchestrates,
 * measures and records.
 *
 * Two modes:
 * - `full`: real WebGPU inference over the fixed cases in `cases.json`.
 * - `cache-only`: download, verify, reload and clear the model cache through the
 *   production worker and RPC client. It performs no inference and exists for
 *   hosts without WebGPU; its report is never a model benchmark.
 *
 * Two timings are recorded per turn and never mixed: `inferenceMs` is the
 * caller's wall clock around `provider.generate()` (how the remote path is timed
 * too); `workerInferenceMs` and `firstTokenMs` are the provider's own figures,
 * read from `getStatus().lastGeneration` after the turn.
 */
import type { AgentObservation, GenerationResult } from '../../src/simulation/types.js';
import { buildMessages, estimateTokens } from '../../src/agents/prompt.js';
import { parseRevision } from '../../src/agents/cognition/parse.js';
import { LocalWebGPUProvider } from '../../src/inference/local/local-webgpu-provider.js';
import type { LocalGenerationStats, LocalProviderStatus } from '../../src/inference/local/local-webgpu-provider.js';
import { LocalProviderError } from '../../src/inference/local/local-provider-errors.js';
import { MANIFEST_SOURCES } from '../../src/inference/local/model-manifest.js';
import type { ModelManifest, ModelManifestKey } from '../../src/inference/local/model-manifest.js';
import { WorkerClient } from '../../src/inference/local/worker-client.js';
import type { CacheReport, StartReport, WorkerEvent } from '../../src/inference/worker/protocol.js';
import { WorkerFailureError } from '../../src/inference/worker/failure.js';
import casesJson from './cases.json';

/** Browser fields that only some engines expose; absent everywhere else. */
interface NavigatorMemory { deviceMemory?: number }
interface HeapMemory { jsHeapSizeLimit: number; totalJSHeapSize: number; usedJSHeapSize: number }

interface BenchCase { id: string; title: string; observation: AgentObservation }

interface AttemptRecord {
  promptTokensEstimate: number;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Caller's wall clock around `provider.generate()`, main thread. */
  inferenceMs: number | null;
  /** Provider's own measurement inside the worker; null when the provider reported none. */
  workerInferenceMs: number | null;
  firstTokenMs: number | null;
  finishReason: string | null;
  rawExcerpt: string;
  rawChars: number;
  /** Parser outcome: `null` when the text parsed as a cognitive revision. */
  parseError: string | null;
  /** `false` only when the revision names an audience that is not a present non-human actor. */
  worldValid: boolean | null;
  error: string | null;
}

interface CaseRecord {
  id: string;
  title: string;
  actorId: string;
  maxNewTokens: number;
  first: AttemptRecord;
  repair: AttemptRecord | null;
  truncated: boolean;
  valid: boolean;
  repairUsed: boolean;
}

interface FileState { path: string; size: number; complete: boolean }

export interface BenchEnvironment {
  userAgent: string;
  crossOriginIsolated: boolean;
  secureContext: boolean;
  /** `deviceMemory` in GiB as Chromium exposes it; most browsers do not. */
  deviceMemoryGiB: number | 'unavailable';
  /** Chromium-only heap figures in bytes. */
  jsHeap: { limit: number; total: number; used: number } | 'unavailable';
  adapter: Record<string, unknown> | null;
  webgpu: 'available' | 'unavailable';
  webgpuReason: string | null;
  shaderF16: boolean | null;
  versions: { transformers: string; ort: string } | null;
  ortWasm: Record<string, unknown> | null;
}

export interface CachePhaseRecord {
  name: string;
  ms: number;
  status: string;
  cachedBytes: number | null;
  totalBytes: number | null;
  files: FileState[];
  error: string | null;
}

interface TimingSummary { median: number; p95: number; min: number; max: number }

export interface BenchReport {
  mode: 'full' | 'cache-only';
  manifestKey: ModelManifestKey;
  modelId: string;
  revision: string;
  dtype: string;
  label: string;
  license: { name: string; source: string; notice: string };
  totalBytes: number;
  startedAt: string;
  environment: BenchEnvironment;
  download: { ms: number; fromCache: boolean; bytes: number } | null;
  compile: { ms: number } | null;
  cases: CaseRecord[];
  summary: {
    cases: number;
    rawParsePct: number | null;
    validAfterRepairPct: number | null;
    repairCount: number;
    truncated: Record<string, number>;
    finishReasons: Record<string, number>;
    /** Per token budget: how many turns ended by the limit, and how many by a stop token. */
    byMaxNewTokens: Record<string, { turns: number; truncated: number; completionTokens: number[] }>;
    wallClockMs: TimingSummary | null;
    workerInferenceMs: TimingSummary | null;
    firstTokenMs: TimingSummary | null;
    tokensPerSecond: { median: number; p95: number } | null;
  } | null;
  cachePhases: CachePhaseRecord[];
  errors: string[];
  complete: boolean;
}

export interface BenchConfig {
  mode: 'full' | 'cache-only';
  manifestKey: ModelManifestKey;
  /** Every case is generated once per entry, in order (e.g. 192 then 384 new tokens). */
  maxNewTokens: number[];
  /** How many of the fixed cases to run (default: all). */
  caseCount?: number;
}

interface BenchApi {
  run(config: BenchConfig): Promise<BenchReport>;
  progress: readonly string[];
}

const CASES = casesJson as BenchCase[];
const logElement = document.getElementById('log') as HTMLElement;
const progress: string[] = [];
const RAW_EXCERPT_CHARS = 2400;
const PROGRESS_STEP_PERCENT = 10;

function note(message: string): void {
  progress.push(`${new Date().toISOString().slice(11, 23)} ${message}`);
  logElement.textContent = `${progress.join('\n')}\n`;
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((fraction / 100) * sorted.length) - 1));
  return sorted[index];
}

function summarize(values: readonly number[]): TimingSummary | null {
  return values.length === 0 ? null
    : { median: percentile(values, 50), p95: percentile(values, 95), min: Math.min(...values), max: Math.max(...values) };
}

function describe(error: unknown): string {
  if (error instanceof LocalProviderError) return `${error.code}${error.workerCode ? ` (${error.workerCode})` : ''}: ${error.message}`;
  if (error instanceof WorkerFailureError) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return Object.prototype.toString.call(error);
}

function environmentFrom(status: LocalProviderStatus): BenchEnvironment {
  // Unchecked casts on named consts: these optional fields are not in the DOM lib.
  const nav: NavigatorMemory = navigator as NavigatorMemory;
  const heapSource = performance as { memory?: HeapMemory };
  const heap = heapSource.memory;
  const deviceMemory: number | 'unavailable' = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 'unavailable';
  const jsHeap: BenchEnvironment['jsHeap'] = heap ? { limit: heap.jsHeapSizeLimit, total: heap.totalJSHeapSize, used: heap.usedJSHeapSize } : 'unavailable';
  return {
    userAgent: navigator.userAgent,
    crossOriginIsolated: globalThis.crossOriginIsolated,
    secureContext: window.isSecureContext,
    deviceMemoryGiB: deviceMemory,
    jsHeap,
    adapter: status.adapter ? { ...status.adapter } : null,
    webgpu: status.webgpu === 'available' ? 'available' : 'unavailable',
    webgpuReason: status.webgpu === 'available' ? null : status.detail ?? null,
    shaderF16: status.shaderF16,
    versions: status.versions ? { ...status.versions } : null,
    ortWasm: null,
  };
}

function emptyAttempt(): AttemptRecord {
  return {
    promptTokensEstimate: 0, promptTokens: null, completionTokens: null, inferenceMs: null, workerInferenceMs: null,
    firstTokenMs: null, finishReason: null, rawExcerpt: '', rawChars: 0, parseError: null, worldValid: null, error: null,
  };
}

/** The schema accepts any actor id; only a present non-human actor is a real audience. */
function audienceIsPresent(text: string, observation: AgentObservation): { parseError: string | null; worldValid: boolean | null } {
  const parsed = parseRevision(text, false);
  if (!parsed.ok) return { parseError: parsed.error, worldValid: null };
  const audience = parsed.revision.composition?.audience;
  const worldValid = audience === undefined || audience === 'self' || observation.others.some((other) => other.actorId === audience && other.kind !== 'human');
  return { parseError: null, worldValid };
}

function recordAttempt(record: AttemptRecord, result: GenerationResult, wallClockMs: number, stats: LocalGenerationStats | null, observation: AgentObservation): void {
  record.promptTokens = result.usage?.promptTokens ?? null;
  record.completionTokens = result.usage?.completionTokens ?? null;
  record.inferenceMs = wallClockMs;
  record.workerInferenceMs = stats?.inferenceMs ?? null;
  record.firstTokenMs = stats?.firstTokenMs ?? null;
  record.finishReason = result.finishReason ?? null;
  record.rawChars = result.text.length;
  record.rawExcerpt = result.text.slice(0, RAW_EXCERPT_CHARS);
  const verdict = audienceIsPresent(result.text, observation);
  record.parseError = verdict.parseError;
  record.worldValid = verdict.worldValid;
}

function filesOf(status: LocalProviderStatus): FileState[] {
  return status.files.map((file) => ({ path: file.path, size: file.size, complete: file.state === 'complete' }));
}

function filesOfReport(cache: CacheReport): FileState[] {
  return cache.files.map((file) => ({ path: file.path, size: file.size, complete: file.complete }));
}

function newReport(config: BenchConfig, mode: 'full' | 'cache-only', manifest: ModelManifest, status: LocalProviderStatus): BenchReport {
  return {
    mode,
    manifestKey: config.manifestKey,
    modelId: manifest.modelId,
    revision: manifest.revision,
    dtype: manifest.dtype,
    label: manifest.label,
    license: { name: manifest.license.name, source: manifest.license.source, notice: manifest.license.notice },
    totalBytes: manifest.totalBytes,
    startedAt: new Date().toISOString(),
    environment: environmentFrom(status),
    download: null,
    compile: null,
    cases: [],
    summary: null,
    cachePhases: [],
    errors: [],
    complete: false,
  };
}

function spawnWorker(): Worker {
  return new Worker(new URL('../../src/inference/worker/model.worker.ts', import.meta.url), { type: 'module' });
}

/** One production turn: prompt, wall-clock timing, result and the provider's own figures. */
async function generateOnce(provider: LocalWebGPUProvider, observation: AgentObservation, maxNewTokens: number, repair?: { raw: string; error: string }): Promise<{ record: AttemptRecord; text: string }> {
  const messages = buildMessages(observation, { reduced: false, ...(repair ? { repair } : {}) });
  const record = emptyAttempt();
  record.promptTokensEstimate = estimateTokens(messages);
  const started = performance.now();
  const result = await provider.generate({ messages, maxNewTokens });
  const wallClockMs = Math.round(performance.now() - started);
  recordAttempt(record, result, wallClockMs, provider.getStatus().lastGeneration, observation);
  return { record, text: result.text };
}

async function runFull(config: BenchConfig): Promise<BenchReport> {
  const provider = new LocalWebGPUProvider({ manifest: MANIFEST_SOURCES[config.manifestKey] });
  const manifest = provider.getManifest();
  const report = newReport(config, 'full', manifest, provider.getStatus());
  let unsubscribe = (): void => undefined;
  try {
    const before = await provider.checkCache();
    report.environment = environmentFrom(before);
    const alreadyCached = before.cache === 'available' && before.files.every((file) => file.state === 'complete');
    if (before.webgpu !== 'available') {
      note(`WebGPU is not usable: ${before.detail ?? 'no reason given'}`);
      return report;
    }
    if (!alreadyCached) {
      note(`Downloading ${manifest.label}: ${(manifest.totalBytes / 1048576).toFixed(1)} MiB in ${manifest.files.length} files.`);
      const started = performance.now();
      let lastStep = -PROGRESS_STEP_PERCENT;
      unsubscribe = provider.subscribe((status) => {
        const percent = Math.floor((status.progress ?? 0) * 100);
        if (status.state === 'downloading' && percent - lastStep >= PROGRESS_STEP_PERCENT) {
          lastStep = percent;
          note(`  download ${percent} %`);
        }
      });
      await provider.download();
      unsubscribe();
      report.download = { ms: Math.round(performance.now() - started), fromCache: false, bytes: manifest.totalBytes };
      note('Download finished and verified.');
    } else {
      report.download = { ms: 0, fromCache: true, bytes: 0 };
      note('Model cache already complete; nothing is downloaded.');
    }
    const compileStarted = performance.now();
    await provider.initialize();
    report.compile = { ms: Math.round(performance.now() - compileStarted) };
    note(`Session ready (compile ${report.compile.ms} ms).`);

    const selected = CASES.slice(0, config.caseCount ?? CASES.length);
    for (const maxNewTokens of config.maxNewTokens) {
      for (const entry of selected) {
        const observation = entry.observation;
        const record: CaseRecord = {
          id: entry.id, title: entry.title, actorId: observation.actorId, maxNewTokens, first: emptyAttempt(), repair: null,
          truncated: false, valid: false, repairUsed: false,
        };
        try {
          const first = await generateOnce(provider, observation, maxNewTokens);
          record.first = first.record;
          record.truncated = first.record.finishReason === 'length';
          record.valid = first.record.parseError === null && first.record.worldValid === true;
          if (!record.valid) {
            record.repairUsed = true;
            const reason = first.record.parseError ?? 'composition audience is not a present non-human actor';
            record.repair = (await generateOnce(provider, observation, maxNewTokens, { raw: first.text, error: reason })).record;
            record.valid = record.repair.parseError === null && record.repair.worldValid === true;
          }
        } catch (error) {
          record.first.error = describe(error);
          report.errors.push(`${entry.id}@${maxNewTokens}: ${record.first.error}`);
          note(`  ${entry.id}@${maxNewTokens} failed: ${record.first.error}`);
          // A session failure stops the worker; initialize() rebuilds it when needed and is a no-op otherwise.
          await provider.initialize().catch((reinitError: unknown) => report.errors.push(`reinitialize: ${describe(reinitError)}`));
        }
        report.cases.push(record);
        const first = record.first;
        const timing = first.inferenceMs === null ? 'no output' : `${first.inferenceMs} ms wall, ${first.completionTokens ?? '?'} tokens, ${first.finishReason ?? '?'}`;
        note(`  ${entry.id.padEnd(28)} @${maxNewTokens} ${timing}${record.repairUsed ? ' +repair' : ''} -> ${record.valid ? 'valid' : 'INVALID'}`);
      }
    }

    const wallClock: number[] = [];
    const workerInference: number[] = [];
    const firstTokens: number[] = [];
    const tokensPerSecond: number[] = [];
    const truncated: Record<string, number> = {};
    const finishReasons: Record<string, number> = {};
    const byMaxNewTokens: NonNullable<BenchReport['summary']>['byMaxNewTokens'] = {};
    for (const record of report.cases) {
      const first = record.first;
      if (first.inferenceMs !== null) wallClock.push(first.inferenceMs);
      if (first.workerInferenceMs !== null) workerInference.push(first.workerInferenceMs);
      if (first.firstTokenMs !== null) firstTokens.push(first.firstTokenMs);
      // Decode speed is the provider's figure: tokens after the first, over the worker time left after prefill.
      if (first.workerInferenceMs !== null && first.firstTokenMs !== null && first.completionTokens !== null && first.completionTokens > 1 && first.workerInferenceMs > first.firstTokenMs) {
        tokensPerSecond.push(((first.completionTokens - 1) * 1000) / (first.workerInferenceMs - first.firstTokenMs));
      }
      const budget = String(record.maxNewTokens);
      const bucket = byMaxNewTokens[budget] ?? { turns: 0, truncated: 0, completionTokens: [] };
      bucket.turns += 1;
      if (record.truncated) {
        bucket.truncated += 1;
        truncated[budget] = (truncated[budget] ?? 0) + 1;
      }
      if (first.completionTokens !== null) bucket.completionTokens.push(first.completionTokens);
      byMaxNewTokens[budget] = bucket;
      if (first.finishReason !== null) finishReasons[first.finishReason] = (finishReasons[first.finishReason] ?? 0) + 1;
    }
    const valid = report.cases.filter((record) => record.valid).length;
    const parsed = report.cases.filter((record) => record.first.parseError === null).length;
    const count = report.cases.length;
    const share = (part: number): number | null => (count > 0 ? Math.round((part / count) * 1000) / 10 : null);
    report.summary = {
      cases: count,
      rawParsePct: share(parsed),
      validAfterRepairPct: share(valid),
      repairCount: report.cases.filter((record) => record.repairUsed).length,
      truncated,
      finishReasons,
      byMaxNewTokens,
      wallClockMs: summarize(wallClock),
      workerInferenceMs: summarize(workerInference),
      firstTokenMs: summarize(firstTokens),
      tokensPerSecond: tokensPerSecond.length > 0 ? { median: Math.round(percentile(tokensPerSecond, 50) * 10) / 10, p95: Math.round(percentile(tokensPerSecond, 95) * 10) / 10 } : null,
    };
    report.complete = true;
    return report;
  } finally {
    unsubscribe();
    await provider.dispose();
  }
}

async function runCacheOnly(config: BenchConfig): Promise<BenchReport> {
  const manifestSource = MANIFEST_SOURCES[config.manifestKey];
  const provider = new LocalWebGPUProvider({ manifest: manifestSource });
  const manifest = provider.getManifest();
  const report = newReport(config, 'cache-only', manifest, provider.getStatus());
  try {
    // Phase 1: the production provider checks the cache. On a host without WebGPU this
    // reports `unavailable` and must still make no Hub request.
    const checked = await provider.checkCache();
    report.environment = environmentFrom(checked);
    report.cachePhases.push({ name: 'provider-checkCache', ms: 0, status: checked.state, cachedBytes: checked.downloadedBytes ?? null, totalBytes: checked.totalBytes ?? null, files: filesOf(checked), error: null });
    note(`provider.checkCache(): ${checked.state}; WebGPU ${checked.webgpu}${checked.detail ? ` (${checked.detail})` : ''}`);
    await provider.dispose();

    // Phase 2: the production worker driven by the production RPC client, which has no
    // adapter gate. This is the only place the benchmark steps around the provider.
    const downloadStarted = performance.now();
    let lastStep = -PROGRESS_STEP_PERCENT;
    const firstWorker = new WorkerClient(spawnWorker(), {
      onEvent: (event: WorkerEvent) => {
        if (event.type !== 'download-progress') return;
        const percent = Math.floor((event.progress.cachedBytes / event.progress.totalBytes) * 100);
        if (percent - lastStep >= PROGRESS_STEP_PERCENT) {
          lastStep = percent;
          note(`  download ${percent} % (${event.progress.path}, ${event.progress.phase})`);
        }
      },
      onExit: (exit) => note(`worker exited (${exit.reason}): ${exit.detail}`),
    });
    try {
      const start: StartReport = await firstWorker.request('start', { manifest: manifestSource });
      report.environment.versions = { transformers: start.transformersVersion, ort: start.ortVersion };
      report.environment.ortWasm = { ...start.ortWasm };
      const alreadyComplete = start.cache.complete;
      const downloaded = await firstWorker.request('download');
      report.download = { ms: Math.round(performance.now() - downloadStarted), fromCache: alreadyComplete, bytes: alreadyComplete ? 0 : manifest.totalBytes };
      report.cachePhases.push({ name: 'worker-download', ms: report.download.ms, status: downloaded.complete ? 'complete' : 'incomplete', cachedBytes: downloaded.cachedBytes, totalBytes: downloaded.totalBytes, files: filesOfReport(downloaded), error: null });
      note(`download: ${downloaded.complete ? 'complete' : 'INCOMPLETE'}, ${downloaded.cachedBytes} of ${downloaded.totalBytes} bytes.`);
    } catch (error) {
      report.errors.push(`download: ${describe(error)}`);
      report.cachePhases.push({ name: 'worker-download', ms: Math.round(performance.now() - downloadStarted), status: 'error', cachedBytes: null, totalBytes: manifest.totalBytes, files: [], error: describe(error) });
    } finally {
      firstWorker.terminate('benchmark');
    }

    // Phase 3: a fresh worker must find every file cached without contacting the Hub.
    const reloadStarted = performance.now();
    const secondWorker = new WorkerClient(spawnWorker(), { onEvent: () => undefined, onExit: () => undefined });
    let reloaded: CacheReport | null = null;
    try {
      await secondWorker.request('start', { manifest: manifestSource });
      reloaded = await secondWorker.request('checkCache');
    } catch (error) {
      report.errors.push(`reload check: ${describe(error)}`);
    } finally {
      secondWorker.terminate('benchmark');
    }
    const reloadStatus = reloaded === null ? 'error' : reloaded.complete ? 'cached' : 'missing';
    report.cachePhases.push({ name: 'fresh-worker-check', ms: Math.round(performance.now() - reloadStarted), status: reloadStatus, cachedBytes: reloaded?.cachedBytes ?? null, totalBytes: manifest.totalBytes, files: reloaded ? filesOfReport(reloaded) : [], error: null });
    note(`fresh worker: ${reloaded === null ? 'check failed' : reloaded.complete ? 'all files cached' : 'files missing'}.`);

    // Phase 4: the production provider sees the cache through its own worker, then clears it.
    const seen = await new LocalWebGPUProvider({ manifest: manifestSource }).checkCache();
    report.cachePhases.push({ name: 'provider-sees-cache', ms: 0, status: seen.state, cachedBytes: seen.downloadedBytes ?? null, totalBytes: seen.totalBytes ?? null, files: filesOf(seen), error: null });
    const clearStarted = performance.now();
    const clearer = new LocalWebGPUProvider({ manifest: manifestSource });
    try {
      await clearer.clearCache();
      const after = await clearer.checkCache();
      report.cachePhases.push({ name: 'provider-clearCache', ms: Math.round(performance.now() - clearStarted), status: after.state, cachedBytes: after.downloadedBytes ?? null, totalBytes: after.totalBytes ?? null, files: filesOf(after), error: null });
      note(`clearCache(): ${after.state}, ${after.downloadedBytes ?? 0} bytes cached afterwards.`);
    } catch (error) {
      report.errors.push(`clearCache: ${describe(error)}`);
      report.cachePhases.push({ name: 'provider-clearCache', ms: Math.round(performance.now() - clearStarted), status: 'error', cachedBytes: null, totalBytes: null, files: [], error: describe(error) });
    } finally {
      await clearer.dispose();
    }
    report.complete = report.errors.length === 0;
    return report;
  } finally {
    await provider.dispose();
  }
}

const api: BenchApi = {
  progress,
  async run(config) {
    note(`bench ${config.mode} started (${config.manifestKey}, maxNewTokens ${config.maxNewTokens.join('/')}).`);
    return config.mode === 'full' ? runFull(config) : runCacheOnly(config);
  },
};

Object.defineProperty(window, '__qhBench', { value: api, writable: false });
logElement.textContent = 'ready\n';
