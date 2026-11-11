/**
 * Fixed-window limiters of the relay: the frames of one WebSocket
 * connection, its server-view snapshots, and the new connections of a room.
 *
 * Exposes the pure function `consumeFixedWindow` with its state and limit
 * types, the three limits built on the shared constants, and
 * `consumeRateLimit`, the frame limiter in the shape the connection
 * attachment stores. States are plain data, so the relay keeps them where it
 * needs: in a connection attachment, which survives hibernation, or in
 * memory. Nothing here reads a clock or sets a timer.
 */
import {
  MAX_NEW_CONNECTIONS_PER_WINDOW,
  NEW_CONNECTION_WINDOW_MS,
  RATE_LIMIT_MAX_FRAMES,
  RATE_LIMIT_WINDOW_MS,
  SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../src/shared/limits.ts';

/** What a fixed-window limiter allows: a number of events per window. */
export interface FixedWindowLimit {
  /** Events allowed in one window. */
  readonly maxEvents: number;
  /** Length of a window, in milliseconds. */
  readonly windowMs: number;
}

/** Counter of a fixed-window limiter for the current window. */
export interface FixedWindowState {
  /** Start of the current window, in Unix milliseconds. */
  windowStartedAt: number;
  /** Events counted since `windowStartedAt`, refused ones included. */
  count: number;
}

/** Limit of the frames of one connection. */
export const FRAME_LIMIT: FixedWindowLimit = {
  maxEvents: RATE_LIMIT_MAX_FRAMES,
  windowMs: RATE_LIMIT_WINDOW_MS,
};

/** Limit of the server-view snapshots of one connection. */
export const SNAPSHOT_LIMIT: FixedWindowLimit = {
  maxEvents: SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  windowMs: SERVER_VIEW_SNAPSHOT_WINDOW_MS,
};

/** Limit of the new connections of one room. */
export const NEW_CONNECTION_LIMIT: FixedWindowLimit = {
  maxEvents: MAX_NEW_CONNECTIONS_PER_WINDOW,
  windowMs: NEW_CONNECTION_WINDOW_MS,
};

/**
 * Counts one event and tells whether it fits in a fixed-window limit.
 *
 * A window opens with the first event and lasts `limit.windowMs`; the first
 * `limit.maxEvents` events of a window are allowed. Refused events are
 * counted but do not extend the window.
 *
 * @param state - Counter before this event. A counter that never counted
 *   anything is `{ windowStartedAt: 0, count: 0 }`.
 * @param now - Current time, in Unix milliseconds.
 * @param limit - Events allowed per window.
 * @returns Whether the event is allowed, the counter to store, and, for a
 *   refused event, the delay in milliseconds until the window ends (0 for
 *   an allowed one).
 */
export function consumeFixedWindow(
  state: FixedWindowState,
  now: number,
  limit: FixedWindowLimit,
): { allowed: boolean; state: FixedWindowState; retryAfterMs: number } {
  if (now - state.windowStartedAt >= limit.windowMs) {
    return { allowed: true, state: { windowStartedAt: now, count: 1 }, retryAfterMs: 0 };
  }
  const count = state.count + 1;
  const allowed = count <= limit.maxEvents;
  return {
    allowed,
    state: { windowStartedAt: state.windowStartedAt, count },
    retryAfterMs: allowed ? 0 : state.windowStartedAt + limit.windowMs - now,
  };
}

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
  const result = consumeFixedWindow(
    { windowStartedAt: state.windowStartedAt, count: state.frameCount },
    now,
    FRAME_LIMIT,
  );
  return {
    allowed: result.allowed,
    state: { windowStartedAt: result.state.windowStartedAt, frameCount: result.state.count },
  };
}
