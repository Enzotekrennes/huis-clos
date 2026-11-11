/**
 * Tests of the health check contract: the body schema and the instant the
 * daily quotas start over.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { nextQuotaResetAt, relayHealthSchema } from './health.ts';

describe('relayHealthSchema', () => {
  it.each(['ok', 'quota-exceeded', 'unavailable'] as const)('accepts the status %s', (status) => {
    expect(relayHealthSchema.parse({ status })).toEqual({ status });
  });

  it('drops fields it does not know', () => {
    expect(relayHealthSchema.parse({ status: 'ok', region: 'cdg' })).toEqual({ status: 'ok' });
  });

  it.each([
    ['an unknown status', { status: 'degraded' }],
    ['a missing status', {}],
    ['a status that is not text', { status: 1027 }],
    ['a body that is not an object', 'ok'],
    ['null', null],
  ])('rejects %s', (_label, body) => {
    expect(relayHealthSchema.safeParse(body).success).toBe(false);
  });
});

describe('nextQuotaResetAt', () => {
  it('is the next 00:00 UTC, whatever the time of day', () => {
    const midnight = Date.UTC(2026, 10, 12);

    expect(nextQuotaResetAt(Date.UTC(2026, 10, 11, 0, 0, 1))).toBe(midnight);
    expect(nextQuotaResetAt(Date.UTC(2026, 10, 11, 13, 37))).toBe(midnight);
    expect(nextQuotaResetAt(midnight - 1)).toBe(midnight);
  });

  it('is a full day later at 00:00 UTC exactly: the reset is strictly in the future', () => {
    const midnight = Date.UTC(2026, 10, 12);

    expect(nextQuotaResetAt(midnight)).toBe(Date.UTC(2026, 10, 13));
  });

  it('crosses the end of a month and of a year', () => {
    expect(nextQuotaResetAt(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe(Date.UTC(2027, 0, 1));
  });
});
