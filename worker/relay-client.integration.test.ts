/**
 * Integration test of the browser's `RelayClient` against the real
 * `RoomRelay`, inside the local Workers runtime: registration, bundle
 * request, envelope send, delivery, acknowledgement and re-authentication,
 * with real Ed25519 signatures the relay verifies.
 *
 * A second test puts a `ServerViewStore` on each client: the view a store
 * builds from one snapshot and the relay's events equals the next snapshot
 * the relay sends, also after the connection was lost and restored.
 *
 * A third test replays the conversation with three clients whose pseudos,
 * and whose client identifiers, are members of `Object.prototype`
 * (`constructor`, `__proto__`, `toString`).
 *
 * A fourth test registers a third client as the room's intruder: identity
 * keys and bundles are swapped, the envelope goes to the intruder, the
 * server-view store shows the malicious mode, and an intruder with an
 * unknown target, then a second intruder, are refused for good.
 *
 * A fifth test opens and closes a server view more often than the relay
 * serves snapshots: the client holds its requests back and is never refused;
 * then its clock is made to run ahead of the relay's, so the relay does
 * refuse one, and the client and the store wait as told and get the view.
 *
 * A sixth test fills a room's window of new connections, then lets a client
 * arrive: the relay turns it away, the client waits for the window to end
 * without reporting anything, and gets in.
 *
 * A seventh test keeps a client from answering the relay's challenge: the
 * relay closes the connection that did not authenticate in time, and the
 * client connects again as after any failed handshake.
 *
 * The client's socket factory is replaced by one that upgrades through the
 * Worker's own `fetch` handler; everything else is the production client.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  HANDSHAKE_TIMEOUT_MS,
  RECONNECT_BASE_DELAY_MS,
  ROOM_BUSY_RETRY_DELAY_MS,
  SNAPSHOT_REQUEST_WINDOW_MS,
} from '../src/features/relay-client/constants.ts';
import { RelayClient } from '../src/features/relay-client/relay-client.ts';
import { ManualClock } from '../src/features/relay-client/testing/fake-relay.ts';
import type {
  DeliveredEnvelope,
  RelayClock,
  RelayConnectionState,
  RelayParticipant,
  RelayRegistration,
  RelaySocket,
  RelaySocketFactory,
  RelaySocketHandlers,
} from '../src/features/relay-client/types.ts';
import { ServerViewStore } from '../src/features/server-view/store.ts';
import type { ServerViewState } from '../src/features/server-view/types.ts';
import { encodeBase64Url } from '../src/shared/base64url.ts';
import type { IntruderDeclaration } from '../src/shared/frames.ts';
import {
  CLOSE_CODE_AUTHENTICATION_TIMEOUT,
  CLOSE_CODE_ROOM_BUSY,
  MAX_NEW_CONNECTIONS_PER_WINDOW,
  NEW_CONNECTION_WINDOW_MS,
  ROOM_ID_BYTES,
  SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  UNAUTHENTICATED_CONNECTION_TTL_MS,
} from '../src/shared/limits.ts';
import type { RoomRelay } from './room-relay.ts';

/** Origin of the deployment in these tests. */
const ORIGIN = 'https://huis-clos.test';

/** Delay after which a test stops waiting for the relay, in milliseconds. */
const WAIT_TIMEOUT_MS = 2_000;

/** Close code reported when the upgrade is refused or fails. */
const CLOSE_CODE_ABNORMAL = 1006;

/** Real clock of the Workers runtime. */
const runtimeClock: RelayClock = {
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    return () => {
      clearTimeout(handle);
    };
  },
};

/** Clients opened by the current test, closed after it. */
const openClients: RelayClient[] = [];

/** Close codes the clients' sockets ended with in the current test, in order. */
const closeCodes: number[] = [];

afterEach(() => {
  for (const client of openClients.splice(0)) {
    client.close();
  }
  closeCodes.length = 0;
  vi.restoreAllMocks();
});

/**
 * Socket factory that upgrades through the Worker instead of the network.
 *
 * @param url - URL of the room endpoint, with an HTTP scheme.
 * @param handlers - Callbacks of the client.
 * @returns A socket usable once the upgrade completed, which is always
 *   before the client sends: it only writes after the relay's challenge.
 */
function openWorkerSocket(url: string, handlers: RelaySocketHandlers): RelaySocket {
  let socket: WebSocket | null = null;
  let closeRequested = false;
  exports.default
    .fetch(url, { headers: { Upgrade: 'websocket', Origin: ORIGIN } })
    .then((response) => {
      const upgraded = response.webSocket;
      if (upgraded === null) {
        handlers.onClose(CLOSE_CODE_ABNORMAL);
        return;
      }
      upgraded.addEventListener('message', (event) => {
        handlers.onMessage(event.data);
      });
      upgraded.addEventListener('close', (event) => {
        closeCodes.push(event.code);
        handlers.onClose(event.code);
      });
      upgraded.accept();
      if (closeRequested) {
        upgraded.close(1000, 'Client closed');
        return;
      }
      socket = upgraded;
      handlers.onOpen();
    })
    .catch(() => {
      // A failed upgrade is what the client calls a failed connection.
      handlers.onClose(CLOSE_CODE_ABNORMAL);
    });
  return {
    send: (data) => {
      if (socket === null) {
        throw new Error('The client sent a frame before the socket was open');
      }
      socket.send(data);
    },
    close: (code, reason) => {
      closeRequested = true;
      socket?.close(code, reason);
    },
  };
}

/**
 * Creates a participant: fresh keys and a client that signs with them.
 *
 * @param roomId - Room to join.
 * @param pseudo - Pseudo to take.
 * @param secretKey - Identity key to reuse, to come back as the same pseudo.
 * @param intruder - Declaration that registers the pseudo as the room's
 *   intruder; left out for a member.
 * @param clock - Clock of the client; the runtime's real one by default.
 * @param createSocket - Socket factory of the client; by default the one
 *   that upgrades through the Worker.
 * @returns The client, not connected yet, and what its listeners collect.
 */
function createParticipant(
  roomId: string,
  pseudo: string,
  secretKey = ed25519.keygen().secretKey,
  intruder?: IntruderDeclaration,
  clock: RelayClock = runtimeClock,
  createSocket: RelaySocketFactory = openWorkerSocket,
) {
  const signedPrekey = x25519.keygen().publicKey;
  const registration: RelayRegistration = {
    identityKey: encodeBase64Url(ed25519.getPublicKey(secretKey)),
    signedPrekey: {
      id: 1,
      publicKey: encodeBase64Url(signedPrekey),
      signature: encodeBase64Url(ed25519.sign(signedPrekey, secretKey)),
    },
    oneTimePrekeys: [{ id: 1, publicKey: encodeBase64Url(x25519.keygen().publicKey) }],
    ...(intruder === undefined ? {} : { intruder }),
  };
  const client = new RelayClient({
    roomId,
    pseudo,
    url: `${ORIGIN}/ws/${roomId}`,
    sign: (message) => ed25519.sign(message, secretKey),
    registration: () => registration,
    createSocket,
    clock,
    random: () => 0,
  });
  openClients.push(client);
  const envelopes: DeliveredEnvelope[] = [];
  client.onEnvelope((envelope) => envelopes.push(envelope));
  return { client, secretKey, registration, envelopes };
}

/**
 * Waits for a client to reach a state.
 *
 * @param client - Client to watch.
 * @param status - Status to wait for.
 * @returns The state once reached.
 * @throws {Error} When the status is not reached within `WAIT_TIMEOUT_MS`.
 */
function waitForStatus<S extends RelayConnectionState['status']>(
  client: RelayClient,
  status: S,
): Promise<Extract<RelayConnectionState, { status: S }>> {
  /**
   * Narrows a state to the awaited status.
   *
   * @param state - State to test.
   * @returns Whether it has the awaited status.
   */
  function matches(
    state: RelayConnectionState,
  ): state is Extract<RelayConnectionState, { status: S }> {
    return state.status === status;
  }
  return new Promise((resolve, reject) => {
    const current = client.getState();
    if (matches(current)) {
      resolve(current);
      return;
    }
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`The client did not become "${status}" (${client.getState().status})`));
    }, WAIT_TIMEOUT_MS);
    const unsubscribe = client.onState((state) => {
      if (matches(state)) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(state);
      }
    });
  });
}

/**
 * Counts the envelopes stored by the relay of a room.
 *
 * @param roomId - Room to inspect.
 * @returns The number of rows of `envelopes`.
 */
function countStoredEnvelopes(roomId: string): Promise<number> {
  return runInDurableObject(env.ROOM_RELAY.getByName(roomId), (_relay: RoomRelay, state) =>
    Number(state.storage.sql.exec('SELECT COUNT(*) AS total FROM envelopes').one().total),
  );
}

/**
 * Counts the sockets the relay of a room holds open.
 *
 * @param roomId - Room to inspect.
 * @returns The number of accepted sockets the runtime lists.
 */
function countOpenSockets(roomId: string): Promise<number> {
  return runInDurableObject(
    env.ROOM_RELAY.getByName(roomId),
    (_relay: RoomRelay, state) => state.getWebSockets().length,
  );
}

/**
 * Delay after which a test stops waiting for a server-view store, in
 * milliseconds: the client's first reconnection delay, which one wait sits
 * through, plus the usual delay granted to the relay.
 */
const VIEW_TIMEOUT_MS = RECONNECT_BASE_DELAY_MS + WAIT_TIMEOUT_MS;

/**
 * Waits for a server-view store to reach a state.
 *
 * @param store - Store to watch.
 * @param isReached - Tells whether a state is the awaited one.
 * @returns The first state that satisfies `isReached`.
 * @throws {Error} When no such state is reached within `VIEW_TIMEOUT_MS`.
 */
function waitForView(
  store: ServerViewStore,
  isReached: (state: ServerViewState) => boolean,
): Promise<ServerViewState> {
  return new Promise((resolve, reject) => {
    if (isReached(store.getState())) {
      resolve(store.getState());
      return;
    }
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`The server view stayed "${store.getState().status}"`));
    }, VIEW_TIMEOUT_MS);
    const unsubscribe = store.subscribe(() => {
      if (isReached(store.getState())) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(store.getState());
      }
    });
  });
}

/**
 * Lists the kinds of the events in a store's journal.
 *
 * @param state - State to inspect.
 * @returns The kinds, oldest first.
 */
function journalKinds(state: ServerViewState): string[] {
  return state.journal.map((entry) => entry.event.kind);
}

/**
 * Closes, from the relay side, the connection of one pseudo.
 *
 * @param roomId - Room of the connection.
 * @param pseudo - Authenticated pseudo whose socket is closed.
 */
async function dropConnectionOf(roomId: string, pseudo: string): Promise<void> {
  await runInDurableObject(env.ROOM_RELAY.getByName(roomId), (_relay: RoomRelay, state) => {
    for (const ws of state.getWebSockets()) {
      const attachment: unknown = ws.deserializeAttachment();
      if (
        typeof attachment === 'object' &&
        attachment !== null &&
        'pseudo' in attachment &&
        attachment.pseudo === pseudo
      ) {
        ws.close(1011, 'Dropped by the test');
      }
    }
  });
}

describe('RelayClient against RoomRelay', () => {
  it('registers, sends, receives, acknowledges and re-authenticates', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const alice = createParticipant(roomId, 'alice');
    const bob = createParticipant(roomId, 'bob');

    alice.client.connect();
    expect(await waitForStatus(alice.client, 'online')).toMatchObject({
      step: 'register',
      oneTimePrekeyCount: 1,
    });

    const absent = await alice.client.requestBundle('bob');
    expect(absent).toBeNull();

    bob.client.connect();
    await waitForStatus(bob.client, 'online');

    const bundle = await alice.client.requestBundle('bob');
    expect(bundle).toEqual({
      identityKey: bob.registration.identityKey,
      signedPrekey: bob.registration.signedPrekey,
      oneTimePrekey: bob.registration.oneTimePrekeys[0],
    });

    const accepted = await alice.client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    expect(accepted.duplicate).toBe(false);
    await expect(alice.client.sendEnvelope('bob', 'b3BhcXVl', 'client-1')).resolves.toEqual({
      id: accepted.id,
      duplicate: true,
    });
    await expect(alice.client.sendEnvelope('carol', 'b3BhcXVl', 'client-2')).rejects.toMatchObject({
      code: 'UNKNOWN_PARTICIPANT',
    });

    // The relay answers frames of one connection in order: once Bob's own
    // request is answered, the envelope sent before it has been delivered.
    await bob.client.requestBundle('alice');
    expect(bob.envelopes).toMatchObject([
      { id: accepted.id, sender: 'alice', payload: 'b3BhcXVl' },
    ]);
    expect(await countStoredEnvelopes(roomId)).toBe(1);

    expect(bob.client.ackEnvelope(accepted.id)).toBe(true);
    await bob.client.requestBundle('alice');
    expect(await countStoredEnvelopes(roomId)).toBe(0);

    const aliceAgain = createParticipant(roomId, 'alice', alice.secretKey);
    aliceAgain.client.connect();
    expect(await waitForStatus(aliceAgain.client, 'online')).toMatchObject({ step: 'auth' });
    expect(await waitForStatus(alice.client, 'closed')).toEqual({
      status: 'closed',
      reason: { kind: 'session-replaced' },
    });
  });

  it('is refused a pseudo bound to another identity key, and does not retry', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const alice = createParticipant(roomId, 'alice');
    alice.client.connect();
    await waitForStatus(alice.client, 'online');

    const impostor = createParticipant(roomId, 'alice');
    impostor.client.connect();

    expect(await waitForStatus(impostor.client, 'closed')).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INVALID_CHALLENGE_SIGNATURE', step: 'auth' },
    });
    expect(alice.client.getState().status).toBe('online');
  });

  it('feeds a server view that equals the relay tables through a conversation and a reconnection', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const alice = createParticipant(roomId, 'alice');
    const aliceView = new ServerViewStore(alice.client);
    alice.client.connect();
    aliceView.start();
    const first = await waitForView(aliceView, (state) => state.status === 'ready');
    expect(first.snapshot?.participants.map(({ pseudo }) => pseudo)).toEqual(['alice']);

    // A conversation: Bob registers, Alice opens a session and writes, Bob
    // acknowledges. Alice's store only sees the relay's events.
    const bob = createParticipant(roomId, 'bob');
    bob.client.connect();
    await waitForStatus(bob.client, 'online');
    await alice.client.requestBundle('bob');
    const accepted = await alice.client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    const pending = await waitForView(aliceView, (state) =>
      journalKinds(state).includes('envelope.delivered'),
    );
    expect(pending.snapshot).toMatchObject({
      envelopes: [
        { id: accepted.id, sender: 'alice', recipient: 'bob', payloadPreview: 'b3BhcXVl' },
      ],
      envelopeTotal: 1,
    });
    expect(bob.client.ackEnvelope(accepted.id)).toBe(true);
    const acknowledged = await waitForView(aliceView, (state) =>
      journalKinds(state).includes('envelope.acknowledged'),
    );
    expect(acknowledged.status).toBe('ready');
    expect(journalKinds(acknowledged)).toEqual([
      'participant.registered',
      'connection.opened',
      'bundle.served',
      'envelope.stored',
      'envelope.delivered',
      'envelope.acknowledged',
    ]);

    // Bob asks the relay for its view now: Alice's reduction must equal it.
    const bobView = new ServerViewStore(bob.client);
    bobView.start();
    const relayView = await waitForView(bobView, (state) => state.status === 'ready');
    expect(acknowledged.snapshot).toEqual(relayView.snapshot);
    expect(relayView.snapshot).toMatchObject({ envelopes: [], envelopeTotal: 0 });
    expect(await countStoredEnvelopes(roomId)).toBe(0);

    // The relay drops Alice. While she is away Bob writes to her.
    await dropConnectionOf(roomId, 'alice');
    await waitForView(aliceView, (state) => state.status === 'error');
    expect(aliceView.getState()).toMatchObject({ status: 'error', reason: 'relay-unreachable' });
    const queued = await bob.client.sendEnvelope('alice', 'b3BhcXVl', 'client-2');

    // Alice's client reconnects and subscribes again by itself: her store
    // gets a fresh snapshot, which Bob's store reached through events.
    const restored = await waitForView(aliceView, (state) => state.status === 'ready');
    expect(restored.snapshot?.envelopes.map(({ id }) => id)).toEqual([queued.id]);
    const followed = await waitForView(
      bobView,
      (state) => journalKinds(state).at(-1) === 'envelope.delivered',
    );
    expect(journalKinds(followed)).toEqual([
      'connection.closed',
      'envelope.stored',
      'connection.opened',
      'envelope.delivered',
    ]);
    expect(followed.snapshot).toEqual(restored.snapshot);
    expect(await countStoredEnvelopes(roomId)).toBe(1);
  });

  it('keeps an honest server view under the snapshot limit, and waits out a refusal', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    // Two clocks moved by hand: the client's, and the relay's (`Date.now`).
    const clock = new ManualClock();
    const relayStartedAt = Date.now();
    let relayElapsed = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => relayStartedAt + relayElapsed);
    const alice = createParticipant(roomId, 'alice', undefined, undefined, clock);
    const errors: string[] = [];
    const refusals: number[] = [];
    alice.client.onError((error) => errors.push(error.code));
    alice.client.onServerViewRefusal((retryAfterMs) => refusals.push(retryAfterMs));
    const view = new ServerViewStore(alice.client, {
      schedule: (callback, delayMs) => clock.schedule(callback, delayMs),
    });
    const statuses: string[] = [];
    view.subscribe(() => statuses.push(view.getState().status));
    alice.client.connect();
    await waitForStatus(alice.client, 'online');

    /**
     * Opens the panel, waits for the view, and closes the panel again.
     */
    async function openAndClose(): Promise<void> {
      view.start();
      await waitForView(view, (state) => state.status === 'ready');
      view.stop();
    }

    // The panel is opened and closed as often as the relay serves a
    // connection in one window: every request is answered.
    for (let index = 0; index < SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW; index += 1) {
      await openAndClose();
    }

    // Opened once more: the client holds the request back instead of having
    // it refused. A round trip later the store is still waiting, unharmed.
    view.start();
    await alice.client.requestIdentityKey('alice');
    expect(view.getState().status).toBe('loading');
    expect(refusals).toEqual([]);

    // Both clocks pass the window: the request leaves and is served.
    relayElapsed += SNAPSHOT_REQUEST_WINDOW_MS;
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS);
    const served = await waitForView(view, (state) => state.status === 'ready');
    expect(served.snapshot?.participants.map(({ pseudo }) => pseudo)).toEqual(['alice']);
    expect(refusals).toEqual([]);

    // The client's clock now runs ahead of the relay's: the client believes a
    // new window began, the relay still counts the previous one and refuses.
    view.stop();
    for (let index = 1; index < SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW; index += 1) {
      await openAndClose();
    }
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS);
    view.start();
    await alice.client.requestIdentityKey('alice');
    expect(refusals).toHaveLength(1);
    expect(view.getState().status).toBe('loading');

    // The client waits as told, asks again by itself, and the view arrives.
    relayElapsed += SNAPSHOT_REQUEST_WINDOW_MS;
    clock.advance(refusals[0] ?? Number.NaN);
    await waitForView(view, (state) => state.status === 'ready');

    expect(refusals).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(statuses).not.toContain('error');
  });

  it('waits out a room that took too many new connections, then gets in', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    // Two clocks moved by hand: the client's, and the relay's (`Date.now`).
    const clock = new ManualClock();
    const relayStartedAt = Date.now();
    let relayElapsed = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => relayStartedAt + relayElapsed);
    // Other connections fill the room's window.
    for (let index = 0; index < MAX_NEW_CONNECTIONS_PER_WINDOW; index += 1) {
      const response = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
        headers: { Upgrade: 'websocket', Origin: ORIGIN },
      });
      response.webSocket?.accept();
      response.webSocket?.close(1000, 'Done');
    }
    const alice = createParticipant(roomId, 'alice', undefined, undefined, clock);
    const statuses: string[] = [];
    const errors: string[] = [];
    alice.client.onState((state) => statuses.push(state.status));
    alice.client.onError((error) => errors.push(error.code));

    // The relay turns the client away; the client says nothing and waits.
    alice.client.connect();
    await vi.waitFor(() => {
      expect(closeCodes).toEqual([CLOSE_CODE_ROOM_BUSY]);
    });
    expect(alice.client.getState()).toEqual({ status: 'connecting', attempt: 0 });

    // The room's window ends: the client's next socket is accepted.
    relayElapsed += NEW_CONNECTION_WINDOW_MS;
    clock.advance(ROOM_BUSY_RETRY_DELAY_MS);
    const online = await waitForStatus(alice.client, 'online');

    expect(online.step).toBe('register');
    expect(statuses).not.toContain('reconnecting');
    expect(errors).toEqual([]);
  });

  it('connects again, as after any failed handshake, when the relay closes a connection that did not authenticate in time', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    // Two clocks moved by hand: the client's, and the relay's (`Date.now`).
    const clock = new ManualClock();
    const relayStartedAt = Date.now();
    let relayElapsed = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => relayStartedAt + relayElapsed);
    // The first socket never hands the relay's challenge to the client, which
    // therefore never answers; the next ones are ordinary.
    let sockets = 0;
    const alice = createParticipant(
      roomId,
      'alice',
      undefined,
      undefined,
      clock,
      (url, handlers) => {
        sockets += 1;
        return openWorkerSocket(
          url,
          sockets === 1 ? { ...handlers, onMessage: () => undefined } : handlers,
        );
      },
    );
    const errors: string[] = [];
    alice.client.onError((error) => errors.push(error.code));

    alice.client.connect();
    await vi.waitFor(async () => {
      expect(await countOpenSockets(roomId)).toBe(1);
    });
    // The delay passes for the relay, which notices at the next connection.
    relayElapsed += UNAUTHENTICATED_CONNECTION_TTL_MS;
    const other = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });
    other.webSocket?.accept();
    other.webSocket?.close(1000, 'Done');
    await vi.waitFor(() => {
      expect(closeCodes).toEqual([CLOSE_CODE_AUTHENTICATION_TIMEOUT]);
    });

    // Not a final state and not a quota: one more attempt, after the backoff.
    expect(alice.client.getState()).toMatchObject({
      status: 'reconnecting',
      attempt: 1,
      cause: 'handshake-failed',
      paused: false,
    });
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const online = await waitForStatus(alice.client, 'online');

    expect(online.step).toBe('register');
    expect(errors).toEqual([]);
  });

  it('gives a connection more time to authenticate than the client grants its own handshake', () => {
    // The relay must never cut a handshake its client is still waiting for.
    expect(UNAUTHENTICATED_CONNECTION_TTL_MS).toBeGreaterThanOrEqual(2 * HANDSHAKE_TIMEOUT_MS);
  });

  it('serves participants, requests and identifiers named like members of Object.prototype', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const first = createParticipant(roomId, 'constructor');
    const second = createParticipant(roomId, '__proto__');
    const third = createParticipant(roomId, 'toString');
    const presence: RelayParticipant[][] = [];
    first.client.onPresence((participants) => presence.push(participants));
    const view = new ServerViewStore(first.client);

    // The three clients go through hello, the signed challenge and register.
    first.client.connect();
    view.start();
    await waitForView(view, (state) => state.status === 'ready');
    for (const participant of [second, third]) {
      participant.client.connect();
      expect(await waitForStatus(participant.client, 'online')).toMatchObject({
        step: 'register',
        oneTimePrekeyCount: 1,
      });
    }

    // Bundles by name. A name nobody took is unknown; its answer follows the
    // presence frames on the socket, so presence is complete by then.
    expect(await first.client.requestBundle('hasOwnProperty')).toBeNull();
    expect(
      [...(presence.at(-1) ?? [])].sort((one, other) => (one.pseudo < other.pseudo ? -1 : 1)),
    ).toEqual([
      { pseudo: '__proto__', online: true, role: 'member' },
      { pseudo: 'constructor', online: true, role: 'member' },
      { pseudo: 'toString', online: true, role: 'member' },
    ]);
    const [ofSecond, ofThird, ofNobody] = await Promise.all([
      first.client.requestBundle('__proto__'),
      first.client.requestBundle('toString'),
      first.client.requestBundle('valueOf'),
    ]);
    expect(ofSecond).toEqual({
      identityKey: second.registration.identityKey,
      signedPrekey: second.registration.signedPrekey,
      oneTimePrekey: second.registration.oneTimePrekeys[0],
    });
    expect(ofThird).toEqual({
      identityKey: third.registration.identityKey,
      signedPrekey: third.registration.signedPrekey,
      oneTimePrekey: third.registration.oneTimePrekeys[0],
    });
    expect(ofNobody).toBeNull();
    expect(await third.client.requestBundle('constructor')).toEqual({
      identityKey: first.registration.identityKey,
      signedPrekey: first.registration.signedPrekey,
      oneTimePrekey: first.registration.oneTimePrekeys[0],
    });

    // Envelopes around the ring, under client identifiers of the same kind.
    const toSecond = await first.client.sendEnvelope('__proto__', 'b3BhcXVl', 'toString');
    const toThird = await second.client.sendEnvelope('toString', 'b3BhcXVl', 'constructor');
    const toFirst = await third.client.sendEnvelope('constructor', 'b3BhcXVl', '__proto__');
    expect([toSecond, toThird, toFirst].map(({ duplicate }) => duplicate)).toEqual([
      false,
      false,
      false,
    ]);
    await expect(first.client.sendEnvelope('__proto__', 'b3BhcXVl', 'toString')).resolves.toEqual({
      id: toSecond.id,
      duplicate: true,
    });
    await expect(
      first.client.sendEnvelope('hasOwnProperty', 'b3BhcXVl', 'valueOf'),
    ).rejects.toMatchObject({ code: 'UNKNOWN_PARTICIPANT' });
    // The relay answers the frames of one connection in order: once a
    // client's own request is answered, the envelope sent to it was delivered.
    for (const participant of [first, second, third]) {
      await participant.client.requestBundle('valueOf');
    }
    expect(second.envelopes).toMatchObject([{ id: toSecond.id, sender: 'constructor' }]);
    expect(third.envelopes).toMatchObject([{ id: toThird.id, sender: '__proto__' }]);
    expect(first.envelopes).toMatchObject([{ id: toFirst.id, sender: 'toString' }]);
    expect(await countStoredEnvelopes(roomId)).toBe(3);

    // The server view of the first one shows the three and their envelopes.
    const pending = view.getState();
    expect(pending.status).toBe('ready');
    expect(pending.snapshot?.participants.map(({ pseudo }) => pseudo).sort()).toEqual([
      '__proto__',
      'constructor',
      'toString',
    ]);
    expect(pending.snapshot?.envelopes.map(({ sender, recipient }) => [sender, recipient])).toEqual(
      [
        ['constructor', '__proto__'],
        ['__proto__', 'toString'],
        ['toString', 'constructor'],
      ],
    );

    // Acknowledgements empty the queue, and the view follows.
    expect(second.client.ackEnvelope(toSecond.id)).toBe(true);
    expect(third.client.ackEnvelope(toThird.id)).toBe(true);
    expect(first.client.ackEnvelope(toFirst.id)).toBe(true);
    const emptied = await waitForView(view, (state) => state.snapshot?.envelopeTotal === 0);
    expect(await countStoredEnvelopes(roomId)).toBe(0);

    // What the store reduced equals what the relay tells another client now.
    const otherView = new ServerViewStore(third.client);
    otherView.start();
    const relayView = await waitForView(otherView, (state) => state.status === 'ready');
    expect(emptied.status).toBe('ready');
    expect(emptied.snapshot).toEqual(relayView.snapshot);
    expect(relayView.snapshot?.participants).toHaveLength(3);
  });

  it('registers an intruder, is served its keys for the target and shows the mode', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const alice = createParticipant(roomId, 'alice');
    const bob = createParticipant(roomId, 'bob');
    const presence: RelayParticipant[][] = [];
    alice.client.onPresence((participants) => presence.push(participants));
    const view = new ServerViewStore(alice.client);
    alice.client.connect();
    view.start();
    await waitForView(view, (state) => state.status === 'ready');
    bob.client.connect();
    await waitForStatus(bob.client, 'online');

    // A healthy room: the identity key of Bob, and none of his one-time prekeys.
    expect(await alice.client.requestIdentityKey('bob')).toBe(bob.registration.identityKey);
    expect(await alice.client.requestIdentityKey('nobody')).toBeNull();

    const mallory = createParticipant(roomId, 'mallory', undefined, { target: 'bob' });
    mallory.client.connect();
    expect(await waitForStatus(mallory.client, 'online')).toMatchObject({ step: 'register' });

    // Keys of the target are now the intruder's, for everyone but the intruder.
    expect(await alice.client.requestIdentityKey('bob')).toBe(mallory.registration.identityKey);
    expect(await alice.client.requestBundle('bob')).toEqual({
      identityKey: mallory.registration.identityKey,
      signedPrekey: mallory.registration.signedPrekey,
      oneTimePrekey: mallory.registration.oneTimePrekeys[0],
    });
    expect(await mallory.client.requestIdentityKey('bob')).toBe(bob.registration.identityKey);
    expect(await bob.client.requestIdentityKey('alice')).toBe(alice.registration.identityKey);
    expect(presence.at(-1)).toEqual([
      { pseudo: 'alice', online: true, role: 'member' },
      { pseudo: 'bob', online: true, role: 'member' },
      { pseudo: 'mallory', online: true, role: 'intruder' },
    ]);

    // The envelope for Bob reaches the intruder; Bob's own request, answered
    // after it on his connection, shows that nothing was delivered to him.
    const accepted = await alice.client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    await bob.client.requestIdentityKey('alice');
    await mallory.client.requestIdentityKey('alice');
    expect(mallory.envelopes).toMatchObject([{ id: accepted.id, sender: 'alice' }]);
    expect(bob.envelopes).toEqual([]);
    expect(mallory.client.ackEnvelope(accepted.id)).toBe(true);

    // The store followed every event: its view is the relay's, mode included.
    const emptied = await waitForView(
      view,
      (state) => journalKinds(state).at(-1) === 'envelope.acknowledged',
    );
    expect(emptied.snapshot?.room.impersonationTarget).toBe('bob');
    expect(emptied.snapshot?.participants.map(({ pseudo, role }) => [pseudo, role])).toEqual([
      ['alice', 'member'],
      ['bob', 'member'],
      ['mallory', 'intruder'],
    ]);
    expect(journalKinds(emptied)).toContain('impersonation.started');
    expect(emptied.journal.map((entry) => entry.event)).toContainEqual({
      kind: 'envelope.delivered',
      id: accepted.id,
      recipient: 'mallory',
      addressedTo: 'bob',
    });
    const otherView = new ServerViewStore(bob.client);
    otherView.start();
    const relayView = await waitForView(otherView, (state) => state.status === 'ready');
    expect(emptied.snapshot).toEqual(relayView.snapshot);
    expect(await countStoredEnvelopes(roomId)).toBe(0);

    // An intruder without a registered target, then a second intruder, are
    // refused, and their clients do not try again.
    const otherRoomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const carol = createParticipant(otherRoomId, 'carol');
    carol.client.connect();
    await waitForStatus(carol.client, 'online');
    const lost = createParticipant(otherRoomId, 'lost', undefined, { target: 'nobody' });
    lost.client.connect();
    expect(await waitForStatus(lost.client, 'closed')).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INVALID_INTRUDER_TARGET', step: 'register' },
    });
    const first = createParticipant(otherRoomId, 'mallory', undefined, { target: 'carol' });
    first.client.connect();
    await waitForStatus(first.client, 'online');
    const eve = createParticipant(otherRoomId, 'eve', undefined, { target: 'carol' });
    eve.client.connect();
    expect(await waitForStatus(eve.client, 'closed')).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INTRUDER_ALREADY_PRESENT', step: 'register' },
    });
  });
});
