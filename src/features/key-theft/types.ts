/**
 * Types of the key-theft simulation: what the store reads from the
 * conversation engine, the observable state it publishes and the typed
 * outcome of a theft.
 *
 * Types only. Every published state is immutable: the store builds a new
 * object on each change and never mutates one it handed out.
 */
import type {
  AttackerTrace,
  ObservedPeriod,
  UnreadableReason,
} from '../../protocol/attacker/index.ts';
import type { RandomSource } from '../../protocol/primitives/index.ts';
import type { ConversationEngineState } from '../conversation/index.ts';

/**
 * The part of the conversation engine the simulation reads. It only reads:
 * nothing here lets the store change a session, a message or the key store.
 * `ConversationEngine` satisfies it as is.
 */
export interface KeyTheftSource {
  /**
   * Returns the current state snapshot of the tab. The store takes a
   * conversation from its `conversations` record only when the pseudo is an
   * entry of the record itself, never a property the record inherits: a
   * pseudo may be `constructor`, `toString` or `__proto__`.
   */
  getState(): ConversationEngineState;
  /**
   * Subscribes to state changes.
   *
   * @param listener - Called with each new snapshot.
   * @returns A function that removes the subscription.
   */
  subscribe(listener: (state: ConversationEngineState) => void): () => void;
  /**
   * Returns the serialized Double Ratchet state of the session with a
   * correspondent, or `null` without a session.
   */
  getSerializedSessionState(peer: string): string | null;
  /** Returns the associated data of that session, or `null` without a session. */
  getSessionAssociatedData(peer: string): Uint8Array | null;
}

/** Options of a `KeyTheftStore`. */
export interface KeyTheftStoreOptions {
  /** Current time in Unix milliseconds, for the instant of the theft; defaults to `Date.now`. */
  readonly now?: () => number;
  /**
   * Source of the key pairs the attacker's copy generates when it follows a
   * ratchet step; defaults to the platform generator. Inject a deterministic
   * source only in tests.
   */
  readonly random?: RandomSource;
}

/**
 * Why the attacker, having really tried, cannot read a message: the reasons
 * of the attacker itself (`UnreadableReason` of the attacker module).
 *
 * The simulation normally shows three of them:
 * - `MESSAGE_KEY_ERASED`: the key of this message had been used and erased
 *   before the state was copied;
 * - `CHAIN_CLOSED_BEFORE_THEFT`: the whole chain of this message had been
 *   closed and erased before the state was copied;
 * - `RATCHET_KEY_AFTER_THEFT`: the message is protected by a ratchet key
 *   generated after the state was copied.
 *
 * The others (`AUTHENTICATION_FAILED`, `TOO_MANY_SKIPPED_MESSAGES`,
 * `INVALID_HEADER`) describe altered or forged envelopes and a message too
 * far ahead in its chain.
 */
export type KeyTheftUnreadableReason = UnreadableReason;

/**
 * Why the store gives no verdict on an entry of the conversation.
 *
 * - `NO_PAYLOAD`: the entry has no bytes to try. It is an envelope the engine
 *   rejected (replayed, altered, malformed), of which the tab keeps no
 *   payload. Whether the attacker could have read that envelope is not known
 *   here: the engine also rejects the replay of a message the attacker read.
 * - `INVALID_PAYLOAD`: the payload kept with the entry does not follow the
 *   wire format, so there is no header and ciphertext to hand to the
 *   attacker. Never with the conversation engine, which only lists payloads
 *   it encoded or decoded itself.
 * - `INVALID_PLAINTEXT`: the attacker's decryption succeeded, but the bytes
 *   do not follow the plaintext format, so there is no text to show; the
 *   entry is kept apart rather than counted as unreadable, since nothing
 *   failed to decrypt. Never with the conversation engine: an entry that has
 *   a payload was either written by the engine in that format (sent) or
 *   decoded by it from the same bytes before being listed (received); an
 *   envelope whose content the engine could not decode is rejected and listed
 *   without its payload.
 */
export type KeyTheftNotEvaluatedReason = 'NO_PAYLOAD' | 'INVALID_PAYLOAD' | 'INVALID_PLAINTEXT';

/**
 * What the simulation says about one message. The status is never set by a
 * rule about the conversation:
 *
 * - `readable`: an AEAD decryption by the attacker succeeded and the bytes it
 *   gave decode as a message, so there is a text to show;
 * - `unreadable`: the attacker really tried and failed, or none of the
 *   stolen keys applies to the message;
 * - `not-evaluated`: there is no verdict to show, for one of the reasons of
 *   `KeyTheftNotEvaluatedReason`. The entry counts neither as readable nor as
 *   unreadable.
 */
export type KeyTheftVerdict =
  | {
      readonly status: 'readable';
      /** Text recovered by the attacker from the ciphertext. */
      readonly text: string;
      /** Sending time recovered with it, in Unix milliseconds (sender's clock). */
      readonly sentAt: number;
    }
  | {
      readonly status: 'unreadable';
      /** Why the attempt failed. */
      readonly reason: KeyTheftUnreadableReason;
    }
  | {
      readonly status: 'not-evaluated';
      /** Why there is no verdict. */
      readonly reason: KeyTheftNotEvaluatedReason;
    };

/** One message of the conversation, as the attacker experienced it. */
export interface KeyTheftMessage {
  /** Identifier of the message in the conversation; unique per direction. */
  readonly id: string;
  /** Whether the victim (the local identity) wrote the message or received it. */
  readonly direction: 'sent' | 'received';
  /**
   * Whether the message was already in the victim's conversation when the
   * state was copied. A message of the correspondent that was still in
   * transit at that instant counts as `after-theft`.
   */
  readonly period: ObservedPeriod;
  /** What the simulation says about the message. */
  readonly verdict: KeyTheftVerdict;
  /**
   * What the attacker tried, step by step; `null` when no attempt was made
   * (`NO_PAYLOAD`, `INVALID_PAYLOAD`). Holds keys of the stolen session,
   * flagged `secret`: it must stay in the tab.
   */
  readonly trace: AttackerTrace | null;
}

/** Number of messages of one period, by verdict. */
export interface KeyTheftPeriodCounts {
  /** Messages the attacker read. */
  readonly readable: number;
  /** Messages the attacker tried and could not read. */
  readonly unreadable: number;
  /** Entries without a verdict; counted apart, in neither of the two above. */
  readonly notEvaluated: number;
}

/**
 * Counters of the simulation. `total` is `readable + unreadable +
 * notEvaluated`, and each of those three is the sum of its two periods.
 */
export interface KeyTheftCounts {
  /** Entries of the conversation, every one included. */
  readonly total: number;
  /** Messages the attacker read. */
  readonly readable: number;
  /** Messages the attacker tried and could not read. */
  readonly unreadable: number;
  /** Entries without a verdict; counted apart, in neither of the two above. */
  readonly notEvaluated: number;
  /** Messages that were in the conversation when the state was copied. */
  readonly beforeTheft: KeyTheftPeriodCounts;
  /** Messages that appeared afterwards. */
  readonly afterTheft: KeyTheftPeriodCounts;
}

/**
 * The two moments at which the session heals after the theft, each located
 * by the first message, in conversation order, that appeared after the theft
 * and that the attacker cannot read because of a ratchet key generated after
 * the theft (`RATCHET_KEY_AFTER_THEFT`).
 */
export interface KeyTheftRecovery {
  /**
   * First such message sent by the victim: the victim has renewed its
   * ratchet key. `null` until it happens.
   */
  readonly victimMessageId: string | null;
  /**
   * First such message received from the correspondent: the correspondent
   * has received a message under the victim's new key and renewed its own.
   * From there on, nothing is readable in either direction. `null` until it
   * happens.
   */
  readonly peerMessageId: string | null;
}

/**
 * Observable state of the simulation.
 *
 * The store leaves `stolen` for `idle` on `reset()`, and by itself as soon as
 * the engine is closed (whatever the reason: stopped, room left, refused by
 * the relay, same identity connected elsewhere) or its state shows no session
 * any more with the correspondent. A reconnection to the relay changes
 * nothing.
 *
 * A session that the engine replaces by another one while staying open is
 * not detected: when the correspondent opens a new session (for instance a
 * simultaneous opening that the local side lost, or a new identity key), the
 * conversation still has a session, so the store stays `stolen` with the copy
 * of a session the tab no longer holds. The simulation goes on against that
 * copy, and the messages of the new session are unreadable for the attacker,
 * which is what holding the old state gives; their ratchet keys were
 * generated after the theft, so they locate `recovery` like any other such
 * message.
 */
export type KeyTheftState =
  | {
      /** No theft is being simulated; the store holds no copy and no key. */
      readonly status: 'idle';
    }
  | {
      /** A session state was copied; every message is evaluated against it. */
      readonly status: 'stolen';
      /** Pseudo of the correspondent whose session with the victim was copied. */
      readonly peer: string;
      /** Instant of the theft, in Unix milliseconds. */
      readonly stolenAt: number;
      /**
       * The copy itself: the serialized Double Ratchet state of the victim at
       * the instant of the theft, as the Double Ratchet `deserializeState`
       * accepts it. Every secret of the session at that instant: it must stay
       * in the tab.
       */
      readonly stolenSessionState: string;
      /**
       * Every entry of the conversation, in conversation order, rejected
       * envelopes included (they are `not-evaluated`).
       */
      readonly messages: readonly KeyTheftMessage[];
      /** Counters over `messages`. */
      readonly counts: KeyTheftCounts;
      /** Where the session heals. */
      readonly recovery: KeyTheftRecovery;
    };

/**
 * Result of asking for a theft.
 *
 * - `NO_SESSION`: the tab runs no session with this correspondent, so there
 *   is no state to copy: none was opened yet, or the engine is closed (a
 *   closed engine may still hold a session in memory; it is not stolen from).
 *   `KeyTheftStore.canSteal` tells it beforehand.
 */
export type StealOutcome =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'NO_SESSION' };
