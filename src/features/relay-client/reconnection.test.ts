/**
 * Tests of the bounded reconnection of `RelayClient`, against an in-memory
 * relay, a manual clock, a simulated health check and wake-up signals fired
 * by hand: the diagnosis of an outage (quota, unreachable relay, unknown),
 * the pause after the attempt cap, the wait for the daily quota reset, and
 * every way out of a pause. No network and no real timer is involved.
 *
 * The free daily quota cannot be reached for real: its signals (the Worker's
 * health body, Cloudflare's error page 1027, the relay's close code) are
 * simulated.
 */
import { describe, expect, it } from 'vitest';

import { encodeBase64Url } from '../../shared/base64url.ts';
import { nextQuotaResetAt } from '../../shared/health.ts';
import { CLOSE_CODE_QUOTA_EXCEEDED } from '../../shared/limits.ts';
import {
  HEALTH_TIMEOUT_MS,
  MAX_RECONNECT_ATTEMPTS,
  QUOTA_RESUME_MARGIN_MS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
} from './constants.ts';
import { RelayClient } from './relay-client.ts';
import { FakeRelay, type FakeSocket, ManualClock } from './testing/fake-relay.ts';
import type {
  RelayClock,
  RelayConnectionState,
  RelayHealthResponse,
  RelayOutageDiagnosis,
} from './types.ts';

const ROOM_ID = 'AAECAwQFBgcICQoLDA0ODw';
const PSEUDO = 'alice';

/** Length of a day, in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** Instant every test starts at: 2026-11-11 21:30 UTC, two and a half hours before the reset. */
const START = Date.UTC(2026, 10, 11, 21, 30);

/** The daily reset that follows `START`. */
const NEXT_RESET = Date.UTC(2026, 10, 12);

/** Answer to a simulated health check. */
interface HealthAnswer {
  /** HTTP status. */
  readonly status: number;
  /** Body, as text. */
  readonly body: string;
}

/** Health body of the Worker when a free daily quota is used up. */
const WORKER_QUOTA: HealthAnswer = { status: 503, body: '{"status":"quota-exceeded"}' };

/** Health body of the Worker when the relay is in service. */
const WORKER_OK: HealthAnswer = { status: 200, body: '{"status":"ok"}' };

/** Cloudflare's daily-limit error, served in place of the Worker. */
const CLOUDFLARE_1027: HealthAnswer = { status: 429, body: 'error code: 1027' };

/** One call of the simulated health check, answered by the test. */
interface HealthCall {
  /** Signal the client handed to the check. */
  readonly signal: AbortSignal;
  /**
   * Answers the call.
   *
   * @param response - Status and body of the answer.
   */
  respond(response: HealthAnswer): void;
  /** Fails the call, as a network error does. */
  fail(): void;
}

/** Simulated health check: records each call and lets the test answer it. */
class FakeHealth {
  /** Every call so far, oldest first. */
  readonly calls: HealthCall[] = [];

  /**
   * Health check to inject in the client.
   *
   * @param signal - Signal of the client.
   * @returns A promise the test settles through `calls`.
   */
  readonly fetchHealth = (signal: AbortSignal): Promise<RelayHealthResponse> =>
    new Promise((resolve, reject) => {
      this.calls.push({
        signal,
        respond: ({ status, body }) => {
          resolve({ ok: status >= 200 && status < 300, text: () => Promise.resolve(body) });
        },
        fail: () => {
          reject(new TypeError('Failed to fetch'));
        },
      });
    });

  /**
   * Returns the most recent call.
   *
   * @returns The call.
   * @throws {Error} When the client asked nothing.
   */
  lastCall(): HealthCall {
    const call = this.calls.at(-1);
    if (call === undefined) {
      throw new Error('The client made no health check');
    }
    return call;
  }
}

/** Wake-up signals fired by the test. */
class FakeWakeSource {
  private readonly listeners = new Set<() => void>();

  /**
   * Wake source to inject in the client.
   *
   * @param listener - Listener of the client.
   * @returns The function that removes it.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Fires a signal: the tab came back to the foreground, or the network came back. */
  fire(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  /**
   * Counts the listeners of the client.
   *
   * @returns 1 while the client listens, 0 otherwise.
   */
  listenerCount(): number {
    return this.listeners.size;
  }
}

/** Lets the promises of an answered health check run to the verdict. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
}

/**
 * Creates a client wired to a fake relay, a manual clock set to `START`, a
 * simulated health check and hand-fired wake-up signals.
 *
 * @param options - What to leave out or replace.
 * @param options.health - `false` to give the client no health check.
 * @param options.clock - Clock to give the client instead of the manual one.
 * @returns The client, its fakes and the states it published.
 */
function setup(options: { health?: boolean; clock?: (manual: ManualClock) => RelayClock } = {}) {
  const clock = new ManualClock();
  clock.advance(START);
  const relay = new FakeRelay(clock);
  const health = new FakeHealth();
  const wake = new FakeWakeSource();
  const client = new RelayClient({
    roomId: ROOM_ID,
    pseudo: PSEUDO,
    url: `wss://huis-clos.test/ws/${ROOM_ID}`,
    sign: () => new Uint8Array(64).fill(7),
    registration: () => {
      throw new Error('The relay already knows the pseudo in these tests');
    },
    createSocket: relay.createSocket,
    clock: options.clock?.(clock) ?? clock,
    // No jitter: every delay is its nominal value.
    random: () => 0,
    wakeSource: wake.subscribe,
    ...(options.health === false ? {} : { fetchHealth: health.fetchHealth }),
  });
  const states: RelayConnectionState[] = [];
  client.onState((state) => states.push(state));
  return { client, clock, relay, health, wake, states };
}

/**
 * Plays the relay's side of a successful handshake on a socket.
 *
 * @param socket - Socket the client just opened.
 */
function authenticate(socket: FakeSocket): void {
  socket.open();
  socket.receive({ type: 'challenge', nonce: encodeBase64Url(new Uint8Array(32)) });
  socket.receive({ type: 'hello.ack', pseudo: PSEUDO, registered: true });
  socket.receive({ type: 'authenticated', pseudo: PSEUDO, oneTimePrekeyCount: 1 });
}

/**
 * Reads the state of a client that is expected to be reconnecting.
 *
 * @param client - Client to read.
 * @returns Its `reconnecting` state.
 * @throws {Error} When the client is in another state.
 */
function reconnecting(
  client: RelayClient,
): Extract<RelayConnectionState, { status: 'reconnecting' }> {
  const state = client.getState();
  if (state.status !== 'reconnecting') {
    throw new Error(`Expected "reconnecting", got "${state.status}"`);
  }
  return state;
}

/**
 * Fails the first connection and every automatic retry, answering each
 * health check as a network error, until the client stops trying.
 *
 * @param context - Setup of the test.
 * @returns The paused client's context, once its last verdict is in.
 */
async function exhaustAttempts<T extends ReturnType<typeof setup>>(context: T): Promise<T> {
  const { client, clock, relay, health } = context;
  client.connect();
  for (let failure = 0; failure <= MAX_RECONNECT_ATTEMPTS; failure += 1) {
    relay.lastSocket().drop();
    if (health.calls.length > 0) {
      health.lastCall().fail();
      await flush();
    }
    const state = reconnecting(client);
    if (state.paused !== true) {
      clock.advance(state.retryInMs);
    }
  }
  return context;
}

/**
 * Brings a client to a quota pause: the first connection fails and the
 * Worker's health check reports the quota.
 *
 * @param context - Setup of the test.
 * @returns The context, once the client is paused.
 */
async function reachQuotaPause<T extends ReturnType<typeof setup>>(context: T): Promise<T> {
  context.client.connect();
  context.relay.lastSocket().drop();
  context.health.lastCall().respond(WORKER_QUOTA);
  await flush();
  return context;
}

describe('diagnosis of a failed connection', () => {
  it('asks the health check once, when the socket never opened', () => {
    const { client, relay, health } = setup();
    client.connect();

    relay.lastSocket().drop();

    expect(health.calls).toHaveLength(1);
    expect(reconnecting(client)).toEqual({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: RECONNECT_BASE_DELAY_MS,
      cause: 'connect-failed',
      diagnosis: 'unknown',
      paused: false,
      resumesAt: null,
      canRetryNow: true,
    });
  });

  it.each([
    ['the health check of the Worker', WORKER_QUOTA],
    ['the error page 1027 of Cloudflare', CLOUDFLARE_1027],
  ])('says the quota is reached, with the time it resets, on %s', async (_label, response) => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();

    health.lastCall().respond(response);
    await flush();

    expect(reconnecting(client)).toEqual({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: NEXT_RESET + QUOTA_RESUME_MARGIN_MS - clock.now(),
      cause: 'connect-failed',
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: NEXT_RESET,
      canRetryNow: true,
    });
    expect(NEXT_RESET).toBe(nextQuotaResetAt(START));
  });

  it.each<[string, HealthAnswer | null]>([
    ['the network is down', null],
    ['the server answers 500', { status: 500, body: 'Internal Server Error' }],
    ['the Worker reports the relay unavailable', { status: 503, body: '{"status":"unavailable"}' }],
    ['another Cloudflare error is served', { status: 429, body: 'error code: 1015' }],
  ])('says the relay is unreachable, never the quota, when %s', async (_label, response) => {
    const { client, clock, relay, health, states } = setup();
    client.connect();
    relay.lastSocket().drop();

    if (response === null) {
      health.lastCall().fail();
    } else {
      health.lastCall().respond(response);
    }
    await flush();

    expect(reconnecting(client)).toMatchObject({
      diagnosis: 'relay-unreachable',
      paused: false,
      resumesAt: null,
      retryInMs: RECONNECT_BASE_DELAY_MS,
    });
    // The attempts go on, and no published state ever mentioned the quota.
    clock.advance(RECONNECT_BASE_DELAY_MS);
    expect(relay.sockets).toHaveLength(2);
    expect(
      states.some((state) => 'diagnosis' in state && state.diagnosis === 'quota-exceeded'),
    ).toBe(false);
  });

  it('says the relay is unreachable when the health check does not answer in time', () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();

    clock.advance(HEALTH_TIMEOUT_MS - 1);
    expect(reconnecting(client).diagnosis).toBe('unknown');
    clock.advance(1);

    expect(health.lastCall().signal.aborted).toBe(true);
    expect(health.calls).toHaveLength(1);
    // The verdict released the attempt that was waiting for it.
    expect(relay.sockets).toHaveLength(2);
    relay.lastSocket().drop();
    expect(reconnecting(client).diagnosis).toBe('relay-unreachable');
  });

  it('establishes nothing when the Worker reports the relay in service', async () => {
    const { client, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();

    health.lastCall().respond(WORKER_OK);
    await flush();

    expect(reconnecting(client)).toMatchObject({ diagnosis: 'unknown', paused: false });
  });

  it('holds the next attempt until the verdict is in', async () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();

    clock.advance(RECONNECT_BASE_DELAY_MS);
    expect(relay.sockets).toHaveLength(1);
    expect(client.getState().status).toBe('reconnecting');

    health.lastCall().fail();
    await flush();

    expect(relay.sockets).toHaveLength(2);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 1 });
  });

  it('never tries again when the verdict is the quota, even if the attempt was due', async () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);

    health.lastCall().respond(CLOUDFLARE_1027);
    await flush();

    expect(relay.sockets).toHaveLength(1);
    expect(reconnecting(client)).toMatchObject({ diagnosis: 'quota-exceeded', paused: true });
  });

  it('makes one check per failed attempt and keeps the last verdict meanwhile', async () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();
    health.lastCall().fail();
    await flush();
    clock.advance(RECONNECT_BASE_DELAY_MS);

    relay.lastSocket().drop();

    expect(health.calls).toHaveLength(2);
    expect(reconnecting(client)).toMatchObject({ attempt: 2, diagnosis: 'relay-unreachable' });
  });

  it.each([
    [
      'the handshake failed',
      (socket: FakeSocket) => {
        socket.open();
        socket.drop();
      },
      'handshake-failed',
    ],
    [
      'an authenticated connection dropped',
      (socket: FakeSocket) => {
        authenticate(socket);
        socket.drop();
      },
      'connection-lost',
    ],
  ] as const)('asks nothing when %s: the relay was reachable', (_label, end, cause) => {
    const { client, relay, health } = setup();
    client.connect();

    end(relay.lastSocket());

    expect(health.calls).toHaveLength(0);
    expect(reconnecting(client)).toMatchObject({ cause, diagnosis: 'unknown', paused: false });
  });

  it('forgets an "unreachable" verdict once a socket opens, and once online', async () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();
    health.lastCall().fail();
    await flush();
    clock.advance(RECONNECT_BASE_DELAY_MS);

    relay.lastSocket().open();
    relay.lastSocket().drop();
    expect(reconnecting(client)).toMatchObject({ cause: 'handshake-failed', diagnosis: 'unknown' });

    clock.advance(2 * RECONNECT_BASE_DELAY_MS);
    authenticate(relay.lastSocket());
    relay.lastSocket().drop();
    expect(reconnecting(client)).toMatchObject({ attempt: 1, diagnosis: 'unknown' });
  });

  it('leaves the diagnosis unknown without a health check, and still retries', () => {
    const { client, clock, relay } = setup({ health: false });
    client.connect();

    relay.lastSocket().drop();
    clock.advance(RECONNECT_BASE_DELAY_MS);

    expect(relay.sockets).toHaveLength(2);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 1 });
  });

  it('drops the verdict of a check the client no longer waits for', async () => {
    const { client, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();
    const call = health.lastCall();

    client.close();
    call.respond(WORKER_QUOTA);
    await flush();

    expect(call.signal.aborted).toBe(true);
    expect(client.getState()).toEqual({ status: 'closed', reason: { kind: 'client-closed' } });
  });
});

describe('quota signalled by the relay itself', () => {
  it.each([
    [
      'before any frame',
      (socket: FakeSocket) => {
        socket.open();
      },
      'handshake-failed',
    ],
    [
      'on an authenticated connection',
      (socket: FakeSocket) => {
        authenticate(socket);
      },
      'connection-lost',
    ],
  ] as const)(
    'pauses until the reset when the relay closes with the quota code %s',
    (_label, prepare, cause) => {
      const { client, clock, relay, health } = setup();
      client.connect();
      const socket = relay.lastSocket();
      prepare(socket);

      socket.drop(CLOSE_CODE_QUOTA_EXCEEDED);

      expect(reconnecting(client)).toEqual({
        status: 'reconnecting',
        attempt: 1,
        retryInMs: NEXT_RESET + QUOTA_RESUME_MARGIN_MS - clock.now(),
        cause,
        diagnosis: 'quota-exceeded',
        paused: true,
        resumesAt: NEXT_RESET,
        canRetryNow: true,
      });
      // The relay said it: no health check is spent to confirm.
      expect(health.calls).toHaveLength(0);
    },
  );

  it('rejects the requests that were waiting', async () => {
    const { client, relay } = setup();
    client.connect();
    authenticate(relay.lastSocket());
    const bundle = client.requestBundle('bob');

    relay.lastSocket().drop(CLOSE_CODE_QUOTA_EXCEEDED);

    await expect(bundle).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });
});

describe('while the quota is reached', () => {
  it('makes no attempt before the reset, whatever happens in the browser', async () => {
    const { client, clock, relay, health, wake } = await reachQuotaPause(setup());

    wake.fire();
    clock.advance(NEXT_RESET - clock.now());
    wake.fire();
    clock.advance(QUOTA_RESUME_MARGIN_MS - 1);
    wake.fire();

    expect(relay.sockets).toHaveLength(1);
    expect(health.calls).toHaveLength(1);
    expect(reconnecting(client)).toMatchObject({ diagnosis: 'quota-exceeded', paused: true });
  });

  it('tries again by itself shortly after the reset, in a new series of attempts', async () => {
    const { client, clock, relay, wake } = await reachQuotaPause(setup());

    clock.advance(NEXT_RESET + QUOTA_RESUME_MARGIN_MS - clock.now());

    expect(relay.sockets).toHaveLength(2);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
    expect(wake.listenerCount()).toBe(0);

    authenticate(relay.lastSocket());
    expect(client.getState()).toMatchObject({ status: 'online' });
  });

  it('waits for the next reset when the quota is still reached after the first one', async () => {
    const { client, clock, relay, health } = await reachQuotaPause(setup());
    clock.advance(NEXT_RESET + QUOTA_RESUME_MARGIN_MS - clock.now());

    relay.lastSocket().drop();
    expect(reconnecting(client)).toMatchObject({ attempt: 1, diagnosis: 'unknown', paused: false });
    health.lastCall().respond(WORKER_QUOTA);
    await flush();

    expect(relay.sockets).toHaveLength(2);
    expect(reconnecting(client)).toMatchObject({
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: NEXT_RESET + DAY_MS,
    });
  });

  it('tries at once when asked explicitly, and pauses again if the quota is confirmed', async () => {
    const { client, clock, relay, health } = await reachQuotaPause(setup());

    expect(client.reconnectNow()).toBe(true);
    expect(relay.sockets).toHaveLength(2);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });

    relay.lastSocket().drop();
    // The retry planned after this failure waits for the verdict.
    clock.advance(RECONNECT_BASE_DELAY_MS);
    health.lastCall().respond(WORKER_QUOTA);
    await flush();

    expect(relay.sockets).toHaveLength(2);
    expect(health.calls).toHaveLength(2);
    expect(reconnecting(client)).toMatchObject({
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: NEXT_RESET,
    });
  });

  it('comes back online when the explicit attempt succeeds', async () => {
    const { client, clock, relay } = await reachQuotaPause(setup());

    client.reconnectNow();
    authenticate(relay.lastSocket());

    expect(client.getState()).toMatchObject({ status: 'online' });
    // The resume timer of the pause is gone: only the pause had armed one.
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it('counts a wake-up signal once the reset has passed, for a device that slept through it', async () => {
    // The device sleeps: its time moves on while its timers do not fire.
    const slept = { ms: 0 };
    const { client, relay, wake } = await reachQuotaPause(
      setup({
        clock: (manual) => ({
          now: () => manual.now() + slept.ms,
          schedule: (callback, delayMs) => manual.schedule(callback, delayMs),
        }),
      }),
    );

    slept.ms = NEXT_RESET - START - 1;
    wake.fire();
    expect(relay.sockets).toHaveLength(1);

    slept.ms = NEXT_RESET + QUOTA_RESUME_MARGIN_MS - START;
    wake.fire();
    expect(relay.sockets).toHaveLength(2);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
  });
});

describe('attempt cap', () => {
  it(`stops trying by itself after ${String(MAX_RECONNECT_ATTEMPTS)} automatic attempts`, async () => {
    const { client, clock, relay, health } = await exhaustAttempts(setup());

    expect(relay.sockets).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
    expect(health.calls).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
    expect(reconnecting(client)).toEqual({
      status: 'reconnecting',
      attempt: MAX_RECONNECT_ATTEMPTS + 1,
      retryInMs: Number.POSITIVE_INFINITY,
      cause: 'connect-failed',
      diagnosis: 'relay-unreachable',
      paused: true,
      resumesAt: null,
      canRetryNow: true,
    });
    // Nothing is left running: a tab left open spends nothing more.
    expect(clock.pendingTimerCount()).toBe(0);
    clock.advance(7 * DAY_MS);
    expect(relay.sockets).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
    expect(health.calls).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
  });

  it('spreads the attempts over about two minutes', async () => {
    const { clock } = await exhaustAttempts(setup());

    expect(clock.now() - START).toBe(
      (1 + 2 + 4 + 8 + 16) * RECONNECT_BASE_DELAY_MS + 3 * RECONNECT_MAX_DELAY_MS,
    );
  });

  it('applies to failed handshakes too, without any health check', () => {
    const { client, clock, relay, health } = setup();
    client.connect();

    for (let failure = 0; failure <= MAX_RECONNECT_ATTEMPTS; failure += 1) {
      relay.lastSocket().open();
      relay.lastSocket().drop();
      const state = reconnecting(client);
      if (state.paused !== true) {
        clock.advance(state.retryInMs);
      }
    }

    expect(reconnecting(client)).toMatchObject({
      paused: true,
      cause: 'handshake-failed',
      diagnosis: 'unknown',
      retryInMs: Number.POSITIVE_INFINITY,
    });
    expect(health.calls).toHaveLength(0);
    expect(relay.sockets).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
  });

  it('starts over when asked explicitly', async () => {
    const { client, relay, wake } = await exhaustAttempts(setup());

    expect(client.reconnectNow()).toBe(true);

    expect(relay.sockets).toHaveLength(2 + MAX_RECONNECT_ATTEMPTS);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
    expect(wake.listenerCount()).toBe(0);
    // A new series: the count and the backoff start over.
    relay.lastSocket().drop();
    expect(reconnecting(client)).toMatchObject({
      attempt: 1,
      retryInMs: RECONNECT_BASE_DELAY_MS,
      paused: false,
    });
  });

  // The two browser events behind a wake-up signal (tab back to the
  // foreground, network back) are tested on the real source in
  // `defaults.test.ts`.
  it('starts over on a wake-up signal', async () => {
    const { client, relay, wake } = await exhaustAttempts(setup());
    expect(wake.listenerCount()).toBe(1);

    wake.fire();

    expect(relay.sockets).toHaveLength(2 + MAX_RECONNECT_ATTEMPTS);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 0 });
    authenticate(relay.lastSocket());
    expect(client.getState()).toMatchObject({ status: 'online' });
  });

  it('switches to the quota pause when the last verdict is the quota', async () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    for (let failure = 0; failure < MAX_RECONNECT_ATTEMPTS; failure += 1) {
      relay.lastSocket().drop();
      health.lastCall().fail();
      await flush();
      clock.advance(reconnecting(client).retryInMs);
    }
    relay.lastSocket().drop();
    expect(reconnecting(client)).toMatchObject({ paused: true, resumesAt: null });

    health.lastCall().respond(CLOUDFLARE_1027);
    await flush();

    expect(reconnecting(client)).toMatchObject({
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: NEXT_RESET,
      retryInMs: NEXT_RESET + QUOTA_RESUME_MARGIN_MS - clock.now(),
    });
  });

  it('does not listen to wake-up signals while it is not paused', () => {
    const { client, relay, wake } = setup();
    client.connect();
    relay.lastSocket().drop();

    wake.fire();

    expect(wake.listenerCount()).toBe(0);
    expect(relay.sockets).toHaveLength(1);
  });
});

describe('reconnectNow', () => {
  it('brings the planned attempt forward and keeps the count', async () => {
    const { client, clock, relay, health } = setup();
    client.connect();
    relay.lastSocket().drop();
    health.lastCall().fail();
    await flush();
    clock.advance(RECONNECT_BASE_DELAY_MS);
    relay.lastSocket().drop();
    const pendingCheck = health.lastCall();

    expect(client.reconnectNow()).toBe(true);

    expect(relay.sockets).toHaveLength(3);
    expect(client.getState()).toEqual({ status: 'connecting', attempt: 2 });
    // The check in flight is abandoned, and the planned attempt cancelled.
    expect(pendingCheck.signal.aborted).toBe(true);
    clock.advance(2 * RECONNECT_BASE_DELAY_MS);
    expect(relay.sockets).toHaveLength(3);
  });

  it('does nothing unless the client is waiting to reconnect', () => {
    const { client, relay } = setup();
    expect(client.reconnectNow()).toBe(false);

    client.connect();
    expect(client.reconnectNow()).toBe(false);
    authenticate(relay.lastSocket());
    expect(client.reconnectNow()).toBe(false);
    client.close();
    expect(client.reconnectNow()).toBe(false);

    expect(relay.sockets).toHaveLength(1);
  });
});

describe('close during a pause', () => {
  it('leaves no timer and no listener behind', async () => {
    const quota = await reachQuotaPause(setup());
    const capped = await exhaustAttempts(setup());

    for (const { client, clock, relay, wake } of [quota, capped]) {
      const sockets = relay.sockets.length;
      client.close();
      wake.fire();
      clock.advance(2 * DAY_MS);

      expect(client.getState()).toEqual({ status: 'closed', reason: { kind: 'client-closed' } });
      expect(clock.pendingTimerCount()).toBe(0);
      expect(wake.listenerCount()).toBe(0);
      expect(relay.sockets).toHaveLength(sockets);
    }
  });
});

describe('what is published', () => {
  it('only ever names a diagnosis the type knows', async () => {
    const known: RelayOutageDiagnosis[] = ['quota-exceeded', 'relay-unreachable', 'unknown'];
    const { states } = await exhaustAttempts(setup());

    const diagnoses = states.flatMap((state) =>
      state.status === 'reconnecting' ? [state.diagnosis] : [],
    );

    expect(diagnoses.length).toBeGreaterThan(0);
    expect(
      diagnoses.every((diagnosis) => diagnosis !== undefined && known.includes(diagnosis)),
    ).toBe(true);
  });
});
