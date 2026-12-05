/**
 * Loads weather at startup and keeps it fresh through the one location flow
 * (location-flow.ts): the bounded background refresh (at most one load per TTL
 * window) and the Reload action both go through loadAndStore(), so a late IP
 * place reaches the store on every path. Everything else reads the store;
 * scrubbing never fetches.
 */

import { createSystem } from '@iwsdk/core';
import { REFRESH_TTL_MS } from '../weather-data.js';
import { loadAndStore } from '../location-flow.js';
import { weatherStore } from '../weather-state.js';

/** Seconds between staleness checks in update(). */
const STALE_CHECK_S = 30;

/**
 * Both panels import the Reload action from here. The implementation lives in
 * the location flow so that every caller shares that one path.
 */
export { reloadWeather } from '../location-flow.js';

export class WeatherLoaderSystem extends createSystem({}) {
  private loading = false;
  private lastCheckAt = -STALE_CHECK_S;

  init(): void {
    weatherStore.setStatus({ kind: 'loading', label: 'Loading weather' });
    this.loading = true;
    // loadAndStore() stores the first dataset before it waits for a late IP
    // answer, and settles once that answer is applied or has failed. The
    // dataset and the non-ready status are handled inside it.
    void loadAndStore().finally(() => {
      this.loading = false;
    });
  }

  update(_delta: number, time: number): void {
    if (this.loading || time - this.lastCheckAt < STALE_CHECK_S) return;
    this.lastCheckAt = time;
    const dataset = weatherStore.state.peek().dataset;
    // Bounded refresh: at most one load per TTL window, once the dataset is
    // stale. The staleness check above has already decided that it is not
    // reusable, so no `previous` dataset is handed down.
    if (dataset == null || Date.now() - dataset.fetchedAt < REFRESH_TTL_MS) return;
    this.loading = true;
    void loadAndStore().finally(() => {
      this.loading = false;
    });
  }
}
