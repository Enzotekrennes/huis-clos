/**
 * Remembers, for the tab, whether the teaching mode is on: a reload keeps
 * it, another tab starts without it (each tab plays one person).
 *
 * Exposes `PEDAGOGY_STORAGE_KEY`, `readPedagogy` and `storePedagogy`. Only
 * `"on"` is stored, in `sessionStorage`; any failure to read or write falls
 * back to "off" for the visit without breaking the screen.
 */

/** Key of the choice in `sessionStorage`. */
export const PEDAGOGY_STORAGE_KEY = 'huis-clos.pedagogy';

/** The part of Web Storage this module uses. */
export type PedagogyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Finds the tab's `sessionStorage`.
 *
 * @returns The storage, or `undefined` when site data is blocked.
 */
function tabStorage(): PedagogyStorage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    // Blocked storage: the mode simply starts off on each load.
    return undefined;
  }
}

/**
 * Reads whether the teaching mode was on in this tab.
 *
 * @param storage - Storage to read; the tab's `sessionStorage` by default.
 * @returns `true` when it was switched on; `false` otherwise or when unreadable.
 */
export function readPedagogy(storage: PedagogyStorage | undefined = tabStorage()): boolean {
  try {
    return storage?.getItem(PEDAGOGY_STORAGE_KEY) === 'on';
  } catch {
    // Unreadable storage: off, as on a first visit.
    return false;
  }
}

/**
 * Remembers the choice for the tab.
 *
 * @param on - Whether the teaching mode is on.
 * @param storage - Storage to write; the tab's `sessionStorage` by default.
 * @remarks Writes or removes one key of `sessionStorage`; logs a warning when refused.
 */
export function storePedagogy(
  on: boolean,
  storage: PedagogyStorage | undefined = tabStorage(),
): void {
  try {
    if (on) {
      storage?.setItem(PEDAGOGY_STORAGE_KEY, 'on');
    } else {
      storage?.removeItem(PEDAGOGY_STORAGE_KEY);
    }
  } catch (error) {
    console.warn(
      'Cannot remember the teaching mode for this tab; it lasts until the reload.',
      error,
    );
  }
}
