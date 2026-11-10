/**
 * Typed errors of the Double Ratchet.
 *
 * Exposes `DoubleRatchetError` and its `DoubleRatchetErrorCode` union so
 * callers branch on a stable code. A failed decryption also carries the
 * partial educational trace of what was attempted.
 */
import type { RatchetTrace } from './trace.ts';

/**
 * Stable identifier of a Double Ratchet failure.
 *
 * - `INVALID_HEADER`: a header that is malformed (wrong size, counter out of
 *   range) or names a ratchet key that cannot be used (low-order point, or a
 *   key for which no receiving chain exists).
 * - `AUTHENTICATION_FAILED`: the ciphertext, header or associated data does
 *   not match the tag under the expected message key.
 * - `TOO_MANY_SKIPPED_MESSAGES`: the header would force more than `MAX_SKIP`
 *   message keys to be skipped in one chain.
 * - `DUPLICATE_MESSAGE`: the message number was already consumed in the
 *   current receiving chain and no skipped key remains for it (replay, or a
 *   skipped key deleted by the storage bound).
 * - `SENDING_CHAIN_NOT_READY`: the responder tried to encrypt before
 *   receiving the initiator's first message.
 * - `CHAIN_EXHAUSTED`: the sending chain reached the largest message number
 *   a header can carry.
 * - `INVALID_RATCHET_KEY`: the peer ratchet public key given at
 *   initialization is a low-order point.
 * - `INVALID_STATE`: a serialized session state that is malformed or
 *   inconsistent.
 */
export type DoubleRatchetErrorCode =
  | 'INVALID_HEADER'
  | 'AUTHENTICATION_FAILED'
  | 'TOO_MANY_SKIPPED_MESSAGES'
  | 'DUPLICATE_MESSAGE'
  | 'SENDING_CHAIN_NOT_READY'
  | 'CHAIN_EXHAUSTED'
  | 'INVALID_RATCHET_KEY'
  | 'INVALID_STATE';

/** Options of {@link DoubleRatchetError}. */
export interface DoubleRatchetErrorOptions {
  /** Underlying error, when there is one. */
  readonly cause?: unknown;
  /** Partial trace of the failed operation. */
  readonly trace?: RatchetTrace;
}

/**
 * Error raised by every function of the Double Ratchet.
 *
 * Messages never contain key material or plaintext. The trace, when present,
 * contains secret keys flagged as such and no plaintext.
 */
export class DoubleRatchetError extends Error {
  /** Stable identifier to branch on. */
  readonly code: DoubleRatchetErrorCode;

  /**
   * Steps performed before the failure, ending with a `rejected` step.
   * Always set on errors thrown by `decrypt`; `null` otherwise.
   */
  readonly trace: RatchetTrace | null;

  /**
   * Builds the error.
   *
   * @param code - Stable identifier of the failure.
   * @param message - What failed, on what, and what to check; in English.
   * @param options - Optional `cause` and partial `trace`.
   */
  constructor(
    code: DoubleRatchetErrorCode,
    message: string,
    options: DoubleRatchetErrorOptions = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'DoubleRatchetError';
    this.code = code;
    this.trace = options.trace ?? null;
  }
}
