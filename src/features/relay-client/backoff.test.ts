/**
 * Unit tests of the reconnection delay: growth, cap and jitter bounds.
 */
import { describe, expect, it } from 'vitest';

import { reconnectDelay } from './backoff.ts';
import {
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_JITTER_RATIO,
  RECONNECT_MAX_DELAY_MS,
} from './constants.ts';

describe('reconnectDelay', () => {
  it('starts at the base delay and doubles', () => {
    expect(reconnectDelay(1, 0)).toBe(RECONNECT_BASE_DELAY_MS);
    expect(reconnectDelay(2, 0)).toBe(2 * RECONNECT_BASE_DELAY_MS);
    expect(reconnectDelay(3, 0)).toBe(4 * RECONNECT_BASE_DELAY_MS);
  });

  it.each([[6], [50], [5_000]])('never exceeds the maximum (attempt %i)', (attempt) => {
    expect(reconnectDelay(attempt, 0)).toBe(RECONNECT_MAX_DELAY_MS);
  });

  it('removes at most the jitter ratio', () => {
    const floor = RECONNECT_MAX_DELAY_MS * (1 - RECONNECT_JITTER_RATIO);

    expect(reconnectDelay(10, 0.999_999)).toBeGreaterThanOrEqual(floor);
    expect(reconnectDelay(10, 0.999_999)).toBeLessThan(reconnectDelay(10, 0.25));
    expect(reconnectDelay(10, 0.25)).toBeLessThan(RECONNECT_MAX_DELAY_MS);
  });
});
