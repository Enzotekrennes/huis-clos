/**
 * X25519 Diffie-Hellman (RFC 7748): key pair generation, public key of a
 * private key, and shared secret.
 *
 * Thin typed wrapper over `@noble/curves`; the curve arithmetic is entirely
 * the library's. Signatures live in `ed25519.ts`.
 */
import { x25519 } from '@noble/curves/ed25519.js';

import { assertLength } from './bytes.ts';
import { PrimitiveError } from './errors.ts';
import { drawRandomBytes, systemRandomSource, type RandomSource } from './random.ts';
import {
  asSharedSecret,
  asX25519PrivateKey,
  asX25519PublicKey,
  KEY_LENGTH,
  type KeyPair,
  type SharedSecret,
  type X25519PrivateKey,
  type X25519PublicKey,
} from './types.ts';

/** An X25519 private key and its public key. */
export type X25519KeyPair = KeyPair<X25519PrivateKey, X25519PublicKey>;

/**
 * Generates an X25519 key pair for Diffie-Hellman.
 *
 * @param random - Source of the 32 private-key bytes; defaults to the platform
 *   generator. Inject a deterministic source only in tests and test vectors.
 * @returns The private key (the 32 drawn bytes, unclamped as in RFC 7748 §6.1)
 *   and the matching public key.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the source does not return 32 bytes.
 */
export function generateX25519KeyPair(random: RandomSource = systemRandomSource): X25519KeyPair {
  const seed = drawRandomBytes(random, KEY_LENGTH, 'an X25519 private key');
  const { secretKey, publicKey } = x25519.keygen(seed);
  return {
    privateKey: asX25519PrivateKey(secretKey),
    publicKey: asX25519PublicKey(publicKey),
  };
}

/**
 * Computes the X25519 public key of a private key (RFC 7748 §6.1: the base
 * point multiplied by the clamped scalar). Used to rebuild a key pair from a
 * stored private key and to check that a stored pair is consistent.
 *
 * @param privateKey - 32-byte private key.
 * @returns The matching public key; the same one `generateX25519KeyPair`
 *   returns when its source yields these 32 bytes.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the private key is not 32 bytes.
 */
export function x25519PublicKeyFromPrivate(privateKey: X25519PrivateKey): X25519PublicKey {
  assertLength(privateKey, KEY_LENGTH, 'X25519 private key');
  return asX25519PublicKey(x25519.getPublicKey(privateKey));
}

/**
 * Computes the X25519 shared secret between a local private key and a peer
 * public key. Both sides obtain the same 32 bytes.
 *
 * @param privateKey - Local private key.
 * @param peerPublicKey - Public key of the other party, possibly attacker-chosen.
 * @returns The raw shared secret; feed it to a KDF, never use it directly as a key.
 * @throws {PrimitiveError} `INVALID_LENGTH` when a key is not 32 bytes.
 * @throws {PrimitiveError} `WEAK_PUBLIC_KEY` when the peer key is a
 *   low-order point: the shared secret would be all zeros whatever the private
 *   key, so the exchange is refused (RFC 7748 §6.1).
 */
export function x25519DiffieHellman(
  privateKey: X25519PrivateKey,
  peerPublicKey: X25519PublicKey,
): SharedSecret {
  // Brands are compile-time only; re-checking here keeps the catch below
  // specific to the low-order case.
  assertLength(privateKey, KEY_LENGTH, 'X25519 private key');
  assertLength(peerPublicKey, KEY_LENGTH, 'X25519 public key');
  try {
    return asSharedSecret(x25519.getSharedSecret(privateKey, peerPublicKey));
  } catch (cause) {
    throw new PrimitiveError(
      'WEAK_PUBLIC_KEY',
      'X25519 Diffie-Hellman refused: the peer public key is a low-order point and would produce an all-zero shared secret. Check where the peer key comes from.',
      { cause },
    );
  }
}
