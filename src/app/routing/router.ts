/**
 * Client-side navigation over the History API, without a routing library:
 * three addresses do not justify one.
 *
 * Exposes `navigate`, `useAppLocation` and the `AppLocation` type. The
 * browser's back and forward buttons work because every screen change is a
 * real history entry; a reload works because the Worker answers any unknown
 * path with `index.html`. The history state carries one optional flag,
 * `roomCreated`, so the room entry screen can say "Room created" to the
 * visitor who just made it and not to the one who opened the link.
 */
import { useSyncExternalStore } from 'react';

/** Data kept with a history entry by this app. */
export interface AppHistoryState {
  /** Set on the entry pushed right after "Create a room". */
  readonly roomCreated?: boolean;
}

/** Where the app is: the path and the state of the current history entry. */
export interface AppLocation {
  /** `location.pathname`. */
  readonly pathname: string;
  /** State stored with the entry by `navigate`; empty for an entry the app did not push. */
  readonly state: AppHistoryState;
}

/** Event fired on `window` after `navigate`, since `pushState` fires none. */
const NAVIGATION_EVENT = 'app:navigate';

/** Last location handed to React; replaced only when the address changes. */
let currentLocation: AppLocation | null = null;

/**
 * Reads the state of the current history entry, ignoring anything this app
 * did not write.
 *
 * @returns The app's state, or an empty one.
 */
function readHistoryState(): AppHistoryState {
  const state: unknown = window.history.state;
  if (typeof state === 'object' && state !== null && 'roomCreated' in state) {
    return { roomCreated: state.roomCreated === true };
  }
  return {};
}

/**
 * Returns the current location, keeping the same object while nothing
 * changed so React does not re-render for nothing.
 *
 * @returns The location snapshot.
 */
function getLocationSnapshot(): AppLocation {
  const pathname = window.location.pathname;
  const state = readHistoryState();
  if (
    currentLocation?.pathname !== pathname ||
    currentLocation.state.roomCreated !== state.roomCreated
  ) {
    currentLocation = { pathname, state };
  }
  return currentLocation;
}

/**
 * Subscribes to address changes: back, forward and `navigate`.
 *
 * @param onChange - Called after each change.
 * @returns The unsubscribe function.
 */
function subscribeToLocation(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAVIGATION_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAVIGATION_EVENT, onChange);
  };
}

/**
 * Current location of the app, re-rendering the caller when it changes.
 *
 * @returns The path and history state.
 */
export function useAppLocation(): AppLocation {
  return useSyncExternalStore(subscribeToLocation, getLocationSnapshot);
}

/** Options of `navigate`. */
export interface NavigateOptions {
  /** Replaces the current entry instead of adding one (the back button skips it). */
  readonly replace?: boolean;
  /** State to keep with the entry. */
  readonly state?: AppHistoryState;
}

/**
 * Goes to another address of the app and scrolls back to the top.
 *
 * @param path - Path of the app, starting with `/`.
 * @param options - Replace instead of push, and the state to store.
 * @remarks Adds or replaces a history entry and notifies `useAppLocation`.
 */
export function navigate(path: string, options: NavigateOptions = {}): void {
  const state = options.state ?? {};
  if (options.replace === true) {
    window.history.replaceState(state, '', path);
  } else {
    window.history.pushState(state, '', path);
  }
  window.scrollTo({ top: 0 });
  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}
