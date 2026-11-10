/**
 * Helpers shared by the key store test files: sample identities, a fresh
 * in-memory database per test, sample records and raw writes that bypass
 * validation.
 *
 * Test-only: nothing here may be imported by application code.
 */
import { IDBFactory } from 'fake-indexeddb';

import { asEd25519PublicKey } from '../../protocol/primitives/index.ts';
import { generateRecipientKeys, type RecipientPrivateKeys } from '../../protocol/x3dh/index.ts';
import { openKeystoreDatabase, type KeystoreDatabase } from './database.ts';
import type { StoredMessage } from './message-store.ts';
import type { SessionSnapshot } from './session-store.ts';
import type { TabIdentity } from './tab-identity.ts';

/** A room identifier in the expected format (22 base64url characters). */
export const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/** Another room of the same browser. */
export const OTHER_ROOM_ID = 'BBBBBBBBBBBBBBBBBBBBBB';

/** Alice in the first room. */
export const ALICE: TabIdentity = { roomId: ROOM_ID, pseudo: 'Alice' };

/** Bob in the first room: same database as Alice, other namespace. */
export const BOB: TabIdentity = { roomId: ROOM_ID, pseudo: 'Bob' };

/** Another Alice, in the second room. */
export const ALICE_ELSEWHERE: TabIdentity = { roomId: OTHER_ROOM_ID, pseudo: 'Alice' };

/**
 * Opens the key store on a brand new in-memory IndexedDB.
 *
 * @returns The open database and its factory, to reopen the same data.
 */
export async function openFreshDatabase(): Promise<{
  database: KeystoreDatabase;
  factory: IDBFactory;
}> {
  const factory = new IDBFactory();
  return { database: await openKeystoreDatabase({ factory }), factory };
}

/**
 * Generates X3DH key material with random keys.
 *
 * @param oneTimePrekeyCount - Number of one-time prekeys, numbered from 10.
 * @returns Fresh private key material.
 */
export function sampleKeys(oneTimePrekeyCount = 3): RecipientPrivateKeys {
  return generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 10,
    oneTimePrekeyCount,
  });
}

/**
 * Builds a byte string filled with one value.
 *
 * @param byteLength - Size in bytes.
 * @param fill - Value of every byte.
 * @returns The byte string.
 */
export function filledBytes(byteLength: number, fill: number): Uint8Array {
  return new Uint8Array(byteLength).fill(fill);
}

/**
 * Builds a session whose state is filled with one marker byte, so two
 * sessions are easy to tell apart.
 *
 * @param peer - Pseudo of the correspondent.
 * @param marker - Byte value that fills the state.
 * @param identityMarker - Byte value that fills the correspondent's identity key.
 * @returns The session snapshot.
 */
export function sampleSession(peer: string, marker: number, identityMarker = 7): SessionSnapshot {
  return {
    peer,
    state: filledBytes(180, marker),
    peerIdentityKey: asEd25519PublicKey(filledBytes(32, identityMarker)),
    associatedData: filledBytes(66, 3),
  };
}

/**
 * Builds a received message, overridable field by field.
 *
 * @param overrides - Fields that differ from the default message.
 * @returns The message.
 */
export function sampleMessage(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: 'envelope-1',
    peer: 'Bob',
    direction: 'received',
    text: 'Bonjour',
    timestamp: 1_000,
    delivery: 'received',
    publicTrace: null,
    ...overrides,
  };
}

/**
 * Writes a value straight into a store, without the validation of the key
 * store, to plant a corrupt record.
 *
 * @param database - Open key store database.
 * @param storeName - Store to write to.
 * @param value - Record to store as-is.
 * @returns Resolves once the write has committed.
 */
export function putRaw(
  database: KeystoreDatabase,
  storeName: string,
  value: unknown,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.objectStore(storeName).put(value);
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('Raw write aborted.'));
    };
  });
}
