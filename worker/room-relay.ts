/**
 * `RoomRelay` Durable Object: the relay of one room, bound as `ROOM_RELAY`.
 *
 * Accepts the room's WebSocket connections (Hibernation API), binds each
 * pseudo to the first Ed25519 identity key that registers it, serves public
 * key bundles, and stores opaque envelopes until their recipient acknowledges
 * them. State lives in the object's SQLite database and in each connection's
 * attachment, so it survives hibernation.
 *
 * The whole room is purged after 24 hours without activity, and only an
 * authenticated connection counts as activity. The purge does not depend on
 * the alarm alone: every connection and every frame that reaches a room
 * whose deadline has passed purges it first, and an alarm whose handler
 * failed is scheduled again. A connection that does not authenticate within
 * `UNAUTHENTICATED_CONNECTION_TTL_MS` is closed, so such connections cannot
 * hold the places of a room.
 *
 * It also feeds the server view: a subscribed, authenticated connection gets
 * a snapshot read from the tables, then one event per action, built from the
 * values the action wrote or deleted. Events are sent, never stored.
 *
 * A room may be put in an explicit malicious mode for the interception demo:
 * a participant registers with the role `intruder` and names its target.
 * From then on the relay serves the intruder's public keys in place of the
 * target's and delivers to the intruder what the others address to the
 * target (rule in `src/shared/impersonation.ts`). The mode is written in the
 * room's own tables and every swap is reported to the server view.
 *
 * When a free daily quota of the hosting platform stops it from serving a
 * connection, it closes that connection with `CLOSE_CODE_QUOTA_EXCEEDED`,
 * the one signal a browser can read, instead of answering an internal error
 * the client would retry.
 *
 * Three limits keep one frame or one connection from costing hundreds of
 * rows of the free daily quotas again and again (values and reasons in
 * `src/shared/limits.ts`): a room accepts a bounded number of new
 * connections per window, a connection is served a bounded number of
 * server-view snapshots per window, and registering a pseudo again never
 * rewrites its stock of one-time prekeys. They slow abuse down; they do not
 * put a quota out of reach.
 *
 * The relay holds no private key and never decodes an envelope payload. It
 * logs event names and error codes only: no payload, key, pseudo, room
 * identifier or network address.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { DurableObject } from 'cloudflare:workers';
import { z } from 'zod';

import { decodeBase64Url, encodeBase64Url } from '../src/shared/base64url.ts';
import {
  type AuthFrame,
  type ClientFrame,
  clientFrameSchema,
  type EnvelopeSendFrame,
  type OneTimePrekey,
  type RegisterFrame,
  type RelayErrorCode,
  type RelayFrame,
  type ServerViewEvent,
  type ServerViewSnapshotFrame,
} from '../src/shared/frames.ts';
import {
  CHALLENGE_NONCE_BYTES,
  CLOSE_CODE_AUTHENTICATION_TIMEOUT,
  CLOSE_CODE_QUOTA_EXCEEDED,
  CLOSE_CODE_ROOM_BUSY,
  CLOSE_CODE_ROOM_EXPIRED,
  CLOSE_CODE_SESSION_REPLACED,
  MAX_CONNECTIONS_PER_ROOM,
  MAX_FRAME_BYTES,
  MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT,
  MAX_PARTICIPANTS_PER_ROOM,
  MAX_PENDING_ENVELOPES_PER_ROOM,
  ROOM_ID_PATTERN,
  ROOM_INACTIVITY_TTL_MS,
  SERVER_VIEW_MAX_ENVELOPES,
  UNAUTHENTICATED_CONNECTION_TTL_MS,
} from '../src/shared/limits.ts';
import { actualCounterpart, type Impersonation } from '../src/shared/impersonation.ts';
import { encodeChallengeMessage, encodeSignedPrekeyMessage } from '../src/shared/relay-auth.ts';
import { isQuotaError } from './quota.ts';
import {
  consumeFixedWindow,
  consumeRateLimit,
  type FixedWindowState,
  NEW_CONNECTION_LIMIT,
  SNAPSHOT_LIMIT,
} from './rate-limit.ts';
import {
  type ServerViewParticipantRow,
  toParticipantRole,
  toServerViewEnvelope,
  toServerViewParticipant,
} from './server-view.ts';

/**
 * Minimum delay between two writes of the room's last activity, in
 * milliseconds. Activity is recorded at most once a minute so a busy room
 * does not spend one storage write per frame; the purge is late by at most
 * this delay, negligible against 24 hours.
 */
const ACTIVITY_WRITE_INTERVAL_MS = 60_000;

/**
 * Delay after which an alarm whose handler failed runs again, in
 * milliseconds (one hour). The platform retries a failed alarm a few times
 * within about two minutes, then drops it; a failure that lasts longer is
 * most likely a free daily quota that is used up, which only ends at
 * 00:00 UTC. Trying again every hour purges an expired room at most one hour
 * after the reset, and costs at most 24 requests a day per room: no tight
 * loop against a quota that is already exhausted.
 */
export const ALARM_RETRY_DELAY_MS = 60 * 60 * 1000;

/** Schema of the room database. Every statement is idempotent. */
const SCHEMA_SQL = `
  -- One row per pseudo registered in the room. Public values only, as
  -- unpadded base64url text.
  CREATE TABLE IF NOT EXISTS participants (
    pseudo TEXT PRIMARY KEY,
    -- Ed25519 public key the pseudo is bound to; never replaced.
    identity_key TEXT NOT NULL,
    signed_prekey_id INTEGER NOT NULL,
    -- X25519 public key and its Ed25519 signature by identity_key.
    signed_prekey TEXT NOT NULL,
    signed_prekey_signature TEXT NOT NULL,
    -- Set by the first registration and never changed. At most one intruder.
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'intruder')),
    -- Unix milliseconds.
    registered_at INTEGER NOT NULL
  );

  -- Unused one-time prekeys. A row is deleted when its key is served.
  CREATE TABLE IF NOT EXISTS one_time_prekeys (
    pseudo TEXT NOT NULL,
    key_id INTEGER NOT NULL,
    -- X25519 public key.
    public_key TEXT NOT NULL,
    PRIMARY KEY (pseudo, key_id)
  );

  -- Envelopes waiting for their recipient's acknowledgement. A row is
  -- deleted when the recipient acknowledges it.
  CREATE TABLE IF NOT EXISTS envelopes (
    -- Arrival order, used to deliver a queue in sequence.
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Relay-assigned UUID, public identifier of the envelope.
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    -- Pseudo the sender addressed, also when the malicious mode delivers the
    -- envelope to the intruder instead.
    recipient TEXT NOT NULL,
    -- Sender-chosen identifier. While the row waits here, a resend under the
    -- same identifier creates no second row. Once the envelope is
    -- acknowledged the row is deleted and nothing remembers it: a later
    -- resend is stored as a new envelope, and it is the recipient that
    -- discards the duplicate.
    client_id TEXT NOT NULL,
    -- Message header and ciphertext, opaque to the relay.
    payload TEXT NOT NULL,
    -- Unix milliseconds, relay clock.
    received_at INTEGER NOT NULL,
    UNIQUE (sender, client_id)
  );
  CREATE INDEX IF NOT EXISTS envelopes_by_recipient ON envelopes (recipient, seq);

  -- Single row describing the room.
  CREATE TABLE IF NOT EXISTS room_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    created_at INTEGER NOT NULL,
    -- Unix milliseconds; the room is purged 24 hours after this instant.
    last_activity_at INTEGER NOT NULL,
    -- Pseudo the room's intruder impersonates; NULL while there is no
    -- intruder. Written once, when the intruder registers.
    impersonation_target TEXT
  );
`;

/**
 * State of one connection, stored in its WebSocket attachment (well under the
 * 16 KiB attachment limit) so it survives hibernation.
 */
const connectionStateSchema = z.object({
  /** Random identifier, to tell this socket apart from the others. */
  connectionId: z.string(),
  /** Room the socket was opened on, bound into the signed challenge. */
  roomId: z.string(),
  /** Challenge nonce sent to this connection, base64url. */
  nonce: z.string(),
  /** Authenticated pseudo, `null` until `register` or `auth` succeeds. */
  pseudo: z.string().nullable(),
  /**
   * Time the relay accepted the socket, Unix milliseconds. A connection
   * still unauthenticated `UNAUTHENTICATED_CONNECTION_TTL_MS` later is closed.
   */
  acceptedAt: z.number(),
  /** Rate-limit window start, Unix milliseconds. */
  windowStartedAt: z.number(),
  /** Frames received in the rate-limit window. */
  frameCount: z.number(),
  /**
   * Sequence number of the last `serverview.event` sent on this connection;
   * `null` while the connection is not subscribed to the server view.
   */
  serverViewSeq: z.number().nullable(),
  /**
   * Start of the window in which the server-view snapshots of this
   * connection are counted, Unix milliseconds. Defaults to "never", so an
   * attachment written before the field existed still reads.
   */
  snapshotWindowStartedAt: z.number().default(0),
  /** `serverview.subscribe` frames received in that window, refused ones included. */
  snapshotCount: z.number().default(0),
});

/** State of one connection. */
type ConnectionState = z.infer<typeof connectionStateSchema>;

/** Columns of `participants` read by the relay. */
interface ParticipantRow extends Record<string, SqlStorageValue> {
  pseudo: string;
  role: string;
  identity_key: string;
  signed_prekey_id: number;
  signed_prekey: string;
  signed_prekey_signature: string;
  registered_at: number;
}

/** Columns of `envelopes` needed to deliver an envelope. */
interface EnvelopeRow extends Record<string, SqlStorageValue> {
  id: string;
  sender: string;
  recipient: string;
  payload: string;
  received_at: number;
}

/**
 * Writes one structured log line. Callers pass event names, error codes and
 * error class names only, never frame content or identifiers of people.
 *
 * @param level - Severity of the event.
 * @param event - Stable snake_case name of the event.
 * @param details - Extra non-sensitive fields.
 */
function logEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  details: Record<string, string> = {},
): void {
  console[level](JSON.stringify({ level, event, ...details }));
}

/**
 * Verifies an Ed25519 signature given as base64url text.
 *
 * @param signature - Signature, base64url.
 * @param message - Signed bytes.
 * @param publicKey - Ed25519 public key, base64url.
 * @returns `true` only when the signature is valid under strict RFC 8032
 *   rules; `false` for a bad signature or an undecodable key or signature.
 */
function verifySignature(signature: string, message: Uint8Array, publicKey: string): boolean {
  const signatureBytes = decodeBase64Url(signature);
  const publicKeyBytes = decodeBase64Url(publicKey);
  if (signatureBytes === null || publicKeyBytes === null) {
    return false;
  }
  try {
    return ed25519.verify(signatureBytes, message, publicKeyBytes, { zip215: false });
  } catch {
    // The library throws on bytes that are not a valid point or scalar: for
    // the relay this is the same outcome as a signature that does not verify.
    return false;
  }
}

/**
 * Sends one frame on a socket.
 *
 * @param ws - Destination socket.
 * @param frame - Frame to serialise as JSON.
 * @returns `false` when the socket is already closed. Nothing is lost then:
 *   the close handler updates presence and envelopes stay queued until
 *   acknowledged.
 */
function sendFrame(ws: WebSocket, frame: RelayFrame): boolean {
  try {
    ws.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends an `error` frame and logs its code.
 *
 * @param ws - Destination socket.
 * @param code - Stable error code.
 * @param message - Developer-facing explanation, in English, without any
 *   frame content.
 * @param details - Optional fields of the frame.
 * @param details.clientId - Client identifier of the `envelope.send` being
 *   refused.
 * @param details.retryAfterMs - Delay, in milliseconds, after which a
 *   request refused by a limit can be served.
 */
function sendError(
  ws: WebSocket,
  code: RelayErrorCode,
  message: string,
  details: { clientId?: string; retryAfterMs?: number } = {},
): void {
  logEvent('warn', 'frame_rejected', { code });
  sendFrame(ws, { type: 'error', code, message, ...details });
}

/**
 * Reads the state of a connection from its attachment.
 *
 * @param ws - Socket accepted by this object.
 * @returns The state, or `null` when the attachment is missing or malformed,
 *   which only happens if the socket was not accepted by `fetch`.
 */
function readConnection(ws: WebSocket): ConnectionState | null {
  const parsed = connectionStateSchema.safeParse(ws.deserializeAttachment());
  return parsed.success ? parsed.data : null;
}

/**
 * Tells whether a connection has not proved an identity. A socket without a
 * readable state counts as one: it can never authenticate.
 *
 * @param connection - State of the connection, `null` when unreadable.
 * @returns `true` until `register` or `auth` succeeded on the connection.
 */
function isUnauthenticated(connection: ConnectionState | null): boolean {
  return typeof connection?.pseudo !== 'string';
}

/**
 * Tells whether a connection ran out of time to authenticate.
 *
 * @param connection - State of the connection, `null` when unreadable.
 * @param now - Current time, Unix milliseconds.
 * @returns `true` for an unauthenticated connection accepted
 *   `UNAUTHENTICATED_CONNECTION_TTL_MS` ago or more, and for a socket without
 *   a readable state, whatever its age.
 */
function isAuthenticationOverdue(connection: ConnectionState | null, now: number): boolean {
  if (connection === null) {
    return true;
  }
  return (
    connection.pseudo === null && now - connection.acceptedAt >= UNAUTHENTICATED_CONNECTION_TTL_MS
  );
}

/**
 * Parses and validates an incoming message as a client frame.
 *
 * @param message - Raw WebSocket message.
 * @returns The validated frame, or the error code and explanation to send
 *   back: `FRAME_TOO_LARGE` over `MAX_FRAME_BYTES`, `INVALID_FRAME` for a
 *   binary message, invalid JSON or a frame matching no schema.
 */
function parseClientFrame(
  message: string | ArrayBuffer,
): { ok: true; frame: ClientFrame } | { ok: false; code: RelayErrorCode; message: string } {
  if (typeof message !== 'string') {
    return { ok: false, code: 'INVALID_FRAME', message: 'Frames must be JSON text.' };
  }
  // A string never encodes to fewer UTF-8 bytes than it has UTF-16 units, so
  // an oversized string is refused without encoding it first.
  if (
    message.length > MAX_FRAME_BYTES ||
    new TextEncoder().encode(message).byteLength > MAX_FRAME_BYTES
  ) {
    return {
      ok: false,
      code: 'FRAME_TOO_LARGE',
      message: `Frames are limited to ${String(MAX_FRAME_BYTES)} bytes.`,
    };
  }
  let json: unknown;
  try {
    json = JSON.parse(message);
  } catch {
    return { ok: false, code: 'INVALID_FRAME', message: 'The frame is not valid JSON.' };
  }
  const parsed = clientFrameSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_FRAME', message: 'The frame matches no known schema.' };
  }
  return { ok: true, frame: parsed.data };
}

/**
 * Relay of one room: registration, key bundles, envelope queue, presence and
 * purge. One instance exists per room identifier.
 */
export class RoomRelay extends DurableObject<Env> {
  /** Whether the tables exist; `false` again after a purge deleted them. */
  private schemaReady = false;

  /** Last time the room activity was written, Unix milliseconds; in memory only. */
  private activityWrittenAt = 0;

  /**
   * `last_activity_at` of the room row, kept in memory once read or written
   * so that checking the purge deadline on each frame costs no row read;
   * `null` while it has not been read since the object woke or was purged.
   * Only this instance writes the row, so the copy never lags behind it.
   */
  private lastActivityAt: number | null = null;

  /**
   * Count of the connections accepted in the current window. In memory only:
   * it starts over when the object wakes from hibernation, which takes as
   * long without any activity as the window lasts (`NEW_CONNECTION_WINDOW_MS`).
   */
  private newConnections: FixedWindowState = { windowStartedAt: 0, count: 0 };

  /**
   * Timer that closes the connections that did not authenticate in time;
   * `null` while every open connection is authenticated. A timer, not the
   * alarm: arming the alarm is a row written, which would make each new
   * connection cost one. A pending timer keeps the object in memory, so it
   * cannot be lost to hibernation, and it is cancelled as soon as no
   * connection is waiting to authenticate, so that it does not keep an idle
   * room awake.
   */
  private authenticationTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Creates the tables if they are missing. Runs again each time the object
   * wakes from hibernation, hence the idempotent schema.
   *
   * @param ctx - State of the Durable Object.
   * @param env - Worker bindings.
   */
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ensureSchema();
  }

  /**
   * Accepts a WebSocket connection on the room and sends its challenge.
   *
   * The Worker has already checked the `Origin` header; the upgrade and the
   * room identifier are checked again because the object must not rely on
   * its caller.
   *
   * A room whose purge deadline has passed is purged first, whatever became
   * of its alarm: the connection then finds the empty room it would have
   * found after the alarm. Connections that ran out of time to authenticate
   * are closed before the open ones are counted, so they never keep a
   * newcomer out.
   *
   * @param request - Upgrade request on `/ws/<roomId>`.
   * @returns 101 with the client socket; 426 when the request is not an
   *   upgrade, 400 for a malformed room identifier, 429 when the room already
   *   has `MAX_CONNECTIONS_PER_ROOM` open connections. Two refusals are
   *   still answered 101, with a socket that gets no challenge and is closed
   *   at once, a close code being the one thing a browser can read when a
   *   WebSocket connection is refused: `CLOSE_CODE_ROOM_BUSY` when the room
   *   already accepted `MAX_NEW_CONNECTIONS_PER_WINDOW` connections in the
   *   current window, `CLOSE_CODE_QUOTA_EXCEEDED` when a free daily quota
   *   stops the relay from preparing the room.
   * @throws {Error} Any other storage failure, and any failure to purge an
   *   expired room; the Worker answers it and nothing of the room is served.
   * @remarks Counts the connection in the room's window of new connections,
   *   creates the room row and arms the purge alarm when the room is new,
   *   and starts the timer the connection must authenticate before. It never
   *   records activity: only an authenticated connection pushes the purge
   *   back, so a connection to an existing room writes nothing.
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const roomId = new URL(request.url).pathname.split('/').pop() ?? '';
    if (!ROOM_ID_PATTERN.test(roomId)) {
      return new Response('Invalid room identifier', { status: 400 });
    }
    const now = Date.now();
    await this.purgeIfExpired(now);
    this.closeOverdueConnections(now);
    if (this.openSockets().length >= MAX_CONNECTIONS_PER_ROOM) {
      logEvent('warn', 'connection_refused', { reason: 'open_connections' });
      return new Response('Too many connections on this room', { status: 429 });
    }
    const admission = consumeFixedWindow(this.newConnections, now, NEW_CONNECTION_LIMIT);
    this.newConnections = admission.state;

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);

    const nonce = encodeBase64Url(crypto.getRandomValues(new Uint8Array(CHALLENGE_NONCE_BYTES)));
    const connection: ConnectionState = {
      connectionId: crypto.randomUUID(),
      roomId,
      nonce,
      pseudo: null,
      acceptedAt: now,
      windowStartedAt: 0,
      frameCount: 0,
      serverViewSeq: null,
      snapshotWindowStartedAt: 0,
      snapshotCount: 0,
    };
    server.serializeAttachment(connection);
    if (!admission.allowed) {
      // Accepted only to be closed, like a connection refused for a quota.
      logEvent('warn', 'connection_refused', { reason: 'new_connection_rate' });
      server.close(CLOSE_CODE_ROOM_BUSY, 'Too many new connections on this room');
      return new Response(null, { status: 101, webSocket: client });
    }
    try {
      await this.openRoom(now);
    } catch (error) {
      if (!isQuotaError(error)) {
        throw error;
      }
      // The upgrade is accepted only to be closed: a close code is the one
      // thing a browser can read when a WebSocket connection is refused.
      this.refuseForQuota(server, 'connect');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.watchUnauthenticatedConnections(now);
    sendFrame(server, { type: 'challenge', nonce });

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Handles one incoming frame: rate limit, validation, then dispatch.
   *
   * Every refusal is answered with an `error` frame; the connection is never
   * closed for an invalid frame. The one failure that closes it is a free
   * daily quota used up while the frame was handled: no later frame could be
   * served either, so the socket is closed with `CLOSE_CODE_QUOTA_EXCEEDED`
   * and the client waits for the daily reset.
   *
   * A frame of a socket the relay already closed is ignored, whatever the
   * runtime still delivers of it.
   *
   * A frame that reaches a room whose purge deadline has passed is not
   * handled: the room is purged, as its alarm would have done, and the
   * connection is closed with `CLOSE_CODE_ROOM_EXPIRED` like every other.
   *
   * A frame of a connection that ran out of time to authenticate
   * (`UNAUTHENTICATED_CONNECTION_TTL_MS`) is not handled either, `register`
   * and `auth` included: the connection is closed with
   * `CLOSE_CODE_AUTHENTICATION_TIMEOUT`, whether or not its timer fired.
   *
   * Only a frame of an authenticated connection, or the frame that
   * authenticates one, records activity: a connection that proved no identity
   * cannot push the purge back, whatever it sends.
   *
   * @param ws - Socket the frame arrived on.
   * @param message - Raw message; only JSON text is accepted.
   * @remarks May write to the database, send frames to other connections,
   *   and re-arm the purge alarm.
   */
  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (ws.readyState !== WebSocket.READY_STATE_OPEN) {
      // The relay closed this socket (purge, replaced session, deadline): a
      // frame its client still managed to send belongs to no connection.
      return;
    }
    const connection = readConnection(ws);
    if (!this.schemaReady || connection === null) {
      // The room was purged while this frame was in flight, or the socket has
      // no state: either way it is being closed and cannot be served.
      sendError(ws, 'ROOM_EXPIRED', 'The room no longer exists; open a new connection.');
      return;
    }

    const now = Date.now();
    try {
      if (await this.purgeIfExpired(now)) {
        return;
      }
    } catch (error) {
      // Nothing of an expired room is served: the frame is dropped, and the
      // next entry or alarm tries the purge again. The purge closes every
      // socket before it deletes anything, so the answer below only reaches
      // a connection when the failure came before that.
      logEvent('error', 'purge_failed', {
        errorName: error instanceof Error ? error.name : 'unknown',
      });
      sendFrame(ws, {
        type: 'error',
        code: 'INTERNAL_ERROR',
        message: 'The relay failed to handle the frame; send it again.',
      });
      return;
    }

    if (isAuthenticationOverdue(connection, now)) {
      // The timer closes such a connection on time. Should the timer be lost
      // with the memory of the object, the deadline still holds: the frame is
      // not handled, not even one that would authenticate the connection.
      this.closeOverdueConnections(now);
      this.watchUnauthenticatedConnections(now);
      return;
    }

    const rateLimit = consumeRateLimit(connection, now);
    Object.assign(connection, rateLimit.state);
    ws.serializeAttachment(connection);
    if (!rateLimit.allowed) {
      sendError(ws, 'RATE_LIMITED', 'Too many frames; wait for the current window to end.');
      return;
    }

    const parsed = parseClientFrame(message);
    if (!parsed.ok) {
      sendError(ws, parsed.code, parsed.message);
      return;
    }

    try {
      const authenticatedBefore = !isUnauthenticated(connection);
      if (authenticatedBefore) {
        await this.recordActivity(now);
      }
      this.dispatch(ws, connection, parsed.frame, now);
      if (!authenticatedBefore && !isUnauthenticated(connection)) {
        // The frame authenticated the connection: it has no deadline to meet
        // any more, and counts as activity from here on.
        this.watchUnauthenticatedConnections(now);
        await this.recordActivity(now);
      }
    } catch (error) {
      if (isQuotaError(error)) {
        this.refuseForQuota(ws, parsed.frame.type);
        return;
      }
      logEvent('error', 'frame_failed', {
        frameType: parsed.frame.type,
        errorName: error instanceof Error ? error.name : 'unknown',
      });
      sendError(ws, 'INTERNAL_ERROR', 'The relay failed to handle the frame; send it again.');
    }
  }

  /**
   * Broadcasts the departure of a participant when its socket closes.
   *
   * @param ws - Socket that closed. The runtime completes the closing
   *   handshake itself (compatibility date after 2026-04-07).
   */
  override webSocketClose(ws: WebSocket): void {
    this.handleDeparture(ws);
  }

  /**
   * Treats a socket error as a departure.
   *
   * @param ws - Socket that failed.
   */
  override webSocketError(ws: WebSocket): void {
    logEvent('warn', 'socket_error');
    this.handleDeparture(ws);
  }

  /**
   * Purges the room once it has been inactive for `ROOM_INACTIVITY_TTL_MS`.
   *
   * If the alarm fires early (activity was recorded since it was set), it is
   * re-armed for the right instant instead.
   *
   * A handler that fails is not left to the platform alone, which retries a
   * few times and then drops the alarm for good: the alarm is scheduled again
   * `ALARM_RETRY_DELAY_MS` later, so an expired room is purged once the
   * failure has passed, also when nobody ever comes back to it.
   *
   * @throws {Error} When scheduling the alarm again fails as well; the
   *   platform's own retries then apply, and the purge at the next entry in
   *   the room remains.
   * @remarks See `purge` for what purging does. A failure writes one log
   *   line with the error class name, and whether it is an exhausted quota.
   */
  override async alarm(): Promise<void> {
    try {
      this.ensureSchema();
      const now = Date.now();
      // Read from the row, not from memory: the alarm decides a deletion.
      this.lastActivityAt = null;
      const lastActivityAt = this.readLastActivityAt();
      if (lastActivityAt !== null && now - lastActivityAt < ROOM_INACTIVITY_TTL_MS) {
        await this.ctx.storage.setAlarm(lastActivityAt + ROOM_INACTIVITY_TTL_MS);
        return;
      }
      await this.purge(now);
    } catch (error) {
      logEvent('error', 'alarm_failed', {
        reason: isQuotaError(error) ? 'quota' : 'error',
        errorName: error instanceof Error ? error.name : 'unknown',
      });
      await this.ctx.storage.setAlarm(Date.now() + ALARM_RETRY_DELAY_MS);
    }
  }

  /**
   * Tells whether the purge deadline of the room has passed.
   *
   * @param now - Current time, Unix milliseconds.
   * @returns `true` when the room row says the last activity is
   *   `ROOM_INACTIVITY_TTL_MS` old or more; `false` for a room without a row
   *   (never opened, or already purged), which holds nothing to purge.
   */
  private isExpired(now: number): boolean {
    // A purged room has no tables left to read.
    if (!this.schemaReady) {
      return false;
    }
    const lastActivityAt = this.readLastActivityAt();
    return lastActivityAt !== null && now - lastActivityAt >= ROOM_INACTIVITY_TTL_MS;
  }

  /**
   * Reads when the room was last active, from memory when this instance
   * already knows it.
   *
   * @returns `last_activity_at` of the room row, Unix milliseconds; `null`
   *   when the room has no row.
   * @remarks Reads one row the first time after the object woke.
   */
  private readLastActivityAt(): number | null {
    this.lastActivityAt ??=
      this.ctx.storage.sql
        .exec<{ last_activity_at: number }>('SELECT last_activity_at FROM room_meta WHERE id = 1')
        .toArray()[0]?.last_activity_at ?? null;
    return this.lastActivityAt;
  }

  /**
   * Purges the room if its deadline has passed, whether or not its alarm
   * ran. Called on every entry in the room, before anything is served.
   *
   * @param now - Current time, Unix milliseconds.
   * @returns `true` when the room was purged, in which case every socket,
   *   the one the entry came from included, is closed.
   * @throws {Error} When the purge fails; the caller must then serve nothing.
   */
  private async purgeIfExpired(now: number): Promise<boolean> {
    if (!this.isExpired(now)) {
      return false;
    }
    await this.purge(now);
    return true;
  }

  /**
   * Deletes everything the room holds and closes its connections.
   *
   * @param now - Current time, Unix milliseconds.
   * @throws {Error} When the storage refuses the deletion. The connections
   *   are closed by then, and the room is still expired: the next entry or
   *   alarm purges it again.
   * @remarks Tells the server-view subscribers `room.purged`, tells every
   *   open connection `ROOM_EXPIRED`, forgets its pseudo and its server-view
   *   subscription, closes it with `CLOSE_CODE_ROOM_EXPIRED`, authenticated
   *   or not, then deletes the whole database, which also clears the alarm.
   */
  private async purge(now: number): Promise<void> {
    this.emitServerViewEvent({ kind: 'room.purged' }, now);
    for (const ws of this.openSockets()) {
      sendFrame(ws, {
        type: 'error',
        code: 'ROOM_EXPIRED',
        message: 'The room was purged after 24 hours without activity.',
      });
      // Cleared first, as for a replaced session: the room may be opened
      // again at once, and a closing socket must not count there as the
      // participant, or the subscriber, it was in the purged one.
      const state = readConnection(ws);
      if (state !== null) {
        ws.serializeAttachment({
          ...state,
          pseudo: null,
          serverViewSeq: null,
        } satisfies ConnectionState);
      }
      ws.close(CLOSE_CODE_ROOM_EXPIRED, 'Room expired');
    }
    // Every socket is closing: this only cancels a pending timer.
    this.watchUnauthenticatedConnections(now);
    await this.ctx.storage.deleteAll();
    this.schemaReady = false;
    this.activityWrittenAt = 0;
    this.lastActivityAt = null;
    logEvent('info', 'room_purged');
  }

  /**
   * Lists the sockets that are open. The runtime may still list a socket the
   * relay closed, until its closing handshake completes: such a socket holds
   * no place in the room and has no deadline to meet.
   *
   * @returns The accepted sockets whose state is open.
   */
  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.READY_STATE_OPEN);
  }

  /**
   * Closes the connections that ran out of time to authenticate
   * (`UNAUTHENTICATED_CONNECTION_TTL_MS`), with
   * `CLOSE_CODE_AUTHENTICATION_TIMEOUT`.
   *
   * Run by the timer of `watchUnauthenticatedConnections`, and again before
   * the open connections are counted for a newcomer and when such a
   * connection sends a frame: neither a free place nor the deadline itself
   * depends on a timer having fired.
   *
   * @param now - Current time, Unix milliseconds.
   * @remarks Writes nothing to the database. Logs how many were closed.
   */
  private closeOverdueConnections(now: number): void {
    let closed = 0;
    for (const ws of this.openSockets()) {
      if (isAuthenticationOverdue(readConnection(ws), now)) {
        ws.close(CLOSE_CODE_AUTHENTICATION_TIMEOUT, 'Authentication timeout');
        closed += 1;
      }
    }
    if (closed > 0) {
      logEvent('info', 'connections_closed', {
        reason: 'authentication_timeout',
        count: String(closed),
      });
    }
  }

  /**
   * Sets the timer that closes the connections that do not authenticate, for
   * the instant the oldest of them runs out of time, or cancels it when
   * every open connection is authenticated. Called whenever that set
   * changes: a connection is accepted, authenticates or goes away.
   *
   * @param now - Current time, Unix milliseconds.
   * @param departedConnectionId - Connection to leave out: a closing socket
   *   may still be listed by the runtime.
   * @remarks Replaces the pending timer. When the timer fires it closes the
   *   overdue connections (`closeOverdueConnections`) and is set again for
   *   the next one. Writes nothing to the database.
   */
  private watchUnauthenticatedConnections(now: number, departedConnectionId?: string): void {
    if (this.authenticationTimer !== null) {
      clearTimeout(this.authenticationTimer);
      this.authenticationTimer = null;
    }
    let earliestDeadline: number | null = null;
    for (const ws of this.openSockets()) {
      const connection = readConnection(ws);
      if (
        !isUnauthenticated(connection) ||
        (departedConnectionId !== undefined && connection?.connectionId === departedConnectionId)
      ) {
        continue;
      }
      // A socket without a readable state is overdue at once.
      const deadline =
        connection === null ? now : connection.acceptedAt + UNAUTHENTICATED_CONNECTION_TTL_MS;
      earliestDeadline = Math.min(earliestDeadline ?? deadline, deadline);
    }
    if (earliestDeadline === null) {
      return;
    }
    this.authenticationTimer = setTimeout(
      () => {
        this.authenticationTimer = null;
        const firedAt = Date.now();
        this.closeOverdueConnections(firedAt);
        this.watchUnauthenticatedConnections(firedAt);
      },
      Math.max(0, earliestDeadline - now),
    );
  }

  /**
   * Closes a socket the relay cannot serve because a free daily quota is
   * used up, with the close code that tells the client to wait for the daily
   * reset instead of reconnecting.
   *
   * @param ws - Socket to close.
   * @param stage - What the relay was doing: `connect`, or the type of the
   *   frame being handled. Logged, never sent.
   * @remarks Writes one log line without any detail of the error.
   */
  private refuseForQuota(ws: WebSocket, stage: string): void {
    logEvent('warn', 'quota_exceeded', { stage });
    ws.close(CLOSE_CODE_QUOTA_EXCEEDED, 'Daily quota reached');
  }

  /** Creates the tables unless this instance already did since the last purge. */
  private ensureSchema(): void {
    if (this.schemaReady) {
      return;
    }
    this.ctx.storage.sql.exec(SCHEMA_SQL);
    this.schemaReady = true;
  }

  /**
   * Prepares the room for a connection that was just accepted: creates the
   * tables when they are missing and, for a room that has no row yet, the
   * room row and its purge alarm.
   *
   * The row of a new room starts its purge deadline, so a room nobody ever
   * registers in is purged like any other. An existing row is left as it is:
   * a connection that proved no identity is not activity.
   *
   * @param now - Current time, Unix milliseconds.
   * @throws {Error} When the storage refuses a write, for an exhausted quota
   *   among other reasons.
   * @remarks Writes `room_meta` and the alarm for a new room only.
   */
  private async openRoom(now: number): Promise<void> {
    this.ensureSchema();
    if (this.readLastActivityAt() === null) {
      await this.writeActivity(now);
    }
  }

  /**
   * Records that the room is in use and pushes the purge alarm back. Only
   * called for an authenticated connection.
   *
   * @param now - Current time, Unix milliseconds.
   * @remarks Writes `room_meta` and the alarm, at most once per
   *   `ACTIVITY_WRITE_INTERVAL_MS` for a given instance, and reports the write
   *   to the server-view subscribers.
   */
  private async recordActivity(now: number): Promise<void> {
    if (now - this.activityWrittenAt < ACTIVITY_WRITE_INTERVAL_MS) {
      return;
    }
    await this.writeActivity(now);
    this.emitServerViewEvent({ kind: 'room.activity', lastActivityAt: now }, now);
  }

  /**
   * Writes the instant of the last activity of the room, creating the room
   * row when it is missing, and sets the purge alarm
   * `ROOM_INACTIVITY_TTL_MS` after it.
   *
   * @param now - Instant to record, Unix milliseconds.
   * @throws {Error} When the storage refuses a write.
   */
  private async writeActivity(now: number): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO room_meta (id, created_at, last_activity_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET last_activity_at = excluded.last_activity_at`,
      now,
      now,
    );
    this.lastActivityAt = now;
    await this.ctx.storage.setAlarm(now + ROOM_INACTIVITY_TTL_MS);
    this.activityWrittenAt = now;
  }

  /**
   * Routes a validated frame to its handler and enforces authentication.
   *
   * @param ws - Socket the frame arrived on.
   * @param connection - State of that socket.
   * @param frame - Validated frame.
   * @param now - Current time, Unix milliseconds.
   */
  private dispatch(
    ws: WebSocket,
    connection: ConnectionState,
    frame: ClientFrame,
    now: number,
  ): void {
    switch (frame.type) {
      case 'hello':
        sendFrame(ws, {
          type: 'hello.ack',
          pseudo: frame.pseudo,
          registered: this.findParticipant(frame.pseudo) !== undefined,
        });
        return;
      case 'register':
        this.handleRegister(ws, connection, frame, now);
        return;
      case 'auth':
        this.handleAuth(ws, connection, frame, now);
        return;
      default:
        break;
    }

    const pseudo = connection.pseudo;
    if (pseudo === null) {
      sendError(ws, 'NOT_AUTHENTICATED', 'Send "register" or "auth" before any other frame.');
      return;
    }
    switch (frame.type) {
      case 'prekeys.add':
        this.handlePrekeysAdd(ws, pseudo, frame.oneTimePrekeys, now);
        return;
      case 'bundle.request':
        this.handleBundleRequest(ws, pseudo, frame.pseudo, now);
        return;
      case 'identity.request':
        this.handleIdentityRequest(ws, pseudo, frame.pseudo, now);
        return;
      case 'envelope.send':
        this.handleEnvelopeSend(ws, pseudo, frame, now);
        return;
      case 'envelope.ack':
        this.handleEnvelopeAck(pseudo, frame.id, now);
        return;
      case 'serverview.subscribe':
        this.handleServerViewSubscribe(ws, now);
        return;
      case 'serverview.unsubscribe':
        this.setServerViewSeq(ws, null);
        return;
    }
  }

  /**
   * Registers a pseudo with its public bundle and authenticates the socket.
   *
   * Verifies, with the identity key of the frame, the signature of the
   * challenge and the signature of the signed prekey. The pseudo is then
   * bound to that key.
   *
   * Registering again with the same key only writes what the room lacks: the
   * signed prekey when it differs from the stored one, and the one-time
   * prekeys whose identifier is not in stock, within the free room of the
   * stock. It deletes nothing, so a registration repeated as is writes
   * nothing, and a stock only shrinks when a key is served. One-time prekeys
   * of the frame that do not fit are left out; the answer carries the
   * resulting count.
   *
   * A frame that declares an intruder registers the pseudo with the role
   * `intruder` and writes its target in the room row: the malicious mode of
   * the room starts there. The role and the target are those of the first
   * registration for good; registering again must state the same ones.
   *
   * @param ws - Socket to authenticate.
   * @param connection - State of that socket.
   * @param frame - Validated `register` frame.
   * @param now - Current time, Unix milliseconds.
   * @remarks Answers `registered`, or an error: `ALREADY_AUTHENTICATED`,
   *   `INVALID_CHALLENGE_SIGNATURE`, `INVALID_PREKEY_SIGNATURE`,
   *   `PSEUDO_TAKEN` (bound to another key; nothing is replaced), `ROOM_FULL`,
   *   `ROLE_MISMATCH`, `INVALID_INTRUDER_TARGET`, `INTRUDER_ALREADY_PRESENT`.
   *   Writes `participants` and `one_time_prekeys`, plus `room_meta` for a
   *   new intruder, and reports the stored row, then the start of the
   *   malicious mode, to the server-view subscribers.
   */
  private handleRegister(
    ws: WebSocket,
    connection: ConnectionState,
    frame: RegisterFrame,
    now: number,
  ): void {
    if (connection.pseudo !== null) {
      sendError(ws, 'ALREADY_AUTHENTICATED', 'This connection is already authenticated.');
      return;
    }
    if (
      !this.verifyChallenge(connection, frame.pseudo, frame.challengeSignature, frame.identityKey)
    ) {
      sendError(ws, 'INVALID_CHALLENGE_SIGNATURE', 'The challenge signature does not verify.');
      return;
    }
    const signedPrekey = decodeBase64Url(frame.signedPrekey.publicKey);
    if (
      signedPrekey === null ||
      !verifySignature(
        frame.signedPrekey.signature,
        encodeSignedPrekeyMessage(signedPrekey),
        frame.identityKey,
      )
    ) {
      sendError(ws, 'INVALID_PREKEY_SIGNATURE', 'The signed prekey signature does not verify.');
      return;
    }

    const existing = this.findParticipant(frame.pseudo);
    if (existing !== undefined && existing.identity_key !== frame.identityKey) {
      sendError(ws, 'PSEUDO_TAKEN', 'This pseudo is bound to another identity key.');
      return;
    }
    if (existing === undefined && this.count('participants') >= MAX_PARTICIPANTS_PER_ROOM) {
      sendError(ws, 'ROOM_FULL', 'The room has reached its maximum number of participants.');
      return;
    }
    const target = frame.intruder?.target ?? null;
    const refusal = this.checkRole(frame.pseudo, target, existing);
    if (refusal !== null) {
      sendError(ws, refusal.code, refusal.message);
      return;
    }
    // Only a first registration as an intruder starts the malicious mode: a
    // repeated one was checked to state the target already written.
    const startsImpersonation = target !== null && existing === undefined;

    const { sql } = this.ctx.storage;
    const stored = this.ctx.storage.transactionSync(() => {
      const row = this.storeParticipant(frame, existing, now);
      if (startsImpersonation) {
        // The room row exists on any connection the relay accepted; the
        // insertion only covers a room whose row would be missing.
        sql.exec(
          `INSERT INTO room_meta (id, created_at, last_activity_at, impersonation_target)
           VALUES (1, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET impersonation_target = excluded.impersonation_target`,
          now,
          now,
          target,
        );
      }
      return {
        row,
        oneTimePrekeyIds: this.topUpOneTimePrekeys(
          frame.pseudo,
          frame.oneTimePrekeys,
          existing !== undefined,
        ),
      };
    });
    // Built from the row and the stock the room holds, not from the frame: a
    // registration repeated with the same key keeps its first `registered_at`
    // and the one-time prekeys it already had.
    this.emitServerViewEvent(
      {
        kind: 'participant.registered',
        participant: toServerViewParticipant(stored.row, stored.oneTimePrekeyIds),
      },
      now,
    );
    if (startsImpersonation) {
      this.emitServerViewEvent(
        { kind: 'impersonation.started', intruder: frame.pseudo, target },
        now,
      );
    }

    this.authenticate(ws, connection, frame.pseudo, 'registered', now);
  }

  /**
   * Writes the participant row of a registration, and only when something
   * in it changes.
   *
   * @param frame - Validated `register` frame, signatures already verified.
   * @param existing - Row already stored for the pseudo, under the same
   *   identity key; `undefined` for a first registration.
   * @param now - Current time, Unix milliseconds; `registered_at` of a new row.
   * @returns The row as the table now holds it. A first registration inserts
   *   it. A repeated one updates the signed prekey when it differs from the
   *   stored one and writes nothing otherwise; the identity key, the role
   *   and `registered_at` are those of the first registration for good.
   */
  private storeParticipant(
    frame: RegisterFrame,
    existing: ParticipantRow | undefined,
    now: number,
  ): ServerViewParticipantRow {
    const { sql } = this.ctx.storage;
    const { id, publicKey, signature } = frame.signedPrekey;
    if (existing === undefined) {
      return sql
        .exec<ServerViewParticipantRow>(
          `INSERT INTO participants
             (pseudo, identity_key, signed_prekey_id, signed_prekey, signed_prekey_signature,
              role, registered_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           RETURNING pseudo, role, identity_key, signed_prekey_id, signed_prekey,
             signed_prekey_signature, registered_at`,
          frame.pseudo,
          frame.identityKey,
          id,
          publicKey,
          signature,
          frame.intruder === undefined ? 'member' : 'intruder',
          now,
        )
        .one();
    }
    if (
      existing.signed_prekey_id === id &&
      existing.signed_prekey === publicKey &&
      existing.signed_prekey_signature === signature
    ) {
      return existing;
    }
    return sql
      .exec<ServerViewParticipantRow>(
        `UPDATE participants
         SET signed_prekey_id = ?, signed_prekey = ?, signed_prekey_signature = ?
         WHERE pseudo = ?
         RETURNING pseudo, role, identity_key, signed_prekey_id, signed_prekey,
           signed_prekey_signature, registered_at`,
        id,
        publicKey,
        signature,
        frame.pseudo,
      )
      .one();
  }

  /**
   * Stores the one-time prekeys of a registration that the participant's
   * stock lacks, without deleting any.
   *
   * @param pseudo - Owner of the keys.
   * @param oneTimePrekeys - Keys of the `register` frame.
   * @param registeredBefore - Whether the pseudo was already registered: a
   *   first registration has no stock to read.
   * @returns The identifiers of the whole stock afterwards, in serving
   *   order. A key whose identifier is already in stock is skipped, and so
   *   are the keys beyond `MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT`: what a
   *   registration writes is bounded by the free room of the stock.
   */
  private topUpOneTimePrekeys(
    pseudo: string,
    oneTimePrekeys: OneTimePrekey[],
    registeredBefore: boolean,
  ): number[] {
    const stock = registeredBefore
      ? this.ctx.storage.sql
          .exec<{
            key_id: number;
          }>('SELECT key_id FROM one_time_prekeys WHERE pseudo = ? ORDER BY rowid', pseudo)
          .toArray()
          .map((row) => row.key_id)
      : [];
    const inStock = new Set(stock);
    const missing = oneTimePrekeys
      .filter((prekey) => !inStock.has(prekey.id))
      .slice(0, Math.max(0, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT - stock.length));
    return [...stock, ...this.insertOneTimePrekeys(pseudo, missing)];
  }

  /**
   * Checks the role a `register` frame asks for against what the room holds.
   *
   * @param pseudo - Pseudo being registered.
   * @param target - Target the frame declares as an intruder; `null` for an
   *   ordinary member.
   * @param existing - Row already stored for the pseudo, when it registers
   *   again with the same identity key.
   * @returns `null` when the registration may proceed, otherwise the error
   *   to answer: `ROLE_MISMATCH` when a registered pseudo states another role
   *   or target than its first registration; for a new intruder,
   *   `INVALID_INTRUDER_TARGET` when it targets itself or a pseudo that is
   *   not registered, `INTRUDER_ALREADY_PRESENT` when the room has one.
   */
  private checkRole(
    pseudo: string,
    target: string | null,
    existing: ParticipantRow | undefined,
  ): { code: RelayErrorCode; message: string } | null {
    const impersonation = this.readImpersonation();
    if (existing !== undefined) {
      const storedTarget = impersonation?.intruder === pseudo ? impersonation.target : null;
      const statedRole = target === null ? 'member' : 'intruder';
      if (statedRole !== toParticipantRole(existing.role) || target !== storedTarget) {
        return {
          code: 'ROLE_MISMATCH',
          message: 'This pseudo was first registered with another role or another target.',
        };
      }
      return null;
    }
    if (target === null) {
      return null;
    }
    if (target === pseudo) {
      return {
        code: 'INVALID_INTRUDER_TARGET',
        message: 'An intruder cannot impersonate itself.',
      };
    }
    if (impersonation !== null) {
      return {
        code: 'INTRUDER_ALREADY_PRESENT',
        message: 'The room already has an intruder.',
      };
    }
    if (this.findParticipant(target) === undefined) {
      return {
        code: 'INVALID_INTRUDER_TARGET',
        message: 'The target of the intruder is not registered in the room.',
      };
    }
    return null;
  }

  /**
   * Authenticates a reconnection against the registered identity key.
   *
   * @param ws - Socket to authenticate.
   * @param connection - State of that socket.
   * @param frame - Validated `auth` frame.
   * @param now - Current time, Unix milliseconds.
   * @remarks Answers `authenticated`, or an error: `ALREADY_AUTHENTICATED`,
   *   `UNKNOWN_PARTICIPANT`, `INVALID_CHALLENGE_SIGNATURE`.
   */
  private handleAuth(
    ws: WebSocket,
    connection: ConnectionState,
    frame: AuthFrame,
    now: number,
  ): void {
    if (connection.pseudo !== null) {
      sendError(ws, 'ALREADY_AUTHENTICATED', 'This connection is already authenticated.');
      return;
    }
    const participant = this.findParticipant(frame.pseudo);
    if (participant === undefined) {
      sendError(ws, 'UNKNOWN_PARTICIPANT', 'This pseudo is not registered in the room.');
      return;
    }
    if (
      !this.verifyChallenge(
        connection,
        frame.pseudo,
        frame.challengeSignature,
        participant.identity_key,
      )
    ) {
      sendError(ws, 'INVALID_CHALLENGE_SIGNATURE', 'The challenge signature does not verify.');
      return;
    }
    this.authenticate(ws, connection, frame.pseudo, 'authenticated', now);
  }

  /**
   * Verifies the signature of this connection's challenge.
   *
   * @param connection - State holding the room and the nonce that were sent.
   * @param pseudo - Pseudo claimed by the frame.
   * @param signature - Challenge signature, base64url.
   * @param identityKey - Ed25519 public key to verify with, base64url.
   * @returns `true` when the signature covers this room, pseudo and nonce.
   */
  private verifyChallenge(
    connection: ConnectionState,
    pseudo: string,
    signature: string,
    identityKey: string,
  ): boolean {
    const nonce = decodeBase64Url(connection.nonce);
    if (nonce === null) {
      return false;
    }
    const message = encodeChallengeMessage(connection.roomId, pseudo, nonce);
    return verifySignature(signature, message, identityKey);
  }

  /**
   * Marks a socket as authenticated and brings its participant up to date.
   *
   * @param ws - Socket that proved its identity.
   * @param connection - State of that socket; its `pseudo` is set.
   * @param pseudo - Authenticated pseudo.
   * @param confirmation - Type of the confirmation frame to send.
   * @param now - Current time, Unix milliseconds.
   * @remarks Closes any older connection of the same pseudo with
   *   `SESSION_REPLACED`, sends the confirmation, delivers the pending
   *   envelopes in arrival order, then broadcasts presence. Reports the
   *   replaced and the new connection to the server-view subscribers. In
   *   malicious mode the pending envelopes of the intruder include those
   *   the others addressed to its target, and the target is delivered only
   *   what the intruder itself sent it.
   */
  private authenticate(
    ws: WebSocket,
    connection: ConnectionState,
    pseudo: string,
    confirmation: 'registered' | 'authenticated',
    now: number,
  ): void {
    for (const other of this.ctx.getWebSockets()) {
      const state = readConnection(other);
      if (state?.pseudo !== pseudo) {
        continue;
      }
      // Cleared first so the replaced socket no longer counts as this pseudo,
      // nor as a server-view subscriber, while it closes.
      other.serializeAttachment({
        ...state,
        pseudo: null,
        serverViewSeq: null,
      } satisfies ConnectionState);
      sendFrame(other, {
        type: 'error',
        code: 'SESSION_REPLACED',
        message: 'This pseudo authenticated on a newer connection.',
      });
      other.close(CLOSE_CODE_SESSION_REPLACED, 'Session replaced');
      this.emitServerViewEvent({ kind: 'connection.closed', pseudo }, now);
    }

    connection.pseudo = pseudo;
    ws.serializeAttachment(connection);
    sendFrame(ws, {
      type: confirmation,
      pseudo,
      oneTimePrekeyCount: this.count('one_time_prekeys', pseudo),
    });
    this.emitServerViewEvent(
      {
        kind: 'connection.opened',
        pseudo,
        step: confirmation === 'registered' ? 'register' : 'auth',
      },
      now,
    );

    const impersonation = this.readImpersonation();
    // Rows that may be for this pseudo: those addressed to it and, for the
    // intruder, those addressed to its target. The rule then keeps the ones
    // this pseudo really receives.
    const pending = this.ctx.storage.sql
      .exec<EnvelopeRow>(
        `SELECT id, sender, recipient, payload, received_at FROM envelopes
         WHERE recipient = ? OR recipient = ? ORDER BY seq`,
        pseudo,
        impersonation?.intruder === pseudo ? impersonation.target : pseudo,
      )
      .toArray();
    for (const envelope of pending) {
      if (actualCounterpart(envelope.sender, envelope.recipient, impersonation) === pseudo) {
        this.deliver(envelope, impersonation, now);
      }
    }
    this.broadcastPresence();
  }

  /**
   * Adds one-time prekeys to the sender's stock.
   *
   * @param ws - Sender's socket.
   * @param pseudo - Authenticated sender.
   * @param oneTimePrekeys - Keys to add; an identifier already in stock is
   *   ignored.
   * @param now - Current time, Unix milliseconds.
   * @remarks Answers `prekeys.added`, or `PREKEY_LIMIT` (nothing is stored)
   *   when the stock would exceed `MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT`.
   *   Reports the identifiers actually stored to the server-view subscribers.
   */
  private handlePrekeysAdd(
    ws: WebSocket,
    pseudo: string,
    oneTimePrekeys: OneTimePrekey[],
    now: number,
  ): void {
    const stored = this.count('one_time_prekeys', pseudo);
    if (stored + oneTimePrekeys.length > MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT) {
      sendError(ws, 'PREKEY_LIMIT', 'Too many one-time prekeys in stock for this pseudo.');
      return;
    }
    const oneTimePrekeyIds = this.ctx.storage.transactionSync(() =>
      this.insertOneTimePrekeys(pseudo, oneTimePrekeys),
    );
    sendFrame(ws, {
      type: 'prekeys.added',
      oneTimePrekeyCount: this.count('one_time_prekeys', pseudo),
    });
    if (oneTimePrekeyIds.length > 0) {
      this.emitServerViewEvent({ kind: 'prekeys.added', pseudo, oneTimePrekeyIds }, now);
    }
  }

  /**
   * Serves the public bundle of a participant and consumes one one-time
   * prekey, oldest first.
   *
   * In malicious mode, a request for the target's bundle made by anyone but
   * the intruder is answered with the intruder's bundle, under the target's
   * pseudo, and the one-time prekey comes out of the intruder's stock.
   *
   * @param ws - Requester's socket.
   * @param requester - Authenticated pseudo asking for the bundle.
   * @param target - Pseudo whose bundle is requested.
   * @param now - Current time, Unix milliseconds.
   * @remarks Answers `bundle.response`: `bundle: null` for an unknown pseudo,
   *   `oneTimePrekey: null` when the stock is empty. Deletes the served key
   *   and reports the served bundle, and the swap when there was one, to the
   *   server-view subscribers.
   */
  private handleBundleRequest(ws: WebSocket, requester: string, target: string, now: number): void {
    const owner = actualCounterpart(requester, target, this.readImpersonation());
    const participant = this.findParticipant(owner);
    if (participant === undefined) {
      sendFrame(ws, { type: 'bundle.response', pseudo: target, bundle: null });
      return;
    }
    const served = this.ctx.storage.sql
      .exec<{ key_id: number; public_key: string }>(
        `DELETE FROM one_time_prekeys
         WHERE rowid = (SELECT rowid FROM one_time_prekeys WHERE pseudo = ? ORDER BY rowid LIMIT 1)
         RETURNING key_id, public_key`,
        owner,
      )
      .toArray()[0];
    sendFrame(ws, {
      type: 'bundle.response',
      pseudo: target,
      bundle: {
        identityKey: participant.identity_key,
        signedPrekey: {
          id: participant.signed_prekey_id,
          publicKey: participant.signed_prekey,
          signature: participant.signed_prekey_signature,
        },
        oneTimePrekey:
          served === undefined ? null : { id: served.key_id, publicKey: served.public_key },
      },
    });
    this.emitServerViewEvent(
      {
        kind: 'bundle.served',
        requester,
        target,
        oneTimePrekeyId: served?.key_id ?? null,
        ...(owner === target ? {} : { substitutedBy: owner }),
      },
      now,
    );
  }

  /**
   * Serves the identity public key of a participant. Unlike a bundle
   * request it consumes nothing: no one-time prekey is deleted.
   *
   * In malicious mode, the key served for the target to anyone but the
   * intruder is the intruder's, as in the bundle.
   *
   * @param ws - Requester's socket.
   * @param requester - Authenticated pseudo asking for the key.
   * @param target - Pseudo whose identity key is requested.
   * @param now - Current time, Unix milliseconds.
   * @remarks Answers `identity.response`, with `identityKey: null` for an
   *   unknown pseudo. Writes nothing. Reports the served key, and the swap
   *   when there was one, to the server-view subscribers.
   */
  private handleIdentityRequest(
    ws: WebSocket,
    requester: string,
    target: string,
    now: number,
  ): void {
    const owner = actualCounterpart(requester, target, this.readImpersonation());
    const participant = this.findParticipant(owner);
    sendFrame(ws, {
      type: 'identity.response',
      pseudo: target,
      identityKey: participant?.identity_key ?? null,
    });
    if (participant !== undefined) {
      this.emitServerViewEvent(
        {
          kind: 'identity.served',
          requester,
          target,
          ...(owner === target ? {} : { substitutedBy: owner }),
        },
        now,
      );
    }
  }

  /**
   * Stores an envelope and delivers it if its recipient is connected. The
   * row keeps the recipient the sender named; who the envelope is delivered
   * to is decided at delivery (see `deliver`), so the malicious mode costs
   * no additional write.
   *
   * @param ws - Sender's socket.
   * @param sender - Authenticated sender.
   * @param frame - Validated `envelope.send` frame.
   * @param now - Current time, Unix milliseconds; becomes `receivedAt`.
   * @remarks Answers `envelope.accepted`. A `clientId` this sender already
   *   has in the queue is answered with the existing identifier and
   *   `duplicate: true`, without storing or delivering again. That only
   *   holds while the envelope waits: once acknowledged its row is deleted,
   *   and the same `clientId` sent again is stored and delivered as a new
   *   envelope, which the recipient discards. Errors:
   *   `UNKNOWN_PARTICIPANT`, `QUEUE_FULL`. Writes `envelopes` and reports the
   *   stored row to the server-view subscribers.
   */
  private handleEnvelopeSend(
    ws: WebSocket,
    sender: string,
    frame: EnvelopeSendFrame,
    now: number,
  ): void {
    const { sql } = this.ctx.storage;
    if (this.findParticipant(frame.recipient) === undefined) {
      sendError(ws, 'UNKNOWN_PARTICIPANT', 'The recipient is not registered in the room.', {
        clientId: frame.clientId,
      });
      return;
    }
    const duplicate = sql
      .exec<{
        id: string;
      }>('SELECT id FROM envelopes WHERE sender = ? AND client_id = ?', sender, frame.clientId)
      .toArray()[0];
    if (duplicate !== undefined) {
      sendFrame(ws, {
        type: 'envelope.accepted',
        id: duplicate.id,
        clientId: frame.clientId,
        duplicate: true,
      });
      return;
    }
    if (this.count('envelopes') >= MAX_PENDING_ENVELOPES_PER_ROOM) {
      sendError(ws, 'QUEUE_FULL', 'Too many envelopes are waiting in this room.', {
        clientId: frame.clientId,
      });
      return;
    }

    const envelope: EnvelopeRow = {
      id: crypto.randomUUID(),
      sender,
      recipient: frame.recipient,
      payload: frame.payload,
      received_at: now,
    };
    sql.exec(
      `INSERT INTO envelopes (id, sender, recipient, client_id, payload, received_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      envelope.id,
      envelope.sender,
      envelope.recipient,
      frame.clientId,
      envelope.payload,
      envelope.received_at,
    );
    sendFrame(ws, {
      type: 'envelope.accepted',
      id: envelope.id,
      clientId: frame.clientId,
      duplicate: false,
    });
    this.emitServerViewEvent(
      { kind: 'envelope.stored', envelope: toServerViewEnvelope(envelope) },
      now,
    );
    this.deliver(envelope, this.readImpersonation(), now);
  }

  /**
   * Deletes an envelope acknowledged by the participant it is delivered to.
   *
   * Deleting nothing is fine: a repeated or foreign acknowledgement is a
   * no-op. Only the participant the relay delivers an envelope to can delete
   * it: its recipient, or the intruder for an envelope redirected by the
   * malicious mode, which its named recipient can then no longer delete.
   *
   * @param recipient - Authenticated pseudo sending the acknowledgement.
   * @param id - Relay-assigned identifier of the envelope.
   * @param now - Current time, Unix milliseconds.
   * @remarks Deletes from `envelopes`; when a row was deleted, reports it to
   *   the server-view subscribers. Sends no answer.
   */
  private handleEnvelopeAck(recipient: string, id: string, now: number): void {
    const { sql } = this.ctx.storage;
    const envelope = sql
      .exec<{
        sender: string;
        recipient: string;
      }>('SELECT sender, recipient FROM envelopes WHERE id = ?', id)
      .toArray()[0];
    if (
      envelope === undefined ||
      actualCounterpart(envelope.sender, envelope.recipient, this.readImpersonation()) !== recipient
    ) {
      return;
    }
    sql.exec('DELETE FROM envelopes WHERE id = ?', id);
    this.emitServerViewEvent({ kind: 'envelope.acknowledged', id, recipient }, now);
  }

  /**
   * Sends an envelope to every open connection of the participant that
   * receives it: its recipient, or, in malicious mode, the intruder for an
   * envelope another participant addressed to the target. The row stays in
   * the queue until that participant acknowledges it.
   *
   * @param envelope - Stored envelope.
   * @param impersonation - Malicious mode of the room, `null` when it is off.
   * @param now - Current time, Unix milliseconds.
   * @remarks Reports the delivery, and the redirection when there was one,
   *   to the server-view subscribers when the envelope was written to at
   *   least one socket.
   */
  private deliver(envelope: EnvelopeRow, impersonation: Impersonation | null, now: number): void {
    const receiver = actualCounterpart(envelope.sender, envelope.recipient, impersonation);
    let delivered = false;
    for (const ws of this.ctx.getWebSockets()) {
      if (readConnection(ws)?.pseudo !== receiver) {
        continue;
      }
      const sent = sendFrame(ws, {
        type: 'envelope.deliver',
        id: envelope.id,
        sender: envelope.sender,
        payload: envelope.payload,
        receivedAt: envelope.received_at,
      });
      delivered ||= sent;
    }
    if (delivered) {
      this.emitServerViewEvent(
        {
          kind: 'envelope.delivered',
          id: envelope.id,
          recipient: receiver,
          ...(receiver === envelope.recipient ? {} : { addressedTo: envelope.recipient }),
        },
        now,
      );
    }
  }

  /**
   * Subscribes a connection to the server view, or refreshes its snapshot
   * when it is already subscribed.
   *
   * A snapshot reads hundreds of rows, so a connection is served
   * `SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW` of them per window. A request
   * beyond that changes nothing: no snapshot, and the connection stays
   * subscribed or not as it was.
   *
   * @param ws - Authenticated socket asking for the view.
   * @param now - Current time, Unix milliseconds.
   * @remarks Answers `serverview.snapshot`, read from the tables at this
   *   instant, or the error `SERVER_VIEW_RATE_LIMITED` with the delay until
   *   the window ends. Writes nothing to the database: the subscription and
   *   the count of snapshots live in the connection attachment.
   */
  private handleServerViewSubscribe(ws: WebSocket, now: number): void {
    // Read from the attachment, not from the state the frame started with:
    // an event sent while this frame was handled already advanced the count.
    const state = readConnection(ws);
    if (state === null) {
      return;
    }
    const budget = consumeFixedWindow(
      { windowStartedAt: state.snapshotWindowStartedAt, count: state.snapshotCount },
      now,
      SNAPSHOT_LIMIT,
    );
    const seq = state.serverViewSeq ?? 0;
    ws.serializeAttachment({
      ...state,
      snapshotWindowStartedAt: budget.state.windowStartedAt,
      snapshotCount: budget.state.count,
      serverViewSeq: budget.allowed ? seq : state.serverViewSeq,
    } satisfies ConnectionState);
    if (!budget.allowed) {
      sendError(
        ws,
        'SERVER_VIEW_RATE_LIMITED',
        'Too many server-view snapshots; ask again once the delay has passed.',
        { retryAfterMs: budget.retryAfterMs },
      );
      return;
    }
    sendFrame(ws, this.readServerViewSnapshot(seq, now));
  }

  /**
   * Stores the server-view position of a connection in its attachment.
   *
   * @param ws - Socket to update.
   * @param serverViewSeq - Sequence number of the last event sent to it, or
   *   `null` to end its subscription.
   */
  private setServerViewSeq(ws: WebSocket, serverViewSeq: number | null): void {
    const state = readConnection(ws);
    if (state !== null) {
      ws.serializeAttachment({ ...state, serverViewSeq } satisfies ConnectionState);
    }
  }

  /**
   * Reads what the tables hold right now, for the server view.
   *
   * @param seq - Sequence number of the last event sent to the subscriber.
   * @param now - Current time, Unix milliseconds.
   * @returns The snapshot frame: the room row, every participant with the
   *   identifiers of its unused one-time prekeys, and the
   *   `SERVER_VIEW_MAX_ENVELOPES` most recent pending envelopes with their
   *   real total. Bounded so that it never exceeds `MAX_FRAME_BYTES`.
   * @throws {Error} When the room row is missing, which cannot happen on a
   *   connection the relay accepted.
   */
  private readServerViewSnapshot(seq: number, now: number): ServerViewSnapshotFrame {
    const { sql } = this.ctx.storage;
    const room = sql
      .exec<{
        created_at: number;
        last_activity_at: number;
        impersonation_target: string | null;
      }>('SELECT created_at, last_activity_at, impersonation_target FROM room_meta WHERE id = 1')
      .one();
    const oneTimePrekeyIds = new Map<string, number[]>();
    for (const { pseudo, key_id: keyId } of sql.exec<{ pseudo: string; key_id: number }>(
      'SELECT pseudo, key_id FROM one_time_prekeys ORDER BY rowid',
    )) {
      oneTimePrekeyIds.set(pseudo, [...(oneTimePrekeyIds.get(pseudo) ?? []), keyId]);
    }
    const participants = sql
      .exec<ServerViewParticipantRow>(
        `SELECT pseudo, role, identity_key, signed_prekey_id, signed_prekey,
           signed_prekey_signature, registered_at
         FROM participants ORDER BY registered_at, pseudo`,
      )
      .toArray()
      .map((row) => toServerViewParticipant(row, oneTimePrekeyIds.get(row.pseudo) ?? []));
    const envelopes = sql
      .exec<EnvelopeRow>(
        `SELECT id, sender, recipient, payload, received_at FROM envelopes
         ORDER BY seq DESC LIMIT ?`,
        SERVER_VIEW_MAX_ENVELOPES,
      )
      .toArray()
      .reverse()
      .map(toServerViewEnvelope);
    const envelopeTotal = this.count('envelopes');
    return {
      type: 'serverview.snapshot',
      seq,
      at: now,
      room: {
        createdAt: room.created_at,
        lastActivityAt: room.last_activity_at,
        impersonationTarget: room.impersonation_target,
      },
      participants,
      envelopes,
      envelopeTotal,
      envelopesTruncated: envelopeTotal > envelopes.length,
    };
  }

  /**
   * Tells every server-view subscriber what the relay just did.
   *
   * A subscriber is an authenticated connection whose attachment holds a
   * sequence number. Each one gets the event under its own next number, so a
   * client detects a missed event, and the count survives hibernation.
   *
   * @param event - The action, described with the values it wrote, deleted
   *   or forwarded.
   * @param now - Relay clock of the action, Unix milliseconds.
   * @param departedConnectionId - Connection to leave out: a closing socket
   *   may still be listed by the runtime.
   * @remarks Sends frames and updates attachments. Writes nothing to the
   *   database: events are not stored.
   */
  private emitServerViewEvent(
    event: ServerViewEvent,
    now: number,
    departedConnectionId?: string,
  ): void {
    for (const ws of this.ctx.getWebSockets()) {
      const state = readConnection(ws);
      if (
        typeof state?.pseudo !== 'string' ||
        state.serverViewSeq === null ||
        state.connectionId === departedConnectionId
      ) {
        continue;
      }
      const seq = state.serverViewSeq + 1;
      ws.serializeAttachment({ ...state, serverViewSeq: seq } satisfies ConnectionState);
      sendFrame(ws, { type: 'serverview.event', seq, at: now, event });
    }
  }

  /**
   * Broadcasts presence after an authenticated socket closed or failed, and
   * reports the closed connection to the server-view subscribers. A socket
   * that never authenticated only stops being watched for its deadline.
   *
   * @param ws - Socket that is gone.
   */
  private handleDeparture(ws: WebSocket): void {
    const connection = readConnection(ws);
    if (isUnauthenticated(connection)) {
      this.watchUnauthenticatedConnections(Date.now(), connection?.connectionId);
    }
    // Nothing to announce for a socket that never authenticated, was
    // replaced, or belongs to a room that was just purged.
    if (!this.schemaReady || typeof connection?.pseudo !== 'string') {
      return;
    }
    this.emitServerViewEvent(
      { kind: 'connection.closed', pseudo: connection.pseudo },
      Date.now(),
      connection.connectionId,
    );
    this.broadcastPresence(connection.connectionId);
  }

  /**
   * Sends the list of participants, with their online state and their role,
   * to every authenticated connection.
   *
   * @param departedConnectionId - Connection to leave out: a closing socket
   *   may still be listed by the runtime.
   */
  private broadcastPresence(departedConnectionId?: string): void {
    const audience: WebSocket[] = [];
    const online = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const state = readConnection(ws);
      if (typeof state?.pseudo !== 'string' || state.connectionId === departedConnectionId) {
        continue;
      }
      audience.push(ws);
      online.add(state.pseudo);
    }
    const participants = this.ctx.storage.sql
      .exec<{
        pseudo: string;
        role: string;
      }>('SELECT pseudo, role FROM participants ORDER BY registered_at, pseudo')
      .toArray()
      .map(({ pseudo, role }) => ({
        pseudo,
        online: online.has(pseudo),
        role: toParticipantRole(role),
      }));
    for (const ws of audience) {
      sendFrame(ws, { type: 'presence', participants });
    }
  }

  /**
   * Looks up a registered participant.
   *
   * @param pseudo - Pseudo to look up.
   * @returns The participant's public bundle row, or `undefined`.
   */
  private findParticipant(pseudo: string): ParticipantRow | undefined {
    return this.ctx.storage.sql
      .exec<ParticipantRow>(
        `SELECT pseudo, role, identity_key, signed_prekey_id, signed_prekey,
           signed_prekey_signature, registered_at
         FROM participants WHERE pseudo = ?`,
        pseudo,
      )
      .toArray()[0];
  }

  /**
   * Reads the malicious mode of the room from its tables: the participant
   * registered as the intruder and the target written in the room row.
   *
   * @returns Who impersonates whom, or `null` while the room has no
   *   intruder. Read on each use rather than kept in memory, so it is always
   *   what the tables hold, also after hibernation.
   */
  private readImpersonation(): Impersonation | null {
    const row = this.ctx.storage.sql
      .exec<{ intruder: string | null; target: string | null }>(
        `SELECT
           (SELECT pseudo FROM participants WHERE role = 'intruder' LIMIT 1) AS intruder,
           impersonation_target AS target
         FROM room_meta WHERE id = 1`,
      )
      .toArray()[0];
    if (row === undefined || row.intruder === null || row.target === null) {
      return null;
    }
    return { intruder: row.intruder, target: row.target };
  }

  /**
   * Counts the rows of a table, optionally for one pseudo.
   *
   * @param table - Table to count; a fixed name, never user input.
   * @param pseudo - When given, counts only the rows of this pseudo.
   * @returns The number of rows.
   */
  private count(table: 'participants' | 'envelopes' | 'one_time_prekeys', pseudo?: string): number {
    const { sql } = this.ctx.storage;
    const cursor =
      pseudo === undefined
        ? sql.exec<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`)
        : sql.exec<{ total: number }>(
            `SELECT COUNT(*) AS total FROM ${table} WHERE pseudo = ?`,
            pseudo,
          );
    return cursor.one().total;
  }

  /**
   * Inserts one-time prekeys, ignoring identifiers already in stock.
   *
   * @param pseudo - Owner of the keys.
   * @param oneTimePrekeys - Keys to insert.
   * @returns The identifiers actually inserted, in insertion order.
   */
  private insertOneTimePrekeys(pseudo: string, oneTimePrekeys: OneTimePrekey[]): number[] {
    const inserted: number[] = [];
    for (const prekey of oneTimePrekeys) {
      const rows = this.ctx.storage.sql
        .exec<{ key_id: number }>(
          `INSERT OR IGNORE INTO one_time_prekeys (pseudo, key_id, public_key) VALUES (?, ?, ?)
           RETURNING key_id`,
          pseudo,
          prekey.id,
          prekey.publicKey,
        )
        .toArray();
      inserted.push(...rows.map((row) => row.key_id));
    }
    return inserted;
  }
}
