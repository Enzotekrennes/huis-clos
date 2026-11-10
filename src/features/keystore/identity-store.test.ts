/**
 * Tests of the `identity` store: byte-exact round trip of the X3DH key
 * material, single use of one-time prekeys, additions, and corrupt records.
 */
import { describe, expect, it } from 'vitest';

import { generateOneTimePrekeys } from '../../protocol/x3dh/index.ts';
import { IDENTITY_STORE } from './database.ts';
import {
  addOneTimePrekeys,
  consumeOneTimePrekey,
  createIdentityKeys,
  loadIdentityKeys,
} from './identity-store.ts';
import {
  ALICE,
  ROOM_ID,
  filledBytes,
  openFreshDatabase,
  putRaw,
  sampleKeys,
} from './test-support.ts';

/** Namespace of Alice, as the store files her records. */
const ALICE_NAMESPACE = `${ROOM_ID}/Alice`;

/**
 * Builds a well-formed raw identity record, to corrupt one field at a time.
 *
 * @returns The raw record.
 */
function rawIdentityRecord() {
  const keyPair = { privateKey: filledBytes(32, 1), publicKey: filledBytes(32, 2) };
  return {
    namespace: ALICE_NAMESPACE,
    identityKeyPair: keyPair,
    signedPrekey: { id: 1, keyPair, signature: filledBytes(64, 3) },
    oneTimePrekeys: [{ id: 10, keyPair }],
  };
}

describe('identity keys', () => {
  it('returns null when the identity has no keys', async () => {
    const { database } = await openFreshDatabase();

    expect(await loadIdentityKeys(database, ALICE)).toBeNull();
  });

  it('round-trips the key material byte for byte', async () => {
    const { database } = await openFreshDatabase();
    const keys = sampleKeys();

    await createIdentityKeys(database, ALICE, keys);
    const loaded = await loadIdentityKeys(database, ALICE);

    expect(loaded).toEqual(keys);
    expect(loaded?.identityKeyPair.privateKey).toBeInstanceOf(Uint8Array);
    expect(loaded?.oneTimePrekeys.map((prekey) => prekey.id)).toEqual([10, 11, 12]);
  });

  it('reads a well-formed raw record', async () => {
    const { database } = await openFreshDatabase();
    await putRaw(database, IDENTITY_STORE, rawIdentityRecord());

    const loaded = await loadIdentityKeys(database, ALICE);

    expect(loaded?.signedPrekey.signature).toEqual(filledBytes(64, 3));
  });

  it('stores only the bytes of a key, not the buffer it is a view of', async () => {
    const { database } = await openFreshDatabase();
    const keys = sampleKeys(0);
    const buffer = new Uint8Array(96).fill(0xee);
    buffer.set(keys.signedPrekey.signature, 16);

    await createIdentityKeys(database, ALICE, {
      ...keys,
      signedPrekey: { ...keys.signedPrekey, signature: buffer.subarray(16, 80) },
    });
    const loaded = await loadIdentityKeys(database, ALICE);

    expect(loaded?.signedPrekey.signature).toEqual(keys.signedPrekey.signature);
    expect(loaded?.signedPrekey.signature.buffer.byteLength).toBe(64);
  });

  it('never replaces existing keys', async () => {
    const { database } = await openFreshDatabase();
    const first = sampleKeys();
    await createIdentityKeys(database, ALICE, first);

    await expect(createIdentityKeys(database, ALICE, sampleKeys())).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'ALREADY_EXISTS',
    });

    expect(await loadIdentityKeys(database, ALICE)).toEqual(first);
  });

  it('refuses key material of the wrong size', async () => {
    const { database } = await openFreshDatabase();
    const keys = sampleKeys();
    const truncated = {
      ...keys,
      signedPrekey: { ...keys.signedPrekey, signature: filledBytes(63, 1) },
    };

    await expect(createIdentityKeys(database, ALICE, truncated)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(await loadIdentityKeys(database, ALICE)).toBeNull();
  });

  it('refuses a malformed room identifier or pseudo', async () => {
    const { database } = await openFreshDatabase();

    await expect(
      loadIdentityKeys(database, { roomId: ROOM_ID, pseudo: 'Alice/Bob' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      createIdentityKeys(database, { roomId: 'short', pseudo: 'Alice' }, sampleKeys()),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('one-time prekeys', () => {
  it('hands a prekey out once, then no longer holds it', async () => {
    const { database } = await openFreshDatabase();
    const keys = sampleKeys();
    await createIdentityKeys(database, ALICE, keys);

    const consumed = await consumeOneTimePrekey(database, ALICE, 11);

    expect(consumed).toEqual(keys.oneTimePrekeys[1]);
    expect(await consumeOneTimePrekey(database, ALICE, 11)).toBeNull();
    const remaining = await loadIdentityKeys(database, ALICE);
    expect(remaining?.oneTimePrekeys).toEqual([keys.oneTimePrekeys[0], keys.oneTimePrekeys[2]]);
  });

  it('gives the prekey to only one of two concurrent consumers', async () => {
    const { database } = await openFreshDatabase();
    await createIdentityKeys(database, ALICE, sampleKeys());

    const results = await Promise.all([
      consumeOneTimePrekey(database, ALICE, 10),
      consumeOneTimePrekey(database, ALICE, 10),
    ]);

    expect(results.filter((result) => result !== null)).toHaveLength(1);
  });

  it('returns null for an unknown identifier and for an identity without keys', async () => {
    const { database } = await openFreshDatabase();

    expect(await consumeOneTimePrekey(database, ALICE, 10)).toBeNull();

    const keys = sampleKeys();
    await createIdentityKeys(database, ALICE, keys);
    expect(await consumeOneTimePrekey(database, ALICE, 999)).toBeNull();
    expect(await loadIdentityKeys(database, ALICE)).toEqual(keys);
  });

  it('adds new prekeys after the ones in stock', async () => {
    const { database } = await openFreshDatabase();
    const keys = sampleKeys(1);
    await createIdentityKeys(database, ALICE, keys);
    const additions = generateOneTimePrekeys(20, 2);

    await addOneTimePrekeys(database, ALICE, additions);

    const loaded = await loadIdentityKeys(database, ALICE);
    expect(loaded?.oneTimePrekeys).toEqual([...keys.oneTimePrekeys, ...additions]);
    expect(await consumeOneTimePrekey(database, ALICE, 21)).toEqual(additions[1]);
  });

  it('refuses an identifier already in stock and adds nothing', async () => {
    const { database } = await openFreshDatabase();
    const keys = sampleKeys(2);
    await createIdentityKeys(database, ALICE, keys);

    await expect(
      addOneTimePrekeys(database, ALICE, generateOneTimePrekeys(11, 2)),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(await loadIdentityKeys(database, ALICE)).toEqual(keys);
  });

  it('refuses to add prekeys to an identity without keys', async () => {
    const { database } = await openFreshDatabase();

    await expect(
      addOneTimePrekeys(database, ALICE, generateOneTimePrekeys(1, 1)),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('corrupt identity record', () => {
  it.each([
    [
      'a truncated private key',
      () => ({
        ...rawIdentityRecord(),
        identityKeyPair: { privateKey: filledBytes(31, 1), publicKey: filledBytes(32, 2) },
      }),
    ],
    [
      'a key stored as text',
      () => ({
        ...rawIdentityRecord(),
        identityKeyPair: { privateKey: 'ab'.repeat(32), publicKey: filledBytes(32, 2) },
      }),
    ],
    ['a missing signed prekey', () => ({ ...rawIdentityRecord(), signedPrekey: undefined })],
    [
      'a negative prekey identifier',
      () => ({
        ...rawIdentityRecord(),
        oneTimePrekeys: [{ ...rawIdentityRecord().oneTimePrekeys[0], id: -1 }],
      }),
    ],
  ])('gives a typed error for %s', async (_label, corrupt) => {
    const { database } = await openFreshDatabase();
    await putRaw(database, IDENTITY_STORE, corrupt());

    await expect(loadIdentityKeys(database, ALICE)).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'CORRUPT_RECORD',
    });
    await expect(consumeOneTimePrekey(database, ALICE, 10)).rejects.toMatchObject({
      code: 'CORRUPT_RECORD',
    });
  });

  it('names the invalid field without revealing its content', async () => {
    const { database } = await openFreshDatabase();
    await putRaw(database, IDENTITY_STORE, {
      ...rawIdentityRecord(),
      identityKeyPair: { privateKey: 'c0ffee-secret', publicKey: filledBytes(32, 2) },
    });

    const failure: unknown = await loadIdentityKeys(database, ALICE).catch(
      (error: unknown) => error,
    );

    expect(String(failure)).toContain('identityKeyPair.privateKey');
    expect(String(failure)).not.toContain('c0ffee-secret');
  });
});
