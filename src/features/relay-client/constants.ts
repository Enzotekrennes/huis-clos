/**
 * Timing constants of the relay client: answer and handshake timeouts,
 * reconnection backoff, and the client-side send budget.
 *
 * Exposes named constants only. The protocol limits they derive from (frame
 * rate, frame size) live in `src/shared/limits.ts`.
 */
import { RATE_LIMIT_MAX_FRAMES, RATE_LIMIT_WINDOW_MS } from '../../shared/limits.ts';

/**
 * Delay after which a request whose frame was written to the socket is
 * rejected for lack of an answer, in milliseconds. The relay answers from its
 * local database within one round trip; 10 s covers a slow mobile link and a
 * Durable Object waking from hibernation.
 */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Delay granted to one connection attempt to go from opening the socket to
 * being authenticated, in milliseconds. Covers the TLS handshake, the upgrade
 * and three round trips (`challenge`, `hello`, `register` or `auth`); past
 * it the attempt is abandoned and retried.
 */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * Delay before the first reconnection attempt, in milliseconds, before
 * jitter. Long enough not to hammer a relay that just dropped the socket,
 * short enough for a reloading tab to feel immediate.
 */
export const RECONNECT_BASE_DELAY_MS = 1_000;

/**
 * Upper bound of the delay between two reconnection attempts, in
 * milliseconds, before jitter. Each failed attempt costs the relay one
 * request of its daily quota: 30 s keeps an abandoned tab under 3 000
 * attempts a day.
 */
export const RECONNECT_MAX_DELAY_MS = 30_000;

/**
 * Share of a reconnection delay that jitter may remove, between 0 and 1.
 * With 0.5 a delay lands between half and all of its nominal value, so tabs
 * that lost the relay together do not all come back at the same instant.
 */
export const RECONNECT_JITTER_RATIO = 0.5;

/**
 * Number of frames the client allows itself per send window on one
 * connection: exactly what the relay tolerates.
 */
export const SEND_BUDGET_FRAMES = RATE_LIMIT_MAX_FRAMES;

/**
 * Margin added to the relay's rate-limit window, in milliseconds. The relay
 * counts frames when they arrive, not when they leave: frames sent more than
 * a window apart can arrive closer together when network delay varies. One
 * second absorbs that variation.
 */
export const SEND_WINDOW_MARGIN_MS = 1_000;

/**
 * Length of the sliding window in which the client sends at most
 * `SEND_BUDGET_FRAMES` frames, in milliseconds.
 */
export const SEND_WINDOW_MS = RATE_LIMIT_WINDOW_MS + SEND_WINDOW_MARGIN_MS;

/**
 * WebSocket close code the client uses when it closes a socket itself
 * (normal closure, the only code below 3000 a browser lets a page send).
 */
export const CLOSE_CODE_NORMAL = 1000;
