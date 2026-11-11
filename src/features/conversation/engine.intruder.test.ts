/**
 * Integration tests of the conversation engine with a third participant, the
 * intruder of the interception demo: three real engines, each with its own
 * key store, on the simulated relay.
 *
 * They cover the role published for each participant, the identity key of a
 * correspondent with and without a session, the scenario itself (the
 * intruder reads what the target never receives, and the safety numbers no
 * longer match), the change of identity key that follows when the target
 * writes, every refusal of an intruder, and the same scenario with pseudos
 * named like members of `Object.prototype`.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { computeSafetyNumber } from '../../protocol/fingerprint/index.ts';
import {
  conversation,
  createRoom,
  dumpStore,
  lines,
  online,
  reconnect,
  settle,
  stopBuiltEngines,
  type Room,
  type Tab,
} from './testing/harness.ts';
import type { RoomParticipant } from './types.ts';

afterEach(stopBuiltEngines);

/** Pseudos of the three participants of a scenario. */
interface Names {
  readonly alice: string;
  readonly bob: string;
  readonly mallory: string;
}

const ORDINARY_NAMES: Names = { alice: 'Alice', bob: 'Bob', mallory: 'Mallory' };

/** Pseudos the format accepts and every plain object answers to. */
const INHERITED_NAMES: Names = { alice: 'toString', bob: '__proto__', mallory: 'constructor' };

/**
 * Opens two members, then the intruder that impersonates the second one.
 *
 * @param room - Fixtures of the test.
 * @param names - Pseudos of the three participants.
 * @returns The three tabs, online and settled.
 */
async function openCompromisedRoom(
  room: Room,
  names: Names = ORDINARY_NAMES,
): Promise<{ alice: Tab; bob: Tab; mallory: Tab }> {
  const alice = await room.open(names.alice);
  const bob = await room.open(names.bob);
  await online(alice);
  await online(bob);
  const mallory = await room.open(names.mallory, { intruder: { target: names.bob } });
  await online(mallory);
  await settle(alice, bob, mallory);
  return { alice, bob, mallory };
}

/**
 * Computes the safety number a tab would show for a correspondent: its own
 * identity key and the one the engine gives for that correspondent.
 *
 * @param tab - Tab that computes.
 * @param peer - Pseudo of the correspondent.
 * @returns The 60 digits.
 * @throws {Error} When the engine knows no key for the correspondent.
 */
async function safetyNumber(tab: Tab, peer: string): Promise<string> {
  const identityKey = await tab.engine.requestPeerIdentityKey(peer);
  if (identityKey === null) {
    throw new Error(`${tab.identity.pseudo} knows no identity key for ${peer}`);
  }
  return computeSafetyNumber(tab.engine.getLocalIdentityKey(), identityKey).digits;
}

/**
 * Counts the identity key requests the relay received.
 *
 * @param room - Fixtures of the test.
 * @returns The number of `identity.request` frames so far.
 */
function identityRequestCount(room: Room): number {
  return room.relay.receivedFrames.filter((frame) => frame.type === 'identity.request').length;
}

/**
 * Waits for an engine to be closed.
 *
 * @param tab - Tab to watch.
 */
async function closed(tab: Tab): Promise<void> {
  await expect.poll(() => tab.engine.getState().connection.status).toBe('closed');
  await tab.engine.whenIdle();
}

describe('roles', () => {
  it('requires a role on every participant: one described without it does not compile', () => {
    // @ts-expect-error A participant always carries its role.
    const withoutRole: RoomParticipant = { pseudo: 'Alice', online: true, isSelf: true };

    expect(withoutRole).not.toHaveProperty('role');
  });

  it('publishes the role of each participant, the local one included', async () => {
    const room = createRoom();
    const { alice, bob, mallory } = await openCompromisedRoom(room);

    for (const tab of [alice, bob, mallory]) {
      expect(tab.engine.getState().participants).toEqual([
        { pseudo: 'Alice', online: true, isSelf: tab === alice, role: 'member' },
        { pseudo: 'Bob', online: true, isSelf: tab === bob, role: 'member' },
        { pseudo: 'Mallory', online: true, isSelf: tab === mallory, role: 'intruder' },
      ]);
    }
    expect(room.relay.impersonationState()).toEqual({ intruder: 'Mallory', target: 'Bob' });
  });

  it('declares the intruder only in the register frame, with public keys only', async () => {
    const room = createRoom();
    await openCompromisedRoom(room);

    const registrations = room.relay.receivedFrames.filter((frame) => frame.type === 'register');

    expect(registrations.map((frame) => [frame.pseudo, frame.intruder])).toEqual([
      ['Alice', undefined],
      ['Bob', undefined],
      ['Mallory', { target: 'Bob' }],
    ]);
    expect(Object.keys(registrations[2] ?? {}).sort()).toEqual([
      'challengeSignature',
      'identityKey',
      'intruder',
      'oneTimePrekeys',
      'pseudo',
      'signedPrekey',
      'type',
    ]);
  });

  it('keeps the role across a reload of the intruder, which declares nothing again', async () => {
    const room = createRoom();
    const { alice, bob, mallory } = await openCompromisedRoom(room);

    await mallory.engine.stop();
    const malloryAgain = await room.open('Mallory', { reload: mallory });
    await online(malloryAgain);
    await settle(alice, bob, malloryAgain);

    expect(room.relay.receivedFrames.filter((frame) => frame.type === 'register')).toHaveLength(3);
    expect(alice.engine.getState().participants).toContainEqual({
      pseudo: 'Mallory',
      online: true,
      isSelf: false,
      role: 'intruder',
    });
    expect(malloryAgain.engine.getState().participants).toContainEqual({
      pseudo: 'Mallory',
      online: true,
      isSelf: true,
      role: 'intruder',
    });
    // The interception goes on with the reloaded tab.
    await alice.engine.sendMessage('Bob', 'encore là ?');
    await settle(alice, bob, malloryAgain);
    expect(lines(malloryAgain, 'Alice')).toEqual(['< encore là ?']);
    expect(lines(bob, 'Alice')).toEqual([]);
  });
});

describe('identity key of a correspondent', () => {
  it('comes from the relay without a session, and costs no one-time prekey', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    const bob = await room.open('Bob');
    await online(alice);
    await online(bob);
    await settle(alice, bob);
    const stock = room.relay.oneTimePrekeyCount('Bob');

    const key = await alice.engine.requestPeerIdentityKey('Bob');

    expect(key).toEqual(bob.engine.getLocalIdentityKey());
    expect(identityRequestCount(room)).toBe(1);
    expect(room.relay.oneTimePrekeyCount('Bob')).toBe(stock);
    // No session was opened, nothing was stored.
    expect(conversation(alice, 'Bob')).toMatchObject({ hasSession: false, peerIdentityKey: null });
    expect(alice.engine.getPeerIdentityKey('Bob')).toBeNull();
    expect(await dumpStore(alice.indexedDb, 'sessions')).toEqual([]);
  });

  it('comes from the session once there is one, without asking the relay', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    const bob = await room.open('Bob');
    await online(alice);
    await online(bob);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    const aliceSide = await alice.engine.requestPeerIdentityKey('Bob');
    const bobSide = await bob.engine.requestPeerIdentityKey('Alice');

    expect(aliceSide).toEqual(bob.engine.getLocalIdentityKey());
    expect(bobSide).toEqual(alice.engine.getLocalIdentityKey());
    expect(identityRequestCount(room)).toBe(0);
  });

  it('is null for a pseudo that is not registered in the room', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);

    expect(await alice.engine.requestPeerIdentityKey('Nobody')).toBeNull();
  });

  it('refuses the local pseudo and a malformed one without asking the relay', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);

    for (const peer of ['Alice', 'not a pseudo!', '']) {
      await expect(alice.engine.requestPeerIdentityKey(peer)).rejects.toMatchObject({
        name: 'ConversationError',
        code: 'INVALID_PEER',
      });
    }
    expect(identityRequestCount(room)).toBe(0);
  });

  it('says so when the relay is not reachable, the engine not started or closed', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    const bob = await room.open('Bob');
    await online(alice);
    await online(bob);
    await settle(alice, bob);
    const idle = room.create('Carol');
    await expect(idle.engine.requestPeerIdentityKey('Bob')).rejects.toMatchObject({
      code: 'NOT_STARTED',
    });

    room.relay.setReachable(false);
    await expect.poll(() => alice.engine.getState().connection.status).toBe('reconnecting');
    await expect(alice.engine.requestPeerIdentityKey('Bob')).rejects.toMatchObject({
      code: 'RELAY_OFFLINE',
    });

    room.relay.setReachable(true);
    await reconnect(room, alice);
    expect(await alice.engine.requestPeerIdentityKey('Bob')).toEqual(
      bob.engine.getLocalIdentityKey(),
    );
    await alice.engine.stop();
    await expect(alice.engine.requestPeerIdentityKey('Bob')).rejects.toMatchObject({
      code: 'ENGINE_CLOSED',
    });
  });
});

describe.each([
  ['ordinary pseudos', ORDINARY_NAMES],
  ['pseudos named like members of Object.prototype', INHERITED_NAMES],
])('safety numbers and interception, %s', (_label, names) => {
  it('gives both sides the same number in a healthy room, before and after the session', async () => {
    const room = createRoom();
    const alice = await room.open(names.alice);
    const bob = await room.open(names.bob);
    await online(alice);
    await online(bob);
    await settle(alice, bob);

    const before = await safetyNumber(alice, names.bob);
    expect(await safetyNumber(bob, names.alice)).toBe(before);

    await alice.engine.sendMessage(names.bob, 'bonjour');
    await settle(alice, bob);

    expect(lines(bob, names.alice)).toEqual(['< bonjour']);
    expect(await safetyNumber(alice, names.bob)).toBe(before);
    expect(await safetyNumber(bob, names.alice)).toBe(before);
    expect(before).toMatch(/^[0-9]{60}$/);
  });

  it('gives them different numbers with an intruder, who reads what the target never receives', async () => {
    const room = createRoom();
    const alice = await room.open(names.alice);
    const bob = await room.open(names.bob);
    await online(alice);
    await online(bob);
    await settle(alice, bob);
    const genuine = await safetyNumber(alice, names.bob);
    const mallory = await room.open(names.mallory, { intruder: { target: names.bob } });
    await online(mallory);
    await settle(alice, bob, mallory);

    // The intruder was activated before Alice opens the conversation.
    await alice.engine.sendMessage(names.bob, 'rendez-vous à 21 h');
    await alice.engine.sendMessage(names.bob, 'devant la gare');
    await settle(alice, bob, mallory);

    // Alice sees an ordinary conversation with the target...
    expect(lines(alice, names.bob)).toEqual(['> rendez-vous à 21 h', '> devant la gare']);
    expect(conversation(alice, names.bob)).toMatchObject({
      hasSession: true,
      sessionRole: 'initiator',
      verification: 'unverified',
      identityKeyChanged: false,
    });
    expect(conversation(alice, names.bob).messages.map(({ status }) => status)).toEqual([
      'sent',
      'sent',
    ]);
    // ...whose session was opened with the intruder's identity key.
    expect(alice.engine.getPeerIdentityKey(names.bob)).toEqual(
      mallory.engine.getLocalIdentityKey(),
    );
    expect(alice.engine.getPeerIdentityKey(names.bob)).not.toEqual(
      bob.engine.getLocalIdentityKey(),
    );

    // The intruder reads both messages with the normal protocol.
    expect(lines(mallory, names.alice)).toEqual(['< rendez-vous à 21 h', '< devant la gare']);
    expect(conversation(mallory, names.alice)).toMatchObject({
      hasSession: true,
      sessionRole: 'responder',
    });
    // The target received nothing, and nothing waits for it.
    expect(lines(bob, names.alice)).toEqual([]);
    expect(conversation(bob, names.alice).hasSession).toBe(false);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
    expect(bob.events).toEqual([]);

    // The numbers no longer match: Bob still computes the genuine one,
    // Alice computes the number of her conversation with the intruder.
    const aliceNumber = await safetyNumber(alice, names.bob);
    const bobNumber = await safetyNumber(bob, names.alice);
    expect(bobNumber).toBe(genuine);
    expect(aliceNumber).not.toBe(bobNumber);
    expect(aliceNumber).toBe(await safetyNumber(mallory, names.alice));

    // The published state indexes the three pseudos like any others.
    expect(Object.keys(alice.engine.getState().conversations).sort()).toEqual(
      [names.bob, names.mallory].sort(),
    );
    expect(Object.getPrototypeOf(alice.engine.getState().conversations)).toBeNull();
    expect(alice.engine.getState().participants.map(({ pseudo, role }) => [pseudo, role])).toEqual([
      [names.alice, 'member'],
      [names.bob, 'member'],
      [names.mallory, 'intruder'],
    ]);
  });

  it('shows a changed identity key when the target writes after a verification', async () => {
    const room = createRoom();
    const { alice, bob, mallory } = await openCompromisedRoom(room, names);
    await alice.engine.sendMessage(names.bob, 'bonjour');
    await settle(alice, bob, mallory);
    const intruderKey = mallory.engine.getLocalIdentityKey();
    const bobKey = bob.engine.getLocalIdentityKey();
    // Alice marks the conversation verified without comparing with Bob: what
    // she holds for him is the intruder's key.
    expect(await alice.engine.markVerified(names.bob, intruderKey)).toBe('verified');
    expect(conversation(alice, names.bob).verification).toBe('verified');
    expect(alice.engine.getVerifiedIdentityKey(names.bob)).toEqual(intruderKey);

    // Bob writes: his envelopes are not redirected, and they announce his
    // real identity key.
    await bob.engine.sendMessage(names.alice, 'tu ne réponds plus ?');
    await settle(alice, bob, mallory);

    expect(lines(alice, names.bob)).toEqual(['> bonjour', '< tu ne réponds plus ?']);
    expect(conversation(alice, names.bob)).toMatchObject({
      hasSession: true,
      sessionRole: 'responder',
      peerIdentityKey: bobKey,
      verification: 'unverified',
      identityKeyChanged: true,
    });
    expect(alice.events).toEqual([
      {
        type: 'peer-identity-changed',
        peer: names.bob,
        previousIdentityKey: intruderKey,
        identityKey: bobKey,
        wasVerified: true,
      },
    ]);
    // The key that had been verified is remembered; the number is now the genuine one.
    expect(alice.engine.getVerifiedIdentityKey(names.bob)).toEqual(intruderKey);
    expect(await safetyNumber(alice, names.bob)).toBe(await safetyNumber(bob, names.alice));
    expect(await alice.engine.markVerified(names.bob, intruderKey)).toBe('identity-key-mismatch');

    // The alert survives a reload, until the new key is verified.
    await alice.engine.stop();
    const aliceAgain = await room.open(names.alice, { reload: alice });
    expect(conversation(aliceAgain, names.bob)).toMatchObject({
      verification: 'unverified',
      identityKeyChanged: true,
    });
    expect(aliceAgain.engine.getVerifiedIdentityKey(names.bob)).toEqual(intruderKey);
    expect(await aliceAgain.engine.markVerified(names.bob, bobKey)).toBe('verified');
    expect(conversation(aliceAgain, names.bob)).toMatchObject({
      verification: 'verified',
      identityKeyChanged: false,
    });
    expect(aliceAgain.engine.getVerifiedIdentityKey(names.bob)).toEqual(bobKey);
  });
});

describe('what the malicious mode leaves alone', () => {
  it('keeps the intruder an ordinary correspondent, also of its target', async () => {
    const room = createRoom();
    const { alice, bob, mallory } = await openCompromisedRoom(room);

    await mallory.engine.sendMessage('Bob', 'bonjour Bob, ici Mallory');
    await settle(alice, bob, mallory);
    await bob.engine.sendMessage('Mallory', 'bonjour Mallory');
    await alice.engine.sendMessage('Mallory', 'qui es-tu ?');
    await settle(alice, bob, mallory);

    // The intruder asked for the real bundle of its target and reached it.
    expect(mallory.engine.getPeerIdentityKey('Bob')).toEqual(bob.engine.getLocalIdentityKey());
    expect(lines(bob, 'Mallory')).toEqual(['< bonjour Bob, ici Mallory', '> bonjour Mallory']);
    expect(lines(mallory, 'Bob')).toEqual(['> bonjour Bob, ici Mallory', '< bonjour Mallory']);
    expect(lines(mallory, 'Alice')).toEqual(['< qui es-tu ?']);
    // Nobody has a conversation with oneself.
    for (const tab of [alice, bob, mallory]) {
      expect(tab.engine.getState().conversations[tab.identity.pseudo]).toBeUndefined();
    }
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });

  it('serves the identity keys as the bundles: swapped for the others, real for the intruder', async () => {
    const room = createRoom();
    const { alice, bob, mallory } = await openCompromisedRoom(room);

    expect(await alice.engine.requestPeerIdentityKey('Bob')).toEqual(
      mallory.engine.getLocalIdentityKey(),
    );
    expect(await mallory.engine.requestPeerIdentityKey('Bob')).toEqual(
      bob.engine.getLocalIdentityKey(),
    );
    expect(await bob.engine.requestPeerIdentityKey('Alice')).toEqual(
      alice.engine.getLocalIdentityKey(),
    );
    expect(await alice.engine.requestPeerIdentityKey('Mallory')).toEqual(
      mallory.engine.getLocalIdentityKey(),
    );
  });

  it('holds the redirected envelopes for an intruder that is offline', async () => {
    const room = createRoom();
    const { alice, bob, mallory } = await openCompromisedRoom(room);
    // The bundle is requested while the intruder is still there...
    await alice.engine.sendMessage('Bob', 'premier');
    await settle(alice, bob, mallory);
    await mallory.engine.stop();
    await settle(alice, bob);

    // ...and the next message waits for it, not for the target.
    await alice.engine.sendMessage('Bob', 'second');
    await settle(alice, bob);
    expect(room.relay.queuedEnvelopes('Bob')).toHaveLength(1);
    expect(lines(bob, 'Alice')).toEqual([]);

    const malloryAgain = await room.open('Mallory', { reload: mallory });
    await online(malloryAgain);
    await settle(alice, bob, malloryAgain);

    expect(lines(malloryAgain, 'Alice')).toEqual(['< premier', '< second']);
    expect(lines(bob, 'Alice')).toEqual([]);
    expect(room.relay.queuedEnvelopes()).toEqual([]);
  });
});

describe('refusals', () => {
  it('closes an intruder whose target is not registered, and erases its new keys', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);

    const mallory = await room.open('Mallory', { intruder: { target: 'Nobody' } });
    await closed(mallory);

    expect(mallory.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INVALID_INTRUDER_TARGET' },
    });
    expect(await dumpStore(mallory.indexedDb, 'identity')).toEqual([]);
    expect(mallory.tabStorage.size).toBe(0);
    expect(room.relay.impersonationState()).toBeNull();
    await settle(alice);
    expect(alice.engine.getState().participants.map(({ pseudo }) => pseudo)).toEqual(['Alice']);
  });

  it('closes a second intruder and leaves the first one in place', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);
    const mallory = await room.open('Mallory', { intruder: { target: 'Alice' } });
    await online(mallory);

    const eve = await room.open('Eve', { intruder: { target: 'Alice' } });
    await closed(eve);

    expect(eve.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INTRUDER_ALREADY_PRESENT' },
    });
    expect(await dumpStore(eve.indexedDb, 'identity')).toEqual([]);
    expect(room.relay.impersonationState()).toEqual({ intruder: 'Mallory', target: 'Alice' });
    expect(mallory.engine.getState().connection.status).toBe('online');
  });

  it.each([
    ['itself', 'Mallory'],
    ['a pseudo that is not well-formed', 'not a pseudo!'],
    ['an empty pseudo', ''],
  ])(
    'refuses to start an intruder that targets %s, before anything is created',
    async (_label, target) => {
      const room = createRoom();
      const alice = await room.open('Alice');
      await online(alice);
      const mallory = room.create('Mallory', { intruder: { target } });

      const failure = await mallory.engine.start().then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toMatchObject({ name: 'ConversationError', code: 'INVALID_PEER' });
      expect(mallory.engine.getState().connection).toMatchObject({
        status: 'closed',
        reason: { kind: 'failed', error: { code: 'INVALID_PEER' } },
      });
      // No key was generated, no socket was opened, nothing was remembered.
      expect(await dumpStore(mallory.indexedDb, 'identity')).toEqual([]);
      expect(mallory.tabStorage.size).toBe(0);
      expect(room.relay.socketCount()).toBe(1);
      expect(room.relay.impersonationState()).toBeNull();
    },
  );

  it('counts the intruder in the capacity of the room', async () => {
    const room = createRoom();
    for (const pseudo of ['Alice', 'Bob', 'Carol']) {
      await online(await room.open(pseudo));
    }

    const mallory = await room.open('Mallory', { intruder: { target: 'Bob' } });
    await closed(mallory);

    expect(mallory.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'room-full' },
    });
    expect(room.relay.impersonationState()).toBeNull();
  });

  it('does not let a newcomer take the pseudo of a member by declaring itself the intruder', async () => {
    const room = createRoom();
    const { alice, mallory } = await openCompromisedRoom(room);
    // Another browser picks a pseudo that is taken: it holds other keys, so
    // the relay refuses it before any role is looked at.
    const impostor = await room.open('Alice', { intruder: { target: 'Bob' } });
    await closed(impostor);

    expect(impostor.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'pseudo-taken' },
    });
    expect(room.relay.impersonationState()).toEqual({ intruder: 'Mallory', target: 'Bob' });
    expect(alice.engine.getState().connection.status).toBe('online');
    expect(mallory.engine.getState().connection.status).toBe('online');
  });
});
