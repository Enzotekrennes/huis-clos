/**
 * Byte-string helpers shared by the protocol: length check, constant-time
 * comparison and concatenation.
 *
 * Comparison and concatenation delegate to the noble libraries; nothing here
 * interprets the bytes.
 */
import { equalBytes } from '@noble/ciphers/utils.js';
import { concatBytes as nobleConcatBytes } from '@noble/hashes/utils.js';

import { PrimitiveError } from './errors.ts';

/**
 * Rejects a byte string that does not have the exact size a primitive requires.
 *
 * @param bytes - Value to check.
 * @param expectedLength - Required size in bytes.
 * @param label - Name of the value in the error message, e.g. `"X25519 public key"`.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the size differs.
 */
export function assertLength(bytes: Uint8Array, expectedLength: number, label: string): void {
  if (bytes.length !== expectedLength) {
    throw new PrimitiveError(
      'INVALID_LENGTH',
      `${label} must be ${String(expectedLength)} bytes, got ${String(bytes.length)}. Check how the value was generated or decoded.`,
    );
  }
}

/**
 * Compares two byte strings without stopping at the first difference, so the
 * duration does not reveal how many leading bytes match.
 *
 * @param left - First value.
 * @param right - Second value.
 * @returns `true` when both have the same length and content. A length
 *   mismatch returns `false` immediately: lengths are not secret here.
 */
export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  return equalBytes(left, right);
}

/**
 * Joins byte strings end to end, in argument order.
 *
 * @param parts - Values to join; none is modified.
 * @returns A new array holding every part in sequence (empty when there is no part).
 */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  return nobleConcatBytes(...parts);
}
