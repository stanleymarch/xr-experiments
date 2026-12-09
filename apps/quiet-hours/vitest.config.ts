import { defineConfig } from 'vitest/config';

// Unit/integration tests exercise the framework-neutral core only: no IWSDK
// dev plugin, no browser, no network. Browser checks live in Playwright and
// the managed-runtime XR orchestrator.
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
  },
});
