/**
 * Tests of the namespace isolation: two pseudos of one room and two rooms
 * share one database without reading or overwriting each other, and erasing
 * one identity leaves the others intact.
 */
import { describe, expect, it } from 'vitest';

import type { KeystoreDatabase } from './database.ts';
import { eraseIdentityData } from './erase.ts';
import { consumeOneTimePrekey, createIdentityKeys, loadIdentityKeys } from './identity-store.ts';
import { listMessages, saveMessage, saveSessionWithMessage } from './message-store.ts';
import { loadSession, markSessionVerified, saveSession } from './session-store.ts';
import type { TabIdentity } from './tab-identity.ts';
import {
  ALICE,
  ALICE_ELSEWHERE,
  BOB,
  filledBytes,
  openFreshDatabase,
  sampleKeys,
  sampleMessage,
  sampleSession,
} from './test-support.ts';

/**
 * Fills every store for one identity, with content marked by one byte value.
 *
 * @param database - Open key store database.
 * @param identity - Owner of the data.
 * @param marker - Byte value that tells this identity's session apart.
 * @returns The key material that was stored.
 */
async function populate(database: KeystoreDatabase, identity: TabIdentity, marker: number) {
  const keys = sampleKeys();
  await createIdentityKeys(database, identity, keys);
  // Every identity talks to a correspondent named "Carol" and uses the same
  // envelope identifier, so only the namespace separates the records.
  await saveSessionWithMessage(
    database,
    identity,
    sampleSession('Carol', marker),
    sampleMessage({ peer: 'Carol', id: 'envelope-1', text: `for ${String(marker)}` }),
  );
  return keys;
}

describe.each([
  ['two pseudos of the same room', ALICE, BOB],
  ['the same pseudo in two rooms', ALICE, ALICE_ELSEWHERE],
])('isolation of %s', (_label, first, second) => {
  it('gives each identity its own keys, session and history', async () => {
    const { database } = await openFreshDatabase();

    const firstKeys = await populate(database, first, 1);
    const secondKeys = await populate(database, second, 2);

    expect(await loadIdentityKeys(database, first)).toEqual(firstKeys);
    expect(await loadIdentityKeys(database, second)).toEqual(secondKeys);
    expect((await loadSession(database, first, 'Carol'))?.state).toEqual(filledBytes(180, 1));
    expect((await loadSession(database, second, 'Carol'))?.state).toEqual(filledBytes(180, 2));
    expect((await listMessages(database, first, 'Carol')).map((message) => message.text)).toEqual([
      'for 1',
    ]);
    expect((await listMessages(database, second, 'Carol')).map((message) => message.text)).toEqual([
      'for 2',
    ]);
  });

  it('shows nothing of one identity to the other', async () => {
    const { database } = await openFreshDatabase();
    await populate(database, first, 1);

    expect(await loadIdentityKeys(database, second)).toBeNull();
    expect(await loadSession(database, second, 'Carol')).toBeNull();
    expect(await listMessages(database, second, 'Carol')).toEqual([]);
    expect(await consumeOneTimePrekey(database, second, 10)).toBeNull();
  });

  it('never lets a write of one identity change the other', async () => {
    const { database } = await openFreshDatabase();
    const firstKeys = await populate(database, first, 1);
    await populate(database, second, 2);

    await consumeOneTimePrekey(database, second, 10);
    await saveSession(database, second, sampleSession('Carol', 9, 8));
    await markSessionVerified(
      database,
      second,
      'Carol',
      sampleSession('Carol', 9, 8).peerIdentityKey,
    );
    await saveMessage(database, second, sampleMessage({ peer: 'Carol', id: 'envelope-2' }));

    expect(await loadIdentityKeys(database, first)).toEqual(firstKeys);
    expect(await loadSession(database, first, 'Carol')).toMatchObject({
      state: filledBytes(180, 1),
      verification: 'unverified',
    });
    expect(await listMessages(database, first, 'Carol')).toHaveLength(1);
  });

  it('erases one identity and leaves the other intact', async () => {
    const { database } = await openFreshDatabase();
    await populate(database, first, 1);
    const secondKeys = await populate(database, second, 2);

    await eraseIdentityData(database, first);

    expect(await loadIdentityKeys(database, first)).toBeNull();
    expect(await loadSession(database, first, 'Carol')).toBeNull();
    expect(await listMessages(database, first, 'Carol')).toEqual([]);
    expect(await loadIdentityKeys(database, second)).toEqual(secondKeys);
    expect((await loadSession(database, second, 'Carol'))?.state).toEqual(filledBytes(180, 2));
    expect(await listMessages(database, second, 'Carol')).toHaveLength(1);
  });
});

describe('eraseIdentityData', () => {
  it('removes every session and message, whatever the correspondent', async () => {
    const { database } = await openFreshDatabase();
    await populate(database, ALICE, 1);
    await saveSession(database, ALICE, sampleSession('Bob', 4));
    await saveMessage(database, ALICE, sampleMessage({ peer: 'Bob', id: 'envelope-7' }));

    await eraseIdentityData(database, ALICE);

    expect(await loadSession(database, ALICE, 'Bob')).toBeNull();
    expect(await listMessages(database, ALICE, 'Bob')).toEqual([]);
    expect(await listMessages(database, ALICE, 'Carol')).toEqual([]);
  });

  it('lets the identity start again after an erasure', async () => {
    const { database } = await openFreshDatabase();
    await populate(database, ALICE, 1);
    await eraseIdentityData(database, ALICE);

    const keys = await populate(database, ALICE, 3);

    expect(await loadIdentityKeys(database, ALICE)).toEqual(keys);
    expect(await listMessages(database, ALICE, 'Carol')).toHaveLength(1);
  });

  it('accepts an identity that has no data', async () => {
    const { database } = await openFreshDatabase();

    await expect(eraseIdentityData(database, ALICE)).resolves.toBeUndefined();
  });
});
