/**
 * Checks of the relay's public entry points, played from outside the browser
 * with a raw WebSocket client: a valid frame is accepted, an invalid frame, an
 * unauthenticated frame, a foreign origin or a malformed room address is
 * refused.
 *
 * These are the relay's answers to what F1 and F2 rely on: the relay only
 * accepts well-formed frames from a participant that proved its identity.
 */
import { expect, test } from '@playwright/test';

import { RelaySocket, RelaySpy, isFrame, roomSocketUrl } from './support/relay-spy.ts';

/** A well-formed room identifier that no test room uses. */
const FRESH_ROOM = 'Zm9vYmFyYmF6cXV4MTIzNA';

/** Frame size limit of the relay, in bytes. */
const MAX_FRAME_BYTES = 16 * 1024;

/**
 * Builds a random room identifier of the valid shape.
 *
 * @returns A 22-character base64url identifier.
 */
function randomRoomId(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
}

/**
 * Opens a socket on a fresh room and waits for the relay's challenge.
 *
 * @param origin - Origin of the app.
 * @returns A socket ready to receive frames.
 */
async function openFreshSocket(origin: string): Promise<RelaySocket> {
  const socket = new RelaySocket(roomSocketUrl(origin, randomRoomId()), origin);
  await socket.opened();
  await socket.waitFor((frame) => isFrame(frame, 'challenge'));
  return socket;
}

test.describe('relay entry points', () => {
  test('a foreign origin or no origin is refused before the upgrade', async ({ baseURL }) => {
    const origin = baseURL ?? '';
    for (const refusedOrigin of ['https://example.org', null]) {
      const socket = new RelaySocket(roomSocketUrl(origin, FRESH_ROOM), refusedOrigin);
      await expect(socket.opened()).rejects.toThrow('refused');
    }
  });

  test('a malformed room identifier and a plain request are refused over HTTP', async ({
    request,
  }) => {
    expect((await request.get('/ws/not-a-room')).status()).toBe(400);
    expect((await request.get(`/ws/${FRESH_ROOM}`)).status()).toBe(426);
    expect((await request.get('/api/unknown')).status()).toBe(404);
  });

  test('invalid, unknown and oversized frames get a coded error', async ({ baseURL }) => {
    const socket = await openFreshSocket(baseURL ?? '');
    try {
      socket.send('this is not json');
      await socket.waitFor((frame) => hasCode(frame, 'INVALID_FRAME'));
      socket.send({ type: 'no.such.frame' });
      socket.send({ type: 'hello', pseudo: 'Alice', unexpected: true });
      socket.send({ type: 'hello', pseudo: 'not valid!' });
      await expect
        .poll(() => socket.received.filter((frame) => hasCode(frame, 'INVALID_FRAME')).length)
        .toBe(4);
      socket.send({ type: 'envelope.send', recipient: 'Bob', payload: 'A', clientId: 'x' });
      await socket.waitFor((frame) => hasCode(frame, 'NOT_AUTHENTICATED'));
      socket.send('x'.repeat(MAX_FRAME_BYTES + 1));
      await socket.waitFor((frame) => hasCode(frame, 'FRAME_TOO_LARGE'));
    } finally {
      socket.close();
    }
  });

  test('a registration signed by another key is refused and registers nothing', async ({
    baseURL,
  }) => {
    const socket = await openFreshSocket(baseURL ?? '');
    try {
      const key = 'A'.repeat(43);
      socket.send({
        type: 'register',
        pseudo: 'Mallory',
        identityKey: key,
        signedPrekey: { id: 1, publicKey: key, signature: 'A'.repeat(86) },
        oneTimePrekeys: [],
        challengeSignature: 'A'.repeat(86),
      });
      await socket.waitFor((frame) => hasCode(frame, 'INVALID_CHALLENGE_SIGNATURE'));
      socket.send({ type: 'hello', pseudo: 'Mallory' });
      const answer = await socket.waitFor<{ registered: boolean }>((frame) =>
        isFrame(frame, 'hello.ack'),
      );
      expect(answer.registered).toBe(false);
    } finally {
      socket.close();
    }
  });

  test('a fourth participant is refused: a room holds three', async ({ baseURL }) => {
    const origin = baseURL ?? '';
    const roomId = randomRoomId();
    const spies: RelaySpy[] = [];
    try {
      for (const pseudo of ['Alice', 'Bob', 'Carol']) {
        spies.push(await RelaySpy.join(origin, roomId, pseudo));
      }
      await expect(RelaySpy.join(origin, roomId, 'Dave')).rejects.toThrow('ROOM_FULL');
    } finally {
      for (const spy of spies) {
        spy.close();
      }
    }
  });
});

/**
 * Tells whether a frame is a relay error with a given code.
 *
 * @param frame - Parsed frame.
 * @param code - Expected stable error code.
 * @returns `true` for an `error` frame carrying that code.
 */
function hasCode(frame: unknown, code: string): boolean {
  return isFrame(frame, 'error') && (frame as { code?: unknown }).code === code;
}
