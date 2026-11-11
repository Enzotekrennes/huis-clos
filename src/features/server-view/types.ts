/**
 * Types of the server-view store: the data it holds, its observable state,
 * and the part of the relay client it depends on.
 *
 * Types only. Everything shown comes from the relay's own frames
 * (`src/shared/frames.ts`): public keys, signatures, identifiers and opaque
 * payload previews, never a private key or a plaintext.
 */
import type {
  ServerViewEvent,
  ServerViewEventFrame,
  ServerViewSnapshotFrame,
} from '../../shared/frames.ts';

/**
 * What the relay's tables hold: the content of a `serverview.snapshot`
 * frame, kept up to date by applying the events that follow it.
 */
export type ServerViewSnapshot = Omit<ServerViewSnapshotFrame, 'type' | 'seq' | 'at'>;

/** One relay action kept in the journal. */
export interface ServerViewJournalEntry {
  /**
   * Identifier unique within one store, increasing with arrival order. Unlike
   * `seq`, it does not start again after a reconnection: usable as a list key.
   */
  id: number;
  /** Sequence number the relay gave the event on its connection. */
  seq: number;
  /** Relay clock when the action happened, in Unix milliseconds. */
  at: number;
  /** What the relay did. */
  event: ServerViewEvent;
}

/**
 * Why the store has no trustworthy view.
 *
 * - `relay-unreachable`: the relay connection dropped or cannot be opened.
 *   The relay client retries a bounded number of times, and the view comes
 *   back by itself if one attempt succeeds; `retry()` asks for an attempt
 *   at once, also after the client stopped trying by itself.
 * - `relay-closed`: the relay client stopped for good (closed, replaced,
 *   rejected, or the room expired); retrying cannot help.
 * - `snapshot-timeout`: the relay did not send the snapshot that was asked
 *   for within `SERVER_VIEW_SNAPSHOT_TIMEOUT_MS`.
 */
export type ServerViewErrorReason = 'relay-unreachable' | 'relay-closed' | 'snapshot-timeout';

/**
 * Observable state of the store.
 *
 * `snapshot` is `null` until a first snapshot arrived. In `loading` and
 * `error` it may hold the last known view, which can be out of date.
 * `journal` lists the last `SERVER_VIEW_JOURNAL_LIMIT` events, oldest first.
 */
export type ServerViewState =
  | {
      status: 'loading';
      snapshot: ServerViewSnapshot | null;
      journal: readonly ServerViewJournalEntry[];
    }
  | {
      status: 'ready';
      snapshot: ServerViewSnapshot;
      journal: readonly ServerViewJournalEntry[];
    }
  | {
      status: 'error';
      reason: ServerViewErrorReason;
      snapshot: ServerViewSnapshot | null;
      journal: readonly ServerViewJournalEntry[];
    };

/** Connection status of the relay client, as far as the store reads it. */
export interface ServerViewRelayState {
  status: 'idle' | 'connecting' | 'authenticating' | 'online' | 'reconnecting' | 'closed';
}

/**
 * The part of the relay client the store uses. `RelayClient` satisfies it;
 * tests may pass any object with the same behaviour. One relay serves one
 * store: the subscription it carries is not counted per caller.
 */
export interface ServerViewRelay {
  /** Returns the current connection state. */
  getState(): ServerViewRelayState;
  /**
   * Subscribes to connection state changes.
   *
   * @param listener - Called with each new state.
   * @returns A function that removes the subscription.
   */
  onState(listener: (state: ServerViewRelayState) => void): () => void;
  /**
   * Subscribes to `serverview.snapshot` frames.
   *
   * @param listener - Called with each snapshot.
   * @returns A function that removes the subscription.
   */
  onServerViewSnapshot(listener: (snapshot: ServerViewSnapshotFrame) => void): () => void;
  /**
   * Subscribes to `serverview.event` frames.
   *
   * @param listener - Called with each event, in order.
   * @returns A function that removes the subscription.
   */
  onServerViewEvent(listener: (event: ServerViewEventFrame) => void): () => void;
  /**
   * Asks for a snapshot and the events that follow, now and after each
   * reconnection. After a reconnection the request must be written to the
   * new connection before the `online` state is announced: the store starts
   * its snapshot timeout on that state.
   *
   * @param onSent - Called once, right after the request of this call is
   *   written to the socket, which the send budget and the snapshot budget
   *   may delay. Not called when the method returns `false`, nor when the
   *   connection drops first.
   * @returns Whether the request was queued on the current connection.
   */
  subscribeServerView(onSent?: () => void): boolean;
  /**
   * Stops the server view of the connection, whoever asked for it.
   *
   * @returns Whether the request was queued on the current connection.
   */
  unsubscribeServerView(): boolean;
  /**
   * Subscribes to the refusals of a snapshot request: the relay serves a
   * bounded number of snapshots per connection and per window, and answered
   * that this one came too soon. The relay client asks again by itself once
   * the delay has passed. Optional: without it the store is not told, and
   * reports `snapshot-timeout` until the snapshot of that later request
   * arrives.
   *
   * @param listener - Called with the delay, in milliseconds, before the
   *   relay client writes its next request.
   * @returns A function that removes the subscription.
   */
  onServerViewRefusal?(listener: (retryAfterMs: number) => void): () => void;
  /**
   * Asks for a connection attempt right now instead of waiting for the next
   * automatic one. Optional: a relay without it is only waited for.
   *
   * @returns Whether an attempt was started (`false` unless the relay is
   *   waiting to reconnect).
   */
  reconnectNow?(): boolean;
}

/**
 * Runs a callback once, later. Injected so tests control the snapshot
 * timeout; the relay client's clock `schedule` fits.
 *
 * @param callback - Function to run.
 * @param delayMs - Delay in milliseconds.
 * @returns A function that cancels the timer; harmless once it has fired.
 */
export type ServerViewScheduler = (callback: () => void, delayMs: number) => () => void;
