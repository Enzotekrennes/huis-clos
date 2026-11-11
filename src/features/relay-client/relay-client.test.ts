/**
 * Tests of `RelayClient` against an in-memory relay and a manual clock:
 * authentication, validation of frames in both directions, requests and
 * their timeouts, send pacing, reconnection, a room too busy to take a new
 * connection, the server-view subscription with its snapshot budget and the
 * relay's refusals, shutdown, and pseudos or identifiers that are members of
 * `Object.prototype`. No network and no real timer is involved.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  consumeFixedWindow,
  consumeRateLimit,
  SNAPSHOT_LIMIT,
} from '../../../worker/rate-limit.ts';
import { encodeBase64Url } from '../../shared/base64url.ts';
import type {
  PrekeyBundle,
  ServerViewEventFrame,
  ServerViewSnapshotFrame,
} from '../../shared/frames.ts';
import {
  CLOSE_CODE_ROOM_BUSY,
  CLOSE_CODE_ROOM_EXPIRED,
  CLOSE_CODE_SESSION_REPLACED,
  MAX_FRAME_BYTES,
  RATE_LIMIT_MAX_FRAMES,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../../shared/limits.ts';
import { encodeChallengeMessage } from '../../shared/relay-auth.ts';
import {
  CLOSE_CODE_NORMAL,
  HANDSHAKE_TIMEOUT_MS,
  MAX_ROOM_BUSY_RETRIES,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  REQUEST_TIMEOUT_MS,
  ROOM_BUSY_RETRY_DELAY_MS,
  SEND_WINDOW_MARGIN_MS,
  SEND_WINDOW_MS,
  SNAPSHOT_REQUEST_BUDGET,
  SNAPSHOT_REQUEST_WINDOW_MS,
} from './constants.ts';
import type { RelayClientError } from './errors.ts';
import { RelayClient } from './relay-client.ts';
import { FakeRelay, type FakeSocket, ManualClock } from './testing/fake-relay.ts';
import type {
  DeliveredEnvelope,
  RelayConnectionState,
  RelayParticipant,
  RelayRegistration,
} from './types.ts';

const ROOM_ID = 'AAECAwQFBgcICQoLDA0ODw';
const PSEUDO = 'alice';
const URL = `wss://huis-clos.test/ws/${ROOM_ID}`;

/** Nonce of every fake challenge. */
const NONCE = Uint8Array.from({ length: 32 }, (_, index) => index);
/** Signature returned by the fake `sign`: the right length, never verified here. */
const SIGNATURE = new Uint8Array(64).fill(7);

/**
 * What a `reconnecting` state adds while the backoff runs and nothing is
 * established about the outage. The bounded reconnection, the diagnosis and
 * the pauses have their own test file (`reconnection.test.ts`).
 */
const BACKOFF_RUNNING = {
  diagnosis: 'unknown',
  paused: false,
  resumesAt: null,
  canRetryNow: true,
} as const;

const ENVELOPE_ID = '3f2b8c1e-5d4a-4e6b-9c7d-1a2b3c4d5e6f';
const OTHER_ENVELOPE_ID = '7a1c9e2d-4b3f-4a5e-8d6c-0f1e2d3c4b5a';

/**
 * Builds a public key in wire form.
 *
 * @param fill - Byte repeated 32 times.
 * @returns The base64url text.
 */
function publicKey(fill: number): string {
  return encodeBase64Url(new Uint8Array(32).fill(fill));
}

const REGISTRATION: RelayRegistration = {
  identityKey: publicKey(1),
  signedPrekey: {
    id: 1,
    publicKey: publicKey(2),
    signature: encodeBase64Url(new Uint8Array(64).fill(3)),
  },
  oneTimePrekeys: [{ id: 1, publicKey: publicKey(4) }],
};

const BOB_BUNDLE: PrekeyBundle = {
  identityKey: publicKey(5),
  signedPrekey: {
    id: 9,
    publicKey: publicKey(6),
    signature: encodeBase64Url(new Uint8Array(64).fill(8)),
  },
  oneTimePrekey: { id: 3, publicKey: publicKey(9) },
};

/**
 * Creates a client wired to a fake relay and a manual clock, with recorders
 * on every event.
 *
 * @param overrides - Replacements for the fake `sign` and `registration`.
 * @param overrides.sign - Signature function to use instead of the fake one.
 * @param overrides.registration - Registration function to use instead.
 * @returns The client, its fakes and what its listeners received.
 */
function setup(
  overrides: {
    sign?: (message: Uint8Array) => Uint8Array;
    registration?: () => RelayRegistration;
  } = {},
) {
  const clock = new ManualClock();
  const relay = new FakeRelay(clock);
  const sign = vi.fn(overrides.sign ?? (() => SIGNATURE));
  const registration = vi.fn(overrides.registration ?? (() => REGISTRATION));
  const random = { value: 0 };
  const client = new RelayClient({
    roomId: ROOM_ID,
    pseudo: PSEUDO,
    url: URL,
    sign,
    registration,
    createSocket: relay.createSocket,
    clock,
    random: () => random.value,
  });
  const states: RelayConnectionState[] = [];
  const errors: RelayClientError[] = [];
  const presences: RelayParticipant[][] = [];
  const envelopes: DeliveredEnvelope[] = [];
  client.onState((state) => states.push(state));
  client.onError((error) => errors.push(error));
  client.onPresence((participants) => presences.push(participants));
  client.onEnvelope((envelope) => envelopes.push(envelope));
  return { client, clock, relay, sign, registration, random, states, errors, presences, envelopes };
}

/**
 * Plays the relay's side of a successful handshake on a socket.
 *
 * @param socket - Socket the client just opened.
 * @param registered - Whether the relay already knows the pseudo.
 * @param oneTimePrekeyCount - Stock announced by the confirmation frame.
 */
function authenticate(socket: FakeSocket, registered: boolean, oneTimePrekeyCount = 1): void {
  socket.open();
  socket.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
  socket.receive({ type: 'hello.ack', pseudo: PSEUDO, registered });
  socket.receive({
    type: registered ? 'authenticated' : 'registered',
    pseudo: PSEUDO,
    oneTimePrekeyCount,
  });
}

/**
 * Creates a client and brings it online through a first registration.
 *
 * @returns The setup, plus the socket of the authenticated connection.
 */
function setupOnline() {
  const context = setup();
  context.client.connect();
  const socket = context.relay.lastSocket();
  authenticate(socket, false);
  return { ...context, socket };
}

/**
 * Plays the handshake up to the client's `register` or `auth` frame.
 *
 * @param socket - Socket the client just opened.
 * @param registered - Whether the relay already knows the pseudo.
 */
function reachAuthFrame(socket: FakeSocket, registered: boolean): void {
  socket.open();
  socket.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
  socket.receive({ type: 'hello.ack', pseudo: PSEUDO, registered });
}

describe('authentication', () => {
  it('stays idle until connect() and opens the injected URL', () => {
    const { client, relay } = setup();

    expect(client.getState()).toEqual({ status: 'idle' });
    expect(relay.sockets).toHaveLength(0);

    client.connect();
    client.connect();

    expect(relay.sockets).toHaveLength(1);
    expect(relay.lastSocket().url).toBe(URL);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
  });

  it('registers a pseudo the relay does not know yet', () => {
    const { client, relay, registration, states } = setup();
    client.connect();
    const socket = relay.lastSocket();

    socket.open();
    expect(socket.sent).toEqual([]);

    socket.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
    expect(socket.sent).toEqual([{ type: 'hello', pseudo: PSEUDO }]);

    socket.receive({ type: 'hello.ack', pseudo: PSEUDO, registered: false });
    expect(socket.lastSent()).toEqual({
      type: 'register',
      pseudo: PSEUDO,
      identityKey: REGISTRATION.identityKey,
      signedPrekey: REGISTRATION.signedPrekey,
      oneTimePrekeys: REGISTRATION.oneTimePrekeys,
      challengeSignature: encodeBase64Url(SIGNATURE),
    });
    expect(registration).toHaveBeenCalledTimes(1);

    socket.receive({ type: 'registered', pseudo: PSEUDO, oneTimePrekeyCount: 1 });
    expect(states).toEqual([
      { status: 'connecting', attempt: 0 },
      { status: 'authenticating' },
      { status: 'online', step: 'register', oneTimePrekeyCount: 1 },
    ]);
  });

  it('authenticates a pseudo the relay already knows, without publishing keys again', () => {
    const { client, relay, registration } = setup();
    client.connect();
    const socket = relay.lastSocket();

    authenticate(socket, true, 7);

    expect(socket.sent).toEqual([
      { type: 'hello', pseudo: PSEUDO },
      { type: 'auth', pseudo: PSEUDO, challengeSignature: encodeBase64Url(SIGNATURE) },
    ]);
    expect(registration).not.toHaveBeenCalled();
    expect(client.getState()).toEqual({ status: 'online', step: 'auth', oneTimePrekeyCount: 7 });
  });

  it.each([[false], [true]])(
    'signs encodeChallengeMessage, never the raw nonce (registered: %s)',
    (registered) => {
      const { client, relay, sign } = setup();
      client.connect();

      reachAuthFrame(relay.lastSocket(), registered);

      expect(sign).toHaveBeenCalledTimes(1);
      expect(sign).toHaveBeenCalledWith(encodeChallengeMessage(ROOM_ID, PSEUDO, NONCE));
      expect(sign).not.toHaveBeenCalledWith(NONCE);
    },
  );

  it.each([['PSEUDO_TAKEN'], ['ROOM_FULL'], ['INVALID_PREKEY_SIGNATURE']] as const)(
    'closes without reconnecting when register is refused with %s',
    (code) => {
      const { client, clock, relay } = setup();
      client.connect();
      const socket = relay.lastSocket();
      reachAuthFrame(socket, false);

      socket.receive({ type: 'error', code, message: 'Refused.' });

      expect(client.getState()).toEqual({
        status: 'closed',
        reason: { kind: 'rejected', code, step: 'register' },
      });
      expect(socket.closeCode).toBe(CLOSE_CODE_NORMAL);
      expect(clock.pendingTimerCount()).toBe(0);
      clock.advance(10 * RECONNECT_MAX_DELAY_MS);
      expect(relay.sockets).toHaveLength(1);
    },
  );

  it('closes without reconnecting when auth is refused: the pseudo belongs to another key', () => {
    const { client, clock, relay } = setup();
    client.connect();
    const socket = relay.lastSocket();
    reachAuthFrame(socket, true);

    socket.receive({ type: 'error', code: 'INVALID_CHALLENGE_SIGNATURE', message: 'Refused.' });

    expect(client.getState()).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INVALID_CHALLENGE_SIGNATURE', step: 'auth' },
    });
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('retries when the handshake is answered with a transient error', () => {
    const { client, relay, errors } = setup();
    client.connect();
    const socket = relay.lastSocket();
    reachAuthFrame(socket, true);

    socket.receive({ type: 'error', code: 'UNKNOWN_PARTICIPANT', message: 'Room was reset.' });

    expect(client.getState()).toEqual({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: RECONNECT_BASE_DELAY_MS,
      cause: 'handshake-failed',
      ...BACKOFF_RUNNING,
    });
    expect(socket.closeCode).toBe(CLOSE_CODE_NORMAL);
    expect(errors.map((error) => error.code)).toEqual(['UNKNOWN_PARTICIPANT']);
  });

  it('abandons a handshake that does not complete in time', () => {
    const { client, clock, relay } = setup();
    client.connect();
    const socket = relay.lastSocket();
    socket.open();
    socket.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });

    clock.advance(HANDSHAKE_TIMEOUT_MS - 1);
    expect(client.getState()).toEqual({ status: 'authenticating' });

    clock.advance(1);
    expect(client.getState()).toMatchObject({ status: 'reconnecting', cause: 'handshake-failed' });
    expect(socket.closeCode).toBe(CLOSE_CODE_NORMAL);
  });

  it('closes with a local failure when sign throws, keeping the cause', () => {
    const failure = new Error('Key store is locked');
    const { client, clock, relay } = setup({
      sign: () => {
        throw failure;
      },
    });
    client.connect();
    const socket = relay.lastSocket();

    reachAuthFrame(socket, false);

    const state = client.getState();
    expect(state).toMatchObject({ status: 'closed', reason: { kind: 'local-failure' } });
    if (state.status !== 'closed' || state.reason.kind !== 'local-failure') {
      throw new Error('Expected a local failure');
    }
    expect(state.reason.error.code).toBe('CREDENTIALS_FAILED');
    expect(state.reason.error.cause).toBe(failure);
    expect(socket.sent).toEqual([{ type: 'hello', pseudo: PSEUDO }]);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('closes with a local failure when the registration material is malformed', () => {
    const { client, relay } = setup({
      registration: () => ({ ...REGISTRATION, identityKey: 'not a key' }),
    });
    client.connect();
    const socket = relay.lastSocket();

    reachAuthFrame(socket, false);

    const state = client.getState();
    if (state.status !== 'closed' || state.reason.kind !== 'local-failure') {
      throw new Error('Expected a local failure');
    }
    expect(state.reason.error.code).toBe('OUTGOING_FRAME_INVALID');
    expect(socket.sent).toEqual([{ type: 'hello', pseudo: PSEUDO }]);
  });
});

describe('reconnection', () => {
  it('reports a socket that never opened as a failed connection, not a lost one', () => {
    const { client, relay } = setup();
    client.connect();

    relay.lastSocket().drop();

    expect(client.getState()).toEqual({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: RECONNECT_BASE_DELAY_MS,
      cause: 'connect-failed',
      ...BACKOFF_RUNNING,
    });
  });

  it('reports a socket closed during the handshake as a failed handshake', () => {
    const { client, relay } = setup();
    client.connect();
    const socket = relay.lastSocket();
    socket.open();

    socket.drop();

    expect(client.getState()).toMatchObject({ status: 'reconnecting', cause: 'handshake-failed' });
  });

  it('reconnects after a drop and authenticates again', () => {
    const { client, clock, relay, socket, registration } = setupOnline();

    socket.drop();
    expect(client.getState()).toEqual({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: RECONNECT_BASE_DELAY_MS,
      cause: 'connection-lost',
      ...BACKOFF_RUNNING,
    });

    clock.advance(RECONNECT_BASE_DELAY_MS - 1);
    expect(relay.sockets).toHaveLength(1);
    clock.advance(1);
    expect(relay.sockets).toHaveLength(2);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 1 });

    authenticate(relay.lastSocket(), true);
    expect(client.getState()).toMatchObject({ status: 'online', step: 'auth' });
    expect(relay.lastSocket().lastSent()).toMatchObject({ type: 'auth' });
    expect(registration).toHaveBeenCalledTimes(1);
  });

  it('doubles the delay after each failure, up to the maximum', () => {
    const { client, clock, relay } = setup();
    client.connect();
    const delays: number[] = [];

    for (let failure = 0; failure < 8; failure += 1) {
      relay.lastSocket().drop();
      const state = client.getState();
      if (state.status !== 'reconnecting') {
        throw new Error('Expected a reconnection to be scheduled');
      }
      expect(state.attempt).toBe(failure + 1);
      delays.push(state.retryInMs);
      clock.advance(state.retryInMs);
    }

    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(Math.max(...delays)).toBe(RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(9);
  });

  it('shortens the delay with jitter and waits exactly that long', () => {
    const { client, clock, relay, random } = setup();
    client.connect();
    random.value = 0.5;

    relay.lastSocket().drop();

    expect(client.getState()).toMatchObject({ status: 'reconnecting', retryInMs: 750 });
    clock.advance(749);
    expect(relay.sockets).toHaveLength(1);
    clock.advance(1);
    expect(relay.sockets).toHaveLength(2);
  });

  it('starts the backoff over once a connection was authenticated', () => {
    const { client, clock, relay } = setup();
    client.connect();
    relay.lastSocket().drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    relay.lastSocket().drop();
    clock.advance(2 * RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), false);

    relay.lastSocket().drop();

    expect(client.getState()).toMatchObject({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: RECONNECT_BASE_DELAY_MS,
    });
  });

  it.each([
    [CLOSE_CODE_SESSION_REPLACED, 'session-replaced'],
    [CLOSE_CODE_ROOM_EXPIRED, 'room-expired'],
  ] as const)('does not reconnect after close code %i', (code, kind) => {
    const { client, clock, relay, socket } = setupOnline();

    socket.drop(code);

    expect(client.getState()).toEqual({ status: 'closed', reason: { kind } });
    expect(clock.pendingTimerCount()).toBe(0);
    clock.advance(10 * RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(1);
  });

  it.each([
    ['SESSION_REPLACED', 'session-replaced'],
    ['ROOM_EXPIRED', 'room-expired'],
  ] as const)('stops as soon as the relay announces %s', (code, kind) => {
    const { client, clock, relay, socket, states } = setupOnline();

    socket.receive({ type: 'error', code, message: 'Closing.' });
    socket.drop(1006);

    expect(client.getState()).toEqual({ status: 'closed', reason: { kind } });
    expect(states.filter((state) => state.status === 'closed')).toHaveLength(1);
    clock.advance(10 * RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(1);
  });

  it('ignores the late events of a socket it gave up on', () => {
    const { client, clock, relay, errors } = setup();
    client.connect();
    const abandoned = relay.lastSocket();
    clock.advance(HANDSHAKE_TIMEOUT_MS);
    const state = client.getState();

    abandoned.open();
    abandoned.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
    abandoned.drop();

    expect(client.getState()).toBe(state);
    expect(abandoned.sent).toEqual([]);
    expect(errors).toEqual([]);
  });
});

describe('requestBundle', () => {
  it('resolves with the bundle served by the relay', async () => {
    const { client, socket } = setupOnline();

    const bundle = client.requestBundle('bob');
    expect(socket.lastSent()).toEqual({ type: 'bundle.request', pseudo: 'bob' });
    socket.receive({ type: 'bundle.response', pseudo: 'bob', bundle: BOB_BUNDLE });

    await expect(bundle).resolves.toEqual(BOB_BUNDLE);
  });

  it('resolves with null for a pseudo the room does not know', async () => {
    const { client, socket } = setupOnline();

    const bundle = client.requestBundle('nobody');
    socket.receive({ type: 'bundle.response', pseudo: 'nobody', bundle: null });

    await expect(bundle).resolves.toBeNull();
  });

  it('rejects when no answer arrives in time, and drops a late answer', async () => {
    const { client, clock, socket, errors } = setupOnline();

    const bundle = client.requestBundle('bob');
    clock.advance(REQUEST_TIMEOUT_MS - 1);
    clock.advance(1);
    socket.receive({ type: 'bundle.response', pseudo: 'bob', bundle: BOB_BUNDLE });

    await expect(bundle).rejects.toMatchObject({
      name: 'RelayClientError',
      code: 'REQUEST_TIMEOUT',
    });
    expect(errors).toEqual([]);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('sends one request for concurrent calls on the same pseudo', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    const first = client.requestBundle('bob');
    const second = client.requestBundle('bob');
    socket.receive({ type: 'bundle.response', pseudo: 'bob', bundle: BOB_BUNDLE });

    expect(socket.sent).toHaveLength(framesBefore + 1);
    await expect(first).resolves.toEqual(BOB_BUNDLE);
    await expect(second).resolves.toEqual(BOB_BUNDLE);
  });

  it('rejects at once when the client is not online', async () => {
    const { client, relay } = setup();
    client.connect();

    await expect(client.requestBundle('bob')).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(relay.lastSocket().sent).toEqual([]);
  });

  it('refuses a malformed pseudo without sending anything', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    await expect(client.requestBundle('bob marley')).rejects.toMatchObject({
      code: 'OUTGOING_FRAME_INVALID',
    });
    expect(socket.sent).toHaveLength(framesBefore);
  });
});

describe('sendEnvelope', () => {
  it('resolves when the relay accepts the envelope', async () => {
    const { client, clock, socket } = setupOnline();

    const accepted = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    expect(socket.lastSent()).toEqual({
      type: 'envelope.send',
      recipient: 'bob',
      payload: 'b3BhcXVl',
      clientId: 'client-1',
    });
    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-1',
      duplicate: false,
    });

    await expect(accepted).resolves.toEqual({ id: ENVELOPE_ID, duplicate: false });
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('reports an envelope the relay already held as a duplicate', async () => {
    const { client, socket } = setupOnline();

    const accepted = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-1',
      duplicate: true,
    });

    await expect(accepted).resolves.toEqual({ id: ENVELOPE_ID, duplicate: true });
  });

  it('matches answers to requests by clientId, whatever their order', async () => {
    const { client, socket } = setupOnline();

    const first = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    const second = client.sendEnvelope('bob', 'b3BhcXVl', 'client-2');
    socket.receive({
      type: 'envelope.accepted',
      id: OTHER_ENVELOPE_ID,
      clientId: 'client-2',
      duplicate: false,
    });
    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-1',
      duplicate: false,
    });

    await expect(first).resolves.toMatchObject({ id: ENVELOPE_ID });
    await expect(second).resolves.toMatchObject({ id: OTHER_ENVELOPE_ID });
  });

  it('rejects with the code of the error frame carrying the same clientId', async () => {
    const { client, socket, errors } = setupOnline();

    const refused = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    const kept = client.sendEnvelope('bob', 'b3BhcXVl', 'client-2');
    socket.receive({
      type: 'error',
      code: 'QUEUE_FULL',
      message: 'Too many envelopes are waiting in this room.',
      clientId: 'client-1',
    });
    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-2',
      duplicate: false,
    });

    await expect(refused).rejects.toMatchObject({ code: 'QUEUE_FULL' });
    await expect(kept).resolves.toMatchObject({ id: ENVELOPE_ID });
    expect(errors).toEqual([]);
  });

  it('rejects the envelopes waiting for an answer when the connection drops', async () => {
    const { client, clock, relay, socket } = setupOnline();

    const pending = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    socket.drop();

    await expect(pending).rejects.toMatchObject({ code: 'CONNECTION_LOST' });

    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), true);
    const resent = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    relay.lastSocket().receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-1',
      duplicate: true,
    });

    await expect(resent).resolves.toEqual({ id: ENVELOPE_ID, duplicate: true });
  });

  it('refuses a frame over the size limit before sending it', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    await expect(
      client.sendEnvelope('bob', 'A'.repeat(MAX_FRAME_BYTES), 'client-1'),
    ).rejects.toMatchObject({ code: 'OUTGOING_FRAME_TOO_LARGE' });
    expect(socket.sent).toHaveLength(framesBefore);
  });

  it('refuses a malformed clientId before sending it', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    await expect(client.sendEnvelope('bob', 'b3BhcXVl', 'not valid!')).rejects.toMatchObject({
      code: 'OUTGOING_FRAME_INVALID',
    });
    expect(socket.sent).toHaveLength(framesBefore);
  });

  it('sends one frame for concurrent calls with the same clientId', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    const first = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    const second = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-1',
      duplicate: false,
    });

    expect(socket.sent).toHaveLength(framesBefore + 1);
    await expect(first).resolves.toMatchObject({ id: ENVELOPE_ID });
    await expect(second).resolves.toMatchObject({ id: ENVELOPE_ID });
  });
});

describe('ackEnvelope and addPrekeys', () => {
  it('sends the acknowledgement of a delivered envelope', () => {
    const { client, socket } = setupOnline();

    expect(client.ackEnvelope(ENVELOPE_ID)).toBe(true);

    expect(socket.lastSent()).toEqual({ type: 'envelope.ack', id: ENVELOPE_ID });
  });

  it('does not queue an acknowledgement while offline', () => {
    const { client, clock, relay, socket } = setupOnline();
    socket.drop();

    expect(client.ackEnvelope(ENVELOPE_ID)).toBe(false);

    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), true);
    expect(relay.lastSocket().sent.map((frame) => frame.type)).toEqual(['hello', 'auth']);
  });

  it('throws on an identifier that is not a relay envelope id', () => {
    const { client } = setupOnline();

    expect(() => client.ackEnvelope('42')).toThrow(
      expect.objectContaining({ code: 'OUTGOING_FRAME_INVALID' }),
    );
  });

  it('resolves addPrekeys with the new stock', async () => {
    const { client, socket } = setupOnline();
    const oneTimePrekeys = [{ id: 2, publicKey: publicKey(10) }];

    const stock = client.addPrekeys(oneTimePrekeys);
    expect(socket.lastSent()).toEqual({ type: 'prekeys.add', oneTimePrekeys });
    socket.receive({ type: 'prekeys.added', oneTimePrekeyCount: 2 });

    await expect(stock).resolves.toBe(2);
  });

  it('rejects addPrekeys when the relay answers PREKEY_LIMIT', async () => {
    const { client, socket, errors } = setupOnline();

    const stock = client.addPrekeys([{ id: 2, publicKey: publicKey(10) }]);
    socket.receive({ type: 'error', code: 'PREKEY_LIMIT', message: 'Too many prekeys.' });

    await expect(stock).rejects.toMatchObject({ code: 'PREKEY_LIMIT' });
    expect(errors).toEqual([]);
  });

  it('refuses an empty batch locally', async () => {
    const { client } = setupOnline();

    await expect(client.addPrekeys([])).rejects.toMatchObject({ code: 'OUTGOING_FRAME_INVALID' });
  });
});

describe('incoming frames', () => {
  it('emits presence and delivered envelopes with the relay id', () => {
    const { socket, presences, envelopes } = setupOnline();

    socket.receive({
      type: 'presence',
      participants: [
        { pseudo: PSEUDO, online: true },
        { pseudo: 'bob', online: false },
      ],
    });
    socket.receive({
      type: 'envelope.deliver',
      id: ENVELOPE_ID,
      sender: 'bob',
      payload: 'b3BhcXVl',
      receivedAt: 1_700_000_000_000,
    });

    expect(presences).toEqual([
      [
        { pseudo: PSEUDO, online: true },
        { pseudo: 'bob', online: false },
      ],
    ]);
    expect(envelopes).toEqual([
      { id: ENVELOPE_ID, sender: 'bob', payload: 'b3BhcXVl', receivedAt: 1_700_000_000_000 },
    ]);
  });

  it('delivers the same envelope again after a reconnection: deduplication is the caller’s', () => {
    const { clock, relay, socket, envelopes } = setupOnline();
    const deliver = {
      type: 'envelope.deliver',
      id: ENVELOPE_ID,
      sender: 'bob',
      payload: 'b3BhcXVl',
      receivedAt: 1,
    } as const;

    socket.receive(deliver);
    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), true);
    relay.lastSocket().receive(deliver);

    expect(envelopes.map((envelope) => envelope.id)).toEqual([ENVELOPE_ID, ENVELOPE_ID]);
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a binary message', new ArrayBuffer(8)],
    ['an unknown frame type', JSON.stringify({ type: 'server.stats', load: 1 })],
    [
      'an envelope with a malformed id',
      JSON.stringify({
        type: 'envelope.deliver',
        id: 'not-a-uuid',
        sender: 'bob',
        payload: 'b3BhcXVl',
        receivedAt: 1,
      }),
    ],
    [
      'a presence list with a malformed pseudo',
      JSON.stringify({ type: 'presence', participants: [{ pseudo: 'bob\n', online: true }] }),
    ],
  ])('reports %s as a protocol error and does not propagate it', (_label, data) => {
    const { client, socket, errors, presences, envelopes } = setupOnline();
    const state = client.getState();

    socket.receiveRaw(data);

    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
    expect(presences).toEqual([]);
    expect(envelopes).toEqual([]);
    expect(client.getState()).toBe(state);
  });

  it('strips fields the schema does not know before handing an envelope over', () => {
    const { socket, envelopes } = setupOnline();

    socket.receive({
      type: 'envelope.deliver',
      id: ENVELOPE_ID,
      sender: 'bob',
      payload: 'b3BhcXVl',
      receivedAt: 1,
      plaintext: 'should never be here',
    });

    expect(envelopes).toEqual([
      { id: ENVELOPE_ID, sender: 'bob', payload: 'b3BhcXVl', receivedAt: 1 },
    ]);
  });

  it('ignores session frames received before authentication', () => {
    const { client, relay, errors, envelopes } = setup();
    client.connect();
    const socket = relay.lastSocket();
    socket.open();

    socket.receive({
      type: 'envelope.deliver',
      id: ENVELOPE_ID,
      sender: 'bob',
      payload: 'b3BhcXVl',
      receivedAt: 1,
    });

    expect(envelopes).toEqual([]);
    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
  });

  it('ignores a confirmation for another pseudo', () => {
    const { client, relay, errors } = setup();
    client.connect();
    const socket = relay.lastSocket();
    reachAuthFrame(socket, false);

    socket.receive({ type: 'registered', pseudo: 'mallory', oneTimePrekeyCount: 0 });

    expect(client.getState()).toEqual({ status: 'authenticating' });
    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
  });

  it('answers a second challenge on the same socket with nothing', () => {
    const { socket, sign, errors } = setupOnline();
    const framesBefore = socket.sent.length;

    socket.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
    socket.receive({ type: 'hello.ack', pseudo: PSEUDO, registered: true });

    expect(socket.sent).toHaveLength(framesBefore);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR', 'PROTOCOL_ERROR']);
  });

  it('emits relay errors that settle no request, typed by their code', () => {
    const { socket, errors } = setupOnline();

    socket.receive({ type: 'error', code: 'RATE_LIMITED', message: 'Too many frames.' });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ name: 'RelayClientError', code: 'RATE_LIMITED' });
  });
});

describe('send pacing', () => {
  it('never sends more than the relay accepts, and delays the rest', () => {
    const { client, clock, socket } = setupOnline();
    const handshakeFrames = socket.sent.length;
    const acknowledgements = 3 * RATE_LIMIT_MAX_FRAMES;

    for (let index = 0; index < acknowledgements; index += 1) {
      client.ackEnvelope(ENVELOPE_ID);
    }

    expect(socket.sent).toHaveLength(RATE_LIMIT_MAX_FRAMES);
    clock.advance(SEND_WINDOW_MS - 1);
    expect(socket.sent).toHaveLength(RATE_LIMIT_MAX_FRAMES);
    clock.advance(1);
    expect(socket.sent).toHaveLength(2 * RATE_LIMIT_MAX_FRAMES);
    clock.advance(10 * SEND_WINDOW_MS);
    expect(socket.sent).toHaveLength(handshakeFrames + acknowledgements);

    let limiter = { windowStartedAt: 0, frameCount: 0 };
    for (const sentAt of socket.sentAt) {
      const outcome = consumeRateLimit(limiter, sentAt);
      expect(outcome.allowed).toBe(true);
      limiter = outcome.state;
    }
  });

  it('keeps frames in order and starts the answer timeout when a frame leaves', async () => {
    const { client, clock, socket } = setupOnline();
    for (let index = socket.sent.length; index < RATE_LIMIT_MAX_FRAMES; index += 1) {
      client.ackEnvelope(ENVELOPE_ID);
    }

    const first = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    const second = client.sendEnvelope('bob', 'b3BhcXVl', 'client-2');
    expect(socket.sent).toHaveLength(RATE_LIMIT_MAX_FRAMES);

    clock.advance(SEND_WINDOW_MS);
    expect(socket.sent.slice(RATE_LIMIT_MAX_FRAMES)).toMatchObject([
      { type: 'envelope.send', clientId: 'client-1' },
      { type: 'envelope.send', clientId: 'client-2' },
    ]);

    clock.advance(REQUEST_TIMEOUT_MS - 1);
    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: 'client-1',
      duplicate: false,
    });
    clock.advance(1);

    await expect(first).resolves.toMatchObject({ id: ENVELOPE_ID });
    await expect(second).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
  });

  it('drops the frames still queued when the connection is lost', async () => {
    const { client, clock, relay, socket } = setupOnline();
    for (let index = socket.sent.length; index < RATE_LIMIT_MAX_FRAMES; index += 1) {
      client.ackEnvelope(ENVELOPE_ID);
    }
    const queued = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');

    socket.drop();

    await expect(queued).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    clock.advance(RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket(), true);
    clock.advance(10 * SEND_WINDOW_MS);
    expect(relay.lastSocket().sent.map((frame) => frame.type)).toEqual(['hello', 'auth']);
  });
});

describe('close', () => {
  it('closes the socket, rejects pending requests and leaves no timer', async () => {
    const { client, clock, relay, socket, states } = setupOnline();
    const pending = client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    const bundle = client.requestBundle('bob');

    client.close();

    await expect(pending).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
    await expect(bundle).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
    expect(socket.closeCode).toBe(CLOSE_CODE_NORMAL);
    expect(states.at(-1)).toEqual({ status: 'closed', reason: { kind: 'client-closed' } });
    expect(clock.pendingTimerCount()).toBe(0);
    clock.advance(10 * RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(1);
  });

  it('removes every subscription', () => {
    const { client, socket, states, errors, presences, envelopes } = setupOnline();
    client.close();
    const stateCount = states.length;

    socket.receive({ type: 'presence', participants: [] });
    socket.receiveRaw('not json');
    socket.drop();
    client.close();
    client.connect();

    expect(states).toHaveLength(stateCount);
    expect(errors).toEqual([]);
    expect(presences).toEqual([]);
    expect(envelopes).toEqual([]);
    expect(client.getState()).toEqual({ status: 'closed', reason: { kind: 'client-closed' } });
  });

  it('cancels a scheduled reconnection', () => {
    const { client, clock, relay, socket } = setupOnline();
    socket.drop();

    client.close();

    expect(clock.pendingTimerCount()).toBe(0);
    clock.advance(10 * RECONNECT_MAX_DELAY_MS);
    expect(relay.sockets).toHaveLength(1);
  });

  it('cancels the paced sends still waiting for the budget', () => {
    const { client, clock, socket } = setupOnline();
    for (let index = 0; index < 2 * RATE_LIMIT_MAX_FRAMES; index += 1) {
      client.ackEnvelope(ENVELOPE_ID);
    }
    const framesBefore = socket.sent.length;

    client.close();

    expect(clock.pendingTimerCount()).toBe(0);
    clock.advance(10 * SEND_WINDOW_MS);
    expect(socket.sent).toHaveLength(framesBefore);
  });

  it('cancels the handshake timer of an attempt in progress', () => {
    const { client, clock, relay } = setup();
    client.connect();
    relay.lastSocket().open();

    client.close();

    expect(clock.pendingTimerCount()).toBe(0);
    expect(relay.lastSocket().closeCode).toBe(CLOSE_CODE_NORMAL);
  });

  it('lets a listener unsubscribe on its own', () => {
    const { client, relay } = setup();
    const seen: string[] = [];
    const unsubscribe = client.onState((state) => seen.push(state.status));
    client.connect();

    unsubscribe();
    relay.lastSocket().drop();

    expect(seen).toEqual(['connecting']);
  });
});

describe('server view', () => {
  const SNAPSHOT: ServerViewSnapshotFrame = {
    type: 'serverview.snapshot',
    seq: 0,
    at: 30,
    room: { createdAt: 5, lastActivityAt: 25 },
    participants: [],
    envelopes: [],
    envelopeTotal: 0,
    envelopesTruncated: false,
  };
  const EVENT: ServerViewEventFrame = {
    type: 'serverview.event',
    seq: 1,
    at: 40,
    event: { kind: 'connection.closed', pseudo: 'bob' },
  };

  it('sends the subscription when online and hands out snapshots and events', () => {
    const { client, socket, errors } = setupOnline();
    const snapshots: ServerViewSnapshotFrame[] = [];
    const events: ServerViewEventFrame[] = [];
    client.onServerViewSnapshot((snapshot) => snapshots.push(snapshot));
    client.onServerViewEvent((event) => events.push(event));

    expect(client.subscribeServerView()).toBe(true);
    socket.receive(SNAPSHOT);
    socket.receive(EVENT);

    expect(socket.lastSent()).toEqual({ type: 'serverview.subscribe' });
    expect(snapshots).toEqual([SNAPSHOT]);
    expect(events).toEqual([EVENT]);
    expect(errors).toEqual([]);
  });

  it('asks for a fresh snapshot each time it is called while subscribed', () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    client.subscribeServerView();
    client.subscribeServerView();

    expect(socket.sent.slice(framesBefore)).toEqual([
      { type: 'serverview.subscribe' },
      { type: 'serverview.subscribe' },
    ]);
  });

  it('remembers a subscription asked before the connection is authenticated', () => {
    const { client, relay } = setup();
    client.connect();
    const socket = relay.lastSocket();

    expect(client.subscribeServerView()).toBe(false);
    expect(socket.sent).toEqual([]);
    authenticate(socket, false);

    expect(socket.lastSent()).toEqual({ type: 'serverview.subscribe' });
  });

  it('subscribes again by itself after a reconnection', () => {
    const { client, clock, relay, socket } = setupOnline();
    client.subscribeServerView();

    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);

    expect(second).not.toBe(socket);
    expect(second.sent.map((frame) => frame.type)).toEqual([
      'hello',
      'auth',
      'serverview.subscribe',
    ]);
  });

  it('stops the subscription, also across reconnections', () => {
    const { client, clock, relay, socket } = setupOnline();
    client.subscribeServerView();

    expect(client.unsubscribeServerView()).toBe(true);
    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);

    expect(socket.lastSent()).toEqual({ type: 'serverview.unsubscribe' });
    expect(second.sent.map((frame) => frame.type)).toEqual(['hello', 'auth']);
  });

  it('never subscribes without being asked: the handshake frames are unchanged', () => {
    const { socket } = setupOnline();

    expect(socket.sent.map((frame) => frame.type)).toEqual(['hello', 'register']);
  });

  it('counts server-view frames in the send budget like any other frame', () => {
    const { client, clock, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    for (let index = 0; index < 2 * RATE_LIMIT_MAX_FRAMES; index += 1) {
      client.unsubscribeServerView();
    }

    expect(socket.sent).toHaveLength(RATE_LIMIT_MAX_FRAMES);
    clock.advance(SEND_WINDOW_MS);
    expect(socket.sent.length).toBeGreaterThan(RATE_LIMIT_MAX_FRAMES);
    expect(socket.sent.length).toBeLessThanOrEqual(framesBefore + 2 * RATE_LIMIT_MAX_FRAMES);
  });

  it('tells when the subscription frame is written, at once while the budget allows', () => {
    const { client, socket } = setupOnline();
    const framesWhenTold: number[] = [];

    const queued = client.subscribeServerView(() => framesWhenTold.push(socket.sent.length));

    expect(queued).toBe(true);
    expect(socket.lastSent()).toEqual({ type: 'serverview.subscribe' });
    expect(framesWhenTold).toEqual([socket.sent.length]);
  });

  it('tells only once the frame leaves when it had to wait for the send budget', () => {
    const { client, clock, socket } = setupOnline();
    while (socket.sent.length < RATE_LIMIT_MAX_FRAMES) {
      client.ackEnvelope(ENVELOPE_ID);
    }
    const toldAt: number[] = [];

    expect(client.subscribeServerView(() => toldAt.push(clock.now()))).toBe(true);
    clock.advance(SEND_WINDOW_MS - 1);
    expect(toldAt).toEqual([]);
    expect(socket.sent).toHaveLength(RATE_LIMIT_MAX_FRAMES);
    clock.advance(1);

    expect(socket.lastSent()).toEqual({ type: 'serverview.subscribe' });
    expect(toldAt).toEqual([SEND_WINDOW_MS]);
    clock.advance(10 * SEND_WINDOW_MS);
    expect(toldAt).toHaveLength(1);
  });

  it('does not tell for a subscription asked while the client is not online', () => {
    const { client, relay } = setup();
    client.connect();
    const socket = relay.lastSocket();
    const told = vi.fn();

    expect(client.subscribeServerView(told)).toBe(false);
    authenticate(socket, false);

    expect(socket.lastSent()).toEqual({ type: 'serverview.subscribe' });
    expect(told).not.toHaveBeenCalled();
  });

  it('does not tell when the connection drops before the frame is written', () => {
    const { client, clock, relay, socket } = setupOnline();
    while (socket.sent.length < RATE_LIMIT_MAX_FRAMES) {
      client.ackEnvelope(ENVELOPE_ID);
    }
    const told = vi.fn();
    client.subscribeServerView(told);

    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);
    clock.advance(10 * SEND_WINDOW_MS);

    expect(told).not.toHaveBeenCalled();
    expect(socket.sent).toHaveLength(RATE_LIMIT_MAX_FRAMES);
    expect(second.sent.map((frame) => frame.type)).toEqual([
      'hello',
      'auth',
      'serverview.subscribe',
    ]);
  });

  it('writes the automatic subscription before listeners see the new connection online', () => {
    const { client, clock, relay, socket } = setupOnline();
    client.subscribeServerView();
    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    const writtenWhenOnline: string[][] = [];
    client.onState((state) => {
      if (state.status === 'online') {
        writtenWhenOnline.push(second.sent.map((frame) => frame.type));
      }
    });

    authenticate(second, true);

    expect(writtenWhenOnline).toEqual([['hello', 'auth', 'serverview.subscribe']]);
  });

  it('reports a snapshot received before authentication as a protocol error', () => {
    const { client, relay, errors } = setup();
    const snapshots: ServerViewSnapshotFrame[] = [];
    client.onServerViewSnapshot((snapshot) => snapshots.push(snapshot));
    client.connect();
    relay.lastSocket().open();

    relay.lastSocket().receive(SNAPSHOT);

    expect(snapshots).toEqual([]);
    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
  });

  it('drops a server-view frame that does not match the shared schema', () => {
    const { client, socket, errors } = setupOnline();
    const events: ServerViewEventFrame[] = [];
    client.onServerViewEvent((event) => events.push(event));

    socket.receive({ ...EVENT, event: { kind: 'table.dump' } });

    expect(events).toEqual([]);
    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
  });

  it('removes the server-view listeners on close', () => {
    const { client, socket } = setupOnline();
    const snapshots: ServerViewSnapshotFrame[] = [];
    client.onServerViewSnapshot((snapshot) => snapshots.push(snapshot));

    client.close();
    socket.receive(SNAPSHOT);

    expect(snapshots).toEqual([]);
    expect(client.subscribeServerView()).toBe(false);
  });
});

describe('busy room', () => {
  /**
   * Plays a relay that accepts the socket only to say the room is busy.
   *
   * @param socket - Socket the client just opened.
   */
  function turnAway(socket: FakeSocket): void {
    socket.open();
    socket.drop(CLOSE_CODE_ROOM_BUSY);
  }

  it('waits for the room window to end without reporting a failure, then connects', () => {
    const { client, clock, relay, states, errors } = setup();
    client.connect();

    turnAway(relay.lastSocket());
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
    clock.advance(ROOM_BUSY_RETRY_DELAY_MS - 1);
    expect(relay.sockets).toHaveLength(1);
    clock.advance(1);
    expect(relay.sockets).toHaveLength(2);
    authenticate(relay.lastSocket(), false);

    expect(states.map((state) => state.status)).toEqual([
      'connecting',
      'connecting',
      'authenticating',
      'online',
    ]);
    expect(errors).toEqual([]);
  });

  it('does not count the wait as a failed attempt', () => {
    const { client, clock, relay } = setup();
    client.connect();
    turnAway(relay.lastSocket());
    clock.advance(ROOM_BUSY_RETRY_DELAY_MS);

    relay.lastSocket().drop();

    expect(client.getState()).toMatchObject({ status: 'reconnecting', attempt: 1 });
  });

  it('reports a room that stays busy as a failed attempt, after a few silent waits', () => {
    const { client, clock, relay, states } = setup();
    client.connect();
    for (let wait = 0; wait < MAX_ROOM_BUSY_RETRIES; wait += 1) {
      turnAway(relay.lastSocket());
      clock.advance(ROOM_BUSY_RETRY_DELAY_MS);
    }
    expect(states.map((state) => state.status)).not.toContain('reconnecting');
    expect(relay.sockets).toHaveLength(MAX_ROOM_BUSY_RETRIES + 1);

    turnAway(relay.lastSocket());

    expect(client.getState()).toMatchObject({
      status: 'reconnecting',
      attempt: 1,
      cause: 'handshake-failed',
      retryInMs: RECONNECT_BASE_DELAY_MS,
    });
  });

  it('starts counting the silent waits again once a connection is authenticated', () => {
    const { client, clock, relay, states } = setup();
    client.connect();
    for (let wait = 0; wait < MAX_ROOM_BUSY_RETRIES; wait += 1) {
      turnAway(relay.lastSocket());
      clock.advance(ROOM_BUSY_RETRY_DELAY_MS);
    }
    authenticate(relay.lastSocket(), false);
    relay.lastSocket().drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const statesBefore = states.length;

    turnAway(relay.lastSocket());
    clock.advance(ROOM_BUSY_RETRY_DELAY_MS);
    authenticate(relay.lastSocket(), true);

    expect(states.slice(statesBefore).map((state) => state.status)).toEqual([
      'connecting',
      'authenticating',
      'online',
    ]);
  });

  it('gives up the wait when the client is closed', () => {
    const { client, clock, relay } = setup();
    client.connect();
    turnAway(relay.lastSocket());

    client.close();
    clock.advance(10 * ROOM_BUSY_RETRY_DELAY_MS);

    expect(relay.sockets).toHaveLength(1);
    expect(clock.pendingTimerCount()).toBe(0);
    expect(client.getState()).toEqual({ status: 'closed', reason: { kind: 'client-closed' } });
  });

  it('asks for the server view on the connection it finally gets', () => {
    const { client, clock, relay } = setup();
    client.subscribeServerView();
    client.connect();
    turnAway(relay.lastSocket());
    clock.advance(ROOM_BUSY_RETRY_DELAY_MS);

    authenticate(relay.lastSocket(), false);

    expect(relay.lastSocket().sent.map((frame) => frame.type)).toEqual([
      'hello',
      'register',
      'serverview.subscribe',
    ]);
  });
});

describe('snapshot budget', () => {
  /** Refusal of a snapshot request, as the relay sends it. */
  const REFUSAL = {
    type: 'error',
    code: 'SERVER_VIEW_RATE_LIMITED',
    message: 'Too many server-view snapshots.',
  } as const;

  /**
   * Counts the snapshot requests a socket received.
   *
   * @param socket - Socket to inspect.
   * @returns The number of `serverview.subscribe` frames the client wrote.
   */
  function subscribeCount(socket: FakeSocket): number {
    return socket.sent.filter((frame) => frame.type === 'serverview.subscribe').length;
  }

  /**
   * Makes the client write as many snapshot requests as the relay serves in
   * one window.
   *
   * @param client - Online client whose connection asked for no snapshot yet.
   */
  function useUpSnapshotBudget(client: RelayClient): void {
    for (let index = 0; index < SNAPSHOT_REQUEST_BUDGET; index += 1) {
      client.subscribeServerView();
    }
  }

  it('writes the requests the relay serves at once, and holds the next one back', () => {
    const { client, clock, socket } = setupOnline();
    const told = vi.fn();

    useUpSnapshotBudget(client);
    expect(client.subscribeServerView(told)).toBe(true);

    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS - 1);
    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    expect(told).not.toHaveBeenCalled();
    clock.advance(1);

    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET + 1);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('is never refused by the relay limiter, however often the view is asked for', () => {
    const { client, clock, socket } = setupOnline();

    // A view asked for every three seconds for five minutes.
    for (let elapsed = 0; elapsed < 5 * 60_000; elapsed += 3_000) {
      client.subscribeServerView();
      clock.advance(3_000);
    }

    const requestedAt = socket.sentAt.filter(
      (_, index) => socket.sent[index]?.type === 'serverview.subscribe',
    );
    expect(requestedAt.length).toBeGreaterThan(SNAPSHOT_REQUEST_BUDGET);
    let limiter = { windowStartedAt: 0, count: 0 };
    for (const at of requestedAt) {
      // The relay counts on arrival: every frame arriving up to the margin
      // late, or right away, must still be served.
      const outcome = consumeFixedWindow(limiter, at, SNAPSHOT_LIMIT);
      expect(outcome.allowed).toBe(true);
      limiter = outcome.state;
    }
  });

  it('joins a request that is waiting instead of adding a frame', () => {
    const { client, clock, socket } = setupOnline();
    const told = [vi.fn(), vi.fn(), vi.fn()];
    useUpSnapshotBudget(client);

    for (const callback of told) {
      client.subscribeServerView(callback);
    }
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS);

    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET + 1);
    for (const callback of told) {
      expect(callback).toHaveBeenCalledTimes(1);
    }
  });

  it('gives up a waiting request when the view is unsubscribed', () => {
    const { client, clock, socket } = setupOnline();
    const told = vi.fn();
    useUpSnapshotBudget(client);
    client.subscribeServerView(told);

    expect(client.unsubscribeServerView()).toBe(true);
    clock.advance(10 * SNAPSHOT_REQUEST_WINDOW_MS);

    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    expect(socket.lastSent()).toEqual({ type: 'serverview.unsubscribe' });
    expect(told).not.toHaveBeenCalled();
  });

  it('starts a new budget with each connection', () => {
    const { client, clock, relay, socket } = setupOnline();
    useUpSnapshotBudget(client);
    client.subscribeServerView();

    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);
    useUpSnapshotBudget(client);
    clock.advance(10 * SNAPSHOT_REQUEST_WINDOW_MS);

    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    // The automatic request of the new connection, then the budget. The
    // request the first connection held back went with it.
    expect(subscribeCount(second)).toBe(1 + SNAPSHOT_REQUEST_BUDGET);
  });

  it('asks again by itself after the delay a refusal states, and tells who listens', () => {
    const { client, clock, socket, errors } = setupOnline();
    const refusals: number[] = [];
    client.onServerViewRefusal((retryAfterMs) => refusals.push(retryAfterMs));
    client.subscribeServerView();

    socket.receive({ ...REFUSAL, retryAfterMs: 20_000 });

    expect(refusals).toEqual([20_000 + SEND_WINDOW_MARGIN_MS]);
    expect(errors).toEqual([]);
    clock.advance(20_000 + SEND_WINDOW_MARGIN_MS - 1);
    expect(subscribeCount(socket)).toBe(1);
    clock.advance(1);
    expect(subscribeCount(socket)).toBe(2);
    expect(client.getState().status).toBe('online');
  });

  it('tells a caller that joins the planned request when it is written', () => {
    const { client, clock, socket } = setupOnline();
    const toldAt: number[] = [];
    client.onServerViewRefusal(() => {
      client.subscribeServerView(() => toldAt.push(clock.now()));
    });
    client.subscribeServerView();

    socket.receive({ ...REFUSAL, retryAfterMs: 5_000 });
    clock.advance(60_000);

    expect(subscribeCount(socket)).toBe(2);
    expect(toldAt).toEqual([5_000 + SEND_WINDOW_MARGIN_MS]);
  });

  it('pushes back a request that was waiting when a refusal arrives', () => {
    const { client, clock, socket } = setupOnline();
    useUpSnapshotBudget(client);
    client.subscribeServerView();

    // The relay counts a longer wait than the client did.
    clock.advance(SNAPSHOT_REQUEST_WINDOW_MS - 1_000);
    socket.receive({ ...REFUSAL, retryAfterMs: 30_000 });
    clock.advance(30_000 + SEND_WINDOW_MARGIN_MS - 1);
    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET);
    clock.advance(1);

    expect(subscribeCount(socket)).toBe(SNAPSHOT_REQUEST_BUDGET + 1);
  });

  it('waits a whole window when the refusal states no delay', () => {
    const { client, clock, socket } = setupOnline();
    client.subscribeServerView();

    socket.receive(REFUSAL);
    clock.advance(SERVER_VIEW_SNAPSHOT_WINDOW_MS + SEND_WINDOW_MARGIN_MS - 1);
    expect(subscribeCount(socket)).toBe(1);
    clock.advance(1);

    expect(subscribeCount(socket)).toBe(2);
  });

  it('reports a refusal as an error when nobody listens to refusals, and still asks again', () => {
    const { client, clock, socket, errors } = setupOnline();
    client.subscribeServerView();

    socket.receive({ ...REFUSAL, retryAfterMs: 1_000 });
    clock.advance(1_000 + SEND_WINDOW_MARGIN_MS);

    expect(errors.map((error) => error.code)).toEqual(['SERVER_VIEW_RATE_LIMITED']);
    expect(subscribeCount(socket)).toBe(2);
  });

  it('does not ask again once the view is unsubscribed', () => {
    const { client, clock, socket } = setupOnline();
    client.onServerViewRefusal(() => undefined);
    client.subscribeServerView();
    client.unsubscribeServerView();

    socket.receive({ ...REFUSAL, retryAfterMs: 1_000 });
    clock.advance(10 * SNAPSHOT_REQUEST_WINDOW_MS);

    expect(subscribeCount(socket)).toBe(1);
  });

  it('forgets a refusal with the connection it was made on', () => {
    const { client, clock, relay, socket } = setupOnline();
    client.onServerViewRefusal(() => undefined);
    client.subscribeServerView();
    socket.receive({ ...REFUSAL, retryAfterMs: 50_000 });

    socket.drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    const second = relay.lastSocket();
    authenticate(second, true);

    expect(subscribeCount(second)).toBe(1);
    clock.advance(10 * SNAPSHOT_REQUEST_WINDOW_MS);
    expect(subscribeCount(second)).toBe(1);
  });

  it('stops telling a listener that unsubscribed, and every listener on close', () => {
    const { client, socket } = setupOnline();
    const first = vi.fn();
    const second = vi.fn();
    const removeFirst = client.onServerViewRefusal(first);
    client.onServerViewRefusal(second);
    client.subscribeServerView();

    removeFirst();
    socket.receive({ ...REFUSAL, retryAfterMs: 1_000 });
    client.close();
    socket.receive({ ...REFUSAL, retryAfterMs: 1_000 });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('names every plain object inherits', () => {
  /**
   * Pseudos and client identifiers the shared patterns accept and that are
   * also members of `Object.prototype`: a pending request kept in a plain
   * object would be found under them before any request was made.
   */
  const INHERITED_NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];

  it('keeps one pending bundle request per pseudo, whatever the pseudo', async () => {
    const { client, socket, errors } = setupOnline();
    const framesBefore = socket.sent.length;

    const requests = INHERITED_NAMES.map((pseudo) => client.requestBundle(pseudo));
    const repeated = INHERITED_NAMES.map((pseudo) => client.requestBundle(pseudo));

    expect(socket.sent.slice(framesBefore)).toEqual(
      INHERITED_NAMES.map((pseudo) => ({ type: 'bundle.request', pseudo })),
    );
    repeated.forEach((promise, index) => {
      expect(promise).toBe(requests[index]);
    });

    // Answered in another order: each answer settles the request of its pseudo.
    socket.receive({ type: 'bundle.response', pseudo: 'hasOwnProperty', bundle: null });
    socket.receive({ type: 'bundle.response', pseudo: '__proto__', bundle: BOB_BUNDLE });
    socket.receive({ type: 'bundle.response', pseudo: 'toString', bundle: null });
    socket.receive({
      type: 'bundle.response',
      pseudo: 'constructor',
      bundle: { ...BOB_BUNDLE, oneTimePrekey: null },
    });

    await expect(Promise.all(requests)).resolves.toEqual([
      { ...BOB_BUNDLE, oneTimePrekey: null },
      BOB_BUNDLE,
      null,
      null,
    ]);
    expect(errors).toEqual([]);

    // Settled requests are forgotten: asking again sends a new frame.
    void client.requestBundle('constructor');
    expect(socket.lastSent()).toEqual({ type: 'bundle.request', pseudo: 'constructor' });
    expect(socket.sent).toHaveLength(framesBefore + INHERITED_NAMES.length + 1);
  });

  it('keeps one pending envelope per client identifier, whatever the identifier', async () => {
    const { client, socket, errors } = setupOnline();
    const framesBefore = socket.sent.length;

    const sends = INHERITED_NAMES.map((clientId) => client.sendEnvelope('bob', 'AAEC', clientId));
    const repeated = INHERITED_NAMES.map((clientId) =>
      client.sendEnvelope('bob', 'AAEC', clientId),
    );

    expect(socket.sent.slice(framesBefore)).toEqual(
      INHERITED_NAMES.map((clientId) => ({
        type: 'envelope.send',
        recipient: 'bob',
        payload: 'AAEC',
        clientId,
      })),
    );
    repeated.forEach((promise, index) => {
      expect(promise).toBe(sends[index]);
    });

    socket.receive({
      type: 'envelope.accepted',
      id: ENVELOPE_ID,
      clientId: '__proto__',
      duplicate: false,
    });
    socket.receive({
      type: 'error',
      code: 'QUEUE_FULL',
      message: 'Full.',
      clientId: 'constructor',
    });
    socket.receive({
      type: 'envelope.accepted',
      id: OTHER_ENVELOPE_ID,
      clientId: 'toString',
      duplicate: true,
    });
    socket.receive({
      type: 'error',
      code: 'UNKNOWN_PARTICIPANT',
      message: 'Unknown.',
      clientId: 'hasOwnProperty',
    });

    expect(await Promise.allSettled(sends)).toMatchObject([
      { status: 'rejected', reason: { code: 'QUEUE_FULL' } },
      { status: 'fulfilled', value: { id: ENVELOPE_ID, duplicate: false } },
      { status: 'fulfilled', value: { id: OTHER_ENVELOPE_ID, duplicate: true } },
      { status: 'rejected', reason: { code: 'UNKNOWN_PARTICIPANT' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('settles nothing with an answer or an error about a name nobody asked for', async () => {
    const { client, socket, errors } = setupOnline();
    const bundle = client.requestBundle('bob');
    const envelope = client.sendEnvelope('bob', 'AAEC', 'msg-1');

    for (const name of INHERITED_NAMES) {
      socket.receive({ type: 'bundle.response', pseudo: name, bundle: BOB_BUNDLE });
      socket.receive({
        type: 'envelope.accepted',
        id: ENVELOPE_ID,
        clientId: name,
        duplicate: false,
      });
      socket.receive({ type: 'error', code: 'QUEUE_FULL', message: 'Full.', clientId: name });
    }

    // The unmatched answers are dropped; the unmatched errors reach the
    // listeners, like any relay error tied to no pending request.
    expect(errors.map((error) => error.code)).toEqual(INHERITED_NAMES.map(() => 'QUEUE_FULL'));

    // The two real requests are still pending and get their own answers.
    socket.receive({ type: 'bundle.response', pseudo: 'bob', bundle: null });
    socket.receive({
      type: 'envelope.accepted',
      id: OTHER_ENVELOPE_ID,
      clientId: 'msg-1',
      duplicate: true,
    });
    await expect(bundle).resolves.toBeNull();
    await expect(envelope).resolves.toEqual({ id: OTHER_ENVELOPE_ID, duplicate: true });
  });

  it.each(['constructor', '__proto__', 'toString'])(
    'registers, sees presence and re-authenticates as %j',
    (pseudo) => {
      const clock = new ManualClock();
      const relay = new FakeRelay(clock);
      const sign = vi.fn(() => SIGNATURE);
      const client = new RelayClient({
        roomId: ROOM_ID,
        pseudo,
        url: URL,
        sign,
        registration: () => REGISTRATION,
        createSocket: relay.createSocket,
        clock,
        random: () => 0,
      });
      const presences: RelayParticipant[][] = [];
      client.onPresence((participants) => presences.push(participants));

      client.connect();
      const socket = relay.lastSocket();
      socket.open();
      socket.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
      expect(socket.lastSent()).toEqual({ type: 'hello', pseudo });
      socket.receive({ type: 'hello.ack', pseudo, registered: false });
      expect(socket.lastSent()).toMatchObject({ type: 'register', pseudo });
      expect(sign).toHaveBeenLastCalledWith(encodeChallengeMessage(ROOM_ID, pseudo, NONCE));
      socket.receive({ type: 'registered', pseudo, oneTimePrekeyCount: 1 });
      expect(client.getState()).toMatchObject({ status: 'online', step: 'register' });
      socket.receive({ type: 'presence', participants: [{ pseudo, online: true }] });
      expect(presences).toEqual([[{ pseudo, online: true }]]);

      socket.drop();
      clock.advance(RECONNECT_BASE_DELAY_MS);
      const second = relay.lastSocket();
      second.open();
      second.receive({ type: 'challenge', nonce: encodeBase64Url(NONCE) });
      second.receive({ type: 'hello.ack', pseudo, registered: true });
      expect(second.lastSent()).toMatchObject({ type: 'auth', pseudo });
      second.receive({ type: 'authenticated', pseudo, oneTimePrekeyCount: 0 });
      expect(client.getState()).toMatchObject({ status: 'online', step: 'auth' });

      client.close();
    },
  );
});
