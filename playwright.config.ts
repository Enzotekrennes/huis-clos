/**
 * End-to-end test configuration.
 *
 * Builds the production bundle and serves it with `vite preview`, which also
 * runs the built Worker in the local Workers runtime: the specs exercise the
 * page and the relay on one origin, as deployed. Only Chromium is installed
 * and run.
 */
import { defineConfig, devices } from '@playwright/test';

/**
 * Port of the preview server, 4173 unless `E2E_PORT` says otherwise: another
 * program may already listen on 4173, and the specs must never run against it.
 */
const PREVIEW_PORT = Number(process.env.E2E_PORT ?? 4173);

/** Root of the app served by the preview server. */
const BASE_URL = `http://localhost:${String(PREVIEW_PORT)}/`;

export default defineConfig({
  testDir: './e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: BASE_URL,
    // French is the default language of the interface.
    locale: 'fr-FR',
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npm run preview -- --port ${String(PREVIEW_PORT)} --strictPort`,
    url: BASE_URL,
    // The rooms of a run stay in memory (see `vite.config.ts`).
    env: { HUIS_CLOS_EPHEMERAL_RELAY: '1' },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
