/**
 * Client-side send budgets, so a connection never exceeds the relay's
 * limits: its frame rate, and the rate of its server-view snapshots.
 *
 * Exposes the pure functions `sendDelay` and `snapshotRequestDelay`. The
 * relay counts in a fixed window that opens with a frame; the client keeps
 * at most the budget in any sliding window slightly longer than the relay's,
 * which is stricter whatever instant the relay's window opened at.
 */
import {
  SEND_BUDGET_FRAMES,
  SEND_WINDOW_MS,
  SNAPSHOT_REQUEST_BUDGET,
  SNAPSHOT_REQUEST_WINDOW_MS,
} from './constants.ts';

/**
 * Tells how long the next send must wait to keep a budget in a sliding
 * window.
 *
 * @param sentAt - Times of the previous sends of this connection, in
 *   milliseconds, oldest first. Only the last `budget` ones matter.
 * @param now - Current time, in the same clock.
 * @param budget - Sends allowed in any window.
 * @param windowMs - Length of the sliding window, in milliseconds.
 * @returns 0 when the send may happen now, otherwise the delay in
 *   milliseconds until the budget frees a slot.
 */
function slidingWindowDelay(
  sentAt: readonly number[],
  now: number,
  budget: number,
  windowMs: number,
): number {
  const oldestInBudget = sentAt[sentAt.length - budget];
  if (oldestInBudget === undefined) {
    return 0;
  }
  return Math.max(0, oldestInBudget + windowMs - now);
}

/**
 * Tells how long the next frame must wait before it may be sent.
 *
 * @param sentAt - Send times of the previous frames of this connection, in
 *   milliseconds, oldest first. Only the last `SEND_BUDGET_FRAMES` matter.
 * @param now - Current time, in the same clock.
 * @returns 0 when the frame may leave now, otherwise the delay in
 *   milliseconds until the budget frees a slot.
 */
export function sendDelay(sentAt: readonly number[], now: number): number {
  return slidingWindowDelay(sentAt, now, SEND_BUDGET_FRAMES, SEND_WINDOW_MS);
}

/**
 * Tells how long the next `serverview.subscribe` frame must wait for the
 * relay to serve it rather than refuse it.
 *
 * @param requestedAt - Times the previous snapshot requests of this
 *   connection were written at, in milliseconds, oldest first. Only the last
 *   `SNAPSHOT_REQUEST_BUDGET` matter.
 * @param now - Current time, in the same clock.
 * @returns 0 when the request may leave now, otherwise the delay in
 *   milliseconds until the snapshot budget frees a slot.
 */
export function snapshotRequestDelay(requestedAt: readonly number[], now: number): number {
  return slidingWindowDelay(requestedAt, now, SNAPSHOT_REQUEST_BUDGET, SNAPSHOT_REQUEST_WINDOW_MS);
}
