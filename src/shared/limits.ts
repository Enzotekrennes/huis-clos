/**
 * Limits and formats of the relay protocol, shared by the client and the
 * relay so both sides enforce the same values.
 *
 * Exposes named constants only: room and frame limits, identifier formats,
 * byte lengths of the public values, the WebSocket close codes the relay
 * uses, and the bounds of the server-view frames. The frame schemas built on
 * these constants live in `frames.ts`.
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
 * above human typing speed.
 *
 * What the limit bounds is the work one connection can ask of the relay: 20
 * handled frames per window, each reading or writing a bounded number of
 * rows. It does not put the free daily quota out of reach of deliberate
 * abuse. For example, the costliest frame a connection can repeat,
 * `serverview.subscribe`, reads up to 524 rows with the limits of this file
 * (300 one-time prekey identifiers, 200 envelopes counted, 20 envelopes
 * listed, 3 participants, the room row). A single connection kept at the
 * limit therefore reads about 1 050 rows per second and reaches the 5 million
 * rows read a day of the free plan in about 80 minutes; several connections
 * or rooms get there sooner. A frame refused by the limit is still an
 * incoming message, counted against the daily request quota (one request per
 * 20 messages).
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

/**
 * WebSocket close code sent to a connection when the relay could not serve it
 * because a free daily quota of the hosting platform is used up. A browser
 * cannot read the HTTP answer of a refused WebSocket upgrade, but it does see
 * a close code: the client must then wait for the daily reset (see
 * `nextQuotaResetAt` in `health.ts`) instead of reconnecting.
 */
export const CLOSE_CODE_QUOTA_EXCEEDED = 4003;

/**
 * Maximum number of pending envelopes listed by one `serverview.snapshot`
 * frame: the most recent ones. With the payload preview below and three
 * participants holding a full stock of one-time prekeys, the largest possible
 * snapshot stays about 2 KiB under `MAX_FRAME_BYTES`. 20 is also what the
 * server-view panel can show without a long scroll.
 */
export const SERVER_VIEW_MAX_ENVELOPES = 20;

/**
 * Maximum number of base64url characters of an envelope payload carried by
 * the server-view frames (192 bytes of header and ciphertext). A payload may
 * be as large as a whole frame, so the view shows its beginning and its real
 * size; a short chat message fits entirely. A multiple of 4, so the preview
 * is itself valid base64url.
 */
export const SERVER_VIEW_PAYLOAD_PREVIEW_CHARS = 256;
