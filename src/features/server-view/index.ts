/**
 * Public API of the server view (data side): an observable store that shows
 * what the relay stores and relays, as told by the relay itself.
 *
 * `ServerViewStore` takes a relay client, keeps the last snapshot of the
 * relay's tables up to date with the relay's events, and exposes a bounded
 * journal and a `loading` / `ready` / `error` state. `applyServerViewEvent`
 * is the pure reduction behind it.
 *
 * Create a single `ServerViewStore` per relay client. The relay's
 * subscription belongs to the client's connection and stores are not
 * counted, so stopping one store would end the view of any other store on
 * the same client.
 *
 * No React and no component here; the panel that displays this state lives
 * beside it. The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export { SERVER_VIEW_JOURNAL_LIMIT, SERVER_VIEW_SNAPSHOT_TIMEOUT_MS } from './constants.ts';
export { applyServerViewEvent, toServerViewSnapshot, type ServerViewReduction } from './reducer.ts';
export { ServerViewStore, type ServerViewStoreOptions } from './store.ts';
export type {
  ServerViewErrorReason,
  ServerViewJournalEntry,
  ServerViewRelay,
  ServerViewRelayState,
  ServerViewScheduler,
  ServerViewSnapshot,
  ServerViewState,
} from './types.ts';
