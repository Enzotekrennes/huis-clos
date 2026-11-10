/**
 * Worker entry point: routes the HTTP requests that reach the Worker.
 *
 * Only `/api/*` and `/ws/*` get here (`run_worker_first` in `wrangler.jsonc`);
 * every other path is served as a static asset without invoking this code.
 * Exposes the `fetch` handler and re-exports the `RoomRelay` Durable Object
 * class, which the runtime looks up on this module. The relay protocol itself
 * lives in `room-relay.ts`; this file only filters and forwards upgrades.
 */
import { ROOM_ID_PATTERN } from '../src/shared/limits.ts';

export { RoomRelay } from './room-relay.ts';

/** Path of the health check the client calls when the relay cannot be reached. */
const HEALTH_PATH = '/api/health';

/** Prefix of the WebSocket endpoint of a room (`/ws/<roomId>`). */
const WEBSOCKET_PATH_PREFIX = '/ws/';

/**
 * Host names of a local development server. A page and a relay that both run
 * on the developer's machine may sit on different ports or schemes behind the
 * dev server, so they are compared by host name only. Never matches in
 * production, where the Worker is not served from a loopback host.
 */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Answers the health check.
 *
 * @param request - Request whose path is `HEALTH_PATH`.
 * @returns 200 with the JSON body `{ "status": "ok" }` for a GET, 405 with an
 *   `Allow` header for any other method.
 */
function handleHealth(request: Request): Response {
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }
  return Response.json({ status: 'ok' });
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
 *   a WebSocket upgrade, 403 for a missing or foreign `Origin`.
 */
function handleWebSocket(request: Request, env: Env): Response | Promise<Response> {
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
  return env.ROOM_RELAY.getByName(roomId).fetch(request);
}

export default {
  /**
   * Dispatches a request by path.
   *
   * @param request - Incoming HTTP request.
   * @param env - Worker bindings.
   * @returns The health check response, the WebSocket endpoint response (see
   *   `handleWebSocket`), 404 for any other path.
   */
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === HEALTH_PATH) {
      return handleHealth(request);
    }
    if (pathname.startsWith(WEBSOCKET_PATH_PREFIX)) {
      return handleWebSocket(request, env);
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
