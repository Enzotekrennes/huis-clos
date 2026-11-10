/**
 * Fixed-window rate limiter of one WebSocket connection.
 *
 * Exposes the `RateLimitState` counter and the pure function
 * `consumeRateLimit`. The state is plain data so the relay can keep it in the
 * connection attachment, where it survives hibernation; nothing here reads a
 * clock or sets a timer.
 */
import { RATE_LIMIT_MAX_FRAMES, RATE_LIMIT_WINDOW_MS } from '../src/shared/limits.ts';

/** Frame counter of one connection for the current window. */
export interface RateLimitState {
  /** Start of the current window, in Unix milliseconds. */
  windowStartedAt: number;
  /** Frames received since `windowStartedAt`, refused ones included. */
  frameCount: number;
}

/**
 * Counts one incoming frame and tells whether it fits in the rate limit.
 *
 * A window opens with the first frame and lasts `RATE_LIMIT_WINDOW_MS`; the
 * first `RATE_LIMIT_MAX_FRAMES` frames of a window are allowed. Refused
 * frames do not extend the window.
 *
 * @param state - Counter before this frame.
 * @param now - Current time, in Unix milliseconds.
 * @returns Whether the frame is allowed, and the counter to store.
 */
export function consumeRateLimit(
  state: RateLimitState,
  now: number,
): { allowed: boolean; state: RateLimitState } {
  if (now - state.windowStartedAt >= RATE_LIMIT_WINDOW_MS) {
    return { allowed: true, state: { windowStartedAt: now, frameCount: 1 } };
  }
  const frameCount = state.frameCount + 1;
  return {
    allowed: frameCount <= RATE_LIMIT_MAX_FRAMES,
    state: { windowStartedAt: state.windowStartedAt, frameCount },
  };
}
