/**
 * Parameters of this application's X3DH instance (specification §2.1 and §2.2):
 * the `info` string, the public-key encoding `Encode(PK)`, and the fixed HKDF
 * inputs (domain-separation prefix `F`, salt).
 *
 * Curve X25519, hash SHA-256, 32-byte shared key, as in the specification.
 *
 * Deviation from the specification: `Encode(PK)` is the 32 raw bytes of the
 * key, without the leading curve-type byte the specification recommends. The
 * application uses a single curve, so the type byte would carry no
 * information. An X25519 key is encoded as its little-endian u-coordinate
 * (RFC 7748); an identity key is encoded as its Ed25519 public key (RFC 8032),
 * the form in which it is published and compared by the users.
 */
import {
  KEY_LENGTH,
  SHA256_OUTPUT_LENGTH,
  type Ed25519PublicKey,
  type X25519PublicKey,
} from '../primitives/index.ts';

/**
 * HKDF `info` of this application (specification §2.1): an ASCII string that
 * binds every derived key to this protocol instance. Changing it changes every
 * shared key, hence the published test vectors.
 */
export const X3DH_INFO = 'HuisClos_X3DH_X25519_SHA-256_v1';

/** Size in bytes of `Encode(PK)`: the raw key, without a type prefix. */
export const ENCODED_PUBLIC_KEY_LENGTH = KEY_LENGTH;

/** Size in bytes of the prefix `F` for X25519 (specification §2.2). */
const DOMAIN_SEPARATION_PREFIX_LENGTH = 32;

/** Value of every byte of `F` (specification §2.2). */
const DOMAIN_SEPARATION_BYTE = 0xff;

/**
 * Builds `F`, the bytes placed before the Diffie-Hellman outputs in the HKDF
 * input (specification §2.2). The specification introduces it for domain
 * separation with XEdDSA; it is kept here although XEdDSA is not used, to stay
 * byte-compatible with the specified KDF.
 *
 * @returns A fresh array of 32 bytes `0xFF`.
 */
export function domainSeparationPrefix(): Uint8Array {
  return new Uint8Array(DOMAIN_SEPARATION_PREFIX_LENGTH).fill(DOMAIN_SEPARATION_BYTE);
}

/**
 * Builds the HKDF salt of the specification (§2.2): zero bytes, as many as the
 * hash output.
 *
 * @returns A fresh array of 32 zero bytes.
 */
export function hkdfSalt(): Uint8Array {
  return new Uint8Array(SHA256_OUTPUT_LENGTH);
}

/**
 * Encodes `X3DH_INFO` for HKDF.
 *
 * @returns The ASCII bytes of the info string.
 */
export function infoBytes(): Uint8Array {
  return new TextEncoder().encode(X3DH_INFO);
}

/**
 * `Encode(PK)` of the specification: the byte string that stands for a public
 * key in the prekey signature and in the associated data.
 *
 * @param publicKey - X25519 public key, or Ed25519 identity public key.
 * @returns A copy of the 32 raw key bytes (see the file header for the format).
 */
export function encodePublicKey(publicKey: Ed25519PublicKey | X25519PublicKey): Uint8Array {
  return Uint8Array.from(publicKey);
}
