/**
 * Location flow for WEATHER//ROOM: the one path every caller takes from "load
 * the weather" to "the store holds it, at the best location known".
 *
 * Why it exists. A load resolves its location once: manual override, else a
 * remembered device fix, else a device fix, else a cached IP place, else the
 * fixed point (weather-data.ts). On a headset the silent device request can
 * end in nothing, so the first dataset names the fixed point although an IP
 * place arrives moments later. That answer used to be cached for the NEXT page
 * load only and never reached the current one. This module stores the first
 * dataset at once (the room must not stay empty while the lookup runs), then
 * waits a bounded time for the late IP answer and, if nothing better happened
 * meanwhile, loads again at the IP place and stores that.
 *
 * Two rules hold for every caller:
 * - A manual location is sacred for the automatic chain. A late IP answer
 *   never replaces a `manual` dataset, and nothing of the automatic chain is
 *   stored while a manual location exists. Clearing the override after an
 *   explicit "Locate me" stays the caller's decision.
 * - A stale result never overwrites a better location. A `device` or `manual`
 *   result may always be stored. An `ip` or `fallback` result is stored neither
 *   over a `device`/`manual` dataset that reached the store after this call
 *   began (one that arrived while this load was in flight, e.g. a device fix
 *   the HUD stored through reloadWithDeviceFix()) nor while a manual location
 *   exists now; the late-apply step is skipped in that case as well. A device
 *   dataset from before the call is still replaced, so the refresh after a
 *   permission withdrawal can state the ip/fallback place honestly instead of
 *   never refreshing again.
 *
 * Framework-neutral: no IWSDK, no three, no DOM.
 */

import {
  getManualLocation,
  loadWeather,
  type GeolocationResult,
  type LoadWeatherOptions,
  type WeatherDataset,
  type WeatherFetchOutcome,
} from './weather-data.js';
import { latestIpLocationLookup, lookupIpLocation, type IpLocation } from './providers.js';
import { weatherStore } from './weather-state.js';

/** Same handling the loader always applied: `setDataset` marks ready, a non-ready status overwrites it. */
const store = ({ dataset, status }: WeatherFetchOutcome): void => {
  weatherStore.setDataset(dataset);
  if (status.kind !== 'ready') weatherStore.setStatus(status);
};

const storedDataset = (): WeatherDataset | null => weatherStore.state.peek().dataset;

/**
 * Counts the changes of the store's dataset object, synchronously inside
 * weatherStore.setDataset. It orders events exactly where timestamps cannot:
 * a fix stored in the same millisecond a later load begins is still later than
 * that load's start, and Date.now() cannot tell those two apart.
 */
const storeGeneration = (() => {
  let generation = 0;
  let seen: WeatherDataset | null = weatherStore.state.peek().dataset;
  void weatherStore.state.subscribe((state) => {
    if (state.dataset !== seen) {
      seen = state.dataset;
      generation += 1;
    }
  });
  return (): number => generation;
})();

/**
 * Whether this call's result may replace what the store holds now (see the
 * module comment). `generationAtStart` is the store generation when this call
 * began, so a better dataset that reached the store since then is recognised.
 */
function mayStore(dataset: WeatherDataset, generationAtStart: number): boolean {
  if (dataset.locationOrigin === 'device' || dataset.locationOrigin === 'manual') return true;
  if (getManualLocation() != null) return false;
  const stored = storedDataset();
  if (stored == null) return true;
  const better = stored.locationOrigin === 'device' || stored.locationOrigin === 'manual';
  return !(better && storeGeneration() !== generationAtStart);
}

/** The fallback dataset must still be the stored one, with no manual override. */
const stillCurrent = (fallbackDataset: WeatherDataset): boolean =>
  storedDataset() === fallbackDataset && getManualLocation() == null;

/** A fresh IP answer as the pre-resolved location loadWeather() takes over. */
const toIpResult = (found: IpLocation, errorCode: number | undefined): GeolocationResult => ({
  latitude: found.latitude,
  longitude: found.longitude,
  // Same wording as the cached-IP branch of resolveLocation(): the DOM HUD
  // extracts the place with /^IP-based location \((.*)\)$/.
  label: found.place === '' ? 'IP-based location' : `IP-based location (${found.place})`,
  origin: 'ip',
  fallback: true,
  utcOffsetMin: found.utcOffsetMin,
  // The device error behind the fixed point stays stated on the IP dataset.
  errorCode,
});

/**
 * Stores the IP place for the load that produced `fallbackDataset`, when the
 * IP answer arrives and nothing better happened meanwhile. Bounded: it joins
 * the race loadWeather() already fired for this load, which settles within the
 * services' own budget; it starts one only if none ever ran. Never throws and
 * never rejects — a failed lookup simply leaves the fallback dataset in place.
 */
async function applyLateIpLocation(fallbackDataset: WeatherDataset): Promise<void> {
  if (fallbackDataset.locationOrigin !== 'fallback' || getManualLocation() != null) return;
  const found = await (latestIpLocationLookup() ?? lookupIpLocation());
  // Checked before and after the second weather fetch: a manual pick or a
  // device fix that lands in between is the newer answer and keeps the store.
  if (found == null || !stillCurrent(fallbackDataset)) return;
  const next = await loadWeather(undefined, {
    force: true,
    location: toIpResult(found, fallbackDataset.locationErrorCode),
  });
  if (stillCurrent(fallbackDataset)) store(next);
}

/**
 * Loads, stores, and lets a better location that arrives late replace the
 * first result. Resolves with the outcome of the requested load; by then the
 * store may already hold the IP replacement, so read the store for the
 * dataset currently shown. The first dataset is stored before the IP wait
 * starts. Never rejects unless loadWeather() itself does.
 */
export async function loadAndStore(options?: LoadWeatherOptions): Promise<WeatherFetchOutcome> {
  const generationAtStart = storeGeneration();
  const outcome = await loadWeather(undefined, options);
  // A better location arrived while this load was in flight: keep it, and do
  // not run the late-apply step for a result that was not even stored.
  if (!mayStore(outcome.dataset, generationAtStart)) return outcome;
  store(outcome);
  // A location the caller supplied is the caller's decision; nothing is applied over it.
  if (options?.location == null) await applyLateIpLocation(outcome.dataset);
  return outcome;
}

/**
 * The Reload action of both panels, through the centralized path. No
 * `previous` argument: loadWeather() always refetches without one.
 */
export async function reloadWeather(): Promise<void> {
  weatherStore.setStatus({ kind: 'loading', label: 'Reloading weather' });
  await loadAndStore();
}

/**
 * Loads at a device fix (the explicit "Locate me", or the pre-XR fix that
 * arrives after the first load) and stores it. A device result is always
 * stored.
 */
export async function reloadWithDeviceFix(fix: GeolocationResult): Promise<void> {
  await loadAndStore({ force: true, location: fix });
}
