/**
 * The `messages` store: the local plaintext history of each conversation,
 * and the atomic write of a message together with the session state that
 * produced it.
 *
 * Exposes saving with deduplication, ordered listing, delivery updates,
 * `saveSessionWithMessage` and the bound on message timestamps. Plaintext
 * stays in IndexedDB and is never sent or logged. Nothing is encrypted or
 * decrypted here.
 */
import { z } from 'zod';

import type { PrekeyId } from '../../protocol/x3dh/index.ts';
import {
  CONVERSATION_INDEX,
  ENVELOPE_INDEX,
  IDENTITY_STORE,
  MESSAGES_STORE,
  SESSIONS_STORE,
  requestToPromise,
  runTransaction,
  type KeystoreDatabase,
} from './database.ts';
import { KeystoreError } from './errors.ts';
import { removeOneTimePrekey } from './identity-store.ts';
import { namespaceOf, namespaceSchema, parsePeer, parseRecord, peerSchema } from './records.ts';
import { writeSession, type SessionSnapshot } from './session-store.ts';
import type { TabIdentity } from './tab-identity.ts';

/**
 * Longest message identifier accepted, in characters: the size limit of the
 * client-chosen envelope identifiers, which also fits a relay UUID (36).
 */
export const MESSAGE_ID_MAX_LENGTH = 64;

/**
 * Latest timestamp a message may carry, in Unix milliseconds: the largest
 * time value of an ECMAScript `Date`, 100 000 000 days after the epoch
 * (ECMA-262, "Time Values and Time Range"), in the year 275760. Beyond it
 * `new Date(timestamp)` is an invalid date, and formatting it throws.
 *
 * The store refuses to write a later timestamp. A record written before this
 * bound existed may hold one: it is read back with its timestamp brought
 * down to the bound instead of being reported corrupt, so that one such
 * message can neither make its conversation unreadable nor reach the
 * interface as an invalid date. The stored value is corrected the next time
 * the record is rewritten.
 */
export const MAX_MESSAGE_TIMESTAMP_MS = 8_640_000_000_000_000;

/** Whether the local identity wrote the message or received it. */
export type MessageDirection = 'sent' | 'received';

/**
 * Delivery state of a message.
 *
 * - `pending`: written locally, not yet accepted by the relay.
 * - `sent`: accepted by the relay.
 * - `failed`: refused by the relay or never sent.
 * - `received`: an incoming message, decrypted locally.
 */
export type MessageDeliveryState = 'pending' | 'sent' | 'failed' | 'received';

/** One message of the local history. */
export interface StoredMessage {
  /**
   * Identifier of the message, 1 to 64 characters: the relay's envelope
   * identifier for a received message, the client-chosen identifier for a
   * sent one. Unique per identity and direction; a second message with the
   * same identifier and direction is ignored.
   */
  readonly id: string;
  /** Pseudo of the correspondent. */
  readonly peer: string;
  /** Sent or received. */
  readonly direction: MessageDirection;
  /** Plaintext of the message. Never leaves the browser. */
  readonly text: string;
  /**
   * When the message was sent or received, in Unix milliseconds, from 0 to
   * `MAX_MESSAGE_TIMESTAMP_MS`; orders the history.
   */
  readonly timestamp: number;
  /** Delivery state. */
  readonly delivery: MessageDeliveryState;
  /**
   * Public part of the educational trace of this message, opaque to the
   * store and returned as stored. It must be structured-cloneable.
   *
   * Contract: the caller puts here only values the relay could also see
   * (header, ciphertext, step identifiers). It must never contain a secret
   * of the trace: no private or ephemeral key, Diffie-Hellman output, shared
   * secret, root key, chain key or message key. Persisting one would defeat
   * forward secrecy, since a later copy of the database would decrypt past
   * messages. The store cannot check this.
   */
  readonly publicTrace: unknown;
}

/** A message record before the store assigns its sequence number. */
const messageInputSchema = z.object({
  namespace: namespaceSchema,
  peer: peerSchema,
  id: z.string().min(1).max(MESSAGE_ID_MAX_LENGTH),
  direction: z.enum(['sent', 'received']),
  text: z.string(),
  timestamp: z.int().min(0).max(MAX_MESSAGE_TIMESTAMP_MS),
  delivery: z.enum(['pending', 'sent', 'failed', 'received']),
  publicTrace: z.unknown(),
});

/**
 * Record of the `messages` store; `sequence` is the generated insertion rank.
 * Unlike a new message, a stored record is not refused for a timestamp past
 * `MAX_MESSAGE_TIMESTAMP_MS`: the timestamp is brought down to the bound (see
 * the constant for why).
 */
const messageRecordSchema = messageInputSchema.extend({
  sequence: z.int(),
  timestamp: z
    .int()
    .min(0)
    .transform((timestamp) => Math.min(timestamp, MAX_MESSAGE_TIMESTAMP_MS)),
});

type MessageInput = z.infer<typeof messageInputSchema>;
type MessageRecord = z.infer<typeof messageRecordSchema>;

/**
 * Validates a message given by the caller and files it under a namespace.
 *
 * @param namespace - Namespace of the owner.
 * @param message - Message to store.
 * @returns The record to insert, without sequence number.
 * @throws {KeystoreError} `INVALID_INPUT` when a field has the wrong type or format.
 */
function toMessageInput(namespace: string, message: StoredMessage): MessageInput {
  return parseRecord(
    messageInputSchema,
    {
      namespace,
      peer: message.peer,
      id: message.id,
      direction: message.direction,
      text: message.text,
      timestamp: message.timestamp,
      delivery: message.delivery,
      publicTrace: message.publicTrace,
    },
    'INVALID_INPUT',
    'message',
  );
}

/**
 * Rebuilds a message from its validated record.
 *
 * @param record - Stored record, already checked against the schema.
 * @returns The message, without storage-only fields.
 */
function toStoredMessage(record: MessageRecord): StoredMessage {
  return {
    id: record.id,
    peer: record.peer,
    direction: record.direction,
    text: record.text,
    timestamp: record.timestamp,
    delivery: record.delivery,
    publicTrace: record.publicTrace,
  };
}

/**
 * Tells whether a message with the same identifier and direction is already
 * in the history of this namespace.
 *
 * @param store - The `messages` store of a live transaction.
 * @param input - Validated message about to be inserted.
 * @returns True when the message is a duplicate.
 */
async function isDuplicate(store: IDBObjectStore, input: MessageInput): Promise<boolean> {
  const key = await requestToPromise(
    store.index(ENVELOPE_INDEX).getKey([input.namespace, input.direction, input.id]),
  );
  return key !== undefined;
}

/**
 * Adds a message to the local history, unless it is already there.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the history.
 * @param message - Message to store; see `StoredMessage.publicTrace` for
 *   what the public trace may contain.
 * @returns True when the message was stored; false when a message with the
 *   same identifier and direction already exists (nothing is changed).
 * @throws {KeystoreError} `INVALID_INPUT` when a field has the wrong type or
 *   format, the timestamp is past `MAX_MESSAGE_TIMESTAMP_MS`, or the public
 *   trace cannot be structured-cloned; `QUOTA_EXCEEDED` when the browser has
 *   no space left.
 * @remarks Writes plaintext to IndexedDB.
 */
export async function saveMessage(
  database: KeystoreDatabase,
  identity: TabIdentity,
  message: StoredMessage,
): Promise<boolean> {
  const input = toMessageInput(namespaceOf(identity), message);
  return runTransaction(
    database,
    MESSAGES_STORE,
    'readwrite',
    'Cannot save the message',
    async (transaction) => {
      const store = transaction.objectStore(MESSAGES_STORE);
      if (await isDuplicate(store, input)) return false;
      await requestToPromise(store.add(input));
      return true;
    },
  );
}

/**
 * Saves the new session state and the message it produced in one
 * transaction: either both are stored or neither is. A decrypted message is
 * therefore never recorded without the state that advanced, and the state
 * never advances without its message.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the session and the history.
 * @param session - Session state after the message was encrypted or decrypted.
 * @param message - The message; its `peer` must be the session's `peer`.
 * @param consumedOneTimePrekeyId - Identifier of the one-time prekey this
 *   message consumed by opening the session, when there is one. The private
 *   key is deleted in the same transaction, so it is gone exactly when the
 *   session it served is stored. A key that is no longer in stock is ignored.
 * @returns True when both were stored; false when the message is a duplicate,
 *   in which case nothing is written, the session included, and no key is
 *   deleted.
 * @throws {KeystoreError} `INVALID_INPUT` when a field is malformed, the
 *   timestamp is past `MAX_MESSAGE_TIMESTAMP_MS`, the two correspondents
 *   differ or the public trace cannot be structured-cloned;
 *   `CORRUPT_RECORD` when the session being replaced is malformed;
 *   `QUOTA_EXCEEDED` when the browser has no space left. Nothing is written
 *   in any of these cases.
 * @remarks Writes secret session state and plaintext to IndexedDB, and
 *   deletes the consumed one-time prekey when one is named. Applies the same
 *   verification rule as `saveSession`.
 */
export async function saveSessionWithMessage(
  database: KeystoreDatabase,
  identity: TabIdentity,
  session: SessionSnapshot,
  message: StoredMessage,
  consumedOneTimePrekeyId?: PrekeyId,
): Promise<boolean> {
  const namespace = namespaceOf(identity);
  const input = toMessageInput(namespace, message);
  if (session.peer !== input.peer) {
    throw new KeystoreError(
      'INVALID_INPUT',
      'Cannot save the session and its message: they name two different correspondents. Pass the session of the conversation the message belongs to.',
    );
  }
  return runTransaction(
    database,
    [IDENTITY_STORE, SESSIONS_STORE, MESSAGES_STORE],
    'readwrite',
    'Cannot save the session and its message',
    async (transaction) => {
      const store = transaction.objectStore(MESSAGES_STORE);
      if (await isDuplicate(store, input)) return false;
      await writeSession(transaction, namespace, session);
      if (consumedOneTimePrekeyId !== undefined) {
        await removeOneTimePrekey(transaction, namespace, consumedOneTimePrekeyId);
      }
      await requestToPromise(store.add(input));
      return true;
    },
  );
}

/**
 * Lists the history of one conversation, oldest first.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the history.
 * @param peer - Pseudo of the correspondent.
 * @returns Every message exchanged with this correspondent, ordered by
 *   timestamp; messages with the same timestamp keep the order in which they
 *   were stored. Empty when there is none. A timestamp stored past
 *   `MAX_MESSAGE_TIMESTAMP_MS` is returned as that bound, so every timestamp
 *   returned is a valid date.
 * @throws {KeystoreError} `CORRUPT_RECORD` when a stored message is
 *   malformed; `INVALID_INPUT` when the pseudo is malformed.
 */
export async function listMessages(
  database: KeystoreDatabase,
  identity: TabIdentity,
  peer: string,
): Promise<StoredMessage[]> {
  const namespace = namespaceOf(identity);
  const validPeer = parsePeer(peer);
  const stored: unknown[] = await runTransaction(
    database,
    MESSAGES_STORE,
    'readonly',
    'Cannot list the messages',
    (transaction) =>
      requestToPromise(
        transaction
          .objectStore(MESSAGES_STORE)
          .index(CONVERSATION_INDEX)
          .getAll([namespace, validPeer]),
      ),
  );
  return stored
    .map((value) =>
      parseRecord(messageRecordSchema, value, 'CORRUPT_RECORD', `message with "${validPeer}"`),
    )
    .sort((left, right) => left.timestamp - right.timestamp || left.sequence - right.sequence)
    .map(toStoredMessage);
}

/**
 * Changes the delivery state of a stored message, e.g. from `pending` to
 * `sent` once the relay accepted it.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo that own the history.
 * @param direction - Direction of the message, part of its identity.
 * @param id - Identifier of the message.
 * @param delivery - New delivery state.
 * @returns True when the message was found and updated; false when no such
 *   message exists.
 * @throws {KeystoreError} `CORRUPT_RECORD` when the stored message is
 *   malformed; `INVALID_INPUT` when the new state is not a delivery state.
 * @remarks Updates the message record in IndexedDB. A timestamp stored past
 *   `MAX_MESSAGE_TIMESTAMP_MS` is written back as that bound.
 */
export async function updateMessageDelivery(
  database: KeystoreDatabase,
  identity: TabIdentity,
  direction: MessageDirection,
  id: string,
  delivery: MessageDeliveryState,
): Promise<boolean> {
  const namespace = namespaceOf(identity);
  return runTransaction(
    database,
    MESSAGES_STORE,
    'readwrite',
    'Cannot update the delivery state of the message',
    async (transaction) => {
      const store = transaction.objectStore(MESSAGES_STORE);
      const stored: unknown = await requestToPromise(
        store.index(ENVELOPE_INDEX).get([namespace, direction, id]),
      );
      if (stored === undefined) return false;
      const record = parseRecord(messageRecordSchema, stored, 'CORRUPT_RECORD', `message "${id}"`);
      const updated = parseRecord(
        messageRecordSchema,
        { ...record, delivery },
        'INVALID_INPUT',
        `message "${id}"`,
      );
      await requestToPromise(store.put(updated));
      return true;
    },
  );
}
