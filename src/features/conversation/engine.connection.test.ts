/**
 * Integration tests of what the conversation engine publishes about a relay
 * it cannot reach: the daily quota used up (with the time it resets), an
 * ordinary outage (relay unreachable, never the quota), the pause once the
 * automatic attempts are spent, and the immediate attempt the visitor can
 * ask for. Real engines on the simulated relay, its simulated health check,
 * a manual clock and wake-up signals fired by hand.
 *
 * The free daily quota cannot be reached for real: the simulated relay
 * refuses connections and answers its health check as the Worker would.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { nextQuotaResetAt } from '../../shared/health.ts';
import { MAX_RECONNECT_ATTEMPTS, QUOTA_RESUME_MARGIN_MS } from '../relay-client/index.ts';
import { ServerViewStore } from '../server-view/index.ts';
import { createRoom, online, stopBuiltEngines, type Room, type Tab } from './testing/harness.ts';
import type { EngineConnection } from './types.ts';

afterEach(stopBuiltEngines);

/** Instant the clock of every test is set to: 2026-11-11 21:30 UTC. */
const START = Date.UTC(2026, 10, 11, 21, 30);

/** The `reconnecting` state of an engine. */
type Reconnecting = Extract<EngineConnection, { status: 'reconnecting' }>;

/** Lets the simulated relay's frames and the health check's answer be handled. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * Moves the room's clock forward, then lets what became due be handled.
 *
 * @param room - Fixtures of the test.
 * @param durationMs - Time to add.
 */
async function pass(room: Room, durationMs: number): Promise<void> {
  room.clock.advance(durationMs);
  await flush();
}

/**
 * Reads the connection of a tab that is expected to be reconnecting.
 *
 * @param tab - Tab to read.
 * @returns Its `reconnecting` state.
 * @throws {Error} When the connection is in another state.
 */
function reconnecting(tab: Tab): Reconnecting {
  const { connection } = tab.engine.getState();
  if (connection.status !== 'reconnecting') {
    throw new Error(`Expected "reconnecting", got "${connection.status}"`);
  }
  return connection;
}

/**
 * Opens Alice online, with the health check, at `START`, and records every
 * connection state her engine publishes from then on.
 *
 * @returns The room, the tab and the recorded states.
 */
async function openAlice(): Promise<{ room: Room; alice: Tab; seen: EngineConnection[] }> {
  const room = createRoom();
  room.clock.advance(START);
  const alice = await room.open('Alice', { healthCheck: true });
  await online(alice);
  const seen: EngineConnection[] = [];
  alice.engine.subscribe((state) => {
    if (seen.at(-1) !== state.connection) {
      seen.push(state.connection);
    }
  });
  return { room, alice, seen };
}

/**
 * Lets every automatic attempt of a tab fail, until its engine stops trying.
 *
 * @param room - Fixtures of the test, the relay already unreachable.
 * @param tab - Tab whose connection just dropped.
 * @throws {Error} When the engine is still trying after more attempts than
 *   the cap allows.
 */
async function exhaustAttempts(room: Room, tab: Tab): Promise<void> {
  await flush();
  for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt += 1) {
    if (reconnecting(tab).paused === true) {
      return;
    }
    await pass(room, reconnecting(tab).retryInMs);
  }
  if (reconnecting(tab).paused !== true) {
    throw new Error('The engine did not stop trying');
  }
}

describe('free daily quota reached (F7, scenario 3)', () => {
  it('says the quota is reached and when the demo comes back, and stops trying', async () => {
    const { room, alice } = await openAlice();
    const reset = nextQuotaResetAt(START);

    room.relay.setQuotaExceeded(true);
    await flush();
    // The connection dropped: nothing is established yet, a retry is planned.
    expect(reconnecting(alice)).toMatchObject({
      cause: 'connection-lost',
      diagnosis: 'unknown',
      paused: false,
      resumesAt: null,
      canRetryNow: true,
    });

    await pass(room, reconnecting(alice).retryInMs);

    expect(reconnecting(alice)).toEqual({
      status: 'reconnecting',
      attempt: 2,
      retryInMs: reset + QUOTA_RESUME_MARGIN_MS - room.clock.now(),
      cause: 'connect-failed',
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: reset,
      canRetryNow: true,
    });
    expect(new Date(reset).toISOString()).toBe('2026-11-12T00:00:00.000Z');
  });

  it('makes no attempt before the reset, then comes back by itself', async () => {
    const { room, alice } = await openAlice();
    room.relay.setQuotaExceeded(true);
    await flush();
    await pass(room, reconnecting(alice).retryInMs);
    const sockets = room.relay.socketCount();
    const checks = room.relay.healthCheckCount();
    const reset = nextQuotaResetAt(START);

    room.wake();
    await pass(room, reset - room.clock.now());
    room.wake();
    await flush();

    expect(room.relay.socketCount()).toBe(sockets);
    expect(room.relay.healthCheckCount()).toBe(checks);
    expect(reconnecting(alice)).toMatchObject({ diagnosis: 'quota-exceeded', paused: true });

    room.relay.setQuotaExceeded(false);
    await pass(room, QUOTA_RESUME_MARGIN_MS);
    await online(alice);
    expect(room.relay.socketCount()).toBe(sockets + 1);
  });

  it('tries at once when the visitor asks, and says the quota again if it is confirmed', async () => {
    const { room, alice } = await openAlice();
    room.relay.setQuotaExceeded(true);
    await flush();
    await pass(room, reconnecting(alice).retryInMs);
    const sockets = room.relay.socketCount();

    expect(alice.engine.reconnectNow()).toBe(true);
    await flush();

    expect(room.relay.socketCount()).toBe(sockets + 1);
    expect(reconnecting(alice)).toMatchObject({
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: nextQuotaResetAt(START),
    });

    room.relay.setQuotaExceeded(false);
    expect(alice.engine.reconnectNow()).toBe(true);
    await online(alice);
  });
});

describe('ordinary outage (F7, scenario 4)', () => {
  it('says the relay is unreachable and offers to retry, without ever naming the quota', async () => {
    const { room, alice, seen } = await openAlice();

    room.relay.setReachable(false);
    await flush();
    await pass(room, reconnecting(alice).retryInMs);

    expect(reconnecting(alice)).toMatchObject({
      attempt: 2,
      cause: 'connect-failed',
      diagnosis: 'relay-unreachable',
      paused: false,
      resumesAt: null,
      canRetryNow: true,
    });

    await exhaustAttempts(room, alice);
    room.relay.setReachable(true);
    alice.engine.reconnectNow();
    await online(alice);

    const outage = seen.filter((connection) => connection.status === 'reconnecting');
    expect(outage.length).toBeGreaterThan(MAX_RECONNECT_ATTEMPTS);
    expect(outage.map((connection) => connection.diagnosis)).not.toContain('quota-exceeded');
    expect(outage.every((connection) => connection.resumesAt === null)).toBe(true);
  });

  it('stops trying by itself once the automatic attempts are spent', async () => {
    const { room, alice } = await openAlice();
    const socketsBefore = room.relay.socketCount();

    room.relay.setReachable(false);
    await exhaustAttempts(room, alice);

    expect(reconnecting(alice)).toMatchObject({
      attempt: MAX_RECONNECT_ATTEMPTS + 1,
      retryInMs: Number.POSITIVE_INFINITY,
      diagnosis: 'relay-unreachable',
      paused: true,
      resumesAt: null,
      canRetryNow: true,
    });
    expect(room.relay.socketCount()).toBe(socketsBefore + MAX_RECONNECT_ATTEMPTS);
    // A tab left open for a week spends nothing more.
    await pass(room, 7 * 24 * 60 * 60 * 1000);
    expect(room.relay.socketCount()).toBe(socketsBefore + MAX_RECONNECT_ATTEMPTS);
  });

  it('comes back when the visitor asks for an attempt', async () => {
    const { room, alice } = await openAlice();
    room.relay.setReachable(false);
    await exhaustAttempts(room, alice);

    room.relay.setReachable(true);
    expect(alice.engine.reconnectNow()).toBe(true);

    await online(alice);
  });

  it('comes back when the tab returns to the foreground or the network returns', async () => {
    const { room, alice } = await openAlice();
    room.relay.setReachable(false);
    await exhaustAttempts(room, alice);

    room.relay.setReachable(true);
    room.wake();

    await online(alice);
  });

  it('does not wait for the next attempt when the server view is retried', async () => {
    const { room, alice } = await openAlice();
    const access = alice.engine.getServerViewRelay();
    if (access === null) {
      throw new Error('The engine gives no access to its relay connection');
    }
    const store = new ServerViewStore(access, {
      schedule: (callback, delayMs) => room.clock.schedule(callback, delayMs),
    });
    store.start();
    await flush();
    expect(store.getState().status).toBe('ready');
    room.relay.setReachable(false);
    await exhaustAttempts(room, alice);
    expect(store.getState()).toMatchObject({ status: 'error', reason: 'relay-unreachable' });

    room.relay.setReachable(true);
    store.retry();

    await online(alice);
    await flush();
    expect(store.getState().status).toBe('ready');
    store.stop();
  });
});

describe('reconnectNow', () => {
  it('does nothing unless the engine is waiting to reconnect', async () => {
    const room = createRoom();
    const alice = room.create('Alice');
    expect(alice.engine.reconnectNow()).toBe(false);

    await alice.engine.start();
    await online(alice);
    const sockets = room.relay.socketCount();
    expect(alice.engine.reconnectNow()).toBe(false);

    await alice.engine.stop();
    expect(alice.engine.reconnectNow()).toBe(false);
    expect(room.relay.socketCount()).toBe(sockets);
  });

  it('publishes the outage fields even without a health check', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);

    room.relay.setReachable(false);
    await flush();
    await pass(room, reconnecting(alice).retryInMs);

    expect(reconnecting(alice)).toMatchObject({
      cause: 'connect-failed',
      diagnosis: 'unknown',
      paused: false,
      resumesAt: null,
      canRetryNow: true,
    });
    expect(room.relay.healthCheckCount()).toBe(0);
  });
});
