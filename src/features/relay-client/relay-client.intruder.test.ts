/**
 * Tests of what `RelayClient` carries for the identity verification and the
 * intruder of the interception demo, against an in-memory relay and a manual
 * clock: the request of an identity key, the declaration of an intruder in
 * `register`, the refusals that must not be retried, and the role announced
 * by presence. No network and no real timer is involved.
 */
import { describe, expect, it } from 'vitest';

import { encodeBase64Url } from '../../shared/base64url.ts';
import { CLOSE_CODE_NORMAL, RECONNECT_MAX_DELAY_MS, REQUEST_TIMEOUT_MS } from './constants.ts';
import type { RelayClientError } from './errors.ts';
import { RelayClient } from './relay-client.ts';
import { FakeRelay, type FakeSocket, ManualClock } from './testing/fake-relay.ts';
import type { RelayParticipant, RelayRegistration } from './types.ts';

const ROOM_ID = 'AAECAwQFBgcICQoLDA0ODw';
const PSEUDO = 'mallory';
const URL = `wss://huis-clos.test/ws/${ROOM_ID}`;

/** Nonce of every fake challenge. */
const NONCE = Uint8Array.from({ length: 32 }, (_, index) => index);
/** Signature returned by the fake `sign`: the right length, never verified here. */
const SIGNATURE = new Uint8Array(64).fill(7);

/** Pseudos the shared pattern accepts and every plain object answers to. */
const INHERITED_NAMES = ['constructor', '__proto__', 'toString'];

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

/**
 * Creates a client wired to a fake relay and a manual clock.
 *
 * @param registration - Public material the client publishes.
 * @returns The client, its fakes and what its listeners received.
 */
function setup(registration: RelayRegistration = REGISTRATION) {
  const clock = new ManualClock();
  const relay = new FakeRelay(clock);
  const client = new RelayClient({
    roomId: ROOM_ID,
    pseudo: PSEUDO,
    url: URL,
    sign: () => SIGNATURE,
    registration: () => registration,
    createSocket: relay.createSocket,
    clock,
    random: () => 0,
  });
  const errors: RelayClientError[] = [];
  const presences: RelayParticipant[][] = [];
  client.onError((error) => errors.push(error));
  client.onPresence((participants) => presences.push(participants));
  return { client, clock, relay, errors, presences };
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

/**
 * Creates a client and brings it online through a first registration.
 *
 * @returns The setup, plus the socket of the authenticated connection.
 */
function setupOnline() {
  const context = setup();
  context.client.connect();
  const socket = context.relay.lastSocket();
  reachAuthFrame(socket, false);
  socket.receive({ type: 'registered', pseudo: PSEUDO, oneTimePrekeyCount: 1 });
  return { ...context, socket };
}

describe('registering as the intruder', () => {
  it('sends no declaration for an ordinary member', () => {
    const { client, relay } = setup();
    client.connect();
    const socket = relay.lastSocket();

    reachAuthFrame(socket, false);

    expect(socket.lastSent()).toEqual({
      type: 'register',
      pseudo: PSEUDO,
      identityKey: REGISTRATION.identityKey,
      signedPrekey: REGISTRATION.signedPrekey,
      oneTimePrekeys: REGISTRATION.oneTimePrekeys,
      challengeSignature: encodeBase64Url(SIGNATURE),
    });
  });

  it.each(['bob', ...INHERITED_NAMES])(
    'declares the intruder and its target %j in the register frame',
    (target) => {
      const { client, relay } = setup({ ...REGISTRATION, intruder: { target } });
      client.connect();
      const socket = relay.lastSocket();

      reachAuthFrame(socket, false);

      expect(socket.lastSent()).toEqual({
        type: 'register',
        pseudo: PSEUDO,
        identityKey: REGISTRATION.identityKey,
        signedPrekey: REGISTRATION.signedPrekey,
        oneTimePrekeys: REGISTRATION.oneTimePrekeys,
        challengeSignature: encodeBase64Url(SIGNATURE),
        intruder: { target },
      });
      socket.receive({ type: 'registered', pseudo: PSEUDO, oneTimePrekeyCount: 1 });
      expect(client.getState()).toMatchObject({ status: 'online', step: 'register' });
    },
  );

  it('declares nothing when it re-authenticates: the relay keeps the role', () => {
    const { client, relay } = setup({ ...REGISTRATION, intruder: { target: 'bob' } });
    client.connect();
    const socket = relay.lastSocket();

    reachAuthFrame(socket, true);

    expect(socket.lastSent()).toEqual({
      type: 'auth',
      pseudo: PSEUDO,
      challengeSignature: encodeBase64Url(SIGNATURE),
    });
  });

  it('closes with a local failure, sending nothing, when the target is not a pseudo', () => {
    const { client, relay } = setup({ ...REGISTRATION, intruder: { target: 'not a pseudo!' } });
    client.connect();
    const socket = relay.lastSocket();

    reachAuthFrame(socket, false);

    expect(socket.sent).toEqual([{ type: 'hello', pseudo: PSEUDO }]);
    expect(client.getState()).toMatchObject({
      status: 'closed',
      reason: { kind: 'local-failure', error: { code: 'OUTGOING_FRAME_INVALID' } },
    });
  });

  it.each([['INVALID_INTRUDER_TARGET'], ['INTRUDER_ALREADY_PRESENT'], ['ROLE_MISMATCH']] as const)(
    'closes without reconnecting when register is refused with %s',
    (code) => {
      const { client, clock, relay } = setup({ ...REGISTRATION, intruder: { target: 'bob' } });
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
});

describe('requestIdentityKey', () => {
  it('resolves with the identity key served by the relay', async () => {
    const { client, socket } = setupOnline();

    const identityKey = client.requestIdentityKey('bob');
    expect(socket.lastSent()).toEqual({ type: 'identity.request', pseudo: 'bob' });
    socket.receive({ type: 'identity.response', pseudo: 'bob', identityKey: publicKey(5) });

    await expect(identityKey).resolves.toBe(publicKey(5));
  });

  it('resolves with null for a pseudo the room does not know', async () => {
    const { client, socket } = setupOnline();

    const identityKey = client.requestIdentityKey('nobody');
    socket.receive({ type: 'identity.response', pseudo: 'nobody', identityKey: null });

    await expect(identityKey).resolves.toBeNull();
  });

  it('matches each answer to the pseudo it names, also for inherited names', async () => {
    const { client, socket } = setupOnline();

    const requests = INHERITED_NAMES.map((pseudo) => client.requestIdentityKey(pseudo));
    for (const [index, pseudo] of [...INHERITED_NAMES.entries()].reverse()) {
      socket.receive({ type: 'identity.response', pseudo, identityKey: publicKey(10 + index) });
    }

    await expect(Promise.all(requests)).resolves.toEqual([
      publicKey(10),
      publicKey(11),
      publicKey(12),
    ]);
  });

  it('sends one request for concurrent calls on the same pseudo', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    const first = client.requestIdentityKey('bob');
    const second = client.requestIdentityKey('bob');
    socket.receive({ type: 'identity.response', pseudo: 'bob', identityKey: publicKey(5) });

    expect(socket.sent).toHaveLength(framesBefore + 1);
    await expect(first).resolves.toBe(publicKey(5));
    await expect(second).resolves.toBe(publicKey(5));
  });

  it('is told apart from a bundle request for the same pseudo', async () => {
    const { client, socket } = setupOnline();

    const identityKey = client.requestIdentityKey('bob');
    const bundle = client.requestBundle('bob');
    socket.receive({ type: 'bundle.response', pseudo: 'bob', bundle: null });
    socket.receive({ type: 'identity.response', pseudo: 'bob', identityKey: publicKey(5) });

    await expect(bundle).resolves.toBeNull();
    await expect(identityKey).resolves.toBe(publicKey(5));
  });

  it('rejects when no answer arrives in time, and drops a late answer', async () => {
    const { client, clock, socket, errors } = setupOnline();

    const identityKey = client.requestIdentityKey('bob');
    clock.advance(REQUEST_TIMEOUT_MS);
    socket.receive({ type: 'identity.response', pseudo: 'bob', identityKey: publicKey(5) });

    await expect(identityKey).rejects.toMatchObject({
      name: 'RelayClientError',
      code: 'REQUEST_TIMEOUT',
    });
    expect(errors).toEqual([]);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('rejects with CONNECTION_LOST when the connection drops before the answer', async () => {
    const { client, socket } = setupOnline();

    const identityKey = client.requestIdentityKey('bob');
    socket.drop();

    await expect(identityKey).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('rejects at once when the client is not online', async () => {
    const { client, relay } = setup();
    client.connect();

    await expect(client.requestIdentityKey('bob')).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
    expect(relay.lastSocket().sent).toEqual([]);
  });

  it('refuses a malformed pseudo without sending anything', async () => {
    const { client, socket } = setupOnline();
    const framesBefore = socket.sent.length;

    await expect(client.requestIdentityKey('bob marley')).rejects.toMatchObject({
      code: 'OUTGOING_FRAME_INVALID',
    });
    expect(socket.sent).toHaveLength(framesBefore);
  });

  it.each([
    ['a key of the wrong size', { identityKey: encodeBase64Url(new Uint8Array(31)) }],
    ['a key that is not base64url', { identityKey: '*'.repeat(43) }],
    ['no key field', {}],
  ])('ignores an answer carrying %s and reports a protocol error', async (_label, fields) => {
    const { client, clock, socket, errors } = setupOnline();

    const identityKey = client.requestIdentityKey('bob');
    socket.receive({ type: 'identity.response', pseudo: 'bob', ...fields });

    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
    clock.advance(REQUEST_TIMEOUT_MS);
    await expect(identityKey).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
  });
});

describe('presence', () => {
  it('hands over the role of each participant, and leaves it out when the relay does', () => {
    const { socket, presences } = setupOnline();

    socket.receive({
      type: 'presence',
      participants: [
        { pseudo: 'alice', online: true, role: 'member' },
        { pseudo: PSEUDO, online: true, role: 'intruder' },
        { pseudo: 'bob', online: false },
      ],
    });

    expect(presences).toEqual([
      [
        { pseudo: 'alice', online: true, role: 'member' },
        { pseudo: PSEUDO, online: true, role: 'intruder' },
        { pseudo: 'bob', online: false },
      ],
    ]);
  });

  it('ignores a presence frame that announces an unknown role', () => {
    const { socket, presences, errors } = setupOnline();

    socket.receive({
      type: 'presence',
      participants: [{ pseudo: 'alice', online: true, role: 'administrator' }],
    });

    expect(presences).toEqual([]);
    expect(errors.map((error) => error.code)).toEqual(['PROTOCOL_ERROR']);
  });
});
