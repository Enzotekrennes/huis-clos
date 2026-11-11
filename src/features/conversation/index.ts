/**
 * Public API of the conversation engine: everything one tab does as one
 * identity (`roomId/pseudo`), without React.
 *
 * `createConversationEngine` builds the engine that loads or creates the
 * identity keys, connects to the relay, opens sessions (X3DH), encrypts and
 * decrypts (Double Ratchet), persists state and history, and publishes an
 * immutable state snapshot. Also exposed: the state, event and trace types,
 * the trace filter that removes secrets, the wire formats of the envelope
 * payload and of the encrypted plaintext, the named limits (the bounds on
 * message timestamps among them), the type of the lock manager the engine
 * can be given, and the typed error. The interface imports from this file
 * only.
 *
 * Not here: fingerprint computation, the intruder role and the key-theft
 * attacker; the engine only gives them access to identity keys, to the
 * serialized session state and to the associated data of a session.
 *
 * @packageDocumentation
 */
export { MAX_MESSAGE_TIMESTAMP_MS, type IdentityLockManager } from '../keystore/index.ts';
export {
  INITIAL_HEADER_LENGTH,
  MAX_CLOCK_LEAD_MS,
  MAX_MESSAGE_TEXT_BYTES,
  MAX_PAYLOAD_LENGTH,
  ONE_TIME_PREKEY_BATCH_SIZE,
  ONE_TIME_PREKEY_REPLENISH_THRESHOLD,
  PAYLOAD_VERSION,
  PLAINTEXT_VERSION,
} from './constants.ts';
export { ConversationEngine, createConversationEngine } from './engine.ts';
export { ConversationError, type ConversationErrorCode } from './errors.ts';
export {
  decodeInitialHeader,
  decodePayload,
  encodeInitialHeader,
  encodePayload,
  type EnvelopePayload,
} from './payload.ts';
export { decodePlaintext, encodePlaintext, type MessagePlaintext } from './plaintext.ts';
export { localOpeningWins } from './sessions.ts';
export {
  fromRatchetTrace,
  fromX3dhTrace,
  listSecretValues,
  toPublicMessageTrace,
  toPublicTrace,
  type EngineTraceDetail,
  type EngineTraceStep,
  type EngineTraceValue,
  type MessageTrace,
  type OperationTrace,
  type TraceOperation,
  type TraceProtocol,
  type TraceValueRole,
} from './trace.ts';
export type {
  CapriciousNetworkState,
  ConversationEngineOptions,
  ConversationEngineState,
  ConversationEvent,
  ConversationMessage,
  ConversationState,
  ConversationVerification,
  EngineCloseReason,
  EngineConnection,
  HeldEnvelope,
  MessageFailure,
  MessageStatus,
  RejectionReason,
  RoomParticipant,
} from './types.ts';
