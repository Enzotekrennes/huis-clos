/**
 * Unit tests of the send budgets: when the next frame, and the next snapshot
 * request, may leave.
 */
import { describe, expect, it } from 'vitest';

import {
  SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../../shared/limits.ts';
import {
  SEND_BUDGET_FRAMES,
  SEND_WINDOW_MS,
  SNAPSHOT_REQUEST_BUDGET,
  SNAPSHOT_REQUEST_WINDOW_MS,
} from './constants.ts';
import { sendDelay, snapshotRequestDelay } from './pacing.ts';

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

describe('snapshotRequestDelay', () => {
  it('asks for no more snapshots than the relay serves, over a slightly longer window', () => {
    expect(SNAPSHOT_REQUEST_BUDGET).toBe(SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW);
    expect(SNAPSHOT_REQUEST_WINDOW_MS).toBeGreaterThan(SERVER_VIEW_SNAPSHOT_WINDOW_MS);
  });

  it('lets requests leave at once while the budget is not used up', () => {
    expect(snapshotRequestDelay([], 0)).toBe(0);
    expect(snapshotRequestDelay(burst(SNAPSHOT_REQUEST_BUDGET - 1, 100), 100)).toBe(0);
  });

  it('waits until the oldest request of a full budget leaves the window', () => {
    const requestedAt = burst(SNAPSHOT_REQUEST_BUDGET, 100);

    expect(snapshotRequestDelay(requestedAt, 100)).toBe(SNAPSHOT_REQUEST_WINDOW_MS);
    expect(snapshotRequestDelay(requestedAt, 100 + SNAPSHOT_REQUEST_WINDOW_MS - 1)).toBe(1);
    expect(snapshotRequestDelay(requestedAt, 100 + SNAPSHOT_REQUEST_WINDOW_MS)).toBe(0);
  });

  it('only counts the most recent requests', () => {
    const requestedAt = [0, ...burst(SNAPSHOT_REQUEST_BUDGET - 1, 20_000)];

    expect(snapshotRequestDelay(requestedAt, 20_000)).toBe(SNAPSHOT_REQUEST_WINDOW_MS - 20_000);
    expect(
      snapshotRequestDelay(
        [...requestedAt, SNAPSHOT_REQUEST_WINDOW_MS],
        SNAPSHOT_REQUEST_WINDOW_MS,
      ),
    ).toBe(20_000);
  });
});
