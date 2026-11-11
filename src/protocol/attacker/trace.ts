/**
 * Types of the educational trace of one attempt of the stolen-state attacker,
 * and the two helpers that wrap bytes for it.
 *
 * Same conventions as the Double Ratchet trace: a plain, JSON-serializable
 * list of steps identified by a stable `step` discriminant, no explanatory
 * text, no plaintext, every byte string flagged `secret` or not. Steps that
 * are the same operation as in the Double Ratchet (`header`, `chain-advance`,
 * `cipher-keys`, `ciphertext`) reuse its types. The trace holds keys of the
 * stolen session and must never leave the browser tab.
 */
import type {
  ChainAdvanceStep,
  CipherKeysStep,
  CiphertextStep,
  HeaderStep,
  RatchetTrace,
  TraceValue,
} from '../double-ratchet/index.ts';
import { bytesToHex } from '../primitives/index.ts';

import type { ObservedDirection, UnreadableReason } from './types.ts';

/** The attacker already holds the key of this message, from an earlier attempt. */
export interface HeldMessageKeyStep {
  readonly step: 'held-message-key';
  /** Ratchet public key of the chain the message belongs to. */
  readonly ratchetPublicKey: TraceValue;
  /** Number of the message in that chain. */
  readonly messageNumber: number;
  /** Key kept since the first time the message was read. */
  readonly messageKey: TraceValue;
}

/**
 * A message to the victim handed to the real `decrypt` on the attacker's
 * copy of the victim's state.
 */
export interface VictimCopyDecryptStep {
  readonly step: 'victim-copy-decrypt';
  /** Whether the copy decrypted the message. */
  readonly decrypted: boolean;
  /**
   * Trace of that decryption, as the Double Ratchet returned it: on success
   * it shows which stolen key led to the message key (receiving chain,
   * skipped key, or a ratchet step from the stolen private key); on failure
   * it ends with a `rejected` step.
   */
  readonly ratchet: RatchetTrace;
}

/** A message of the victim compared with the sending chain found in the stolen state. */
export interface StolenSendingChainStep {
  readonly step: 'stolen-sending-chain';
  /** Ratchet public key the victim was sending under when its state was copied. */
  readonly stolenRatchetPublicKey: TraceValue;
  /** Ratchet public key of the observed header. */
  readonly headerRatchetPublicKey: TraceValue;
  /** Whether the message belongs to the stolen sending chain. */
  readonly sameChain: boolean;
  /**
   * Number of the first message the stolen chain key can still yield (Ns at
   * the theft); `null` when the stolen state had no sending chain.
   */
  readonly firstStolenMessageNumber: number | null;
  /** Number of the observed message in its chain. */
  readonly messageNumber: number;
}

/** Last step of every attempt. */
export type AttackerOutcomeStep =
  | { readonly step: 'attacker-outcome'; readonly read: true }
  | {
      readonly step: 'attacker-outcome';
      readonly read: false;
      /** Why the message stays out of reach. */
      readonly reason: UnreadableReason;
    };

/** Any step of an attempt; discriminate on `step`. */
export type AttackerTraceStep =
  | HeaderStep
  | HeldMessageKeyStep
  | VictimCopyDecryptStep
  | StolenSendingChainStep
  | ChainAdvanceStep
  | CipherKeysStep
  | CiphertextStep
  | AttackerOutcomeStep;

/** Ordered record of one attempt to read a message. */
export interface AttackerTrace {
  /** Direction of the message the attempt was made on. */
  readonly direction: ObservedDirection;
  /**
   * Steps in execution order, always ending with an `attacker-outcome` step.
   * A `header` step comes first, with one exception: a header that cannot be
   * encoded (ratchet key that is not 32 bytes, counter outside 0 to 2^32 - 1)
   * is refused before anything is tried, and the trace then holds the
   * outcome step alone, with the reason `INVALID_HEADER`.
   */
  readonly steps: readonly AttackerTraceStep[];
}

/**
 * Wraps bytes that must stay in the tab (keys) for a trace.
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
