/**
 * Integration tests of the verification store: real conversation engines
 * (two, or three with the intruder of the interception demo), the real
 * protocol, the real key store on an in-memory IndexedDB and the real relay
 * client talking to the simulated relay.
 *
 * They follow the scenarios of the feature: the same safety number on both
 * sides of a healthy conversation, different numbers once an intruder was
 * activated, and the status `key-changed` when the identity key of a
 * verified correspondent is replaced. The last groups use a source made by
 * hand, for what real engines do not get into here: answers of the relay
 * that arrive in another order, and a state record that has a prototype.
 */
import { renderHook, act } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { computeSafetyNumber, formatSafetyNumber } from '../../protocol/fingerprint/index.ts';
import { generateEd25519KeyPair, type Ed25519PublicKey } from '../../protocol/primitives/index.ts';
import type { ConversationEngineState, ConversationState } from '../conversation/index.ts';
import {
  ROOM_ID,
  createRoom,
  lines,
  online,
  settle,
  stopBuiltEngines,
  type Room,
  type Tab,
} from '../conversation/testing/harness.ts';
import {
  VerificationStore,
  type CorrespondentVerification,
  type VerificationSource,
  type VerificationState,
} from './index.ts';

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
 * Opens a tab and waits for it to be online.
 *
 * @param room - Fixtures of the test.
 * @param pseudo - Pseudo of the tab.
 * @param intruder - Declaration that makes the tab the intruder.
 * @param intruder.target - Pseudo the intruder impersonates.
 * @returns The tab and its verification store.
 */
async function openTab(
  room: Room,
  pseudo: string,
  intruder?: { target: string },
): Promise<{ tab: Tab; store: VerificationStore }> {
  const tab = await room.open(pseudo, intruder === undefined ? {} : { intruder });
  await online(tab);
  return { tab, store: new VerificationStore(tab.engine) };
}

/**
 * Returns what a store shows about a correspondent.
 *
 * @param store - Store to read.
 * @param peer - Pseudo of the correspondent.
 * @returns The entry.
 * @throws {Error} When the store has no entry for the correspondent.
 */
function entryOf(store: VerificationStore, peer: string): CorrespondentVerification {
  const entry = store.getState().correspondents.get(peer);
  if (entry === undefined) {
    throw new Error(`The store has no entry for ${peer}`);
  }
  return entry;
}

/**
 * Returns the digits of the safety number a store shows for a correspondent.
 *
 * @param store - Store to read.
 * @param peer - Pseudo of the correspondent.
 * @returns The 60 digits.
 * @throws {Error} When the store shows no number for the correspondent.
 */
function digitsOf(store: VerificationStore, peer: string): string {
  const { safetyNumber } = entryOf(store, peer);
  if (safetyNumber === null) {
    throw new Error(`The store shows no safety number for ${peer}`);
  }
  return safetyNumber.digits;
}

/**
 * Returns the identity key a store shows for a correspondent.
 *
 * @param store - Store to read.
 * @param peer - Pseudo of the correspondent.
 * @returns The key.
 * @throws {Error} When the store shows no key for the correspondent.
 */
function keyOf(store: VerificationStore, peer: string): Ed25519PublicKey {
  const { identityKey } = entryOf(store, peer);
  if (identityKey === null) {
    throw new Error(`The store shows no identity key for ${peer}`);
  }
  return identityKey;
}

describe.each([
  ['ordinary pseudos', ORDINARY_NAMES],
  ['pseudos named like members of Object.prototype', INHERITED_NAMES],
])('scenarios of the verification, %s', (_label, names) => {
  it('shows the same safety number on both sides of a healthy conversation', async () => {
    const room = createRoom();
    const { tab: alice, store: aliceStore } = await openTab(room, names.alice);
    const { tab: bob, store: bobStore } = await openTab(room, names.bob);
    await settle(alice, bob);

    // Before any session there is a correspondent, and nothing to compare yet.
    expect(aliceStore.getState().localIdentityKey).toEqual(alice.engine.getLocalIdentityKey());
    expect([...aliceStore.getState().correspondents.keys()]).toEqual([names.bob]);
    expect(entryOf(aliceStore, names.bob)).toEqual({
      peer: names.bob,
      status: 'unverified',
      identityKey: null,
      keySource: null,
      safetyNumber: null,
      verifiedSafetyNumber: null,
      lookup: 'idle',
    });

    // Each side asks the relay: the numbers can be compared before the first message.
    expect(await aliceStore.lookUpIdentityKey(names.bob)).toBe('found');
    expect(await bobStore.lookUpIdentityKey(names.alice)).toBe('found');
    const announced = entryOf(aliceStore, names.bob);
    expect(announced).toMatchObject({ status: 'unverified', keySource: 'relay', lookup: 'idle' });
    expect(announced.identityKey).toEqual(bob.engine.getLocalIdentityKey());
    expect(announced.safetyNumber?.digits).toMatch(/^[0-9]{60}$/);
    expect(announced.safetyNumber?.groups).toHaveLength(12);
    expect(digitsOf(bobStore, names.alice)).toBe(digitsOf(aliceStore, names.bob));
    // A key announced by the relay cannot be marked: there is no session yet.
    expect(await aliceStore.markVerified(names.bob, keyOf(aliceStore, names.bob))).toBe(
      'no-session',
    );

    await alice.engine.sendMessage(names.bob, 'bonjour');
    await settle(alice, bob);

    // With the session the number is the same, now from the keys really used.
    expect(entryOf(aliceStore, names.bob)).toEqual({ ...announced, keySource: 'session' });
    expect(entryOf(bobStore, names.alice)).toMatchObject({
      status: 'unverified',
      keySource: 'session',
      lookup: 'idle',
    });
    expect(digitsOf(bobStore, names.alice)).toBe(digitsOf(aliceStore, names.bob));
    expect(await aliceStore.lookUpIdentityKey(names.bob)).toBe('session');

    // Both mark the conversation verified; either can withdraw it.
    expect(await aliceStore.markVerified(names.bob, keyOf(aliceStore, names.bob))).toBe('verified');
    expect(await bobStore.markVerified(names.alice, keyOf(bobStore, names.alice))).toBe('verified');
    expect(entryOf(aliceStore, names.bob).status).toBe('verified');
    expect(entryOf(bobStore, names.alice).status).toBe('verified');
    expect(await bobStore.markUnverified(names.alice)).toBe(true);
    expect(entryOf(bobStore, names.alice).status).toBe('unverified');
    expect(entryOf(aliceStore, names.bob).status).toBe('verified');
  });

  it('shows different numbers once an intruder was activated before the opening', async () => {
    const room = createRoom();
    const { tab: alice, store: aliceStore } = await openTab(room, names.alice);
    const { tab: bob, store: bobStore } = await openTab(room, names.bob);
    await settle(alice, bob);
    await aliceStore.lookUpIdentityKey(names.bob);
    const genuine = digitsOf(aliceStore, names.bob);
    const { tab: mallory, store: malloryStore } = await openTab(room, names.mallory, {
      target: names.bob,
    });
    await settle(alice, bob, mallory);

    await alice.engine.sendMessage(names.bob, 'rendez-vous à 21 h');
    await settle(alice, bob, mallory);
    await bobStore.lookUpIdentityKey(names.alice);

    // The intruder reads the message; Bob receives nothing.
    expect(lines(mallory, names.alice)).toEqual(['< rendez-vous à 21 h']);
    expect(lines(bob, names.alice)).toEqual([]);
    // Bob shows the genuine number, Alice another one: comparing them
    // reveals the intruder.
    expect(entryOf(bobStore, names.alice)).toMatchObject({ keySource: 'relay' });
    expect(digitsOf(bobStore, names.alice)).toBe(genuine);
    expect(entryOf(aliceStore, names.bob)).toMatchObject({
      status: 'unverified',
      keySource: 'session',
    });
    expect(digitsOf(aliceStore, names.bob)).not.toBe(genuine);
    // Alice's number is the one of her conversation with the intruder.
    expect(digitsOf(aliceStore, names.bob)).toBe(digitsOf(malloryStore, names.alice));
    expect(keyOf(aliceStore, names.bob)).toEqual(mallory.engine.getLocalIdentityKey());
    // The three pseudos are entries like any others.
    expect([...aliceStore.getState().correspondents.keys()].sort()).toEqual(
      [names.bob, names.mallory].sort(),
    );
    expect([...malloryStore.getState().correspondents.keys()].sort()).toEqual(
      [names.alice, names.bob].sort(),
    );
  });

  it('shows the status "key-changed" when the key of a verified correspondent is replaced', async () => {
    const room = createRoom();
    const { tab: alice, store: aliceStore } = await openTab(room, names.alice);
    const { tab: bob, store: bobStore } = await openTab(room, names.bob);
    const { tab: mallory } = await openTab(room, names.mallory, { target: names.bob });
    await settle(alice, bob, mallory);
    await alice.engine.sendMessage(names.bob, 'bonjour');
    await settle(alice, bob, mallory);
    // Alice confirms the number without comparing it with Bob's.
    const confirmed = entryOf(aliceStore, names.bob);
    expect(await aliceStore.markVerified(names.bob, keyOf(aliceStore, names.bob))).toBe('verified');
    expect(entryOf(aliceStore, names.bob)).toEqual({ ...confirmed, status: 'verified' });
    const notifications: VerificationState[] = [];
    const unsubscribe = aliceStore.subscribe(() => notifications.push(aliceStore.getState()));

    // Bob writes: his envelope announces his real identity key.
    await bob.engine.sendMessage(names.alice, 'tu ne réponds plus ?');
    await settle(alice, bob, mallory);
    await bobStore.lookUpIdentityKey(names.alice);

    const changed = entryOf(aliceStore, names.bob);
    expect(changed).toMatchObject({ status: 'key-changed', keySource: 'session', lookup: 'idle' });
    expect(changed.identityKey).toEqual(bob.engine.getLocalIdentityKey());
    // The number that had been confirmed is kept beside the new one, which
    // is now the genuine number.
    expect(changed.verifiedSafetyNumber).toEqual(confirmed.safetyNumber);
    expect(changed.safetyNumber?.digits).not.toBe(confirmed.safetyNumber?.digits);
    expect(changed.safetyNumber?.digits).toBe(digitsOf(bobStore, names.alice));
    // The store told its listeners, and the engine raised its alert.
    expect(notifications.at(-1)?.correspondents.get(names.bob)).toBe(changed);
    expect(alice.events).toEqual([
      expect.objectContaining({
        type: 'peer-identity-changed',
        peer: names.bob,
        wasVerified: true,
      }),
    ]);
    // The key that had been confirmed can no longer be marked.
    expect(await aliceStore.markVerified(names.bob, mallory.engine.getLocalIdentityKey())).toBe(
      'identity-key-mismatch',
    );
    expect(entryOf(aliceStore, names.bob).status).toBe('key-changed');
    unsubscribe();

    // The status survives a reload of the tab.
    await alice.engine.stop();
    const aliceAgain = await room.open(names.alice, { reload: alice });
    const storeAgain = new VerificationStore(aliceAgain.engine);
    expect(entryOf(storeAgain, names.bob)).toEqual(changed);

    // Confirming the new number ends it.
    expect(await storeAgain.markVerified(names.bob, keyOf(storeAgain, names.bob))).toBe('verified');
    expect(entryOf(storeAgain, names.bob)).toEqual({
      ...changed,
      status: 'verified',
      verifiedSafetyNumber: null,
    });
  });
});

describe('a verified key replaced without an intruder', () => {
  it('shows "key-changed" when a pseudo comes back under another key, and "unverified" once withdrawn', async () => {
    const room = createRoom();
    const { tab: alice, store } = await openTab(room, 'Alice');
    const { tab: bob } = await openTab(room, 'Bob');
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    const confirmed = entryOf(store, 'Bob');
    await store.markVerified('Bob', keyOf(store, 'Bob'));

    // The pseudo comes back under another identity key, in another browser.
    await bob.engine.stop();
    room.relay.unregister('Bob');
    room.clock.advance(60_000);
    const { tab: otherBob } = await openTab(room, 'Bob');
    await otherBob.engine.sendMessage('Alice', 'c’est encore moi');
    await settle(alice, otherBob);

    expect(entryOf(store, 'Bob')).toMatchObject({
      status: 'key-changed',
      verifiedSafetyNumber: confirmed.safetyNumber,
    });
    expect(entryOf(store, 'Bob').identityKey).toEqual(otherBob.engine.getLocalIdentityKey());
    expect(digitsOf(store, 'Bob')).not.toBe(confirmed.safetyNumber?.digits);

    // Withdrawing the verification forgets the confirmed key.
    expect(await store.markUnverified('Bob')).toBe(true);
    expect(entryOf(store, 'Bob')).toMatchObject({
      status: 'unverified',
      verifiedSafetyNumber: null,
    });
  });

  it('stays "unverified" when the key of a correspondent that was never verified changes', async () => {
    const room = createRoom();
    const { tab: alice, store } = await openTab(room, 'Alice');
    const { tab: bob } = await openTab(room, 'Bob');
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    const before = digitsOf(store, 'Bob');

    await bob.engine.stop();
    room.relay.unregister('Bob');
    room.clock.advance(60_000);
    const { tab: otherBob } = await openTab(room, 'Bob');
    await otherBob.engine.sendMessage('Alice', 'c’est encore moi');
    await settle(alice, otherBob);

    // Nothing had been confirmed: the number changed, the status did not.
    // The engine still raised its alert for the change.
    expect(entryOf(store, 'Bob')).toMatchObject({
      status: 'unverified',
      verifiedSafetyNumber: null,
    });
    expect(digitsOf(store, 'Bob')).not.toBe(before);
    expect(alice.events).toEqual([
      expect.objectContaining({ type: 'peer-identity-changed', wasVerified: false }),
    ]);
  });
});

describe('relay lookup', () => {
  it('reports a failure, keeps the earlier answer and can be tried again', async () => {
    const room = createRoom();
    const { tab: alice, store } = await openTab(room, 'Alice');
    const { tab: bob } = await openTab(room, 'Bob');
    await settle(alice, bob);
    await store.lookUpIdentityKey('Bob');
    const announced = entryOf(store, 'Bob');

    room.relay.setReachable(false);
    await expect.poll(() => alice.engine.getState().connection.status).toBe('reconnecting');
    await expect(store.lookUpIdentityKey('Bob')).rejects.toMatchObject({
      name: 'ConversationError',
      code: 'RELAY_OFFLINE',
    });

    expect(entryOf(store, 'Bob')).toEqual({ ...announced, lookup: 'failed' });

    room.relay.setReachable(true);
    room.clock.advance(60_000);
    await online(alice);
    expect(await store.lookUpIdentityKey('Bob')).toBe('found');
    expect(entryOf(store, 'Bob')).toEqual(announced);
  });

  it('answers "not-registered" for a pseudo the room does not know', async () => {
    const room = createRoom();
    const { store } = await openTab(room, 'Alice');

    expect(await store.lookUpIdentityKey('Nobody')).toBe('not-registered');
    // Nobody is not a correspondent: the store lists none.
    expect(store.getState().correspondents.size).toBe(0);
  });

  it('shows the key the relay announces at the time of each lookup', async () => {
    const room = createRoom();
    const { tab: alice, store } = await openTab(room, 'Alice');
    const { tab: bob } = await openTab(room, 'Bob');
    await settle(alice, bob);
    await store.lookUpIdentityKey('Bob');
    const genuine = digitsOf(store, 'Bob');

    const { tab: mallory } = await openTab(room, 'Mallory', { target: 'Bob' });
    await settle(alice, bob, mallory);
    // The answer already shown is a preview: it changes when asked again.
    expect(digitsOf(store, 'Bob')).toBe(genuine);
    expect(await store.lookUpIdentityKey('Bob')).toBe('found');

    expect(digitsOf(store, 'Bob')).not.toBe(genuine);
    expect(keyOf(store, 'Bob')).toEqual(mallory.engine.getLocalIdentityKey());
    expect(entryOf(store, 'Bob').keySource).toBe('relay');
  });
});

describe('observation', () => {
  it('returns the same state object until something it shows changes', async () => {
    const room = createRoom();
    const { tab: alice, store } = await openTab(room, 'Alice');
    const { tab: bob } = await openTab(room, 'Bob');
    await alice.engine.sendMessage('Bob', 'un');
    await settle(alice, bob);
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    const state = store.getState();
    const entry = entryOf(store, 'Bob');

    // More messages in the same session: the engine publishes, the store does not.
    await alice.engine.sendMessage('Bob', 'deux');
    await bob.engine.sendMessage('Alice', 'trois');
    await settle(alice, bob);

    expect(store.getState()).toBe(state);
    expect(notifications).toBe(0);

    await store.markVerified('Bob', keyOf(store, 'Bob'));

    expect(notifications).toBe(1);
    expect(store.getState()).not.toBe(state);
    expect(entryOf(store, 'Bob')).not.toBe(entry);
    expect(store.getState().localIdentityKey).toBe(state.localIdentityKey);

    // Once unsubscribed it is no longer told, and still up to date when read.
    unsubscribe();
    await store.markUnverified('Bob');
    expect(notifications).toBe(1);
    expect(entryOf(store, 'Bob').status).toBe('unverified');
    expect(store.getState()).toBe(store.getState());
  });

  it('feeds React through useSyncExternalStore', async () => {
    const room = createRoom();
    const { tab: alice, store } = await openTab(room, 'Alice');
    const { tab: bob } = await openTab(room, 'Bob');
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    const { result, unmount } = renderHook(() =>
      useSyncExternalStore(
        (listener) => store.subscribe(listener),
        () => store.getState(),
      ),
    );
    expect(result.current.correspondents.get('Bob')?.status).toBe('unverified');

    await act(async () => {
      await store.markVerified('Bob', keyOf(store, 'Bob'));
    });

    expect(result.current.correspondents.get('Bob')?.status).toBe('verified');
    expect(result.current).toBe(store.getState());
    unmount();
  });

  it('shows an engine that has not started, then one that left the room', async () => {
    const room = createRoom();
    const idle = room.create('Alice');
    const store = new VerificationStore(idle.engine);

    expect(store.getState()).toEqual({ localIdentityKey: null, correspondents: new Map() });

    await idle.engine.start();
    await online(idle);
    const { tab: bob } = await openTab(room, 'Bob');
    await idle.engine.sendMessage('Bob', 'bonjour');
    await settle(idle, bob);
    expect(entryOf(store, 'Bob').keySource).toBe('session');

    await idle.engine.leave();

    expect(store.getState()).toEqual({ localIdentityKey: null, correspondents: new Map() });
  });
});

// --- A source made by hand ----------------------------------------------------

/** A promise settled from outside. */
interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
  reject(error: unknown): void;
}

/**
 * Creates a promise and the two functions that settle it.
 *
 * @returns The deferred promise.
 */
function defer<Value>(): Deferred<Value> {
  let resolve: (value: Value) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Engine stand-in whose state and answers the test sets by hand. */
class HandMadeSource implements VerificationSource {
  private state: ConversationEngineState;
  private readonly listeners = new Set<(state: ConversationEngineState) => void>();
  /** Lookups asked so far, oldest first; the test settles them. */
  readonly lookups: { peer: string; answer: Deferred<Ed25519PublicKey | null> }[] = [];
  /** Keys handed out by `getVerifiedIdentityKey`. */
  readonly verifiedKeys = new Map<string, Ed25519PublicKey>();

  /**
   * Builds a source that shows the given conversations.
   *
   * @param localIdentityKey - Local identity public key.
   * @param conversations - Conversations record, as given.
   */
  constructor(
    localIdentityKey: Ed25519PublicKey,
    conversations: ConversationEngineState['conversations'],
  ) {
    this.state = {
      identity: { roomId: ROOM_ID, pseudo: 'Alice' },
      connection: { status: 'online' },
      localIdentityKey,
      participants: [],
      conversations,
      capriciousNetwork: { enabled: false, held: [] },
    };
  }

  /**
   * Returns the state set by the test.
   *
   * @returns The current state.
   */
  getState(): ConversationEngineState {
    return this.state;
  }

  /**
   * Registers a listener.
   *
   * @param listener - Called on each `publish`.
   * @returns A function that removes it.
   */
  subscribe(listener: (state: ConversationEngineState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Counts the listeners registered right now.
   *
   * @returns The number of subscriptions.
   */
  listenerCount(): number {
    return this.listeners.size;
  }

  /**
   * Replaces the conversations and tells the listeners.
   *
   * @param conversations - New conversations record.
   */
  publish(conversations: ConversationEngineState['conversations']): void {
    this.state = { ...this.state, conversations };
    for (const listener of [...this.listeners]) {
      listener(this.state);
    }
  }

  /**
   * Returns the verified key set by the test.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The key, or `null`.
   */
  getVerifiedIdentityKey(peer: string): Ed25519PublicKey | null {
    return this.verifiedKeys.get(peer) ?? null;
  }

  /**
   * Records a lookup the test will answer.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The promise of the answer.
   */
  requestPeerIdentityKey(peer: string): Promise<Ed25519PublicKey | null> {
    const answer = defer<Ed25519PublicKey | null>();
    this.lookups.push({ peer, answer });
    return answer.promise;
  }

  /**
   * Not used by these tests.
   *
   * @returns `no-session`.
   */
  markVerified(): Promise<'no-session'> {
    return Promise.resolve('no-session');
  }

  /**
   * Not used by these tests.
   *
   * @returns `false`.
   */
  markUnverified(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * Builds the conversation state of a correspondent.
 *
 * @param peer - Pseudo of the correspondent.
 * @param peerIdentityKey - Identity key of the session; `null` without one.
 * @param verification - Verification status shown by the engine.
 * @returns The conversation state.
 */
function conversationWith(
  peer: string,
  peerIdentityKey: Ed25519PublicKey | null = null,
  verification: ConversationState['verification'] = peerIdentityKey === null ? null : 'unverified',
): ConversationState {
  return {
    peer,
    hasSession: peerIdentityKey !== null,
    sessionRole: peerIdentityKey === null ? null : 'initiator',
    peerIdentityKey,
    verification,
    identityKeyChanged: false,
    messages: [],
  };
}

describe('with a source made by hand', () => {
  const local = generateEd25519KeyPair().publicKey;
  const first = generateEd25519KeyPair().publicKey;
  const second = generateEd25519KeyPair().publicKey;

  it('shows a lookup in progress, and ignores the answer of a lookup that was replaced', async () => {
    const source = new HandMadeSource(local, { Bob: conversationWith('Bob') });
    const store = new VerificationStore(source);
    const states: VerificationState[] = [];
    store.subscribe(() => states.push(store.getState()));

    const older = store.lookUpIdentityKey('Bob');
    expect(entryOf(store, 'Bob')).toMatchObject({ lookup: 'pending', safetyNumber: null });
    const newer = store.lookUpIdentityKey('Bob');
    // The second lookup is answered first, then the first one, too late.
    source.lookups[1]?.answer.resolve(second);
    await newer;
    source.lookups[0]?.answer.resolve(first);
    await older;

    expect(entryOf(store, 'Bob')).toMatchObject({ lookup: 'idle', keySource: 'relay' });
    expect(entryOf(store, 'Bob').identityKey).toEqual(second);
    expect(entryOf(store, 'Bob').safetyNumber).toEqual(computeSafetyNumber(local, second));
    // One notification when the lookup started, one when it was answered.
    expect(states.map((state) => state.correspondents.get('Bob')?.lookup)).toEqual([
      'pending',
      'idle',
    ]);
  });

  it('shows the key of a session opened while the relay was being asked', async () => {
    const source = new HandMadeSource(local, { Bob: conversationWith('Bob') });
    const store = new VerificationStore(source);
    store.subscribe(() => undefined);

    const lookup = store.lookUpIdentityKey('Bob');
    source.publish({ Bob: conversationWith('Bob', first) });
    source.lookups[0]?.answer.resolve(second);

    expect(await lookup).toBe('session');
    expect(entryOf(store, 'Bob')).toMatchObject({ keySource: 'session', lookup: 'idle' });
    expect(entryOf(store, 'Bob').identityKey).toEqual(first);
    // The relay's answer was not kept: without the session nothing is shown.
    source.publish({ Bob: conversationWith('Bob') });
    expect(entryOf(store, 'Bob')).toMatchObject({ identityKey: null, lookup: 'idle' });
  });

  it('shows a correspondent the relay does not know, and forgets an earlier key', async () => {
    const source = new HandMadeSource(local, { Bob: conversationWith('Bob') });
    const store = new VerificationStore(source);

    const found = store.lookUpIdentityKey('Bob');
    source.lookups[0]?.answer.resolve(first);
    await found;
    const gone = store.lookUpIdentityKey('Bob');
    source.lookups[1]?.answer.resolve(null);

    expect(await gone).toBe('not-registered');
    expect(entryOf(store, 'Bob')).toEqual({
      peer: 'Bob',
      status: 'unverified',
      identityKey: null,
      keySource: null,
      safetyNumber: null,
      verifiedSafetyNumber: null,
      lookup: 'not-registered',
    });
  });

  it('derives the three statuses from the session and from the key that was verified', () => {
    const source = new HandMadeSource(local, {
      Bob: conversationWith('Bob', first, 'unverified'),
      Carol: conversationWith('Carol', first, 'verified'),
      Dave: conversationWith('Dave', second, 'unverified'),
      Erin: conversationWith('Erin'),
    });
    source.verifiedKeys.set('Carol', first);
    source.verifiedKeys.set('Dave', first);
    const store = new VerificationStore(source);

    const statuses = [...store.getState().correspondents.values()].map((entry) => [
      entry.peer,
      entry.status,
      entry.verifiedSafetyNumber === null ? null : formatSafetyNumber(entry.verifiedSafetyNumber),
    ]);

    expect(statuses).toEqual([
      ['Bob', 'unverified', null],
      ['Carol', 'verified', null],
      ['Dave', 'key-changed', formatSafetyNumber(computeSafetyNumber(local, first))],
      ['Erin', 'unverified', null],
    ]);
    expect(entryOf(store, 'Dave').safetyNumber).toEqual(computeSafetyNumber(local, second));
  });

  it('only takes own entries of a record that has a prototype', async () => {
    // A plain object answers to `constructor`, `toString` and `__proto__`
    // without holding any of them.
    const source = new HandMadeSource(local, { Bob: conversationWith('Bob', first) });
    const store = new VerificationStore(source);

    expect([...store.getState().correspondents.keys()]).toEqual(['Bob']);
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(store.getState().correspondents.get(name)).toBeUndefined();
      // No session is seen under an inherited name: the relay is asked.
      const lookup = store.lookUpIdentityKey(name);
      expect(source.lookups.at(-1)?.peer).toBe(name);
      source.lookups.at(-1)?.answer.resolve(null);
      expect(await lookup).toBe('not-registered');
    }
    expect([...store.getState().correspondents.keys()]).toEqual(['Bob']);
  });

  it('listens to the engine only while it has listeners', () => {
    const source = new HandMadeSource(local, { Bob: conversationWith('Bob') });
    const store = new VerificationStore(source);
    expect(source.listenerCount()).toBe(0);

    const stopFirst = store.subscribe(() => undefined);
    const stopSecond = store.subscribe(() => undefined);
    expect(source.listenerCount()).toBe(1);

    stopFirst();
    expect(source.listenerCount()).toBe(1);
    stopSecond();
    expect(source.listenerCount()).toBe(0);

    // Without a listener the state is brought up to date when it is read.
    source.publish({ Bob: conversationWith('Bob', first) });
    expect(entryOf(store, 'Bob').keySource).toBe('session');
  });
});
