/**
 * Opens a session toward a browser tab from a raw participant, under an
 * identity key other than the one the participant registered with.
 *
 * Exposes `openSessionWithOtherIdentity`. It is the one way to make the
 * correspondent of a tab appear with a new identity key from outside: the
 * relay binds a pseudo to its first identity key and refuses to change it, so
 * the only place a different key can show up is the initial message of a new
 * session. The message is built with the application's own X3DH and Double
 * Ratchet functions, which are pure; what is exercised is the receiving tab,
 * its alert and its verification status.
 */
import { openInitiatorSession, sealMessage } from '../../src/features/conversation/sessions.ts';
import {
  bytesToBase64Url,
  generateEd25519KeyPair,
  systemRandomSource,
} from '../../src/protocol/primitives/index.ts';
import type { RawPeer } from './raw-peer.ts';

/** Result of `openSessionWithOtherIdentity`. */
export interface ForgedOpening {
  /** The identity public key the new session was opened under, base64url. */
  readonly identityPublic: string;
  /** Identifier the relay gave the envelope. */
  readonly envelopeId: string;
}

/**
 * Asks the relay for the bundle of a tab's pseudo, opens an X3DH session under
 * a freshly generated identity key, and sends its first message.
 *
 * @param peer - Raw participant that sends the envelope as its own pseudo.
 * @param target - Pseudo of the tab to open a session with.
 * @param text - Text of the first message.
 * @returns The identity key used for the session, and the envelope identifier.
 * @throws {Error} When the relay has no bundle for the target.
 * @remarks Consumes one of the target's one-time prekeys.
 */
export async function openSessionWithOtherIdentity(
  peer: RawPeer,
  target: string,
  text: string,
): Promise<ForgedOpening> {
  const bundle = await peer.requestBundle(target);
  if (bundle === null) {
    throw new Error(`The relay has no bundle for ${target}.`);
  }
  const identityKeyPair = generateEd25519KeyPair();
  const opened = openInitiatorSession({
    identityKeyPair,
    bundle,
    establishedAt: Date.now(),
    random: systemRandomSource,
  });
  const sealed = sealMessage(opened.session, { sentAt: Date.now(), text });
  const envelopeId = await peer.sendEnvelope(target, sealed.payload);
  return { identityPublic: bytesToBase64Url(identityKeyPair.publicKey), envelopeId };
}
