/**
 * Protocol glue of the conversation engine, as pure functions: opening a
 * session from a key bundle (X3DH initiator, then Double Ratchet), sealing a
 * message into an envelope payload, and opening a received payload, which
 * includes deciding which session an initial message belongs to.
 *
 * Nothing here stores, sends or logs anything: every function takes the
 * current session and returns the next one, and the engine persists it. The
 * rules for simultaneous opening and for a changed identity key live in
 * `openEnvelope`.
 */
import {
  DoubleRatchetError,
  decrypt,
  encrypt,
  initInitiator,
  initResponder,
} from '../../protocol/double-ratchet/index.ts';
import {
  PrimitiveError,
  asEd25519PublicKey,
  asX25519PublicKey,
  base64UrlToBytes,
  constantTimeEqual,
  type Ed25519KeyPair,
  type Ed25519PublicKey,
  type RandomSource,
} from '../../protocol/primitives/index.ts';
import {
  X3dhError,
  initiateX3dh,
  respondX3dh,
  type InitialHeader,
  type PrekeyBundle,
  type RecipientPrivateKeys,
} from '../../protocol/x3dh/index.ts';
import type { PrekeyBundle as WirePrekeyBundle } from '../../shared/frames.ts';
import { ConversationError } from './errors.ts';
import { decodePayload, encodeInitialHeader, encodePayload } from './payload.ts';
import { decodePlaintext, encodePlaintext, type MessagePlaintext } from './plaintext.ts';
import type { EngineSession } from './records.ts';
import { fromRatchetTrace, fromX3dhTrace, type OperationTrace } from './trace.ts';
import type { RejectionReason } from './types.ts';

/** A session just opened by the local identity, with the trace of its X3DH run. */
export interface OpenedInitiatorSession {
  /** Session ready to encrypt its first message. */
  readonly session: EngineSession;
  /** X3DH trace; contains secrets. */
  readonly keyAgreement: OperationTrace;
}

/** A message encrypted and encoded for the relay. */
export interface SealedMessage {
  /** Session after the sending chain advanced. */
  readonly session: EngineSession;
  /** Envelope payload, base64url. */
  readonly payload: string;
  /** Double Ratchet trace; contains secrets. */
  readonly ratchet: OperationTrace;
}

/** Outcome of opening a received payload. */
export type OpenedEnvelope =
  | {
      readonly accepted: true;
      /** Session to store: the current one advanced, or a new one. */
      readonly session: EngineSession;
      /** Decrypted content. */
      readonly plaintext: MessagePlaintext;
      /** Double Ratchet trace; contains secrets. */
      readonly ratchet: OperationTrace;
      /** X3DH trace when this message opened a session; contains secrets. */
      readonly keyAgreement: OperationTrace | null;
      /** `true` when `session` is a new session rather than the current one advanced. */
      readonly newSession: boolean;
      /** One-time prekey the new session consumed, to delete with the write; `null` otherwise. */
      readonly consumedOneTimePrekeyId: number | null;
    }
  | {
      readonly accepted: false;
      /** Why the envelope was refused. The current session is untouched. */
      readonly reason: RejectionReason;
      /** Partial Double Ratchet trace of the failed decryption, when one ran; contains secrets. */
      readonly ratchet: OperationTrace | null;
    };

/**
 * Converts a key bundle from its wire form to the protocol's types.
 *
 * @param bundle - Bundle served by the relay (base64url fields).
 * @returns The bundle with raw keys; sizes are checked, signatures are not.
 * @throws {PrimitiveError} When a field is not base64url or has the wrong size.
 */
function toPrekeyBundle(bundle: WirePrekeyBundle): PrekeyBundle {
  return {
    identityKey: asEd25519PublicKey(base64UrlToBytes(bundle.identityKey)),
    signedPrekey: {
      id: bundle.signedPrekey.id,
      publicKey: asX25519PublicKey(base64UrlToBytes(bundle.signedPrekey.publicKey)),
      signature: base64UrlToBytes(bundle.signedPrekey.signature),
    },
    oneTimePrekey:
      bundle.oneTimePrekey === null
        ? null
        : {
            id: bundle.oneTimePrekey.id,
            publicKey: asX25519PublicKey(base64UrlToBytes(bundle.oneTimePrekey.publicKey)),
          },
  };
}

/**
 * Opens a session with a correspondent from their key bundle: X3DH as
 * initiator, then the Double Ratchet seeded with the shared key, the
 * correspondent's signed prekey serving as their first ratchet key.
 *
 * @param params - Inputs of the opening.
 * @param params.identityKeyPair - Local Ed25519 identity key pair.
 * @param params.bundle - Bundle served by the relay, untrusted.
 * @param params.establishedAt - Timestamp of the first message, in Unix milliseconds.
 * @param params.random - Source of the ephemeral key and of the first ratchet key.
 * @returns The session and the X3DH trace.
 * @throws {ConversationError} `INVALID_BUNDLE` when the bundle is malformed,
 *   its signed prekey is not signed by its identity key, or a key is unusable.
 */
export function openInitiatorSession(params: {
  identityKeyPair: Ed25519KeyPair;
  bundle: WirePrekeyBundle;
  establishedAt: number;
  random: RandomSource;
}): OpenedInitiatorSession {
  try {
    const bundle = toPrekeyBundle(params.bundle);
    const agreement = initiateX3dh({
      identityKeyPair: params.identityKeyPair,
      bundle,
      random: params.random,
    });
    return {
      session: {
        role: 'initiator',
        initialHeader: agreement.initialHeader,
        peerHasReplied: false,
        establishedAt: params.establishedAt,
        ratchet: initInitiator(
          agreement.sharedSecret,
          bundle.signedPrekey.publicKey,
          params.random,
        ),
        peerIdentityKey: bundle.identityKey,
        associatedData: agreement.associatedData,
      },
      keyAgreement: fromX3dhTrace(agreement.trace),
    };
  } catch (cause) {
    if (
      cause instanceof X3dhError ||
      cause instanceof DoubleRatchetError ||
      cause instanceof PrimitiveError
    ) {
      throw new ConversationError(
        'INVALID_BUNDLE',
        `Cannot open the session: the key bundle served by the relay was refused (${cause.code}). The relay may have altered it; no message was sent.`,
        { cause },
      );
    }
    throw cause;
  }
}

/**
 * Encrypts one message in a session and encodes the envelope payload. Until
 * the correspondent has answered, an initiator's payload also carries the
 * X3DH initial header, so any of its first messages can open the session.
 *
 * @param session - Current session; not modified.
 * @param plaintext - Text and sending time.
 * @returns The advanced session, the payload and the Double Ratchet trace.
 * @throws {ConversationError} `EMPTY_MESSAGE` or `MESSAGE_TOO_LONG` for a
 *   text out of bounds; `ENCRYPTION_FAILED` when the Double Ratchet refuses
 *   (sending chain not ready or exhausted).
 */
export function sealMessage(session: EngineSession, plaintext: MessagePlaintext): SealedMessage {
  const encoded = encodePlaintext(plaintext);
  try {
    const result = encrypt(session.ratchet, encoded, session.associatedData);
    const payload =
      session.role === 'initiator' && !session.peerHasReplied
        ? encodePayload({
            kind: 'initial',
            initialHeader: session.initialHeader,
            message: result.message,
          })
        : encodePayload({ kind: 'normal', message: result.message });
    return {
      session: { ...session, ratchet: result.state },
      payload,
      ratchet: fromRatchetTrace(result.trace),
    };
  } catch (cause) {
    if (cause instanceof DoubleRatchetError) {
      throw new ConversationError(
        'ENCRYPTION_FAILED',
        `Cannot encrypt the message: the Double Ratchet refused (${cause.code}).`,
        { cause },
      );
    }
    throw cause;
  }
}

/**
 * Tells whether an initial header is the one that opened a session.
 *
 * @param session - Current session.
 * @param header - Initial header of a received message.
 * @returns True when both encode to the same bytes.
 */
function openedBy(session: EngineSession, header: InitialHeader): boolean {
  return constantTimeEqual(encodeInitialHeader(session.initialHeader), encodeInitialHeader(header));
}

/**
 * Tie-break of a simultaneous opening: when both sides opened a session
 * before receiving the other's first message, the session opened by the
 * identity whose public key is the smaller byte string is kept. Both sides
 * know both keys, so both reach the same answer.
 *
 * @param localIdentityKey - Local Ed25519 identity public key.
 * @param peerIdentityKey - Correspondent's Ed25519 identity public key.
 * @returns True when the session opened locally is the one to keep.
 */
export function localOpeningWins(
  localIdentityKey: Ed25519PublicKey,
  peerIdentityKey: Ed25519PublicKey,
): boolean {
  for (let index = 0; index < localIdentityKey.length; index += 1) {
    const difference = (localIdentityKey[index] ?? 0) - (peerIdentityKey[index] ?? 0);
    if (difference !== 0) {
      return difference < 0;
    }
  }
  return false;
}

/**
 * Maps a failure of the layers below to the reason shown on a rejected envelope.
 *
 * @param cause - Whatever was thrown while opening the envelope.
 * @returns The rejection, or `null` when the failure is not a property of
 *   the envelope and must surface as an error.
 */
function toRejection(cause: unknown): Extract<OpenedEnvelope, { accepted: false }> | null {
  if (cause instanceof DoubleRatchetError) {
    return {
      accepted: false,
      reason: cause.code,
      ratchet: cause.trace === null ? null : fromRatchetTrace(cause.trace),
    };
  }
  if (cause instanceof X3dhError) {
    return { accepted: false, reason: cause.code, ratchet: null };
  }
  if (
    cause instanceof ConversationError &&
    (cause.code === 'INVALID_PAYLOAD' || cause.code === 'INVALID_PLAINTEXT')
  ) {
    return { accepted: false, reason: cause.code, ratchet: null };
  }
  if (cause instanceof PrimitiveError) {
    // Key material of the wrong shape inside an otherwise well-formed payload.
    return { accepted: false, reason: 'INVALID_PAYLOAD', ratchet: null };
  }
  return null;
}

/**
 * Opens the payload of a received envelope.
 *
 * Routing rules:
 * - a normal message, or an initial message carrying the header that opened
 *   the current session, is decrypted in the current session (`NO_SESSION`
 *   when there is none);
 * - any other initial message is an attempt to open a new session. It is
 *   answered with X3DH and adopted only if its first message decrypts, which
 *   proves the sender holds the identity key it claims;
 * - exception, simultaneous opening: when the current session was opened
 *   locally, the correspondent's identity key is unchanged and the local
 *   opening wins the tie-break (`localOpeningWins`), the message is rejected
 *   with `SESSION_SUPERSEDED` and the current session is kept. The losing
 *   side adopts the winner's session through the rule above.
 *
 * A rejected envelope never changes the session: every protocol function
 * works on a copy.
 *
 * @param params - Inputs of the opening.
 * @param params.payload - Payload as delivered by the relay, untrusted.
 * @param params.session - Current session with the sender, or `null`.
 * @param params.keys - Local key material, to answer an initial message.
 * @param params.now - Local time, recorded as the opening time of a new session.
 * @param params.random - Source of the new ratchet key drawn when the
 *   Diffie-Hellman ratchet advances.
 * @returns The next session and the decrypted content, or the rejection reason.
 * @throws {Error} Whatever is not a property of the envelope (a programming error);
 *   protocol and format failures are returned as rejections.
 */
export function openEnvelope(params: {
  payload: string;
  session: EngineSession | null;
  keys: RecipientPrivateKeys;
  now: number;
  random: RandomSource;
}): OpenedEnvelope {
  const { session, keys, random } = params;
  try {
    const decoded = decodePayload(params.payload);
    if (
      decoded.kind === 'normal' ||
      (session !== null && openedBy(session, decoded.initialHeader))
    ) {
      if (session === null) {
        return { accepted: false, reason: 'NO_SESSION', ratchet: null };
      }
      const result = decrypt(session.ratchet, decoded.message, session.associatedData, random);
      return {
        accepted: true,
        session: { ...session, ratchet: result.state, peerHasReplied: true },
        plaintext: decodePlaintext(result.plaintext),
        ratchet: fromRatchetTrace(result.trace),
        keyAgreement: null,
        newSession: false,
        consumedOneTimePrekeyId: null,
      };
    }

    const header = decoded.initialHeader;
    if (
      session?.role === 'initiator' &&
      constantTimeEqual(session.peerIdentityKey, header.identityKey) &&
      localOpeningWins(keys.identityKeyPair.publicKey, header.identityKey)
    ) {
      return { accepted: false, reason: 'SESSION_SUPERSEDED', ratchet: null };
    }
    const agreement = respondX3dh({ privateKeys: keys, initialHeader: header });
    const result = decrypt(
      initResponder(agreement.sharedSecret, keys.signedPrekey.keyPair),
      decoded.message,
      agreement.associatedData,
      random,
    );
    return {
      accepted: true,
      session: {
        role: 'responder',
        initialHeader: header,
        peerHasReplied: true,
        establishedAt: params.now,
        ratchet: result.state,
        peerIdentityKey: header.identityKey,
        associatedData: agreement.associatedData,
      },
      plaintext: decodePlaintext(result.plaintext),
      ratchet: fromRatchetTrace(result.trace),
      keyAgreement: fromX3dhTrace(agreement.trace),
      newSession: true,
      consumedOneTimePrekeyId: agreement.usedOneTimePrekeyId,
    };
  } catch (cause) {
    const rejection = toRejection(cause);
    if (rejection === null) {
      throw cause;
    }
    return rejection;
  }
}
