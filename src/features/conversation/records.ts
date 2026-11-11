/**
 * What the conversation engine writes to the key store, and how it reads it
 * back: the session record (Double Ratchet state plus what the engine needs
 * to route initial messages) and the message record (text, delivery state and
 * the public part of the trace).
 *
 * Both formats are versioned and validated strictly on the way out, since a
 * reloaded tab trusts nothing it did not check. The key store itself treats
 * the session state and the public trace as opaque. Nothing here opens a
 * transaction.
 */
import { z } from 'zod';

import {
  deserializeState,
  serializeState,
  type RatchetState,
} from '../../protocol/double-ratchet/index.ts';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  type Ed25519PublicKey,
} from '../../protocol/primitives/index.ts';
import type { InitialHeader } from '../../protocol/x3dh/index.ts';
import type { SessionSnapshot, StoredMessage, StoredSession } from '../keystore/index.ts';
import { ConversationError } from './errors.ts';
import { decodeInitialHeader, encodeInitialHeader } from './payload.ts';
import { toPublicMessageTrace, type MessageTrace } from './trace.ts';
import type { ConversationMessage, MessageStatus, RejectionReason } from './types.ts';

/** Version of the session record format. */
const SESSION_RECORD_VERSION = 1;

/** Version of the message record format (the `publicTrace` field of the key store). */
const MESSAGE_RECORD_VERSION = 1;

/** A session as the engine works with it. Contains secret keys. */
export interface EngineSession {
  /** Which side ran the X3DH initiator: `initiator` is the local identity. */
  readonly role: 'initiator' | 'responder';
  /**
   * X3DH initial header that opened the session: the one sent (initiator) or
   * the one received (responder). It identifies the session among the
   * initial messages of a correspondent.
   */
  readonly initialHeader: InitialHeader;
  /**
   * Whether a message of the correspondent was decrypted in this session.
   * Until then, an initiator attaches the initial header to every envelope.
   */
  readonly peerHasReplied: boolean;
  /** Timestamp of the first message of the session, in Unix milliseconds. */
  readonly establishedAt: number;
  /** Double Ratchet state. */
  readonly ratchet: RatchetState;
  /** Ed25519 identity public key of the correspondent. */
  readonly peerIdentityKey: Ed25519PublicKey;
  /** Associated data of the session, as computed by X3DH. */
  readonly associatedData: Uint8Array;
}

/** JSON shape of the session state handed to the key store as opaque bytes. */
const sessionRecordSchema = z.strictObject({
  version: z.literal(SESSION_RECORD_VERSION),
  role: z.enum(['initiator', 'responder']),
  /** Encoded X3DH initial header, base64url. */
  initialHeader: z.string(),
  peerHasReplied: z.boolean(),
  establishedAt: z.int().min(0),
  /** Output of the Double Ratchet `serializeState`. */
  ratchet: z.string(),
});

/** Every reason a received envelope can be rejected for; mirrors `RejectionReason`. */
const REJECTION_REASONS = [
  'INVALID_PAYLOAD',
  'NO_SESSION',
  'SESSION_SUPERSEDED',
  'INVALID_PLAINTEXT',
  'INVALID_INPUT',
  'INVALID_PREKEY_SIGNATURE',
  'INVALID_PUBLIC_KEY',
  'UNKNOWN_SIGNED_PREKEY',
  'UNKNOWN_ONE_TIME_PREKEY',
  'INVALID_HEADER',
  'AUTHENTICATION_FAILED',
  'TOO_MANY_SKIPPED_MESSAGES',
  'DUPLICATE_MESSAGE',
  'SENDING_CHAIN_NOT_READY',
  'CHAIN_EXHAUSTED',
  'INVALID_RATCHET_KEY',
  'INVALID_STATE',
] as const satisfies readonly RejectionReason[];

/** A persisted trace value: public bytes, or a secret whose bytes were removed. */
const publicTraceValueSchema = z
  .strictObject({
    label: z.string(),
    role: z.enum(['input', 'output', 'value']),
    hex: z.string().nullable(),
    secret: z.boolean(),
  })
  .refine((value) => !value.secret || value.hex === null, {
    error: 'A persisted trace must not hold a secret value',
  });

/** A persisted operation trace. */
const publicOperationTraceSchema = z.strictObject({
  operation: z.enum(['x3dh-initiator', 'x3dh-recipient', 'ratchet-encrypt', 'ratchet-decrypt']),
  secretsErased: z.literal(true),
  steps: z.array(
    z.strictObject({
      protocol: z.enum(['x3dh', 'double-ratchet']),
      kind: z.string(),
      values: z.array(publicTraceValueSchema),
      details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    }),
  ),
});

/** Shape of the `publicTrace` field the engine stores with each message. */
const messageRecordSchema = z.strictObject({
  version: z.literal(MESSAGE_RECORD_VERSION),
  /** Set for a rejected envelope only. */
  rejection: z.enum(REJECTION_REASONS).nullable(),
  trace: z.strictObject({
    payload: z.string().nullable(),
    keyAgreement: publicOperationTraceSchema.nullable(),
    ratchet: publicOperationTraceSchema.nullable(),
    secretsErased: z.literal(true),
  }),
});

/**
 * Builds the error of a local record the engine cannot read back.
 *
 * @param subject - Which record, e.g. `session with "Bob"`.
 * @param cause - Underlying error, when there is one.
 * @returns The typed error.
 */
function corruptRecord(subject: string, cause?: unknown): ConversationError {
  return new ConversationError(
    'CORRUPT_LOCAL_DATA',
    `The stored ${subject} does not have the expected format. Leave the room to erase the local data of this identity, then join again.`,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * Serializes a session for the key store.
 *
 * @param peer - Pseudo of the correspondent.
 * @param session - Session to store.
 * @returns The snapshot to pass to the key store; its `state` is the UTF-8
 *   encoding of a versioned JSON document that embeds the Double Ratchet state.
 * @remarks The result contains secret keys.
 */
export function toSessionSnapshot(peer: string, session: EngineSession): SessionSnapshot {
  const record: z.infer<typeof sessionRecordSchema> = {
    version: SESSION_RECORD_VERSION,
    role: session.role,
    initialHeader: bytesToBase64Url(encodeInitialHeader(session.initialHeader)),
    peerHasReplied: session.peerHasReplied,
    establishedAt: session.establishedAt,
    ratchet: serializeState(session.ratchet),
  };
  return {
    peer,
    state: new TextEncoder().encode(JSON.stringify(record)),
    peerIdentityKey: session.peerIdentityKey,
    associatedData: session.associatedData,
  };
}

/**
 * Rebuilds a session from what the key store returned.
 *
 * @param stored - Session record of the key store.
 * @returns The session, with its Double Ratchet state deserialized.
 * @throws {ConversationError} `CORRUPT_LOCAL_DATA` when the state is not the
 *   document `toSessionSnapshot` writes, or embeds an invalid ratchet state.
 */
export function fromStoredSession(stored: StoredSession): EngineSession {
  const subject = `session with "${stored.peer}"`;
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stored.state));
  } catch (cause) {
    throw corruptRecord(subject, cause);
  }
  const parsed = sessionRecordSchema.safeParse(json);
  if (!parsed.success) {
    throw corruptRecord(subject);
  }
  try {
    return {
      role: parsed.data.role,
      initialHeader: decodeInitialHeader(base64UrlToBytes(parsed.data.initialHeader)),
      peerHasReplied: parsed.data.peerHasReplied,
      establishedAt: parsed.data.establishedAt,
      ratchet: deserializeState(parsed.data.ratchet),
      peerIdentityKey: stored.peerIdentityKey,
      associatedData: stored.associatedData,
    };
  } catch (cause) {
    throw corruptRecord(subject, cause);
  }
}

/**
 * Reads the serialized Double Ratchet state out of a session, in the form
 * `deserializeState` accepts.
 *
 * @param session - Session to read.
 * @returns The JSON text of the ratchet state.
 * @remarks The result contains secret keys.
 */
export function serializedRatchetState(session: EngineSession): string {
  return serializeState(session.ratchet);
}

/** Delivery state the key store keeps for each engine status. */
const DELIVERY_BY_STATUS: Readonly<Record<MessageStatus, StoredMessage['delivery']>> = {
  pending: 'pending',
  // A held envelope is released by a reload: the mode is not persisted.
  held: 'pending',
  sent: 'sent',
  failed: 'failed',
  received: 'received',
  // Stored as a received message that failed; `rejection` tells them apart.
  rejected: 'failed',
};

/**
 * Converts a message to the record the key store persists. Only the public
 * part of the trace is kept: every secret value is removed here.
 *
 * @param message - Message as held in memory, with its full trace.
 * @returns The record to store. A rejected envelope is stored with an empty
 *   text; a `held` message is stored as `pending`.
 */
export function toStoredMessage(message: ConversationMessage): StoredMessage {
  // Typed against the persisted list, so a new rejection reason cannot be
  // forgotten there.
  const rejection: (typeof REJECTION_REASONS)[number] | null = message.rejection;
  // Parsing on the way in is the last guard: a trace that still held a
  // secret value would be refused here, before reaching IndexedDB.
  const record = messageRecordSchema.parse({
    version: MESSAGE_RECORD_VERSION,
    rejection,
    trace: toPublicMessageTrace(message.trace),
  });
  return {
    id: message.id,
    peer: message.peer,
    direction: message.direction,
    text: message.text ?? '',
    timestamp: message.timestamp,
    delivery: DELIVERY_BY_STATUS[message.status],
    publicTrace: record,
  };
}

/**
 * Rebuilds a message from the key store. Its trace is the public one, with
 * `secretsErased: true`: the secrets were never written.
 *
 * @param stored - Message record of the key store.
 * @returns The message. A failed sent message has the failure `unknown`,
 *   since the reason is not persisted.
 * @throws {ConversationError} `CORRUPT_LOCAL_DATA` when the public trace is
 *   not the record `toStoredMessage` writes, or direction and state do not
 *   fit together.
 */
export function fromStoredMessage(stored: StoredMessage): ConversationMessage {
  const parsed = messageRecordSchema.safeParse(stored.publicTrace);
  if (!parsed.success) {
    throw corruptRecord(`message "${stored.id}"`);
  }
  const trace: MessageTrace = parsed.data.trace;
  const { rejection } = parsed.data;
  const base = {
    id: stored.id,
    peer: stored.peer,
    direction: stored.direction,
    timestamp: stored.timestamp,
    trace,
  };
  if (rejection !== null) {
    if (stored.direction !== 'received' || stored.delivery !== 'failed') {
      throw corruptRecord(`message "${stored.id}"`);
    }
    return { ...base, status: 'rejected', text: null, rejection, failure: null };
  }
  if (stored.direction === 'received') {
    if (stored.delivery !== 'received') {
      throw corruptRecord(`message "${stored.id}"`);
    }
    return { ...base, status: 'received', text: stored.text, rejection: null, failure: null };
  }
  if (stored.delivery === 'received') {
    throw corruptRecord(`message "${stored.id}"`);
  }
  return {
    ...base,
    status: stored.delivery,
    text: stored.text,
    rejection: null,
    failure: stored.delivery === 'failed' ? { kind: 'unknown' } : null,
  };
}
