/**
 * `ServerViewStore`: observable store of the server view, fed by a relay
 * client.
 *
 * Holds the last snapshot of the relay's tables, applies each relay event to
 * it, keeps a bounded journal of those events, and exposes a `loading` /
 * `ready` / `error` state. It asks for a fresh snapshot when it detects a gap
 * in the event sequence, when an event cannot be applied exactly, and after
 * each reconnection of the relay client.
 *
 * The relay serves a bounded number of snapshots per connection and per
 * window. A request the relay client delays for that reason, or that the
 * relay refuses, is simply waited for: the store keeps its status and
 * reports no error while the next request has not been written.
 *
 * Data only: no React, no DOM, no network of its own. It shows what the
 * relay sent and rebuilds nothing from the tab's own knowledge.
 */
import type { ServerViewEventFrame, ServerViewSnapshotFrame } from '../../shared/frames.ts';
import { SERVER_VIEW_JOURNAL_LIMIT, SERVER_VIEW_SNAPSHOT_TIMEOUT_MS } from './constants.ts';
import { applyServerViewEvent, toServerViewSnapshot } from './reducer.ts';
import type {
  ServerViewErrorReason,
  ServerViewRelay,
  ServerViewRelayState,
  ServerViewScheduler,
  ServerViewState,
} from './types.ts';

/** State of a store that has nothing to show yet. */
const INITIAL_STATE: ServerViewState = { status: 'loading', snapshot: null, journal: [] };

/**
 * Schedules a callback with the runtime's timer.
 *
 * @param callback - Function to run.
 * @param delayMs - Delay in milliseconds.
 * @returns A function that cancels the timer.
 */
const scheduleWithTimer: ServerViewScheduler = (callback, delayMs) => {
  const handle = setTimeout(callback, delayMs);
  return () => {
    clearTimeout(handle);
  };
};

/** Options of a `ServerViewStore`. */
export interface ServerViewStoreOptions {
  /** Timer used for the snapshot timeout; defaults to `setTimeout`. */
  schedule?: ServerViewScheduler;
}

/**
 * Server view of one relay client.
 *
 * Call `start()` to subscribe and `stop()` to unsubscribe; `subscribe` and
 * `getState` fit React's `useSyncExternalStore`. Listeners run synchronously
 * and must not throw.
 *
 * Use a single store per relay client. The relay's subscription belongs to
 * the client's connection, not to a store, and stores are not counted:
 * `stop()` on one store unsubscribes the connection, and any other store on
 * that client then stops receiving events without noticing.
 */
export class ServerViewStore {
  private state: ServerViewState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly schedule: ServerViewScheduler;

  /** Removes the relay subscriptions; `null` while the store is stopped. */
  private detach: (() => void) | null = null;
  /** Sequence number the view is at; `null` until a first snapshot. */
  private lastSeq: number | null = null;
  /** Whether a snapshot was asked for and has not arrived yet. */
  private awaitingSnapshot = false;
  private cancelTimeout: (() => void) | null = null;
  /** Identifier of the next journal entry. */
  private nextEntryId = 1;

  /**
   * Builds a stopped store; nothing is asked from the relay until `start()`.
   *
   * @param relay - Relay client to read the view from.
   * @param options - Optional timer injection.
   */
  constructor(
    private readonly relay: ServerViewRelay,
    options: ServerViewStoreOptions = {},
  ) {
    this.schedule = options.schedule ?? scheduleWithTimer;
  }

  /**
   * Returns the current state.
   *
   * @returns The state; the same object until something changes.
   */
  getState(): ServerViewState {
    return this.state;
  }

  /**
   * Subscribes to state changes.
   *
   * @param listener - Called after each change; read `getState()` from it.
   * @returns A function that removes the subscription.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Starts the view: listens to the relay client and asks for a snapshot.
   * Does nothing on a store that is already started.
   *
   * @remarks Sends `serverview.subscribe` when the relay client is online;
   *   otherwise the client sends it once its connection is authenticated.
   *   The state is `loading`, or `error` when the client is reconnecting or
   *   closed. The snapshot timeout starts when the request is written to the
   *   socket, which the client's send budget and snapshot budget may delay.
   */
  start(): void {
    if (this.detach !== null) {
      return;
    }
    const removers = [
      this.relay.onState((state) => {
        this.handleRelayState(state);
      }),
      this.relay.onServerViewSnapshot((frame) => {
        this.handleSnapshot(frame);
      }),
      this.relay.onServerViewEvent((frame) => {
        this.handleEvent(frame);
      }),
    ];
    const removeRefusalListener = this.relay.onServerViewRefusal?.(() => {
      this.handleRefusal();
    });
    if (removeRefusalListener !== undefined) {
      removers.push(removeRefusalListener);
    }
    this.detach = () => {
      for (const remove of removers) {
        remove();
      }
    };
    this.requestSnapshot();
    const { status } = this.relay.getState();
    if (status === 'reconnecting' || status === 'closed') {
      this.handleRelayState({ status });
    }
  }

  /**
   * Stops the view and forgets what it held. Does nothing on a stopped store.
   *
   * @remarks Sends `serverview.unsubscribe` when the relay client is online,
   *   cancels the snapshot timeout and resets the state to an empty `loading`.
   *   The unsubscription applies to the client's connection: it also ends the
   *   view of any other store on the same client (see the class description).
   */
  stop(): void {
    if (this.detach === null) {
      return;
    }
    this.detach();
    this.detach = null;
    this.clearTimeout();
    this.relay.unsubscribeServerView();
    this.lastSeq = null;
    this.awaitingSnapshot = false;
    this.setState(INITIAL_STATE);
  }

  /**
   * Asks for the view again after an error. Has an effect only in the `error`
   * state of a started store, and not when the relay client is closed for
   * good.
   *
   * @remarks Moves to `loading` and sends `serverview.subscribe` when the
   *   relay client is online. When the error was `relay-unreachable`, also
   *   asks the relay client for a connection attempt right now
   *   (`reconnectNow`), instead of waiting for its next automatic attempt,
   *   which may be half a minute away or not planned at all; the request
   *   leaves with the connection once it is authenticated, and the state
   *   returns to `error` if the attempt fails.
   */
  retry(): void {
    if (
      this.detach === null ||
      this.state.status !== 'error' ||
      this.relay.getState().status === 'closed'
    ) {
      return;
    }
    const unreachable = this.state.reason === 'relay-unreachable';
    this.setState({
      status: 'loading',
      snapshot: this.state.snapshot,
      journal: this.state.journal,
    });
    this.requestSnapshot();
    if (unreachable) {
      // Last, so that an attempt that fails at once leaves the store in
      // `error`, not in a `loading` nothing would end.
      this.relay.reconnectNow?.();
    }
  }

  /**
   * Follows the relay client's connection.
   *
   * @param state - New connection state.
   * @remarks `online`: the client wrote its own `serverview.subscribe` on the
   *   new connection just before announcing it, so a snapshot is awaited and
   *   its timeout starts now. `reconnecting` and `closed`: the view can no
   *   longer be trusted. Other states change nothing.
   */
  private handleRelayState(state: ServerViewRelayState): void {
    if (state.status === 'online') {
      this.awaitingSnapshot = true;
      this.armTimeout();
      this.setState({
        status: 'loading',
        snapshot: this.state.snapshot,
        journal: this.state.journal,
      });
    } else if (state.status === 'reconnecting') {
      this.fail('relay-unreachable');
    } else if (state.status === 'closed') {
      this.fail('relay-closed');
    }
  }

  /**
   * Replaces the view with a snapshot from the relay.
   *
   * @param frame - `serverview.snapshot` frame.
   */
  private handleSnapshot(frame: ServerViewSnapshotFrame): void {
    this.clearTimeout();
    this.awaitingSnapshot = false;
    this.lastSeq = frame.seq;
    this.setState({
      status: 'ready',
      snapshot: toServerViewSnapshot(frame),
      journal: this.state.journal,
    });
  }

  /**
   * Records an event in the journal and applies it to the view.
   *
   * @param frame - `serverview.event` frame.
   * @remarks While a snapshot is awaited the event only reaches the journal:
   *   the snapshot will already include it. A sequence number that does not
   *   directly follow the view's moves to `loading` and asks for a fresh
   *   snapshot; an event that cannot be applied exactly asks for one too,
   *   while the view stays `ready`.
   */
  private handleEvent(frame: ServerViewEventFrame): void {
    const journal = [
      ...this.state.journal,
      { id: this.nextEntryId, seq: frame.seq, at: frame.at, event: frame.event },
    ].slice(-SERVER_VIEW_JOURNAL_LIMIT);
    this.nextEntryId += 1;

    const { snapshot } = this.state;
    if (this.awaitingSnapshot || this.lastSeq === null || snapshot === null) {
      this.setState({ ...this.state, journal });
      return;
    }
    if (frame.seq !== this.lastSeq + 1) {
      this.setState({ status: 'loading', snapshot, journal });
      this.requestSnapshot();
      return;
    }
    this.lastSeq = frame.seq;
    const reduction = applyServerViewEvent(snapshot, frame.event);
    this.setState({ status: 'ready', snapshot: reduction.snapshot, journal });
    if (reduction.resync) {
      this.requestSnapshot();
    }
  }

  /**
   * Asks the relay for a snapshot.
   *
   * @remarks The snapshot timeout is not armed here: the request may wait for
   *   the client's send budget or snapshot budget, so `handleRequestWritten`
   *   arms it once the frame is on the socket. A request made while another
   *   one waits joins it. When the relay client is not online, the client
   *   sends the request itself once it is, and `handleRelayState` arms the
   *   timeout.
   */
  private requestSnapshot(): void {
    this.awaitingSnapshot = true;
    this.clearTimeout();
    this.relay.subscribeServerView(() => {
      this.handleRequestWritten();
    });
  }

  /**
   * Waits for the relay client's next request after the relay refused one:
   * the snapshot that was asked for will not come, another one will.
   *
   * @remarks Does nothing when no snapshot is awaited any more. Otherwise
   *   cancels the snapshot timeout and joins the request the relay client
   *   has planned, so the timeout starts again when that request is written.
   *   The status does not change: a refusal is a delay, not an error.
   */
  private handleRefusal(): void {
    if (!this.awaitingSnapshot) {
      return;
    }
    this.requestSnapshot();
  }

  /**
   * Starts the relay's delay to answer, now that a request of this store is
   * written to the socket.
   *
   * @remarks Does nothing when the store was stopped in the meantime, or when
   *   the awaited snapshot already arrived through an earlier request.
   */
  private handleRequestWritten(): void {
    if (this.detach === null || !this.awaitingSnapshot) {
      return;
    }
    this.armTimeout();
  }

  /** (Re)arms the snapshot timeout, counted from now. */
  private armTimeout(): void {
    this.clearTimeout();
    this.cancelTimeout = this.schedule(() => {
      this.cancelTimeout = null;
      // The snapshot stays awaited: if it arrives late, it still wins.
      this.setError('snapshot-timeout');
    }, SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
  }

  /**
   * Gives up on the current connection's view.
   *
   * @param reason - Why the view cannot be trusted.
   */
  private fail(reason: ServerViewErrorReason): void {
    this.clearTimeout();
    // Events of a later connection must not be applied to this view.
    this.awaitingSnapshot = true;
    this.setError(reason);
  }

  /**
   * Moves to the `error` state, keeping the last known view and the journal.
   *
   * @param reason - Why the view cannot be trusted.
   */
  private setError(reason: ServerViewErrorReason): void {
    this.setState({
      status: 'error',
      reason,
      snapshot: this.state.snapshot,
      journal: this.state.journal,
    });
  }

  /** Cancels the snapshot timeout, if one is armed. */
  private clearTimeout(): void {
    this.cancelTimeout?.();
    this.cancelTimeout = null;
  }

  /**
   * Stores the new state and notifies the listeners.
   *
   * @param state - New state.
   */
  private setState(state: ServerViewState): void {
    this.state = state;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
