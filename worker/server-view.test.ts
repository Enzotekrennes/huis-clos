/**
 * Tests of the relay's server view, run inside the local Workers runtime
 * against the real `RoomRelay`: the snapshot matches the tables, the events
 * follow the relay's actions in order, the subscription is reserved to
 * authenticated connections and survives hibernation, frames stay bounded,
 * and a connection is served a bounded number of snapshots per window.
 *
 * The tests read the room database directly and build the expected view
 * with their own mapping, so the relay is never compared with itself. One of
 * them does so for participants named like members of `Object.prototype`.
 *
 * The last part is the non-leak test: envelopes whose payload is a real
 * Double Ratchet ciphertext of a known marker go through the relay, and no
 * frame the relay emits (snapshot, events, deliveries, answers) contains the
 * marker, in UTF-8, hexadecimal or base64, nor any key other than the
 * published public keys. The detector is first shown to find the marker in
 * each encoding, so a silent detector cannot make the test pass.
 *
 * Everything lives in one file on purpose: each test file of the Workers
 * runtime starts its own runtime, which slows the cold start of the others.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyServerViewEvent, toServerViewSnapshot } from '../src/features/server-view/reducer.ts';
import type { ServerViewSnapshot } from '../src/features/server-view/types.ts';
import { decodeBase64Url, encodeBase64Url } from '../src/shared/base64url.ts';
import type { RegisterFrame, ServerViewEventFrame } from '../src/shared/frames.ts';
import {
  MAX_FRAME_BYTES,
  MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT,
  MAX_PENDING_ENVELOPES_PER_ROOM,
  MAX_PREKEY_ID,
  PUBLIC_KEY_BYTES,
  RATE_LIMIT_MAX_FRAMES,
  ROOM_INACTIVITY_TTL_MS,
  SERVER_VIEW_MAX_ENVELOPES,
  SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../src/shared/limits.ts';
import type { RoomRelay } from './room-relay.ts';
import {
  closeOpenConnections,
  connect,
  createRoomId,
  queryRoom,
  reconnect,
  register,
  type TestConnection,
} from './test-support.ts';

/** Opaque payload of the test envelopes: 6 bytes in base64url. */
const PAYLOAD = 'b3BhcXVl';

/** Known plaintext; it contains non-ASCII characters on purpose. */
const MARKER = 'HUIS-CLOS-MARQUEUR-EN-CLAIR : rendez-vous à 21 h devant la gare, côté quai n° 7';

/** Length of the plaintext fragments searched for, in bytes. */
const FRAGMENT_BYTES = 12;

/** Property names that would betray secret material in a frame. */
const SECRET_NAME_PATTERN = /priv|secret|seed|chain|root|plain|clear/i;

afterEach(() => {
  closeOpenConnections();
  vi.restoreAllMocks();
});

/**
 * Reads a text column of a row.
 *
 * @param value - Column value.
 * @returns The text.
 * @throws {Error} When the column does not hold text.
 */
function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== 'string') {
    throw new Error('Expected a text column');
  }
  return value;
}

/**
 * Reads the tables of a room and describes them as a server view, with a
 * mapping written for the tests.
 *
 * @param roomId - Room to read.
 * @returns What a snapshot taken now must contain.
 */
async function readTables(roomId: string): Promise<ServerViewSnapshot> {
  const [meta] = await queryRoom(
    roomId,
    'SELECT created_at, last_activity_at, impersonation_target FROM room_meta',
  );
  const participants = await queryRoom(
    roomId,
    'SELECT * FROM participants ORDER BY registered_at, pseudo',
  );
  const prekeys = await queryRoom(
    roomId,
    'SELECT pseudo, key_id FROM one_time_prekeys ORDER BY rowid',
  );
  const envelopes = await queryRoom(roomId, 'SELECT * FROM envelopes ORDER BY seq');
  const listed = envelopes.slice(-SERVER_VIEW_MAX_ENVELOPES);
  return {
    room: {
      createdAt: Number(meta?.created_at),
      lastActivityAt: Number(meta?.last_activity_at),
      impersonationTarget:
        typeof meta?.impersonation_target === 'string' ? meta.impersonation_target : null,
    },
    participants: participants.map((row) => {
      const oneTimePrekeyIds = prekeys
        .filter((prekey) => prekey.pseudo === row.pseudo)
        .map((prekey) => Number(prekey.key_id));
      return {
        pseudo: text(row.pseudo),
        role: row.role === 'intruder' ? 'intruder' : 'member',
        identityKey: text(row.identity_key),
        signedPrekey: {
          id: Number(row.signed_prekey_id),
          publicKey: text(row.signed_prekey),
          signature: text(row.signed_prekey_signature),
        },
        oneTimePrekeyCount: oneTimePrekeyIds.length,
        oneTimePrekeyIds,
        registeredAt: Number(row.registered_at),
      };
    }),
    envelopes: listed.map((row) => {
      const payload = text(row.payload);
      return {
        id: text(row.id),
        sender: text(row.sender),
        recipient: text(row.recipient),
        payloadBytes: Math.floor((payload.length * 3) / 4),
        receivedAt: Number(row.received_at),
        payloadPreview: payload.slice(0, SERVER_VIEW_PAYLOAD_PREVIEW_CHARS),
        payloadTruncated: payload.length > SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
      };
    }),
    envelopeTotal: envelopes.length,
    envelopesTruncated: envelopes.length > listed.length,
  };
}

/**
 * Applies events to a view with the client's reduction.
 *
 * @param start - View before the events.
 * @param events - Event frames to apply, in order.
 * @returns The resulting view.
 * @throws {Error} When the reduction asks for a fresh snapshot.
 */
function reduce(start: ServerViewSnapshot, events: ServerViewEventFrame[]): ServerViewSnapshot {
  return events.reduce((snapshot, frame) => {
    const reduction = applyServerViewEvent(snapshot, frame.event);
    if (reduction.resync) {
      throw new Error(`The reduction could not apply "${frame.event.kind}" exactly`);
    }
    return reduction.snapshot;
  }, start);
}

/**
 * Encodes text as UTF-8.
 *
 * @param text - Text to encode.
 * @returns Its bytes.
 */
function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Encodes bytes as lower-case hexadecimal.
 *
 * @param bytes - Bytes to encode.
 * @returns Two hexadecimal digits per byte.
 */
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Encodes bytes as standard, padded base64.
 *
 * @param bytes - Bytes to encode.
 * @returns The base64 text.
 */
function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Turns bytes into a string of one character per byte, so that fragments can
 * be searched with the fast string search.
 *
 * @param bytes - Bytes to convert.
 * @returns A string whose character codes are the bytes.
 */
function binaryString(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return text;
}

/**
 * Lists every fragment of a secret: all its windows of `FRAGMENT_BYTES`
 * bytes, so that part of the secret is enough to be caught, whatever the
 * base64 alignment it was encoded at.
 *
 * @param secret - Secret bytes, at least `FRAGMENT_BYTES` long.
 * @returns The windows, one per starting offset.
 */
function fragmentsOf(secret: Uint8Array): Uint8Array[] {
  return Array.from({ length: secret.length - FRAGMENT_BYTES + 1 }, (_, start) =>
    secret.slice(start, start + FRAGMENT_BYTES),
  );
}

/**
 * Collects every string of a JSON value, property names included.
 *
 * @param value - Parsed JSON.
 * @returns Property names and string values found at any depth.
 */
function stringsOf(value: unknown): { names: string[]; values: string[] } {
  const names: string[] = [];
  const values: string[] = [];
  /**
   * Visits one JSON value.
   *
   * @param node - Value to visit.
   */
  function visit(node: unknown): void {
    if (typeof node === 'string') {
      values.push(node);
    } else if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (typeof node === 'object' && node !== null) {
      for (const [name, child] of Object.entries(node)) {
        names.push(name);
        visit(child);
      }
    }
  }
  visit(value);
  return { names, values };
}

/**
 * Decodes a string in every encoding a binary value could travel in.
 *
 * @param text - String found in a frame.
 * @returns The byte strings it may stand for, one character per byte: its
 *   UTF-8 bytes, and its hexadecimal, base64 and base64url decodings when it
 *   has that form.
 */
function decodings(text: string): string[] {
  const decoded = [binaryString(utf8(text))];
  if (/^(?:[0-9a-fA-F]{2})+$/.test(text)) {
    const pairs = text.match(/../g) ?? [];
    decoded.push(String.fromCharCode(...pairs.map((pair) => Number.parseInt(pair, 16))));
  }
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) {
    const standard = text.replaceAll('-', '+').replaceAll('_', '/').replaceAll('=', '');
    // Each of the four possible alignments, so a value cut anywhere decodes.
    for (let skip = 0; skip < 4; skip += 1) {
      const aligned = standard.slice(skip);
      decoded.push(atob(aligned.slice(0, aligned.length - (aligned.length % 4))));
    }
  }
  return decoded;
}

/**
 * Tells whether a frame carries any fragment of a secret: as raw text, or
 * inside a string in UTF-8, hexadecimal, base64 or base64url.
 *
 * @param raw - Raw text of the frame.
 * @param secret - Secret bytes to look for.
 * @returns Whether a fragment was found.
 */
function leaks(raw: string, secret: Uint8Array): boolean {
  const fragments = fragmentsOf(secret);
  const binaryFragments = fragments.map(binaryString);
  const lowered = raw.toLowerCase();
  if (fragments.some((fragment) => lowered.includes(hex(fragment)))) {
    return true;
  }
  const { names, values } = stringsOf(JSON.parse(raw));
  return [raw, ...names, ...values].some((text) =>
    decodings(text).some((bytes) => binaryFragments.some((fragment) => bytes.includes(fragment))),
  );
}

/**
 * Encrypts a message with a real Double Ratchet session and frames it like
 * the conversation engine does: header, then ciphertext, in base64url.
 *
 * The protocol modules are loaded here, when a test first needs them, and
 * not at the top of the file: loading them up front slows the start of every
 * test file of the Workers runtime.
 *
 * @param plaintexts - Messages to encrypt, in order, in one session.
 * @returns The payloads, and a function that decrypts them on the other side.
 */
async function encryptForRelay(plaintexts: string[]): Promise<{
  payloads: string[];
  decryptAll: (payloads: string[]) => string[];
}> {
  const {
    decodeHeader,
    decrypt,
    encodeHeader,
    encrypt,
    HEADER_LENGTH,
    initInitiator,
    initResponder,
  } = await import('../src/protocol/double-ratchet/index.ts');
  const { asSymmetricKey, generateX25519KeyPair } =
    await import('../src/protocol/primitives/index.ts');
  const sharedKey = asSymmetricKey(crypto.getRandomValues(new Uint8Array(32)));
  const associatedData = utf8('alice-identity||bob-identity');
  const responderKeys = generateX25519KeyPair();
  let sender = initInitiator(sharedKey, responderKeys.publicKey);
  const payloads = plaintexts.map((plaintext) => {
    const result = encrypt(sender, utf8(plaintext), associatedData);
    sender = result.state;
    return encodeBase64Url(
      Uint8Array.of(...encodeHeader(result.message.header), ...result.message.ciphertext),
    );
  });
  return {
    payloads,
    decryptAll: (received) => {
      let receiver = initResponder(sharedKey, responderKeys);
      return received.map((payload) => {
        const bytes = decodeBase64Url(payload);
        if (bytes === null) {
          throw new Error('The delivered payload is not base64url');
        }
        const result = decrypt(
          receiver,
          {
            header: decodeHeader(bytes.slice(0, HEADER_LENGTH)),
            ciphertext: bytes.slice(HEADER_LENGTH),
          },
          associatedData,
        );
        receiver = result.state;
        return new TextDecoder().decode(result.plaintext);
      });
    },
  };
}

/**
 * Lists the public keys a registration published.
 *
 * @param frame - `register` frame sent by a test client.
 * @returns Identity key, signed prekey and one-time prekeys, base64url.
 */
function publishedKeys(frame: RegisterFrame): string[] {
  return [
    frame.identityKey,
    frame.signedPrekey.publicKey,
    ...frame.oneTimePrekeys.map((prekey) => prekey.publicKey),
  ];
}

describe('subscription', () => {
  it('is refused before authentication, and such a connection receives no event', async () => {
    const roomId = createRoomId();
    const { connection: stranger } = await connect(roomId);

    stranger.send({ type: 'serverview.subscribe' });
    expect(await stranger.waitFor('error')).toMatchObject({ code: 'NOT_AUTHENTICATED' });
    stranger.send({ type: 'serverview.unsubscribe' });
    expect(await stranger.waitFor('error')).toMatchObject({ code: 'NOT_AUTHENTICATED' });

    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();
    const bob = await register(roomId, 'bob');
    await alice.connection.waitForEvent('connection.opened');
    await bob.connection.settle();

    expect(stranger.frames.map((frame) => frame.type)).toEqual(['challenge', 'error', 'error']);
    expect(bob.connection.events()).toEqual([]);
  });

  it('answers with what the tables hold after two registrations', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 3);
    const bob = await register(roomId, 'bob', 1);

    const snapshot = await bob.connection.subscribe();

    expect(snapshot.seq).toBe(0);
    expect(toServerViewSnapshot(snapshot)).toEqual(await readTables(roomId));
    expect(snapshot.participants).toMatchObject([
      {
        pseudo: 'alice',
        role: 'member',
        identityKey: alice.identity.publicKey,
        signedPrekey: alice.frame.signedPrekey,
        oneTimePrekeyCount: 3,
        oneTimePrekeyIds: [1, 2, 3],
      },
      {
        pseudo: 'bob',
        role: 'member',
        identityKey: bob.identity.publicKey,
        signedPrekey: bob.frame.signedPrekey,
        oneTimePrekeyCount: 1,
        oneTimePrekeyIds: [1],
      },
    ]);
    expect(snapshot.envelopes).toEqual([]);
    expect(snapshot).toMatchObject({ envelopeTotal: 0, envelopesTruncated: false });
  });

  it('stops sending events after an unsubscription', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();

    alice.connection.send({ type: 'serverview.unsubscribe' });
    const bob = await register(roomId, 'bob');
    await bob.connection.settle();
    await alice.connection.settle();

    expect(alice.connection.events()).toEqual([]);
  });

  it('numbers the events of each subscriber on its own', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();
    const bob = await register(roomId, 'bob');
    await alice.connection.waitForEvent('connection.opened');

    const bobSnapshot = await bob.connection.subscribe();
    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });
    const seenByAlice = await alice.connection.waitForEvent('bundle.served');
    const seenByBob = await bob.connection.waitForEvent('bundle.served');

    expect(bobSnapshot.seq).toBe(0);
    expect(seenByBob.seq).toBe(1);
    expect(seenByAlice.seq).toBe(3);
    expect(seenByBob.event).toEqual(seenByAlice.event);
  });

  it('counts server-view frames in the rate limit of the connection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');

    // The registration was the first frame of the window: the last of these
    // subscriptions is one frame too many. Before it, the snapshot limit
    // refused those it does not serve.
    for (let index = 0; index < RATE_LIMIT_MAX_FRAMES; index += 1) {
      alice.connection.send({ type: 'serverview.subscribe' });
    }
    const refusals: string[] = [];
    while (refusals.at(-1) !== 'RATE_LIMITED') {
      refusals.push((await alice.connection.waitFor('error')).code);
    }

    expect(refusals).toEqual([
      ...Array.from(
        { length: RATE_LIMIT_MAX_FRAMES - 1 - SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW },
        () => 'SERVER_VIEW_RATE_LIMITED',
      ),
      'RATE_LIMITED',
    ]);
    expect(
      alice.connection.frames.filter((frame) => frame.type === 'serverview.snapshot'),
    ).toHaveLength(SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW);
  });
});

describe('snapshot limit', () => {
  /**
   * Lists the snapshots a connection received so far.
   *
   * @param connection - Connection to inspect.
   * @returns The `serverview.snapshot` frames, in arrival order.
   */
  function snapshotsOf(connection: TestConnection): unknown[] {
    return connection.frames.filter((frame) => frame.type === 'serverview.snapshot');
  }

  /**
   * Asks for as many snapshots as a connection is served per window, and
   * waits for them.
   *
   * @param connection - Authenticated connection with a fresh window.
   */
  async function useUpSnapshots(connection: TestConnection): Promise<void> {
    for (let index = 0; index < SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW; index += 1) {
      await connection.subscribe();
    }
  }

  it('serves a connection its snapshots up to the limit, then refuses with the delay to wait', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);

    alice.connection.send({ type: 'serverview.subscribe' });
    const refusal = await alice.connection.waitFor('error');

    expect(refusal.code).toBe('SERVER_VIEW_RATE_LIMITED');
    expect(refusal.retryAfterMs).toBeGreaterThan(0);
    expect(refusal.retryAfterMs).toBeLessThanOrEqual(SERVER_VIEW_SNAPSHOT_WINDOW_MS);
    await alice.connection.settle();
    expect(snapshotsOf(alice.connection)).toHaveLength(SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW);
  });

  it('serves the snapshot of an honest view: one on opening, one after each later request', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const opening = await alice.connection.subscribe();
    const bob = await register(roomId, 'bob');
    await alice.connection.waitForEvent('connection.opened');

    const refreshed = await alice.connection.subscribe();
    await bob.connection.settle();

    expect(opening.participants.map((participant) => participant.pseudo)).toEqual(['alice']);
    expect(toServerViewSnapshot(refreshed)).toEqual(await readTables(roomId));
    expect(alice.connection.frames.filter((frame) => frame.type === 'error')).toEqual([]);
  });

  it('keeps a refused connection subscribed: its events go on, in sequence', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);
    alice.connection.send({ type: 'serverview.subscribe' });
    await alice.connection.waitFor('error');

    const bob = await register(roomId, 'bob');
    const registered = await alice.connection.waitForEvent('participant.registered');
    const opened = await alice.connection.waitForEvent('connection.opened');
    await bob.connection.settle();

    expect(registered.seq).toBe(1);
    expect(opened.seq).toBe(2);
  });

  it('does not subscribe a connection whose request is refused', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);
    alice.connection.send({ type: 'serverview.unsubscribe' });
    alice.connection.send({ type: 'serverview.subscribe' });
    await alice.connection.waitFor('error');

    const bob = await register(roomId, 'bob');
    await bob.connection.settle();
    await alice.connection.settle();

    expect(alice.connection.events()).toEqual([]);
  });

  it('refuses until the delay it stated has passed, to the millisecond, then serves again', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);
    // The relay's clock is held still, so its delays can be checked exactly.
    const refusedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(refusedAt);
    alice.connection.send({ type: 'serverview.subscribe' });
    const refusal = await alice.connection.waitFor('error');
    const delay = refusal.retryAfterMs ?? Number.NaN;

    clock.mockReturnValue(refusedAt + delay - 1);
    alice.connection.send({ type: 'serverview.subscribe' });
    const tooEarly = await alice.connection.waitFor('error');
    clock.mockReturnValue(refusedAt + delay);
    const snapshot = await alice.connection.subscribe();

    expect(tooEarly).toMatchObject({ code: 'SERVER_VIEW_RATE_LIMITED', retryAfterMs: 1 });
    expect(toServerViewSnapshot(snapshot)).toEqual(await readTables(roomId));
  });

  it('numbers the snapshot served after a refusal with the events sent meanwhile', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);
    const refusedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(refusedAt);
    alice.connection.send({ type: 'serverview.subscribe' });
    const refusal = await alice.connection.waitFor('error');
    const bob = await register(roomId, 'bob');
    await alice.connection.waitForEvent('connection.opened');

    clock.mockReturnValue(refusedAt + (refusal.retryAfterMs ?? Number.NaN));
    const snapshot = await alice.connection.subscribe();
    await bob.connection.settle();

    const events = alice.connection.events();
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(snapshot.seq).toBe(events.at(-1)?.seq);
    expect(snapshot.participants.map((participant) => participant.pseudo)).toEqual([
      'alice',
      'bob',
    ]);
  });

  it('counts the snapshots of each connection on its own', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    await useUpSnapshots(alice.connection);
    alice.connection.send({ type: 'serverview.subscribe' });
    await alice.connection.waitFor('error');

    const snapshot = await bob.connection.subscribe();

    expect(toServerViewSnapshot(snapshot)).toEqual(await readTables(roomId));
  });

  it('gives a pseudo that reconnects the count of a new connection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);
    alice.connection.send({ type: 'serverview.subscribe' });
    await alice.connection.waitFor('error');

    const back = await reconnect(roomId, 'alice', alice.identity);
    const snapshot = await back.subscribe();

    expect(snapshot.seq).toBe(0);
    expect(toServerViewSnapshot(snapshot)).toEqual(await readTables(roomId));
  });

  it('keeps the count of a connection across an eviction of the object', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await useUpSnapshots(alice.connection);

    await evictDurableObject(env.ROOM_RELAY.getByName(roomId));
    alice.connection.send({ type: 'serverview.subscribe' });

    expect(await alice.connection.waitFor('error')).toMatchObject({
      code: 'SERVER_VIEW_RATE_LIMITED',
    });
  });

  it('reads no table for a refused request', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    await useUpSnapshots(alice.connection);
    const queries = await runInDurableObject(
      env.ROOM_RELAY.getByName(roomId),
      (_relay: RoomRelay, state) => vi.spyOn(state.storage.sql, 'exec'),
    );

    // A served request is seen reading the tables, so the count is not blind.
    await bob.connection.subscribe();
    const queriesOfServedRequest = queries.mock.calls.length;
    queries.mockClear();
    alice.connection.send({ type: 'serverview.subscribe' });
    await alice.connection.waitFor('error');

    expect(queriesOfServedRequest).toBeGreaterThan(0);
    expect(queries).not.toHaveBeenCalled();
  });
});

describe('snapshot and events through a conversation', () => {
  it('follows registration, an envelope for an offline recipient, delivery and acknowledgement', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const empty = await alice.connection.subscribe();
    expect(toServerViewSnapshot(empty)).toEqual(await readTables(roomId));

    // Bob registers: two participants in the tables.
    const bob = await register(roomId, 'bob');
    await alice.connection.waitForEvent('connection.opened');
    const afterRegistration = await alice.connection.subscribe();
    expect(toServerViewSnapshot(afterRegistration)).toEqual(await readTables(roomId));
    expect(afterRegistration.participants.map(({ pseudo }) => pseudo)).toEqual(['alice', 'bob']);

    // Bob leaves; Alice opens a session and writes: the envelope waits.
    bob.connection.close();
    await alice.connection.waitForEvent('connection.closed');
    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });
    alice.connection.send({
      type: 'envelope.send',
      recipient: 'bob',
      payload: PAYLOAD,
      clientId: 'msg-1',
    });
    const accepted = await alice.connection.waitFor('envelope.accepted');
    const stored = await alice.connection.waitForEvent('envelope.stored');
    const whilePending = await alice.connection.subscribe();
    expect(toServerViewSnapshot(whilePending)).toEqual(await readTables(roomId));
    expect(whilePending.envelopes).toEqual([
      {
        id: accepted.id,
        sender: 'alice',
        recipient: 'bob',
        payloadBytes: 6,
        receivedAt: stored.event.envelope.receivedAt,
        payloadPreview: PAYLOAD,
        payloadTruncated: false,
      },
    ]);
    expect(whilePending).toMatchObject({ envelopeTotal: 1, envelopesTruncated: false });
    expect(whilePending.participants[1]).toMatchObject({
      pseudo: 'bob',
      oneTimePrekeyCount: 1,
      oneTimePrekeyIds: [2],
    });

    // Bob comes back, receives the envelope and acknowledges it: it is gone.
    const bobAgain = await reconnect(roomId, 'bob', bob.identity);
    const delivered = await bobAgain.waitFor('envelope.deliver');
    bobAgain.send({ type: 'envelope.ack', id: delivered.id });
    await alice.connection.waitForEvent('envelope.acknowledged');
    const afterAck = await alice.connection.subscribe();
    expect(toServerViewSnapshot(afterAck)).toEqual(await readTables(roomId));
    expect(afterAck.envelopes).toEqual([]);
    expect(afterAck).toMatchObject({ envelopeTotal: 0, envelopesTruncated: false });

    // The journal tells the same story, in order, without a gap.
    const events = alice.connection.events();
    expect(events.map((frame) => frame.event)).toEqual([
      { kind: 'participant.registered', participant: afterRegistration.participants[1] },
      { kind: 'connection.opened', pseudo: 'bob', step: 'register' },
      { kind: 'connection.closed', pseudo: 'bob' },
      { kind: 'bundle.served', requester: 'alice', target: 'bob', oneTimePrekeyId: 1 },
      { kind: 'envelope.stored', envelope: whilePending.envelopes[0] },
      { kind: 'connection.opened', pseudo: 'bob', step: 'auth' },
      { kind: 'envelope.delivered', id: accepted.id, recipient: 'bob' },
      { kind: 'envelope.acknowledged', id: accepted.id, recipient: 'bob' },
    ]);
    expect(events.map((frame) => frame.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(events.map((frame) => frame.at)).toEqual(
      [...events.map((frame) => frame.at)].sort((first, second) => first - second),
    );
    expect(stored.event.envelope.receivedAt).toBe(stored.at);
    expect([afterRegistration.seq, whilePending.seq, afterAck.seq]).toEqual([2, 5, 8]);

    // Snapshot plus events equals the next snapshot, at every step.
    for (const next of [afterRegistration, whilePending, afterAck]) {
      const applied = events.filter((frame) => frame.seq <= next.seq);
      expect(reduce(toServerViewSnapshot(empty), applied)).toEqual(toServerViewSnapshot(next));
    }
  });

  it('reports a delivery at once when the recipient is connected', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    await bob.connection.subscribe();

    alice.connection.send({
      type: 'envelope.send',
      recipient: 'bob',
      payload: PAYLOAD,
      clientId: 'msg-1',
    });
    const { id } = await alice.connection.waitFor('envelope.accepted');
    await bob.connection.waitForEvent('envelope.delivered');

    expect(bob.connection.events().map((frame) => frame.event.kind)).toEqual([
      'envelope.stored',
      'envelope.delivered',
    ]);
    expect(bob.connection.events()[1]?.event).toEqual({
      kind: 'envelope.delivered',
      id,
      recipient: 'bob',
    });
  });

  it('reports nothing for a duplicate send, a foreign or repeated acknowledgement, or an unknown bundle', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    alice.connection.send({
      type: 'envelope.send',
      recipient: 'bob',
      payload: PAYLOAD,
      clientId: 'msg-1',
    });
    const { id } = await alice.connection.waitFor('envelope.accepted');
    await bob.connection.waitFor('envelope.deliver');
    const before = await alice.connection.subscribe();

    alice.connection.send({
      type: 'envelope.send',
      recipient: 'bob',
      payload: PAYLOAD,
      clientId: 'msg-1',
    });
    alice.connection.send({ type: 'envelope.ack', id });
    alice.connection.send({ type: 'bundle.request', pseudo: 'carol' });
    await alice.connection.settle();
    expect(alice.connection.events()).toEqual([]);

    bob.connection.send({ type: 'envelope.ack', id });
    bob.connection.send({ type: 'envelope.ack', id });
    await bob.connection.settle();
    await alice.connection.settle();

    expect(alice.connection.events().map((frame) => frame.event.kind)).toEqual([
      'envelope.acknowledged',
    ]);
    expect(reduce(toServerViewSnapshot(before), alice.connection.events())).toEqual(
      await readTables(roomId),
    );
  });
});

describe('key events', () => {
  it('reports the one-time prekeys actually added, and a bundle served without one', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 1);
    const bob = await register(roomId, 'bob');
    const before = await bob.connection.subscribe();

    alice.connection.send({
      type: 'prekeys.add',
      oneTimePrekeys: [
        { id: 1, publicKey: alice.frame.signedPrekey.publicKey },
        { id: 7, publicKey: alice.frame.signedPrekey.publicKey },
        { id: 5, publicKey: alice.frame.signedPrekey.publicKey },
      ],
    });
    expect(await alice.connection.waitFor('prekeys.added')).toMatchObject({
      oneTimePrekeyCount: 3,
    });
    for (let request = 0; request < 4; request += 1) {
      bob.connection.send({ type: 'bundle.request', pseudo: 'alice' });
    }
    await bob.connection.settle();

    expect(bob.connection.events().map((frame) => frame.event)).toEqual([
      { kind: 'prekeys.added', pseudo: 'alice', oneTimePrekeyIds: [7, 5] },
      { kind: 'bundle.served', requester: 'bob', target: 'alice', oneTimePrekeyId: 1 },
      { kind: 'bundle.served', requester: 'bob', target: 'alice', oneTimePrekeyId: 7 },
      { kind: 'bundle.served', requester: 'bob', target: 'alice', oneTimePrekeyId: 5 },
      { kind: 'bundle.served', requester: 'bob', target: 'alice', oneTimePrekeyId: null },
    ]);
    expect(reduce(toServerViewSnapshot(before), bob.connection.events())).toEqual(
      await readTables(roomId),
    );
  });

  it('reports a repeated registration with the row really stored, and the replaced connection', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice', 2);
    const bob = await register(roomId, 'bob');
    const before = await bob.connection.subscribe();
    await queryRoom(roomId, "UPDATE participants SET registered_at = 1234 WHERE pseudo = 'alice'");

    const aliceAgain = await register(roomId, 'alice', 3, alice.identity);
    await bob.connection.waitForEvent('connection.opened');

    const events = bob.connection.events().map((frame) => frame.event);
    expect(events).toEqual([
      {
        kind: 'participant.registered',
        participant: {
          pseudo: 'alice',
          role: 'member',
          identityKey: alice.identity.publicKey,
          signedPrekey: aliceAgain.frame.signedPrekey,
          oneTimePrekeyCount: 3,
          oneTimePrekeyIds: [1, 2, 3],
          registeredAt: 1234,
        },
      },
      { kind: 'connection.closed', pseudo: 'alice' },
      { kind: 'connection.opened', pseudo: 'alice', step: 'register' },
    ]);
    const after = await bob.connection.subscribe();
    expect(toServerViewSnapshot(after)).toEqual(await readTables(roomId));
    expect(after.participants.map(({ pseudo }) => pseudo)).toEqual(['alice', 'bob']);
    expect(reduce(toServerViewSnapshot(before), bob.connection.events())).toEqual(
      toServerViewSnapshot(after),
    );
  });
});

describe('bounds', () => {
  it('keeps the largest possible snapshot under the frame limit, with the most recent envelopes', async () => {
    const roomId = createRoomId();
    const pseudos = ['a', 'b', 'c'].map((letter) => letter.repeat(24));
    const [first] = await Promise.all(
      pseudos.map((pseudo) => register(roomId, pseudo, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT)),
    );
    if (first === undefined) {
      throw new Error('No participant was registered');
    }
    // Longest values every column can hold: 10-digit identifiers, 13-digit
    // times, the longer role, a 24-character impersonation target, and
    // payloads as large as a frame allows.
    const payload = 'A'.repeat(MAX_FRAME_BYTES - 200);
    const seededIds = await runInDurableObject(
      env.ROOM_RELAY.getByName(roomId),
      (_relay: RoomRelay, state) => {
        const { sql } = state.storage;
        sql.exec('UPDATE one_time_prekeys SET key_id = ? - key_id', MAX_PREKEY_ID);
        sql.exec(
          "UPDATE participants SET signed_prekey_id = ?, role = 'intruder', registered_at = ?",
          MAX_PREKEY_ID,
          9_999_999_999_999,
        );
        sql.exec(
          'UPDATE room_meta SET created_at = ?, last_activity_at = ?, impersonation_target = ?',
          9_999_999_999_999,
          9_999_999_999_999,
          pseudos[2] ?? '',
        );
        const ids: string[] = [];
        for (let index = 0; index < MAX_PENDING_ENVELOPES_PER_ROOM; index += 1) {
          const id = crypto.randomUUID();
          ids.push(id);
          sql.exec(
            `INSERT INTO envelopes (id, sender, recipient, client_id, payload, received_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            id,
            pseudos[1] ?? '',
            pseudos[2] ?? '',
            `seed-${String(index)}`,
            payload,
            9_999_999_999_999,
          );
        }
        return ids;
      },
    );

    const snapshot = await first.connection.subscribe();
    const raw = first.connection.raw.at(-1) ?? '';

    expect(JSON.parse(raw)).toEqual(snapshot);
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(snapshot.envelopes.map(({ id }) => id)).toEqual(
      seededIds.slice(-SERVER_VIEW_MAX_ENVELOPES),
    );
    expect(snapshot).toMatchObject({
      envelopeTotal: MAX_PENDING_ENVELOPES_PER_ROOM,
      envelopesTruncated: true,
    });
    expect(snapshot.envelopes[0]).toMatchObject({
      payloadBytes: Math.floor((payload.length * 3) / 4),
      payloadPreview: 'A'.repeat(SERVER_VIEW_PAYLOAD_PREVIEW_CHARS),
      payloadTruncated: true,
    });
    expect(snapshot.participants).toHaveLength(3);
    expect(snapshot.room.impersonationTarget).toBe(pseudos[2]);
    expect(snapshot.participants[0]?.oneTimePrekeyIds).toHaveLength(
      MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT,
    );
    expect(toServerViewSnapshot(snapshot)).toEqual(await readTables(roomId));
  });

  it('keeps an event about a full stock of one-time prekeys under the frame limit', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();

    await register(roomId, 'b'.repeat(24), MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    await alice.connection.waitForEvent('participant.registered');

    const raw = alice.connection.raw.find((text) => text.includes('participant.registered')) ?? '';
    expect(raw).not.toBe('');
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });
});

describe('hibernation', () => {
  it('keeps the subscription and its sequence across an eviction of the object', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();
    await register(roomId, 'bob');
    await alice.connection.waitForEvent('connection.opened');

    await evictDurableObject(env.ROOM_RELAY.getByName(roomId));
    await register(roomId, 'carol');
    await alice.connection.waitForEvent('room.activity');

    // A fresh instance writes the room activity again, and says so. It does
    // once the newcomer is authenticated, not when its connection opens.
    expect(alice.connection.events().map((frame) => [frame.seq, frame.event.kind])).toEqual([
      [1, 'participant.registered'],
      [2, 'connection.opened'],
      [3, 'participant.registered'],
      [4, 'connection.opened'],
      [5, 'room.activity'],
    ]);
    const snapshot = await alice.connection.subscribe();
    expect(snapshot.seq).toBe(5);
    expect(toServerViewSnapshot(snapshot)).toEqual(await readTables(roomId));
  });

  it('keeps an unsubscription across an eviction of the object', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();
    alice.connection.send({ type: 'serverview.unsubscribe' });
    await alice.connection.settle();

    await evictDurableObject(env.ROOM_RELAY.getByName(roomId));
    const bob = await register(roomId, 'bob');
    await bob.connection.settle();
    await alice.connection.settle();

    expect(alice.connection.events()).toEqual([]);
  });
});

describe('purge and storage', () => {
  it('announces the purge to subscribers before closing them', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();
    await queryRoom(
      roomId,
      'UPDATE room_meta SET last_activity_at = last_activity_at - ?',
      ROOM_INACTIVITY_TTL_MS,
    );

    expect(await runDurableObjectAlarm(env.ROOM_RELAY.getByName(roomId))).toBe(true);
    await alice.connection.closed;

    const tail = alice.connection.frames.slice(-2);
    expect(tail[0]).toMatchObject({
      type: 'serverview.event',
      seq: 1,
      event: { kind: 'room.purged' },
    });
    expect(tail[1]).toMatchObject({ type: 'error', code: 'ROOM_EXPIRED' });
  });

  it('stores nothing for the view: no table and no row beyond the relay data', async () => {
    const roomId = createRoomId();
    const alice = await register(roomId, 'alice');
    const bob = await register(roomId, 'bob');
    await alice.connection.subscribe();
    await bob.connection.subscribe();
    alice.connection.send({
      type: 'envelope.send',
      recipient: 'bob',
      payload: PAYLOAD,
      clientId: 'msg-1',
    });
    const delivered = await bob.connection.waitFor('envelope.deliver');
    bob.connection.send({ type: 'envelope.ack', id: delivered.id });
    await alice.connection.waitForEvent('envelope.acknowledged');
    const changesBefore = await queryRoom(roomId, 'SELECT total_changes() AS total');

    alice.connection.send({ type: 'serverview.unsubscribe' });
    await alice.connection.subscribe();
    alice.connection.send({ type: 'bundle.request', pseudo: 'alice' });
    await bob.connection.waitForEvent('bundle.served');
    await alice.connection.settle();

    // Serving the bundle deleted one one-time prekey: the only write.
    const changesAfter = await queryRoom(roomId, 'SELECT total_changes() AS total');
    expect(Number(changesAfter[0]?.total) - Number(changesBefore[0]?.total)).toBe(1);
    const tables = await queryRoom(
      roomId,
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY name`,
    );
    expect(tables.map((row) => row.name)).toEqual([
      'envelopes',
      'one_time_prekeys',
      'participants',
      'room_meta',
    ]);
    expect(alice.connection.events().length).toBeGreaterThan(0);
  });
});

describe('participants named like members of Object.prototype', () => {
  it('shows them in the snapshot, in the events and in the reduction', async () => {
    const roomId = createRoomId();
    const first = await register(roomId, 'constructor');
    const start = await first.connection.subscribe();
    expect(toServerViewSnapshot(start)).toEqual(await readTables(roomId));
    expect(start.participants.map(({ pseudo }) => pseudo)).toEqual(['constructor']);

    // The two others register: three rows, each under its own name and keys.
    const second = await register(roomId, '__proto__');
    await first.connection.waitForEvent('connection.opened');
    const third = await register(roomId, 'toString');
    await first.connection.waitForEvent('connection.opened');
    const everyone = await first.connection.subscribe();
    expect(toServerViewSnapshot(everyone)).toEqual(await readTables(roomId));
    for (const registered of [first, second, third]) {
      expect(
        everyone.participants.filter(({ pseudo }) => pseudo === registered.frame.pseudo),
      ).toMatchObject([
        {
          identityKey: registered.identity.publicKey,
          signedPrekey: registered.frame.signedPrekey,
          oneTimePrekeyCount: 2,
          oneTimePrekeyIds: [1, 2],
        },
      ]);
    }

    // Keys move: a bundle is served, one-time prekeys are added, and a name
    // nobody took is asked for, which changes nothing.
    second.connection.send({ type: 'bundle.request', pseudo: 'constructor' });
    await first.connection.waitForEvent('bundle.served');
    third.connection.send({
      type: 'prekeys.add',
      oneTimePrekeys: [{ id: 7, publicKey: third.frame.signedPrekey.publicKey }],
    });
    await first.connection.waitForEvent('prekeys.added');
    first.connection.send({ type: 'bundle.request', pseudo: 'hasOwnProperty' });
    expect(await first.connection.waitFor('bundle.response')).toEqual({
      type: 'bundle.response',
      pseudo: 'hasOwnProperty',
      bundle: null,
    });

    // An envelope between two of them, under a client identifier of the
    // same kind, waits and is then acknowledged.
    second.connection.send({
      type: 'envelope.send',
      recipient: 'toString',
      payload: PAYLOAD,
      clientId: 'constructor',
    });
    const accepted = await second.connection.waitFor('envelope.accepted');
    await first.connection.waitForEvent('envelope.delivered');
    const pending = await first.connection.subscribe();
    expect(toServerViewSnapshot(pending)).toEqual(await readTables(roomId));
    expect(pending.envelopes).toMatchObject([
      { id: accepted.id, sender: '__proto__', recipient: 'toString' },
    ]);
    third.connection.send({ type: 'envelope.ack', id: accepted.id });
    await first.connection.waitForEvent('envelope.acknowledged');
    const end = await first.connection.subscribe();
    expect(toServerViewSnapshot(end)).toEqual(await readTables(roomId));
    expect(end.envelopes).toEqual([]);
    expect(
      end.participants.map(({ pseudo, oneTimePrekeyIds }) => [pseudo, oneTimePrekeyIds]),
    ).toEqual(
      expect.arrayContaining([
        ['constructor', [2]],
        ['__proto__', [1, 2]],
        ['toString', [1, 2, 7]],
      ]),
    );

    // The events name them as the relay stored them.
    const events = first.connection.events();
    const rowOf = (name: string) => everyone.participants.find(({ pseudo }) => pseudo === name);
    expect(events.map((frame) => frame.event)).toEqual([
      { kind: 'participant.registered', participant: rowOf('__proto__') },
      { kind: 'connection.opened', pseudo: '__proto__', step: 'register' },
      { kind: 'participant.registered', participant: rowOf('toString') },
      { kind: 'connection.opened', pseudo: 'toString', step: 'register' },
      { kind: 'bundle.served', requester: '__proto__', target: 'constructor', oneTimePrekeyId: 1 },
      { kind: 'prekeys.added', pseudo: 'toString', oneTimePrekeyIds: [7] },
      { kind: 'envelope.stored', envelope: pending.envelopes[0] },
      { kind: 'envelope.delivered', id: accepted.id, recipient: 'toString' },
      { kind: 'envelope.acknowledged', id: accepted.id, recipient: 'toString' },
    ]);

    // The client's reduction follows: first snapshot plus events equals each
    // later snapshot.
    for (const next of [everyone, pending, end]) {
      const applied = events.filter((frame) => frame.seq <= next.seq);
      expect(reduce(toServerViewSnapshot(start), applied)).toEqual(toServerViewSnapshot(next));
    }
  });
});

describe('leak detector', () => {
  const secret = utf8(MARKER);

  it.each([
    ['UTF-8 text', MARKER],
    ['a fragment of the text', MARKER.slice(20, 40)],
    ['lower-case hexadecimal', hex(secret)],
    ['upper-case hexadecimal', hex(secret).toUpperCase()],
    ['base64', base64(secret)],
    ['base64url', encodeBase64Url(secret)],
    ['base64url at another alignment', encodeBase64Url(Uint8Array.of(0x78, ...secret))],
    ['base64url at a third alignment', encodeBase64Url(Uint8Array.of(0x78, 0x79, ...secret))],
    ['a base64url value cut at its start', encodeBase64Url(secret).slice(5)],
  ])('finds the marker carried as %s', (_label, carried) => {
    const frame = JSON.stringify({ type: 'envelope.deliver', payload: carried });

    expect(leaks(frame, secret)).toBe(true);
  });

  it('finds the marker in a property name', () => {
    expect(leaks(JSON.stringify({ [encodeBase64Url(secret)]: 1 }), secret)).toBe(true);
  });

  it('finds nothing in a frame that carries only its ciphertext', async () => {
    const { payloads } = await encryptForRelay([MARKER]);
    const frame = JSON.stringify({ type: 'envelope.deliver', payload: payloads[0] });

    expect(leaks(frame, secret)).toBe(false);
  });
});

describe('what the relay emits', () => {
  it('never contains the plaintext, nor any key but the published public keys', async () => {
    const roomId = createRoomId();
    const long = `${MARKER} / `.repeat(6);
    const { payloads, decryptAll } = await encryptForRelay([MARKER, long, MARKER]);
    expect((payloads[1] ?? '').length).toBeGreaterThan(SERVER_VIEW_PAYLOAD_PREVIEW_CHARS);

    const alice = await register(roomId, 'alice');
    await alice.connection.subscribe();
    const bob = await register(roomId, 'bob');
    const carol = await register(roomId, 'carol');
    await carol.connection.subscribe();
    await bob.connection.subscribe();
    alice.connection.send({ type: 'bundle.request', pseudo: 'bob' });

    // First envelope: Bob is connected. The next two wait for him.
    alice.connection.send({
      type: 'envelope.send',
      recipient: 'bob',
      payload: payloads[0] ?? '',
      clientId: 'msg-0',
    });
    const first = await bob.connection.waitFor('envelope.deliver');
    bob.connection.close();
    await carol.connection.waitForEvent('connection.closed');
    for (const index of [1, 2]) {
      alice.connection.send({
        type: 'envelope.send',
        recipient: 'bob',
        payload: payloads[index] ?? '',
        clientId: `msg-${String(index)}`,
      });
    }
    await carol.connection.waitForEvent('envelope.stored');
    await carol.connection.waitForEvent('envelope.stored');
    const pending = await carol.connection.subscribe();
    expect(pending.envelopes).toHaveLength(3);
    expect(pending.envelopes[1]).toMatchObject({ payloadTruncated: true });

    const bobAgain = await reconnect(roomId, 'bob', bob.identity);
    const redelivered: string[] = [];
    for (let count = 0; count < 3; count += 1) {
      const delivered = await bobAgain.waitFor('envelope.deliver');
      redelivered.push(delivered.payload);
      bobAgain.send({ type: 'envelope.ack', id: delivered.id });
    }
    await bobAgain.subscribe();
    for (let count = 0; count < 3; count += 1) {
      await carol.connection.waitForEvent('envelope.acknowledged');
    }
    await alice.connection.subscribe();
    await alice.connection.settle();

    // The relayed payloads are the real ciphertexts: Bob reads the marker.
    expect(first.payload).toBe(payloads[0]);
    expect(decryptAll(redelivered)).toEqual([MARKER, long, MARKER]);

    const connections: TestConnection[] = [
      alice.connection,
      bob.connection,
      bobAgain,
      carol.connection,
    ];
    const rawFrames = connections.flatMap((connection) => connection.raw);
    const kinds = new Set(
      connections.flatMap((connection) =>
        connection.frames.map((frame) =>
          frame.type === 'serverview.event' ? frame.event.kind : frame.type,
        ),
      ),
    );
    // Every kind of frame that can carry envelope data was observed.
    for (const kind of [
      'serverview.snapshot',
      'envelope.stored',
      'envelope.delivered',
      'envelope.acknowledged',
      'envelope.deliver',
      'envelope.accepted',
      'bundle.response',
      'bundle.served',
      'participant.registered',
      'presence',
    ]) {
      expect(kinds).toContain(kind);
    }

    // 1. No plaintext, in any encoding, in any frame.
    const secret = utf8(MARKER);
    expect(rawFrames.filter((raw) => leaks(raw, secret))).toEqual([]);

    // 2. No field outside the shared schemas, and no secret-looking name.
    for (const connection of connections) {
      expect(connection.raw.map((raw) => JSON.parse(raw) as unknown)).toEqual(connection.frames);
    }
    const everyString = rawFrames.map((raw) => stringsOf(JSON.parse(raw)));
    const names = new Set(everyString.flatMap((strings) => strings.names));
    expect([...names].filter((name) => SECRET_NAME_PATTERN.test(name))).toEqual([]);

    // 3. Every 32-byte value is a published public key or a challenge nonce.
    const registrations = [alice.frame, bob.frame, carol.frame];
    const known = new Set([
      ...registrations.flatMap(publishedKeys),
      ...connections.flatMap((connection) =>
        connection.frames.flatMap((frame) => (frame.type === 'challenge' ? [frame.nonce] : [])),
      ),
    ]);
    const keySized = everyString
      .flatMap((strings) => strings.values)
      .filter((value) => decodeBase64Url(value)?.length === PUBLIC_KEY_BYTES);
    expect(keySized.length).toBeGreaterThan(0);
    expect(keySized.filter((value) => !known.has(value))).toEqual([]);

    // 4. No private key of the participants, in any encoding.
    for (const { secretKey } of [alice.identity, bob.identity, carol.identity]) {
      expect(rawFrames.filter((raw) => leaks(raw, secretKey))).toEqual([]);
    }
  });
});
