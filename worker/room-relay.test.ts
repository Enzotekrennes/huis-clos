/**
 * Tests of the `RoomRelay` Durable Object, run inside the local Workers
 * runtime through the Worker's own `fetch` handler and real WebSockets.
 *
 * Each test uses a fresh random room, so rooms never interfere. Keys and
 * signatures are produced here with the Ed25519 library directly: the tests
 * play the client and hold the private keys the relay never sees.
 *
 * The tests of a repeated registration count the rows the relay changed with
 * SQLite's `total_changes()`, read in the room's own database: what they
 * bound is what the hosting platform bills as rows written.
 *
 * The last part fills a room with pseudos that are also members of
 * `Object.prototype` (`constructor`, `__proto__`, `toString`): the shared
 * pattern accepts them, so the relay must serve them like any other pseudo.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeBase64Url, encodeBase64Url } from '../src/shared/base64url.ts';
import {
  type ClientFrame,
  type RegisterFrame,
  type RelayFrame,
  relayFrameSchema,
} from '../src/shared/frames.ts';
import {
  CHALLENGE_NONCE_BYTES,
  CLOSE_CODE_AUTHENTICATION_TIMEOUT,
  CLOSE_CODE_ROOM_BUSY,
  CLOSE_CODE_ROOM_EXPIRED,
  CLOSE_CODE_SESSION_REPLACED,
  MAX_CONNECTIONS_PER_ROOM,
  MAX_FRAME_BYTES,
  MAX_NEW_CONNECTIONS_PER_WINDOW,
  MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT,
  MAX_PENDING_ENVELOPES_PER_ROOM,
  NEW_CONNECTION_WINDOW_MS,
  RATE_LIMIT_MAX_FRAMES,
  ROOM_ID_BYTES,
  ROOM_INACTIVITY_TTL_MS,
  UNAUTHENTICATED_CONNECTION_TTL_MS,
} from '../src/shared/limits.ts';
import { encodeChallengeMessage } from '../src/shared/relay-auth.ts';
import { ALARM_RETRY_DELAY_MS, type RoomRelay } from './room-relay.ts';
import { breakRelay, repairRelay } from './test-support.ts';

/** Origin of the deployment in these tests. */
const ORIGIN = 'https://huis-clos.test';

/** Delay after which a test stops waiting for a frame, in milliseconds. */
const FRAME_TIMEOUT_MS = 2_000;

/** Relay frame of a given type. */
type RelayFrameOf<T extends RelayFrame['type']> = Extract<RelayFrame, { type: T }>;

/** An Ed25519 identity held by a test client. */
interface Identity {
  secretKey: Uint8Array;
  /** Public key, base64url, as sent to the relay. */
  publicKey: string;
}

/**
 * Narrows a relay frame to one type.
 *
 * @param frame - Frame to test.
 * @param type - Expected type.
 * @returns Whether the frame has that type.
 */
function isFrameOfType<T extends RelayFrame['type']>(
  frame: RelayFrame,
  type: T,
): frame is RelayFrameOf<T> {
  return frame.type === type;
}

/**
 * Client side of one WebSocket to the relay. Validates every received frame
 * against the shared schema and hands frames out in arrival order.
 */
class RelayConnection {
  private readonly received: RelayFrame[] = [];
  private readonly waiters: ((frame: RelayFrame) => void)[] = [];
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
      const frame = relayFrameSchema.parse(JSON.parse(event.data));
      const waiter = this.waiters.shift();
      if (waiter === undefined) {
        this.received.push(frame);
      } else {
        waiter(frame);
      }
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
   * Sends raw data, to exercise invalid input.
   *
   * @param data - Text or binary message.
   */
  sendRaw(data: string | ArrayBuffer): void {
    this.ws.send(data);
  }

  /**
   * Waits for the next frame.
   *
   * @returns The next frame in arrival order.
   * @throws {Error} When no frame arrives within `FRAME_TIMEOUT_MS`.
   */
  next(): Promise<RelayFrame> {
    const buffered = this.received.shift();
    if (buffered !== undefined) {
      return Promise.resolve(buffered);
    }
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('No frame received from the relay'));
      }, FRAME_TIMEOUT_MS);
      this.waiters.push((frame) => {
        clearTimeout(timeout);
        resolve(frame);
      });
    });
  }

  /**
   * Waits for the next frame and requires it to have a given type.
   *
   * @param type - Type the very next frame must have.
   * @returns The frame.
   * @throws {Error} When the next frame has another type.
   */
  async expect<T extends RelayFrame['type']>(type: T): Promise<RelayFrameOf<T>> {
    const frame = await this.next();
    if (!isFrameOfType(frame, type)) {
      throw new Error(`Expected "${type}", received ${JSON.stringify(frame)}`);
    }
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
   * Waits for the next `error` frame and returns its code.
   *
   * @returns The error code of the very next frame.
   */
  async expectError(): Promise<string> {
    return (await this.expect('error')).code;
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

/** Connections opened by the current test, closed after it. */
const openConnections: RelayConnection[] = [];

afterEach(() => {
  for (const connection of openConnections.splice(0)) {
    connection.close();
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * Waits for the relay to close a connection.
 *
 * @param connection - Connection expected to be closed.
 * @returns The close code.
 * @throws {Error} When the relay does not close it within `FRAME_TIMEOUT_MS`.
 */
function closeCodeOf(connection: RelayConnection): Promise<number> {
  return Promise.race([
    connection.closed,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => {
        reject(new Error('The relay did not close the connection'));
      }, FRAME_TIMEOUT_MS);
    }),
  ]);
}

/**
 * Generates a room identifier.
 *
 * @returns 16 random bytes in base64url.
 */
function createRoomId(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
}

/**
 * Generates an Ed25519 identity.
 *
 * @returns The key pair, with the public key in base64url.
 */
function createIdentity(): Identity {
  const { secretKey, publicKey } = ed25519.keygen();
  return { secretKey, publicKey: encodeBase64Url(publicKey) };
}

/**
 * Generates an X25519 public key, as a prekey.
 *
 * @returns The raw public key.
 */
function createPrekey(): Uint8Array {
  return x25519.keygen().publicKey;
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
function signChallenge(identity: Identity, roomId: string, pseudo: string, nonce: string): string {
  const nonceBytes = decodeBase64Url(nonce);
  if (nonceBytes === null) {
    throw new Error('The challenge nonce is not base64url');
  }
  const message = encodeChallengeMessage(roomId, pseudo, nonceBytes);
  return encodeBase64Url(ed25519.sign(message, identity.secretKey));
}

/**
 * Builds a valid `register` frame.
 *
 * @param identity - Identity to bind the pseudo to.
 * @param roomId - Room the connection is on.
 * @param pseudo - Pseudo to register.
 * @param nonce - Nonce of the `challenge` frame, base64url.
 * @param oneTimePrekeyCount - Number of one-time prekeys to publish.
 * @returns The frame, with identifiers 1..n for the one-time prekeys.
 */
function buildRegisterFrame(
  identity: Identity,
  roomId: string,
  pseudo: string,
  nonce: string,
  oneTimePrekeyCount = 2,
): RegisterFrame {
  const signedPrekey = createPrekey();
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
      publicKey: encodeBase64Url(createPrekey()),
    })),
    challengeSignature: signChallenge(identity, roomId, pseudo, nonce),
  };
}

/**
 * Sends a WebSocket upgrade for a room through the Worker.
 *
 * @param roomId - Room to connect to.
 * @returns The Worker's response.
 */
function upgrade(roomId: string): Promise<Response> {
  return exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
    headers: { Upgrade: 'websocket', Origin: ORIGIN },
  });
}

/**
 * Opens a connection and reads its challenge.
 *
 * @param roomId - Room to connect to.
 * @returns The connection and the challenge nonce, base64url.
 */
async function connect(roomId: string): Promise<{ connection: RelayConnection; nonce: string }> {
  const response = await upgrade(roomId);
  if (response.webSocket === null) {
    throw new Error(`Upgrade refused with status ${String(response.status)}`);
  }
  const connection = new RelayConnection(response.webSocket);
  openConnections.push(connection);
  const { nonce } = await connection.expect('challenge');
  return { connection, nonce };
}

/**
 * Opens a connection and registers a pseudo on it.
 *
 * @param roomId - Room to join.
 * @param pseudo - Pseudo to register.
 * @param oneTimePrekeyCount - Number of one-time prekeys to publish.
 * @returns The authenticated connection (its `registered` and first
 *   `presence` frames already consumed), the identity and the frame sent.
 */
async function register(
  roomId: string,
  pseudo: string,
  oneTimePrekeyCount = 2,
): Promise<{ connection: RelayConnection; identity: Identity; frame: RegisterFrame }> {
  const { connection, nonce } = await connect(roomId);
  const identity = createIdentity();
  const frame = buildRegisterFrame(identity, roomId, pseudo, nonce, oneTimePrekeyCount);
  connection.send(frame);
  await connection.expect('registered');
  await connection.expect('presence');
  return { connection, identity, frame };
}

/**
 * Opens a connection and authenticates an already registered pseudo.
 *
 * @param roomId - Room to join.
 * @param pseudo - Registered pseudo.
 * @param identity - Identity the pseudo is bound to.
 * @returns The connection, with nothing consumed after the challenge.
 */
async function reconnect(
  roomId: string,
  pseudo: string,
  identity: Identity,
): Promise<RelayConnection> {
  const { connection, nonce } = await connect(roomId);
  connection.send({
    type: 'auth',
    pseudo,
    challengeSignature: signChallenge(identity, roomId, pseudo, nonce),
  });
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
function queryRoom(
  roomId: string,
  query: string,
  ...bindings: (string | number)[]
): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(env.ROOM_RELAY.getByName(roomId), (_relay: RoomRelay, state) =>
    state.storage.sql.exec(query, ...bindings).toArray(),
  );
}

/**
 * Counts the rows of a table of a room.
 *
 * @param roomId - Room to inspect.
 * @param table - Table name.
 * @returns The number of rows.
 */
async function countRows(roomId: string, table: string): Promise<number> {
  const rows = await queryRoom(roomId, `SELECT COUNT(*) AS total FROM ${table}`);
  return Number(rows[0]?.total);
}

/**
 * Lists the tables a room's database holds, the runtime's own left out.
 *
 * @param roomId - Room to inspect.
 * @returns The table names; empty once the room is purged.
 */
async function listTables(roomId: string): Promise<SqlStorageValue[]> {
  const rows = await queryRoom(
    roomId,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'",
  );
  return rows.map((row) => row.name ?? null);
}

/**
 * Reads how many rows the relay inserted, updated or deleted in a room's
 * database since the object was loaded.
 *
 * @param roomId - Room to inspect.
 * @returns The running total; the difference between two readings is what
 *   was written in between.
 */
async function rowsChanged(roomId: string): Promise<number> {
  const rows = await queryRoom(roomId, 'SELECT total_changes() AS total');
  return Number(rows[0]?.total);
}

/**
 * Lists the one-time prekeys the relay holds for a pseudo, in serving order.
 *
 * @param roomId - Room to inspect.
 * @param pseudo - Owner of the keys.
 * @returns Identifier and public key of each stored key.
 */
function storedOneTimePrekeys(
  roomId: string,
  pseudo: string,
): Promise<Record<string, SqlStorageValue>[]> {
  return queryRoom(
    roomId,
    'SELECT key_id, public_key FROM one_time_prekeys WHERE pseudo = ? ORDER BY rowid',
    pseudo,
  );
}

/**
 * Builds a batch of one-time prekeys with consecutive identifiers.
 *
 * @param firstId - Identifier of the first key.
 * @param count - Number of keys.
 * @returns Fresh public keys under the identifiers `firstId` onwards.
 */
function createOneTimePrekeys(firstId: number, count: number): RegisterFrame['oneTimePrekeys'] {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    publicKey: encodeBase64Url(createPrekey()),
  }));
}

/**
 * Registers a pseudo again, on a new connection, with the identity key it is
 * bound to.
 *
 * @param roomId - Room the pseudo is registered in.
 * @param pseudo - Registered pseudo.
 * @param identity - Identity the pseudo is bound to.
 * @param bundle - Signed prekey and one-time prekeys to send; a fresh signed
 *   prekey and no one-time prekey for the fields left out.
 * @returns The new connection, the frame sent and the relay's `registered`
 *   answer.
 */
async function registerAgain(
  roomId: string,
  pseudo: string,
  identity: Identity,
  bundle: Partial<Pick<RegisterFrame, 'signedPrekey' | 'oneTimePrekeys'>>,
): Promise<{
  connection: RelayConnection;
  frame: RegisterFrame;
  registered: RelayFrameOf<'registered'>;
}> {
  const { connection, nonce } = await connect(roomId);
  const frame = { ...buildRegisterFrame(identity, roomId, pseudo, nonce, 0), ...bundle };
  connection.send(frame);
  return { connection, frame, registered: await connection.expect('registered') };
}

/**
 * Opens and closes connections on a room until its window of new connections
 * is used up, without ever holding more than one open.
 *
 * @param roomId - Room to connect to.
 */
async function useUpNewConnections(roomId: string): Promise<void> {
  for (let index = 0; index < MAX_NEW_CONNECTIONS_PER_WINDOW; index += 1) {
    const { connection } = await connect(roomId);
    // The relay stops counting a socket as open as soon as its client closes it.
    connection.close();
  }
}

/**
 * Asks a room for a connection and tells what the relay did with it first.
 *
 * @param roomId - Room to connect to.
 * @returns The type of the first frame the relay sent, or the close code
 *   when it closed the socket before sending any.
 * @throws {Error} When the upgrade itself is refused.
 */
async function firstOutcome(roomId: string): Promise<string | number> {
  const response = await upgrade(roomId);
  if (response.webSocket === null) {
    throw new Error(`Upgrade refused with status ${String(response.status)}`);
  }
  const connection = new RelayConnection(response.webSocket);
  openConnections.push(connection);
  return Promise.race([
    connection.next().then(
      (frame) => frame.type,
      () => 'no frame',
    ),
    connection.closed,
  ]);
}

/**
 * Builds an `envelope.send` frame.
 *
 * @param recipient - Recipient pseudo.
 * @param clientId - Client identifier of the envelope.
 * @param payload - Opaque payload, base64url.
 * @returns The frame.
 */
function envelopeTo(recipient: string, clientId: string, payload = 'b3BhcXVl'): ClientFrame {
  return { type: 'envelope.send', recipient, payload, clientId };
}

describe('registration', () => {
  it('sends a 32-byte challenge when the connection opens', async () => {
    const { nonce } = await connect(createRoomId());

    expect(decodeBase64Url(nonce)).toHaveLength(CHALLENGE_NONCE_BYTES);
  });

  it('registers a pseudo with a valid signed bundle and stores public keys only', async () => {
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    const identity = createIdentity();
    const frame = buildRegisterFrame(identity, roomId, 'alice', nonce);

    connection.send(frame);

    expect(await connection.expect('registered')).toMatchObject({
      pseudo: 'alice',
      oneTimePrekeyCount: 2,
    });
    expect((await connection.expect('presence')).participants).toEqual([
      { pseudo: 'alice', online: true, role: 'member' },
    ]);
    expect(await queryRoom(roomId, 'SELECT * FROM participants')).toEqual([
      {
        pseudo: 'alice',
        identity_key: identity.publicKey,
        signed_prekey_id: 1,
        signed_prekey: frame.signedPrekey.publicKey,
        signed_prekey_signature: frame.signedPrekey.signature,
        role: 'member',
        registered_at: expect.any(Number) as number,
      },
    ]);
    expect(await countRows(roomId, 'one_time_prekeys')).toBe(2);
  });

  it('refuses a challenge signature made with another key', async () => {
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    const frame = buildRegisterFrame(createIdentity(), roomId, 'alice', nonce);

    connection.send({
      ...frame,
      challengeSignature: signChallenge(createIdentity(), roomId, 'alice', nonce),
    });

    expect(await connection.expectError()).toBe('INVALID_CHALLENGE_SIGNATURE');
    expect(await countRows(roomId, 'participants')).toBe(0);
  });

  it('refuses a challenge signature over another nonce, pseudo, room or raw nonce', async () => {
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    const identity = createIdentity();
    const frame = buildRegisterFrame(identity, roomId, 'alice', nonce);
    const otherNonce = encodeBase64Url(new Uint8Array(CHALLENGE_NONCE_BYTES).fill(1));
    const rawNonceSignature = encodeBase64Url(
      ed25519.sign(decodeBase64Url(nonce) ?? new Uint8Array(), identity.secretKey),
    );
    const wrongSignatures = [
      signChallenge(identity, roomId, 'alice', otherNonce),
      signChallenge(identity, roomId, 'bob', nonce),
      signChallenge(identity, createRoomId(), 'alice', nonce),
      rawNonceSignature,
    ];

    for (const challengeSignature of wrongSignatures) {
      connection.send({ ...frame, challengeSignature });

      expect(await connection.expectError()).toBe('INVALID_CHALLENGE_SIGNATURE');
    }
    expect(await countRows(roomId, 'participants')).toBe(0);

    // The connection stays open: the valid frame is still accepted.
    connection.send(frame);

    expect((await connection.expect('registered')).pseudo).toBe('alice');
  });

  it('refuses a signed prekey that the identity key did not sign', async () => {
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    const frame = buildRegisterFrame(createIdentity(), roomId, 'alice', nonce);
    const forged = encodeBase64Url(
      ed25519.sign(
        decodeBase64Url(frame.signedPrekey.publicKey) ?? new Uint8Array(),
        createIdentity().secretKey,
      ),
    );

    connection.send({ ...frame, signedPrekey: { ...frame.signedPrekey, signature: forged } });

    expect(await connection.expectError()).toBe('INVALID_PREKEY_SIGNATURE');
    expect(await countRows(roomId, 'participants')).toBe(0);
  });

  it('refuses a signed prekey swapped after signing', async () => {
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    const frame = buildRegisterFrame(createIdentity(), roomId, 'alice', nonce);

    connection.send({
      ...frame,
      signedPrekey: { ...frame.signedPrekey, publicKey: encodeBase64Url(createPrekey()) },
    });

    expect(await connection.expectError()).toBe('INVALID_PREKEY_SIGNATURE');
  });

  it('refuses a pseudo already bound to another key and replaces nothing', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const { connection: impostor, nonce } = await connect(roomId);

    impostor.send(buildRegisterFrame(createIdentity(), roomId, 'alice', nonce));

    expect(await impostor.expectError()).toBe('PSEUDO_TAKEN');
    expect(await queryRoom(roomId, 'SELECT identity_key, signed_prekey FROM participants')).toEqual(
      [
        {
          identity_key: alice.identity.publicKey,
          signed_prekey: alice.frame.signedPrekey.publicKey,
        },
      ],
    );
    expect(await countRows(roomId, 'one_time_prekeys')).toBe(2);

    // Alice's own connection is untouched.
    alice.connection.send({ type: 'hello', pseudo: 'alice' });

    expect(await alice.connection.expect('hello.ack')).toMatchObject({ registered: true });
  });

  it('refuses a fourth participant', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    await register(roomId, 'bob');
    await register(roomId, 'intruder');
    const { connection, nonce } = await connect(roomId);

    connection.send(buildRegisterFrame(createIdentity(), roomId, 'dave', nonce));

    expect(await connection.expectError()).toBe('ROOM_FULL');
    expect(await countRows(roomId, 'participants')).toBe(3);
  });

  it('refuses a second registration on an authenticated connection', async () => {
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    const identity = createIdentity();
    connection.send(buildRegisterFrame(identity, roomId, 'alice', nonce));
    await connection.expect('registered');
    await connection.expect('presence');

    connection.send(buildRegisterFrame(identity, roomId, 'alice', nonce));

    expect(await connection.expectError()).toBe('ALREADY_AUTHENTICATED');
  });

  it('writes nothing when a pseudo registers again with the bundle it already published', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 3);
    const stockBefore = await storedOneTimePrekeys(roomId, 'alice');
    const changesBefore = await rowsChanged(roomId);

    const again = await registerAgain(roomId, 'alice', alice.identity, {
      signedPrekey: alice.frame.signedPrekey,
      oneTimePrekeys: alice.frame.oneTimePrekeys,
    });

    expect(again.registered).toMatchObject({ pseudo: 'alice', oneTimePrekeyCount: 3 });
    expect(await rowsChanged(roomId)).toBe(changesBefore);
    expect(await storedOneTimePrekeys(roomId, 'alice')).toEqual(stockBefore);
    // The first connection gave way to the new one, as for any authentication.
    expect(await alice.connection.closed).toBe(CLOSE_CODE_SESSION_REPLACED);
  });

  it('only stores the one-time prekeys the stock lacks when a pseudo registers again', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 2);
    const stockBefore = await storedOneTimePrekeys(roomId, 'alice');
    const changesBefore = await rowsChanged(roomId);

    // Identifier 2 is in stock already, under another public key.
    const again = await registerAgain(roomId, 'alice', alice.identity, {
      signedPrekey: alice.frame.signedPrekey,
      oneTimePrekeys: createOneTimePrekeys(2, 3),
    });

    expect(again.registered.oneTimePrekeyCount).toBe(4);
    expect(await rowsChanged(roomId)).toBe(changesBefore + 2);
    expect(await storedOneTimePrekeys(roomId, 'alice')).toEqual([
      ...stockBefore,
      { key_id: 3, public_key: again.frame.oneTimePrekeys[1]?.publicKey },
      { key_id: 4, public_key: again.frame.oneTimePrekeys[2]?.publicKey },
    ]);
  });

  it('writes one row at most when a pseudo with a full stock registers again with new keys', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    const stockBefore = await storedOneTimePrekeys(roomId, 'alice');
    const changesBefore = await rowsChanged(roomId);

    // What cost about 400 rows when a registration replaced the stock: a
    // hundred keys under new identifiers, and a new signed prekey.
    const first = await registerAgain(roomId, 'alice', alice.identity, {
      oneTimePrekeys: createOneTimePrekeys(1_000, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT),
    });
    const second = await registerAgain(roomId, 'alice', alice.identity, {
      signedPrekey: first.frame.signedPrekey,
      oneTimePrekeys: createOneTimePrekeys(2_000, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT),
    });

    expect(first.registered.oneTimePrekeyCount).toBe(MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    expect(second.registered.oneTimePrekeyCount).toBe(MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    // One row for the first one's new signed prekey, none for the second.
    expect(await rowsChanged(roomId)).toBe(changesBefore + 1);
    expect(await storedOneTimePrekeys(roomId, 'alice')).toEqual(stockBefore);
  });

  it('fills the free room of the stock, in frame order, and leaves the rest out', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT - 2);

    const again = await registerAgain(roomId, 'alice', alice.identity, {
      signedPrekey: alice.frame.signedPrekey,
      oneTimePrekeys: createOneTimePrekeys(1_000, 5),
    });

    expect(again.registered.oneTimePrekeyCount).toBe(MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    const stock = await storedOneTimePrekeys(roomId, 'alice');
    expect(stock.slice(-3).map((row) => row.key_id)).toEqual([
      MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT - 2,
      1_000,
      1_001,
    ]);
  });

  it('serves the new signed prekey after a pseudo registered again with another one', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 1);
    const bob = await register(roomId, 'bob');
    const [before] = await queryRoom(
      roomId,
      'SELECT identity_key, registered_at FROM participants WHERE pseudo = ?',
      'alice',
    );

    const again = await registerAgain(roomId, 'alice', alice.identity, {});
    bob.connection.send({ type: 'bundle.request', pseudo: 'alice' });
    const { bundle } = await bob.connection.waitFor('bundle.response');

    expect(again.frame.signedPrekey).not.toEqual(alice.frame.signedPrekey);
    expect(bundle).toEqual({
      identityKey: alice.identity.publicKey,
      signedPrekey: again.frame.signedPrekey,
      oneTimePrekey: alice.frame.oneTimePrekeys[0],
    });
    // The identity key and the date of the first registration are kept.
    expect(
      await queryRoom(
        roomId,
        'SELECT identity_key, registered_at FROM participants WHERE pseudo = ?',
        'alice',
      ),
    ).toEqual([before]);
  });

  it('tells through "hello" whether a pseudo is registered', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    const { connection } = await connect(roomId);

    connection.send({ type: 'hello', pseudo: 'alice' });
    connection.send({ type: 'hello', pseudo: 'bob' });

    expect(await connection.expect('hello.ack')).toMatchObject({
      pseudo: 'alice',
      registered: true,
    });
    expect(await connection.expect('hello.ack')).toMatchObject({
      pseudo: 'bob',
      registered: false,
    });
  });
});

describe('reconnection', () => {
  it('authenticates the registered key and refuses any other', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    alice.connection.close();

    const returning = await reconnect(roomId, 'alice', alice.identity);

    expect(await returning.expect('authenticated')).toMatchObject({
      pseudo: 'alice',
      oneTimePrekeyCount: 2,
    });

    const impostor = await reconnect(roomId, 'alice', createIdentity());

    expect(await impostor.expectError()).toBe('INVALID_CHALLENGE_SIGNATURE');

    // Still unauthenticated: the impostor cannot act as alice.
    impostor.send({ type: 'bundle.request', pseudo: 'alice' });

    expect(await impostor.expectError()).toBe('NOT_AUTHENTICATED');
  });

  it('refuses a signature captured on another connection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const { connection } = await connect(roomId);

    connection.send({
      type: 'auth',
      pseudo: 'alice',
      challengeSignature: alice.frame.challengeSignature,
    });

    expect(await connection.expectError()).toBe('INVALID_CHALLENGE_SIGNATURE');
  });

  it('refuses a pseudo that is not registered', async () => {
    const roomId = createRoomId();

    const connection = await reconnect(roomId, 'ghost', createIdentity());

    expect(await connection.expectError()).toBe('UNKNOWN_PARTICIPANT');
  });

  it('closes the older connection of a pseudo that authenticates again', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    const newer = await reconnect(roomId, 'alice', alice.identity);
    await newer.expect('authenticated');

    expect(await alice.connection.expectError()).toBe('SESSION_REPLACED');
    expect(await alice.connection.closed).toBe(CLOSE_CODE_SESSION_REPLACED);
    expect((await newer.expect('presence')).participants).toEqual([
      { pseudo: 'alice', online: true, role: 'member' },
    ]);
  });

  it('keeps a connection authenticated across an eviction of the object', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    await evictDurableObject(env.ROOM_RELAY.getByName(roomId));
    alice.connection.send({ type: 'bundle.request', pseudo: 'alice' });

    expect((await alice.connection.expect('bundle.response')).bundle?.identityKey).toBe(
      alice.identity.publicKey,
    );
  });
});

describe('presence', () => {
  it('announces arrivals and departures to the connected participants', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');

    expect((await alice.connection.expect('presence')).participants).toEqual([
      { pseudo: 'alice', online: true, role: 'member' },
      { pseudo: 'bob', online: true, role: 'member' },
    ]);

    bob.connection.close();

    expect((await alice.connection.expect('presence')).participants).toEqual([
      { pseudo: 'alice', online: true, role: 'member' },
      { pseudo: 'bob', online: false, role: 'member' },
    ]);
  });

  it('does not send presence to a connection that is not authenticated', async () => {
    const roomId = createRoomId();
    const { connection: observer } = await connect(roomId);
    await register(roomId, 'alice');

    observer.send({ type: 'hello', pseudo: 'nobody' });

    // The very next frame is the answer: no presence was sent in between.
    expect((await observer.next()).type).toBe('hello.ack');
  });
});

describe('prekey bundles', () => {
  it('serves the bundle, consumes one one-time prekey, then serves it without', async () => {
    const roomId = createRoomId();
    const bob = await register(roomId, 'bob', 1);
    const alice = await register(roomId, 'alice');

    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });

    expect(await alice.connection.expect('bundle.response')).toEqual({
      type: 'bundle.response',
      pseudo: 'bob',
      bundle: {
        identityKey: bob.identity.publicKey,
        signedPrekey: bob.frame.signedPrekey,
        oneTimePrekey: bob.frame.oneTimePrekeys[0],
      },
    });
    expect(
      await queryRoom(
        roomId,
        "SELECT COUNT(*) AS total FROM one_time_prekeys WHERE pseudo = 'bob'",
      ),
    ).toEqual([{ total: 0 }]);

    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });

    expect(await alice.connection.expect('bundle.response')).toEqual({
      type: 'bundle.response',
      pseudo: 'bob',
      bundle: {
        identityKey: bob.identity.publicKey,
        signedPrekey: bob.frame.signedPrekey,
        oneTimePrekey: null,
      },
    });
  });

  it('serves one-time prekeys oldest first, each one once', async () => {
    const roomId = createRoomId();
    const bob = await register(roomId, 'bob', 2);
    const alice = await register(roomId, 'alice');

    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });
    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });
    const first = await alice.connection.expect('bundle.response');
    const second = await alice.connection.expect('bundle.response');

    expect([first.bundle?.oneTimePrekey, second.bundle?.oneTimePrekey]).toEqual(
      bob.frame.oneTimePrekeys,
    );
  });

  it('signals an unknown pseudo with a null bundle', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    alice.connection.send({ type: 'bundle.request', pseudo: 'carol' });

    expect(await alice.connection.expect('bundle.response')).toEqual({
      type: 'bundle.response',
      pseudo: 'carol',
      bundle: null,
    });
  });

  it('replenishes one-time prekeys up to the per-participant cap', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 2);
    const batch = (firstId: number, length: number) =>
      Array.from({ length }, (_, index) => ({
        id: firstId + index,
        publicKey: encodeBase64Url(createPrekey()),
      }));

    alice.connection.send({ type: 'prekeys.add', oneTimePrekeys: batch(10, 3) });

    expect(await alice.connection.expect('prekeys.added')).toMatchObject({ oneTimePrekeyCount: 5 });

    alice.connection.send({
      type: 'prekeys.add',
      oneTimePrekeys: batch(100, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT - 4),
    });

    expect(await alice.connection.expectError()).toBe('PREKEY_LIMIT');
    expect(await countRows(roomId, 'one_time_prekeys')).toBe(5);
  });
});

describe('envelopes', () => {
  it('delivers an envelope at once to a connected recipient', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    const before = Date.now();

    alice.connection.send(envelopeTo('bob', 'msg-1', 'aGVhZGVyK2NpcGhlcnRleHQ'));

    const accepted = await alice.connection.waitFor('envelope.accepted');
    expect(accepted).toMatchObject({ clientId: 'msg-1', duplicate: false });
    const delivered = await bob.connection.expect('envelope.deliver');
    expect(delivered).toMatchObject({
      id: accepted.id,
      sender: 'alice',
      payload: 'aGVhZGVyK2NpcGhlcnRleHQ',
    });
    expect(delivered.receivedAt).toBeGreaterThanOrEqual(before);
    expect(delivered.receivedAt).toBeLessThanOrEqual(Date.now());
    // Kept until the recipient acknowledges it.
    expect(await countRows(roomId, 'envelopes')).toBe(1);
  });

  it('queues envelopes for an offline recipient and delivers them in order on reconnection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    await alice.connection.expect('presence');
    bob.connection.close();
    await alice.connection.expect('presence');

    alice.connection.send(envelopeTo('bob', 'msg-1', 'Zmlyc3Q'));
    alice.connection.send(envelopeTo('bob', 'msg-2', 'c2Vjb25k'));
    const first = await alice.connection.expect('envelope.accepted');
    const second = await alice.connection.expect('envelope.accepted');

    expect(await countRows(roomId, 'envelopes')).toBe(2);

    const returning = await reconnect(roomId, 'bob', bob.identity);
    await returning.expect('authenticated');

    expect(await returning.expect('envelope.deliver')).toMatchObject({
      id: first.id,
      sender: 'alice',
      payload: 'Zmlyc3Q',
    });
    expect(await returning.expect('envelope.deliver')).toMatchObject({
      id: second.id,
      payload: 'c2Vjb25k',
    });
    expect((await returning.expect('presence')).participants).toContainEqual({
      pseudo: 'bob',
      online: true,
      role: 'member',
    });
  });

  it('deletes an envelope when its recipient acknowledges it, and only then', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    const { id } = await bob.connection.expect('envelope.deliver');

    // The sender cannot delete it.
    alice.connection.send({ type: 'envelope.ack', id });
    alice.connection.send({ type: 'hello', pseudo: 'alice' });
    await alice.connection.waitFor('hello.ack');

    expect(await countRows(roomId, 'envelopes')).toBe(1);

    bob.connection.send({ type: 'envelope.ack', id });
    bob.connection.send({ type: 'hello', pseudo: 'bob' });

    expect((await bob.connection.next()).type).toBe('hello.ack');
    expect(await countRows(roomId, 'envelopes')).toBe(0);
  });

  it('accepts a repeated or unknown acknowledgement without any effect', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    const { id } = await bob.connection.expect('envelope.deliver');

    bob.connection.send({ type: 'envelope.ack', id });
    bob.connection.send({ type: 'envelope.ack', id });
    bob.connection.send({ type: 'envelope.ack', id: crypto.randomUUID() });
    bob.connection.send({ type: 'hello', pseudo: 'bob' });

    // No error frame was sent before the answer to "hello".
    expect((await bob.connection.next()).type).toBe('hello.ack');
    expect(await countRows(roomId, 'envelopes')).toBe(0);
  });

  it('does not deliver an acknowledged envelope again on a later reconnection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    alice.connection.send(envelopeTo('bob', 'msg-2'));
    const first = await bob.connection.expect('envelope.deliver');
    const second = await bob.connection.expect('envelope.deliver');
    bob.connection.send({ type: 'envelope.ack', id: first.id });

    const returning = await reconnect(roomId, 'bob', bob.identity);
    await returning.expect('authenticated');

    // Only the unacknowledged envelope is delivered again.
    expect((await returning.expect('envelope.deliver')).id).toBe(second.id);
    expect((await returning.next()).type).toBe('presence');
  });

  it('stores a resend as a new envelope once the first one was acknowledged', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    const first = await alice.connection.waitFor('envelope.accepted');
    const delivered = await bob.connection.waitFor('envelope.deliver');
    bob.connection.send({ type: 'envelope.ack', id: delivered.id });
    bob.connection.send({ type: 'hello', pseudo: 'bob' });
    await bob.connection.waitFor('hello.ack');
    expect(await countRows(roomId, 'envelopes')).toBe(0);

    alice.connection.send(envelopeTo('bob', 'msg-1'));
    const second = await alice.connection.waitFor('envelope.accepted');

    // The relay keeps no trace of a delivered envelope, not even its
    // identifier: discarding this copy is up to the recipient.
    expect(second.duplicate).toBe(false);
    expect(second.id).not.toBe(first.id);
    expect((await bob.connection.waitFor('envelope.deliver')).id).toBe(second.id);
    expect(await countRows(roomId, 'envelopes')).toBe(1);
  });

  it('stores and delivers a resent client identifier only once while the envelope waits', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');

    alice.connection.send(envelopeTo('bob', 'msg-1'));
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    const first = await alice.connection.waitFor('envelope.accepted');
    const second = await alice.connection.expect('envelope.accepted');

    expect(first.duplicate).toBe(false);
    expect(second).toEqual({ ...first, duplicate: true });
    expect(await countRows(roomId, 'envelopes')).toBe(1);

    await bob.connection.expect('envelope.deliver');
    bob.connection.send({ type: 'hello', pseudo: 'bob' });

    // No second delivery before the answer to "hello".
    expect((await bob.connection.next()).type).toBe('hello.ack');
  });

  it('keeps the client identifiers of two senders apart', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');

    alice.connection.send(envelopeTo('bob', 'msg-1'));
    bob.connection.send(envelopeTo('alice', 'msg-1'));
    await alice.connection.waitFor('envelope.accepted');
    await bob.connection.waitFor('envelope.accepted');

    expect(await countRows(roomId, 'envelopes')).toBe(2);
  });

  it('refuses an envelope for a pseudo that is not registered', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    alice.connection.send(envelopeTo('ghost', 'msg-1'));

    expect(await alice.connection.expect('error')).toMatchObject({
      code: 'UNKNOWN_PARTICIPANT',
      clientId: 'msg-1',
    });
    expect(await countRows(roomId, 'envelopes')).toBe(0);
  });

  it('refuses a new envelope when the room queue is full', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await register(roomId, 'bob');
    await runInDurableObject(env.ROOM_RELAY.getByName(roomId), (_relay: RoomRelay, state) => {
      for (let index = 0; index < MAX_PENDING_ENVELOPES_PER_ROOM; index += 1) {
        state.storage.sql.exec(
          `INSERT INTO envelopes (id, sender, recipient, client_id, payload, received_at)
           VALUES (?, 'bob', 'alice', ?, 'AAAA', 0)`,
          crypto.randomUUID(),
          `seed-${String(index)}`,
        );
      }
    });

    alice.connection.send(envelopeTo('bob', 'msg-1'));

    expect(await alice.connection.waitFor('error')).toMatchObject({
      code: 'QUEUE_FULL',
      clientId: 'msg-1',
    });
    expect(await countRows(roomId, 'envelopes')).toBe(MAX_PENDING_ENVELOPES_PER_ROOM);
  });
});

describe('invalid frames', () => {
  it('refuses malformed input with INVALID_FRAME and keeps the connection open', async () => {
    const roomId = createRoomId();
    const { connection } = await connect(roomId);
    const invalidMessages: (string | ArrayBuffer)[] = [
      '{not json',
      JSON.stringify({ type: 'server.dump' }),
      JSON.stringify({ type: 'hello' }),
      JSON.stringify({ type: 'hello', pseudo: 'alice', extra: true }),
      JSON.stringify(['hello']),
      new Uint8Array([1, 2, 3]).buffer,
    ];

    for (const message of invalidMessages) {
      connection.sendRaw(message);

      expect(await connection.expectError()).toBe('INVALID_FRAME');
    }

    connection.send({ type: 'hello', pseudo: 'alice' });

    expect((await connection.next()).type).toBe('hello.ack');
  });

  it('refuses a frame over the size limit, in characters or in UTF-8 bytes', async () => {
    const { connection } = await connect(createRoomId());

    connection.sendRaw('x'.repeat(MAX_FRAME_BYTES + 1));

    expect(await connection.expectError()).toBe('FRAME_TOO_LARGE');

    // Fewer characters than the limit, more bytes once encoded.
    connection.sendRaw(JSON.stringify({ type: 'hello', pseudo: 'é'.repeat(MAX_FRAME_BYTES / 2) }));

    expect(await connection.expectError()).toBe('FRAME_TOO_LARGE');
  });

  it('accepts a frame of exactly the size limit', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const overhead = JSON.stringify(envelopeTo('alice', 'msg-1', '')).length;
    const frame = envelopeTo('alice', 'msg-1', 'A'.repeat(MAX_FRAME_BYTES - overhead));

    expect(JSON.stringify(frame)).toHaveLength(MAX_FRAME_BYTES);

    alice.connection.send(frame);

    expect((await alice.connection.next()).type).toBe('envelope.accepted');
  });

  it('refuses every frame but hello, register and auth before authentication', async () => {
    const roomId = createRoomId();
    await register(roomId, 'alice');
    const { connection } = await connect(roomId);
    const frames: ClientFrame[] = [
      {
        type: 'prekeys.add',
        oneTimePrekeys: [{ id: 9, publicKey: encodeBase64Url(createPrekey()) }],
      },
      { type: 'bundle.request', pseudo: 'alice' },
      envelopeTo('alice', 'msg-1'),
      { type: 'envelope.ack', id: crypto.randomUUID() },
    ];

    for (const frame of frames) {
      connection.send(frame);

      expect(await connection.expectError()).toBe('NOT_AUTHENTICATED');
    }
    expect(await countRows(roomId, 'envelopes')).toBe(0);
    expect(await countRows(roomId, 'one_time_prekeys')).toBe(2);
  });
});

describe('limits', () => {
  it('refuses frames beyond the rate limit of a connection', async () => {
    const { connection } = await connect(createRoomId());

    for (let index = 0; index < RATE_LIMIT_MAX_FRAMES + 2; index += 1) {
      connection.send({ type: 'hello', pseudo: 'alice' });
    }

    for (let index = 0; index < RATE_LIMIT_MAX_FRAMES; index += 1) {
      expect((await connection.next()).type).toBe('hello.ack');
    }
    expect(await connection.expectError()).toBe('RATE_LIMITED');
    expect(await connection.expectError()).toBe('RATE_LIMITED');
  });

  it('counts the rate limit per connection', async () => {
    const roomId = createRoomId();
    const { connection: flooding } = await connect(roomId);
    const { connection: other } = await connect(roomId);

    for (let index = 0; index < RATE_LIMIT_MAX_FRAMES + 1; index += 1) {
      flooding.send({ type: 'hello', pseudo: 'alice' });
    }
    await flooding.waitFor('error');
    other.send({ type: 'hello', pseudo: 'alice' });

    expect((await other.next()).type).toBe('hello.ack');
  });

  it('refuses a connection beyond the per-room maximum with 429', async () => {
    const roomId = createRoomId();
    for (let index = 0; index < MAX_CONNECTIONS_PER_ROOM; index += 1) {
      await connect(roomId);
    }

    const response = await upgrade(roomId);

    expect(response.status).toBe(429);
    expect(response.webSocket).toBeNull();
    // Refused for the number of open connections, not for their rate.
    expect(response.headers.has('retry-after')).toBe(false);
    expect(await response.text()).toBe('Too many connections on this room');
  });

  it('turns away the connections that follow one another too fast, with a close code and no challenge', async () => {
    const roomId = createRoomId();
    await useUpNewConnections(roomId);
    const changesBefore = await rowsChanged(roomId);

    const outcomes = [await firstOutcome(roomId), await firstOutcome(roomId)];

    expect(outcomes).toEqual([CLOSE_CODE_ROOM_BUSY, CLOSE_CODE_ROOM_BUSY]);
    // A connection turned away costs no row.
    expect(await rowsChanged(roomId)).toBe(changesBefore);
  });

  it('accepts new connections again once the window has passed, and not before', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    await useUpNewConnections(roomId);
    const clock = vi.spyOn(Date, 'now');

    // The window opened with the first connection, at `startedAt` or later.
    clock.mockReturnValue(startedAt + NEW_CONNECTION_WINDOW_MS - 1);
    const early = await firstOutcome(roomId);
    clock.mockReturnValue(Date.now() + NEW_CONNECTION_WINDOW_MS + 1);
    const late = await firstOutcome(roomId);

    expect(early).toBe(CLOSE_CODE_ROOM_BUSY);
    expect(late).toBe('challenge');
  });

  it('counts new connections per room', async () => {
    const busyRoom = createRoomId();
    await useUpNewConnections(busyRoom);

    expect(await firstOutcome(createRoomId())).toBe('challenge');
    expect(await firstOutcome(busyRoom)).toBe(CLOSE_CODE_ROOM_BUSY);
  });

  it('does not count a connection it turned away among the open ones', async () => {
    const roomId = createRoomId();
    await useUpNewConnections(roomId);
    for (let index = 0; index < MAX_CONNECTIONS_PER_ROOM; index += 1) {
      await firstOutcome(roomId);
    }

    const openSockets = await runInDurableObject(
      env.ROOM_RELAY.getByName(roomId),
      (_relay: RoomRelay, state) => state.getWebSockets().length,
    );

    expect(openSockets).toBe(0);
  });

  it('lets three participants join, lose their connection and come back within one window', async () => {
    const roomId = createRoomId();
    const participants = [];
    for (const pseudo of ['alice', 'bob', 'carol']) {
      participants.push({ pseudo, ...(await register(roomId, pseudo)) });
    }
    for (const { connection } of participants) {
      connection.close();
    }

    const confirmations = [];
    for (const { pseudo, identity } of participants) {
      const connection = await reconnect(roomId, pseudo, identity);
      confirmations.push((await connection.expect('authenticated')).pseudo);
    }

    expect(confirmations).toEqual(['alice', 'bob', 'carol']);
  });

  it('keeps the count of new connections in memory only: it starts over when the object is evicted', async () => {
    const roomId = createRoomId();
    // One connection stays open; each new one replaces the previous, which
    // the relay closes itself, so the object can be evicted afterwards.
    const alice = await register(roomId, 'alice');
    for (let index = 1; index < MAX_NEW_CONNECTIONS_PER_WINDOW; index += 1) {
      const connection = await reconnect(roomId, 'alice', alice.identity);
      await connection.expect('authenticated');
    }
    expect(await firstOutcome(roomId)).toBe(CLOSE_CODE_ROOM_BUSY);

    await evictDurableObject(env.ROOM_RELAY.getByName(roomId));
    const { connection } = await connect(roomId);
    connection.send({ type: 'hello', pseudo: 'alice' });

    expect((await connection.expect('hello.ack')).registered).toBe(true);
  });
});

describe('purge', () => {
  it('arms the purge alarm 24 hours after the first connection of a room', async () => {
    const roomId = createRoomId();
    const before = Date.now();

    await connect(roomId);

    const alarm = await runInDurableObject(
      env.ROOM_RELAY.getByName(roomId),
      (_relay: RoomRelay, state) => state.storage.getAlarm(),
    );
    expect(Number(alarm)).toBeGreaterThanOrEqual(before + ROOM_INACTIVITY_TTL_MS);
    expect(Number(alarm)).toBeLessThanOrEqual(Date.now() + ROOM_INACTIVITY_TTL_MS);
  });

  it('pushes the alarm back when a frame of an authenticated connection arrives', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const alice = await register(roomId, 'alice');
    // A woken object has no memory of its last write: the next frame records
    // activity again.
    await evictDurableObject(stub);
    const soon = Date.now() + 60_000;
    await runInDurableObject(stub, (_relay: RoomRelay, state) => state.storage.setAlarm(soon));

    const before = Date.now();
    alice.connection.send({ type: 'hello', pseudo: 'alice' });
    await alice.connection.expect('hello.ack');

    const alarm = await runInDurableObject(stub, (_relay: RoomRelay, state) =>
      state.storage.getAlarm(),
    );
    expect(Number(alarm)).toBeGreaterThanOrEqual(before + ROOM_INACTIVITY_TTL_MS);
    expect(await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta')).toEqual([
      { last_activity_at: expect.any(Number) as number },
    ]);
  });

  it('purges the whole room when the alarm fires after 24 hours of inactivity', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    bob.connection.close();
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    await alice.connection.waitFor('envelope.accepted');
    await queryRoom(
      roomId,
      'UPDATE room_meta SET last_activity_at = last_activity_at - ?',
      ROOM_INACTIVITY_TTL_MS,
    );

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await alice.connection.waitFor('error')).toMatchObject({ code: 'ROOM_EXPIRED' });
    expect(await alice.connection.closed).toBe(CLOSE_CODE_ROOM_EXPIRED);
    const remaining = await runInDurableObject(stub, async (_relay: RoomRelay, state) => ({
      tables: state.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'",
        )
        .toArray(),
      alarm: await state.storage.getAlarm(),
    }));
    expect(remaining).toEqual({ tables: [], alarm: null });

    // The room identifier can be used again, from scratch.
    const newcomer = await register(roomId, 'alice');
    newcomer.connection.send({ type: 'bundle.request', pseudo: 'bob' });

    expect((await newcomer.connection.expect('bundle.response')).bundle).toBeNull();
    expect(await countRows(roomId, 'envelopes')).toBe(0);
  });

  it('re-arms the alarm instead of purging when the room was active recently', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    await register(roomId, 'alice');
    const [meta] = await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta');

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await countRows(roomId, 'participants')).toBe(1);
    const alarm = await runInDurableObject(stub, (_relay: RoomRelay, state) =>
      state.storage.getAlarm(),
    );
    expect(alarm).toBe(Number(meta?.last_activity_at) + ROOM_INACTIVITY_TTL_MS);
  });

  it('purges a room whose deadline has passed when a connection arrives, although no alarm ran', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    bob.connection.close();
    alice.connection.send(envelopeTo('bob', 'msg-1'));
    await alice.connection.waitFor('envelope.accepted');
    // Exactly at the deadline, at the latest: activity was recorded at
    // `startedAt` or later.
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + ROOM_INACTIVITY_TTL_MS + 1_000);

    const { connection: newcomer } = await connect(roomId);

    // Those who were there are told as by the alarm.
    expect(await alice.connection.waitFor('error')).toMatchObject({ code: 'ROOM_EXPIRED' });
    expect(await alice.connection.closed).toBe(CLOSE_CODE_ROOM_EXPIRED);
    // The newcomer finds the room it would have found after the alarm: empty.
    newcomer.send({ type: 'hello', pseudo: 'alice' });
    expect((await newcomer.expect('hello.ack')).registered).toBe(false);
    expect(await countRows(roomId, 'participants')).toBe(0);
    expect(await countRows(roomId, 'one_time_prekeys')).toBe(0);
    expect(await countRows(roomId, 'envelopes')).toBe(0);
    expect(await queryRoom(roomId, 'SELECT created_at, last_activity_at FROM room_meta')).toEqual([
      { created_at: Date.now(), last_activity_at: Date.now() },
    ]);
  });

  it('purges such a room as well after the object lost its memory', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const alice = await register(roomId, 'alice');
    alice.connection.close();
    await queryRoom(
      roomId,
      'UPDATE room_meta SET last_activity_at = last_activity_at - ?',
      ROOM_INACTIVITY_TTL_MS,
    );
    // The deadline is read from the room row by the instance that wakes up.
    await evictDurableObject(stub);

    const { connection: newcomer } = await connect(roomId);
    newcomer.send({ type: 'hello', pseudo: 'alice' });

    expect((await newcomer.expect('hello.ack')).registered).toBe(false);
    expect(await countRows(roomId, 'participants')).toBe(0);
  });

  it('purges a room whose deadline has passed when a frame arrives, and does not handle the frame', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    const { connection: stranger } = await connect(roomId);
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + ROOM_INACTIVITY_TTL_MS + 1_000);

    alice.connection.send({ type: 'bundle.request', pseudo: 'alice' });

    // The very next frame is the refusal: no bundle was served.
    expect(await alice.connection.expectError()).toBe('ROOM_EXPIRED');
    expect(await alice.connection.closed).toBe(CLOSE_CODE_ROOM_EXPIRED);
    expect(await stranger.closed).toBe(CLOSE_CODE_ROOM_EXPIRED);
    expect(await listTables(roomId)).toEqual([]);
  });

  it("treats a frame of a socket it closed for the purge as nobody's, should the runtime still deliver one", async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    alice.connection.send({ type: 'serverview.subscribe' });
    await alice.connection.waitFor('serverview.snapshot');
    const reopenedAt = startedAt + ROOM_INACTIVITY_TTL_MS + 1_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(reopenedAt);

    const late = await runInDurableObject(stub, async (relay: RoomRelay, state) => {
      const [socket] = state.getWebSockets();
      if (socket === undefined) {
        throw new Error('The room has no socket');
      }
      // A newcomer arrives: the expired room is purged, then opened again.
      const response = await relay.fetch(
        new Request(`${ORIGIN}/ws/${roomId}`, { headers: { Upgrade: 'websocket' } }),
      );
      response.webSocket?.accept();
      // Later, long enough for a participant's frame to be written as
      // activity, a frame of the purged socket is handed to the relay.
      clock.mockReturnValue(reopenedAt + 10 * 60_000);
      await relay.webSocketMessage(socket, JSON.stringify({ type: 'serverview.subscribe' }));
      const attachment: unknown = socket.deserializeAttachment();
      response.webSocket?.close(1000, 'Test done');
      return attachment;
    });

    expect(await alice.connection.closed).toBe(CLOSE_CODE_ROOM_EXPIRED);
    // Neither a participant nor a subscriber of the room that was opened again.
    expect(late).toMatchObject({ pseudo: null, serverViewSeq: null });
    expect(await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta')).toEqual([
      { last_activity_at: reopenedAt },
    ]);
    expect(await countRows(roomId, 'participants')).toBe(0);
  });

  it('schedules the alarm again when the purge fails, then purges once it works', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    await register(roomId, 'alice');
    await queryRoom(
      roomId,
      'UPDATE room_meta SET last_activity_at = last_activity_at - ?',
      ROOM_INACTIVITY_TTL_MS,
    );
    await breakRelay(
      roomId,
      'purge',
      'Exceeded allowed rows written in Durable Objects free tier.',
    );
    const before = Date.now();

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    // Nothing was deleted, and the alarm is not lost: it comes back later.
    expect(await countRows(roomId, 'participants')).toBe(1);
    const retryAt = await runInDurableObject(stub, (_relay: RoomRelay, state) =>
      state.storage.getAlarm(),
    );
    expect(Number(retryAt)).toBeGreaterThanOrEqual(before + ALARM_RETRY_DELAY_MS);
    expect(Number(retryAt)).toBeLessThanOrEqual(Date.now() + ALARM_RETRY_DELAY_MS);

    await repairRelay(roomId, 'purge');
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await listTables(roomId)).toEqual([]);
    expect(
      await runInDurableObject(stub, (_relay: RoomRelay, state) => state.storage.getAlarm()),
    ).toBeNull();
  });

  it('serves nothing of an expired room it cannot purge, and purges it at the next entry', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    alice.connection.close();
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + ROOM_INACTIVITY_TTL_MS + 1_000);
    await breakRelay(roomId, 'purge', 'database or disk is full: SQLITE_FULL');

    const refused = await upgrade(roomId);

    expect(refused.status).toBe(503);
    expect(refused.webSocket).toBeNull();
    expect(await refused.json()).toEqual({ status: 'unavailable' });
    expect(await countRows(roomId, 'participants')).toBe(1);

    await repairRelay(roomId, 'purge');
    const { connection: newcomer } = await connect(roomId);
    newcomer.send({ type: 'hello', pseudo: 'alice' });

    expect((await newcomer.expect('hello.ack')).registered).toBe(false);
  });
});

describe('unauthenticated connections', () => {
  /** Timers and clock the relay reads, faked so a test moves them by hand. */
  const RELAY_CLOCK = { toFake: ['setTimeout', 'clearTimeout', 'Date'] } satisfies Parameters<
    typeof vi.useFakeTimers
  >[0];

  /**
   * Lets time pass for the relay of a room. The faked timers are fired inside
   * the object, as the runtime fires them: a timer fired from the test could
   * not act on the sockets of the object.
   *
   * @param roomId - Room whose relay holds the timers.
   * @param durationMs - Time to add, in milliseconds.
   */
  async function advanceRelayClock(roomId: string, durationMs: number): Promise<void> {
    await runInDurableObject(env.ROOM_RELAY.getByName(roomId), () => {
      vi.advanceTimersByTime(durationMs);
    });
  }

  it('closes a connection that has not authenticated in time, whatever it sent, and not before', async () => {
    vi.useFakeTimers(RELAY_CLOCK);
    const roomId = createRoomId();
    const { connection } = await connect(roomId);

    await advanceRelayClock(roomId, UNAUTHENTICATED_CONNECTION_TTL_MS - 1);
    connection.send({ type: 'hello', pseudo: 'alice' });
    // Still served, and a frame that authenticates nobody buys no time.
    expect((await connection.expect('hello.ack')).registered).toBe(false);
    await advanceRelayClock(roomId, 1);

    expect(await connection.closed).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
  });

  it('leaves the authenticated connections of the room open', async () => {
    vi.useFakeTimers(RELAY_CLOCK);
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const { connection: stranger } = await connect(roomId);

    await advanceRelayClock(roomId, UNAUTHENTICATED_CONNECTION_TTL_MS);

    expect(await stranger.closed).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
    alice.connection.send({ type: 'hello', pseudo: 'alice' });
    expect((await alice.connection.waitFor('hello.ack')).registered).toBe(true);
  });

  it('gives each connection its own delay', async () => {
    vi.useFakeTimers(RELAY_CLOCK);
    const roomId = createRoomId();
    const { connection: first } = await connect(roomId);
    await advanceRelayClock(roomId, UNAUTHENTICATED_CONNECTION_TTL_MS / 2);
    const { connection: second } = await connect(roomId);

    await advanceRelayClock(roomId, UNAUTHENTICATED_CONNECTION_TTL_MS / 2);
    expect(await first.closed).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
    second.send({ type: 'hello', pseudo: 'alice' });
    expect((await second.expect('hello.ack')).registered).toBe(false);

    await advanceRelayClock(roomId, UNAUTHENTICATED_CONNECTION_TTL_MS / 2);
    expect(await second.closed).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
  });

  it('stops its timer once the connection has authenticated, so an idle room can sleep', async () => {
    vi.useFakeTimers(RELAY_CLOCK);
    const roomId = createRoomId();
    const { connection, nonce } = await connect(roomId);
    expect(vi.getTimerCount()).toBe(1);

    connection.send(buildRegisterFrame(createIdentity(), roomId, 'alice', nonce));
    await connection.expect('registered');

    expect(vi.getTimerCount()).toBe(0);
    await advanceRelayClock(roomId, UNAUTHENTICATED_CONNECTION_TTL_MS);
    connection.send({ type: 'hello', pseudo: 'alice' });
    expect((await connection.waitFor('hello.ack')).registered).toBe(true);
  });

  it('stops its timer once the connection is gone', async () => {
    vi.useFakeTimers(RELAY_CLOCK);
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const { connection } = await connect(roomId);

    connection.close();
    // Each call is handled after the events the object already received.
    let listed = 1;
    for (let attempt = 0; listed > 0 && attempt < 50; attempt += 1) {
      listed = await runInDurableObject(
        stub,
        (_relay: RoomRelay, state) => state.getWebSockets().length,
      );
    }

    expect(listed).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('frees the places such connections hold when a newcomer arrives, also when no timer ran', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    const idle: RelayConnection[] = [];
    for (let index = 1; index < MAX_CONNECTIONS_PER_ROOM; index += 1) {
      idle.push((await connect(roomId)).connection);
    }
    expect((await upgrade(roomId)).status).toBe(429);
    // The relay's clock passes the delay; its timer, a real one, has not fired.
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + UNAUTHENTICATED_CONNECTION_TTL_MS + 1_000);

    const { nonce } = await connect(roomId);

    expect(nonce).not.toBe('');
    for (const connection of idle) {
      expect(await closeCodeOf(connection)).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
    }
    alice.connection.send({ type: 'hello', pseudo: 'alice' });
    expect((await alice.connection.waitFor('hello.ack')).registered).toBe(true);
  });

  it('never lets a connection that proved no identity push the purge back', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    const [before] = await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta');
    const alarmBefore = await runInDurableObject(stub, (_relay: RoomRelay, state) =>
      state.storage.getAlarm(),
    );
    // Long enough after the last write for any activity to be written again.
    const later = startedAt + 10 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);

    const { connection: stranger, nonce } = await connect(roomId);
    stranger.send({ type: 'hello', pseudo: 'alice' });
    await stranger.expect('hello.ack');
    stranger.send({
      type: 'auth',
      pseudo: 'alice',
      challengeSignature: signChallenge(createIdentity(), roomId, 'alice', nonce),
    });
    expect(await stranger.expectError()).toBe('INVALID_CHALLENGE_SIGNATURE');
    stranger.send({ type: 'bundle.request', pseudo: 'alice' });
    expect(await stranger.expectError()).toBe('NOT_AUTHENTICATED');

    expect(await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta')).toEqual([before]);
    expect(
      await runInDurableObject(stub, (_relay: RoomRelay, state) => state.storage.getAlarm()),
    ).toBe(alarmBefore);

    // The same instant does count for a participant that proved who it is.
    alice.connection.send({ type: 'hello', pseudo: 'alice' });
    await alice.connection.waitFor('hello.ack');

    expect(await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta')).toEqual([
      { last_activity_at: later },
    ]);
    expect(
      await runInDurableObject(stub, (_relay: RoomRelay, state) => state.storage.getAlarm()),
    ).toBe(later + ROOM_INACTIVITY_TTL_MS);
  });

  it('records activity when a connection authenticates', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    alice.connection.close();
    const later = startedAt + 10 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);

    const connection = await reconnect(roomId, 'alice', alice.identity);
    await connection.expect('authenticated');
    await connection.expect('presence');

    expect(await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta')).toEqual([
      { last_activity_at: later },
    ]);
  });

  it('closes a connection whose delay has passed when it sends a frame, even one that would authenticate it', async () => {
    const roomId = createRoomId();
    const startedAt = Date.now();
    const alice = await register(roomId, 'alice');
    alice.connection.close();
    const [before] = await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta');
    const { connection, nonce } = await connect(roomId);
    // The relay's clock passes the delay, and far enough for an
    // authentication to be written as activity; its timer has not fired.
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + 10 * 60_000);

    connection.send({
      type: 'auth',
      pseudo: 'alice',
      challengeSignature: signChallenge(alice.identity, roomId, 'alice', nonce),
    });
    const outcome = await Promise.race([
      connection.next().then(
        (frame) => frame.type,
        () => 'no frame',
      ),
      connection.closed,
    ]);

    // Closed without an answer: the valid signature came too late.
    expect(outcome).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
    expect(await queryRoom(roomId, 'SELECT last_activity_at FROM room_meta')).toEqual([before]);
  });

  it('purges a room on time whatever unauthenticated connections came and sent', async () => {
    const roomId = createRoomId();
    const stub = env.ROOM_RELAY.getByName(roomId);
    const startedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    const { connection: first } = await connect(roomId);
    first.send({ type: 'hello', pseudo: 'alice' });
    await first.expect('hello.ack');

    // An hour before the deadline, another one arrives and talks.
    clock.mockReturnValue(startedAt + ROOM_INACTIVITY_TTL_MS - 60 * 60_000);
    const { connection: second } = await connect(roomId);
    second.send({ type: 'hello', pseudo: 'alice' });
    await second.expect('hello.ack');
    clock.mockReturnValue(startedAt + ROOM_INACTIVITY_TTL_MS);

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await closeCodeOf(first)).toBe(CLOSE_CODE_AUTHENTICATION_TIMEOUT);
    expect(await second.expectError()).toBe('ROOM_EXPIRED');
    expect(await second.closed).toBe(CLOSE_CODE_ROOM_EXPIRED);
    expect(await listTables(roomId)).toEqual([]);
  });
});

describe('logs', () => {
  it('never writes a payload, a key or a pseudo to the logs', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
        lines.push(parts.map(String).join(' '));
      });
    }
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice-secret-pseudo');
    const payload = 'cGF5bG9hZC10aGF0LW11c3Qtbm90LWxlYWs';

    alice.connection.send(envelopeTo('alice-secret-pseudo', 'msg-1', payload));
    await alice.connection.waitFor('envelope.deliver');
    alice.connection.send(envelopeTo('ghost-pseudo', 'msg-2', payload));
    await alice.connection.waitFor('error');
    alice.connection.sendRaw(`{"type":"hello","pseudo":"${payload}`);
    await alice.connection.waitFor('error');

    const output = lines.join('\n');
    // The rejections above were logged, so the spies do observe the relay.
    expect(output).toContain('UNKNOWN_PARTICIPANT');
    expect(output).toContain('INVALID_FRAME');
    for (const secret of [
      payload,
      roomId,
      'alice-secret-pseudo',
      'ghost-pseudo',
      alice.identity.publicKey,
      alice.frame.signedPrekey.publicKey,
      alice.frame.challengeSignature,
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});

/**
 * Pseudos the shared pattern accepts and every plain object also answers to:
 * a lookup in an object keyed by pseudo would find them although nobody
 * registered. Three of them fill a room.
 */
const INHERITED_PSEUDOS = ['constructor', '__proto__', 'toString'] as const;

/** More names of that kind, which no test registers. */
const UNREGISTERED_INHERITED_PSEUDOS = ['hasOwnProperty', 'valueOf'] as const;

/**
 * Orders presence entries by pseudo, so a list can be compared whatever the
 * order two registrations of the same millisecond were listed in.
 *
 * @param participants - Entries of a `presence` frame.
 * @returns A sorted copy.
 */
function byPseudo<T extends { pseudo: string }>(participants: readonly T[]): T[] {
  return [...participants].sort((first, second) => (first.pseudo < second.pseudo ? -1 : 1));
}

describe('pseudos named like members of Object.prototype', () => {
  it('reports none of them as registered until they register', async () => {
    const roomId = createRoomId();
    const { connection: stranger, nonce } = await connect(roomId);

    for (const pseudo of [...INHERITED_PSEUDOS, ...UNREGISTERED_INHERITED_PSEUDOS]) {
      stranger.send({ type: 'hello', pseudo });
      expect(await stranger.expect('hello.ack')).toEqual({
        type: 'hello.ack',
        pseudo,
        registered: false,
      });
    }
    stranger.send({
      type: 'auth',
      pseudo: 'hasOwnProperty',
      challengeSignature: signChallenge(createIdentity(), roomId, 'hasOwnProperty', nonce),
    });
    expect(await stranger.expectError()).toBe('UNKNOWN_PARTICIPANT');

    for (const pseudo of INHERITED_PSEUDOS) {
      await register(roomId, pseudo);
    }

    for (const pseudo of INHERITED_PSEUDOS) {
      stranger.send({ type: 'hello', pseudo });
      expect(await stranger.expect('hello.ack')).toEqual({
        type: 'hello.ack',
        pseudo,
        registered: true,
      });
    }
    for (const pseudo of UNREGISTERED_INHERITED_PSEUDOS) {
      stranger.send({ type: 'hello', pseudo });
      expect(await stranger.expect('hello.ack')).toEqual({
        type: 'hello.ack',
        pseudo,
        registered: false,
      });
    }
    const rows = await queryRoom(roomId, 'SELECT pseudo FROM participants ORDER BY pseudo');
    expect(rows.map((row) => row.pseudo)).toEqual(['__proto__', 'constructor', 'toString']);
  });

  it('lets three of them share a room: presence, bundles, envelopes and acknowledgements', async () => {
    const roomId = createRoomId();
    const first = await register(roomId, 'constructor');
    const second = await register(roomId, '__proto__');
    const third = await register(roomId, 'toString');
    // Each asks for the bundle of, and writes to, the next one.
    const pairs = [
      [first, second],
      [second, third],
      [third, first],
    ] as const;

    // Presence: the first one saw the two others arrive.
    await first.connection.expect('presence');
    expect(byPseudo((await first.connection.expect('presence')).participants)).toEqual([
      { pseudo: '__proto__', online: true, role: 'member' },
      { pseudo: 'constructor', online: true, role: 'member' },
      { pseudo: 'toString', online: true, role: 'member' },
    ]);

    // Bundles: the right keys for each name, nothing for a name nobody took.
    for (const [requester, target] of pairs) {
      requester.connection.send({ type: 'bundle.request', pseudo: target.frame.pseudo });
      expect(await requester.connection.waitFor('bundle.response')).toEqual({
        type: 'bundle.response',
        pseudo: target.frame.pseudo,
        bundle: {
          identityKey: target.identity.publicKey,
          signedPrekey: target.frame.signedPrekey,
          oneTimePrekey: target.frame.oneTimePrekeys[0],
        },
      });
    }
    for (const pseudo of UNREGISTERED_INHERITED_PSEUDOS) {
      first.connection.send({ type: 'bundle.request', pseudo });
      expect(await first.connection.waitFor('bundle.response')).toEqual({
        type: 'bundle.response',
        pseudo,
        bundle: null,
      });
    }
    first.connection.send(envelopeTo('hasOwnProperty', 'msg-0'));
    expect(await first.connection.waitFor('error')).toMatchObject({
      code: 'UNKNOWN_PARTICIPANT',
      clientId: 'msg-0',
    });
    expect(
      await queryRoom(
        roomId,
        'SELECT pseudo, key_id FROM one_time_prekeys ORDER BY pseudo, key_id',
      ),
    ).toEqual([
      { pseudo: '__proto__', key_id: 2 },
      { pseudo: 'constructor', key_id: 2 },
      { pseudo: 'toString', key_id: 2 },
    ]);

    // Envelopes, under client identifiers that are inherited names as well.
    const delivered: { connection: RelayConnection; id: string }[] = [];
    for (const [sender, recipient] of pairs) {
      // The name of the participant that is neither the sender nor the recipient.
      const clientId =
        INHERITED_PSEUDOS.find(
          (pseudo) => pseudo !== sender.frame.pseudo && pseudo !== recipient.frame.pseudo,
        ) ?? '';
      sender.connection.send(envelopeTo(recipient.frame.pseudo, clientId));
      const accepted = await sender.connection.waitFor('envelope.accepted');
      expect(accepted).toMatchObject({ clientId, duplicate: false });
      expect(await recipient.connection.waitFor('envelope.deliver')).toMatchObject({
        id: accepted.id,
        sender: sender.frame.pseudo,
      });
      sender.connection.send(envelopeTo(recipient.frame.pseudo, clientId));
      expect(await sender.connection.waitFor('envelope.accepted')).toEqual({
        type: 'envelope.accepted',
        id: accepted.id,
        clientId,
        duplicate: true,
      });
      delivered.push({ connection: recipient.connection, id: accepted.id });
    }
    expect(
      await queryRoom(roomId, 'SELECT sender, recipient, client_id FROM envelopes ORDER BY seq'),
    ).toEqual([
      { sender: 'constructor', recipient: '__proto__', client_id: 'toString' },
      { sender: '__proto__', recipient: 'toString', client_id: 'constructor' },
      { sender: 'toString', recipient: 'constructor', client_id: '__proto__' },
    ]);

    // Acknowledgements: each recipient deletes its own envelope.
    for (const { connection, id } of delivered) {
      connection.send({ type: 'envelope.ack', id });
      // The relay handles the frames of a connection in order: once this
      // request is answered, the acknowledgement before it was handled.
      connection.send({ type: 'bundle.request', pseudo: 'valueOf' });
      await connection.waitFor('bundle.response');
    }
    expect(await countRows(roomId, 'envelopes')).toBe(0);

    // One of them leaves, is written to, and comes back under its name.
    second.connection.close();
    expect(byPseudo((await first.connection.waitFor('presence')).participants)).toEqual([
      { pseudo: '__proto__', online: false, role: 'member' },
      { pseudo: 'constructor', online: true, role: 'member' },
      { pseudo: 'toString', online: true, role: 'member' },
    ]);
    first.connection.send(envelopeTo('__proto__', 'valueOf'));
    const queued = await first.connection.waitFor('envelope.accepted');
    const back = await reconnect(roomId, '__proto__', second.identity);
    expect(await back.expect('authenticated')).toMatchObject({
      pseudo: '__proto__',
      oneTimePrekeyCount: 1,
    });
    expect(await back.expect('envelope.deliver')).toMatchObject({
      id: queued.id,
      sender: 'constructor',
    });
    back.send({ type: 'envelope.ack', id: queued.id });
    back.send({ type: 'bundle.request', pseudo: 'valueOf' });
    await back.waitFor('bundle.response');
    expect(await countRows(roomId, 'envelopes')).toBe(0);
  });

  it('refuses a frame whose type, or an extra field of which, is one of those names', async () => {
    const roomId = createRoomId();
    const { connection } = await connect(roomId);
    const frames = [
      ...[...INHERITED_PSEUDOS, ...UNREGISTERED_INHERITED_PSEUDOS].map((type) =>
        JSON.stringify({ type, pseudo: 'alice' }),
      ),
      '{"type":"hello","pseudo":"alice","constructor":1}',
      '{"type":"hello","pseudo":"alice","__proto__":{"registered":true}}',
    ];

    for (const frame of frames) {
      connection.sendRaw(frame);
      expect(await connection.expectError()).toBe('INVALID_FRAME');
    }

    connection.send({ type: 'hello', pseudo: 'alice' });
    expect(await connection.expect('hello.ack')).toEqual({
      type: 'hello.ack',
      pseudo: 'alice',
      registered: false,
    });
  });
});
