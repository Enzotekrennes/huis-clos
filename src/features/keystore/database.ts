/**
 * Promise-based access to the IndexedDB database of the key store: its name,
 * version and schema, how it is opened, and how a transaction is run.
 *
 * Exposes `openKeystoreDatabase` and the database constants; the record
 * stores build on `runTransaction` and `requestToPromise`. One database is
 * shared by every tab of the browser; records are told apart by their
 * namespace, never by the database name. No record shape is known here.
 */
import { KeystoreError, toKeystoreError } from './errors.ts';

/** Name of the IndexedDB database, shared by every room and pseudo of the browser. */
export const KEYSTORE_DATABASE_NAME = 'huis-clos.keystore';

/**
 * Version of the database schema. Increase it by one whenever a store or an
 * index is added, and extend `upgradeSchema` accordingly.
 */
export const KEYSTORE_DATABASE_VERSION = 1;

/** Store of the private X3DH key material, one record per identity. */
export const IDENTITY_STORE = 'identity';

/** Store of the sessions, one record per identity and correspondent. */
export const SESSIONS_STORE = 'sessions';

/** Store of the local message history. */
export const MESSAGES_STORE = 'messages';

/** Index of sessions and messages by namespace, to erase one identity. */
export const NAMESPACE_INDEX = 'byNamespace';

/** Index of messages by namespace and correspondent, to list one conversation. */
export const CONVERSATION_INDEX = 'byConversation';

/** Unique index of messages by namespace, direction and identifier, to deduplicate. */
export const ENVELOPE_INDEX = 'byEnvelope';

/** An open connection to the key store database. Close it with `close()`. */
export type KeystoreDatabase = IDBDatabase;

/** Options of `openKeystoreDatabase`. */
export interface OpenKeystoreOptions {
  /** IndexedDB implementation to use; defaults to the browser's. Tests pass a fake. */
  readonly factory?: IDBFactory;
  /** Database name; defaults to `KEYSTORE_DATABASE_NAME`. */
  readonly name?: string;
}

/**
 * Looks up the browser's IndexedDB without assuming it exists.
 *
 * @returns The factory, or `undefined` when the environment has none or
 *   forbids access to it.
 */
function browserIndexedDb(): IDBFactory | undefined {
  try {
    // The DOM typings declare `indexedDB` as always present, but some
    // environments lack it; the cast makes the absence checkable.
    return (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  } catch {
    // Reading the property throws a SecurityError when site data is blocked.
    return undefined;
  }
}

/**
 * Returns an object store during an upgrade, creating it when it is missing.
 *
 * @param database - Database being upgraded.
 * @param transaction - The upgrade transaction.
 * @param name - Store name.
 * @param options - Key path and key generator, used only on creation.
 * @returns The existing or new store.
 */
function ensureStore(
  database: IDBDatabase,
  transaction: IDBTransaction,
  name: string,
  options: IDBObjectStoreParameters,
): IDBObjectStore {
  return database.objectStoreNames.contains(name)
    ? transaction.objectStore(name)
    : database.createObjectStore(name, options);
}

/**
 * Creates an index during an upgrade unless it already exists.
 *
 * @param store - Store that carries the index.
 * @param name - Index name.
 * @param keyPath - Field or fields the index is built on.
 * @param options - Uniqueness, used only on creation.
 */
function ensureIndex(
  store: IDBObjectStore,
  name: string,
  keyPath: string | string[],
  options?: IDBIndexParameters,
): void {
  if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, options);
}

/**
 * Brings the database to the current schema. Idempotent: it only adds what is
 * missing, so it is safe from any older version and after an interrupted
 * upgrade.
 *
 * @param database - Database being upgraded.
 * @param transaction - The upgrade transaction.
 */
function upgradeSchema(database: IDBDatabase, transaction: IDBTransaction): void {
  ensureStore(database, transaction, IDENTITY_STORE, { keyPath: 'namespace' });

  const sessions = ensureStore(database, transaction, SESSIONS_STORE, {
    keyPath: ['namespace', 'peer'],
  });
  ensureIndex(sessions, NAMESPACE_INDEX, 'namespace');

  // The generated key records the local insertion order, which breaks ties
  // between messages that carry the same timestamp.
  const messages = ensureStore(database, transaction, MESSAGES_STORE, {
    keyPath: 'sequence',
    autoIncrement: true,
  });
  ensureIndex(messages, NAMESPACE_INDEX, 'namespace');
  ensureIndex(messages, CONVERSATION_INDEX, ['namespace', 'peer']);
  ensureIndex(messages, ENVELOPE_INDEX, ['namespace', 'direction', 'id'], { unique: true });
}

/**
 * Types a failure to open the database.
 *
 * @param cause - What the browser threw or reported.
 * @returns `NEWER_VERSION` or `QUOTA_EXCEEDED` when the browser says so,
 *   `UNAVAILABLE` for every other refusal.
 */
function openFailure(cause: unknown): KeystoreError {
  const typed = toKeystoreError(cause, 'Cannot open the local key store');
  if (typed.code !== 'STORAGE_FAILED') return typed;
  return new KeystoreError(
    'UNAVAILABLE',
    'Cannot open the local key store: the browser refused access to IndexedDB. Leave private browsing or allow site data for this page, then reload.',
    { cause },
  );
}

/**
 * Opens the key store database, creating or upgrading its schema when needed.
 *
 * @param options - IndexedDB implementation and database name; both default
 *   to the browser's database of the app.
 * @returns The open connection. It closes itself when another tab needs to
 *   upgrade the schema, so a stale tab never blocks a newer one.
 * @throws {KeystoreError} `UNAVAILABLE` when IndexedDB is missing or refuses
 *   to open (private browsing, blocked site data); `NEWER_VERSION` when the
 *   database on disk is more recent than this code; `UPGRADE_BLOCKED` when
 *   another tab keeps an older version open; `QUOTA_EXCEEDED` when there is
 *   no space left to create it.
 * @remarks Creates the database on first use.
 */
export function openKeystoreDatabase(options: OpenKeystoreOptions = {}): Promise<KeystoreDatabase> {
  const factory = options.factory ?? browserIndexedDb();
  if (factory === undefined) {
    return Promise.reject(
      new KeystoreError(
        'UNAVAILABLE',
        'Cannot open the local key store: this browser does not expose IndexedDB. Use a browser with IndexedDB enabled, outside private browsing.',
      ),
    );
  }

  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(options.name ?? KEYSTORE_DATABASE_NAME, KEYSTORE_DATABASE_VERSION);
    } catch (cause) {
      reject(openFailure(cause));
      return;
    }

    let blocked = false;
    request.onupgradeneeded = () => {
      const transaction = request.transaction;
      if (transaction === null) {
        // Cannot happen during an upgrade; throwing aborts it rather than
        // leaving a database without stores.
        throw new Error('IndexedDB delivered an upgrade without its transaction.');
      }
      upgradeSchema(request.result, transaction);
    };
    request.onblocked = () => {
      blocked = true;
      reject(
        new KeystoreError(
          'UPGRADE_BLOCKED',
          'Cannot upgrade the local key store: another tab of this site still uses the previous version. Close or reload the other tabs, then reload this one.',
        ),
      );
    };
    request.onerror = () => {
      reject(openFailure(request.error));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        // The caller was already told the open failed; do not leak the connection.
        database.close();
        return;
      }
      database.onversionchange = () => {
        database.close();
      };
      resolve(database);
    };
  });
}

/**
 * Wraps one IndexedDB request in a promise.
 *
 * @param request - Request just issued inside a live transaction.
 * @returns The request result. Rejects with the request error; unless the
 *   caller handles it, that error also aborts the transaction.
 */
export function requestToPromise<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB request failed without an error.'));
    };
  });
}

/**
 * Runs an operation inside one transaction and resolves only once the
 * transaction has committed, so a resolved promise means the data is durable.
 *
 * @param database - Open key store database.
 * @param storeNames - Stores the operation touches.
 * @param mode - `readonly` or `readwrite`.
 * @param action - Start of the error message on failure, e.g. `"Cannot save the session"`.
 * @param operation - Issues the requests. It must only await IndexedDB
 *   requests of this transaction: awaiting anything else lets the transaction
 *   commit early.
 * @returns What the operation returned, after the commit.
 * @throws {KeystoreError} The error thrown by the operation when it is one;
 *   otherwise `QUOTA_EXCEEDED`, `INVALID_INPUT` (value not cloneable) or
 *   `STORAGE_FAILED`. In every case the transaction is rolled back: none of
 *   its writes is visible.
 */
export function runTransaction<Result>(
  database: KeystoreDatabase,
  storeNames: string | string[],
  mode: IDBTransactionMode,
  action: string,
  operation: (transaction: IDBTransaction) => Promise<Result>,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(storeNames, mode);
    } catch (cause) {
      reject(toKeystoreError(cause, action));
      return;
    }

    let outcome: { readonly value: Result } | undefined;
    let failure: KeystoreError | undefined;

    transaction.oncomplete = () => {
      if (outcome === undefined) {
        reject(
          new KeystoreError(
            'STORAGE_FAILED',
            `${action}: the transaction committed before the operation finished. Retry the operation.`,
          ),
        );
        return;
      }
      resolve(outcome.value);
    };
    transaction.onabort = () => {
      reject(failure ?? toKeystoreError(transaction.error, action));
    };

    operation(transaction).then(
      (value) => {
        outcome = { value };
      },
      (cause: unknown) => {
        failure = toKeystoreError(cause, action);
        try {
          transaction.abort();
        } catch {
          // Already aborting because a request failed, or already finished:
          // `onabort` reports the failure, or it is reported right here.
          reject(failure);
        }
      },
    );
  });
}
