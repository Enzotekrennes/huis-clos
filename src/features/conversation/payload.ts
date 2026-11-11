/**
 * Wire format of an envelope payload: what one tab hands to the relay for
 * another tab, and the only thing the relay stores about a message.
 *
 * The payload is a byte string encoded as unpadded base64url. Encoding is
 * deterministic and decoding is strict, so one message has exactly one
 * textual form:
 *
 * | Offset | Size | Field                                                       |
 * |--------|------|-------------------------------------------------------------|
 * | 0      | 1    | format version (`PAYLOAD_VERSION`)                          |
 * | 1      | 1    | type: `0x01` initial, `0x02` normal                         |
 * | 2      | 73   | X3DH initial header, initial messages only (layout below)   |
 * | …      | 40   | Double Ratchet header (see the Double Ratchet module)       |
 * | …      | ≥ 16 | ciphertext followed by its 16-byte authentication tag       |
 *
 * X3DH initial header (73 bytes):
 *
 * | Offset | Size | Field                                                       |
 * |--------|------|-------------------------------------------------------------|
 * | 0      | 32   | sender's Ed25519 identity public key (IK_A)                 |
 * | 32     | 32   | sender's ephemeral X25519 public key (EK_A)                 |
 * | 64     | 4    | identifier of the signed prekey used, unsigned big-endian   |
 * | 68     | 1    | `0x01` when a one-time prekey was used, `0x00` otherwise    |
 * | 69     | 4    | identifier of that one-time prekey, zero when none was used |
 *
 * Everything here is public: keys the relay already knows, counters and
 * ciphertext. Nothing is encrypted or decrypted in this file.
 */
import {
  HEADER_LENGTH,
  decodeHeader,
  encodeHeader,
  type RatchetMessage,
} from '../../protocol/double-ratchet/index.ts';
import {
  AEAD_TAG_LENGTH,
  KEY_LENGTH,
  PrimitiveError,
  asEd25519PublicKey,
  asX25519PublicKey,
  base64UrlToBytes,
  bytesToBase64Url,
  concatBytes,
} from '../../protocol/primitives/index.ts';
import type { InitialHeader } from '../../protocol/x3dh/index.ts';
import { MAX_PREKEY_ID } from '../../shared/limits.ts';
import {
  INITIAL_HEADER_LENGTH,
  MAX_PAYLOAD_LENGTH,
  PAYLOAD_PREFIX_LENGTH,
  PAYLOAD_VERSION,
} from './constants.ts';
import { ConversationError } from './errors.ts';

/** Type byte of a message that carries the X3DH initial header. */
const TYPE_INITIAL = 0x01;

/** Type byte of a message of an established session. */
const TYPE_NORMAL = 0x02;

/** Size in bytes of a prekey identifier field. */
const PREKEY_ID_LENGTH = 4;

/** Offset of the signed prekey identifier in an encoded initial header. */
const SIGNED_PREKEY_ID_OFFSET = 2 * KEY_LENGTH;

/** Offset of the one-time prekey flag in an encoded initial header. */
const ONE_TIME_PREKEY_FLAG_OFFSET = SIGNED_PREKEY_ID_OFFSET + PREKEY_ID_LENGTH;

/** Offset of the one-time prekey identifier in an encoded initial header. */
const ONE_TIME_PREKEY_ID_OFFSET = ONE_TIME_PREKEY_FLAG_OFFSET + 1;

/** A decoded envelope payload. */
export type EnvelopePayload =
  | {
      /** First messages of a session, sent until the correspondent answers. */
      readonly kind: 'initial';
      /** What the recipient needs to run X3DH. */
      readonly initialHeader: InitialHeader;
      /** Double Ratchet header and ciphertext. */
      readonly message: RatchetMessage;
    }
  | {
      /** Message of a session both sides already hold. */
      readonly kind: 'normal';
      /** Double Ratchet header and ciphertext. */
      readonly message: RatchetMessage;
    };

/**
 * Builds the error of a payload that does not follow the format.
 *
 * @param detail - What is wrong, without quoting any payload byte.
 * @param cause - Underlying error, when there is one.
 * @returns The typed error.
 */
function invalidPayload(detail: string, cause?: unknown): ConversationError {
  return new ConversationError(
    'INVALID_PAYLOAD',
    `The envelope payload does not follow the wire format: ${detail}. It was altered in transit or produced by another version of the app.`,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * Rejects a prekey identifier that does not fit its 32-bit field.
 *
 * @param id - Identifier to check.
 * @param label - Field name for the error message.
 * @throws {ConversationError} `INVALID_PAYLOAD` when it is not an integer from 0 to 2^32 - 1.
 */
function assertPrekeyId(id: number, label: string): void {
  if (!Number.isInteger(id) || id < 0 || id > MAX_PREKEY_ID) {
    throw invalidPayload(`${label} must be an integer between 0 and ${String(MAX_PREKEY_ID)}`);
  }
}

/**
 * Encodes an X3DH initial header to its 73-byte form.
 *
 * @param header - Header returned by the X3DH initiator.
 * @returns A new 73-byte array laid out as described in the file header.
 * @throws {ConversationError} `INVALID_PAYLOAD` when a key is not 32 bytes or
 *   a prekey identifier does not fit 32 bits.
 */
export function encodeInitialHeader(header: InitialHeader): Uint8Array {
  if (header.identityKey.length !== KEY_LENGTH || header.ephemeralKey.length !== KEY_LENGTH) {
    throw invalidPayload(`the keys of the initial header must be ${String(KEY_LENGTH)} bytes`);
  }
  assertPrekeyId(header.signedPrekeyId, 'the signed prekey identifier');
  const encoded = new Uint8Array(INITIAL_HEADER_LENGTH);
  encoded.set(header.identityKey, 0);
  encoded.set(header.ephemeralKey, KEY_LENGTH);
  const view = new DataView(encoded.buffer);
  view.setUint32(SIGNED_PREKEY_ID_OFFSET, header.signedPrekeyId);
  if (header.oneTimePrekeyId !== null) {
    assertPrekeyId(header.oneTimePrekeyId, 'the one-time prekey identifier');
    view.setUint8(ONE_TIME_PREKEY_FLAG_OFFSET, 1);
    view.setUint32(ONE_TIME_PREKEY_ID_OFFSET, header.oneTimePrekeyId);
  }
  return encoded;
}

/**
 * Decodes an X3DH initial header from its 73-byte form.
 *
 * @param bytes - Exactly 73 bytes, possibly attacker-chosen.
 * @returns The header; its keys are copies. Keys are not checked to be valid
 *   curve points: X3DH rejects an unusable key.
 * @throws {ConversationError} `INVALID_PAYLOAD` when the size is wrong, the
 *   one-time prekey flag is neither 0 nor 1, or an identifier is set while
 *   the flag says there is none.
 */
export function decodeInitialHeader(bytes: Uint8Array): InitialHeader {
  if (bytes.length !== INITIAL_HEADER_LENGTH) {
    throw invalidPayload(`the initial header must be ${String(INITIAL_HEADER_LENGTH)} bytes`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flag = view.getUint8(ONE_TIME_PREKEY_FLAG_OFFSET);
  const oneTimePrekeyId = view.getUint32(ONE_TIME_PREKEY_ID_OFFSET);
  if (flag !== 0 && flag !== 1) {
    throw invalidPayload('the one-time prekey flag must be 0 or 1');
  }
  if (flag === 0 && oneTimePrekeyId !== 0) {
    throw invalidPayload('a one-time prekey identifier is set although none was used');
  }
  return {
    identityKey: asEd25519PublicKey(bytes.slice(0, KEY_LENGTH)),
    ephemeralKey: asX25519PublicKey(bytes.slice(KEY_LENGTH, 2 * KEY_LENGTH)),
    signedPrekeyId: view.getUint32(SIGNED_PREKEY_ID_OFFSET),
    oneTimePrekeyId: flag === 1 ? oneTimePrekeyId : null,
  };
}

/**
 * Encodes a message as the opaque payload of a relay envelope.
 *
 * @param payload - Message to encode, with its initial header when the
 *   session is not yet confirmed by the correspondent.
 * @returns Unpadded base64url text, at most `MAX_PAYLOAD_LENGTH` characters
 *   for a text within `MAX_MESSAGE_TEXT_BYTES`.
 * @throws {ConversationError} `INVALID_PAYLOAD` when a header field is
 *   malformed or the ciphertext is shorter than an authentication tag.
 * @throws {DoubleRatchetError} `INVALID_HEADER` when the ratchet header is malformed.
 */
export function encodePayload(payload: EnvelopePayload): string {
  if (payload.message.ciphertext.length < AEAD_TAG_LENGTH) {
    throw invalidPayload('the ciphertext is shorter than its authentication tag');
  }
  const prefix =
    payload.kind === 'initial'
      ? [Uint8Array.of(PAYLOAD_VERSION, TYPE_INITIAL), encodeInitialHeader(payload.initialHeader)]
      : [Uint8Array.of(PAYLOAD_VERSION, TYPE_NORMAL)];
  return bytesToBase64Url(
    concatBytes(...prefix, encodeHeader(payload.message.header), payload.message.ciphertext),
  );
}

/**
 * Decodes the payload of a delivered envelope, strictly.
 *
 * @param text - Payload as received from the relay, possibly attacker-chosen.
 * @returns The message type, the initial header when present, the ratchet
 *   header and the ciphertext.
 * @throws {ConversationError} `INVALID_PAYLOAD` when the text is too long, is
 *   not canonical base64url, has an unknown version or type, is truncated,
 *   or carries a malformed initial header.
 */
export function decodePayload(text: string): EnvelopePayload {
  if (text.length > MAX_PAYLOAD_LENGTH) {
    throw invalidPayload(`it is longer than ${String(MAX_PAYLOAD_LENGTH)} characters`);
  }
  let bytes: Uint8Array;
  try {
    bytes = base64UrlToBytes(text);
  } catch (cause) {
    if (cause instanceof PrimitiveError) {
      throw invalidPayload('it is not canonical base64url', cause);
    }
    throw cause;
  }
  if (bytes.length < PAYLOAD_PREFIX_LENGTH) {
    throw invalidPayload('it is too short to hold a version and a type');
  }
  if (bytes[0] !== PAYLOAD_VERSION) {
    throw invalidPayload('unknown format version');
  }
  const type = bytes[1];
  if (type !== TYPE_INITIAL && type !== TYPE_NORMAL) {
    throw invalidPayload('unknown message type');
  }
  const headerOffset = PAYLOAD_PREFIX_LENGTH + (type === TYPE_INITIAL ? INITIAL_HEADER_LENGTH : 0);
  const ciphertextOffset = headerOffset + HEADER_LENGTH;
  if (bytes.length < ciphertextOffset + AEAD_TAG_LENGTH) {
    throw invalidPayload('it is truncated');
  }
  const message: RatchetMessage = {
    header: decodeHeader(bytes.slice(headerOffset, ciphertextOffset)),
    ciphertext: bytes.slice(ciphertextOffset),
  };
  if (type === TYPE_NORMAL) {
    return { kind: 'normal', message };
  }
  return {
    kind: 'initial',
    initialHeader: decodeInitialHeader(bytes.slice(PAYLOAD_PREFIX_LENGTH, headerOffset)),
    message,
  };
}
