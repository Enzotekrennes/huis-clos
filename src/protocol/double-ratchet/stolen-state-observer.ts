/**
 * Test-only model of the attacker of the "stolen key" scenario: someone who
 * copies the complete session state of one peer (the victim) at one instant,
 * sees every message on the network before and after, and tries to decrypt
 * each of them with what was stolen. The attacker is passive: it never sends
 * or alters anything.
 *
 * Exposes `stealState` and `tryToRead`. Nothing is decided by rule: a message
 * counts as read only when an AEAD decryption actually succeeded. The property
 * tests use it to locate where forward secrecy and post-compromise recovery
 * take effect. Not part of the public API.
 *
 * What the stolen state gives, and how it is used here:
 * - the victim's receiving side (root key, ratchet private key, receiving
 *   chain key, skipped keys): messages addressed to the victim are fed to the
 *   real `decrypt` on a copy of the stolen state, which advances exactly as
 *   the victim's would, Diffie-Hellman ratchet steps included;
 * - the victim's sending chain key: messages sent by the victim under the
 *   ratchet key it had at the time of the theft are decrypted by deriving the
 *   chain forward (KDF_CK), as the victim's peer does.
 */
import {
  aeadDecrypt,
  concatBytes,
  constantTimeEqual,
  PrimitiveError,
  type RandomSource,
  type SymmetricKey,
  type X25519PublicKey,
} from '../primitives/index.ts';

import {
  decrypt,
  deserializeState,
  DoubleRatchetError,
  encodeHeader,
  MAX_SKIP,
  type RatchetMessage,
  type RatchetState,
} from './index.ts';
import { deriveCipherKeys, kdfChainKey } from './key-derivation.ts';
import { deterministicRandom } from './test-helpers.ts';

/** Direction of an observed message, relative to the peer whose state was stolen. */
export type ObservedDirection = 'to-victim' | 'from-victim';

/** Everything the attacker holds; updated as it reads messages. */
export interface StolenStateObserver {
  /** Copy of the victim's state, advanced by each message to the victim that decrypts. */
  receiving: RatchetState;
  /** Ratchet public key the victim was sending under when the state was stolen. */
  readonly sendingRatchetKey: X25519PublicKey;
  /** Stolen sending chain key, advanced as the victim's later messages are read; `null` when the victim had none. */
  sendingChainKey: SymmetricKey | null;
  /** Number of the next message key `sendingChainKey` yields. */
  nextSendingNumber: number;
  /** Message keys derived from the stolen sending chain and not used yet, by message number. */
  readonly sendingMessageKeys: Map<number, SymmetricKey>;
  /** Associated data of the session; public (the two identity keys). */
  readonly associatedData: Uint8Array;
  /** Source of the key pairs the copied receiving side generates; they never match the victim's. */
  readonly random: RandomSource;
}

/**
 * Starts an attacker from a copy of a peer's serialized session state.
 *
 * @param serializedState - Output of `serializeState` for the victim, at the
 *   instant of the theft.
 * @param associatedData - Associated data of the session.
 * @returns The attacker, holding nothing but the copy.
 * @throws {DoubleRatchetError} `INVALID_STATE` when the text is not a valid state.
 */
export function stealState(
  serializedState: string,
  associatedData: Uint8Array,
): StolenStateObserver {
  const stolen = deserializeState(serializedState);
  return {
    receiving: stolen,
    sendingRatchetKey: stolen.dhSelf.publicKey,
    sendingChainKey: stolen.sendingChainKey,
    nextSendingNumber: stolen.sendingMessageNumber,
    sendingMessageKeys: new Map(),
    associatedData,
    random: deterministicRandom('stolen-state-observer'),
  };
}

/**
 * Tries to decrypt a message addressed to the victim, as the victim would.
 *
 * @param observer - Attacker; its receiving copy advances on success only.
 * @param message - Observed message.
 * @returns The plaintext, or `null` when the copy cannot decrypt it.
 */
function readAsVictim(observer: StolenStateObserver, message: RatchetMessage): Uint8Array | null {
  try {
    const result = decrypt(observer.receiving, message, observer.associatedData, observer.random);
    observer.receiving = result.state;
    return result.plaintext;
  } catch (error) {
    if (error instanceof DoubleRatchetError) {
      return null;
    }
    throw error;
  }
}

/**
 * Tries to decrypt a message sent by the victim, from the stolen sending
 * chain key.
 *
 * @param observer - Attacker; its sending chain advances up to the message.
 * @param message - Observed message.
 * @returns The plaintext, or `null` when the message was sent under another
 *   ratchet key, before the theft, or does not authenticate.
 */
function readFromSendingChain(
  observer: StolenStateObserver,
  message: RatchetMessage,
): Uint8Array | null {
  const { header } = message;
  const isStolenChain = constantTimeEqual(header.dhPublicKey, observer.sendingRatchetKey);
  if (!isStolenChain || header.messageNumber - observer.nextSendingNumber > MAX_SKIP) {
    return null;
  }
  while (observer.sendingChainKey !== null && observer.nextSendingNumber <= header.messageNumber) {
    const { chainKey, messageKey } = kdfChainKey(observer.sendingChainKey);
    observer.sendingMessageKeys.set(observer.nextSendingNumber, messageKey);
    observer.sendingChainKey = chainKey;
    observer.nextSendingNumber += 1;
  }
  const messageKey = observer.sendingMessageKeys.get(header.messageNumber);
  if (messageKey === undefined) {
    return null;
  }
  const { aeadKey, nonce } = deriveCipherKeys(messageKey);
  try {
    const plaintext = aeadDecrypt(
      aeadKey,
      nonce,
      message.ciphertext,
      concatBytes(observer.associatedData, encodeHeader(header)),
    );
    observer.sendingMessageKeys.delete(header.messageNumber);
    return plaintext;
  } catch (error) {
    if (error instanceof PrimitiveError && error.code === 'AEAD_AUTHENTICATION_FAILED') {
      return null;
    }
    throw error;
  }
}

/**
 * Tries to decrypt one observed message with the stolen material.
 *
 * @param observer - Attacker; updated when the message is read.
 * @param direction - Whether the victim is the receiver or the sender.
 * @param message - Header and ciphertext seen on the network.
 * @returns The plaintext when a decryption succeeded, `null` otherwise.
 */
export function tryToRead(
  observer: StolenStateObserver,
  direction: ObservedDirection,
  message: RatchetMessage,
): Uint8Array | null {
  return direction === 'to-victim'
    ? readAsVictim(observer, message)
    : readFromSendingChain(observer, message);
}
