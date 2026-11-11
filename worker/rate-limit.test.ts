/**
 * Unit tests of the fixed-window limiters, with an explicit clock: the
 * generic counter, the three limits built on the shared constants, and the
 * frame limiter of a connection.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_CONNECTIONS_PER_ROOM,
  MAX_NEW_CONNECTIONS_PER_WINDOW,
  NEW_CONNECTION_WINDOW_MS,
  RATE_LIMIT_MAX_FRAMES,
  RATE_LIMIT_WINDOW_MS,
  SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../src/shared/limits.ts';
import {
  consumeFixedWindow,
  consumeRateLimit,
  type FixedWindowLimit,
  type FixedWindowState,
  FRAME_LIMIT,
  NEW_CONNECTION_LIMIT,
  type RateLimitState,
  SNAPSHOT_LIMIT,
} from './rate-limit.ts';

/** Clock value of the first frame in each test. */
const START = 1_000_000;

/**
 * Feeds frames to the limiter at a fixed instant.
 *
 * @param state - Counter before the frames.
 * @param count - Number of frames to consume.
 * @param now - Clock value of every frame.
 * @returns The outcome of the last frame.
 */
function consumeMany(
  state: RateLimitState,
  count: number,
  now: number,
): ReturnType<typeof consumeRateLimit> {
  let result = consumeRateLimit(state, now);
  for (let index = 1; index < count; index += 1) {
    result = consumeRateLimit(result.state, now);
  }
  return result;
}

describe('consumeFixedWindow', () => {
  /** Three events per second: small enough to spell every step out. */
  const LIMIT: FixedWindowLimit = { maxEvents: 3, windowMs: 1_000 };
  const fresh: FixedWindowState = { windowStartedAt: 0, count: 0 };

  /**
   * Feeds events to the limiter at a fixed instant.
   *
   * @param state - Counter before the events.
   * @param count - Number of events to consume.
   * @param now - Clock value of every event.
   * @returns The outcome of the last event.
   */
  function consume(
    state: FixedWindowState,
    count: number,
    now: number,
  ): ReturnType<typeof consumeFixedWindow> {
    let result = consumeFixedWindow(state, now, LIMIT);
    for (let index = 1; index < count; index += 1) {
      result = consumeFixedWindow(result.state, now, LIMIT);
    }
    return result;
  }

  it('opens a window with the first event and allows the events up to the limit', () => {
    expect(consume(fresh, 1, START)).toEqual({
      allowed: true,
      state: { windowStartedAt: START, count: 1 },
      retryAfterMs: 0,
    });
    expect(consume(fresh, LIMIT.maxEvents, START)).toEqual({
      allowed: true,
      state: { windowStartedAt: START, count: LIMIT.maxEvents },
      retryAfterMs: 0,
    });
  });

  it('refuses the next event and tells how long the window still lasts', () => {
    const full = consume(fresh, LIMIT.maxEvents, START).state;

    expect(consumeFixedWindow(full, START, LIMIT)).toMatchObject({
      allowed: false,
      retryAfterMs: LIMIT.windowMs,
    });
    expect(consumeFixedWindow(full, START + 400, LIMIT)).toMatchObject({
      allowed: false,
      retryAfterMs: LIMIT.windowMs - 400,
    });
    expect(consumeFixedWindow(full, START + LIMIT.windowMs - 1, LIMIT)).toMatchObject({
      allowed: false,
      retryAfterMs: 1,
    });
  });

  it('allows an event again exactly when the stated delay has passed', () => {
    const full = consume(fresh, LIMIT.maxEvents, START).state;
    const refused = consumeFixedWindow(full, START + 400, LIMIT);

    expect(consumeFixedWindow(refused.state, START + 400 + refused.retryAfterMs, LIMIT)).toEqual({
      allowed: true,
      state: { windowStartedAt: START + LIMIT.windowMs, count: 1 },
      retryAfterMs: 0,
    });
  });

  it('counts refused events without extending the window', () => {
    const flooded = consume(fresh, LIMIT.maxEvents * 5, START + 300).state;

    expect(flooded).toEqual({ windowStartedAt: START + 300, count: LIMIT.maxEvents * 5 });
  });
});

describe('limits of the relay', () => {
  it('are built on the shared constants', () => {
    expect(FRAME_LIMIT).toEqual({
      maxEvents: RATE_LIMIT_MAX_FRAMES,
      windowMs: RATE_LIMIT_WINDOW_MS,
    });
    expect(SNAPSHOT_LIMIT).toEqual({
      maxEvents: SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
      windowMs: SERVER_VIEW_SNAPSHOT_WINDOW_MS,
    });
    expect(NEW_CONNECTION_LIMIT).toEqual({
      maxEvents: MAX_NEW_CONNECTIONS_PER_WINDOW,
      windowMs: NEW_CONNECTION_WINDOW_MS,
    });
  });

  it('keep one connection held at the snapshot limit all day under the daily read quota', () => {
    // Figures of the justification in `limits.ts`: 524 rows read by the
    // largest snapshot, 5 million rows read a day on the free plan.
    const rowsPerSnapshot = 524;
    const dailyRowsRead = 5_000_000;
    const windowsPerDay = (24 * 60 * 60 * 1000) / SERVER_VIEW_SNAPSHOT_WINDOW_MS;

    expect(
      SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW * windowsPerDay * rowsPerSnapshot,
    ).toBeLessThanOrEqual(dailyRowsRead);
  });

  it('serve far fewer snapshots than the frame limit alone would', () => {
    const snapshotsPerSecond = SNAPSHOT_LIMIT.maxEvents / SNAPSHOT_LIMIT.windowMs;
    const framesPerSecond = FRAME_LIMIT.maxEvents / FRAME_LIMIT.windowMs;

    expect(snapshotsPerSecond * 10).toBeLessThanOrEqual(framesPerSecond);
  });

  it('let a full room come back within one window of new connections', () => {
    expect(MAX_NEW_CONNECTIONS_PER_WINDOW).toBeGreaterThanOrEqual(MAX_CONNECTIONS_PER_ROOM);
  });
});

describe('consumeRateLimit', () => {
  const fresh: RateLimitState = { windowStartedAt: 0, frameCount: 0 };

  it('allows the frames of a window up to the limit', () => {
    const result = consumeMany(fresh, RATE_LIMIT_MAX_FRAMES, START);

    expect(result.allowed).toBe(true);
    expect(result.state).toEqual({ windowStartedAt: START, frameCount: RATE_LIMIT_MAX_FRAMES });
  });

  it('refuses the frame after the limit, until the window ends', () => {
    const full = consumeMany(fresh, RATE_LIMIT_MAX_FRAMES, START).state;

    expect(consumeRateLimit(full, START).allowed).toBe(false);
    expect(consumeRateLimit(full, START + RATE_LIMIT_WINDOW_MS - 1).allowed).toBe(false);
  });

  it('opens a new window once the previous one has elapsed', () => {
    const full = consumeMany(fresh, RATE_LIMIT_MAX_FRAMES + 5, START).state;
    const later = START + RATE_LIMIT_WINDOW_MS;

    expect(consumeRateLimit(full, later)).toEqual({
      allowed: true,
      state: { windowStartedAt: later, frameCount: 1 },
    });
  });

  it('does not extend the window when frames are refused', () => {
    const flooded = consumeMany(fresh, RATE_LIMIT_MAX_FRAMES * 3, START + 5_000).state;

    expect(flooded.windowStartedAt).toBe(START + 5_000);
  });
});
