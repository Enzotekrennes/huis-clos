/**
 * Identity of a browser tab: the room it joined and the pseudo it chose.
 *
 * Exposes the `TabIdentity` type and its schema, and the functions that keep
 * it in `sessionStorage` (`readTabIdentity`, `storeTabIdentity`,
 * `clearTabIdentity`). `sessionStorage` is per tab, so two tabs of the same
 * browser stay two different people. Only the room identifier and the pseudo
 * are written here: keys, sessions and messages live in IndexedDB.
 */
import { z } from 'zod';

import { pseudoSchema, roomIdSchema } from '../../shared/frames.ts';

/** Schema of a tab identity, also used to validate what `sessionStorage` returns. */
export const tabIdentitySchema = z.object({
  roomId: roomIdSchema,
  pseudo: pseudoSchema,
});

/**
 * Who a tab is: one pseudo in one room. Every record of the key store is
 * filed under this pair, so it also names the owner of local data.
 */
export type TabIdentity = Readonly<z.infer<typeof tabIdentitySchema>>;

/**
 * Key of the tab identity in `sessionStorage`. Its value is the JSON text
 * `{"roomId":"…","pseudo":"…"}` and nothing else.
 */
export const TAB_IDENTITY_STORAGE_KEY = 'huis-clos.tab-identity';

/** The part of the Web Storage API this module uses, so tests can pass a fake. */
export type TabIdentityStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Reads the identity this tab chose earlier, so a reload does not ask again.
 *
 * @param storage - The tab's `sessionStorage`; `undefined` when the browser offers none.
 * @returns The stored identity, or `null` when nothing is stored, the value
 *   is not a valid identity, or the storage cannot be read. Never throws.
 */
export function readTabIdentity(storage: TabIdentityStorage | undefined): TabIdentity | null {
  if (storage === undefined) return null;
  try {
    const text = storage.getItem(TAB_IDENTITY_STORAGE_KEY);
    if (text === null) return null;
    const parsed = tabIdentitySchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    // Storage disabled or blocked, or a value that is not JSON: behave as if
    // the tab had no identity yet.
    return null;
  }
}

/**
 * Remembers the identity this tab just chose.
 *
 * @param storage - The tab's `sessionStorage`; `undefined` when the browser offers none.
 * @param identity - Room and pseudo of the tab; must match the room identifier
 *   and pseudo formats.
 * @returns True when the identity was saved; false when it is invalid, or
 *   when storage is missing or refused the write (the identity then lasts
 *   until the page is reloaded). Never throws.
 * @remarks Writes one key of `sessionStorage`; logs a warning when the write fails.
 */
export function storeTabIdentity(
  storage: TabIdentityStorage | undefined,
  identity: TabIdentity,
): boolean {
  if (storage === undefined) return false;
  const parsed = tabIdentitySchema.safeParse(identity);
  if (!parsed.success) return false;
  try {
    storage.setItem(TAB_IDENTITY_STORAGE_KEY, JSON.stringify(parsed.data));
    return true;
  } catch (error) {
    console.warn(
      `Cannot save the tab identity in sessionStorage ("${TAB_IDENTITY_STORAGE_KEY}"): the pseudo will be asked again after a reload.`,
      error,
    );
    return false;
  }
}

/**
 * Forgets the identity of this tab, when the visitor leaves the room.
 *
 * @param storage - The tab's `sessionStorage`; `undefined` when the browser offers none.
 * @returns True when the key is gone; false when storage is missing or
 *   refused the removal. Never throws.
 * @remarks Removes one key of `sessionStorage`; logs a warning when the removal fails.
 */
export function clearTabIdentity(storage: TabIdentityStorage | undefined): boolean {
  if (storage === undefined) return false;
  try {
    storage.removeItem(TAB_IDENTITY_STORAGE_KEY);
    return true;
  } catch (error) {
    console.warn(
      `Cannot remove the tab identity from sessionStorage ("${TAB_IDENTITY_STORAGE_KEY}"): close the tab to forget it.`,
      error,
    );
    return false;
  }
}
