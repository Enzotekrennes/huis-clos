/**
 * Integration test of the browser's `RelayClient` against the real
 * `RoomRelay`, inside the local Workers runtime: registration, bundle
 * request, envelope send, delivery, acknowledgement and re-authentication,
 * with real Ed25519 signatures the relay verifies.
 *
 * The client's socket factory is replaced by one that upgrades through the
 * Worker's own `fetch` handler; everything else is the production client.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';

import { RelayClient } from '../src/features/relay-client/relay-client.ts';
import type {
  DeliveredEnvelope,
  RelayClock,
  RelayConnectionState,
  RelayRegistration,
  RelaySocket,
  RelaySocketHandlers,
} from '../src/features/relay-client/types.ts';
import { encodeBase64Url } from '../src/shared/base64url.ts';
import { ROOM_ID_BYTES } from '../src/shared/limits.ts';
import type { RoomRelay } from './room-relay.ts';

/** Origin of the deployment in these tests. */
const ORIGIN = 'https://huis-clos.test';

/** Delay after which a test stops waiting for the relay, in milliseconds. */
const WAIT_TIMEOUT_MS = 2_000;

/** Close code reported when the upgrade is refused or fails. */
const CLOSE_CODE_ABNORMAL = 1006;

/** Real clock of the Workers runtime. */
const runtimeClock: RelayClock = {
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    return () => {
      clearTimeout(handle);
    };
  },
};

/** Clients opened by the current test, closed after it. */
const openClients: RelayClient[] = [];

afterEach(() => {
  for (const client of openClients.splice(0)) {
    client.close();
  }
});

/**
 * Socket factory that upgrades through the Worker instead of the network.
 *
 * @param url - URL of the room endpoint, with an HTTP scheme.
 * @param handlers - Callbacks of the client.
 * @returns A socket usable once the upgrade completed, which is always
 *   before the client sends: it only writes after the relay's challenge.
 */
function openWorkerSocket(url: string, handlers: RelaySocketHandlers): RelaySocket {
  let socket: WebSocket | null = null;
  let closeRequested = false;
  exports.default
    .fetch(url, { headers: { Upgrade: 'websocket', Origin: ORIGIN } })
    .then((response) => {
      const upgraded = response.webSocket;
      if (upgraded === null) {
        handlers.onClose(CLOSE_CODE_ABNORMAL);
        return;
      }
      upgraded.addEventListener('message', (event) => {
        handlers.onMessage(event.data);
      });
      upgraded.addEventListener('close', (event) => {
        handlers.onClose(event.code);
      });
      upgraded.accept();
      if (closeRequested) {
        upgraded.close(1000, 'Client closed');
        return;
      }
      socket = upgraded;
      handlers.onOpen();
    })
    .catch(() => {
      // A failed upgrade is what the client calls a failed connection.
      handlers.onClose(CLOSE_CODE_ABNORMAL);
    });
  return {
    send: (data) => {
      if (socket === null) {
        throw new Error('The client sent a frame before the socket was open');
      }
      socket.send(data);
    },
    close: (code, reason) => {
      closeRequested = true;
      socket?.close(code, reason);
    },
  };
}

/**
 * Creates a participant: fresh keys and a client that signs with them.
 *
 * @param roomId - Room to join.
 * @param pseudo - Pseudo to take.
 * @param secretKey - Identity key to reuse, to come back as the same pseudo.
 * @returns The client, not connected yet, and what its listeners collect.
 */
function createParticipant(roomId: string, pseudo: string, secretKey = ed25519.keygen().secretKey) {
  const signedPrekey = x25519.keygen().publicKey;
  const registration: RelayRegistration = {
    identityKey: encodeBase64Url(ed25519.getPublicKey(secretKey)),
    signedPrekey: {
      id: 1,
      publicKey: encodeBase64Url(signedPrekey),
      signature: encodeBase64Url(ed25519.sign(signedPrekey, secretKey)),
    },
    oneTimePrekeys: [{ id: 1, publicKey: encodeBase64Url(x25519.keygen().publicKey) }],
  };
  const client = new RelayClient({
    roomId,
    pseudo,
    url: `${ORIGIN}/ws/${roomId}`,
    sign: (message) => ed25519.sign(message, secretKey),
    registration: () => registration,
    createSocket: openWorkerSocket,
    clock: runtimeClock,
    random: () => 0,
  });
  openClients.push(client);
  const envelopes: DeliveredEnvelope[] = [];
  client.onEnvelope((envelope) => envelopes.push(envelope));
  return { client, secretKey, registration, envelopes };
}

/**
 * Waits for a client to reach a state.
 *
 * @param client - Client to watch.
 * @param status - Status to wait for.
 * @returns The state once reached.
 * @throws {Error} When the status is not reached within `WAIT_TIMEOUT_MS`.
 */
function waitForStatus<S extends RelayConnectionState['status']>(
  client: RelayClient,
  status: S,
): Promise<Extract<RelayConnectionState, { status: S }>> {
  /**
   * Narrows a state to the awaited status.
   *
   * @param state - State to test.
   * @returns Whether it has the awaited status.
   */
  function matches(
    state: RelayConnectionState,
  ): state is Extract<RelayConnectionState, { status: S }> {
    return state.status === status;
  }
  return new Promise((resolve, reject) => {
    const current = client.getState();
    if (matches(current)) {
      resolve(current);
      return;
    }
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`The client did not become "${status}" (${client.getState().status})`));
    }, WAIT_TIMEOUT_MS);
    const unsubscribe = client.onState((state) => {
      if (matches(state)) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(state);
      }
    });
  });
}

/**
 * Counts the envelopes stored by the relay of a room.
 *
 * @param roomId - Room to inspect.
 * @returns The number of rows of `envelopes`.
 */
function countStoredEnvelopes(roomId: string): Promise<number> {
  return runInDurableObject(env.ROOM_RELAY.getByName(roomId), (_relay: RoomRelay, state) =>
    Number(state.storage.sql.exec('SELECT COUNT(*) AS total FROM envelopes').one().total),
  );
}

describe('RelayClient against RoomRelay', () => {
  it('registers, sends, receives, acknowledges and re-authenticates', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const alice = createParticipant(roomId, 'alice');
    const bob = createParticipant(roomId, 'bob');

    alice.client.connect();
    expect(await waitForStatus(alice.client, 'online')).toMatchObject({
      step: 'register',
      oneTimePrekeyCount: 1,
    });

    const absent = await alice.client.requestBundle('bob');
    expect(absent).toBeNull();

    bob.client.connect();
    await waitForStatus(bob.client, 'online');

    const bundle = await alice.client.requestBundle('bob');
    expect(bundle).toEqual({
      identityKey: bob.registration.identityKey,
      signedPrekey: bob.registration.signedPrekey,
      oneTimePrekey: bob.registration.oneTimePrekeys[0],
    });

    const accepted = await alice.client.sendEnvelope('bob', 'b3BhcXVl', 'client-1');
    expect(accepted.duplicate).toBe(false);
    await expect(alice.client.sendEnvelope('bob', 'b3BhcXVl', 'client-1')).resolves.toEqual({
      id: accepted.id,
      duplicate: true,
    });
    await expect(alice.client.sendEnvelope('carol', 'b3BhcXVl', 'client-2')).rejects.toMatchObject({
      code: 'UNKNOWN_PARTICIPANT',
    });

    // The relay answers frames of one connection in order: once Bob's own
    // request is answered, the envelope sent before it has been delivered.
    await bob.client.requestBundle('alice');
    expect(bob.envelopes).toMatchObject([
      { id: accepted.id, sender: 'alice', payload: 'b3BhcXVl' },
    ]);
    expect(await countStoredEnvelopes(roomId)).toBe(1);

    expect(bob.client.ackEnvelope(accepted.id)).toBe(true);
    await bob.client.requestBundle('alice');
    expect(await countStoredEnvelopes(roomId)).toBe(0);

    const aliceAgain = createParticipant(roomId, 'alice', alice.secretKey);
    aliceAgain.client.connect();
    expect(await waitForStatus(aliceAgain.client, 'online')).toMatchObject({ step: 'auth' });
    expect(await waitForStatus(alice.client, 'closed')).toEqual({
      status: 'closed',
      reason: { kind: 'session-replaced' },
    });
  });

  it('is refused a pseudo bound to another identity key, and does not retry', async () => {
    const roomId = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
    const alice = createParticipant(roomId, 'alice');
    alice.client.connect();
    await waitForStatus(alice.client, 'online');

    const impostor = createParticipant(roomId, 'alice');
    impostor.client.connect();

    expect(await waitForStatus(impostor.client, 'closed')).toEqual({
      status: 'closed',
      reason: { kind: 'rejected', code: 'INVALID_CHALLENGE_SIGNATURE', step: 'auth' },
    });
    expect(alice.client.getState().status).toBe('online');
  });
});
