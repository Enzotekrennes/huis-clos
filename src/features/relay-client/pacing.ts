/**
 * Client-side send budget, so a connection never exceeds the relay's rate
 * limit.
 *
 * Exposes the pure function `sendDelay`. The relay counts frames in a fixed
 * window that opens with a frame; the client keeps at most
 * `SEND_BUDGET_FRAMES` frames in any sliding window of `SEND_WINDOW_MS`,
 * which is stricter whatever instant the relay's window opened at.
 */
import { SEND_BUDGET_FRAMES, SEND_WINDOW_MS } from './constants.ts';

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
  const oldestInBudget = sentAt[sentAt.length - SEND_BUDGET_FRAMES];
  if (oldestInBudget === undefined) {
    return 0;
  }
  return Math.max(0, oldestInBudget + SEND_WINDOW_MS - now);
}
