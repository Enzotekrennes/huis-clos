/**
 * Tests of the browser defaults: room URL, WebSocket wiring, the health
 * check sent with `fetch`, the browser events that wake a paused client up,
 * and the `createRelayClient` factory. The global `WebSocket` and `fetch`
 * are replaced by stubs, so nothing reaches the network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_RECONNECT_ATTEMPTS } from './constants.ts';
import {
  browserHealthFetch,
  browserWakeSource,
  createRelayClient,
  openBrowserSocket,
  relayUrl,
  systemClock,
} from './defaults.ts';
import type { RelayClient } from './relay-client.ts';
import { FakeRelay, ManualClock } from './testing/fake-relay.ts';

const ROOM_ID = 'AAECAwQFBgcICQoLDA0ODw';

/** Stand-in for the browser WebSocket that records how it is used. */
class StubWebSocket extends EventTarget {
  static readonly instances: StubWebSocket[] = [];
  readonly sent: string[] = [];
  closedWith: [number | undefined, string | undefined] | null = null;

  /**
   * Records the URL and the instance.
   *
   * @param url - URL the adapter asked for.
   */
  constructor(readonly url: string) {
    super();
    StubWebSocket.instances.push(this);
  }

  /**
   * Records a sent message.
   *
   * @param data - Text passed by the adapter.
   */
  send(data: string): void {
    this.sent.push(data);
  }

  /**
   * Records the close request.
   *
   * @param code - Close code.
   * @param reason - Close reason.
   */
  close(code?: number, reason?: string): void {
    this.closedWith = [code, reason];
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  StubWebSocket.instances.length = 0;
});

/**
 * Makes the page visible or hidden, then tells the document.
 *
 * @param state - New visibility of the page.
 */
function setVisibility(state: DocumentVisibilityState): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

/**
 * Fails every connection attempt of a client, without any delay between
 * them, until it stops trying by itself.
 *
 * @param client - Client that was just told to connect.
 * @param relay - Fake relay the client opens its sockets on.
 * @param clock - Clock of the client.
 */
function exhaustAttempts(client: RelayClient, relay: FakeRelay, clock: ManualClock): void {
  for (let failure = 0; failure <= MAX_RECONNECT_ATTEMPTS; failure += 1) {
    relay.lastSocket().drop();
    const state = client.getState();
    if (state.status === 'reconnecting' && state.paused !== true) {
      clock.advance(state.retryInMs);
    }
  }
}

describe('relayUrl', () => {
  it('uses wss on an HTTPS page', () => {
    expect(relayUrl(ROOM_ID, { protocol: 'https:', host: 'huis-clos.example' })).toBe(
      `wss://huis-clos.example/ws/${ROOM_ID}`,
    );
  });

  it('uses ws on an HTTP page and keeps the port', () => {
    expect(relayUrl(ROOM_ID, { protocol: 'http:', host: 'localhost:5173' })).toBe(
      `ws://localhost:5173/ws/${ROOM_ID}`,
    );
  });
});

describe('openBrowserSocket', () => {
  it('forwards open, message and close events, and send and close calls', () => {
    vi.stubGlobal('WebSocket', StubWebSocket);
    const handlers = { onOpen: vi.fn(), onMessage: vi.fn(), onClose: vi.fn() };

    const socket = openBrowserSocket('wss://huis-clos.example/ws/room', handlers);
    const stub = StubWebSocket.instances[0];
    if (stub === undefined) {
      throw new Error('No WebSocket was created');
    }
    stub.dispatchEvent(new Event('open'));
    stub.dispatchEvent(new MessageEvent('message', { data: '{"type":"presence"}' }));
    stub.dispatchEvent(new CloseEvent('close', { code: 4001 }));
    socket.send('hello');
    socket.close(1000, 'Done');

    expect(stub.url).toBe('wss://huis-clos.example/ws/room');
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
    expect(handlers.onMessage).toHaveBeenCalledWith('{"type":"presence"}');
    expect(handlers.onClose).toHaveBeenCalledWith(4001);
    expect(stub.sent).toEqual(['hello']);
    expect(stub.closedWith).toEqual([1000, 'Done']);
  });
});

describe('systemClock', () => {
  it('schedules and cancels real timers', () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    const cancelled = vi.fn();

    systemClock.schedule(fired, 50);
    const cancel = systemClock.schedule(cancelled, 50);
    cancel();
    vi.advanceTimersByTime(50);

    expect(fired).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
    expect(systemClock.now()).toBe(Date.now());
  });
});

describe('browserHealthFetch', () => {
  it('sends GET /api/health to the host of the relay, bypassing the cache', async () => {
    const response = new Response('{"status":"ok"}');
    const fetchStub = vi.fn(() => Promise.resolve(response));
    vi.stubGlobal('fetch', fetchStub);
    const { signal } = new AbortController();

    const answer = await browserHealthFetch(`wss://huis-clos.example/ws/${ROOM_ID}`)(signal);

    expect(answer).toBe(response);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(fetchStub).toHaveBeenCalledWith('https://huis-clos.example/api/health', {
      signal,
      cache: 'no-store',
    });
  });

  it('sends nothing for a relay URL that is not one', () => {
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);

    expect(() => browserHealthFetch('not a url')(new AbortController().signal)).toThrow(TypeError);
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe('browserWakeSource', () => {
  it('signals when the tab comes back to the foreground, not when it leaves it', () => {
    const listener = vi.fn();
    const stop = browserWakeSource(listener);

    setVisibility('hidden');
    expect(listener).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
  });

  it('signals when the network comes back, not when it goes', () => {
    const listener = vi.fn();
    const stop = browserWakeSource(listener);

    window.dispatchEvent(new Event('offline'));
    expect(listener).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('online'));
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
  });

  it('stops signalling once unsubscribed', () => {
    const listener = vi.fn();
    const stop = browserWakeSource(listener);

    stop();
    setVisibility('visible');
    window.dispatchEvent(new Event('online'));

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('createRelayClient', () => {
  /**
   * Creates a client on a fake relay, with the browser's wake-up signals,
   * and fails its attempts until it pauses.
   *
   * @returns The paused client and its fake relay.
   */
  function setupPaused() {
    const clock = new ManualClock();
    const relay = new FakeRelay(clock);
    const client = createRelayClient({
      roomId: ROOM_ID,
      pseudo: 'alice',
      sign: () => new Uint8Array(64),
      registration: () => {
        throw new Error('Not needed');
      },
      createSocket: relay.createSocket,
      clock,
      random: () => 0,
    });
    client.connect();
    exhaustAttempts(client, relay, clock);
    return { client, relay };
  }

  it('wakes a paused client when the tab comes back to the foreground', () => {
    const { client, relay } = setupPaused();
    expect(client.getState()).toMatchObject({ status: 'reconnecting', paused: true });
    const sockets = relay.sockets.length;

    setVisibility('hidden');
    expect(relay.sockets).toHaveLength(sockets);
    setVisibility('visible');

    expect(relay.sockets).toHaveLength(sockets + 1);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
    client.close();
  });

  it('wakes a paused client when the network comes back', () => {
    const { client, relay } = setupPaused();
    const sockets = relay.sockets.length;

    window.dispatchEvent(new Event('online'));

    expect(relay.sockets).toHaveLength(sockets + 1);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
    client.close();
  });

  it('ignores the browser events once the client is closed', () => {
    const { client, relay } = setupPaused();
    const sockets = relay.sockets.length;

    client.close();
    setVisibility('visible');
    window.dispatchEvent(new Event('online'));

    expect(relay.sockets).toHaveLength(sockets);
  });

  it('sends no health check when the socket is injected without one', () => {
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);

    const { client } = setupPaused();

    expect(fetchStub).not.toHaveBeenCalled();
    expect(client.getState()).toMatchObject({ status: 'reconnecting', diagnosis: 'unknown' });
    client.close();
  });

  it('asks /api/health on the page origin after a failed browser connection', async () => {
    vi.stubGlobal('WebSocket', StubWebSocket);
    const fetchStub = vi.fn(() =>
      Promise.resolve(new Response('{"status":"quota-exceeded"}', { status: 503 })),
    );
    vi.stubGlobal('fetch', fetchStub);
    const client = createRelayClient({
      roomId: ROOM_ID,
      pseudo: 'alice',
      sign: () => new Uint8Array(64),
      registration: () => {
        throw new Error('Not needed');
      },
      clock: new ManualClock(),
      random: () => 0,
    });
    client.connect();

    StubWebSocket.instances[0]?.dispatchEvent(new CloseEvent('close', { code: 1006 }));
    await vi.waitFor(() => {
      expect(client.getState()).toMatchObject({ diagnosis: 'quota-exceeded', paused: true });
    });

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(fetchStub).toHaveBeenCalledWith(
      `${window.location.protocol}//${window.location.host}/api/health`,
      expect.objectContaining({ cache: 'no-store' }),
    );
    client.close();
  });

  it('targets /ws/<roomId> on the current origin by default', () => {
    const relay = new FakeRelay(new ManualClock());
    const client = createRelayClient({
      roomId: ROOM_ID,
      pseudo: 'alice',
      sign: () => new Uint8Array(64),
      registration: () => {
        throw new Error('Not needed');
      },
      createSocket: relay.createSocket,
    });

    client.connect();
    client.close();

    expect(relay.lastSocket().url).toBe(relayUrl(ROOM_ID, window.location));
    expect(relay.lastSocket().url).toMatch(/^ws:\/\/[^/]+\/ws\/AAECAwQFBgcICQoLDA0ODw$/);
  });

  it('uses an injected URL as is', () => {
    const relay = new FakeRelay(new ManualClock());
    const client = createRelayClient({
      roomId: ROOM_ID,
      pseudo: 'alice',
      sign: () => new Uint8Array(64),
      registration: () => {
        throw new Error('Not needed');
      },
      url: 'ws://127.0.0.1:8787/ws/elsewhere',
      createSocket: relay.createSocket,
      clock: new ManualClock(),
      random: () => 0,
    });

    client.connect();
    client.close();

    expect(relay.lastSocket().url).toBe('ws://127.0.0.1:8787/ws/elsewhere');
  });
});
