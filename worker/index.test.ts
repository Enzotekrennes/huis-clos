/**
 * Tests of the Worker routes, run inside the local Workers runtime against
 * the Worker's own `fetch` handler: the health check and its stable format,
 * the filters applied to a WebSocket upgrade before it reaches the relay,
 * what both routes answer when the relay cannot be called, the security
 * headers every response carries, refusals included, and the configuration
 * of the validation library the Worker loads first.
 *
 * A free daily quota cannot be used up in a test: the relay instance is made
 * to throw the error such a quota is assumed to produce (`breakRelay`).
 */
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { relayHealthSchema } from '../src/shared/health.ts';
import { MAX_CONNECTIONS_PER_ROOM } from '../src/shared/limits.ts';
import { SECURITY_HEADERS } from '../src/shared/security-headers.ts';
import { breakRelay, createRoomId, repairRelay } from './test-support.ts';

/** Origin of the deployment in these tests. */
const ORIGIN = 'https://huis-clos.test';

/** A well-formed room identifier. */
const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/** Name of the relay instance the health check calls (see `index.ts`). */
const HEALTH_PROBE_NAME = 'health-probe';

/** Error message of an exhausted free quota, in the wording the Worker recognises. */
const QUOTA_MESSAGE = 'Exceeded allowed duration in Durable Objects free tier.';

/** Error message of an ordinary failure, with a detail that must never leave the Worker. */
const OTHER_MESSAGE = 'Internal failure in secret-room-42';

/** Number of seconds in a day: upper bound of `Retry-After`. */
const SECONDS_PER_DAY = 24 * 60 * 60;

/**
 * Asks the health check while the instance it calls throws.
 *
 * @param message - Message of the error the instance throws.
 * @returns The Worker's response.
 */
async function healthWhileRelayThrows(message: string): Promise<Response> {
  await breakRelay(HEALTH_PROBE_NAME, 'fetch', message);
  try {
    return await exports.default.fetch(`${ORIGIN}/api/health`);
  } finally {
    await repairRelay(HEALTH_PROBE_NAME, 'fetch');
  }
}

/**
 * Sends a WebSocket upgrade to the Worker.
 *
 * @param url - Full request URL.
 * @param origin - Value of the `Origin` header, or `null` to omit it.
 * @returns The Worker's response; its socket, if any, is closed at once.
 */
async function upgrade(url: string, origin: string | null): Promise<Response> {
  const headers = new Headers({ Upgrade: 'websocket' });
  if (origin !== null) {
    headers.set('Origin', origin);
  }
  const response = await exports.default.fetch(url, { headers });
  if (response.webSocket !== null) {
    response.webSocket.accept();
    response.webSocket.close(1000);
  }
  return response;
}

describe('GET /api/health', () => {
  it('answers 200 with the JSON status', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('is never cached and says nothing but the status', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/health`);
    const body: unknown = await response.json();

    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBeNull();
    expect(relayHealthSchema.parse(body)).toEqual(body);
  });

  it('answers 503 "quota-exceeded" when the relay refuses for an exhausted quota', async () => {
    const response = await healthWhileRelayThrows(QUOTA_MESSAGE);
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(text)).toEqual({ status: 'quota-exceeded' });
    expect(relayHealthSchema.safeParse(JSON.parse(text)).success).toBe(true);
    // Seconds until the next 00:00 UTC.
    const retryAfter = Number(response.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(SECONDS_PER_DAY);
  });

  it('answers 503 "unavailable", without any detail, when the relay fails otherwise', async () => {
    const response = await healthWhileRelayThrows(OTHER_MESSAGE);
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ status: 'unavailable' });
    expect(response.headers.get('retry-after')).toBeNull();
    expect(text).not.toContain('secret-room-42');
    expect(text).not.toContain('Internal failure');
  });

  it('answers "ok" again once the relay works', async () => {
    await healthWhileRelayThrows(QUOTA_MESSAGE);

    const response = await exports.default.fetch(`${ORIGIN}/api/health`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('rejects other methods with 405', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/health`, { method: 'POST' });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });
});

describe('GET /ws/<roomId>', () => {
  it('upgrades a same-origin request to a WebSocket', async () => {
    const response = await upgrade(`${ORIGIN}/ws/${ROOM_ID}`, ORIGIN);

    expect(response.status).toBe(101);
    expect(response.webSocket).not.toBeNull();
  });

  it('answers 426 when the request is not a WebSocket upgrade', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/ws/${ROOM_ID}`, {
      headers: { Origin: ORIGIN },
    });

    expect(response.status).toBe(426);
    expect(response.headers.get('upgrade')).toBe('websocket');
  });

  it.each([
    'some-room',
    'A'.repeat(21),
    'A'.repeat(23),
    `${'A'.repeat(21)}!`,
    `${ROOM_ID}/extra`,
    '',
  ])('answers 400 for the malformed room identifier %j', async (roomId) => {
    const response = await upgrade(`${ORIGIN}/ws/${roomId}`, ORIGIN);

    expect(response.status).toBe(400);
  });

  it.each([
    ['a foreign origin', 'https://evil.example'],
    ['the same host on another scheme', 'http://huis-clos.test'],
    ['the same host on another port', 'https://huis-clos.test:8443'],
    ['a subdomain', 'https://app.huis-clos.test'],
    ['a loopback page against the deployed relay', 'http://localhost:5173'],
    ['an opaque origin', 'null'],
    ['no Origin header', null],
  ])('answers 403 for %s', async (_label, origin) => {
    const response = await upgrade(`${ORIGIN}/ws/${ROOM_ID}`, origin);

    expect(response.status).toBe(403);
    expect(response.webSocket).toBeNull();
  });

  it('accepts a local page on another port than the local relay', async () => {
    const response = await upgrade(`http://127.0.0.1:8787/ws/${ROOM_ID}`, 'http://localhost:5173');

    expect(response.status).toBe(101);
  });

  it('rejects a foreign origin against a local relay', async () => {
    const response = await upgrade(`http://localhost:8787/ws/${ROOM_ID}`, 'https://evil.example');

    expect(response.status).toBe(403);
  });

  it('rejects other methods with 405', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/ws/${ROOM_ID}`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
    });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it.each([
    ['"quota-exceeded" for an exhausted quota', QUOTA_MESSAGE, 'quota-exceeded'],
    ['"unavailable" for any other failure', OTHER_MESSAGE, 'unavailable'],
  ] as const)('answers 503 %s of the relay, not an error page', async (_label, message, status) => {
    const roomId = createRoomId();
    await breakRelay(roomId, 'fetch', message);

    const response = await upgrade(`${ORIGIN}/ws/${roomId}`, ORIGIN);
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(response.webSocket).toBeNull();
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(text)).toEqual({ status });
    expect(response.headers.has('retry-after')).toBe(status === 'quota-exceeded');
    expect(text).not.toContain('secret-room-42');
    expect(text).not.toContain('free tier');
  });
});

describe('other routes', () => {
  it('answers 404 on an unknown API path', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/unknown`);

    expect(response.status).toBe(404);
  });
});

describe('security headers', () => {
  /**
   * Reads the security headers a response carries.
   *
   * @param response - Response of the Worker.
   * @returns The value of each header of `SECURITY_HEADERS`, by name; `null`
   *   for a header the response lacks.
   */
  function securityHeadersOf(response: Response): Record<string, string | null> {
    return Object.fromEntries(
      Object.keys(SECURITY_HEADERS).map((name) => [name, response.headers.get(name)]),
    );
  }

  it('sets them on the health check, without losing its own headers', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/health`);

    expect(response.status).toBe(200);
    expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it.each([
    ['a foreign origin (403)', `${ORIGIN}/ws/${ROOM_ID}`, 'https://evil.example', 403],
    ['a missing origin (403)', `${ORIGIN}/ws/${ROOM_ID}`, null, 403],
    ['a malformed room identifier (400)', `${ORIGIN}/ws/not-a-room`, ORIGIN, 400],
  ] as const)('sets them on the refusal of %s', async (_label, url, origin, status) => {
    const response = await upgrade(url, origin);

    expect(response.status).toBe(status);
    expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
  });

  it.each([
    ['a request that is not an upgrade (426)', {}, 426],
    ['another method (405)', { method: 'POST' }, 405],
  ] as const)('sets them on the refusal of %s', async (_label, init, status) => {
    const response = await exports.default.fetch(`${ORIGIN}/ws/${ROOM_ID}`, {
      ...init,
      headers: { Origin: ORIGIN },
    });

    expect(response.status).toBe(status);
    expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
    // The header of the refusal itself is kept.
    expect(response.headers.has(status === 426 ? 'upgrade' : 'allow')).toBe(true);
  });

  it('sets them on an unknown path and on a health check refused for its method', async () => {
    const unknown = await exports.default.fetch(`${ORIGIN}/api/unknown`);
    const wrongMethod = await exports.default.fetch(`${ORIGIN}/api/health`, { method: 'POST' });

    expect(securityHeadersOf(unknown)).toEqual(SECURITY_HEADERS);
    expect(securityHeadersOf(wrongMethod)).toEqual(SECURITY_HEADERS);
    expect(wrongMethod.headers.get('allow')).toBe('GET');
  });

  it('sets them on a refusal that comes from the relay itself', async () => {
    const roomId = createRoomId();
    const sockets: WebSocket[] = [];
    for (let index = 0; index < MAX_CONNECTIONS_PER_ROOM; index += 1) {
      const accepted = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, {
        headers: { Upgrade: 'websocket', Origin: ORIGIN },
      });
      if (accepted.webSocket === null) {
        throw new Error(`Upgrade refused with status ${String(accepted.status)}`);
      }
      accepted.webSocket.accept();
      sockets.push(accepted.webSocket);
    }

    const response = await upgrade(`${ORIGIN}/ws/${roomId}`, ORIGIN);
    for (const socket of sockets) {
      socket.close(1000);
    }

    expect(response.status).toBe(429);
    expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
  });

  it('sets them when the relay cannot be called', async () => {
    const roomId = createRoomId();
    await breakRelay(roomId, 'fetch', OTHER_MESSAGE);

    const response = await upgrade(`${ORIGIN}/ws/${roomId}`, ORIGIN);

    expect(response.status).toBe(503);
    expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
    expect(await response.json()).toEqual({ status: 'unavailable' });
  });

  it('leaves an accepted WebSocket upgrade as the relay built it', async () => {
    const response = await upgrade(`${ORIGIN}/ws/${ROOM_ID}`, ORIGIN);

    expect(response.status).toBe(101);
    expect(response.webSocket).not.toBeNull();
  });
});

describe('validation library', () => {
  it('is configured by the Worker never to compile its parsers', async () => {
    // Answering a request proves the Worker module, hence its first import, is loaded.
    const response = await exports.default.fetch(`${ORIGIN}/api/health`);

    expect(response.status).toBe(200);
    // The setting is the library's own, shared by every copy in the runtime.
    expect(z.config().jitless).toBe(true);
  });
});
