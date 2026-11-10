/**
 * Browser defaults of the relay client: the room URL on the current origin,
 * the real WebSocket, and the system clock.
 *
 * Exposes `relayUrl`, `openBrowserSocket`, `systemClock` and
 * `createRelayClient`, which fills in whatever the caller did not inject.
 * The client itself (`relay-client.ts`) depends on none of these.
 */
import { RelayClient } from './relay-client.ts';
import type { RelayClientOptions, RelayClock, RelaySocket, RelaySocketHandlers } from './types.ts';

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
 * Creates a relay client for a room, idle until `connect()` is called.
 *
 * @param options - Room, pseudo, signature and registration functions.
 *   Optional `url` (defaults to `/ws/<roomId>` on the current origin, `ws` or
 *   `wss` after the page's protocol), `createSocket` (defaults to the browser
 *   WebSocket), `clock` (system clock) and `random` (`Math.random`).
 * @returns The client.
 */
export function createRelayClient(options: RelayClientOptions): RelayClient {
  return new RelayClient({
    roomId: options.roomId,
    pseudo: options.pseudo,
    sign: options.sign,
    registration: options.registration,
    url: options.url ?? relayUrl(options.roomId, window.location),
    createSocket: options.createSocket ?? openBrowserSocket,
    clock: options.clock ?? systemClock,
    random: options.random ?? Math.random,
  });
}
