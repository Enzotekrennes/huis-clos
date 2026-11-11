/**
 * Tests of the namespace isolation: two pseudos of one room and two rooms
 * share one database without reading or overwriting each other, and erasing
 * one identity leaves the others intact. Pseudos that are also names of
 * properties every object inherits (`__proto__`, `constructor`…) are
 * ordinary values here: they only ever serve as IndexedDB keys.
 */
import { describe, expect, it } from 'vitest';

import type { KeystoreDatabase } from './database.ts';
import { eraseIdentityData } from './erase.ts';
import { consumeOneTimePrekey, createIdentityKeys, loadIdentityKeys } from './identity-store.ts';
import { listMessages, saveMessage, saveSessionWithMessage } from './message-store.ts';
import {
  listSessionPeers,
  loadSession,
  markSessionVerified,
  saveSession,
} from './session-store.ts';
import { readTabIdentity, storeTabIdentity, type TabIdentity } from './tab-identity.ts';
import {
  ALICE,
  ALICE_ELSEWHERE,
  BOB,
  ROOM_ID,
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

describe('pseudos named after properties every object inherits', () => {
  /** Pseudos the format accepts, each the name of a property of `Object.prototype`. */
  const INHERITED_NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];

  it('are owners and correspondents like any other', async () => {
    const { database } = await openFreshDatabase();
    const identities = INHERITED_NAMES.map((pseudo) => ({ roomId: ROOM_ID, pseudo }));

    // Each identity has its keys and talks to every other one.
    const keysByPseudo = new Map<string, Awaited<ReturnType<typeof populate>>>();
    for (const [index, identity] of identities.entries()) {
      keysByPseudo.set(identity.pseudo, await populate(database, identity, index + 1));
      for (const peer of INHERITED_NAMES.filter((name) => name !== identity.pseudo)) {
        await saveSessionWithMessage(
          database,
          identity,
          sampleSession(peer, index + 1),
          sampleMessage({ peer, id: `envelope-${peer}`, text: `${identity.pseudo} from ${peer}` }),
        );
      }
    }

    for (const [index, identity] of identities.entries()) {
      const others = INHERITED_NAMES.filter((name) => name !== identity.pseudo);
      expect(await loadIdentityKeys(database, identity)).toEqual(keysByPseudo.get(identity.pseudo));
      expect(await listSessionPeers(database, identity)).toEqual(['Carol', ...others].sort());
      for (const peer of others) {
        expect(await loadSession(database, identity, peer)).toMatchObject({
          peer,
          state: filledBytes(180, index + 1),
        });
        expect(await listMessages(database, identity, peer)).toMatchObject([
          { peer, id: `envelope-${peer}`, text: `${identity.pseudo} from ${peer}` },
        ]);
      }
      // No session with itself, even though its own name is an inherited one.
      expect(await loadSession(database, identity, identity.pseudo)).toBeNull();
      expect(await listMessages(database, identity, identity.pseudo)).toEqual([]);
    }

    // Erasing one of them leaves the others whole.
    const [erased, ...kept] = identities;
    if (erased === undefined) {
      throw new Error('No identity to erase');
    }
    await eraseIdentityData(database, erased);
    expect(await loadIdentityKeys(database, erased)).toBeNull();
    expect(await listSessionPeers(database, erased)).toEqual([]);
    for (const identity of kept) {
      expect(await loadIdentityKeys(database, identity)).toEqual(keysByPseudo.get(identity.pseudo));
      expect(await listSessionPeers(database, identity)).toHaveLength(INHERITED_NAMES.length);
    }
  });

  it('are remembered as the identity of a tab', () => {
    for (const pseudo of INHERITED_NAMES) {
      const entries = new Map<string, string>();
      const storage = {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => {
          entries.set(key, value);
        },
        removeItem: (key: string) => {
          entries.delete(key);
        },
      };

      expect(storeTabIdentity(storage, { roomId: ROOM_ID, pseudo })).toBe(true);
      expect(readTabIdentity(storage)).toEqual({ roomId: ROOM_ID, pseudo });
    }
  });
});
