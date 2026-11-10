/**
 * Helpers shared by the Double Ratchet unit tests: a reproducible random
 * source, a ready-made session and a small harness that sends and receives
 * text. Test-only; nothing here is exported by the public API.
 */
import {
  asSymmetricKey,
  concatBytes,
  generateX25519KeyPair,
  hmacSha256,
  type RandomSource,
  type SymmetricKey,
  type X25519KeyPair,
} from '../primitives/index.ts';

import {
  decrypt,
  DoubleRatchetError,
  encrypt,
  initInitiator,
  initResponder,
  type DecryptResult,
  type EncryptResult,
  type RatchetMessage,
  type RatchetState,
  type RatchetTrace,
} from './index.ts';

/** Associated data used by every test session, standing in for the AD of X3DH. */
export const ASSOCIATED_DATA = new TextEncoder().encode('alice-identity||bob-identity');

/**
 * Builds a random source whose output depends only on a seed, so a test can
 * be replayed byte for byte. Not random at all: tests only.
 *
 * @param seed - Label that selects the byte stream.
 * @returns A source yielding HMAC-SHA-256(seed, counter) blocks in sequence.
 */
export function deterministicRandom(seed: string): RandomSource {
  const key = new TextEncoder().encode(seed);
  let counter = 0;
  return (byteLength) => {
    const blocks: Uint8Array[] = [];
    for (let produced = 0; produced < byteLength; produced += 32) {
      blocks.push(hmacSha256(key, new TextEncoder().encode(String(counter))));
      counter += 1;
    }
    return concatBytes(...blocks).slice(0, byteLength);
  };
}

/**
 * Encodes text as UTF-8.
 *
 * @param text - Text to encode.
 * @returns Its bytes.
 */
export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Returns a copy of the bytes with the lowest bit of one byte inverted.
 *
 * @param bytes - Original value, left untouched.
 * @param index - Position of the byte to alter.
 * @returns The altered copy.
 */
export function flipBit(bytes: Uint8Array, index: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 1;
  return copy;
}

/** One side of a test conversation; `state` is replaced after each successful operation. */
export interface Party {
  state: RatchetState;
  /** Source of this party's new ratchet key pairs. */
  readonly random: RandomSource;
}

/** A freshly initialized pair of sessions and the material they were built from. */
export interface TestSession {
  readonly alice: Party;
  readonly bob: Party;
  /** Stand-in for the secret X3DH would produce. */
  readonly sharedKey: SymmetricKey;
  /** Bob's initial ratchet key pair (his signed prekey in X3DH). */
  readonly bobRatchetKeyPair: X25519KeyPair;
}

/**
 * Creates both sides of a session directly from the primitives, without X3DH.
 *
 * @param seed - Seed of every random draw of the session; the same seed
 *   reproduces the same keys.
 * @returns Alice as initiator and Bob as responder.
 */
export function createSession(seed = 'session'): TestSession {
  const sharedKey = asSymmetricKey(deterministicRandom(`${seed}/shared-key`)(32));
  const bobRatchetKeyPair = generateX25519KeyPair(deterministicRandom(`${seed}/bob-prekey`));
  const aliceRandom = deterministicRandom(`${seed}/alice`);
  return {
    alice: {
      state: initInitiator(sharedKey, bobRatchetKeyPair.publicKey, aliceRandom),
      random: aliceRandom,
    },
    bob: {
      state: initResponder(sharedKey, bobRatchetKeyPair),
      random: deterministicRandom(`${seed}/bob`),
    },
    sharedKey,
    bobRatchetKeyPair,
  };
}

/**
 * Encrypts a text for the peer and commits the sender's new state.
 *
 * @param sender - Sending party; its state is replaced.
 * @param text - Plaintext.
 * @returns The full result of `encrypt`.
 */
export function send(sender: Party, text: string): EncryptResult {
  const result = encrypt(sender.state, utf8(text), ASSOCIATED_DATA);
  sender.state = result.state;
  return result;
}

/**
 * Decrypts a message and commits the receiver's new state.
 *
 * @param receiver - Receiving party; its state is replaced on success only.
 * @param message - Message to decrypt.
 * @returns The full result of `decrypt` and the plaintext decoded as UTF-8.
 */
export function receive(
  receiver: Party,
  message: RatchetMessage,
): DecryptResult & { text: string } {
  const result = decrypt(receiver.state, message, ASSOCIATED_DATA, receiver.random);
  receiver.state = result.state;
  return { ...result, text: new TextDecoder().decode(result.plaintext) };
}

/**
 * Reads the message key an operation used from its trace.
 *
 * @param trace - Trace of a successful `encrypt` or `decrypt`.
 * @returns The message key in hex.
 */
export function messageKeyOf(trace: RatchetTrace): string {
  const step = trace.steps.find((candidate) => candidate.step === 'cipher-keys');
  if (step === undefined) {
    throw new Error('Trace has no cipher-keys step.');
  }
  return step.messageKey.hex;
}

/**
 * Lists the step identifiers of a trace, in order.
 *
 * @param trace - Trace to summarize.
 * @returns One identifier per step.
 */
export function stepNames(trace: RatchetTrace): string[] {
  return trace.steps.map((step) => step.step);
}

/**
 * Runs a call expected to fail and reports how it failed.
 *
 * @param call - Call under test.
 * @returns The `DoubleRatchetError` code, `"NO_ERROR"` when the call
 *   returned, or `"OTHER_ERROR"` for an untyped failure.
 */
export function errorCodeOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return error instanceof DoubleRatchetError ? error.code : 'OTHER_ERROR';
  }
  return 'NO_ERROR';
}
