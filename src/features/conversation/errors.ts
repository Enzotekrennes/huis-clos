/**
 * Typed errors of the conversation engine.
 *
 * Exposes `ConversationError` and its `ConversationErrorCode` union, so the
 * interface branches on a stable code instead of parsing a message. Failures
 * of the layers below (key store, relay client, protocol) are wrapped and
 * kept as `cause`.
 */

/**
 * Stable identifier of a conversation engine failure.
 *
 * - `NOT_STARTED`: the call needs `start()` to have completed.
 * - `ALREADY_STARTED`: `start()` was called twice.
 * - `ENGINE_CLOSED`: the engine was stopped, left the room, or was refused by
 *   the relay; a new engine is needed.
 * - `INVALID_PEER`: the correspondent's pseudo is malformed or is the local
 *   one; also raised by `start()` for such a target of an intruder.
 * - `EMPTY_MESSAGE`: the text to send is empty.
 * - `MESSAGE_TOO_LONG`: the text exceeds `MAX_MESSAGE_TEXT_BYTES`.
 * - `INVALID_SENDING_TIME`: the time to stamp an outgoing message with is not
 *   a valid date, because the clock of the device does not give one; nothing
 *   was encrypted, stored or sent.
 * - `RELAY_OFFLINE`: opening a session needs the correspondent's key bundle
 *   and the relay is not reachable right now.
 * - `UNKNOWN_PEER`: the correspondent is not registered in the room.
 * - `BUNDLE_REQUEST_FAILED`: the relay did not answer the bundle request.
 * - `INVALID_BUNDLE`: the key bundle served by the relay was refused by X3DH
 *   (bad signature, unusable key).
 * - `ENCRYPTION_FAILED`: the Double Ratchet refused to encrypt.
 * - `NO_SESSION`: the operation needs a session with this correspondent.
 * - `UNKNOWN_HELD_ENVELOPE`: no held envelope has this message identifier.
 * - `INVALID_PAYLOAD`: an envelope payload does not follow the wire format.
 * - `INVALID_PLAINTEXT`: a decrypted message does not follow the plaintext format.
 * - `CORRUPT_LOCAL_DATA`: a session or message record read from the key
 *   store does not have the shape this engine writes.
 * - `STORAGE_FAILED`: the key store refused a read or a write.
 * - `RELAY_FAILURE`: the relay reported an error outside any request.
 * - `INTERNAL_ERROR`: an unexpected failure; the cause is attached.
 */
export type ConversationErrorCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENGINE_CLOSED'
  | 'INVALID_PEER'
  | 'EMPTY_MESSAGE'
  | 'MESSAGE_TOO_LONG'
  | 'INVALID_SENDING_TIME'
  | 'RELAY_OFFLINE'
  | 'UNKNOWN_PEER'
  | 'BUNDLE_REQUEST_FAILED'
  | 'INVALID_BUNDLE'
  | 'ENCRYPTION_FAILED'
  | 'NO_SESSION'
  | 'UNKNOWN_HELD_ENVELOPE'
  | 'INVALID_PAYLOAD'
  | 'INVALID_PLAINTEXT'
  | 'CORRUPT_LOCAL_DATA'
  | 'STORAGE_FAILED'
  | 'RELAY_FAILURE'
  | 'INTERNAL_ERROR';

/**
 * Error raised or reported by the conversation engine.
 *
 * Messages never contain plaintext, key material or payload bytes, so they
 * are safe to log and to display.
 */
export class ConversationError extends Error {
  /** Stable identifier to branch on. */
  readonly code: ConversationErrorCode;

  /**
   * Builds the error.
   *
   * @param code - Stable identifier of the failure.
   * @param message - What failed, on what, and what to check; in English.
   * @param options - Standard error options; `cause` carries the underlying error.
   */
  constructor(code: ConversationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConversationError';
    this.code = code;
  }
}
