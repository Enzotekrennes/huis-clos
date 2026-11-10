/**
 * Tests of the Worker routes, run inside the local Workers runtime against
 * the Worker's own `fetch` handler.
 */
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

/** Origin used to build request URLs; the Worker only reads the path. */
const ORIGIN = 'https://huis-clos.test';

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

describe('other routes', () => {
  it('answers 501 on the WebSocket endpoint, not implemented yet', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/ws/some-room`);

    expect(response.status).toBe(501);
  });

  it('answers 404 on an unknown API path', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/unknown`);

    expect(response.status).toBe(404);
  });
});
