/**
 * Authenticated encryption with XChaCha20-Poly1305
 * (draft-irtf-cfrg-xchacha-03).
 *
 * Thin typed wrapper over `@noble/ciphers`. Decryption either returns the
 * plaintext of an authentic message or throws: it never returns bytes that
 * failed authentication. Choosing the nonce is the caller's job.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import { assertLength } from './bytes.ts';
import { PrimitiveError } from './errors.ts';
import { SYMMETRIC_KEY_LENGTH, type SymmetricKey } from './types.ts';

/** Size in bytes of an XChaCha20-Poly1305 nonce. */
export const AEAD_NONCE_LENGTH = 24;

/** Size in bytes of the Poly1305 tag appended to every ciphertext. */
export const AEAD_TAG_LENGTH = 16;

/**
 * Rejects a key or nonce of the wrong size before it reaches the cipher.
 *
 * @param key - Symmetric key to check.
 * @param nonce - Nonce to check.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the key is not 32 bytes
 *   or the nonce is not 24 bytes.
 */
function assertKeyAndNonce(key: SymmetricKey, nonce: Uint8Array): void {
  assertLength(key, SYMMETRIC_KEY_LENGTH, 'AEAD key');
  assertLength(nonce, AEAD_NONCE_LENGTH, 'AEAD nonce');
}

/**
 * Encrypts and authenticates a message with XChaCha20-Poly1305.
 *
 * @param key - 32-byte symmetric key.
 * @param nonce - 24 bytes that must never repeat under the same key.
 * @param plaintext - Bytes to encrypt, of any length (may be empty).
 * @param associatedData - Bytes authenticated but not encrypted (may be empty);
 *   the receiver must supply the same value.
 * @returns The ciphertext followed by its 16-byte tag (`plaintext.length + 16` bytes).
 * @throws {PrimitiveError} `INVALID_LENGTH` when the key or nonce has the wrong size.
 */
export function aeadEncrypt(
  key: SymmetricKey,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  associatedData: Uint8Array,
): Uint8Array {
  assertKeyAndNonce(key, nonce);
  return xchacha20poly1305(key, nonce, associatedData).encrypt(plaintext);
}

/**
 * Checks and decrypts a message produced by {@link aeadEncrypt}.
 *
 * @param key - 32-byte symmetric key used to encrypt.
 * @param nonce - 24-byte nonce used to encrypt.
 * @param ciphertext - Ciphertext followed by its 16-byte tag, possibly attacker-chosen.
 * @param associatedData - Same associated data as at encryption.
 * @returns The plaintext, only when the tag is valid.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the key or nonce has the wrong size.
 * @throws {PrimitiveError} `AEAD_AUTHENTICATION_FAILED` when the
 *   ciphertext, nonce, associated data or key was altered, or the ciphertext is
 *   shorter than a tag. No plaintext is released and the error does not say
 *   which input was wrong.
 */
export function aeadDecrypt(
  key: SymmetricKey,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  associatedData: Uint8Array,
): Uint8Array {
  assertKeyAndNonce(key, nonce);
  try {
    return xchacha20poly1305(key, nonce, associatedData).decrypt(ciphertext);
  } catch (cause) {
    throw new PrimitiveError(
      'AEAD_AUTHENTICATION_FAILED',
      'XChaCha20-Poly1305 authentication failed: the ciphertext, nonce, associated data or key does not match. The message was altered or encrypted for another key.',
      { cause },
    );
  }
}
