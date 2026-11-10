/**
 * Zod schemas and inferred types of every JSON frame exchanged over the room
 * WebSocket, shared by the client and the relay.
 *
 * Exposes one schema per frame, the two unions `clientFrameSchema`
 * (client to relay) and `relayFrameSchema` (relay to client), the stable
 * error codes, and the matching TypeScript types. Binary fields travel as
 * unpadded base64url text. The relay only ever sees public keys, signatures
 * and opaque payloads: no schema here carries a private key or a plaintext.
 *
 * Client frames are strict (an unknown field is rejected) because the relay
 * validates untrusted input. Relay frames tolerate unknown fields so the
 * relay can grow without breaking an older client.
 */
import { z } from 'zod';

import { decodeBase64Url } from './base64url.ts';
import {
  CHALLENGE_NONCE_BYTES,
  CLIENT_ENVELOPE_ID_PATTERN,
  MAX_FRAME_BYTES,
  MAX_ONE_TIME_PREKEYS_PER_FRAME,
  MAX_PREKEY_ID,
  PSEUDO_PATTERN,
  PUBLIC_KEY_BYTES,
  ROOM_ID_PATTERN,
  SIGNATURE_BYTES,
} from './limits.ts';

/**
 * Builds the schema of a fixed-length binary field in canonical base64url.
 *
 * @param byteLength - Exact number of bytes the text must decode to.
 * @returns A string schema that rejects any other length or encoding.
 */
function base64UrlBytes(byteLength: number): z.ZodString {
  return z
    .string()
    .max(Math.ceil((byteLength * 4) / 3))
    .refine((text) => decodeBase64Url(text)?.length === byteLength, {
      error: `Expected ${String(byteLength)} bytes in unpadded base64url`,
    });
}

/** Room identifier: 128 random bits in base64url. */
export const roomIdSchema = z.string().regex(ROOM_ID_PATTERN);

/** Ephemeral pseudo of a participant, unique within a room. */
export const pseudoSchema = z.string().regex(PSEUDO_PATTERN);

/** Ed25519 or X25519 public key, base64url. */
export const publicKeySchema = base64UrlBytes(PUBLIC_KEY_BYTES);

/** Ed25519 signature, base64url. */
export const signatureSchema = base64UrlBytes(SIGNATURE_BYTES);

/** Identifier of a prekey, chosen by its owner: unsigned 32-bit integer. */
export const prekeyIdSchema = z.int().min(0).max(MAX_PREKEY_ID);

/**
 * Opaque envelope payload (message header and ciphertext), base64url. The
 * relay stores and forwards it without decoding it; its size is bounded by
 * the frame size limit.
 */
export const payloadSchema = z
  .string()
  .min(1)
  .max(MAX_FRAME_BYTES)
  .regex(/^[A-Za-z0-9_-]+$/);

/** Client-chosen identifier of an outgoing envelope, for deduplication. */
export const clientEnvelopeIdSchema = z.string().regex(CLIENT_ENVELOPE_ID_PATTERN);

/** Relay-assigned identifier of a stored envelope. */
export const envelopeIdSchema = z.uuid();

/** Signed prekey: X25519 public key signed by the Ed25519 identity key. */
export const signedPrekeySchema = z.strictObject({
  id: prekeyIdSchema,
  publicKey: publicKeySchema,
  signature: signatureSchema,
});

/** One-time prekey: X25519 public key served to a single correspondent. */
export const oneTimePrekeySchema = z.strictObject({
  id: prekeyIdSchema,
  publicKey: publicKeySchema,
});

/** Batch of one-time prekeys; may be empty. */
export const oneTimePrekeyBatchSchema = z
  .array(oneTimePrekeySchema)
  .max(MAX_ONE_TIME_PREKEYS_PER_FRAME);

// --- Client to relay -------------------------------------------------------

/**
 * Asks whether a pseudo is already registered in the room, before
 * authentication, so the client knows whether to `register` or to `auth`.
 */
export const helloFrameSchema = z.strictObject({
  type: z.literal('hello'),
  pseudo: pseudoSchema,
});

/**
 * Registers a pseudo with its public key bundle. `challengeSignature` signs
 * the challenge message (see `encodeChallengeMessage`) with the identity key.
 */
export const registerFrameSchema = z.strictObject({
  type: z.literal('register'),
  pseudo: pseudoSchema,
  identityKey: publicKeySchema,
  signedPrekey: signedPrekeySchema,
  oneTimePrekeys: oneTimePrekeyBatchSchema,
  challengeSignature: signatureSchema,
});

/** Authenticates a reconnection of an already registered pseudo. */
export const authFrameSchema = z.strictObject({
  type: z.literal('auth'),
  pseudo: pseudoSchema,
  challengeSignature: signatureSchema,
});

/** Adds one-time prekeys to the sender's own stock. */
export const prekeysAddFrameSchema = z.strictObject({
  type: z.literal('prekeys.add'),
  oneTimePrekeys: oneTimePrekeyBatchSchema.min(1),
});

/** Requests the public key bundle of a participant, to open a session. */
export const bundleRequestFrameSchema = z.strictObject({
  type: z.literal('bundle.request'),
  pseudo: pseudoSchema,
});

/** Sends an opaque envelope to a participant of the room. */
export const envelopeSendFrameSchema = z.strictObject({
  type: z.literal('envelope.send'),
  recipient: pseudoSchema,
  payload: payloadSchema,
  clientId: clientEnvelopeIdSchema,
});

/** Acknowledges a delivered envelope, which the relay then deletes. */
export const envelopeAckFrameSchema = z.strictObject({
  type: z.literal('envelope.ack'),
  id: envelopeIdSchema,
});

/** Any frame a client may send to the relay. */
export const clientFrameSchema = z.discriminatedUnion('type', [
  helloFrameSchema,
  registerFrameSchema,
  authFrameSchema,
  prekeysAddFrameSchema,
  bundleRequestFrameSchema,
  envelopeSendFrameSchema,
  envelopeAckFrameSchema,
]);

// --- Relay to client -------------------------------------------------------

/**
 * Stable error codes of the `error` frame. A code never changes meaning; the
 * English message that accompanies it is for developers and may change.
 */
export const relayErrorCodeSchema = z.enum([
  /** The frame is not text, not JSON, or does not match any client schema. */
  'INVALID_FRAME',
  /** The frame exceeds `MAX_FRAME_BYTES`. */
  'FRAME_TOO_LARGE',
  /** The connection sent more frames than the rate limit allows. */
  'RATE_LIMITED',
  /** The frame requires a registered or authenticated connection. */
  'NOT_AUTHENTICATED',
  /** `register` or `auth` was sent on an already authenticated connection. */
  'ALREADY_AUTHENTICATED',
  /** The challenge signature does not verify with the identity key. */
  'INVALID_CHALLENGE_SIGNATURE',
  /** The signed prekey signature does not verify with the identity key. */
  'INVALID_PREKEY_SIGNATURE',
  /** The pseudo is registered in this room with another identity key. */
  'PSEUDO_TAKEN',
  /** The room already has `MAX_PARTICIPANTS_PER_ROOM` participants. */
  'ROOM_FULL',
  /** The pseudo named by `auth` or `envelope.send` is not registered. */
  'UNKNOWN_PARTICIPANT',
  /** The room already holds `MAX_PENDING_ENVELOPES_PER_ROOM` envelopes. */
  'QUEUE_FULL',
  /** The batch would exceed `MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT`. */
  'PREKEY_LIMIT',
  /** The pseudo authenticated on a newer connection; this one is closed. */
  'SESSION_REPLACED',
  /** The room was purged after its inactivity delay; the socket is closed. */
  'ROOM_EXPIRED',
  /** The relay failed unexpectedly; the frame may be sent again. */
  'INTERNAL_ERROR',
]);

/** Random nonce sent when the connection opens, to be signed. */
export const challengeFrameSchema = z.object({
  type: z.literal('challenge'),
  nonce: base64UrlBytes(CHALLENGE_NONCE_BYTES),
});

/** Answer to `hello`: whether the pseudo is registered in the room. */
export const helloAckFrameSchema = z.object({
  type: z.literal('hello.ack'),
  pseudo: pseudoSchema,
  registered: z.boolean(),
});

/** The pseudo is now bound to the identity key; the connection is authenticated. */
export const registeredFrameSchema = z.object({
  type: z.literal('registered'),
  pseudo: pseudoSchema,
  /** Unused one-time prekeys the relay holds for this pseudo. */
  oneTimePrekeyCount: z.int().min(0),
});

/** The reconnection is authenticated. */
export const authenticatedFrameSchema = z.object({
  type: z.literal('authenticated'),
  pseudo: pseudoSchema,
  /** Unused one-time prekeys left, so the client knows when to add more. */
  oneTimePrekeyCount: z.int().min(0),
});

/** Answer to `prekeys.add`. */
export const prekeysAddedFrameSchema = z.object({
  type: z.literal('prekeys.added'),
  /** Unused one-time prekeys the relay now holds for the sender. */
  oneTimePrekeyCount: z.int().min(0),
});

/** Participants of the room and whether each one is connected. */
export const presenceFrameSchema = z.object({
  type: z.literal('presence'),
  participants: z.array(z.object({ pseudo: pseudoSchema, online: z.boolean() })),
});

/** Public key bundle of a participant, as served by the relay. */
export const prekeyBundleSchema = z.object({
  identityKey: publicKeySchema,
  signedPrekey: signedPrekeySchema,
  /** One-time prekey consumed for this request, `null` when none is left. */
  oneTimePrekey: oneTimePrekeySchema.nullable(),
});

/** Answer to `bundle.request`. */
export const bundleResponseFrameSchema = z.object({
  type: z.literal('bundle.response'),
  pseudo: pseudoSchema,
  /** `null` when the pseudo is not registered in the room. */
  bundle: prekeyBundleSchema.nullable(),
});

/** An envelope addressed to this connection's pseudo. */
export const envelopeDeliverFrameSchema = z.object({
  type: z.literal('envelope.deliver'),
  id: envelopeIdSchema,
  sender: pseudoSchema,
  payload: payloadSchema,
  /** Relay clock when the envelope was stored, in Unix milliseconds. */
  receivedAt: z.int().min(0),
});

/** Answer to `envelope.send`: the envelope is stored under `id`. */
export const envelopeAcceptedFrameSchema = z.object({
  type: z.literal('envelope.accepted'),
  id: envelopeIdSchema,
  clientId: clientEnvelopeIdSchema,
  /** `true` when this `clientId` was already stored: nothing was added. */
  duplicate: z.boolean(),
});

/** A frame was refused, or the relay is about to close the connection. */
export const errorFrameSchema = z.object({
  type: z.literal('error'),
  code: relayErrorCodeSchema,
  /** Developer-facing explanation, in English. */
  message: z.string(),
  /** Set when the error answers an `envelope.send`. */
  clientId: clientEnvelopeIdSchema.optional(),
});

/** Any frame the relay may send to a client. */
export const relayFrameSchema = z.discriminatedUnion('type', [
  challengeFrameSchema,
  helloAckFrameSchema,
  registeredFrameSchema,
  authenticatedFrameSchema,
  prekeysAddedFrameSchema,
  presenceFrameSchema,
  bundleResponseFrameSchema,
  envelopeDeliverFrameSchema,
  envelopeAcceptedFrameSchema,
  errorFrameSchema,
]);

// --- Inferred types --------------------------------------------------------

/** Any frame a client may send to the relay. */
export type ClientFrame = z.infer<typeof clientFrameSchema>;
/** `register` frame. */
export type RegisterFrame = z.infer<typeof registerFrameSchema>;
/** `auth` frame. */
export type AuthFrame = z.infer<typeof authFrameSchema>;
/** `envelope.send` frame. */
export type EnvelopeSendFrame = z.infer<typeof envelopeSendFrameSchema>;
/** Any frame the relay may send to a client. */
export type RelayFrame = z.infer<typeof relayFrameSchema>;
/** Stable code of an `error` frame. */
export type RelayErrorCode = z.infer<typeof relayErrorCodeSchema>;
/** Signed prekey of a bundle. */
export type SignedPrekey = z.infer<typeof signedPrekeySchema>;
/** One-time prekey of a bundle. */
export type OneTimePrekey = z.infer<typeof oneTimePrekeySchema>;
/** Public key bundle served by `bundle.response`. */
export type PrekeyBundle = z.infer<typeof prekeyBundleSchema>;
