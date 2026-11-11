/**
 * `RelayClient`: typed transport between one tab and the relay of its room.
 *
 * Opens the room WebSocket, answers the relay's challenge (`hello`, then
 * `register` or `auth`), validates every incoming frame, paces outgoing
 * frames under the relay's rate limit, matches answers to pending requests,
 * and reconnects with a capped exponential backoff. It also carries the
 * server-view subscription, restored after each reconnection, and the
 * declaration of the intruder of the interception demo, when the caller's
 * registration material holds one.
 *
 * It carries no protocol logic and no React: payloads are opaque, keys are
 * public and in wire form, and the only secret operation, signing the
 * challenge, is delegated to the caller's `sign` function. Delivery by the
 * relay is at-least-once: an envelope that was not acknowledged is delivered
 * again after each reconnection, so the caller deduplicates on the envelope
 * `id`.
 */
import { decodeBase64Url, encodeBase64Url } from '../../shared/base64url.ts';
import type {
  ClientFrame,
  OneTimePrekey,
  PrekeyBundle,
  RelayErrorCode,
  RelayFrame,
  ServerViewEventFrame,
  ServerViewSnapshotFrame,
} from '../../shared/frames.ts';
import { CLOSE_CODE_ROOM_EXPIRED, CLOSE_CODE_SESSION_REPLACED } from '../../shared/limits.ts';
import { encodeChallengeMessage } from '../../shared/relay-auth.ts';
import { reconnectDelay } from './backoff.ts';
import { decodeRelayFrame, encodeClientFrame } from './codec.ts';
import {
  CLOSE_CODE_NORMAL,
  HANDSHAKE_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  SEND_BUDGET_FRAMES,
} from './constants.ts';
import { RelayClientError } from './errors.ts';
import { sendDelay } from './pacing.ts';
import type {
  AcceptedEnvelope,
  DeliveredEnvelope,
  RelayAuthStep,
  RelayClientConfig,
  RelayCloseReason,
  RelayConnectionState,
  RelayDisconnectCause,
  RelayParticipant,
  RelaySocket,
} from './types.ts';

/**
 * Relay errors answering `register` or `auth` that a retry cannot fix: the
 * same keys would be refused again.
 */
const FATAL_AUTH_ERROR_CODES: ReadonlySet<RelayErrorCode> = new Set<RelayErrorCode>([
  'PSEUDO_TAKEN',
  'ROOM_FULL',
  'INVALID_CHALLENGE_SIGNATURE',
  'INVALID_PREKEY_SIGNATURE',
  'INVALID_INTRUDER_TARGET',
  'INTRUDER_ALREADY_PRESENT',
  'ROLE_MISMATCH',
]);

/** Relay frame of a given type. */
type RelayFrameOf<T extends RelayFrame['type']> = Extract<RelayFrame, { type: T }>;

/** Frames of the authentication handshake. */
type HandshakeFrame = RelayFrameOf<'challenge' | 'hello.ack' | 'registered' | 'authenticated'>;

/** Frames that only make sense on an authenticated connection. */
type SessionFrame = RelayFrameOf<
  | 'presence'
  | 'envelope.deliver'
  | 'bundle.response'
  | 'identity.response'
  | 'envelope.accepted'
  | 'prekeys.added'
  | 'serverview.snapshot'
  | 'serverview.event'
>;

/** A frame waiting for the send budget. */
interface QueuedFrame {
  /** JSON text, already validated. */
  data: string;
  /** Called right after the frame is written to the socket. */
  onSent: (() => void) | null;
}

/** A request whose answer has not arrived yet. */
interface PendingRequest<T> {
  /** Promise handed to the caller. */
  readonly promise: Promise<T>;
  /** Settles the request with the relay's answer. */
  readonly resolve: (value: T) => void;
  /** Settles the request with a failure. */
  readonly reject: (error: RelayClientError) => void;
}

/**
 * Connection of one pseudo to the relay of one room.
 *
 * Subscribe with the `on…` methods before calling `connect()`: the relay
 * delivers the waiting envelopes as soon as the connection is authenticated.
 * Listeners run synchronously and must not throw.
 */
export class RelayClient {
  private state: RelayConnectionState = { status: 'idle' };

  private readonly stateListeners = new Set<(state: RelayConnectionState) => void>();
  private readonly presenceListeners = new Set<(participants: RelayParticipant[]) => void>();
  private readonly envelopeListeners = new Set<(envelope: DeliveredEnvelope) => void>();
  private readonly errorListeners = new Set<(error: RelayClientError) => void>();
  private readonly serverViewSnapshotListeners = new Set<
    (snapshot: ServerViewSnapshotFrame) => void
  >();
  private readonly serverViewEventListeners = new Set<(event: ServerViewEventFrame) => void>();

  /** Whether the caller wants the server view; restored on each new connection. */
  private serverViewWanted = false;

  /** Socket of the current attempt or connection. */
  private socket: RelaySocket | null = null;
  /** Incremented whenever a socket is abandoned, so its late events are ignored. */
  private generation = 0;
  /** Whether the current socket reached the open state. */
  private opened = false;
  /** Raw nonce of the current socket's challenge. */
  private nonce: Uint8Array | null = null;
  /** Authentication frame sent on the current socket, if any. */
  private step: RelayAuthStep | null = null;
  /** Reconnection attempts since the last authenticated connection. */
  private attempt = 0;

  /** Frames waiting for the send budget, oldest first. */
  private outbox: QueuedFrame[] = [];
  /** Send times of the last frames written to the current socket. */
  private sentAt: number[] = [];

  private cancelFlush: (() => void) | null = null;
  private cancelHandshakeTimeout: (() => void) | null = null;
  private cancelReconnect: (() => void) | null = null;

  /** Pending `bundle.request`, by requested pseudo. */
  private readonly pendingBundles = new Map<string, PendingRequest<PrekeyBundle | null>>();
  /** Pending `identity.request`, by requested pseudo. */
  private readonly pendingIdentities = new Map<string, PendingRequest<string | null>>();
  /** Pending `envelope.send`, by client identifier. */
  private readonly pendingEnvelopes = new Map<string, PendingRequest<AcceptedEnvelope>>();
  /** Pending `prekeys.add`, oldest first; the relay answers them in order. */
  private readonly pendingPrekeys: PendingRequest<number>[] = [];
  /** `reject` of every pending request, to fail them all at once. */
  private readonly rejectors = new Set<(error: RelayClientError) => void>();

  /**
   * Builds an idle client; nothing happens until `connect()`.
   *
   * @param config - Room, pseudo, caller-supplied signature and registration
   *   functions, and the injected socket factory, clock and random source.
   */
  constructor(private readonly config: RelayClientConfig) {}

  /**
   * Returns the current connection state.
   *
   * @returns The state; a new object is set on each change.
   */
  getState(): RelayConnectionState {
    return this.state;
  }

  /**
   * Subscribes to connection state changes.
   *
   * @param listener - Called with each new state.
   * @returns A function that removes the subscription.
   */
  onState(listener: (state: RelayConnectionState) => void): () => void {
    return subscribe(this.stateListeners, listener);
  }

  /**
   * Subscribes to presence updates of the room.
   *
   * @param listener - Called with every participant and its online flag,
   *   each time the relay broadcasts presence.
   * @returns A function that removes the subscription.
   */
  onPresence(listener: (participants: RelayParticipant[]) => void): () => void {
    return subscribe(this.presenceListeners, listener);
  }

  /**
   * Subscribes to envelopes delivered to this pseudo.
   *
   * The same envelope `id` is delivered again after a reconnection until it
   * is acknowledged with `ackEnvelope`: the listener must ignore an `id` it
   * already processed (and may acknowledge it again).
   *
   * @param listener - Called with each delivered envelope.
   * @returns A function that removes the subscription.
   */
  onEnvelope(listener: (envelope: DeliveredEnvelope) => void): () => void {
    return subscribe(this.envelopeListeners, listener);
  }

  /**
   * Subscribes to errors that settle no request: a relay `error` frame not
   * tied to a pending request (its code is the relay's), or `PROTOCOL_ERROR`
   * for an incoming frame that was ignored.
   *
   * @param listener - Called with each error.
   * @returns A function that removes the subscription.
   */
  onError(listener: (error: RelayClientError) => void): () => void {
    return subscribe(this.errorListeners, listener);
  }

  /**
   * Subscribes to the snapshots of the server view: what the relay's tables
   * held when it answered `subscribeServerView`.
   *
   * @param listener - Called with each `serverview.snapshot` frame. Its `seq`
   *   is the number of the last event the relay sent on the current
   *   connection; it starts again from 0 on each new connection.
   * @returns A function that removes the subscription.
   */
  onServerViewSnapshot(listener: (snapshot: ServerViewSnapshotFrame) => void): () => void {
    return subscribe(this.serverViewSnapshotListeners, listener);
  }

  /**
   * Subscribes to the live events of the server view: what the relay just
   * did. Events only arrive after `subscribeServerView`.
   *
   * @param listener - Called with each `serverview.event` frame, in order.
   *   A `seq` that is not the previous one plus 1 means an event was missed:
   *   call `subscribeServerView` again to get a fresh snapshot.
   * @returns A function that removes the subscription.
   */
  onServerViewEvent(listener: (event: ServerViewEventFrame) => void): () => void {
    return subscribe(this.serverViewEventListeners, listener);
  }

  /**
   * Asks the relay for the server view: one snapshot, then live events.
   *
   * The subscription is remembered: after each reconnection the client asks
   * again by itself, so a fresh snapshot follows every new connection. That
   * automatic request is written to the new socket before the `online` state
   * is announced. Calling the method again while subscribed asks for a fresh
   * snapshot.
   *
   * The subscription belongs to the connection, not to whoever asked for it,
   * and callers are not counted. Give the server view a single owner per
   * client (one `ServerViewStore`): with two, the first that calls
   * `unsubscribeServerView` ends the view of the other as well.
   *
   * @param onSent - Called once, right after the `serverview.subscribe` frame
   *   of this call is written to the socket. Like any frame it first waits
   *   behind every frame already queued, and the queue only empties at
   *   `SEND_BUDGET_FRAMES` frames per sliding window of `SEND_WINDOW_MS`: the
   *   wait is not bounded by one window (behind 180 queued frames it lasts
   *   about nine, close to 100 s). A caller that times the relay's answer
   *   therefore starts counting here, not at the call. Not called when the
   *   method returns `false`, nor when the connection drops before the frame
   *   is written.
   * @returns `true` when the request was queued on the current connection;
   *   `false` when the client is not `online`, in which case the request is
   *   sent as soon as a connection is authenticated (never on a `closed`
   *   client).
   */
  subscribeServerView(onSent?: () => void): boolean {
    this.serverViewWanted = true;
    return this.sendServerViewFrame('serverview.subscribe', onSent ?? null);
  }

  /**
   * Stops the server view: the relay stops sending events, and the client no
   * longer subscribes after a reconnection. The relay sends no answer.
   *
   * It ends the subscription of the connection whoever asked for it: see
   * `subscribeServerView` for why the server view takes a single owner.
   *
   * @returns `true` when the request was queued on the current connection;
   *   `false` when the client is not `online` (the relay holds no
   *   subscription for a connection that is gone).
   */
  unsubscribeServerView(): boolean {
    this.serverViewWanted = false;
    return this.sendServerViewFrame('serverview.unsubscribe', null);
  }

  /**
   * Starts connecting. Has an effect only on an `idle` client: a client that
   * already started or is `closed` ignores the call.
   *
   * @remarks Opens a socket and starts the handshake timer.
   */
  connect(): void {
    if (this.state.status !== 'idle') {
      return;
    }
    this.openSocket();
  }

  /**
   * Requests the public key bundle of a participant, to open a session.
   *
   * Each request makes the relay consume one of that participant's one-time
   * prekeys. A call for a pseudo whose answer is still awaited returns the
   * same promise and sends nothing.
   *
   * @param pseudo - Participant whose bundle is requested.
   * @returns The bundle, or `null` when the pseudo is not registered in the
   *   room. Rejects with a `RelayClientError`: `NOT_CONNECTED`,
   *   `OUTGOING_FRAME_INVALID` (malformed pseudo), `REQUEST_TIMEOUT`,
   *   `CONNECTION_LOST` or `CLIENT_CLOSED`.
   */
  requestBundle(pseudo: string): Promise<PrekeyBundle | null> {
    const pending = this.pendingBundles.get(pseudo);
    if (pending !== undefined) {
      return pending.promise;
    }
    return this.submit<PrekeyBundle | null>({ type: 'bundle.request', pseudo }, (request) => {
      this.pendingBundles.set(pseudo, request);
      return () => {
        this.pendingBundles.delete(pseudo);
      };
    });
  }

  /**
   * Requests the identity public key of a participant, to compute a safety
   * number before any session exists with it.
   *
   * Unlike `requestBundle`, the request consumes none of that participant's
   * one-time prekeys. A call for a pseudo whose answer is still awaited
   * returns the same promise and sends nothing.
   *
   * @param pseudo - Participant whose identity key is requested.
   * @returns The Ed25519 identity public key in base64url, or `null` when
   *   the pseudo is not registered in the room. In a room with an intruder,
   *   the key served for its target is the intruder's, as in the bundle.
   *   Rejects with a `RelayClientError`: `NOT_CONNECTED`,
   *   `OUTGOING_FRAME_INVALID` (malformed pseudo), `REQUEST_TIMEOUT`,
   *   `CONNECTION_LOST` or `CLIENT_CLOSED`.
   */
  requestIdentityKey(pseudo: string): Promise<string | null> {
    const pending = this.pendingIdentities.get(pseudo);
    if (pending !== undefined) {
      return pending.promise;
    }
    return this.submit<string | null>({ type: 'identity.request', pseudo }, (request) => {
      this.pendingIdentities.set(pseudo, request);
      return () => {
        this.pendingIdentities.delete(pseudo);
      };
    });
  }

  /**
   * Sends an opaque envelope to a participant.
   *
   * The relay deduplicates on `clientId`: after `CONNECTION_LOST` or
   * `REQUEST_TIMEOUT` the caller can send again with the same `clientId`
   * without creating a second envelope. A call with a `clientId` whose answer
   * is still awaited returns the same promise and sends nothing.
   *
   * @param recipient - Pseudo of the recipient.
   * @param payload - Opaque payload, base64url; never decoded here.
   * @param clientId - Caller-chosen identifier of this envelope, 1 to 64
   *   base64url characters.
   * @returns The relay-assigned `id` and whether the relay already held this
   *   `clientId`. Rejects with a `RelayClientError`: the code of the relay's
   *   `error` frame carrying the same `clientId` (`UNKNOWN_PARTICIPANT`,
   *   `QUEUE_FULL`), or `NOT_CONNECTED`, `OUTGOING_FRAME_TOO_LARGE`,
   *   `OUTGOING_FRAME_INVALID`, `REQUEST_TIMEOUT`, `CONNECTION_LOST`,
   *   `CLIENT_CLOSED`.
   */
  sendEnvelope(recipient: string, payload: string, clientId: string): Promise<AcceptedEnvelope> {
    const pending = this.pendingEnvelopes.get(clientId);
    if (pending !== undefined) {
      return pending.promise;
    }
    return this.submit<AcceptedEnvelope>(
      { type: 'envelope.send', recipient, payload, clientId },
      (request) => {
        this.pendingEnvelopes.set(clientId, request);
        return () => {
          this.pendingEnvelopes.delete(clientId);
        };
      },
    );
  }

  /**
   * Acknowledges a delivered envelope, which the relay then deletes. The
   * relay sends no answer.
   *
   * @param id - Relay-assigned identifier received with the envelope.
   * @returns `true` when the acknowledgement was queued; `false` when the
   *   client is not `online`, in which case the relay delivers the envelope
   *   again after the next authentication.
   * @throws {RelayClientError} `OUTGOING_FRAME_INVALID` when `id` is not a
   *   UUID.
   */
  ackEnvelope(id: string): boolean {
    if (this.state.status !== 'online') {
      return false;
    }
    const encoded = encodeClientFrame({ type: 'envelope.ack', id });
    if (!encoded.ok) {
      throw encoded.error;
    }
    this.enqueue(encoded.data, null);
    return true;
  }

  /**
   * Adds one-time prekeys to this pseudo's stock on the relay.
   *
   * @param oneTimePrekeys - Public keys to add, at least one; an identifier
   *   already in stock is ignored by the relay.
   * @returns The number of unused one-time prekeys the relay now holds.
   *   Rejects with a `RelayClientError`: `PREKEY_LIMIT` (nothing was stored),
   *   or `NOT_CONNECTED`, `OUTGOING_FRAME_TOO_LARGE`, `OUTGOING_FRAME_INVALID`,
   *   `REQUEST_TIMEOUT`, `CONNECTION_LOST`, `CLIENT_CLOSED`.
   */
  addPrekeys(oneTimePrekeys: OneTimePrekey[]): Promise<number> {
    return this.submit<number>({ type: 'prekeys.add', oneTimePrekeys }, (request) => {
      this.pendingPrekeys.push(request);
      return () => {
        const index = this.pendingPrekeys.indexOf(request);
        if (index !== -1) {
          this.pendingPrekeys.splice(index, 1);
        }
      };
    });
  }

  /**
   * Closes the client for good: no reconnection follows.
   *
   * @remarks Closes the socket, cancels every timer, rejects pending
   *   requests with `CLIENT_CLOSED`, notifies state listeners of the `closed`
   *   state (unless the client was already closed), then removes every
   *   subscription. Safe to call more than once.
   */
  close(): void {
    if (this.state.status !== 'closed') {
      this.terminate({ kind: 'client-closed' });
    }
    this.stateListeners.clear();
    this.presenceListeners.clear();
    this.envelopeListeners.clear();
    this.errorListeners.clear();
    this.serverViewSnapshotListeners.clear();
    this.serverViewEventListeners.clear();
  }

  /**
   * Queues a server-view frame when the connection is authenticated.
   *
   * @param type - Frame to send; it has no other field.
   * @param onSent - Called right after the frame is written to the socket;
   *   never called when the frame is not queued or the connection drops first.
   * @returns Whether the frame was queued (`false` when not `online`).
   */
  private sendServerViewFrame(
    type: 'serverview.subscribe' | 'serverview.unsubscribe',
    onSent: (() => void) | null,
  ): boolean {
    if (this.state.status !== 'online') {
      return false;
    }
    this.enqueue(JSON.stringify({ type } satisfies ClientFrame), onSent);
    return true;
  }

  /**
   * Opens the socket of a new attempt and arms the handshake timer.
   *
   * @remarks Moves to `connecting`, or to `reconnecting` when the socket
   *   cannot even be created.
   */
  private openSocket(): void {
    const generation = ++this.generation;
    const isCurrent = (): boolean => generation === this.generation;
    this.cancelHandshakeTimeout = this.config.clock.schedule(() => {
      this.cancelHandshakeTimeout = null;
      this.retry(this.opened ? 'handshake-failed' : 'connect-failed');
    }, HANDSHAKE_TIMEOUT_MS);
    try {
      this.socket = this.config.createSocket(this.config.url, {
        onOpen: () => {
          if (isCurrent()) {
            this.opened = true;
          }
        },
        onMessage: (data) => {
          if (isCurrent()) {
            this.handleMessage(data);
          }
        },
        onClose: (code) => {
          if (isCurrent()) {
            this.handleClose(code);
          }
        },
      });
    } catch {
      // The factory refused to create the socket: for the caller this is a
      // connection attempt that failed, retried like any other.
      this.retry('connect-failed');
      return;
    }
    this.setState({ status: 'connecting', attempt: this.attempt });
  }

  /**
   * Reacts to the end of the current socket.
   *
   * @param code - WebSocket close code.
   * @remarks Stops for good on `CLOSE_CODE_SESSION_REPLACED` and
   *   `CLOSE_CODE_ROOM_EXPIRED`; schedules a reconnection otherwise.
   */
  private handleClose(code: number): void {
    // Already closed by the other side: nothing left to close.
    this.socket = null;
    if (code === CLOSE_CODE_SESSION_REPLACED) {
      this.terminate({ kind: 'session-replaced' });
      return;
    }
    if (code === CLOSE_CODE_ROOM_EXPIRED) {
      this.terminate({ kind: 'room-expired' });
      return;
    }
    if (this.state.status === 'online') {
      this.retry('connection-lost');
      return;
    }
    this.retry(this.opened ? 'handshake-failed' : 'connect-failed');
  }

  /**
   * Validates an incoming message and routes the frame.
   *
   * @param data - Raw message of the current socket.
   * @remarks A message that matches no relay schema is reported as
   *   `PROTOCOL_ERROR` and dropped.
   */
  private handleMessage(data: unknown): void {
    const frame = decodeRelayFrame(data);
    if (frame === null) {
      this.emitError(
        new RelayClientError(
          'PROTOCOL_ERROR',
          'The relay sent a message that matches no known frame schema; it was ignored.',
        ),
      );
      return;
    }
    switch (frame.type) {
      case 'error':
        this.handleErrorFrame(frame);
        return;
      case 'challenge':
      case 'hello.ack':
      case 'registered':
      case 'authenticated':
        this.handleHandshakeFrame(frame);
        return;
      default:
        this.handleSessionFrame(frame);
    }
  }

  /**
   * Advances the authentication handshake.
   *
   * @param frame - Validated handshake frame.
   * @remarks `challenge` → sends `hello`; `hello.ack` → signs and sends
   *   `register` or `auth`; `registered` / `authenticated` → `online`, after
   *   writing `serverview.subscribe` when the server view is wanted. A
   *   frame that does not fit the current step, or names another pseudo, is
   *   reported as `PROTOCOL_ERROR` and ignored.
   */
  private handleHandshakeFrame(frame: HandshakeFrame): void {
    const { pseudo } = this.config;
    switch (frame.type) {
      case 'challenge': {
        const nonce = decodeBase64Url(frame.nonce);
        if (this.state.status !== 'connecting' || nonce === null) {
          this.reportUnexpected(frame.type);
          return;
        }
        this.nonce = nonce;
        if (this.sendHandshakeFrame({ type: 'hello', pseudo })) {
          this.setState({ status: 'authenticating' });
        }
        return;
      }
      case 'hello.ack':
        if (
          this.state.status !== 'authenticating' ||
          this.step !== null ||
          this.nonce === null ||
          frame.pseudo !== pseudo
        ) {
          this.reportUnexpected(frame.type);
          return;
        }
        this.answerChallenge(frame.registered ? 'auth' : 'register', this.nonce);
        return;
      case 'registered':
      case 'authenticated': {
        const step: RelayAuthStep = frame.type === 'registered' ? 'register' : 'auth';
        if (
          this.state.status !== 'authenticating' ||
          this.step !== step ||
          frame.pseudo !== pseudo
        ) {
          this.reportUnexpected(frame.type);
          return;
        }
        this.cancelHandshakeTimeout?.();
        this.cancelHandshakeTimeout = null;
        this.attempt = 0;
        if (this.serverViewWanted) {
          // The subscription belonged to the previous connection: ask again,
          // which also brings a fresh snapshot. The frame is written at once,
          // before listeners see `online`: the handshake used only two frames
          // of this connection's send budget.
          this.enqueue(
            JSON.stringify({ type: 'serverview.subscribe' } satisfies ClientFrame),
            null,
          );
        }
        this.setState({ status: 'online', step, oneTimePrekeyCount: frame.oneTimePrekeyCount });
      }
    }
  }

  /**
   * Signs the challenge and sends `register` or `auth`.
   *
   * The signed message is always `encodeChallengeMessage(roomId, pseudo,
   * nonce)`, never the raw nonce.
   *
   * @param step - Frame to send, after the relay's `hello.ack`.
   * @param nonce - Raw nonce of the current socket's challenge.
   * @remarks Calls the caller's `sign`, and `registration` for `register`.
   *   Closes the client with a `local-failure` reason when either throws or
   *   yields a frame the shared schema refuses.
   */
  private answerChallenge(step: RelayAuthStep, nonce: Uint8Array): void {
    const { roomId, pseudo } = this.config;
    let frame: ClientFrame;
    try {
      const challengeSignature = encodeBase64Url(
        this.config.sign(encodeChallengeMessage(roomId, pseudo, nonce)),
      );
      if (step === 'auth') {
        frame = { type: 'auth', pseudo, challengeSignature };
      } else {
        const { identityKey, signedPrekey, oneTimePrekeys, intruder } = this.config.registration();
        frame = {
          type: 'register',
          pseudo,
          identityKey,
          signedPrekey,
          oneTimePrekeys,
          challengeSignature,
          ...(intruder === undefined ? {} : { intruder }),
        };
      }
    } catch (cause) {
      this.terminate({
        kind: 'local-failure',
        error: new RelayClientError(
          'CREDENTIALS_FAILED',
          'The "sign" or "registration" function threw while answering the relay challenge.',
          { cause },
        ),
      });
      return;
    }
    this.step = step;
    this.sendHandshakeFrame(frame);
  }

  /**
   * Queues a handshake frame.
   *
   * @param frame - `hello`, `register` or `auth`.
   * @returns `false` when the frame was refused locally, in which case the
   *   client is now `closed` with a `local-failure` reason.
   */
  private sendHandshakeFrame(frame: ClientFrame): boolean {
    const encoded = encodeClientFrame(frame);
    if (!encoded.ok) {
      this.terminate({ kind: 'local-failure', error: encoded.error });
      return false;
    }
    this.enqueue(encoded.data, null);
    return true;
  }

  /**
   * Handles a frame of an authenticated connection: events and answers.
   *
   * @param frame - Validated frame.
   * @remarks An answer that matches no pending request (it arrived after
   *   the request timed out) is dropped. Any of these frames before
   *   authentication is reported as `PROTOCOL_ERROR` and ignored.
   */
  private handleSessionFrame(frame: SessionFrame): void {
    if (this.state.status !== 'online') {
      this.reportUnexpected(frame.type);
      return;
    }
    switch (frame.type) {
      case 'presence':
        emit(this.presenceListeners, frame.participants);
        return;
      case 'envelope.deliver':
        emit(this.envelopeListeners, {
          id: frame.id,
          sender: frame.sender,
          payload: frame.payload,
          receivedAt: frame.receivedAt,
        });
        return;
      case 'bundle.response':
        this.pendingBundles.get(frame.pseudo)?.resolve(frame.bundle);
        return;
      case 'identity.response':
        this.pendingIdentities.get(frame.pseudo)?.resolve(frame.identityKey);
        return;
      case 'envelope.accepted':
        this.pendingEnvelopes
          .get(frame.clientId)
          ?.resolve({ id: frame.id, duplicate: frame.duplicate });
        return;
      case 'prekeys.added':
        this.pendingPrekeys[0]?.resolve(frame.oneTimePrekeyCount);
        return;
      case 'serverview.snapshot':
        emit(this.serverViewSnapshotListeners, frame);
        return;
      case 'serverview.event':
        emit(this.serverViewEventListeners, frame);
    }
  }

  /**
   * Handles a relay `error` frame.
   *
   * @param frame - Validated `error` frame.
   * @remarks `SESSION_REPLACED` and `ROOM_EXPIRED` close the client. During
   *   the handshake, a fatal answer to `register` or `auth` closes the client
   *   with a `rejected` reason and any other error abandons the attempt and
   *   schedules a retry. Once online, an error carrying the `clientId` of a
   *   pending `sendEnvelope` rejects it, `PREKEY_LIMIT` rejects the oldest
   *   pending `addPrekeys`, and anything else goes to the error listeners.
   */
  private handleErrorFrame(frame: RelayFrameOf<'error'>): void {
    if (frame.code === 'SESSION_REPLACED') {
      this.terminate({ kind: 'session-replaced' });
      return;
    }
    if (frame.code === 'ROOM_EXPIRED') {
      this.terminate({ kind: 'room-expired' });
      return;
    }
    const error = new RelayClientError(frame.code, `The relay answered: ${frame.message}`);
    if (this.state.status !== 'online') {
      if (this.step !== null && FATAL_AUTH_ERROR_CODES.has(frame.code)) {
        this.terminate({ kind: 'rejected', code: frame.code, step: this.step });
        return;
      }
      this.retry('handshake-failed');
      this.emitError(error);
      return;
    }
    const envelope =
      frame.clientId === undefined ? undefined : this.pendingEnvelopes.get(frame.clientId);
    if (envelope !== undefined) {
      envelope.reject(error);
      return;
    }
    const prekeys = frame.code === 'PREKEY_LIMIT' ? this.pendingPrekeys[0] : undefined;
    if (prekeys !== undefined) {
      prekeys.reject(error);
      return;
    }
    this.emitError(error);
  }

  /**
   * Validates a request frame, queues it and tracks its answer.
   *
   * @param frame - Request frame.
   * @param track - Stores the pending request where its answer will find it
   *   and returns the function that removes it.
   * @returns The promise of the answer. Rejects at once with `NOT_CONNECTED`
   *   when the client is not `online`, or with the local validation error;
   *   later with `REQUEST_TIMEOUT` when no answer arrives within
   *   `REQUEST_TIMEOUT_MS` of the frame being written to the socket.
   */
  private submit<T>(
    frame: ClientFrame,
    track: (request: PendingRequest<T>) => () => void,
  ): Promise<T> {
    if (this.state.status !== 'online') {
      return Promise.reject(
        new RelayClientError(
          'NOT_CONNECTED',
          `Cannot send "${frame.type}": the relay connection is not online.`,
        ),
      );
    }
    const encoded = encodeClientFrame(frame);
    if (!encoded.ok) {
      return Promise.reject(encoded.error);
    }

    let resolvePromise: (value: T) => void = () => undefined;
    let rejectPromise: (error: RelayClientError) => void = () => undefined;
    const promise = new Promise<T>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    let cancelTimeout: (() => void) | null = null;
    let untrack: (() => void) | null = null;
    const finish = (): void => {
      cancelTimeout?.();
      untrack?.();
      this.rejectors.delete(request.reject);
    };
    const request: PendingRequest<T> = {
      promise,
      resolve: (value) => {
        finish();
        resolvePromise(value);
      },
      reject: (error) => {
        finish();
        rejectPromise(error);
      },
    };
    untrack = track(request);
    this.rejectors.add(request.reject);
    this.enqueue(encoded.data, () => {
      cancelTimeout = this.config.clock.schedule(() => {
        request.reject(
          new RelayClientError(
            'REQUEST_TIMEOUT',
            `The relay did not answer "${frame.type}" within ${String(REQUEST_TIMEOUT_MS)} ms.`,
          ),
        );
      }, REQUEST_TIMEOUT_MS);
    });
    return promise;
  }

  /**
   * Adds a frame to the outbox and sends what the budget allows.
   *
   * @param data - Validated JSON text.
   * @param onSent - Called once the frame is written to the socket.
   */
  private enqueue(data: string, onSent: (() => void) | null): void {
    this.outbox.push({ data, onSent });
    if (this.cancelFlush === null) {
      this.flush();
    }
  }

  /**
   * Writes queued frames to the socket, in order, while the send budget
   * allows it; arms a timer for the rest.
   */
  private flush(): void {
    this.cancelFlush = null;
    while (this.socket !== null) {
      const next = this.outbox[0];
      if (next === undefined) {
        return;
      }
      const now = this.config.clock.now();
      const delay = sendDelay(this.sentAt, now);
      if (delay > 0) {
        this.cancelFlush = this.config.clock.schedule(() => {
          this.flush();
        }, delay);
        return;
      }
      this.outbox.shift();
      this.socket.send(next.data);
      this.sentAt.push(now);
      if (this.sentAt.length > SEND_BUDGET_FRAMES) {
        this.sentAt.shift();
      }
      next.onSent?.();
    }
  }

  /**
   * Abandons the current socket and everything tied to it.
   *
   * @remarks Closes the socket if it is still there, cancels the handshake
   *   and send timers, empties the outbox, and makes the socket's later
   *   events ignored.
   */
  private releaseConnection(): void {
    this.generation += 1;
    this.cancelHandshakeTimeout?.();
    this.cancelHandshakeTimeout = null;
    this.cancelFlush?.();
    this.cancelFlush = null;
    this.outbox = [];
    this.sentAt = [];
    this.opened = false;
    this.nonce = null;
    this.step = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(CLOSE_CODE_NORMAL, 'Client closed');
  }

  /**
   * Gives up on the current socket and schedules a reconnection.
   *
   * @param cause - Why the attempt or the connection ended.
   * @remarks Rejects pending requests with `CONNECTION_LOST`, arms the
   *   backoff timer and moves to `reconnecting`.
   */
  private retry(cause: RelayDisconnectCause): void {
    this.releaseConnection();
    this.rejectPending(
      new RelayClientError(
        'CONNECTION_LOST',
        'The relay connection dropped before the answer arrived; the request may be sent again.',
      ),
    );
    this.attempt += 1;
    const retryInMs = reconnectDelay(this.attempt, this.config.random());
    this.cancelReconnect = this.config.clock.schedule(() => {
      this.cancelReconnect = null;
      this.openSocket();
    }, retryInMs);
    this.setState({ status: 'reconnecting', attempt: this.attempt, retryInMs, cause });
  }

  /**
   * Stops the client for good.
   *
   * @param reason - Why; becomes the reason of the `closed` state.
   * @remarks Closes the socket, cancels every timer and rejects pending
   *   requests (`CLIENT_CLOSED` after `close()`, `CONNECTION_LOST` otherwise).
   */
  private terminate(reason: RelayCloseReason): void {
    this.releaseConnection();
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    this.rejectPending(
      reason.kind === 'client-closed'
        ? new RelayClientError('CLIENT_CLOSED', 'The relay client was closed by its owner.')
        : new RelayClientError(
            'CONNECTION_LOST',
            `The relay connection ended for good (${reason.kind}).`,
          ),
    );
    this.setState({ status: 'closed', reason });
  }

  /**
   * Rejects every pending request.
   *
   * @param error - Error each pending promise rejects with.
   */
  private rejectPending(error: RelayClientError): void {
    for (const reject of [...this.rejectors]) {
      reject(error);
    }
  }

  /**
   * Reports a valid frame that makes no sense in the current state.
   *
   * @param type - Type of the ignored frame.
   */
  private reportUnexpected(type: RelayFrame['type']): void {
    this.emitError(
      new RelayClientError(
        'PROTOCOL_ERROR',
        `The relay sent "${type}" at an unexpected moment (state "${this.state.status}"); it was ignored.`,
      ),
    );
  }

  /**
   * Notifies the error listeners.
   *
   * @param error - Error that settles no request.
   */
  private emitError(error: RelayClientError): void {
    emit(this.errorListeners, error);
  }

  /**
   * Stores the new state and notifies the state listeners. Always called
   * last, so a listener sees a client that is consistent with the state.
   *
   * @param state - New state.
   */
  private setState(state: RelayConnectionState): void {
    this.state = state;
    emit(this.stateListeners, state);
  }
}

/**
 * Adds a listener to a set.
 *
 * @param listeners - Set to add to.
 * @param listener - Listener to add.
 * @returns A function that removes it.
 */
function subscribe<T>(
  listeners: Set<(value: T) => void>,
  listener: (value: T) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Calls every listener of a set, including those removed during the call.
 *
 * @param listeners - Listeners to call.
 * @param value - Value passed to each one.
 */
function emit<T>(listeners: ReadonlySet<(value: T) => void>, value: T): void {
  for (const listener of [...listeners]) {
    listener(value);
  }
}
