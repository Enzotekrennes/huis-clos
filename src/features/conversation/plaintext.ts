/**
 * Format of the plaintext a message encrypts: the text and the time it was
 * written, so the recipient can display messages in the order they were
 * sent even when the network delivers them out of order.
 *
 * | Offset | Size | Field                                                   |
 * |--------|------|---------------------------------------------------------|
 * | 0      | 1    | format version (`PLAINTEXT_VERSION`)                    |
 * | 1      | 8    | sending time, Unix milliseconds, unsigned big-endian    |
 * | 9      | n    | text, UTF-8, 1 to `MAX_MESSAGE_TEXT_BYTES` bytes        |
 *
 * These bytes only ever exist in the two tabs: the relay sees their
 * encryption. Decoding is strict because the bytes come from the
 * correspondent.
 */
import { MAX_MESSAGE_TEXT_BYTES, PLAINTEXT_PREFIX_LENGTH, PLAINTEXT_VERSION } from './constants.ts';
import { ConversationError } from './errors.ts';

/** Content of one message before encryption or after decryption. */
export interface MessagePlaintext {
  /** When the sender wrote the message, in Unix milliseconds (sender's clock). */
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
 * Encodes the content of a message for encryption.
 *
 * @param plaintext - Text and sending time; the time must be a non-negative
 *   safe integer.
 * @returns The bytes to encrypt, laid out as described in the file header.
 * @throws {ConversationError} `EMPTY_MESSAGE` when the text is empty,
 *   `MESSAGE_TOO_LONG` when its UTF-8 encoding exceeds
 *   `MAX_MESSAGE_TEXT_BYTES`, `INVALID_PLAINTEXT` when the time is not a
 *   non-negative safe integer.
 */
export function encodePlaintext(plaintext: MessagePlaintext): Uint8Array {
  const text = new TextEncoder().encode(plaintext.text);
  if (text.length === 0) {
    throw new ConversationError('EMPTY_MESSAGE', 'Cannot send an empty message.');
  }
  if (text.length > MAX_MESSAGE_TEXT_BYTES) {
    throw new ConversationError(
      'MESSAGE_TOO_LONG',
      `The message is ${String(text.length)} bytes long once encoded in UTF-8; the limit is ${String(MAX_MESSAGE_TEXT_BYTES)} bytes. Shorten it or split it.`,
    );
  }
  if (!Number.isSafeInteger(plaintext.sentAt) || plaintext.sentAt < 0) {
    throw invalidPlaintext('the sending time must be a non-negative integer of milliseconds');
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
 *   unknown, the text is empty, too long or not valid UTF-8, or the time
 *   exceeds the safe integer range.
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
  if (sentAt > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw invalidPlaintext('the sending time is out of range');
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
