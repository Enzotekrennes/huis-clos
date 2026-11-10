/**
 * Injectable source of randomness.
 *
 * Key generation takes a `RandomSource` instead of reading the global
 * generator, so X3DH and the Double Ratchet can be replayed byte for byte in
 * tests and published vectors. Production code uses `systemRandomSource`,
 * which is also the default everywhere.
 */
import { randomBytes } from '@noble/hashes/utils.js';

import { assertLength } from './bytes.ts';

/**
 * Function that returns `byteLength` fresh random bytes.
 *
 * A deterministic implementation is only acceptable in tests and test vectors.
 */
export type RandomSource = (byteLength: number) => Uint8Array;

/**
 * Cryptographically secure randomness from the platform
 * (`crypto.getRandomValues`, through noble).
 *
 * @param byteLength - Number of bytes to produce.
 * @returns Fresh random bytes.
 * @throws {Error} When the platform has no `crypto.getRandomValues`.
 */
export const systemRandomSource: RandomSource = (byteLength) => randomBytes(byteLength);

/**
 * Draws bytes from a source and checks that it honoured the requested size,
 * so a faulty injected source cannot silently produce a short key.
 *
 * @param random - Source to draw from.
 * @param byteLength - Number of bytes required.
 * @param label - Name of the value being generated, for the error message.
 * @returns Exactly `byteLength` bytes.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the source returns another size.
 */
export function drawRandomBytes(
  random: RandomSource,
  byteLength: number,
  label: string,
): Uint8Array {
  const bytes = random(byteLength);
  assertLength(bytes, byteLength, `Random bytes for ${label}`);
  return bytes;
}
