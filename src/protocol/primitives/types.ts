/**
 * Nominal (branded) byte types of the protocol and their checked constructors.
 *
 * A raw `Uint8Array` says nothing about its role; these brands stop an
 * X25519 key from being passed where an Ed25519 key, a shared secret or a
 * symmetric key is expected. The brand exists only at compile time: at run
 * time every value is a plain `Uint8Array`.
 *
 * The `as*` functions are the only way to brand bytes coming from outside
 * (storage, network, test vectors). They check the size, not the content.
 */
import { assertLength } from './bytes.ts';

/** Size in bytes of every X25519 and Ed25519 key, private or public (RFC 7748, RFC 8032). */
export const KEY_LENGTH = 32;

/** Size in bytes of an X25519 shared secret (RFC 7748). */
export const SHARED_SECRET_LENGTH = 32;

/** Size in bytes of a symmetric key: XChaCha20-Poly1305 key, chain key or root key. */
export const SYMMETRIC_KEY_LENGTH = 32;

declare const brand: unique symbol;

/** Bytes tagged with a compile-time role. */
type Branded<Role extends string> = Uint8Array & { readonly [brand]: Role };

/** X25519 private key (32 bytes), used for Diffie-Hellman. Never leaves the browser. */
export type X25519PrivateKey = Branded<'X25519PrivateKey'>;

/** X25519 public key (32 bytes, Montgomery u-coordinate). */
export type X25519PublicKey = Branded<'X25519PublicKey'>;

/** Ed25519 private key (32-byte seed, RFC 8032), used to sign. Never leaves the browser. */
export type Ed25519PrivateKey = Branded<'Ed25519PrivateKey'>;

/** Ed25519 public key (32 bytes, compressed Edwards point). */
export type Ed25519PublicKey = Branded<'Ed25519PublicKey'>;

/** Raw output of an X25519 Diffie-Hellman (32 bytes). Must go through a KDF before use as a key. */
export type SharedSecret = Branded<'SharedSecret'>;

/** Uniformly random 32-byte symmetric key, typically an HKDF or HMAC output. */
export type SymmetricKey = Branded<'SymmetricKey'>;

/** A private key together with the public key derived from it. */
export interface KeyPair<PrivateKey, PublicKey> {
  /** Secret half; stays in the browser. */
  readonly privateKey: PrivateKey;
  /** Public half; safe to publish. */
  readonly publicKey: PublicKey;
}

/**
 * Checks the size of a byte string and tags it with a role.
 *
 * @param bytes - Value to brand; returned as-is, not copied.
 * @param expectedLength - Required size in bytes.
 * @param label - Name of the value in the error message.
 * @returns The same array, typed with the requested brand.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the size differs.
 */
function brandBytes<Role extends string>(
  bytes: Uint8Array,
  expectedLength: number,
  label: string,
): Branded<Role> {
  assertLength(bytes, expectedLength, label);
  // The brand is a phantom property that never exists at run time, so a cast
  // is the only way to attach it. This is the single place where it happens.
  return bytes as Branded<Role>;
}

/**
 * Tags 32 bytes as an X25519 private key.
 *
 * @param bytes - Raw private key, e.g. read from local storage.
 * @returns The same array, branded.
 * @throws {PrimitiveError} `INVALID_LENGTH` when it is not 32 bytes.
 */
export function asX25519PrivateKey(bytes: Uint8Array): X25519PrivateKey {
  return brandBytes(bytes, KEY_LENGTH, 'X25519 private key');
}

/**
 * Tags 32 bytes as an X25519 public key. The point itself is not validated:
 * a low-order key is rejected later, by the Diffie-Hellman.
 *
 * @param bytes - Raw public key, e.g. received from the relay.
 * @returns The same array, branded.
 * @throws {PrimitiveError} `INVALID_LENGTH` when it is not 32 bytes.
 */
export function asX25519PublicKey(bytes: Uint8Array): X25519PublicKey {
  return brandBytes(bytes, KEY_LENGTH, 'X25519 public key');
}

/**
 * Tags 32 bytes as an Ed25519 private key (seed).
 *
 * @param bytes - Raw private key, e.g. read from local storage.
 * @returns The same array, branded.
 * @throws {PrimitiveError} `INVALID_LENGTH` when it is not 32 bytes.
 */
export function asEd25519PrivateKey(bytes: Uint8Array): Ed25519PrivateKey {
  return brandBytes(bytes, KEY_LENGTH, 'Ed25519 private key');
}

/**
 * Tags 32 bytes as an Ed25519 public key. The point itself is not validated:
 * an invalid key makes verification return `false` and conversion throw.
 *
 * @param bytes - Raw public key, e.g. received from the relay.
 * @returns The same array, branded.
 * @throws {PrimitiveError} `INVALID_LENGTH` when it is not 32 bytes.
 */
export function asEd25519PublicKey(bytes: Uint8Array): Ed25519PublicKey {
  return brandBytes(bytes, KEY_LENGTH, 'Ed25519 public key');
}

/**
 * Tags 32 bytes as a Diffie-Hellman shared secret.
 *
 * @param bytes - Raw shared secret.
 * @returns The same array, branded.
 * @throws {PrimitiveError} `INVALID_LENGTH` when it is not 32 bytes.
 */
export function asSharedSecret(bytes: Uint8Array): SharedSecret {
  return brandBytes(bytes, SHARED_SECRET_LENGTH, 'Shared secret');
}

/**
 * Tags 32 bytes as a symmetric key, typically a slice of an HKDF output.
 *
 * @param bytes - Raw key material; must already be uniformly random.
 * @returns The same array, branded.
 * @throws {PrimitiveError} `INVALID_LENGTH` when it is not 32 bytes.
 */
export function asSymmetricKey(bytes: Uint8Array): SymmetricKey {
  return brandBytes(bytes, SYMMETRIC_KEY_LENGTH, 'Symmetric key');
}
