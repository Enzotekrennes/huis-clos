/**
 * Key generation of the recipient side of X3DH (specification §3.2): identity
 * key, signed prekey, one-time prekeys, and extraction of the publishable part.
 *
 * Deviation from the specification: the identity key is an Ed25519 key pair and
 * the signed prekey is signed with Ed25519 (RFC 8032), not XEdDSA. See
 * `agreement.ts` for the full statement.
 */
import {
  ed25519Sign,
  generateEd25519KeyPair,
  generateX25519KeyPair,
  KEY_LENGTH,
  systemRandomSource,
  type Ed25519PrivateKey,
  type RandomSource,
} from '../primitives/index.ts';
import { X3dhError } from './errors.ts';
import { encodePublicKey } from './parameters.ts';
import type {
  OneTimePrekeyPair,
  PrekeyId,
  PublishedKeys,
  RecipientPrivateKeys,
  SignedPrekeyPair,
} from './types.ts';
import { assertByteLength, assertPrekeyId } from './validation.ts';

/** Choices made when generating a recipient's full key material. */
export interface GenerateRecipientKeysOptions {
  /** Identifier given to the signed prekey. */
  readonly signedPrekeyId: PrekeyId;
  /** Identifier of the first one-time prekey; the next ones count up from it. */
  readonly firstOneTimePrekeyId: PrekeyId;
  /** Number of one-time prekeys to generate; zero is allowed. */
  readonly oneTimePrekeyCount: number;
  /**
   * Source of randomness; defaults to the platform generator. Inject a
   * deterministic source only in tests and test vectors.
   */
  readonly random?: RandomSource;
}

/**
 * Generates a signed prekey: a fresh X25519 key pair whose encoded public key
 * is signed by the identity key, so an initiator can check that the server did
 * not substitute it.
 *
 * @param identityPrivateKey - Owner's Ed25519 identity private key.
 * @param id - Identifier published with the key.
 * @param random - Source of the 32 private-key bytes; defaults to the platform generator.
 * @returns The key pair, its identifier and the 64-byte signature of `Encode(publicKey)`.
 * @throws {X3dhError} `INVALID_INPUT` when the identifier is malformed or the
 *   identity key is not 32 bytes.
 */
export function generateSignedPrekey(
  identityPrivateKey: Ed25519PrivateKey,
  id: PrekeyId,
  random: RandomSource = systemRandomSource,
): SignedPrekeyPair {
  assertPrekeyId(id, 'signed prekey id');
  assertByteLength(identityPrivateKey, KEY_LENGTH, 'identity private key');
  const keyPair = generateX25519KeyPair(random);
  const signature = ed25519Sign(identityPrivateKey, encodePublicKey(keyPair.publicKey));
  return { id, keyPair, signature };
}

/**
 * Generates a batch of one-time prekeys with consecutive identifiers.
 *
 * @param firstId - Identifier of the first key; the caller keeps identifiers
 *   unique across batches.
 * @param count - Number of keys to generate, a non-negative integer.
 * @param random - Source of the private-key bytes, drawn once per key in
 *   identifier order; defaults to the platform generator.
 * @returns The key pairs, in identifier order (empty when `count` is zero).
 * @throws {X3dhError} `INVALID_INPUT` when `count` is not a non-negative
 *   integer or an identifier would not be a safe integer.
 */
export function generateOneTimePrekeys(
  firstId: PrekeyId,
  count: number,
  random: RandomSource = systemRandomSource,
): OneTimePrekeyPair[] {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new X3dhError(
      'INVALID_INPUT',
      `X3DH one-time prekey count must be a non-negative integer, got ${String(count)}.`,
    );
  }
  assertPrekeyId(firstId, 'first one-time prekey id');
  assertPrekeyId(firstId + count, 'last one-time prekey id');
  return Array.from({ length: count }, (_unused, index) => ({
    id: firstId + index,
    keyPair: generateX25519KeyPair(random),
  }));
}

/**
 * Generates everything a recipient needs before going offline: identity key,
 * signed prekey and a batch of one-time prekeys.
 *
 * @param options - Identifiers, batch size and randomness. With an injected
 *   source, bytes are drawn in this order: identity key, signed prekey, then
 *   each one-time prekey.
 * @returns The private key material, to store locally. Pass it to
 *   `toPublishedKeys` to obtain what may be uploaded.
 * @throws {X3dhError} `INVALID_INPUT` when an identifier or the count is malformed.
 */
export function generateRecipientKeys(options: GenerateRecipientKeysOptions): RecipientPrivateKeys {
  const random = options.random ?? systemRandomSource;
  const identityKeyPair = generateEd25519KeyPair(random);
  const signedPrekey = generateSignedPrekey(
    identityKeyPair.privateKey,
    options.signedPrekeyId,
    random,
  );
  const oneTimePrekeys = generateOneTimePrekeys(
    options.firstOneTimePrekeyId,
    options.oneTimePrekeyCount,
    random,
  );
  return { identityKeyPair, signedPrekey, oneTimePrekeys };
}

/**
 * Extracts the public part of a recipient's key material: what is uploaded to
 * the server and nothing else.
 *
 * @param privateKeys - Local key material.
 * @returns Identity public key, signed prekey with its signature, and every
 *   one-time prekey public key. No private key is reachable from the result.
 */
export function toPublishedKeys(privateKeys: RecipientPrivateKeys): PublishedKeys {
  const { identityKeyPair, signedPrekey, oneTimePrekeys } = privateKeys;
  return {
    identityKey: identityKeyPair.publicKey,
    signedPrekey: {
      id: signedPrekey.id,
      publicKey: signedPrekey.keyPair.publicKey,
      signature: signedPrekey.signature,
    },
    oneTimePrekeys: oneTimePrekeys.map(({ id, keyPair }) => ({
      id,
      publicKey: keyPair.publicKey,
    })),
  };
}
