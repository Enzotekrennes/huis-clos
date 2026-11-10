/**
 * Types of the educational trace returned by every Double Ratchet operation.
 *
 * A trace is a plain, JSON-serializable list of steps identified by a stable
 * `step` discriminant. It carries no explanatory text: the interface maps each
 * identifier to a sentence in the visitor's language. Traces never contain
 * plaintext, but they do contain secret keys (flagged `secret: true`) and must
 * never leave the browser tab.
 */
import { bytesToHex } from '../primitives/index.ts';

import type { DoubleRatchetErrorCode } from './errors.ts';

/** One byte string shown in a trace. */
export interface TraceValue {
  /** Lowercase hexadecimal encoding of the bytes. */
  readonly hex: string;
  /** `true` when the value must never leave the tab (keys, DH outputs); `false` when the relay sees it. */
  readonly secret: boolean;
}

/** Which symmetric chain a step is about. */
export type RatchetChain = 'sending' | 'receiving';

/** The message header, as sent or as received. */
export interface HeaderStep {
  readonly step: 'header';
  /** Sender's current ratchet public key. */
  readonly dhPublicKey: TraceValue;
  /** Number of messages in the sender's previous sending chain (PN). */
  readonly previousChainLength: number;
  /** Number of the message in its chain (N). */
  readonly messageNumber: number;
  /** The 40 header bytes that travel in the clear and are authenticated. */
  readonly encoded: TraceValue;
}

/** No Diffie-Hellman ratchet step: the operation stays on the current ratchet keys. */
export interface DhRatchetNotPerformedStep {
  readonly step: 'dh-ratchet';
  readonly performed: false;
  /** Local ratchet public key in use. */
  readonly localPublicKey: TraceValue;
  /** Peer ratchet public key in use; `null` before the first message is received. */
  readonly remotePublicKey: TraceValue | null;
}

/** A Diffie-Hellman ratchet step triggered by a new ratchet key in a received header. */
export interface DhRatchetPerformedStep {
  readonly step: 'dh-ratchet';
  readonly performed: true;
  /** Peer ratchet public key before the step; `null` for the first message received. */
  readonly previousRemotePublicKey: TraceValue | null;
  /** Peer ratchet public key adopted from the header. */
  readonly remotePublicKey: TraceValue;
  /** Local ratchet public key replaced by the step. */
  readonly previousLocalPublicKey: TraceValue;
  /** Freshly generated local ratchet public key. */
  readonly localPublicKey: TraceValue;
  /** Length of the sending chain that the step closes (the next PN). */
  readonly previousSendingChainLength: number;
}

/** One KDF_RK call: a Diffie-Hellman output mixed into the root key. */
export interface KdfRootStep {
  readonly step: 'kdf-root';
  /** Chain started by this derivation. */
  readonly chain: RatchetChain;
  /** X25519 output fed to the KDF. */
  readonly dhOutput: TraceValue;
  /** Root key used as HKDF salt. */
  readonly rootKeyBefore: TraceValue;
  /** Root key produced. */
  readonly rootKeyAfter: TraceValue;
  /** First chain key of the new chain. */
  readonly chainKey: TraceValue;
}

/** One KDF_CK call that yields the key of the message being processed. */
export interface ChainAdvanceStep {
  readonly step: 'chain-advance';
  readonly chain: RatchetChain;
  /** Number of the message whose key is derived. */
  readonly messageNumber: number;
  /** Chain key consumed; deleted from the state afterwards. */
  readonly chainKeyBefore: TraceValue;
  /** Chain key that replaces it. */
  readonly chainKeyAfter: TraceValue;
  /** Message key derived. */
  readonly messageKey: TraceValue;
}

/** A skipped message key inside a `skipped-keys-stored` step. */
export interface TracedSkippedKey {
  readonly messageNumber: number;
  readonly messageKey: TraceValue;
}

/** Receiving chain advanced past messages that have not arrived; their keys are set aside. */
export interface SkippedKeysStoredStep {
  readonly step: 'skipped-keys-stored';
  /** Peer ratchet public key of the chain the keys belong to. */
  readonly ratchetPublicKey: TraceValue;
  /** Chain key before the first skipped message. */
  readonly chainKeyBefore: TraceValue;
  /** Chain key after the last skipped message. */
  readonly chainKeyAfter: TraceValue;
  /** Keys set aside, in message order. */
  readonly keys: readonly TracedSkippedKey[];
}

/** A late message decrypted with a key set aside earlier; the key is deleted. */
export interface SkippedKeyUsedStep {
  readonly step: 'skipped-key-used';
  readonly ratchetPublicKey: TraceValue;
  readonly messageNumber: number;
  readonly messageKey: TraceValue;
}

/** Reference to a skipped key deleted without being used; its bytes are not repeated. */
export interface TracedEvictedKey {
  readonly ratchetPublicKey: TraceValue;
  readonly messageNumber: number;
}

/** Oldest skipped keys deleted because the session holds more than the allowed total. */
export interface SkippedKeysEvictedStep {
  readonly step: 'skipped-keys-evicted';
  readonly keys: readonly TracedEvictedKey[];
}

/** Derivation of the AEAD key and nonce from the message key. */
export interface CipherKeysStep {
  readonly step: 'cipher-keys';
  readonly messageKey: TraceValue;
  /** XChaCha20-Poly1305 key. */
  readonly aeadKey: TraceValue;
  /** XChaCha20-Poly1305 nonce; derived, never transmitted, hence flagged secret. */
  readonly nonce: TraceValue;
}

/** The AEAD call: what is authenticated and the ciphertext sent or received. */
export interface CiphertextStep {
  readonly step: 'ciphertext';
  /** Caller's associated data followed by the encoded header. */
  readonly associatedData: TraceValue;
  /** Ciphertext followed by its 16-byte tag. */
  readonly ciphertext: TraceValue;
}

/** Last step of a failed decryption: why the message was rejected. */
export interface RejectedStep {
  readonly step: 'rejected';
  readonly reason: DoubleRatchetErrorCode;
}

/** Any step of a trace; discriminate on `step`, then on `performed` for `dh-ratchet`. */
export type TraceStep =
  | HeaderStep
  | DhRatchetNotPerformedStep
  | DhRatchetPerformedStep
  | KdfRootStep
  | ChainAdvanceStep
  | SkippedKeysStoredStep
  | SkippedKeyUsedStep
  | SkippedKeysEvictedStep
  | CipherKeysStep
  | CiphertextStep
  | RejectedStep;

/** Ordered record of what one `encrypt` or `decrypt` call did. */
export interface RatchetTrace {
  readonly operation: 'encrypt' | 'decrypt';
  /** Steps in execution order. */
  readonly steps: readonly TraceStep[];
}

/**
 * Wraps bytes that must stay in the tab (keys, DH outputs) for a trace.
 *
 * @param bytes - Secret value.
 * @returns Its hex form flagged `secret: true`.
 */
export function secretValue(bytes: Uint8Array): TraceValue {
  return { hex: bytesToHex(bytes), secret: true };
}

/**
 * Wraps bytes the relay sees anyway (public keys, header, ciphertext) for a trace.
 *
 * @param bytes - Public value.
 * @returns Its hex form flagged `secret: false`.
 */
export function publicValue(bytes: Uint8Array): TraceValue {
  return { hex: bytesToHex(bytes), secret: false };
}
