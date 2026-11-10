/**
 * Typed errors of the relay client.
 *
 * Exposes `RelayClientError` and its code union, so callers branch on a
 * stable code instead of parsing a message. A code is either one of the
 * relay's own error codes (the relay refused something) or a local code (the
 * client refused or gave up before any answer).
 */
import type { RelayErrorCode } from '../../shared/frames.ts';

/**
 * Stable identifier of a failure decided by the client itself.
 *
 * - `NOT_CONNECTED`: the call needs an authenticated connection and the
 *   client is not `online`.
 * - `CONNECTION_LOST`: the connection dropped while the request was waiting;
 *   the relay may or may not have processed it.
 * - `CLIENT_CLOSED`: `close()` was called while the request was waiting.
 * - `REQUEST_TIMEOUT`: no answer arrived within `REQUEST_TIMEOUT_MS`.
 * - `OUTGOING_FRAME_TOO_LARGE`: the frame exceeds `MAX_FRAME_BYTES`; nothing
 *   was sent.
 * - `OUTGOING_FRAME_INVALID`: the frame does not match the shared client
 *   schema (malformed pseudo, identifier or key); nothing was sent.
 * - `CREDENTIALS_FAILED`: the caller's `sign` or `registration` function
 *   threw while answering the challenge.
 * - `PROTOCOL_ERROR`: the relay sent a frame that is not valid JSON, matches
 *   no shared schema, or makes no sense in the current state; it was ignored.
 */
export type RelayClientLocalErrorCode =
  | 'NOT_CONNECTED'
  | 'CONNECTION_LOST'
  | 'CLIENT_CLOSED'
  | 'REQUEST_TIMEOUT'
  | 'OUTGOING_FRAME_TOO_LARGE'
  | 'OUTGOING_FRAME_INVALID'
  | 'CREDENTIALS_FAILED'
  | 'PROTOCOL_ERROR';

/** Any code a `RelayClientError` may carry: a relay code or a local one. */
export type RelayClientErrorCode = RelayErrorCode | RelayClientLocalErrorCode;

/**
 * Error rejected or emitted by the relay client.
 *
 * Messages never contain a payload, a key, a signature or a nonce.
 */
export class RelayClientError extends Error {
  /** Stable identifier to branch on. */
  readonly code: RelayClientErrorCode;

  /**
   * Builds the error.
   *
   * @param code - Stable identifier of the failure.
   * @param message - What failed and what to check; in English.
   * @param options - Standard error options; `cause` carries the error thrown
   *   by a caller-supplied function when there is one.
   */
  constructor(code: RelayClientErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RelayClientError';
    this.code = code;
  }
}
