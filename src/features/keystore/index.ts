/**
 * Public API of the key store: everything a tab persists locally.
 *
 * An IndexedDB database holds, per tab identity (`roomId/pseudo`), the
 * private X3DH key material, the sessions and the plaintext history;
 * `sessionStorage` holds the tab identity itself. Two tabs of one browser
 * share the database and never read or overwrite each other's records; the
 * identity lock keeps two tabs from running the same identity at once.
 *
 * No React, no network and no protocol logic: the store validates shapes and
 * sizes, and treats session state and public traces as opaque. The rest of
 * the code base imports from this file only. The fixtures of `testing/` are
 * left out on purpose: specs import them from their own files, so nothing
 * test-only can end up in the bundle.
 *
 * @packageDocumentation
 */
export {
  KEYSTORE_DATABASE_NAME,
  KEYSTORE_DATABASE_VERSION,
  openKeystoreDatabase,
  type KeystoreDatabase,
  type OpenKeystoreOptions,
} from './database.ts';
export { eraseIdentityData } from './erase.ts';
export { KeystoreError, type KeystoreErrorCode } from './errors.ts';
export {
  IDENTITY_LOCK_PREFIX,
  browserLockManager,
  claimIdentityLock,
  identityLockName,
  type IdentityLockClaim,
  type IdentityLockManager,
  type IdentityLockOutcome,
} from './identity-lock.ts';
export {
  addOneTimePrekeys,
  consumeOneTimePrekey,
  createIdentityKeys,
  loadIdentityKeys,
} from './identity-store.ts';
export {
  MAX_MESSAGE_TIMESTAMP_MS,
  MESSAGE_ID_MAX_LENGTH,
  listMessages,
  saveMessage,
  saveSessionWithMessage,
  updateMessageDelivery,
  type MessageDeliveryState,
  type MessageDirection,
  type StoredMessage,
} from './message-store.ts';
export {
  clearSessionVerification,
  listSessionPeers,
  loadSession,
  markSessionVerified,
  saveSession,
  type SessionSnapshot,
  type SessionVerification,
  type StoredSession,
  type VerificationOutcome,
} from './session-store.ts';
export {
  TAB_IDENTITY_STORAGE_KEY,
  clearTabIdentity,
  readTabIdentity,
  storeTabIdentity,
  tabIdentitySchema,
  type TabIdentity,
  type TabIdentityStorage,
} from './tab-identity.ts';
