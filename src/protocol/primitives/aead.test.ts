/**
 * Tests of XChaCha20-Poly1305 against the vector of draft-irtf-cfrg-xchacha
 * and of the rejection of every altered input.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  aeadDecrypt,
  aeadEncrypt,
  asSymmetricKey,
  bytesToHex,
  hexToBytes,
  PrimitiveError,
} from './index.ts';

// draft-irtf-cfrg-xchacha-03, appendix A.3.1, "AEAD_XCHACHA20_POLY1305"
// (https://datatracker.ietf.org/doc/html/draft-irtf-cfrg-xchacha-03#appendix-A.3.1).
const XCHACHA_VECTOR = {
  plaintext:
    '4c616469657320616e642047656e746c656d656e206f662074686520636c6173' +
    '73206f66202739393a204966204920636f756c64206f6666657220796f75206f' +
    '6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73' +
    '637265656e20776f756c642062652069742e',
  associatedData: '50515253c0c1c2c3c4c5c6c7',
  key: '808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f',
  nonce: '404142434445464748494a4b4c4d4e4f5051525354555657',
  ciphertext:
    'bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb' +
    '731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b452' +
    '2f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9' +
    '21f9664c97637da9768812f615c68b13b52e',
  tag: 'c0875924c1c7987947deafd8780acf49',
};

const key = asSymmetricKey(hexToBytes(XCHACHA_VECTOR.key));
const nonce = hexToBytes(XCHACHA_VECTOR.nonce);
const plaintext = hexToBytes(XCHACHA_VECTOR.plaintext);
const associatedData = hexToBytes(XCHACHA_VECTOR.associatedData);
const sealed = hexToBytes(XCHACHA_VECTOR.ciphertext + XCHACHA_VECTOR.tag);

/**
 * Returns a copy of the bytes with the lowest bit of one byte inverted.
 *
 * @param bytes - Original value, left untouched.
 * @param index - Position of the byte to alter.
 * @returns The altered copy.
 */
function flipBit(bytes: Uint8Array, index: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 1;
  return copy;
}

/**
 * Runs a decryption expected to fail and reports how it failed.
 *
 * @param decrypt - Decryption call under test.
 * @returns The `PrimitiveError` code, `"NO_ERROR"` when plaintext was
 *   returned, or `"OTHER_ERROR"` for an untyped failure.
 */
function failureOf(decrypt: () => Uint8Array): string {
  try {
    decrypt();
  } catch (error) {
    return error instanceof PrimitiveError ? error.code : 'OTHER_ERROR';
  }
  return 'NO_ERROR';
}

describe('aeadEncrypt', () => {
  it('matches draft-irtf-cfrg-xchacha-03 appendix A.3.1', () => {
    const produced = aeadEncrypt(key, nonce, plaintext, associatedData);

    expect(bytesToHex(produced)).toBe(XCHACHA_VECTOR.ciphertext + XCHACHA_VECTOR.tag);
  });

  it('appends a 16-byte tag, even to an empty message', () => {
    const produced = aeadEncrypt(key, nonce, new Uint8Array(0), new Uint8Array(0));

    expect(produced).toHaveLength(16);
    expect(aeadDecrypt(key, nonce, produced, new Uint8Array(0))).toHaveLength(0);
  });

  it('rejects a key or nonce of the wrong size', () => {
    const shortKey = asSymmetricKey(new Uint8Array(32)).subarray(0, 31);

    expect(() =>
      // Simulates a caller that bypassed the constructor: brands are not enforced at run time.
      aeadEncrypt(shortKey as typeof key, nonce, plaintext, associatedData),
    ).toThrow(expect.objectContaining({ code: 'INVALID_LENGTH' }));
    expect(() => aeadEncrypt(key, new Uint8Array(12), plaintext, associatedData)).toThrow(
      expect.objectContaining({ code: 'INVALID_LENGTH' }),
    );
  });
});

describe('aeadDecrypt', () => {
  it('recovers the plaintext of the draft vector', () => {
    const opened = aeadDecrypt(key, nonce, sealed, associatedData);

    expect(bytesToHex(opened)).toBe(XCHACHA_VECTOR.plaintext);
  });

  it('rejects a ciphertext altered in its body', () => {
    expect(failureOf(() => aeadDecrypt(key, nonce, flipBit(sealed, 0), associatedData))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
  });

  it('rejects a ciphertext altered in its tag', () => {
    const altered = flipBit(sealed, sealed.length - 1);

    expect(failureOf(() => aeadDecrypt(key, nonce, altered, associatedData))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
  });

  it('rejects a truncated ciphertext, down to less than a tag', () => {
    const truncated = sealed.subarray(0, sealed.length - 1);

    expect(failureOf(() => aeadDecrypt(key, nonce, truncated, associatedData))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
    expect(failureOf(() => aeadDecrypt(key, nonce, sealed.subarray(0, 5), associatedData))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
  });

  it('rejects an altered nonce', () => {
    expect(failureOf(() => aeadDecrypt(key, flipBit(nonce, 23), sealed, associatedData))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
  });

  it('rejects altered, missing or extended associated data', () => {
    const extended = Uint8Array.from([...associatedData, 0]);

    expect(failureOf(() => aeadDecrypt(key, nonce, sealed, flipBit(associatedData, 0)))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
    expect(failureOf(() => aeadDecrypt(key, nonce, sealed, new Uint8Array(0)))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
    expect(failureOf(() => aeadDecrypt(key, nonce, sealed, extended))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
  });

  it('rejects another key', () => {
    const otherKey = asSymmetricKey(flipBit(key, 0));

    expect(failureOf(() => aeadDecrypt(otherKey, nonce, sealed, associatedData))).toBe(
      'AEAD_AUTHENTICATION_FAILED',
    );
  });

  it('rejects a nonce of the wrong size before trying to decrypt', () => {
    expect(failureOf(() => aeadDecrypt(key, nonce.subarray(0, 12), sealed, associatedData))).toBe(
      'INVALID_LENGTH',
    );
  });
});
