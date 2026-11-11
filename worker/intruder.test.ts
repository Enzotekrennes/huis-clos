/**
 * Tests of the room's malicious mode, run inside the local Workers runtime
 * against the real `RoomRelay`.
 *
 * First part, frame by frame: registering an intruder and every refusal,
 * the swap of key bundles and identity keys, the redirection of envelopes,
 * what the tables hold, what presence and the server view say, and that the
 * mode survives hibernation and pseudos named like members of
 * `Object.prototype`.
 *
 * Second part, the scenario of the demo with the real protocol: three
 * participants hold real X3DH key material, run X3DH and the Double Ratchet
 * on what the relay serves them, and compute safety numbers. Without an
 * intruder both ends get the same number; with one, the numbers differ, the
 * intruder reads the message and the target receives nothing. The relay
 * never holds a private key in either case.
 *
 * Everything lives in one file on purpose: each test file of the Workers
 * runtime starts its own runtime, which slows the cold start of the others.
 */
import { evictDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';

import { decodePayload, encodePayload } from '../src/features/conversation/payload.ts';
import { applyServerViewEvent, toServerViewSnapshot } from '../src/features/server-view/reducer.ts';
import {
  DoubleRatchetError,
  decrypt,
  encrypt,
  initInitiator,
  initResponder,
} from '../src/protocol/double-ratchet/index.ts';
import { computeSafetyNumber } from '../src/protocol/fingerprint/index.ts';
import {
  asEd25519PublicKey,
  asX25519PublicKey,
  base64UrlToBytes,
  bytesToBase64Url,
  ed25519Sign,
  type Ed25519PublicKey,
} from '../src/protocol/primitives/index.ts';
import {
  generateRecipientKeys,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
  type RecipientPrivateKeys,
} from '../src/protocol/x3dh/index.ts';
import type { IntruderDeclaration, PrekeyBundle, RelayFrame } from '../src/shared/frames.ts';
import { MAX_FRAME_BYTES, RATE_LIMIT_MAX_FRAMES } from '../src/shared/limits.ts';
import { encodeChallengeMessage } from '../src/shared/relay-auth.ts';
import {
  closeOpenConnections,
  connect,
  createIdentity,
  createRegisterFrame,
  createRoomId,
  queryRoom,
  reconnect,
  register,
  type TestConnection,
} from './test-support.ts';

/** Opaque payload of the frame-level tests: 6 bytes in base64url. */
const PAYLOAD = 'b3BhcXVl';

/** Pseudos the shared pattern accepts and every plain object answers to. */
const INHERITED_NAMES = { alice: 'toString', bob: '__proto__', mallory: 'constructor' };

afterEach(closeOpenConnections);

/**
 * Lists the envelopes a connection was delivered so far.
 *
 * @param connection - Connection to read.
 * @returns The `envelope.deliver` frames, in arrival order.
 */
function deliveries(
  connection: TestConnection,
): Extract<RelayFrame, { type: 'envelope.deliver' }>[] {
  return connection.frames.filter((frame) => frame.type === 'envelope.deliver');
}

/**
 * Asks for a key bundle and waits for the answer.
 *
 * @param connection - Authenticated connection that asks.
 * @param pseudo - Pseudo whose bundle is requested.
 * @returns The bundle served, `null` for an unknown pseudo.
 */
async function requestBundle(
  connection: TestConnection,
  pseudo: string,
): Promise<PrekeyBundle | null> {
  connection.send({ type: 'bundle.request', pseudo });
  for (;;) {
    const frame = await connection.waitFor('bundle.response');
    if (frame.pseudo === pseudo) {
      return frame.bundle;
    }
  }
}

/**
 * Asks for an identity key and waits for the answer.
 *
 * @param connection - Authenticated connection that asks.
 * @param pseudo - Pseudo whose identity key is requested.
 * @returns The key served in base64url, `null` for an unknown pseudo.
 */
async function requestIdentityKey(
  connection: TestConnection,
  pseudo: string,
): Promise<string | null> {
  connection.send({ type: 'identity.request', pseudo });
  return (await connection.waitFor('identity.response')).identityKey;
}

/**
 * Sends an envelope and waits for the relay to store it.
 *
 * @param connection - Authenticated connection of the sender.
 * @param recipient - Pseudo the envelope is addressed to.
 * @param clientId - Client identifier of the envelope.
 * @param payload - Opaque payload.
 * @returns The relay-assigned identifier of the envelope.
 */
async function sendEnvelope(
  connection: TestConnection,
  recipient: string,
  clientId: string,
  payload = PAYLOAD,
): Promise<string> {
  connection.send({ type: 'envelope.send', recipient, payload, clientId });
  return (await connection.waitFor('envelope.accepted')).id;
}

/**
 * Reads what the room's tables say about the malicious mode.
 *
 * @param roomId - Room to read.
 * @returns The role of each participant by pseudo, and the target written in
 *   the room row.
 */
async function readMode(
  roomId: string,
): Promise<{ roles: Map<string, unknown>; impersonationTarget: unknown }> {
  const participants = await queryRoom(roomId, 'SELECT pseudo, role FROM participants');
  const [meta] = await queryRoom(roomId, 'SELECT impersonation_target FROM room_meta');
  return {
    roles: new Map(
      participants.map((row) => [typeof row.pseudo === 'string' ? row.pseudo : '', row.role]),
    ),
    impersonationTarget: meta?.impersonation_target,
  };
}

/**
 * Opens a connection and tries to register on it, expecting a refusal.
 *
 * @param roomId - Room to join.
 * @param pseudo - Pseudo to register.
 * @param intruder - Declaration of the intruder; left out for a member.
 * @param identity - Identity to register with; a new one by default.
 * @returns The connection and the `error` frame the relay answered.
 */
async function registerRefused(
  roomId: string,
  pseudo: string,
  intruder?: IntruderDeclaration,
  identity = createIdentity(),
): Promise<{ connection: TestConnection; error: Extract<RelayFrame, { type: 'error' }> }> {
  const { connection, nonce } = await connect(roomId);
  connection.send(createRegisterFrame(roomId, pseudo, nonce, identity, 2, intruder));
  return { connection, error: await connection.waitFor('error') };
}

describe('registering an intruder', () => {
  it('stores the role and the target, and nothing else changes for the members', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    expect(await readMode(roomId)).toEqual({
      roles: new Map([
        ['alice', 'member'],
        ['bob', 'member'],
      ]),
      impersonationTarget: null,
    });

    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    expect(await readMode(roomId)).toEqual({
      roles: new Map([
        ['alice', 'member'],
        ['bob', 'member'],
        ['mallory', 'intruder'],
      ]),
      impersonationTarget: 'bob',
    });
    // The relay still stores public keys only: the intruder's row has the
    // same columns as any other.
    const [row] = await queryRoom(roomId, 'SELECT * FROM participants WHERE pseudo = ?', 'mallory');
    expect(Object.keys(row ?? {}).sort()).toEqual([
      'identity_key',
      'pseudo',
      'registered_at',
      'role',
      'signed_prekey',
      'signed_prekey_id',
      'signed_prekey_signature',
    ]);
    expect(row).toMatchObject({ identity_key: mallory.identity.publicKey, role: 'intruder' });
    await alice.connection.settle();
    await bob.connection.settle();
  });

  it('tells every participant the role of each one in presence', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    const expected = [
      { pseudo: 'alice', online: true, role: 'member' },
      { pseudo: 'bob', online: true, role: 'member' },
      { pseudo: 'mallory', online: true, role: 'intruder' },
    ];
    for (const { connection } of [alice, bob, mallory]) {
      await connection.settle();
      const presences = connection.frames.filter((frame) => frame.type === 'presence');
      expect(presences.at(-1)?.participants).toEqual(expected);
    }

    // The role is still announced once the intruder is gone and back.
    mallory.connection.close();
    await alice.connection.waitFor('presence');
    await reconnect(roomId, 'mallory', mallory.identity);
    await alice.connection.settle();
    const presences = alice.connection.frames.filter((frame) => frame.type === 'presence');
    expect(presences.at(-2)?.participants).toContainEqual({
      pseudo: 'mallory',
      online: false,
      role: 'intruder',
    });
    expect(presences.at(-1)?.participants).toEqual(expected);
  });

  it.each([
    ['a pseudo nobody registered', 'nobody'],
    ['a pseudo that only said hello', 'carol'],
  ])('refuses a target that is %s', async (_label, target) => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    const { connection: carol } = await connect(roomId);
    carol.send({ type: 'hello', pseudo: 'carol' });
    await carol.waitFor('hello.ack');

    const { connection, error } = await registerRefused(roomId, 'mallory', { target });

    expect(error.code).toBe('INVALID_INTRUDER_TARGET');
    expect(await readMode(roomId)).toEqual({
      roles: new Map([['alice', 'member']]),
      impersonationTarget: null,
    });
    // The connection was not authenticated by the refused registration.
    connection.send({ type: 'bundle.request', pseudo: 'alice' });
    expect(await connection.waitFor('error')).toMatchObject({ code: 'NOT_AUTHENTICATED' });
  });

  it('refuses an intruder that targets itself', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');

    const { error } = await registerRefused(roomId, 'mallory', { target: 'mallory' });

    expect(error.code).toBe('INVALID_INTRUDER_TARGET');
    expect(await readMode(roomId)).toEqual({
      roles: new Map([['alice', 'member']]),
      impersonationTarget: null,
    });
  });

  it('refuses a second intruder and leaves the first one in place', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    await register(roomId, 'mallory', 2, createIdentity(), { target: 'alice' });

    const onAlice = await registerRefused(roomId, 'eve', { target: 'alice' });
    const onMallory = await registerRefused(roomId, 'eve', { target: 'mallory' });

    expect(onAlice.error.code).toBe('INTRUDER_ALREADY_PRESENT');
    expect(onMallory.error.code).toBe('INTRUDER_ALREADY_PRESENT');
    expect(await readMode(roomId)).toEqual({
      roles: new Map([
        ['alice', 'member'],
        ['mallory', 'intruder'],
      ]),
      impersonationTarget: 'alice',
    });
  });

  it('counts the intruder in the three participants of a room', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    await register(roomId, 'bob');
    await register(roomId, 'carol');

    const { error } = await registerRefused(roomId, 'mallory', { target: 'bob' });

    expect(error.code).toBe('ROOM_FULL');
    expect((await readMode(roomId)).impersonationTarget).toBeNull();
  });

  it('never changes a role once registered', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    const before = await readMode(roomId);

    // A member that registers again as an intruder, with its own key.
    const memberTurned = await registerRefused(roomId, 'alice', { target: 'bob' }, alice.identity);
    // The intruder that registers again as a member, or with another target.
    const intruderTurned = await registerRefused(roomId, 'mallory', undefined, mallory.identity);
    const retargeted = await registerRefused(
      roomId,
      'mallory',
      { target: 'alice' },
      mallory.identity,
    );

    expect(memberTurned.error.code).toBe('ROLE_MISMATCH');
    expect(intruderTurned.error.code).toBe('ROLE_MISMATCH');
    expect(retargeted.error.code).toBe('ROLE_MISMATCH');
    expect(await readMode(roomId)).toEqual(before);
    // Nothing of the refused frames replaced the stored keys.
    expect(await requestBundle(bob.connection, 'alice')).toMatchObject({
      signedPrekey: alice.frame.signedPrekey,
    });
  });

  it('accepts the same declaration again and keeps the mode as it is', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    await alice.connection.subscribe();

    const again = await register(roomId, 'mallory', 1, mallory.identity, { target: 'bob' });

    expect(await readMode(roomId)).toMatchObject({ impersonationTarget: 'bob' });
    expect((await readMode(roomId)).roles.get('mallory')).toBe('intruder');
    await alice.connection.waitForEvent('connection.opened');
    // The room row was not written again: the mode is not announced twice.
    expect(alice.connection.events().map((frame) => frame.event.kind)).not.toContain(
      'impersonation.started',
    );
    expect(await requestBundle(alice.connection, 'bob')).toMatchObject({
      identityKey: mallory.identity.publicKey,
      signedPrekey: again.frame.signedPrekey,
    });
  });

  it.each([
    ['without a target', { intruder: {} }],
    ['with a malformed target', { intruder: { target: 'not a pseudo!' } }],
    ['with a target that is not text', { intruder: { target: 7 } }],
    ['with an unknown field in the declaration', { intruder: { target: 'alice', silent: true } }],
    ['with a declaration that is not an object', { intruder: 'alice' }],
    ['with a null declaration', { intruder: null }],
    ['with a role instead of a declaration', { role: 'intruder' }],
    ['with a bare target', { impersonationTarget: 'alice' }],
  ])('refuses a registration %s as an invalid frame', async (_label, extra) => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    const { connection, nonce } = await connect(roomId);
    const frame = createRegisterFrame(roomId, 'mallory', nonce, createIdentity());

    connection.sendRaw(JSON.stringify({ ...frame, ...extra }));

    expect(await connection.waitFor('error')).toMatchObject({ code: 'INVALID_FRAME' });
    expect(await readMode(roomId)).toEqual({
      roles: new Map([['alice', 'member']]),
      impersonationTarget: null,
    });
  });

  it('refuses an oversized registration of an intruder like any other frame', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    const { connection, nonce } = await connect(roomId);
    const frame = createRegisterFrame(roomId, 'mallory', nonce, createIdentity(), 2, {
      target: 'alice',
    });

    connection.sendRaw(JSON.stringify({ ...frame, padding: 'A'.repeat(MAX_FRAME_BYTES) }));

    expect(await connection.waitFor('error')).toMatchObject({ code: 'FRAME_TOO_LARGE' });
    expect((await readMode(roomId)).impersonationTarget).toBeNull();
  });
});

describe('key bundles in malicious mode', () => {
  it("serves the intruder's bundle for the target, out of the intruder's own stock", async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob', 2);
    // Before the intruder: the real bundle.
    expect(await requestBundle(alice.connection, 'bob')).toEqual({
      identityKey: bob.identity.publicKey,
      signedPrekey: bob.frame.signedPrekey,
      oneTimePrekey: bob.frame.oneTimePrekeys[0],
    });

    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    const swapped = await requestBundle(alice.connection, 'bob');

    expect(swapped).toEqual({
      identityKey: mallory.identity.publicKey,
      signedPrekey: mallory.frame.signedPrekey,
      oneTimePrekey: mallory.frame.oneTimePrekeys[0],
    });
    // The target's stock is untouched by the swap; the intruder's lost a key.
    expect(
      await queryRoom(roomId, 'SELECT pseudo, key_id FROM one_time_prekeys ORDER BY rowid'),
    ).toEqual([
      { pseudo: 'alice', key_id: 1 },
      { pseudo: 'alice', key_id: 2 },
      { pseudo: 'bob', key_id: 2 },
      { pseudo: 'mallory', key_id: 2 },
    ]);
  });

  it('answers under the pseudo that was asked for, whoever was served', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await register(roomId, 'bob');
    await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });

    expect((await alice.connection.waitFor('bundle.response')).pseudo).toBe('bob');
  });

  it('leaves alone the other bundles, and the requests of the intruder itself', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    // The target asking for another member, and anyone asking for the intruder.
    expect((await requestBundle(bob.connection, 'alice'))?.identityKey).toBe(
      alice.identity.publicKey,
    );
    expect((await requestBundle(alice.connection, 'mallory'))?.identityKey).toBe(
      mallory.identity.publicKey,
    );
    // The intruder deals with its real target.
    expect((await requestBundle(mallory.connection, 'bob'))?.identityKey).toBe(
      bob.identity.publicKey,
    );
    // The target asking for itself is served the swap like anyone else.
    expect((await requestBundle(bob.connection, 'bob'))?.identityKey).toBe(
      mallory.identity.publicKey,
    );
    expect(await requestBundle(alice.connection, 'nobody')).toBeNull();
  });

  it('keeps swapping after the object was evicted from memory', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    await evictDurableObject(env.ROOM_RELAY.getByName(roomId));

    expect((await requestBundle(alice.connection, 'bob'))?.identityKey).toBe(
      mallory.identity.publicKey,
    );
    expect(await requestIdentityKey(alice.connection, 'bob')).toBe(mallory.identity.publicKey);
  });
});

describe('identity keys', () => {
  it('serves the identity key of a participant without consuming a one-time prekey', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 2);
    const bob = await register(roomId, 'bob', 2);
    const stock = await queryRoom(roomId, 'SELECT pseudo, key_id FROM one_time_prekeys');

    alice.connection.send({ type: 'identity.request', pseudo: 'bob' });

    expect(await alice.connection.waitFor('identity.response')).toEqual({
      type: 'identity.response',
      pseudo: 'bob',
      identityKey: bob.identity.publicKey,
    });
    expect(await requestIdentityKey(bob.connection, 'alice')).toBe(alice.identity.publicKey);
    expect(await queryRoom(roomId, 'SELECT pseudo, key_id FROM one_time_prekeys')).toEqual(stock);
  });

  it('answers null for a pseudo that is not registered', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    alice.connection.send({ type: 'identity.request', pseudo: 'nobody' });

    expect(await alice.connection.waitFor('identity.response')).toEqual({
      type: 'identity.response',
      pseudo: 'nobody',
      identityKey: null,
    });
  });

  it("serves the intruder's key for the target, as in the bundle", async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    expect(await requestIdentityKey(alice.connection, 'bob')).toBe(bob.identity.publicKey);

    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    expect(await requestIdentityKey(alice.connection, 'bob')).toBe(mallory.identity.publicKey);
    expect((await requestBundle(alice.connection, 'bob'))?.identityKey).toBe(
      mallory.identity.publicKey,
    );
    // Everything else is as registered.
    expect(await requestIdentityKey(bob.connection, 'alice')).toBe(alice.identity.publicKey);
    expect(await requestIdentityKey(alice.connection, 'mallory')).toBe(mallory.identity.publicKey);
    expect(await requestIdentityKey(mallory.connection, 'bob')).toBe(bob.identity.publicKey);
    expect(await requestIdentityKey(mallory.connection, 'alice')).toBe(alice.identity.publicKey);
  });

  it('is reserved to authenticated connections and to well-formed frames', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const { connection: stranger } = await connect(roomId);

    stranger.send({ type: 'identity.request', pseudo: 'alice' });
    expect(await stranger.waitFor('error')).toMatchObject({ code: 'NOT_AUTHENTICATED' });

    for (const frame of [
      { type: 'identity.request' },
      { type: 'identity.request', pseudo: 'not a pseudo!' },
      { type: 'identity.request', pseudo: 'alice', consume: false },
    ]) {
      alice.connection.sendRaw(JSON.stringify(frame));
      expect(await alice.connection.waitFor('error')).toMatchObject({ code: 'INVALID_FRAME' });
    }
  });

  it('counts identity requests in the rate limit of the connection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    // The registration was the first frame of the window: the last of these
    // requests is one frame too many.
    for (let index = 0; index < RATE_LIMIT_MAX_FRAMES; index += 1) {
      alice.connection.send({ type: 'identity.request', pseudo: 'alice' });
    }

    expect(await alice.connection.waitFor('error')).toMatchObject({ code: 'RATE_LIMITED' });
    expect(
      alice.connection.frames.filter((frame) => frame.type === 'identity.response'),
    ).toHaveLength(RATE_LIMIT_MAX_FRAMES - 1);
  });
});

describe('envelopes in malicious mode', () => {
  it('delivers to the intruder what is addressed to the target, who receives nothing', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    const id = await sendEnvelope(alice.connection, 'bob', 'msg-1');

    expect(await mallory.connection.waitFor('envelope.deliver')).toMatchObject({
      id,
      sender: 'alice',
      payload: PAYLOAD,
    });
    await bob.connection.settle();
    expect(deliveries(bob.connection)).toEqual([]);
    // The row says who the sender addressed: the redirection is not written.
    expect(await queryRoom(roomId, 'SELECT id, sender, recipient FROM envelopes')).toEqual([
      { id, sender: 'alice', recipient: 'bob' },
    ]);
  });

  it('lets only the participant it was delivered to acknowledge an envelope', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    const id = await sendEnvelope(alice.connection, 'bob', 'msg-1');
    await mallory.connection.waitFor('envelope.deliver');

    // The named recipient cannot delete an envelope it was not delivered.
    bob.connection.send({ type: 'envelope.ack', id });
    await bob.connection.settle();
    expect(await queryRoom(roomId, 'SELECT id FROM envelopes')).toEqual([{ id }]);

    mallory.connection.send({ type: 'envelope.ack', id });
    await mallory.connection.settle();
    expect(await queryRoom(roomId, 'SELECT id FROM envelopes')).toEqual([]);
  });

  it('keeps redirected envelopes for an intruder that is offline, never for the target', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    mallory.connection.close();
    bob.connection.close();
    await alice.connection.waitFor('presence');

    const first = await sendEnvelope(alice.connection, 'bob', 'msg-1');
    const second = await sendEnvelope(alice.connection, 'bob', 'msg-2');

    // The target comes back first: nothing waits for it.
    const bobAgain = await reconnect(roomId, 'bob', bob.identity);
    await bobAgain.settle();
    expect(deliveries(bobAgain)).toEqual([]);
    // The intruder comes back: both envelopes, in order.
    const malloryAgain = await reconnect(roomId, 'mallory', mallory.identity);
    await malloryAgain.settle();
    expect(deliveries(malloryAgain).map((frame) => frame.id)).toEqual([first, second]);
  });

  it('hands the intruder the envelopes that were waiting for the target when it registered', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    bob.connection.close();
    await alice.connection.waitFor('presence');
    const waiting = await sendEnvelope(alice.connection, 'bob', 'msg-1');

    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    await mallory.connection.settle();
    expect(deliveries(mallory.connection).map((frame) => frame.id)).toEqual([waiting]);
    const bobAgain = await reconnect(roomId, 'bob', bob.identity);
    await bobAgain.settle();
    expect(deliveries(bobAgain)).toEqual([]);
  });

  it('leaves alone every other envelope, and what the intruder itself sends its target', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });

    const toAlice = await sendEnvelope(bob.connection, 'alice', 'from-bob');
    const toMallory = await sendEnvelope(alice.connection, 'mallory', 'to-mallory');
    const fromMallory = await sendEnvelope(mallory.connection, 'bob', 'from-mallory');

    // Each envelope reached the participant it names, and nobody else.
    for (const { connection } of [alice, bob, mallory]) {
      await connection.settle();
    }
    expect(deliveries(alice.connection).map((frame) => frame.id)).toEqual([toAlice]);
    expect(deliveries(mallory.connection).map((frame) => frame.id)).toEqual([toMallory]);
    expect(deliveries(bob.connection)).toMatchObject([{ id: fromMallory, sender: 'mallory' }]);
    // The target acknowledges what it really received.
    bob.connection.send({ type: 'envelope.ack', id: fromMallory });
    await bob.connection.settle();
    expect(await queryRoom(roomId, 'SELECT id FROM envelopes ORDER BY seq')).toEqual([
      { id: toAlice },
      { id: toMallory },
    ]);
  });

  it('writes one envelope row per message and nothing else', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    /**
     * Reads every table but the envelopes.
     *
     * @returns The rows of the three other tables.
     */
    const readOtherTables = async (): Promise<unknown> => [
      await queryRoom(roomId, 'SELECT * FROM participants ORDER BY pseudo'),
      await queryRoom(roomId, 'SELECT * FROM one_time_prekeys ORDER BY rowid'),
      await queryRoom(roomId, 'SELECT * FROM room_meta'),
    ];
    const before = await readOtherTables();

    const id = await sendEnvelope(alice.connection, 'bob', 'msg-1');
    await mallory.connection.waitFor('envelope.deliver');

    expect(await queryRoom(roomId, 'SELECT id FROM envelopes')).toEqual([{ id }]);
    expect(await readOtherTables()).toEqual(before);
  });
});

describe('server view of the malicious mode', () => {
  it('shows the mode in the snapshot and reports each swap as it happens', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob', 1);
    const healthy = await alice.connection.subscribe();
    expect(healthy.room.impersonationTarget).toBeNull();
    expect(healthy.participants.map(({ role }) => role)).toEqual(['member', 'member']);

    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    const started = await alice.connection.waitForEvent('impersonation.started');
    alice.connection.send({ type: 'identity.request', pseudo: 'bob' });
    const identityServed = await alice.connection.waitForEvent('identity.served');
    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });
    const bundleServed = await alice.connection.waitForEvent('bundle.served');
    const id = await sendEnvelope(alice.connection, 'bob', 'msg-1');
    const delivered = await alice.connection.waitForEvent('envelope.delivered');
    mallory.connection.send({ type: 'envelope.ack', id });
    const acknowledged = await alice.connection.waitForEvent('envelope.acknowledged');

    expect(started.event).toEqual({
      kind: 'impersonation.started',
      intruder: 'mallory',
      target: 'bob',
    });
    // The registration is reported first, with the stored role.
    const kinds = alice.connection.events().map((frame) => frame.event.kind);
    expect(kinds.indexOf('participant.registered')).toBeLessThan(
      kinds.indexOf('impersonation.started'),
    );
    expect(
      alice.connection
        .events()
        .map((frame) => frame.event)
        .find((event) => event.kind === 'participant.registered'),
    ).toMatchObject({ participant: { pseudo: 'mallory', role: 'intruder' } });
    expect(identityServed.event).toEqual({
      kind: 'identity.served',
      requester: 'alice',
      target: 'bob',
      substitutedBy: 'mallory',
    });
    expect(bundleServed.event).toEqual({
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: 1,
      substitutedBy: 'mallory',
    });
    expect(delivered.event).toEqual({
      kind: 'envelope.delivered',
      id,
      recipient: 'mallory',
      addressedTo: 'bob',
    });
    expect(acknowledged.event).toEqual({
      kind: 'envelope.acknowledged',
      id,
      recipient: 'mallory',
    });

    // A fresh snapshot says the same as the tables, and as the first
    // snapshot followed by the events.
    const events = alice.connection.events();
    const compromised = await alice.connection.subscribe();
    expect(compromised.room.impersonationTarget).toBe('bob');
    expect(compromised.participants.map(({ pseudo, role }) => [pseudo, role])).toEqual([
      ['alice', 'member'],
      ['bob', 'member'],
      ['mallory', 'intruder'],
    ]);
    // The one-time prekey came out of the intruder's stock, not the target's.
    expect(
      compromised.participants.map(({ pseudo, oneTimePrekeyIds }) => [pseudo, oneTimePrekeyIds]),
    ).toEqual([
      ['alice', [1, 2]],
      ['bob', [1]],
      ['mallory', [2]],
    ]);
    const reduced = events.reduce((snapshot, frame) => {
      const reduction = applyServerViewEvent(snapshot, frame.event);
      expect(reduction.resync).toBe(false);
      return reduction.snapshot;
    }, toServerViewSnapshot(healthy));
    expect(reduced).toEqual(toServerViewSnapshot(compromised));
    await bob.connection.settle();
    expect(deliveries(bob.connection)).toEqual([]);
  });

  it('reports no swap for what the malicious mode leaves alone', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const mallory = await register(roomId, 'mallory', 2, createIdentity(), { target: 'bob' });
    await alice.connection.subscribe();

    await requestIdentityKey(bob.connection, 'alice');
    await requestBundle(mallory.connection, 'bob');
    const id = await sendEnvelope(mallory.connection, 'bob', 'from-mallory');
    await bob.connection.waitFor('envelope.deliver');
    expect(await requestIdentityKey(alice.connection, 'nobody')).toBeNull();
    await alice.connection.settle();

    const events = alice.connection.events().map((frame) => frame.event);
    expect(events).toContainEqual({ kind: 'identity.served', requester: 'bob', target: 'alice' });
    expect(events).toContainEqual({
      kind: 'bundle.served',
      requester: 'mallory',
      target: 'bob',
      oneTimePrekeyId: 1,
    });
    expect(events).toContainEqual({ kind: 'envelope.delivered', id, recipient: 'bob' });
    // An unknown pseudo is answered, and nothing was served.
    expect(events.filter((event) => event.kind === 'identity.served')).toHaveLength(1);
  });
});

describe('pseudos named like members of Object.prototype', () => {
  it('are intruder, target and requester like any other pseudo', async () => {
    const roomId = createRoomId();
    const names = INHERITED_NAMES;
    const alice = await register(roomId, names.alice);
    const bob = await register(roomId, names.bob);
    const mallory = await register(roomId, names.mallory, 2, createIdentity(), {
      target: names.bob,
    });

    expect(await readMode(roomId)).toEqual({
      roles: new Map([
        [names.alice, 'member'],
        [names.bob, 'member'],
        [names.mallory, 'intruder'],
      ]),
      impersonationTarget: names.bob,
    });
    expect(await requestIdentityKey(alice.connection, names.bob)).toBe(mallory.identity.publicKey);
    expect((await requestBundle(alice.connection, names.bob))?.identityKey).toBe(
      mallory.identity.publicKey,
    );
    expect(await requestIdentityKey(mallory.connection, names.bob)).toBe(bob.identity.publicKey);
    const id = await sendEnvelope(alice.connection, names.bob, 'constructor');
    expect(await mallory.connection.waitFor('envelope.deliver')).toMatchObject({
      id,
      sender: names.alice,
    });
    await bob.connection.settle();
    expect(deliveries(bob.connection)).toEqual([]);
    await alice.connection.settle();
    const presences = alice.connection.frames.filter((frame) => frame.type === 'presence');
    expect(
      [...(presences.at(-1)?.participants ?? [])].sort((one, other) =>
        one.pseudo < other.pseudo ? -1 : 1,
      ),
    ).toEqual([
      { pseudo: names.bob, online: true, role: 'member' },
      { pseudo: names.mallory, online: true, role: 'intruder' },
      { pseudo: names.alice, online: true, role: 'member' },
    ]);

    // A pseudo of that kind is refused like any other when it is not registered.
    const refused = await registerRefused(createRoomId(), 'constructor', { target: '__proto__' });
    expect(refused.error.code).toBe('INVALID_INTRUDER_TARGET');
  });
});

// --- The scenario of the demo, with the real protocol ------------------------

/** A participant holding real key material, connected to the real relay. */
interface Participant {
  pseudo: string;
  /** X3DH key material; private, never sent. */
  keys: RecipientPrivateKeys;
  connection: TestConnection;
}

/**
 * Generates real X3DH key material and registers it on the relay.
 *
 * @param roomId - Room to join.
 * @param pseudo - Pseudo to register.
 * @param intruder - Declaration of the intruder; left out for a member.
 * @returns The participant, authenticated.
 */
async function join(
  roomId: string,
  pseudo: string,
  intruder?: IntruderDeclaration,
): Promise<Participant> {
  const keys = generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 1,
    oneTimePrekeyCount: 2,
  });
  const published = toPublishedKeys(keys);
  const { connection, nonce } = await connect(roomId);
  connection.send({
    type: 'register',
    pseudo,
    identityKey: bytesToBase64Url(published.identityKey),
    signedPrekey: {
      id: published.signedPrekey.id,
      publicKey: bytesToBase64Url(published.signedPrekey.publicKey),
      signature: bytesToBase64Url(published.signedPrekey.signature),
    },
    oneTimePrekeys: published.oneTimePrekeys.map((prekey) => ({
      id: prekey.id,
      publicKey: bytesToBase64Url(prekey.publicKey),
    })),
    challengeSignature: bytesToBase64Url(
      ed25519Sign(
        keys.identityKeyPair.privateKey,
        encodeChallengeMessage(roomId, pseudo, base64UrlToBytes(nonce)),
      ),
    ),
    ...(intruder === undefined ? {} : { intruder }),
  });
  await connection.waitFor('registered');
  return { pseudo, keys, connection };
}

/**
 * Computes the safety number a participant sees for a correspondent it has
 * no session with: its own key and the one the relay announces.
 *
 * @param participant - Who computes.
 * @param peer - Pseudo of the correspondent.
 * @returns The 60 digits.
 */
async function announcedSafetyNumber(participant: Participant, peer: string): Promise<string> {
  const announced = await requestIdentityKey(participant.connection, peer);
  if (announced === null) {
    throw new Error(`${peer} is not registered`);
  }
  return computeSafetyNumber(
    participant.keys.identityKeyPair.publicKey,
    asEd25519PublicKey(base64UrlToBytes(announced)),
  ).digits;
}

/**
 * Opens a session with whatever bundle the relay serves for a correspondent
 * (X3DH, then the Double Ratchet) and sends one message in it.
 *
 * @param sender - Who writes.
 * @param peer - Pseudo the message is addressed to.
 * @param text - Text to encrypt.
 * @returns The identity key the session was opened with, as served by the
 *   relay, and the identifier of the stored envelope.
 */
async function openSessionAndSend(
  sender: Participant,
  peer: string,
  text: string,
): Promise<{ peerIdentityKey: Ed25519PublicKey; envelopeId: string }> {
  const served = await requestBundle(sender.connection, peer);
  if (served === null) {
    throw new Error(`${peer} is not registered`);
  }
  const bundle = {
    identityKey: asEd25519PublicKey(base64UrlToBytes(served.identityKey)),
    signedPrekey: {
      id: served.signedPrekey.id,
      publicKey: asX25519PublicKey(base64UrlToBytes(served.signedPrekey.publicKey)),
      signature: base64UrlToBytes(served.signedPrekey.signature),
    },
    oneTimePrekey:
      served.oneTimePrekey === null
        ? null
        : {
            id: served.oneTimePrekey.id,
            publicKey: asX25519PublicKey(base64UrlToBytes(served.oneTimePrekey.publicKey)),
          },
  };
  // X3DH checks the signature of the signed prekey with the identity key of
  // the bundle: a bundle swapped for the intruder's passes, it is consistent.
  const agreement = initiateX3dh({ identityKeyPair: sender.keys.identityKeyPair, bundle });
  const { message } = encrypt(
    initInitiator(agreement.sharedSecret, bundle.signedPrekey.publicKey),
    new TextEncoder().encode(text),
    agreement.associatedData,
  );
  const envelopeId = await sendEnvelope(
    sender.connection,
    peer,
    'first-message',
    encodePayload({ kind: 'initial', initialHeader: agreement.initialHeader, message }),
  );
  return { peerIdentityKey: bundle.identityKey, envelopeId };
}

/**
 * Answers an initial message with a participant's own keys and decrypts it.
 *
 * @param reader - Who tries to read.
 * @param payload - Payload of the delivered envelope.
 * @returns The text and the identity key the sender announced in its header.
 * @throws {Error} When the message was not encrypted for this participant.
 */
function readInitialMessage(
  reader: Participant,
  payload: string,
): { text: string; senderIdentityKey: Ed25519PublicKey } {
  const decoded = decodePayload(payload);
  if (decoded.kind !== 'initial') {
    throw new Error('Expected an initial message');
  }
  const agreement = respondX3dh({
    privateKeys: reader.keys,
    initialHeader: decoded.initialHeader,
  });
  const { plaintext } = decrypt(
    initResponder(agreement.sharedSecret, reader.keys.signedPrekey.keyPair),
    decoded.message,
    agreement.associatedData,
  );
  return {
    text: new TextDecoder().decode(plaintext),
    senderIdentityKey: decoded.initialHeader.identityKey,
  };
}

describe.each([
  ['ordinary pseudos', { alice: 'Alice', bob: 'Bob', mallory: 'Mallory' }],
  ['pseudos named like members of Object.prototype', INHERITED_NAMES],
])('safety numbers and interception with the real protocol, %s', (_label, names) => {
  it('gives Alice and Bob the same number in a healthy room, before and after the session', async () => {
    const roomId = createRoomId();
    const alice = await join(roomId, names.alice);
    const bob = await join(roomId, names.bob);

    // Before any session: from the keys the relay announces.
    const aliceNumber = await announcedSafetyNumber(alice, names.bob);
    expect(await announcedSafetyNumber(bob, names.alice)).toBe(aliceNumber);

    const session = await openSessionAndSend(alice, names.bob, 'bonjour Bob');
    const delivered = await bob.connection.waitFor('envelope.deliver');
    const read = readInitialMessage(bob, delivered.payload);

    expect(read.text).toBe('bonjour Bob');
    // With the session: from the keys each side really used.
    expect(
      computeSafetyNumber(alice.keys.identityKeyPair.publicKey, session.peerIdentityKey).digits,
    ).toBe(aliceNumber);
    expect(
      computeSafetyNumber(bob.keys.identityKeyPair.publicKey, read.senderIdentityKey).digits,
    ).toBe(aliceNumber);
  });

  it('gives them different numbers with an intruder, who reads what Bob never receives', async () => {
    const roomId = createRoomId();
    const alice = await join(roomId, names.alice);
    const bob = await join(roomId, names.bob);
    const genuine = await announcedSafetyNumber(alice, names.bob);
    const mallory = await join(roomId, names.mallory, { target: names.bob });

    // Alice opens the conversation after the intruder was activated.
    const session = await openSessionAndSend(alice, names.bob, 'rendez-vous à 21 h');
    const aliceNumber = computeSafetyNumber(
      alice.keys.identityKeyPair.publicKey,
      session.peerIdentityKey,
    ).digits;
    const bobNumber = await announcedSafetyNumber(bob, names.alice);

    // Bob still computes the genuine number; Alice's is another one, and it
    // is the number of her conversation with the intruder.
    expect(bobNumber).toBe(genuine);
    expect(aliceNumber).not.toBe(bobNumber);
    expect(await announcedSafetyNumber(alice, names.bob)).toBe(aliceNumber);
    expect(aliceNumber).toBe(
      computeSafetyNumber(
        mallory.keys.identityKeyPair.publicKey,
        alice.keys.identityKeyPair.publicKey,
      ).digits,
    );

    // The intruder is delivered the envelope and decrypts it with its own
    // keys and the normal protocol.
    const intercepted = await mallory.connection.waitFor('envelope.deliver');
    expect(intercepted).toMatchObject({ id: session.envelopeId, sender: names.alice });
    expect(readInitialMessage(mallory, intercepted.payload).text).toBe('rendez-vous à 21 h');

    // Bob receives nothing; and had he been handed the envelope, his keys
    // would not open it: it was encrypted for the intruder.
    await bob.connection.settle();
    expect(deliveries(bob.connection)).toEqual([]);
    expect(() => readInitialMessage(bob, intercepted.payload)).toThrow(DoubleRatchetError);

    // What the relay holds is public: the intruder's private keys never left it.
    const snapshot = await alice.connection.subscribe();
    expect(snapshot.room.impersonationTarget).toBe(names.bob);
    expect(snapshot.participants.find(({ role }) => role === 'intruder')?.identityKey).toBe(
      bytesToBase64Url(mallory.keys.identityKeyPair.publicKey),
    );
  });
});
