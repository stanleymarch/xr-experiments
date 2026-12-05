/**
 * Location-chain tests for WEATHER//ROOM. Plain `node --test`, nothing to
 * install: `node --test test/location-chain.test.mjs`.
 *
 * Why a bundle: the data layer is TypeScript that imports its siblings with
 * `.js` specifiers pointing at `.ts` files. esbuild (already installed as a
 * Vite dependency) bundles the entries once into a temporary ESM file, which is
 * then imported: no build step, nothing written into the repository.
 *
 * Stubs, all installed BEFORE the bundle is imported: `fetch` (routes are
 * scripted per test), a `localStorage` shim, and `navigator` (a Permissions API
 * stub plus geolocation scripted per test). `@iwsdk/core` is replaced by a
 * mirror of its `createSystem()` constructor so `WeatherLoaderSystem` runs
 * without the SDK. The IP services answer with the response shapes measured
 * from the live endpoints; weather is a minimal valid Open-Meteo payload.
 *
 * Rules: only public functions and these mocks are driven. No test reaches
 * into module state or seeds `localStorage`; a test builds the state it needs
 * by running the real public flow first.
 *
 * Timeouts: no production timeout is injectable (deliberately, so no options
 * surface exists only for tests). The mocks answer in tens of milliseconds,
 * but a service that hangs costs its real 5 000 ms budget, the race grace
 * window is the real 400 ms, and the file takes about that long to exit.
 */

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = fileURLToPath(new URL('..', import.meta.url));
const source = (...parts) => join(APP_DIR, 'src', 'weather', ...parts).replaceAll('\\', '/');
const quote = (value) => JSON.stringify(value);

// ---------------------------------------------------------------------------
// Environment stubs (before the bundle is imported).
// ---------------------------------------------------------------------------

const storageEntries = new Map();
const storage = {
  getItem: (key) => (storageEntries.has(key) ? storageEntries.get(key) : null),
  setItem: (key, value) => {
    storageEntries.set(key, String(value));
  },
  removeItem: (key) => {
    storageEntries.delete(key);
  },
  clear: () => storageEntries.clear(),
};
let permissionState = 'prompt';
const navigatorStub = {
  permissions: {
    query: async (descriptor) => ({
      state: descriptor.name === 'geolocation' ? permissionState : 'prompt',
      addEventListener() {},
      removeEventListener() {},
    }),
  },
};
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
// Node's own `navigator` is a getter-only property: a plain assignment is
// silently ignored, so the stub has to be defined as a property.
Object.defineProperty(globalThis, 'navigator', { value: navigatorStub, configurable: true, writable: true });

/** Every rejection nobody handled while a case ran (asserted empty per case). */
const unhandledRejections = [];
process.on('unhandledRejection', (reason) => {
  unhandledRejections.push(reason);
});
let rejectionMark = 0;

const realNow = Date.now;

// ---------------------------------------------------------------------------
// Bundle.
// ---------------------------------------------------------------------------

// Mirror of createSystem() in @iwsdk/core 1.1.0-rc.1 (dist/ecs/system.js): the
// same constructor contract and lifecycle no-ops, minus the per-config
// signal() (WeatherLoaderSystem declares no schema).
const IWSDK_CORE_STUB = `
export function createSystem(queries = {}, schema = {}) {
  return class {
    constructor(world, queryManager, priority) {
      this.world = world;
      this.queryManager = queryManager;
      this.priority = priority;
      this.isPaused = false;
      this.config = {};
      this.cleanupFuncs = [];
      for (const key in schema) this.config[key] = { value: schema[key].default };
      this.player = world.player;
      this.playerEntity = world.playerEntity;
      this.playerHeadEntity = world.playerHeadEntity;
      this.input = world.input;
      this.scene = world.scene;
      this.camera = world.camera;
      this.renderer = world.renderer;
      this.visibilityState = world.visibilityState;
    }
    init() {}
    update(_delta, _time) {}
    destroy() { this.cleanupFuncs.forEach((func) => func()); }
  };
}
`;

const iwsdkCoreStub = {
  name: 'stub-iwsdk-core',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^@iwsdk\/core$/ }, () => ({ path: 'iwsdk-core-stub', namespace: 'stub' }));
    pluginBuild.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: IWSDK_CORE_STUB, loader: 'js' }));
  },
};

const tmpDir = mkdtempSync(join(tmpdir(), 'weather-room-location-chain-'));
const entryPath = join(tmpDir, 'entry.mjs');
const bundlePath = join(tmpDir, 'bundle.mjs');

const entryLines = [
  `export { fetchIpLocation, getCachedIpLocation } from ${quote(source('providers.ts'))};`,
  `export { loadWeather, setManualLocation, getManualLocation, requestDeviceLocation, forgetDeviceLocation } from ${quote(source('weather-data.ts'))};`,
  `export { weatherStore } from ${quote(source('weather-state.ts'))};`,
  `export { reloadWeather as reloadWeatherFromLoader, WeatherLoaderSystem } from ${quote(source('systems', 'weather-loader.ts'))};`,
];
// Absent until location-flow.ts exists, so the same file also produces the
// RED run against the pre-fix modules.
const flowPath = source('location-flow.ts');
if (existsSync(flowPath)) {
  entryLines.push(
    `export { loadAndStore, reloadWeather as reloadWeatherFromFlow, reloadWithDeviceFix } from ${quote(flowPath)};`,
  );
}
writeFileSync(entryPath, `${entryLines.join('\n')}\n`);

await build({
  entryPoints: [entryPath],
  outfile: bundlePath,
  bundle: true,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
  plugins: [iwsdkCoreStub],
});
after(() => rmSync(tmpDir, { recursive: true, force: true }));
after(async () => {
  await stop();
});

const bundle = await import(pathToFileURL(bundlePath).href);

// ---------------------------------------------------------------------------
// Network mock.
// ---------------------------------------------------------------------------

const IP = {
  ipapi: { host: 'ipapi.co', url: 'https://ipapi.co/json/' },
  ipwhois: { host: 'ipwho.is', url: 'https://ipwho.is/' },
  ipinfo: { host: 'ipinfo.io', url: 'https://ipinfo.io/json' },
  bigdatacloud: {
    host: 'api.bigdatacloud.net',
    url: 'https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en',
  },
  freeipapi: { host: 'freeipapi.com', url: 'https://freeipapi.com/api/json/' },
  geojs: { host: 'get.geojs.io', url: 'https://get.geojs.io/v1/ip/geo.json' },
};
/** The five raced services; ipapi.co is routed only to prove it is not asked. */
const RACED_HOSTS = ['api.bigdatacloud.net', 'freeipapi.com', 'get.geojs.io', 'ipinfo.io', 'ipwho.is'];
const WEATHER = { host: 'api.open-meteo.com', path: '/v1/forecast' };

/** Production budgets the tests wait out for real (neither is injectable). */
const SERVICE_BUDGET_MS = 5_000;
const GRACE_MS = 400;

/** A documentation-range address stands in for the real public IP; the body layouts below are the ones measured from the live endpoints. */
const PUBLIC_IP = '203.0.113.7';

const BODIES = {
  ipwhois: {
    ip: PUBLIC_IP,
    success: true,
    type: 'IPv4',
    country: 'Netherlands',
    country_code: 'NL',
    city: 'Amsterdam',
    latitude: 52.374028,
    longitude: 4.8896881,
    timezone: { id: 'Europe/Amsterdam', abbr: 'CET', is_dst: false, offset: 3600, utc: '+01:00' },
  },
  ipinfo: {
    ip: PUBLIC_IP,
    city: 'Amsterdam',
    region: 'North Holland',
    country: 'NL',
    loc: '52.3740,4.8897',
    timezone: 'Europe/Amsterdam',
  },
  bigdatacloud: {
    latitude: 55.7599983215332,
    lookupSource: 'ip geolocation',
    longitude: 37.619998931884766,
    countryName: 'Russian Federation',
    countryCode: 'RU',
    city: 'Moscow',
    locality: 'Tverskoy District',
  },
  freeipapi: {
    ipVersion: 4,
    ipAddress: PUBLIC_IP,
    latitude: 52.3676,
    longitude: 4.90414,
    countryName: 'The Netherlands',
    countryCode: 'NL',
    capital: 'Amsterdam',
    timeZones: '["Europe/Amsterdam"]',
    cityName: 'Amsterdam',
    regionName: 'North Holland',
  },
  geojs: {
    accuracy: 20,
    asn: 57043,
    city: 'Amsterdam',
    continent_code: 'EU',
    country: 'The Netherlands',
    country_code: 'NL',
    ip: PUBLIC_IP,
    latitude: '52.3716',
    longitude: '4.8883',
    organization: 'AS57043 Hostkey B.v.',
    region: 'North Holland',
    timezone: 'Europe/Amsterdam',
  },
};

/** What each body must parse to: "City, CC" plus finite coordinates. */
const PLACES = {
  ipwhois: { latitude: 52.374028, longitude: 4.8896881, place: 'Amsterdam, NL' },
  ipinfo: { latitude: 52.374, longitude: 4.8897, place: 'Amsterdam, NL' },
  bigdatacloud: { latitude: 55.7599983215332, longitude: 37.619998931884766, place: 'Moscow, RU' },
  freeipapi: { latitude: 52.3676, longitude: 4.90414, place: 'Amsterdam, NL' },
  geojs: { latitude: 52.3716, longitude: 4.8883, place: 'Amsterdam, NL' },
};

const FALLBACK = { latitude: 55.7558, longitude: 37.6173 };
const LONDON = { latitude: 51.5074, longitude: -0.1278, label: 'London' };
const FIX = { latitude: 59.9343, longitude: 30.3351, accuracy: 25 };
/** The silent device request times out while an explicit locate still gets a fix. */
const TIMEOUT_WITH_LOCATE = { mode: 'timeout', delayMs: 20, watch: { delayMs: 10, fix: FIX } };

// Responders.
const ok = (body, delayMs = 0) => ({ status: 200, body, delayMs });
const http = (status, body = null, delayMs = 0) => ({ status, body, delayMs });
const netError = () => ({ reject: new TypeError('Failed to fetch'), delayMs: 0 });
const hang = () => ({ hang: true });
const IP_RACED_OR_RETIRED_HOSTS = new Set([...RACED_HOSTS, IP.ipapi.host]);

/** The production per-service budget in miniature: resolves after `ms`, or rejects as soon as the signal aborts. */
const waitOrAbort = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

/**
 * The requested latitude rides along as the hourly temperature, so a stored
 * dataset proves which place its weather was fetched for (the dataset's own
 * `latitude` field only repeats what the caller asked for).
 */
function openMeteoPayload(url) {
  const latitude = Number(url.searchParams.get('latitude'));
  const longitude = Number(url.searchParams.get('longitude'));
  const hourMs = 3_600_000;
  const startMs = Math.floor(Date.now() / hourMs) * hourMs - 24 * hourMs;
  const times = Array.from({ length: 49 }, (_, index) => (startMs + index * hourMs) / 1000);
  const series = (valueAt) => times.map((_, index) => valueAt(index));
  return {
    latitude,
    longitude,
    hourly: {
      time: times,
      temperature_2m: series((index) => Number((latitude + index / 100).toFixed(2))),
      precipitation: series(() => 0),
      weather_code: series(() => 3),
      is_day: series(() => 1),
    },
  };
}

/**
 * Replaces `fetch`. `ip` maps a service name to a responder; a service that is
 * not listed fails at once with a network error, so a case only gets the
 * answers it names.
 */
function installNetwork({ ip = {} } = {}) {
  const routes = new Map();
  for (const [service, responder] of Object.entries(ip)) routes.set(IP[service].url, responder);
  const calls = [];
  const aborts = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const signal = init.signal;
    const isWeather = url.host === WEATHER.host && url.pathname === WEATHER.path;
    const responder = routes.get(url.href) ?? (isWeather ? ok(openMeteoPayload(url)) : netError());
    calls.push({ url, signal, at: Date.now(), isWeather });
    if (responder.hang) {
      // Like the real fetch: a pending request only ends when its signal aborts.
      await new Promise((_, reject) => {
        const onAbort = () => {
          aborts.push({ url, at: Date.now() });
          reject(signal.reason);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
    } else {
      await waitOrAbort(responder.delayMs, signal);
      if (responder.reject) throw responder.reject;
    }
    return {
      ok: responder.status >= 200 && responder.status < 300,
      status: responder.status,
      json: async () => JSON.parse(JSON.stringify(responder.body)),
    };
  };

  const isIp = (call) => IP_RACED_OR_RETIRED_HOSTS.has(call.url.host);
  const hostCount = (host) => calls.filter((call) => call.url.host === host).length;
  return {
    calls,
    aborts,
    route: (service, responder) => routes.set(IP[service].url, responder),
    ipCalls: () => calls.filter(isIp),
    weatherCalls: () =>
      calls
        .filter((call) => call.isWeather)
        .map((call) => ({
          latitude: Number(call.url.searchParams.get('latitude')),
          longitude: Number(call.url.searchParams.get('longitude')),
        })),
    /** Requests per raced service (ipapi.co excluded; `askedCount` covers it), optionally only those logged from index `since` on. */
    ipCounts: (since = 0) =>
      Object.fromEntries(RACED_HOSTS.map((host) => [host, calls.slice(since).filter((call) => call.url.host === host).length])),
    askedCount: hostCount,
  };
}

// ---------------------------------------------------------------------------
// Geolocation mock.
// ---------------------------------------------------------------------------

const TIMEOUT = { mode: 'timeout', delayMs: 20 };
const ERROR_CODE = { denied: 1, unavailable: 2, timeout: 3 };
let geolocationCalls = { getCurrentPosition: 0, watchPosition: 0, clearWatch: 0 };

/**
 * `script.mode` ('timeout' | 'denied' | 'unavailable' | 'fix') is what the
 * silent load-time request (`getCurrentPosition`) delivers, after
 * `script.delayMs`. `script.watch` = `{ delayMs, fix }` is what the explicit
 * "Locate me" escalation (`watchPosition`) delivers; it defaults to
 * `script.fix`. Both live on one object, like a real browser's: a test must
 * never replace navigator.geolocation while a load is pending, because
 * resolveLocation() reads it only after an await. A pending callback keeps its
 * script regardless.
 */
function setGeolocation(script) {
  if (script == null) {
    delete navigatorStub.geolocation;
    return;
  }
  geolocationCalls = { getCurrentPosition: 0, watchPosition: 0, clearWatch: 0 };
  const watch = script.watch ?? { delayMs: 10, fix: script.fix };
  const position = (fix) => ({
    coords: {
      latitude: fix.latitude,
      longitude: fix.longitude,
      accuracy: fix.accuracy ?? null,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: Date.now(),
  });
  navigatorStub.geolocation = {
    getCurrentPosition(onSuccess, onError) {
      geolocationCalls.getCurrentPosition += 1;
      setTimeout(() => {
        if (script.mode === 'fix') onSuccess(position(script.fix));
        else onError({ code: ERROR_CODE[script.mode], message: `mock ${script.mode}` });
      }, script.delayMs ?? 0);
    },
    watchPosition(onSuccess) {
      geolocationCalls.watchPosition += 1;
      if (watch?.fix != null) setTimeout(() => onSuccess(position(watch.fix)), watch.delayMs ?? 0);
      return 1;
    },
    clearWatch() {
      geolocationCalls.clearWatch += 1;
    },
  };
}

/** A device fix obtained the way the HUD obtains one (and remembered by it). */
async function deviceFix() {
  const outcome = await bundle.requestDeviceLocation({ enableHighAccuracy: true, timeoutMs: 500 });
  assert.equal(outcome.ok, true, 'the mocked device locate must succeed');
  assert.equal(outcome.location?.origin, 'device');
  return outcome.location;
}

// ---------------------------------------------------------------------------
// Store helpers and small utilities.
// ---------------------------------------------------------------------------

const currentDataset = () => bundle.weatherStore.state.peek().dataset;

/** Records every distinct dataset object the store announces, in order. */
function trackDatasets() {
  const seen = [];
  let last = currentDataset();
  const unsubscribe = bundle.weatherStore.state.subscribe((state) => {
    if (state.dataset != null && state.dataset !== last) {
      last = state.dataset;
      seen.push(state.dataset);
    }
  });
  return { seen, stop: unsubscribe };
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withDeadline = (promise, ms, message) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${message}: more than ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

async function waitFor(read, ms, message) {
  const deadline = Date.now() + Math.max(0, ms);
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`${message} (waited ${ms} ms)`);
    await settle(10);
  }
}

/**
 * A rejection turns "unhandled" once the turn that created it has drained, so
 * the check yields a macrotask first.
 */
async function noUnhandledRejection() {
  await new Promise((resolve) => setImmediate(resolve));
  await settle(20);
  const escaped = unhandledRejections.slice(rejectionMark);
  assert.deepEqual(escaped, [], 'no unhandled rejection may escape');
}

/** Fresh browser profile, fresh network routes, scripted device. */
function reset({ ip = {}, device = TIMEOUT, permission = 'prompt' } = {}) {
  Date.now = realNow;
  storage.clear();
  rejectionMark = unhandledRejections.length;
  permissionState = permission;
  const net = installNetwork({ ip });
  setGeolocation(device);
  return { net, geo: geolocationCalls };
}

const place = ({ latitude, longitude, place: name }) => ({ latitude, longitude, place: name });
/** Weather requests for a latitude; `since` counts only requests logged from that call index on. */
const weatherAt = (net, latitude, since = 0) =>
  net.weatherCalls().slice(since).filter((call) => call.latitude === latitude).length;
const storedOrigins = (tracked) => tracked.seen.map((item) => item.locationOrigin);

/** What createSystem()'s constructor reads off the world (see the stub above). */
const world = () => ({
  player: {},
  playerEntity: {},
  playerHeadEntity: {},
  input: {},
  scene: {},
  camera: {},
  renderer: {},
  visibilityState: {},
});

// ---------------------------------------------------------------------------
// (a) Regression for defect 1: a late IP answer must reach the CURRENT load.
// ---------------------------------------------------------------------------

const requiresFlowExport = (name) =>
  assert.equal(typeof bundle[name], 'function', `location-flow.ts must export ${name}()`);

for (const [entry, start] of [
  ['reloadWeather()', () => bundle.reloadWeatherFromLoader()],
  ['loadAndStore()', () => bundle.loadAndStore()],
]) {
  test(`(a) a late IP answer reaches the current load with no manual action — ${entry}`, async () => {
    if (entry === 'loadAndStore()') requiresFlowExport('loadAndStore');
    const { net } = reset({ ip: { ipwhois: ok(BODIES.ipwhois, 300) } });
    const tracked = trackDatasets();
    const startedAt = Date.now();
    const pending = withDeadline(Promise.resolve().then(start), 6000, `${entry} did not settle`);
    // Silenced here so an assertion below can report first; awaited further down.
    pending.catch(() => undefined);

    const first = await waitFor(() => tracked.seen[0], 1000, `${entry}: this load stored no dataset`);
    assert.equal(first.locationOrigin, 'fallback', 'the first stored dataset must be the fixed fallback');
    assert.equal(first.locationErrorCode, 3, 'the device fix timed out');
    assert.equal(first.hours[0].temperatureC, 55.76, 'the first dataset carries weather fetched for the fixed point');

    const applied = await waitFor(
      () => tracked.seen.find((item) => item.locationOrigin === 'ip'),
      1500 - (Date.now() - startedAt),
      `${entry}: the store never received a dataset at the IP place`,
    );
    assert.equal(applied.latitude, PLACES.ipwhois.latitude);
    assert.equal(applied.longitude, PLACES.ipwhois.longitude);
    assert.equal(applied.hours[0].temperatureC, 52.37, 'the replacement carries weather fetched for the IP place');
    assert.equal(applied.label, 'Open-Meteo · IP-based location (Amsterdam, NL)', 'the label format the DOM HUD parses');
    assert.equal(applied.locationErrorCode, 3, 'the device timeout stays stated on the IP dataset');

    await pending;
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1500, `${entry}: the IP place arrived only after ${elapsed} ms`);
    assert.equal(bundle.getManualLocation(), null, 'no manual action was involved');
    assert.deepEqual(storedOrigins(tracked), ['fallback', 'ip'], 'exactly one replacement');
    assert.deepEqual(
      net.ipCounts(),
      {
        'api.bigdatacloud.net': 1,
        'freeipapi.com': 1,
        'get.geojs.io': 1,
        'ipinfo.io': 1,
        'ipwho.is': 1,
      },
      'one race per load: every service is asked exactly once',
    );
    assert.equal(net.askedCount(IP.ipapi.host), 0, 'ipapi.co is not asked');
    assert.equal(bundle.getCachedIpLocation()?.latitude, PLACES.ipwhois.latitude, 'the answer is cached for the next page load');
    await noUnhandledRejection();
  });
}

// ---------------------------------------------------------------------------
// (b) A manual location is sacred for the automatic chain.
// ---------------------------------------------------------------------------

test('(b) a late IP answer never replaces a manual location', async (t) => {
  const SLOW_IP = { ipwhois: ok(BODIES.ipwhois, 300) };

  await t.test('picked during the IP wait, with the reload the panel performs', async () => {
    const { net } = reset({ ip: SLOW_IP });
    const tracked = trackDatasets();
    const first = bundle.reloadWeatherFromLoader();
    // Keyed on THIS load's dataset: the store may already hold a fallback dataset from an earlier case.
    const fallbackDataset = await waitFor(() => tracked.seen[0], 1000, 'the first load stored no dataset');
    assert.equal(fallbackDataset.locationOrigin, 'fallback');
    const ipAsked = net.ipCalls().length;

    bundle.setManualLocation(LONDON);
    await bundle.reloadWeatherFromLoader();
    const manualDataset = currentDataset();
    assert.equal(manualDataset.locationOrigin, 'manual');
    assert.equal(manualDataset.latitude, LONDON.latitude);

    await first;
    assert.equal(currentDataset(), manualDataset, 'the first load replaced the manual dataset');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 0, 'the late-apply step fetched weather at the IP place');
    assert.equal(net.ipCalls().length, ipAsked, 'a second IP race ran');
    await noUnhandledRejection();
  });

  await t.test('stored during the IP wait, without any reload', async () => {
    const { net } = reset({ ip: SLOW_IP });
    const tracked = trackDatasets();
    const first = bundle.reloadWeatherFromLoader();
    const fallbackDataset = await waitFor(
      () => tracked.seen[0],
      1000,
      'the first dataset was not stored',
    );
    assert.equal(fallbackDataset.locationOrigin, 'fallback');

    bundle.setManualLocation(LONDON);
    await first;
    assert.equal(currentDataset(), fallbackDataset, 'the fallback dataset was replaced although a manual location now exists');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 0, 'the late-apply step fetched weather at the IP place');
    await noUnhandledRejection();
  });
});

// ---------------------------------------------------------------------------
// (c) The race: nothing waits for a dead service.
// ---------------------------------------------------------------------------

test('(c) a hanging service and rejected services do not delay the first valid answer', async () => {
  const { net } = reset({
    ip: {
      ipapi: hang(), // the service the old chain asked first
      ipwhois: hang(), // ... and a raced service hangs as well
      ipinfo: http(429, { error: true }), // a rejected service
      bigdatacloud: ok(BODIES.bigdatacloud, 100),
    },
  });
  const startedAt = Date.now();
  const found = await withDeadline(bundle.fetchIpLocation(), 8000, 'fetchIpLocation() did not settle');
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 2000, `fetchIpLocation() took ${elapsed} ms; a valid answer was available after ~100 ms`);
  assert.deepEqual(place(found), PLACES.bigdatacloud, 'the rejected and hanging services did not spoil the result');

  const asked = net.ipCalls();
  assert.deepEqual([...new Set(asked.map((call) => call.url.host))].sort(), RACED_HOSTS, 'every service is asked');
  assert.equal(net.askedCount(IP.ipapi.host), 0, 'ipapi.co is not asked');
  const spread = Math.max(...asked.map((call) => call.at)) - Math.min(...asked.map((call) => call.at));
  assert.ok(spread <= 50, `the services were asked ${spread} ms apart instead of all at once`);
  await noUnhandledRejection();
});

// ---------------------------------------------------------------------------
// (d) Every service fails.
// ---------------------------------------------------------------------------

test('(d) every IP service fails: fetchIpLocation() rejects with the combined error and the fallback dataset stays', async () => {
  const { net } = reset({
    ip: {
      ipwhois: ok({ ip: PUBLIC_IP, success: false, message: 'Reserved range' }), // the service's own failure flag
      ipinfo: http(429, { error: true }),
      bigdatacloud: ok({ ip: PUBLIC_IP }), // HTTP 200 without coordinates
      freeipapi: netError(),
      geojs: http(403, '<!DOCTYPE html>Just a moment...'),
    },
  });

  await assert.rejects(withDeadline(bundle.fetchIpLocation(), 8000, 'fetchIpLocation() did not settle'), (error) => {
    assert.match(error.message, /^IP location failed \(.+\)$/);
    for (const fragment of [
      'IP lookup (ipwho.is) reported failure',
      'IP lookup (ipinfo.io) HTTP 429',
      'IP lookup (bigdatacloud) returned no coordinates',
      'IP lookup (freeipapi.com)',
      'IP lookup (geojs.io) HTTP 403',
    ]) {
      assert.ok(error.message.includes(fragment), `the combined error lacks "${fragment}": ${error.message}`);
    }
    return true;
  });

  const tracked = trackDatasets();
  await withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'reloadWeather() did not settle');
  assert.deepEqual(storedOrigins(tracked), ['fallback'], 'the fallback dataset must not be replaced');
  assert.equal(bundle.getCachedIpLocation(), null, 'a failed lookup caches nothing');
  await noUnhandledRejection();
});

test(`(d) the all-failed rejection waits for the last service and is bounded by ONE ${SERVICE_BUDGET_MS} ms budget`, async () => {
  const { net } = reset({
    ip: { ipwhois: netError(), ipinfo: netError(), bigdatacloud: netError(), freeipapi: netError(), geojs: hang() },
  });
  const startedAt = Date.now();
  await assert.rejects(withDeadline(bundle.fetchIpLocation(), 8000, 'fetchIpLocation() did not settle'), (error) => {
    assert.match(error.message, /^IP location failed \(.+IP lookup \(geojs\.io\) timed out.+\)$/);
    return true;
  });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 4900 && elapsed < 7000, `rejected after ${elapsed} ms`);
  assert.equal(net.aborts.length, 1, 'the hanging request was cut off by its own timeout');
  await noUnhandledRejection();
});

// ---------------------------------------------------------------------------
// (e) An explicit device fix replaces worse locations.
// ---------------------------------------------------------------------------

test('(e) reloadWithDeviceFix(fix) replaces a fallback and an ip dataset by a device dataset', async () => {
  requiresFlowExport('reloadWithDeviceFix');

  const { net } = reset({ ip: {}, device: TIMEOUT_WITH_LOCATE }); // no IP service answers, so the fallback dataset stays
  await withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'reloadWeather() did not settle');
  assert.equal(currentDataset()?.locationOrigin, 'fallback');

  const fix = await deviceFix();
  const ipAsked = net.ipCalls().length;
  await bundle.reloadWithDeviceFix(fix);
  assert.equal(currentDataset()?.locationOrigin, 'device');
  assert.equal(currentDataset()?.latitude, FIX.latitude);
  assert.equal(currentDataset()?.longitude, FIX.longitude);
  assert.equal(currentDataset()?.locationAccuracyM, FIX.accuracy);
  assert.equal(weatherAt(net, FIX.latitude), 1, 'weather was fetched once, at the fix');
  assert.equal(net.ipCalls().length, ipAsked, 'a device fix consults no IP service');

  // An ip dataset: a later visit that forgot the fix. ...
  bundle.forgetDeviceLocation();
  net.route('ipwhois', ok(BODIES.ipwhois, 100));
  await withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'reloadWeather() did not settle');
  assert.equal(currentDataset()?.locationOrigin, 'ip');

  // ... then a fresh explicit locate, as the HUD performs it: the escalation
  // delivers (and remembers) a fix, reloadWithDeviceFix() loads weather there.
  const again = await deviceFix();
  await bundle.reloadWithDeviceFix(again);
  assert.equal(currentDataset()?.locationOrigin, 'device');
  assert.equal(currentDataset()?.latitude, FIX.latitude);

  // The fix requestDeviceLocation() just remembered now answers every later
  // load without asking the device again.
  const deviceAsks = geolocationCalls.getCurrentPosition + geolocationCalls.watchPosition;
  await bundle.reloadWeatherFromLoader();
  assert.equal(geolocationCalls.getCurrentPosition + geolocationCalls.watchPosition, deviceAsks, 'the device was asked again');
  assert.equal(currentDataset()?.locationOrigin, 'device');
  assert.equal(currentDataset()?.latitude, FIX.latitude);
  await noUnhandledRejection();
});

// ---------------------------------------------------------------------------
// (f) Existing behaviour, guarded: a remembered device fix replays instantly.
// ---------------------------------------------------------------------------

test('(f) a remembered device fix replays instantly on the next load with no geolocation call', async () => {
  const { net } = reset({ ip: { ipwhois: ok(BODIES.ipwhois) }, device: { mode: 'fix', delayMs: 10, fix: FIX } });

  await bundle.reloadWeatherFromLoader();
  assert.equal(currentDataset()?.locationOrigin, 'device');
  assert.equal(currentDataset()?.latitude, FIX.latitude);
  assert.equal(currentDataset()?.locationAccuracyM, FIX.accuracy);
  assert.equal(geolocationCalls.getCurrentPosition, 1, 'the device was asked once');
  assert.equal(net.ipCalls().length, 0, 'no IP service is asked when the device answered');

  const firstDataset = currentDataset();
  const startedAt = Date.now();
  await bundle.reloadWeatherFromLoader();
  const elapsed = Date.now() - startedAt;
  assert.equal(geolocationCalls.getCurrentPosition, 1, 'the next load asked the device again');
  assert.notEqual(currentDataset(), firstDataset, 'the weather was not refetched');
  assert.equal(currentDataset()?.locationOrigin, 'device');
  assert.equal(currentDataset()?.latitude, FIX.latitude);
  assert.equal(weatherAt(net, FIX.latitude), 2, 'both loads fetched weather at the fix');
  assert.ok(elapsed < 500, `the replay took ${elapsed} ms`);
  await noUnhandledRejection();
});

// ---------------------------------------------------------------------------
// (g) A stale result never overwrites a better location.
// ---------------------------------------------------------------------------

test('(g) a stale result never overwrites a better location', async (t) => {
  // The silent geolocation request of the first load is still pending here;
  // an explicit locate still gets a fix.
  const SLOW_TIMEOUT = { mode: 'timeout', delayMs: 150, watch: { delayMs: 10, fix: FIX } };
  const SLOW_IP = { ipwhois: ok(BODIES.ipwhois, 300) };

  await t.test('a device fix stored during the first load keeps the store', async () => {
    requiresFlowExport('reloadWithDeviceFix');
    const { net, geo } = reset({ ip: SLOW_IP, device: SLOW_TIMEOUT });
    const tracked = trackDatasets();
    const first = withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the first load did not settle');
    await waitFor(() => geo.getCurrentPosition === 1, 1000, 'the first load never asked the device');
    const fix = await deviceFix(); // lands while the first load still waits on geolocation
    await bundle.reloadWithDeviceFix(fix);
    const deviceDataset = currentDataset();
    assert.equal(deviceDataset?.locationOrigin, 'device');
    assert.equal(geo.getCurrentPosition, 1, 'the first load is still waiting on its one request');

    await first; // settles ~150 ms in, with a fallback result
    assert.equal(currentDataset(), deviceDataset, 'the first load replaced the device dataset');
    assert.deepEqual(storedOrigins(tracked), ['device'], 'only the device dataset reached the store');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 0, 'the late-apply step ran for the stale load');
    await noUnhandledRejection();
  });

  await t.test('a manual location picked during the first load, with the reload the panel performs', async () => {
    const { net } = reset({ ip: SLOW_IP, device: SLOW_TIMEOUT });
    const first = withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the first load did not settle');
    await settle(20);
    bundle.setManualLocation(LONDON);
    await bundle.reloadWeatherFromLoader();
    const manualDataset = currentDataset();
    assert.equal(manualDataset?.locationOrigin, 'manual');

    await first;
    assert.equal(currentDataset(), manualDataset, 'the first load replaced the manual dataset');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 0, 'the late-apply step ran for the stale load');
    await noUnhandledRejection();
  });

  await t.test('a manual location stored during the first load, without any reload', async () => {
    const { net } = reset({ ip: SLOW_IP, device: SLOW_TIMEOUT });
    const tracked = trackDatasets();
    const first = withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the first load did not settle');
    await settle(20);
    bundle.setManualLocation(LONDON);

    await first;
    assert.deepEqual(tracked.seen, [], 'a fallback result was stored although a manual location now exists');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 0, 'the late-apply step ran for the stale load');
    await noUnhandledRejection();
  });

  await t.test('a stored manual dataset survives an earlier load after the override is cleared again', async () => {
    const { net } = reset({ ip: SLOW_IP, device: SLOW_TIMEOUT });
    const first = withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the first load did not settle');
    await settle(20);
    bundle.setManualLocation(LONDON);
    await bundle.reloadWeatherFromLoader();
    const manualDataset = currentDataset();
    assert.equal(manualDataset?.locationOrigin, 'manual');
    bundle.setManualLocation(null); // "auto" chosen again, before the earlier load settles

    await first;
    assert.equal(currentDataset(), manualDataset, 'the earlier load replaced the manual dataset');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 0, 'the late-apply step ran for the stale load');
    await noUnhandledRejection();
  });

  await t.test('a device dataset from BEFORE the load is still replaced once the permission is withdrawn', async () => {
    requiresFlowExport('reloadWithDeviceFix');
    const { net } = reset({ ip: SLOW_IP, device: TIMEOUT_WITH_LOCATE });
    const fix = await deviceFix();
    await bundle.reloadWithDeviceFix(fix);
    const deviceDataset = currentDataset();
    assert.equal(deviceDataset?.locationOrigin, 'device');

    // What the HUD does when the permission leaves 'granted' (browser-panel.ts):
    // forget the remembered fix. It does not reload; the TTL refresh does.
    permissionState = 'denied';
    bundle.forgetDeviceLocation();
    await withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the refresh did not settle');

    assert.notEqual(currentDataset(), deviceDataset, 'a pre-existing device dataset blocked the refresh forever');
    assert.equal(currentDataset()?.locationOrigin, 'ip', 'the refresh stored its ip result');
    assert.equal(currentDataset()?.locationErrorCode, 1, 'and states that the device permission is denied');
    assert.equal(weatherAt(net, PLACES.ipwhois.latitude), 1);
    await noUnhandledRejection();
  });
});

// ---------------------------------------------------------------------------
// (h)/(i) Deterministic winner inside the grace window.
// ---------------------------------------------------------------------------

// Measured from one network: ipwho.is answered in 0.31–0.51 s and BigDataCloud
// in 0.28–0.55 s, naming different cities for the same public IP. A bare
// "first valid answer wins" would therefore flip between the two from one
// reload to the next, so answers inside the grace window are ranked by
// service priority instead.
const PRIORITY = ['ipwho.is', 'ipinfo.io', 'freeipapi.com', 'get.geojs.io', 'bigdatacloud'];

// `firstAnswerMs` is the delay of the earliest valid answer in the case; the
// race may not settle before that answer's grace window has closed.
for (const [name, routes, expected, firstAnswerMs] of [
  ['BigDataCloud answers first, ipwho.is 150 ms later', { bigdatacloud: ok(BODIES.bigdatacloud, 50), ipwhois: ok(BODIES.ipwhois, 200) }, 'ipwhois', 50],
  ['ipwho.is answers first, BigDataCloud 150 ms later', { ipwhois: ok(BODIES.ipwhois, 50), bigdatacloud: ok(BODIES.bigdatacloud, 200) }, 'ipwhois', 50],
  ['ipinfo.io answers after BigDataCloud', { bigdatacloud: ok(BODIES.bigdatacloud, 20), ipinfo: ok(BODIES.ipinfo, 120) }, 'ipinfo', 20],
  ['freeipapi.com answers after get.geojs.io', { geojs: ok(BODIES.geojs, 20), freeipapi: ok(BODIES.freeipapi, 120) }, 'freeipapi', 20],
]) {
  test(`(h) inside the grace window the higher-priority service wins — ${name}`, async () => {
    reset({ ip: routes });
    const startedAt = Date.now();
    const found = await withDeadline(bundle.fetchIpLocation(), 8000, 'fetchIpLocation() did not settle');
    const elapsed = Date.now() - startedAt;
    assert.deepEqual(place(found), PLACES[expected], 'the winner is decided by priority, not by arrival order');
    assert.ok(elapsed >= firstAnswerMs + GRACE_MS - 10, `resolved after ${elapsed} ms: the ${GRACE_MS} ms grace window must close first`);
    assert.ok(elapsed < 2000, `resolved after ${elapsed} ms`);
    await noUnhandledRejection();
  });
}

test('(h) an answer after the grace window changes neither the winner nor the delay', async () => {
  // First valid answer at 50 ms: the window closes at 450 ms, ipwho.is only answers at 650 ms.
  assert.ok(650 > 50 + GRACE_MS);
  reset({ ip: { bigdatacloud: ok(BODIES.bigdatacloud, 50), ipwhois: ok(BODIES.ipwhois, 650) } });
  const startedAt = Date.now();
  const found = await withDeadline(bundle.fetchIpLocation(), 8000, 'fetchIpLocation() did not settle');
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(place(found), PLACES.bigdatacloud, 'a higher-priority answer outside the window does not win');
  assert.ok(elapsed >= 440 && elapsed < 640, `resolved after ${elapsed} ms: the late answer must not be waited for`);
  await noUnhandledRejection();
});

test('(i) a single answering service wins after the grace window, not before the timeout', async () => {
  reset({ ip: { freeipapi: ok(BODIES.freeipapi, 100) } });
  const startedAt = Date.now();
  const found = await withDeadline(bundle.fetchIpLocation(), 8000, 'fetchIpLocation() did not settle');
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(place(found), PLACES.freeipapi);
  assert.ok(elapsed >= 490, `resolved after ${elapsed} ms: the grace window must close first`);
  assert.ok(elapsed < SERVICE_BUDGET_MS / 2, `resolved after ${elapsed} ms: no service was still pending`);
  await noUnhandledRejection();
});

// ---------------------------------------------------------------------------
// (j) The loader system: init() and the TTL refresh share the centralized path.
// ---------------------------------------------------------------------------

test('(j) WeatherLoaderSystem: init() and the TTL refresh in update() both reach the late IP place', async () => {
  requiresFlowExport('loadAndStore');
  const { net } = reset({ ip: { ipwhois: ok(BODIES.ipwhois, 100) } });
  const tracked = trackDatasets();

  const system = new bundle.WeatherLoaderSystem(world(), null, 1);
  system.init();
  const booted = await waitFor(
    () => tracked.seen.find((item) => item.locationOrigin === 'ip'),
    1500,
    'init() never applied the IP place',
  );
  assert.equal(booted.latitude, PLACES.ipwhois.latitude);
  assert.deepEqual(storedOrigins(tracked), ['fallback', 'ip']);

  // Fresh dataset: update() fetches nothing.
  const bootCalls = net.weatherCalls().length;
  system.update(0.016, 100);
  system.update(0.016, 160);
  assert.equal(net.weatherCalls().length, bootCalls, 'update() refetched a fresh dataset');

  // 16 minutes later the TTL has expired: update() refreshes once, through
  // the same path. The IP place that init() cached now answers the silent
  // device request's failure directly, so the refresh stores one ip dataset.
  Date.now = () => realNow() + 16 * 60_000;
  try {
    system.update(0.016, 231);
    system.update(0.016, 232); // still loading: must not start a second refresh
    await waitFor(() => tracked.seen.length >= 3, 1500, 'the TTL refresh did not reload');
    assert.deepEqual(storedOrigins(tracked), ['fallback', 'ip', 'ip']);
    assert.equal(net.weatherCalls().length, bootCalls + 1, 'exactly one refresh: at the IP place');
  } finally {
    Date.now = realNow;
  }

  assert.equal(bundle.reloadWeatherFromFlow, bundle.reloadWeatherFromLoader, 'weather-loader.ts must re-export the centralized reloadWeather');
  await noUnhandledRejection();
});

// ---------------------------------------------------------------------------
// (k) The cache keeps the NEXT page load instant (and stays fresh).
// ---------------------------------------------------------------------------

test('(k) a cached IP place serves the next load at once, and that load refreshes the cache once', async () => {
  const { net } = reset({ ip: { ipwhois: ok(BODIES.ipwhois, 100) } });
  await withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the first load did not settle');
  // The lookup may finish after the load's own promise: wait for its cache entry.
  const cached = await waitFor(() => bundle.getCachedIpLocation(), 1500, 'the first visit did not cache the IP place');
  assert.equal(cached.latitude, PLACES.ipwhois.latitude);

  const tracked = trackDatasets();
  const loggedBefore = net.calls.length;
  await withDeadline(bundle.reloadWeatherFromLoader(), 6000, 'the next load did not settle');
  assert.deepEqual(storedOrigins(tracked), ['ip'], 'the next load stores the IP place directly: nothing to apply late');
  assert.equal(currentDataset()?.latitude, cached.latitude);
  assert.equal(weatherAt(net, FALLBACK.latitude, loggedBefore), 0, 'no weather was fetched for the fixed point');
  assert.deepEqual(
    net.ipCounts(loggedBefore),
    {
      'api.bigdatacloud.net': 1,
      'freeipapi.com': 1,
      'get.geojs.io': 1,
      'ipinfo.io': 1,
      'ipwho.is': 1,
    },
    'one race on the next load: the background refresh for the load after it',
  );
  assert.ok(bundle.getCachedIpLocation().at >= cached.at, 'the cache entry was rewritten');
  await noUnhandledRejection();
});
