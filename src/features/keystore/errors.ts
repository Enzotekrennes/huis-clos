/**
 * Typed errors of the local key store.
 *
 * Exposes `KeystoreError`, its `KeystoreErrorCode` union and `toKeystoreError`,
 * which turns whatever IndexedDB raised into a `KeystoreError`. Every failure
 * leaving this folder is a `KeystoreError`, so callers branch on a stable code
 * instead of parsing a browser-specific message.
 */

/**
 * Stable identifier of a key store failure.
 *
 * - `UNAVAILABLE`: the browser offers no IndexedDB or refused to open the
 *   database (private browsing, blocked site data).
 * - `NEWER_VERSION`: the database on disk was created by a more recent
 *   version of the app than the one running.
 * - `UPGRADE_BLOCKED`: another tab holds the database open on an older
 *   version and prevents the upgrade.
 * - `QUOTA_EXCEEDED`: the browser refused a write for lack of storage space.
 * - `CORRUPT_RECORD`: a stored record does not have the expected shape.
 * - `INVALID_INPUT`: a value given by the caller cannot be stored (wrong
 *   size, wrong format, or not structured-cloneable).
 * - `ALREADY_EXISTS`: the write would replace key material that must not be
 *   replaced.
 * - `NOT_FOUND`: the operation needs a record that does not exist.
 * - `STORAGE_FAILED`: any other IndexedDB failure; the transaction was
 *   rolled back.
 */
export type KeystoreErrorCode =
  | 'UNAVAILABLE'
  | 'NEWER_VERSION'
  | 'UPGRADE_BLOCKED'
  | 'QUOTA_EXCEEDED'
  | 'CORRUPT_RECORD'
  | 'INVALID_INPUT'
  | 'ALREADY_EXISTS'
  | 'NOT_FOUND'
  | 'STORAGE_FAILED';

/**
 * Error raised by every function of the key store.
 *
 * Messages never contain key material, session state or message text, so
 * they are safe to log.
 */
export class KeystoreError extends Error {
  /** Stable identifier to branch on. */
  readonly code: KeystoreErrorCode;

  /**
   * Builds the error.
   *
   * @param code - Stable identifier of the failure.
   * @param message - What failed, on what, and what to check; in English.
   * @param options - Standard error options; `cause` carries the browser error when there is one.
   */
  constructor(code: KeystoreErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'KeystoreError';
    this.code = code;
  }
}

/**
 * Reads the `name` of a thrown value, which is how IndexedDB tells its
 * failures apart (`QuotaExceededError`, `VersionError`, …).
 *
 * @param cause - Anything that was thrown or reported by a request.
 * @returns The name, or an empty string when the value has none.
 */
function errorName(cause: unknown): string {
  if (typeof cause !== 'object' || cause === null || !('name' in cause)) return '';
  return typeof cause.name === 'string' ? cause.name : '';
}

/**
 * Converts a failure raised by IndexedDB into a `KeystoreError`, keeping the
 * original as `cause`.
 *
 * @param cause - What was thrown or reported; a `KeystoreError` is returned unchanged.
 * @param action - What the store was doing, to start the message, e.g.
 *   `"Cannot save the session"`.
 * @returns The typed error: `QUOTA_EXCEEDED`, `NEWER_VERSION` or
 *   `INVALID_INPUT` (value not cloneable) when the browser error says so,
 *   `STORAGE_FAILED` otherwise.
 */
export function toKeystoreError(cause: unknown, action: string): KeystoreError {
  if (cause instanceof KeystoreError) return cause;
  switch (errorName(cause)) {
    case 'QuotaExceededError':
      return new KeystoreError(
        'QUOTA_EXCEEDED',
        `${action}: the browser storage quota is exhausted. Free some site data or leave the room to erase this identity.`,
        { cause },
      );
    case 'VersionError':
      return new KeystoreError(
        'NEWER_VERSION',
        `${action}: the local database was created by a more recent version of the app. Reload the page to get the latest version.`,
        { cause },
      );
    case 'DataCloneError':
      return new KeystoreError(
        'INVALID_INPUT',
        `${action}: a value cannot be structured-cloned into IndexedDB. Check that the public trace holds only plain data (no function, no class instance with methods).`,
        { cause },
      );
    default:
      return new KeystoreError(
        'STORAGE_FAILED',
        `${action}: IndexedDB reported a failure and the transaction was rolled back. Check the browser storage settings and retry.`,
        { cause },
      );
  }
}
