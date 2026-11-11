/**
 * Bounds of the server-view store: how many journal entries it keeps and how
 * long it waits for a snapshot.
 *
 * Exposes named constants only. The bounds of the frames themselves (number
 * of envelopes, payload preview) live in `src/shared/limits.ts`.
 */

/**
 * Number of relay events the store keeps in its journal, newest last. The
 * panel shows the last 20 relayed frames (`docs/design.md`); older entries
 * are dropped so a long session does not grow the tab's memory.
 */
export const SERVER_VIEW_JOURNAL_LIMIT = 20;

/**
 * Delay granted to the relay to send a snapshot, in milliseconds, counted
 * from the moment the `serverview.subscribe` frame is written to the socket;
 * past it the store reports `snapshot-timeout`.
 *
 * The time the frame first spends in the relay client's send queue is not
 * part of it, and that time is not bounded by one send window: the frame
 * waits behind every frame already queued, and the client writes at most
 * `SEND_BUDGET_FRAMES` frames per sliding window of `SEND_WINDOW_MS`. Behind
 * 180 queued frames it leaves about nine windows later, close to 100 s. For
 * as long as that lasts the store keeps its status (`loading`, or `ready`
 * during a quiet refresh) with no timeout armed.
 *
 * The relay answers from its local database within one round trip; 10 s, the
 * delay the relay client grants any request, covers a slow link and a relay
 * waking from hibernation.
 */
export const SERVER_VIEW_SNAPSHOT_TIMEOUT_MS = 10_000;
