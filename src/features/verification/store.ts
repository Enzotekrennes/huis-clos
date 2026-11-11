/**
 * `VerificationStore`: observable store of the identity verification of one
 * tab, plugged on its conversation engine.
 *
 * For each correspondent it publishes the safety number to compare, where
 * the conversation stands (`unverified`, `verified`, `key-changed`) and, when
 * a confirmed key was replaced, the number that had been confirmed. The
 * number comes from the identity key of the session when there is one; before
 * any session, `lookUpIdentityKey` asks the relay which key it announces, so
 * two visitors can compare numbers before the first message. `markVerified`
 * and `markUnverified` record the visitor's decision through the engine,
 * which stores it with the session.
 *
 * Data only: no React, no DOM. The store keeps nothing of its own but the
 * relay's answers for correspondents without a session; everything else is
 * read from the engine each time the engine publishes, and the store only
 * listens to the engine while it has listeners itself. A safety number says
 * that two keys are the same on both sides: it is the visitor's comparison,
 * outside this application, that gives it its value.
 */
import { computeSafetyNumber, type SafetyNumber } from '../../protocol/fingerprint/index.ts';
import { constantTimeEqual, type Ed25519PublicKey } from '../../protocol/primitives/index.ts';
import type { ConversationState } from '../conversation/index.ts';
import type { VerificationOutcome } from '../keystore/index.ts';
import type {
  CorrespondentVerification,
  IdentityKeyLookup,
  IdentityKeyLookupOutcome,
  VerificationSource,
  VerificationState,
  VerificationStatus,
} from './types.ts';

/** What the relay last answered about a correspondent without a session. */
interface LookupRecord {
  /** Progress of the latest lookup. */
  readonly lookup: IdentityKeyLookup;
  /** Key the relay announced the last time it answered with one. */
  readonly identityKey: Ed25519PublicKey | null;
  /** Identity of the lookup in progress, to ignore the answer of an older one. */
  readonly request: object | null;
}

/** State of a store whose engine has loaded nothing yet. */
const EMPTY_STATE: VerificationState = { localIdentityKey: null, correspondents: new Map() };

/**
 * Tells whether two identity keys, either possibly unknown, are the same.
 *
 * @param first - One key, or `null`.
 * @param second - Another key, or `null`.
 * @returns `true` when both are `null` or hold the same bytes.
 */
function sameKey(first: Ed25519PublicKey | null, second: Ed25519PublicKey | null): boolean {
  if (first === null || second === null) {
    return first === second;
  }
  return constantTimeEqual(first, second);
}

/**
 * Tells whether two entries show the same thing.
 *
 * @param first - One entry.
 * @param second - Another entry.
 * @returns `true` when every field holds the same value.
 */
function sameEntry(first: CorrespondentVerification, second: CorrespondentVerification): boolean {
  return (
    first.peer === second.peer &&
    first.status === second.status &&
    first.keySource === second.keySource &&
    first.lookup === second.lookup &&
    sameKey(first.identityKey, second.identityKey) &&
    first.safetyNumber?.digits === second.safetyNumber?.digits &&
    first.verifiedSafetyNumber?.digits === second.verifiedSafetyNumber?.digits
  );
}

/**
 * Computes a safety number when both keys are known.
 *
 * @param localIdentityKey - Local identity public key, or `null`.
 * @param identityKey - Identity public key held for the correspondent, or `null`.
 * @returns The number, or `null` while either key is unknown.
 */
function safetyNumberOf(
  localIdentityKey: Ed25519PublicKey | null,
  identityKey: Ed25519PublicKey | null,
): SafetyNumber | null {
  return localIdentityKey === null || identityKey === null
    ? null
    : computeSafetyNumber(localIdentityKey, identityKey);
}

/**
 * Identity verification of the correspondents of one tab.
 *
 * `subscribe` and `getState` fit React's `useSyncExternalStore`: `getState`
 * returns the same object until something it shows changes. Listeners run
 * synchronously and must not throw.
 */
export class VerificationStore {
  private state: VerificationState = EMPTY_STATE;
  private readonly listeners = new Set<() => void>();
  /** Removes the subscription to the engine; `null` while the store has no listener. */
  private unsubscribeFromSource: (() => void) | null = null;
  /** Answers of the relay, by pseudo, for correspondents without a session. */
  private readonly lookups = new Map<string, LookupRecord>();

  /**
   * Builds the store; nothing is read from the engine until the first
   * `getState()` or `subscribe()`.
   *
   * @param source - Conversation engine of the tab.
   */
  constructor(private readonly source: VerificationSource) {}

  /**
   * Returns the current state.
   *
   * @returns The state, brought up to date with the engine; the same object
   *   until something it shows changes.
   */
  getState(): VerificationState {
    if (this.unsubscribeFromSource === null) {
      // Nobody is told about engine changes while nobody listens: the state
      // is then brought up to date on demand.
      this.synchronize();
    }
    return this.state;
  }

  /**
   * Subscribes to state changes.
   *
   * @param listener - Called after each change; read `getState()` from it.
   * @returns A function that removes the subscription.
   * @remarks The store listens to the engine from its first listener until
   *   its last one is removed.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.unsubscribeFromSource === null) {
      this.unsubscribeFromSource = this.source.subscribe(() => {
        this.update();
      });
      this.synchronize();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.unsubscribeFromSource?.();
        this.unsubscribeFromSource = null;
      }
    };
  }

  /**
   * Asks the relay which identity key it announces for a correspondent
   * without a session, so that its safety number can be shown and compared
   * before the first message. With a session nothing is asked: the entry
   * already shows the key of the session.
   *
   * The key is the relay's answer at that instant, shown with the source
   * `relay`; calling again asks again. It consumes none of the
   * correspondent's one-time prekeys and opens no session.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns `session`, `found` or `not-registered`; see
   *   `IdentityKeyLookupOutcome`.
   * @throws {Error} Whatever the engine rejects with (a `ConversationError`:
   *   `RELAY_OFFLINE`, `RELAY_FAILURE`, `INVALID_PEER`, `NOT_STARTED`,
   *   `ENGINE_CLOSED`); the entry then shows the lookup as `failed` and keeps
   *   the key of an earlier answer, if any.
   * @remarks Sends an `identity.request` frame through the engine. Publishes
   *   the state when the lookup starts and when it ends.
   */
  async lookUpIdentityKey(peer: string): Promise<IdentityKeyLookupOutcome> {
    if (this.sessionKeyOf(peer) !== null) {
      return 'session';
    }
    const request = {};
    this.lookups.set(peer, {
      lookup: 'pending',
      identityKey: this.lookups.get(peer)?.identityKey ?? null,
      request,
    });
    this.update();
    let identityKey: Ed25519PublicKey | null;
    try {
      identityKey = await this.source.requestPeerIdentityKey(peer);
    } catch (error) {
      this.settleLookup(peer, request, (previous) => ({
        lookup: 'failed',
        identityKey: previous.identityKey,
        request: null,
      }));
      throw error;
    }
    if (this.sessionKeyOf(peer) !== null) {
      // A session was opened in the meantime: its key is the one shown.
      this.settleLookup(peer, request, () => null);
      return 'session';
    }
    this.settleLookup(peer, request, () => ({
      lookup: identityKey === null ? 'not-registered' : 'idle',
      identityKey,
      request: null,
    }));
    return identityKey === null ? 'not-registered' : 'found';
  }

  /**
   * Records that the visitor compared the safety number of a correspondent
   * and found it identical on both sides.
   *
   * @param peer - Pseudo of the correspondent.
   * @param identityKey - Identity key of the entry whose number was
   *   compared (`CorrespondentVerification.identityKey`), so a key replaced
   *   in the meantime is never marked verified by mistake.
   * @returns `verified`; `identity-key-mismatch` when the session now holds
   *   another key (nothing is recorded); `no-session` when there is no
   *   session with this correspondent, a key announced by the relay
   *   included: only the key of a session can be marked.
   * @throws {Error} Whatever the engine rejects with (a `ConversationError`:
   *   `NOT_STARTED`, `ENGINE_CLOSED`, `STORAGE_FAILED`).
   * @remarks The engine writes the decision to the key store, then publishes
   *   its state, which this store follows.
   */
  markVerified(peer: string, identityKey: Ed25519PublicKey): Promise<VerificationOutcome> {
    return this.source.markVerified(peer, identityKey);
  }

  /**
   * Withdraws the verification of a correspondent: the status returns to
   * `unverified`, also from `key-changed`, and the confirmed key is forgotten.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns `true` when a session exists (now unverified); `false` otherwise.
   * @throws {Error} Whatever the engine rejects with (a `ConversationError`:
   *   `NOT_STARTED`, `ENGINE_CLOSED`, `STORAGE_FAILED`).
   * @remarks The engine writes the decision to the key store, then publishes
   *   its state, which this store follows.
   */
  markUnverified(peer: string): Promise<boolean> {
    return this.source.markUnverified(peer);
  }

  /**
   * Returns the identity key of the session with a correspondent, as the
   * engine shows it right now.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The key, or `null` when the engine shows no session with it.
   */
  private sessionKeyOf(peer: string): Ed25519PublicKey | null {
    const { conversations } = this.source.getState();
    // Only an entry of the record itself counts: a pseudo may be the name of
    // a property that a record with a prototype would inherit.
    return Object.hasOwn(conversations, peer)
      ? (conversations[peer]?.peerIdentityKey ?? null)
      : null;
  }

  /**
   * Ends a lookup, unless a more recent one replaced it.
   *
   * @param peer - Pseudo of the correspondent.
   * @param request - Identity of the lookup that ends.
   * @param settle - Builds the record to keep from the one in progress;
   *   `null` to forget the correspondent.
   * @remarks Publishes the state when it changed.
   */
  private settleLookup(
    peer: string,
    request: object,
    settle: (previous: LookupRecord) => LookupRecord | null,
  ): void {
    const current = this.lookups.get(peer);
    if (current?.request !== request) {
      return;
    }
    const settled = settle(current);
    if (settled === null) {
      this.lookups.delete(peer);
    } else {
      this.lookups.set(peer, settled);
    }
    this.update();
  }

  /**
   * Describes one correspondent from the engine's conversation and from the
   * relay's last answer.
   *
   * @param conversation - Conversation as the engine shows it.
   * @param localIdentityKey - Local identity public key, or `null`.
   * @returns The entry of the correspondent.
   */
  private describe(
    conversation: ConversationState,
    localIdentityKey: Ed25519PublicKey | null,
  ): CorrespondentVerification {
    const { peer } = conversation;
    const sessionKey = conversation.peerIdentityKey;
    if (sessionKey === null) {
      const record = this.lookups.get(peer);
      const identityKey = record?.identityKey ?? null;
      return {
        peer,
        status: 'unverified',
        identityKey,
        keySource: identityKey === null ? null : 'relay',
        safetyNumber: safetyNumberOf(localIdentityKey, identityKey),
        verifiedSafetyNumber: null,
        lookup: record?.lookup ?? 'idle',
      };
    }
    const verifiedIdentityKey = this.source.getVerifiedIdentityKey(peer);
    let status: VerificationStatus = 'unverified';
    if (conversation.verification === 'verified') {
      status = 'verified';
    } else if (verifiedIdentityKey !== null) {
      status = 'key-changed';
    }
    return {
      peer,
      status,
      identityKey: sessionKey,
      keySource: 'session',
      safetyNumber: safetyNumberOf(localIdentityKey, sessionKey),
      verifiedSafetyNumber:
        status === 'key-changed' ? safetyNumberOf(localIdentityKey, verifiedIdentityKey) : null,
      lookup: 'idle',
    };
  }

  /**
   * Rebuilds the state from the engine, keeping every object that shows the
   * same thing as before.
   *
   * @returns `true` when the state was replaced; `false` when nothing it
   *   shows changed, in which case the state is the same object as before.
   * @remarks Forgets the relay's answer for a correspondent once a session
   *   holds its key.
   */
  private synchronize(): boolean {
    const engineState = this.source.getState();
    const previous = this.state;
    const correspondents = new Map<string, CorrespondentVerification>();
    let changed =
      !sameKey(engineState.localIdentityKey, previous.localIdentityKey) ||
      Object.keys(engineState.conversations).length !== previous.correspondents.size;
    for (const conversation of Object.values(engineState.conversations)) {
      if (conversation.peerIdentityKey !== null) {
        this.lookups.delete(conversation.peer);
      }
      const described = this.describe(conversation, engineState.localIdentityKey);
      const known = previous.correspondents.get(conversation.peer);
      if (known !== undefined && sameEntry(known, described)) {
        correspondents.set(conversation.peer, known);
      } else {
        correspondents.set(conversation.peer, described);
        changed = true;
      }
    }
    if (changed) {
      this.state = { localIdentityKey: engineState.localIdentityKey, correspondents };
    }
    return changed;
  }

  /** Brings the state up to date and notifies the listeners when it changed. */
  private update(): void {
    if (!this.synchronize()) {
      return;
    }
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
