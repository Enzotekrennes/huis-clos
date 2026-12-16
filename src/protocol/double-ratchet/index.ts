/**
 * Public API of the Double Ratchet (Signal specification, without header
 * encryption).
 *
 * Session initialization for both parties, `encrypt` / `decrypt` returning a
 * new state and an educational trace, the binary header encoding, the strict
 * state serialization, the limits on skipped keys and the typed errors. The
 * initial shared secret comes from X3DH; transport and storage are the
 * caller's. The rest of the code base imports from this file only.
 *
 * Also exposed, for code that holds a chain key or a message key without
 * holding a session (the stolen-state attacker of the key-theft simulation):
 * the two symmetric derivations `kdfChainKey` and `deriveCipherKeys`, exactly
 * as `encrypt` and `decrypt` use them.
 *
 * @packageDocumentation
 */
export { MAX_MESSAGE_NUMBER, MAX_SKIP, MAX_SKIPPED_MESSAGE_KEYS } from './constants.ts';
export {
  DoubleRatchetError,
  type DoubleRatchetErrorCode,
  type DoubleRatchetErrorOptions,
} from './errors.ts';
export { HEADER_LENGTH, decodeHeader, encodeHeader, type MessageHeader } from './header.ts';
export {
  deriveCipherKeys,
  kdfChainKey,
  type ChainKdfOutput,
  type CipherKeys,
} from './key-derivation.ts';
export {
  decrypt,
  encrypt,
  initInitiator,
  initResponder,
  type DecryptResult,
  type EncryptResult,
  type RatchetMessage,
} from './ratchet.ts';
export {
  deserializeState,
  serializeState,
  type RatchetState,
  type SkippedMessageKey,
} from './state.ts';
export type {
  ChainAdvanceStep,
  CipherKeysStep,
  CiphertextStep,
  DhRatchetNotPerformedStep,
  DhRatchetPerformedStep,
  HeaderStep,
  KdfRootStep,
  RatchetChain,
  RatchetTrace,
  RejectedStep,
  SkippedKeysEvictedStep,
  SkippedKeysStoredStep,
  SkippedKeyUsedStep,
  TracedEvictedKey,
  TracedSkippedKey,
  TraceStep,
  TraceValue,
} from './trace.ts';
