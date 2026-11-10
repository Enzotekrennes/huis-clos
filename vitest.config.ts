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
        },
      },
    ],
  },
});
