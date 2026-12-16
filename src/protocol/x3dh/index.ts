/**
 * Public API of the X3DH key agreement (Extended Triple Diffie-Hellman).
 *
 * Lets one party open a conversation with another who is offline: the
 * recipient publishes keys (`generateRecipientKeys`, `toPublishedKeys`), the
 * initiator derives a shared key from a prekey bundle (`initiateX3dh`), and
 * the recipient derives the same key from the initial header (`respondX3dh`).
 * Each operation also returns an educational trace.
 *
 * Built on the primitives layer only; no storage, no network, no message
 * encryption. The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export {
  initiateX3dh,
  respondX3dh,
  type InitiateX3dhParams,
  type InitiateX3dhResult,
  type RespondX3dhParams,
  type RespondX3dhResult,
} from './agreement.ts';
export { X3dhError, type X3dhErrorCode } from './errors.ts';
export {
  generateOneTimePrekeys,
  generateRecipientKeys,
  generateSignedPrekey,
  toPublishedKeys,
  type GenerateRecipientKeysOptions,
} from './keys.ts';
export { ENCODED_PUBLIC_KEY_LENGTH, X3DH_INFO, encodePublicKey } from './parameters.ts';
export type {
  AssociatedDataStep,
  ConcatenationStep,
  DiffieHellmanStep,
  DiffieHellmanStepKind,
  KeyDerivationStep,
  SignatureVerificationStep,
  X3dhRole,
  X3dhTrace,
  X3dhTraceStep,
  X3dhTraceValue,
  X3dhValueName,
} from './trace.ts';
export type {
  InitialHeader,
  OneTimePrekeyPair,
  OneTimePrekeyPublic,
  PrekeyBundle,
  PrekeyId,
  PublishedKeys,
  RecipientPrivateKeys,
  SignedPrekeyPair,
  SignedPrekeyPublic,
} from './types.ts';
