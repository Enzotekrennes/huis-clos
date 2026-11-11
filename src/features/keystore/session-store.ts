/**
 * The `sessions` store: per correspondent, the serialized session state, the
 * correspondent's identity key, the associated data and the verification
 * status.
 *
 * Exposes saving, loading, the list of correspondents and the verification
 * updates. The session state is
 * an opaque byte string serialized by the caller: this module never looks
 * inside it and runs no protocol logic. It is secret all the same and stays
 * in IndexedDB. `writeSession` is shared with the message store for the
 * atomic "state and message" write.
 */
import { z } from 'zod';

import {
  KEY_LENGTH,
  asEd25519PublicKey,
  constantTimeEqual,
  type Ed25519PublicKey,
} from '../../protocol/primitives/index.ts';
import {
  NAMESPACE_INDEX,
  SESSIONS_STORE,
  requestToPromise,
  runTransaction,
  type KeystoreDatabase,
} from './database.ts';
import {
  fixedBytesSchema,
  namespaceOf,
  namespaceSchema,
  opaqueBytesSchema,
  parsePeer,
  parseRecord,
  peerSchema,
} from './records.ts';
import type { TabIdentity } from './tab-identity.ts';

/**
 * Whether the visitor compared safety numbers with the correspondent.
 * `verified` always refers to the identity key currently stored for the
 * correspondent.
 */
export type SessionVerification = 'unverified' | 'verified';

/** What the caller provides to save a session. */
export interface SessionSnapshot {
  /** Pseudo of the correspondent; one session per correspondent. */
  readonly peer: string;
  /**
   * Session state already serialized by the caller (non-empty). Opaque to
   * the store, returned byte for byte. Contains secret keys.
   */
  readonly state: Uint8Array;
  /** Ed25519 identity public key of the correspondent for this session. */
  readonly peerIdentityKey: Ed25519PublicKey;
  /** Associated data of the session, as computed by the key agreement (non-empty). */
  readonly associatedData: Uint8Array;
}

/** A session as read back from the store. */
export interface StoredSession extends SessionSnapshot {
  /** Current verification status. */
  readonly verification: SessionVerification;
  /**
   * Identity key for which verification was last granted, or `null` when it
   * never was (or was withdrawn). With status `verified` it equals
   * `peerIdentityKey`. With status `unverified` and a non-null value, the
   * correspondent's identity key changed since the verification.
   */
  readonly verifiedIdentityKey: Ed25519PublicKey | null;
}

/** Result of `markSessionVerified`. */
export type VerificationOutcome = 'verified' | 'identity-key-mismatch' | 'no-session';

/** Record of the `sessions` store: one per namespace and correspondent. */
const sessionRecordSchema = z
  .object({
    namespace: namespaceSchema,
    peer: peerSchema,
    state: opaqueBytesSchema,
    peerIdentityKey: fixedBytesSchema(KEY_LENGTH),
    associatedData: opaqueBytesSchema,
    verification: z.enum(['unverified', 'verified']),
    verifiedIdentityKey: fixedBytesSchema(KEY_LENGTH).nullable(),
  })
  .refine(
    (record) =>
      record.verification === 'unverified' ||
      (record.verifiedIdentityKey !== null &&
        constantTimeEqual(record.verifiedIdentityKey, record.peerIdentityKey)),
    { error: 'A verified session must be verified for its current identity key' },
  );

type SessionRecord = z.infer<typeof sessionRecordSchema>;

/**
 * Rebuilds a typed session from its validated record.
 *
 * @param record - Stored record, already checked against the schema.
 * @returns The session with branded identity keys.
 */
function toStoredSession(record: SessionRecord): StoredSession {
  return {
    peer: record.peer,
    state: record.state,
    peerIdentityKey: asEd25519PublicKey(record.peerIdentityKey),
    associatedData: record.associatedData,
    verification: record.verification,
    verifiedIdentityKey:
      record.verifiedIdentityKey === null ? null : asEd25519PublicKey(record.verifiedIdentityKey),
  };
}

/**
 * Reads and validates one session record inside a transaction.
 *
 * @param store - The `sessions` store of a live transaction.
 * @param namespace - Namespace of the owner.
 * @param peer - Validated pseudo of the correspondent.
 * @returns The validated record, or `null` when there is no session.
 * @throws {KeystoreError} `CORRUPT_RECORD` when the stored record is malformed.
 */
async function readSessionRecord(
  store: IDBObjectStore,
  namespace: string,
  peer: string,
): Promise<SessionRecord | null> {
  const stored: unknown = await requestToPromise(store.get([namespace, peer]));
  if (stored === undefined) return null;
  return parseRecord(sessionRecordSchema, stored, 'CORRUPT_RECORD', `session with "${peer}"`);
}

/**
 * Writes a session inside a caller-provided transaction, replacing the
 * previous one for the same correspondent.
 *
 * The verification status survives only when the session was verified for
 * the same identity key; a different key resets it to `unverified` while
 * `verifiedIdentityKey` keeps the key that had been verified.
 *
 * @param transaction - Live `readwrite` transaction that includes the `sessions` store.
 * @param namespace - Namespace of the owner.
 * @param session - Session to store.
 * @throws {KeystoreError} `INVALID_INPUT` when a field has the wrong type or
 *   size; `CORRUPT_RECORD` when the session being replaced is malformed.
 */
export async function writeSession(
  transaction: IDBTransaction,
  namespace: string,
  session: SessionSnapshot,
): Promise<void> {
  const peer = parsePeer(session.peer);
  const store = transaction.objectStore(SESSIONS_STORE);
  const previous = await readSessionRecord(store, namespace, peer);
  const stillVerified =
    previous?.verification === 'verified' &&
    constantTimeEqual(previous.peerIdentityKey, session.peerIdentityKey);

  const record = parseRecord(
    sessionRecordSchema,
    {
      namespace,
      peer,
      state: session.state,
      peerIdentityKey: session.peerIdentityKey,
      associatedData: session.associatedData,
      verification: stillVerified ? 'verified' : 'unverified',
      verifiedIdentityKey: previous?.verifiedIdentityKey ?? null,
    },
    'INVALID_INPUT',
    `session with "${peer}"`,
  );
  await requestToPromise(store.put(record));
}

/**
 * Saves the session with a correspondent, replacing the previous one.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the session.
 * @param session - Serialized state, correspondent identity key and associated data.
 * @throws {KeystoreError} `INVALID_INPUT` when a field has the wrong type or
 *   size; `CORRUPT_RECORD` when the session being replaced is malformed.
 * @remarks Writes secret session state to IndexedDB. Resets the verification
 *   status to `unverified` when the correspondent's identity key differs from
 *   the verified one.
 */
export async function saveSession(
  database: KeystoreDatabase,
  identity: TabIdentity,
  session: SessionSnapshot,
): Promise<void> {
  const namespace = namespaceOf(identity);
  await runTransaction(
    database,
    SESSIONS_STORE,
    'readwrite',
    'Cannot save the session',
    (transaction) => writeSession(transaction, namespace, session),
  );
}

/**
 * Loads the session with a correspondent.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the session.
 * @param peer - Pseudo of the correspondent.
 * @returns The session, or `null` when none was saved.
 * @throws {KeystoreError} `CORRUPT_RECORD` when the stored record is
 *   malformed; `INVALID_INPUT` when the pseudo is malformed.
 */
export async function loadSession(
  database: KeystoreDatabase,
  identity: TabIdentity,
  peer: string,
): Promise<StoredSession | null> {
  const namespace = namespaceOf(identity);
  const validPeer = parsePeer(peer);
  const record = await runTransaction(
    database,
    SESSIONS_STORE,
    'readonly',
    'Cannot load the session',
    (transaction) =>
      readSessionRecord(transaction.objectStore(SESSIONS_STORE), namespace, validPeer),
  );
  return record === null ? null : toStoredSession(record);
}

/**
 * Lists the correspondents this identity has a session with, so a reloaded
 * tab can restore its conversations before the relay says who is in the room.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the sessions.
 * @returns The pseudo of every correspondent with a stored session, in
 *   alphabetical order; empty when there is none. Sessions of other
 *   identities are never listed.
 * @throws {KeystoreError} `CORRUPT_RECORD` when a stored session is malformed.
 */
export async function listSessionPeers(
  database: KeystoreDatabase,
  identity: TabIdentity,
): Promise<string[]> {
  const namespace = namespaceOf(identity);
  const stored: unknown[] = await runTransaction(
    database,
    SESSIONS_STORE,
    'readonly',
    'Cannot list the sessions',
    (transaction) =>
      requestToPromise(
        transaction.objectStore(SESSIONS_STORE).index(NAMESPACE_INDEX).getAll(namespace),
      ),
  );
  return stored
    .map((value) => parseRecord(sessionRecordSchema, value, 'CORRUPT_RECORD', 'session').peer)
    .sort();
}

/**
 * Records that the visitor verified the correspondent's identity key.
 *
 * The caller passes the key whose safety number was compared, so a key that
 * changed in the meantime is never marked verified by mistake.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the session.
 * @param peer - Pseudo of the correspondent.
 * @param verifiedIdentityKey - Identity key the visitor actually verified.
 * @returns `verified` when the status was recorded; `identity-key-mismatch`
 *   when the session now holds another identity key (nothing is written);
 *   `no-session` when there is no session with this correspondent.
 * @throws {KeystoreError} `CORRUPT_RECORD` when the stored record is
 *   malformed; `INVALID_INPUT` when the pseudo is malformed.
 * @remarks Updates the session record in IndexedDB.
 */
export async function markSessionVerified(
  database: KeystoreDatabase,
  identity: TabIdentity,
  peer: string,
  verifiedIdentityKey: Ed25519PublicKey,
): Promise<VerificationOutcome> {
  const namespace = namespaceOf(identity);
  const validPeer = parsePeer(peer);
  return runTransaction(
    database,
    SESSIONS_STORE,
    'readwrite',
    'Cannot record the verification',
    async (transaction) => {
      const store = transaction.objectStore(SESSIONS_STORE);
      const record = await readSessionRecord(store, namespace, validPeer);
      if (record === null) return 'no-session';
      if (!constantTimeEqual(record.peerIdentityKey, verifiedIdentityKey)) {
        return 'identity-key-mismatch';
      }
      await requestToPromise(
        store.put({
          ...record,
          verification: 'verified',
          verifiedIdentityKey: record.peerIdentityKey,
        } satisfies SessionRecord),
      );
      return 'verified';
    },
  );
}

/**
 * Withdraws the verification of a correspondent: the status returns to
 * `unverified` and the verified key is forgotten.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the session.
 * @param peer - Pseudo of the correspondent.
 * @returns True when the session exists (now unverified); false when there
 *   is no session with this correspondent.
 * @throws {KeystoreError} `CORRUPT_RECORD` when the stored record is
 *   malformed; `INVALID_INPUT` when the pseudo is malformed.
 * @remarks Updates the session record in IndexedDB.
 */
export async function clearSessionVerification(
  database: KeystoreDatabase,
  identity: TabIdentity,
  peer: string,
): Promise<boolean> {
  const namespace = namespaceOf(identity);
  const validPeer = parsePeer(peer);
  return runTransaction(
    database,
    SESSIONS_STORE,
    'readwrite',
    'Cannot withdraw the verification',
    async (transaction) => {
      const store = transaction.objectStore(SESSIONS_STORE);
      const record = await readSessionRecord(store, namespace, validPeer);
      if (record === null) return false;
      await requestToPromise(
        store.put({
          ...record,
          verification: 'unverified',
          verifiedIdentityKey: null,
        } satisfies SessionRecord),
      );
      return true;
    },
  );
}
