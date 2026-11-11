/**
 * Named constants of the conversation engine: wire format versions, the bound
 * on message text, and the stock of one-time prekeys.
 *
 * Changing a version or a size here changes what two tabs must agree on, so
 * both peers must run the same values.
 */
import { AEAD_TAG_LENGTH, KEY_LENGTH } from '../../protocol/primitives/index.ts';
import { HEADER_LENGTH } from '../../protocol/double-ratchet/index.ts';

/** Version byte of the envelope payload format described in `payload.ts`. */
export const PAYLOAD_VERSION = 1;

/** Version byte of the encrypted plaintext format described in `plaintext.ts`. */
export const PLAINTEXT_VERSION = 1;

/** Size in bytes of the fixed plaintext prefix: version (1) and sending time (8). */
export const PLAINTEXT_PREFIX_LENGTH = 9;

/**
 * Size in bytes of an encoded X3DH initial header: identity key (32),
 * ephemeral key (32), signed prekey id (4), one-time prekey flag (1) and
 * one-time prekey id (4).
 */
export const INITIAL_HEADER_LENGTH = 2 * KEY_LENGTH + 4 + 1 + 4;

/** Size in bytes of the payload prefix: version (1) and message type (1). */
export const PAYLOAD_PREFIX_LENGTH = 2;

/**
 * Longest message text accepted, in bytes of its UTF-8 encoding.
 *
 * The relay refuses a frame above 16 KiB (`MAX_FRAME_BYTES`). A text of
 * 8 KiB gives, in the worst case (initial message), a binary payload of
 * 2 + 73 + 40 + 9 + 8192 + 16 = 8332 bytes, 11 110 characters once in
 * base64url, which leaves more than 5 000 bytes for the rest of the
 * `envelope.send` frame. It is also far more than a chat line needs.
 */
export const MAX_MESSAGE_TEXT_BYTES = 8 * 1024;

/**
 * Longest envelope payload the engine produces or accepts, in base64url
 * characters: the encoding of the largest initial message.
 */
export const MAX_PAYLOAD_LENGTH = Math.ceil(
  ((PAYLOAD_PREFIX_LENGTH +
    INITIAL_HEADER_LENGTH +
    HEADER_LENGTH +
    PLAINTEXT_PREFIX_LENGTH +
    MAX_MESSAGE_TEXT_BYTES +
    AEAD_TAG_LENGTH) *
    4) /
    3,
);

/**
 * Largest lead over the local clock a timestamp of a conversation may have,
 * in milliseconds.
 *
 * A message carries the time its sender declares. A correspondent whose
 * clock runs ahead, or who lies, must not push the conversation into the
 * future: the time kept for a received message is at most this far after the
 * local time of reception, and a message written here is never stamped
 * further ahead of the local clock than this. Five minutes absorbs the drift
 * of a device that does not synchronize its clock, the tolerance usual in
 * protocols that compare clocks (Kerberos, RFC 4120), while a timestamp that
 * is plainly wrong moves the conversation by five minutes at most.
 */
export const MAX_CLOCK_LEAD_MS = 5 * 60 * 1000;

/** Identifier of the signed prekey of an identity; it is never rotated in this demo. */
export const SIGNED_PREKEY_ID = 1;

/** Identifier of the first one-time prekey of an identity; the next ones count up. */
export const FIRST_ONE_TIME_PREKEY_ID = 1;

/**
 * Number of one-time prekeys the engine keeps published on the relay. A room
 * holds at most three participants, so ten keys cover every correspondent
 * opening a session several times over.
 */
export const ONE_TIME_PREKEY_BATCH_SIZE = 10;

/**
 * Stock of published one-time prekeys under which the engine publishes new
 * ones, back up to `ONE_TIME_PREKEY_BATCH_SIZE`. Half the batch: low enough
 * not to publish after every session, high enough never to run dry, which
 * would make the next session fall back to three Diffie-Hellman exchanges.
 */
export const ONE_TIME_PREKEY_REPLENISH_THRESHOLD = 5;

/**
 * Number of random bytes of the client-chosen identifier of an outgoing
 * envelope (128 bits): unguessable and collision-free for deduplication.
 */
export const CLIENT_ID_BYTES = 16;
