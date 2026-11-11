/**
 * Test-only WebSocket clients that speak the relay protocol from Node, outside
 * any browser tab.
 *
 * Exposes `RelaySocket`, a raw socket that logs every frame (used to probe the
 * relay's refusals), and `RelaySpy`, which registers a throw-away pseudo with
 * freshly generated keys and reads the relay's tables through the server-view
 * subscription. It never touches the application code: it only exercises the
 * public WebSocket protocol described in `src/shared/frames.ts`.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

import { decodeBase64Url } from '../../src/shared/base64url.ts';
import type {
  RelayFrame,
  ServerViewEventFrame,
  ServerViewSnapshotFrame,
} from '../../src/shared/frames.ts';
import { encodeChallengeMessage } from '../../src/shared/relay-auth.ts';

/** How long a wait for a frame lasts before the test fails, in milliseconds. */
const FRAME_TIMEOUT_MS = 10_000;

/** Constructor of the WebSocket that Node ships, which accepts request headers. */
type HeaderWebSocketConstructor = new (
  url: string,
  init: { readonly headers: Readonly<Record<string, string>> },
) => WebSocket;

/**
 * Builds the WebSocket URL of a room from the origin the app is served on.
 *
 * @param origin - Origin of the app, for example `http://localhost:4173`.
 * @param roomId - Room identifier, as found in the room URL.
 * @returns The `ws://` URL of the room's relay endpoint.
 */
export function roomSocketUrl(origin: string, roomId: string): string {
  const url = new URL(`/ws/${roomId}`, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/**
 * Raw WebSocket to a room's relay that keeps every frame it receives.
 *
 * @remarks Opens a real connection to the relay. Frames are kept as parsed
 * JSON when the relay sends JSON, as text otherwise.
 */
export class RelaySocket {
  /** Every frame received so far, oldest first. */
  readonly received: unknown[] = [];
  /** Close code once the relay closed the socket, `null` while it is open. */
  closeCode: number | null = null;
  private readonly socket: WebSocket;
  private readonly listeners = new Set<() => void>();
  private readonly ready: Promise<void>;

  /**
   * Opens the socket.
   *
   * @param url - Full `ws://` URL of the room endpoint.
   * @param origin - Value of the `Origin` header, `null` to send none.
   */
  constructor(url: string, origin: string | null) {
    const Constructor = WebSocket as unknown as HeaderWebSocketConstructor;
    this.socket = new Constructor(url, { headers: origin === null ? {} : { Origin: origin } });
    this.ready = new Promise<void>((resolve, reject) => {
      this.socket.addEventListener('open', () => {
        resolve();
      });
      this.socket.addEventListener('error', () => {
        reject(new Error('The relay refused the WebSocket connection.'));
      });
    });
    // A refusal is reported to whoever awaits `opened()`; never as an unhandled rejection.
    this.ready.catch(() => undefined);
    this.socket.addEventListener('message', (event: MessageEvent) => {
      const text = String(event.data);
      try {
        this.received.push(JSON.parse(text));
      } catch {
        this.received.push(text);
      }
      this.notify();
    });
    this.socket.addEventListener('close', (event: CloseEvent) => {
      this.closeCode = event.code;
      this.notify();
    });
  }

  /**
   * Resolves when the socket is open, or rejects when the relay refuses it.
   *
   * @returns Nothing; rejects with an error when the connection fails.
   */
  opened(): Promise<void> {
    return this.ready;
  }

  /**
   * Sends a text frame.
   *
   * @param frame - A JSON-serialisable value, or text sent as it is.
   */
  send(frame: unknown): void {
    this.socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }

  /**
   * Waits for a received frame that satisfies a predicate.
   *
   * @param predicate - Test applied to each frame, already received ones first.
   * @returns The first matching frame.
   * @throws {Error} When no frame matches within `FRAME_TIMEOUT_MS`.
   */
  async waitFor<T = unknown>(predicate: (frame: unknown) => boolean): Promise<T> {
    const deadline = Date.now() + FRAME_TIMEOUT_MS;
    for (;;) {
      const found = this.received.find(predicate);
      if (found !== undefined) {
        return found as T;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `No expected frame within ${String(FRAME_TIMEOUT_MS)} ms. Received: ${JSON.stringify(this.received).slice(0, 500)}`,
        );
      }
      await this.nextActivity(remaining);
    }
  }

  /**
   * Waits for the relay to close the socket.
   *
   * @returns The close code.
   * @throws {Error} When the socket stays open for `FRAME_TIMEOUT_MS`.
   */
  async waitForClose(): Promise<number> {
    const deadline = Date.now() + FRAME_TIMEOUT_MS;
    while (this.closeCode === null) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('The relay did not close the socket in time.');
      }
      await this.nextActivity(remaining);
    }
    return this.closeCode;
  }

  /** Closes the socket from the client side. */
  close(): void {
    this.socket.close();
  }

  /**
   * Waits until the next frame or close event, or until the delay ends.
   *
   * @param maxMs - Longest wait, in milliseconds.
   */
  private async nextActivity(maxMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, maxMs);
      this.listeners.add(done);
    });
  }

  /** Wakes every pending wait. */
  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

/**
 * Reads the raw 32-byte public key of a Node key object.
 *
 * @param key - A public or private Ed25519 or X25519 key.
 * @returns The public key bytes in unpadded base64url.
 */
function rawPublicKey(key: KeyObject): string {
  const exported = key.export({ format: 'jwk' });
  if (exported.x === undefined) {
    throw new Error('The key has no public part.');
  }
  return exported.x;
}

/**
 * Participant of a room that only watches: it registers a pseudo with keys of
 * its own, then reads the relay's tables and journal.
 *
 * @remarks Counts as a participant of the room (the relay allows three).
 */
export class RelaySpy {
  /**
   * Wraps a registered socket; use `RelaySpy.join` instead.
   *
   * @param socket - Socket already authenticated on the relay.
   */
  private constructor(private readonly socket: RelaySocket) {}

  /**
   * Connects, registers a pseudo and subscribes to the server view.
   *
   * @param origin - Origin the app is served on; also sent as `Origin`.
   * @param roomId - Room to watch.
   * @param pseudo - Pseudo to register, free in that room.
   * @returns A connected spy.
   * @throws {Error} When the relay refuses the registration.
   */
  static async join(origin: string, roomId: string, pseudo: string): Promise<RelaySpy> {
    const socket = new RelaySocket(roomSocketUrl(origin, roomId), origin);
    await socket.opened();
    const challenge = await socket.waitFor<{ type: 'challenge'; nonce: string }>((frame) =>
      isFrame(frame, 'challenge'),
    );
    const nonce = decodeBase64Url(challenge.nonce);
    if (nonce === null) {
      throw new Error('The relay sent a malformed challenge nonce.');
    }
    const identity = generateKeyPairSync('ed25519');
    const prekey = generateKeyPairSync('x25519');
    const prekeyPublic = rawPublicKey(prekey.publicKey);
    const prekeyBytes = decodeBase64Url(prekeyPublic);
    if (prekeyBytes === null) {
      throw new Error('Cannot decode the generated prekey.');
    }
    socket.send({
      type: 'register',
      pseudo,
      identityKey: rawPublicKey(identity.publicKey),
      signedPrekey: {
        id: 1,
        publicKey: prekeyPublic,
        signature: sign(null, prekeyBytes, identity.privateKey).toString('base64url'),
      },
      oneTimePrekeys: [],
      challengeSignature: sign(
        null,
        encodeChallengeMessage(roomId, pseudo, nonce),
        identity.privateKey,
      ).toString('base64url'),
    });
    await socket.waitFor((frame) => isFrame(frame, 'registered') || isFrame(frame, 'error'));
    const failure = socket.received.find((frame) => isFrame(frame, 'error'));
    if (failure !== undefined) {
      throw new Error(`The relay refused the spy: ${JSON.stringify(failure)}`);
    }
    const spy = new RelaySpy(socket);
    socket.send({ type: 'serverview.subscribe' });
    await socket.waitFor((frame) => isFrame(frame, 'serverview.snapshot'));
    return spy;
  }

  /**
   * Asks the relay for a fresh snapshot of its tables.
   *
   * @returns The `serverview.snapshot` frame read from the relay's database.
   */
  async snapshot(): Promise<ServerViewSnapshotFrame> {
    const already = this.socket.received.length;
    this.socket.send({ type: 'serverview.subscribe' });
    const snapshot = await this.socket.waitFor<ServerViewSnapshotFrame>(
      (frame) =>
        isFrame(frame, 'serverview.snapshot') && this.socket.received.indexOf(frame) >= already,
    );
    return snapshot;
  }

  /**
   * Returns every server-view event received so far.
   *
   * @returns The events, oldest first.
   */
  journal(): ServerViewEventFrame[] {
    return this.socket.received.filter((frame): frame is ServerViewEventFrame =>
      isFrame(frame, 'serverview.event'),
    );
  }

  /**
   * Returns the whole raw traffic the spy received, as text.
   *
   * @returns The frames serialised as JSON.
   */
  rawTraffic(): string {
    return JSON.stringify(this.socket.received);
  }

  /** Closes the connection. */
  close(): void {
    this.socket.close();
  }
}

/**
 * Tells whether a received value is a relay frame of a given type.
 *
 * @param frame - Parsed value.
 * @param type - Frame type to look for.
 * @returns `true` when `frame` is an object whose `type` is `type`.
 */
export function isFrame(frame: unknown, type: RelayFrame['type']): boolean {
  return typeof frame === 'object' && frame !== null && (frame as { type?: unknown }).type === type;
}
