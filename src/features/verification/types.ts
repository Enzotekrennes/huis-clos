/**
 * Types of the verification store: what it reads from the conversation
 * engine, the observable state it publishes for each correspondent, and the
 * outcome of an identity key lookup.
 *
 * Types only. Every published state is immutable: the store builds a new
 * object on each change and never mutates one it handed out. Everything in
 * it is public information: identity public keys and numbers derived from
 * them, never a private key.
 */
import type { SafetyNumber } from '../../protocol/fingerprint/index.ts';
import type { Ed25519PublicKey } from '../../protocol/primitives/index.ts';
import type { ConversationEngineState } from '../conversation/index.ts';
import type { VerificationOutcome } from '../keystore/index.ts';

/**
 * The part of the conversation engine the store uses. `ConversationEngine`
 * satisfies it as is; tests may pass any object with the same behaviour.
 */
export interface VerificationSource {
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
   * Returns the identity key the visitor last verified for a correspondent;
   * `null` without a session, when it was never verified, and once the
   * verification was withdrawn.
   */
  getVerifiedIdentityKey(peer: string): Ed25519PublicKey | null;
  /**
   * Returns the identity key of a correspondent: the one of the session, or
   * without a session the one the relay announces; `null` when the pseudo is
   * not registered. Rejects when the relay cannot be asked.
   */
  requestPeerIdentityKey(peer: string): Promise<Ed25519PublicKey | null>;
  /** Records that the visitor verified an identity key of a correspondent. */
  markVerified(peer: string, identityKey: Ed25519PublicKey): Promise<VerificationOutcome>;
  /** Withdraws the verification of a correspondent; `false` without a session. */
  markUnverified(peer: string): Promise<boolean>;
}

/**
 * Where a conversation stands.
 *
 * - `unverified`: the safety number was never confirmed, or the confirmation
 *   was withdrawn. Also the status of a correspondent without a session:
 *   there is nothing to mark yet.
 * - `verified`: the visitor confirmed the safety number of the identity key
 *   the session holds right now.
 * - `key-changed`: the visitor had confirmed a safety number, and the
 *   correspondent's identity key was replaced since: the confirmation no
 *   longer holds. It stays so, across reloads, until the new number is
 *   confirmed or the verification is withdrawn.
 */
export type VerificationStatus = 'unverified' | 'verified' | 'key-changed';

/**
 * Where the identity key behind a safety number comes from.
 *
 * - `session`: the key of the current session, the one messages are really
 *   encrypted for.
 * - `relay`: there is no session yet; the key is the one the relay announced
 *   when it was last asked (`lookUpIdentityKey`). It is a preview: the
 *   session opened later may hold another key.
 */
export type IdentityKeySource = 'session' | 'relay';

/**
 * Progress of the lookup of a correspondent's identity key on the relay,
 * which only matters while there is no session.
 *
 * - `idle`: nothing is in progress.
 * - `pending`: the relay was asked and has not answered yet.
 * - `failed`: the last lookup did not get an answer; it can be tried again.
 * - `not-registered`: the relay answered that the pseudo is not registered.
 */
export type IdentityKeyLookup = 'idle' | 'pending' | 'failed' | 'not-registered';

/** What the store shows about one correspondent. */
export interface CorrespondentVerification {
  /** Pseudo of the correspondent. */
  readonly peer: string;
  /** Where the conversation stands. */
  readonly status: VerificationStatus;
  /**
   * Identity public key the safety number is computed from; `null` while
   * none is known: no session, and the relay was not asked or gave no key.
   */
  readonly identityKey: Ed25519PublicKey | null;
  /** Where `identityKey` comes from; `null` while it is `null`. */
  readonly keySource: IdentityKeySource | null;
  /**
   * Safety number of the local identity key and `identityKey`; `null` while
   * either is unknown. Both correspondents see the same number exactly when
   * each holds the real key of the other.
   */
  readonly safetyNumber: SafetyNumber | null;
  /**
   * With the status `key-changed`, the safety number the visitor had
   * confirmed, computed from the replaced key, to show beside the current
   * one; `null` otherwise. It equals `safetyNumber` in the one case where
   * the key changed and then came back to the confirmed one.
   */
  readonly verifiedSafetyNumber: SafetyNumber | null;
  /** Progress of the relay lookup; `idle` once a session exists. */
  readonly lookup: IdentityKeyLookup;
}

/** Observable state of the store. */
export interface VerificationState {
  /** Local Ed25519 identity public key; `null` until the engine loaded its keys. */
  readonly localIdentityKey: Ed25519PublicKey | null;
  /**
   * One entry per conversation of the engine, by correspondent pseudo. A Map,
   * because a pseudo may be the name of a property every plain object
   * inherits (`constructor`, `__proto__`…).
   */
  readonly correspondents: ReadonlyMap<string, CorrespondentVerification>;
}

/**
 * Outcome of `lookUpIdentityKey`.
 *
 * - `session`: nothing was asked, the session already holds the key.
 * - `found`: the relay announced a key; the entry now shows its safety number.
 * - `not-registered`: the pseudo is not registered in the room.
 */
export type IdentityKeyLookupOutcome = 'session' | 'found' | 'not-registered';
