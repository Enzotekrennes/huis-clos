/**
 * Tests of the browser defaults: room URL, WebSocket wiring and the
 * `createRelayClient` factory. The global `WebSocket` is replaced by a stub,
 * so nothing reaches the network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRelayClient, openBrowserSocket, relayUrl, systemClock } from './defaults.ts';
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
  vi.useRealTimers();
  StubWebSocket.instances.length = 0;
});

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

describe('createRelayClient', () => {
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
