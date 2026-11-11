/**
 * Tests of the simulated relay where it must behave as the real one for the
 * engine's tests to mean something: a pseudo that registers again with the
 * same identity key keeps its stock of one-time prekeys, as `RoomRelay` does
 * (`worker/room-relay.test.ts` holds the same scenarios against the real
 * relay), and the refusal of a server-view snapshot a test can ask for.
 *
 * A bare socket plays the client: the real relay client never registers a
 * pseudo twice, which is exactly why this behaviour needs its own test.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  bytesToBase64Url,
  base64UrlToBytes,
  ed25519Sign,
  type Ed25519KeyPair,
  generateEd25519KeyPair,
  generateX25519KeyPair,
} from '../../../protocol/primitives/index.ts';
import type {
  ClientFrame,
  OneTimePrekey,
  RelayFrame,
  SignedPrekey,
} from '../../../shared/frames.ts';
import { relayFrameSchema } from '../../../shared/frames.ts';
import { MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT } from '../../../shared/limits.ts';
import { encodeChallengeMessage, encodeSignedPrekeyMessage } from '../../../shared/relay-auth.ts';
import { SimulatedRelay } from './simulated-relay.ts';

const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const URL = `wss://relay.test/ws/${ROOM_ID}`;

/** Relay frame of a given type. */
type RelayFrameOf<T extends RelayFrame['type']> = Extract<RelayFrame, { type: T }>;

/** Client side of one bare socket on the simulated relay. */
interface BareSocket {
  /** Frames received so far, oldest first. */
  readonly frames: RelayFrame[];
  /**
   * Writes a frame.
   *
   * @param frame - Frame to send.
   */
  send(frame: ClientFrame): void;
  /**
   * Waits for a frame of a given type that has not been handed out yet.
   *
   * @param type - Type to wait for.
   * @returns The first such frame.
   */
  waitFor<T extends RelayFrame['type']>(type: T): Promise<RelayFrameOf<T>>;
}

/**
 * Opens a socket on the simulated relay, without any client behind it.
 *
 * @param relay - Relay to connect to.
 * @returns The socket; its challenge arrives like any other frame.
 */
function openSocket(relay: SimulatedRelay): BareSocket {
  const frames: RelayFrame[] = [];
  let handedOut = 0;
  const socket = relay.createSocket(URL, {
    onOpen: () => undefined,
    onMessage: (data) => {
      frames.push(relayFrameSchema.parse(JSON.parse(String(data))));
    },
    onClose: () => undefined,
  });
  return {
    frames,
    send: (frame) => {
      socket.send(JSON.stringify(frame));
    },
    waitFor: async <T extends RelayFrame['type']>(type: T) => {
      let found: RelayFrameOf<T> | undefined;
      await expect
        .poll(() => {
          const index = frames.findIndex(
            (frame, position) => position >= handedOut && frame.type === type,
          );
          if (index !== -1) {
            // The search above only keeps a frame of the awaited type.
            found = frames[index] as RelayFrameOf<T>;
            handedOut = index + 1;
          }
          return found !== undefined;
        })
        .toBe(true);
      if (found === undefined) {
        throw new Error(`The simulated relay sent no "${type}" frame`);
      }
      return found;
    },
  };
}

/**
 * Builds a signed prekey.
 *
 * @param identity - Identity that signs it.
 * @returns A fresh X25519 public key with its signature, in wire form.
 */
function createSignedPrekey(identity: Ed25519KeyPair): SignedPrekey {
  const { publicKey } = generateX25519KeyPair();
  return {
    id: 1,
    publicKey: bytesToBase64Url(publicKey),
    signature: bytesToBase64Url(
      ed25519Sign(identity.privateKey, encodeSignedPrekeyMessage(publicKey)),
    ),
  };
}

/**
 * Builds a batch of one-time prekeys with consecutive identifiers.
 *
 * @param firstId - Identifier of the first key.
 * @param count - Number of keys.
 * @returns Fresh public keys under the identifiers `firstId` onwards.
 */
function createOneTimePrekeys(firstId: number, count: number): OneTimePrekey[] {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    publicKey: bytesToBase64Url(generateX25519KeyPair().publicKey),
  }));
}

/**
 * Registers a pseudo on a new socket.
 *
 * @param relay - Relay to register on.
 * @param pseudo - Pseudo to register.
 * @param identity - Identity the pseudo is, or gets, bound to.
 * @param signedPrekey - Signed prekey to publish.
 * @param oneTimePrekeys - One-time prekeys to publish.
 * @returns The socket and the relay's `registered` answer.
 */
async function register(
  relay: SimulatedRelay,
  pseudo: string,
  identity: Ed25519KeyPair,
  signedPrekey: SignedPrekey,
  oneTimePrekeys: OneTimePrekey[],
): Promise<{ socket: BareSocket; registered: RelayFrameOf<'registered'> }> {
  const socket = openSocket(relay);
  const { nonce } = await socket.waitFor('challenge');
  socket.send({
    type: 'register',
    pseudo,
    identityKey: bytesToBase64Url(identity.publicKey),
    signedPrekey,
    oneTimePrekeys,
    challengeSignature: bytesToBase64Url(
      ed25519Sign(
        identity.privateKey,
        encodeChallengeMessage(ROOM_ID, pseudo, base64UrlToBytes(nonce)),
      ),
    ),
  });
  return { socket, registered: await socket.waitFor('registered') };
}

describe('a pseudo that registers again with the same identity key', () => {
  it('keeps its stock and only gains the one-time prekeys it lacks', async () => {
    const relay = new SimulatedRelay();
    const identity = generateEd25519KeyPair();
    const signedPrekey = createSignedPrekey(identity);
    const first = createOneTimePrekeys(1, 2);
    await register(relay, 'Alice', identity, signedPrekey, first);

    // Identifier 2 is in stock already, under another public key.
    const second = createOneTimePrekeys(2, 3);
    const again = await register(relay, 'Alice', identity, signedPrekey, second);

    expect(again.registered.oneTimePrekeyCount).toBe(4);
    expect(relay.oneTimePrekeysOf('Alice')).toEqual([...first, second[1], second[2]]);
  });

  it('keeps a full stock as it is, whatever keys the new registration brings', async () => {
    const relay = new SimulatedRelay();
    const identity = generateEd25519KeyPair();
    const stock = createOneTimePrekeys(1, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    await register(relay, 'Alice', identity, createSignedPrekey(identity), stock);

    const again = await register(
      relay,
      'Alice',
      identity,
      createSignedPrekey(identity),
      createOneTimePrekeys(1_000, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT),
    );

    expect(again.registered.oneTimePrekeyCount).toBe(MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT);
    expect(relay.oneTimePrekeysOf('Alice')).toEqual(stock);
  });

  it('fills the free room of the stock, in frame order, and leaves the rest out', async () => {
    const relay = new SimulatedRelay();
    const identity = generateEd25519KeyPair();
    const signedPrekey = createSignedPrekey(identity);
    const stock = createOneTimePrekeys(1, MAX_ONE_TIME_PREKEYS_PER_PARTICIPANT - 2);
    await register(relay, 'Alice', identity, signedPrekey, stock);

    const more = createOneTimePrekeys(1_000, 5);
    await register(relay, 'Alice', identity, signedPrekey, more);

    expect(relay.oneTimePrekeysOf('Alice')).toEqual([...stock, more[0], more[1]]);
  });

  it('serves the signed prekey of the last registration, and the oldest one-time prekey', async () => {
    const relay = new SimulatedRelay();
    const alice = generateEd25519KeyPair();
    const stock = createOneTimePrekeys(1, 1);
    await register(relay, 'Alice', alice, createSignedPrekey(alice), stock);
    const bobIdentity = generateEd25519KeyPair();
    const bob = await register(relay, 'Bob', bobIdentity, createSignedPrekey(bobIdentity), []);

    const renewed = createSignedPrekey(alice);
    await register(relay, 'Alice', alice, renewed, createOneTimePrekeys(50, 1));
    bob.socket.send({ type: 'bundle.request', pseudo: 'Alice' });

    expect((await bob.socket.waitFor('bundle.response')).bundle).toEqual({
      identityKey: bytesToBase64Url(alice.publicKey),
      signedPrekey: renewed,
      oneTimePrekey: stock[0],
    });
  });
});

describe('refuseNextSnapshot', () => {
  it('refuses the next snapshot request with the delay given, then serves again', async () => {
    const relay = new SimulatedRelay();
    const identity = generateEd25519KeyPair();
    const { socket } = await register(relay, 'Alice', identity, createSignedPrekey(identity), []);

    relay.refuseNextSnapshot(30_000);
    socket.send({ type: 'serverview.subscribe' });
    const refusal = await socket.waitFor('error');
    socket.send({ type: 'serverview.subscribe' });
    const snapshot = await socket.waitFor('serverview.snapshot');

    expect(refusal).toMatchObject({ code: 'SERVER_VIEW_RATE_LIMITED', retryAfterMs: 30_000 });
    expect(snapshot.participants.map(({ pseudo }) => pseudo)).toEqual(['Alice']);
    expect(socket.frames.filter((frame) => frame.type === 'serverview.snapshot')).toHaveLength(1);
  });
});
