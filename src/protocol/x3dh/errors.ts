/**
 * Typed errors of the X3DH key agreement.
 *
 * Exposes `X3dhError` and its `X3dhErrorCode` union, so callers can branch on
 * a stable code instead of parsing a message. Every protocol failure raised by
 * this folder is an `X3dhError`; a failure of the primitives layer is wrapped
 * and kept as `cause`.
 */

/**
 * Stable identifier of an X3DH failure.
 *
 * - `INVALID_INPUT`: a key, signature or prekey identifier has the wrong size
 *   or format.
 * - `INVALID_PREKEY_SIGNATURE`: the signed prekey of a bundle is not signed by
 *   the identity key of that bundle.
 * - `INVALID_PUBLIC_KEY`: a public key is not a usable curve point (identity
 *   key that does not decode, or low-order Diffie-Hellman key).
 * - `UNKNOWN_SIGNED_PREKEY`: the initial header names a signed prekey the
 *   recipient does not hold.
 * - `UNKNOWN_ONE_TIME_PREKEY`: the initial header names a one-time prekey the
 *   recipient does not hold (never issued, or already used and deleted).
 */
export type X3dhErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_PREKEY_SIGNATURE'
  | 'INVALID_PUBLIC_KEY'
  | 'UNKNOWN_SIGNED_PREKEY'
  | 'UNKNOWN_ONE_TIME_PREKEY';

/**
 * Error raised by every function of the X3DH module.
 *
 * Messages never contain key material, so they are safe to log and to show in
 * the educational trace.
 */
export class X3dhError extends Error {
  /** Stable identifier to branch on. */
  readonly code: X3dhErrorCode;

  /**
   * Builds the error.
   *
   * @param code - Stable identifier of the failure.
   * @param message - What failed, on what, and what to check; in English.
   * @param options - Standard error options; `cause` carries the primitives error when there is one.
   */
  constructor(code: X3dhErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'X3dhError';
    this.code = code;
  }
}
