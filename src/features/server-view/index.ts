/**
 * Public API of the server view: an observable store that shows what the
 * relay stores and relays, as told by the relay itself, and the panel that
 * displays it.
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
 * `ServerViewPanel` is the React component that displays the state of a
 * store; its texts come from the app dictionaries through
 * `ServerViewStrings`. The store, the reducer and the types use no React.
 *
 * The app and the other features import from this file only. The specs of
 * `worker/` are the exception: they import the store, the reducer and the
 * types from their own files, because this file also loads the panel (React,
 * JSX, a stylesheet), which the Workers runtime and its TypeScript project
 * (no DOM, no JSX) cannot take.
 *
 * @packageDocumentation
 */
export { SERVER_VIEW_JOURNAL_LIMIT, SERVER_VIEW_SNAPSHOT_TIMEOUT_MS } from './constants.ts';
export { applyServerViewEvent, toServerViewSnapshot, type ServerViewReduction } from './reducer.ts';
export {
  ServerViewPanel,
  type ServerViewPanelProps,
  type ServerViewStrings,
} from './ServerViewPanel.tsx';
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
