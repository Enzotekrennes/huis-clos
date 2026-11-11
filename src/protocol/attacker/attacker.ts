/**
 * The attacker of the "stolen key" scenario: someone who copies the complete
 * session state of one peer (the victim) at one instant, sees every message
 * on the network before and after, and tries to decrypt each of them with
 * what was stolen. The attacker is passive: it never sends or alters anything.
 *
 * Exposes `stealState` and `tryToRead`. Nothing is decided by rule: a message
 * counts as read only when an AEAD decryption actually succeeded. Where
 * forward secrecy and post-compromise recovery take effect is therefore an
 * observation, not a claim.
 *
 * What the stolen state gives, and how it is used here:
 * - the victim's receiving side (root key, ratchet private key, receiving
 *   chain key, skipped keys): messages addressed to the victim are fed to the
 *   real `decrypt` on a copy of the stolen state, which advances exactly as
 *   the victim's would, Diffie-Hellman ratchet steps included;
 * - the victim's sending chain key: messages sent by the victim under the
 *   ratchet key it had at the time of the theft are decrypted by deriving the
 *   chain forward (KDF_CK), as the victim's peer does.
 *
 * The attacker keeps every message key it derives, so messages can be shown
 * in any order and any number of times: whether a message is read does not
 * depend on what was shown before. Two limits, both shared with a legitimate
 * peer: a message more than `MAX_SKIP` messages ahead in its chain is not
 * attempted until the messages in between were shown, and the copy of the
 * receiving side keeps at most `MAX_SKIPPED_MESSAGE_KEYS` skipped keys.
 *
 * Pure functions: no DOM, no network, no storage. The real session is never
 * touched: the module works on a copy and never sees the original.
 */
import {
  decrypt,
  deriveCipherKeys,
  deserializeState,
  DoubleRatchetError,
  encodeHeader,
  kdfChainKey,
  MAX_SKIP,
  type DoubleRatchetErrorCode,
  type MessageHeader,
  type RatchetMessage,
  type RatchetTrace,
} from '../double-ratchet/index.ts';
import {
  aeadDecrypt,
  asSymmetricKey,
  bytesToHex,
  concatBytes,
  constantTimeEqual,
  hexToBytes,
  PrimitiveError,
  systemRandomSource,
  type RandomSource,
  type SymmetricKey,
  type X25519PublicKey,
} from '../primitives/index.ts';

import { publicValue, secretValue, type AttackerTraceStep } from './trace.ts';
import type {
  ObservedDirection,
  ObservedMessage,
  ObservedPeriod,
  ReadAttempt,
  StolenStateAttacker,
  UnreadableReason,
} from './types.ts';

/**
 * Starts an attacker from a copy of a peer's serialized session state.
 *
 * @param serializedState - Output of the Double Ratchet `serializeState` for
 *   the victim, at the instant of the theft.
 * @param associatedData - Associated data of the session (public: the two
 *   identity keys, as X3DH computed them); copied.
 * @param random - Source of the key pairs the copy of the receiving side
 *   generates when it follows a ratchet step; defaults to the platform
 *   generator. Those key pairs are never used to read anything. Inject a
 *   deterministic source only in tests.
 * @returns The attacker, holding nothing but an independent copy: the text it
 *   was built from and the session it came from are never touched again.
 * @throws {DoubleRatchetError} `INVALID_STATE` when the text is not a valid state.
 */
export function stealState(
  serializedState: string,
  associatedData: Uint8Array,
  random: RandomSource = systemRandomSource,
): StolenStateAttacker {
  const stolen = deserializeState(serializedState);
  return {
    stolen,
    receiving: stolen,
    sendingChainKey: stolen.sendingChainKey,
    nextSendingNumber: stolen.sendingMessageNumber,
    messageKeys: new Map(),
    associatedData: Uint8Array.from(associatedData),
    random,
  };
}

/**
 * Names a message key in the attacker's collection.
 *
 * @param direction - Direction of the message the key belongs to.
 * @param ratchetPublicKey - Ratchet public key of its chain.
 * @param messageNumber - Number of the message in that chain.
 * @returns The identifier of the key.
 */
function messageKeyId(
  direction: ObservedDirection,
  ratchetPublicKey: Uint8Array,
  messageNumber: number,
): string {
  return `${direction}:${bytesToHex(ratchetPublicKey)}:${String(messageNumber)}`;
}

/**
 * Returns the attacker's key collection with one more key.
 *
 * @param messageKeys - Current collection; not modified.
 * @param id - Identifier from {@link messageKeyId}.
 * @param messageKey - Key to keep.
 * @returns A new collection.
 */
function withMessageKey(
  messageKeys: ReadonlyMap<string, SymmetricKey>,
  id: string,
  messageKey: SymmetricKey,
): ReadonlyMap<string, SymmetricKey> {
  return new Map(messageKeys).set(id, messageKey);
}

/**
 * Words the failure on a ratchet key the stolen state does not cover.
 *
 * @param seen - When the envelope crossed the network.
 * @returns `CHAIN_CLOSED_BEFORE_THEFT` or `RATCHET_KEY_AFTER_THEFT`.
 */
function uncoveredChainReason(seen: ObservedPeriod): UnreadableReason {
  return seen === 'before-theft' ? 'CHAIN_CLOSED_BEFORE_THEFT' : 'RATCHET_KEY_AFTER_THEFT';
}

/**
 * Ends an attempt that read the message.
 *
 * @param attacker - Attacker after the attempt.
 * @param direction - Direction of the message.
 * @param steps - Steps performed; the outcome step is appended to a copy.
 * @param plaintext - What the AEAD decryption returned.
 * @returns The result of the attempt.
 */
function readResult(
  attacker: StolenStateAttacker,
  direction: ObservedDirection,
  steps: readonly AttackerTraceStep[],
  plaintext: Uint8Array,
): ReadAttempt {
  return {
    attacker,
    outcome: { read: true, plaintext },
    trace: { direction, steps: [...steps, { step: 'attacker-outcome', read: true }] },
  };
}

/**
 * Ends an attempt that did not read the message.
 *
 * @param attacker - Attacker after the attempt.
 * @param direction - Direction of the message.
 * @param steps - Steps performed; the outcome step is appended to a copy.
 * @param reason - Why the message stays out of reach.
 * @returns The result of the attempt.
 */
function unreadResult(
  attacker: StolenStateAttacker,
  direction: ObservedDirection,
  steps: readonly AttackerTraceStep[],
  reason: UnreadableReason,
): ReadAttempt {
  return {
    attacker,
    outcome: { read: false, reason },
    trace: { direction, steps: [...steps, { step: 'attacker-outcome', read: false, reason }] },
  };
}

/**
 * Runs the AEAD decryption of a message under a message key.
 *
 * @param messageKey - Key the attacker holds for this message.
 * @param message - Observed message.
 * @param encodedHeader - The 40 encoded bytes of its header.
 * @param associatedData - Associated data of the session.
 * @param steps - Trace under construction; receives `cipher-keys` and `ciphertext`.
 * @returns The plaintext, or `null` when the ciphertext does not authenticate.
 */
function openWithMessageKey(
  messageKey: SymmetricKey,
  message: RatchetMessage,
  encodedHeader: Uint8Array,
  associatedData: Uint8Array,
  steps: AttackerTraceStep[],
): Uint8Array | null {
  const { aeadKey, nonce } = deriveCipherKeys(messageKey);
  const fullAssociatedData = concatBytes(associatedData, encodedHeader);
  steps.push(
    {
      step: 'cipher-keys',
      messageKey: secretValue(messageKey),
      aeadKey: secretValue(aeadKey),
      nonce: secretValue(nonce),
    },
    {
      step: 'ciphertext',
      associatedData: publicValue(fullAssociatedData),
      ciphertext: publicValue(message.ciphertext),
    },
  );
  try {
    return aeadDecrypt(aeadKey, nonce, message.ciphertext, fullAssociatedData);
  } catch (error) {
    if (error instanceof PrimitiveError && error.code === 'AEAD_AUTHENTICATION_FAILED') {
      return null;
    }
    throw error;
  }
}

/**
 * Reads, in the trace of a successful decryption, the message key it used.
 *
 * @param trace - Trace returned by the Double Ratchet `decrypt`.
 * @returns The message key.
 * @throws {Error} When the trace has no `cipher-keys` step, which a
 *   successful decryption always records.
 */
function messageKeyUsedBy(trace: RatchetTrace): SymmetricKey {
  for (const step of trace.steps) {
    if (step.step === 'cipher-keys') {
      return asSymmetricKey(hexToBytes(step.messageKey.hex));
    }
  }
  throw new Error('The trace of a successful decryption has no cipher-keys step.');
}

/**
 * Explains why the copy of the victim's state rejected a message, from what
 * the stolen state held for the chain the header names.
 *
 * @param attacker - Attacker before the attempt.
 * @param header - Header of the rejected message.
 * @param seen - When the envelope crossed the network.
 * @param code - Code of the Double Ratchet rejection.
 * @returns The reason, or `null` for a code `decrypt` never raises.
 */
function rejectionReason(
  attacker: StolenStateAttacker,
  header: MessageHeader,
  seen: ObservedPeriod,
  code: DoubleRatchetErrorCode,
): UnreadableReason | null {
  if (code === 'TOO_MANY_SKIPPED_MESSAGES' || code === 'INVALID_HEADER') {
    return code;
  }
  if (code === 'DUPLICATE_MESSAGE') {
    return 'MESSAGE_KEY_ERASED';
  }
  if (code !== 'AUTHENTICATION_FAILED') {
    return null;
  }
  const isChainOf = (ratchetPublicKey: X25519PublicKey | null): boolean =>
    ratchetPublicKey !== null && constantTimeEqual(header.dhPublicKey, ratchetPublicKey);
  const { stolen } = attacker;
  const wasKeptAside = stolen.skippedMessageKeys.some(
    (skipped) => skipped.messageNumber === header.messageNumber && isChainOf(skipped.dhPublicKey),
  );
  const isStolenChain = isChainOf(stolen.dhRemotePublicKey);
  if (isStolenChain && header.messageNumber < stolen.receivingMessageNumber && !wasKeptAside) {
    // The copy has moved on to the peer's next chain, so it took this header
    // for a new ratchet key; the stolen state says what really happened.
    return 'MESSAGE_KEY_ERASED';
  }
  if (wasKeptAside || isStolenChain || isChainOf(attacker.receiving.dhRemotePublicKey)) {
    return 'AUTHENTICATION_FAILED';
  }
  return uncoveredChainReason(seen);
}

/**
 * Tries to decrypt a message addressed to the victim, as the victim would:
 * with the real `decrypt` on the copy of its state.
 *
 * @param attacker - Attacker before the attempt.
 * @param observed - Message addressed to the victim.
 * @param steps - Trace under construction; receives `victim-copy-decrypt`.
 * @returns The result; the copy advances, and the message key is kept, on
 *   success only.
 */
function readAsVictim(
  attacker: StolenStateAttacker,
  observed: ObservedMessage,
  steps: AttackerTraceStep[],
): ReadAttempt {
  const { message, seen } = observed;
  try {
    const result = decrypt(attacker.receiving, message, attacker.associatedData, attacker.random);
    steps.push({ step: 'victim-copy-decrypt', decrypted: true, ratchet: result.trace });
    const id = messageKeyId('to-victim', message.header.dhPublicKey, message.header.messageNumber);
    const next: StolenStateAttacker = {
      ...attacker,
      receiving: result.state,
      messageKeys: withMessageKey(attacker.messageKeys, id, messageKeyUsedBy(result.trace)),
    };
    return readResult(next, 'to-victim', steps, result.plaintext);
  } catch (error) {
    if (!(error instanceof DoubleRatchetError) || error.trace === null) {
      throw error;
    }
    const reason = rejectionReason(attacker, message.header, seen, error.code);
    if (reason === null) {
      throw error;
    }
    steps.push({ step: 'victim-copy-decrypt', decrypted: false, ratchet: error.trace });
    return unreadResult(attacker, 'to-victim', steps, reason);
  }
}

/**
 * Tries to decrypt a message sent by the victim, by deriving the stolen
 * sending chain forward up to the message.
 *
 * @param attacker - Attacker before the attempt; holds no key for this
 *   message yet.
 * @param observed - Message sent by the victim.
 * @param encodedHeader - The 40 encoded bytes of its header.
 * @param steps - Trace under construction; receives `stolen-sending-chain`,
 *   one `chain-advance` per derived key, then the AEAD steps.
 * @returns The result; the sending chain advances and every derived key is
 *   kept, whether the ciphertext authenticates or not.
 */
function readFromSendingChain(
  attacker: StolenStateAttacker,
  observed: ObservedMessage,
  encodedHeader: Uint8Array,
  steps: AttackerTraceStep[],
): ReadAttempt {
  const { message, seen } = observed;
  const { header } = message;
  const { stolen } = attacker;
  const stolenRatchetKey = stolen.dhSelf.publicKey;
  const sameChain =
    stolen.sendingChainKey !== null && constantTimeEqual(header.dhPublicKey, stolenRatchetKey);
  steps.push({
    step: 'stolen-sending-chain',
    stolenRatchetPublicKey: publicValue(stolenRatchetKey),
    headerRatchetPublicKey: publicValue(header.dhPublicKey),
    sameChain,
    firstStolenMessageNumber: stolen.sendingChainKey === null ? null : stolen.sendingMessageNumber,
    messageNumber: header.messageNumber,
  });
  if (!sameChain || attacker.sendingChainKey === null) {
    return unreadResult(attacker, 'from-victim', steps, uncoveredChainReason(seen));
  }
  if (header.messageNumber < stolen.sendingMessageNumber) {
    return unreadResult(attacker, 'from-victim', steps, 'MESSAGE_KEY_ERASED');
  }
  if (header.messageNumber - attacker.nextSendingNumber > MAX_SKIP) {
    return unreadResult(attacker, 'from-victim', steps, 'TOO_MANY_SKIPPED_MESSAGES');
  }

  const messageKeys = new Map(attacker.messageKeys);
  let chainKey = attacker.sendingChainKey;
  let nextNumber = attacker.nextSendingNumber;
  while (nextNumber <= header.messageNumber) {
    const derived = kdfChainKey(chainKey);
    steps.push({
      step: 'chain-advance',
      chain: 'sending',
      messageNumber: nextNumber,
      chainKeyBefore: secretValue(chainKey),
      chainKeyAfter: secretValue(derived.chainKey),
      messageKey: secretValue(derived.messageKey),
    });
    messageKeys.set(messageKeyId('from-victim', stolenRatchetKey, nextNumber), derived.messageKey);
    chainKey = derived.chainKey;
    nextNumber += 1;
  }
  const next: StolenStateAttacker = {
    ...attacker,
    sendingChainKey: chainKey,
    nextSendingNumber: nextNumber,
    messageKeys,
  };
  const messageKey = messageKeys.get(
    messageKeyId('from-victim', stolenRatchetKey, header.messageNumber),
  );
  if (messageKey === undefined) {
    // Keys between the theft and the chain position are all kept, and
    // `tryToRead` looks them up before coming here.
    throw new Error('The attacker lost a message key it had derived.');
  }
  const plaintext = openWithMessageKey(
    messageKey,
    message,
    encodedHeader,
    attacker.associatedData,
    steps,
  );
  return plaintext === null
    ? unreadResult(next, 'from-victim', steps, 'AUTHENTICATION_FAILED')
    : readResult(next, 'from-victim', steps, plaintext);
}

/**
 * Tries to decrypt one observed message with the stolen material.
 *
 * The message key is looked for, in this order: among the keys the attacker
 * already derived; for a message to the victim, by running the real
 * `decrypt` on the copy of the victim's state; for a message of the victim,
 * by deriving the stolen sending chain forward. The attempt ends with a real
 * AEAD decryption whenever a key was found.
 *
 * Messages may be shown in any order and several times: the outcome for a
 * given message is the same every time (within the two limits described in
 * the file header).
 *
 * @param attacker - Attacker built by `stealState` or returned by an earlier
 *   attempt; never modified.
 * @param observed - Header and ciphertext seen on the network, the direction
 *   of the message and when it was seen.
 * @returns The attacker to use next, the outcome (plaintext, or the reason
 *   the message stays out of reach) and the trace of the attempt. The trace
 *   holds secret keys flagged as such and no plaintext.
 */
export function tryToRead(attacker: StolenStateAttacker, observed: ObservedMessage): ReadAttempt {
  const { direction, message } = observed;
  const { header } = message;
  let encodedHeader: Uint8Array;
  try {
    encodedHeader = encodeHeader(header);
  } catch (error) {
    if (error instanceof DoubleRatchetError) {
      return unreadResult(attacker, direction, [], 'INVALID_HEADER');
    }
    throw error;
  }
  const steps: AttackerTraceStep[] = [
    {
      step: 'header',
      dhPublicKey: publicValue(header.dhPublicKey),
      previousChainLength: header.previousChainLength,
      messageNumber: header.messageNumber,
      encoded: publicValue(encodedHeader),
    },
  ];

  const held = attacker.messageKeys.get(
    messageKeyId(direction, header.dhPublicKey, header.messageNumber),
  );
  if (held !== undefined) {
    steps.push({
      step: 'held-message-key',
      ratchetPublicKey: publicValue(header.dhPublicKey),
      messageNumber: header.messageNumber,
      messageKey: secretValue(held),
    });
    const plaintext = openWithMessageKey(
      held,
      message,
      encodedHeader,
      attacker.associatedData,
      steps,
    );
    return plaintext === null
      ? unreadResult(attacker, direction, steps, 'AUTHENTICATION_FAILED')
      : readResult(attacker, direction, steps, plaintext);
  }
  return direction === 'to-victim'
    ? readAsVictim(attacker, observed, steps)
    : readFromSendingChain(attacker, observed, encodedHeader, steps);
}
