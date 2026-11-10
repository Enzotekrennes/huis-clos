/**
 * In-memory stand-ins for the tests of the relay client: a clock the test
 * advances by hand and a relay whose sockets the test scripts frame by frame.
 *
 * Exposes `ManualClock`, `FakeSocket` and `FakeRelay`. Nothing here touches
 * the network or real timers, and nothing is exported from the feature's
 * public API.
 */
import { type ClientFrame, clientFrameSchema, type RelayFrame } from '../../../shared/frames.ts';
import type { RelayClock, RelaySocket, RelaySocketHandlers } from '../types.ts';

/** Close code a browser reports when a connection ends without a close frame. */
const CLOSE_CODE_ABNORMAL = 1006;

/** A timer waiting in a `ManualClock`. */
interface ManualTimer {
  /** Instant the timer fires at. */
  at: number;
  callback: () => void;
}

/** Clock whose time only moves when the test says so. */
export class ManualClock implements RelayClock {
  private time = 0;
  private timers: ManualTimer[] = [];

  /**
   * Returns the current fake time.
   *
   * @returns Milliseconds since the clock was created.
   */
  now(): number {
    return this.time;
  }

  /**
   * Registers a timer.
   *
   * @param callback - Function to run when the time is reached.
   * @param delayMs - Delay from the current fake time.
   * @returns A function that cancels the timer.
   */
  schedule(callback: () => void, delayMs: number): () => void {
    const timer: ManualTimer = { at: this.time + delayMs, callback };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((candidate) => candidate !== timer);
    };
  }

  /**
   * Moves time forward and fires the timers that become due, in order,
   * including those scheduled by a timer that fired.
   *
   * @param durationMs - Time to add.
   */
  advance(durationMs: number): void {
    const target = this.time + durationMs;
    for (;;) {
      const due = this.timers
        .filter((timer) => timer.at <= target)
        .sort((first, second) => first.at - second.at)[0];
      if (due === undefined) {
        break;
      }
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.at;
      due.callback();
    }
    this.time = target;
  }

  /**
   * Counts the timers that have neither fired nor been cancelled.
   *
   * @returns The number of live timers.
   */
  pendingTimerCount(): number {
    return this.timers.length;
  }
}

/** Relay side of one socket opened by the client under test. */
export class FakeSocket implements RelaySocket {
  /** Frames the client wrote, validated against the shared client schema. */
  readonly sent: ClientFrame[] = [];
  /** Fake time each frame of `sent` was written at. */
  readonly sentAt: number[] = [];
  /** Close code the client closed the socket with, `null` while it has not. */
  closeCode: number | null = null;

  /**
   * Records what the client gave the socket factory.
   *
   * @param url - URL the client asked for.
   * @param handlers - Client callbacks, driven by the methods below.
   * @param clock - Clock used to timestamp sent frames.
   */
  constructor(
    readonly url: string,
    private readonly handlers: RelaySocketHandlers,
    private readonly clock: ManualClock,
  ) {}

  /**
   * Records a frame written by the client.
   *
   * @param data - JSON text.
   * @throws {Error} When the client writes something the relay would refuse.
   */
  send(data: string): void {
    this.sent.push(clientFrameSchema.parse(JSON.parse(data)));
    this.sentAt.push(this.clock.now());
  }

  /**
   * Records that the client closed the socket.
   *
   * @param code - Close code given by the client.
   */
  close(code?: number): void {
    this.closeCode = code ?? null;
  }

  /** Reports the socket as open. */
  open(): void {
    this.handlers.onOpen();
  }

  /**
   * Delivers a frame to the client, as JSON text.
   *
   * @param frame - A relay frame, or any other value to exercise validation.
   */
  receive(frame: RelayFrame | Record<string, unknown>): void {
    this.handlers.onMessage(JSON.stringify(frame));
  }

  /**
   * Delivers a raw message to the client.
   *
   * @param data - Text or binary message, passed as is.
   */
  receiveRaw(data: unknown): void {
    this.handlers.onMessage(data);
  }

  /**
   * Closes the socket from the relay side.
   *
   * @param code - Close code the client sees.
   */
  drop(code = CLOSE_CODE_ABNORMAL): void {
    this.handlers.onClose(code);
  }

  /**
   * Returns the last frame the client wrote.
   *
   * @returns The frame.
   * @throws {Error} When the client wrote nothing.
   */
  lastSent(): ClientFrame {
    const frame = this.sent.at(-1);
    if (frame === undefined) {
      throw new Error('The client sent no frame on this socket');
    }
    return frame;
  }
}

/** Collects the sockets the client opens. */
export class FakeRelay {
  /** Every socket opened so far, oldest first. */
  readonly sockets: FakeSocket[] = [];

  /**
   * Remembers the clock used to timestamp frames.
   *
   * @param clock - Clock shared with the client under test.
   */
  constructor(private readonly clock: ManualClock) {}

  /**
   * Socket factory to inject in the client.
   *
   * @param url - URL asked by the client.
   * @param handlers - Client callbacks.
   * @returns A new fake socket, not open yet.
   */
  readonly createSocket = (url: string, handlers: RelaySocketHandlers): FakeSocket => {
    const socket = new FakeSocket(url, handlers, this.clock);
    this.sockets.push(socket);
    return socket;
  };

  /**
   * Returns the most recent socket.
   *
   * @returns The socket.
   * @throws {Error} When the client opened none.
   */
  lastSocket(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (socket === undefined) {
      throw new Error('The client opened no socket');
    }
    return socket;
  }
}
