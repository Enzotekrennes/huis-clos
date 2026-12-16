/**
 * Zod schemas and inferred types of every JSON frame exchanged over the room
 * WebSocket, shared by the client and the relay.
 *
 * Exposes one schema per frame, the two unions `clientFrameSchema`
 * (client to relay) and `relayFrameSchema` (relay to client), the stable
 * error codes, and the matching TypeScript types. The intruder of the
 * interception demo is declared by an optional field of `register`. Binary fields travel as
 * unpadded base64url text. The relay only ever sees public keys, signatures
 * and opaque payloads: no schema here carries a private key or a plaintext.
 *
 * Client frames are strict (an unknown field is rejected) because the relay
 * validates untrusted input. Relay frames tolerate unknown fields so the
 * relay can grow without breaking an older client.
 *
 * @packageDocumentation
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
  SERVER_VIEW_MAX_ENVELOPES,
  SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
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

/**
 * Role of a participant in the room, as stored by the relay. `intruder` is
 * the third participant of the interception demo: while it is registered,
 * the relay serves its keys in place of its target's (see `register`).
 */
export const participantRoleSchema = z.enum(['member', 'intruder']);

/**
 * Declaration a participant registers as the room's intruder with: the
 * member it impersonates. Its presence in a `register` frame is what turns
 * the room's malicious mode on.
 */
export const intruderDeclarationSchema = z.strictObject({
  /** Pseudo of a participant already registered in the room, other than the sender. */
  target: pseudoSchema,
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
 *
 * With `intruder`, the pseudo is registered with the role `intruder` and the
 * room enters its malicious mode, explicit and visible in the server view:
 * from then on, when another participant asks for the key bundle or the
 * identity key of the target, the relay answers with the intruder's, and the
 * envelopes other participants address to the target are delivered to the
 * intruder instead; the target receives none of them. The intruder's own
 * requests and envelopes are left alone. The relay still holds no private
 * key: the intruder is a participant like the others, with its own keys.
 * A room has at most one intruder, and a role never changes once registered.
 */
export const registerFrameSchema = z.strictObject({
  type: z.literal('register'),
  pseudo: pseudoSchema,
  identityKey: publicKeySchema,
  signedPrekey: signedPrekeySchema,
  oneTimePrekeys: oneTimePrekeyBatchSchema,
  challengeSignature: signatureSchema,
  /** Left out by an ordinary member. */
  intruder: intruderDeclarationSchema.optional(),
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

/**
 * Requests the identity public key of a participant without consuming any of
 * its one-time prekeys, to compute a safety number before a session exists.
 */
export const identityRequestFrameSchema = z.strictObject({
  type: z.literal('identity.request'),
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

/**
 * Subscribes the connection to the server view: the relay answers with a
 * `serverview.snapshot`, then sends a `serverview.event` for each thing it
 * does. Sent again on a subscribed connection, it asks for a fresh snapshot.
 *
 * A connection is served `SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW` of these per
 * window. Beyond that the relay answers the error `SERVER_VIEW_RATE_LIMITED`
 * with the delay to wait, and changes nothing: no snapshot, and the
 * connection stays subscribed or not as it was.
 */
export const serverViewSubscribeFrameSchema = z.strictObject({
  type: z.literal('serverview.subscribe'),
});

/** Stops the server-view events of the connection. The relay sends no answer. */
export const serverViewUnsubscribeFrameSchema = z.strictObject({
  type: z.literal('serverview.unsubscribe'),
});

/** Any frame a client may send to the relay. */
export const clientFrameSchema = z.discriminatedUnion('type', [
  helloFrameSchema,
  registerFrameSchema,
  authFrameSchema,
  prekeysAddFrameSchema,
  bundleRequestFrameSchema,
  identityRequestFrameSchema,
  envelopeSendFrameSchema,
  envelopeAckFrameSchema,
  serverViewSubscribeFrameSchema,
  serverViewUnsubscribeFrameSchema,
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
  /**
   * The target of an intruder's `register` is the intruder itself or is not
   * a pseudo registered in the room.
   */
  'INVALID_INTRUDER_TARGET',
  /** An intruder's `register` reached a room that already has an intruder. */
  'INTRUDER_ALREADY_PRESENT',
  /**
   * A pseudo registered again with another role, or another target, than the
   * one it was first registered with; nothing is replaced.
   */
  'ROLE_MISMATCH',
  /** The pseudo named by `auth` or `envelope.send` is not registered. */
  'UNKNOWN_PARTICIPANT',
  /** The room already holds `MAX_PENDING_ENVELOPES_PER_ROOM` envelopes. */
  'QUEUE_FULL',
  /** The batch would exceed `MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT`. */
  'PREKEY_LIMIT',
  /**
   * The connection asked for more server-view snapshots than
   * `SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW` allows. Nothing changed: no
   * snapshot is sent and the subscription stays as it was. The frame carries
   * `retryAfterMs`.
   */
  'SERVER_VIEW_RATE_LIMITED',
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

/** Participants of the room, whether each one is connected, and its role. */
export const presenceFrameSchema = z.object({
  type: z.literal('presence'),
  participants: z.array(
    z.object({
      pseudo: pseudoSchema,
      online: z.boolean(),
      /**
       * Role the pseudo was registered with, so a client can keep the
       * intruder out of the choice of a correspondent. The relay always
       * sends it; a frame without it describes a `member`.
       */
      role: participantRoleSchema.optional(),
    }),
  ),
});

/** Public key bundle of a participant, as served by the relay. */
export const prekeyBundleSchema = z.object({
  identityKey: publicKeySchema,
  signedPrekey: signedPrekeySchema,
  /** One-time prekey consumed for this request, `null` when none is left. */
  oneTimePrekey: oneTimePrekeySchema.nullable(),
});

/**
 * Answer to `bundle.request`. `pseudo` is always the requested one, also
 * when the room's malicious mode made the relay serve the intruder's bundle.
 */
export const bundleResponseFrameSchema = z.object({
  type: z.literal('bundle.response'),
  pseudo: pseudoSchema,
  /** `null` when the pseudo is not registered in the room. */
  bundle: prekeyBundleSchema.nullable(),
});

/**
 * Answer to `identity.request`. `pseudo` is always the requested one; in the
 * room's malicious mode the key served for the target is the intruder's, as
 * in the bundle.
 */
export const identityResponseFrameSchema = z.object({
  type: z.literal('identity.response'),
  pseudo: pseudoSchema,
  /** Ed25519 identity public key; `null` when the pseudo is not registered. */
  identityKey: publicKeySchema.nullable(),
});

/**
 * An envelope for this connection's pseudo: addressed to it, or, when the
 * pseudo is the room's intruder, addressed to its target by another
 * participant.
 */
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
  /**
   * `true` when an envelope of this sender under this `clientId` is still
   * waiting on the relay: nothing was added, and `id` is that envelope's.
   * Only while it waits: once acknowledged the envelope is deleted and the
   * relay keeps no trace of it, so the same `clientId` sent again is stored
   * as a new envelope (`false`), which the recipient discards.
   */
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
  /**
   * Set with `SERVER_VIEW_RATE_LIMITED`: delay, in milliseconds, after which
   * the same request can be served.
   */
  retryAfterMs: z.int().min(0).optional(),
});

// --- Relay to client: server view -------------------------------------------

/**
 * One row of the relay's `participants` table, with the identifiers of the
 * one-time prekeys the relay still holds for that pseudo. Public values only.
 */
export const serverViewParticipantSchema = z.object({
  pseudo: pseudoSchema,
  role: participantRoleSchema,
  /** Ed25519 identity public key the pseudo is bound to. */
  identityKey: publicKeySchema,
  signedPrekey: signedPrekeySchema,
  /** Number of unused one-time prekeys; always the length of the list below. */
  oneTimePrekeyCount: z.int().min(0),
  /** Identifiers of the unused one-time prekeys, in the order they are served. */
  oneTimePrekeyIds: z.array(prekeyIdSchema),
  /** Relay clock when the pseudo was first registered, in Unix milliseconds. */
  registeredAt: z.int().min(0),
});

/**
 * One row of the relay's `envelopes` table: an envelope waiting for its
 * recipient's acknowledgement.
 */
export const serverViewEnvelopeSchema = z.object({
  id: envelopeIdSchema,
  sender: pseudoSchema,
  recipient: pseudoSchema,
  /** Size of the opaque payload (header and ciphertext), in bytes. */
  payloadBytes: z.int().min(0),
  /** Relay clock when the envelope was stored, in Unix milliseconds. */
  receivedAt: z.int().min(0),
  /**
   * Beginning of the opaque payload, base64url: at most
   * `SERVER_VIEW_PAYLOAD_PREVIEW_CHARS` characters, the whole payload when it
   * is shorter.
   */
  payloadPreview: z
    .string()
    .max(SERVER_VIEW_PAYLOAD_PREVIEW_CHARS)
    .regex(/^[A-Za-z0-9_-]*$/),
  /** `true` when the payload is longer than its preview. */
  payloadTruncated: z.boolean(),
});

/**
 * Answer to `serverview.subscribe`: what the relay's tables hold at that
 * instant, read from its database.
 */
export const serverViewSnapshotFrameSchema = z.object({
  type: z.literal('serverview.snapshot'),
  /**
   * Sequence number of the last `serverview.event` sent on this connection
   * (0 when none was): the next event carries `seq + 1`.
   */
  seq: z.int().min(0),
  /** Relay clock when the tables were read, in Unix milliseconds. */
  at: z.int().min(0),
  /** The relay's `room_meta` row. */
  room: z.object({
    /** Relay clock when the room was first used, in Unix milliseconds. */
    createdAt: z.int().min(0),
    /**
     * Last activity the relay recorded, in Unix milliseconds; written at most
     * once a minute. The room is purged `ROOM_INACTIVITY_TTL_MS` after it.
     */
    lastActivityAt: z.int().min(0),
    /**
     * Pseudo the room's intruder impersonates; `null` while the room has no
     * intruder. The relay always sends it; a snapshot without it describes a
     * room without an intruder.
     */
    impersonationTarget: pseudoSchema.nullable().optional(),
  }),
  /** Every registered participant, oldest registration first. */
  participants: z.array(serverViewParticipantSchema),
  /**
   * Pending envelopes, oldest first: all of them, or the
   * `SERVER_VIEW_MAX_ENVELOPES` most recent when there are more.
   */
  envelopes: z.array(serverViewEnvelopeSchema).max(SERVER_VIEW_MAX_ENVELOPES),
  /** Number of pending envelopes the relay really holds. */
  envelopeTotal: z.int().min(0),
  /** `true` when `envelopes` lists fewer envelopes than `envelopeTotal`. */
  envelopesTruncated: z.boolean(),
});

/**
 * What the relay just did, as told by a `serverview.event` frame. Each kind
 * carries the values the relay wrote, deleted or forwarded, and nothing else.
 */
export const serverViewEventSchema = z.discriminatedUnion('kind', [
  /** A pseudo was registered, or registered again with the same identity key. */
  z.object({
    kind: z.literal('participant.registered'),
    /** The stored row and its whole stock of one-time prekeys. */
    participant: serverViewParticipantSchema,
  }),
  /** One-time prekeys were added to a participant's stock. */
  z.object({
    kind: z.literal('prekeys.added'),
    pseudo: pseudoSchema,
    /** Identifiers actually stored, in the order they will be served. */
    oneTimePrekeyIds: z.array(prekeyIdSchema),
  }),
  /** A participant's public bundle was handed to another participant. */
  z.object({
    kind: z.literal('bundle.served'),
    /** Who asked for the bundle. */
    requester: pseudoSchema,
    /** Whose bundle was asked for. */
    target: pseudoSchema,
    /** One-time prekey served and deleted, `null` when the stock was empty. */
    oneTimePrekeyId: prekeyIdSchema.nullable(),
    /**
     * Set only when the room's malicious mode swapped the bundle: the
     * intruder whose bundle was served in place of the target's. The
     * one-time prekey then came out of the intruder's stock.
     */
    substitutedBy: pseudoSchema.optional(),
  }),
  /** A participant's identity public key was handed to another participant. */
  z.object({
    kind: z.literal('identity.served'),
    /** Who asked for the key. */
    requester: pseudoSchema,
    /** Whose key was asked for. */
    target: pseudoSchema,
    /**
     * Set only when the room's malicious mode swapped the key: the intruder
     * whose identity key was served in place of the target's.
     */
    substitutedBy: pseudoSchema.optional(),
  }),
  /**
   * An intruder was registered and the relay wrote its target in the room
   * row: the room is in its malicious mode from this event on.
   */
  z.object({
    kind: z.literal('impersonation.started'),
    /** Pseudo registered with the role `intruder`. */
    intruder: pseudoSchema,
    /** Participant the intruder impersonates; new value of `room.impersonationTarget`. */
    target: pseudoSchema,
  }),
  /** An envelope was received from its sender and stored. */
  z.object({
    kind: z.literal('envelope.stored'),
    envelope: serverViewEnvelopeSchema,
  }),
  /** A stored envelope was sent to a connected participant; it stays stored. */
  z.object({
    kind: z.literal('envelope.delivered'),
    id: envelopeIdSchema,
    /** Who the envelope was sent to. */
    recipient: pseudoSchema,
    /**
     * Set only when the room's malicious mode redirected the envelope: the
     * participant it was addressed to, who did not receive it. `recipient`
     * is then the intruder.
     */
    addressedTo: pseudoSchema.optional(),
  }),
  /**
   * The participant an envelope was delivered to acknowledged it and the
   * relay deleted it. `recipient` is that participant: the intruder for a
   * redirected envelope.
   */
  z.object({
    kind: z.literal('envelope.acknowledged'),
    id: envelopeIdSchema,
    recipient: pseudoSchema,
  }),
  /** A connection proved it holds the identity key of a pseudo. */
  z.object({
    kind: z.literal('connection.opened'),
    pseudo: pseudoSchema,
    /** `register` for a first registration, `auth` for a reconnection. */
    step: z.enum(['register', 'auth']),
  }),
  /** The authenticated connection of a pseudo closed or was replaced. */
  z.object({
    kind: z.literal('connection.closed'),
    pseudo: pseudoSchema,
  }),
  /** The relay wrote the room's last activity, which pushes the purge back. */
  z.object({
    kind: z.literal('room.activity'),
    /** New value of `room.lastActivityAt`, in Unix milliseconds. */
    lastActivityAt: z.int().min(0),
  }),
  /** The room is being purged: every table is deleted, every socket closed. */
  z.object({ kind: z.literal('room.purged') }),
]);

/**
 * Live journal entry of the server view, sent to subscribed connections at
 * the moment the relay acts. Events are not stored by the relay.
 */
export const serverViewEventFrameSchema = z.object({
  type: z.literal('serverview.event'),
  /**
   * Position of the event on this connection, starting at 1 and increasing
   * by exactly 1: any other step means an event was missed.
   */
  seq: z.int().min(1),
  /** Relay clock when the action happened, in Unix milliseconds. */
  at: z.int().min(0),
  event: serverViewEventSchema,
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
  identityResponseFrameSchema,
  envelopeDeliverFrameSchema,
  envelopeAcceptedFrameSchema,
  errorFrameSchema,
  serverViewSnapshotFrameSchema,
  serverViewEventFrameSchema,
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
/** Role of a participant in the room. */
export type ParticipantRole = z.infer<typeof participantRoleSchema>;
/** Declaration of the room's intruder, carried by its `register` frame. */
export type IntruderDeclaration = z.infer<typeof intruderDeclarationSchema>;
/** Participant row of the server view. */
export type ServerViewParticipant = z.infer<typeof serverViewParticipantSchema>;
/** Pending envelope row of the server view. */
export type ServerViewEnvelope = z.infer<typeof serverViewEnvelopeSchema>;
/** `serverview.snapshot` frame. */
export type ServerViewSnapshotFrame = z.infer<typeof serverViewSnapshotFrameSchema>;
/** One relay action reported by the server view. */
export type ServerViewEvent = z.infer<typeof serverViewEventSchema>;
/** `serverview.event` frame. */
export type ServerViewEventFrame = z.infer<typeof serverViewEventFrameSchema>;
