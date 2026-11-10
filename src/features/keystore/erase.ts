/**
 * Erasure of everything the key store holds for one tab identity, for the
 * "leave the room" action.
 *
 * Exposes `eraseIdentityData`. It deletes records of one namespace only and
 * does not touch `sessionStorage`; see `clearTabIdentity` for that.
 */
import {
  IDENTITY_STORE,
  MESSAGES_STORE,
  NAMESPACE_INDEX,
  SESSIONS_STORE,
  requestToPromise,
  runTransaction,
  type KeystoreDatabase,
} from './database.ts';
import { namespaceOf } from './records.ts';
import type { TabIdentity } from './tab-identity.ts';

/**
 * Deletes every record an index holds under one key.
 *
 * @param index - Index of a live `readwrite` transaction.
 * @param key - Index key whose records are deleted.
 * @returns Resolves once every matching record has been deleted.
 */
function deleteAllWithKey(index: IDBIndex, key: IDBValidKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = index.openCursor(key);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor === null) {
        resolve();
        return;
      }
      cursor.delete();
      cursor.continue();
    };
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB cursor failed without an error.'));
    };
  });
}

/**
 * Erases the private keys, sessions and message history of one identity, in
 * a single transaction: either everything is gone or nothing is.
 *
 * @param database - Open key store database.
 * @param identity - Room and pseudo whose data is erased. Other pseudos of
 *   the same room and other rooms are left untouched.
 * @throws {KeystoreError} `STORAGE_FAILED` when IndexedDB refuses the
 *   deletion; nothing is erased in that case.
 * @remarks Permanently deletes private keys and plaintext from IndexedDB.
 *   Erasing an identity that has no data is not an error.
 */
export async function eraseIdentityData(
  database: KeystoreDatabase,
  identity: TabIdentity,
): Promise<void> {
  const namespace = namespaceOf(identity);
  await runTransaction(
    database,
    [IDENTITY_STORE, SESSIONS_STORE, MESSAGES_STORE],
    'readwrite',
    'Cannot erase the local data of this identity',
    async (transaction) => {
      await requestToPromise(transaction.objectStore(IDENTITY_STORE).delete(namespace));
      await deleteAllWithKey(
        transaction.objectStore(SESSIONS_STORE).index(NAMESPACE_INDEX),
        namespace,
      );
      await deleteAllWithKey(
        transaction.objectStore(MESSAGES_STORE).index(NAMESPACE_INDEX),
        namespace,
      );
    },
  );
}
