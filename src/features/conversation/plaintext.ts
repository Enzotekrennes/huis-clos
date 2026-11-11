/**
 * Format of the plaintext a message encrypts: the text and the time it was
 * written, so the recipient can display messages in the order they were
 * sent even when the network delivers them out of order.
 *
 * | Offset | Size | Field                                                   |
 * |--------|------|---------------------------------------------------------|
 * | 0      | 1    | format version (`PLAINTEXT_VERSION`)                    |
 * | 1      | 8    | sending time, Unix milliseconds, unsigned big-endian,   |
 * |        |      | at most `MAX_MESSAGE_TIMESTAMP_MS`                      |
 * | 9      | n    | text, UTF-8, 1 to `MAX_MESSAGE_TEXT_BYTES` bytes        |
 *
 * These bytes only ever exist in the two tabs: the relay sees their
 * encryption. Decoding is strict because the bytes come from the
 * correspondent.
 *
 * The sending time is what the sender declares, nothing more. This file only
 * guarantees that it is a valid date, in both directions: the field is 64
 * bits wide, far more than a date holds, and a time past the last valid date
 * would make every screen that formats it throw. Whether the declared time
 * is plausible is the engine's business: it does not keep a time further
 * ahead of the local clock than `MAX_CLOCK_LEAD_MS`, and keeps an old one as
 * declared, since a message delivered late and a sender who lies about the
 * time look the same.
 */
import { MAX_MESSAGE_TIMESTAMP_MS } from '../keystore/index.ts';
import { MAX_MESSAGE_TEXT_BYTES, PLAINTEXT_PREFIX_LENGTH, PLAINTEXT_VERSION } from './constants.ts';
import { ConversationError } from './errors.ts';

/** Content of one message before encryption or after decryption. */
export interface MessagePlaintext {
  /**
   * When the sender wrote the message, by the sender's clock: a whole number
   * of Unix milliseconds from 0 to `MAX_MESSAGE_TIMESTAMP_MS`.
   */
  readonly sentAt: number;
  /** Text of the message. */
  readonly text: string;
}

/**
 * Builds the error of a decrypted message that does not follow the format.
 *
 * @param detail - What is wrong, without quoting the content.
 * @param cause - Underlying error, when there is one.
 * @returns The typed error.
 */
function invalidPlaintext(detail: string, cause?: unknown): ConversationError {
  return new ConversationError(
    'INVALID_PLAINTEXT',
    `The decrypted message does not follow the plaintext format: ${detail}. The correspondent runs another version of the app.`,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * Encodes the text of a message in UTF-8 and checks its bounds. The single
 * place where the bounds of a text to send are enforced: `encodePlaintext`
 * goes through it, and the engine calls it on its own before it opens a
 * session, so a text that cannot be sent costs the correspondent nothing.
 *
 * @param text - Text to send.
 * @returns The UTF-8 encoding of the text, 1 to `MAX_MESSAGE_TEXT_BYTES`
 *   bytes long.
 * @throws {ConversationError} `EMPTY_MESSAGE` when the text is empty,
 *   `MESSAGE_TOO_LONG` when its UTF-8 encoding exceeds
 *   `MAX_MESSAGE_TEXT_BYTES`.
 */
export function encodeMessageText(text: string): Uint8Array {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length === 0) {
    throw new ConversationError('EMPTY_MESSAGE', 'Cannot send an empty message.');
  }
  if (encoded.length > MAX_MESSAGE_TEXT_BYTES) {
    throw new ConversationError(
      'MESSAGE_TOO_LONG',
      `The message is ${String(encoded.length)} bytes long once encoded in UTF-8; the limit is ${String(MAX_MESSAGE_TEXT_BYTES)} bytes. Shorten it or split it.`,
    );
  }
  return encoded;
}

/**
 * Encodes the content of a message for encryption.
 *
 * @param plaintext - Text and sending time; the time must be a whole number
 *   of milliseconds from 0 to `MAX_MESSAGE_TIMESTAMP_MS`.
 * @returns The bytes to encrypt, laid out as described in the file header.
 * @throws {ConversationError} `EMPTY_MESSAGE` when the text is empty,
 *   `MESSAGE_TOO_LONG` when its UTF-8 encoding exceeds
 *   `MAX_MESSAGE_TEXT_BYTES`, `INVALID_SENDING_TIME` when the time is not a
 *   valid date: no such message is ever produced.
 */
export function encodePlaintext(plaintext: MessagePlaintext): Uint8Array {
  const text = encodeMessageText(plaintext.text);
  if (
    !Number.isSafeInteger(plaintext.sentAt) ||
    plaintext.sentAt < 0 ||
    plaintext.sentAt > MAX_MESSAGE_TIMESTAMP_MS
  ) {
    throw new ConversationError(
      'INVALID_SENDING_TIME',
      `Cannot stamp the message: its sending time is not a valid date (a whole number of milliseconds from 0 to ${String(MAX_MESSAGE_TIMESTAMP_MS)}). Check the date and time of this device. Nothing was encrypted or sent.`,
    );
  }
  const encoded = new Uint8Array(PLAINTEXT_PREFIX_LENGTH + text.length);
  encoded[0] = PLAINTEXT_VERSION;
  new DataView(encoded.buffer).setBigUint64(1, BigInt(plaintext.sentAt));
  encoded.set(text, PLAINTEXT_PREFIX_LENGTH);
  return encoded;
}

/**
 * Decodes the content of a decrypted message, strictly.
 *
 * @param bytes - Authenticated plaintext returned by the Double Ratchet.
 * @returns The text and the sender's sending time.
 * @throws {ConversationError} `INVALID_PLAINTEXT` when the version is
 *   unknown, the text is empty, too long or not valid UTF-8, or the sending
 *   time is past `MAX_MESSAGE_TIMESTAMP_MS`, hence not a valid date.
 */
export function decodePlaintext(bytes: Uint8Array): MessagePlaintext {
  if (bytes.length <= PLAINTEXT_PREFIX_LENGTH) {
    throw invalidPlaintext('it is too short to hold a text');
  }
  if (bytes[0] !== PLAINTEXT_VERSION) {
    throw invalidPlaintext('unknown format version');
  }
  if (bytes.length - PLAINTEXT_PREFIX_LENGTH > MAX_MESSAGE_TEXT_BYTES) {
    throw invalidPlaintext(`the text exceeds ${String(MAX_MESSAGE_TEXT_BYTES)} bytes`);
  }
  const sentAt = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(1);
  if (sentAt > BigInt(MAX_MESSAGE_TIMESTAMP_MS)) {
    throw invalidPlaintext('the sending time is not a valid date');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(PLAINTEXT_PREFIX_LENGTH),
    );
  } catch (cause) {
    throw invalidPlaintext('the text is not valid UTF-8', cause);
  }
  return { sentAt: Number(sentAt), text };
}
