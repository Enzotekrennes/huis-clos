/**
 * Checks, before a public deployment, that the build settings a deployment
 * requires are there. Run it right before the production build:
 *
 *   npm run check:deploy && npm run build && npx wrangler deploy
 *
 * One setting so far: `VITE_CONTACT_URL`, the contact line of the "Data and
 * privacy" page (GDPR, article 13). A local build and the end-to-end tests
 * build without it; a deployment must not. The value is read as the
 * production build reads it: the environment first, then the `.env` files
 * of the `production` mode.
 *
 * Exits with code 0 and one line when the settings are complete; with code 1
 * and the reason otherwise. Deploys nothing and changes no file.
 */
import process from 'node:process';

import { loadEnv } from 'vite';

import { CONTACT_URL_SETTING, requireContactUrl } from '../src/contact-url.ts';

/** Mode of the production build, whose `.env` files Vite reads. */
const PRODUCTION_MODE = 'production';

try {
  const settings = loadEnv(PRODUCTION_MODE, process.cwd(), 'VITE_');
  const contact = requireContactUrl(settings[CONTACT_URL_SETTING]);
  console.info(`Deployment settings complete: ${CONTACT_URL_SETTING}=${contact}`);
} catch (error) {
  console.error(`Deployment refused. ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
