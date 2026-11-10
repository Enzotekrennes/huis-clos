/**
 * Run-time checks of X3DH inputs: byte lengths and prekey identifiers.
 *
 * The branded key types are compile-time only, and bundles and headers come
 * from the network, so sizes are re-checked here before any computation.
 * Failures are `X3dhError` with code `INVALID_INPUT`.
 */
import { X3dhError } from './errors.ts';

/**
 * Rejects a byte string that does not have the exact size the protocol requires.
 *
 * @param bytes - Value to check.
 * @param expectedLength - Required size in bytes.
 * @param label - Name of the value in the error message, e.g. `"bundle identity key"`.
 * @throws {X3dhError} `INVALID_INPUT` when the size differs.
 */
export function assertByteLength(bytes: Uint8Array, expectedLength: number, label: string): void {
  if (bytes.length !== expectedLength) {
    throw new X3dhError(
      'INVALID_INPUT',
      `X3DH ${label} must be ${String(expectedLength)} bytes, got ${String(bytes.length)}. Check how the value was generated or decoded.`,
    );
  }
}

/**
 * Rejects a prekey identifier that is not a non-negative safe integer.
 *
 * @param id - Identifier to check.
 * @param label - Name of the value in the error message, e.g. `"signed prekey id"`.
 * @throws {X3dhError} `INVALID_INPUT` when the identifier is malformed.
 */
export function assertPrekeyId(id: number, label: string): void {
  if (!Number.isSafeInteger(id) || id < 0) {
    throw new X3dhError(
      'INVALID_INPUT',
      `X3DH ${label} must be a non-negative safe integer, got ${String(id)}.`,
    );
  }
}
