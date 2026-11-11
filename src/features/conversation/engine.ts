/**
 * `ConversationEngine`: everything one tab does as one identity
 * (`roomId/pseudo`), without React. It ties the protocol (X3DH, Double
 * Ratchet), the key store (IndexedDB) and the relay client together, and is
 * the only thing the interface talks to.
 *
 * It takes the identity lock, loads or creates the identity keys, connects
 * to the relay, opens sessions on first send, encrypts and decrypts, persists
 * the session state with each message before acknowledging an envelope,
 * resends pending messages after a reconnection or a reload, and publishes
 * an immutable state snapshot on every change.
 *
 * Every operation that reads or writes a session runs in one serial queue,
 * so two messages never advance the same ratchet state concurrently. Full
 * educational traces stay in memory; only their public part is persisted.
 * Fingerprints and the key-theft attacker are not here. The intruder of the
 * interception demo is this same engine: the `intruder` option only changes
 * what it declares when it registers, and the relay does the rest.
 *
 * Two things a correspondent or another tab could otherwise impose are
 * bounded here. Time: the sending time a message declares is kept at most
 * `MAX_CLOCK_LEAD_MS` after the local time of reception, and nothing written
 * here is stamped further ahead of the local clock than that. Identity: two
 * tabs of one browser share IndexedDB, so the engine holds a lock named
 * after its identity from `start()` until it closes, and a tab that finds
 * the lock held is refused instead of taking the identity over.
 */
import {
  asEd25519PublicKey,
  base64UrlToBytes,
  ed25519Sign,
  bytesToBase64Url,
  constantTimeEqual,
  systemRandomSource,
  type Ed25519PublicKey,
  type RandomSource,
} from '../../protocol/primitives/index.ts';
import {
  generateOneTimePrekeys,
  generateRecipientKeys,
  toPublishedKeys,
  type OneTimePrekeyPair,
  type RecipientPrivateKeys,
} from '../../protocol/x3dh/index.ts';
import { pseudoSchema } from '../../shared/frames.ts';
import { MAX_ONE_TIME_PREKEYS_PER_FRAME } from '../../shared/limits.ts';
import {
  KeystoreError,
  MAX_MESSAGE_TIMESTAMP_MS,
  addOneTimePrekeys,
  browserLockManager,
  claimIdentityLock,
  clearSessionVerification,
  clearTabIdentity,
  createIdentityKeys,
  eraseIdentityData,
  listMessages,
  listSessionPeers,
  loadIdentityKeys,
  loadSession,
  markSessionVerified,
  openKeystoreDatabase,
  saveMessage,
  saveSessionWithMessage,
  storeTabIdentity,
  updateMessageDelivery,
  type IdentityLockClaim,
  type IdentityLockManager,
  type IdentityLockOutcome,
  type KeystoreDatabase,
  type SessionVerification,
  type TabIdentity,
  type TabIdentityStorage,
  type VerificationOutcome,
} from '../keystore/index.ts';
import {
  RelayClientError,
  createRelayClient,
  systemClock,
  type DeliveredEnvelope,
  type RelayClient,
  type RelayClock,
  type RelayCloseReason,
  type RelayConnectionState,
  type RelayParticipant,
  type RelayRegistration,
} from '../relay-client/index.ts';
import {
  CLIENT_ID_BYTES,
  FIRST_ONE_TIME_PREKEY_ID,
  MAX_CLOCK_LEAD_MS,
  ONE_TIME_PREKEY_BATCH_SIZE,
  ONE_TIME_PREKEY_REPLENISH_THRESHOLD,
  SIGNED_PREKEY_ID,
} from './constants.ts';
import { ConversationError } from './errors.ts';
import { encodeMessageText } from './plaintext.ts';
import {
  fromStoredMessage,
  fromStoredSession,
  serializedRatchetState,
  toSessionSnapshot,
  toStoredMessage,
  type EngineSession,
} from './records.ts';
import { openEnvelope, openInitiatorSession, sealMessage } from './sessions.ts';
import type { OperationTrace } from './trace.ts';
import type {
  ConversationEngineOptions,
  ConversationEngineState,
  ConversationEvent,
  ConversationMessage,
  ConversationState,
  EngineCloseReason,
  EngineConnection,
  EngineServerViewRelay,
  HeldEnvelope,
  MessageFailure,
  RoomParticipant,
} from './types.ts';

/** Relay failures after which a pending message simply waits for the next connection. */
const TRANSIENT_SEND_FAILURES: ReadonlySet<string> = new Set([
  'NOT_CONNECTED',
  'CONNECTION_LOST',
  'CLIENT_CLOSED',
]);

/** Number of random bytes drawn for one reconnection jitter value. */
const JITTER_BYTES = 4;

/** Everything the engine keeps in memory about one correspondent. */
interface ConversationRecord {
  /** Pseudo of the correspondent. */
  readonly peer: string;
  /** Current session, `null` until one is opened. */
  session: EngineSession | null;
  /** Verification status stored with the session. */
  verification: SessionVerification;
  /** Identity key the verification was last granted for, as stored. */
  verifiedIdentityKey: Ed25519PublicKey | null;
  /** Set when a new session arrived under another identity key since the engine started. */
  identityKeyChangeSeen: boolean;
  /** Messages ordered by timestamp, ties in local order of arrival. */
  messages: ConversationMessage[];
  /** Identifiers of the envelopes already processed, for deduplication. */
  readonly receivedIds: Set<string>;
}

/** What an operation needs once the engine is started and not closed. */
interface LiveEngine {
  readonly database: KeystoreDatabase;
  readonly keys: RecipientPrivateKeys;
  readonly relay: RelayClient;
}

/**
 * Wraps any failure in the engine's typed error.
 *
 * @param cause - Whatever was thrown.
 * @returns The same error when it already is a `ConversationError`;
 *   `STORAGE_FAILED` for a key store error, `RELAY_FAILURE` for a relay
 *   client error, `INTERNAL_ERROR` otherwise. The original is kept as `cause`.
 */
function toConversationError(cause: unknown): ConversationError {
  if (cause instanceof ConversationError) {
    return cause;
  }
  if (cause instanceof KeystoreError) {
    return new ConversationError(
      'STORAGE_FAILED',
      `The local key store failed (${cause.code}): ${cause.message}`,
      { cause },
    );
  }
  if (cause instanceof RelayClientError) {
    return new ConversationError(
      'RELAY_FAILURE',
      `The relay reported a failure (${cause.code}): ${cause.message}`,
      { cause },
    );
  }
  return new ConversationError(
    'INTERNAL_ERROR',
    'The conversation engine failed unexpectedly; see the attached cause.',
    { cause },
  );
}

/**
 * Finds the browser's `sessionStorage`, when there is one.
 *
 * @returns The storage, or `undefined` outside a browser or when access is blocked.
 */
function browserTabStorage(): TabIdentityStorage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    // Reading the property throws when site data is blocked: the tab then
    // simply does not remember its identity across reloads.
    return undefined;
  }
}

/**
 * Creates an empty record that inherits nothing, to index values by a string
 * someone else chose. A pseudo may be `toString`, `constructor` or
 * `__proto__`: on a plain object, reading such a key finds an inherited
 * property instead of `undefined`, and writing `__proto__` creates no entry.
 *
 * @returns A record without a prototype, hence without any inherited key.
 */
function createBareRecord<Value>(): Record<string, Value> {
  // `Object.create` is typed as returning `any`; the object has no key and
  // no prototype, which is what the record type describes.
  return Object.create(null) as Record<string, Value>;
}

/**
 * Builds what the engine hands out of its relay client for the server view:
 * an object limited to the connection state, the server-view frames, the
 * subscription, the refusals of a snapshot request and the request for an
 * immediate connection attempt. The client itself is not handed out, so
 * nothing else of it (envelopes, key bundles, registration) can be reached
 * through the result.
 *
 * @param relay - Relay client of the engine.
 * @returns A frozen object whose eight functions call the client's.
 */
function toServerViewRelay(relay: RelayClient): EngineServerViewRelay {
  return Object.freeze<EngineServerViewRelay>({
    getState: () => relay.getState(),
    onState: (listener) => relay.onState(listener),
    onServerViewSnapshot: (listener) => relay.onServerViewSnapshot(listener),
    onServerViewEvent: (listener) => relay.onServerViewEvent(listener),
    subscribeServerView: (onSent) => relay.subscribeServerView(onSent),
    unsubscribeServerView: () => relay.unsubscribeServerView(),
    onServerViewRefusal: (listener) => relay.onServerViewRefusal(listener),
    reconnectNow: () => relay.reconnectNow(),
  });
}

/**
 * Inserts a message at its place: after every message whose timestamp is
 * lower or equal, so equal timestamps keep their order of arrival.
 *
 * @param messages - Ordered list, modified in place.
 * @param message - Message to insert.
 */
function insertOrdered(messages: ConversationMessage[], message: ConversationMessage): void {
  let index = messages.length;
  while (index > 0 && (messages[index - 1]?.timestamp ?? 0) > message.timestamp) {
    index -= 1;
  }
  messages.splice(index, 0, message);
}

/**
 * Engine of one tab identity. Build it with `createConversationEngine`,
 * subscribe, then call `start()`.
 *
 * Listeners run synchronously and must not throw.
 */
export class ConversationEngine {
  private readonly identity: TabIdentity;
  private readonly clock: RelayClock;
  private readonly random: RandomSource;
  private readonly tabStorage: TabIdentityStorage | undefined;

  private state: ConversationEngineState;
  private readonly stateListeners = new Set<(state: ConversationEngineState) => void>();
  private readonly eventListeners = new Set<(event: ConversationEvent) => void>();

  private database: KeystoreDatabase | null = null;
  private keys: RecipientPrivateKeys | null = null;
  private relay: RelayClient | null = null;
  /** What `getServerViewRelay` hands out of `relay`; built with it, once. */
  private serverViewRelay: EngineServerViewRelay | null = null;

  /** Lock manager of the tab; `null` when nothing can lock the identity. */
  private readonly lockManager: IdentityLockManager | null;
  /** Claim on the identity lock, from `start()` until the lock is given back. */
  private lockClaim: IdentityLockClaim | null = null;
  /** Set when another tab was found running this identity: its data is never touched. */
  private heldElsewhere = false;

  private connection: EngineConnection = { status: 'idle' };
  private participants: RoomParticipant[] = [];
  private readonly conversations = new Map<string, ConversationRecord>();

  private capricious = false;
  /** Messages retained by the capricious network mode, oldest first. */
  private held: { messageId: string; peer: string }[] = [];
  /** Identifiers of the envelopes handed to the relay client and not settled yet. */
  private readonly inFlight = new Set<string>();

  /** Tail of the serial operation queue. */
  private queue: Promise<void> = Promise.resolve();

  private started = false;
  private closed = false;
  /** Whether this engine generated the identity keys, as opposed to loading them. */
  private createdKeys = false;
  /** Whether the relay ever authenticated this engine. */
  private everOnline = false;
  /** Last connection attempt number reported by the relay client. */
  private attempt = 0;
  /** Unused one-time prekeys the relay is believed to hold for this identity. */
  private relayPrekeyCount = 0;
  /** Highest one-time prekey identifier generated by this engine. */
  private lastPrekeyId = 0;

  /**
   * Builds an idle engine; nothing is read or opened until `start()`.
   *
   * @param options - Tab identity and optional injected dependencies.
   */
  constructor(private readonly options: ConversationEngineOptions) {
    this.identity = options.identity;
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? systemRandomSource;
    this.tabStorage = options.tabStorage ?? browserTabStorage();
    this.lockManager = options.locks === undefined ? browserLockManager() : options.locks;
    this.state = this.buildState();
  }

  // --- Observation ---------------------------------------------------------

  /**
   * Returns the current state snapshot.
   *
   * @returns An immutable snapshot; a new object is published on each change.
   */
  getState(): ConversationEngineState {
    return this.state;
  }

  /**
   * Subscribes to state changes.
   *
   * @param listener - Called with each new snapshot.
   * @returns A function that removes the subscription.
   */
  subscribe(listener: (state: ConversationEngineState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  /**
   * Subscribes to one-off events: a correspondent's identity key changed, a
   * session lost a simultaneous opening, or a background operation failed.
   *
   * @param listener - Called with each event.
   * @returns A function that removes the subscription.
   */
  onEvent(listener: (event: ConversationEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /**
   * Waits until every operation queued so far has completed: envelopes
   * received, messages stored, delivery states written.
   *
   * @returns Resolves when the queue is empty; never rejects.
   */
  async whenIdle(): Promise<void> {
    let tail: Promise<void>;
    do {
      tail = this.queue;
      await tail;
    } while (tail !== this.queue);
  }

  // --- Lifecycle -----------------------------------------------------------

  /**
   * Starts the engine: takes the identity lock, opens the key store, loads
   * the identity keys or creates them, restores sessions and history, then
   * connects to the relay.
   *
   * The lock comes first and is not waited for. When another tab of this
   * browser already runs this identity, the engine closes with the reason
   * `pseudo-taken`: nothing of the identity is read, written or erased, the
   * tab identity is not remembered and the relay is not contacted. Only an
   * engine of this same tab is waited for: it hands the lock over as it
   * stops, so successive engines of one tab never refuse each other. Without
   * a lock manager (see the `locks` option) nothing is locked.
   *
   * @returns Resolves once the local state is restored and the connection
   *   attempt has begun, or once the engine closed because the identity is
   *   in use in another tab, or because `stop()` or `leave()` was called
   *   meanwhile. Being online, or refused (`pseudo-taken`, `room-full`…), is
   *   reported through the state.
   * @throws {ConversationError} `ALREADY_STARTED` on a second call,
   *   `ENGINE_CLOSED` after `stop()` or `leave()`;
   *   `INVALID_PEER` when the engine was given an intruder's target that is
   *   not a well-formed pseudo or is its own pseudo, before anything is
   *   locked, created or sent; `STORAGE_FAILED` or `CORRUPT_LOCAL_DATA` when
   *   the key store cannot be opened or read. In those last three cases the
   *   engine is closed with reason `failed`.
   * @remarks Requests a Web Lock, held until the engine closes; writes
   *   private keys to IndexedDB on first use, remembers the tab identity in
   *   `sessionStorage`, and opens a WebSocket.
   */
  async start(): Promise<void> {
    if (this.started) {
      throw new ConversationError(
        'ALREADY_STARTED',
        'The conversation engine was already started.',
      );
    }
    this.assertNotClosed();
    this.started = true;
    this.setConnection({ status: 'starting' });
    try {
      this.assertIntruderTarget();
      // Claimed here, synchronously, rather than inside the queued operation:
      // an engine of this tab that is stopping then sees this claim before it
      // gives the lock back, and hands it over instead of freeing it.
      this.claimIdentity();
      await this.run(async () => {
        if (await this.ownsIdentity()) {
          await this.loadLocalState();
        }
      });
    } catch (cause) {
      const error = toConversationError(cause);
      this.closed = true;
      this.database?.close();
      this.database = null;
      await this.releaseIdentity();
      this.setConnection({ status: 'closed', reason: { kind: 'failed', error } });
      throw error;
    }
    if (!this.closed) {
      this.connectRelay();
    }
  }

  /**
   * Stops the engine and keeps every local data, as a tab that closes would:
   * a new engine on the same identity restores sessions and history.
   *
   * @returns Resolves once the relay connection and the key store are closed
   *   and the identity lock is given back: handed to an engine of this tab
   *   that already waits for it, or freed, in which case another tab asking
   *   right afterwards obtains it. An engine still waiting for the lock is
   *   stopped at once.
   * @remarks Closes the WebSocket and the IndexedDB connection, releases the
   *   Web Lock. Pending messages stay pending and are sent by the next engine.
   */
  async stop(): Promise<void> {
    if (this.closed) {
      await this.whenIdle();
      return;
    }
    await this.shutdown({ kind: 'stopped' }, false);
  }

  /**
   * Leaves the room: closes the relay connection, then erases the private
   * keys, sessions and history of this identity and forgets the tab identity.
   *
   * The erasure happens under the identity lock, like any other use of the
   * identity's data. An engine that was refused because another tab of this
   * browser runs the identity owns nothing: for it this call changes
   * nothing. Likewise, when another tab took the identity after this engine
   * closed, the data now belongs to that tab and is left alone.
   *
   * @returns Resolves once everything is erased, or once it is known that
   *   the identity is in use in another tab.
   * @throws {ConversationError} `STORAGE_FAILED` when the key store refuses
   *   the deletion; nothing is erased in that case.
   * @remarks Permanently deletes local data, then releases the Web Lock.
   *   The relay keeps the public keys of the pseudo until the room expires.
   */
  async leave(): Promise<void> {
    if (this.heldElsewhere) {
      await this.whenIdle();
      return;
    }
    await this.shutdown({ kind: 'left' }, true);
  }

  // --- Conversation --------------------------------------------------------

  /**
   * Encrypts a message for a correspondent and queues it for the relay.
   *
   * The correspondent, the clock and the text are checked first. Then,
   * without a session, the correspondent's key bundle is requested (they may
   * be offline), X3DH runs and the Double Ratchet is initialized.
   *
   * The message is encrypted exactly once: it is stored as `pending` with the
   * advanced session state, then sent. After a connection loss, a reload or
   * an answer that did not come in time, the same envelope is sent again:
   * same identifier, same ciphertext. The relay recognizes the identifier
   * only while the first copy still waits in its queue, and then stores
   * nothing more. Once the first copy was delivered and acknowledged the
   * relay has deleted it and kept no trace of its identifier, so it stores
   * the resend as a new envelope; the correspondent's Double Ratchet refuses
   * that second copy, which their conversation lists as a rejected envelope
   * (`DUPLICATE_MESSAGE`) next to the message already read.
   *
   * @param peer - Pseudo of the correspondent.
   * @param text - Text to send, 1 to `MAX_MESSAGE_TEXT_BYTES` bytes of UTF-8.
   * @returns The identifier of the message, once it is encrypted and stored.
   *   Delivery progress is reported through the state.
   * @throws {ConversationError} `NOT_STARTED`, `ENGINE_CLOSED`,
   *   `INVALID_PEER`, `EMPTY_MESSAGE`, `MESSAGE_TOO_LONG`;
   *   `INVALID_SENDING_TIME` when the clock of the device does not give a
   *   valid date; when a session must be opened: `RELAY_OFFLINE`,
   *   `UNKNOWN_PEER`, `BUNDLE_REQUEST_FAILED`, `INVALID_BUNDLE`;
   *   `ENCRYPTION_FAILED`; `STORAGE_FAILED`. When it throws, nothing is
   *   stored, no envelope is sent and no session is kept. `INVALID_PEER`,
   *   `INVALID_SENDING_TIME`, `EMPTY_MESSAGE` and `MESSAGE_TOO_LONG` are
   *   raised before anything is asked of the relay: no key bundle is
   *   requested, so the correspondent loses no one-time prekey. A failure
   *   that comes after the bundle was served (`INVALID_BUNDLE`,
   *   `ENCRYPTION_FAILED`, `STORAGE_FAILED`) has already spent the one-time
   *   prekey of that bundle on the relay.
   * @remarks Writes the session state and the plaintext to IndexedDB and
   *   sends an envelope to the relay. Opening a session sends a
   *   `bundle.request`, for which the relay deletes the one-time prekey it
   *   serves.
   */
  sendMessage(peer: string, text: string): Promise<string> {
    return this.run(() => this.encryptAndQueue(peer, text));
  }

  /**
   * Records that the visitor verified a correspondent's identity key.
   *
   * @param peer - Pseudo of the correspondent.
   * @param identityKey - Identity key whose fingerprint was compared, so a
   *   key that changed in the meantime is never marked verified by mistake.
   * @returns `verified`, `identity-key-mismatch` (the session now holds
   *   another key; nothing is written) or `no-session`.
   * @throws {ConversationError} `NOT_STARTED`, `ENGINE_CLOSED`, `STORAGE_FAILED`.
   * @remarks Updates the session record in IndexedDB.
   */
  markVerified(peer: string, identityKey: Ed25519PublicKey): Promise<VerificationOutcome> {
    return this.run(async () => {
      const { database } = this.live();
      const outcome = await markSessionVerified(database, this.identity, peer, identityKey);
      const conversation = this.conversations.get(peer);
      if (outcome === 'verified' && conversation !== undefined) {
        conversation.verification = 'verified';
        conversation.verifiedIdentityKey = identityKey;
        conversation.identityKeyChangeSeen = false;
        this.publish();
      }
      return outcome;
    });
  }

  /**
   * Withdraws the verification of a correspondent.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns True when a session exists (now unverified); false otherwise.
   * @throws {ConversationError} `NOT_STARTED`, `ENGINE_CLOSED`, `STORAGE_FAILED`.
   * @remarks Updates the session record in IndexedDB.
   */
  markUnverified(peer: string): Promise<boolean> {
    return this.run(async () => {
      const { database } = this.live();
      const found = await clearSessionVerification(database, this.identity, peer);
      const conversation = this.conversations.get(peer);
      if (found && conversation !== undefined) {
        conversation.verification = 'unverified';
        conversation.verifiedIdentityKey = null;
        this.publish();
      }
      return found;
    });
  }

  /**
   * Returns the local Ed25519 identity public key, for fingerprints.
   *
   * @returns The key.
   * @throws {ConversationError} `NOT_STARTED` before `start()` loaded the keys.
   */
  getLocalIdentityKey(): Ed25519PublicKey {
    if (this.keys === null) {
      throw new ConversationError(
        'NOT_STARTED',
        'The identity keys are not loaded: call start() first.',
      );
    }
    return this.keys.identityKeyPair.publicKey;
  }

  /**
   * Returns the identity public key of a correspondent, for fingerprints.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The key of the current session, or `null` without a session.
   */
  getPeerIdentityKey(peer: string): Ed25519PublicKey | null {
    return this.conversations.get(peer)?.session?.peerIdentityKey ?? null;
  }

  /**
   * Returns the identity public key to compute a safety number with, for a
   * correspondent with or without a session.
   *
   * With a session it is the key of that session: the one messages are
   * really encrypted for. Without one, the relay is asked which key it
   * announces for the pseudo right now, which consumes none of the
   * correspondent's one-time prekeys. Either way the key comes from the
   * relay and is not to be trusted before the safety numbers were compared:
   * in a room with an intruder, the key announced for its target is the
   * intruder's.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The key, or `null` when there is no session and the pseudo is
   *   not registered in the room.
   * @throws {ConversationError} `NOT_STARTED`, `ENGINE_CLOSED`,
   *   `INVALID_PEER`; without a session: `RELAY_OFFLINE` when the relay is
   *   not reachable, `RELAY_FAILURE` when it does not answer.
   * @remarks Without a session, sends an `identity.request` frame. Nothing
   *   is stored, and no session is opened.
   */
  async requestPeerIdentityKey(peer: string): Promise<Ed25519PublicKey | null> {
    const { relay } = this.live();
    if (!pseudoSchema.safeParse(peer).success || peer === this.identity.pseudo) {
      throw new ConversationError(
        'INVALID_PEER',
        'Cannot look up the identity key: the correspondent must be another participant of the room, named by a valid pseudo.',
      );
    }
    const sessionKey = this.getPeerIdentityKey(peer);
    if (sessionKey !== null) {
      return sessionKey;
    }
    if (relay.getState().status !== 'online') {
      throw new ConversationError(
        'RELAY_OFFLINE',
        `Cannot look up the identity key of "${peer}": the relay is not reachable. Retry once reconnected.`,
      );
    }
    try {
      const identityKey = await relay.requestIdentityKey(peer);
      return identityKey === null ? null : asEd25519PublicKey(base64UrlToBytes(identityKey));
    } catch (cause) {
      if (cause instanceof RelayClientError && TRANSIENT_SEND_FAILURES.has(cause.code)) {
        throw new ConversationError(
          'RELAY_OFFLINE',
          `Cannot look up the identity key of "${peer}": the relay connection dropped. Retry once reconnected.`,
          { cause },
        );
      }
      throw toConversationError(cause);
    }
  }

  /**
   * Returns the identity key the visitor last verified for a correspondent,
   * as stored with the session.
   *
   * It tells a conversation that was never verified from one whose verified
   * key was replaced: with a verification status `unverified`, a non-null
   * value means the correspondent's identity key changed since it was
   * verified, and the value is the key that had been verified.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The key; `null` without a session, when the correspondent was
   *   never verified, and once the verification was withdrawn.
   */
  getVerifiedIdentityKey(peer: string): Ed25519PublicKey | null {
    return this.conversations.get(peer)?.verifiedIdentityKey ?? null;
  }

  /**
   * Returns the serialized Double Ratchet state of the session with a
   * correspondent, as the key-theft simulation copies it.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns The JSON text accepted by the Double Ratchet `deserializeState`,
   *   or `null` without a session.
   * @remarks The result contains secret keys: it must stay in the tab.
   */
  getSerializedSessionState(peer: string): string | null {
    const session = this.conversations.get(peer)?.session ?? null;
    return session === null ? null : serializedRatchetState(session);
  }

  /**
   * Returns the associated data of the session with a correspondent: the
   * bytes X3DH derived from the two identity public keys, which every message
   * of the session authenticates. The key-theft simulation needs them to
   * attempt decryptions with a copied session state.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns A copy of the associated data, or `null` without a session.
   *   Public information: it holds no secret.
   */
  getSessionAssociatedData(peer: string): Uint8Array | null {
    const session = this.conversations.get(peer)?.session ?? null;
    return session === null ? null : Uint8Array.from(session.associatedData);
  }

  // --- Connection ----------------------------------------------------------

  /**
   * Asks for a connection attempt to the relay right now, instead of waiting
   * for the next automatic one. Meant for an explicit request of the visitor
   * (a "retry" button): it is the way out of a pause, and the one way to try
   * during a quota pause before the daily reset.
   *
   * Has an effect only while the connection is `reconnecting`, which is when
   * the state says `canRetryNow`. From a pause, a new series of automatic
   * attempts starts; otherwise the planned attempt is brought forward.
   *
   * @returns `true` when an attempt was started; `false` in any other state
   *   (not started, connecting, online or closed).
   * @remarks Opens a WebSocket.
   */
  reconnectNow(): boolean {
    if (this.closed || this.relay === null) {
      return false;
    }
    return this.relay.reconnectNow();
  }

  // --- Server view ---------------------------------------------------------

  /**
   * Returns what a server-view store needs of the engine's relay connection,
   * so the server view rides on the one authenticated connection of the tab
   * instead of opening a second one: `new ServerViewStore(relay)`.
   *
   * Read-only access to the connection state and to the server-view frames,
   * plus the subscription itself and the request for an immediate connection
   * attempt (`reconnectNow`); envelopes, key bundles, registration and keys
   * are out of reach through it.
   *
   * It is `null` until `start()` has restored the local state and created
   * the relay client, which happens just before the state `connecting`
   * (attempt 0) is published: a listener that reads the accessor on each
   * state snapshot gets the object from the first snapshot whose connection
   * is `connecting`, and gets the same object for as long as the engine
   * lives, reconnections included. It is `null` again as soon as the engine
   * closes, whatever the reason (the `closed` snapshot is already published
   * with `null`), and it stays `null` for an engine that never got to create
   * its client (identity in use in another tab, failed start).
   *
   * One relay connection carries one server-view subscription, which is not
   * counted per caller: plug a single `ServerViewStore` on this object.
   * With two, the first one stopped would end the view of the other.
   *
   * @returns The access, or `null` before the relay client exists and after
   *   the engine closed.
   */
  getServerViewRelay(): EngineServerViewRelay | null {
    return this.closed ? null : this.serverViewRelay;
  }

  // --- Capricious network --------------------------------------------------

  /**
   * Turns the capricious network mode on or off. While it is on, outgoing
   * envelopes are retained after encryption instead of being sent, so they
   * can be released in any order or dropped, to demonstrate out-of-order
   * delivery and loss. Off by default and not persisted.
   *
   * @param enabled - New state of the mode. Turning it off releases every
   *   retained envelope, oldest first.
   * @throws {ConversationError} `ENGINE_CLOSED` after the engine closed.
   */
  setCapriciousNetwork(enabled: boolean): void {
    this.assertNotClosed();
    this.capricious = enabled;
    if (!enabled) {
      for (const { messageId } of [...this.held]) {
        this.releaseHeldEnvelope(messageId);
      }
    }
    this.publish();
  }

  /**
   * Releases one retained envelope: it is sent now, or as soon as the relay
   * is reachable.
   *
   * @param messageId - Identifier of the message the envelope carries.
   * @throws {ConversationError} `UNKNOWN_HELD_ENVELOPE` when no retained
   *   envelope has this identifier; `ENGINE_CLOSED` after the engine closed.
   */
  releaseHeldEnvelope(messageId: string): void {
    this.assertNotClosed();
    const entry = this.takeHeld(messageId);
    const conversation = this.conversations.get(entry.peer);
    const message = conversation?.messages.find(
      (candidate) => candidate.id === messageId && candidate.direction === 'sent',
    );
    if (conversation === undefined || message === undefined) {
      return;
    }
    const released: ConversationMessage = { ...message, status: 'pending' };
    this.replaceMessage(conversation, released);
    this.publish();
    this.transmit(released);
  }

  /**
   * Drops one retained envelope, as a network that loses a message would:
   * it never reaches the relay and the message becomes `failed`.
   *
   * @param messageId - Identifier of the message the envelope carries.
   * @returns Resolves once the new state is stored.
   * @throws {ConversationError} `UNKNOWN_HELD_ENVELOPE` when no retained
   *   envelope has this identifier; `ENGINE_CLOSED`; `STORAGE_FAILED`.
   * @remarks Updates the message record in IndexedDB.
   */
  dropHeldEnvelope(messageId: string): Promise<void> {
    return this.run(async () => {
      this.live();
      const entry = this.takeHeld(messageId);
      await this.settleDelivery(entry.peer, messageId, 'failed', { kind: 'dropped' });
    });
  }

  // --- Start-up ------------------------------------------------------------

  /**
   * Refuses to start as an intruder whose target the relay could only
   * refuse: checked first, so that no key is created for a registration that
   * cannot succeed. Whether the target is registered in the room is for the
   * relay to say.
   *
   * @throws {ConversationError} `INVALID_PEER` when the target is not a
   *   well-formed pseudo or is the pseudo of this tab.
   */
  private assertIntruderTarget(): void {
    const target = this.options.intruder?.target;
    if (target === undefined) {
      return;
    }
    if (!pseudoSchema.safeParse(target).success || target === this.identity.pseudo) {
      throw new ConversationError(
        'INVALID_PEER',
        'Cannot start as the intruder: its target must be another participant of the room, named by a valid pseudo. Nothing was created, stored or sent.',
      );
    }
  }

  /**
   * Opens the key store, loads or creates the identity keys and restores
   * every conversation that has a session.
   *
   * @throws {KeystoreError} When the key store cannot be opened or read.
   * @throws {ConversationError} `CORRUPT_LOCAL_DATA` when a record is malformed.
   */
  private async loadLocalState(): Promise<void> {
    const database = await this.openDatabase();
    this.database = database;
    this.keys = await this.loadOrCreateKeys(database);
    this.lastPrekeyId = Math.max(0, ...this.keys.oneTimePrekeys.map((prekey) => prekey.id));
    storeTabIdentity(this.tabStorage, this.identity);
    for (const peer of await listSessionPeers(database, this.identity)) {
      await this.loadConversation(database, peer);
    }
    this.publish();
  }

  /**
   * Opens the key store database with the injected IndexedDB, if any.
   *
   * @returns The open database.
   * @throws {KeystoreError} When IndexedDB is unavailable or refuses to open.
   */
  private openDatabase(): Promise<KeystoreDatabase> {
    return openKeystoreDatabase(
      this.options.indexedDb === undefined ? {} : { factory: this.options.indexedDb },
    );
  }

  /**
   * Loads the identity keys, or generates and stores them on first use.
   *
   * @param database - Open key store database.
   * @returns The private key material of this identity.
   * @throws {KeystoreError} When the keys cannot be read or written.
   * @remarks Sets `createdKeys` when the keys were generated by this call.
   */
  private async loadOrCreateKeys(database: KeystoreDatabase): Promise<RecipientPrivateKeys> {
    const existing = await loadIdentityKeys(database, this.identity);
    if (existing !== null) {
      return existing;
    }
    const fresh = generateRecipientKeys({
      signedPrekeyId: SIGNED_PREKEY_ID,
      firstOneTimePrekeyId: FIRST_ONE_TIME_PREKEY_ID,
      oneTimePrekeyCount: ONE_TIME_PREKEY_BATCH_SIZE,
      random: this.random,
    });
    try {
      await createIdentityKeys(database, this.identity, fresh);
    } catch (cause) {
      // Another tab of this browser created the same identity in between:
      // its keys are the identity, ours are discarded.
      if (cause instanceof KeystoreError && cause.code === 'ALREADY_EXISTS') {
        const concurrent = await loadIdentityKeys(database, this.identity);
        if (concurrent !== null) {
          return concurrent;
        }
      }
      throw cause;
    }
    this.createdKeys = true;
    return fresh;
  }

  /**
   * Returns the in-memory record of a conversation, restoring its session
   * and history from the key store on first access.
   *
   * @param database - Open key store database.
   * @param peer - Pseudo of the correspondent.
   * @returns The record, registered in `conversations`. Its messages keep
   *   the order of the key store, and no received message is dated more than
   *   `MAX_CLOCK_LEAD_MS` after the local time.
   * @throws {KeystoreError} When the key store cannot be read.
   * @throws {ConversationError} `CORRUPT_LOCAL_DATA` when a record is malformed.
   */
  private async loadConversation(
    database: KeystoreDatabase,
    peer: string,
  ): Promise<ConversationRecord> {
    const loaded = this.conversations.get(peer);
    if (loaded !== undefined) {
      return loaded;
    }
    const stored = await loadSession(database, this.identity, peer);
    // A received message is never trusted to be further ahead of the local
    // clock than a new one would be. One stored before that bound existed, or
    // while the clock of the device was ahead, is brought back to the bound
    // in memory; its record is left as it is, so it is brought back again,
    // relative to the time of the reload, each time the tab reloads.
    const latestAllowed = this.latestTimestampAllowed();
    const messages = (await listMessages(database, this.identity, peer))
      .map(fromStoredMessage)
      .map((message) =>
        message.status === 'received' && message.timestamp > latestAllowed
          ? { ...message, timestamp: latestAllowed }
          : message,
      );
    const record: ConversationRecord = {
      peer,
      session: stored === null ? null : fromStoredSession(stored),
      verification: stored?.verification ?? 'unverified',
      verifiedIdentityKey: stored?.verifiedIdentityKey ?? null,
      identityKeyChangeSeen: false,
      messages,
      receivedIds: new Set(
        messages.filter((message) => message.direction === 'received').map(({ id }) => id),
      ),
    };
    this.conversations.set(peer, record);
    return record;
  }

  // --- Relay ---------------------------------------------------------------

  /**
   * Creates the relay client, wires its events and starts connecting.
   *
   * @remarks Opens a WebSocket. The client signs the relay's challenge with
   *   the identity key and publishes the public keys when the relay does not
   *   know the pseudo.
   */
  private connectRelay(): void {
    const relay = createRelayClient({
      roomId: this.identity.roomId,
      pseudo: this.identity.pseudo,
      sign: (message) => ed25519Sign(this.requireKeys().identityKeyPair.privateKey, message),
      registration: () => this.registration(),
      clock: this.clock,
      random: () => this.jitter(),
      ...(this.options.relayUrl === undefined ? {} : { url: this.options.relayUrl }),
      ...(this.options.createSocket === undefined
        ? {}
        : { createSocket: this.options.createSocket }),
      ...(this.options.fetchHealth === undefined ? {} : { fetchHealth: this.options.fetchHealth }),
      ...(this.options.wakeSource === undefined ? {} : { wakeSource: this.options.wakeSource }),
    });
    this.relay = relay;
    this.serverViewRelay = toServerViewRelay(relay);
    relay.onState((state) => {
      this.handleRelayState(state);
    });
    relay.onPresence((participants) => {
      this.handlePresence(participants);
    });
    relay.onEnvelope((envelope) => {
      this.runInBackground(() => this.receiveEnvelope(envelope));
    });
    relay.onError((error) => {
      this.emit({ type: 'error', error: toConversationError(error) });
    });
    relay.connect();
  }

  /**
   * Builds the public material the relay client publishes with `register`.
   *
   * @returns Identity key, signed prekey and the one-time prekeys in stock,
   *   in wire form, with the declaration of the intruder when the engine was
   *   given one. Public keys and signatures only.
   */
  private registration(): RelayRegistration {
    const published = toPublishedKeys(this.requireKeys());
    const { intruder } = this.options;
    return {
      ...(intruder === undefined ? {} : { intruder: { target: intruder.target } }),
      identityKey: bytesToBase64Url(published.identityKey),
      signedPrekey: {
        id: published.signedPrekey.id,
        publicKey: bytesToBase64Url(published.signedPrekey.publicKey),
        signature: bytesToBase64Url(published.signedPrekey.signature),
      },
      oneTimePrekeys: published.oneTimePrekeys
        .slice(0, MAX_ONE_TIME_PREKEYS_PER_FRAME)
        .map((prekey) => ({ id: prekey.id, publicKey: bytesToBase64Url(prekey.publicKey) })),
    };
  }

  /**
   * Draws the reconnection jitter from the injected random source.
   *
   * @returns A number in `[0, 1)`.
   */
  private jitter(): number {
    const bytes = this.random(JITTER_BYTES);
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0) / 2 ** 32;
  }

  /**
   * Mirrors the relay client's connection state into the engine state.
   *
   * @param state - New state of the relay client.
   * @remarks Once online, resends pending messages and tops up the one-time
   *   prekeys; a refusal by the relay closes the engine. While reconnecting,
   *   the diagnosis of the outage, the pause and the resume time are
   *   published as the client gives them.
   */
  private handleRelayState(state: RelayConnectionState): void {
    if (this.closed) {
      return;
    }
    switch (state.status) {
      case 'idle':
        return;
      case 'connecting':
        this.attempt = state.attempt;
        this.setConnection({ status: 'connecting', attempt: state.attempt });
        return;
      case 'authenticating':
        this.setConnection({ status: 'connecting', attempt: this.attempt });
        return;
      case 'online':
        this.everOnline = true;
        this.relayPrekeyCount = state.oneTimePrekeyCount;
        this.setConnection({ status: 'online' });
        this.runInBackground(() => this.afterOnline());
        return;
      case 'reconnecting':
        this.setConnection({
          status: 'reconnecting',
          attempt: state.attempt,
          retryInMs: state.retryInMs,
          cause: state.cause,
          diagnosis: state.diagnosis ?? 'unknown',
          paused: state.paused ?? false,
          resumesAt: state.resumesAt ?? null,
          canRetryNow: state.canRetryNow ?? true,
        });
        return;
      case 'closed':
        this.handleRelayClosed(state.reason);
    }
  }

  /**
   * Closes the engine when the relay client stopped for good.
   *
   * A pseudo bound to another identity key shows up either as
   * `PSEUDO_TAKEN`, or as a refused `auth` (`INVALID_CHALLENGE_SIGNATURE`)
   * when this engine just created its keys: the relay knows the pseudo and
   * checks the signature against the first owner's key.
   *
   * @param reason - Why the relay client closed.
   * @remarks Erases the local keys only when this engine created them and
   *   never got online with them: they identify nobody.
   */
  private handleRelayClosed(reason: RelayCloseReason): void {
    const newcomer = this.createdKeys && !this.everOnline;
    let closeReason: EngineCloseReason;
    let erase = false;
    switch (reason.kind) {
      case 'client-closed':
        return;
      case 'session-replaced':
        closeReason = { kind: 'session-replaced' };
        break;
      case 'room-expired':
        closeReason = { kind: 'room-expired' };
        break;
      case 'local-failure':
        closeReason = { kind: 'failed', error: toConversationError(reason.error) };
        break;
      case 'rejected':
        erase = newcomer;
        if (
          reason.code === 'PSEUDO_TAKEN' ||
          (reason.code === 'INVALID_CHALLENGE_SIGNATURE' && reason.step === 'auth' && newcomer)
        ) {
          closeReason = { kind: 'pseudo-taken' };
        } else if (reason.code === 'ROOM_FULL') {
          closeReason = { kind: 'room-full' };
        } else {
          closeReason = { kind: 'rejected', code: reason.code };
        }
    }
    this.shutdown(closeReason, erase).catch((cause: unknown) => {
      this.emit({ type: 'error', error: toConversationError(cause) });
    });
  }

  /**
   * Records who is in the room, with the role of each participant, and
   * restores the conversation of each one, so the interface has an entry
   * for everyone.
   *
   * @param participants - Participants announced by the relay.
   */
  private handlePresence(participants: RelayParticipant[]): void {
    if (this.closed) {
      return;
    }
    this.participants = participants.map((participant) => ({
      pseudo: participant.pseudo,
      online: participant.online,
      isSelf: participant.pseudo === this.identity.pseudo,
      role: participant.role ?? 'member',
    }));
    this.publish();
    this.runInBackground(async () => {
      if (this.closed) {
        return;
      }
      const { database } = this.live();
      for (const participant of this.participants) {
        if (!participant.isSelf) {
          await this.loadConversation(database, participant.pseudo);
        }
      }
      this.publish();
    });
  }

  /**
   * Runs what a fresh connection calls for: resending pending messages and
   * topping up the one-time prekeys.
   *
   * @throws {KeystoreError} When new prekeys cannot be stored.
   * @throws {RelayClientError} When the relay refuses the new prekeys.
   */
  private async afterOnline(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.flushPending();
    await this.replenishPrekeys();
  }

  /**
   * Publishes new one-time prekeys when the relay's stock is below the
   * threshold, so correspondents keep opening sessions with four
   * Diffie-Hellman exchanges.
   *
   * @throws {KeystoreError} When the new private keys cannot be stored;
   *   nothing is published in that case.
   * @throws {RelayClientError} When the relay refuses or does not answer; the
   *   keys stay in the local stock and the next connection tops up again.
   * @remarks Writes private keys to IndexedDB, then sends their public
   *   halves to the relay. Identifiers continue after the highest one in
   *   stock, which is never below what the relay still holds.
   */
  private async replenishPrekeys(): Promise<void> {
    const { database, keys, relay } = this.live();
    if (
      relay.getState().status !== 'online' ||
      this.relayPrekeyCount >= ONE_TIME_PREKEY_REPLENISH_THRESHOLD
    ) {
      return;
    }
    const firstId =
      Math.max(this.lastPrekeyId, ...keys.oneTimePrekeys.map((prekey) => prekey.id)) + 1;
    const fresh: OneTimePrekeyPair[] = generateOneTimePrekeys(
      Math.max(firstId, FIRST_ONE_TIME_PREKEY_ID),
      ONE_TIME_PREKEY_BATCH_SIZE - this.relayPrekeyCount,
      this.random,
    );
    await addOneTimePrekeys(database, this.identity, fresh);
    this.keys = { ...keys, oneTimePrekeys: [...keys.oneTimePrekeys, ...fresh] };
    this.lastPrekeyId = Math.max(this.lastPrekeyId, ...fresh.map((prekey) => prekey.id));
    this.relayPrekeyCount = await relay.addPrekeys(
      fresh.map((prekey) => ({
        id: prekey.id,
        publicKey: bytesToBase64Url(prekey.keyPair.publicKey),
      })),
    );
  }

  // --- Sending -------------------------------------------------------------

  /**
   * Body of `sendMessage`, run inside the serial queue.
   *
   * @param peer - Pseudo of the correspondent.
   * @param text - Text to send.
   * @returns The identifier of the stored message.
   * @throws {ConversationError} See `sendMessage`.
   * @throws {KeystoreError} When the session and message cannot be stored.
   */
  private async encryptAndQueue(peer: string, text: string): Promise<string> {
    const { database, keys, relay } = this.live();
    if (!pseudoSchema.safeParse(peer).success || peer === this.identity.pseudo) {
      throw new ConversationError(
        'INVALID_PEER',
        'Cannot send the message: the correspondent must be another participant of the room, named by a valid pseudo.',
      );
    }
    // The clock and the text are checked before anything is asked of the
    // relay: opening a session for a message that cannot be stamped or
    // encoded would waste a one-time prekey of the correspondent.
    if (this.readClock() === null) {
      throw new ConversationError(
        'INVALID_SENDING_TIME',
        'Cannot send the message: the clock of this device does not give a valid date. Check its date and time, then send again. Nothing was encrypted, stored or sent.',
      );
    }
    encodeMessageText(text);
    const conversation = await this.loadConversation(database, peer);
    let keyAgreement: OperationTrace | null = null;
    let session = conversation.session;
    if (session === null) {
      const opened = await this.openSession(relay, keys, peer, this.nextTimestamp(conversation));
      session = opened.session;
      keyAgreement = opened.keyAgreement;
    }
    // After everything already in the conversation, so the correspondent can
    // restore the sending order whatever the delivery order; see
    // `nextTimestamp` for the bound.
    const timestamp = this.nextTimestamp(conversation);
    const sealed = sealMessage(session, { sentAt: timestamp, text });
    const message: ConversationMessage = {
      id: bytesToBase64Url(this.random(CLIENT_ID_BYTES)),
      peer,
      direction: 'sent',
      status: this.capricious ? 'held' : 'pending',
      text,
      timestamp,
      rejection: null,
      failure: null,
      trace: {
        payload: sealed.payload,
        keyAgreement,
        ratchet: sealed.ratchet,
        secretsErased: false,
      },
    };
    const stored = await saveSessionWithMessage(
      database,
      this.identity,
      toSessionSnapshot(peer, sealed.session),
      toStoredMessage(message),
    );
    if (!stored) {
      throw new ConversationError(
        'STORAGE_FAILED',
        'Cannot store the message: its random identifier already exists. Send it again.',
      );
    }
    conversation.session = sealed.session;
    if (keyAgreement !== null) {
      // A first session starts unverified, whatever an erased one was.
      await this.refreshVerification(database, conversation);
    }
    insertOrdered(conversation.messages, message);
    if (this.capricious) {
      this.held.push({ messageId: message.id, peer });
    }
    this.publish();
    this.transmit(message);
    return message.id;
  }

  /**
   * Requests a correspondent's key bundle and opens a session from it.
   *
   * @param relay - Relay client.
   * @param keys - Local key material.
   * @param peer - Pseudo of the correspondent, who may be offline.
   * @param establishedAt - Timestamp of the first message of the session.
   * @returns The new session and the X3DH trace.
   * @throws {ConversationError} `RELAY_OFFLINE` when the relay is not
   *   reachable, `BUNDLE_REQUEST_FAILED` when it does not answer,
   *   `UNKNOWN_PEER` when the pseudo is not registered, `INVALID_BUNDLE` when
   *   X3DH refuses the bundle.
   * @remarks The relay deletes the one-time prekey it serves.
   */
  private async openSession(
    relay: RelayClient,
    keys: RecipientPrivateKeys,
    peer: string,
    establishedAt: number,
  ): Promise<{ session: EngineSession; keyAgreement: OperationTrace }> {
    if (relay.getState().status !== 'online') {
      throw new ConversationError(
        'RELAY_OFFLINE',
        `Cannot open a session with "${peer}": the relay is not reachable, and the first message needs their public keys. Retry once reconnected.`,
      );
    }
    let bundle;
    try {
      bundle = await relay.requestBundle(peer);
    } catch (cause) {
      const offline = cause instanceof RelayClientError && TRANSIENT_SEND_FAILURES.has(cause.code);
      throw new ConversationError(
        offline ? 'RELAY_OFFLINE' : 'BUNDLE_REQUEST_FAILED',
        `Cannot open a session with "${peer}": the relay did not return their public keys. Retry once reconnected.`,
        { cause },
      );
    }
    if (bundle === null) {
      throw new ConversationError(
        'UNKNOWN_PEER',
        `Cannot open a session with "${peer}": this pseudo is not registered in the room.`,
      );
    }
    return openInitiatorSession({
      identityKeyPair: keys.identityKeyPair,
      bundle,
      establishedAt,
      random: this.random,
    });
  }

  /**
   * Hands a pending message to the relay client, unless the relay is
   * offline, the message is already on its way, or it is retained by the
   * capricious network mode. The message keeps its identifier and its
   * ciphertext across attempts. The relay stores it once as long as an
   * earlier copy still waits in its queue; when that copy was already
   * delivered and acknowledged the relay has forgotten it, stores this one as
   * a new envelope, and the recipient's Double Ratchet rejects it as a
   * duplicate.
   *
   * @param message - Sent message whose status is `pending`.
   * @remarks Sends an `envelope.send` frame; the outcome is written to the
   *   key store by `settleDelivery`.
   */
  private transmit(message: ConversationMessage): void {
    const { relay } = this;
    const { payload } = message.trace;
    if (
      relay === null ||
      payload === null ||
      message.status !== 'pending' ||
      relay.getState().status !== 'online' ||
      this.inFlight.has(message.id)
    ) {
      return;
    }
    this.inFlight.add(message.id);
    relay.sendEnvelope(message.peer, payload, message.id).then(
      () => {
        this.inFlight.delete(message.id);
        this.runInBackground(() => this.settleDelivery(message.peer, message.id, 'sent', null));
      },
      (cause: unknown) => {
        this.inFlight.delete(message.id);
        this.runInBackground(() => this.handleSendFailure(message.peer, message.id, cause));
      },
    );
  }

  /**
   * Decides what a failed `envelope.send` means for the message.
   *
   * @param peer - Pseudo of the recipient.
   * @param messageId - Identifier of the message.
   * @param cause - What the relay client rejected with.
   * @throws {Error} The cause itself when it is not a relay client error.
   * @remarks A lost connection leaves the message `pending` for the next
   *   connection; a timeout sends it again; a refusal by the relay makes it
   *   `failed`.
   */
  private async handleSendFailure(peer: string, messageId: string, cause: unknown): Promise<void> {
    if (!(cause instanceof RelayClientError)) {
      throw cause;
    }
    if (this.closed || TRANSIENT_SEND_FAILURES.has(cause.code)) {
      return;
    }
    if (cause.code === 'REQUEST_TIMEOUT') {
      const message = this.findSent(peer, messageId);
      if (message !== undefined) {
        this.transmit(message);
      }
      return;
    }
    await this.settleDelivery(peer, messageId, 'failed', {
      kind: 'relay-refused',
      code: cause.code,
    });
  }

  /**
   * Writes the final delivery state of a sent message, in the key store then
   * in memory.
   *
   * @param peer - Pseudo of the recipient.
   * @param messageId - Identifier of the message.
   * @param status - `sent` once the relay accepted it, `failed` otherwise.
   * @param failure - Reason of the failure; `null` for `sent`.
   * @throws {KeystoreError} When the key store refuses the update.
   * @remarks A message that already failed keeps its failure: an envelope
   *   accepted by the relay after its session was superseded is still unreadable.
   */
  private async settleDelivery(
    peer: string,
    messageId: string,
    status: 'sent' | 'failed',
    failure: MessageFailure | null,
  ): Promise<void> {
    const conversation = this.conversations.get(peer);
    const message = this.findSent(peer, messageId);
    if (this.database === null || conversation === undefined || message === undefined) {
      return;
    }
    if (message.status === 'failed') {
      return;
    }
    await updateMessageDelivery(this.database, this.identity, 'sent', messageId, status);
    this.replaceMessage(conversation, { ...message, status, failure });
    this.publish();
  }

  /** Sends every pending message, conversation by conversation, in order. */
  private flushPending(): void {
    for (const conversation of this.conversations.values()) {
      for (const message of conversation.messages) {
        if (message.direction === 'sent' && message.status === 'pending') {
          this.transmit(message);
        }
      }
    }
  }

  // --- Receiving -----------------------------------------------------------

  /**
   * Processes one envelope delivered by the relay.
   *
   * An envelope already processed (redelivered after a reconnection) is only
   * acknowledged again. Otherwise the payload is opened; on success the
   * advanced session state, the message and the deletion of the consumed
   * one-time prekey are written in one transaction, and only then is the
   * envelope acknowledged. A rejected envelope leaves the session untouched,
   * is recorded without any plaintext and is acknowledged too, so the relay
   * does not deliver it forever.
   *
   * The message is filed under the sending time its sender declares, which
   * restores the sending order whatever the delivery order. That time is not
   * trusted beyond `MAX_CLOCK_LEAD_MS` after the local time of reception: a
   * later one is brought back to that bound. An old one is kept as declared,
   * since a message delivered late and a sender who lies about the time
   * cannot be told apart.
   *
   * @param envelope - Envelope delivered by the relay.
   * @throws {KeystoreError} When the key store refuses a write: nothing is
   *   acknowledged and the relay delivers the envelope again later.
   * @remarks Writes to IndexedDB and sends `envelope.ack`.
   */
  private async receiveEnvelope(envelope: DeliveredEnvelope): Promise<void> {
    if (this.closed) {
      return;
    }
    const { database, keys, relay } = this.live();
    const conversation = await this.loadConversation(database, envelope.sender);
    if (conversation.receivedIds.has(envelope.id)) {
      relay.ackEnvelope(envelope.id);
      return;
    }
    const previous = conversation.session;
    const opened = openEnvelope({
      payload: envelope.payload,
      session: previous,
      keys,
      now: this.readClock() ?? 0,
      random: this.random,
    });

    if (!opened.accepted) {
      const rejected: ConversationMessage = {
        id: envelope.id,
        peer: envelope.sender,
        direction: 'received',
        status: 'rejected',
        text: null,
        timestamp: this.nextTimestamp(conversation),
        rejection: opened.reason,
        failure: null,
        trace: { payload: null, keyAgreement: null, ratchet: opened.ratchet, secretsErased: false },
      };
      await saveMessage(database, this.identity, toStoredMessage(rejected));
      conversation.receivedIds.add(envelope.id);
      insertOrdered(conversation.messages, rejected);
      this.publish();
      relay.ackEnvelope(envelope.id);
      return;
    }

    const message: ConversationMessage = {
      id: envelope.id,
      peer: envelope.sender,
      direction: 'received',
      status: 'received',
      text: opened.plaintext.text,
      // The time the sender declares, unless it is further ahead of the local
      // clock than the tolerance; an old time is kept as declared.
      timestamp: Math.min(opened.plaintext.sentAt, this.latestTimestampAllowed()),
      rejection: null,
      failure: null,
      trace: {
        payload: envelope.payload,
        keyAgreement: opened.keyAgreement,
        ratchet: opened.ratchet,
        secretsErased: false,
      },
    };
    const stored = await saveSessionWithMessage(
      database,
      this.identity,
      toSessionSnapshot(envelope.sender, opened.session),
      toStoredMessage(message),
      opened.consumedOneTimePrekeyId ?? undefined,
    );
    conversation.receivedIds.add(envelope.id);
    if (!stored) {
      // Another connection to the same database stored it first: its state
      // is the truth, ours is dropped.
      this.conversations.delete(envelope.sender);
      await this.loadConversation(database, envelope.sender);
      this.publish();
      relay.ackEnvelope(envelope.id);
      return;
    }
    conversation.session = opened.session;
    insertOrdered(conversation.messages, message);
    if (opened.consumedOneTimePrekeyId !== null) {
      this.forgetOneTimePrekey(opened.consumedOneTimePrekeyId);
    }
    if (opened.newSession) {
      await this.adoptNewSession(database, conversation, previous, opened.session);
    }
    this.publish();
    relay.ackEnvelope(envelope.id);
    if (opened.consumedOneTimePrekeyId !== null) {
      await this.replenishPrekeys();
    }
  }

  /**
   * Applies the consequences of a correspondent's new session replacing the
   * current one.
   *
   * - Another identity key: verification is back to `unverified` (the key
   *   store did it with the write) and `peer-identity-changed` is emitted.
   * - Same identity key while the replaced session had been opened locally:
   *   a simultaneous opening that the local side lost. The messages sent in
   *   the replaced session cannot be read by the correspondent, who rejects
   *   them; they become `failed` and `session-superseded` is emitted.
   *
   * @param database - Open key store database.
   * @param conversation - Conversation whose session was just replaced.
   * @param previous - Replaced session, `null` when there was none.
   * @param current - New session, already stored.
   * @throws {KeystoreError} When the key store refuses a read or an update.
   * @remarks Updates message records in IndexedDB.
   */
  private async adoptNewSession(
    database: KeystoreDatabase,
    conversation: ConversationRecord,
    previous: EngineSession | null,
    current: EngineSession,
  ): Promise<void> {
    const wasVerified = conversation.verification === 'verified';
    await this.refreshVerification(database, conversation);
    if (previous === null) {
      return;
    }
    if (!constantTimeEqual(previous.peerIdentityKey, current.peerIdentityKey)) {
      conversation.identityKeyChangeSeen = true;
      this.emit({
        type: 'peer-identity-changed',
        peer: conversation.peer,
        previousIdentityKey: previous.peerIdentityKey,
        identityKey: current.peerIdentityKey,
        wasVerified,
      });
      return;
    }
    if (previous.role !== 'initiator') {
      return;
    }
    const failedMessageIds: string[] = [];
    for (const message of [...conversation.messages]) {
      if (
        message.direction === 'sent' &&
        message.timestamp >= previous.establishedAt &&
        (message.status === 'pending' || message.status === 'held' || message.status === 'sent')
      ) {
        await updateMessageDelivery(database, this.identity, 'sent', message.id, 'failed');
        this.replaceMessage(conversation, {
          ...message,
          status: 'failed',
          failure: { kind: 'session-superseded' },
        });
        failedMessageIds.push(message.id);
      }
    }
    this.held = this.held.filter(({ messageId }) => !failedMessageIds.includes(messageId));
    this.emit({ type: 'session-superseded', peer: conversation.peer, failedMessageIds });
  }

  /**
   * Reads the verification status of a session back from the key store,
   * which resets it when the identity key changes.
   *
   * @param database - Open key store database.
   * @param conversation - Conversation to refresh.
   * @throws {KeystoreError} When the key store cannot be read.
   */
  private async refreshVerification(
    database: KeystoreDatabase,
    conversation: ConversationRecord,
  ): Promise<void> {
    const stored = await loadSession(database, this.identity, conversation.peer);
    conversation.verification = stored?.verification ?? 'unverified';
    conversation.verifiedIdentityKey = stored?.verifiedIdentityKey ?? null;
  }

  /**
   * Removes a consumed one-time prekey from the in-memory key material; the
   * key store already deleted it with the session write.
   *
   * @param prekeyId - Identifier of the consumed key.
   */
  private forgetOneTimePrekey(prekeyId: number): void {
    const keys = this.requireKeys();
    this.keys = {
      ...keys,
      oneTimePrekeys: keys.oneTimePrekeys.filter((prekey) => prekey.id !== prekeyId),
    };
    // The relay deleted its copy when it served the bundle.
    this.relayPrekeyCount = Math.max(0, this.relayPrekeyCount - 1);
  }

  // --- Shutdown ------------------------------------------------------------

  /**
   * Closes the engine: no operation is accepted afterwards.
   *
   * @param reason - Why the engine closes, published in the state.
   * @param erase - Whether to erase the local data of the identity.
   * @returns Resolves once operations already running have finished, the
   *   data is erased when requested and allowed, the key store is closed and
   *   the identity lock is given back.
   * @throws {ConversationError} `STORAGE_FAILED` when the erasure fails.
   * @remarks Closes the WebSocket and the IndexedDB connection and releases
   *   the Web Lock; with `erase`, deletes private keys, sessions and history
   *   from IndexedDB and the tab identity from `sessionStorage`, unless
   *   another tab runs the identity.
   */
  private shutdown(reason: EngineCloseReason, erase: boolean): Promise<void> {
    this.closed = true;
    this.relay?.close();
    this.held = [];
    // A claim on the identity lock that is still waiting is given up at once:
    // the start in progress then ends instead of holding this shutdown up.
    this.lockClaim?.cancel();
    this.setConnection({ status: 'closed', reason });
    return this.run(async () => {
      try {
        if (erase && (await this.mayErase())) {
          const database = this.database ?? (await this.openDatabase());
          this.database = database;
          await eraseIdentityData(database, this.identity);
          clearTabIdentity(this.tabStorage);
          this.keys = null;
          this.conversations.clear();
          this.participants = [];
          this.publish();
        }
      } finally {
        this.database?.close();
        this.database = null;
        // Last: from here on nothing of this engine touches the identity's data.
        await this.releaseIdentity();
      }
    });
  }

  // --- Identity lock -------------------------------------------------------

  /**
   * Claims the identity lock, when the tab has a lock manager.
   *
   * @throws {KeystoreError} `INVALID_INPUT` when the tab identity is malformed.
   * @remarks Issues a Web Locks request; see `claimIdentityLock`.
   */
  private claimIdentity(): void {
    if (this.lockManager !== null) {
      this.lockClaim = claimIdentityLock(this.lockManager, this.identity);
    }
  }

  /**
   * Waits for the answer to the claim made by `start()`.
   *
   * @returns True when the engine may use the identity's data: it holds the
   *   lock, or nothing can lock the identity. False when the engine closed
   *   meanwhile, and when another tab holds the lock.
   * @remarks In the latter case, closes the engine with the reason
   *   `pseudo-taken`: nothing was read or written, and nothing will be.
   */
  private async ownsIdentity(): Promise<boolean> {
    const outcome = await (this.lockClaim?.outcome ?? 'unguarded');
    if (outcome === 'held-elsewhere') {
      this.heldElsewhere = true;
      if (!this.closed) {
        this.closed = true;
        this.setConnection({ status: 'closed', reason: { kind: 'pseudo-taken' } });
      }
      return false;
    }
    return !this.closed;
  }

  /**
   * Makes sure the data of the identity may be erased: under the identity
   * lock, like any other use of that data. An engine that was never started,
   * or that already gave the lock back, takes it for the time of the erasure.
   *
   * @returns False when another tab of this browser runs the identity: its
   *   data is then left alone.
   * @throws {KeystoreError} `INVALID_INPUT` when the tab identity is malformed.
   */
  private async mayErase(): Promise<boolean> {
    if (this.heldElsewhere) {
      return false;
    }
    if (this.lockManager === null) {
      return true;
    }
    let outcome: IdentityLockOutcome = await (this.lockClaim?.outcome ?? 'released');
    if (outcome === 'released') {
      await this.releaseIdentity();
      this.lockClaim = claimIdentityLock(this.lockManager, this.identity);
      outcome = await this.lockClaim.outcome;
    }
    if (outcome === 'held-elsewhere') {
      this.heldElsewhere = true;
      return false;
    }
    return true;
  }

  /**
   * Gives the identity lock back, or gives up the claim on it.
   *
   * @returns Resolves once this engine holds nothing: at once when the lock
   *   went to the next engine of the tab or was never obtained, otherwise
   *   once the browser has freed it.
   */
  private async releaseIdentity(): Promise<void> {
    const claim = this.lockClaim;
    this.lockClaim = null;
    await claim?.release();
  }

  // --- Internals -----------------------------------------------------------

  /**
   * Runs an operation after every operation queued before it.
   *
   * @param operation - Operation to run; it may read and write sessions freely.
   * @returns What the operation returned.
   * @throws {ConversationError} Whatever the operation threw, typed.
   */
  private run<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.queue.then(operation).catch((cause: unknown) => {
      throw toConversationError(cause);
    });
    // The queue itself never rejects: the caller of `run` owns the failure.
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Queues an operation nobody awaits (relay events) and reports its failure
   * as an `error` event instead of losing it.
   *
   * @param operation - Operation to run.
   */
  private runInBackground(operation: () => Promise<void>): void {
    this.run(operation).catch((error: unknown) => {
      this.emit({ type: 'error', error: toConversationError(error) });
    });
  }

  /**
   * Checks that the engine is started and not closed.
   *
   * @returns The key store, the keys and the relay client.
   * @throws {ConversationError} `ENGINE_CLOSED` or `NOT_STARTED`.
   */
  private live(): LiveEngine {
    this.assertNotClosed();
    if (this.database === null || this.keys === null || this.relay === null) {
      throw new ConversationError(
        'NOT_STARTED',
        'The conversation engine is not ready: await start() first.',
      );
    }
    return { database: this.database, keys: this.keys, relay: this.relay };
  }

  /**
   * Refuses an operation on a closed engine.
   *
   * @throws {ConversationError} `ENGINE_CLOSED` once the engine closed.
   */
  private assertNotClosed(): void {
    if (this.closed) {
      throw new ConversationError(
        'ENGINE_CLOSED',
        'The conversation engine is closed; create a new one to join the room again.',
      );
    }
  }

  /**
   * Returns the loaded identity keys.
   *
   * @returns The private key material.
   * @throws {ConversationError} `NOT_STARTED` when the keys are not loaded.
   */
  private requireKeys(): RecipientPrivateKeys {
    if (this.keys === null) {
      throw new ConversationError('NOT_STARTED', 'The identity keys are not loaded.');
    }
    return this.keys;
  }

  /**
   * Reads the clock of the device as a timestamp.
   *
   * @returns The local time in whole Unix milliseconds, a clock set before
   *   1970 reading as 0; `null` when the clock does not give a valid date
   *   (not a number, or past `MAX_MESSAGE_TIMESTAMP_MS`), which the system
   *   clock never does but an injected one may.
   */
  private readClock(): number | null {
    const now = Math.floor(this.clock.now());
    if (!Number.isFinite(now) || now > MAX_MESSAGE_TIMESTAMP_MS) {
      return null;
    }
    return Math.max(now, 0);
  }

  /**
   * Computes the latest timestamp an entry of a conversation may carry right
   * now: the local time plus `MAX_CLOCK_LEAD_MS`.
   *
   * @returns The bound, in Unix milliseconds, never past the last valid
   *   date. With a clock that gives no valid date nothing can be compared to
   *   the local time: the bound is then the last valid date itself.
   */
  private latestTimestampAllowed(): number {
    const now = this.readClock();
    return now === null
      ? MAX_MESSAGE_TIMESTAMP_MS
      : Math.min(now + MAX_CLOCK_LEAD_MS, MAX_MESSAGE_TIMESTAMP_MS);
  }

  /**
   * Computes the timestamp of an entry created here: a message being sent,
   * or a rejected envelope.
   *
   * It is the local time, or one millisecond after the latest entry of the
   * conversation when the clock has not moved past it, so entries sort in
   * the order they were created (a reply after the message it answers) even
   * within one millisecond or with clocks slightly apart.
   *
   * It never exceeds the local time by more than `MAX_CLOCK_LEAD_MS`,
   * whatever the conversation holds: a correspondent whose messages are
   * dated far ahead cannot drag what is written here into the future, nor
   * get that date back in the replies. When the conversation holds an entry
   * at or past that bound, a new entry is stamped with the bound itself and
   * placed by its order of insertion. That happens while entries follow a
   * message dated too far ahead faster than the clock advances, in which
   * case they share its timestamp and the correspondent orders them as they
   * arrive; and after the clock of the device was set back, in which case
   * the entries created before sort last until the clock passes them.
   *
   * @param conversation - Conversation the entry is added to.
   * @returns The timestamp, in Unix milliseconds; always a valid date.
   */
  private nextTimestamp(conversation: ConversationRecord): number {
    const latest = conversation.messages.at(-1)?.timestamp ?? -1;
    return Math.min(Math.max(this.readClock() ?? 0, latest + 1), this.latestTimestampAllowed());
  }

  /**
   * Finds a sent message by identifier.
   *
   * @param peer - Pseudo of the recipient.
   * @param messageId - Identifier of the message.
   * @returns The message, or `undefined` when there is none.
   */
  private findSent(peer: string, messageId: string): ConversationMessage | undefined {
    return this.conversations
      .get(peer)
      ?.messages.find((message) => message.direction === 'sent' && message.id === messageId);
  }

  /**
   * Replaces a message by a new version of itself, at the same position.
   *
   * @param conversation - Conversation that holds the message.
   * @param next - New version; same identifier and direction.
   */
  private replaceMessage(conversation: ConversationRecord, next: ConversationMessage): void {
    conversation.messages = conversation.messages.map((message) =>
      message.id === next.id && message.direction === next.direction ? next : message,
    );
  }

  /**
   * Removes an envelope from the retained list.
   *
   * @param messageId - Identifier of the message the envelope carries.
   * @returns The removed entry.
   * @throws {ConversationError} `UNKNOWN_HELD_ENVELOPE` when it is not retained.
   */
  private takeHeld(messageId: string): { messageId: string; peer: string } {
    const entry = this.held.find((candidate) => candidate.messageId === messageId);
    if (entry === undefined) {
      throw new ConversationError(
        'UNKNOWN_HELD_ENVELOPE',
        `No retained envelope carries the message "${messageId}"; it was already released or dropped.`,
      );
    }
    this.held = this.held.filter((candidate) => candidate !== entry);
    return entry;
  }

  /**
   * Updates the connection status and publishes the state.
   *
   * @param connection - New connection status.
   */
  private setConnection(connection: EngineConnection): void {
    this.connection = connection;
    this.publish();
  }

  /**
   * Notifies the event listeners.
   *
   * @param event - Event to deliver.
   */
  private emit(event: ConversationEvent): void {
    for (const listener of [...this.eventListeners]) {
      listener(event);
    }
  }

  /** Builds a new state snapshot and notifies the state listeners. */
  private publish(): void {
    this.state = this.buildState();
    for (const listener of [...this.stateListeners]) {
      listener(this.state);
    }
  }

  /**
   * Builds an immutable snapshot of the current state.
   *
   * @returns The snapshot; it shares no mutable structure with the engine.
   *   Its `conversations` record has no prototype, so a pseudo that is also
   *   the name of an inherited property is looked up and stored like any
   *   other (see `ConversationEngineState.conversations`).
   */
  private buildState(): ConversationEngineState {
    const conversations = createBareRecord<ConversationState>();
    for (const record of this.conversations.values()) {
      const { session } = record;
      conversations[record.peer] = Object.freeze({
        peer: record.peer,
        hasSession: session !== null,
        sessionRole: session?.role ?? null,
        peerIdentityKey: session?.peerIdentityKey ?? null,
        verification: session === null ? null : record.verification,
        identityKeyChanged:
          record.identityKeyChangeSeen ||
          (session !== null &&
            record.verification === 'unverified' &&
            record.verifiedIdentityKey !== null),
        messages: Object.freeze([...record.messages]),
      });
    }
    const held: HeldEnvelope[] = [];
    for (const entry of this.held) {
      const payload = this.findSent(entry.peer, entry.messageId)?.trace.payload;
      if (typeof payload === 'string') {
        held.push({ messageId: entry.messageId, peer: entry.peer, payload });
      }
    }
    return Object.freeze({
      identity: this.identity,
      connection: this.connection,
      localIdentityKey: this.keys?.identityKeyPair.publicKey ?? null,
      participants: Object.freeze([...this.participants]),
      conversations: Object.freeze(conversations),
      capriciousNetwork: Object.freeze({
        enabled: this.capricious,
        held: Object.freeze(held),
      }),
    });
  }
}

/**
 * Creates the conversation engine of a tab identity, idle until `start()`.
 *
 * @param options - Room and pseudo of the tab; optionally an IndexedDB
 *   implementation, a tab storage, a clock, a random source, the relay URL,
 *   a socket factory, a health check and a source of wake-up signals, which
 *   all default to the browser's, and the declaration that makes the tab the
 *   intruder of the interception demo.
 * @returns The engine.
 */
export function createConversationEngine(options: ConversationEngineOptions): ConversationEngine {
  return new ConversationEngine(options);
}
