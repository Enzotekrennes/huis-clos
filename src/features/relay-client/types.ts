/**
 * Types of the relay client: what the caller injects (signature, public
 * registration material, socket factory, clock), the observable connection
 * state, and the values handed back by events and requests.
 *
 * Types only. Binary values keep their wire form (unpadded base64url text),
 * as in the shared frame schemas; only the challenge message and its
 * signature are raw bytes.
 */
import type {
  IntruderDeclaration,
  OneTimePrekey,
  RelayErrorCode,
  RelayFrame,
  SignedPrekey,
} from '../../shared/frames.ts';
import type { RelayClientError } from './errors.ts';

/** A socket as the client uses it once it is created. */
export interface RelaySocket {
  /**
   * Writes one text frame.
   *
   * @param data - JSON text of the frame.
   */
  send(data: string): void;
  /**
   * Closes the socket, whether it is still connecting or already open.
   *
   * @param code - WebSocket close code.
   * @param reason - Short developer-facing reason.
   */
  close(code?: number, reason?: string): void;
}

/** Callbacks a socket invokes; the client ignores those of a socket it gave up on. */
export interface RelaySocketHandlers {
  /** The socket is open; the relay sends its challenge next. */
  onOpen(): void;
  /**
   * A message arrived.
   *
   * @param data - Raw message; anything but JSON text is reported as a
   *   protocol error.
   */
  onMessage(data: unknown): void;
  /**
   * The socket closed, or never opened. Must be called exactly once, also
   * after a failed connection attempt.
   *
   * @param code - WebSocket close code (1006 when the connection failed).
   */
  onClose(code: number): void;
}

/**
 * Opens a socket to the relay. Injected so tests run without a network.
 *
 * @param url - WebSocket URL of the room.
 * @param handlers - Callbacks to wire to the socket's events.
 * @returns The socket, possibly still connecting.
 */
export type RelaySocketFactory = (url: string, handlers: RelaySocketHandlers) => RelaySocket;

/** Source of time and timers. Injected so tests control every delay. */
export interface RelayClock {
  /** Current time in milliseconds; only differences are used. */
  now(): number;
  /**
   * Runs a callback once, later.
   *
   * @param callback - Function to run.
   * @param delayMs - Delay in milliseconds.
   * @returns A function that cancels the timer; harmless once it has fired.
   */
  schedule(callback: () => void, delayMs: number): () => void;
}

/**
 * Public material published by `register`, in wire form. Public keys and
 * signatures only: the matching private keys never reach this module.
 */
export interface RelayRegistration {
  /** Ed25519 identity public key, base64url. */
  identityKey: string;
  /** Signed prekey with its signature by the identity key. */
  signedPrekey: SignedPrekey;
  /** One-time prekeys to publish; may be empty. */
  oneTimePrekeys: OneTimePrekey[];
  /**
   * Given only by the intruder of the interception demo: registers the
   * pseudo with the role `intruder` and names the participant whose place it
   * takes (see the `register` frame). Left out by an ordinary member.
   */
  intruder?: IntruderDeclaration;
}

/** Everything a `RelayClient` needs; nothing is defaulted at this level. */
export interface RelayClientConfig {
  /** Room identifier, bound into the signed challenge. */
  roomId: string;
  /** Pseudo to register or authenticate as. */
  pseudo: string;
  /** WebSocket URL of the room (`ws(s)://<host>/ws/<roomId>`). */
  url: string;
  /**
   * Signs a message with the Ed25519 identity key. The client only ever
   * passes it the output of `encodeChallengeMessage`, never a raw nonce.
   *
   * @param message - Bytes to sign.
   * @returns The 64-byte signature.
   */
  sign: (message: Uint8Array) => Uint8Array;
  /**
   * Returns the public material to publish. Called each time the relay says
   * the pseudo is not registered, so the caller can hand over its current
   * stock of one-time prekeys.
   */
  registration: () => RelayRegistration;
  /** Opens the socket of one connection attempt. */
  createSocket: RelaySocketFactory;
  /** Time and timers. */
  clock: RelayClock;
  /**
   * Random source of the reconnection jitter.
   *
   * @returns A number in `[0, 1)`.
   */
  random: () => number;
}

/** Caller-facing options: `RelayClientConfig` with browser defaults. */
export type RelayClientOptions = Pick<
  RelayClientConfig,
  'roomId' | 'pseudo' | 'sign' | 'registration'
> &
  Partial<Pick<RelayClientConfig, 'url' | 'createSocket' | 'clock' | 'random'>>;

/** Handshake frame that proved the identity: first registration or reconnection. */
export type RelayAuthStep = 'register' | 'auth';

/**
 * Why a connection attempt or an established connection ended, when the
 * client is going to retry.
 *
 * - `connect-failed`: the socket never opened. The relay is unreachable or
 *   refused the upgrade (network down, quota exhausted, too many connections
 *   on the room). A browser does not expose which; a caller that needs to
 *   know can call the health endpoint when it sees this cause.
 * - `handshake-failed`: the socket opened but authentication did not
 *   complete (closed early, timed out, or answered a transient error).
 * - `connection-lost`: an authenticated connection closed.
 */
export type RelayDisconnectCause = 'connect-failed' | 'handshake-failed' | 'connection-lost';

/**
 * Why the client stopped for good. No reconnection follows; a new client is
 * needed to connect again.
 *
 * - `client-closed`: `close()` was called.
 * - `session-replaced`: the pseudo authenticated on a newer connection
 *   (close code 4001).
 * - `room-expired`: the relay purged the room (close code 4002).
 * - `rejected`: the relay refused `register` or `auth` in a way a retry
 *   cannot fix. `PSEUDO_TAKEN` and `ROOM_FULL` answer `register`, as do the
 *   refusals of an intruder's registration (`INVALID_INTRUDER_TARGET`,
 *   `INTRUDER_ALREADY_PRESENT`, `ROLE_MISMATCH`).
 *   `INVALID_CHALLENGE_SIGNATURE` answering `auth` means the pseudo is bound
 *   to another identity key: for a newcomer, the pseudo is taken.
 * - `local-failure`: the challenge could not be answered (`sign` or
 *   `registration` threw, or produced a frame the shared schema refuses).
 */
export type RelayCloseReason =
  | { kind: 'client-closed' }
  | { kind: 'session-replaced' }
  | { kind: 'room-expired' }
  | { kind: 'rejected'; code: RelayErrorCode; step: RelayAuthStep }
  | { kind: 'local-failure'; error: RelayClientError };

/**
 * Connection state of the client.
 *
 * `idle` → `connecting` → `authenticating` → `online`; a drop leads to
 * `reconnecting`, then `connecting` again. `closed` is terminal.
 */
export type RelayConnectionState =
  | { status: 'idle' }
  | {
      status: 'connecting';
      /** 0 for the first connection, then the number of the retry. */
      attempt: number;
    }
  | { status: 'authenticating' }
  | {
      status: 'online';
      /** Whether this connection registered the pseudo or re-authenticated it. */
      step: RelayAuthStep;
      /** Unused one-time prekeys the relay held when the connection was authenticated. */
      oneTimePrekeyCount: number;
    }
  | {
      status: 'reconnecting';
      /** Number of the retry being waited for, starting at 1. */
      attempt: number;
      /** Delay before that retry, in milliseconds. */
      retryInMs: number;
      /** Why the previous attempt or connection ended. */
      cause: RelayDisconnectCause;
    }
  | { status: 'closed'; reason: RelayCloseReason };

/**
 * One participant of the room, as listed by a `presence` frame: its pseudo,
 * whether it is connected, and its role (`member` when the frame omits it).
 */
export type RelayParticipant = Extract<RelayFrame, { type: 'presence' }>['participants'][number];

/** An envelope delivered by the relay, with the relay-assigned `id` to acknowledge. */
export type DeliveredEnvelope = Omit<Extract<RelayFrame, { type: 'envelope.deliver' }>, 'type'>;

/** Outcome of an accepted `envelope.send`. */
export interface AcceptedEnvelope {
  /** Relay-assigned identifier of the stored envelope. */
  id: string;
  /** `true` when the relay already held this `clientId`: nothing was stored again. */
  duplicate: boolean;
}
