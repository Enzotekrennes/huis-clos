/**
 * Tests of the hex and base64url encodings: known values, round trips and
 * strict rejection of malformed input.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  hexToBytes,
  systemRandomSource,
} from './index.ts';

const INVALID_ENCODING = { code: 'INVALID_ENCODING' };

// RFC 4648 §10, "Test Vectors", base64 column with the padding removed
// (https://www.rfc-editor.org/rfc/rfc4648#section-10). Inputs are ASCII.
const RFC4648_VECTORS = [
  ['', ''],
  ['f', 'Zg'],
  ['fo', 'Zm8'],
  ['foo', 'Zm9v'],
  ['foob', 'Zm9vYg'],
  ['fooba', 'Zm9vYmE'],
  ['foobar', 'Zm9vYmFy'],
] as const;

describe('hex', () => {
  it('encodes in lowercase, two digits per byte', () => {
    expect(bytesToHex(Uint8Array.of(0, 1, 171, 255))).toBe('0001abff');
    expect(bytesToHex(new Uint8Array(0))).toBe('');
  });

  it('decodes lower and upper case', () => {
    expect(hexToBytes('0001abff')).toEqual(Uint8Array.of(0, 1, 171, 255));
    expect(hexToBytes('0001ABFF')).toEqual(Uint8Array.of(0, 1, 171, 255));
    expect(hexToBytes('')).toEqual(new Uint8Array(0));
  });

  it('round-trips random bytes of every length up to 64', () => {
    for (let length = 0; length <= 64; length += 1) {
      const bytes = systemRandomSource(length);

      expect(hexToBytes(bytesToHex(bytes))).toEqual(bytes);
    }
  });

  it.each(['abc', '0g', '0x00', ' 00', '00 ', 'zz', '0-'])('rejects %j', (invalid) => {
    expect(() => hexToBytes(invalid)).toThrow(expect.objectContaining(INVALID_ENCODING));
  });
});

describe('base64url', () => {
  it.each(RFC4648_VECTORS)('encodes %j as %j (RFC 4648 §10)', (ascii, encoded) => {
    const bytes = new TextEncoder().encode(ascii);

    expect(bytesToBase64Url(bytes)).toBe(encoded);
    expect(base64UrlToBytes(encoded)).toEqual(Uint8Array.from(bytes));
  });

  it('uses the URL-safe characters and no padding', () => {
    expect(bytesToBase64Url(Uint8Array.of(251, 255))).toBe('-_8');
    expect(bytesToBase64Url(Uint8Array.of(251, 255, 254))).toBe('-__-');
    expect(base64UrlToBytes('-_8')).toEqual(Uint8Array.of(251, 255));
  });

  it('round-trips random bytes of every length up to 64', () => {
    for (let length = 0; length <= 64; length += 1) {
      const bytes = systemRandomSource(length);
      const encoded = bytesToBase64Url(bytes);

      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(base64UrlToBytes(encoded)).toEqual(bytes);
    }
  });

  it.each([
    ['padding', 'Zg=='],
    ['the standard alphabet "+"', '+_8'],
    ['the standard alphabet "/"', '/_8'],
    ['whitespace', 'Zm 9v'],
    ['a trailing newline', 'Zm9v\n'],
    ['an impossible length', 'Z'],
    ['an impossible length after whole groups', 'Zm9vY'],
    ['non-zero unused bits after one byte', 'Zh'],
    ['non-zero unused bits after two bytes', 'Zm9'],
    ['a non-ASCII character', 'Zm9é'],
  ])('rejects %s', (_reason, invalid) => {
    expect(() => base64UrlToBytes(invalid)).toThrow(expect.objectContaining(INVALID_ENCODING));
  });
});
