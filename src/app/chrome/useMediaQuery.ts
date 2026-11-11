/**
 * Media query read from React, for the rare parts of a screen that must not
 * merely be hidden by CSS but left out of the page (a control that may exist
 * only once, like the language radios).
 *
 * Exposes `useMediaQuery` and the breakpoint queries of the design
 * (`docs/design.md`: 640, 768, 1024, 1280 px).
 */
import { useCallback, useSyncExternalStore } from 'react';

/** From 640 px: the room header has room for the language selector. */
export const QUERY_FROM_SMALL = '(min-width: 640px)';

/** From 1024 px: the server view becomes a column beside the thread. */
export const QUERY_FROM_WIDE = '(min-width: 1024px)';

/**
 * Whether a media query matches, updated when it changes.
 *
 * @param query - CSS media query.
 * @param fallback - Value when `matchMedia` does not exist (test environment).
 * @returns Whether the query matches.
 */
export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') {
        return () => undefined;
      }
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => {
        list.removeEventListener('change', onChange);
      };
    },
    [query],
  );
  const getSnapshot = useCallback(
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback),
    [query, fallback],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}
