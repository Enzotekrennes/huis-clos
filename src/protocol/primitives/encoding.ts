/**
 * Text encodings of byte strings: hexadecimal (display, test vectors) and
 * base64url without padding (wire format, RFC 4648 §5).
 *
 * Decoders are strict: an input that is not exactly the encoding of some byte
 * string is rejected, so one value has one accepted spelling per encoding
 * (hex letter case aside). These are not cryptographic operations.
 */
import {
  bytesToHex as nobleBytesToHex,
  hexToBytes as nobleHexToBytes,
} from '@noble/hashes/utils.js';

import { PrimitiveError } from './errors.ts';

/** The 64 characters of base64url, in value order (RFC 4648 §5, table 2). */
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Value (0 to 63) of each base64url character. */
const BASE64URL_VALUES: ReadonlyMap<string, number> = new Map(
  Array.from(BASE64URL_ALPHABET, (character, value) => [character, value]),
);

/** Number of bits carried by one base64url character. */
const BITS_PER_BASE64_CHARACTER = 6;

/**
 * Encodes bytes as lowercase hexadecimal.
 *
 * @param bytes - Value to encode.
 * @returns Two lowercase hex digits per byte, without prefix or separator.
 */
export function bytesToHex(bytes: Uint8Array): string {
  return nobleBytesToHex(bytes);
}

/**
 * Decodes a hexadecimal string.
 *
 * @param hex - Pairs of hex digits, lower or upper case, without prefix,
 *   separator or whitespace.
 * @returns The decoded bytes (empty for an empty string).
 * @throws {PrimitiveError} `INVALID_ENCODING` when the string has an odd
 *   length or contains a character that is not a hex digit.
 */
export function hexToBytes(hex: string): Uint8Array {
  try {
    return nobleHexToBytes(hex);
  } catch (cause) {
    throw new PrimitiveError(
      'INVALID_ENCODING',
      'Invalid hexadecimal string: expected an even number of characters among 0-9, a-f, A-F.',
      { cause },
    );
  }
}

/**
 * Encodes bytes as base64url without padding.
 *
 * @param bytes - Value to encode.
 * @returns Characters among `A-Z a-z 0-9 - _`, never ending with `=`.
 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const remaining = bytes.length - offset;
    const group =
      ((bytes[offset] ?? 0) << 16) | ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset + 2] ?? 0);
    text += BASE64URL_ALPHABET.charAt(group >> 18);
    text += BASE64URL_ALPHABET.charAt((group >> 12) & 63);
    if (remaining > 1) {
      text += BASE64URL_ALPHABET.charAt((group >> 6) & 63);
    }
    if (remaining > 2) {
      text += BASE64URL_ALPHABET.charAt(group & 63);
    }
  }
  return text;
}

/**
 * Builds the error of a rejected base64url input.
 *
 * @param reason - What is wrong with the input, as a sentence fragment.
 * @returns The error to throw.
 */
function invalidBase64Url(reason: string): PrimitiveError {
  return new PrimitiveError(
    'INVALID_ENCODING',
    `Invalid base64url string: ${reason}. Expected unpadded base64url (A-Z, a-z, 0-9, "-", "_").`,
  );
}

/**
 * Decodes an unpadded base64url string.
 *
 * @param text - Characters among `A-Z a-z 0-9 - _`, without `=` padding or whitespace.
 * @returns The decoded bytes (empty for an empty string).
 * @throws {PrimitiveError} `INVALID_ENCODING` when the string contains
 *   another character (including `+`, `/` and `=`), has an impossible length,
 *   or carries non-zero unused bits in its last character.
 */
export function base64UrlToBytes(text: string): Uint8Array {
  if (text.length % 4 === 1) {
    throw invalidBase64Url('its length cannot encode a whole number of bytes');
  }
  const bytes = new Uint8Array(Math.floor((text.length * BITS_PER_BASE64_CHARACTER) / 8));
  let pendingBits = 0;
  let pendingBitCount = 0;
  let written = 0;
  for (const character of text) {
    const value = BASE64URL_VALUES.get(character);
    if (value === undefined) {
      throw invalidBase64Url('it contains a character outside the alphabet');
    }
    pendingBits = (pendingBits << BITS_PER_BASE64_CHARACTER) | value;
    pendingBitCount += BITS_PER_BASE64_CHARACTER;
    if (pendingBitCount >= 8) {
      pendingBitCount -= 8;
      bytes[written] = pendingBits >> pendingBitCount;
      written += 1;
      pendingBits &= (1 << pendingBitCount) - 1;
    }
  }
  // Leftover bits are padding; accepting non-zero ones would give several
  // spellings to the same bytes.
  if (pendingBits !== 0) {
    throw invalidBase64Url('its last character carries non-zero unused bits');
  }
  return bytes;
}
