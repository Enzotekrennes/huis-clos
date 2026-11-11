/**
 * Types of the conversation engine: its options, the observable state
 * snapshot (connection, participants, conversations, messages, held
 * envelopes) and the events it emits.
 *
 * Types only. Every snapshot is immutable: the engine publishes a new object
 * on each change and never mutates one it handed out.
 */
import type { DoubleRatchetErrorCode } from '../../protocol/double-ratchet/index.ts';
import type { Ed25519PublicKey, RandomSource } from '../../protocol/primitives/index.ts';
import type { X3dhErrorCode } from '../../protocol/x3dh/index.ts';
import type { ParticipantRole, RelayErrorCode } from '../../shared/frames.ts';
import type { IdentityLockManager, TabIdentity, TabIdentityStorage } from '../keystore/index.ts';
import type {
  RelayClient,
  RelayClientErrorCode,
  RelayClock,
  RelayDisconnectCause,
  RelayHealthFetch,
  RelayOutageDiagnosis,
  RelaySocketFactory,
  RelayWakeSource,
} from '../relay-client/index.ts';
import type { ConversationError } from './errors.ts';
import type { MessageTrace } from './trace.ts';

/** What the caller provides to build an engine. Only `identity` is required. */
export interface ConversationEngineOptions {
  /** Room and pseudo of this tab. */
  readonly identity: TabIdentity;
  /** IndexedDB implementation; defaults to the browser's. Tests pass a fake. */
  readonly indexedDb?: IDBFactory;
  /**
   * Where the tab identity is remembered across reloads; defaults to the
   * browser's `sessionStorage` when there is one.
   */
  readonly tabStorage?: TabIdentityStorage;
  /** Time and timers, shared with the relay client; defaults to the system clock. */
  readonly clock?: RelayClock;
  /**
   * Source of every random byte (keys, envelope identifiers, reconnection
   * jitter); defaults to the platform generator. Inject a deterministic
   * source only in tests.
   */
  readonly random?: RandomSource;
  /** WebSocket URL of the room; defaults to `/ws/<roomId>` on the page's origin. */
  readonly relayUrl?: string;
  /** Socket factory of the relay client; defaults to the browser WebSocket. */
  readonly createSocket?: RelaySocketFactory;
  /**
   * Health check the relay client sends after a failed connection, to tell
   * an exhausted daily quota from an unreachable relay. Defaults to a
   * `fetch` of `/api/health` on the relay's host, but only when
   * `createSocket` is left out: with an injected socket and no health check,
   * none is made and the diagnosis of an outage stays `unknown`.
   */
  readonly fetchHealth?: RelayHealthFetch;
  /**
   * Signals that wake up a relay client whose reconnection attempts are
   * paused; defaults to the browser's (tab back to the foreground, network
   * back).
   */
  readonly wakeSource?: RelayWakeSource;
  /**
   * Lock manager that keeps two tabs of one browser from running the same
   * identity at once (they share IndexedDB). One lock manager stands for one
   * tab. Left out, it is `navigator.locks` when the browser has one; `null`
   * turns the lock off. Without a lock manager nothing is locked: a second
   * tab that picks the same pseudo loads the same keys and the relay closes
   * the first tab's connection (`session-replaced`).
   */
  readonly locks?: IdentityLockManager | null;
  /**
   * Makes this tab the intruder of the interception demo. Left out, the tab
   * is an ordinary member.
   *
   * Given, the pseudo is registered with the role `intruder`, which puts the
   * room in its explicit malicious mode: the relay serves this tab's public
   * keys to whoever asks for the target's, and delivers here the envelopes
   * the others address to the target. The engine itself behaves as any
   * other: it holds its own keys only and decrypts with the normal protocol
   * what was, unknowingly, encrypted for it.
   *
   * Only sent when the relay does not know the pseudo yet; a reloaded tab
   * re-authenticates and keeps the role the relay stored. `start()` throws
   * `INVALID_PEER`, and nothing is created, when the target is not a
   * well-formed pseudo or is the pseudo of this tab. The relay refuses the
   * registration, which closes the engine with the reason `rejected` and
   * erases the keys just created, when the target is not registered in the
   * room (`INVALID_INTRUDER_TARGET`) and when the room already has an
   * intruder (`INTRUDER_ALREADY_PRESENT`).
   */
  readonly intruder?: {
    /** Pseudo of the participant, already registered in the room, to impersonate. */
    readonly target: string;
  };
}

/**
 * What the engine hands out of its relay connection for the server view: the
 * connection state, the server-view frames and the subscription, and nothing
 * else. It gives no access to envelopes, key bundles, registration or keys.
 *
 * Two things more come with it. `reconnectNow`, the request for an immediate
 * connection attempt, so the "retry" of the server view does not wait for
 * the next automatic attempt. `onServerViewRefusal`, the notice that the
 * relay refused a snapshot request it will serve later, so the server view
 * waits instead of reporting a snapshot that did not come. The engine always
 * provides both; they are optional in the type only so that an object
 * written before they existed still fits.
 *
 * It has the shape the server-view store expects of a relay
 * (`ServerViewRelay`), so it can be passed to `new ServerViewStore(…)` as
 * is. The type is derived from the relay client, not from the server view:
 * the engine does not depend on that feature.
 */
export type EngineServerViewRelay = Pick<
  RelayClient,
  | 'getState'
  | 'onState'
  | 'onServerViewSnapshot'
  | 'onServerViewEvent'
  | 'subscribeServerView'
  | 'unsubscribeServerView'
> &
  Partial<Pick<RelayClient, 'reconnectNow' | 'onServerViewRefusal'>>;

/**
 * Why the engine stopped for good. A new engine is needed afterwards.
 *
 * - `pseudo-taken`: the pseudo is not available to this tab. Either the
 *   relay binds it to another identity key in this room, in which case keys
 *   created by this attempt were erased; or another tab of this browser is
 *   running this very identity, in which case nothing was read, written or
 *   erased and the relay was not contacted.
 * - `room-full`: the room already has its maximum number of participants.
 * - `room-expired`: the relay purged the room after its inactivity delay.
 * - `session-replaced`: the same identity connected from another tab or a reload.
 * - `rejected`: the relay refused the identity for another reason; `code`
 *   says which, among them the refusals of an intruder's registration
 *   (`INVALID_INTRUDER_TARGET`, `INTRUDER_ALREADY_PRESENT`, `ROLE_MISMATCH`).
 *   Keys created by this attempt were erased.
 * - `left`: `leave()` was called; local data of the identity was erased.
 * - `stopped`: `stop()` was called; local data is kept.
 * - `failed`: the engine could not start or lost its local storage.
 */
export type EngineCloseReason =
  | { readonly kind: 'pseudo-taken' }
  | { readonly kind: 'room-full' }
  | { readonly kind: 'room-expired' }
  | { readonly kind: 'session-replaced' }
  | { readonly kind: 'rejected'; readonly code: RelayErrorCode }
  | { readonly kind: 'left' }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'failed'; readonly error: ConversationError };

/**
 * Connection status of the engine.
 *
 * `idle` → `starting` (local keys and history) → `connecting` → `online`; a
 * drop leads to `reconnecting`, then `connecting` again. `closed` is terminal.
 *
 * `reconnecting` covers the whole time the tab is disconnected and not
 * trying: waiting for the next automatic attempt, or `paused` once the
 * engine stopped trying by itself. Its `diagnosis` says what to tell the
 * visitor: daily quota used up (with `resumesAt`), relay unreachable, or
 * nothing established.
 */
export type EngineConnection =
  | { readonly status: 'idle' }
  | { readonly status: 'starting' }
  | {
      readonly status: 'connecting';
      /**
       * 0 for the first connection of a series (the very first one, or the
       * first after a pause), then the number of the retry.
       */
      readonly attempt: number;
    }
  | { readonly status: 'online' }
  | {
      readonly status: 'reconnecting';
      /** Number of the retry being waited for, starting at 1. */
      readonly attempt: number;
      /**
       * Delay before the next automatic attempt, in milliseconds, counted
       * from the moment the state was published. During a quota pause it
       * runs until one minute after the daily reset. `Infinity` when no
       * automatic attempt is planned: paused without a resume time.
       */
      readonly retryInMs: number;
      /** Why the previous attempt or connection ended. */
      readonly cause: RelayDisconnectCause;
      /**
       * What is established about the outage. `quota-exceeded`: a free daily
       * quota of the hosting platform is used up, said only on a recognised
       * signal. `relay-unreachable`: the health check got no usable answer
       * (network down, server stopped, anything doubtful). `unknown`:
       * nothing established (check pending, or the relay answers although
       * the connection failed).
       *
       * The engine always sets this field and the three below. They are
       * optional only so that a state described without them, as before
       * they existed, is still valid, and reads as `unknown`, not paused, no
       * resume time, immediate attempt possible.
       */
      readonly diagnosis?: RelayOutageDiagnosis;
      /**
       * `true` once the engine stopped trying by itself: the automatic
       * attempts are used up, or the diagnosis is `quota-exceeded`. A pause
       * ends with `reconnectNow()`, or by itself: when the tab comes back
       * to the foreground or the network comes back (not during a quota
       * pause), and at `resumesAt` for a quota pause.
       */
      readonly paused?: boolean;
      /**
       * When the relay is expected back, in Unix milliseconds: the next
       * 00:00 UTC when the diagnosis is `quota-exceeded`, `null` otherwise.
       * To display in the visitor's time zone.
       */
      readonly resumesAt?: number | null;
      /**
       * Whether `reconnectNow()` would start a connection attempt at once:
       * `true` in this state, also during a quota pause.
       */
      readonly canRetryNow?: boolean;
    }
  | { readonly status: 'closed'; readonly reason: EngineCloseReason };

/** One participant of the room, as last announced by the relay. */
export interface RoomParticipant {
  /** Pseudo of the participant. */
  readonly pseudo: string;
  /** Whether the participant is connected right now. */
  readonly online: boolean;
  /** `true` for the local identity. */
  readonly isSelf: boolean;
  /**
   * Role the relay announces for the participant: `intruder` for the third
   * participant of the interception demo, to keep out of the choice of a
   * correspondent, `member` for everyone else, including a participant
   * announced by a relay frame that carries no role.
   */
  readonly role: ParticipantRole;
}

/**
 * Why a received envelope was rejected.
 *
 * - `INVALID_PAYLOAD`: the payload does not follow the wire format or
 *   carries unusable key material.
 * - `NO_SESSION`: a normal message arrived although no session exists with
 *   its sender.
 * - `SESSION_SUPERSEDED`: an initial message for a session that lost the
 *   simultaneous-opening tie-break; the sender switches to the kept session.
 * - `INVALID_PLAINTEXT`: the message decrypted but its content does not
 *   follow the plaintext format.
 * - An X3DH code: the initial header could not be answered (unknown prekey,
 *   unusable key).
 * - A Double Ratchet code: `AUTHENTICATION_FAILED` (altered), `DUPLICATE_MESSAGE`
 *   (replayed), `INVALID_HEADER`, `TOO_MANY_SKIPPED_MESSAGES`.
 */
export type RejectionReason =
  | 'INVALID_PAYLOAD'
  | 'NO_SESSION'
  | 'SESSION_SUPERSEDED'
  | 'INVALID_PLAINTEXT'
  | X3dhErrorCode
  | DoubleRatchetErrorCode;

/**
 * Why a sent message is `failed`.
 *
 * - `dropped`: the envelope was discarded by the capricious network mode.
 * - `relay-refused`: the relay refused the envelope; `code` says why.
 * - `session-superseded`: the message was encrypted in a session that lost
 *   the simultaneous-opening tie-break; the correspondent cannot read it.
 * - `unknown`: the message was restored from the key store, which keeps the
 *   state but not the reason.
 */
export type MessageFailure =
  | { readonly kind: 'dropped' }
  | { readonly kind: 'relay-refused'; readonly code: RelayClientErrorCode }
  | { readonly kind: 'session-superseded' }
  | { readonly kind: 'unknown' };

/**
 * Where a message stands.
 *
 * - `pending`: encrypted and stored locally, not yet accepted by the relay;
 *   sent again with the same identifier after a reconnection or a reload.
 * - `held`: retained by the capricious network mode until released or dropped.
 * - `sent`: accepted by the relay.
 * - `failed`: will never reach the correspondent; see `failure`.
 * - `received`: decrypted locally.
 * - `rejected`: a received envelope that could not be accepted; see `rejection`.
 */
export type MessageStatus = 'pending' | 'held' | 'sent' | 'failed' | 'received' | 'rejected';

/** One entry of a conversation. */
export interface ConversationMessage {
  /**
   * Identifier, unique per direction: the client-chosen envelope identifier
   * for a sent message, the relay's envelope identifier for a received or
   * rejected one.
   */
  readonly id: string;
  /** Pseudo of the correspondent. */
  readonly peer: string;
  /** Whether the local identity wrote the message or received it. */
  readonly direction: 'sent' | 'received';
  /** Current status. */
  readonly status: MessageStatus;
  /** Plaintext; `null` for a rejected envelope, which never yields any. */
  readonly text: string | null;
  /**
   * Position of the message in the conversation, in Unix milliseconds;
   * always a valid date. For a sent message, the time it was stamped with.
   * For a received message, the sending time its sender declared, brought
   * back to `MAX_CLOCK_LEAD_MS` after the local time of reception when it
   * was further ahead; an old declared time is kept as it is. For a rejected
   * envelope, the local time of arrival.
   */
  readonly timestamp: number;
  /** Reason of a rejection; `null` unless `status` is `rejected`. */
  readonly rejection: RejectionReason | null;
  /** Reason of a failure; `null` unless `status` is `failed`. */
  readonly failure: MessageFailure | null;
  /** Educational trace of the message. */
  readonly trace: MessageTrace;
}

/** Verification status of a correspondent; `null` while no session exists. */
export type ConversationVerification = 'unverified' | 'verified' | null;

/** Everything the engine knows about the exchange with one correspondent. */
export interface ConversationState {
  /** Pseudo of the correspondent. */
  readonly peer: string;
  /** Whether a session exists with this correspondent. */
  readonly hasSession: boolean;
  /** Which side opened the current session; `null` without a session. */
  readonly sessionRole: 'initiator' | 'responder' | null;
  /** Ed25519 identity public key of the correspondent for the current session. */
  readonly peerIdentityKey: Ed25519PublicKey | null;
  /** Whether the visitor verified that identity key. */
  readonly verification: ConversationVerification;
  /**
   * `true` when the correspondent's identity key is not the one of an
   * earlier session: seen changing since the engine started, or different
   * from the key that had been verified.
   */
  readonly identityKeyChanged: boolean;
  /**
   * Messages sent, received and rejected, ordered by `timestamp`; entries
   * with the same timestamp keep their local order of arrival.
   */
  readonly messages: readonly ConversationMessage[];
}

/** An outgoing envelope retained by the capricious network mode. */
export interface HeldEnvelope {
  /** Identifier of the message the envelope carries. */
  readonly messageId: string;
  /** Pseudo of the recipient. */
  readonly peer: string;
  /** Payload as the relay would see it (base64url). */
  readonly payload: string;
}

/** State of the capricious network mode. */
export interface CapriciousNetworkState {
  /** Whether new outgoing envelopes are retained instead of sent. */
  readonly enabled: boolean;
  /** Retained envelopes, in the order they were encrypted. */
  readonly held: readonly HeldEnvelope[];
}

/** Immutable snapshot of everything the interface displays. */
export interface ConversationEngineState {
  /** Room and pseudo of this tab. */
  readonly identity: TabIdentity;
  /** Connection status. */
  readonly connection: EngineConnection;
  /** Local Ed25519 identity public key; `null` until `start()` loaded or created the keys. */
  readonly localIdentityKey: Ed25519PublicKey | null;
  /** Participants of the room, local identity included; empty until the relay announces them. */
  readonly participants: readonly RoomParticipant[];
  /**
   * Conversations by correspondent pseudo.
   *
   * The record has no prototype, because a pseudo may be the name of a
   * property every plain object inherits (`toString`, `constructor`,
   * `__proto__`…). Hence `conversations[pseudo]` is `undefined` for any
   * pseudo without a conversation, whatever its name, and a correspondent
   * named `__proto__` is an entry like any other. For the same reason the
   * record has no method of its own: use `Object.keys`, `Object.entries`,
   * `Object.hasOwn` or `in`, not `conversations.hasOwnProperty(…)`.
   */
  readonly conversations: Readonly<Record<string, ConversationState>>;
  /** Capricious network mode. */
  readonly capriciousNetwork: CapriciousNetworkState;
}

/**
 * Something the interface must react to once, in addition to the state.
 *
 * - `peer-identity-changed`: a correspondent opened a new session under
 *   another identity key; verification was reset to `unverified`.
 * - `session-superseded`: both sides opened a session at the same time and
 *   the local one lost the tie-break; messages sent in it are now `failed`.
 * - `error`: a background operation failed (storage, relay); nothing was
 *   silently dropped, the affected envelope will be delivered again.
 */
export type ConversationEvent =
  | {
      readonly type: 'peer-identity-changed';
      readonly peer: string;
      /** Identity key of the replaced session. */
      readonly previousIdentityKey: Ed25519PublicKey;
      /** Identity key of the new session. */
      readonly identityKey: Ed25519PublicKey;
      /** Whether the previous key had been marked verified. */
      readonly wasVerified: boolean;
    }
  | {
      readonly type: 'session-superseded';
      readonly peer: string;
      /** Identifiers of the sent messages that became `failed`. */
      readonly failedMessageIds: readonly string[];
    }
  | { readonly type: 'error'; readonly error: ConversationError };
