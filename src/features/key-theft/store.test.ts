/**
 * Integration tests of the key-theft simulation: two real conversation
 * engines (Alice and Bob) with the real protocol, the real key store on an
 * in-memory IndexedDB and the real relay client talking to the simulated
 * relay. The store copies the real session state of the victim (Alice, unless
 * a test says otherwise) and the attacker really tries every message of that
 * conversation.
 *
 * The last group uses a source made by hand, for what the two real engines
 * do not get into here: entries the engine never lists, a session erased or
 * withheld while the engine stays open, and the other reasons an engine
 * closes for.
 */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  deserializeState,
  encrypt,
  initInitiator,
  serializeState,
  type RatchetState,
} from '../../protocol/double-ratchet/index.ts';
import {
  asSymmetricKey,
  bytesToHex,
  generateX25519KeyPair,
  SYMMETRIC_KEY_LENGTH,
  systemRandomSource,
} from '../../protocol/primitives/index.ts';
import {
  createConversationEngine,
  encodePayload,
  encodePlaintext,
  localOpeningWins,
  type ConversationEngine,
  type ConversationEngineState,
  type ConversationMessage,
  type ConversationState,
  type EngineCloseReason,
  type EngineConnection,
} from '../conversation/index.ts';
import { SimulatedRelay } from '../conversation/testing/simulated-relay.ts';
import { openKeystoreDatabase, type TabIdentityStorage } from '../keystore/index.ts';
import { ManualClock } from '../relay-client/testing/fake-relay.ts';
import {
  KeyTheftStore,
  type KeyTheftMessage,
  type KeyTheftSource,
  type KeyTheftState,
} from './index.ts';

/** One second of the manual clock, in milliseconds. */
const SECOND_MS = 1_000;

/**
 * Time after which a tab whose connection dropped has tried to reconnect:
 * twice the longest delay the relay client leaves between two attempts (30 s).
 */
const RECONNECTION_WAIT_MS = 60 * SECOND_MS;

/**
 * Time allowed for one test, in milliseconds. A scenario exchanges up to
 * twenty messages between two real engines, each followed by several rounds
 * of waiting: the longest takes about four seconds on an idle machine, which
 * leaves no margin under the default five seconds when the machine is busy.
 */
const SCENARIO_TIMEOUT_MS = 30_000;

vi.setConfig({ testTimeout: SCENARIO_TIMEOUT_MS });

/** Room of every test. */
const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/**
 * Pseudos that the shared pattern accepts and that are also names of
 * properties every plain object inherits. Indexing a plain record with one of
 * them reads a function or the prototype instead of `undefined`, and
 * assigning to `__proto__` adds no entry.
 */
const INHERITED_NAMES = [
  'constructor',
  'toString',
  '__proto__',
  'hasOwnProperty',
  'valueOf',
] as const;

/** One tab under test: its engine and everything that outlives a reload. */
interface Tab {
  readonly pseudo: string;
  /** Pseudo of the one tab this tab talks to. */
  readonly correspondent: string;
  readonly engine: ConversationEngine;
  /** IndexedDB of the tab's browser; reuse it to simulate a reload. */
  readonly indexedDb: IDBFactory;
  /** `sessionStorage` of the tab. */
  readonly tabStorage: Map<string, string>;
}

/** Shared fixtures of one test. */
interface Room {
  readonly clock: ManualClock;
  readonly relay: SimulatedRelay;
  /**
   * Opens a tab, starts its engine and waits for it to be online.
   *
   * @param pseudo - Pseudo of the tab.
   * @param correspondent - Pseudo of the tab it will talk to.
   * @param reuse - Tab whose browser storage is reused, to simulate a reload.
   * @returns The started tab.
   */
  open(
    pseudo: string,
    correspondent: string,
    reuse?: Pick<Tab, 'indexedDb' | 'tabStorage'>,
  ): Promise<Tab>;
}

/** Engines started by the current test, stopped after it. */
const startedEngines: ConversationEngine[] = [];

afterEach(async () => {
  for (const engine of startedEngines.splice(0)) {
    await engine.stop();
  }
});

/**
 * Adapts a map to the part of Web Storage the key store uses.
 *
 * @param entries - Backing map.
 * @returns The storage.
 */
function mapStorage(entries: Map<string, string>): TabIdentityStorage {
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
 * @returns The fixtures and a function that opens tabs on them.
 */
function createRoom(): Room {
  const clock = new ManualClock();
  const relay = new SimulatedRelay(() => clock.now());
  return {
    clock,
    relay,
    open: async (pseudo, correspondent, reuse) => {
      const indexedDb = reuse?.indexedDb ?? new IDBFactory();
      const tabStorage = reuse?.tabStorage ?? new Map<string, string>();
      const engine = createConversationEngine({
        identity: { roomId: ROOM_ID, pseudo },
        indexedDb,
        tabStorage: mapStorage(tabStorage),
        clock,
        relayUrl: `wss://relay.test/ws/${ROOM_ID}`,
        createSocket: relay.createSocket,
      });
      startedEngines.push(engine);
      await engine.start();
      await vi.waitFor(() => {
        expect(engine.getState().connection.status).toBe('online');
      });
      return { pseudo, correspondent, engine, indexedDb, tabStorage };
    },
  };
}

/**
 * Lets frames, key store transactions and queued operations run until
 * nothing moves any more.
 *
 * @param tabs - Tabs whose operation queues are awaited.
 */
async function settle(...tabs: Tab[]): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    for (const tab of tabs) {
      await tab.engine.whenIdle();
    }
  }
}

/** Alice, her correspondent, and the helpers of a test conversation. */
interface Conversation {
  readonly room: Room;
  readonly alice: Tab;
  /** The tab Alice talks to: Bob, unless the test gave it another pseudo. */
  readonly bob: Tab;
  /**
   * Has a tab send a text to the other one, one second after the previous
   * step, and waits for the exchange to settle.
   *
   * @param from - Sending tab.
   * @param text - Text of the message.
   * @returns The identifier of the message on the sender's side.
   */
  readonly say: (from: Tab, text: string) => Promise<string>;
}

/**
 * Opens Alice and her correspondent in a fresh room.
 *
 * @param peerPseudo - Pseudo of the correspondent.
 * @returns The tabs and a function that sends a message between them.
 */
async function openConversation(peerPseudo = 'Bob'): Promise<Conversation> {
  const room = createRoom();
  const alice = await room.open('Alice', peerPseudo);
  const bob = await room.open(peerPseudo, 'Alice');
  await settle(alice, bob);
  return {
    room,
    alice,
    bob,
    say: async (from, text) => {
      // Both tabs stay within the frame budget of the relay client.
      room.clock.advance(SECOND_MS);
      const id = await from.engine.sendMessage(from.correspondent, text);
      await settle(alice, bob);
      return id;
    },
  };
}

/**
 * Exchanges ten messages, five each way, alternating.
 *
 * @param conversation - Conversation to fill.
 */
async function exchangeTenMessages(conversation: Conversation): Promise<void> {
  const { alice, bob, say } = conversation;
  for (let turn = 1; turn <= 5; turn += 1) {
    await say(alice, `alice ${String(turn)}`);
    await say(bob, `bob ${String(turn)}`);
  }
}

/**
 * Builds the simulation of a tab, on the clock of the room.
 *
 * @param room - Fixtures of the test.
 * @param tab - Victim.
 * @returns The store.
 */
function theftStoreOf(room: Room, tab: Tab): KeyTheftStore {
  return new KeyTheftStore(tab.engine, { now: () => room.clock.now() });
}

/** The engine of a tab as a store reads it, with a count of what the store holds on it. */
interface ObservedSource {
  /** Source to build the store on. */
  readonly source: KeyTheftSource;
  /** Number of subscriptions to the engine taken through `source` and not removed yet. */
  readonly activeSubscriptions: () => number;
}

/**
 * Wraps the engine of a tab to count the subscriptions a store keeps on it.
 *
 * @param engine - Engine of the victim.
 * @returns The source to give to the store, and the counter.
 */
function observeSubscriptions(engine: ConversationEngine): ObservedSource {
  let active = 0;
  return {
    source: {
      getState: () => engine.getState(),
      subscribe: (listener) => {
        const unsubscribe = engine.subscribe(listener);
        let subscribed = true;
        active += 1;
        return () => {
          if (subscribed) {
            subscribed = false;
            active -= 1;
          }
          unsubscribe();
        };
      },
      getSerializedSessionState: (peer) => engine.getSerializedSessionState(peer),
      getSessionAssociatedData: (peer) => engine.getSessionAssociatedData(peer),
    },
    activeSubscriptions: () => active,
  };
}

/**
 * Returns the state of a simulation in progress.
 *
 * @param store - Store to read.
 * @returns The `stolen` state.
 * @throws {Error} When the store is idle.
 */
function stolen(store: KeyTheftStore): Extract<KeyTheftState, { status: 'stolen' }> {
  const state = store.getState();
  if (state.status !== 'stolen') {
    throw new Error('No theft is being simulated.');
  }
  return state;
}

/**
 * Returns what the engine of a tab shows of the conversation with its
 * correspondent. Only an own entry of the record counts: a pseudo may be the
 * name of a property that every object inherits.
 *
 * @param tab - Tab to read.
 * @returns The conversation, or `undefined` when the engine lists none.
 */
function conversationOf(tab: Tab): ConversationState | undefined {
  const { conversations } = tab.engine.getState();
  return Object.hasOwn(conversations, tab.correspondent)
    ? conversations[tab.correspondent]
    : undefined;
}

/**
 * Returns the messages of the victim's conversation with its correspondent.
 *
 * @param tab - Victim: Alice in most tests.
 * @returns The messages, in conversation order.
 */
function messagesOf(tab: Tab): readonly ConversationMessage[] {
  return conversationOf(tab)?.messages ?? [];
}

/**
 * Words the verdict of one message.
 *
 * @param entry - Entry of the simulation.
 * @returns `read "<text recovered>"`, the reason the attacker failed, or
 *   `not evaluated (<reason>)` when the store gives no verdict.
 */
function verdictLine(entry: KeyTheftMessage): string {
  const { verdict } = entry;
  if (verdict.status === 'readable') {
    return `read "${verdict.text}"`;
  }
  return verdict.status === 'unreadable' ? verdict.reason : `not evaluated (${verdict.reason})`;
}

/**
 * Summarizes the simulation next to the real conversation.
 *
 * @param tab - Victim.
 * @param store - Its simulation.
 * @returns One line per message, in conversation order: the real text (`null`
 *   for a rejected envelope), then its verdict as `verdictLine` words it.
 * @throws {Error} When the simulation and the conversation do not list the
 *   same messages in the same order.
 */
function verdicts(tab: Tab, store: KeyTheftStore): string[] {
  const real = messagesOf(tab);
  const simulated = stolen(store).messages;
  if (
    simulated.length !== real.length ||
    simulated.some(
      (entry, index) => entry.id !== real[index]?.id || entry.direction !== real[index].direction,
    )
  ) {
    throw new Error('The simulation does not follow the conversation.');
  }
  return simulated.map((entry, index) => {
    const arrow = entry.direction === 'sent' ? '>' : '<';
    return `${arrow} ${String(real[index]?.text)}: ${verdictLine(entry)}`;
  });
}

/**
 * Finds the simulation entry of a message by its real text.
 *
 * @param tab - Victim.
 * @param store - Its simulation.
 * @param text - Real text of the message.
 * @returns The entry.
 * @throws {Error} When no message has this text.
 */
function entryWithText(tab: Tab, store: KeyTheftStore, text: string): KeyTheftMessage {
  const index = messagesOf(tab).findIndex((message) => message.text === text);
  const entry = stolen(store).messages[index];
  if (entry === undefined) {
    throw new Error(`No message "${text}" in the simulation.`);
  }
  return entry;
}

/**
 * Reads every raw record of the key store of a tab.
 *
 * @param indexedDb - IndexedDB of the tab.
 * @returns The records of every store, as JSON text; byte fields are decoded
 *   as text, so a serialized session state stored as bytes is searchable.
 */
async function dumpKeystore(indexedDb: IDBFactory): Promise<string> {
  const database = await openKeystoreDatabase({ factory: indexedDb });
  try {
    const stores = ['identity', 'sessions', 'messages'];
    const records = await Promise.all(
      stores.map(
        (storeName) =>
          new Promise<unknown[]>((resolve, reject) => {
            const request = database.transaction(storeName).objectStore(storeName).getAll();
            request.onsuccess = () => {
              resolve(request.result);
            };
            request.onerror = () => {
              reject(request.error ?? new Error('Dump failed'));
            };
          }),
      ),
    );
    return JSON.stringify(records, (_name, value: unknown) =>
      ArrayBuffer.isView(value) ? new TextDecoder().decode(value) : value,
    );
  } finally {
    database.close();
  }
}

describe('stealing a session state', () => {
  it('reads none of the ten messages exchanged before the theft', async () => {
    const conversation = await openConversation();
    const { room, alice } = conversation;
    await exchangeTenMessages(conversation);
    room.clock.advance(5 * SECOND_MS);
    const store = theftStoreOf(room, alice);

    expect(store.steal('Bob')).toEqual({ ok: true });

    const state = stolen(store);
    expect(state.peer).toBe('Bob');
    expect(state.stolenAt).toBe(room.clock.now());
    expect(state.stolenSessionState).toBe(alice.engine.getSerializedSessionState('Bob'));
    expect(verdicts(alice, store)).toEqual([
      '> alice 1: CHAIN_CLOSED_BEFORE_THEFT',
      '< bob 1: CHAIN_CLOSED_BEFORE_THEFT',
      '> alice 2: CHAIN_CLOSED_BEFORE_THEFT',
      '< bob 2: CHAIN_CLOSED_BEFORE_THEFT',
      '> alice 3: CHAIN_CLOSED_BEFORE_THEFT',
      '< bob 3: CHAIN_CLOSED_BEFORE_THEFT',
      '> alice 4: CHAIN_CLOSED_BEFORE_THEFT',
      '< bob 4: CHAIN_CLOSED_BEFORE_THEFT',
      '> alice 5: CHAIN_CLOSED_BEFORE_THEFT',
      // Bob's current chain is in the stolen state, already past this message.
      '< bob 5: MESSAGE_KEY_ERASED',
    ]);
    expect(state.messages.every((entry) => entry.period === 'before-theft')).toBe(true);
    expect(state.counts).toEqual({
      total: 10,
      readable: 0,
      unreadable: 10,
      notEvaluated: 0,
      beforeTheft: { readable: 0, unreadable: 10, notEvaluated: 0 },
      afterTheft: { readable: 0, unreadable: 0, notEvaluated: 0 },
    });
    expect(state.recovery).toEqual({ victimMessageId: null, peerMessageId: null });
  });

  it('reads what follows until each side renews its ratchet key, and nothing afterwards', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await exchangeTenMessages(conversation);
    const store = theftStoreOf(room, alice);
    const notifications = vi.fn();
    store.subscribe(notifications);
    store.steal('Bob');
    const past = verdicts(alice, store);
    expect(notifications).toHaveBeenCalledTimes(1);

    // The victim goes on without an answer: same sending chain as at the theft.
    await say(alice, 'alice 6');
    await say(alice, 'alice 7');
    expect(verdicts(alice, store).slice(10)).toEqual([
      '> alice 6: read "alice 6"',
      '> alice 7: read "alice 7"',
    ]);
    expect(stolen(store).recovery).toEqual({ victimMessageId: null, peerMessageId: null });

    // Bob answers under a new ratchet key, derived against the stolen one:
    // still readable. Receiving it makes Alice renew her own ratchet key.
    await say(bob, 'bob 6');
    expect(verdicts(alice, store).at(-1)).toBe('< bob 6: read "bob 6"');

    // Alice writes under her new ratchet key, and the network holds the message.
    alice.engine.setCapriciousNetwork(true);
    const renewedId = await say(alice, 'alice 8');
    expect(verdicts(alice, store).at(-1)).toBe('> alice 8: RATCHET_KEY_AFTER_THEFT');
    expect(stolen(store).recovery).toEqual({ victimMessageId: renewedId, peerMessageId: null });

    // Bob has not received it: what he sends in the meantime is still readable.
    await say(bob, 'bob 7');
    expect(verdicts(alice, store).at(-1)).toBe('< bob 7: read "bob 7"');
    expect(stolen(store).recovery.peerMessageId).toBeNull();

    // Bob receives Alice's message under her new key and renews his own:
    // from now on nothing is readable, in either direction.
    alice.engine.releaseHeldEnvelope(renewedId);
    alice.engine.setCapriciousNetwork(false);
    await settle(alice, bob);
    await say(bob, 'bob 8');
    await say(alice, 'alice 9');
    await say(bob, 'bob 9');
    await say(alice, 'alice 10');

    expect(verdicts(alice, store)).toEqual([
      ...past,
      '> alice 6: read "alice 6"',
      '> alice 7: read "alice 7"',
      '< bob 6: read "bob 6"',
      '> alice 8: RATCHET_KEY_AFTER_THEFT',
      '< bob 7: read "bob 7"',
      '< bob 8: RATCHET_KEY_AFTER_THEFT',
      '> alice 9: RATCHET_KEY_AFTER_THEFT',
      '< bob 9: RATCHET_KEY_AFTER_THEFT',
      '> alice 10: RATCHET_KEY_AFTER_THEFT',
    ]);
    const state = stolen(store);
    expect(state.recovery).toEqual({
      victimMessageId: renewedId,
      peerMessageId: messagesOf(alice).find((message) => message.text === 'bob 8')?.id,
    });
    expect(state.counts).toEqual({
      total: 19,
      readable: 4,
      unreadable: 15,
      notEvaluated: 0,
      beforeTheft: { readable: 0, unreadable: 10, notEvaluated: 0 },
      afterTheft: { readable: 4, unreadable: 5, notEvaluated: 0 },
    });
    // What the attacker recovered is what was really written, sending time included.
    for (const [index, entry] of state.messages.entries()) {
      const real = messagesOf(alice)[index];
      if (entry.verdict.status === 'readable') {
        expect(entry.verdict).toEqual({
          status: 'readable',
          text: real?.text,
          sentAt: real?.timestamp,
        });
      }
    }
    // The real conversation was never disturbed: Bob received everything.
    const onBobSide = messagesOf(bob);
    expect(onBobSide.map((message) => message.status)).not.toContain('rejected');
    expect(onBobSide.map((message) => message.text).sort()).toEqual(
      messagesOf(alice)
        .map((message) => message.text)
        .sort(),
    );
  });

  it('draws the exact reading boundary of the reference conversation', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    const release = async (tab: Tab, messageId: string): Promise<void> => {
      tab.engine.releaseHeldEnvelope(messageId);
      await settle(alice, bob);
    };

    // a1, a2 and b1 are exchanged; a3 and b2 are still in transit when
    // Alice's state is copied.
    await say(alice, 'a1');
    await say(alice, 'a2');
    await say(bob, 'b1');
    alice.engine.setCapriciousNetwork(true);
    bob.engine.setCapriciousNetwork(true);
    const a3 = await say(alice, 'a3');
    const b2 = await say(bob, 'b2');
    const store = theftStoreOf(room, alice);
    expect(store.steal('Bob')).toEqual({ ok: true });

    const a4 = await say(alice, 'a4'); // same sending chain as at the theft
    await release(bob, b2);
    await release(alice, a3); // Bob sees Alice's current ratchet key and renews his own
    await release(alice, a4);
    const b3 = await say(bob, 'b3'); // first message under Bob's new key
    await release(bob, b3); // Alice renews her ratchet key: the attacker cannot follow
    const a5 = await say(alice, 'a5'); // first message under Alice's new key, held
    const b4 = await say(bob, 'b4'); // Bob has not received a5 yet: still his previous chain
    await release(alice, a5); // Bob renews his ratchet key against Alice's new one
    await release(bob, b4);
    const b5 = await say(bob, 'b5');
    await release(bob, b5);
    await say(alice, 'a6');

    expect(verdicts(alice, store)).toEqual([
      '> a1: CHAIN_CLOSED_BEFORE_THEFT', // sent under Alice's previous ratchet key
      '> a2: CHAIN_CLOSED_BEFORE_THEFT',
      '< b1: MESSAGE_KEY_ERASED', // already decrypted by Alice
      '> a3: MESSAGE_KEY_ERASED', // sent before the theft, current chain
      '< b2: read "b2"', // in transit to Alice: its key is still derivable
      '> a4: read "a4"', // Alice's sending chain at the theft
      '< b3: read "b3"', // Bob's new chain, derived from the stolen ratchet private key
      '> a5: RATCHET_KEY_AFTER_THEFT', // Alice's new ratchet key
      '< b4: read "b4"', // sent after a5 but before Bob received it
      '< b5: RATCHET_KEY_AFTER_THEFT', // Bob's next ratchet key
      '> a6: RATCHET_KEY_AFTER_THEFT',
    ]);
    const state = stolen(store);
    // What Alice's tab listed when the state was copied is the past; b2 only
    // reached her afterwards.
    expect(
      state.messages.filter((entry) => entry.period === 'before-theft').map((entry) => entry.id),
    ).toEqual(['a1', 'a2', 'b1', 'a3'].map((text) => entryWithText(alice, store, text).id));
    expect(state.recovery).toEqual({
      victimMessageId: a5,
      peerMessageId: entryWithText(alice, store, 'b5').id,
    });
    expect(state.counts).toEqual({
      total: 11,
      readable: 4,
      unreadable: 7,
      notEvaluated: 0,
      beforeTheft: { readable: 0, unreadable: 4, notEvaluated: 0 },
      afterTheft: { readable: 4, unreadable: 3, notEvaluated: 0 },
    });
  });

  it('explains each verdict with the trace of the attempt', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await exchangeTenMessages(conversation);
    const store = theftStoreOf(room, alice);
    store.steal('Bob');
    await say(alice, 'alice 6');
    await say(bob, 'bob 6');
    await say(alice, 'alice 7');

    const kinds = (text: string): string[] | undefined =>
      entryWithText(alice, store, text).trace?.steps.map((step) => step.step);
    expect(kinds('alice 5')).toEqual(['header', 'stolen-sending-chain', 'attacker-outcome']);
    expect(kinds('bob 5')).toEqual(['header', 'victim-copy-decrypt', 'attacker-outcome']);
    expect(kinds('alice 6')).toEqual([
      'header',
      'stolen-sending-chain',
      'chain-advance',
      'cipher-keys',
      'ciphertext',
      'attacker-outcome',
    ]);
    expect(kinds('bob 6')).toEqual(['header', 'victim-copy-decrypt', 'attacker-outcome']);
    expect(entryWithText(alice, store, 'alice 7').trace?.steps.at(-1)).toEqual({
      step: 'attacker-outcome',
      read: false,
      reason: 'RATCHET_KEY_AFTER_THEFT',
    });
    // The attempt on "alice 6" starts from the sending chain key found in the copy.
    const stolenState = deserializeState(stolen(store).stolenSessionState);
    expect(entryWithText(alice, store, 'alice 6').trace?.steps[2]).toMatchObject({
      step: 'chain-advance',
      chain: 'sending',
      messageNumber: stolenState.sendingMessageNumber,
    });
  });

  it('reads messages received out of order after the theft', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    await say(alice, 'ça va ?');
    const store = theftStoreOf(room, alice);
    store.steal('Bob');

    bob.engine.setCapriciousNetwork(true);
    const ids = [await say(bob, 'un'), await say(bob, 'deux'), await say(bob, 'trois')];
    for (const index of [2, 0, 1]) {
      bob.engine.releaseHeldEnvelope(ids[index] ?? '');
      await settle(alice, bob);
      expect(stolen(store).counts.afterTheft).toEqual({
        readable: stolen(store).messages.length - 3,
        unreadable: 0,
        notEvaluated: 0,
      });
    }

    expect(verdicts(alice, store)).toEqual([
      '> bonjour: CHAIN_CLOSED_BEFORE_THEFT',
      '< salut: MESSAGE_KEY_ERASED',
      '> ça va ?: MESSAGE_KEY_ERASED',
      '< un: read "un"',
      '< deux: read "deux"',
      '< trois: read "trois"',
    ]);
  });

  it('sets a rejected envelope apart instead of counting it as unreadable', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const store = theftStoreOf(room, alice);
    store.steal('Bob');
    await say(bob, 'lu puis rejoué');
    expect(verdicts(alice, store).at(-1)).toBe('< lu puis rejoué: read "lu puis rejoué"');

    // The relay delivers a second time the envelope the attacker has just
    // read: Alice's engine rejects the duplicate and keeps none of its bytes.
    room.relay.inject('Bob', 'Alice', messagesOf(alice).at(-1)?.trace.payload ?? '');
    await settle(alice, bob);

    expect(messagesOf(alice).at(-1)).toMatchObject({
      status: 'rejected',
      rejection: 'DUPLICATE_MESSAGE',
    });
    // No decryption was attempted on that entry: it is neither readable nor
    // unreadable, and says nothing about what the attacker can do.
    expect(stolen(store).messages.at(-1)).toMatchObject({
      direction: 'received',
      period: 'after-theft',
      verdict: { status: 'not-evaluated', reason: 'NO_PAYLOAD' },
      trace: null,
    });
    expect(verdicts(alice, store)).toEqual([
      '> bonjour: CHAIN_CLOSED_BEFORE_THEFT',
      '< salut: MESSAGE_KEY_ERASED',
      '< lu puis rejoué: read "lu puis rejoué"',
      '< null: not evaluated (NO_PAYLOAD)',
    ]);
    expect(stolen(store).counts).toEqual({
      total: 4,
      readable: 1,
      unreadable: 2,
      notEvaluated: 1,
      beforeTheft: { readable: 0, unreadable: 2, notEvaluated: 0 },
      afterTheft: { readable: 1, unreadable: 0, notEvaluated: 1 },
    });
    expect(stolen(store).recovery).toEqual({ victimMessageId: null, peerMessageId: null });
  });
});

describe('refusal and reset', () => {
  it('refuses, with a typed reason, to steal a session that does not exist', async () => {
    const { room, alice } = await openConversation();
    const store = theftStoreOf(room, alice);
    const notifications = vi.fn();
    store.subscribe(notifications);

    expect(store.getState()).toEqual({ status: 'idle' });
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
    expect(store.steal('Nobody')).toEqual({ ok: false, reason: 'NO_SESSION' });
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(notifications).not.toHaveBeenCalled();
  });

  it('keeps the simulation in progress when a later theft is refused', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    const store = theftStoreOf(room, alice);
    store.steal('Bob');
    const before = store.getState();

    expect(store.steal('Carol')).toEqual({ ok: false, reason: 'NO_SESSION' });

    expect(store.getState()).toBe(before);
    await say(bob, 'salut');
    expect(verdicts(alice, store).at(-1)).toBe('< salut: read "salut"');
  });

  it('forgets everything on reset and can steal again', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const store = theftStoreOf(room, alice);
    const notifications = vi.fn();
    const unsubscribe = store.subscribe(notifications);
    store.steal('Bob');
    await say(alice, 'lisible');
    expect(verdicts(alice, store).at(-1)).toBe('> lisible: read "lisible"');
    const stolenState = store.getState();
    notifications.mockClear();

    store.reset();

    expect(store.getState()).toEqual({ status: 'idle' });
    expect(notifications).toHaveBeenCalledTimes(1);
    // An idle store no longer follows the conversation.
    await say(alice, 'après la remise à zéro');
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(notifications).toHaveBeenCalledTimes(1);
    store.reset();
    expect(notifications).toHaveBeenCalledTimes(1);
    // The published state of the ended simulation was not altered.
    expect(stolenState).toMatchObject({ status: 'stolen', counts: { total: 3, readable: 1 } });

    // A new theft copies the state as it is now: what was readable is the past.
    room.clock.advance(SECOND_MS);
    expect(store.steal('Bob')).toEqual({ ok: true });
    expect(stolen(store).stolenAt).toBe(room.clock.now());
    expect(stolen(store).counts).toMatchObject({ total: 4, readable: 0, unreadable: 4 });
    await say(alice, 'de nouveau lisible');
    expect(verdicts(alice, store).at(-1)).toBe('> de nouveau lisible: read "de nouveau lisible"');

    unsubscribe();
    notifications.mockClear();
    await say(alice, 'sans abonné');
    expect(notifications).not.toHaveBeenCalled();
    expect(stolen(store).counts.total).toBe(6);
  });

  it('replaces the theft in progress when the state is stolen again', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const observed = observeSubscriptions(alice.engine);
    const store = new KeyTheftStore(observed.source, { now: () => room.clock.now() });
    store.steal('Bob');
    await say(alice, 'entre les deux vols');
    const first = stolen(store);
    expect(first.messages.at(-1)).toMatchObject({
      period: 'after-theft',
      verdict: { status: 'readable', text: 'entre les deux vols' },
    });
    const notifications = vi.fn();
    store.subscribe(notifications);

    room.clock.advance(SECOND_MS);
    expect(store.steal('Bob')).toEqual({ ok: true });

    // One new state, built from the session as it is now.
    const second = stolen(store);
    expect(notifications).toHaveBeenCalledTimes(1);
    expect(observed.activeSubscriptions()).toBe(1);
    expect(second.stolenAt).toBe(room.clock.now());
    expect(second.stolenAt).toBeGreaterThan(first.stolenAt);
    expect(second.stolenSessionState).toBe(alice.engine.getSerializedSessionState('Bob'));
    expect(second.stolenSessionState).not.toBe(first.stolenSessionState);
    // What the first copy could read is now a message whose key was erased
    // before the theft.
    expect(verdicts(alice, store)).toEqual([
      '> bonjour: CHAIN_CLOSED_BEFORE_THEFT',
      '< salut: MESSAGE_KEY_ERASED',
      '> entre les deux vols: MESSAGE_KEY_ERASED',
    ]);
    expect(second.messages.map((entry) => entry.period)).toEqual([
      'before-theft',
      'before-theft',
      'before-theft',
    ]);
    expect(second.counts).toMatchObject({ total: 3, readable: 0, unreadable: 3 });
    // The state of the replaced theft was not altered.
    expect(first.messages.at(-1)?.verdict.status).toBe('readable');
    expect(first.counts).toMatchObject({ total: 3, readable: 1, unreadable: 2 });

    // The second copy is followed like the first one was, by one subscription.
    await say(alice, 'après le second vol');
    expect(verdicts(alice, store).at(-1)).toBe('> après le second vol: read "après le second vol"');
    expect(notifications).toHaveBeenCalledTimes(2);
    expect(observed.activeSubscriptions()).toBe(1);

    store.reset();
    expect(observed.activeSubscriptions()).toBe(0);
  });

  it('publishes a new immutable state only when a verdict was added', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const store = theftStoreOf(room, alice);
    store.steal('Bob');
    const first = stolen(store);
    const notifications = vi.fn();
    store.subscribe(notifications);

    // The engine publishes a new snapshot without any new message.
    alice.engine.setCapriciousNetwork(true);
    alice.engine.setCapriciousNetwork(false);
    await settle(alice, bob);
    expect(store.getState()).toBe(first);
    expect(notifications).not.toHaveBeenCalled();

    await say(alice, 'suite');
    const second = stolen(store);
    expect(second).not.toBe(first);
    expect(first.messages).toHaveLength(2);
    expect(second.messages).toHaveLength(3);
    // Verdicts already given are the same objects.
    expect(second.messages.slice(0, 2)).toEqual(first.messages);
    expect(second.messages[0]).toBe(first.messages[0]);
  });
});

describe('what the simulation leaves untouched', () => {
  it('never modifies the real session, the key store or the relay', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await exchangeTenMessages(conversation);
    bob.engine.setCapriciousNetwork(true);
    await say(bob, 'en transit');
    const sessionBefore = alice.engine.getSerializedSessionState('Bob');
    const keystoreBefore = await dumpKeystore(alice.indexedDb);
    const rootKeyAtTheft = bytesToHex(deserializeState(sessionBefore ?? '').rootKey);
    // The engine legitimately stores the current session state.
    expect(keystoreBefore).toContain(rootKeyAtTheft);
    const tabStorageBefore = [...alice.tabStorage];
    const envelopesBefore = room.relay.storedEnvelopeCount();
    const store = theftStoreOf(room, alice);

    store.steal('Bob');

    expect(stolen(store).messages).toHaveLength(10);
    expect(alice.engine.getSerializedSessionState('Bob')).toBe(sessionBefore);
    expect(await dumpKeystore(alice.indexedDb)).toBe(keystoreBefore);
    expect([...alice.tabStorage]).toEqual(tabStorageBefore);
    expect(room.relay.storedEnvelopeCount()).toBe(envelopesBefore);

    // The real session goes on exactly as it would have without the copy.
    bob.engine.setCapriciousNetwork(false);
    await settle(alice, bob);
    await say(alice, 'suite');
    await say(bob, 'fin');
    expect(messagesOf(alice).map((message) => message.status)).not.toContain('rejected');
    expect(
      messagesOf(alice)
        .slice(-3)
        .map((message) => message.text),
    ).toEqual(['en transit', 'suite', 'fin']);
    // Alice still sends under the ratchet key she had at the theft, and Bob
    // derives his next chain against it: all three are within reach.
    expect(verdicts(alice, store).slice(-3)).toEqual([
      '< en transit: read "en transit"',
      '> suite: read "suite"',
      '< fin: read "fin"',
    ]);
    // The session has moved on; the copy the simulation still holds is
    // nowhere in the key store, which only holds what the engine writes.
    expect(stolen(store).stolenSessionState).toBe(sessionBefore);
    expect(alice.engine.getSerializedSessionState('Bob')).not.toBe(sessionBefore);
    expect(await dumpKeystore(alice.indexedDb)).not.toContain(rootKeyAtTheft);
    // The relay saw the three real messages and nothing else.
    expect(room.relay.storedEnvelopeCount()).toBe(envelopesBefore + 3);
  });

  it('disappears with the tab on a reload', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await exchangeTenMessages(conversation);
    const store = theftStoreOf(room, alice);
    store.steal('Bob');
    await say(alice, 'lisible avant le rechargement');
    expect(stolen(store).counts.readable).toBe(1);

    await alice.engine.stop();
    const aliceAgain = await room.open('Alice', 'Bob', alice);
    await settle(aliceAgain, bob);
    const storeAgain = theftStoreOf(room, aliceAgain);

    // The simulation ended with the engine it was reading, and nothing of it
    // came back with the tab.
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(storeAgain.getState()).toEqual({ status: 'idle' });
    expect(messagesOf(aliceAgain)).toHaveLength(11);
    // The conversation goes on, and a new theft starts from the current state.
    room.clock.advance(SECOND_MS);
    await aliceAgain.engine.sendMessage('Bob', 'après le rechargement');
    await settle(aliceAgain, bob);
    expect(storeAgain.steal('Bob')).toEqual({ ok: true });
    expect(stolen(storeAgain).counts).toMatchObject({ total: 12, readable: 0, unreadable: 12 });
    room.clock.advance(SECOND_MS);
    await aliceAgain.engine.sendMessage('Bob', 'de nouveau lisible');
    await settle(aliceAgain, bob);
    expect(verdicts(aliceAgain, storeAgain).at(-1)).toBe(
      '> de nouveau lisible: read "de nouveau lisible"',
    );
  });
});

describe('the end of the simulation with the engine', () => {
  it('returns to idle and drops the copy when the victim leaves the room', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const observed = observeSubscriptions(alice.engine);
    const store = new KeyTheftStore(observed.source, { now: () => room.clock.now() });
    store.steal('Bob');
    const rootKeyAtTheft = bytesToHex(deserializeState(stolen(store).stolenSessionState).rootKey);
    expect(JSON.stringify(store.getState())).toContain(rootKeyAtTheft);
    expect(observed.activeSubscriptions()).toBe(1);
    const notifications = vi.fn();
    store.subscribe(notifications);

    await alice.engine.leave();

    expect(alice.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'left' },
    });
    // The session was erased from the key store: its copy does not outlive it.
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(JSON.stringify(store.getState())).not.toContain(rootKeyAtTheft);
    expect(observed.activeSubscriptions()).toBe(0);
    expect(notifications).toHaveBeenCalledTimes(1);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
    expect(store.getState()).toEqual({ status: 'idle' });
  });

  it('returns to idle when the engine is stopped', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const observed = observeSubscriptions(alice.engine);
    const store = new KeyTheftStore(observed.source, { now: () => room.clock.now() });
    store.steal('Bob');
    expect(stolen(store).messages).toHaveLength(2);

    await alice.engine.stop();

    expect(alice.engine.getState().connection).toEqual({
      status: 'closed',
      reason: { kind: 'stopped' },
    });
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(observed.activeSubscriptions()).toBe(0);
    // A stopped engine still holds the session in memory: it is not stolen from.
    expect(alice.engine.getSerializedSessionState('Bob')).not.toBeNull();
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(observed.activeSubscriptions()).toBe(0);
  });

  it('keeps the simulation through a network cut and the reconnection', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const observed = observeSubscriptions(alice.engine);
    const store = new KeyTheftStore(observed.source, { now: () => room.clock.now() });
    store.steal('Bob');
    await say(alice, 'avant la coupure');
    const beforeTheCut = store.getState();
    const notifications = vi.fn();
    store.subscribe(notifications);

    room.relay.disconnect('Alice');
    await vi.waitFor(() => {
      expect(alice.engine.getState().connection.status).toBe('reconnecting');
    });
    expect(store.getState()).toBe(beforeTheCut);
    room.clock.advance(RECONNECTION_WAIT_MS);
    await vi.waitFor(() => {
      expect(alice.engine.getState().connection.status).toBe('online');
    });
    await settle(alice, bob);

    expect(store.getState()).toBe(beforeTheCut);
    expect(notifications).not.toHaveBeenCalled();
    expect(observed.activeSubscriptions()).toBe(1);
    await say(bob, 'après la reconnexion');
    expect(verdicts(alice, store).slice(-2)).toEqual([
      '> avant la coupure: read "avant la coupure"',
      '< après la reconnexion: read "après la reconnexion"',
    ]);
  });

  it('goes on against the copy when the engine replaces the session without closing', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    // Both sides open a session at the same time. Only one is kept: the side
    // whose opening loses replaces its session by the other's, in one step
    // and without closing. That side is the victim here.
    const aliceWins = localOpeningWins(
      alice.engine.getLocalIdentityKey(),
      bob.engine.getLocalIdentityKey(),
    );
    const [victim, peer] = aliceWins ? [bob, alice] : [alice, bob];
    victim.engine.setCapriciousNetwork(true);
    peer.engine.setCapriciousNetwork(true);
    await say(victim, 'ouverture perdue');
    await say(peer, 'ouverture gardée');
    const store = theftStoreOf(room, victim);
    expect(store.steal(peer.pseudo)).toEqual({ ok: true });
    const copy = stolen(store).stolenSessionState;
    expect(copy).toBe(victim.engine.getSerializedSessionState(peer.pseudo));

    victim.engine.setCapriciousNetwork(false);
    peer.engine.setCapriciousNetwork(false);
    await settle(alice, bob);

    // The victim's engine is open and still has a session with its
    // correspondent, but another one: the session that was copied is gone.
    expect(victim.engine.getState().connection.status).toBe('online');
    expect(conversationOf(victim)).toMatchObject({
      hasSession: true,
      sessionRole: 'responder',
    });
    expect(victim.engine.getSerializedSessionState(peer.pseudo)).not.toBe(copy);
    // The store does not notice: it still simulates on the copy it took.
    expect(stolen(store).stolenSessionState).toBe(copy);
    expect(store.canSteal(peer.pseudo)).toBe(true);

    await say(victim, 'suite 1');
    await say(peer, 'suite 2');

    // Nothing of the new session is within reach of the old state.
    expect(verdicts(victim, store)).toEqual([
      '> ouverture perdue: MESSAGE_KEY_ERASED',
      '< ouverture gardée: RATCHET_KEY_AFTER_THEFT',
      '> suite 1: RATCHET_KEY_AFTER_THEFT',
      '< suite 2: RATCHET_KEY_AFTER_THEFT',
    ]);
    expect(stolen(store).stolenSessionState).toBe(copy);
    expect(stolen(store).counts).toMatchObject({
      total: 4,
      readable: 0,
      unreadable: 4,
      notEvaluated: 0,
    });
    expect(stolen(store).recovery).toEqual({
      victimMessageId: entryWithText(victim, store, 'suite 1').id,
      peerMessageId: entryWithText(victim, store, 'ouverture gardée').id,
    });
  });
});

describe('whether a theft can be simulated', () => {
  it('says yes only while the running engine holds a session with the correspondent', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    const store = theftStoreOf(room, alice);

    // No session yet: Alice and Bob have not written to each other.
    expect(store.canSteal('Bob')).toBe(false);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });

    // A session exists on Alice's side as soon as she has written.
    await say(alice, 'bonjour');
    expect(store.canSteal('Bob')).toBe(true);
    expect(store.canSteal('Nobody')).toBe(false);
    await say(bob, 'salut');
    expect(store.canSteal('Bob')).toBe(true);

    // A connection being re-established is not a closed engine.
    room.relay.disconnect('Alice');
    await vi.waitFor(() => {
      expect(alice.engine.getState().connection.status).toBe('reconnecting');
    });
    expect(store.canSteal('Bob')).toBe(true);
    expect(store.steal('Bob')).toEqual({ ok: true });
    expect(store.canSteal('Bob')).toBe(true);
  });

  it('says no once the engine is stopped, although its state still shows the session', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const store = theftStoreOf(room, alice);
    expect(store.canSteal('Bob')).toBe(true);

    await alice.engine.stop();

    // The stopped engine kept its data: this field alone would say yes.
    expect(conversationOf(alice)?.hasSession).toBe(true);
    expect(store.canSteal('Bob')).toBe(false);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
  });

  it('says no once the victim has left the room', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const store = theftStoreOf(room, alice);
    expect(store.canSteal('Bob')).toBe(true);

    await alice.engine.leave();

    expect(store.canSteal('Bob')).toBe(false);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
  });

  it('only reads the state of the engine, as a component rendering would need', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    const { engine } = alice;
    const source = {
      getState: vi.fn(() => engine.getState()),
      subscribe: vi.fn((listener: (state: ConversationEngineState) => void) =>
        engine.subscribe(listener),
      ),
      getSerializedSessionState: vi.fn((peer: string) => engine.getSerializedSessionState(peer)),
      getSessionAssociatedData: vi.fn((peer: string) => engine.getSessionAssociatedData(peer)),
    } satisfies KeyTheftSource;
    const store = new KeyTheftStore(source, { now: () => room.clock.now() });
    const notifications = vi.fn();
    store.subscribe(notifications);
    const sessionBefore = engine.getSerializedSessionState('Bob');

    // On an idle store, asked again and again as renders do.
    const idle = store.getState();
    expect([store.canSteal('Bob'), store.canSteal('Bob'), store.canSteal('Nobody')]).toEqual([
      true,
      true,
      false,
    ]);
    expect(source.getState).toHaveBeenCalledTimes(3);
    expect(source.subscribe).not.toHaveBeenCalled();
    expect(source.getSerializedSessionState).not.toHaveBeenCalled();
    expect(source.getSessionAssociatedData).not.toHaveBeenCalled();
    expect(store.getState()).toBe(idle);
    expect(notifications).not.toHaveBeenCalled();

    // And while a theft is in progress.
    store.steal('Bob');
    const inProgress = store.getState();
    for (const spy of [
      source.getState,
      source.subscribe,
      source.getSerializedSessionState,
      source.getSessionAssociatedData,
      notifications,
    ]) {
      spy.mockClear();
    }
    expect(store.canSteal('Bob')).toBe(true);
    expect(source.getState).toHaveBeenCalledTimes(1);
    expect(source.subscribe).not.toHaveBeenCalled();
    expect(source.getSerializedSessionState).not.toHaveBeenCalled();
    expect(source.getSessionAssociatedData).not.toHaveBeenCalled();
    expect(store.getState()).toBe(inProgress);
    expect(notifications).not.toHaveBeenCalled();
    expect(engine.getSerializedSessionState('Bob')).toBe(sessionBefore);
  });
});

/** A victim's session made by hand, for sources that are not a conversation engine. */
interface HandMadeSession {
  /** Double Ratchet state of the victim, who opened the session, when it is stolen. */
  readonly state: RatchetState;
  /** Associated data of the session. */
  readonly associatedData: Uint8Array;
}

/**
 * Builds a victim's session from the protocol alone, without an engine.
 *
 * @returns A fresh initiator session, able to encrypt, and its associated data.
 */
function handMadeSession(): HandMadeSession {
  return {
    state: initInitiator(
      asSymmetricKey(systemRandomSource(SYMMETRIC_KEY_LENGTH)),
      generateX25519KeyPair().publicKey,
    ),
    associatedData: new TextEncoder().encode('alice-identity||bob-identity'),
  };
}

/**
 * Builds a sent entry around a payload, as a source lists it.
 *
 * @param id - Identifier of the entry.
 * @param payload - Payload kept with the entry.
 * @param peer - Pseudo of the correspondent.
 * @returns The entry.
 */
function listedEntry(id: string, payload: string, peer = 'Bob'): ConversationMessage {
  return {
    id,
    peer,
    direction: 'sent',
    status: 'sent',
    text: null,
    timestamp: 0,
    rejection: null,
    failure: null,
    trace: { payload, keyAgreement: null, ratchet: null, secretsErased: true },
  };
}

/**
 * Has the victim of a hand-made session write a message: encrypts it in the
 * session, as the engine does for a sent message.
 *
 * @param session - Session before the message.
 * @param id - Identifier of the entry.
 * @param text - Text of the message.
 * @param peer - Pseudo of the correspondent.
 * @returns The entry a source lists for it, and the session after it.
 */
function handWritten(
  session: HandMadeSession,
  id: string,
  text: string,
  peer = 'Bob',
): { readonly entry: ConversationMessage; readonly session: HandMadeSession } {
  const { state, message } = encrypt(
    session.state,
    encodePlaintext({ sentAt: SECOND_MS, text }),
    session.associatedData,
  );
  return {
    entry: { ...listedEntry(id, encodePayload({ kind: 'normal', message }), peer), text },
    session: { ...session, state },
  };
}

/** What a hand-made source shows of one conversation. */
interface HandMadeConversation {
  /** Whether a session is held with the correspondent. */
  readonly hasSession: boolean;
  /** Entries of the conversation. */
  readonly messages: readonly ConversationMessage[];
}

/** What a hand-made source shows of the tab at one instant. */
interface HandMadeSnapshot {
  /** Connection status; online when omitted. */
  readonly connection?: EngineConnection;
  /**
   * Conversation with the correspondent; `null` when the tab knows no
   * conversation with it.
   */
  readonly conversation: HandMadeConversation | null;
}

/** A source made by hand, with the means to change what it shows. */
interface HandMadeSource {
  /** Source to build the store on. */
  readonly source: KeyTheftSource;
  /**
   * Replaces what the source shows and notifies the subscribers, as an
   * engine publishing a new snapshot does.
   */
  readonly show: (snapshot: HandMadeSnapshot) => void;
  /** Number of subscriptions to the source not removed yet. */
  readonly activeSubscriptions: () => number;
}

/**
 * Builds the state of one conversation as an engine publishes it.
 *
 * @param peer - Pseudo of the correspondent.
 * @param conversation - Whether a session is held, and the entries.
 * @returns The conversation state.
 */
function handMadeConversation(peer: string, conversation: HandMadeConversation): ConversationState {
  return {
    peer,
    hasSession: conversation.hasSession,
    sessionRole: conversation.hasSession ? 'initiator' : null,
    peerIdentityKey: null,
    verification: conversation.hasSession ? 'unverified' : null,
    identityKeyChanged: false,
    messages: conversation.messages,
  };
}

/**
 * Builds the engine state a hand-made source shows.
 *
 * @param snapshot - Connection and conversation to show.
 * @param peer - Pseudo of the correspondent.
 * @returns The state, as Alice's engine would publish it. The conversation is
 *   an own entry of the record whatever the pseudo, `__proto__` included.
 */
function handMadeState(snapshot: HandMadeSnapshot, peer = 'Bob'): ConversationEngineState {
  const { conversation } = snapshot;
  return {
    identity: { roomId: ROOM_ID, pseudo: 'Alice' },
    connection: snapshot.connection ?? { status: 'online' },
    localIdentityKey: null,
    participants: [],
    conversations: Object.fromEntries(
      conversation === null ? [] : [[peer, handMadeConversation(peer, conversation)]],
    ),
    capriciousNetwork: { enabled: false, held: [] },
  };
}

/**
 * Builds a source that shows one conversation on a hand-made session, for
 * situations the conversation engine does not produce on its own. Like a
 * closed engine, it goes on handing out the session whatever it shows.
 *
 * @param session - Session the source hands out for the correspondent.
 * @param messages - Entries of the conversation shown at first, online and
 *   with a session.
 * @param peer - Pseudo of the correspondent.
 * @returns The source and its controls.
 */
function handMadeSource(
  session: HandMadeSession,
  messages: readonly ConversationMessage[],
  peer = 'Bob',
): HandMadeSource {
  const listeners = new Set<(state: ConversationEngineState) => void>();
  let engineState = handMadeState({ conversation: { hasSession: true, messages } }, peer);
  return {
    source: {
      getState: () => engineState,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSerializedSessionState: () => serializeState(session.state),
      getSessionAssociatedData: () => session.associatedData,
    },
    show: (snapshot) => {
      engineState = handMadeState(snapshot, peer);
      for (const listener of [...listeners]) {
        listener(engineState);
      }
    },
    activeSubscriptions: () => listeners.size,
  };
}

describe('on a source made by hand', () => {
  it('counts apart what cannot be handed to the attacker or cannot be shown', () => {
    // The conversation engine never lists such entries: it only lists
    // payloads it encoded or decoded itself, and contents it wrote or was
    // able to decode.
    const session = handMadeSession();
    // Encrypted in the stolen sending chain, but not a message of the app.
    const { message: notAMessage } = encrypt(
      session.state,
      Uint8Array.of(0xff),
      session.associatedData,
    );
    const { source } = handMadeSource(session, [
      listedEntry('undecodable-payload', 'not a payload'),
      listedEntry('undecodable-content', encodePayload({ kind: 'normal', message: notAMessage })),
    ]);
    const store = new KeyTheftStore(source);

    expect(store.steal('Bob')).toEqual({ ok: true });

    const [undecodablePayload, undecodableContent] = stolen(store).messages;
    expect(undecodablePayload).toMatchObject({
      verdict: { status: 'not-evaluated', reason: 'INVALID_PAYLOAD' },
      trace: null,
    });
    // The attacker did decrypt these bytes: the entry is not unreadable, and
    // there is no text with which to show it as readable.
    expect(undecodableContent?.verdict).toEqual({
      status: 'not-evaluated',
      reason: 'INVALID_PLAINTEXT',
    });
    expect(undecodableContent?.trace?.steps.at(-1)).toEqual({
      step: 'attacker-outcome',
      read: true,
    });
    expect(stolen(store).counts).toEqual({
      total: 2,
      readable: 0,
      unreadable: 0,
      notEvaluated: 2,
      beforeTheft: { readable: 0, unreadable: 0, notEvaluated: 2 },
      afterTheft: { readable: 0, unreadable: 0, notEvaluated: 0 },
    });
    expect(stolen(store).recovery).toEqual({ victimMessageId: null, peerMessageId: null });
  });

  it('publishes every new theft, even on a conversation that lists nothing', () => {
    let time = SECOND_MS;
    const handMade = handMadeSource(handMadeSession(), []);
    const store = new KeyTheftStore(handMade.source, { now: () => time });
    const notifications = vi.fn();
    store.subscribe(notifications);

    store.steal('Bob');
    const first = store.getState();
    time += SECOND_MS;
    store.steal('Bob');

    expect(notifications).toHaveBeenCalledTimes(2);
    expect(first).toMatchObject({ status: 'stolen', stolenAt: SECOND_MS, messages: [] });
    expect(store.getState()).toMatchObject({
      status: 'stolen',
      stolenAt: 2 * SECOND_MS,
      messages: [],
    });
    expect(handMade.activeSubscriptions()).toBe(1);
  });

  it('returns to idle when the session it copied is no longer held', () => {
    // The conversation engine only erases a session once it is closed; a
    // source made by hand shows the erasure on its own.
    const handMade = handMadeSource(handMadeSession(), []);
    const store = new KeyTheftStore(handMade.source);
    const notifications = vi.fn();
    store.subscribe(notifications);

    store.steal('Bob');
    handMade.show({ conversation: { hasSession: false, messages: [] } });

    expect(store.getState()).toEqual({ status: 'idle' });
    expect(handMade.activeSubscriptions()).toBe(0);
    expect(notifications).toHaveBeenCalledTimes(2);
    expect(store.canSteal('Bob')).toBe(false);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });

    // Likewise when the conversation itself is gone.
    handMade.show({ conversation: { hasSession: true, messages: [] } });
    expect(store.canSteal('Bob')).toBe(true);
    expect(store.steal('Bob')).toEqual({ ok: true });
    handMade.show({ conversation: null });

    expect(store.getState()).toEqual({ status: 'idle' });
    expect(handMade.activeSubscriptions()).toBe(0);
    expect(store.canSteal('Bob')).toBe(false);
  });

  it('refuses the theft when the source shows a session it does not hand out', () => {
    // The one case in which `canSteal` says yes and `steal` still refuses.
    const handMade = handMadeSource(handMadeSession(), []);
    const store = new KeyTheftStore({ ...handMade.source, getSerializedSessionState: () => null });
    const notifications = vi.fn();
    store.subscribe(notifications);

    expect(store.canSteal('Bob')).toBe(true);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(handMade.activeSubscriptions()).toBe(0);
    expect(notifications).not.toHaveBeenCalled();
  });

  it.each<EngineCloseReason>([
    { kind: 'session-replaced' },
    { kind: 'room-expired' },
    { kind: 'pseudo-taken' },
    { kind: 'room-full' },
  ])('returns to idle when the engine closes for the reason $kind', (reason) => {
    const conversation = { hasSession: true, messages: [] };
    const handMade = handMadeSource(handMadeSession(), []);
    const store = new KeyTheftStore(handMade.source);
    store.steal('Bob');

    // A connection being re-established is not a closed engine.
    handMade.show({
      connection: {
        status: 'reconnecting',
        attempt: 1,
        retryInMs: SECOND_MS,
        cause: 'connection-lost',
      },
      conversation,
    });
    expect(store.getState().status).toBe('stolen');
    expect(store.canSteal('Bob')).toBe(true);

    handMade.show({ connection: { status: 'closed', reason }, conversation });

    expect(store.getState()).toEqual({ status: 'idle' });
    expect(handMade.activeSubscriptions()).toBe(0);
    // The session is still shown and handed out by the closed engine; it is
    // not copied.
    expect(store.canSteal('Bob')).toBe(false);
    expect(store.steal('Bob')).toEqual({ ok: false, reason: 'NO_SESSION' });
    expect(handMade.activeSubscriptions()).toBe(0);
  });
});

describe('pseudos and identifiers named like inherited properties', () => {
  it('says no without a session, and does not throw', async () => {
    const conversation = await openConversation();
    const { room, alice, bob, say } = conversation;
    const store = theftStoreOf(room, alice);
    const expectNoTheft = (pseudo: string): void => {
      expect(store.canSteal(pseudo)).toBe(false);
      expect(store.steal(pseudo)).toEqual({ ok: false, reason: 'NO_SESSION' });
    };

    // While the engine lists no conversation at all.
    INHERITED_NAMES.forEach(expectNoTheft);

    // Next to a real session with Bob.
    await say(alice, 'bonjour');
    await say(bob, 'salut');
    INHERITED_NAMES.forEach(expectNoTheft);

    // With a participant of that name in the room, to whom nothing was written.
    const third = await room.open('toString', 'Alice');
    await settle(alice, bob, third);
    expect(alice.engine.getState().participants.map((participant) => participant.pseudo)).toContain(
      'toString',
    );
    INHERITED_NAMES.forEach(expectNoTheft);

    expect(store.getState()).toEqual({ status: 'idle' });
    expect(store.canSteal('Bob')).toBe(true);
  });

  it.each(['Bob', 'constructor', 'toString', '__proto__'])(
    'steals and evaluates a real session with a participant named %s',
    async (peerPseudo) => {
      const conversation = await openConversation(peerPseudo);
      const { room, alice, bob: peer, say } = conversation;
      await say(alice, 'bonjour');
      await say(peer, 'salut');
      const store = theftStoreOf(room, alice);

      // The engine lists the conversation as an entry of its record whatever
      // the pseudo: the store reads nothing else.
      expect(Object.hasOwn(alice.engine.getState().conversations, peerPseudo)).toBe(true);
      expect(store.canSteal(peerPseudo)).toBe(true);
      expect(store.steal(peerPseudo)).toEqual({ ok: true });
      await say(alice, 'lisible');
      await say(peer, 'lisible aussi');
      await say(alice, 'hors de portée');

      // The same verdicts whatever the pseudo of the correspondent.
      expect(stolen(store).peer).toBe(peerPseudo);
      expect(verdicts(alice, store)).toEqual([
        '> bonjour: CHAIN_CLOSED_BEFORE_THEFT',
        '< salut: MESSAGE_KEY_ERASED',
        '> lisible: read "lisible"',
        '< lisible aussi: read "lisible aussi"',
        '> hors de portée: RATCHET_KEY_AFTER_THEFT',
      ]);
      expect(stolen(store).counts).toMatchObject({
        total: 5,
        readable: 2,
        unreadable: 3,
        notEvaluated: 0,
      });

      await alice.engine.stop();
      expect(store.getState()).toEqual({ status: 'idle' });
      expect(store.canSteal(peerPseudo)).toBe(false);
    },
  );

  it.each(INHERITED_NAMES)(
    'steals and evaluates a session the source lists under the pseudo %s',
    (peer) => {
      // The victim wrote once before the theft; its state has moved on since.
      const past = handWritten(handMadeSession(), 'past', 'avant le vol', peer);
      const handMade = handMadeSource(past.session, [past.entry], peer);
      const store = new KeyTheftStore(handMade.source);

      expect(store.canSteal(peer)).toBe(true);
      expect(store.steal(peer)).toEqual({ ok: true });
      expect(stolen(store).peer).toBe(peer);
      const next = handWritten(past.session, 'next', 'après le vol', peer);
      handMade.show({ conversation: { hasSession: true, messages: [past.entry, next.entry] } });

      expect(
        stolen(store).messages.map((entry) => [entry.id, entry.period, verdictLine(entry)]),
      ).toEqual([
        ['past', 'before-theft', 'MESSAGE_KEY_ERASED'],
        ['next', 'after-theft', 'read "après le vol"'],
      ]);
      expect(stolen(store).counts).toMatchObject({
        total: 2,
        readable: 1,
        unreadable: 1,
        notEvaluated: 0,
      });

      handMade.show({ conversation: null });
      expect(store.getState()).toEqual({ status: 'idle' });
      expect(store.canSteal(peer)).toBe(false);
    },
  );

  it('does not take what the record inherits for a conversation', () => {
    // A plain record after the conversation with `__proto__` was assigned to
    // it: no entry is added, the conversation becomes the prototype of the
    // record, and each of its fields shows through as if it were a pseudo.
    const peer = '__proto__';
    const record: Record<string, ConversationState> = {};
    record[peer] = handMadeConversation(peer, { hasSession: true, messages: [] });
    expect(Object.keys(record)).toEqual([]);
    const handMade = handMadeSource(handMadeSession(), [], peer);
    const store = new KeyTheftStore({
      ...handMade.source,
      getState: () => ({ ...handMadeState({ conversation: null }, peer), conversations: record }),
    });

    for (const pseudo of [peer, 'peer', 'hasSession', 'messages', ...INHERITED_NAMES]) {
      expect(store.canSteal(pseudo)).toBe(false);
      expect(store.steal(pseudo)).toEqual({ ok: false, reason: 'NO_SESSION' });
    }
    expect(store.getState()).toEqual({ status: 'idle' });
    expect(handMade.activeSubscriptions()).toBe(0);
  });

  it('keeps apart the messages whose identifiers are inherited names', () => {
    const atTheft = handMadeSession();
    let session = atTheft;
    const entries = INHERITED_NAMES.map((id) => {
      const written = handWritten(session, id, `message ${id}`);
      session = written.session;
      return written.entry;
    });
    const handMade = handMadeSource(atTheft, []);
    const store = new KeyTheftStore(handMade.source);
    store.steal('Bob');
    handMade.show({ conversation: { hasSession: true, messages: entries } });

    // Each message has its own entry, under its own identifier.
    expect(
      stolen(store).messages.map((entry) => [entry.id, entry.period, verdictLine(entry)]),
    ).toEqual(INHERITED_NAMES.map((id) => [id, 'after-theft', `read "message ${id}"`]));

    // Shown again, each message finds the entry it already has: nothing is
    // tried a second time and no new state is published.
    const published = store.getState();
    handMade.show({ conversation: { hasSession: true, messages: [...entries] } });
    expect(store.getState()).toBe(published);

    // And each is recognized as already there when the state is stolen again.
    store.steal('Bob');
    expect(stolen(store).messages.map((entry) => [entry.id, entry.period])).toEqual(
      INHERITED_NAMES.map((id) => [id, 'before-theft']),
    );
  });
});
