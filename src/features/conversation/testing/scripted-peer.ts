/**
 * A correspondent driven by hand, for the tests of the conversation engine.
 * It holds real keys, is registered on the simulated relay and runs the real
 * protocol, but encrypts whatever plaintext bytes the test hands it: it
 * stands for a modified client, which a real engine cannot play since it
 * refuses to emit a malformed message.
 *
 * Exposes `ScriptedPeer` and `plaintextBytes`. Test-only: nothing here may be
 * imported by application code, and nothing is exported from the feature's
 * public API.
 */
import { encrypt } from '../../../protocol/double-ratchet/index.ts';
import { bytesToBase64Url, systemRandomSource } from '../../../protocol/primitives/index.ts';
import {
  generateRecipientKeys,
  toPublishedKeys,
  type RecipientPrivateKeys,
} from '../../../protocol/x3dh/index.ts';
import { PLAINTEXT_PREFIX_LENGTH, PLAINTEXT_VERSION } from '../constants.ts';
import { encodePayload } from '../payload.ts';
import type { EngineSession } from '../records.ts';
import { openEnvelope, openInitiatorSession } from '../sessions.ts';
import type { SimulatedRelay } from './simulated-relay.ts';

/** Number of one-time prekeys a scripted peer publishes. */
const ONE_TIME_PREKEY_COUNT = 5;

/**
 * Builds the plaintext bytes of a message without any of the bounds a real
 * client applies, so a test can declare any sending time.
 *
 * @param text - Text of the message.
 * @param sentAt - Declared sending time, any value an unsigned 64-bit field holds.
 * @returns Version byte, sending time and UTF-8 text.
 */
export function plaintextBytes(text: string, sentAt: bigint): Uint8Array {
  const encodedText = new TextEncoder().encode(text);
  const bytes = new Uint8Array(PLAINTEXT_PREFIX_LENGTH + encodedText.length);
  bytes[0] = PLAINTEXT_VERSION;
  new DataView(bytes.buffer).setBigUint64(1, sentAt);
  bytes.set(encodedText, PLAINTEXT_PREFIX_LENGTH);
  return bytes;
}

/** A participant of the simulated room whose every message the test writes by hand. */
export class ScriptedPeer {
  private readonly keys: RecipientPrivateKeys;
  private readonly sessions = new Map<string, EngineSession>();

  /**
   * Generates keys and registers their public halves on the relay.
   *
   * @param relay - Simulated relay of the room.
   * @param pseudo - Pseudo of this correspondent.
   */
  constructor(
    private readonly relay: SimulatedRelay,
    readonly pseudo: string,
  ) {
    this.keys = generateRecipientKeys({
      signedPrekeyId: 1,
      firstOneTimePrekeyId: 1,
      oneTimePrekeyCount: ONE_TIME_PREKEY_COUNT,
    });
    const published = toPublishedKeys(this.keys);
    relay.registerOffline(pseudo, {
      identityKey: bytesToBase64Url(published.identityKey),
      signedPrekey: {
        id: published.signedPrekey.id,
        publicKey: bytesToBase64Url(published.signedPrekey.publicKey),
        signature: bytesToBase64Url(published.signedPrekey.signature),
      },
      oneTimePrekeys: published.oneTimePrekeys.map((prekey) => ({
        id: prekey.id,
        publicKey: bytesToBase64Url(prekey.publicKey),
      })),
    });
  }

  /**
   * Encrypts raw bytes as the next message for a participant, opening a
   * session first when there is none, and hands the envelope to the relay.
   *
   * @param peer - Pseudo of the recipient.
   * @param plaintext - Bytes to encrypt, valid or not.
   * @returns The payload of the envelope, as the relay stores it.
   * @throws {Error} When the recipient is not registered.
   */
  sendPlaintext(peer: string, plaintext: Uint8Array): string {
    const session = this.sessions.get(peer) ?? this.openSession(peer);
    const result = encrypt(session.ratchet, plaintext, session.associatedData);
    this.sessions.set(peer, { ...session, ratchet: result.state });
    const payload =
      session.role === 'initiator' && !session.peerHasReplied
        ? encodePayload({
            kind: 'initial',
            initialHeader: session.initialHeader,
            message: result.message,
          })
        : encodePayload({ kind: 'normal', message: result.message });
    this.relay.inject(this.pseudo, peer, payload);
    return payload;
  }

  /**
   * Sends a text stamped with any sending time.
   *
   * @param peer - Pseudo of the recipient.
   * @param text - Text of the message.
   * @param sentAt - Declared sending time, in Unix milliseconds; not checked.
   * @returns The payload of the envelope.
   */
  sendText(peer: string, text: string, sentAt: number | bigint): string {
    return this.sendPlaintext(peer, plaintextBytes(text, BigInt(sentAt)));
  }

  /**
   * Decrypts every envelope waiting for this correspondent and removes them
   * from the relay's queue.
   *
   * @returns The texts, oldest envelope first.
   * @throws {Error} When an envelope cannot be opened: the engine under test
   *   is expected to send valid messages only.
   */
  receive(): string[] {
    const texts: string[] = [];
    for (const envelope of this.relay.collect(this.pseudo)) {
      const opened = openEnvelope({
        payload: envelope.payload,
        session: this.sessions.get(envelope.sender) ?? null,
        keys: this.keys,
        now: 0,
        random: systemRandomSource,
      });
      if (!opened.accepted) {
        throw new Error(
          `${this.pseudo} cannot open an envelope of ${envelope.sender}: ${opened.reason}`,
        );
      }
      this.sessions.set(envelope.sender, opened.session);
      texts.push(opened.plaintext.text);
    }
    return texts;
  }

  /**
   * Opens a session as initiator from the bundle the relay serves.
   *
   * @param peer - Pseudo of the recipient.
   * @returns The new session.
   * @throws {Error} When the recipient is not registered.
   */
  private openSession(peer: string): EngineSession {
    const bundle = this.relay.serveBundle(peer, this.pseudo);
    if (bundle === null) {
      throw new Error(`${peer} is not registered on the simulated relay`);
    }
    return openInitiatorSession({
      identityKeyPair: this.keys.identityKeyPair,
      bundle,
      establishedAt: 0,
      random: systemRandomSource,
    }).session;
  }
}
