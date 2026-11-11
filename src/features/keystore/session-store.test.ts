/**
 * Tests of the `sessions` store: byte-exact round trip of an opaque session
 * state, the verification status and its reset when the correspondent's
 * identity key changes, and corrupt records.
 */
import { describe, expect, it } from 'vitest';

import { asEd25519PublicKey } from '../../protocol/primitives/index.ts';
import { SESSIONS_STORE } from './database.ts';
import {
  clearSessionVerification,
  listSessionPeers,
  loadSession,
  markSessionVerified,
  saveSession,
} from './session-store.ts';
import {
  ALICE,
  BOB,
  ROOM_ID,
  filledBytes,
  openFreshDatabase,
  putRaw,
  sampleSession,
} from './test-support.ts';

/** Identity key of the correspondent in the default sample session. */
const FIRST_KEY = asEd25519PublicKey(filledBytes(32, 7));

/** A different identity key, as after an interception or a new registration. */
const SECOND_KEY = asEd25519PublicKey(filledBytes(32, 8));

/**
 * Builds a well-formed raw session record, to corrupt one field at a time.
 *
 * @returns The raw record.
 */
function rawSessionRecord() {
  return {
    namespace: `${ROOM_ID}/Alice`,
    peer: 'Bob',
    state: filledBytes(10, 1),
    peerIdentityKey: filledBytes(32, 7),
    associatedData: filledBytes(66, 3),
    verification: 'unverified',
    verifiedIdentityKey: null,
  };
}

describe('sessions', () => {
  it('returns null when there is no session', async () => {
    const { database } = await openFreshDatabase();

    expect(await loadSession(database, ALICE, 'Bob')).toBeNull();
  });

  it('round-trips the opaque state byte for byte, unverified at first', async () => {
    const { database } = await openFreshDatabase();
    const state = Uint8Array.from({ length: 256 }, (_, index) => index);
    const session = { ...sampleSession('Bob', 0), state };

    await saveSession(database, ALICE, session);
    const loaded = await loadSession(database, ALICE, 'Bob');

    expect(loaded).toEqual({ ...session, verification: 'unverified', verifiedIdentityKey: null });
    expect(loaded?.state).toBeInstanceOf(Uint8Array);
  });

  it('keeps one session per correspondent and replaces it on save', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));
    await saveSession(database, ALICE, sampleSession('Carol', 2));

    await saveSession(database, ALICE, sampleSession('Bob', 3));

    expect((await loadSession(database, ALICE, 'Bob'))?.state).toEqual(filledBytes(180, 3));
    expect((await loadSession(database, ALICE, 'Carol'))?.state).toEqual(filledBytes(180, 2));
  });

  it('refuses a malformed session and keeps the previous one', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));

    await expect(
      saveSession(database, ALICE, { ...sampleSession('Bob', 2), state: new Uint8Array(0) }),
    ).rejects.toMatchObject({ name: 'KeystoreError', code: 'INVALID_INPUT' });
    await expect(saveSession(database, ALICE, sampleSession('B/ob', 2))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });

    expect((await loadSession(database, ALICE, 'Bob'))?.state).toEqual(filledBytes(180, 1));
  });
});

describe('verification status', () => {
  it('records a verification for the current identity key', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));

    expect(await markSessionVerified(database, ALICE, 'Bob', FIRST_KEY)).toBe('verified');

    expect(await loadSession(database, ALICE, 'Bob')).toMatchObject({
      verification: 'verified',
      verifiedIdentityKey: FIRST_KEY,
    });
  });

  it('stays verified while the session advances under the same identity key', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));
    await markSessionVerified(database, ALICE, 'Bob', FIRST_KEY);

    await saveSession(database, ALICE, sampleSession('Bob', 2));

    expect(await loadSession(database, ALICE, 'Bob')).toMatchObject({
      state: filledBytes(180, 2),
      verification: 'verified',
    });
  });

  it('falls back to unverified when the identity key of the correspondent changes', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));
    await markSessionVerified(database, ALICE, 'Bob', FIRST_KEY);

    await saveSession(database, ALICE, sampleSession('Bob', 2, 8));

    // The key that had been verified is kept, so the change can be explained.
    expect(await loadSession(database, ALICE, 'Bob')).toMatchObject({
      peerIdentityKey: SECOND_KEY,
      verification: 'unverified',
      verifiedIdentityKey: FIRST_KEY,
    });
  });

  it('refuses to verify a key the session no longer holds', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1, 8));

    expect(await markSessionVerified(database, ALICE, 'Bob', FIRST_KEY)).toBe(
      'identity-key-mismatch',
    );

    expect((await loadSession(database, ALICE, 'Bob'))?.verification).toBe('unverified');
    expect(await markSessionVerified(database, ALICE, 'Bob', SECOND_KEY)).toBe('verified');
  });

  it('withdraws a verification', async () => {
    const { database } = await openFreshDatabase();
    await saveSession(database, ALICE, sampleSession('Bob', 1));
    await markSessionVerified(database, ALICE, 'Bob', FIRST_KEY);

    expect(await clearSessionVerification(database, ALICE, 'Bob')).toBe(true);

    expect(await loadSession(database, ALICE, 'Bob')).toMatchObject({
      verification: 'unverified',
      verifiedIdentityKey: null,
    });
  });

  it('has a defined result when there is no session', async () => {
    const { database } = await openFreshDatabase();

    expect(await markSessionVerified(database, ALICE, 'Bob', FIRST_KEY)).toBe('no-session');
    expect(await clearSessionVerification(database, ALICE, 'Bob')).toBe(false);
    expect(await loadSession(database, ALICE, 'Bob')).toBeNull();
  });
});

describe('corrupt session record', () => {
  it.each([
    ['a state stored as text', { state: 'AAAA' }],
    ['a truncated identity key', { peerIdentityKey: filledBytes(31, 7) }],
    ['an unknown verification status', { verification: 'trusted' }],
    ['a verified status without its key', { verification: 'verified' }],
    [
      'a verified status for another key',
      { verification: 'verified', verifiedIdentityKey: filledBytes(32, 9) },
    ],
  ])('gives a typed error for %s', async (_label, corruption) => {
    const { database } = await openFreshDatabase();
    await putRaw(database, SESSIONS_STORE, { ...rawSessionRecord(), ...corruption });

    await expect(loadSession(database, ALICE, 'Bob')).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'CORRUPT_RECORD',
    });
    await expect(markSessionVerified(database, ALICE, 'Bob', FIRST_KEY)).rejects.toMatchObject({
      code: 'CORRUPT_RECORD',
    });
  });

  it('lists the correspondents of one identity only, in alphabetical order', async () => {
    const { database } = await openFreshDatabase();
    expect(await listSessionPeers(database, ALICE)).toEqual([]);

    await saveSession(database, ALICE, sampleSession('Carol', 1));
    await saveSession(database, ALICE, sampleSession('Bob', 2));
    await saveSession(database, BOB, sampleSession('Alice', 3));

    expect(await listSessionPeers(database, ALICE)).toEqual(['Bob', 'Carol']);
    expect(await listSessionPeers(database, BOB)).toEqual(['Alice']);
  });

  it('refuses to list sessions when one record is corrupt', async () => {
    const { database } = await openFreshDatabase();
    await putRaw(database, SESSIONS_STORE, { ...rawSessionRecord(), state: 'not bytes' });

    await expect(listSessionPeers(database, ALICE)).rejects.toMatchObject({
      code: 'CORRUPT_RECORD',
    });
  });
});
