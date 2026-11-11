/**
 * Worker entry point: routes the HTTP requests that reach the Worker.
 *
 * Only `/api/*` and `/ws/*` get here (`run_worker_first` in `wrangler.jsonc`);
 * every other path is served as a static asset without invoking this code.
 * Exposes the `fetch` handler and re-exports the `RoomRelay` Durable Object
 * class, which the runtime looks up on this module. The relay protocol itself
 * lives in `room-relay.ts`; this file only filters and forwards upgrades, and
 * answers the health check.
 *
 * When the relay cannot be called, both routes answer with the body of the
 * health check (`src/shared/health.ts`): `quota-exceeded` when the failure is
 * recognised as an exhausted free daily quota, `unavailable` otherwise. No
 * error message, stack or identifier ever leaves the Worker.
 *
 * Every response built here or by the relay carries the security headers of
 * the deployment (`src/shared/security-headers.ts`), refusals included. The
 * static files get the same headers from `public/_headers`, which does not
 * apply to the responses of a Worker.
 *
 * Not handled here, because this code does not run then: the account's daily
 * limit of Worker requests. Cloudflare answers those requests itself, with
 * its error page 1027, which the client recognises on its own.
 *
 * Its first import configures the validation library, before any module
 * that builds a schema is loaded (see `src/shared/zod-config.ts`).
 */
// Keep first: it must run before every other module of the Worker.
import '../src/shared/zod-config.ts';

import { HEALTH_PATH, nextQuotaResetAt, type RelayHealth } from '../src/shared/health.ts';
import { ROOM_ID_PATTERN } from '../src/shared/limits.ts';
import { SECURITY_HEADERS } from '../src/shared/security-headers.ts';
import { isQuotaError } from './quota.ts';

export { RoomRelay } from './room-relay.ts';

/** Prefix of the WebSocket endpoint of a room (`/ws/<roomId>`). */
const WEBSOCKET_PATH_PREFIX = '/ws/';

/**
 * Name of the relay instance the health check calls. It cannot be a room: a
 * room identifier is 22 base64url characters (`ROOM_ID_PATTERN`) and this
 * name is not, so no `/ws/<roomId>` request ever reaches this instance. It
 * holds the empty tables every relay instance creates, and nothing else.
 */
const HEALTH_PROBE_NAME = 'health-probe';

/**
 * URL of the request the health check sends to the probe instance. Only the
 * instance name routes the call; the relay answers any request that is not a
 * WebSocket upgrade with 426, before reading or writing anything.
 */
const HEALTH_PROBE_URL = 'https://relay.internal/health-probe';

/** Milliseconds in a second, to express `Retry-After` in seconds. */
const MS_PER_SECOND = 1000;

/**
 * Host names of a local development server. A page and a relay that both run
 * on the developer's machine may sit on different ports or schemes behind the
 * dev server, so they are compared by host name only. Never matches in
 * production, where the Worker is not served from a loopback host.
 */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Builds the response that reports the state of the relay.
 *
 * @param status - State to report.
 * @returns 200 for `ok`, 503 otherwise, with the JSON body `{ "status": … }`
 *   of the shared health schema and `Cache-Control: no-store`. A
 *   `quota-exceeded` response also carries `Retry-After`, in seconds until
 *   the next 00:00 UTC, when the free daily quotas start over.
 */
function healthResponse(status: RelayHealth['status']): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (status === 'quota-exceeded') {
    const now = Date.now();
    headers.set('Retry-After', String(Math.ceil((nextQuotaResetAt(now) - now) / MS_PER_SECOND)));
  }
  return Response.json({ status } satisfies RelayHealth, {
    status: status === 'ok' ? 200 : 503,
    headers,
  });
}

/**
 * Translates a failed call to the relay into a response, and logs it.
 *
 * @param route - Route the call was made for; logged, never sent.
 * @param error - What the call to the Durable Object threw.
 * @returns The `quota-exceeded` response when the error is recognised as an
 *   exhausted free quota (`isQuotaError`), the `unavailable` response
 *   otherwise. Neither carries anything of the error.
 * @remarks Writes one structured log line with the route and the error class
 *   name: no message, room identifier or network address.
 */
function relayFailureResponse(route: 'health' | 'websocket', error: unknown): Response {
  const status = isQuotaError(error) ? 'quota-exceeded' : 'unavailable';
  const level = status === 'quota-exceeded' ? 'warn' : 'error';
  console[level](
    JSON.stringify({
      level,
      event: status === 'quota-exceeded' ? 'quota_exceeded' : 'relay_call_failed',
      route,
      errorName: error instanceof Error ? error.name : 'unknown',
    }),
  );
  return healthResponse(status);
}

/**
 * Answers the health check: tells whether the relay is in service by calling
 * a relay instance that serves no room.
 *
 * @param request - Request whose path is `HEALTH_PATH`.
 * @param env - Worker bindings; uses `ROOM_RELAY`.
 * @returns For a GET, the response of `healthResponse`: `ok` when the probe
 *   instance answered, `quota-exceeded` or `unavailable` when calling it
 *   failed (see `relayFailureResponse`). 405 with an `Allow` header for any
 *   other method.
 * @remarks Costs one Durable Object request of the daily quota, which is why
 *   the client only asks after a failed connection and never in a loop.
 */
async function handleHealth(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }
  try {
    const probe = await env.ROOM_RELAY.getByName(HEALTH_PROBE_NAME).fetch(HEALTH_PROBE_URL);
    // Any answer proves the relay runs; its content does not matter.
    await probe.body?.cancel();
  } catch (error) {
    return relayFailureResponse('health', error);
  }
  return healthResponse('ok');
}

/**
 * Tells whether a WebSocket upgrade comes from a page of this deployment.
 *
 * Browsers always send `Origin` on a WebSocket handshake and scripts cannot
 * forge it, so this stops another site from driving the relay through a
 * visitor's browser. It does not stop a non-browser client, which can send
 * any header: the signed challenge is what protects a pseudo.
 *
 * @param request - Upgrade request.
 * @returns `true` when the `Origin` header equals the origin of the request
 *   URL, or when both are loopback hosts (local development).
 */
function isAllowedOrigin(request: Request): boolean {
  const header = request.headers.get('Origin');
  if (header === null || !URL.canParse(header)) {
    return false;
  }
  const origin = new URL(header);
  const target = new URL(request.url);
  if (origin.origin === target.origin) {
    return true;
  }
  return LOOPBACK_HOSTNAMES.has(origin.hostname) && LOOPBACK_HOSTNAMES.has(target.hostname);
}

/**
 * Validates a WebSocket upgrade and forwards it to the relay of its room.
 *
 * @param request - Request whose path starts with `WEBSOCKET_PATH_PREFIX`.
 * @param env - Worker bindings; uses `ROOM_RELAY`.
 * @returns The relay's `101` response, or 400 for a malformed room
 *   identifier, 405 for a method other than GET, 426 when the request is not
 *   a WebSocket upgrade, 403 for a missing or foreign `Origin`. When calling
 *   the relay fails: 503 with the health body `quota-exceeded` or
 *   `unavailable` (see `relayFailureResponse`) instead of a generic error
 *   page. A browser cannot read that answer on a WebSocket: it asks the
 *   health check, which goes through the same translation.
 */
async function handleWebSocket(request: Request, env: Env): Promise<Response> {
  const roomId = new URL(request.url).pathname.slice(WEBSOCKET_PATH_PREFIX.length);
  if (!ROOM_ID_PATTERN.test(roomId)) {
    return new Response('Invalid room identifier', { status: 400 });
  }
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade', {
      status: 426,
      headers: { Upgrade: 'websocket' },
    });
  }
  if (!isAllowedOrigin(request)) {
    return new Response('Origin not allowed', { status: 403 });
  }
  try {
    return await env.ROOM_RELAY.getByName(roomId).fetch(request);
  } catch (error) {
    return relayFailureResponse('websocket', error);
  }
}

/**
 * Dispatches a request by path.
 *
 * @param request - Incoming HTTP request.
 * @param env - Worker bindings.
 * @returns The health check response (see `handleHealth`), the WebSocket
 *   endpoint response (see `handleWebSocket`), 404 for any other path.
 */
async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === HEALTH_PATH) {
    return handleHealth(request, env);
  }
  if (pathname.startsWith(WEBSOCKET_PATH_PREFIX)) {
    return handleWebSocket(request, env);
  }
  return new Response('Not found', { status: 404 });
}

/**
 * Adds the security headers of the deployment to a response.
 *
 * @param response - Response of a route, built here or by the relay.
 * @returns A response with the same status and body, and every header of
 *   `SECURITY_HEADERS` set, replacing a header of the same name. An accepted
 *   WebSocket upgrade is returned untouched: its headers end the handshake
 *   and no document is read from it.
 */
function withSecurityHeaders(response: Response): Response {
  if (response.webSocket !== null) {
    return response;
  }
  // Copied first: the headers of a response received from the relay are
  // immutable.
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    secured.headers.set(name, value);
  }
  return secured;
}

export default {
  /**
   * Answers a request that reached the Worker.
   *
   * @param request - Incoming HTTP request.
   * @param env - Worker bindings.
   * @returns The response of `route`, with the security headers of the
   *   deployment (see `withSecurityHeaders`).
   */
  async fetch(request, env) {
    return withSecurityHeaders(await route(request, env));
  },
} satisfies ExportedHandler<Env>;
