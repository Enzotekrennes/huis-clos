/**
 * Security headers of the deployment: the Content Security Policy of the
 * page and the response headers that go with it.
 *
 * Exposes the policy as a list of directives, its serialised form, and the
 * full set of headers. Three places apply them, and all three read this file
 * or are checked against it:
 * - the Worker, on every response it builds (`worker/index.ts`);
 * - `public/_headers`, which the hosting platform applies to the static
 *   files, the page included; a test keeps that file identical to
 *   `SECURITY_HEADERS`;
 * - the development server (`vite.config.ts`), which relaxes two directives
 *   for hot reloading, in development only.
 *
 * Constants and one pure function: nothing here reads a request.
 *
 * @packageDocumentation
 */

/** One directive of a Content Security Policy: its name, then its sources. */
export type ContentSecurityPolicyDirective = readonly [name: string, ...sources: string[]];

/**
 * Content Security Policy of the page, one directive per entry.
 *
 * Everything is refused, then the strict minimum is allowed back. No
 * directive carries `'unsafe-inline'` or `'unsafe-eval'`: the built page has
 * no inline script and no inline style, and nothing evaluates text as code.
 */
export const CONTENT_SECURITY_POLICY_DIRECTIVES: readonly ContentSecurityPolicyDirective[] = [
  // Whatever is not listed below is refused: frames, objects, media, workers,
  // manifests, and any kind of resource a future browser adds.
  ['default-src', "'none'"],
  // The bundle Vite emits under `/assets`, and nothing else: no inline
  // script, no `eval`, no other origin.
  ['script-src', "'self'"],
  // The stylesheet Vite emits. No inline `<style>` and no `style` attribute
  // in markup; styles React sets through the DOM are not concerned.
  ['style-src', "'self'"],
  // The interface fonts, bundled and served from `/assets`.
  ['font-src', "'self'"],
  // The room WebSocket (`/ws/<roomId>`) and the health check (`/api/health`),
  // both on the page's own origin. `'self'` covers `ws:` and `wss:` on the
  // same host and port.
  ['connect-src', "'self'"],
  // The page displays no image; this only lets the browser ask for the
  // origin's own favicon instead of reporting a violation on every load.
  ['img-src', "'self'"],
  // The page is never displayed inside a frame, whatever the embedding site.
  ['frame-ancestors', "'none'"],
  // No `<base>` element can redirect the relative URLs of the page.
  ['base-uri', "'none'"],
  // No form posts anywhere: the forms of the page are handled by script.
  ['form-action', "'none'"],
];

/**
 * Serialises a list of directives into the value of a
 * `Content-Security-Policy` header.
 *
 * @param directives - Directives in the order they should appear; each one a
 *   name followed by at least one source.
 * @returns The directives joined as `name source source; name source`.
 */
export function serializeContentSecurityPolicy(
  directives: readonly ContentSecurityPolicyDirective[],
): string {
  return directives.map((directive) => directive.join(' ')).join('; ');
}

/** Value of the `Content-Security-Policy` header of the deployment. */
export const CONTENT_SECURITY_POLICY = serializeContentSecurityPolicy(
  CONTENT_SECURITY_POLICY_DIRECTIVES,
);

/**
 * Browser features the page never uses, each one switched off for the page
 * and for anything it could embed. The clipboard is left alone: the page
 * copies the room link. Only features current browsers recognise are listed,
 * since an unknown name is reported as an error in the console.
 */
const DENIED_BROWSER_FEATURES = [
  'accelerometer',
  'camera',
  'display-capture',
  'geolocation',
  'gyroscope',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'usb',
] as const;

/**
 * Security headers of every response of the deployment, by header name.
 *
 * - `Content-Security-Policy`: see `CONTENT_SECURITY_POLICY_DIRECTIVES`.
 * - `Referrer-Policy: no-referrer`: the room link (`/r/<roomId>`) is what
 *   gives access to a room, so the address of the page is never sent to
 *   another site, nor to this one, in a `Referer` header.
 * - `X-Content-Type-Options: nosniff`: a response is only ever used as the
 *   type it declares, so a text answer cannot be run as a script.
 * - `Permissions-Policy`: switches off the features of
 *   `DENIED_BROWSER_FEATURES`.
 * - `Cross-Origin-Opener-Policy: same-origin`: a page of another origin that
 *   opens this one, or is opened by it, gets no handle on its window.
 * - `Cross-Origin-Resource-Policy: same-origin`: a page of another origin
 *   cannot load a response of this one as a script, an image or any other
 *   subresource, so nothing served here ends up in a foreign page's process.
 *   Nothing is meant to be embedded elsewhere: the page, its files and the
 *   health check are only ever read by this origin.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': DENIED_BROWSER_FEATURES.map((feature) => `${feature}=()`).join(', '),
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
