/**
 * Unpadded base64url (RFC 4648, section 5) encoding of the binary fields
 * carried in relay frames.
 *
 * Exposes `encodeBase64Url` and `decodeBase64Url`. Decoding is strict: it
 * accepts the canonical encoding only, so one byte string has exactly one
 * textual form on the wire.
 *
 * @packageDocumentation
 */

/** Characters of the base64url alphabet, without padding. */
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

/**
 * Encodes bytes as unpadded base64url.
 *
 * @param bytes - Bytes to encode; may be empty.
 * @returns The base64url text, without `=` padding.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/**
 * Decodes unpadded base64url text.
 *
 * @param text - Text to decode.
 * @returns The decoded bytes, or `null` when the text contains a character
 *   outside the alphabet, has an impossible length, or is not the canonical
 *   encoding of its bytes (non-zero trailing bits).
 */
export function decodeBase64Url(text: string): Uint8Array | null {
  if (!BASE64URL_PATTERN.test(text) || text.length % 4 === 1) {
    return null;
  }
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return encodeBase64Url(bytes) === text ? bytes : null;
}
