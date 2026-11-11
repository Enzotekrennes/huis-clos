/**
 * Timing constants of the relay client: answer and handshake timeouts,
 * reconnection backoff and its cap, the health check made after a failed
 * connection, the wait for the daily quota reset, the wait for a busy room,
 * and the client-side send budgets (frames, and server-view snapshot
 * requests).
 *
 * Exposes named constants only. The protocol limits they derive from (frame
 * rate, frame size, snapshot rate) live in `src/shared/limits.ts`.
 */
import {
  NEW_CONNECTION_WINDOW_MS,
  RATE_LIMIT_MAX_FRAMES,
  RATE_LIMIT_WINDOW_MS,
  SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW,
  SERVER_VIEW_SNAPSHOT_WINDOW_MS,
} from '../../shared/limits.ts';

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
 * request of its daily quota, so the last attempts of a series are spaced
 * out; `MAX_RECONNECT_ATTEMPTS` bounds their number.
 */
export const RECONNECT_MAX_DELAY_MS = 30_000;

/**
 * Number of automatic reconnection attempts after a failure, before the
 * client stops trying by itself and waits to be woken up (a request of the
 * person, the tab coming back to the foreground, the network coming back, or
 * the daily quota reset).
 *
 * With the delays above, 8 attempts spread over about two minutes
 * (1 + 2 + 4 + 8 + 16 + 30 + 30 + 30 s before jitter): enough to ride out a
 * deployment, a change of network or a laptop waking up. Past that the
 * outage is not a blip, and each further attempt would only spend the free
 * daily quota: without a cap, a tab left open on an unreachable relay made
 * about 2 900 attempts a day.
 */
export const MAX_RECONNECT_ATTEMPTS = 8;

/**
 * Delay granted to the health check made after a failed connection, in
 * milliseconds, from the request to the end of its body. The check is one
 * small same-origin GET answered from the edge; 5 s covers a slow mobile
 * link, and stays short because the next reconnection attempt waits for its
 * verdict. Past it the relay is reported unreachable.
 */
export const HEALTH_TIMEOUT_MS = 5_000;

/**
 * Number of characters of a health check answer that are searched for the
 * hosting platform's quota error page. Such a page states its error code in
 * its title and first heading; 64 KiB is several times its size and bounds
 * the work spent on an unexpected, large answer.
 */
export const HEALTH_BODY_SCAN_CHARS = 64 * 1024;

/**
 * Delay after the daily quota reset (00:00 UTC) before the client tries
 * again by itself, in milliseconds. The reset is computed on the device's
 * clock: one minute absorbs a clock that runs slightly ahead of the hosting
 * platform's, which would otherwise try just before the reset, be refused,
 * and wait a whole day more.
 */
export const QUOTA_RESUME_MARGIN_MS = 60_000;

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
 * Number of `serverview.subscribe` frames the client allows itself per
 * snapshot window on one connection: exactly what the relay serves. The
 * relay answers each one with a snapshot read from its tables and refuses
 * the next ones; by waiting on its own, the client is not refused.
 */
export const SNAPSHOT_REQUEST_BUDGET = SERVER_VIEW_MAX_SNAPSHOTS_PER_WINDOW;

/**
 * Length of the sliding window in which the client sends at most
 * `SNAPSHOT_REQUEST_BUDGET` snapshot requests, in milliseconds: the relay's
 * window plus the margin that absorbs network delay, as for `SEND_WINDOW_MS`.
 */
export const SNAPSHOT_REQUEST_WINDOW_MS = SERVER_VIEW_SNAPSHOT_WINDOW_MS + SEND_WINDOW_MARGIN_MS;

/**
 * Delay before the client connects again after the relay closed its socket
 * with `CLOSE_CODE_ROOM_BUSY`, in milliseconds. The room refuses new
 * connections until its current window ends, and the close code does not
 * say when: a whole window is always enough, plus the margin that absorbs
 * a clock or a network slightly off.
 */
export const ROOM_BUSY_RETRY_DELAY_MS = NEW_CONNECTION_WINDOW_MS + SEND_WINDOW_MARGIN_MS;

/**
 * Number of times in a row the client waits out a busy room without
 * reporting anything, before it treats the refusal as an ordinary failed
 * attempt (visible, with backoff and the cap of `MAX_RECONNECT_ATTEMPTS`).
 * An honest room is never refused (see `MAX_NEW_CONNECTIONS_PER_WINDOW`), so
 * one wait covers a coincidence; three waits last about half a minute, past
 * which the visitor is owed an explanation rather than a silent wait.
 */
export const MAX_ROOM_BUSY_RETRIES = 3;

/**
 * WebSocket close code the client uses when it closes a socket itself
 * (normal closure, the only code below 3000 a browser lets a page send).
 */
export const CLOSE_CODE_NORMAL = 1000;
