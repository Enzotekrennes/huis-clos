/**
 * Integration tests of what the conversation engine does with sending times:
 * a time that is not a valid date is refused when received and when sent, a
 * time far ahead of the local clock cannot drag the conversation into the
 * future, an old time is kept as declared, and a record stored before these
 * bounds existed neither blocks the conversation nor leaving the room.
 *
 * The hostile correspondent is a `ScriptedPeer`: a hand-driven client that
 * runs the real protocol but stamps its messages with whatever it likes.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  MAX_MESSAGE_TIMESTAMP_MS,
  loadIdentityKeys,
  openKeystoreDatabase,
} from '../keystore/index.ts';
import { ManualClock } from '../relay-client/testing/fake-relay.ts';
import { MAX_CLOCK_LEAD_MS, ONE_TIME_PREKEY_BATCH_SIZE } from './constants.ts';
import {
  conversation,
  createRoom,
  dumpStore,
  lines,
  messageWithText,
  online,
  openAliceAndBob,
  settle,
  stopBuiltEngines,
  type Room,
  type Tab,
} from './testing/harness.ts';
import { ScriptedPeer } from './testing/scripted-peer.ts';

afterEach(stopBuiltEngines);

/** Local time of the tabs at the start of a test: 11 November 2026, noon UTC. */
const NOW = Date.UTC(2026, 10, 11, 12);

/** A valid date far ahead: 1 January 9999. */
const YEAR_9999 = Date.UTC(9999, 0, 1);

/** A time past the last valid date: `new Date(8.7e15)` is an invalid date. */
const PAST_THE_LAST_DATE = 8_700_000_000_000_000;

/**
 * Creates a room whose clock reads `NOW`.
 *
 * @returns The fixtures.
 */
function createRoomNow(): Room {
  const room = createRoom();
  room.clock.advance(NOW);
  return room;
}

/**
 * Creates the clock of a device whose date is wrong.
 *
 * @param time - What the clock reads, in Unix milliseconds.
 * @returns The clock.
 */
function clockAt(time: number): ManualClock {
  const clock = new ManualClock();
  clock.advance(time);
  return clock;
}

/**
 * Checks that every entry of a conversation carries a date the interface
 * can format: formatting an invalid date throws.
 *
 * @param tab - Tab to read.
 * @param peer - Pseudo of the correspondent.
 */
function expectDisplayableDates(tab: Tab, peer: string): void {
  for (const message of conversation(tab, peer).messages) {
    expect(Number.isInteger(message.timestamp)).toBe(true);
    expect(message.timestamp).toBeLessThanOrEqual(MAX_MESSAGE_TIMESTAMP_MS);
    expect(() => new Date(message.timestamp).toISOString()).not.toThrow();
  }
}

/**
 * Overwrites the timestamp of a stored message, as a version of the app
 * without bounds could have written it.
 *
 * @param indexedDb - IndexedDB of the tab, its engine stopped.
 * @param text - Text of the message to alter.
 * @param timestamp - Timestamp to plant.
 */
async function plantStoredTimestamp(
  indexedDb: IDBFactory,
  text: string,
  timestamp: number,
): Promise<void> {
  const database = await openKeystoreDatabase({ factory: indexedDb });
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('messages', 'readwrite');
      const store = transaction.objectStore('messages');
      const request = store.getAll();
      request.onsuccess = () => {
        const records = request.result as { text: string }[];
        const record = records.find((candidate) => candidate.text === text);
        if (record === undefined) {
          reject(new Error(`No stored message "${text}"`));
          return;
        }
        store.put({ ...record, timestamp });
      };
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error('Planting the timestamp failed'));
      };
    });
  } finally {
    database.close();
  }
}

describe('a sending time that is not a valid date', () => {
  it('is rejected on reception without touching the session, which stays usable across a reload', async () => {
    const room = createRoomNow();
    const alice = await room.open('Alice');
    await online(alice);
    const mallory = new ScriptedPeer(room.relay, 'Mallory');
    mallory.sendText('Alice', 'bonjour', NOW);
    await settle(alice);
    await alice.engine.sendMessage('Mallory', 'salut');
    await settle(alice);
    expect(mallory.receive()).toEqual(['salut']);
    const sessionBefore = alice.engine.getSerializedSessionState('Mallory');

    room.clock.advance(1_000);
    const hostile = mallory.sendText('Alice', 'depuis nulle part', PAST_THE_LAST_DATE);
    await settle(alice);

    // Refused in plain sight, like any malformed plaintext, and acknowledged.
    expect(lines(alice, 'Mallory')).toEqual(['< bonjour', '> salut', '! INVALID_PLAINTEXT']);
    expect(JSON.stringify(conversation(alice, 'Mallory'))).not.toContain('depuis nulle part');
    expect(room.relay.queuedEnvelopes('Alice')).toEqual([]);
    expectDisplayableDates(alice, 'Mallory');
    // The session did not move at all: the message key was not consumed.
    expect(alice.engine.getSerializedSessionState('Mallory')).toBe(sessionBefore);

    // Hence the same envelope, delivered again, decrypts again and is refused
    // again for the same reason; the session still does not move.
    room.relay.inject('Mallory', 'Alice', hostile);
    await settle(alice);
    expect(lines(alice, 'Mallory').at(-1)).toBe('! INVALID_PLAINTEXT');
    expect(alice.engine.getSerializedSessionState('Mallory')).toBe(sessionBefore);

    // The session still works in both directions.
    room.clock.advance(1_000);
    mallory.sendText('Alice', 'toujours là ?', room.clock.now());
    await settle(alice);
    await alice.engine.sendMessage('Mallory', 'oui');
    await settle(alice);
    expect(mallory.receive()).toEqual(['oui']);
    const expected = [
      '< bonjour',
      '> salut',
      '! INVALID_PLAINTEXT',
      '! INVALID_PLAINTEXT',
      '< toujours là ?',
      '> oui',
    ];
    expect(lines(alice, 'Mallory')).toEqual(expected);

    // And the conversation loads after a reload, then goes on.
    await alice.engine.stop();
    const aliceAgain = await room.open('Alice', { reload: alice });
    expect(lines(aliceAgain, 'Mallory')).toEqual(expected);
    expectDisplayableDates(aliceAgain, 'Mallory');
    await online(aliceAgain);
    room.clock.advance(1_000);
    mallory.sendText('Alice', 'après le rechargement', room.clock.now());
    await settle(aliceAgain);
    expect(lines(aliceAgain, 'Mallory').at(-1)).toBe('< après le rechargement');
  });

  it('opens no session when it stamps the first message of a correspondent', async () => {
    const room = createRoomNow();
    const alice = await room.open('Alice');
    await online(alice);
    const mallory = new ScriptedPeer(room.relay, 'Mallory');

    mallory.sendText('Alice', 'intrus', PAST_THE_LAST_DATE);
    await settle(alice);

    expect(lines(alice, 'Mallory')).toEqual(['! INVALID_PLAINTEXT']);
    expect(conversation(alice, 'Mallory').hasSession).toBe(false);
    expectDisplayableDates(alice, 'Mallory');
    // The one-time prekey the refused message named is still in stock.
    const database = await openKeystoreDatabase({ factory: alice.indexedDb });
    const keys = await loadIdentityKeys(database, alice.identity);
    database.close();
    expect(keys?.oneTimePrekeys).toHaveLength(ONE_TIME_PREKEY_BATCH_SIZE);

    // A well-formed message then opens the session as usual.
    mallory.sendText('Alice', 'bonjour', room.clock.now());
    await settle(alice);
    expect(lines(alice, 'Mallory')).toEqual(['! INVALID_PLAINTEXT', '< bonjour']);
    expect(conversation(alice, 'Mallory').hasSession).toBe(true);
  });

  it('is never sent: a local clock that does not give a valid date stops the message', async () => {
    const room = createRoomNow();
    const alice = await room.open('Alice', { clock: clockAt(PAST_THE_LAST_DATE) });
    const bob = await room.open('Bob');
    await online(alice);
    await online(bob);
    await settle(alice, bob);

    await expect(alice.engine.sendMessage('Bob', 'bonjour')).rejects.toMatchObject({
      name: 'ConversationError',
      code: 'INVALID_SENDING_TIME',
    });

    // Nothing was encrypted, stored or sent, and no key bundle was asked for.
    expect(conversation(alice, 'Bob')).toMatchObject({ hasSession: false, messages: [] });
    expect(await dumpStore(alice.indexedDb, 'messages')).toEqual([]);
    expect(room.relay.oneTimePrekeyCount('Bob')).toBe(ONE_TIME_PREKEY_BATCH_SIZE);
    expect(room.relay.storedEnvelopeCount()).toBe(0);

    // Receiving still works, with dates that can be displayed.
    await bob.engine.sendMessage('Alice', 'tu es là ?');
    await settle(alice, bob);
    expect(lines(alice, 'Bob')).toEqual(['< tu es là ?']);
    expect(messageWithText(alice, 'Bob', 'tu es là ?').timestamp).toBe(NOW);
    expectDisplayableDates(alice, 'Bob');
    // With a session open the refusal is the same, and the ratchet does not advance.
    const sessionBefore = alice.engine.getSerializedSessionState('Bob');
    await expect(alice.engine.sendMessage('Bob', 'oui')).rejects.toMatchObject({
      code: 'INVALID_SENDING_TIME',
    });
    expect(alice.engine.getSerializedSessionState('Bob')).toBe(sessionBefore);
    expect(lines(alice, 'Bob')).toEqual(['< tu es là ?']);
  });
});

describe('a sending time far ahead of the local clock', () => {
  it('is kept at most the tolerance after reception and does not drag the replies into the future', async () => {
    const room = createRoomNow();
    const alice = await room.open('Alice');
    // Bob's device believes it is the year 9999.
    const bob = await room.open('Bob', { clock: clockAt(YEAR_9999) });
    await online(alice);
    await online(bob);
    await settle(alice, bob);

    await bob.engine.sendMessage('Alice', 'depuis l’an 9999');
    await settle(alice, bob);

    expect(messageWithText(bob, 'Alice', 'depuis l’an 9999').timestamp).toBe(YEAR_9999);
    const received = messageWithText(alice, 'Bob', 'depuis l’an 9999');
    expect(received.timestamp).toBe(NOW + MAX_CLOCK_LEAD_MS);

    // Alice's replies sort after it, yet stay within the tolerance of her clock.
    room.clock.advance(1_000);
    for (const text of ['réponse', 'un', 'deux']) {
      await alice.engine.sendMessage('Bob', text);
    }
    await settle(alice, bob);
    expect(lines(alice, 'Bob')).toEqual(['< depuis l’an 9999', '> réponse', '> un', '> deux']);
    expect(messageWithText(alice, 'Bob', 'réponse').timestamp).toBe(received.timestamp + 1);
    for (const text of ['réponse', 'un', 'deux']) {
      const sent = messageWithText(alice, 'Bob', text);
      expect(sent.timestamp).toBeLessThanOrEqual(room.clock.now() + MAX_CLOCK_LEAD_MS);
      // The correspondent receives that same time, not a date in the year 9999.
      expect(messageWithText(bob, 'Alice', text).timestamp).toBe(sent.timestamp);
    }

    // Another conversation of Alice is not affected at all.
    const carol = await room.open('Carol');
    await online(carol);
    await settle(alice, carol);
    await alice.engine.sendMessage('Carol', 'bonjour');
    expect(messageWithText(alice, 'Carol', 'bonjour').timestamp).toBe(room.clock.now());

    // Once the tolerance has elapsed, Alice's clock alone dates her messages.
    room.clock.advance(MAX_CLOCK_LEAD_MS + 1_000);
    await alice.engine.sendMessage('Bob', 'plus tard');
    expect(messageWithText(alice, 'Bob', 'plus tard').timestamp).toBe(room.clock.now());

    // The time kept is the one stored: a reload changes nothing.
    await alice.engine.stop();
    const aliceAgain = await room.open('Alice', { reload: alice });
    expect(messageWithText(aliceAgain, 'Bob', 'depuis l’an 9999').timestamp).toBe(
      NOW + MAX_CLOCK_LEAD_MS,
    );
    expect(lines(aliceAgain, 'Bob')).toEqual([
      '< depuis l’an 9999',
      '> réponse',
      '> un',
      '> deux',
      '> plus tard',
    ]);
  });

  it('never stamps a reply past the tolerance, even within the millisecond of the reception', async () => {
    const room = createRoomNow();
    const alice = await room.open('Alice');
    await online(alice);
    const mallory = new ScriptedPeer(room.relay, 'Mallory');
    mallory.sendText('Alice', 'depuis l’an 9999', YEAR_9999);
    await settle(alice);

    // The clock has not moved since the reception: the replies cannot sort
    // strictly after the message without leaving the tolerance, so they share
    // its time and keep their order of creation.
    await alice.engine.sendMessage('Mallory', 'un');
    await alice.engine.sendMessage('Mallory', 'deux');
    await settle(alice);

    expect(lines(alice, 'Mallory')).toEqual(['< depuis l’an 9999', '> un', '> deux']);
    expect(conversation(alice, 'Mallory').messages.map((message) => message.timestamp)).toEqual([
      NOW + MAX_CLOCK_LEAD_MS,
      NOW + MAX_CLOCK_LEAD_MS,
      NOW + MAX_CLOCK_LEAD_MS,
    ]);
    expect(mallory.receive()).toEqual(['un', 'deux']);
  });
});

describe('an old sending time', () => {
  it('is kept as declared and does not affect the messages written afterwards', async () => {
    const room = createRoomNow();
    const alice = await room.open('Alice');
    await online(alice);
    const mallory = new ScriptedPeer(room.relay, 'Mallory');
    mallory.sendText('Alice', 'bonjour', NOW);
    await settle(alice);

    room.clock.advance(1_000);
    mallory.sendText('Alice', 'daté de 1970', 1);
    await settle(alice);

    // It sorts where it claims to belong: the engine cannot tell a message
    // delivered late from a sender who lies about the time.
    expect(lines(alice, 'Mallory')).toEqual(['< daté de 1970', '< bonjour']);
    expect(messageWithText(alice, 'Mallory', 'daté de 1970').timestamp).toBe(1);

    await alice.engine.sendMessage('Mallory', 'réponse');
    expect(messageWithText(alice, 'Mallory', 'réponse').timestamp).toBe(room.clock.now());
    expect(lines(alice, 'Mallory')).toEqual(['< daté de 1970', '< bonjour', '> réponse']);
  });
});

describe('a timestamp stored before the bounds existed', () => {
  it.each([
    ['past the last valid date', PAST_THE_LAST_DATE],
    ['valid but in the year 9999', YEAR_9999],
  ])('%s neither blocks the conversation nor leaving the room', async (_label, stored) => {
    const room = createRoomNow();
    const { alice, bob } = await openAliceAndBob(room);
    await bob.engine.sendMessage('Alice', 'ancien enregistrement');
    await settle(alice, bob);
    await alice.engine.sendMessage('Bob', 'réponse');
    await settle(alice, bob);
    await alice.engine.stop();
    await plantStoredTimestamp(alice.indexedDb, 'ancien enregistrement', stored);

    room.clock.advance(60_000);
    const aliceAgain = await room.open('Alice', { reload: alice });

    // The conversation loads; the old record is brought back to the
    // tolerance after the time of the reload, and every date can be shown.
    expect(aliceAgain.engine.getState().connection.status).not.toBe('closed');
    expect(lines(aliceAgain, 'Bob')).toEqual(['> réponse', '< ancien enregistrement']);
    expect(messageWithText(aliceAgain, 'Bob', 'ancien enregistrement').timestamp).toBe(
      room.clock.now() + MAX_CLOCK_LEAD_MS,
    );
    expectDisplayableDates(aliceAgain, 'Bob');

    // The conversation goes on, within the tolerance.
    await online(aliceAgain);
    room.clock.advance(1_000);
    await aliceAgain.engine.sendMessage('Bob', 'encore là');
    await settle(aliceAgain, bob);
    expect(messageWithText(aliceAgain, 'Bob', 'encore là').timestamp).toBeLessThanOrEqual(
      room.clock.now() + MAX_CLOCK_LEAD_MS,
    );
    expect(lines(bob, 'Alice').at(-1)).toBe('< encore là');

    // And the room can be left: everything is erased.
    await aliceAgain.engine.leave();
    for (const store of ['identity', 'sessions', 'messages']) {
      expect(await dumpStore(alice.indexedDb, store)).toEqual([]);
    }
  });
});
