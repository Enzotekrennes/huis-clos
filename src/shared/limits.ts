/**
 * Limits and formats of the relay protocol, shared by the client and the
 * relay so both sides enforce the same values.
 *
 * Exposes named constants only: room and frame limits, identifier formats,
 * byte lengths of the public values, and the WebSocket close codes the relay
 * uses. The frame schemas built on these constants live in `frames.ts`.
 */

/**
 * Maximum number of participants registered in one room: Alice, Bob and the
 * optional intruder of the interception demo.
 */
export const MAX_PARTICIPANTS_PER_ROOM = 3;

/**
 * Maximum size of one WebSocket frame, in bytes of its UTF-8 text. A chat
 * message envelope is a few hundred bytes; 16 KiB leaves room for a full
 * one-time prekey batch while keeping any single write small.
 */
export const MAX_FRAME_BYTES = 16 * 1024;

/**
 * Maximum number of envelopes waiting for an acknowledgement in one room.
 * Bounds the storage an offline recipient can cost on the free plan.
 */
export const MAX_PENDING_ENVELOPES_PER_ROOM = 200;

/** Number of frames one connection may send per rate-limit window. */
export const RATE_LIMIT_MAX_FRAMES = 20;

/**
 * Length of the rate-limit window, in milliseconds. 20 frames per 10 s is far
 * above human typing speed and far below what would drain the daily quota.
 */
export const RATE_LIMIT_WINDOW_MS = 10_000;

/**
 * Inactivity delay after which a whole room is purged, in milliseconds
 * (24 hours): the relay keeps public keys and ciphertexts only for delivery.
 */
export const ROOM_INACTIVITY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Maximum number of simultaneous WebSocket connections on one room. Leaves
 * room for the three participants, a reloading tab that overlaps its previous
 * connection, and observers, while bounding what an idle flood can hold open.
 */
export const MAX_CONNECTIONS_PER_ROOM = 12;

/**
 * Maximum number of one-time prekeys in one `register` or `prekeys.add`
 * frame. 100 keys fit comfortably in a 16 KiB frame.
 */
export const MAX_ONE_TIME_PREKEYS_PER_FRAME = 100;

/**
 * Maximum number of unused one-time prekeys the relay stores per participant.
 * A room of three never needs more; the cap bounds replenishment abuse.
 */
export const MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT = 100;

/** Largest prekey identifier: identifiers are unsigned 32-bit integers. */
export const MAX_PREKEY_ID = 0xffff_ffff;

/** Number of random bytes in a room identifier (128 bits, unguessable). */
export const ROOM_ID_BYTES = 16;

/** Room identifier: 16 random bytes in unpadded base64url, 22 characters. */
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Pseudo: 1 to 24 ASCII letters, digits, hyphens or underscores. Short enough
 * for the interface, and free of separators used by the signed challenge.
 */
export const PSEUDO_PATTERN = /^[A-Za-z0-9_-]{1,24}$/;

/**
 * Client-chosen identifier of an outgoing envelope, used to deduplicate a
 * resend: 1 to 64 base64url characters (a random 128-bit value fits in 22).
 */
export const CLIENT_ENVELOPE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Byte length of an Ed25519 or X25519 public key. */
export const PUBLIC_KEY_BYTES = 32;

/** Byte length of an Ed25519 signature. */
export const SIGNATURE_BYTES = 64;

/** Byte length of the random nonce the relay sends as a challenge. */
export const CHALLENGE_NONCE_BYTES = 32;

/**
 * WebSocket close code sent to a connection when the same pseudo
 * authenticates on a newer connection (private-use range 4000-4999). The
 * client must not reconnect automatically on this code.
 */
export const CLOSE_CODE_SESSION_REPLACED = 4001;

/** WebSocket close code sent to every connection when the room is purged. */
export const CLOSE_CODE_ROOM_EXPIRED = 4002;
