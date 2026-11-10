/**
 * Tests of the database layer: opening, reopening with the data intact, and
 * the typed errors when IndexedDB is missing, refuses to open, is full or
 * holds a more recent schema.
 */
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import {
  IDENTITY_STORE,
  KEYSTORE_DATABASE_NAME,
  KEYSTORE_DATABASE_VERSION,
  MESSAGES_STORE,
  SESSIONS_STORE,
  openKeystoreDatabase,
} from './database.ts';
import { KeystoreError } from './errors.ts';
import { createIdentityKeys, loadIdentityKeys } from './identity-store.ts';
import { listMessages, saveMessage } from './message-store.ts';
import { loadSession, saveSession } from './session-store.ts';
import {
  ALICE,
  openFreshDatabase,
  sampleKeys,
  sampleMessage,
  sampleSession,
} from './test-support.ts';

/**
 * Builds an IndexedDB whose `open` request fails asynchronously with a named
 * error, as browsers do when storage is refused or full.
 *
 * @param errorName - Name of the `DOMException` the request reports.
 * @returns The failing factory.
 */
function factoryFailingWith(errorName: string): IDBFactory {
  const request: { error: DOMException; onerror: (() => void) | null } = {
    error: new DOMException('Simulated failure', errorName),
    onerror: null,
  };
  const open = () => {
    queueMicrotask(() => request.onerror?.());
    return request;
  };
  // Only `open` and the request's `error`/`onerror` are exercised; a full
  // IDBFactory implementation would add nothing to the test.
  return { open } as unknown as IDBFactory;
}

describe('openKeystoreDatabase', () => {
  it('creates the three stores under the documented name and version', async () => {
    const { database } = await openFreshDatabase();

    expect(database.name).toBe(KEYSTORE_DATABASE_NAME);
    expect(database.version).toBe(KEYSTORE_DATABASE_VERSION);
    expect([...database.objectStoreNames].sort()).toEqual(
      [IDENTITY_STORE, MESSAGES_STORE, SESSIONS_STORE].sort(),
    );
  });

  it('finds every record again after the database is closed and reopened', async () => {
    const { database, factory } = await openFreshDatabase();
    const keys = sampleKeys();
    const session = sampleSession('Bob', 1);
    const message = sampleMessage();
    await createIdentityKeys(database, ALICE, keys);
    await saveSession(database, ALICE, session);
    await saveMessage(database, ALICE, message);
    database.close();

    const reopened = await openKeystoreDatabase({ factory });

    expect(await loadIdentityKeys(reopened, ALICE)).toEqual(keys);
    expect(await loadSession(reopened, ALICE, 'Bob')).toMatchObject(session);
    expect(await listMessages(reopened, ALICE, 'Bob')).toEqual([message]);
  });

  it('reports UNAVAILABLE when the environment has no IndexedDB', async () => {
    // jsdom does not provide IndexedDB, like a browser with storage disabled.
    await expect(openKeystoreDatabase()).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'UNAVAILABLE',
    });
  });

  it('reports UNAVAILABLE when the browser refuses to open the database', async () => {
    const refusing = {
      open: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    } as unknown as IDBFactory; // Only `open` is exercised.

    const failure: unknown = await openKeystoreDatabase({ factory: refusing }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(KeystoreError);
    expect(failure).toMatchObject({ code: 'UNAVAILABLE' });
    expect(String(failure)).toMatch(/private browsing/);
  });

  it('reports UNAVAILABLE when the open request fails (private browsing)', async () => {
    await expect(
      openKeystoreDatabase({ factory: factoryFailingWith('InvalidStateError') }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('reports QUOTA_EXCEEDED when there is no space to create the database', async () => {
    await expect(
      openKeystoreDatabase({ factory: factoryFailingWith('QuotaExceededError') }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
  });

  it('reports NEWER_VERSION when the database on disk is more recent', async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(KEYSTORE_DATABASE_NAME, KEYSTORE_DATABASE_VERSION + 1);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => {
        reject(request.error ?? new Error('Setup failed.'));
      };
    });

    await expect(openKeystoreDatabase({ factory })).rejects.toMatchObject({
      name: 'KeystoreError',
      code: 'NEWER_VERSION',
    });
  });
});
