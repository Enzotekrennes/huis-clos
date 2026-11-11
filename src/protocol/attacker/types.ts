/**
 * Types of the stolen-state attacker: what it holds, what it is shown and
 * what an attempt to read one message returns.
 *
 * Types only. The attacker is a plain immutable value: every attempt returns
 * a new one and never changes the one it was given.
 */
import type { RatchetMessage, RatchetState } from '../double-ratchet/index.ts';
import type { RandomSource, SymmetricKey } from '../primitives/index.ts';

import type { AttackerTrace } from './trace.ts';

/** Direction of an observed message, relative to the peer whose state was stolen (the victim). */
export type ObservedDirection = 'to-victim' | 'from-victim';

/** When an envelope crossed the network, relative to the instant of the theft. */
export type ObservedPeriod = 'before-theft' | 'after-theft';

/** One message as a passive observer of the network sees it. */
export interface ObservedMessage {
  /** Whether the victim is the receiver or the sender. */
  readonly direction: ObservedDirection;
  /**
   * When the observer saw the envelope. It never decides whether a message is
   * read: it only words the reason of a failure on a ratchet key the stolen
   * state does not cover, which cryptography alone cannot date.
   */
  readonly seen: ObservedPeriod;
  /** Double Ratchet header and ciphertext, exactly as relayed. */
  readonly message: RatchetMessage;
}

/**
 * Everything the attacker holds. Contains every secret of the stolen
 * session: it must stay in the memory of the tab.
 *
 * Unlike a legitimate peer, the attacker erases nothing: every message key it
 * derives stays in `messageKeys`, so a message it read once is read again
 * whenever it is shown again.
 */
export interface StolenStateAttacker {
  /** The victim's state exactly as copied; never advanced. */
  readonly stolen: RatchetState;
  /**
   * Copy of the victim's state used as the victim would use it, advanced by
   * each message to the victim that decrypts, Diffie-Hellman ratchet steps
   * included. The key pairs it generates never match the victim's.
   */
  readonly receiving: RatchetState;
  /**
   * Stolen sending chain key, advanced as later messages of the victim are
   * read; `null` when the victim had no sending chain (a responder that had
   * not received anything yet).
   */
  readonly sendingChainKey: SymmetricKey | null;
  /** Number of the next message key `sendingChainKey` yields. */
  readonly nextSendingNumber: number;
  /**
   * Message keys the attacker derived or used, by message (direction, ratchet
   * public key and message number).
   */
  readonly messageKeys: ReadonlyMap<string, SymmetricKey>;
  /** Associated data of the session; public (the two identity keys). */
  readonly associatedData: Uint8Array;
  /** Source of the key pairs the receiving copy generates on a ratchet step. */
  readonly random: RandomSource;
}

/**
 * Why the attacker could not read a message.
 *
 * - `MESSAGE_KEY_ERASED`: the message belongs to a chain the stolen state
 *   holds, but that chain had already moved past it when the state was
 *   copied: the victim had derived, used and erased the key of this message,
 *   and a chain key does not give back the keys before it.
 * - `CHAIN_CLOSED_BEFORE_THEFT`: the message was seen before the theft under
 *   a ratchet key the stolen state does not cover: its chain was closed and
 *   its keys erased before the state was copied.
 * - `RATCHET_KEY_AFTER_THEFT`: the message was seen after the theft under a
 *   ratchet key the stolen state does not cover: its chain depends on a
 *   ratchet private key generated after the state was copied.
 * - `AUTHENTICATION_FAILED`: the attacker holds the key this header calls
 *   for, and the ciphertext does not authenticate under it (altered message,
 *   or a message of another session).
 * - `TOO_MANY_SKIPPED_MESSAGES`: the header is more than `MAX_SKIP` messages
 *   ahead in its chain; the attacker applies the same bound as a peer.
 * - `INVALID_HEADER`: the header is malformed or names an unusable ratchet key.
 */
export type UnreadableReason =
  | 'MESSAGE_KEY_ERASED'
  | 'CHAIN_CLOSED_BEFORE_THEFT'
  | 'RATCHET_KEY_AFTER_THEFT'
  | 'AUTHENTICATION_FAILED'
  | 'TOO_MANY_SKIPPED_MESSAGES'
  | 'INVALID_HEADER';

/** Outcome of one attempt: a message counts as read only when an AEAD decryption succeeded. */
export type ReadOutcome =
  | {
      readonly read: true;
      /** Plaintext the attacker obtained. */
      readonly plaintext: Uint8Array;
    }
  | {
      readonly read: false;
      /** Why the attempt failed. */
      readonly reason: UnreadableReason;
    };

/** Result of {@link ObservedMessage | one attempt} to read a message. */
export interface ReadAttempt {
  /** Attacker to use for the next attempt; the input one is left untouched. */
  readonly attacker: StolenStateAttacker;
  /** Whether the message was read. */
  readonly outcome: ReadOutcome;
  /** What the attacker tried, step by step; holds secret keys and no plaintext. */
  readonly trace: AttackerTrace;
}
