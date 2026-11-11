/**
 * In-memory relay for the tests of the conversation engine: one room that
 * speaks the real frame protocol to real relay clients, with the behaviour
 * of `RoomRelay` that matters to a conversation (signed registration, key
 * bundles with one-time prekey consumption, a repeated registration that
 * only adds the keys the stock lacks, identity keys, envelope queue,
 * delivery on authentication, acknowledgement, presence with roles, session
 * replacement, and the malicious mode an intruder's registration starts,
 * decided by the very rule the real relay applies). It answers a server-view
 * subscription with a snapshot of what it holds and sends no server-view
 * event: enough to plug a server-view store on an engine; the events are
 * tested against the real relay.
 *
 * It also offers what a test needs and a real relay does not: inspection of
 * the queue and of a stock of one-time prekeys, forced disconnections, an
 * exhausted daily quota, the health check of the deployment (answered as
 * the Worker would), lost answers, an answer that never comes, a refused
 * server-view snapshot, ignored acknowledgements, injected envelopes, and
 * the hooks a correspondent driven by hand uses in place of a connection.
 * Test-only: nothing here may be imported by application code, and nothing
 * is exported from the feature's public API.
 */
import {
  asEd25519PublicKey,
  base64UrlToBytes,
  bytesToBase64Url,
  ed25519Verify,
} from '../../../protocol/primitives/index.ts';
import {
  clientFrameSchema,
  type ClientFrame,
  type OneTimePrekey,
  type ParticipantRole,
  type PrekeyBundle,
  type RelayErrorCode,
  type RelayFrame,
  type ServerViewSnapshotFrame,
  type SignedPrekey,
} from '../../../shared/frames.ts';
import {
  CHALLENGE_NONCE_BYTES,
  CLOSE_CODE_SESSION_REPLACED,
  MAX_FRAME_BYTES,
  MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT,
  MAX_PARTICIPANTS_PER_ROOM,
  SERVER_VIEW_MAX_ENVELOPES,
  SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
} from '../../../shared/limits.ts';
import { actualCounterpart, type Impersonation } from '../../../shared/impersonation.ts';
import { encodeChallengeMessage, encodeSignedPrekeyMessage } from '../../../shared/relay-auth.ts';
import type {
  RelayHealthResponse,
  RelayRegistration,
  RelaySocket,
  RelaySocketHandlers,
} from '../../relay-client/index.ts';

/** Close code a browser reports when a connection ends without a close frame. */
const CLOSE_CODE_ABNORMAL = 1006;

/** A participant registered in the simulated room. */
interface Participant {
  identityKey: string;
  signedPrekey: SignedPrekey;
  oneTimePrekeys: OneTimePrekey[];
  role: ParticipantRole;
  /** Clock of the room when the pseudo was first registered. */
  registeredAt: number;
}

/** An envelope waiting for its acknowledgement. */
export interface QueuedEnvelope {
  /** Relay-assigned identifier. */
  readonly id: string;
  /** Pseudo of the sender. */
  readonly sender: string;
  /** Pseudo of the recipient. */
  readonly recipient: string;
  /** Client-chosen identifier, `null` for an injected envelope. */
  readonly clientId: string | null;
  /** Opaque payload. */
  readonly payload: string;
}

/** Relay side of one socket. */
interface Connection {
  readonly handlers: RelaySocketHandlers;
  readonly nonce: Uint8Array;
  /** Pseudo once authenticated. */
  pseudo: string | null;
  /** False once either side closed the socket. */
  open: boolean;
}

/**
 * Verifies an Ed25519 signature given in wire form.
 *
 * @param identityKey - Public key, base64url.
 * @param message - Signed bytes.
 * @param signature - Signature, base64url.
 * @returns Whether the signature is valid.
 */
function verifies(identityKey: string, message: Uint8Array, signature: string): boolean {
  return ed25519Verify(
    asEd25519PublicKey(base64UrlToBytes(identityKey)),
    message,
    base64UrlToBytes(signature),
  );
}

/** One simulated room. Pass `createSocket` to the engines under test. */
export class SimulatedRelay {
  private readonly participants = new Map<string, Participant>();
  private readonly connections = new Set<Connection>();
  /** Malicious mode of the room; `null` until an intruder registers. */
  private impersonation: Impersonation | null = null;
  private envelopes: QueuedEnvelope[] = [];
  private reachable = true;
  private quotaExceeded = false;
  private healthChecks = 0;
  private ignoringAcknowledgements = false;
  private losingNextAcceptance = false;
  private withholdingNextAcceptance = false;
  /** Delay the next snapshot request is refused with; `null` when it is served. */
  private refusingNextSnapshotFor: number | null = null;
  private storedCount = 0;
  private openedSockets = 0;

  /** Every frame received from a client, oldest first. */
  readonly receivedFrames: ClientFrame[] = [];

  /**
   * Creates an empty room.
   *
   * @param now - Clock used to stamp stored envelopes.
   * @param maxParticipants - Capacity of the room; defaults to the real limit.
   */
  constructor(
    private readonly now: () => number = () => 0,
    private readonly maxParticipants: number = MAX_PARTICIPANTS_PER_ROOM,
  ) {}

  /**
   * Socket factory to inject in an engine. Frames to the client are
   * delivered in later microtasks, in order, as a real socket would: never
   * from inside the client's own call.
   *
   * @param url - URL asked by the client; its last segment is the room identifier.
   * @param handlers - Client callbacks.
   * @returns The client side of a new socket.
   */
  readonly createSocket = (url: string, handlers: RelaySocketHandlers): RelaySocket => {
    const roomId = url.slice(url.lastIndexOf('/') + 1);
    this.openedSockets += 1;
    const connection: Connection = {
      handlers,
      nonce: crypto.getRandomValues(new Uint8Array(CHALLENGE_NONCE_BYTES)),
      pseudo: null,
      open: this.reachable && !this.quotaExceeded,
    };
    if (!connection.open) {
      queueMicrotask(() => {
        handlers.onClose(CLOSE_CODE_ABNORMAL);
      });
    } else {
      this.connections.add(connection);
      queueMicrotask(() => {
        handlers.onOpen();
      });
      this.send(connection, { type: 'challenge', nonce: bytesToBase64Url(connection.nonce) });
    }
    return {
      send: (data) => {
        if (this.connections.has(connection)) {
          this.receive(connection, roomId, data);
        }
      },
      close: () => {
        this.release(connection);
      },
    };
  };

  // --- Inspection ----------------------------------------------------------

  /**
   * Lists the envelopes still waiting for an acknowledgement.
   *
   * @param recipient - Restricts the list to the envelopes addressed to one
   *   pseudo, whoever they are delivered to.
   * @returns The envelopes, oldest first.
   */
  queuedEnvelopes(recipient?: string): readonly QueuedEnvelope[] {
    return this.envelopes.filter(
      (envelope) => recipient === undefined || envelope.recipient === recipient,
    );
  }

  /**
   * Counts the envelopes ever stored. A resend recognized by its `clientId`
   * while its first copy still waited is not counted; a resend that arrived
   * after the first copy was acknowledged is a new envelope and is counted.
   *
   * @returns The number of envelopes accepted or injected.
   */
  storedEnvelopeCount(): number {
    return this.storedCount;
  }

  /**
   * Counts the sockets clients asked for, whether they opened or not.
   *
   * @returns The number of calls to `createSocket` so far.
   */
  socketCount(): number {
    return this.openedSockets;
  }

  /**
   * Counts the unused one-time prekeys held for a participant.
   *
   * @param pseudo - Pseudo of the participant.
   * @returns The stock; zero for an unknown pseudo.
   */
  oneTimePrekeyCount(pseudo: string): number {
    return this.participants.get(pseudo)?.oneTimePrekeys.length ?? 0;
  }

  /**
   * Returns the malicious mode of the room.
   *
   * @returns Who impersonates whom, or `null` while no intruder registered.
   */
  impersonationState(): Impersonation | null {
    return this.impersonation;
  }

  /**
   * Tells whether a pseudo has an authenticated connection.
   *
   * @param pseudo - Pseudo to look for.
   * @returns True when the participant is connected.
   */
  isOnline(pseudo: string): boolean {
    return [...this.connections].some((connection) => connection.pseudo === pseudo);
  }

  // --- Faults and test hooks -----------------------------------------------

  /**
   * Health check of the simulated deployment, to inject in an engine along
   * with `createSocket`. It answers as the Worker would: a network error
   * while the relay is unreachable, 503 `quota-exceeded` while the daily
   * quota is used up, 200 `ok` otherwise.
   *
   * @returns The answer; rejects while the relay is unreachable.
   */
  readonly fetchHealth = (): Promise<RelayHealthResponse> => {
    this.healthChecks += 1;
    if (!this.reachable) {
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    const status = this.quotaExceeded ? 'quota-exceeded' : 'ok';
    return Promise.resolve({
      ok: !this.quotaExceeded,
      text: () => Promise.resolve(JSON.stringify({ status })),
    });
  };

  /**
   * Counts the health checks received so far.
   *
   * @returns The number of calls to `fetchHealth`.
   */
  healthCheckCount(): number {
    return this.healthChecks;
  }

  /**
   * Uses up, or gives back, the daily quota of the simulated deployment.
   *
   * @param exceeded - When true, every open socket drops, new sockets fail
   *   to open and the health check answers `quota-exceeded`.
   */
  setQuotaExceeded(exceeded: boolean): void {
    this.quotaExceeded = exceeded;
    if (exceeded) {
      for (const connection of [...this.connections]) {
        this.drop(connection, CLOSE_CODE_ABNORMAL);
      }
    }
  }

  /**
   * Makes the relay unreachable or reachable again.
   *
   * @param reachable - When false, every open socket drops and new sockets
   *   fail to open.
   */
  setReachable(reachable: boolean): void {
    this.reachable = reachable;
    if (!reachable) {
      for (const connection of [...this.connections]) {
        this.drop(connection, CLOSE_CODE_ABNORMAL);
      }
    }
  }

  /**
   * Drops the connection of a participant, as a network cut would.
   *
   * @param pseudo - Pseudo whose sockets are dropped.
   */
  disconnect(pseudo: string): void {
    for (const connection of [...this.connections]) {
      if (connection.pseudo === pseudo) {
        this.drop(connection, CLOSE_CODE_ABNORMAL);
      }
    }
  }

  /**
   * Makes the relay keep delivered envelopes whatever the recipient
   * acknowledges, as if every `envelope.ack` were lost.
   *
   * @param ignoring - Whether acknowledgements are ignored.
   */
  ignoreAcknowledgements(ignoring: boolean): void {
    this.ignoringAcknowledgements = ignoring;
  }

  /**
   * Arms a cut during the next `envelope.send`: the envelope is stored and
   * delivered, but the sender's socket drops before `envelope.accepted`.
   */
  loseNextAcceptance(): void {
    this.losingNextAcceptance = true;
  }

  /**
   * Makes the relay stay silent after the next `envelope.send`: the envelope
   * is stored and delivered and the sender's socket stays open, but
   * `envelope.accepted` is never sent, so the sender's request runs into its
   * timeout.
   */
  withholdNextAcceptance(): void {
    this.withholdingNextAcceptance = true;
  }

  /**
   * Makes the relay refuse the next `serverview.subscribe` it receives, as
   * the real relay does for a connection that asked for too many snapshots:
   * it answers `SERVER_VIEW_RATE_LIMITED` with the delay to wait, and serves
   * the requests that follow.
   *
   * @param retryAfterMs - Delay the refusal states, in milliseconds.
   */
  refuseNextSnapshot(retryAfterMs: number): void {
    this.refusingNextSnapshotFor = retryAfterMs;
  }

  /**
   * Lists the one-time prekeys the relay holds for a participant.
   *
   * @param pseudo - Pseudo of the participant.
   * @returns The keys in serving order; empty for an unknown pseudo.
   */
  oneTimePrekeysOf(pseudo: string): readonly OneTimePrekey[] {
    return [...(this.participants.get(pseudo)?.oneTimePrekeys ?? [])];
  }

  /**
   * Stores and delivers an envelope no client sent, as a relay that replays
   * or alters traffic would.
   *
   * @param sender - Pseudo announced as the sender.
   * @param recipient - Pseudo of the recipient.
   * @param payload - Payload to deliver as is.
   * @returns The identifier given to the envelope.
   */
  inject(sender: string, recipient: string, payload: string): string {
    return this.store({ sender, recipient, payload, clientId: null }).id;
  }

  /**
   * Removes one-time prekeys from a participant's stock, as bundle requests
   * of other participants would.
   *
   * @param pseudo - Pseudo of the participant.
   * @param count - Number of keys to remove, oldest first.
   */
  takeOneTimePrekeys(pseudo: string, count: number): void {
    this.participants.get(pseudo)?.oneTimePrekeys.splice(0, count);
  }

  /**
   * Registers a participant that never connects: a correspondent driven by
   * hand, which reads and writes the queue through the hooks below.
   *
   * @param pseudo - Pseudo to register; replaces a previous registration.
   * @param registration - Public keys to publish, in wire form. Signatures
   *   are not checked: the hook stands for a registration that succeeded.
   */
  registerOffline(pseudo: string, registration: RelayRegistration): void {
    this.participants.set(pseudo, {
      identityKey: registration.identityKey,
      signedPrekey: registration.signedPrekey,
      oneTimePrekeys: [...registration.oneTimePrekeys],
      role: 'member',
      registeredAt: this.now(),
    });
    this.broadcastPresence();
  }

  /**
   * Serves the key bundle of a participant exactly as `bundle.request`
   * does, deleting the one-time prekey it hands out. In malicious mode the
   * bundle served for the target to anyone but the intruder is the
   * intruder's.
   *
   * @param pseudo - Pseudo whose bundle is wanted.
   * @param requester - Pseudo that asks.
   * @returns The bundle, or `null` when the pseudo is not registered.
   */
  serveBundle(pseudo: string, requester: string): PrekeyBundle | null {
    const target = this.participants.get(actualCounterpart(requester, pseudo, this.impersonation));
    if (target === undefined) {
      return null;
    }
    return {
      identityKey: target.identityKey,
      signedPrekey: target.signedPrekey,
      oneTimePrekey: target.oneTimePrekeys.shift() ?? null,
    };
  }

  /**
   * Hands over the envelopes waiting for a recipient and deletes them, as a
   * delivery followed by an acknowledgement would.
   *
   * @param recipient - Pseudo of the recipient.
   * @returns The envelopes, oldest first; they are no longer queued.
   */
  collect(recipient: string): readonly QueuedEnvelope[] {
    const collected = this.queuedEnvelopes(recipient);
    this.envelopes = this.envelopes.filter((envelope) => envelope.recipient !== recipient);
    return collected;
  }

  /**
   * Forgets a participant, as a purged room would, so the pseudo can be
   * registered again under another identity key.
   *
   * @param pseudo - Pseudo to forget; its connection is dropped and its
   *   queued envelopes are deleted.
   */
  unregister(pseudo: string): void {
    this.disconnect(pseudo);
    this.participants.delete(pseudo);
    if (this.impersonation?.intruder === pseudo || this.impersonation?.target === pseudo) {
      this.impersonation = null;
    }
    this.envelopes = this.envelopes.filter((envelope) => envelope.recipient !== pseudo);
    this.broadcastPresence();
  }

  // --- Protocol ------------------------------------------------------------

  /**
   * Handles one frame written by a client.
   *
   * @param connection - Connection the frame arrived on.
   * @param roomId - Room identifier of the connection.
   * @param data - JSON text of the frame.
   * @throws {Error} When the client writes a frame the shared schema refuses.
   */
  private receive(connection: Connection, roomId: string, data: string): void {
    if (new TextEncoder().encode(data).length > MAX_FRAME_BYTES) {
      this.sendError(connection, 'FRAME_TOO_LARGE');
      return;
    }
    const frame = clientFrameSchema.parse(JSON.parse(data));
    this.receivedFrames.push(frame);
    switch (frame.type) {
      case 'hello':
        this.send(connection, {
          type: 'hello.ack',
          pseudo: frame.pseudo,
          registered: this.participants.has(frame.pseudo),
        });
        return;
      case 'register':
        this.handleRegister(connection, roomId, frame);
        return;
      case 'auth':
        this.handleAuth(connection, roomId, frame);
        return;
      default:
        break;
    }
    const { pseudo } = connection;
    if (pseudo === null) {
      this.sendError(connection, 'NOT_AUTHENTICATED');
      return;
    }
    switch (frame.type) {
      case 'prekeys.add': {
        const participant = this.participants.get(pseudo);
        participant?.oneTimePrekeys.push(...frame.oneTimePrekeys);
        this.send(connection, {
          type: 'prekeys.added',
          oneTimePrekeyCount: participant?.oneTimePrekeys.length ?? 0,
        });
        return;
      }
      case 'bundle.request':
        this.send(connection, {
          type: 'bundle.response',
          pseudo: frame.pseudo,
          bundle: this.serveBundle(frame.pseudo, pseudo),
        });
        return;
      case 'identity.request':
        this.send(connection, {
          type: 'identity.response',
          pseudo: frame.pseudo,
          identityKey:
            this.participants.get(actualCounterpart(pseudo, frame.pseudo, this.impersonation))
              ?.identityKey ?? null,
        });
        return;
      case 'envelope.send':
        this.handleEnvelopeSend(connection, pseudo, frame);
        return;
      case 'envelope.ack':
        if (!this.ignoringAcknowledgements) {
          this.envelopes = this.envelopes.filter(
            (envelope) => envelope.id !== frame.id || this.receiverOf(envelope) !== pseudo,
          );
        }
        return;
      case 'serverview.subscribe':
        if (this.refusingNextSnapshotFor !== null) {
          this.send(connection, {
            type: 'error',
            code: 'SERVER_VIEW_RATE_LIMITED',
            message: 'Simulated relay: SERVER_VIEW_RATE_LIMITED',
            retryAfterMs: this.refusingNextSnapshotFor,
          });
          this.refusingNextSnapshotFor = null;
          return;
        }
        this.send(connection, this.serverViewSnapshot());
        return;
      case 'serverview.unsubscribe':
        // No event is ever sent: there is nothing to stop.
        return;
    }
  }

  /**
   * Describes what the room holds, as the real relay answers a server-view
   * subscription. No event follows it: its sequence number stays 0.
   *
   * @returns The snapshot frame: participants in registration order and the
   *   most recent pending envelopes.
   */
  private serverViewSnapshot(): ServerViewSnapshotFrame {
    const listed = this.envelopes.slice(-SERVER_VIEW_MAX_ENVELOPES);
    return {
      type: 'serverview.snapshot',
      seq: 0,
      at: this.now(),
      room: {
        createdAt: 0,
        lastActivityAt: 0,
        impersonationTarget: this.impersonation?.target ?? null,
      },
      participants: [...this.participants].map(([pseudo, participant]) => ({
        pseudo,
        role: participant.role,
        identityKey: participant.identityKey,
        signedPrekey: participant.signedPrekey,
        oneTimePrekeyCount: participant.oneTimePrekeys.length,
        oneTimePrekeyIds: participant.oneTimePrekeys.map(({ id }) => id),
        registeredAt: participant.registeredAt,
      })),
      envelopes: listed.map((envelope) => ({
        id: envelope.id,
        sender: envelope.sender,
        recipient: envelope.recipient,
        payloadBytes: Math.floor((envelope.payload.length * 3) / 4),
        receivedAt: this.now(),
        payloadPreview: envelope.payload.slice(0, SERVER_VIEW_PAYLOAD_PREVIEW_CHARS),
        payloadTruncated: envelope.payload.length > SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
      })),
      envelopeTotal: this.envelopes.length,
      envelopesTruncated: this.envelopes.length > listed.length,
    };
  }

  /**
   * Tells which participant an envelope is delivered to.
   *
   * @param envelope - Queued envelope.
   * @returns Its recipient, or the intruder for an envelope the malicious
   *   mode redirects.
   */
  private receiverOf(envelope: QueuedEnvelope): string {
    return actualCounterpart(envelope.sender, envelope.recipient, this.impersonation);
  }

  /**
   * Registers a pseudo, with the checks of the real relay.
   *
   * As on the real relay, a pseudo that registers again with the same
   * identity key keeps its stock of one-time prekeys: the signed prekey is
   * replaced, and only the keys whose identifier the stock lacks are added,
   * within `MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT`. Nothing is deleted.
   *
   * @param connection - Connection being authenticated.
   * @param roomId - Room identifier bound into the challenge.
   * @param frame - `register` frame.
   */
  private handleRegister(
    connection: Connection,
    roomId: string,
    frame: Extract<ClientFrame, { type: 'register' }>,
  ): void {
    const challenge = encodeChallengeMessage(roomId, frame.pseudo, connection.nonce);
    if (!verifies(frame.identityKey, challenge, frame.challengeSignature)) {
      this.sendError(connection, 'INVALID_CHALLENGE_SIGNATURE');
      return;
    }
    const signedPrekey = encodeSignedPrekeyMessage(base64UrlToBytes(frame.signedPrekey.publicKey));
    if (!verifies(frame.identityKey, signedPrekey, frame.signedPrekey.signature)) {
      this.sendError(connection, 'INVALID_PREKEY_SIGNATURE');
      return;
    }
    const existing = this.participants.get(frame.pseudo);
    if (existing !== undefined && existing.identityKey !== frame.identityKey) {
      this.sendError(connection, 'PSEUDO_TAKEN');
      return;
    }
    if (existing === undefined && this.participants.size >= this.maxParticipants) {
      this.sendError(connection, 'ROOM_FULL');
      return;
    }
    const target = frame.intruder?.target ?? null;
    const refusal = this.checkRole(frame.pseudo, target, existing);
    if (refusal !== null) {
      this.sendError(connection, refusal);
      return;
    }
    const stock = existing?.oneTimePrekeys ?? [];
    const inStock = new Set(stock.map(({ id }) => id));
    const missing = frame.oneTimePrekeys
      .filter(({ id }) => !inStock.has(id))
      .slice(0, Math.max(0, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT - stock.length));
    this.participants.set(frame.pseudo, {
      identityKey: frame.identityKey,
      signedPrekey: frame.signedPrekey,
      oneTimePrekeys: [...stock, ...missing],
      role: target === null ? 'member' : 'intruder',
      registeredAt: existing?.registeredAt ?? this.now(),
    });
    if (target !== null) {
      this.impersonation = { intruder: frame.pseudo, target };
    }
    this.authenticate(connection, frame.pseudo, 'registered');
  }

  /**
   * Checks the role a `register` frame asks for, with the refusals of the
   * real relay.
   *
   * @param pseudo - Pseudo being registered.
   * @param target - Target the frame declares as an intruder; `null` for a member.
   * @param existing - Participant already registered under the pseudo, if any.
   * @returns `null` when the registration may proceed, otherwise the error code.
   */
  private checkRole(
    pseudo: string,
    target: string | null,
    existing: Participant | undefined,
  ): RelayErrorCode | null {
    if (existing !== undefined) {
      const storedTarget =
        this.impersonation?.intruder === pseudo ? this.impersonation.target : null;
      return target === storedTarget ? null : 'ROLE_MISMATCH';
    }
    if (target === null) {
      return null;
    }
    if (target === pseudo) {
      return 'INVALID_INTRUDER_TARGET';
    }
    if (this.impersonation !== null) {
      return 'INTRUDER_ALREADY_PRESENT';
    }
    return this.participants.has(target) ? null : 'INVALID_INTRUDER_TARGET';
  }

  /**
   * Authenticates a reconnection, with the checks of the real relay.
   *
   * @param connection - Connection being authenticated.
   * @param roomId - Room identifier bound into the challenge.
   * @param frame - `auth` frame.
   */
  private handleAuth(
    connection: Connection,
    roomId: string,
    frame: Extract<ClientFrame, { type: 'auth' }>,
  ): void {
    const participant = this.participants.get(frame.pseudo);
    if (participant === undefined) {
      this.sendError(connection, 'UNKNOWN_PARTICIPANT');
      return;
    }
    const challenge = encodeChallengeMessage(roomId, frame.pseudo, connection.nonce);
    if (!verifies(participant.identityKey, challenge, frame.challengeSignature)) {
      this.sendError(connection, 'INVALID_CHALLENGE_SIGNATURE');
      return;
    }
    this.authenticate(connection, frame.pseudo, 'authenticated');
  }

  /**
   * Binds a connection to a pseudo: replaces an older connection of the same
   * pseudo, confirms, delivers the waiting envelopes and announces presence.
   *
   * @param connection - Connection that proved its identity.
   * @param pseudo - Pseudo it authenticated as.
   * @param confirmation - Frame type that confirms the authentication.
   */
  private authenticate(
    connection: Connection,
    pseudo: string,
    confirmation: 'registered' | 'authenticated',
  ): void {
    for (const other of [...this.connections]) {
      if (other.pseudo === pseudo) {
        other.pseudo = null;
        this.sendError(other, 'SESSION_REPLACED');
        this.drop(other, CLOSE_CODE_SESSION_REPLACED);
      }
    }
    connection.pseudo = pseudo;
    this.send(connection, {
      type: confirmation,
      pseudo,
      oneTimePrekeyCount: this.oneTimePrekeyCount(pseudo),
    });
    for (const envelope of this.envelopes) {
      if (this.receiverOf(envelope) === pseudo) {
        this.deliver(envelope);
      }
    }
    this.broadcastPresence();
  }

  /**
   * Stores an envelope sent by a client. As on the real relay, a `clientId`
   * is recognized only among the envelopes still queued: once the first copy
   * was acknowledged and deleted, a resend is stored as a new envelope.
   *
   * @param connection - Sender's connection.
   * @param sender - Sender's pseudo.
   * @param frame - `envelope.send` frame.
   */
  private handleEnvelopeSend(
    connection: Connection,
    sender: string,
    frame: Extract<ClientFrame, { type: 'envelope.send' }>,
  ): void {
    if (!this.participants.has(frame.recipient)) {
      this.sendError(connection, 'UNKNOWN_PARTICIPANT', frame.clientId);
      return;
    }
    const duplicate = this.envelopes.find(
      (envelope) => envelope.sender === sender && envelope.clientId === frame.clientId,
    );
    const envelope =
      duplicate ??
      this.store({
        sender,
        recipient: frame.recipient,
        payload: frame.payload,
        clientId: frame.clientId,
      });
    if (this.losingNextAcceptance) {
      this.losingNextAcceptance = false;
      this.drop(connection, CLOSE_CODE_ABNORMAL);
      return;
    }
    if (this.withholdingNextAcceptance) {
      this.withholdingNextAcceptance = false;
      return;
    }
    this.send(connection, {
      type: 'envelope.accepted',
      id: envelope.id,
      clientId: frame.clientId,
      duplicate: duplicate !== undefined,
    });
  }

  /**
   * Adds an envelope to the queue and delivers it to its recipient if online.
   *
   * @param envelope - Envelope without its identifier.
   * @returns The stored envelope.
   */
  private store(envelope: Omit<QueuedEnvelope, 'id'>): QueuedEnvelope {
    const stored: QueuedEnvelope = { ...envelope, id: crypto.randomUUID() };
    this.envelopes.push(stored);
    this.storedCount += 1;
    this.deliver(stored);
    return stored;
  }

  /**
   * Sends an envelope to every connection of the participant that receives
   * it: its recipient, or the intruder in malicious mode.
   *
   * @param envelope - Envelope to deliver.
   */
  private deliver(envelope: QueuedEnvelope): void {
    const receiver = this.receiverOf(envelope);
    for (const connection of this.connections) {
      if (connection.pseudo === receiver) {
        this.send(connection, {
          type: 'envelope.deliver',
          id: envelope.id,
          sender: envelope.sender,
          payload: envelope.payload,
          receivedAt: this.now(),
        });
      }
    }
  }

  /** Sends the list of participants to every authenticated connection. */
  private broadcastPresence(): void {
    const participants = [...this.participants].map(([pseudo, { role }]) => ({
      pseudo,
      online: this.isOnline(pseudo),
      role,
    }));
    for (const connection of this.connections) {
      if (connection.pseudo !== null) {
        this.send(connection, { type: 'presence', participants });
      }
    }
  }

  /**
   * Queues a frame for a client.
   *
   * @param connection - Destination.
   * @param frame - Frame to deliver, unless the socket closed in between.
   */
  private send(connection: Connection, frame: RelayFrame): void {
    queueMicrotask(() => {
      if (connection.open) {
        connection.handlers.onMessage(JSON.stringify(frame));
      }
    });
  }

  /**
   * Queues an `error` frame for a client.
   *
   * @param connection - Destination.
   * @param code - Error code.
   * @param clientId - Envelope identifier the error answers, when there is one.
   */
  private sendError(connection: Connection, code: RelayErrorCode, clientId?: string): void {
    this.send(connection, {
      type: 'error',
      code,
      message: `Simulated relay: ${code}`,
      ...(clientId === undefined ? {} : { clientId }),
    });
  }

  /**
   * Closes a socket from the relay side and tells the client.
   *
   * @param connection - Connection to close.
   * @param code - Close code the client sees.
   */
  private drop(connection: Connection, code: number): void {
    if (!this.connections.has(connection)) {
      return;
    }
    queueMicrotask(() => {
      connection.open = false;
      connection.handlers.onClose(code);
    });
    this.connections.delete(connection);
    this.broadcastPresence();
  }

  /**
   * Forgets a socket the client closed itself.
   *
   * @param connection - Connection to forget.
   */
  private release(connection: Connection): void {
    connection.open = false;
    if (this.connections.delete(connection)) {
      this.broadcastPresence();
    }
  }
}
