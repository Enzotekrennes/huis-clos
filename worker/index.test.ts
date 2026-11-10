/**
 * Tests of the Worker routes, run inside the local Workers runtime against
 * the Worker's own `fetch` handler: health check and the filters applied to
 * a WebSocket upgrade before it reaches the relay.
 */
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

/** Origin of the deployment in these tests. */
const ORIGIN = 'https://huis-clos.test';

/** A well-formed room identifier. */
const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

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
});

describe('other routes', () => {
  it('answers 404 on an unknown API path', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/unknown`);

    expect(response.status).toBe(404);
  });
});
