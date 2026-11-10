/**
 * Unit tests of the tab identity kept in `sessionStorage`: what is written,
 * and the tolerant reading (invalid value or unusable storage → `null`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  TAB_IDENTITY_STORAGE_KEY,
  clearTabIdentity,
  readTabIdentity,
  storeTabIdentity,
  type TabIdentityStorage,
} from './tab-identity.ts';
import { ALICE, ROOM_ID } from './test-support.ts';

/**
 * In-memory storage, inspectable by the tests.
 *
 * @param entries - Initial content.
 * @returns The fake storage and its backing map.
 */
function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  const storage: TabIdentityStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
  return { storage, map };
}

/** Storage whose every access throws, as when the browser blocks site data. */
const BROKEN_STORAGE: TabIdentityStorage = {
  getItem: () => {
    throw new DOMException('Blocked', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('Quota', 'QuotaExceededError');
  },
  removeItem: () => {
    throw new DOMException('Blocked', 'SecurityError');
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('storeTabIdentity', () => {
  it('writes room and pseudo alone under the documented key', () => {
    const { storage, map } = memoryStorage();

    expect(storeTabIdentity(storage, ALICE)).toBe(true);

    expect(Object.fromEntries(map)).toEqual({
      'huis-clos.tab-identity': JSON.stringify({ roomId: ROOM_ID, pseudo: 'Alice' }),
    });
  });

  it('refuses a malformed identity without writing', () => {
    const { storage, map } = memoryStorage();

    expect(storeTabIdentity(storage, { roomId: 'too-short', pseudo: 'Alice' })).toBe(false);
    expect(storeTabIdentity(storage, { roomId: ROOM_ID, pseudo: 'A/B' })).toBe(false);

    expect(map.size).toBe(0);
  });

  it('reports a refused write without throwing, and logs why', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(storeTabIdentity(BROKEN_STORAGE, ALICE)).toBe(false);
    expect(storeTabIdentity(undefined, ALICE)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('readTabIdentity', () => {
  it('returns what was stored', () => {
    const { storage } = memoryStorage();
    storeTabIdentity(storage, ALICE);

    expect(readTabIdentity(storage)).toEqual(ALICE);
  });

  it.each([
    ['text that is not JSON', 'Alice'],
    ['a JSON value that is not an object', '"Alice"'],
    ['a missing pseudo', JSON.stringify({ roomId: ROOM_ID })],
    ['a malformed room identifier', JSON.stringify({ roomId: '../x', pseudo: 'Alice' })],
    ['a malformed pseudo', JSON.stringify({ roomId: ROOM_ID, pseudo: '' })],
  ])('ignores %s', (_label, value) => {
    const { storage } = memoryStorage({ [TAB_IDENTITY_STORAGE_KEY]: value });

    expect(readTabIdentity(storage)).toBeNull();
  });

  it('returns null when nothing is stored, storage is missing or throws', () => {
    expect(readTabIdentity(memoryStorage().storage)).toBeNull();
    expect(readTabIdentity(undefined)).toBeNull();
    expect(readTabIdentity(BROKEN_STORAGE)).toBeNull();
  });
});

describe('clearTabIdentity', () => {
  it('forgets the identity', () => {
    const { storage } = memoryStorage();
    storeTabIdentity(storage, ALICE);

    expect(clearTabIdentity(storage)).toBe(true);

    expect(readTabIdentity(storage)).toBeNull();
  });

  it('reports an unusable storage without throwing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(clearTabIdentity(BROKEN_STORAGE)).toBe(false);
    expect(clearTabIdentity(undefined)).toBe(false);
  });
});
