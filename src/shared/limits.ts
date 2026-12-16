/**
 * Limits and formats of the relay protocol, shared by the client and the
 * relay so both sides enforce the same values.
 *
 * Exposes named constants only: room and frame limits, identifier formats,
 * byte lengths of the public values, the WebSocket close codes the relay
 * uses, and the bounds of the server-view frames. The frame schemas built on
 * these constants live in `frames.ts`.
 *
 * Several limits are sized against the free daily quotas of the hosting
 * platform (Cloudflare Durable Objects, checked on 2026-11-11): 100 000
 * requests, 5 million rows read and 100 000 rows written a day, an incoming
 * WebSocket message counting as one twentieth of a request. They keep one
 * frame or one connection from costing hundreds of rows again and again.
 * None of them puts a quota out of reach: a request the relay refuses is
 * still a request, and rooms are free to create.
 *
 * @packageDocumentation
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
 * rows. The costliest frame, `serverview.subscribe`, has its own, lower
 * limit (`SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW`). A frame refused by the
 * limit is still an incoming message, counted against the daily request
 * quota (one request per 20 messages): flooding a connection spends that
 * quota whatever the relay answers.
 */
export const RATE_LIMIT_WINDOW_MS = 10_000;

/**
 * Inactivity delay after which a whole room is purged, in milliseconds
 * (24 hours): the relay keeps public keys and ciphertexts only for delivery.
 * Activity is a frame of a connection that authenticated, or the frame that
 * authenticates it; a connection that proved no identity never counts.
 */
export const ROOM_INACTIVITY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Delay a connection is given to authenticate (`register` or `auth`), in
 * milliseconds. Past it the relay closes the connection with
 * `CLOSE_CODE_AUTHENTICATION_TIMEOUT`, so connections that never prove an
 * identity cannot hold the places of a room (`MAX_CONNECTIONS_PER_ROOM`).
 *
 * An honest client answers the challenge at once, in two round trips, and
 * gives up a handshake by itself after 15 s (`HANDSHAKE_TIMEOUT_MS` of the
 * relay client). 30 s is twice that: the relay never cuts a handshake its
 * client is still waiting for, on any link the client itself tolerates.
 *
 * What it does not bound: how often such connections come back. Whoever
 * knows a room's address can open new ones as fast as
 * `MAX_NEW_CONNECTIONS_PER_WINDOW` allows.
 */
export const UNAUTHENTICATED_CONNECTION_TTL_MS = 30_000;

/**
 * Maximum number of simultaneous WebSocket connections on one room. Leaves
 * room for the three participants, a reloading tab that overlaps its previous
 * connection, and observers, while bounding what an idle flood can hold open.
 */
export const MAX_CONNECTIONS_PER_ROOM = 12;

/**
 * Number of new WebSocket connections one room accepts per window of
 * `NEW_CONNECTION_WINDOW_MS`; the next ones are closed at once with
 * `CLOSE_CODE_ROOM_BUSY` until the window ends.
 *
 * Every limit of a connection starts afresh with a new connection (frames,
 * snapshots), and a registration needs a connection of its own: without a
 * bound on how fast connections follow one another, closing and reopening
 * multiplies all of them.
 *
 * The value is sized on honest use, which it must never refuse: two or
 * three tabs that enter a room, reload, and reconnect after a cut. Measured
 * on 2026-11-11 over two runs of the end-to-end suite (112 scenarios, with
 * reloads, cut links, returning tabs and the test client of the relay), a
 * room never accepted more than 4 connections in one window. 12 is three
 * times that, and the number of simultaneous connections a room holds
 * (`MAX_CONNECTIONS_PER_ROOM`): a full room that lost the relay comes back
 * within one window.
 *
 * What it does not bound: the attempts themselves. A refused connection is
 * still one Worker request and one Durable Object request of the daily
 * quotas, and the limit is per room, so it says nothing of other rooms.
 */
export const MAX_NEW_CONNECTIONS_PER_WINDOW = 12;

/**
 * Length of the window of `MAX_NEW_CONNECTIONS_PER_WINDOW`, in milliseconds.
 *
 * The count lives in the memory of the room's Durable Object: persisting it
 * would cost a row written per connection, the scarcest daily quota. That
 * memory is discarded when the object hibernates, after 10 s without any
 * request or event. A window of 10 s therefore promises exactly what the
 * relay can hold: a room that stayed silent for a whole window would have
 * been given a new window anyway.
 */
export const NEW_CONNECTION_WINDOW_MS = 10_000;

/**
 * Maximum number of one-time prekeys in one `register` or `prekeys.add`
 * frame. 100 keys fit comfortably in a 16 KiB frame.
 */
export const MAX_ONE_TIME_PREKEYS_PER_FRAME = 100;

/**
 * Maximum number of unused one-time prekeys the relay stores per participant.
 * A room of three never needs more; the cap bounds replenishment abuse.
 *
 * It is also what bounds the rows a registration writes. A first
 * registration stores at most this many keys (about 200 rows written, each
 * key counting once for its row and once for its index). Registering again
 * with the same identity key deletes nothing and only stores the keys the
 * stock lacks, up to this cap: once the stock is full it writes at most the
 * participant row. Replacing the stock on each registration, as the relay
 * first did, cost about 400 rows per frame, against a daily quota of 100 000
 * rows written.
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
 * WebSocket close code sent to a connection the relay accepted only to say
 * that its room already took `MAX_NEW_CONNECTIONS_PER_WINDOW` new connections
 * in the current window. As for the quota, a browser cannot read the HTTP
 * answer of a refused upgrade, only a close code. Nothing is wrong with the
 * relay: the client waits for the window to end, at most
 * `NEW_CONNECTION_WINDOW_MS`, and connects again.
 */
export const CLOSE_CODE_ROOM_BUSY = 4004;

/**
 * WebSocket close code sent to a connection that did not authenticate within
 * `UNAUTHENTICATED_CONNECTION_TTL_MS`. Nothing is wrong with the relay or
 * with the room: a client that still wants in opens a new connection, as it
 * does after any handshake that failed.
 */
export const CLOSE_CODE_AUTHENTICATION_TIMEOUT = 4005;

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

/**
 * Number of `serverview.subscribe` frames one connection is served per window
 * of `SERVER_VIEW_SNAPSHOT_WINDOW_MS`; the next ones are refused with
 * `SERVER_VIEW_RATE_LIMITED` until the window ends.
 *
 * Each one is answered with a snapshot read from the tables: up to 524 rows
 * with the limits of this file (300 one-time prekey identifiers, 200
 * envelopes counted, 20 envelopes listed, 3 participants, the room row).
 * Under the frame rate limit alone, a connection could ask for two a second
 * and read the 5 million rows of the free daily quota in about 80 minutes.
 * At 6 a minute it reads at most 4.5 million rows in 24 hours: one
 * connection kept at the limit all day no longer reaches the quota by
 * itself. Several connections, or several rooms, still do.
 *
 * The honest client asks for one snapshot when the panel opens, one after
 * each reconnection (a new connection, hence a new count) and one when it
 * detects that its view may be wrong: 6 a minute leaves room for a panel
 * opened and closed several times in a row. It also paces its own requests
 * under this limit, so it is not refused in the first place.
 */
export const SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW = 6;

/** Length of the window of `SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW`, in milliseconds. */
export const SERVER_VIEW_SNAPSHOT_WINDOW_MS = 60_000;
