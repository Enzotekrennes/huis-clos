/**
 * Fixtures shared by the integration tests of the conversation engine: a
 * room (manual clock and simulated relay), the tabs opened in it (a real
 * engine on an in-memory IndexedDB, with its own `sessionStorage`), and the
 * helpers that wait for an exchange to settle and read a conversation.
 *
 * Every tab gets wake-up signals the test fires by hand (`room.wake()`), and
 * no health check unless the test asks for the simulated relay's
 * (`healthCheck`): no HTTP request and no browser event is involved.
 *
 * A tab gets no lock manager unless the test hands it one, so nothing here
 * depends on what the runtime of the tests happens to provide. Test-only:
 * nothing here may be imported by application code.
 */
import { IDBFactory } from 'fake-indexeddb';
import { expect, vi } from 'vitest';

import {
  openKeystoreDatabase,
  type IdentityLockManager,
  type TabIdentity,
  type TabIdentityStorage,
} from '../../keystore/index.ts';
import type { RelayWakeSource } from '../../relay-client/index.ts';
import { ManualClock } from '../../relay-client/testing/fake-relay.ts';
import { createConversationEngine, type ConversationEngine } from '../engine.ts';
import type { ConversationEvent, ConversationMessage, ConversationState } from '../types.ts';
import { SimulatedRelay } from './simulated-relay.ts';

/** Room of every test. */
export const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/** WebSocket URL the engines are given; the simulated relay reads the room from it. */
export const RELAY_URL = `wss://relay.test/ws/${ROOM_ID}`;

/** One tab under test: its engine and everything that outlives a reload. */
export interface Tab {
  readonly identity: TabIdentity;
  readonly engine: ConversationEngine;
  /** IndexedDB of the tab's browser; reuse it to simulate a reload or a second tab. */
  readonly indexedDb: IDBFactory;
  /** `sessionStorage` of the tab. */
  readonly tabStorage: Map<string, string>;
  /** Events emitted by the engine so far. */
  readonly events: ConversationEvent[];
}

/** What a test may choose about a tab; everything defaults to a new browser. */
export interface TabOptions {
  /** Tab being reloaded: its IndexedDB and its `sessionStorage` are reused. */
  readonly reload?: Pick<Tab, 'indexedDb' | 'tabStorage'>;
  /**
   * IndexedDB of the browser the tab belongs to, to open a second tab of a
   * browser: tabs share IndexedDB, not `sessionStorage`.
   */
  readonly indexedDb?: IDBFactory;
  /** Clock of the tab's device; the room's clock by default. */
  readonly clock?: ManualClock;
  /**
   * Lock manager of the tab; `null`, the default, for none; `'browser'` to
   * leave the choice to the engine, which then takes `navigator.locks`.
   */
  readonly locks?: IdentityLockManager | null | 'browser';
  /** Makes the tab the intruder of the room, impersonating `target`. */
  readonly intruder?: { readonly target: string };
  /**
   * Gives the tab the health check of the simulated relay, which it then
   * asks after each failed connection. Off by default: a test that jumps
   * the clock over several attempts at once would otherwise also have to
   * let each check answer.
   */
  readonly healthCheck?: boolean;
}

/** Shared fixtures of one test. */
export interface Room {
  readonly clock: ManualClock;
  readonly relay: SimulatedRelay;
  /**
   * Fires a wake-up signal in every tab of the room, as the browser does
   * when a tab comes back to the foreground or the network comes back.
   */
  wake(): void;
  /**
   * Builds a tab without starting its engine.
   *
   * @param pseudo - Pseudo of the tab.
   * @param options - Storage, clock and lock manager of the tab.
   * @returns The tab, its engine idle.
   */
  create(pseudo: string, options?: TabOptions): Tab;
  /**
   * Builds a tab and starts its engine.
   *
   * @param pseudo - Pseudo of the tab.
   * @param options - Storage, clock and lock manager of the tab.
   * @returns The tab once `start()` has resolved.
   */
  open(pseudo: string, options?: TabOptions): Promise<Tab>;
}

/** Engines built by the current test, stopped after it. */
const builtEngines: ConversationEngine[] = [];

/**
 * Stops every engine the current test built, oldest first. Register it with
 * `afterEach` in each test file that uses `createRoom`.
 */
export async function stopBuiltEngines(): Promise<void> {
  for (const engine of builtEngines.splice(0)) {
    await engine.stop();
  }
}

/**
 * Adapts a map to the part of Web Storage the key store uses.
 *
 * @param entries - Backing map.
 * @returns The storage.
 */
export function mapStorage(entries: Map<string, string>): TabIdentityStorage {
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
  };
}

/**
 * Creates the relay and the clock of a test.
 *
 * @param maxParticipants - Capacity of the simulated room.
 * @returns The fixtures and the functions that build tabs on them.
 */
export function createRoom(maxParticipants?: number): Room {
  const clock = new ManualClock();
  const relay = new SimulatedRelay(() => clock.now(), maxParticipants);
  const wakeListeners = new Set<() => void>();
  const wakeSource: RelayWakeSource = (listener) => {
    wakeListeners.add(listener);
    return () => {
      wakeListeners.delete(listener);
    };
  };
  /**
   * Builds a tab and its idle engine.
   *
   * @param pseudo - Pseudo of the tab.
   * @param options - Storage, clock and lock manager of the tab.
   * @returns The tab.
   */
  function create(pseudo: string, options: TabOptions = {}): Tab {
    const identity = { roomId: ROOM_ID, pseudo };
    const indexedDb = options.reload?.indexedDb ?? options.indexedDb ?? new IDBFactory();
    const tabStorage = options.reload?.tabStorage ?? new Map<string, string>();
    const engine = createConversationEngine({
      identity,
      indexedDb,
      tabStorage: mapStorage(tabStorage),
      clock: options.clock ?? clock,
      relayUrl: RELAY_URL,
      createSocket: relay.createSocket,
      wakeSource,
      ...(options.healthCheck === true ? { fetchHealth: relay.fetchHealth } : {}),
      ...(options.locks === 'browser' ? {} : { locks: options.locks ?? null }),
      ...(options.intruder === undefined ? {} : { intruder: options.intruder }),
    });
    const events: ConversationEvent[] = [];
    engine.onEvent((event) => events.push(event));
    builtEngines.push(engine);
    return { identity, engine, indexedDb, tabStorage, events };
  }
  return {
    clock,
    relay,
    wake: () => {
      for (const listener of [...wakeListeners]) {
        listener();
      }
    },
    create,
    open: async (pseudo, options) => {
      const tab = create(pseudo, options);
      await tab.engine.start();
      return tab;
    },
  };
}

/**
 * Lets frames, key store transactions and queued operations run until
 * nothing moves any more. Frames travel in microtasks, IndexedDB in
 * macrotasks, so several rounds are needed for a full exchange.
 *
 * @param tabs - Tabs whose operation queues are awaited.
 */
export async function settle(...tabs: Tab[]): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    for (const tab of tabs) {
      await tab.engine.whenIdle();
    }
  }
}

/**
 * Waits for a tab to be online.
 *
 * @param tab - Tab to watch.
 */
export async function online(tab: Tab): Promise<void> {
  await vi.waitFor(() => {
    expect(tab.engine.getState().connection.status).toBe('online');
  });
}

/**
 * Returns the conversation of a tab with a correspondent.
 *
 * @param tab - Tab to read.
 * @param peer - Pseudo of the correspondent.
 * @returns The conversation state.
 * @throws {Error} When the tab has no such conversation.
 */
export function conversation(tab: Tab, peer: string): ConversationState {
  const state = tab.engine.getState().conversations[peer];
  if (state === undefined) {
    throw new Error(`${tab.identity.pseudo} has no conversation with ${peer}`);
  }
  return state;
}

/**
 * Summarizes a conversation as the interface would list it.
 *
 * @param tab - Tab to read.
 * @param peer - Pseudo of the correspondent.
 * @returns One line per entry: `> text` sent, `< text` received, or
 *   `! REASON` for a rejected envelope.
 */
export function lines(tab: Tab, peer: string): string[] {
  return conversation(tab, peer).messages.map((message) => {
    if (message.status === 'rejected') {
      return `! ${String(message.rejection)}`;
    }
    return `${message.direction === 'sent' ? '>' : '<'} ${String(message.text)}`;
  });
}

/**
 * Finds a message by text.
 *
 * @param tab - Tab to read.
 * @param peer - Pseudo of the correspondent.
 * @param text - Text of the message.
 * @returns The message.
 * @throws {Error} When no message has this text.
 */
export function messageWithText(tab: Tab, peer: string, text: string): ConversationMessage {
  const message = conversation(tab, peer).messages.find((candidate) => candidate.text === text);
  if (message === undefined) {
    throw new Error(`${tab.identity.pseudo} has no message "${text}" with ${peer}`);
  }
  return message;
}

/**
 * Returns the wire payload of a message.
 *
 * @param message - Sent or received message.
 * @returns The payload.
 * @throws {Error} When the message has none.
 */
export function payloadOf(message: ConversationMessage): string {
  if (message.trace.payload === null) {
    throw new Error(`Message ${message.id} has no payload`);
  }
  return message.trace.payload;
}

/**
 * Opens Alice and Bob in a room and waits for both to be online.
 *
 * @param room - Fixtures of the test.
 * @returns Both tabs.
 */
export async function openAliceAndBob(room: Room): Promise<{ alice: Tab; bob: Tab }> {
  const alice = await room.open('Alice');
  const bob = await room.open('Bob');
  await online(alice);
  await online(bob);
  await settle(alice, bob);
  return { alice, bob };
}

/**
 * Makes a tab reconnect after its connection dropped.
 *
 * @param room - Fixtures of the test.
 * @param tab - Tab to bring back.
 */
export async function reconnect(room: Room, tab: Tab): Promise<void> {
  await vi.waitFor(() => {
    expect(tab.engine.getState().connection.status).toBe('reconnecting');
  });
  room.clock.advance(60_000);
  await online(tab);
}

/**
 * Reads every raw record of a store, as a copy of the database would show it.
 *
 * @param indexedDb - IndexedDB of a tab.
 * @param storeName - Store to dump.
 * @returns The records.
 */
export async function dumpStore(indexedDb: IDBFactory, storeName: string): Promise<unknown[]> {
  const database = await openKeystoreDatabase({ factory: indexedDb });
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(storeName).objectStore(storeName).getAll();
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('Dump failed'));
      };
    });
  } finally {
    database.close();
  }
}
