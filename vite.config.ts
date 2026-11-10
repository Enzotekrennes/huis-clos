/**
 * Build, dev-server and preview configuration.
 *
 * The React single-page app and the Cloudflare Worker are built together: the
 * Cloudflare plugin reads `wrangler.jsonc` and runs the Worker and its Durable
 * Object in the local Workers runtime during `vite dev` and `vite preview`, on
 * the same origin as the page. Unit tests have their own `vitest.config.ts`.
 */
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), cloudflare()],
});
