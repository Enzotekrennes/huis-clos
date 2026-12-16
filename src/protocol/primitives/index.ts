/**
 * Public API of the primitives layer, the lowest level of the protocol.
 *
 * Typed, synchronous wrappers over the noble libraries: X25519, Ed25519,
 * HKDF/HMAC-SHA-256, XChaCha20-Poly1305, byte helpers and encodings. Nothing
 * here implements a cryptographic primitive, touches the DOM or the network.
 * The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export { AEAD_NONCE_LENGTH, AEAD_TAG_LENGTH, aeadDecrypt, aeadEncrypt } from './aead.ts';
export { concatBytes, constantTimeEqual } from './bytes.ts';
export {
  ED25519_SIGNATURE_LENGTH,
  ed25519PrivateKeyToX25519,
  ed25519PublicKeyFromPrivate,
  ed25519PublicKeyToX25519,
  ed25519Sign,
  ed25519Verify,
  generateEd25519KeyPair,
  type Ed25519KeyPair,
} from './ed25519.ts';
export { base64UrlToBytes, bytesToBase64Url, bytesToHex, hexToBytes } from './encoding.ts';
export { PrimitiveError, type PrimitiveErrorCode } from './errors.ts';
export {
  HKDF_SHA256_MAX_LENGTH,
  SHA256_OUTPUT_LENGTH,
  hkdfSha256,
  hmacSha256,
  type HkdfSha256Params,
} from './kdf.ts';
export { systemRandomSource, type RandomSource } from './random.ts';
export {
  KEY_LENGTH,
  SHARED_SECRET_LENGTH,
  SYMMETRIC_KEY_LENGTH,
  asEd25519PrivateKey,
  asEd25519PublicKey,
  asSharedSecret,
  asSymmetricKey,
  asX25519PrivateKey,
  asX25519PublicKey,
  type Ed25519PrivateKey,
  type Ed25519PublicKey,
  type KeyPair,
  type SharedSecret,
  type SymmetricKey,
  type X25519PrivateKey,
  type X25519PublicKey,
} from './types.ts';
export {
  generateX25519KeyPair,
  x25519DiffieHellman,
  x25519PublicKeyFromPrivate,
  type X25519KeyPair,
} from './x25519.ts';
