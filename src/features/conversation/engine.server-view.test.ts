/**
 * Integration tests of the access the conversation engine gives to its relay
 * connection for the server view: when the accessor stops and starts
 * returning `null`, what the object it returns lets through, and a real
 * server-view store plugged on it, which gets its snapshot on the engine's
 * own connection, gets it back after a reconnection, and waits without an
 * error when the relay refuses a snapshot it serves later.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { bytesToBase64Url } from '../../protocol/primitives/index.ts';
import { SERVER_VIEW_SNAPSHOT_TIMEOUT_MS, ServerViewStore } from '../server-view/index.ts';
import {
  createRoom,
  online,
  openAliceAndBob,
  reconnect,
  settle,
  stopBuiltEngines,
  type Room,
  type Tab,
} from './testing/harness.ts';

afterEach(stopBuiltEngines);

/**
 * Builds a server-view store on the access a tab's engine gives, with the
 * room's manual clock for its snapshot timeout.
 *
 * @param room - Fixtures of the test.
 * @param tab - Tab whose engine is started.
 * @returns The store, not started.
 * @throws {Error} When the engine gives no access.
 */
function serverViewOf(room: Room, tab: Tab): ServerViewStore {
  const relay = tab.engine.getServerViewRelay();
  if (relay === null) {
    throw new Error(`${tab.identity.pseudo} gives no access to its relay connection`);
  }
  return new ServerViewStore(relay, {
    schedule: (callback, delayMs) => room.clock.schedule(callback, delayMs),
  });
}

/**
 * Counts the frames of one type the relay received.
 *
 * @param room - Fixtures of the test.
 * @param type - Frame type to count.
 * @returns The number of such frames so far.
 */
function frameCount(room: Room, type: string): number {
  return room.relay.receivedFrames.filter((frame) => frame.type === type).length;
}

describe('getServerViewRelay', () => {
  it('is null before start(), there from the first "connecting" snapshot, and the same object since', async () => {
    const room = createRoom();
    const alice = room.create('Alice');
    const seen: [string, boolean][] = [];
    alice.engine.subscribe((state) => {
      seen.push([state.connection.status, alice.engine.getServerViewRelay() !== null]);
    });
    expect(alice.engine.getServerViewRelay()).toBeNull();

    await alice.engine.start();
    await online(alice);
    const access = alice.engine.getServerViewRelay();

    expect(access).not.toBeNull();
    // Absent while the local state is restored, present on every snapshot
    // from the first connection attempt on.
    expect(seen.filter(([status]) => status === 'starting').map(([, there]) => there)).toContain(
      false,
    );
    expect(seen.filter(([status]) => status !== 'starting')).not.toEqual([]);
    expect(seen.filter(([status]) => status !== 'starting').every(([, there]) => there)).toBe(true);
    expect(seen.find(([status]) => status === 'connecting')).toEqual(['connecting', true]);

    // The same object across a reconnection.
    room.relay.disconnect('Alice');
    await reconnect(room, alice);
    expect(alice.engine.getServerViewRelay()).toBe(access);
  });

  it('is null again as soon as the engine closes: stopped, left, or refused', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const seen: [string, boolean][] = [];
    for (const tab of [alice, bob]) {
      tab.engine.subscribe((state) => {
        seen.push([state.connection.status, tab.engine.getServerViewRelay() !== null]);
      });
    }
    expect(alice.engine.getServerViewRelay()).not.toBeNull();
    expect(bob.engine.getServerViewRelay()).not.toBeNull();

    await alice.engine.stop();
    await bob.engine.leave();

    expect(alice.engine.getServerViewRelay()).toBeNull();
    expect(bob.engine.getServerViewRelay()).toBeNull();
    // The snapshots that announce the closure are already published without it.
    expect(seen.filter(([status]) => status === 'closed')).not.toEqual([]);
    expect(seen.filter(([status]) => status === 'closed').every(([, there]) => !there)).toBe(true);

    // An engine the relay refuses had a client for a moment, and has none left.
    const refused = await room.open('Mallory', { intruder: { target: 'Nobody' } });
    await expect.poll(() => refused.engine.getState().connection.status).toBe('closed');
    expect(refused.engine.getServerViewRelay()).toBeNull();
  });

  it('lets through the connection state, the server view, its refusals and the retry request, and nothing else', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);

    const access = alice.engine.getServerViewRelay();

    expect(Object.keys(access ?? {}).sort()).toEqual([
      'getState',
      'onServerViewEvent',
      'onServerViewRefusal',
      'onServerViewSnapshot',
      'onState',
      'reconnectNow',
      'subscribeServerView',
      'unsubscribeServerView',
    ]);
    expect(Object.isFrozen(access)).toBe(true);
    expect(Object.getPrototypeOf(access)).toBe(Object.prototype);
    for (const name of ['sendEnvelope', 'requestBundle', 'addPrekeys', 'ackEnvelope', 'close']) {
      expect(access).not.toHaveProperty(name);
    }
    expect(access?.getState()).toMatchObject({ status: 'online' });
  });
});

describe('a server-view store on the engine', () => {
  it("gets its snapshot on the engine's own connection", async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const sockets = room.relay.socketCount();
    const view = serverViewOf(room, alice);

    view.start();
    await expect.poll(() => view.getState().status).toBe('ready');

    const { snapshot } = view.getState();
    expect(
      snapshot?.participants.map(({ pseudo, role, identityKey }) => [pseudo, role, identityKey]),
    ).toEqual([
      ['Alice', 'member', bytesToBase64Url(alice.engine.getLocalIdentityKey())],
      ['Bob', 'member', bytesToBase64Url(bob.engine.getLocalIdentityKey())],
    ]);
    expect(snapshot).toMatchObject({ envelopes: [], envelopeTotal: 0 });
    // No other socket was opened, and nobody registered or authenticated again.
    expect(room.relay.socketCount()).toBe(sockets);
    expect(frameCount(room, 'register')).toBe(2);
    expect(frameCount(room, 'auth')).toBe(0);
    expect(frameCount(room, 'serverview.subscribe')).toBe(1);
    // The conversation goes on beside the view, on that same connection.
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);
    expect(room.relay.socketCount()).toBe(sockets);
    view.stop();
  });

  it('gets the view back after a reconnection, without a second connection', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    const view = serverViewOf(room, alice);
    view.start();
    await expect.poll(() => view.getState().status).toBe('ready');
    const sockets = room.relay.socketCount();
    // Bob leaves and a message waits for him: the next snapshot will differ.
    await bob.engine.stop();
    await alice.engine.sendMessage('Bob', 'à ton retour');
    await settle(alice);

    room.relay.disconnect('Alice');
    await expect
      .poll(() => view.getState())
      .toMatchObject({ status: 'error', reason: 'relay-unreachable' });
    // The clock moves by the delay of the first retry only: moved further in
    // one step, it would also fire the handshake timeout of the new socket
    // before any of its frames is read, and open more sockets.
    const { connection } = alice.engine.getState();
    room.clock.advance(connection.status === 'reconnecting' ? connection.retryInMs : 0);
    await online(alice);
    await expect.poll(() => view.getState().status).toBe('ready');

    expect(view.getState().snapshot).toMatchObject({
      envelopeTotal: 1,
      envelopes: [{ sender: 'Alice', recipient: 'Bob' }],
    });
    // One socket for the reconnection, on which the client authenticated
    // once and asked for the view again by itself.
    expect(room.relay.socketCount()).toBe(sockets + 1);
    expect(frameCount(room, 'auth')).toBe(1);
    expect(frameCount(room, 'serverview.subscribe')).toBe(2);
    expect(alice.engine.getState().connection.status).toBe('online');
    view.stop();
  });

  it('waits without an error when the relay refuses a snapshot, then shows the one asked again', async () => {
    const room = createRoom();
    const alice = await room.open('Alice');
    await online(alice);
    const view = serverViewOf(room, alice);
    const statuses: string[] = [];
    view.subscribe(() => statuses.push(view.getState().status));
    // The refusal as the engine hands it out, beside the store's own listener.
    const waits: number[] = [];
    alice.engine.getServerViewRelay()?.onServerViewRefusal?.((retryAfterMs) => {
      waits.push(retryAfterMs);
    });

    room.relay.refuseNextSnapshot(30_000);
    view.start();
    await expect.poll(() => waits).toHaveLength(1);

    // Past the delay granted to a snapshot: a store that was not told of the
    // refusal would report `snapshot-timeout` here.
    room.clock.advance(SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    expect(view.getState()).toEqual({ status: 'loading', snapshot: null, journal: [] });
    expect(frameCount(room, 'serverview.subscribe')).toBe(1);

    // The relay client asks again by itself once the stated delay has passed.
    expect(waits[0]).toBeGreaterThanOrEqual(30_000);
    room.clock.advance((waits[0] ?? 0) - SERVER_VIEW_SNAPSHOT_TIMEOUT_MS);
    await expect.poll(() => view.getState().status).toBe('ready');

    expect(frameCount(room, 'serverview.subscribe')).toBe(2);
    expect(view.getState().snapshot?.participants.map(({ pseudo }) => pseudo)).toEqual(['Alice']);
    expect(statuses).not.toContain('error');
    view.stop();
  });
});
