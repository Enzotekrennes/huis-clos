/**
 * Tests of the safety number: symmetry, sensitivity to each key and to each
 * bit of a key, format, and a fixed vector computed apart from this code
 * (Node's own HKDF, see the comment on the vector).
 */
// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  KEY_LENGTH,
  asEd25519PublicKey,
  generateEd25519KeyPair,
  hexToBytes,
  type Ed25519PublicKey,
} from '../primitives/index.ts';
import {
  SAFETY_NUMBER_DIGITS,
  SAFETY_NUMBER_GROUP_COUNT,
  SAFETY_NUMBER_GROUP_DIGITS,
  SAFETY_NUMBER_LABEL,
  computeSafetyNumber,
  formatSafetyNumber,
} from './index.ts';

// Public keys of RFC 8032 section 7.1, TEST 1 and TEST 2
// (https://www.rfc-editor.org/rfc/rfc8032#section-7.1).
const RFC8032_TEST_1 = asEd25519PublicKey(
  hexToBytes('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'),
);
const RFC8032_TEST_2 = asEd25519PublicKey(
  hexToBytes('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c'),
);

/** Arbitrary 32-byte string used as a public key: the derivation never interprets it. */
const arbitraryKey = fc
  .uint8Array({ minLength: KEY_LENGTH, maxLength: KEY_LENGTH })
  .map((bytes) => asEd25519PublicKey(bytes));

/**
 * Returns a copy of a key with one bit inverted.
 *
 * @param key - Key to copy.
 * @param bit - Index of the bit to invert, from 0 to 255.
 * @returns The altered copy.
 */
function flipBit(key: Ed25519PublicKey, bit: number): Ed25519PublicKey {
  const copy = Uint8Array.from(key);
  const index = Math.floor(bit / 8);
  copy[index] = (copy[index] ?? 0) ^ (1 << (bit % 8));
  return asEd25519PublicKey(copy);
}

describe('computeSafetyNumber', () => {
  it('matches the fixed vector', () => {
    // Computed with Node, not with this code:
    //   crypto.hkdfSync('sha256', TEST_2 || TEST_1, '', 'HuisClos_SafetyNumber_v1', 60)
    // (TEST 2 sorts first), then each 5 bytes read big-endian modulo 100000.
    expect(SAFETY_NUMBER_LABEL).toBe('HuisClos_SafetyNumber_v1');
    expect(formatSafetyNumber(computeSafetyNumber(RFC8032_TEST_1, RFC8032_TEST_2))).toBe(
      '28547 34761 46965 60549 44266 73608 58647 30890 52585 35986 62388 22428',
    );
  });

  it('matches the fixed vector of a key paired with itself', () => {
    // crypto.hkdfSync('sha256', TEST_1 || TEST_1, '', 'HuisClos_SafetyNumber_v1', 60).
    expect(formatSafetyNumber(computeSafetyNumber(RFC8032_TEST_1, RFC8032_TEST_1))).toBe(
      '10854 87706 85492 23026 09168 99356 50555 63491 67385 67665 35895 55352',
    );
  });

  it('gives both correspondents the same number, whatever the order of the keys', () => {
    expect(computeSafetyNumber(RFC8032_TEST_1, RFC8032_TEST_2)).toEqual(
      computeSafetyNumber(RFC8032_TEST_2, RFC8032_TEST_1),
    );
    fc.assert(
      fc.property(arbitraryKey, arbitraryKey, (first, second) => {
        expect(computeSafetyNumber(first, second)).toEqual(computeSafetyNumber(second, first));
      }),
    );
  });

  it('is deterministic and leaves its inputs untouched', () => {
    const first = Uint8Array.from(RFC8032_TEST_1);
    const second = Uint8Array.from(RFC8032_TEST_2);

    const once = computeSafetyNumber(RFC8032_TEST_1, RFC8032_TEST_2);
    const twice = computeSafetyNumber(RFC8032_TEST_1, RFC8032_TEST_2);

    expect(twice).toEqual(once);
    expect(RFC8032_TEST_1).toEqual(first);
    expect(RFC8032_TEST_2).toEqual(second);
  });

  it('has 60 digits in 12 groups of 5, leading zeros kept', () => {
    expect(SAFETY_NUMBER_DIGITS).toBe(60);
    expect(SAFETY_NUMBER_GROUP_COUNT).toBe(12);
    expect(SAFETY_NUMBER_GROUP_DIGITS).toBe(5);
    fc.assert(
      fc.property(arbitraryKey, arbitraryKey, (first, second) => {
        const safetyNumber = computeSafetyNumber(first, second);
        expect(safetyNumber.digits).toMatch(/^[0-9]{60}$/);
        expect(safetyNumber.groups).toHaveLength(12);
        for (const group of safetyNumber.groups) {
          expect(group).toMatch(/^[0-9]{5}$/);
        }
        expect(safetyNumber.groups.join('')).toBe(safetyNumber.digits);
        expect(formatSafetyNumber(safetyNumber)).toMatch(/^[0-9]{5}( [0-9]{5}){11}$/);
      }),
    );
  });

  it('changes when either key is replaced by another one', () => {
    const alice = generateEd25519KeyPair().publicKey;
    const bob = generateEd25519KeyPair().publicKey;
    const intruder = generateEd25519KeyPair().publicKey;

    const genuine = computeSafetyNumber(alice, bob).digits;

    // What Alice computes when the intruder's key was served in place of Bob's.
    expect(computeSafetyNumber(alice, intruder).digits).not.toBe(genuine);
    // What Bob would compute if the intruder's key stood for Alice's.
    expect(computeSafetyNumber(intruder, bob).digits).not.toBe(genuine);
  });

  it('changes when any single bit of either key is inverted', () => {
    const genuine = computeSafetyNumber(RFC8032_TEST_1, RFC8032_TEST_2).digits;
    const seen = new Set<string>([genuine]);

    for (let bit = 0; bit < KEY_LENGTH * 8; bit += 1) {
      seen.add(computeSafetyNumber(flipBit(RFC8032_TEST_1, bit), RFC8032_TEST_2).digits);
      seen.add(computeSafetyNumber(RFC8032_TEST_1, flipBit(RFC8032_TEST_2, bit)).digits);
    }

    // One genuine number and 512 altered ones, all different.
    expect(seen.size).toBe(1 + 2 * KEY_LENGTH * 8);
  });
});
