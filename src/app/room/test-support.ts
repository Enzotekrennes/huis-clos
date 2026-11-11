/**
 * Test doubles of the room screens: a fake conversation engine driven by
 * hand, and builders of engine snapshots and messages.
 *
 * Exposes `FakeEngine`, `fakeEngineFactory`, `engineState`, `participant`,
 * `message`, `conversationOf` and `installDialogStandIn`. For tests only:
 * nothing here encrypts or connects.
 */
import { act } from '@testing-library/react';

import type {
  ConversationEngineState,
  ConversationEvent,
  ConversationMessage,
  EngineConnection,
  EngineServerViewRelay,
  ParticipantRole,
  RoomParticipant,
} from '../../features/conversation/index.ts';
import type { ServerViewEventFrame, ServerViewSnapshotFrame } from '../../shared/frames.ts';
import type { TabIdentity, VerificationOutcome } from '../../features/keystore/index.ts';
import type { Ed25519PublicKey } from '../../protocol/primitives/index.ts';
import type { EngineFactory, EngineHandle, EngineStartOptions } from './engine-host.ts';

export { installDialogStandIn } from '../../components/ui/test-support.ts';

/**
 * Builds an engine snapshot.
 *
 * @param identity - Room and pseudo of the tab.
 * @param change - Fields to override.
 * @returns A snapshot, `starting` with no participant by default.
 */
export function engineState(
  identity: TabIdentity,
  change: Partial<ConversationEngineState> = {},
): ConversationEngineState {
  return {
    identity,
    connection: { status: 'starting' },
    localIdentityKey: null,
    participants: [],
    conversations: {},
    capriciousNetwork: { enabled: false, held: [] },
    ...change,
  };
}

/**
 * Builds the conversation state with one correspondent.
 *
 * @param peer - Correspondent.
 * @param messages - Its entries, oldest first.
 * @returns The conversation state, with a session.
 */
export function conversationOf(
  peer: string,
  messages: ConversationMessage[],
): ConversationEngineState['conversations'][string] {
  return {
    peer,
    hasSession: true,
    sessionRole: 'initiator',
    peerIdentityKey: null,
    verification: 'unverified',
    identityKeyChanged: false,
    messages,
  };
}

/**
 * Builds a participant.
 *
 * @param pseudo - Pseudo.
 * @param online - Whether connected.
 * @param isSelf - Whether it is the local identity.
 * @param role - Role announced by the relay; `member` by default.
 * @returns The participant.
 */
export function participant(
  pseudo: string,
  online: boolean,
  isSelf = false,
  role: ParticipantRole = 'member',
): RoomParticipant {
  return { pseudo, online, isSelf, role };
}

/**
 * Relay access of a fake engine: records what the server-view store asks and
 * lets the test play the relay's frames and connection states.
 */
export class FakeServerViewRelay implements EngineServerViewRelay {
  /** Number of `serverview.subscribe` and `serverview.unsubscribe` requests. */
  readonly requests = { subscribe: 0, unsubscribe: 0 };
  private state: ReturnType<EngineServerViewRelay['getState']> = {
    status: 'online',
    step: 'auth',
    oneTimePrekeyCount: 0,
  };
  private readonly stateListeners = new Set<
    (state: ReturnType<EngineServerViewRelay['getState']>) => void
  >();
  private readonly snapshotListeners = new Set<(frame: ServerViewSnapshotFrame) => void>();
  private readonly eventListeners = new Set<(frame: ServerViewEventFrame) => void>();
  private seq = 0;

  /**
   * Returns the connection state.
   *
   * @returns The state.
   */
  getState(): ReturnType<EngineServerViewRelay['getState']> {
    return this.state;
  }

  /**
   * Subscribes to connection states.
   *
   * @param listener - Called with each state.
   * @returns The unsubscribe function.
   */
  onState(listener: (state: ReturnType<EngineServerViewRelay['getState']>) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /**
   * Subscribes to snapshots.
   *
   * @param listener - Called with each snapshot.
   * @returns The unsubscribe function.
   */
  onServerViewSnapshot(listener: (frame: ServerViewSnapshotFrame) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  /**
   * Subscribes to events.
   *
   * @param listener - Called with each event.
   * @returns The unsubscribe function.
   */
  onServerViewEvent(listener: (frame: ServerViewEventFrame) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /**
   * Counts a subscription request; the test answers it with `snapshot`.
   *
   * @param onSent - Called at once, as if the request left.
   * @returns `true`.
   */
  subscribeServerView(onSent?: () => void): boolean {
    this.requests.subscribe += 1;
    onSent?.();
    return true;
  }

  /**
   * Counts an unsubscription request.
   *
   * @returns `true`.
   */
  unsubscribeServerView(): boolean {
    this.requests.unsubscribe += 1;
    return true;
  }

  /**
   * Plays a snapshot frame, inside React's `act`.
   *
   * @param content - What the relay's tables hold.
   */
  snapshot(content: Omit<ServerViewSnapshotFrame, 'type' | 'seq' | 'at'>): void {
    act(() => {
      for (const listener of this.snapshotListeners) {
        listener({ type: 'serverview.snapshot', seq: this.seq, at: 0, ...content });
      }
    });
  }

  /**
   * Plays an event frame, inside React's `act`.
   *
   * @param event - What the relay did.
   * @param at - Relay clock, in Unix milliseconds.
   */
  event(event: ServerViewEventFrame['event'], at = 0): void {
    this.seq += 1;
    const frame: ServerViewEventFrame = { type: 'serverview.event', seq: this.seq, at, event };
    act(() => {
      for (const listener of this.eventListeners) {
        listener(frame);
      }
    });
  }

  /**
   * Plays a connection state, inside React's `act`.
   *
   * @param state - New state.
   */
  connect(state: ReturnType<EngineServerViewRelay['getState']>): void {
    this.state = state;
    act(() => {
      for (const listener of this.stateListeners) {
        listener(state);
      }
    });
  }
}

/**
 * Builds a conversation entry.
 *
 * @param change - Fields to override; a received message from Bob by default.
 * @returns The message.
 */
export function message(change: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: 'message-1',
    peer: 'Bob',
    direction: 'received',
    status: 'received',
    text: 'Bonjour',
    timestamp: Date.UTC(2026, 10, 11, 13, 2),
    rejection: null,
    failure: null,
    trace: { payload: null, keyAgreement: null, ratchet: null, secretsErased: true },
    ...change,
  };
}

/** Engine whose state the test sets by hand. */
export class FakeEngine implements EngineHandle {
  /** Identity it was built for. */
  readonly identity: TabIdentity;
  /** Calls to `sendMessage`, in order. */
  readonly sent: { peer: string; text: string }[] = [];
  /** Number of calls to `start`, `stop` and `leave`; held envelopes released or dropped. */
  readonly calls = {
    start: 0,
    stop: 0,
    leave: 0,
    release: new Array<string>(),
    drop: new Array<string>(),
  };
  /** Options it was built with (the intruder declaration). */
  readonly options: EngineStartOptions;
  /** Pseudos whose identity key was asked of the relay, in order. */
  readonly lookups: string[] = [];
  /**
   * What the fake relay answers to an identity key lookup, by pseudo; a
   * missing pseudo answers `null` (not registered), an `Error` rejects.
   */
  readonly relayKeys = new Map<string, Ed25519PublicKey | Error | null>();
  /** Serialized session states by pseudo, as the engine would hand them to a theft. */
  readonly sessionStates = new Map<string, string>();
  /** Number of calls to `reconnectNow`. */
  reconnectRequests = 0;
  /** Keys marked verified, by pseudo, as the key store would keep them. */
  readonly verifiedKeys = new Map<string, Ed25519PublicKey>();
  private state: ConversationEngineState;
  private readonly listeners = new Set<(state: ConversationEngineState) => void>();
  private readonly eventListeners = new Set<(event: ConversationEvent) => void>();

  /**
   * Builds an engine in the `starting` state.
   *
   * @param identity - Room and pseudo.
   * @param options - Start options, recorded for the test.
   */
  constructor(identity: TabIdentity, options: EngineStartOptions = {}) {
    this.identity = identity;
    this.options = options;
    this.state = engineState(identity);
  }

  /**
   * Returns the session state set by the test.
   *
   * @param peer - Correspondent.
   * @returns The serialized state, or `null`.
   */
  getSerializedSessionState(peer: string): string | null {
    return this.sessionStates.get(peer) ?? null;
  }

  /**
   * Returns fixed associated data when a session state was set.
   *
   * @param peer - Correspondent.
   * @returns 64 zero bytes, or `null`.
   */
  getSessionAssociatedData(peer: string): Uint8Array | null {
    return this.sessionStates.has(peer) ? new Uint8Array(64) : null;
  }

  /**
   * Counts the request.
   *
   * @returns Whether the fake was reconnecting.
   */
  reconnectNow(): boolean {
    this.reconnectRequests += 1;
    return this.state.connection.status === 'reconnecting';
  }

  /**
   * Returns the key last marked verified.
   *
   * @param peer - Correspondent.
   * @returns The key, or `null`.
   */
  getVerifiedIdentityKey(peer: string): Ed25519PublicKey | null {
    return this.verifiedKeys.get(peer) ?? null;
  }

  /**
   * Answers from the session, or from `relayKeys`.
   *
   * @param peer - Correspondent.
   * @returns The key, or `null` when not registered.
   */
  requestPeerIdentityKey(peer: string): Promise<Ed25519PublicKey | null> {
    this.lookups.push(peer);
    const session = Object.hasOwn(this.state.conversations, peer)
      ? (this.state.conversations[peer]?.peerIdentityKey ?? null)
      : null;
    if (session !== null) {
      return Promise.resolve(session);
    }
    const answer = this.relayKeys.get(peer) ?? null;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }

  /**
   * Marks the session key verified when it is the one given, as the engine does.
   *
   * @param peer - Correspondent.
   * @param identityKey - Key that was compared.
   * @returns The outcome.
   */
  markVerified(peer: string, identityKey: Ed25519PublicKey): Promise<VerificationOutcome> {
    const conversation = Object.hasOwn(this.state.conversations, peer)
      ? this.state.conversations[peer]
      : undefined;
    if (conversation?.peerIdentityKey == null) {
      return Promise.resolve('no-session');
    }
    if (conversation.peerIdentityKey !== identityKey) {
      return Promise.resolve('identity-key-mismatch');
    }
    this.verifiedKeys.set(peer, identityKey);
    this.publish({
      conversations: {
        ...this.state.conversations,
        [peer]: { ...conversation, verification: 'verified', identityKeyChanged: false },
      },
    });
    return Promise.resolve('verified');
  }

  /**
   * Withdraws the verification, as the engine does.
   *
   * @param peer - Correspondent.
   * @returns Whether a session exists.
   */
  markUnverified(peer: string): Promise<boolean> {
    const conversation = Object.hasOwn(this.state.conversations, peer)
      ? this.state.conversations[peer]
      : undefined;
    if (conversation?.peerIdentityKey == null) {
      return Promise.resolve(false);
    }
    this.verifiedKeys.delete(peer);
    this.publish({
      conversations: {
        ...this.state.conversations,
        [peer]: { ...conversation, verification: 'unverified' },
      },
    });
    return Promise.resolve(true);
  }

  /**
   * Returns the current snapshot.
   *
   * @returns The snapshot.
   */
  getState(): ConversationEngineState {
    return this.state;
  }

  /**
   * Subscribes to snapshots.
   *
   * @param listener - Called with each snapshot.
   * @returns The unsubscribe function.
   */
  subscribe(listener: (state: ConversationEngineState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Subscribes to events.
   *
   * @param listener - Called with each event.
   * @returns The unsubscribe function.
   */
  onEvent(listener: (event: ConversationEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Relay access handed out by `getServerViewRelay`; `null` by default. */
  serverViewRelay: FakeServerViewRelay | null = null;

  /**
   * Returns the relay access, as the real engine does once its client exists.
   *
   * @returns The fake relay access, or `null`.
   */
  getServerViewRelay(): FakeServerViewRelay | null {
    return this.serverViewRelay;
  }

  /**
   * Counts the call.
   *
   * @returns Resolves at once.
   */
  start(): Promise<void> {
    this.calls.start += 1;
    return Promise.resolve();
  }

  /**
   * Counts the call.
   *
   * @returns Resolves at once.
   */
  stop(): Promise<void> {
    this.calls.stop += 1;
    return Promise.resolve();
  }

  /**
   * Counts the call.
   *
   * @returns Resolves at once.
   */
  leave(): Promise<void> {
    this.calls.leave += 1;
    return Promise.resolve();
  }

  /**
   * Records the message.
   *
   * @param peer - Correspondent.
   * @param text - Text.
   * @returns A fixed identifier.
   */
  sendMessage(peer: string, text: string): Promise<string> {
    this.sent.push({ peer, text });
    return Promise.resolve('sent-1');
  }

  /**
   * Turns the capricious network on or off; off releases every held envelope.
   *
   * @param enabled - New state.
   */
  setCapriciousNetwork(enabled: boolean): void {
    this.publish({
      capriciousNetwork: {
        enabled,
        held: enabled ? this.state.capriciousNetwork.held : [],
      },
    });
  }

  /**
   * Removes a held envelope, as if it were sent.
   *
   * @param messageId - Message the envelope carries.
   */
  releaseHeldEnvelope(messageId: string): void {
    this.calls.release.push(messageId);
    this.dropFromHeld(messageId);
  }

  /**
   * Removes a held envelope, as if it were lost.
   *
   * @param messageId - Message the envelope carries.
   * @returns Resolves at once.
   */
  dropHeldEnvelope(messageId: string): Promise<void> {
    this.calls.drop.push(messageId);
    this.dropFromHeld(messageId);
    return Promise.resolve();
  }

  /**
   * Takes an envelope out of the held list.
   *
   * @param messageId - Message the envelope carries.
   */
  private dropFromHeld(messageId: string): void {
    const { enabled, held } = this.state.capriciousNetwork;
    this.publish({
      capriciousNetwork: { enabled, held: held.filter((entry) => entry.messageId !== messageId) },
    });
  }

  /**
   * Publishes a new snapshot inside React's `act`.
   *
   * @param change - Fields to override.
   */
  publish(change: Partial<ConversationEngineState>): void {
    this.state = { ...this.state, ...change };
    act(() => {
      for (const listener of this.listeners) {
        listener(this.state);
      }
    });
  }

  /**
   * Publishes a new connection status.
   *
   * @param connection - The status.
   */
  connect(connection: EngineConnection): void {
    this.publish({ connection });
  }
}

/**
 * A factory that records every engine it builds.
 *
 * @returns The factory and the list of engines, newest last.
 */
export function fakeEngineFactory(): { factory: EngineFactory; engines: FakeEngine[] } {
  const engines: FakeEngine[] = [];
  return {
    engines,
    factory: (identity, options) => {
      const engine = new FakeEngine(identity, options);
      engines.push(engine);
      return engine;
    },
  };
}
