/**
 * Tests of the identity lock: one tab of a browser at a time for an
 * identity, refused without waiting; within one tab, claims served in turn
 * with the browser's lock handed over; cancellation, release, a tab that
 * closes, and a browser that refuses to serve locks.
 *
 * The browser is a `SimulatedBrowserLocks`, one lock manager per tab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  IDENTITY_LOCK_PREFIX,
  browserLockManager,
  claimIdentityLock,
  identityLockName,
  type IdentityLockClaim,
  type IdentityLockManager,
  type IdentityLockOutcome,
} from './identity-lock.ts';
import { ALICE, ALICE_ELSEWHERE, BOB, ROOM_ID } from './test-support.ts';
import { SimulatedBrowserLocks, type SimulatedTabLocks } from './testing/simulated-locks.ts';

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'locks');
});

/** Time left to the simulated browser to answer a request and take a release into account. */
const BROWSER_SETTLE_MS = 20;

/**
 * Lets the simulated browser catch up.
 *
 * @returns Resolves once pending answers and releases have been processed.
 */
function browserSettles(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, BROWSER_SETTLE_MS));
}

/**
 * Tells how a claim stands without waiting for it.
 *
 * @param claim - Claim to look at.
 * @returns Its outcome, or `pending` when it has none yet.
 */
function outcomeNow(claim: IdentityLockClaim): Promise<IdentityLockOutcome | 'pending'> {
  return Promise.race([
    claim.outcome,
    new Promise<'pending'>((resolve) => {
      setTimeout(() => {
        resolve('pending');
      }, BROWSER_SETTLE_MS);
    }),
  ]);
}

/**
 * Wraps the lock manager of a tab so a test can act at the exact moment a
 * request is pending: issued, not answered yet.
 *
 * @param tab - Lock manager of the tab.
 * @param whilePending - Called once, synchronously, right after the first request left.
 * @returns The lock manager to claim through.
 */
function actingWhileRequestIsPending(
  tab: SimulatedTabLocks,
  whilePending: () => void,
): IdentityLockManager {
  let act: (() => void) | null = whilePending;
  return {
    request: (name, options, callback) => {
      const answer = tab.request(name, options, callback);
      const pending = act;
      act = null;
      pending?.();
      return answer;
    },
  };
}

describe('identityLockName', () => {
  it('names the lock after the room and the pseudo', () => {
    expect(identityLockName(ALICE)).toBe(`${IDENTITY_LOCK_PREFIX}${ROOM_ID}/Alice`);
    expect(identityLockName(ALICE)).not.toBe(identityLockName(BOB));
    expect(identityLockName(ALICE)).not.toBe(identityLockName(ALICE_ELSEWHERE));
  });

  it('refuses a malformed identity', () => {
    expect(() => identityLockName({ roomId: ROOM_ID, pseudo: 'not a pseudo' })).toThrow(
      expect.objectContaining({ name: 'KeystoreError', code: 'INVALID_INPUT' }),
    );
    expect(() =>
      claimIdentityLock(new SimulatedBrowserLocks().openTab(), { ...ALICE, roomId: 'x' }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

describe('browserLockManager', () => {
  it('is null where the browser has no lock manager', () => {
    expect(browserLockManager()).toBeNull();
  });

  it('is navigator.locks where the browser has one', () => {
    const tab = new SimulatedBrowserLocks().openTab();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: tab });

    expect(browserLockManager()).toBe(tab);
  });

  it('is null when reading navigator.locks throws', () => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      get: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });

    expect(browserLockManager()).toBeNull();
  });
});

describe('two tabs', () => {
  it('the first one holds the identity, the second is refused without waiting', async () => {
    const browser = new SimulatedBrowserLocks();
    const first = claimIdentityLock(browser.openTab(), ALICE);
    expect(await first.outcome).toBe('granted');
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);

    const second = claimIdentityLock(browser.openTab(), ALICE);
    expect(await second.outcome).toBe('held-elsewhere');
    await second.release();
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);

    // Once released, and as soon as `release` has resolved, another tab gets it.
    await first.release();
    expect(browser.heldNames()).toEqual([]);
    const third = claimIdentityLock(browser.openTab(), ALICE);
    expect(await third.outcome).toBe('granted');
    await third.release();
  });

  it('do not compete for different identities, whatever their names', async () => {
    const browser = new SimulatedBrowserLocks();
    const identities = [
      ALICE,
      BOB,
      ALICE_ELSEWHERE,
      // Names every plain object inherits are pseudos like any other.
      { roomId: ROOM_ID, pseudo: '__proto__' },
      { roomId: ROOM_ID, pseudo: 'constructor' },
      { roomId: ROOM_ID, pseudo: 'toString' },
    ];

    const claims = identities.map((identity) => claimIdentityLock(browser.openTab(), identity));

    expect(await Promise.all(claims.map((claim) => claim.outcome))).toEqual(
      identities.map(() => 'granted'),
    );
    expect(browser.heldNames().sort()).toEqual(identities.map(identityLockName).sort());
    // And the same names in one tab do not shadow each other either.
    const tab = browser.openTab();
    const refused = identities.map((identity) => claimIdentityLock(tab, identity));
    expect(await Promise.all(refused.map((claim) => claim.outcome))).toEqual(
      identities.map(() => 'held-elsewhere'),
    );
    await Promise.all(claims.map((claim) => claim.release()));
    expect(browser.heldNames()).toEqual([]);
  });

  it('a tab that goes away frees the identity for another', async () => {
    const browser = new SimulatedBrowserLocks();
    const gone = browser.openTab();
    const first = claimIdentityLock(gone, ALICE);
    expect(await first.outcome).toBe('granted');

    gone.close();

    const second = claimIdentityLock(browser.openTab(), ALICE);
    expect(await second.outcome).toBe('granted');
    // The claim of the dead tab releases nothing that is not its own.
    await first.release();
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);
    await second.release();
  });
});

describe('the claims of one tab', () => {
  it('are served in turn, the browser lock handed over without being freed', async () => {
    const browser = new SimulatedBrowserLocks();
    const tab = browser.openTab();
    const first = claimIdentityLock(tab, ALICE);
    expect(await first.outcome).toBe('granted');

    const second = claimIdentityLock(tab, ALICE);
    const third = claimIdentityLock(tab, ALICE);
    expect(await outcomeNow(second)).toBe('pending');

    // The hand-over is immediate: nothing to wait for from the browser.
    await first.release();
    expect(await second.outcome).toBe('granted');
    expect(await outcomeNow(third)).toBe('pending');
    await second.release();
    expect(await third.outcome).toBe('granted');

    // One request for three claims: no other tab ever saw the lock free.
    expect(tab.requestCount()).toBe(1);
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);
    const elsewhere = claimIdentityLock(browser.openTab(), ALICE);
    expect(await elsewhere.outcome).toBe('held-elsewhere');

    await third.release();
    expect(browser.heldNames()).toEqual([]);
  });

  it('wait for the release to be confirmed before asking the browser again', async () => {
    const browser = new SimulatedBrowserLocks();
    const tab = browser.openTab();
    const first = claimIdentityLock(tab, ALICE);
    expect(await first.outcome).toBe('granted');

    // Released and claimed again at once, without awaiting the release: the
    // simulated browser still holds the lock when the new claim is made.
    const released = first.release();
    const second = claimIdentityLock(tab, ALICE);

    expect(await second.outcome).toBe('granted');
    await released;
    expect(tab.requestCount()).toBe(2);
    await second.release();
  });

  it('can be given up while queued, without waiting for the one before', async () => {
    const browser = new SimulatedBrowserLocks();
    const tab = browser.openTab();
    const first = claimIdentityLock(tab, ALICE);
    expect(await first.outcome).toBe('granted');
    const second = claimIdentityLock(tab, ALICE);
    const third = claimIdentityLock(tab, ALICE);

    second.cancel();

    expect(await second.outcome).toBe('released');
    // Releasing it resolves although the first claim still holds the lock.
    await second.release();
    expect(await outcomeNow(third)).toBe('pending');
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);

    await first.release();
    expect(await third.outcome).toBe('granted');
    expect(tab.requestCount()).toBe(1);
    await third.release();
    expect(browser.heldNames()).toEqual([]);
  });

  it('given up while the browser is answering, pass the lock that comes anyway to the next claim', async () => {
    const browser = new SimulatedBrowserLocks();
    const tab = browser.openTab();
    const claims: IdentityLockClaim[] = [];
    const manager = actingWhileRequestIsPending(tab, () => {
      claims[0]?.cancel();
      claims.push(claimIdentityLock(manager, ALICE));
    });
    claims.push(claimIdentityLock(manager, ALICE));

    expect(await claims[0]?.outcome).toBe('released');
    expect(await claims[1]?.outcome).toBe('granted');
    await claims[0]?.release();

    expect(tab.requestCount()).toBe(1);
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);
    await claims[1]?.release();
    expect(browser.heldNames()).toEqual([]);
  });

  it('given up while the browser is answering, free the lock that comes anyway when nobody waits', async () => {
    const browser = new SimulatedBrowserLocks();
    const tab = browser.openTab();
    const claims: IdentityLockClaim[] = [];
    const manager = actingWhileRequestIsPending(tab, () => {
      claims[0]?.cancel();
    });
    claims.push(claimIdentityLock(manager, ALICE));

    expect(await claims[0]?.outcome).toBe('released');
    // `release` resolves only once the lock granted meanwhile is free again.
    await claims[0]?.release();
    expect(browser.heldNames()).toEqual([]);
    const elsewhere = claimIdentityLock(browser.openTab(), ALICE);
    expect(await elsewhere.outcome).toBe('granted');
    await elsewhere.release();
  });

  it('keep a granted lock when cancelled, and release it once whatever the number of calls', async () => {
    const browser = new SimulatedBrowserLocks();
    const tab = browser.openTab();
    const first = claimIdentityLock(tab, ALICE);
    expect(await first.outcome).toBe('granted');

    first.cancel();
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);

    const second = claimIdentityLock(tab, ALICE);
    await Promise.all([first.release(), first.release()]);
    first.cancel();
    await first.release();

    // The second claim was counted once and still holds the lock.
    expect(await second.outcome).toBe('granted');
    expect(browser.heldNames()).toEqual([identityLockName(ALICE)]);
    await second.release();
    expect(browser.heldNames()).toEqual([]);
    await browserSettles();
    const again = claimIdentityLock(tab, ALICE);
    expect(await again.outcome).toBe('granted');
    await again.release();
  });
});

describe('a browser that does not serve the request', () => {
  it.each([
    [
      'rejects it',
      (): Promise<unknown> => Promise.reject(new DOMException('Denied', 'SecurityError')),
    ],
    [
      'throws',
      (): Promise<unknown> => {
        throw new DOMException('Denied', 'SecurityError');
      },
    ],
  ])('%s: the claim is unguarded, and says so once', async (_label, request) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const manager: IdentityLockManager = { request };

    const claim = claimIdentityLock(manager, ALICE);

    expect(await claim.outcome).toBe('unguarded');
    expect(warn).toHaveBeenCalledTimes(1);
    // The warning names neither the room nor the pseudo.
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ROOM_ID);
    await claim.release();
    // The claims of the tab still take turns.
    const next = claimIdentityLock(manager, ALICE);
    expect(await next.outcome).toBe('unguarded');
    await next.release();
  });

  it('loses the lock after granting it: the claim ends as released', async () => {
    const manager: IdentityLockManager = {
      request: (_name, _options, callback) => {
        void callback({});
        return Promise.reject(new Error('The lock manager went away'));
      },
    };

    const claim = claimIdentityLock(manager, ALICE);

    expect(await claim.outcome).toBe('granted');
    await claim.release();
    const next = claimIdentityLock(manager, ALICE);
    expect(await next.outcome).toBe('granted');
    await next.release();
  });
});
