/**
 * Unit tests of the per-connection rate limiter, with an explicit clock.
 */
import { describe, expect, it } from 'vitest';

import { RATE_LIMIT_MAX_FRAMES, RATE_LIMIT_WINDOW_MS } from '../src/shared/limits.ts';
import { consumeRateLimit, type RateLimitState } from './rate-limit.ts';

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
