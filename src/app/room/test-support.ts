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
  RoomParticipant,
} from '../../features/conversation/index.ts';
import type { TabIdentity } from '../../features/keystore/index.ts';
import type { EngineFactory, EngineHandle } from './engine-host.ts';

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
 * @returns The participant.
 */
export function participant(pseudo: string, online: boolean, isSelf = false): RoomParticipant {
  return { pseudo, online, isSelf };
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
  private state: ConversationEngineState;
  private readonly listeners = new Set<(state: ConversationEngineState) => void>();
  private readonly eventListeners = new Set<(event: ConversationEvent) => void>();

  /**
   * Builds an engine in the `starting` state.
   *
   * @param identity - Room and pseudo.
   */
  constructor(identity: TabIdentity) {
    this.identity = identity;
    this.state = engineState(identity);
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
    factory: (identity) => {
      const engine = new FakeEngine(identity);
      engines.push(engine);
      return engine;
    },
  };
}
