/**
 * Unit tests of the send budget: when the next frame may leave.
 */
import { describe, expect, it } from 'vitest';

import { SEND_BUDGET_FRAMES, SEND_WINDOW_MS } from './constants.ts';
import { sendDelay } from './pacing.ts';

/**
 * Builds the send times of a burst.
 *
 * @param count - Number of frames.
 * @param at - Instant they were all sent at.
 * @returns The send times, oldest first.
 */
function burst(count: number, at: number): number[] {
  return Array.from({ length: count }, () => at);
}

describe('sendDelay', () => {
  it('lets frames leave at once while the budget is not used up', () => {
    expect(sendDelay([], 0)).toBe(0);
    expect(sendDelay(burst(SEND_BUDGET_FRAMES - 1, 100), 100)).toBe(0);
  });

  it('waits until the oldest frame of a full budget leaves the window', () => {
    const sentAt = burst(SEND_BUDGET_FRAMES, 100);

    expect(sendDelay(sentAt, 100)).toBe(SEND_WINDOW_MS);
    expect(sendDelay(sentAt, 100 + SEND_WINDOW_MS - 1)).toBe(1);
    expect(sendDelay(sentAt, 100 + SEND_WINDOW_MS)).toBe(0);
  });

  it('only counts the most recent frames', () => {
    const sentAt = [0, ...burst(SEND_BUDGET_FRAMES - 1, 5_000)];

    expect(sendDelay(sentAt, 5_000)).toBe(SEND_WINDOW_MS - 5_000);
    expect(sendDelay([...sentAt, SEND_WINDOW_MS], SEND_WINDOW_MS)).toBe(5_000);
  });
});
