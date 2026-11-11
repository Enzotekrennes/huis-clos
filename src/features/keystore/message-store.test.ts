/**
 * Tests of the `messages` store: round trip, ordering, deduplication,
 * delivery updates, corrupt records, and the atomic write of a session state
 * with its message.
 */
import { describe, expect, it } from 'vitest';

import { MESSAGES_STORE } from './database.ts';
import {
  listMessages,
  saveMessage,
  saveSessionWithMessage,
  updateMessageDelivery,
} from './message-store.ts';
import { createIdentityKeys, loadIdentityKeys } from './identity-store.ts';
import { loadSession, markSessionVerified, saveSession } from './session-store.ts';
import {
  ALICE,
  ROOM_ID,
  filledBytes,
  openFreshDatabase,
  putRaw,
  sampleKeys,
  sampleMessage,
  sampleSession,
} from './test-support.ts';

describe('messages', () => {
  it('lists nothing for a conversation without messages', async () => {
    const { database } = await openFreshDatabase();

    expect(await listMessages(database, ALICE, 'Bob')).toEqual([]);
  });

  it('round-trips a message with its public trace byte for byte', async () => {
    const { database } = await openFreshDatabase();
    const ciphertext = Uint8Array.from({ length: 256 }, (_, index) => index);
    const message = sampleMessage({
      text: 'Ça marche — 你好 👋',
      publicTrace: { header: { messageNumber: 4 }, ciphertext, steps: ['aead-decrypt'] },
    });

    expect(await saveMessage(database, ALICE, message)).toBe(true);
    const [loaded] = await listMessages(database, ALICE, 'Bob');

    expect({ ...loaded, publicTrace: null }).toEqual({ ...message, publicTrace: null });
    // The trace is returned exactly as structured cloning rebuilt it. Under
    // jsdom the clone comes from another realm, so it is compared through
    // JSON and plain arrays rather than by prototype.
    const trace = loaded?.publicTrace as { ciphertext: Uint8Array };
    expect(JSON.parse(JSON.stringify(trace))).toMatchObject({
      header: { messageNumber: 4 },
      steps: ['aead-decrypt'],
    });
    expect(Array.from(trace.ciphertext)).toEqual(Array.from(ciphertext));
  });

  it('orders by timestamp, then by insertion order', async () => {
    const { database } = await openFreshDatabase();
    const inInsertionOrder = [
      sampleMessage({ id: 'c', timestamp: 300 }),
      sampleMessage({ id: 'a1', timestamp: 100 }),
      sampleMessage({ id: 'b', timestamp: 200, direction: 'sent', delivery: 'sent' }),
      sampleMessage({ id: 'a0', timestamp: 100 }),
    ];
    for (const message of inInsertionOrder) await saveMessage(database, ALICE, message);

    const listed = await listMessages(database, ALICE, 'Bob');

    expect(listed.map((message) => message.id)).toEqual(['a1', 'a0', 'b', 'c']);
  });

  it('keeps conversations apart', async () => {
    const { database } = await openFreshDatabase();
    await saveMessage(database, ALICE, sampleMessage({ id: 'from-bob', peer: 'Bob' }));
    await saveMessage(database, ALICE, sampleMessage({ id: 'from-carol', peer: 'Carol' }));

    expect((await listMessages(database, ALICE, 'Bob')).map((message) => message.id)).toEqual([
      'from-bob',
    ]);
    expect((await listMessages(database, ALICE, 'Carol')).map((message) => message.id)).toEqual([
      'from-carol',
    ]);
  });

  it('ignores an envelope identifier that was already received', async () => {
    const { database } = await openFreshDatabase();
    const first = sampleMessage({ id: 'envelope-9', text: 'first delivery' });
    await saveMessage(database, ALICE, first);

    const stored = await saveMessage(
      database,
      ALICE,
      sampleMessage({ id: 'envelope-9', text: 'replayed delivery', timestamp: 5_000 }),
    );

    expect(stored).toBe(false);
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([first]);
  });

  it('does not confuse a sent and a received message that share an identifier', async () => {
    const { database } = await openFreshDatabase();
    await saveMessage(database, ALICE, sampleMessage({ id: 'same' }));

    const stored = await saveMessage(
      database,
      ALICE,
      sampleMessage({ id: 'same', direction: 'sent', delivery: 'pending', timestamp: 2_000 }),
    );

    expect(stored).toBe(true);
    expect(await listMessages(database, ALICE, 'Bob')).toHaveLength(2);
  });

  it('updates the delivery state of one message', async () => {
    const { database } = await openFreshDatabase();
    const sent = sampleMessage({ id: 'out-1', direction: 'sent', delivery: 'pending' });
    await saveMessage(database, ALICE, sent);
    await saveMessage(database, ALICE, sampleMessage({ id: 'out-1', timestamp: 2_000 }));

    expect(await updateMessageDelivery(database, ALICE, 'sent', 'out-1', 'sent')).toBe(true);

    const listed = await listMessages(database, ALICE, 'Bob');
    expect(listed.map((message) => message.delivery)).toEqual(['sent', 'received']);
    expect(listed[0]).toEqual({ ...sent, delivery: 'sent' });
  });

  it('reports an unknown message when updating its delivery state', async () => {
    const { database } = await openFreshDatabase();

    expect(await updateMessageDelivery(database, ALICE, 'sent', 'missing', 'sent')).toBe(false);
  });

  it.each([
    ['an empty identifier', { id: '' }],
    ['an identifier that is too long', { id: 'x'.repeat(65) }],
    ['a fractional timestamp', { timestamp: 12.5 }],
    ['a malformed correspondent', { peer: 'Bob/Alice' }],
  ])('refuses %s', async (_label, overrides) => {
    const { database } = await openFreshDatabase();

    await expect(saveMessage(database, ALICE, sampleMessage(overrides))).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'INVALID_INPUT',
    });
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([]);
  });

  it('refuses a public trace that cannot be cloned, with a typed error', async () => {
    const { database } = await openFreshDatabase();

    await expect(
      saveMessage(database, ALICE, sampleMessage({ publicTrace: { explain: () => 'no' } })),
    ).rejects.toMatchObject({ name: 'KeystoreError', code: 'INVALID_INPUT' });
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([]);
  });

  it('gives a typed error for a corrupt message', async () => {
    const { database } = await openFreshDatabase();
    await putRaw(database, MESSAGES_STORE, {
      namespace: `${ROOM_ID}/Alice`,
      peer: 'Bob',
      id: 'envelope-1',
      direction: 'received',
      text: 42,
      timestamp: 'yesterday',
      delivery: 'received',
      publicTrace: null,
    });

    await expect(listMessages(database, ALICE, 'Bob')).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'CORRUPT_RECORD',
    });
    await expect(
      updateMessageDelivery(database, ALICE, 'received', 'envelope-1', 'received'),
    ).rejects.toMatchObject({ code: 'CORRUPT_RECORD' });
  });
});

describe('saveSessionWithMessage', () => {
  it('deletes the consumed one-time prekey in the same transaction', async () => {
    const { database } = await openFreshDatabase();
    await createIdentityKeys(database, ALICE, sampleKeys(3));

    expect(
      await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 2), sampleMessage(), 11),
    ).toBe(true);

    const keys = await loadIdentityKeys(database, ALICE);
    expect(keys?.oneTimePrekeys.map((prekey) => prekey.id)).toEqual([10, 12]);
  });

  it('keeps the one-time prekey when the write fails or the message is a duplicate', async () => {
    const { database } = await openFreshDatabase();
    await createIdentityKeys(database, ALICE, sampleKeys(3));

    await expect(
      saveSessionWithMessage(
        database,
        ALICE,
        sampleSession('Bob', 2),
        sampleMessage({ publicTrace: { explain: () => 'not cloneable' } }),
        11,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await loadIdentityKeys(database, ALICE))?.oneTimePrekeys).toHaveLength(3);

    await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 2), sampleMessage());
    expect(
      await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 3), sampleMessage(), 11),
    ).toBe(false);
    expect((await loadIdentityKeys(database, ALICE))?.oneTimePrekeys).toHaveLength(3);
  });

  it('ignores a consumed one-time prekey that is no longer in stock', async () => {
    const { database } = await openFreshDatabase();
    await createIdentityKeys(database, ALICE, sampleKeys(1));

    expect(
      await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 2), sampleMessage(), 99),
    ).toBe(true);
    expect((await loadIdentityKeys(database, ALICE))?.oneTimePrekeys).toHaveLength(1);
  });

  it('stores the new session state and the message together', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));
    const message = sampleMessage();

    expect(await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 2), message)).toBe(
      true,
    );

    expect((await loadSession(database, ALICE, 'Bob'))?.state).toEqual(filledBytes(180, 2));
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([message]);
  });

  it('keeps the verification status like a plain session save', async () => {
    const { database } = await openFreshDatabase();
    const session = sampleSession('Bob', 1);
    await saveSession(database, ALICE, session);
    await markSessionVerified(database, ALICE, 'Bob', session.peerIdentityKey);

    await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 2), sampleMessage());

    expect((await loadSession(database, ALICE, 'Bob'))?.verification).toBe('verified');
  });

  it('rolls the session back when the message write fails midway', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));

    // The session write is issued first; the message write then fails because
    // its trace cannot be cloned, which must undo the session write.
    await expect(
      saveSessionWithMessage(
        database,
        ALICE,
        sampleSession('Bob', 2),
        sampleMessage({ publicTrace: { explain: () => 'not cloneable' } }),
      ),
    ).rejects.toMatchObject({ name: 'KeystoreError', code: 'INVALID_INPUT' });

    expect((await loadSession(database, ALICE, 'Bob'))?.state).toEqual(filledBytes(180, 1));
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([]);
  });

  it('creates no session at all when the first message write fails midway', async () => {
    const { database } = await openFreshDatabase();

    await expect(
      saveSessionWithMessage(
        database,
        ALICE,
        sampleSession('Bob', 2),
        sampleMessage({ publicTrace: { explain: () => 'not cloneable' } }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(await loadSession(database, ALICE, 'Bob')).toBeNull();
  });

  it('stores no message when the session is refused', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));

    await expect(
      saveSessionWithMessage(
        database,
        ALICE,
        { ...sampleSession('Bob', 2), associatedData: new Uint8Array(0) },
        sampleMessage(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect((await loadSession(database, ALICE, 'Bob'))?.state).toEqual(filledBytes(180, 1));
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([]);
  });

  it('writes neither the session nor the message for a duplicate envelope', async () => {
    const { database } = await openFreshDatabase();
    const message = sampleMessage();
    await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 1), message);

    const stored = await saveSessionWithMessage(database, ALICE, sampleSession('Bob', 2), {
      ...message,
      text: 'replayed',
    });

    expect(stored).toBe(false);
    expect((await loadSession(database, ALICE, 'Bob'))?.state).toEqual(filledBytes(180, 1));
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([message]);
  });

  it('refuses a message that belongs to another conversation', async () => {
    const { database } = await openFreshDatabase();

    await expect(
      saveSessionWithMessage(
        database,
        ALICE,
        sampleSession('Bob', 1),
        sampleMessage({ peer: 'Carol' }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(await loadSession(database, ALICE, 'Bob')).toBeNull();
    expect(await listMessages(database, ALICE, 'Carol')).toEqual([]);
  });
});
