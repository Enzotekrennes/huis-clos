/**
 * React side of the key-theft simulation of a tab: follows the store of the
 * engine and asks it, at each render, whether a theft can be simulated now.
 *
 * Exposes `useKeyTheft` and the `KeyTheftView` it returns. The state is read
 * from the store at every render (`useSyncExternalStore`) and never kept
 * anywhere else: it holds the copied session state, which must not outlive
 * the simulation. Nothing of the simulation is written to any storage.
 */
import { useCallback, useSyncExternalStore } from 'react';

import type { KeyTheftState, KeyTheftStore } from '../../features/key-theft/index.ts';

/** What the conversation screen reads and calls. */
export interface KeyTheftView {
  /** State of the store at this render. */
  readonly state: KeyTheftState;
  /**
   * Whether a theft can be simulated on the session with the correspondent
   * shown; follows the engine's state, re-read at each render.
   */
  readonly canSteal: boolean;
  /** Copies the session state with the correspondent shown and starts the simulation. */
  readonly steal: () => void;
  /** Ends the simulation; the store forgets the copy. */
  readonly stop: () => void;
}

/** State shown while the engine has no store. */
const IDLE: KeyTheftState = { status: 'idle' };

/**
 * Follows the key-theft store of the engine.
 *
 * @param store - Store of the engine; `null` before it exists.
 * @param peer - Correspondent shown; `null` while alone.
 * @returns The view and its actions.
 * @remarks The caller re-renders on every engine snapshot (it reads the
 *   host), which is what keeps `canSteal` current: the store does not notify
 *   when that answer changes.
 */
export function useKeyTheft(store: KeyTheftStore | null, peer: string | null): KeyTheftView {
  const subscribe = useCallback(
    (listener: () => void) => (store === null ? () => undefined : store.subscribe(listener)),
    [store],
  );
  const getState = useCallback(() => (store === null ? IDLE : store.getState()), [store]);
  const state = useSyncExternalStore(subscribe, getState);
  return {
    state,
    canSteal: store !== null && peer !== null && store.canSteal(peer),
    steal: () => {
      if (store === null || peer === null) {
        return;
      }
      const outcome = store.steal(peer);
      if (!outcome.ok) {
        // The button was enabled from a state that changed in between; the
        // re-render disables it with its reason.
        console.warn(`No session to copy with "${peer}" (${outcome.reason}).`);
      }
    },
    stop: () => {
      store?.reset();
    },
  };
}
