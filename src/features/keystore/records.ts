/**
 * Building blocks shared by the three record stores: the namespace key that
 * files a record under one tab identity, the schemas of byte fields, and the
 * validation that turns a malformed record into a typed error.
 *
 * Internal to the key store; nothing here opens a transaction.
 */
import { z } from 'zod';

import { pseudoSchema } from '../../shared/frames.ts';
import { KeystoreError } from './errors.ts';
import { tabIdentitySchema, type TabIdentity } from './tab-identity.ts';

/**
 * Separator between room identifier and pseudo in a namespace. Neither format
 * allows this character, so two different identities never share a namespace.
 */
const NAMESPACE_SEPARATOR = '/';

/**
 * Builds the namespace under which every record of an identity is filed:
 * `roomId/pseudo`.
 *
 * @param identity - Room and pseudo of the owner of the data.
 * @returns The namespace string, used as the first component of every key.
 * @throws {KeystoreError} `INVALID_INPUT` when the room identifier or the
 *   pseudo does not have the expected format.
 */
export function namespaceOf(identity: TabIdentity): string {
  const parsed = tabIdentitySchema.safeParse(identity);
  if (!parsed.success) {
    throw new KeystoreError(
      'INVALID_INPUT',
      'Cannot address the local key store: the room identifier or the pseudo is malformed. Check the tab identity passed to the store.',
    );
  }
  return `${parsed.data.roomId}${NAMESPACE_SEPARATOR}${parsed.data.pseudo}`;
}

/** Value of `Object.prototype.toString` for a `Uint8Array`. */
const UINT8_ARRAY_TAG = '[object Uint8Array]';

/** Namespace field of a stored record, as produced by `namespaceOf`. */
export const namespaceSchema = z.string().min(1);

/**
 * Copies bytes into a standalone array. Structured cloning stores the whole
 * buffer behind a view, so a key that is a slice of a larger buffer would
 * otherwise drag its neighbours into the database.
 *
 * @param bytes - Value to copy; not modified.
 * @returns A new `Uint8Array` that owns exactly these bytes.
 */
function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

/**
 * Tells whether a value is a `Uint8Array`, whichever JavaScript realm built
 * it. Structured cloning may hand back an array created by another realm, for
 * which `instanceof Uint8Array` is false.
 *
 * @param value - Anything read from the database or passed by the caller.
 * @returns True for a `Uint8Array` of any realm.
 */
function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === UINT8_ARRAY_TAG;
}

/** Any `Uint8Array`, before its size is checked. */
const bytesSchema = z.custom<Uint8Array>(isUint8Array, { error: 'Expected a Uint8Array' });

/**
 * Schema of a binary field of fixed size, stored as a `Uint8Array`.
 *
 * @param byteLength - Exact size required, in bytes.
 * @returns A schema that rejects any other type or size and yields a copy.
 */
export function fixedBytesSchema(byteLength: number) {
  return bytesSchema
    .refine((bytes) => bytes.length === byteLength, {
      error: `Expected ${String(byteLength)} bytes`,
    })
    .transform(copyBytes);
}

/** Schema of an opaque binary field: a non-empty `Uint8Array`, copied. */
export const opaqueBytesSchema = bytesSchema
  .refine((bytes) => bytes.length > 0, { error: 'Expected at least one byte' })
  .transform(copyBytes);

/**
 * Why a value is being validated: `CORRUPT_RECORD` for something read back
 * from the database, `INVALID_INPUT` for something the caller wants to store.
 */
export type ValidationFailureCode = 'CORRUPT_RECORD' | 'INVALID_INPUT';

/**
 * Validates a record against its schema, on the way in and on the way out, so
 * the store never returns or writes a half-valid object.
 *
 * @param schema - Shape the record must have.
 * @param value - Record to check: read from IndexedDB or assembled from caller input.
 * @param code - Error code to raise, which says where the value comes from.
 * @param subject - Name of the record in the error message, e.g. `"session with Bob"`.
 * @returns The validated record, with unknown fields dropped and byte fields copied.
 * @throws {KeystoreError} With the given code when the value does not match.
 *   The message names the invalid fields, never their content.
 */
export function parseRecord<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  code: ValidationFailureCode,
  subject: string,
): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;

  const fields = [
    ...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(whole record)')),
  ].join(', ');
  if (code === 'CORRUPT_RECORD') {
    throw new KeystoreError(
      code,
      `The stored ${subject} is corrupt (invalid fields: ${fields}). Leave the room to erase the local data of this identity, then join again.`,
    );
  }
  throw new KeystoreError(
    code,
    `Cannot store the ${subject}: invalid fields: ${fields}. Check the sizes and formats of the values passed to the store.`,
  );
}

/** Pseudo of a correspondent, second component of session and message keys. */
export const peerSchema = pseudoSchema;

/**
 * Checks the pseudo of a correspondent before it is used in a key.
 *
 * @param peer - Pseudo given by the caller.
 * @returns The same pseudo.
 * @throws {KeystoreError} `INVALID_INPUT` when it does not have the pseudo format.
 */
export function parsePeer(peer: string): string {
  return parseRecord(peerSchema, peer, 'INVALID_INPUT', 'correspondent pseudo');
}
