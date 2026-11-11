/**
 * Exclusive use of one tab identity (`roomId/pseudo`) by one tab of the
 * browser.
 *
 * Tabs of one browser share IndexedDB. Without a guard, a second tab that
 * picks a pseudo already running in a first tab would load the same keys and
 * take the identity over. `claimIdentityLock` asks the Web Locks API
 * (`navigator.locks`) for an exclusive lock named after the identity,
 * without waiting behind another tab: the tab that already runs the identity
 * keeps it and the newcomer is told. The browser frees the lock by itself
 * when the tab that holds it goes away.
 *
 * Within one tab the lock does not set engines against each other. Claims
 * made through the same lock manager are served one after the other, and a
 * claim that ends while another one is waiting hands the browser's lock
 * over instead of freeing it. A screen that unmounts and mounts again
 * therefore never locks itself out, whatever the timing.
 *
 * Exposes `claimIdentityLock`, `identityLockName`, `browserLockManager` and
 * their types. Nothing is read from or written to IndexedDB here.
 */
import { namespaceOf } from './records.ts';
import type { TabIdentity } from './tab-identity.ts';

/**
 * Prefix of the name of an identity lock; the namespace `roomId/pseudo`
 * follows. Lock names are shared by every page of the origin.
 */
export const IDENTITY_LOCK_PREFIX = 'huis-clos.identity/';

/**
 * The part of the Web Locks API the identity lock uses. `navigator.locks`
 * satisfies it; tests pass a simulated one. One lock manager stands for one
 * tab: claims made through the same object take turns, claims made through
 * two objects compete as two tabs do.
 */
export interface IdentityLockManager {
  /**
   * Requests a lock, as `LockManager.request` does.
   *
   * @param name - Name of the lock.
   * @param options - What kind of lock is asked for; always the same.
   * @param options.mode - `exclusive`: one holder at a time.
   * @param options.ifAvailable - True: the lock is not waited for, the
   *   manager answers at once when it is held.
   * @param callback - Receives the lock, or `null` when it is held elsewhere;
   *   the lock is held until the promise it returns settles.
   * @returns A promise that settles once the lock has been released, or
   *   rejects when the request is refused.
   */
  request(
    name: string,
    options: { readonly mode: 'exclusive'; readonly ifAvailable: true },
    callback: (lock: object | null) => Promise<void>,
  ): Promise<unknown>;
}

/**
 * How a claim on an identity lock ended up.
 *
 * - `granted`: this claim holds the lock; no other tab can run the identity.
 * - `unguarded`: the browser refused to serve the lock request; the claim
 *   holds nothing and nothing protects the identity from another tab.
 * - `held-elsewhere`: another tab holds the lock.
 * - `released`: the claim was cancelled or released before it was served.
 */
export type IdentityLockOutcome = 'granted' | 'unguarded' | 'held-elsewhere' | 'released';

/** A claim on the lock of one identity, from the moment it is made. */
export interface IdentityLockClaim {
  /** Settles when the claim is served, refused or given up; never rejects. */
  readonly outcome: Promise<IdentityLockOutcome>;
  /**
   * Gives up a claim that has not been served yet, so whoever awaits
   * `outcome` is not held up; has no effect once the lock is granted.
   */
  cancel(): void;
  /**
   * Ends the claim: gives the lock back, or gives up waiting for it.
   *
   * @returns Resolves once this claim holds nothing any more: at once when
   *   the lock went to the next claim of the same tab or was never obtained,
   *   otherwise when the browser has confirmed the release, so another tab
   *   asking right afterwards finds the lock free. Safe to call again.
   */
  release(): Promise<void>;
}

/** The hold of a tab on the browser's lock. */
interface BrowserHold {
  /** Lets the browser free the lock. */
  readonly release: () => void;
  /** Settles once the browser has freed it. */
  readonly released: Promise<void>;
}

/** The claims of one tab on one identity. */
interface TabClaims {
  /** Claims that hold the lock or still want it. */
  live: number;
  /** Settles when the claim last in line is done; the next claim waits for it. */
  turn: Promise<void>;
  /** The browser's lock, kept by the tab while claims hand it over. */
  hold: BrowserHold | null;
}

/** Claims by lock manager, hence by tab, then by lock name. */
const claimsByManager = new WeakMap<IdentityLockManager, Map<string, TabClaims>>();

/**
 * Builds the name of the lock of an identity.
 *
 * @param identity - Room and pseudo of the identity.
 * @returns `IDENTITY_LOCK_PREFIX` followed by `roomId/pseudo`.
 * @throws {KeystoreError} `INVALID_INPUT` when the room identifier or the
 *   pseudo does not have the expected format.
 */
export function identityLockName(identity: TabIdentity): string {
  return `${IDENTITY_LOCK_PREFIX}${namespaceOf(identity)}`;
}

/**
 * Finds the lock manager of the browser, when it has one.
 *
 * @returns `navigator.locks`, or `null` outside a browser, in a browser
 *   without the Web Locks API, and on a page that is not a secure context
 *   (plain HTTP on anything but localhost), where the API is not exposed.
 */
export function browserLockManager(): IdentityLockManager | null {
  try {
    if (typeof navigator === 'undefined') {
      return null;
    }
    // Typed as always present by the DOM library, absent in older browsers.
    const browser: { readonly locks?: IdentityLockManager } = navigator;
    return browser.locks ?? null;
  } catch {
    // A getter that throws means no usable lock manager: same as none.
    return null;
  }
}

/**
 * Asks the browser for the lock, without waiting behind another holder.
 *
 * @param manager - Lock manager of the tab.
 * @param name - Name of the lock.
 * @returns The hold once granted; `held-elsewhere` when another holder has
 *   the lock; `unguarded` when the browser refuses the request altogether.
 *   Never rejects.
 * @remarks Logs a warning when the request is refused: the tab then runs
 *   without a guard, which the visitor may need to know when two tabs clash.
 */
function requestBrowserLock(
  manager: IdentityLockManager,
  name: string,
): Promise<BrowserHold | 'held-elsewhere' | 'unguarded'> {
  return new Promise((resolve) => {
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolveHolding) => {
      release = resolveHolding;
    });
    let confirmReleased: () => void = () => undefined;
    const released = new Promise<void>((resolveReleased) => {
      confirmReleased = resolveReleased;
    });
    let granted = false;
    /**
     * Handles a request the browser refused or dropped.
     *
     * @param cause - What the lock manager threw or rejected with.
     */
    const fail = (cause: unknown): void => {
      if (granted) {
        // The lock was obtained, then the manager failed: it is gone either way.
        confirmReleased();
        return;
      }
      console.warn(
        'Cannot take the identity lock of this tab: the browser refused the Web Locks request. Continuing without it: another tab of this browser that picks the same pseudo will take this identity over.',
        cause,
      );
      resolve('unguarded');
    };
    try {
      manager
        .request(name, { mode: 'exclusive', ifAvailable: true }, (lock) => {
          if (lock === null) {
            resolve('held-elsewhere');
            return Promise.resolve();
          }
          granted = true;
          resolve({ release, released });
          return holding;
        })
        .then(confirmReleased, fail);
    } catch (cause) {
      fail(cause);
    }
  });
}

/**
 * Claims the lock of an identity for an engine of this tab.
 *
 * The claim is registered at once, synchronously, and served in the order
 * claims were made through the same lock manager:
 * - the first claim asks the browser, which answers without making it wait:
 *   `granted`, or `held-elsewhere` when another tab runs the identity;
 * - a later claim waits for the previous one to end, then inherits the
 *   browser's lock without it ever being free in between, so engines of one
 *   tab never refuse each other and no other tab can slip in;
 * - when the last claim ends, the browser's lock is released, and a claim
 *   made afterwards waits for the browser to confirm that release before it
 *   asks again, so it cannot mistake its own tab for another one.
 *
 * @param manager - Lock manager of the tab, normally `navigator.locks`.
 * @param identity - Room and pseudo of the identity to lock.
 * @returns The claim; await its `outcome`, and `release` it when the engine
 *   closes. Closing the tab releases the browser's lock without any call.
 * @throws {KeystoreError} `INVALID_INPUT` when the identity is malformed.
 * @remarks Issues a Web Locks request. Reads and writes no stored data.
 */
export function claimIdentityLock(
  manager: IdentityLockManager,
  identity: TabIdentity,
): IdentityLockClaim {
  const name = identityLockName(identity);
  let byName = claimsByManager.get(manager);
  if (byName === undefined) {
    byName = new Map();
    claimsByManager.set(manager, byName);
  }
  const tabClaims: Map<string, TabClaims> = byName;
  const claims: TabClaims = tabClaims.get(name) ?? {
    live: 0,
    turn: Promise.resolve(),
    hold: null,
  };
  tabClaims.set(name, claims);

  claims.live += 1;
  const previousTurn = claims.turn;
  let endTurn: () => void = () => undefined;
  claims.turn = new Promise<void>((resolve) => {
    endTurn = resolve;
  });

  /**
   * Where the claim stands: `queued` behind earlier claims of the tab,
   * `requesting` while the browser has not answered, `held`, or `done`.
   */
  let phase: 'queued' | 'requesting' | 'held' | 'done' = 'queued';
  /** Whether this claim asked the browser, whose answer must then be disposed of. */
  let requested = false;
  let settle: (outcome: IdentityLockOutcome) => void = () => undefined;
  const outcome = new Promise<IdentityLockOutcome>((resolve) => {
    settle = resolve;
  });

  /**
   * Tells whether the claim was given up; read through a function because
   * `phase` changes while `serve` is suspended.
   *
   * @returns True once the claim is done.
   */
  const isDone = (): boolean => phase === 'done';

  /** Ends the turn of this claim and forgets the tab's entry when nothing uses it. */
  const finishTurn = (): void => {
    if (claims.live === 0 && claims.hold === null && tabClaims.get(name) === claims) {
      tabClaims.delete(name);
    }
    endTurn();
  };

  /**
   * Leaves the browser's lock to the next live claim of the tab, or frees
   * it when there is none.
   *
   * @param hold - Hold to pass on or to free; `null` when there is none.
   * @returns Resolves at once after a hand-over, otherwise once the browser
   *   has confirmed the release.
   */
  const passOn = (hold: BrowserHold | null): Promise<void> => {
    if (hold === null || claims.live > 0) {
      claims.hold = hold;
      finishTurn();
      return Promise.resolve();
    }
    claims.hold = null;
    hold.release();
    return hold.released.then(finishTurn);
  };

  /**
   * Waits for the turn of this claim, then obtains the lock.
   *
   * @returns Resolves when the claim holds the lock or has disposed of
   *   whatever the browser granted it.
   */
  const serve = async (): Promise<void> => {
    await previousTurn;
    if (isDone()) {
      // Given up while queued: it was never counted on, the turn just passes.
      finishTurn();
      return;
    }
    if (claims.hold !== null) {
      phase = 'held';
      settle('granted');
      return;
    }
    phase = 'requesting';
    requested = true;
    const answer = await requestBrowserLock(manager, name);
    if (isDone()) {
      // Given up while the browser was answering: a lock that came anyway
      // goes to the next claim of the tab, or back to the browser.
      await passOn(typeof answer === 'string' ? null : answer);
      return;
    }
    if (answer === 'held-elsewhere') {
      phase = 'done';
      claims.live -= 1;
      settle('held-elsewhere');
      finishTurn();
      return;
    }
    claims.hold = answer === 'unguarded' ? null : answer;
    phase = 'held';
    settle(answer === 'unguarded' ? 'unguarded' : 'granted');
  };
  const served = serve();

  /** Gives up a claim that holds nothing yet. */
  const giveUp = (): void => {
    phase = 'done';
    claims.live -= 1;
    settle('released');
  };

  let ended: Promise<void> | null = null;
  return {
    outcome,
    cancel: () => {
      if (phase === 'queued' || phase === 'requesting') {
        giveUp();
      }
    },
    release: () => {
      if (ended !== null) {
        return ended;
      }
      switch (phase) {
        case 'queued':
          giveUp();
          ended = Promise.resolve();
          break;
        case 'requesting':
          giveUp();
          ended = served;
          break;
        case 'held': {
          phase = 'done';
          claims.live -= 1;
          const { hold } = claims;
          ended = passOn(hold);
          break;
        }
        case 'done':
          // Refused, or cancelled earlier. A request the browser had not
          // answered yet must still be disposed of, which `served` awaits; a
          // claim cancelled while queued never asks, and waiting for its
          // turn would mean waiting for the engines before it.
          ended = requested ? served : Promise.resolve();
      }
      return ended;
    },
  };
}
