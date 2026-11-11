/**
 * Integration tests of the conversation engine: real engines (Alice, Bob and
 * occasional others) with the real protocol, the real key store on an
 * in-memory IndexedDB, and the real relay client talking to a simulated
 * relay. Time is a manual clock; nothing touches the network. No tab has a
 * lock manager here: the identity lock has its own test file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { base64UrlToBytes, bytesToBase64Url, bytesToHex } from '../../protocol/primitives/index.ts';
import {
  listMessages,
  listSessionPeers,
  loadIdentityKeys,
  openKeystoreDatabase,
  readTabIdentity,
} from '../keystore/index.ts';
import { REQUEST_TIMEOUT_MS } from '../relay-client/index.ts';
import {
  MAX_MESSAGE_TEXT_BYTES,
  ONE_TIME_PREKEY_BATCH_SIZE,
  ONE_TIME_PREKEY_REPLENISH_THRESHOLD,
} from './constants.ts';
import { createConversationEngine } from './engine.ts';
import { decodePayload } from './payload.ts';
import { localOpeningWins } from './sessions.ts';
import {
  conversation,
  createRoom,
  dumpStore,
  lines,
  mapStorage,
  messageWithText,
  online,
  openAliceAndBob,
  payloadOf,
  reconnect,
  settle,
  stopBuiltEngines,
} from './testing/harness.ts';
import { listSecretValues } from './trace.ts';
import type { ConversationMessage } from './types.ts';

afterEach(stopBuiltEngines);

/**
 * Extracts the message key a message was encrypted or decrypted with.
 *
 * @param message - Message with its full trace.
 * @returns The key in hexadecimal.
 * @throws {Error} When the trace does not show the key.
 */
function messageKeyOf(message: ConversationMessage): string {
  const hex = message.trace.ratchet?.steps
    .find((step) => step.kind === 'cipher-keys')
    ?.values.find((value) => value.label === 'messageKey')?.hex;
  if (typeof hex !== 'string') {
    throw new Error(`Message ${message.id} does not expose its message key`);
  }
  return hex;
}

describe('starting', () => {
  it('creates the identity once, publishes public keys only and shows who is present', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);

    expect(alice.engine.getState().participants).toEqual([
      { pseudo: 'Alice', online: true, isSelf: true, role: 'member' },
      { pseudo: 'Bob', online: true, isSelf: false, role: 'member' },
    ]);
    expect(conversation(alice, 'Bob')).toMatchObject({
      hasSession: false,
      verification: null,
      peerIdentityKey: null,
      messages: [],
    });
    expect(alice.engine.getState().localIdentityKey).toEqual(alice.engine.getLocalIdentityKey());
    expect(readTabIdentity(mapStorage(alice.tabStorage))).toEqual(alice.identity);
    expect(room.relay.oneTimePrekeyCount('Alice')).toBe(ONE_TIME_PREKEY_BATCH_SIZE);

    // Nothing private went to the relay: no frame holds a private key of Bob.
    const database = await openKeystoreDatabase({ factory: bob.indexedDb });
    const keys = await loadIdentityKeys(database, bob.identity);
    database.close();
    const wire = JSON.stringify(room.relay.receivedFrames);
    expect(keys).not.toBeNull();
    for (const privateKey of [
      keys?.identityKeyPair.privateKey,
      keys?.signedPrekey.keyPair.privateKey,
      ...(keys?.oneTimePrekeys.map((prekey) => prekey.keyPair.privateKey) ?? []),
    ]) {
      expect(wire).not.toContain(bytesToBase64Url(privateKey ?? new Uint8Array()));
    }
  });

  it('reports a pseudo already taken and erases the keys it just created', async () => {
    const room = createRoom();
    const { alice } = await openAliceAndBob(room);

    const impostor = await room.open('Alice');
    await vi.waitFor(() => {
      expect(impostor.engine.getState().connection).toEqual({
        status: 'closed',
        reason: { kind: 'pseudo-taken' },
      });
    });
    await impostor.engine.whenIdle();

    const database = await openKeystoreDatabase({ factory: impostor.indexedDb });
    expect(await loadIdentityKeys(database, impostor.identity)).toBeNull();
    database.close();
    expect(readTabIdentity(mapStorage(impostor.tabStorage))).toBeNull();
    expect(alice.engine.getState().connection.status).toBe('online');
    await expect(impostor.engine.sendMessage('Bob', 'hello')).rejects.toMatchObject({
      code: 'ENGINE_CLOSED',
    });
  });

  it('reports a full room and erases the keys it just created', async () => {
    const room = createRoom(2);
    await openAliceAndBob(room);

    const carol = await room.open('Carol');
    await vi.waitFor(() => {
      expect(carol.engine.getState().connection).toEqual({
        status: 'closed',
        reason: { kind: 'room-full' },
      });
    });
    await carol.engine.whenIdle();

    const database = await openKeystoreDatabase({ factory: carol.indexedDb });
    expect(await loadIdentityKeys(database, carol.identity)).toBeNull();
    database.close();
  });

  it('reports a session replaced by the same identity in another tab, keeping its data', async () => {
    const room = createRoom();
    const { alice } = await openAliceAndBob(room);

    const sameAlice = await room.open('Alice', { reload: alice });
    await online(sameAlice);

    await vi.waitFor(() => {
      expect(alice.engine.getState().connection).toEqual({
        status: 'closed',
        reason: { kind: 'session-replaced' },
      });
    });
    expect(sameAlice.engine.getLocalIdentityKey()).toEqual(alice.engine.getLocalIdentityKey());
  });

  it('refuses a second start and any use before the first', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    const idle = createConversationEngine({ identity: alice.identity, locks: null });

    await expect(alice.engine.start()).rejects.toMatchObject({ code: 'ALREADY_STARTED' });
    await expect(idle.sendMessage('Bob', 'hello')).rejects.toMatchObject({ code: 'NOT_STARTED' });
    expect(() => idle.getLocalIdentityKey()).toThrow(
      expect.objectContaining({ code: 'NOT_STARTED' }),
    );
  });
});

describe('conversation', () => {
  it('delivers two messages written while Bob is offline, then empties the relay queue', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await bob.engine.stop();
    await settle(alice);
    expect(alice.engine.getState().participants).toContainEqual({
      pseudo: 'Bob',
      online: false,
      isSelf: false,
      role: 'member',
    });

    await alice.engine.sendMessage('Bob', 'premier message');
    await alice.engine.sendMessage('Bob', 'second message');
    await settle(alice);

    expect(conversation(alice, 'Bob').messages.map((message) => message.status)).toEqual([
      'sent',
      'sent',
    ]);
    expect(room.relay.queuedEnvelopes('Bob')).toHaveLength(2);
    // Until Bob answers, every envelope carries the X3DH initial header.
    for (const envelope of room.relay.queuedEnvelopes('Bob')) {
      expect(decodePayload(envelope.payload).kind).toBe('initial');
    }
    // The relay only ever saw ciphertext.
    const wire = JSON.stringify(room.relay.receivedFrames);
    for (const envelope of room.relay.queuedEnvelopes('Bob')) {
      const bytes = new TextDecoder().decode(base64UrlToBytes(envelope.payload));
      expect(bytes).not.toContain('message');
    }
    expect(wire).not.toContain('premier message');

    const bobAgain = await room.open('Bob', { reload: bob });
    await online(bobAgain);
    await settle(alice, bobAgain);

    expect(lines(bobAgain, 'Alice')).toEqual(['< premier message', '< second message']);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
    expect(conversation(bobAgain, 'Alice')).toMatchObject({
      hasSession: true,
      sessionRole: 'responder',
      verification: 'unverified',
      peerIdentityKey: alice.engine.getLocalIdentityKey(),
    });
    expect(bobAgain.engine.getPeerIdentityKey('Alice')).toEqual(alice.engine.getLocalIdentityKey());

    // The session opening is traced on the message that triggered it, on both sides.
    const [first, second] = conversation(alice, 'Bob').messages;
    expect(first?.trace.keyAgreement?.operation).toBe('x3dh-initiator');
    expect(first?.trace.keyAgreement?.steps.map((step) => step.kind)).toContain('dh4');
    expect(second?.trace.keyAgreement).toBeNull();
    const [received] = conversation(bobAgain, 'Alice').messages;
    expect(received?.trace.keyAgreement?.operation).toBe('x3dh-recipient');
    expect(received?.trace.secretsErased).toBe(false);

    // The one-time prekey served to Alice is gone on both sides.
    const database = await openKeystoreDatabase({ factory: bob.indexedDb });
    const keys = await loadIdentityKeys(database, bob.identity);
    database.close();
    expect(keys?.oneTimePrekeys).toHaveLength(ONE_TIME_PREKEY_BATCH_SIZE - 1);
    expect(room.relay.oneTimePrekeyCount('Bob')).toBe(ONE_TIME_PREKEY_BATCH_SIZE - 1);
  });

  it('alternates over several turns without ever reusing a message key', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const expected: string[] = [];

    for (let turn = 0; turn < 4; turn += 1) {
      await alice.engine.sendMessage('Bob', `Alice ${String(turn)}a`);
      await alice.engine.sendMessage('Bob', `Alice ${String(turn)}b`);
      await settle(alice, bob);
      await bob.engine.sendMessage('Alice', `Bob ${String(turn)}`);
      await settle(alice, bob);
      expected.push(`Alice ${String(turn)}a`, `Alice ${String(turn)}b`, `Bob ${String(turn)}`);
    }

    expect(lines(alice, 'Bob').map((line) => line.slice(2))).toEqual(expected);
    expect(lines(bob, 'Alice').map((line) => line.slice(2))).toEqual(expected);
    expect(room.relay.queuedEnvelopes()).toEqual([]);

    const sentKeys = [
      ...conversation(alice, 'Bob').messages,
      ...conversation(bob, 'Alice').messages,
    ]
      .filter((message) => message.direction === 'sent')
      .map(messageKeyOf);
    expect(sentKeys).toHaveLength(expected.length);
    expect(new Set(sentKeys).size).toBe(sentKeys.length);
    // Each side decrypted every message with the very key it was encrypted with.
    for (const text of expected) {
      expect(messageKeyOf(messageWithText(alice, 'Bob', text))).toBe(
        messageKeyOf(messageWithText(bob, 'Alice', text)),
      );
    }
    // Once Bob answered, Alice stops attaching the initial header.
    expect(decodePayload(payloadOf(messageWithText(alice, 'Bob', 'Alice 1a'))).kind).toBe('normal');
  });

  it('displays messages released out of order in the order they were sent', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    alice.engine.setCapriciousNetwork(true);

    const ids = [
      await alice.engine.sendMessage('Bob', 'un'),
      await alice.engine.sendMessage('Bob', 'deux'),
      await alice.engine.sendMessage('Bob', 'trois'),
    ];
    await settle(alice, bob);

    expect(alice.engine.getState().capriciousNetwork).toMatchObject({
      enabled: true,
      held: ids.map((messageId) => ({ messageId, peer: 'Bob' })),
    });
    expect(conversation(alice, 'Bob').messages.map((message) => message.status)).toEqual([
      'held',
      'held',
      'held',
    ]);
    expect(room.relay.storedEnvelopeCount()).toBe(0);

    for (const index of [2, 0, 1]) {
      alice.engine.releaseHeldEnvelope(ids[index] ?? '');
      await settle(alice, bob);
    }

    expect(lines(bob, 'Alice')).toEqual(['< un', '< deux', '< trois']);
    expect(alice.engine.getState().capriciousNetwork.held).toEqual([]);
    expect(conversation(alice, 'Bob').messages.map((message) => message.status)).toEqual([
      'sent',
      'sent',
      'sent',
    ]);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
    expect(() => {
      alice.engine.releaseHeldEnvelope(ids[0] ?? '');
    }).toThrow(expect.objectContaining({ code: 'UNKNOWN_HELD_ENVELOPE' }));
  });

  it('carries on after a dropped message', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'avant');
    await settle(alice, bob);

    alice.engine.setCapriciousNetwork(true);
    const lost = await alice.engine.sendMessage('Bob', 'perdu');
    await alice.engine.sendMessage('Bob', 'retenu');
    await alice.engine.dropHeldEnvelope(lost);
    // Turning the mode off releases what is still retained.
    alice.engine.setCapriciousNetwork(false);
    await alice.engine.sendMessage('Bob', 'après');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'reçu');
    await settle(alice, bob);

    expect(lines(bob, 'Alice')).toEqual(['< avant', '< retenu', '< après', '> reçu']);
    expect(messageWithText(alice, 'Bob', 'perdu')).toMatchObject({
      status: 'failed',
      failure: { kind: 'dropped' },
    });
    expect(lines(alice, 'Bob')).toEqual(['> avant', '> perdu', '> retenu', '> après', '< reçu']);
  });

  it('rejects altered, replayed and malformed envelopes and keeps the session working', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'salut');
    await settle(alice, bob);
    // The genuine envelope is retained so its altered copy arrives first.
    alice.engine.setCapriciousNetwork(true);
    const id = await alice.engine.sendMessage('Bob', 'ça va ?');
    const genuine = payloadOf(messageWithText(alice, 'Bob', 'ça va ?'));
    const before = bob.engine.getSerializedSessionState('Alice');

    const bytes = base64UrlToBytes(genuine);
    const altered = bytesToBase64Url(bytes.with(bytes.length - 1, (bytes.at(-1) ?? 0) ^ 1));
    room.relay.inject('Alice', 'Bob', altered);
    await settle(alice, bob);
    expect(lines(bob, 'Alice').at(-1)).toBe('! AUTHENTICATION_FAILED');
    expect(bob.engine.getSerializedSessionState('Alice')).toBe(before);

    // The session is intact: the genuine envelope still decrypts.
    alice.engine.releaseHeldEnvelope(id);
    alice.engine.setCapriciousNetwork(false);
    await settle(alice, bob);
    const afterGenuine = bob.engine.getSerializedSessionState('Alice');
    expect(afterGenuine).not.toBe(before);

    room.relay.inject('Alice', 'Bob', genuine);
    await settle(alice, bob);
    room.relay.inject('Alice', 'Bob', 'AAAA');
    await settle(alice, bob);

    expect(lines(bob, 'Alice')).toEqual([
      '< bonjour',
      '> salut',
      '! AUTHENTICATION_FAILED',
      '< ça va ?',
      '! DUPLICATE_MESSAGE',
      '! INVALID_PAYLOAD',
    ]);
    const rejected = conversation(bob, 'Alice').messages.filter(
      (message) => message.status === 'rejected',
    );
    expect(rejected.every((message) => message.text === null)).toBe(true);
    // The trace of a rejection names the reason and holds no plaintext.
    expect(rejected[0]?.trace.ratchet?.steps.at(-1)).toMatchObject({
      kind: 'rejected',
      details: { reason: 'AUTHENTICATION_FAILED' },
    });
    expect(JSON.stringify(rejected)).not.toContain(bytesToHex(new TextEncoder().encode('ça va')));
    expect(bob.engine.getSerializedSessionState('Alice')).toBe(afterGenuine);
    // Rejected envelopes are acknowledged, not delivered forever.
    expect(room.relay.queuedEnvelopes()).toEqual([]);

    room.clock.advance(1_000);
    await alice.engine.sendMessage('Bob', 'toujours là ?');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'oui');
    await settle(alice, bob);

    expect(lines(bob, 'Alice').slice(-2)).toEqual(['< toujours là ?', '> oui']);
    expect(lines(alice, 'Bob')).toEqual([
      '> bonjour',
      '< salut',
      '> ça va ?',
      '> toujours là ?',
      '< oui',
    ]);
  });

  it('rejects a message for which no session exists', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'salut');
    await settle(alice, bob);
    const carol = await room.open('Carol');
    await online(carol);

    // A normal message of the Alice-Bob session, replayed to Carol.
    room.relay.inject('Bob', 'Carol', payloadOf(messageWithText(bob, 'Alice', 'salut')));
    await settle(carol);

    expect(lines(carol, 'Bob')).toEqual(['! NO_SESSION']);
    expect(conversation(carol, 'Bob').hasSession).toBe(false);
  });

  it('exposes the associated data of a session, the same on both sides, as a copy', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);

    expect(alice.engine.getSessionAssociatedData('Bob')).toBeNull();

    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    // X3DH: the initiator's identity key followed by the recipient's.
    const expected = Uint8Array.from([
      ...alice.engine.getLocalIdentityKey(),
      ...bob.engine.getLocalIdentityKey(),
    ]);
    const associatedData = alice.engine.getSessionAssociatedData('Bob');
    expect(associatedData).toEqual(expected);
    expect(bob.engine.getSessionAssociatedData('Alice')).toEqual(expected);
    expect(alice.engine.getSessionAssociatedData('Carol')).toBeNull();

    associatedData?.fill(0);
    expect(alice.engine.getSessionAssociatedData('Bob')).toEqual(expected);
    await bob.engine.sendMessage('Alice', 'salut');
    await settle(alice, bob);
    expect(lines(alice, 'Bob')).toEqual(['> bonjour', '< salut']);
  });

  it('does not duplicate an envelope delivered again after a reconnection', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    room.relay.ignoreAcknowledgements(true);
    await alice.engine.sendMessage('Bob', 'une seule fois');
    await settle(alice, bob);
    room.relay.inject('Alice', 'Bob', 'AAAA');
    await settle(alice, bob);
    expect(room.relay.queuedEnvelopes('Bob')).toHaveLength(2);

    room.relay.ignoreAcknowledgements(false);
    room.relay.disconnect('Bob');
    await reconnect(room, bob);
    await settle(alice, bob);

    expect(lines(bob, 'Alice')).toEqual(['< une seule fois', '! INVALID_PAYLOAD']);
    // Delivered again, recognized, acknowledged again.
    expect(room.relay.queuedEnvelopes()).toEqual([]);

    // The same holds across a reload: deduplication relies on the key store.
    room.relay.ignoreAcknowledgements(true);
    await alice.engine.sendMessage('Bob', 'encore une');
    await settle(alice, bob);
    await bob.engine.stop();
    room.relay.ignoreAcknowledgements(false);
    const bobAgain = await room.open('Bob', { reload: bob });
    await online(bobAgain);
    await settle(alice, bobAgain);

    expect(lines(bobAgain, 'Alice')).toEqual([
      '< une seule fois',
      '! INVALID_PAYLOAD',
      '< encore une',
    ]);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });

  it('delivers a single copy when the connection drops during the send', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.stop();
    const before = alice.engine.getSerializedSessionState('Bob');

    room.relay.loseNextAcceptance();
    const id = await alice.engine.sendMessage('Bob', 'coupure');
    const encrypted = alice.engine.getSerializedSessionState('Bob');
    await settle(alice);

    expect(messageWithText(alice, 'Bob', 'coupure').status).toBe('pending');
    expect(encrypted).not.toBe(before);

    await reconnect(room, alice);
    await settle(alice);

    expect(messageWithText(alice, 'Bob', 'coupure')).toMatchObject({ id, status: 'sent' });
    // Sent again under the same identifier, never encrypted a second time.
    expect(alice.engine.getSerializedSessionState('Bob')).toBe(encrypted);
    const sends = room.relay.receivedFrames.filter(
      (frame) => frame.type === 'envelope.send' && frame.clientId === id,
    );
    expect(sends).toHaveLength(2);
    expect(new Set(sends.map((frame) => JSON.stringify(frame))).size).toBe(1);
    // The relay recognized the identifier: one envelope for this message.
    expect(room.relay.storedEnvelopeCount()).toBe(2);
    expect(room.relay.queuedEnvelopes('Bob')).toHaveLength(1);

    const bobAgain = await room.open('Bob', { reload: bob });
    await online(bobAgain);
    await settle(alice, bobAgain);
    expect(lines(bobAgain, 'Alice')).toEqual(['< bonjour', '< coupure']);
  });

  it('shows one readable copy when the resend reaches a recipient who already acknowledged', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    // Bob receives and acknowledges the first copy before Alice reconnects:
    // the relay, like the real one, has by then forgotten the identifier and
    // stores the resend as a new envelope.
    room.relay.loseNextAcceptance();
    await alice.engine.sendMessage('Bob', 'coupure');
    await settle(alice, bob);
    await reconnect(room, alice);
    await settle(alice, bob);

    expect(messageWithText(alice, 'Bob', 'coupure').status).toBe('sent');
    // The second copy is the same ciphertext: the ratchet refuses it.
    expect(lines(bob, 'Alice')).toEqual(['< bonjour', '< coupure', '! DUPLICATE_MESSAGE']);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });

  it('sends the same envelope again when the relay does not answer in time, and the relay keeps one copy while the first still waits', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.stop();

    // The relay stores the envelope but its answer never comes.
    room.relay.withholdNextAcceptance();
    const id = await alice.engine.sendMessage('Bob', 'sans réponse');
    const encrypted = alice.engine.getSerializedSessionState('Bob');
    const sends = (): unknown[] =>
      room.relay.receivedFrames.filter(
        (frame) => frame.type === 'envelope.send' && frame.clientId === id,
      );
    await settle(alice);
    expect(room.relay.queuedEnvelopes('Bob')).toHaveLength(1);

    // Until the delay has run out, the message waits and nothing is sent again.
    room.clock.advance(REQUEST_TIMEOUT_MS - 1);
    await settle(alice);
    expect(messageWithText(alice, 'Bob', 'sans réponse')).toMatchObject({ id, status: 'pending' });
    expect(sends()).toHaveLength(1);

    // The request fails on the delay; the message is not failed, it is sent again.
    room.clock.advance(1);
    await settle(alice);

    expect(messageWithText(alice, 'Bob', 'sans réponse')).toMatchObject({
      id,
      status: 'sent',
      failure: null,
    });
    // Same identifier, same ciphertext: the frame is the first one, byte for
    // byte, and the ratchet did not advance a second time.
    expect(sends()).toHaveLength(2);
    expect(new Set(sends().map((frame) => JSON.stringify(frame))).size).toBe(1);
    expect(alice.engine.getSerializedSessionState('Bob')).toBe(encrypted);
    // The first copy was still waiting: the relay recognized the identifier.
    expect(room.relay.storedEnvelopeCount()).toBe(2);
    expect(room.relay.queuedEnvelopes('Bob')).toHaveLength(1);

    const bobAgain = await room.open('Bob', { reload: bob });
    await online(bobAgain);
    await settle(alice, bobAgain);
    expect(lines(bobAgain, 'Alice')).toEqual(['< bonjour', '< sans réponse']);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });

  it('shows the text once when the unanswered send had in fact been delivered: the copy sent again is rejected as a duplicate', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    // Bob receives and acknowledges the envelope; only the answer to Alice
    // never comes. By the time she sends again, the relay has deleted the
    // envelope and kept no trace of its identifier.
    room.relay.withholdNextAcceptance();
    const id = await alice.engine.sendMessage('Bob', 'sans réponse');
    const encrypted = alice.engine.getSerializedSessionState('Bob');
    await settle(alice, bob);
    expect(lines(bob, 'Alice')).toEqual(['< bonjour', '< sans réponse']);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
    expect(messageWithText(alice, 'Bob', 'sans réponse').status).toBe('pending');
    const received = bob.engine.getSerializedSessionState('Alice');

    room.clock.advance(REQUEST_TIMEOUT_MS);
    await settle(alice, bob);

    expect(messageWithText(alice, 'Bob', 'sans réponse')).toMatchObject({ id, status: 'sent' });
    const sends = room.relay.receivedFrames.filter(
      (frame) => frame.type === 'envelope.send' && frame.clientId === id,
    );
    expect(sends).toHaveLength(2);
    expect(new Set(sends.map((frame) => JSON.stringify(frame))).size).toBe(1);
    expect(alice.engine.getSerializedSessionState('Bob')).toBe(encrypted);
    // The relay stored the copy as a new envelope: three in all.
    expect(room.relay.storedEnvelopeCount()).toBe(3);

    // Bob's ratchet refuses the second copy: the text appears once, the copy
    // is listed as a duplicate without any plaintext, and his session did not move.
    expect(lines(bob, 'Alice')).toEqual(['< bonjour', '< sans réponse', '! DUPLICATE_MESSAGE']);
    expect(
      conversation(bob, 'Alice').messages.filter((message) => message.text === 'sans réponse'),
    ).toHaveLength(1);
    expect(bob.engine.getSerializedSessionState('Alice')).toBe(received);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });

  it('keeps a message written offline pending and sends it once reconnected', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    room.relay.setReachable(false);
    await vi.waitFor(() => {
      expect(alice.engine.getState().connection.status).toBe('reconnecting');
    });
    await alice.engine.sendMessage('Bob', 'hors ligne');
    expect(messageWithText(alice, 'Bob', 'hors ligne').status).toBe('pending');
    // Without a session, the first message needs the relay.
    await expect(alice.engine.sendMessage('Carol', 'bonjour')).rejects.toMatchObject({
      code: 'RELAY_OFFLINE',
    });

    room.relay.setReachable(true);
    room.clock.advance(60_000);
    await online(alice);
    await online(bob);
    await settle(alice, bob);

    expect(messageWithText(alice, 'Bob', 'hors ligne').status).toBe('sent');
    expect(lines(bob, 'Alice')).toEqual(['< bonjour', '< hors ligne']);
  });

  it('marks a message failed when the relay refuses its envelope', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.stop();
    room.relay.unregister('Bob');

    await alice.engine.sendMessage('Bob', 'il y a quelqu’un ?');
    await settle(alice);

    expect(messageWithText(alice, 'Bob', 'il y a quelqu’un ?')).toMatchObject({
      status: 'failed',
      failure: { kind: 'relay-refused', code: 'UNKNOWN_PARTICIPANT' },
    });
    expect(alice.events).toEqual([]);
  });

  it('refuses invalid sends without storing anything', async () => {
    const room = createRoom();
    const { alice } = await openAliceAndBob(room);

    await expect(alice.engine.sendMessage('Bob', '')).rejects.toMatchObject({
      code: 'EMPTY_MESSAGE',
    });
    await expect(
      alice.engine.sendMessage('Bob', 'a'.repeat(MAX_MESSAGE_TEXT_BYTES + 1)),
    ).rejects.toMatchObject({ code: 'MESSAGE_TOO_LONG' });
    await expect(alice.engine.sendMessage('Alice', 'moi')).rejects.toMatchObject({
      code: 'INVALID_PEER',
    });
    await expect(alice.engine.sendMessage('not a pseudo', 'a')).rejects.toMatchObject({
      code: 'INVALID_PEER',
    });
    await expect(alice.engine.sendMessage('Nobody', 'a')).rejects.toMatchObject({
      code: 'UNKNOWN_PEER',
    });

    expect(conversation(alice, 'Bob').messages).toEqual([]);
    // The refused texts consumed no session: the next send opens it normally.
    await alice.engine.sendMessage('Bob', 'a'.repeat(MAX_MESSAGE_TEXT_BYTES));
    await settle(alice);
    expect(conversation(alice, 'Bob').messages.map((message) => message.status)).toEqual(['sent']);
  });

  it('asks for no key bundle and opens no session for a first message that is empty or too long', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const bundleRequests = (): number =>
      room.relay.receivedFrames.filter((frame) => frame.type === 'bundle.request').length;

    await expect(alice.engine.sendMessage('Bob', '')).rejects.toMatchObject({
      code: 'EMPTY_MESSAGE',
    });
    // The bound is in bytes of UTF-8: fewer characters than the limit, more bytes.
    await expect(
      alice.engine.sendMessage('Bob', 'é'.repeat(MAX_MESSAGE_TEXT_BYTES / 2 + 1)),
    ).rejects.toMatchObject({ code: 'MESSAGE_TOO_LONG' });
    await settle(alice, bob);

    // Nothing was asked of the relay: Bob's one-time prekeys are all there.
    expect(bundleRequests()).toBe(0);
    expect(room.relay.oneTimePrekeyCount('Bob')).toBe(ONE_TIME_PREKEY_BATCH_SIZE);
    expect(room.relay.storedEnvelopeCount()).toBe(0);
    expect(conversation(alice, 'Bob')).toMatchObject({ hasSession: false, messages: [] });
    expect(await dumpStore(alice.indexedDb, 'sessions')).toEqual([]);
    expect(await dumpStore(alice.indexedDb, 'messages')).toEqual([]);

    // The valid message that follows opens the session as a first message does.
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    expect(bundleRequests()).toBe(1);
    expect(room.relay.oneTimePrekeyCount('Bob')).toBe(ONE_TIME_PREKEY_BATCH_SIZE - 1);
    expect(conversation(alice, 'Bob').hasSession).toBe(true);
    expect(await dumpStore(alice.indexedDb, 'sessions')).toHaveLength(1);
    expect(lines(alice, 'Bob')).toEqual(['> bonjour']);
    expect(lines(bob, 'Alice')).toEqual(['< bonjour']);
  });
});

describe('reload', () => {
  it('restores history and session of both sides and lets the conversation go on', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'un');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'deux');
    await settle(alice, bob);
    await alice.engine.markVerified('Bob', bob.engine.getLocalIdentityKey());
    const sessionBefore = alice.engine.getSerializedSessionState('Bob');

    await alice.engine.stop();
    const aliceAgain = await room.open('Alice', { reload: alice });

    // Restored from the key store alone, before the relay says anything.
    expect(lines(aliceAgain, 'Bob')).toEqual(['> un', '< deux']);
    expect(aliceAgain.engine.getSerializedSessionState('Bob')).toBe(sessionBefore);
    expect(conversation(aliceAgain, 'Bob')).toMatchObject({
      hasSession: true,
      sessionRole: 'initiator',
      verification: 'verified',
      identityKeyChanged: false,
    });
    // Old messages only have their public trace, and say so.
    for (const message of conversation(aliceAgain, 'Bob').messages) {
      expect(message.trace.secretsErased).toBe(true);
      expect(listSecretValues(message.trace)).toEqual([]);
      expect(message.trace.ratchet?.secretsErased).toBe(true);
      expect(message.trace.ratchet?.steps.length).toBeGreaterThan(0);
    }
    expect(messageWithText(aliceAgain, 'Bob', 'un').trace.keyAgreement?.steps.length).toBe(
      messageWithText(alice, 'Bob', 'un').trace.keyAgreement?.steps.length,
    );

    await online(aliceAgain);
    await aliceAgain.engine.sendMessage('Bob', 'trois');
    await settle(aliceAgain, bob);

    await bob.engine.stop();
    const bobAgain = await room.open('Bob', { reload: bob });
    await online(bobAgain);
    await bobAgain.engine.sendMessage('Alice', 'quatre');
    await settle(aliceAgain, bobAgain);
    await aliceAgain.engine.sendMessage('Bob', 'cinq');
    await settle(aliceAgain, bobAgain);

    expect(lines(aliceAgain, 'Bob')).toEqual(['> un', '< deux', '> trois', '< quatre', '> cinq']);
    expect(lines(bobAgain, 'Alice')).toEqual(['< un', '> deux', '< trois', '> quatre', '< cinq']);
    expect(messageWithText(aliceAgain, 'Bob', 'cinq').trace.secretsErased).toBe(false);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });

  it('sends again, after a reload, the messages that were still pending', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    room.relay.setReachable(false);
    await vi.waitFor(() => {
      expect(alice.engine.getState().connection.status).toBe('reconnecting');
    });
    const id = await alice.engine.sendMessage('Bob', 'avant de recharger');
    alice.engine.setCapriciousNetwork(true);
    await alice.engine.sendMessage('Bob', 'retenu puis rechargé');
    const sessionBefore = alice.engine.getSerializedSessionState('Bob');
    await alice.engine.stop();

    room.relay.setReachable(true);
    const aliceAgain = await room.open('Alice', { reload: alice });
    expect(conversation(aliceAgain, 'Bob').messages.map((message) => message.status)).toEqual([
      'sent',
      'pending',
      'pending',
    ]);
    await online(aliceAgain);
    await reconnect(room, bob);
    await settle(aliceAgain, bob);

    expect(messageWithText(aliceAgain, 'Bob', 'avant de recharger')).toMatchObject({
      id,
      status: 'sent',
    });
    expect(aliceAgain.engine.getSerializedSessionState('Bob')).toBe(sessionBefore);
    expect(lines(bob, 'Alice')).toEqual([
      '< bonjour',
      '< avant de recharger',
      '< retenu puis rechargé',
    ]);
  });
});

describe('special cases', () => {
  it('converges to one session when both sides open at the same time', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    alice.engine.setCapriciousNetwork(true);
    bob.engine.setCapriciousNetwork(true);
    await alice.engine.sendMessage('Bob', 'de Alice');
    await bob.engine.sendMessage('Alice', 'de Bob');
    expect(conversation(alice, 'Bob').sessionRole).toBe('initiator');
    expect(conversation(bob, 'Alice').sessionRole).toBe('initiator');

    alice.engine.setCapriciousNetwork(false);
    bob.engine.setCapriciousNetwork(false);
    await settle(alice, bob);

    const aliceWins = localOpeningWins(
      alice.engine.getLocalIdentityKey(),
      bob.engine.getLocalIdentityKey(),
    );
    const [winner, loser] = aliceWins ? [alice, bob] : [bob, alice];
    const winnerName = winner.identity.pseudo;
    const loserName = loser.identity.pseudo;

    // One session: the winner's. The loser adopted it as responder.
    expect(conversation(winner, loserName).sessionRole).toBe('initiator');
    expect(conversation(loser, winnerName).sessionRole).toBe('responder');
    // The winner's message is readable; the loser's is explicitly rejected
    // on one side and failed on the other.
    expect(lines(loser, winnerName)).toEqual([`> de ${loserName}`, `< de ${winnerName}`]);
    expect(lines(winner, loserName)).toEqual([`> de ${winnerName}`, '! SESSION_SUPERSEDED']);
    const lost = messageWithText(loser, winnerName, `de ${loserName}`);
    expect(lost).toMatchObject({ status: 'failed', failure: { kind: 'session-superseded' } });
    expect(loser.events).toContainEqual({
      type: 'session-superseded',
      peer: winnerName,
      failedMessageIds: [lost.id],
    });
    expect(winner.events).toEqual([]);

    await loser.engine.sendMessage(winnerName, 'suite 1');
    await settle(alice, bob);
    await winner.engine.sendMessage(loserName, 'suite 2');
    await settle(alice, bob);

    expect(lines(loser, winnerName).slice(-2)).toEqual(['> suite 1', '< suite 2']);
    expect(lines(winner, loserName).slice(-2)).toEqual(['< suite 1', '> suite 2']);
    expect(room.relay.queuedEnvelopes()).toEqual([]);

    // The failure survives a reload of the losing side.
    await loser.engine.stop();
    const loserAgain = await room.open(loserName, { reload: loser });
    expect(messageWithText(loserAgain, winnerName, `de ${loserName}`)).toMatchObject({
      status: 'failed',
      failure: { kind: 'unknown' },
    });
  });

  it('resets verification and raises an event when the identity key of a correspondent changes', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'salut');
    await settle(alice, bob);
    const firstKey = bob.engine.getLocalIdentityKey();

    expect(await alice.engine.markVerified('Bob', alice.engine.getLocalIdentityKey())).toBe(
      'identity-key-mismatch',
    );
    expect(conversation(alice, 'Bob').verification).toBe('unverified');
    expect(await alice.engine.markVerified('Bob', firstKey)).toBe('verified');
    expect(await alice.engine.markVerified('Carol', firstKey)).toBe('no-session');
    expect(conversation(alice, 'Bob')).toMatchObject({
      verification: 'verified',
      identityKeyChanged: false,
    });

    // The pseudo comes back under another identity key, in another browser.
    await bob.engine.stop();
    room.relay.unregister('Bob');
    room.clock.advance(60_000);
    const otherBob = await room.open('Bob');
    await online(otherBob);
    await otherBob.engine.sendMessage('Alice', 'c’est encore moi');
    await settle(alice, otherBob);
    const secondKey = otherBob.engine.getLocalIdentityKey();

    expect(secondKey).not.toEqual(firstKey);
    expect(conversation(alice, 'Bob')).toMatchObject({
      verification: 'unverified',
      identityKeyChanged: true,
      peerIdentityKey: secondKey,
      sessionRole: 'responder',
    });
    expect(alice.events).toEqual([
      {
        type: 'peer-identity-changed',
        peer: 'Bob',
        previousIdentityKey: firstKey,
        identityKey: secondKey,
        wasVerified: true,
      },
    ]);
    expect(lines(alice, 'Bob')).toEqual(['> bonjour', '< salut', '< c’est encore moi']);
    // Verifying the old key no longer works; the alert survives a reload.
    expect(await alice.engine.markVerified('Bob', firstKey)).toBe('identity-key-mismatch');
    await alice.engine.stop();
    const aliceAgain = await room.open('Alice', { reload: alice });
    expect(conversation(aliceAgain, 'Bob')).toMatchObject({
      verification: 'unverified',
      identityKeyChanged: true,
    });

    expect(await aliceAgain.engine.markVerified('Bob', secondKey)).toBe('verified');
    expect(conversation(aliceAgain, 'Bob')).toMatchObject({
      verification: 'verified',
      identityKeyChanged: false,
    });
    expect(await aliceAgain.engine.markUnverified('Bob')).toBe(true);
    expect(conversation(aliceAgain, 'Bob').verification).toBe('unverified');
  });

  it('publishes new one-time prekeys when the relay stock falls under the threshold', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const taken = ONE_TIME_PREKEY_BATCH_SIZE - ONE_TIME_PREKEY_REPLENISH_THRESHOLD + 1;

    room.relay.takeOneTimePrekeys('Bob', taken);
    room.relay.disconnect('Bob');
    await reconnect(room, bob);
    await settle(alice, bob);

    expect(room.relay.oneTimePrekeyCount('Bob')).toBe(ONE_TIME_PREKEY_BATCH_SIZE);
    const database = await openKeystoreDatabase({ factory: bob.indexedDb });
    const keys = await loadIdentityKeys(database, bob.identity);
    database.close();
    const ids = keys?.oneTimePrekeys.map((prekey) => prekey.id) ?? [];
    expect(ids).toHaveLength(ONE_TIME_PREKEY_BATCH_SIZE + taken);
    expect(new Set(ids).size).toBe(ids.length);

    // A session opened with one of the new keys works.
    room.relay.takeOneTimePrekeys('Bob', ONE_TIME_PREKEY_BATCH_SIZE - taken);
    await alice.engine.sendMessage('Bob', 'avec une nouvelle clé');
    await settle(alice, bob);
    expect(lines(bob, 'Alice')).toEqual(['< avec une nouvelle clé']);
    expect(
      messageWithText(bob, 'Alice', 'avec une nouvelle clé').trace.keyAgreement?.steps.map(
        (step) => step.kind,
      ),
    ).toContain('dh4');
  });
});

describe('traces and storage', () => {
  it('never writes a secret value of a trace to the key store', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'un');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'deux');
    await settle(alice, bob);
    await alice.engine.sendMessage('Bob', 'trois');
    await settle(alice, bob);
    room.relay.inject('Alice', 'Bob', payloadOf(messageWithText(alice, 'Bob', 'trois')));
    await settle(alice, bob);

    for (const [tab, peer] of [
      [alice, 'Bob'],
      [bob, 'Alice'],
    ] as const) {
      const messages = conversation(tab, peer).messages;
      const secrets = messages.flatMap((message) => listSecretValues(message.trace));
      const records = await dumpStore(tab.indexedDb, 'messages');
      const persisted = JSON.stringify(records);

      // The in-memory traces do hold secrets: X3DH outputs and message keys.
      expect(secrets.length).toBeGreaterThan(20);
      expect(messages[0]?.trace.keyAgreement?.steps.some((step) => step.kind === 'hkdf-sk')).toBe(
        true,
      );
      expect(records).toHaveLength(messages.length);
      for (const secret of secrets) {
        expect(persisted).not.toContain(secret);
      }
      // What is persisted is the same trace, flagged as stripped of its secrets.
      expect(persisted).toContain('"secretsErased":true');
      expect(persisted).not.toContain('"secretsErased":false');
      expect(persisted).toContain('chain-advance');
      expect(persisted).toContain(payloadOf(messageWithText(tab, peer, 'un')));
    }
  });

  it('erases keys, sessions, history and the tab identity when leaving the room', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'salut');
    await settle(alice, bob);

    await alice.engine.leave();

    expect(alice.engine.getState()).toMatchObject({
      connection: { status: 'closed', reason: { kind: 'left' } },
      localIdentityKey: null,
      participants: [],
      conversations: {},
    });
    expect(room.relay.isOnline('Alice')).toBe(false);
    expect(readTabIdentity(mapStorage(alice.tabStorage))).toBeNull();
    const database = await openKeystoreDatabase({ factory: alice.indexedDb });
    expect(await loadIdentityKeys(database, alice.identity)).toBeNull();
    expect(await listSessionPeers(database, alice.identity)).toEqual([]);
    expect(await listMessages(database, alice.identity, 'Bob')).toEqual([]);
    database.close();
    for (const store of ['identity', 'sessions', 'messages']) {
      expect(await dumpStore(alice.indexedDb, store)).toEqual([]);
    }
    // Bob's data, in his own browser, is untouched.
    expect(lines(bob, 'Alice')).toEqual(['< bonjour', '> salut']);
    await expect(alice.engine.sendMessage('Bob', 'encore')).rejects.toMatchObject({
      code: 'ENGINE_CLOSED',
    });
  });

  it('publishes immutable snapshots', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const snapshots: unknown[] = [];
    alice.engine.subscribe((state) => snapshots.push(state));
    const before = alice.engine.getState();

    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    const after = alice.engine.getState();
    expect(after).not.toBe(before);
    expect(before.conversations.Bob?.messages).toEqual([]);
    expect(snapshots.at(-1)).toBe(after);
    expect(Object.isFrozen(after)).toBe(true);
    expect(Object.isFrozen(after.conversations)).toBe(true);
    expect(Object.isFrozen(after.conversations.Bob?.messages)).toBe(true);
  });
});
