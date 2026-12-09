/**
 * Production end-to-end suite of QUIET//HOURS.
 *
 * Runs against the already built `dist/`, never the Vite dev server: the
 * dependency-free `test/serve-dist.mjs` mounts it under the GitHub Pages
 * publish prefix, exactly where the experience is published. Build first:
 *
 *   npm run build && npm run test:e2e
 */
import { defineConfig } from '@playwright/test';

/** Publish prefix of this experience on GitHub Pages. */
const PREFIX = '/xr-experiments/iwsdk/quiet-hours/';
/** A second copy of the suite running next to another one needs its own port. */
const PORT = process.env.QUIET_HOURS_E2E_PORT ?? 4175;
const ORIGIN = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './test/e2e',
  // Files run in parallel, the tests of one file in order: sessions depend on
  // real simulation time, so one heavy WebGL page per worker at a time.
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  retries: 1,
  failOnFlakyTests: true,
  reporter: [['list']],
  use: {
    baseURL: `${ORIGIN}${PREFIX}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
    // The suite reads the DOM, not pixels: half render density keeps software
    // WebGL, the only kind on a machine without a GPU, from starving input.
    deviceScaleFactor: 0.5,
  },
  webServer: {
    command: `node test/serve-dist.mjs --port ${PORT} --prefix ${PREFIX}`,
    url: `${ORIGIN}${PREFIX}`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  projects: [
    { name: 'desktop-1366', use: { viewport: { width: 1366, height: 768 } } },
    {
      name: 'desktop-1024',
      use: { viewport: { width: 1024, height: 768 } },
      testMatch: /(start|session|a11y-basics)\.spec\.ts/,
    },
    {
      // Mobile shows the start UI only; mobile VR is not promised.
      name: 'mobile-start',
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
      testMatch: /start\.spec\.ts/,
    },
  ],
});
