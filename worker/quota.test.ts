/**
 * Tests of what the relay does once a free daily quota is used up, run
 * inside the local Workers runtime: the recognition of the error, then the
 * relay closing a connection it cannot serve with the close code that tells
 * the client to wait for the daily reset.
 *
 * A quota cannot be used up in a test: one operation of the room's relay
 * instance is made to throw the error such a quota is assumed to produce
 * (`breakRelay`). What the Worker answers on its own routes is tested in
 * `index.test.ts`.
 */
import { exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';

import { CLOSE_CODE_QUOTA_EXCEEDED } from '../src/shared/limits.ts';
import { isQuotaError } from './quota.ts';
import {
  breakRelay,
  closeOpenConnections,
  connect,
  createRoomId,
  ORIGIN,
  repairRelay,
  TestConnection,
  WAIT_TIMEOUT_MS,
} from './test-support.ts';

/** Error message of an exhausted free quota, in the wording the relay recognises. */
const QUOTA_MESSAGE = 'Exceeded allowed rows written in Durable Objects free tier.';

/** Error message of an ordinary storage failure. */
const OTHER_MESSAGE = 'database or disk is full: SQLITE_FULL';

afterEach(closeOpenConnections);

/**
 * Waits for the relay to close a connection.
 *
 * @param connection - Connection expected to be closed.
 * @returns The close code.
 * @throws {Error} When the relay does not close it within `WAIT_TIMEOUT_MS`.
 */
function closeCodeOf(connection: TestConnection): Promise<number> {
  return Promise.race([
    connection.closed,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => {
        reject(new Error('The relay did not close the connection'));
      }, WAIT_TIMEOUT_MS);
    }),
  ]);
}

describe('isQuotaError', () => {
  it.each([
    'Exceeded allowed duration in Durable Objects free tier.',
    'Exceeded allowed rows read in Durable Objects free tier.',
    'Exceeded allowed rows written in Durable Objects free tier.',
    'EXCEEDED ALLOWED REQUESTS IN DURABLE OBJECTS FREE TIER',
    'Free tier limit exceeded for this account',
  ])('recognises %j', (message) => {
    expect(isQuotaError(new Error(message))).toBe(true);
  });

  it.each([
    'database or disk is full: SQLITE_FULL',
    'Durable Object is overloaded. Too many requests queued.',
    'Durable Object reset because its code was updated.',
    'Exceeded CPU time limit',
    'This feature is not available on the free tier',
    'Network connection lost.',
    '',
  ])('does not recognise %j', (message) => {
    expect(isQuotaError(new Error(message))).toBe(false);
  });

  it.each([
    ['a string', 'Exceeded allowed duration in Durable Objects free tier.'],
    ['an object with a message', { message: 'Exceeded allowed duration in free tier' }],
    ['null', null],
    ['undefined', undefined],
  ])('does not recognise %s that is not an Error', (_label, value) => {
    expect(isQuotaError(value)).toBe(false);
  });
});

describe('a connection the relay cannot prepare', () => {
  it('is accepted, gets no challenge and is closed with the quota code', async () => {
    const roomId = createRoomId();
    await breakRelay(roomId, 'recordActivity', QUOTA_MESSAGE);

    const response = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });
    // A browser can only read a close code: the upgrade has to succeed.
    expect(response.status).toBe(101);
    if (response.webSocket === null) {
      throw new Error('The relay did not accept the upgrade');
    }
    const connection = new TestConnection(response.webSocket);

    expect(await closeCodeOf(connection)).toBe(CLOSE_CODE_QUOTA_EXCEEDED);
    expect(connection.frames).toEqual([]);
  });

  it('is served again once the quota is back', async () => {
    const roomId = createRoomId();
    await breakRelay(roomId, 'recordActivity', QUOTA_MESSAGE);
    const refused = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });
    refused.webSocket?.accept();
    await repairRelay(roomId, 'recordActivity');

    const { nonce } = await connect(roomId);

    expect(nonce).not.toBe('');
  });

  it('gets the Worker 503 "unavailable", not the quota code, for any other failure', async () => {
    const roomId = createRoomId();
    await breakRelay(roomId, 'recordActivity', OTHER_MESSAGE);

    const response = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });

    expect(response.status).toBe(503);
    expect(response.webSocket).toBeNull();
    expect(await response.json()).toEqual({ status: 'unavailable' });
  });
});

describe('a frame the relay cannot handle', () => {
  it('closes the connection with the quota code, without an error frame', async () => {
    const roomId = createRoomId();
    const { connection } = await connect(roomId);
    await breakRelay(roomId, 'dispatch', QUOTA_MESSAGE);

    connection.send({ type: 'hello', pseudo: 'alice' });

    expect(await closeCodeOf(connection)).toBe(CLOSE_CODE_QUOTA_EXCEEDED);
    expect(connection.frames.map((frame) => frame.type)).toEqual(['challenge']);
    // Nothing of the error reached the client.
    expect(connection.raw.join('')).not.toContain('free tier');
  });

  it('keeps the connection open and answers INTERNAL_ERROR for any other failure', async () => {
    const roomId = createRoomId();
    const { connection } = await connect(roomId);
    await breakRelay(roomId, 'dispatch', OTHER_MESSAGE);

    connection.send({ type: 'hello', pseudo: 'alice' });
    const error = await connection.waitFor('error');
    await repairRelay(roomId, 'dispatch');
    connection.send({ type: 'hello', pseudo: 'alice' });
    const ack = await connection.waitFor('hello.ack');

    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message).not.toContain('SQLITE_FULL');
    expect(ack).toEqual({ type: 'hello.ack', pseudo: 'alice', registered: false });
  });
});
