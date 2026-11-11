/**
 * `KeyTheftStore`: observable store of the "simulate a key theft" scenario
 * for one tab.
 *
 * On `steal`, it copies the serialized session state the tab holds for one
 * correspondent and hands that copy to the stolen-state attacker. From then
 * on it has the attacker really try to decrypt every message of the
 * conversation, those already there and those that come later, and publishes
 * for each one what the attacker obtained. Nothing is marked by rule:
 * `readable` means an AEAD decryption by the attacker succeeded and gave a
 * text, `unreadable` that it really tried and failed or that none of the
 * stolen keys applies, and an entry for which there is no verdict to show is
 * `not-evaluated` and counted apart.
 *
 * Data only: no React, no DOM. It reads the conversation engine and never
 * writes to it; the copy and everything derived from it live in the memory of
 * this object and nowhere else (no key store, no relay), so a reload of the
 * tab ends the simulation. The store also returns to `idle` by itself when
 * the engine closes or shows no session any more with the correspondent. It
 * does not detect a session that the engine replaces by another one while
 * staying open: the simulation then goes on against the copy of the replaced
 * session, and the messages of the new one are unreadable for the attacker.
 */
import {
  stealState,
  tryToRead,
  type AttackerTrace,
  type ObservedPeriod,
  type StolenStateAttacker,
} from '../../protocol/attacker/index.ts';
import { DoubleRatchetError, type RatchetMessage } from '../../protocol/double-ratchet/index.ts';
import { systemRandomSource, type RandomSource } from '../../protocol/primitives/index.ts';
import {
  ConversationError,
  decodePayload,
  decodePlaintext,
  type ConversationEngineState,
  type ConversationMessage,
  type ConversationState,
} from '../conversation/index.ts';
import type {
  KeyTheftCounts,
  KeyTheftMessage,
  KeyTheftPeriodCounts,
  KeyTheftRecovery,
  KeyTheftSource,
  KeyTheftState,
  KeyTheftStoreOptions,
  KeyTheftVerdict,
  StealOutcome,
} from './types.ts';

/** State of a store that simulates nothing. */
const IDLE_STATE: KeyTheftState = { status: 'idle' };

/** An entry already built for a message, kept so the message is not tried again. */
interface EvaluatedMessage {
  /** Payload the entry was built from. */
  readonly payload: string | null;
  /** What the simulation says about the message. */
  readonly entry: KeyTheftMessage;
}

/** Everything the store holds about the theft in progress. Contains secret keys. */
interface Theft {
  readonly peer: string;
  readonly stolenAt: number;
  readonly stolenSessionState: string;
  /** Attacker after its latest attempt. */
  attacker: StolenStateAttacker;
  /** Keys of the messages that were in the conversation when the state was copied. */
  readonly knownAtTheft: ReadonlySet<string>;
  /** Entries already built, by message key. */
  readonly evaluated: Map<string, EvaluatedMessage>;
  /** Removes the subscription to the engine. */
  readonly unsubscribe: () => void;
}

/**
 * Names a message of a conversation; engine identifiers are unique per
 * direction only.
 *
 * @param message - Message of the conversation.
 * @returns Its key.
 */
function messageKey(message: Pick<ConversationMessage, 'id' | 'direction'>): string {
  return `${message.direction}:${message.id}`;
}

/**
 * Returns what the engine state shows of the conversation with a
 * correspondent. A pseudo is chosen by a third party and may be the name of a
 * property that every object inherits (`constructor`, `toString`,
 * `__proto__`…): only an own entry of the record counts, whatever the record
 * inherits and whether it has a prototype or not.
 *
 * @param engineState - Snapshot of the engine.
 * @param peer - Pseudo of the correspondent.
 * @returns The conversation, or `undefined` when the record has no entry
 *   under that pseudo.
 */
function conversationWith(
  engineState: ConversationEngineState,
  peer: string,
): ConversationState | undefined {
  return Object.hasOwn(engineState.conversations, peer)
    ? engineState.conversations[peer]
    : undefined;
}

/**
 * Tells whether the engine runs a session with a correspondent: it is not
 * closed and its state shows a session for that conversation. A connection
 * being re-established counts as running. This is the one rule that says
 * whether a theft can be simulated: `canSteal` exposes it, `steal` applies
 * it, and the simulation ends when it stops holding.
 *
 * @param engineState - Snapshot of the engine.
 * @param peer - Pseudo of the correspondent.
 * @returns Whether there is a session a theft can be simulated on.
 */
function runsSessionWith(engineState: ConversationEngineState, peer: string): boolean {
  return (
    engineState.connection.status !== 'closed' &&
    conversationWith(engineState, peer)?.hasSession === true
  );
}

/**
 * Builds the entry of a message.
 *
 * @param message - Message of the conversation.
 * @param period - Whether it was there when the state was copied.
 * @param verdict - What the simulation says about it.
 * @param trace - Trace of the attempt; `null` when none was made.
 * @returns The entry.
 */
function toEntry(
  message: ConversationMessage,
  period: ObservedPeriod,
  verdict: KeyTheftVerdict,
  trace: AttackerTrace | null,
): KeyTheftMessage {
  return { id: message.id, direction: message.direction, period, verdict, trace };
}

/**
 * Counts the messages of one period by verdict.
 *
 * @param messages - Evaluated messages.
 * @param period - Period to count.
 * @returns The three counters of that period.
 */
function countPeriod(
  messages: readonly KeyTheftMessage[],
  period: ObservedPeriod,
): KeyTheftPeriodCounts {
  const count = (status: KeyTheftVerdict['status']): number =>
    messages.filter((message) => message.period === period && message.verdict.status === status)
      .length;
  return {
    readable: count('readable'),
    unreadable: count('unreadable'),
    notEvaluated: count('not-evaluated'),
  };
}

/**
 * Counts the messages by verdict, overall and by period. An entry without a
 * verdict is counted apart: it never adds to `readable` or `unreadable`.
 *
 * @param messages - Evaluated messages.
 * @returns The counters.
 */
function countMessages(messages: readonly KeyTheftMessage[]): KeyTheftCounts {
  const beforeTheft = countPeriod(messages, 'before-theft');
  const afterTheft = countPeriod(messages, 'after-theft');
  return {
    total: messages.length,
    readable: beforeTheft.readable + afterTheft.readable,
    unreadable: beforeTheft.unreadable + afterTheft.unreadable,
    notEvaluated: beforeTheft.notEvaluated + afterTheft.notEvaluated,
    beforeTheft,
    afterTheft,
  };
}

/**
 * Locates the two moments at which the session heals; see `KeyTheftRecovery`.
 *
 * @param messages - Evaluated messages, in conversation order.
 * @returns The identifiers of the two messages, `null` for each one not there yet.
 */
function locateRecovery(messages: readonly KeyTheftMessage[]): KeyTheftRecovery {
  const firstOutOfReach = (direction: KeyTheftMessage['direction']): string | null =>
    messages.find(
      (message) =>
        message.direction === direction &&
        message.period === 'after-theft' &&
        message.verdict.status === 'unreadable' &&
        message.verdict.reason === 'RATCHET_KEY_AFTER_THEFT',
    )?.id ?? null;
  return {
    victimMessageId: firstOutOfReach('sent'),
    peerMessageId: firstOutOfReach('received'),
  };
}

/**
 * Builds the published state of a theft in progress.
 *
 * @param theft - Theft in progress.
 * @param messages - Entries of the conversation, in conversation order.
 * @returns The `stolen` state.
 */
function toStolenState(theft: Theft, messages: readonly KeyTheftMessage[]): KeyTheftState {
  return {
    status: 'stolen',
    peer: theft.peer,
    stolenAt: theft.stolenAt,
    stolenSessionState: theft.stolenSessionState,
    messages,
    counts: countMessages(messages),
    recovery: locateRecovery(messages),
  };
}

/**
 * Key-theft simulation of one tab.
 *
 * `subscribe` and `getState` fit React's `useSyncExternalStore`. Listeners
 * run synchronously and must not throw.
 */
export class KeyTheftStore {
  private state: KeyTheftState = IDLE_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly random: RandomSource;

  /** Theft in progress; `null` while the store is idle. */
  private theft: Theft | null = null;

  /**
   * Builds an idle store; nothing is read from the engine until `steal()`.
   *
   * @param source - Conversation engine of the tab (the victim).
   * @param options - Optional clock and random source.
   */
  constructor(
    private readonly source: KeyTheftSource,
    options: KeyTheftStoreOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? systemRandomSource;
  }

  /**
   * Returns the current state.
   *
   * @returns The state; the same object until something changes.
   */
  getState(): KeyTheftState {
    return this.state;
  }

  /**
   * Subscribes to state changes.
   *
   * @param listener - Called after each change; read `getState()` from it.
   * @returns A function that removes the subscription.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Tells whether a theft can be simulated right now on the session with a
   * correspondent: the engine is not closed and its state shows a session
   * with that correspondent. `steal` applies this very rule before copying
   * anything; the interface uses it to enable its button, or to say why the
   * button is disabled.
   *
   * The field `hasSession` of the engine state does not answer alone: an
   * engine closed without erasing its data (stopped, or closed because the
   * same identity connected elsewhere) goes on showing it `true`.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns `true` while the running engine holds a session with the
   *   correspondent, a connection being re-established included; `false`
   *   when no session was opened with this correspondent or when the engine
   *   is closed. `steal(peer)` answers `NO_SESSION` whenever this is `false`.
   * @remarks A plain read of the engine's current state snapshot: it
   *   subscribes to nothing, copies no key, changes nothing in this store
   *   and notifies no one, so it may be called while rendering. The answer
   *   follows the engine's state, not this store's: the store does not
   *   notify when it changes, so a component that shows it must re-render on
   *   the engine's snapshots.
   */
  canSteal(peer: string): boolean {
    return runsSessionWith(this.source.getState(), peer);
  }

  /**
   * Copies the state of the session with a correspondent, as it is right
   * now, and starts evaluating the conversation against that copy. A theft
   * already in progress is replaced: its copy and its verdicts are dropped,
   * and one new state is published.
   *
   * @param peer - Pseudo of the correspondent.
   * @returns `{ ok: true }`, or `{ ok: false, reason: 'NO_SESSION' }` when
   *   `canSteal(peer)` is `false` (no session was opened, or the engine is
   *   closed), or when the engine hands out no session although its state
   *   shows one; the state is then left as it was.
   * @throws {DoubleRatchetError} `INVALID_STATE` when the engine hands out a
   *   session state the Double Ratchet does not accept (never in practice);
   *   a theft already in progress is then left as it was.
   * @remarks Reads the engine and subscribes to it. The real session is not
   *   modified, nothing is written to the key store and nothing is sent.
   */
  steal(peer: string): StealOutcome {
    if (!this.canSteal(peer)) {
      return { ok: false, reason: 'NO_SESSION' };
    }
    const engineState = this.source.getState();
    const stolenSessionState = this.source.getSerializedSessionState(peer);
    const associatedData = this.source.getSessionAssociatedData(peer);
    if (stolenSessionState === null || associatedData === null) {
      return { ok: false, reason: 'NO_SESSION' };
    }
    const attacker = stealState(stolenSessionState, associatedData, this.random);
    this.theft?.unsubscribe();
    const theft: Theft = {
      peer,
      stolenAt: this.now(),
      stolenSessionState,
      attacker,
      knownAtTheft: new Set((conversationWith(engineState, peer)?.messages ?? []).map(messageKey)),
      evaluated: new Map(),
      unsubscribe: this.source.subscribe((next) => {
        this.follow(next);
      }),
    };
    this.theft = theft;
    this.publish(toStolenState(theft, this.evaluate(theft, engineState)));
    return { ok: true };
  }

  /**
   * Ends the simulation: the copy, the attacker's keys and every verdict are
   * dropped, the subscription to the engine is removed and the state returns
   * to `idle`. Does nothing on an idle store.
   *
   * The store does the same by itself when the engine closes or shows no
   * session any more with the correspondent. It does not when the engine
   * replaces the session by another one while staying open: that is not
   * detected, and the simulation goes on against the copy of the replaced
   * session (see `KeyTheftState`).
   */
  reset(): void {
    if (this.theft === null) {
      return;
    }
    this.theft.unsubscribe();
    this.theft = null;
    this.publish(IDLE_STATE);
  }

  /**
   * Reacts to a new snapshot of the engine: ends the simulation when the
   * engine is closed or shows no session any more with the correspondent,
   * otherwise has the attacker try the messages it has not tried yet and
   * publishes the state when an entry was added, replaced or moved.
   *
   * @param engineState - New snapshot of the engine.
   */
  private follow(engineState: ConversationEngineState): void {
    const { theft } = this;
    if (theft === null) {
      return;
    }
    if (!runsSessionWith(engineState, theft.peer)) {
      // The engine is closed (stopped, room left, refused) or the session
      // was erased: a copy of it must not stay in this store. A session
      // replaced by another one is not seen here: the rule still holds.
      this.reset();
      return;
    }
    const messages = this.evaluate(theft, engineState);
    const previous = this.state.status === 'stolen' ? this.state.messages : null;
    const unchanged =
      previous?.length === messages.length &&
      messages.every((message, index) => message === previous[index]);
    if (!unchanged) {
      this.publish(toStolenState(theft, messages));
    }
  }

  /**
   * Lists what the simulation says about every message of the stolen
   * conversation, having the attacker try those it has not tried yet.
   *
   * @param theft - Theft in progress; its attacker advances on a new attempt.
   * @param engineState - Snapshot of the engine.
   * @returns One entry per message, in conversation order.
   */
  private evaluate(theft: Theft, engineState: ConversationEngineState): KeyTheftMessage[] {
    const conversation = conversationWith(engineState, theft.peer)?.messages ?? [];
    return conversation.map((message) => this.entryOf(theft, message));
  }

  /**
   * Returns the entry of a message, building it when the message is new. A
   * message keeps its entry for as long as its payload is the same: the
   * attacker gives the same answer however often it is asked.
   *
   * @param theft - Theft in progress; its attacker advances on a new attempt.
   * @param message - Message of the conversation.
   * @returns The entry of the message.
   */
  private entryOf(theft: Theft, message: ConversationMessage): KeyTheftMessage {
    const key = messageKey(message);
    const { payload } = message.trace;
    const known = theft.evaluated.get(key);
    if (known?.payload === payload) {
      return known.entry;
    }
    const period: ObservedPeriod = theft.knownAtTheft.has(key) ? 'before-theft' : 'after-theft';
    const entry = this.attempt(theft, message, period);
    theft.evaluated.set(key, { payload, entry });
    return entry;
  }

  /**
   * Has the attacker try one message, when there is something to try.
   *
   * @param theft - Theft in progress; its attacker is replaced by the one the
   *   attempt returns.
   * @param message - Message of the conversation.
   * @param period - Whether it was there when the state was copied.
   * @returns The entry of the message: `readable` or `unreadable` according
   *   to what the attempt gave, `not-evaluated` when there is no verdict.
   */
  private attempt(
    theft: Theft,
    message: ConversationMessage,
    period: ObservedPeriod,
  ): KeyTheftMessage {
    const { payload } = message.trace;
    if (payload === null) {
      return toEntry(message, period, { status: 'not-evaluated', reason: 'NO_PAYLOAD' }, null);
    }
    let ratchetMessage: RatchetMessage;
    try {
      ratchetMessage = decodePayload(payload).message;
    } catch (error) {
      if (error instanceof ConversationError || error instanceof DoubleRatchetError) {
        return toEntry(
          message,
          period,
          { status: 'not-evaluated', reason: 'INVALID_PAYLOAD' },
          null,
        );
      }
      throw error;
    }
    const { attacker, outcome, trace } = tryToRead(theft.attacker, {
      direction: message.direction === 'sent' ? 'from-victim' : 'to-victim',
      seen: period,
      message: ratchetMessage,
    });
    theft.attacker = attacker;
    if (!outcome.read) {
      return toEntry(message, period, { status: 'unreadable', reason: outcome.reason }, trace);
    }
    try {
      const { text, sentAt } = decodePlaintext(outcome.plaintext);
      return toEntry(message, period, { status: 'readable', text, sentAt }, trace);
    } catch (error) {
      if (error instanceof ConversationError) {
        // Not reachable with the conversation engine (see
        // `KeyTheftNotEvaluatedReason`). The decryption did succeed, so the
        // entry is never counted as unreadable; without a text it cannot be
        // shown as readable either.
        return toEntry(
          message,
          period,
          { status: 'not-evaluated', reason: 'INVALID_PLAINTEXT' },
          trace,
        );
      }
      throw error;
    }
  }

  /**
   * Replaces the state and notifies the listeners.
   *
   * @param state - New state.
   */
  private publish(state: KeyTheftState): void {
    this.state = state;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
