/**
 * A participant of a room driven from Node, with identity keys of its own: it
 * registers a pseudo, asks for key bundles and identity keys, sends envelopes
 * and keeps what it is delivered.
 *
 * Exposes `RawPeer`. It speaks the public WebSocket protocol only
 * (`src/shared/frames.ts`), like the other raw clients of `relay-spy.ts`, and
 * can register as the room's intruder. It counts as a participant of the room
 * (the relay allows three). The Ed25519 identity key pair is exposed, so a
 * spec can build messages signed with other keys than the registered ones.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

import { decodeBase64Url } from '../../src/shared/base64url.ts';
import type { PrekeyBundle } from '../../src/shared/frames.ts';
import { encodeChallengeMessage } from '../../src/shared/relay-auth.ts';
import { RelaySocket, isFrame, roomSocketUrl } from './relay-spy.ts';

/** An envelope delivered to a raw peer. */
export interface ReceivedEnvelope {
  /** Identifier the relay gave it. */
  readonly id: string;
  /** Pseudo of the sender. */
  readonly sender: string;
  /** Opaque payload, base64url. */
  readonly payload: string;
}

/** What a raw peer needs to join a room. */
export interface RawPeerOptions {
  /** Pseudo of the target to impersonate: registers the peer as the room's intruder. */
  readonly intruderTarget?: string;
}

/**
 * Reads the raw public key of a Node key object.
 *
 * @param key - Ed25519 or X25519 key.
 * @returns The 32-byte public key in unpadded base64url.
 */
function rawPublic(key: KeyObject): string {
  const exported = key.export({ format: 'jwk' });
  if (exported.x === undefined) {
    throw new Error('The key has no public part.');
  }
  return exported.x;
}

/** A raw participant, registered and authenticated on a room. */
export class RawPeer {
  /** Ed25519 key pair the pseudo is registered with. */
  readonly identity = generateKeyPairSync('ed25519');
  /** Identity public key, base64url, as registered. */
  readonly identityPublic = rawPublic(this.identity.publicKey);
  /** Frames received so far, oldest first. */
  private readonly socket: RelaySocket;
  /** Counter for client envelope identifiers. */
  private sent = 0;

  /**
   * Wraps a registered socket; use `RawPeer.join`.
   *
   * @param socket - Socket already authenticated on the relay.
   * @param pseudo - Pseudo the peer is registered with.
   */
  private constructor(
    socket: RelaySocket,
    readonly pseudo: string,
  ) {
    this.socket = socket;
  }

  /**
   * Connects and registers a pseudo, without one-time prekeys.
   *
   * @param origin - Origin the app is served on; also sent as `Origin`.
   * @param roomId - Room to join.
   * @param pseudo - Pseudo to register, free in that room.
   * @param options - Intruder declaration, if any.
   * @returns A connected peer.
   * @throws {Error} With the relay's error frame when the registration is refused.
   */
  static async join(
    origin: string,
    roomId: string,
    pseudo: string,
    options: RawPeerOptions = {},
  ): Promise<RawPeer> {
    const socket = new RelaySocket(roomSocketUrl(origin, roomId), origin);
    await socket.opened();
    const challenge = await socket.waitFor<{ type: 'challenge'; nonce: string }>((frame) =>
      isFrame(frame, 'challenge'),
    );
    const nonce = decodeBase64Url(challenge.nonce);
    if (nonce === null) {
      throw new Error('The relay sent a malformed challenge nonce.');
    }
    const peer = new RawPeer(socket, pseudo);
    const prekey = generateKeyPairSync('x25519');
    const prekeyPublic = rawPublic(prekey.publicKey);
    const prekeyBytes = decodeBase64Url(prekeyPublic);
    if (prekeyBytes === null) {
      throw new Error('Cannot decode the generated prekey.');
    }
    socket.send({
      type: 'register',
      pseudo,
      identityKey: peer.identityPublic,
      signedPrekey: {
        id: 1,
        publicKey: prekeyPublic,
        signature: sign(null, prekeyBytes, peer.identity.privateKey).toString('base64url'),
      },
      oneTimePrekeys: [],
      challengeSignature: sign(
        null,
        encodeChallengeMessage(roomId, pseudo, nonce),
        peer.identity.privateKey,
      ).toString('base64url'),
      ...(options.intruderTarget === undefined
        ? {}
        : { intruder: { target: options.intruderTarget } }),
    });
    await socket.waitFor((frame) => isFrame(frame, 'registered') || isFrame(frame, 'error'));
    const failure = socket.received.find((frame) => isFrame(frame, 'error'));
    if (failure !== undefined) {
      throw new Error(`The relay refused ${pseudo}: ${JSON.stringify(failure)}`);
    }
    return peer;
  }

  /**
   * Asks for the key bundle of a participant, which consumes one of its
   * one-time prekeys when it has one left.
   *
   * @param pseudo - Participant whose bundle is wanted.
   * @returns The bundle, `null` when the pseudo is not registered.
   */
  async requestBundle(pseudo: string): Promise<PrekeyBundle | null> {
    const already = this.socket.received.length;
    this.socket.send({ type: 'bundle.request', pseudo });
    const response = await this.socket.waitFor<{
      type: 'bundle.response';
      pseudo: string;
      bundle: PrekeyBundle | null;
    }>(
      (frame) =>
        isFrame(frame, 'bundle.response') &&
        (frame as { pseudo: string }).pseudo === pseudo &&
        this.socket.received.indexOf(frame) >= already,
    );
    return response.bundle;
  }

  /**
   * Sends an opaque envelope and waits for the relay to store it.
   *
   * @param recipient - Pseudo of the recipient.
   * @param payload - Payload, base64url.
   * @returns The identifier the relay gave the envelope.
   */
  async sendEnvelope(recipient: string, payload: string): Promise<string> {
    this.sent += 1;
    const clientId = `raw-${this.pseudo}-${String(this.sent)}`;
    this.socket.send({ type: 'envelope.send', recipient, payload, clientId });
    const accepted = await this.socket.waitFor<{ type: 'envelope.accepted'; id: string }>(
      (frame) =>
        isFrame(frame, 'envelope.accepted') &&
        (frame as { clientId: string }).clientId === clientId,
    );
    return accepted.id;
  }

  /**
   * Lists the envelopes delivered to this peer so far.
   *
   * @returns The envelopes, oldest first.
   */
  delivered(): ReceivedEnvelope[] {
    return this.socket.received.flatMap((frame) =>
      isFrame(frame, 'envelope.deliver')
        ? [
            {
              id: (frame as { id: string }).id,
              sender: (frame as { sender: string }).sender,
              payload: (frame as { payload: string }).payload,
            },
          ]
        : [],
    );
  }

  /**
   * Acknowledges a delivered envelope, which the relay then deletes.
   *
   * @param id - Identifier of a delivered envelope.
   */
  acknowledge(id: string): void {
    this.socket.send({ type: 'envelope.ack', id });
  }

  /**
   * Waits until at least a number of envelopes were delivered to this peer.
   *
   * @param count - How many deliveries to wait for.
   * @returns The envelopes delivered so far.
   */
  async waitForDeliveries(count: number): Promise<ReceivedEnvelope[]> {
    await this.socket.waitFor(
      () => this.delivered().length >= count && this.socket.received.length > 0,
    );
    return this.delivered();
  }

  /** Closes the connection. */
  close(): void {
    this.socket.close();
  }
}
