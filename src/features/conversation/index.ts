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
 * can be given, the diagnosis of a relay outage the connection state
 * carries, and the typed error. The interface imports from this file only.
 * The fixtures of `testing/` (simulated relay, test harness) are left out on
 * purpose: specs import them from their own files, so nothing test-only can
 * end up in the bundle.
 *
 * Not here: fingerprint computation, the verification store and the
 * key-theft attacker; the engine only gives them access to identity keys
 * (with or without a session), to the serialized session state and to the
 * associated data of a session. The intruder of the interception demo is
 * this same engine, started with the `intruder` option. The server view is
 * not here either: the engine only hands out, with `getServerViewRelay`,
 * the part of its relay connection a server-view store plugs on.
 *
 * @packageDocumentation
 */
export type { ParticipantRole } from '../../shared/frames.ts';
export { MAX_MESSAGE_TIMESTAMP_MS, type IdentityLockManager } from '../keystore/index.ts';
export type { RelayDisconnectCause, RelayOutageDiagnosis } from '../relay-client/index.ts';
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
  EngineServerViewRelay,
  HeldEnvelope,
  MessageFailure,
  MessageStatus,
  RejectionReason,
  RoomParticipant,
} from './types.ts';
