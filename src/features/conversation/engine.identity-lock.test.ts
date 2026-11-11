/**
 * Integration tests of the identity lock as the conversation engine uses it:
 * two tabs of one browser share IndexedDB, so the tab that already runs an
 * identity keeps it and a second tab choosing the same pseudo is refused,
 * while the successive engines of one tab never refuse each other.
 *
 * A tab is a lock manager: engines given the same manager are in the same
 * tab, engines given two managers of one `SimulatedBrowserLocks` are in two
 * tabs of the same browser. The last tests run against `navigator.locks`
 * and, where the platform has one, against a real lock manager.
 */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openKeystoreDatabase, type IdentityLockManager } from '../keystore/index.ts';
import {
  SimulatedBrowserLocks,
  type SimulatedTabLocks,
} from '../keystore/testing/simulated-locks.ts';
import {
  ROOM_ID,
  createRoom,
  dumpStore,
  lines,
  online,
  settle,
  stopBuiltEngines,
  type Room,
  type Tab,
} from './testing/harness.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await stopBuiltEngines();
});

/** What a refused engine shows: the close reason the relay's own refusal gives. */
const PSEUDO_TAKEN = { status: 'closed', reason: { kind: 'pseudo-taken' } };

/** One browser in a room: its IndexedDB and its locks, shared by its tabs. */
interface Browser {
  readonly room: Room;
  readonly indexedDb: IDBFactory;
  readonly locks: SimulatedBrowserLocks;
}

/**
 * Creates a room and one browser to open tabs in.
 *
 * @returns The room, and the storage and locks every tab of the browser shares.
 */
function createBrowser(): Browser {
  return { room: createRoom(), indexedDb: new IDBFactory(), locks: new SimulatedBrowserLocks() };
}

/**
 * Reads everything the key store holds, as raw records.
 *
 * @param indexedDb - IndexedDB of the browser.
 * @returns The records of the three stores.
 */
async function dumpKeystore(indexedDb: IDBFactory): Promise<Record<string, unknown[]>> {
  return {
    identity: await dumpStore(indexedDb, 'identity'),
    sessions: await dumpStore(indexedDb, 'sessions'),
    messages: await dumpStore(indexedDb, 'messages'),
  };
}

/**
 * Wraps the lock manager of a tab so a test can act at the exact moment the
 * tab's first request is pending: issued, not answered yet.
 *
 * @param tab - Lock manager of the tab.
 * @param whilePending - Called once, synchronously, right after the first request left.
 * @returns The lock manager to give to the engines of that tab.
 */
function actingWhileFirstRequestIsPending(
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

/**
 * Has Alice, in a browser of her own, write to Bob and waits for delivery.
 *
 * @param room - Fixtures of the test.
 * @param bob - Bob's tab, online.
 * @returns Alice's tab.
 */
async function aliceWritesTo(room: Room, bob: Tab): Promise<Tab> {
  const alice = await room.open('Alice');
  await online(alice);
  await settle(alice, bob);
  await alice.engine.sendMessage('Bob', 'bonjour');
  await settle(alice, bob);
  return alice;
}

describe('an identity in use in another tab of the browser', () => {
  it('is refused as a pseudo already taken; nothing is touched and the first tab goes on', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const first = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(first);
    const alice = await aliceWritesTo(room, first);
    const storedBefore = await dumpKeystore(indexedDb);
    const socketsBefore = room.relay.socketCount();
    const framesBefore = room.relay.receivedFrames.length;

    const second = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await settle(alice, first, second);

    // The second tab is refused for good, with the reason of a taken pseudo.
    expect(second.engine.getState()).toMatchObject({
      connection: PSEUDO_TAKEN,
      localIdentityKey: null,
      participants: [],
      conversations: {},
    });
    await expect(second.engine.sendMessage('Alice', 'coucou')).rejects.toMatchObject({
      code: 'ENGINE_CLOSED',
    });
    // It opened no connection, wrote no tab identity, read or wrote no data.
    expect(room.relay.socketCount()).toBe(socketsBefore);
    expect(room.relay.receivedFrames).toHaveLength(framesBefore);
    expect(second.tabStorage.size).toBe(0);
    expect(await dumpKeystore(indexedDb)).toEqual(storedBefore);

    // The first tab never noticed: still online, same keys, no replaced session.
    expect(first.engine.getState().connection).toEqual({ status: 'online' });
    expect(first.events).toEqual([]);
    await first.engine.sendMessage('Alice', 'salut');
    await settle(alice, first);
    expect(lines(alice, 'Bob')).toEqual(['> bonjour', '< salut']);

    // Leaving from the refused tab erases nothing: it never owned the identity.
    const storedAfterReply = await dumpKeystore(indexedDb);
    await second.engine.leave();
    await second.engine.stop();
    expect(await dumpKeystore(indexedDb)).toEqual(storedAfterReply);
    expect(second.engine.getState().connection).toEqual(PSEUDO_TAKEN);
    expect(first.engine.getState().connection).toEqual({ status: 'online' });
  });

  it('is taken over, keys and history, by another tab once the first one stopped', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const first = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(first);
    const alice = await aliceWritesTo(room, first);
    const identityKey = first.engine.getLocalIdentityKey();
    expect(locks.heldNames()).toHaveLength(1);

    await first.engine.stop();
    const second = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(second);
    await settle(alice, second);

    expect(second.engine.getLocalIdentityKey()).toEqual(identityKey);
    expect(lines(second, 'Alice')).toEqual(['< bonjour']);
    expect(second.events).toEqual([]);
    expect(locks.heldNames()).toHaveLength(1);
    // And the first tab, should it come back, is now the one refused.
    const firstAgain = await room.open('Bob', { reload: first, locks: locks.openTab() });
    expect(firstAgain.engine.getState().connection).toEqual(PSEUDO_TAKEN);
    expect(second.engine.getState().connection).toEqual({ status: 'online' });
  });

  it('is released when its tab is closed without stopping the engine', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const firstLocks = locks.openTab();
    const first = await room.open('Bob', { indexedDb, locks: firstLocks });
    await online(first);
    const alice = await aliceWritesTo(room, first);
    const identityKey = first.engine.getLocalIdentityKey();

    // The tab goes away: the browser drops its locks and its connection.
    firstLocks.close();
    room.relay.disconnect('Bob');
    const second = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(second);
    await settle(alice, second);

    expect(second.engine.getLocalIdentityKey()).toEqual(identityKey);
    expect(lines(second, 'Alice')).toEqual(['< bonjour']);
  });

  it('is released by leaving the room', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const first = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(first);
    const identityKey = first.engine.getLocalIdentityKey();

    await first.engine.leave();

    expect(locks.heldNames()).toEqual([]);
    expect(await dumpKeystore(indexedDb)).toEqual({ identity: [], sessions: [], messages: [] });
    // The relay still binds the pseudo to the erased key; once it forgets it,
    // another tab starts over as Bob with keys of its own.
    room.relay.unregister('Bob');
    const second = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(second);
    expect(second.engine.getLocalIdentityKey()).not.toEqual(identityKey);
  });
});

describe('the engines of one tab', () => {
  it('never refuse each other: start, stop, start without waiting for anything', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const tabLocks = locks.openTab();

    // What React does to an effect in development: mount, unmount, mount.
    const first = room.create('Bob', { indexedDb, locks: tabLocks });
    const firstStart = first.engine.start();
    const firstStop = first.engine.stop();
    const second = room.create('Bob', { reload: first, locks: tabLocks });
    const secondStart = second.engine.start();
    await Promise.all([firstStart, firstStop, secondStart]);
    await online(second);

    expect(first.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'stopped' },
    });
    expect(second.events).toEqual([]);
    expect(locks.heldNames()).toHaveLength(1);
  });

  it('hand the lock over when the first one is stopped before it received it', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const tab = locks.openTab();
    const settled: Promise<void>[] = [];
    const remounted: Tab[] = [];
    const tabLocks = actingWhileFirstRequestIsPending(tab, () => {
      // The first engine has asked for the lock and has no answer yet.
      settled.push(first.engine.stop());
      const second = room.create('Bob', { reload: first, locks: tabLocks });
      remounted.push(second);
      settled.push(second.engine.start());
    });
    const first = room.create('Bob', { indexedDb, locks: tabLocks });

    await first.engine.start();
    await vi.waitFor(() => {
      expect(remounted[0]?.engine.getState().connection.status).toBe('online');
    });
    await Promise.all(settled);

    expect(first.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'stopped' },
    });
    // The tab asked the browser once: the lock went from one engine to the
    // next without ever being free in between.
    expect(tab.requestCount()).toBe(1);
    expect(locks.heldNames()).toHaveLength(1);
  });

  it('hand the lock over when the first one was online', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const tabLocks = locks.openTab();
    const first = await room.open('Bob', { indexedDb, locks: tabLocks });
    await online(first);
    const identityKey = first.engine.getLocalIdentityKey();

    const firstStop = first.engine.stop();
    const second = await room.open('Bob', { reload: first, locks: tabLocks });
    await firstStop;
    await online(second);

    expect(second.engine.getLocalIdentityKey()).toEqual(identityKey);
    expect(tabLocks.requestCount()).toBe(1);
    expect(second.events).toEqual([]);
  });

  it('wait for the release to be confirmed when the stop was awaited', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const tabLocks = locks.openTab();
    const first = await room.open('Bob', { indexedDb, locks: tabLocks });
    await online(first);

    // The simulated browser takes a release into account later than it
    // answers a request: asking again right away would find the lock held.
    await first.engine.stop();
    const second = await room.open('Bob', { reload: first, locks: tabLocks });
    await online(second);

    expect(second.engine.getState().connection).toEqual({ status: 'online' });
    expect(tabLocks.requestCount()).toBe(2);
  });

  it('take turns over several mounts in a row', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const tabLocks = locks.openTab();
    const tabs: Tab[] = [];
    const settled: Promise<void>[] = [];

    for (let mount = 0; mount < 4; mount += 1) {
      const previous = tabs.at(-1);
      if (previous !== undefined) {
        settled.push(previous.engine.stop());
      }
      const tab = room.create('Bob', {
        ...(previous === undefined ? { indexedDb } : { reload: previous }),
        locks: tabLocks,
      });
      tabs.push(tab);
      settled.push(tab.engine.start());
    }
    await Promise.all(settled);
    const last = tabs.at(-1);
    if (last === undefined) {
      throw new Error('No tab was mounted');
    }
    await online(last);

    for (const tab of tabs.slice(0, -1)) {
      expect(tab.engine.getState().connection).toEqual({
        status: 'closed',
        reason: { kind: 'stopped' },
      });
    }
    expect(locks.heldNames()).toHaveLength(1);
  });

  it('can be stopped at once while waiting for the one before', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const tabLocks = locks.openTab();
    const first = await room.open('Bob', { indexedDb, locks: tabLocks });
    await online(first);

    // A second engine of the same tab waits its turn; it is not refused.
    const second = room.create('Bob', { reload: first, locks: tabLocks });
    const secondStart = second.engine.start();
    await settle(first);
    expect(second.engine.getState().connection).toEqual({ status: 'starting' });

    await second.engine.stop();
    await secondStart;

    expect(second.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'stopped' },
    });
    expect(first.engine.getState().connection).toEqual({ status: 'online' });
    expect(first.events).toEqual([]);
  });
});

describe('an engine that closes or never ran', () => {
  it('gives the lock back when the relay refuses it', async () => {
    const { room, indexedDb, locks } = createBrowser();
    // Bob already exists in the room, from another browser.
    const elsewhere = await room.open('Bob');
    await online(elsewhere);

    const newcomer = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await vi.waitFor(() => {
      expect(newcomer.engine.getState().connection).toEqual(PSEUDO_TAKEN);
    });
    await newcomer.engine.whenIdle();

    // Refused by the relay this time: the lock was held, then given back, and
    // the keys created for the attempt are erased as before.
    expect(locks.heldNames()).toEqual([]);
    expect(await dumpKeystore(indexedDb)).toEqual({ identity: [], sessions: [], messages: [] });
    expect(elsewhere.engine.getState().connection).toEqual({ status: 'online' });
  });

  it('gives the lock back when it cannot start', async () => {
    const { room, indexedDb, locks } = createBrowser();
    // A record the key store cannot read makes the start fail.
    const database = await openKeystoreDatabase({ factory: indexedDb });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('identity', 'readwrite');
      transaction.objectStore('identity').put({ namespace: `${ROOM_ID}/Bob`, corrupt: true });
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error('Planting the record failed'));
      };
    });
    database.close();

    const bob = room.create('Bob', { indexedDb, locks: locks.openTab() });
    await expect(bob.engine.start()).rejects.toMatchObject({ code: 'STORAGE_FAILED' });

    expect(bob.engine.getState().connection).toMatchObject({
      status: 'closed',
      reason: { kind: 'failed' },
    });
    expect(locks.heldNames()).toEqual([]);
    // Leaving still works, under the lock, and frees it again.
    await bob.engine.leave();
    expect(await dumpKeystore(indexedDb)).toEqual({ identity: [], sessions: [], messages: [] });
    expect(locks.heldNames()).toEqual([]);
  });

  it('erases on leave only what no other tab is using', async () => {
    const { room, indexedDb, locks } = createBrowser();
    const first = await room.open('Bob', { indexedDb, locks: locks.openTab() });
    await online(first);
    const stored = await dumpKeystore(indexedDb);

    // An engine of another tab that was never started owns nothing.
    const idle = room.create('Bob', { indexedDb, locks: locks.openTab() });
    await idle.engine.leave();
    expect(await dumpKeystore(indexedDb)).toEqual(stored);
    expect(first.engine.getState().connection).toEqual({ status: 'online' });

    // Once the identity is free, leaving erases it, started or not.
    await first.engine.stop();
    const later = room.create('Bob', { indexedDb, locks: locks.openTab() });
    await later.engine.leave();
    expect(await dumpKeystore(indexedDb)).toEqual({ identity: [], sessions: [], messages: [] });
    expect(locks.heldNames()).toEqual([]);
  });
});

describe('without a usable lock manager', () => {
  it('none at all: a second tab on the same identity replaces the first, as before', async () => {
    const { room, indexedDb } = createBrowser();
    const first = await room.open('Bob', { indexedDb, locks: null });
    await online(first);

    const second = await room.open('Bob', { indexedDb, locks: null });
    await online(second);

    await vi.waitFor(() => {
      expect(first.engine.getState().connection).toEqual({
        status: 'closed',
        reason: { kind: 'session-replaced' },
      });
    });
    expect(second.engine.getLocalIdentityKey()).toEqual(first.engine.getLocalIdentityKey());
  });

  it('one the browser refuses to serve: the engine starts without the lock and says so', async () => {
    const { room, indexedDb } = createBrowser();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const refusing: IdentityLockManager = {
      request: () => Promise.reject(new DOMException('Access denied', 'SecurityError')),
    };

    const bob = await room.open('Bob', { indexedDb, locks: refusing });
    await online(bob);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('identity lock');
  });
});

describe('the default lock manager', () => {
  /**
   * Makes `navigator.locks` be the lock manager of a simulated tab.
   *
   * @param tab - Lock manager to expose, or `null` to remove the property.
   */
  function setNavigatorLocks(tab: IdentityLockManager | null): void {
    if (tab === null) {
      Reflect.deleteProperty(navigator, 'locks');
      return;
    }
    Object.defineProperty(navigator, 'locks', { configurable: true, value: tab });
  }

  afterEach(() => {
    setNavigatorLocks(null);
  });

  it('is navigator.locks when the browser has one, unless the option says otherwise', async () => {
    const { room, indexedDb, locks } = createBrowser();
    setNavigatorLocks(locks.openTab());
    const first = await room.open('Bob', { indexedDb, locks: 'browser' });
    await online(first);
    expect(locks.heldNames()).toHaveLength(1);

    // Another tab has a `navigator.locks` of its own.
    setNavigatorLocks(locks.openTab());
    const second = await room.open('Bob', { indexedDb, locks: 'browser' });
    expect(second.engine.getState().connection).toEqual(PSEUDO_TAKEN);
    expect(first.engine.getState().connection).toEqual({ status: 'online' });

    // `locks: null` turns the lock off even where the browser offers one.
    const unlocked = await room.open('Bob', { indexedDb, locks: null });
    await online(unlocked);
    await vi.waitFor(() => {
      expect(first.engine.getState().connection).toEqual({
        status: 'closed',
        reason: { kind: 'session-replaced' },
      });
    });
  });
});

/**
 * Finds a real lock manager on the platform running the tests: recent
 * versions of Node expose the Web Locks API as `locks` in
 * `node:worker_threads`. The module name is not a literal because the
 * application's type-checking has no Node typings.
 *
 * @returns The platform's lock manager, or `null` when it has none.
 */
async function platformLocks(): Promise<IdentityLockManager | null> {
  const builtin = 'node:worker_threads';
  try {
    const loaded: unknown = await import(/* @vite-ignore */ builtin);
    if (typeof loaded !== 'object' || loaded === null || !('locks' in loaded)) {
      return null;
    }
    const { locks } = loaded;
    if (typeof locks !== 'object' || locks === null || !('request' in locks)) {
      return null;
    }
    const { request } = locks;
    if (typeof request !== 'function') {
      return null;
    }
    return {
      request: (name, options, callback) =>
        Reflect.apply(request, locks, [name, options, callback]) as Promise<unknown>,
    };
  } catch {
    // No such module on this platform: the tests below are skipped.
    return null;
  }
}

const realLocks = await platformLocks();

describe.skipIf(realLocks === null)('with the real lock manager of the platform', () => {
  /**
   * Gives a tab its own view of the platform's locks: a distinct lock
   * manager object, as each page has its own `navigator.locks`.
   *
   * @returns The lock manager of a new tab.
   * @throws {Error} When the platform has no lock manager (the suite is then skipped).
   */
  function openRealTab(): IdentityLockManager {
    if (realLocks === null) {
      throw new Error('The platform has no lock manager');
    }
    const shared = realLocks;
    return { request: (name, options, callback) => shared.request(name, options, callback) };
  }

  it('refuses a second tab, then lets it in once the first one stopped', async () => {
    const { room, indexedDb } = createBrowser();
    const first = await room.open('Bob', { indexedDb, locks: openRealTab() });
    await online(first);

    const second = await room.open('Bob', { indexedDb, locks: openRealTab() });
    expect(second.engine.getState().connection).toEqual(PSEUDO_TAKEN);
    expect(first.engine.getState().connection).toEqual({ status: 'online' });

    await first.engine.stop();
    const third = await room.open('Bob', { indexedDb, locks: openRealTab() });
    await online(third);
    expect(third.engine.getLocalIdentityKey()).toEqual(first.engine.getLocalIdentityKey());
  });

  it('lets the engines of one tab follow each other without waiting', async () => {
    const { room, indexedDb } = createBrowser();
    const tabLocks = openRealTab();
    const first = room.create('Bob', { indexedDb, locks: tabLocks });
    const firstStart = first.engine.start();
    const firstStop = first.engine.stop();
    const second = room.create('Bob', { reload: first, locks: tabLocks });
    await Promise.all([firstStart, firstStop, second.engine.start()]);
    await online(second);

    const secondStop = second.engine.stop();
    const third = await room.open('Bob', { reload: first, locks: tabLocks });
    await secondStop;
    await online(third);
    expect(third.events).toEqual([]);
  });
});
