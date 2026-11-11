/**
 * Tests of `ServerViewStore` on a real `RelayClient` wired to an in-memory
 * relay and a manual clock: snapshot and events, journal bound, sequence
 * gaps, reconnection, error states, retry (which asks the client for an
 * immediate connection attempt when the relay is unreachable), a request
 * delayed by the client's send budget, a request delayed by the snapshot
 * budget or refused by the relay, and participants named like members of
 * `Object.prototype`. No network, no real timer.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  RelayClient,
  type RelaySocketFactory,
  SEND_BUDGET_FRAMES,
  SEND_WINDOW_MS,
  SNAPSHOT_REQUEST_BUDGET,
  SNAPSHOT_REQUEST_WINDOW_MS,
} from '../relay-client/index.ts';
import { FakeRelay, type FakeSocket, ManualClock } from '../relay-client/testing/fake-relay.ts';
import { encodeBase64Url } from '../../shared/base64url.ts';
import type {
  ServerViewEnvelope,
  ServerViewEvent,
  ServerViewEventFrame,
  ServerViewParticipant,
  ServerViewSnapshotFrame,
} from '../../shared/frames.ts';
import {
  CLOSE_CODE_SESSION_REPLACED,
  SERVER_VIEW_MAX_ENVELOPES,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../../shared/limits.ts';
import { SERVER_VIEW_JOURNAL_LIMIT, SERVER_VIEW_SNAPSHOT_TIMEOUT_MS } from './constants.ts';
import { ServerViewStore } from './store.ts';
import type { ServerViewRelay, ServerViewState } from './types.ts';

const ROOM_ID = 'AAECAwQFBgcICQoLDA0ODw';
const PSEUDO = 'alice';
const KEY = encodeBase64Url(new Uint8Array(32).fill(1));
const SIGNATURE = encodeBase64Url(new Uint8Array(64).fill(2));

const ALICE: ServerViewParticipant = {
  pseudo: 'alice',
  role: 'member',
  identityKey: KEY,
  signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
  oneTimePrekeyCount: 2,
  oneTimePrekeyIds: [1, 2],
  registeredAt: 10,
};

/**
 * Builds a pending envelope row with a valid UUID derived from a number.
 *
 * @param index - Number that makes the identifier unique.
 * @returns The envelope in wire form.
 */
function envelope(index: number): ServerViewEnvelope {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    sender: 'alice',
    recipient: 'bob',
    payloadBytes: 3,
    receivedAt: 100 + index,
    payloadPreview: 'AAEC',
    payloadTruncated: false,
  };
}

/**
 * Builds a snapshot frame.
 *
 * @param overrides - Fields that differ from a room holding only Alice.
 * @returns The frame.
 */
function snapshotFrame(overrides: Partial<ServerViewSnapshotFrame> = {}): ServerViewSnapshotFrame {
  return {
    type: 'serverview.snapshot',
    seq: 0,
    at: 50,
    room: { createdAt: 1, lastActivityAt: 2 },
    participants: [ALICE],
    envelopes: [],
    envelopeTotal: 0,
    envelopesTruncated: false,
    ...overrides,
  };
}

/**
 * Builds an event frame.
 *
 * @param seq - Sequence number of the event.
 * @param event - What the relay did.
 * @returns The frame.
 */
function eventFrame(seq: number, event: ServerViewEvent): ServerViewEventFrame {
  return { type: 'serverview.event', seq, at: 60 + seq, event };
}

/**
 * Plays the relay side of a successful handshake.
 *
 * @param socket - Socket the client just opened.
 * @param registered - Whether the relay already knows the pseudo.
 */
function authenticate(socket: FakeSocket, registered: boolean): void {
  socket.open();
  socket.receive({ type: 'challenge', nonce: encodeBase64Url(new Uint8Array(32)) });
  socket.receive({ type: 'hello.ack', pseudo: PSEUDO, registered });
  socket.receive({
    type: registered ? 'authenticated' : 'registered',
    pseudo: PSEUDO,
    oneTimePrekeyCount: 1,
  });
}

/**
 * Counts the `serverview.subscribe` frames a socket received.
 *
 * @param socket - Socket to inspect.
 * @returns The number of snapshot requests written by the client.
 */
function subscribeCount(socket: FakeSocket): number {
  return socket.sent.filter((frame) => frame.type === 'serverview.subscribe').length;
}

/**
 * Creates a relay client on a fake relay and a store on that client, with a
 * recorder of every state the store went through.
 *
 * @param wrapSocketFactory - Replaces the socket factory of the fake relay
 *   by one built on it, to make opening a socket fail on demand.
 * @returns The store, its client and the fakes.
 */
function setup(wrapSocketFactory?: (createSocket: RelaySocketFactory) => RelaySocketFactory) {
  const clock = new ManualClock();
  const relay = new FakeRelay(clock);
  const client = new RelayClient({
    roomId: ROOM_ID,
    pseudo: PSEUDO,
    url: `wss://huis-clos.test/ws/${ROOM_ID}`,
    sign: () => new Uint8Array(64).fill(7),
    registration: () => ({
      identityKey: KEY,
      signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
      oneTimePrekeys: [],
    }),
    createSocket: wrapSocketFactory?.(relay.createSocket) ?? relay.createSocket,
    clock,
    // No jitter: the first reconnection waits exactly RECONNECT_BASE_DELAY_MS.
    random: () => 0,
  });
  const store = new ServerViewStore(client, {
    schedule: (callback, delayMs) => clock.schedule(callback, delayMs),
  });
  const states: ServerViewState[] = [];
  store.subscribe(() => states.push(store.getState()));
  return { clock, relay, client, store, states };
}

/**
 * Creates a started store on an online client that received a first snapshot.
 *
 * @param snapshot - Snapshot the relay answers with.
 * @returns The setup, plus the socket of the authenticated connection.
 */
function setupReady(snapshot = snapshotFrame()) {
  const context = setup();
  context.client.connect();
  const socket = context.relay.lastSocket();
  authenticate(socket, false);
  context.store.start();
  socket.receive(snapshot);
  return { ...context, socket };
}

/**
 * Makes the client write frames until the send budget of its current window
 * is used up, so that the next frame has to wait for the window to move.
 *
 * @param client - Online client.
 * @param socket - Socket of its connection.
 */
function exhaustSendBudget(client: RelayClient, socket: FakeSocket): void {
  while (socket.sent.length < SEND_BUDGET_FRAMES) {
    client.ackEnvelope(envelope(0).id);
  }
}

describe('loading and ready', () => {
  it('is loading and empty before it is started, and asks nothing', () => {
    const { client, relay, store } = setup();
    client.connect();
    authenticate(relay.lastSocket(), false);

    expect(store.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    expect(subscribeCount(relay.lastSocket())).toBe(0);
  });

  it('asks for the view on start and becomes ready with the snapshot', () => {
    const { client, relay, store } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);

    store.start();
    expect(store.getState().status).toBe('loading');
    expect(subscribeCount(socket)).toBe(1);
    socket.receive(snapshotFrame({ envelopes: [envelope(1)], envelopeTotal: 1 }));

    expect(store.getState()).toEqual({
      status: 'ready',
      snapshot: {
        room: { createdAt: 1, lastActivityAt: 2 },
        participants: [ALICE],
        envelopes: [envelope(1)],
        envelopeTotal: 1,
        envelopesTruncated: false,
      },
      journal: [],
    });
  });

  it('started before the client is online, gets the view once it is', () => {
    const { client, relay, store } = setup();
    client.connect();
    const socket = relay.lastSocket();

    store.start();
    expect(store.getState().status).toBe('loading');
    authenticate(socket, false);
    socket.receive(snapshotFrame());

    expect(subscribeCount(socket)).toBe(1);
    expect(store.getState().status).toBe('ready');
  });

  it('starts only once', () => {
    const { store, socket } = setupReady();

    store.start();

    expect(subscribeCount(socket)).toBe(1);
  });

  it('notifies its listeners and lets them unsubscribe', () => {
    const { client, relay, store } = setup();
    client.connect();
    authenticate(relay.lastSocket(), false);
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });

    store.start();
    relay.lastSocket().receive(snapshotFrame());
    unsubscribe();
    relay.lastSocket().receive(eventFrame(1, { kind: 'room.purged' }));

    expect(calls).toBe(1);
  });
});

describe('events', () => {
  it('applies events to the snapshot and records them in the journal', () => {
    const { store, socket } = setupReady();

    socket.receive(eventFrame(1, { kind: 'envelope.stored', envelope: envelope(1) }));
    socket.receive(
      eventFrame(2, {
        kind: 'bundle.served',
        requester: 'bob',
        target: 'alice',
        oneTimePrekeyId: 1,
      }),
    );
    socket.receive(
      eventFrame(3, { kind: 'envelope.delivered', id: envelope(1).id, recipient: 'bob' }),
    );
    socket.receive(
      eventFrame(4, { kind: 'envelope.acknowledged', id: envelope(1).id, recipient: 'bob' }),
    );

    const state = store.getState();
    expect(state.status).toBe('ready');
    expect(state.snapshot).toMatchObject({
      participants: [{ ...ALICE, oneTimePrekeyIds: [2], oneTimePrekeyCount: 1 }],
      envelopes: [],
      envelopeTotal: 0,
    });
    expect(state.journal.map((entry) => [entry.id, entry.seq, entry.event.kind])).toEqual([
      [1, 1, 'envelope.stored'],
      [2, 2, 'bundle.served'],
      [3, 3, 'envelope.delivered'],
      [4, 4, 'envelope.acknowledged'],
    ]);
    expect(state.journal[0]).toMatchObject({ at: 61 });
  });

  it('starts counting from the sequence number of the snapshot', () => {
    const { store, socket } = setupReady(snapshotFrame({ seq: 41 }));

    socket.receive(eventFrame(42, { kind: 'envelope.stored', envelope: envelope(1) }));

    expect(store.getState()).toMatchObject({ status: 'ready', snapshot: { envelopeTotal: 1 } });
    expect(subscribeCount(socket)).toBe(1);
  });

  it('keeps only the most recent journal entries', () => {
    const { store, socket } = setupReady();

    for (let seq = 1; seq <= SERVER_VIEW_JOURNAL_LIMIT + 5; seq += 1) {
      socket.receive(eventFrame(seq, { kind: 'connection.closed', pseudo: 'bob' }));
    }

    const { journal } = store.getState();
    expect(journal).toHaveLength(SERVER_VIEW_JOURNAL_LIMIT);
    expect(journal[0]?.seq).toBe(6);
    expect(journal.at(-1)?.seq).toBe(SERVER_VIEW_JOURNAL_LIMIT + 5);
  });

  it('gives a new state object on each change and the same one in between', () => {
    const { store, socket } = setupReady();
    const before = store.getState();

    expect(store.getState()).toBe(before);
    socket.receive(eventFrame(1, { kind: 'connection.closed', pseudo: 'bob' }));

    expect(store.getState()).not.toBe(before);
    expect(before.journal).toEqual([]);
  });
});

describe('sequence gaps', () => {
  it('asks for a fresh snapshot when an event was missed, and applies nothing meanwhile', () => {
    const { store, socket } = setupReady();

    socket.receive(eventFrame(2, { kind: 'envelope.stored', envelope: envelope(2) }));

    expect(subscribeCount(socket)).toBe(2);
    expect(store.getState()).toMatchObject({ status: 'loading', snapshot: { envelopeTotal: 0 } });
    expect(store.getState().journal).toHaveLength(1);

    socket.receive(eventFrame(3, { kind: 'envelope.stored', envelope: envelope(3) }));
    expect(subscribeCount(socket)).toBe(2);
    expect(store.getState()).toMatchObject({ status: 'loading', snapshot: { envelopeTotal: 0 } });

    socket.receive(
      snapshotFrame({
        seq: 3,
        envelopes: [envelope(1), envelope(2), envelope(3)],
        envelopeTotal: 3,
      }),
    );
    socket.receive(
      eventFrame(4, { kind: 'envelope.acknowledged', id: envelope(1).id, recipient: 'bob' }),
    );

    expect(store.getState()).toMatchObject({
      status: 'ready',
      snapshot: { envelopes: [envelope(2), envelope(3)], envelopeTotal: 2 },
    });
    expect(subscribeCount(socket)).toBe(2);
  });

  it('treats a repeated sequence number as a gap', () => {
    const { store, socket } = setupReady();
    socket.receive(eventFrame(1, { kind: 'connection.closed', pseudo: 'bob' }));

    socket.receive(eventFrame(1, { kind: 'connection.closed', pseudo: 'bob' }));

    expect(store.getState().status).toBe('loading');
    expect(subscribeCount(socket)).toBe(2);
  });

  it('refreshes quietly when an envelope leaves a truncated list', () => {
    const listed = Array.from({ length: SERVER_VIEW_MAX_ENVELOPES }, (_, index) =>
      envelope(index + 10),
    );
    const { store, socket } = setupReady(
      snapshotFrame({
        envelopes: listed,
        envelopeTotal: SERVER_VIEW_MAX_ENVELOPES + 1,
        envelopesTruncated: true,
      }),
    );

    socket.receive(
      eventFrame(1, { kind: 'envelope.acknowledged', id: envelope(10).id, recipient: 'bob' }),
    );

    expect(subscribeCount(socket)).toBe(2);
    expect(store.getState()).toMatchObject({
      status: 'ready',
      snapshot: { envelopeTotal: SERVER_VIEW_MAX_ENVELOPES },
    });
    expect(store.getState().snapshot?.envelopes).toHaveLength(SERVER_VIEW_MAX_ENVELOPES - 1);

    socket.receive(
      snapshotFrame({
        seq: 1,
        envelopes: [envelope(9), ...listed.slice(1)],
        envelopeTotal: SERVER_VIEW_MAX_ENVELOPES,
      }),
    );

    expect(store.getState().snapshot?.envelopes[0]).toEqual(envelope(9));
    expect(store.getState().snapshot?.envelopesTruncated).toBe(false);
  });
});

describe('reconnection', () => {
  it('shows an error while the relay is unreachable, then a fresh snapshot', () => {
    const { clock, relay, store, socket } = setupReady(
      snapshotFrame({ seq: 5, envelopes: [envelope(1)], envelopeTotal: 1 }),
    );

    socket.drop();

    expect(store.getState()).toMatchObject({
      status: 'error',
      reason: 'relay-unreachable',
      snapshot: { envelopeTotal: 1 },
    });

    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    expect(second).not.toBe(socket);
    expect(store.getState().status).toBe('error');
    authenticate(second, true);

    expect(subscribeCount(second)).toBe(1);
    expect(store.getState()).toMatchObject({ status: 'loading', snapshot: { envelopeTotal: 1 } });

    second.receive(snapshotFrame({ seq: 0 }));
    second.receive(eventFrame(1, { kind: 'envelope.stored', envelope: envelope(2) }));

    expect(store.getState()).toMatchObject({
      status: 'ready',
      snapshot: { envelopes: [envelope(2)], envelopeTotal: 1 },
    });
    expect(subscribeCount(second)).toBe(1);
  });

  it('does not apply events of the new connection to the old snapshot', () => {
    const { clock, relay, store, socket } = setupReady(snapshotFrame({ seq: 0 }));
    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);

    second.receive(eventFrame(1, { kind: 'envelope.stored', envelope: envelope(1) }));

    expect(store.getState()).toMatchObject({ status: 'loading', snapshot: { envelopeTotal: 0 } });
    expect(store.getState().journal).toHaveLength(1);
  });

  it('keeps journal identifiers unique across connections', () => {
    const { clock, relay, store, socket } = setupReady();
    socket.receive(eventFrame(1, { kind: 'connection.closed', pseudo: 'bob' }));
    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);
    second.receive(snapshotFrame());

    second.receive(eventFrame(1, { kind: 'connection.opened', pseudo: 'bob', step: 'auth' }));

    expect(store.getState().journal.map((entry) => [entry.id, entry.seq])).toEqual([
      [1, 1],
      [2, 1],
    ]);
  });
});

describe('errors and retry', () => {
  it('is in error from the start when the relay cannot be reached', () => {
    const { client, relay, store } = setup();
    client.connect();
    relay.lastSocket().drop();

    store.start();

    expect(store.getState()).toEqual({
      status: 'error',
      reason: 'relay-unreachable',
      snapshot: null,
      journal: [],
    });
  });

  it('retries while the relay is unreachable: loading, then error again if it still fails', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    relay.lastSocket().drop();
    store.start();

    store.retry();
    expect(store.getState().status).toBe('loading');
    clock.advance(RECONNECT_BASE_DELAY_MS);
    expect(store.getState().status).toBe('loading');
    relay.lastSocket().drop();

    expect(store.getState()).toMatchObject({ status: 'error', reason: 'relay-unreachable' });
  });

  it('makes the relay client try at once on retry, without waiting for its next attempt', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    relay.lastSocket().drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    relay.lastSocket().drop();
    store.start();
    // The next automatic attempt is two seconds away.
    expect(client.getState()).toMatchObject({ status: 'reconnecting', attempt: 2 });
    expect(relay.sockets).toHaveLength(2);

    store.retry();

    expect(relay.sockets).toHaveLength(3);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 2 });
    expect(store.getState().status).toBe('loading');

    authenticate(relay.lastSocket(), false);
    relay.lastSocket().receive(snapshotFrame());
    expect(store.getState().status).toBe('ready');
    expect(subscribeCount(relay.lastSocket())).toBe(1);
    // The attempt the client had planned does not come on top.
    clock.advance(RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(3);
  });

  it('brings back a relay client that stopped trying by itself', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    store.start();
    for (let failure = 0; failure <= MAX_RECONNECT_ATTEMPTS; failure += 1) {
      relay.lastSocket().drop();
      const state = client.getState();
      if (state.status === 'reconnecting' && state.paused !== true) {
        clock.advance(state.retryInMs);
      }
    }
    expect(client.getState()).toMatchObject({ status: 'reconnecting', paused: true });
    expect(store.getState()).toMatchObject({ status: 'error', reason: 'relay-unreachable' });
    const sockets = relay.sockets.length;
    // Left alone, nothing would ever be tried again.
    clock.advance(10 * RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(sockets);

    store.retry();

    expect(relay.sockets).toHaveLength(sockets + 1);
    authenticate(relay.lastSocket(), false);
    relay.lastSocket().receive(snapshotFrame());
    expect(store.getState().status).toBe('ready');
  });

  it('ends in error, not in an endless loading, when the immediate attempt fails at once', () => {
    const refusing = { value: false };
    const { client, relay, store } = setup((createSocket) => (url, handlers) => {
      if (refusing.value) {
        throw new Error('Sockets are refused');
      }
      return createSocket(url, handlers);
    });
    client.connect();
    relay.lastSocket().drop();
    store.start();
    refusing.value = true;

    store.retry();

    expect(store.getState()).toMatchObject({ status: 'error', reason: 'relay-unreachable' });
    expect(client.getState()).toMatchObject({ status: 'reconnecting', attempt: 2 });
  });

  it('asks no connection attempt when the error is a late snapshot', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    authenticate(relay.lastSocket(), false);
    store.start();
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(store.getState()).toMatchObject({ status: 'error', reason: 'snapshot-timeout' });

    store.retry();

    expect(relay.sockets).toHaveLength(1);
    expect(client.getState()).toMatchObject({ status: 'online' });
  });

  it('still retries on a relay that cannot be asked for an immediate attempt', () => {
    const { client, clock, relay } = setup();
    // A relay as it was before `reconnectNow` existed.
    const withoutReconnectNow: ServerViewRelay = {
      getState: () => client.getState(),
      onState: (listener) => client.onState(listener),
      onServerViewSnapshot: (listener) => client.onServerViewSnapshot(listener),
      onServerViewEvent: (listener) => client.onServerViewEvent(listener),
      subscribeServerView: (onSent) => client.subscribeServerView(onSent),
      unsubscribeServerView: () => client.unsubscribeServerView(),
    };
    const store = new ServerViewStore(withoutReconnectNow, {
      schedule: (callback, delayMs) => clock.schedule(callback, delayMs),
    });
    client.connect();
    relay.lastSocket().drop();
    store.start();

    store.retry();

    expect(store.getState().status).toBe('loading');
    expect(relay.sockets).toHaveLength(1);
    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), false);
    relay.lastSocket().receive(snapshotFrame());
    expect(store.getState().status).toBe('ready');
  });

  it('recovers by itself when the relay comes back, without a retry', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    relay.lastSocket().drop();
    store.start();

    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), false);
    relay.lastSocket().receive(snapshotFrame());

    expect(subscribeCount(relay.lastSocket())).toBe(1);
    expect(store.getState().status).toBe('ready');
  });

  it('reports a snapshot that does not arrive, and asks again on retry', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    store.start();

    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS - 1);
    expect(store.getState().status).toBe('loading');
    clock.advance(1);
    expect(store.getState()).toMatchObject({ status: 'error', reason: 'snapshot-timeout' });

    store.retry();
    expect(store.getState().status).toBe('loading');
    expect(subscribeCount(socket)).toBe(2);
    socket.receive(snapshotFrame());

    expect(store.getState().status).toBe('ready');
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(store.getState().status).toBe('ready');
  });

  it('accepts a snapshot that arrives after the timeout', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    authenticate(relay.lastSocket(), false);
    store.start();
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);

    relay.lastSocket().receive(snapshotFrame());

    expect(store.getState().status).toBe('ready');
  });

  it('times out a refresh asked after a gap', () => {
    const { clock, store, socket } = setupReady();
    socket.receive(eventFrame(5, { kind: 'connection.closed', pseudo: 'bob' }));

    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);

    expect(store.getState()).toMatchObject({
      status: 'error',
      reason: 'snapshot-timeout',
      snapshot: { participants: [ALICE] },
    });
  });

  it('is in error for good when the relay client is closed, and retry changes nothing', () => {
    const { store, socket } = setupReady();

    socket.drop(CLOSE_CODE_SESSION_REPLACED);
    store.retry();

    expect(store.getState()).toMatchObject({ status: 'error', reason: 'relay-closed' });
    expect(subscribeCount(socket)).toBe(1);
  });

  it('ignores retry when there is no error', () => {
    const { store, socket } = setupReady();

    store.retry();

    expect(store.getState().status).toBe('ready');
    expect(subscribeCount(socket)).toBe(1);
  });
});

describe('send budget', () => {
  it('starts the snapshot timeout when the request is written, not when it is queued', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    exhaustSendBudget(client, socket);

    store.start();
    expect(subscribeCount(socket)).toBe(0);
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(store.getState().status).toBe('loading');

    // One send window after the first frame the request leaves at last: only
    // now does the relay have the whole delay to answer.
    clock.advance(SEND_WINDOW_MS - SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(subscribeCount(socket)).toBe(1);
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS - 1);
    expect(store.getState().status).toBe('loading');
    clock.advance(1);
    expect(store.getState()).toMatchObject({ status: 'error', reason: 'snapshot-timeout' });
  });

  it('waits for the write as well when it refreshes after a gap', () => {
    const { client, clock, store, socket } = setupReady();
    exhaustSendBudget(client, socket);

    socket.receive(eventFrame(5, { kind: 'connection.closed', pseudo: 'bob' }));
    expect(subscribeCount(socket)).toBe(1);
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(store.getState().status).toBe('loading');

    clock.advance(SEND_WINDOW_MS - SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(subscribeCount(socket)).toBe(2);
    socket.receive(snapshotFrame({ seq: 5 }));
    expect(store.getState().status).toBe('ready');
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(store.getState().status).toBe('ready');
  });

  it('ignores a request that is only written after the store was stopped', () => {
    const { client, clock, relay, store, states } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    exhaustSendBudget(client, socket);
    store.start();

    store.stop();
    const statesAfterStop = states.length;
    clock.advance(SEND_WINDOW_MS + SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);

    expect(socket.sent.slice(-2).map((frame) => frame.type)).toEqual([
      'serverview.subscribe',
      'serverview.unsubscribe',
    ]);
    expect(store.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    expect(states).toHaveLength(statesAfterStop);
    expect(clock.pendingTimerCount()).toBe(0);
  });
});

describe('snapshot limit', () => {
  /** Margin the relay client adds to the delay a refusal states. */
  const REFUSAL_MARGIN_MS = SNAPSHOT_REQUEST_WINDOW_MS - SERVER_VIEW_SNAPSHOT_WINDOW_MS;

  /**
   * Builds the refusal the relay answers a snapshot request with.
   *
   * @param retryAfterMs - Delay the relay asks to wait.
   * @returns The `error` frame.
   */
  function refusal(retryAfterMs: number) {
    return {
      type: 'error',
      code: 'SERVER_VIEW_RATE_LIMITED',
      message: 'Too many server-view snapshots.',
      retryAfterMs,
    } as const;
  }

  /**
   * Lists the statuses a store went through.
   *
   * @param states - States recorded by the setup.
   * @returns Their statuses, in order.
   */
  function statuses(states: readonly ServerViewState[]): string[] {
    return states.map((state) => state.status);
  }

  it('waits, without an error, for a request the relay client holds back, then becomes ready', () => {
    const { clock, store, socket, states } = setupReady();
    // The panel is closed and opened again, as often as the relay serves.
    for (let index = 1; index < SNAPSHOT_REQUEST_BUDGET; index += 1) {
      store.stop();
      store.start();
      socket.receive(snapshotFrame());
    }
    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    store.stop();
    const statesBefore = states.length;

    store.start();
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS - 1);
    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    expect(store.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    clock.advance(1);
    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET + 1);
    socket.receive(snapshotFrame());

    expect(statuses(states.slice(statesBefore))).toEqual(['ready']);
    expect(store.getState().status).toBe('ready');
  });

  it('times the relay from the moment a held-back request is written', () => {
    const { clock, store, socket } = setupReady();
    for (let index = 1; index < SNAPSHOT_REQUEST_BUDGET; index += 1) {
      store.stop();
      store.start();
      socket.receive(snapshotFrame());
    }
    store.stop();

    store.start();
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS + SERVER_VIEW_SNAPSHOT_TIMEOUT_MS - 1);
    expect(store.getState().status).toBe('loading');
    clock.advance(1);

    expect(store.getState()).toMatchObject({ status: 'error', reason: 'snapshot-timeout' });
  });

  it('keeps waiting when the relay refuses a request, and becomes ready with the next one', () => {
    const { client, clock, relay, store, states } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    store.start();

    socket.receive(refusal(30_000));
    clock.advance(30_000 + REFUSAL_MARGIN_MS - 1);
    expect(subscribeCount(socket)).toBe(1);
    expect(store.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    clock.advance(1);
    expect(subscribeCount(socket)).toBe(2);
    socket.receive(snapshotFrame());

    expect(statuses(states)).toEqual(['ready']);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('keeps the view it has while a refresh is refused, then applies the fresh snapshot', () => {
    const { clock, store, socket, states } = setupReady();
    // A gap in the sequence: the store asks for a fresh snapshot.
    socket.receive(eventFrame(5, { kind: 'connection.closed', pseudo: 'bob' }));
    const statesBefore = states.length;

    socket.receive(refusal(20_000));
    socket.receive(eventFrame(6, { kind: 'connection.closed', pseudo: 'bob' }));
    clock.advance(20_000 + REFUSAL_MARGIN_MS);
    socket.receive(snapshotFrame({ seq: 6, participants: [] }));

    // The event received meanwhile only reached the journal.
    expect(statuses(states.slice(statesBefore))).toEqual(['loading', 'ready']);
    expect(store.getState()).toMatchObject({
      status: 'ready',
      snapshot: { participants: [] },
    });
    expect(store.getState().journal.map((entry) => entry.seq)).toEqual([5, 6]);
  });

  it('times the relay again once the request that follows a refusal is written', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    store.start();
    socket.receive(refusal(30_000));

    clock.advance(30_000 + REFUSAL_MARGIN_MS + SERVER_VIEW_SNAPSHOT_TIMEOUT_MS - 1);
    expect(store.getState().status).toBe('loading');
    clock.advance(1);

    expect(store.getState()).toMatchObject({ status: 'error', reason: 'snapshot-timeout' });
  });

  it('ignores a refusal when no snapshot is awaited', () => {
    const { clock, store, socket, states } = setupReady();
    const statesBefore = states.length;

    socket.receive(refusal(5_000));
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS + 5_000 + REFUSAL_MARGIN_MS);

    expect(states).toHaveLength(statesBefore);
    expect(store.getState().status).toBe('ready');
  });

  it('stops waiting when it is stopped after a refusal', () => {
    const { client, clock, relay, store } = setup();
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    store.start();
    socket.receive(refusal(30_000));

    store.stop();
    clock.advance(10 * SNAPSHOT_REQUEST_WINDOW_MS);

    expect(subscribeCount(socket)).toBe(1);
    expect(store.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('on a relay that does not report refusals, shows a late snapshot, then the one asked again', () => {
    const { client, clock, relay } = setup();
    // What an object written before refusals were reported hands out.
    const withoutRefusals: ServerViewRelay = {
      getState: () => client.getState(),
      onState: (listener) => client.onState(listener),
      onServerViewSnapshot: (listener) => client.onServerViewSnapshot(listener),
      onServerViewEvent: (listener) => client.onServerViewEvent(listener),
      subscribeServerView: (onSent) => client.subscribeServerView(onSent),
      unsubscribeServerView: () => client.unsubscribeServerView(),
    };
    const store = new ServerViewStore(withoutRefusals, {
      schedule: (callback, delayMs) => clock.schedule(callback, delayMs),
    });
    client.connect();
    const socket = relay.lastSocket();
    authenticate(socket, false);
    store.start();

    socket.receive(refusal(30_000));
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(store.getState()).toMatchObject({ status: 'error', reason: 'snapshot-timeout' });
    // The relay client asks again by itself: the view comes back without a retry.
    clock.advance(30_000 + REFUSAL_MARGIN_MS);
    expect(subscribeCount(socket)).toBe(2);
    socket.receive(snapshotFrame());

    expect(store.getState().status).toBe('ready');
  });
});

describe('stop', () => {
  it('unsubscribes, forgets the view and ignores what the relay still sends', () => {
    const { clock, store, socket, states } = setupReady();
    socket.receive(eventFrame(1, { kind: 'connection.closed', pseudo: 'bob' }));

    store.stop();
    const statesAfterStop = states.length;
    socket.receive(eventFrame(2, { kind: 'connection.closed', pseudo: 'bob' }));
    socket.receive(snapshotFrame());
    clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);

    expect(socket.lastSent()).toEqual({ type: 'serverview.unsubscribe' });
    expect(store.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    expect(states).toHaveLength(statesAfterStop);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('does not subscribe again after a reconnection once stopped', () => {
    const { clock, relay, store, socket } = setupReady();
    store.stop();

    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), true);

    expect(subscribeCount(relay.lastSocket())).toBe(0);
    expect(store.getState().status).toBe('loading');
  });

  it('can be started again', () => {
    const { store, socket } = setupReady();
    store.stop();

    store.start();
    socket.receive(snapshotFrame({ seq: 9 }));

    expect(subscribeCount(socket)).toBe(2);
    expect(store.getState().status).toBe('ready');
  });
});

describe('participants named like members of Object.prototype', () => {
  it('shows them from the snapshot and follows the events about them', () => {
    const participants = ['constructor', '__proto__', 'toString'].map((pseudo, index) => ({
      ...ALICE,
      pseudo,
      registeredAt: 10 + index,
    }));
    const { store, socket } = setupReady(snapshotFrame({ participants }));

    socket.receive(
      eventFrame(1, {
        kind: 'bundle.served',
        requester: 'toString',
        target: '__proto__',
        oneTimePrekeyId: 1,
      }),
    );
    socket.receive(
      eventFrame(2, { kind: 'prekeys.added', pseudo: 'constructor', oneTimePrekeyIds: [9] }),
    );
    socket.receive(
      eventFrame(3, {
        kind: 'envelope.stored',
        envelope: { ...envelope(1), sender: 'constructor', recipient: '__proto__' },
      }),
    );

    const state = store.getState();
    expect(state.status).toBe('ready');
    expect(
      state.snapshot?.participants.map(({ pseudo, oneTimePrekeyIds }) => [
        pseudo,
        oneTimePrekeyIds,
      ]),
    ).toEqual([
      ['constructor', [1, 2, 9]],
      ['__proto__', [2]],
      ['toString', [1, 2]],
    ]);
    expect(state.snapshot?.envelopes).toMatchObject([
      { sender: 'constructor', recipient: '__proto__' },
    ]);
    expect(subscribeCount(socket)).toBe(1);

    // A name the view does not hold is not found: the store asks for a
    // fresh snapshot instead of changing something inherited.
    socket.receive(
      eventFrame(4, {
        kind: 'bundle.served',
        requester: 'toString',
        target: 'hasOwnProperty',
        oneTimePrekeyId: 1,
      }),
    );
    expect(subscribeCount(socket)).toBe(2);
    expect(store.getState().snapshot).toBe(state.snapshot);
  });
});
