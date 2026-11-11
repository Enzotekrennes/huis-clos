/**
 * Wire form of the relay's rows for the server view.
 *
 * Exposes the row shapes read from the room database and the two pure
 * functions that turn a `participants` row and an `envelopes` row into what
 * `serverview.snapshot` and `serverview.event` frames carry. The snapshot and
 * the events go through the same functions, so both describe a row the same
 * way. Nothing here reads the database, decodes a payload or sends a frame.
 */
import type { ServerViewEnvelope, ServerViewParticipant } from '../src/shared/frames.ts';
import { SERVER_VIEW_PAYLOAD_PREVIEW_CHARS } from '../src/shared/limits.ts';

/** Columns of `participants` shown by the server view. */
export interface ServerViewParticipantRow extends Record<string, SqlStorageValue> {
  pseudo: string;
  role: string;
  identity_key: string;
  signed_prekey_id: number;
  signed_prekey: string;
  signed_prekey_signature: string;
  registered_at: number;
}

/** Columns of `envelopes` shown by the server view. */
export interface ServerViewEnvelopeRow {
  id: string;
  sender: string;
  recipient: string;
  /** Opaque payload, base64url, as stored. */
  payload: string;
  received_at: number;
}

/**
 * Describes a stored participant for the server view.
 *
 * @param row - Row of `participants`.
 * @param oneTimePrekeyIds - Identifiers of the participant's rows in
 *   `one_time_prekeys`, in serving order.
 * @returns The participant in wire form: public keys, signature, identifiers.
 */
export function toServerViewParticipant(
  row: ServerViewParticipantRow,
  oneTimePrekeyIds: number[],
): ServerViewParticipant {
  return {
    pseudo: row.pseudo,
    // The column only holds these two values (CHECK constraint).
    role: row.role === 'intruder' ? 'intruder' : 'member',
    identityKey: row.identity_key,
    signedPrekey: {
      id: row.signed_prekey_id,
      publicKey: row.signed_prekey,
      signature: row.signed_prekey_signature,
    },
    oneTimePrekeyCount: oneTimePrekeyIds.length,
    oneTimePrekeyIds,
    registeredAt: row.registered_at,
  };
}

/**
 * Describes a stored envelope for the server view.
 *
 * The payload is never decoded: its size is derived from the length of its
 * base64url text, and only its first `SERVER_VIEW_PAYLOAD_PREVIEW_CHARS`
 * characters are kept, so a frame listing envelopes stays bounded.
 *
 * @param row - Row of `envelopes`.
 * @returns The envelope in wire form.
 */
export function toServerViewEnvelope(row: ServerViewEnvelopeRow): ServerViewEnvelope {
  return {
    id: row.id,
    sender: row.sender,
    recipient: row.recipient,
    // Unpadded base64url: every 4 characters hold 3 bytes.
    payloadBytes: Math.floor((row.payload.length * 3) / 4),
    receivedAt: row.received_at,
    payloadPreview: row.payload.slice(0, SERVER_VIEW_PAYLOAD_PREVIEW_CHARS),
    payloadTruncated: row.payload.length > SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
  };
}
