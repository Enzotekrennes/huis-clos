/**
 * Build-time settings of the page, read from Vite's `import.meta.env` and
 * validated once, when this module loads.
 *
 * Exposes `ENV`. One setting so far: `VITE_CONTACT_URL`, the address where a
 * visitor can reach the author of the demo, shown on the "Data and privacy"
 * page (rule in `src/contact-url.ts`). It is optional here: a local build or
 * a test run has none, and the page then leaves the contact line out. The
 * build already refuses an invalid value (`vite.config.ts`) and the
 * deployment check refuses a missing one (`scripts/check-deploy-env.ts`);
 * this module checks again, so a page never shows a broken link. Like every
 * `VITE_*` setting, the value is written into the public bundle: never put a
 * secret in it.
 */
import { parseContactUrl } from './contact-url.ts';

/** Validated build settings of the page. */
export const ENV = {
  /** Where to reach the author of the demo; `null` when the build has none. */
  contactUrl: parseContactUrl(import.meta.env.VITE_CONTACT_URL),
} as const;
