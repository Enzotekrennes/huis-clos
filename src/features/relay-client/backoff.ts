/**
 * Reconnection delay of the relay client: exponential, capped, with jitter.
 *
 * Exposes the pure function `reconnectDelay`; the timer itself is owned by
 * the client.
 */
import {
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_JITTER_RATIO,
  RECONNECT_MAX_DELAY_MS,
} from './constants.ts';

/**
 * Computes the delay to wait before a reconnection attempt.
 *
 * The nominal delay doubles with each attempt from `RECONNECT_BASE_DELAY_MS`
 * and stops growing at `RECONNECT_MAX_DELAY_MS`. Jitter then removes up to
 * `RECONNECT_JITTER_RATIO` of it.
 *
 * @param attempt - Number of the attempt being scheduled, starting at 1.
 * @param randomValue - Random number in `[0, 1)`; 0 yields the nominal delay.
 * @returns The delay in whole milliseconds, never above
 *   `RECONNECT_MAX_DELAY_MS`.
 */
export function reconnectDelay(attempt: number, randomValue: number): number {
  const nominal = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1));
  return Math.round(nominal * (1 - RECONNECT_JITTER_RATIO * randomValue));
}
