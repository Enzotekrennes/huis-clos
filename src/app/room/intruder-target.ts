/**
 * Remembers, for the tab, which participant its intruder impersonates, so a
 * reloaded intruder tab still says whose messages it receives and starts its
 * engine with the same declaration.
 *
 * Exposes `readIntruderTarget`, `storeIntruderTarget` and
 * `clearIntruderTarget`. Uses the tab's `sessionStorage`, beside the tab
 * identity the engine keeps there; the relay remains the authority on the
 * role (a reloaded tab re-authenticates with the role the relay stored).
 * Every failure of the storage is harmless: the tab then names no target.
 */
import { z } from 'zod';

import type { TabIdentity, TabIdentityStorage } from '../../features/keystore/index.ts';

/** Key in `sessionStorage`; its value is `{ roomId, pseudo, target }` as JSON. */
export const INTRUDER_TARGET_STORAGE_KEY = 'huis-clos.intruder-target';

/** What is stored: the identity of the intruder tab and its target. */
const recordSchema = z.object({
  roomId: z.string(),
  pseudo: z.string(),
  target: z.string(),
});

/**
 * Reads the target of the intruder this tab plays.
 *
 * @param storage - The tab's `sessionStorage`; `undefined` when unreachable.
 * @param identity - Room and pseudo of the tab.
 * @returns The target, or `null` when this identity is not an intruder of
 *   this tab, or when nothing valid is stored.
 */
export function readIntruderTarget(
  storage: TabIdentityStorage | undefined,
  identity: TabIdentity,
): string | null {
  try {
    const text = storage?.getItem(INTRUDER_TARGET_STORAGE_KEY) ?? null;
    if (text === null) {
      return null;
    }
    const parsed = recordSchema.safeParse(JSON.parse(text));
    return parsed.success &&
      parsed.data.roomId === identity.roomId &&
      parsed.data.pseudo === identity.pseudo
      ? parsed.data.target
      : null;
  } catch {
    // Unreadable or blocked storage: the tab simply names no target.
    return null;
  }
}

/**
 * Remembers the target of the intruder this tab plays.
 *
 * @param storage - The tab's `sessionStorage`; `undefined` when unreachable.
 * @param identity - Room and pseudo of the tab.
 * @param target - Pseudo of the participant impersonated.
 * @remarks Writes one key of `sessionStorage`; logs a warning when it fails.
 */
export function storeIntruderTarget(
  storage: TabIdentityStorage | undefined,
  identity: TabIdentity,
  target: string,
): void {
  try {
    storage?.setItem(
      INTRUDER_TARGET_STORAGE_KEY,
      JSON.stringify({ roomId: identity.roomId, pseudo: identity.pseudo, target }),
    );
  } catch (error) {
    console.warn(
      `Cannot save the intruder target in sessionStorage ("${INTRUDER_TARGET_STORAGE_KEY}"): the tab will not name it after a reload.`,
      error,
    );
  }
}

/**
 * Forgets the target, when the tab leaves or its registration was refused.
 *
 * @param storage - The tab's `sessionStorage`; `undefined` when unreachable.
 * @remarks Removes one key of `sessionStorage`; a failure is ignored, since
 *   a stale target is only shown for its own room and pseudo.
 */
export function clearIntruderTarget(storage: TabIdentityStorage | undefined): void {
  try {
    storage?.removeItem(INTRUDER_TARGET_STORAGE_KEY);
  } catch {
    // Blocked storage: the record is scoped to its room and pseudo anyway.
  }
}
