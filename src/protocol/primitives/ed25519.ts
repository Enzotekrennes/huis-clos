/**
 * Ed25519 signatures (RFC 8032), public key of a private key, and conversion of an Ed25519 identity key to
 * X25519.
 *
 * Thin typed wrapper over `@noble/curves`. The conversion lets one identity
 * key both sign prekeys and take part in Diffie-Hellman; it uses the functions
 * shipped by the library and is where this project departs from Signal's
 * XEdDSA.
 */
import { ed25519 } from '@noble/curves/ed25519.js';

import { assertLength } from './bytes.ts';
import { PrimitiveError } from './errors.ts';
import { drawRandomBytes, systemRandomSource, type RandomSource } from './random.ts';
import {
  asEd25519PrivateKey,
  asEd25519PublicKey,
  asX25519PrivateKey,
  asX25519PublicKey,
  KEY_LENGTH,
  type Ed25519PrivateKey,
  type Ed25519PublicKey,
  type KeyPair,
  type X25519PrivateKey,
  type X25519PublicKey,
} from './types.ts';

/** Size in bytes of an Ed25519 signature (RFC 8032). */
export const ED25519_SIGNATURE_LENGTH = 64;

/** An Ed25519 private key and its public key. */
export type Ed25519KeyPair = KeyPair<Ed25519PrivateKey, Ed25519PublicKey>;

/**
 * Generates an Ed25519 key pair for signing.
 *
 * @param random - Source of the 32 private-key bytes; defaults to the platform
 *   generator. Inject a deterministic source only in tests and test vectors.
 * @returns The private key (the 32-byte seed of RFC 8032) and the matching public key.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the source does not return 32 bytes.
 */
export function generateEd25519KeyPair(random: RandomSource = systemRandomSource): Ed25519KeyPair {
  const seed = drawRandomBytes(random, KEY_LENGTH, 'an Ed25519 private key');
  const { secretKey, publicKey } = ed25519.keygen(seed);
  return {
    privateKey: asEd25519PrivateKey(secretKey),
    publicKey: asEd25519PublicKey(publicKey),
  };
}

/**
 * Computes the Ed25519 public key of a private key (RFC 8032 §5.1.5). Used to
 * rebuild an identity key pair from a stored or published private key.
 *
 * @param privateKey - 32-byte private key (seed).
 * @returns The matching public key; the same one `generateEd25519KeyPair`
 *   returns when its source yields these 32 bytes.
 * @throws {PrimitiveError} `INVALID_LENGTH` when the private key is not 32 bytes.
 */
export function ed25519PublicKeyFromPrivate(privateKey: Ed25519PrivateKey): Ed25519PublicKey {
  assertLength(privateKey, KEY_LENGTH, 'Ed25519 private key');
  return asEd25519PublicKey(ed25519.getPublicKey(privateKey));
}

/**
 * Signs a message with Ed25519. The signature is deterministic: the same key
 * and message always give the same bytes.
 *
 * @param privateKey - Signer's private key.
 * @param message - Bytes to sign, of any length (may be empty).
 * @returns The 64-byte signature.
 */
export function ed25519Sign(privateKey: Ed25519PrivateKey, message: Uint8Array): Uint8Array {
  return ed25519.sign(message, privateKey);
}

/**
 * Checks an Ed25519 signature, with the strict decoding rules of RFC 8032
 * (non-canonical encodings accepted by ZIP-215 are refused).
 *
 * @param publicKey - Claimed signer's public key, possibly attacker-chosen.
 * @param message - Bytes that were signed.
 * @param signature - Signature to check, possibly attacker-chosen.
 * @returns `true` only when the signature is valid for this key and message.
 *   A signature of the wrong size or a public key that is not a valid point
 *   gives `false`; the function does not throw on untrusted input.
 */
export function ed25519Verify(
  publicKey: Ed25519PublicKey,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (signature.length !== ED25519_SIGNATURE_LENGTH) {
    return false;
  }
  return ed25519.verify(signature, message, publicKey, { zip215: false });
}

/**
 * Converts an Ed25519 public key to the X25519 public key of the same key
 * pair, so an identity key can be used in Diffie-Hellman.
 *
 * @param publicKey - Ed25519 public key, possibly attacker-chosen.
 * @returns The X25519 public key that matches `ed25519PrivateKeyToX25519` of
 *   the corresponding private key.
 * @throws {PrimitiveError} `INVALID_PUBLIC_KEY` when the bytes do not
 *   decode to a point of the Ed25519 curve.
 */
export function ed25519PublicKeyToX25519(publicKey: Ed25519PublicKey): X25519PublicKey {
  try {
    return asX25519PublicKey(ed25519.utils.toMontgomery(publicKey));
  } catch (cause) {
    throw new PrimitiveError(
      'INVALID_PUBLIC_KEY',
      'Cannot convert the Ed25519 public key to X25519: the bytes are not a valid curve point. Check where the identity key comes from.',
      { cause },
    );
  }
}

/**
 * Converts an Ed25519 private key to the X25519 private key of the same key
 * pair.
 *
 * @param privateKey - Ed25519 private key (seed).
 * @returns The X25519 private key whose public key is
 *   `ed25519PublicKeyToX25519` of the corresponding Ed25519 public key.
 */
export function ed25519PrivateKeyToX25519(privateKey: Ed25519PrivateKey): X25519PrivateKey {
  return asX25519PrivateKey(ed25519.utils.toMontgomerySecret(privateKey));
}
