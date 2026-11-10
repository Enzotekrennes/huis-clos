/**
 * Session state of the Double Ratchet and its strict text serialization.
 *
 * Exposes the immutable `RatchetState` (the variables DHs, DHr, RK, CKs, CKr,
 * Ns, Nr, PN and MKSKIPPED of the specification) and the pair
 * `serializeState` / `deserializeState`. The serialized form is canonical
 * JSON with hexadecimal byte fields: one state has exactly one text, which
 * makes it usable for local storage, for the "stolen key" copy and for
 * byte-for-byte comparison in tests. It contains every secret of the session
 * and must never leave the browser.
 */
import { z } from 'zod';

import {
  asSymmetricKey,
  asX25519PrivateKey,
  asX25519PublicKey,
  bytesToHex,
  constantTimeEqual,
  generateX25519KeyPair,
  hexToBytes,
  KEY_LENGTH,
  type SymmetricKey,
  type X25519KeyPair,
  type X25519PrivateKey,
  type X25519PublicKey,
} from '../primitives/index.ts';

import { MAX_MESSAGE_NUMBER, MAX_SKIPPED_MESSAGE_KEYS } from './constants.ts';
import { DoubleRatchetError } from './errors.ts';

/** Version tag of the serialized format; bump on any incompatible change. */
const SERIALIZATION_VERSION = 1;

/** A message key set aside for a message that has not arrived yet (one MKSKIPPED entry). */
export interface SkippedMessageKey {
  /** Peer ratchet public key of the receiving chain the key belongs to. */
  readonly dhPublicKey: X25519PublicKey;
  /** Number of the awaited message in that chain. */
  readonly messageNumber: number;
  /** Key that will decrypt it. */
  readonly messageKey: SymmetricKey;
}

/**
 * Complete state of one side of a session. Never mutated: every operation
 * returns a new object, so a caller can keep an older state untouched.
 */
export interface RatchetState {
  /** DHs: local ratchet key pair. */
  readonly dhSelf: X25519KeyPair;
  /** DHr: peer ratchet public key; `null` for the responder until the first message arrives. */
  readonly dhRemotePublicKey: X25519PublicKey | null;
  /** RK: root key. */
  readonly rootKey: SymmetricKey;
  /** CKs: sending chain key; `null` for the responder until the first message arrives. */
  readonly sendingChainKey: SymmetricKey | null;
  /** CKr: receiving chain key; `null` until the first message of the peer arrives. */
  readonly receivingChainKey: SymmetricKey | null;
  /** Ns: number of the next message to send in the current sending chain. */
  readonly sendingMessageNumber: number;
  /** Nr: number of the next message expected in the current receiving chain. */
  readonly receivingMessageNumber: number;
  /** PN: length of the previous sending chain. */
  readonly previousSendingChainLength: number;
  /** MKSKIPPED: keys of skipped messages, oldest first, at most `MAX_SKIPPED_MESSAGE_KEYS`. */
  readonly skippedMessageKeys: readonly SkippedMessageKey[];
}

/** Lowercase hex of exactly 32 bytes; every key of the state has this size. */
const keyHexSchema = z.string().regex(new RegExp(`^[0-9a-f]{${String(2 * KEY_LENGTH)}}$`));

/** Message counter: Nr can exceed the last header value by one. */
const counterSchema = z
  .int()
  .min(0)
  .max(MAX_MESSAGE_NUMBER + 1);

/** Shape of the serialized state; strict, so an unknown field is rejected. */
const serializedStateSchema = z.strictObject({
  version: z.literal(SERIALIZATION_VERSION),
  dhSelfPrivateKey: keyHexSchema,
  dhSelfPublicKey: keyHexSchema,
  dhRemotePublicKey: keyHexSchema.nullable(),
  rootKey: keyHexSchema,
  sendingChainKey: keyHexSchema.nullable(),
  receivingChainKey: keyHexSchema.nullable(),
  sendingMessageNumber: counterSchema,
  receivingMessageNumber: counterSchema,
  previousSendingChainLength: counterSchema,
  skippedMessageKeys: z
    .array(
      z.strictObject({
        dhPublicKey: keyHexSchema,
        messageNumber: counterSchema,
        messageKey: keyHexSchema,
      }),
    )
    .max(MAX_SKIPPED_MESSAGE_KEYS),
});

/** JSON form of a state, with byte fields in hex. */
type SerializedState = z.infer<typeof serializedStateSchema>;

/**
 * Builds the error of a rejected serialized state.
 *
 * @param reason - What is wrong, as a sentence fragment without secret values.
 * @param cause - Underlying parser or validation error, when there is one.
 * @returns The error to throw.
 */
function invalidState(reason: string, cause?: unknown): DoubleRatchetError {
  return new DoubleRatchetError(
    'INVALID_STATE',
    `Invalid serialized session state: ${reason}. The stored session is corrupted or was written by another version; open a new session.`,
    { cause },
  );
}

/**
 * Encodes a nullable key as hex.
 *
 * @param key - Key to encode, or `null`.
 * @returns Its hex form, or `null`.
 */
function nullableKeyToHex(key: Uint8Array | null): string | null {
  return key === null ? null : bytesToHex(key);
}

/**
 * Serializes a session state to canonical JSON.
 *
 * @param state - State to serialize; not modified.
 * @returns JSON text with a fixed field order and lowercase hex byte fields.
 *   Two equal states give the same text. The text holds private and symmetric
 *   keys: store it only in the browser.
 */
export function serializeState(state: RatchetState): string {
  const serialized: SerializedState = {
    version: SERIALIZATION_VERSION,
    dhSelfPrivateKey: bytesToHex(state.dhSelf.privateKey),
    dhSelfPublicKey: bytesToHex(state.dhSelf.publicKey),
    dhRemotePublicKey: nullableKeyToHex(state.dhRemotePublicKey),
    rootKey: bytesToHex(state.rootKey),
    sendingChainKey: nullableKeyToHex(state.sendingChainKey),
    receivingChainKey: nullableKeyToHex(state.receivingChainKey),
    sendingMessageNumber: state.sendingMessageNumber,
    receivingMessageNumber: state.receivingMessageNumber,
    previousSendingChainLength: state.previousSendingChainLength,
    skippedMessageKeys: state.skippedMessageKeys.map((skipped) => ({
      dhPublicKey: bytesToHex(skipped.dhPublicKey),
      messageNumber: skipped.messageNumber,
      messageKey: bytesToHex(skipped.messageKey),
    })),
  };
  return JSON.stringify(serialized);
}

/**
 * Decodes a nullable hex symmetric key.
 *
 * @param hex - 64 hex digits already validated by the schema, or `null`.
 * @returns The branded key, or `null`.
 */
function nullableSymmetricKey(hex: string | null): SymmetricKey | null {
  return hex === null ? null : asSymmetricKey(hexToBytes(hex));
}

/**
 * Recomputes the public key of a private ratchet key, to detect a stored pair
 * whose halves do not match.
 *
 * @param privateKey - Stored private key.
 * @returns The public key it actually corresponds to.
 */
function derivePublicKey(privateKey: X25519PrivateKey): X25519PublicKey {
  // The primitives layer derives a public key only through key generation;
  // feeding it the stored private key as the "random" bytes reproduces the pair.
  return generateX25519KeyPair(() => privateKey).publicKey;
}

/**
 * Checks the relations between fields that the schema cannot express.
 *
 * @param state - Decoded state.
 * @throws {DoubleRatchetError} `INVALID_STATE` when the ratchet key pair is
 *   inconsistent, the chain keys do not match the session stage, or two
 *   skipped keys target the same message.
 */
function assertConsistent(state: RatchetState): void {
  if (!constantTimeEqual(derivePublicKey(state.dhSelf.privateKey), state.dhSelf.publicKey)) {
    throw invalidState('the local ratchet public key does not match its private key');
  }
  const hasRemoteKey = state.dhRemotePublicKey !== null;
  if (hasRemoteKey !== (state.sendingChainKey !== null)) {
    throw invalidState('a sending chain key must exist exactly when a peer ratchet key is known');
  }
  if (!hasRemoteKey && (state.receivingChainKey !== null || state.skippedMessageKeys.length > 0)) {
    throw invalidState('a receiving chain or skipped keys exist without a peer ratchet key');
  }
  const seen = new Set<string>();
  for (const skipped of state.skippedMessageKeys) {
    const identifier = `${bytesToHex(skipped.dhPublicKey)}:${String(skipped.messageNumber)}`;
    if (seen.has(identifier)) {
      throw invalidState('two skipped message keys target the same message');
    }
    seen.add(identifier);
  }
}

/**
 * Parses and validates a session state produced by {@link serializeState}.
 *
 * @param text - Serialized state, e.g. read from local storage.
 * @returns The decoded state.
 * @throws {DoubleRatchetError} `INVALID_STATE` when the text is not JSON, has
 *   a missing, unknown or malformed field, is not in canonical form (field
 *   order, lowercase hex, no whitespace), or is internally inconsistent. The
 *   error message never contains key material.
 */
export function deserializeState(text: string): RatchetState {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw invalidState('it is not valid JSON', cause);
  }
  const parsed = serializedStateSchema.safeParse(json);
  if (!parsed.success) {
    // Zod issues may quote the offending value, which can be a key: only the
    // field paths are reported.
    const fields = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)').join(', ');
    throw invalidState(`unexpected value or shape at: ${fields}`);
  }
  const serialized = parsed.data;
  const state: RatchetState = {
    dhSelf: {
      privateKey: asX25519PrivateKey(hexToBytes(serialized.dhSelfPrivateKey)),
      publicKey: asX25519PublicKey(hexToBytes(serialized.dhSelfPublicKey)),
    },
    dhRemotePublicKey:
      serialized.dhRemotePublicKey === null
        ? null
        : asX25519PublicKey(hexToBytes(serialized.dhRemotePublicKey)),
    rootKey: asSymmetricKey(hexToBytes(serialized.rootKey)),
    sendingChainKey: nullableSymmetricKey(serialized.sendingChainKey),
    receivingChainKey: nullableSymmetricKey(serialized.receivingChainKey),
    sendingMessageNumber: serialized.sendingMessageNumber,
    receivingMessageNumber: serialized.receivingMessageNumber,
    previousSendingChainLength: serialized.previousSendingChainLength,
    skippedMessageKeys: serialized.skippedMessageKeys.map((skipped) => ({
      dhPublicKey: asX25519PublicKey(hexToBytes(skipped.dhPublicKey)),
      messageNumber: skipped.messageNumber,
      messageKey: asSymmetricKey(hexToBytes(skipped.messageKey)),
    })),
  };
  assertConsistent(state);
  if (serializeState(state) !== text) {
    throw invalidState('it is not in canonical form');
  }
  return state;
}
