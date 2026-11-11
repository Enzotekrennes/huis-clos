/**
 * React side of the identity verification of a tab: reads the verification
 * store of the engine, keeps what only the interface knows (the panel is
 * open, the visitor said the numbers differ, an action is running, its
 * outcome) and turns the panel's buttons into calls to the store.
 *
 * Exposes `useVerification` and the `VerificationView` it returns. No
 * protocol logic: the store computes numbers and statuses, the engine stores
 * the decisions. The "they differ" report is kept for the tab's lifetime and
 * only for the number it was made on: a new key brings a new number, which
 * has to be compared again.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import type {
  CorrespondentVerification,
  VerificationState,
  VerificationStore,
} from '../../features/verification/index.ts';
import type { PanelNotice } from '../../features/verification/SafetyNumberPanel.tsx';
import {
  displayOf,
  type VerificationDisplay,
} from '../../features/verification/VerificationBadge.tsx';

/** What the conversation screen reads and calls. */
export interface VerificationView {
  /** Entry of the correspondent shown; `undefined` while none is known. */
  readonly entry: CorrespondentVerification | undefined;
  /** Status to show for it, `null` without an entry. */
  readonly display: VerificationDisplay | null;
  /** Correspondents whose verified key was replaced, to alert about. */
  readonly keyChanged: readonly CorrespondentVerification[];
  /** Whether the panel is open. */
  readonly open: boolean;
  /** Action in progress in the panel. */
  readonly pending: 'mark' | 'unmark' | null;
  /** Outcome of the last action to say in the panel. */
  readonly notice: PanelNotice | null;
  /** Opens or closes the panel. */
  readonly setOpen: (open: boolean) => void;
  /** Marks the number shown as identical on both sides. */
  readonly markVerified: () => void;
  /** Withdraws the verification. */
  readonly unverify: () => void;
  /** Records that the numbers differ. */
  readonly reportMismatch: () => void;
  /** Forgets that report, to compare again. */
  readonly compareAgain: () => void;
  /** Asks the relay again for a key, without a session. */
  readonly retryLookUp: () => void;
}

/** State used while the engine has no verification store. */
const NO_STATE: VerificationState | null = null;

/**
 * Follows the verification store and holds the panel's interface state.
 *
 * @param store - Verification store of the engine; `null` before it exists.
 * @param peer - Correspondent shown; `null` while alone.
 * @param hidden - Pseudos never alerted about (the intruder of the room).
 * @returns The view and its actions.
 * @remarks Opening the panel for a correspondent without a session asks the
 *   relay for its identity key (`lookUpIdentityKey`), once per opening.
 *   Marking and withdrawing write to IndexedDB through the engine.
 */
export function useVerification(
  store: VerificationStore | null,
  peer: string | null,
  hidden: ReadonlySet<string>,
): VerificationView {
  const subscribe = useCallback(
    (listener: () => void) => (store === null ? () => undefined : store.subscribe(listener)),
    [store],
  );
  const getState = useCallback(() => (store === null ? NO_STATE : store.getState()), [store]);
  const state = useSyncExternalStore(subscribe, getState);
  const [open, setOpenState] = useState(false);
  const [pending, setPending] = useState<'mark' | 'unmark' | null>(null);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  // Digits the visitor reported as different, by correspondent. A Map: a
  // pseudo may be `constructor` or `__proto__`.
  const [reports, setReports] = useState<ReadonlyMap<string, string>>(() => new Map());

  const entry = peer === null ? undefined : state?.correspondents.get(peer);
  const display = entry === undefined ? null : displayOf(entry, reports.get(entry.peer));
  const keyChanged = [...(state?.correspondents.values() ?? [])].filter(
    (candidate) => candidate.status === 'key-changed' && !hidden.has(candidate.peer),
  );
  const lookUpPeer =
    open && entry !== undefined && entry.keySource !== 'session' ? entry.peer : null;

  useEffect(() => {
    if (lookUpPeer === null || store === null) {
      return;
    }
    store.lookUpIdentityKey(lookUpPeer).catch((error: unknown) => {
      // The store shows the lookup as failed, with "Try again".
      console.warn(`The identity key of "${lookUpPeer}" could not be asked of the relay.`, error);
    });
  }, [lookUpPeer, store]);

  /**
   * Opens or closes the panel; a fresh opening says nothing of an earlier action.
   *
   * @param next - Whether the panel is open.
   */
  const setOpen = (next: boolean): void => {
    setOpenState(next);
    setNotice(null);
  };

  /**
   * Runs an action of the store, with its pending state and outcome.
   *
   * @param kind - Which button started it.
   * @param action - The call to the store; resolves to the notice to show.
   */
  function run(kind: 'mark' | 'unmark', action: () => Promise<PanelNotice | null>): void {
    if (pending !== null) {
      return;
    }
    setPending(kind);
    setNotice(null);
    action()
      .then(setNotice)
      .catch((error: unknown) => {
        console.warn('The verification decision could not be recorded.', error);
        setNotice('failed');
      })
      .finally(() => {
        setPending(null);
      });
  }

  /**
   * Forgets the report made on a correspondent.
   *
   * @param pseudo - Correspondent.
   */
  function forgetReport(pseudo: string): void {
    setReports((current) => {
      const next = new Map(current);
      next.delete(pseudo);
      return next;
    });
  }

  return {
    entry,
    display,
    keyChanged,
    open,
    pending,
    notice,
    setOpen,
    markVerified: () => {
      if (store === null || entry === undefined || entry.identityKey === null) {
        return;
      }
      const { peer: pseudo, identityKey } = entry;
      run('mark', async () => {
        const outcome = await store.markVerified(pseudo, identityKey);
        if (outcome === 'verified') {
          forgetReport(pseudo);
          return null;
        }
        return outcome === 'no-session' ? 'no-session' : 'key-replaced';
      });
    },
    unverify: () => {
      if (store === null || entry === undefined) {
        return;
      }
      const pseudo = entry.peer;
      run('unmark', async () => ((await store.markUnverified(pseudo)) ? null : 'no-session'));
    },
    reportMismatch: () => {
      if (entry === undefined || entry.safetyNumber === null) {
        return;
      }
      const { peer: pseudo, safetyNumber } = entry;
      setReports((current) => new Map(current).set(pseudo, safetyNumber.digits));
      setNotice(null);
    },
    compareAgain: () => {
      if (entry !== undefined) {
        forgetReport(entry.peer);
      }
      setNotice(null);
    },
    retryLookUp: () => {
      if (store === null || entry === undefined) {
        return;
      }
      const pseudo = entry.peer;
      store.lookUpIdentityKey(pseudo).catch((error: unknown) => {
        console.warn(`The identity key of "${pseudo}" could not be asked of the relay.`, error);
      });
    },
  };
}
