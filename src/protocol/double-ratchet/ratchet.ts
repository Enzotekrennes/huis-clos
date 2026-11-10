/**
 * The Double Ratchet algorithm without header encryption: session
 * initialization, encryption and decryption.
 *
 * Follows the pseudo-code of the Signal specification (RatchetInitAlice,
 * RatchetInitBob, RatchetEncrypt, RatchetDecrypt, TrySkippedMessageKeys,
 * SkipMessageKeys, DHRatchet). Every function is synchronous and pure: it
 * takes a state and returns a new one, together with an educational trace.
 * A failed decryption throws and returns nothing, so the caller simply keeps
 * the state it passed in. Storage, transport and the initial key agreement
 * (X3DH) live elsewhere.
 */
import {
  aeadDecrypt,
  aeadEncrypt,
  asSymmetricKey,
  asX25519PublicKey,
  concatBytes,
  constantTimeEqual,
  generateX25519KeyPair,
  PrimitiveError,
  systemRandomSource,
  x25519DiffieHellman,
  type RandomSource,
  type SharedSecret,
  type SymmetricKey,
  type X25519KeyPair,
  type X25519PrivateKey,
  type X25519PublicKey,
} from '../primitives/index.ts';

import { MAX_MESSAGE_NUMBER, MAX_SKIP, MAX_SKIPPED_MESSAGE_KEYS } from './constants.ts';
import { DoubleRatchetError, type DoubleRatchetErrorCode } from './errors.ts';
import { encodeHeader, type MessageHeader } from './header.ts';
import { deriveCipherKeys, kdfChainKey, kdfRootKey } from './key-derivation.ts';
import type { RatchetState, SkippedMessageKey } from './state.ts';
import {
  publicValue,
  secretValue,
  type DhRatchetNotPerformedStep,
  type RatchetTrace,
  type TraceStep,
} from './trace.ts';

/** One encrypted message: what the relay stores and forwards. */
export interface RatchetMessage {
  /** Clear-text header, authenticated with the ciphertext. */
  readonly header: MessageHeader;
  /** XChaCha20-Poly1305 ciphertext followed by its 16-byte tag. */
  readonly ciphertext: Uint8Array;
}

/** Result of {@link encrypt}. */
export interface EncryptResult {
  /** State to keep for the next operation; replaces the input state. */
  readonly state: RatchetState;
  /** Message to send. */
  readonly message: RatchetMessage;
  /** What the operation did, step by step. */
  readonly trace: RatchetTrace;
}

/** Result of {@link decrypt}. */
export interface DecryptResult {
  /** State to keep for the next operation; replaces the input state. */
  readonly state: RatchetState;
  /** Authenticated plaintext. */
  readonly plaintext: Uint8Array;
  /** What the operation did, step by step. */
  readonly trace: RatchetTrace;
}

/** Working copy of a state while one operation runs; never shared with the caller before success. */
type DraftState = { -readonly [Field in keyof RatchetState]: RatchetState[Field] };

/**
 * Computes a ratchet Diffie-Hellman and reports an unusable peer key with a
 * Double Ratchet error code.
 *
 * @param privateKey - Local ratchet private key.
 * @param peerPublicKey - Peer ratchet public key, possibly attacker-chosen.
 * @param code - Code to raise when the peer key is a low-order point.
 * @returns The shared secret.
 * @throws {DoubleRatchetError} `code` when the peer key is a low-order point.
 * @throws {PrimitiveError} `INVALID_LENGTH` when a key is not 32 bytes.
 */
function ratchetDiffieHellman(
  privateKey: X25519PrivateKey,
  peerPublicKey: X25519PublicKey,
  code: 'INVALID_HEADER' | 'INVALID_RATCHET_KEY',
): SharedSecret {
  try {
    return x25519DiffieHellman(privateKey, peerPublicKey);
  } catch (cause) {
    if (cause instanceof PrimitiveError && cause.code === 'WEAK_PUBLIC_KEY') {
      throw new DoubleRatchetError(
        code,
        'The peer ratchet public key is a low-order point and cannot be used for Diffie-Hellman. Check where the key comes from.',
        { cause },
      );
    }
    throw cause;
  }
}

/**
 * Starts the session of the party who sends first (RatchetInitAlice).
 *
 * @param sharedKey - 32-byte secret agreed with the peer (SK of X3DH).
 * @param remoteRatchetPublicKey - Peer's initial ratchet public key (the
 *   signed prekey used in X3DH).
 * @param random - Source of the first local ratchet key pair; defaults to the
 *   platform generator. Inject a deterministic source only in tests and vectors.
 * @returns A state ready to encrypt; it cannot decrypt until the peer answers.
 * @throws {DoubleRatchetError} `INVALID_RATCHET_KEY` when the peer key is a
 *   low-order point.
 * @throws {PrimitiveError} `INVALID_LENGTH` when a key or the random output
 *   has the wrong size.
 */
export function initInitiator(
  sharedKey: SymmetricKey,
  remoteRatchetPublicKey: X25519PublicKey,
  random: RandomSource = systemRandomSource,
): RatchetState {
  const dhSelf = generateX25519KeyPair(random);
  // Copied so the state never aliases a buffer the caller may reuse.
  const dhRemotePublicKey = asX25519PublicKey(Uint8Array.from(remoteRatchetPublicKey));
  const dhOutput = ratchetDiffieHellman(
    dhSelf.privateKey,
    dhRemotePublicKey,
    'INVALID_RATCHET_KEY',
  );
  const { rootKey, chainKey } = kdfRootKey(asSymmetricKey(sharedKey), dhOutput);
  return {
    dhSelf,
    dhRemotePublicKey,
    rootKey,
    sendingChainKey: chainKey,
    receivingChainKey: null,
    sendingMessageNumber: 0,
    receivingMessageNumber: 0,
    previousSendingChainLength: 0,
    skippedMessageKeys: [],
  };
}

/**
 * Starts the session of the party who receives first (RatchetInitBob).
 *
 * @param sharedKey - 32-byte secret agreed with the peer (SK of X3DH).
 * @param ratchetKeyPair - Local initial ratchet key pair, whose public half
 *   the initiator used (the signed prekey of X3DH).
 * @returns A state ready to decrypt the initiator's first message. It cannot
 *   encrypt before that: {@link encrypt} throws `SENDING_CHAIN_NOT_READY`.
 * @throws {PrimitiveError} `INVALID_LENGTH` when a key is not 32 bytes.
 */
export function initResponder(
  sharedKey: SymmetricKey,
  ratchetKeyPair: X25519KeyPair,
): RatchetState {
  return {
    dhSelf: {
      privateKey: ratchetKeyPair.privateKey,
      publicKey: asX25519PublicKey(ratchetKeyPair.publicKey),
    },
    dhRemotePublicKey: null,
    rootKey: asSymmetricKey(sharedKey),
    sendingChainKey: null,
    receivingChainKey: null,
    sendingMessageNumber: 0,
    receivingMessageNumber: 0,
    previousSendingChainLength: 0,
    skippedMessageKeys: [],
  };
}

/**
 * Builds the trace step of an operation that stays on the current ratchet keys.
 *
 * @param state - State whose ratchet keys are reported.
 * @returns The `dh-ratchet` step with `performed: false`.
 */
function dhRatchetNotPerformed(state: RatchetState): DhRatchetNotPerformedStep {
  return {
    step: 'dh-ratchet',
    performed: false,
    localPublicKey: publicValue(state.dhSelf.publicKey),
    remotePublicKey: state.dhRemotePublicKey === null ? null : publicValue(state.dhRemotePublicKey),
  };
}

/**
 * Records the header of the message being processed.
 *
 * @param header - Header sent or received.
 * @param encoded - Its 40-byte encoding.
 * @param steps - Trace under construction; receives one `header` step.
 */
function traceHeader(header: MessageHeader, encoded: Uint8Array, steps: TraceStep[]): void {
  steps.push({
    step: 'header',
    dhPublicKey: publicValue(header.dhPublicKey),
    previousChainLength: header.previousChainLength,
    messageNumber: header.messageNumber,
    encoded: publicValue(encoded),
  });
}

/**
 * Encrypts one message and advances the sending chain (RatchetEncrypt).
 *
 * The message key is derived from the sending chain key, expanded into an
 * XChaCha20-Poly1305 key and nonce, and used once. Associated data is
 * `associatedData` followed by the 40-byte encoded header, which stays
 * parseable because the header has a fixed size. The operation draws no
 * randomness: new ratchet keys are generated when receiving.
 *
 * @param state - Current session state; not modified.
 * @param plaintext - Bytes to encrypt, of any length.
 * @param associatedData - Bytes bound to the session (the AD of X3DH); the
 *   receiver must supply the same value.
 * @returns The next state (which no longer holds the consumed chain key nor
 *   the message key), the message to send and the trace.
 * @throws {DoubleRatchetError} `SENDING_CHAIN_NOT_READY` when the responder
 *   has not yet received a message.
 * @throws {DoubleRatchetError} `CHAIN_EXHAUSTED` when the sending chain has
 *   produced 2^32 - 1 messages without an answer from the peer.
 */
export function encrypt(
  state: RatchetState,
  plaintext: Uint8Array,
  associatedData: Uint8Array,
): EncryptResult {
  if (state.sendingChainKey === null) {
    throw new DoubleRatchetError(
      'SENDING_CHAIN_NOT_READY',
      'Cannot encrypt yet: the responder has no sending chain until it has decrypted a first message from the initiator.',
    );
  }
  if (state.sendingMessageNumber >= MAX_MESSAGE_NUMBER) {
    throw new DoubleRatchetError(
      'CHAIN_EXHAUSTED',
      `Cannot encrypt: the sending chain reached ${String(MAX_MESSAGE_NUMBER)} messages. It restarts when a message from the peer is decrypted.`,
    );
  }
  const steps: TraceStep[] = [dhRatchetNotPerformed(state)];
  const { chainKey, messageKey } = kdfChainKey(state.sendingChainKey);
  steps.push({
    step: 'chain-advance',
    chain: 'sending',
    messageNumber: state.sendingMessageNumber,
    chainKeyBefore: secretValue(state.sendingChainKey),
    chainKeyAfter: secretValue(chainKey),
    messageKey: secretValue(messageKey),
  });
  const header: MessageHeader = {
    dhPublicKey: state.dhSelf.publicKey,
    previousChainLength: state.previousSendingChainLength,
    messageNumber: state.sendingMessageNumber,
  };
  const encodedHeader = encodeHeader(header);
  traceHeader(header, encodedHeader, steps);
  const { aeadKey, nonce } = deriveCipherKeys(messageKey);
  steps.push({
    step: 'cipher-keys',
    messageKey: secretValue(messageKey),
    aeadKey: secretValue(aeadKey),
    nonce: secretValue(nonce),
  });
  const fullAssociatedData = concatBytes(associatedData, encodedHeader);
  const ciphertext = aeadEncrypt(aeadKey, nonce, plaintext, fullAssociatedData);
  steps.push({
    step: 'ciphertext',
    associatedData: publicValue(fullAssociatedData),
    ciphertext: publicValue(ciphertext),
  });
  return {
    state: {
      ...state,
      sendingChainKey: chainKey,
      sendingMessageNumber: state.sendingMessageNumber + 1,
    },
    message: { header, ciphertext },
    trace: { operation: 'encrypt', steps },
  };
}

/**
 * Looks for the key of a late message among the skipped keys and removes it
 * from the draft when found (TrySkippedMessageKeys).
 *
 * @param draft - Working state; its skipped-key list is replaced on a match.
 * @param header - Header of the received message.
 * @returns The stored entry, or `null` when no key was set aside for this message.
 */
function takeSkippedMessageKey(draft: DraftState, header: MessageHeader): SkippedMessageKey | null {
  const index = draft.skippedMessageKeys.findIndex(
    (skipped) =>
      skipped.messageNumber === header.messageNumber &&
      constantTimeEqual(skipped.dhPublicKey, header.dhPublicKey),
  );
  const found = draft.skippedMessageKeys[index];
  if (found === undefined) {
    return null;
  }
  draft.skippedMessageKeys = draft.skippedMessageKeys.filter((_, position) => position !== index);
  return found;
}

/**
 * Advances the receiving chain up to a message number and sets aside the key
 * of every message passed over (SkipMessageKeys). Deletes the oldest stored
 * keys when the session total exceeds `MAX_SKIPPED_MESSAGE_KEYS`.
 *
 * @param draft - Working state; receiving chain, counter and skipped keys are updated.
 * @param until - Message number the chain must reach (exclusive).
 * @param steps - Trace under construction; receives `skipped-keys-stored`
 *   and, on eviction, `skipped-keys-evicted`.
 * @throws {DoubleRatchetError} `TOO_MANY_SKIPPED_MESSAGES` when the gap
 *   exceeds `MAX_SKIP`.
 */
function skipMessageKeys(draft: DraftState, until: number, steps: TraceStep[]): void {
  if (draft.receivingMessageNumber + MAX_SKIP < until) {
    throw new DoubleRatchetError(
      'TOO_MANY_SKIPPED_MESSAGES',
      `The header skips ${String(until - draft.receivingMessageNumber)} messages in one chain, more than the limit of ${String(MAX_SKIP)}. The message is forged or too many messages were lost.`,
    );
  }
  const ratchetPublicKey = draft.dhRemotePublicKey;
  const chainKeyBefore = draft.receivingChainKey;
  if (
    ratchetPublicKey === null ||
    chainKeyBefore === null ||
    draft.receivingMessageNumber >= until
  ) {
    return;
  }
  const stored: SkippedMessageKey[] = [];
  let chainKey = chainKeyBefore;
  for (
    let messageNumber = draft.receivingMessageNumber;
    messageNumber < until;
    messageNumber += 1
  ) {
    const next = kdfChainKey(chainKey);
    stored.push({ dhPublicKey: ratchetPublicKey, messageNumber, messageKey: next.messageKey });
    chainKey = next.chainKey;
  }
  draft.receivingChainKey = chainKey;
  draft.receivingMessageNumber = until;
  steps.push({
    step: 'skipped-keys-stored',
    ratchetPublicKey: publicValue(ratchetPublicKey),
    chainKeyBefore: secretValue(chainKeyBefore),
    chainKeyAfter: secretValue(chainKey),
    keys: stored.map((skipped) => ({
      messageNumber: skipped.messageNumber,
      messageKey: secretValue(skipped.messageKey),
    })),
  });
  const all = [...draft.skippedMessageKeys, ...stored];
  const evicted = all.slice(0, Math.max(0, all.length - MAX_SKIPPED_MESSAGE_KEYS));
  draft.skippedMessageKeys = all.slice(evicted.length);
  if (evicted.length > 0) {
    steps.push({
      step: 'skipped-keys-evicted',
      keys: evicted.map((skipped) => ({
        ratchetPublicKey: publicValue(skipped.dhPublicKey),
        messageNumber: skipped.messageNumber,
      })),
    });
  }
}

/**
 * Performs a Diffie-Hellman ratchet step on a new peer ratchet key
 * (DHRatchet): closes the current chains, derives a new receiving chain,
 * generates a new local key pair and derives a new sending chain.
 *
 * @param draft - Working state; every field except the skipped keys is updated.
 * @param header - Header carrying the new peer ratchet key.
 * @param random - Source of the new local ratchet key pair.
 * @param steps - Trace under construction; receives `dh-ratchet` and two `kdf-root` steps.
 * @throws {DoubleRatchetError} `INVALID_HEADER` when the new peer key is a
 *   low-order point.
 */
function dhRatchet(
  draft: DraftState,
  header: MessageHeader,
  random: RandomSource,
  steps: TraceStep[],
): void {
  const previousRemotePublicKey = draft.dhRemotePublicKey;
  const previousLocalPublicKey = draft.dhSelf.publicKey;
  const rootKeyBefore = draft.rootKey;
  // Copied so the state never aliases a buffer owned by the caller's message.
  const remotePublicKey = asX25519PublicKey(Uint8Array.from(header.dhPublicKey));

  draft.previousSendingChainLength = draft.sendingMessageNumber;
  draft.sendingMessageNumber = 0;
  draft.receivingMessageNumber = 0;
  draft.dhRemotePublicKey = remotePublicKey;
  const receivingDhOutput = ratchetDiffieHellman(
    draft.dhSelf.privateKey,
    remotePublicKey,
    'INVALID_HEADER',
  );
  const receiving = kdfRootKey(rootKeyBefore, receivingDhOutput);
  draft.receivingChainKey = receiving.chainKey;
  draft.dhSelf = generateX25519KeyPair(random);
  const sendingDhOutput = ratchetDiffieHellman(
    draft.dhSelf.privateKey,
    remotePublicKey,
    'INVALID_HEADER',
  );
  const sending = kdfRootKey(receiving.rootKey, sendingDhOutput);
  draft.rootKey = sending.rootKey;
  draft.sendingChainKey = sending.chainKey;

  steps.push(
    {
      step: 'dh-ratchet',
      performed: true,
      previousRemotePublicKey:
        previousRemotePublicKey === null ? null : publicValue(previousRemotePublicKey),
      remotePublicKey: publicValue(remotePublicKey),
      previousLocalPublicKey: publicValue(previousLocalPublicKey),
      localPublicKey: publicValue(draft.dhSelf.publicKey),
      previousSendingChainLength: draft.previousSendingChainLength,
    },
    {
      step: 'kdf-root',
      chain: 'receiving',
      dhOutput: secretValue(receivingDhOutput),
      rootKeyBefore: secretValue(rootKeyBefore),
      rootKeyAfter: secretValue(receiving.rootKey),
      chainKey: secretValue(receiving.chainKey),
    },
    {
      step: 'kdf-root',
      chain: 'sending',
      dhOutput: secretValue(sendingDhOutput),
      rootKeyBefore: secretValue(receiving.rootKey),
      rootKeyAfter: secretValue(sending.rootKey),
      chainKey: secretValue(sending.chainKey),
    },
  );
}

/**
 * Finds or derives the key of a received message and updates the draft
 * accordingly: skipped key, Diffie-Hellman ratchet step when the header shows
 * a new ratchet key, skipped messages, then one step of the receiving chain.
 *
 * @param draft - Working state, updated in place.
 * @param header - Validated header of the received message.
 * @param random - Source of a new local ratchet key pair, used only on a ratchet step.
 * @param steps - Trace under construction.
 * @returns The message key.
 * @throws {DoubleRatchetError} `DUPLICATE_MESSAGE`, `TOO_MANY_SKIPPED_MESSAGES`
 *   or `INVALID_HEADER`, as described on {@link decrypt}.
 */
function receiveMessageKey(
  draft: DraftState,
  header: MessageHeader,
  random: RandomSource,
  steps: TraceStep[],
): SymmetricKey {
  const skipped = takeSkippedMessageKey(draft, header);
  if (skipped !== null) {
    steps.push(dhRatchetNotPerformed(draft), {
      step: 'skipped-key-used',
      ratchetPublicKey: publicValue(skipped.dhPublicKey),
      messageNumber: skipped.messageNumber,
      messageKey: secretValue(skipped.messageKey),
    });
    return skipped.messageKey;
  }
  const isNewRatchetKey =
    draft.dhRemotePublicKey === null ||
    !constantTimeEqual(header.dhPublicKey, draft.dhRemotePublicKey);
  if (isNewRatchetKey) {
    skipMessageKeys(draft, header.previousChainLength, steps);
    dhRatchet(draft, header, random, steps);
  } else {
    steps.push(dhRatchetNotPerformed(draft));
    // Without this check the specification's flow would derive the key of
    // message Nr and fail authentication; the outcome is the same rejection,
    // with a reason the interface can explain.
    if (header.messageNumber < draft.receivingMessageNumber) {
      throw new DoubleRatchetError(
        'DUPLICATE_MESSAGE',
        `Message ${String(header.messageNumber)} of the current receiving chain was already decrypted, or its key was deleted. A replayed message is discarded.`,
      );
    }
  }
  skipMessageKeys(draft, header.messageNumber, steps);
  const chainKeyBefore = draft.receivingChainKey;
  if (chainKeyBefore === null) {
    // Only reachable with a forged header reusing the key the initiator was
    // given at initialization: the peer never sends under that key.
    throw new DoubleRatchetError(
      'INVALID_HEADER',
      'The header names a ratchet key for which no receiving chain exists. The message cannot come from the peer.',
    );
  }
  const { chainKey, messageKey } = kdfChainKey(chainKeyBefore);
  draft.receivingChainKey = chainKey;
  draft.receivingMessageNumber = header.messageNumber + 1;
  steps.push({
    step: 'chain-advance',
    chain: 'receiving',
    messageNumber: header.messageNumber,
    chainKeyBefore: secretValue(chainKeyBefore),
    chainKeyAfter: secretValue(chainKey),
    messageKey: secretValue(messageKey),
  });
  return messageKey;
}

/**
 * Runs a decryption on a working copy and returns its result without a trace.
 *
 * @param state - Current session state; not modified.
 * @param message - Received message.
 * @param associatedData - Associated data of the session.
 * @param random - Source of a new local ratchet key pair.
 * @param steps - Trace under construction; filled as the operation progresses
 *   so that a failure leaves the steps already performed.
 * @returns The next state and the plaintext.
 * @throws {DoubleRatchetError} See {@link decrypt}; thrown without a trace.
 */
function decryptWithSteps(
  state: RatchetState,
  message: RatchetMessage,
  associatedData: Uint8Array,
  random: RandomSource,
  steps: TraceStep[],
): { state: RatchetState; plaintext: Uint8Array } {
  const encodedHeader = encodeHeader(message.header);
  traceHeader(message.header, encodedHeader, steps);
  const draft: DraftState = { ...state };
  const messageKey = receiveMessageKey(draft, message.header, random, steps);
  const { aeadKey, nonce } = deriveCipherKeys(messageKey);
  steps.push({
    step: 'cipher-keys',
    messageKey: secretValue(messageKey),
    aeadKey: secretValue(aeadKey),
    nonce: secretValue(nonce),
  });
  const fullAssociatedData = concatBytes(associatedData, encodedHeader);
  steps.push({
    step: 'ciphertext',
    associatedData: publicValue(fullAssociatedData),
    ciphertext: publicValue(message.ciphertext),
  });
  try {
    const plaintext = aeadDecrypt(aeadKey, nonce, message.ciphertext, fullAssociatedData);
    return { state: draft, plaintext };
  } catch (cause) {
    if (cause instanceof PrimitiveError && cause.code === 'AEAD_AUTHENTICATION_FAILED') {
      throw new DoubleRatchetError(
        'AUTHENTICATION_FAILED',
        'Message authentication failed: the ciphertext, header or associated data was altered, or the message belongs to another session. The message is discarded.',
        { cause },
      );
    }
    throw cause;
  }
}

/**
 * Decrypts one received message and advances the receiving side
 * (RatchetDecrypt). Handles messages that arrive late or out of order, and
 * performs a Diffie-Hellman ratchet step when the header shows a new peer
 * ratchet key.
 *
 * Nothing is committed on failure: the function works on a copy and throws,
 * so the caller keeps the state it passed in, byte for byte.
 *
 * @param state - Current session state; never modified.
 * @param message - Received header and ciphertext, possibly attacker-chosen.
 * @param associatedData - Same bytes as the sender supplied (the AD of X3DH).
 * @param random - Source of the new local ratchet key pair, drawn only when a
 *   ratchet step happens; defaults to the platform generator.
 * @returns The next state (which no longer holds the consumed chain keys nor
 *   the message key), the plaintext and the trace.
 * @throws {DoubleRatchetError} Always with a partial `trace` that ends with a
 *   `rejected` step and holds no plaintext:
 *   - `INVALID_HEADER`: malformed header or unusable ratchet key;
 *   - `DUPLICATE_MESSAGE`: message number already consumed in the current chain;
 *   - `TOO_MANY_SKIPPED_MESSAGES`: more than `MAX_SKIP` messages to skip in one chain;
 *   - `AUTHENTICATION_FAILED`: altered ciphertext, header or associated data,
 *     wrong associated data, or a replay from a closed chain.
 */
export function decrypt(
  state: RatchetState,
  message: RatchetMessage,
  associatedData: Uint8Array,
  random: RandomSource = systemRandomSource,
): DecryptResult {
  const steps: TraceStep[] = [];
  try {
    const result = decryptWithSteps(state, message, associatedData, random, steps);
    return { ...result, trace: { operation: 'decrypt', steps } };
  } catch (error) {
    if (error instanceof DoubleRatchetError) {
      throw withRejectionTrace(error, steps);
    }
    throw error;
  }
}

/**
 * Attaches the partial trace of a failed decryption to its error.
 *
 * @param error - Error raised while decrypting.
 * @param steps - Steps performed before the failure.
 * @returns A new error with the same code and message, whose trace is the
 *   given steps followed by a `rejected` step.
 */
function withRejectionTrace(
  error: DoubleRatchetError,
  steps: readonly TraceStep[],
): DoubleRatchetError {
  const reason: DoubleRatchetErrorCode = error.code;
  return new DoubleRatchetError(reason, error.message, {
    cause: error.cause,
    trace: { operation: 'decrypt', steps: [...steps, { step: 'rejected', reason }] },
  });
}
