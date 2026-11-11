/**
 * Helpers of the server-view, intruder and quota tests that run inside the
 * local Workers runtime: a test client over a real WebSocket to the Worker,
 * key material the relay accepts, direct reads of a room's database, and a
 * way to make a relay instance fail on demand.
 *
 * Test-only. The test client keeps the raw text of every frame the relay
 * sent, so a test can inspect exactly what left the relay.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';

import { decodeBase64Url, encodeBase64Url } from '../src/shared/base64url.ts';
import {
  type ClientFrame,
  type IntruderDeclaration,
  type RegisterFrame,
  type RelayFrame,
  relayFrameSchema,
  type ServerViewEventFrame,
} from '../src/shared/frames.ts';
import { ROOM_ID_BYTES } from '../src/shared/limits.ts';
import { encodeChallengeMessage } from '../src/shared/relay-auth.ts';
import type { RoomRelay } from './room-relay.ts';

/** Origin of the deployment in these tests. */
export const ORIGIN = 'https://huis-clos.test';

/** Delay after which a test stops waiting for the relay, in milliseconds. */
export const WAIT_TIMEOUT_MS = 2_000;

/** Relay frame of a given type. */
export type RelayFrameOf<T extends RelayFrame['type']> = Extract<RelayFrame, { type: T }>;

/** Server-view event frame of a given kind. */
export type EventFrameOf<K extends ServerViewEventFrame['event']['kind']> = ServerViewEventFrame & {
  event: Extract<ServerViewEventFrame['event'], { kind: K }>;
};

/** An Ed25519 identity held by a test client. */
export interface TestIdentity {
  secretKey: Uint8Array;
  /** Public key, base64url, as sent to the relay. */
  publicKey: string;
}

/**
 * Client side of one WebSocket to the relay. Validates every received frame
 * against the shared schema, keeps its raw text, and hands frames out in
 * arrival order.
 */
export class TestConnection {
  /** Raw text of every frame received, in arrival order. */
  readonly raw: string[] = [];
  /** Every frame received, validated, in arrival order. */
  readonly frames: RelayFrame[] = [];
  /** Index in `frames` of the next frame `next()` returns. */
  private cursor = 0;
  private wake: (() => void) | null = null;
  private closeRequested = false;

  /** Resolves with the close code when the relay closes the socket. */
  readonly closed: Promise<number>;

  /**
   * Starts listening on an upgraded socket.
   *
   * @param ws - Client socket returned by the upgrade response.
   */
  constructor(private readonly ws: WebSocket) {
    this.closed = new Promise((resolve) => {
      ws.addEventListener('close', (event) => {
        resolve(event.code);
      });
    });
    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') {
        throw new Error('The relay sent a binary frame');
      }
      this.raw.push(event.data);
      this.frames.push(relayFrameSchema.parse(JSON.parse(event.data)));
      this.wake?.();
    });
    ws.accept();
  }

  /**
   * Sends a client frame.
   *
   * @param frame - Frame to serialise.
   */
  send(frame: ClientFrame): void {
    this.ws.send(JSON.stringify(frame));
  }

  /**
   * Sends any text, to try frames the shared schema refuses.
   *
   * @param data - Text to write to the socket as is.
   */
  sendRaw(data: string): void {
    this.ws.send(data);
  }

  /**
   * Waits for the next frame.
   *
   * @returns The next frame in arrival order.
   * @throws {Error} When no frame arrives within `WAIT_TIMEOUT_MS`.
   */
  async next(): Promise<RelayFrame> {
    if (this.cursor >= this.frames.length) {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          this.wake = null;
          reject(new Error('No frame received from the relay'));
        }, WAIT_TIMEOUT_MS);
        this.wake = () => {
          clearTimeout(timeout);
          this.wake = null;
          resolve();
        };
      });
    }
    const frame = this.frames[this.cursor];
    if (frame === undefined) {
      throw new Error('The relay connection woke up without a frame');
    }
    this.cursor += 1;
    return frame;
  }

  /**
   * Waits for the next frame of a given type, skipping any other frame.
   *
   * @param type - Type to wait for.
   * @returns The first frame of that type.
   */
  async waitFor<T extends RelayFrame['type']>(type: T): Promise<RelayFrameOf<T>> {
    for (;;) {
      const frame = await this.next();
      if (isFrameOfType(frame, type)) {
        return frame;
      }
    }
  }

  /**
   * Waits for the next server-view event of a given kind, skipping any other
   * frame.
   *
   * @param kind - Kind of event to wait for.
   * @returns The first event frame of that kind.
   */
  async waitForEvent<K extends ServerViewEventFrame['event']['kind']>(
    kind: K,
  ): Promise<EventFrameOf<K>> {
    for (;;) {
      const frame = await this.waitFor('serverview.event');
      if (isEventOfKind(frame, kind)) {
        return frame;
      }
    }
  }

  /**
   * Asks for the server view and waits for its snapshot.
   *
   * @returns The `serverview.snapshot` frame.
   */
  async subscribe(): Promise<RelayFrameOf<'serverview.snapshot'>> {
    this.send({ type: 'serverview.subscribe' });
    return this.waitFor('serverview.snapshot');
  }

  /**
   * Waits until the relay has handled every frame this connection sent so
   * far: the relay handles the frames of one connection in order, so the
   * answer to a last harmless request marks that point.
   */
  async settle(): Promise<void> {
    this.send({ type: 'bundle.request', pseudo: SETTLE_PSEUDO });
    for (;;) {
      const frame = await this.waitFor('bundle.response');
      if (frame.pseudo === SETTLE_PSEUDO) {
        return;
      }
    }
  }

  /**
   * Lists the server-view events received so far.
   *
   * @returns The event frames, in arrival order.
   */
  events(): ServerViewEventFrame[] {
    return this.frames.filter((frame) => isFrameOfType(frame, 'serverview.event'));
  }

  /** Closes the socket from the client side; does nothing the second time. */
  close(): void {
    if (this.closeRequested) {
      return;
    }
    this.closeRequested = true;
    this.ws.close(1000, 'Test done');
  }
}

/** Pseudo nobody registers, requested by `TestConnection.settle`. */
const SETTLE_PSEUDO = 'nobody-settle';

/**
 * Narrows a relay frame to one type.
 *
 * @param frame - Frame to test.
 * @param type - Expected type.
 * @returns Whether the frame has that type.
 */
export function isFrameOfType<T extends RelayFrame['type']>(
  frame: RelayFrame,
  type: T,
): frame is RelayFrameOf<T> {
  return frame.type === type;
}

/**
 * Narrows a server-view event frame to one kind.
 *
 * @param frame - Event frame to test.
 * @param kind - Expected kind.
 * @returns Whether the event has that kind.
 */
function isEventOfKind<K extends ServerViewEventFrame['event']['kind']>(
  frame: ServerViewEventFrame,
  kind: K,
): frame is EventFrameOf<K> {
  return frame.event.kind === kind;
}

/** Connections opened by the current test. */
const openConnections: TestConnection[] = [];

/** Closes every connection opened since the last call; for `afterEach`. */
export function closeOpenConnections(): void {
  for (const connection of openConnections.splice(0)) {
    connection.close();
  }
}

/**
 * Generates a room identifier.
 *
 * @returns 16 random bytes in base64url.
 */
export function createRoomId(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
}

/**
 * Generates an Ed25519 identity.
 *
 * @returns The key pair, with the public key in base64url.
 */
export function createIdentity(): TestIdentity {
  const { secretKey, publicKey } = ed25519.keygen();
  return { secretKey, publicKey: encodeBase64Url(publicKey) };
}

/**
 * Signs the relay challenge like a client does.
 *
 * @param identity - Signing identity.
 * @param roomId - Room the connection is on.
 * @param pseudo - Pseudo being claimed.
 * @param nonce - Nonce of the `challenge` frame, base64url.
 * @returns The signature, base64url.
 */
function signChallenge(
  identity: TestIdentity,
  roomId: string,
  pseudo: string,
  nonce: string,
): string {
  const nonceBytes = decodeBase64Url(nonce);
  if (nonceBytes === null) {
    throw new Error('The challenge nonce is not base64url');
  }
  const message = encodeChallengeMessage(roomId, pseudo, nonceBytes);
  return encodeBase64Url(ed25519.sign(message, identity.secretKey));
}

/**
 * Opens a connection and reads its challenge.
 *
 * @param roomId - Room to connect to.
 * @returns The connection and the challenge nonce, base64url.
 */
export async function connect(
  roomId: string,
): Promise<{ connection: TestConnection; nonce: string }> {
  const response = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
    headers: { Upgrade: 'websocket', Origin: ORIGIN },
  });
  if (response.webSocket === null) {
    throw new Error(`Upgrade refused with status ${String(response.status)}`);
  }
  const connection = new TestConnection(response.webSocket);
  openConnections.push(connection);
  const { nonce } = await connection.waitFor('challenge');
  return { connection, nonce };
}

/**
 * Builds a `register` frame the relay accepts: fresh prekeys, signed with
 * the given identity, for the challenge of one connection.
 *
 * @param roomId - Room the connection is on.
 * @param pseudo - Pseudo to register.
 * @param nonce - Nonce of the connection's `challenge` frame, base64url.
 * @param identity - Identity to register with.
 * @param oneTimePrekeyCount - Number of one-time prekeys to publish, with
 *   identifiers 1 to n.
 * @param intruder - Declaration of the intruder; left out for a member.
 * @returns The frame, not sent.
 */
export function createRegisterFrame(
  roomId: string,
  pseudo: string,
  nonce: string,
  identity: TestIdentity,
  oneTimePrekeyCount = 2,
  intruder?: IntruderDeclaration,
): RegisterFrame {
  const signedPrekey = x25519.keygen().publicKey;
  return {
    type: 'register',
    pseudo,
    identityKey: identity.publicKey,
    signedPrekey: {
      id: 1,
      publicKey: encodeBase64Url(signedPrekey),
      signature: encodeBase64Url(ed25519.sign(signedPrekey, identity.secretKey)),
    },
    oneTimePrekeys: Array.from({ length: oneTimePrekeyCount }, (_, index) => ({
      id: index + 1,
      publicKey: encodeBase64Url(x25519.keygen().publicKey),
    })),
    challengeSignature: signChallenge(identity, roomId, pseudo, nonce),
    ...(intruder === undefined ? {} : { intruder }),
  };
}

/**
 * Opens a connection and registers a pseudo on it with fresh keys.
 *
 * @param roomId - Room to join.
 * @param pseudo - Pseudo to register.
 * @param oneTimePrekeyCount - Number of one-time prekeys to publish, with
 *   identifiers 1 to n.
 * @param identity - Identity to register with; a new one by default.
 * @param intruder - Declaration that registers the pseudo as the room's
 *   intruder; left out for a member.
 * @returns The authenticated connection (its `registered` frame consumed),
 *   the identity and the frame sent.
 */
export async function register(
  roomId: string,
  pseudo: string,
  oneTimePrekeyCount = 2,
  identity = createIdentity(),
  intruder?: IntruderDeclaration,
): Promise<{ connection: TestConnection; identity: TestIdentity; frame: RegisterFrame }> {
  const { connection, nonce } = await connect(roomId);
  const frame = createRegisterFrame(roomId, pseudo, nonce, identity, oneTimePrekeyCount, intruder);
  connection.send(frame);
  await connection.waitFor('registered');
  return { connection, identity, frame };
}

/**
 * Opens a connection and authenticates an already registered pseudo.
 *
 * @param roomId - Room to join.
 * @param pseudo - Registered pseudo.
 * @param identity - Identity the pseudo is bound to.
 * @returns The authenticated connection, its `authenticated` frame consumed.
 */
export async function reconnect(
  roomId: string,
  pseudo: string,
  identity: TestIdentity,
): Promise<TestConnection> {
  const { connection, nonce } = await connect(roomId);
  connection.send({
    type: 'auth',
    pseudo,
    challengeSignature: signChallenge(identity, roomId, pseudo, nonce),
  });
  await connection.waitFor('authenticated');
  return connection;
}

/**
 * Runs a SQL query inside the relay of a room and returns its rows.
 *
 * @param roomId - Room whose database is read or written.
 * @param query - SQL statement.
 * @param bindings - Values of the `?` placeholders.
 * @returns The resulting rows.
 */
export function queryRoom(
  roomId: string,
  query: string,
  ...bindings: (string | number)[]
): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(env.ROOM_RELAY.getByName(roomId), (_relay: RoomRelay, state) =>
    state.storage.sql.exec(query, ...bindings).toArray(),
  );
}

/** Part of a relay instance a test can make fail, to simulate an outage. */
export type RelayOperation = 'fetch' | 'openRoom' | 'dispatch' | 'purge';

/**
 * Makes one operation of a relay instance throw, as a storage or platform
 * failure would. The free daily quotas cannot be used up in a test: this
 * stands for it, with the error message of the test's choice.
 *
 * @param name - Name of the instance: a room identifier, or the name of the
 *   instance the health check calls.
 * @param operation - Method of the instance to replace: `fetch` (the call
 *   from the Worker fails), `openRoom` (the first write of a connection
 *   fails), `dispatch` (handling any frame fails) or `purge` (deleting an
 *   expired room fails).
 * @param message - Message of the error thrown.
 * @remarks The replacement lives on the instance in memory; undo it with
 *   `repairRelay`, since the instance outlives the test.
 */
export async function breakRelay(
  name: string,
  operation: RelayOperation,
  message: string,
): Promise<void> {
  await runInDurableObject(env.ROOM_RELAY.getByName(name), (relay: RoomRelay) => {
    Object.defineProperty(relay, operation, {
      configurable: true,
      value: () => {
        throw new Error(message);
      },
    });
  });
}

/**
 * Undoes `breakRelay`: the instance uses its own method again.
 *
 * @param name - Name of the instance.
 * @param operation - Method that was replaced.
 */
export async function repairRelay(name: string, operation: RelayOperation): Promise<void> {
  await runInDurableObject(env.ROOM_RELAY.getByName(name), (relay: RoomRelay) => {
    Reflect.deleteProperty(relay, operation);
  });
}
