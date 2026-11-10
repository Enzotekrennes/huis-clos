/**
 * Worker entry point: routes the HTTP requests that reach the Worker.
 *
 * Only `/api/*` and `/ws/*` get here (`run_worker_first` in `wrangler.jsonc`);
 * every other path is served as a static asset without invoking this code.
 * Exposes the `fetch` handler and re-exports the `RoomRelay` Durable Object
 * class, which the runtime looks up on this module.
 */
export { RoomRelay } from './room-relay.ts';

/** Path of the health check the client calls when the relay cannot be reached. */
const HEALTH_PATH = '/api/health';

/** Prefix of the WebSocket endpoint of a room (`/ws/<roomId>`). */
const WEBSOCKET_PATH_PREFIX = '/ws/';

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

export default {
  /**
   * Dispatches a request by path.
   *
   * @param request - Incoming HTTP request.
   * @returns The health check response, 501 for the WebSocket endpoint (the
   *   relay is not implemented yet), 404 for any other path.
   */
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === HEALTH_PATH) {
      return handleHealth(request);
    }
    if (pathname.startsWith(WEBSOCKET_PATH_PREFIX)) {
      return new Response('Not implemented', { status: 501 });
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
