/**
 * The three key derivations of the Double Ratchet, as recommended by the
 * specification: KDF_RK (root chain), KDF_CK (symmetric chains) and the
 * derivation of the AEAD key and nonce from a message key.
 *
 * Pure functions over the primitives layer; they hold no state.
 */
import {
  AEAD_NONCE_LENGTH,
  asSymmetricKey,
  hkdfSha256,
  hmacSha256,
  SYMMETRIC_KEY_LENGTH,
  type SharedSecret,
  type SymmetricKey,
} from '../primitives/index.ts';

import {
  CHAIN_KDF_MESSAGE_KEY_INPUT,
  CHAIN_KDF_NEXT_CHAIN_KEY_INPUT,
  MESSAGE_KDF_INFO,
  ROOT_KDF_INFO,
} from './constants.ts';

/** HKDF salt of the message-key derivation: one hash length of zero bytes, as the specification recommends. */
const MESSAGE_KDF_SALT = new Uint8Array(SYMMETRIC_KEY_LENGTH);

/** Output of {@link kdfRootKey}. */
export interface RootKdfOutput {
  /** Root key that replaces the input one. */
  readonly rootKey: SymmetricKey;
  /** First chain key of the sending or receiving chain being started. */
  readonly chainKey: SymmetricKey;
}

/** Output of {@link kdfChainKey}. */
export interface ChainKdfOutput {
  /** Chain key that replaces the input one. */
  readonly chainKey: SymmetricKey;
  /** Key of exactly one message. */
  readonly messageKey: SymmetricKey;
}

/** Output of {@link deriveCipherKeys}. */
export interface CipherKeys {
  /** XChaCha20-Poly1305 key. */
  readonly aeadKey: SymmetricKey;
  /** 24-byte XChaCha20-Poly1305 nonce. */
  readonly nonce: Uint8Array;
}

/**
 * KDF_RK: mixes a Diffie-Hellman output into the root key.
 * HKDF-SHA-256 with the root key as salt, the DH output as input keying
 * material and a constant `info`; 64 bytes split into root key then chain key.
 *
 * @param rootKey - Current root key.
 * @param dhOutput - X25519 output of the current ratchet key pairs.
 * @returns The next root key and a fresh chain key.
 */
export function kdfRootKey(rootKey: SymmetricKey, dhOutput: SharedSecret): RootKdfOutput {
  const output = hkdfSha256({
    inputKeyMaterial: dhOutput,
    salt: rootKey,
    info: ROOT_KDF_INFO,
    length: 2 * SYMMETRIC_KEY_LENGTH,
  });
  return {
    rootKey: asSymmetricKey(output.slice(0, SYMMETRIC_KEY_LENGTH)),
    chainKey: asSymmetricKey(output.slice(SYMMETRIC_KEY_LENGTH)),
  };
}

/**
 * KDF_CK: advances a symmetric chain by one message.
 * HMAC-SHA-256 keyed by the chain key, over the constant `0x01` for the
 * message key and `0x02` for the next chain key.
 *
 * @param chainKey - Current chain key.
 * @returns The next chain key and the message key. Neither reveals the input
 *   chain key, which is what makes deleting it worthwhile.
 */
export function kdfChainKey(chainKey: SymmetricKey): ChainKdfOutput {
  return {
    messageKey: asSymmetricKey(hmacSha256(chainKey, CHAIN_KDF_MESSAGE_KEY_INPUT)),
    chainKey: asSymmetricKey(hmacSha256(chainKey, CHAIN_KDF_NEXT_CHAIN_KEY_INPUT)),
  };
}

/**
 * Expands a message key into the AEAD key and nonce.
 * HKDF-SHA-256 with an all-zero salt and a constant `info`; 56 bytes split
 * into a 32-byte key then a 24-byte nonce. A message key encrypts one message
 * only, so the derived nonce is never reused under the derived key.
 *
 * @param messageKey - Key of one message.
 * @returns The XChaCha20-Poly1305 key and nonce for that message.
 */
export function deriveCipherKeys(messageKey: SymmetricKey): CipherKeys {
  const output = hkdfSha256({
    inputKeyMaterial: messageKey,
    salt: MESSAGE_KDF_SALT,
    info: MESSAGE_KDF_INFO,
    length: SYMMETRIC_KEY_LENGTH + AEAD_NONCE_LENGTH,
  });
  return {
    aeadKey: asSymmetricKey(output.slice(0, SYMMETRIC_KEY_LENGTH)),
    nonce: output.slice(SYMMETRIC_KEY_LENGTH),
  };
}
