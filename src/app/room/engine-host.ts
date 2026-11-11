/**
 * React binding of the conversation engine: an `EngineHost` owns the engine
 * of one tab identity for as long as a screen shows it, and exposes its state
 * as an external store for `useSyncExternalStore`.
 *
 * Exposes `EngineHost`, `useEngineHost`, the `EngineHandle` and
 * `EngineFactory` types and `defaultEngineFactory`. The host creates the
 * engine and starts it when the screen mounts (`attach`), and stops it — not
 * leaves — when the screen unmounts, so a reload or a route change keeps the
 * keys and the history. A second mount (React development mode mounts twice)
 * simply builds a fresh engine on the same identity. No protocol logic here:
 * the host forwards `sendMessage` and `leave` and keeps the view state the
 * interface needs beyond the engine snapshot: first time online, last
 * background error, progress of "leave the room", the correspondent shown
 * (with the visitor's choice) and the messages that arrived in a
 * conversation that was not shown. That last part is computed here, as each
 * engine snapshot arrives, so no decrypted message can stay unseen. The host
 * also builds, per engine, the stores the side features read: the server
 * view, the identity verification and the key-theft simulation.
 */
import { useEffect, useSyncExternalStore } from 'react';

import {
  createConversationEngine,
  type ConversationEngine,
  type ConversationEngineOptions,
  type ConversationEngineState,
  type ConversationError,
} from '../../features/conversation/index.ts';
import type { TabIdentity } from '../../features/keystore/index.ts';
import { KeyTheftStore } from '../../features/key-theft/index.ts';
import { ServerViewStore } from '../../features/server-view/index.ts';
import { VerificationStore } from '../../features/verification/index.ts';
import { otherParticipants, selectPeer, type SelectedPeer } from './room-view.ts';

/** The part of `ConversationEngine` the interface uses; tests pass a fake. */
export type EngineHandle = Pick<
  ConversationEngine,
  | 'getState'
  | 'subscribe'
  | 'onEvent'
  | 'start'
  | 'stop'
  | 'leave'
  | 'sendMessage'
  | 'setCapriciousNetwork'
  | 'releaseHeldEnvelope'
  | 'dropHeldEnvelope'
  | 'getServerViewRelay'
  | 'getVerifiedIdentityKey'
  | 'requestPeerIdentityKey'
  | 'markVerified'
  | 'markUnverified'
  | 'getSerializedSessionState'
  | 'getSessionAssociatedData'
  | 'reconnectNow'
>;

/** How the engine of a tab is started beyond its identity. */
export type EngineStartOptions = Pick<ConversationEngineOptions, 'intruder'>;

/**
 * Builds the engine of an identity.
 *
 * @param identity - Room and pseudo of the tab.
 * @param options - The intruder role and its target, when the tab plays it.
 * @returns An engine that has not been started.
 */
export type EngineFactory = (identity: TabIdentity, options?: EngineStartOptions) => EngineHandle;

/**
 * Builds the real engine with the browser defaults (IndexedDB,
 * `sessionStorage`, WebSocket on the page's origin).
 *
 * @param identity - Room and pseudo of the tab.
 * @param options - The intruder role and its target, when the tab plays it.
 * @returns A new, idle engine.
 */
export const defaultEngineFactory: EngineFactory = (identity, options = {}) =>
  createConversationEngine({ identity, ...options });

/** What the screens read from the host. */
export interface EngineSnapshot {
  /** Engine state; `null` before the engine is attached. */
  readonly state: ConversationEngineState | null;
  /** Whether the engine reached `online` at least once since it was attached. */
  readonly hasBeenOnline: boolean;
  /** Last failure reported in the background, until the visitor dismisses it. */
  readonly backgroundError: ConversationError | null;
  /**
   * Progress of "leave the room": `leaving` while the engine erases the local
   * data, `failed` when the erasure was refused (the engine is closed).
   */
  readonly leave: 'idle' | 'leaving' | 'failed';
  /** Correspondent shown by the conversation screen; `null` while alone. */
  readonly peer: SelectedPeer | null;
  /** Every other participant, for the correspondent picker. */
  readonly others: readonly SelectedPeer[];
  /**
   * Correspondent whose conversation received the latest message not seen
   * yet because another conversation was shown; `null` when there is none.
   */
  readonly unseenFrom: string | null;
  /**
   * Server view of this engine's relay client: one store per client, as the
   * store requires; `null` before the client exists and after the engine
   * closed. The panel starts it while visible and stops it otherwise.
   */
  readonly serverView: ServerViewStore | null;
  /**
   * Identity verification of this engine's correspondents: one store per
   * engine; `null` before the engine is attached.
   */
  readonly verification: VerificationStore | null;
  /**
   * Key-theft simulation of this engine: one store per engine; `null` before
   * the engine is attached. It ends by itself when the engine closes, and is
   * reset when the screen lets the engine go, so no copied state outlives it.
   */
  readonly keyTheft: KeyTheftStore | null;
}

/** Snapshot before anything is attached. */
const EMPTY_SNAPSHOT: EngineSnapshot = {
  state: null,
  hasBeenOnline: false,
  backgroundError: null,
  leave: 'idle',
  peer: null,
  others: [],
  unseenFrom: null,
  serverView: null,
  verification: null,
  keyTheft: null,
};

/**
 * Owner of the engine of one identity, shaped as an external store.
 *
 * Methods are bound properties, so they can be passed to React as they are.
 */
export class EngineHost {
  /** Room and pseudo the engines of this host run as. */
  readonly identity: TabIdentity;
  private readonly factory: EngineFactory;
  private readonly options: EngineStartOptions;
  private engine: EngineHandle | null = null;
  private snapshot: EngineSnapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  /**
   * Correspondent shown in this tab, or `null` before anyone is. Once a
   * conversation is shown it only changes by the visitor's gesture
   * (`choosePeer`), or when that correspondent leaves the participant list:
   * a message from someone else never moves the thread or the recipient of
   * the field, it is announced instead.
   */
  private displayed: string | null = null;
  /** Live messages already counted, as `peer`, direction and identifier. */
  private readonly knownMessages = new Set<string>();
  /** Counter of live messages, in the order this tab saw them. */
  private arrivals = 0;
  /**
   * Arrival order of the last live message of each conversation. Maps, not
   * plain objects: a pseudo may be `constructor` or `__proto__`.
   */
  private readonly recency = new Map<string, number>();
  /** Arrival order of the last unseen received message, by correspondent. */
  private readonly unseen = new Map<string, number>();
  /** Relay access the current server-view store was built on. */
  private serverViewRelay: ReturnType<EngineHandle['getServerViewRelay']> = null;
  /** Store of the server view, one per relay access. */
  private serverViewStore: ServerViewStore | null = null;

  /**
   * Prepares a host; no engine exists until `attach`.
   *
   * @param identity - Room and pseudo of the tab.
   * @param factory - Builds the engine; the real one by default.
   * @param options - The intruder role and its target, when the tab plays
   *   it; passed to every engine this host builds.
   */
  constructor(
    identity: TabIdentity,
    factory: EngineFactory = defaultEngineFactory,
    options: EngineStartOptions = {},
  ) {
    this.identity = identity;
    this.factory = factory;
    this.options = options;
  }

  /**
   * Creates the engine, subscribes to it and starts it.
   *
   * @returns The detach function: unsubscribes and stops the engine,
   *   keeping every local data.
   * @remarks Opens IndexedDB and a WebSocket through the engine. A failed
   *   start needs no handling here: the engine publishes it as a `closed`
   *   state with reason `failed`, which the screen shows.
   */
  attach = (): (() => void) => {
    const engine = this.factory(this.identity, this.options);
    this.engine = engine;
    const keyTheft = new KeyTheftStore(engine);
    this.update({ verification: new VerificationStore(engine), keyTheft });
    this.receive(engine.getState());
    const unsubscribeState = engine.subscribe((state) => {
      this.receive(state);
    });
    const unsubscribeEvents = engine.onEvent((event) => {
      if (event.type === 'error') {
        console.warn(`Conversation engine background failure (${event.error.code}).`, event.error);
        this.update({ backgroundError: event.error });
      }
    });
    engine.start().catch(() => {
      // Already published by the engine as `closed` with reason `failed`.
    });
    return () => {
      unsubscribeState();
      unsubscribeEvents();
      if (this.engine === engine) {
        this.engine = null;
      }
      this.serverViewStore?.stop();
      this.serverViewStore = null;
      this.serverViewRelay = null;
      // Drops the copied session state at once, without waiting for the
      // engine to publish its closing.
      keyTheft.reset();
      engine.stop().catch((error: unknown) => {
        console.warn('Stopping the conversation engine failed; local data is kept.', error);
      });
    };
  };

  /**
   * Subscribes to snapshot changes (for `useSyncExternalStore`).
   *
   * @param listener - Called after each change.
   * @returns The unsubscribe function.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Returns the current snapshot (for `useSyncExternalStore`).
   *
   * @returns The same object until something changes.
   */
  getSnapshot = (): EngineSnapshot => this.snapshot;

  /**
   * Encrypts and queues a message through the attached engine.
   *
   * @param peer - Pseudo of the correspondent.
   * @param text - Text to send.
   * @returns The message identifier once it is stored.
   * @throws {ConversationError} What `ConversationEngine.sendMessage` throws.
   * @throws {Error} When no engine is attached (the screen is unmounting).
   */
  sendMessage = (peer: string, text: string): Promise<string> =>
    this.requireEngine().sendMessage(peer, text);

  /**
   * Leaves the room: the engine erases keys, sessions and history.
   *
   * @returns Resolves once everything is erased.
   * @throws {ConversationError} `STORAGE_FAILED` when nothing could be erased.
   * @throws {Error} When no engine is attached.
   */
  leave = async (): Promise<void> => {
    const engine = this.requireEngine();
    this.update({ leave: 'leaving' });
    try {
      await engine.leave();
    } catch (error) {
      this.update({ leave: 'failed' });
      throw error;
    }
  };

  /**
   * Shows the conversation with a correspondent picked by the visitor
   * (picker, "Show the conversation"); it stays shown as long as that
   * correspondent is in the room.
   *
   * @param pseudo - Pseudo of the correspondent.
   */
  choosePeer = (pseudo: string): void => {
    if (this.displayed === pseudo) {
      return;
    }
    this.displayed = pseudo;
    if (this.snapshot.state !== null) {
      this.receive(this.snapshot.state);
    }
  };

  /**
   * Turns the capricious network on or off (teaching mode): outgoing
   * envelopes are retained after encryption; turning it off releases them
   * all, oldest first.
   *
   * @param enabled - New state.
   * @throws {ConversationError} `ENGINE_CLOSED` after the engine closed.
   * @throws {Error} When no engine is attached.
   */
  setCapriciousNetwork = (enabled: boolean): void => {
    this.requireEngine().setCapriciousNetwork(enabled);
  };

  /**
   * Sends one retained envelope now.
   *
   * @param messageId - Message the envelope carries.
   * @throws {ConversationError} `UNKNOWN_HELD_ENVELOPE`, `ENGINE_CLOSED`.
   * @throws {Error} When no engine is attached.
   */
  releaseHeldEnvelope = (messageId: string): void => {
    this.requireEngine().releaseHeldEnvelope(messageId);
  };

  /**
   * Drops one retained envelope; its message becomes "not sent".
   *
   * @param messageId - Message the envelope carries.
   * @returns Resolves once the new state is stored.
   * @throws {ConversationError} `UNKNOWN_HELD_ENVELOPE`, `ENGINE_CLOSED`, `STORAGE_FAILED`.
   * @throws {Error} When no engine is attached.
   */
  dropHeldEnvelope = (messageId: string): Promise<void> =>
    this.requireEngine().dropHeldEnvelope(messageId);

  /**
   * Asks the engine for a connection attempt now (the "retry" of an outage).
   *
   * @returns `true` when an attempt was started; `false` when the engine is
   *   not waiting to reconnect, or when none is attached.
   * @remarks Opens a WebSocket through the engine.
   */
  reconnectNow = (): boolean => this.engine?.reconnectNow() ?? false;

  /** Forgets the background error once the visitor has dismissed it. */
  dismissBackgroundError = (): void => {
    this.update({ backgroundError: null });
  };

  /**
   * Takes in an engine snapshot: counts the live messages that appeared,
   * picks the correspondent to show, and remembers the received messages
   * that arrived in another conversation.
   *
   * @param state - New engine snapshot.
   */
  private receive(state: ConversationEngineState): void {
    const arrived: { peer: string; received: boolean }[] = [];
    for (const [peer, conversation] of Object.entries(state.conversations)) {
      for (const message of conversation.messages) {
        // History restored from the key store is not news.
        if (message.trace.secretsErased) {
          continue;
        }
        // Pseudos and identifiers never contain a slash: the key is unambiguous.
        const key = `${peer}/${message.direction}/${message.id}`;
        if (this.knownMessages.has(key)) {
          continue;
        }
        this.knownMessages.add(key);
        this.arrivals += 1;
        this.recency.set(peer, this.arrivals);
        arrived.push({ peer, received: message.direction === 'received' });
      }
    }
    const peer = selectPeer(state, this.displayed, this.recency);
    this.displayed = peer?.pseudo ?? null;
    for (const arrival of arrived) {
      if (arrival.received && arrival.peer !== peer?.pseudo) {
        this.unseen.set(arrival.peer, this.recency.get(arrival.peer) ?? this.arrivals);
      }
    }
    if (peer !== null) {
      this.unseen.delete(peer.pseudo);
    }
    let unseenFrom: string | null = null;
    let latest = -Infinity;
    for (const [pseudo, order] of this.unseen) {
      if (order > latest) {
        unseenFrom = pseudo;
        latest = order;
      }
    }
    this.update({
      state,
      hasBeenOnline: this.snapshot.hasBeenOnline || state.connection.status === 'online',
      peer,
      others: otherParticipants(state),
      unseenFrom,
      serverView: this.followServerView(),
    });
  }

  /**
   * Keeps one server-view store per relay access of the engine: built when
   * the engine hands its access out, dropped (and stopped) when it takes it
   * back at closing.
   *
   * @returns The current store, or `null` without a relay access.
   */
  private followServerView(): ServerViewStore | null {
    const relay = this.engine?.getServerViewRelay() ?? null;
    if (relay !== this.serverViewRelay) {
      this.serverViewStore?.stop();
      this.serverViewRelay = relay;
      this.serverViewStore = relay === null ? null : new ServerViewStore(relay);
    }
    return this.serverViewStore;
  }

  /**
   * Returns the attached engine.
   *
   * @returns The engine.
   * @throws {Error} When none is attached.
   */
  private requireEngine(): EngineHandle {
    if (this.engine === null) {
      throw new Error('No conversation engine is attached to this room screen.');
    }
    return this.engine;
  }

  /**
   * Publishes a new snapshot with some fields changed.
   *
   * @param change - Fields to replace.
   */
  private update(change: Partial<EngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/**
 * Subscription used while there is no host.
 *
 * @returns An unsubscribe function that does nothing.
 */
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * Snapshot getter used while there is no host.
 *
 * @returns The empty snapshot.
 */
const NO_SNAPSHOT = (): EngineSnapshot => EMPTY_SNAPSHOT;

/**
 * Attaches a host while the calling component is mounted and reads its snapshot.
 *
 * @param host - Host to run; `null` while the visitor has not chosen a pseudo.
 * @returns The host's snapshot, empty without a host.
 * @remarks Starts an engine on mount and stops it on unmount or when `host` changes.
 */
export function useEngineHost(host: EngineHost | null): EngineSnapshot {
  useEffect(() => host?.attach(), [host]);
  return useSyncExternalStore(host?.subscribe ?? NO_SUBSCRIPTION, host?.getSnapshot ?? NO_SNAPSHOT);
}
