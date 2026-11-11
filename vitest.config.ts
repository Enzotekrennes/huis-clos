/**
 * Unit-test configuration, in two projects that need different runtimes.
 *
 * `app` runs the specs of `src/` in jsdom. `worker` runs the specs of
 * `worker/` inside the local Workers runtime, configured from
 * `wrangler.jsonc`, so bindings and Durable Objects behave as in production.
 * End-to-end specs in `e2e/` belong to Playwright.
 */
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Timeout of a test or a hook of the `worker` project, in milliseconds.
 *
 * The Worker's modules are loaded into the Workers runtime on demand: in a
 * test file, the first call that reaches the Worker waits for that load, and
 * the wait is charged to the test or hook making the call. This cold start
 * grows with the number of test files in the project and, above all, with
 * how busy the machine is. Measured on a 16-core machine on 2026-11-11 with
 * five test files: about 2.5 s when the project runs alone, 3 to 4.5 s within
 * the full suite, 9 to 11.5 s with three runs of the project at once, and
 * 21.5 s while a full suite runs alongside. Vitest's default of 5 s per test
 * was therefore exceeded now and then, and its default of 10 s per hook would
 * be as well if a hook made that first call. One minute is close to three
 * times the slowest cold start measured.
 */
const WORKER_COLD_START_TIMEOUT_MS = 60_000;

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [react()],
        test: {
          name: 'app',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}'],
          setupFiles: ['./src/test/setup.ts'],
        },
      },
      {
        plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
        test: {
          name: 'worker',
          include: ['worker/**/*.test.ts'],
          testTimeout: WORKER_COLD_START_TIMEOUT_MS,
          hookTimeout: WORKER_COLD_START_TIMEOUT_MS,
        },
      },
    ],
  },
});
