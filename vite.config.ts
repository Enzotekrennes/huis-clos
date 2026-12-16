/**
 * Build, dev-server and preview configuration.
 *
 * The React single-page app and the Cloudflare Worker are built together: the
 * Cloudflare plugin reads `wrangler.jsonc` and runs the Worker and its Durable
 * Object in the local Workers runtime during `vite dev` and `vite preview`, on
 * the same origin as the page. Unit tests have their own `vitest.config.ts`.
 *
 * Build settings. `VITE_CONTACT_URL` is checked before anything is built
 * (`contactUrlSetting`): an invalid value stops the build.
 *
 * Security headers. In a build, a preview and a deployment, the static files
 * get them from `public/_headers`, which the Cloudflare plugin only reads
 * then. The development server does not read that file, so a small plugin
 * sets the same headers on its responses, from the same source
 * (`src/shared/security-headers.ts`), with the two exceptions hot reloading
 * needs (see `devSecurityHeaders`).
 */
import { randomBytes } from 'node:crypto';

import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

import { CONTACT_URL_SETTING, parseContactUrl } from './src/contact-url.ts';
import {
  CONTENT_SECURITY_POLICY_DIRECTIVES,
  type ContentSecurityPolicyDirective,
  SECURITY_HEADERS,
  serializeContentSecurityPolicy,
} from './src/shared/security-headers.ts';

/**
 * Environment variable that keeps the local relay in memory when it is `1`,
 * instead of in `.wrangler/state`. Set by `playwright.config.ts`: the
 * end-to-end tests create thousands of rooms, and the local runtime would
 * purge them all, 24 hours later, before answering its first request.
 */
const EPHEMERAL_RELAY_SETTING = 'HUIS_CLOS_EPHEMERAL_RELAY';

/**
 * Directives of the policy that accept the development nonce: the two kinds
 * of inline content the development server adds to the page.
 */
const DEV_NONCE_DIRECTIVES: ReadonlySet<string> = new Set(['script-src', 'style-src']);

/** Number of random bytes in the development nonce (128 bits). */
const DEV_NONCE_BYTES = 16;

/**
 * Builds the Content Security Policy of the development server: the policy
 * of the deployment with the two exceptions hot reloading needs.
 *
 * @param nonce - Nonce Vite puts on the inline elements it adds to the page,
 *   in base64.
 * @returns The value of the `Content-Security-Policy` header: the shipped
 *   directives, with the nonce accepted by `script-src` and `style-src`, and
 *   `worker-src blob:` added.
 */
function devContentSecurityPolicy(nonce: string): string {
  return serializeContentSecurityPolicy([
    ...CONTENT_SECURITY_POLICY_DIRECTIVES.map((directive): ContentSecurityPolicyDirective =>
      DEV_NONCE_DIRECTIVES.has(directive[0]) ? [...directive, `'nonce-${nonce}'`] : directive,
    ),
    ['worker-src', 'blob:'],
  ]);
}

/**
 * Sets the security headers of the deployment on every response of the
 * development server, so the page is developed under the policy it ships
 * with.
 *
 * Two exceptions, which exist in development only:
 * - The development server adds inline content to the page that a build does
 *   not contain: the script that prepares React's hot reloading, and one
 *   `<style>` element per stylesheet, so a style can be replaced without
 *   reloading. Both are refused by `script-src 'self'` and
 *   `style-src 'self'`. Rather than `'unsafe-inline'`, these two directives
 *   accept a nonce, drawn at random each time the server starts, that Vite
 *   puts on the elements it adds (`html.cspNonce`). Inline content written
 *   by hand in a component is still refused, as it is in production.
 * - When the development server restarts, Vite's client waits for it in a
 *   worker it creates from a `blob:` URL, then reloads the page. The shipped
 *   policy allows no worker at all; `worker-src blob:` allows that one.
 *
 * @returns A Vite plugin that only acts on `vite dev`: a build is not
 *   affected, and a preview serves the built files with `public/_headers`.
 * @remarks The headers are set before any other handler runs. A response of
 *   the Worker replaces them with its own, which carry the strict policy.
 */
function devSecurityHeaders(): Plugin {
  const nonce = randomBytes(DEV_NONCE_BYTES).toString('base64');
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': devContentSecurityPolicy(nonce),
  };
  return {
    name: 'huis-clos:dev-security-headers',
    apply: (_config, { command, isPreview }) => command === 'serve' && isPreview !== true,
    config: () => ({ html: { cspNonce: nonce } }),
    configureServer(server) {
      server.middlewares.use((_request, response, next) => {
        for (const [name, value] of Object.entries(headers)) {
          response.setHeader(name, value);
        }
        next();
      });
    },
  };
}

/**
 * Refuses to build (or serve) with an invalid contact address, so that a
 * typing error in `VITE_CONTACT_URL` stops the build instead of the deployed
 * page. Applies the rule of `src/contact-url.ts`, the one the page applies
 * again when it loads; an absent value is accepted (local builds, end-to-end
 * tests), a deployment requires one (`scripts/check-deploy-env.ts`).
 *
 * @returns A Vite plugin that only reads the settings, from the `.env` files
 *   of the mode and from the environment, as Vite does for the page.
 * @throws {Error} From its `config` hook, when the value is set but is not an
 *   `https:` or `mailto:` address; Vite then stops with that message.
 */
function contactUrlSetting(): Plugin {
  return {
    name: 'huis-clos:contact-url-setting',
    config(_config, { mode }) {
      parseContactUrl(loadEnv(mode, process.cwd(), 'VITE_')[CONTACT_URL_SETTING]);
    },
  };
}

export default defineConfig({
  plugins: [
    contactUrlSetting(),
    react(),
    cloudflare({ persistState: process.env[EPHEMERAL_RELAY_SETTING] !== '1' }),
    devSecurityHeaders(),
  ],
});
