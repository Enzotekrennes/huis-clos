/**
 * In-memory stand-in for the Web Locks API of one browser, for the tests of
 * the identity lock: a registry of held locks shared by the tabs the test
 * opens, each tab having its own lock manager as each page has its own
 * `navigator.locks`.
 *
 * Exposes `SimulatedBrowserLocks` and the `SimulatedTabLocks` it hands out.
 * Only what the identity lock uses is implemented: exclusive locks requested
 * with `ifAvailable`. Timing is deliberately unfavourable: a request is
 * answered in a later task, and a release is taken into account even later,
 * so a tab that asks again right after releasing finds its own lock still
 * held unless it waited for the release to be confirmed. Test-only: nothing
 * here may be imported by application code.
 */
import type { IdentityLockManager } from '../identity-lock.ts';

/**
 * Delay before a request is answered, in milliseconds. The real API never
 * answers inside the call: the callback runs in a later task.
 */
const ANSWER_DELAY_MS = 0;

/**
 * Delay before a release is taken into account, in milliseconds. Longer than
 * the answer to a request, which is the worst order for a holder that
 * releases and asks again.
 */
const RELEASE_DELAY_MS = 5;

/** Lock manager of one simulated tab, with what a test needs on top. */
export interface SimulatedTabLocks extends IdentityLockManager {
  /**
   * Closes the tab: every lock it holds is released at once and its pending
   * requests are never answered, as when a page goes away.
   */
  close(): void;
  /**
   * Counts the lock requests this tab issued.
   *
   * @returns The number of calls to `request` so far.
   */
  requestCount(): number;
}

/** Locks of one simulated browser; open one tab per `navigator.locks` to simulate. */
export class SimulatedBrowserLocks {
  /** Tab that holds each lock, by lock name. */
  private readonly holders = new Map<string, SimulatedTabLocks>();

  /**
   * Lists the locks held right now.
   *
   * @returns The lock names, in the order they were granted.
   */
  heldNames(): string[] {
    return [...this.holders.keys()];
  }

  /**
   * Opens a tab of this browser.
   *
   * @returns The lock manager of the new tab. Two tabs compete for the same
   *   names; two requests of one tab do too, as with the real API.
   */
  openTab(): SimulatedTabLocks {
    let closed = false;
    let requests = 0;
    const tab: SimulatedTabLocks = {
      request: (name, _options, callback) => {
        requests += 1;
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            if (closed) {
              return;
            }
            if (this.holders.has(name)) {
              callback(null).then(resolve, reject);
              return;
            }
            this.holders.set(name, tab);
            /**
             * Frees the lock once the release has been taken into account.
             *
             * @param settle - Settles the promise returned by `request`.
             */
            const release = (settle: () => void): void => {
              setTimeout(() => {
                // A closed tab already lost the lock, maybe to another tab.
                if (this.holders.get(name) === tab) {
                  this.holders.delete(name);
                }
                settle();
              }, RELEASE_DELAY_MS);
            };
            callback({ name, mode: 'exclusive' }).then(
              () => {
                release(() => {
                  resolve(undefined);
                });
              },
              (cause: unknown) => {
                release(() => {
                  reject(cause instanceof Error ? cause : new Error(String(cause)));
                });
              },
            );
          }, ANSWER_DELAY_MS);
        });
      },
      close: () => {
        closed = true;
        for (const [name, holder] of [...this.holders]) {
          if (holder === tab) {
            this.holders.delete(name);
          }
        }
      },
      requestCount: () => requests,
    };
    return tab;
  }
}
