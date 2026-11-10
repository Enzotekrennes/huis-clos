/**
 * Key derivation with SHA-256: HKDF (RFC 5869) and HMAC (RFC 2104).
 *
 * Thin wrappers over `@noble/hashes`. HKDF turns Diffie-Hellman outputs into
 * keys; HMAC drives the symmetric chains of the Double Ratchet. Outputs are
 * plain bytes: the caller slices them and brands each part with `asSymmetricKey`.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { PrimitiveError } from './errors.ts';

/** Size in bytes of a SHA-256 digest, hence of an HMAC-SHA-256 output. */
export const SHA256_OUTPUT_LENGTH = 32;

/** Largest HKDF-SHA-256 output in bytes: 255 blocks of one digest (RFC 5869 §2.3). */
export const HKDF_SHA256_MAX_LENGTH = 255 * SHA256_OUTPUT_LENGTH;

/** Inputs of one HKDF-SHA-256 derivation. */
export interface HkdfSha256Params {
  /** Secret input keying material, e.g. concatenated Diffie-Hellman outputs. */
  readonly inputKeyMaterial: Uint8Array;
  /** Non-secret salt; an empty array is treated as 32 zero bytes (RFC 5869 §2.2). */
  readonly salt: Uint8Array;
  /** Context label that separates derivations made from the same input; may be empty. */
  readonly info: Uint8Array;
  /** Number of bytes to derive, an integer from 1 to 8160. */
  readonly length: number;
}

/**
 * Derives key material with HKDF-SHA-256, extract then expand.
 *
 * @param params - Input keying material, salt, info and output length.
 * @returns `length` pseudorandom bytes; identical inputs always give the same output.
 * @throws {PrimitiveError} `INVALID_LENGTH` when `length` is not an
 *   integer between 1 and 8160.
 */
export function hkdfSha256(params: HkdfSha256Params): Uint8Array {
  const { inputKeyMaterial, salt, info, length } = params;
  if (!Number.isInteger(length) || length < 1 || length > HKDF_SHA256_MAX_LENGTH) {
    throw new PrimitiveError(
      'INVALID_LENGTH',
      `HKDF-SHA-256 output length must be an integer between 1 and ${String(HKDF_SHA256_MAX_LENGTH)} bytes, got ${String(length)}.`,
    );
  }
  return hkdf(sha256, inputKeyMaterial, salt, info, length);
}

/**
 * Computes HMAC-SHA-256 of a message.
 *
 * @param key - Secret key, of any length.
 * @param message - Bytes to authenticate, of any length.
 * @returns The 32-byte authentication code.
 */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  return hmac(sha256, key, message);
}
