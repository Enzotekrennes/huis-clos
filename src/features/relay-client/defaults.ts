/**
 * Browser defaults of the relay client: the room URL on the current origin,
 * the real WebSocket, the system clock, the health check sent with `fetch`,
 * and the browser events that wake a paused client up.
 *
 * Exposes `relayUrl`, `openBrowserSocket`, `systemClock`,
 * `browserHealthFetch`, `browserWakeSource` and `createRelayClient`, which
 * fills in whatever the caller did not inject. The client itself
 * (`relay-client.ts`) depends on none of these.
 */
import { relayHealthUrl } from './health.ts';
import { RelayClient } from './relay-client.ts';
import type {
  RelayClientOptions,
  RelayClock,
  RelayHealthFetch,
  RelaySocket,
  RelaySocketHandlers,
  RelayWakeSource,
} from './types.ts';

/**
 * Builds the WebSocket URL of a room on the origin that serves the page.
 *
 * @param roomId - Room identifier.
 * @param origin - Origin of the page; `window.location` fits.
 * @param origin.protocol - `http:` or `https:`.
 * @param origin.host - Host name, with the port when there is one.
 * @returns `wss://<host>/ws/<roomId>` for an HTTPS page, `ws://…` otherwise.
 */
export function relayUrl(roomId: string, origin: { protocol: string; host: string }): string {
  const scheme = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${origin.host}/ws/${roomId}`;
}

/**
 * Opens a browser WebSocket and wires it to the client's handlers.
 *
 * The `error` event is not forwarded: a browser always follows it with
 * `close`, which is what the client reacts to.
 *
 * @param url - WebSocket URL of the room.
 * @param handlers - Callbacks of the client.
 * @returns The socket, still connecting.
 * @throws {DOMException} When the URL is not a valid WebSocket URL.
 * @remarks Opens a network connection.
 */
export function openBrowserSocket(url: string, handlers: RelaySocketHandlers): RelaySocket {
  const socket = new WebSocket(url);
  socket.addEventListener('open', () => {
    handlers.onOpen();
  });
  socket.addEventListener('message', (event: MessageEvent<unknown>) => {
    handlers.onMessage(event.data);
  });
  socket.addEventListener('close', (event) => {
    handlers.onClose(event.code);
  });
  return socket;
}

/** Clock backed by `Date.now` and `setTimeout`. */
export const systemClock: RelayClock = {
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    return () => {
      clearTimeout(handle);
    };
  },
};

/**
 * Builds the health check of a relay, sent with the browser's `fetch`.
 *
 * @param url - WebSocket URL of the room; the check goes to the same host
 *   (see `relayHealthUrl`).
 * @returns A function that sends `GET /api/health`, bypassing the HTTP
 *   cache, and resolves with the response whatever its status. It rejects
 *   when the request fails or is aborted, and throws when `url` is not a
 *   valid URL; the client reads both as a check that got no answer.
 * @remarks Each call of the returned function sends one HTTP request.
 */
export function browserHealthFetch(url: string): RelayHealthFetch {
  return (signal) => fetch(relayHealthUrl(url), { signal, cache: 'no-store' });
}

/**
 * Wake-up signals of a browser tab: the tab comes back to the foreground
 * (`visibilitychange` to `visible`) or the device gets its network back
 * (`online`).
 *
 * @param listener - Called on each such signal.
 * @returns A function that removes the two event listeners. Outside a
 *   browser nothing is listened to and the function does nothing.
 * @remarks Adds listeners on `document` and `window`.
 */
export const browserWakeSource: RelayWakeSource = (listener) => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => undefined;
  }
  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') {
      listener();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', listener);
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('online', listener);
  };
};

/**
 * Creates a relay client for a room, idle until `connect()` is called.
 *
 * @param options - Room, pseudo, signature and registration functions.
 *   Optional `url` (defaults to `/ws/<roomId>` on the current origin, `ws` or
 *   `wss` after the page's protocol), `createSocket` (defaults to the browser
 *   WebSocket), `clock` (system clock), `random` (`Math.random`),
 *   `wakeSource` (`browserWakeSource`) and `fetchHealth`. The health check
 *   defaults to `browserHealthFetch` on the host of `url`, but only when
 *   `createSocket` is not injected: a caller that replaces the socket
 *   replaces the network, and must inject the health check along with it or
 *   do without a diagnosis. This keeps a client wired to a simulated relay
 *   from sending a real HTTP request.
 * @returns The client.
 */
export function createRelayClient(options: RelayClientOptions): RelayClient {
  const url = options.url ?? relayUrl(options.roomId, window.location);
  const fetchHealth =
    options.fetchHealth ??
    (options.createSocket === undefined ? browserHealthFetch(url) : undefined);
  return new RelayClient({
    roomId: options.roomId,
    pseudo: options.pseudo,
    sign: options.sign,
    registration: options.registration,
    url,
    createSocket: options.createSocket ?? openBrowserSocket,
    clock: options.clock ?? systemClock,
    random: options.random ?? Math.random,
    wakeSource: options.wakeSource ?? browserWakeSource,
    ...(fetchHealth === undefined ? {} : { fetchHealth }),
  });
}
