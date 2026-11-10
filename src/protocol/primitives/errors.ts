/**
 * Typed errors of the primitives layer.
 *
 * Exposes `PrimitiveError` and its `PrimitiveErrorCode` union, so callers can
 * branch on a stable code instead of parsing a message. Every failure raised
 * by this folder is a `PrimitiveError`; errors of the underlying library never
 * leak through as-is.
 */

/**
 * Stable identifier of a primitives failure.
 *
 * - `INVALID_LENGTH`: a key, nonce, seed or requested output has the wrong size.
 * - `INVALID_PUBLIC_KEY`: bytes that do not decode to a point of the curve.
 * - `WEAK_PUBLIC_KEY`: a Diffie-Hellman peer key of low order, which would
 *   yield an all-zero shared secret.
 * - `AEAD_AUTHENTICATION_FAILED`: the ciphertext, nonce, associated data or key
 *   does not match the authentication tag.
 * - `INVALID_ENCODING`: a hex or base64url string that is not well formed.
 */
export type PrimitiveErrorCode =
  | 'INVALID_LENGTH'
  | 'INVALID_PUBLIC_KEY'
  | 'WEAK_PUBLIC_KEY'
  | 'AEAD_AUTHENTICATION_FAILED'
  | 'INVALID_ENCODING';

/**
 * Error raised by every function of the primitives layer.
 *
 * Messages never contain key material, plaintext or the rejected input bytes,
 * so they are safe to log and to show in the educational trace.
 */
export class PrimitiveError extends Error {
  /** Stable identifier to branch on. */
  readonly code: PrimitiveErrorCode;

  /**
   * Builds the error.
   *
   * @param code - Stable identifier of the failure.
   * @param message - What failed, on what, and what to check; in English.
   * @param options - Standard error options; `cause` carries the library error when there is one.
   */
  constructor(code: PrimitiveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PrimitiveError';
    this.code = code;
  }
}
