/**
 * Pure helpers that turn the engine state and the visitor's input into what
 * the room screens display. No React, no protocol: they read the snapshot and
 * the shared formats, and decide nothing the engine already decides.
 *
 * Exposes `PSEUDO_SUGGESTIONS`, `validatePseudo`, `otherParticipants`,
 * `conversationWith`, `selectPeer`, `messageByteLength`, `isDisplayableTime` and
 * `MESSAGE_LIMIT_WARNING_RATIO`.
 */
import type {
  ConversationEngineState,
  ConversationState,
} from '../../features/conversation/index.ts';
import { PSEUDO_PATTERN } from '../../shared/limits.ts';

/** Pseudos offered as cards on the entry screen, in the order of the demo. */
export const PSEUDO_SUGGESTIONS = ['Alice', 'Bob'] as const;

/**
 * Longest pseudo the relay accepts, to tell a length problem from a
 * character problem. `PSEUDO_PATTERN` stays the rule; a unit test checks
 * that this number matches it.
 */
export const PSEUDO_MAX_LENGTH = 24;

/** Why a pseudo typed by the visitor cannot be used. */
export type PseudoProblem = 'empty' | 'tooLong' | 'invalid';

/**
 * Checks a pseudo against the format the relay accepts (`PSEUDO_PATTERN`).
 *
 * @param pseudo - Value typed by the visitor, already trimmed.
 * @returns `null` when it can be used; `empty`, `tooLong` (more than
 *   `PSEUDO_MAX_LENGTH` characters) or `invalid` (a character outside the
 *   format) otherwise.
 */
export function validatePseudo(pseudo: string): PseudoProblem | null {
  if (pseudo === '') {
    return 'empty';
  }
  if (PSEUDO_PATTERN.test(pseudo)) {
    return null;
  }
  return pseudo.length > PSEUDO_MAX_LENGTH ? 'tooLong' : 'invalid';
}

/** A correspondent the conversation screen can talk to, and whether they are connected. */
export interface SelectedPeer {
  /** Pseudo of the correspondent. */
  readonly pseudo: string;
  /** Whether the relay currently sees them connected. */
  readonly online: boolean;
}

/**
 * Every participant of the room a conversation can be held with, in the
 * relay's order: all but the local one, and an intruder (the relay announces
 * it with the role `intruder`) only once a conversation with it holds a
 * message. The intruder is never offered to start a conversation; but when it
 * writes, its message is real and must be readable, under its own pseudo.
 *
 * @param state - Engine snapshot.
 * @returns The other participants with their presence; empty before the
 *   relay announces anyone.
 */
export function otherParticipants(state: ConversationEngineState): SelectedPeer[] {
  return state.participants
    .filter(
      (participant) =>
        !participant.isSelf &&
        (participant.role !== 'intruder' ||
          (conversationWith(state, participant.pseudo)?.messages.length ?? 0) > 0),
    )
    .map((participant) => ({ pseudo: participant.pseudo, online: participant.online }));
}

/**
 * Reads the conversation with a correspondent. A pseudo can be any name the
 * shared format allows, `constructor` or `__proto__` included, so only own
 * entries of the record count: never something inherited from
 * `Object.prototype`.
 *
 * @param state - Engine snapshot.
 * @param pseudo - Correspondent.
 * @returns The conversation, or `undefined` while none is loaded.
 */
export function conversationWith(
  state: ConversationEngineState,
  pseudo: string,
): ConversationState | undefined {
  return Object.hasOwn(state.conversations, pseudo) ? state.conversations[pseudo] : undefined;
}

/**
 * How recent a conversation is, to compare two of them: first the order in
 * which this tab saw its last message arrive or leave (live messages), then
 * the timestamp of its last message (history restored from the key store).
 *
 * @param state - Engine snapshot.
 * @param recency - Arrival order of the last live message, by pseudo.
 * @param pseudo - Correspondent.
 * @returns `[arrival order, last timestamp]`; `-Infinity` where unknown.
 */
function recencyOf(
  state: ConversationEngineState,
  recency: ReadonlyMap<string, number>,
  pseudo: string,
): readonly [number, number] {
  const last = conversationWith(state, pseudo)?.messages.at(-1);
  return [recency.get(pseudo) ?? -Infinity, last?.timestamp ?? -Infinity];
}

/**
 * Picks the most recent conversation among some correspondents.
 *
 * @param state - Engine snapshot.
 * @param recency - Arrival order of the last live message, by pseudo.
 * @param pseudos - Candidates.
 * @returns The candidate whose conversation holds the most recent message,
 *   or `undefined` when none has any message.
 */
function mostRecent(
  state: ConversationEngineState,
  recency: ReadonlyMap<string, number>,
  pseudos: readonly string[],
): string | undefined {
  let best: string | undefined;
  let bestRank: readonly [number, number] = [-Infinity, -Infinity];
  for (const pseudo of pseudos) {
    if ((conversationWith(state, pseudo)?.messages.length ?? 0) === 0) {
      continue;
    }
    const rank = recencyOf(state, recency, pseudo);
    if (
      best === undefined ||
      rank[0] > bestRank[0] ||
      (rank[0] === bestRank[0] && rank[1] > bestRank[1])
    ) {
      best = pseudo;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * Picks the correspondent the conversation screen shows. The one already
 * shown stays as long as they are in the room: only the visitor changes it.
 * Otherwise (nothing shown yet, or the one shown left the list), in order:
 * 1. the other participant whose conversation holds the most recent message;
 * 2. else the first other participant online;
 * 3. else the first other participant.
 * Before the relay announces the participants (just after a reload), the same
 * rules apply to the conversations restored from the key store, shown offline.
 *
 * @param state - Engine snapshot.
 * @param current - Pseudo shown in this tab, or `null` when none is yet.
 * @param recency - Arrival order of the last live message, by pseudo.
 * @returns The correspondent, or `null` while nobody else is in the room.
 */
export function selectPeer(
  state: ConversationEngineState,
  current: string | null,
  recency: ReadonlyMap<string, number>,
): SelectedPeer | null {
  const others = otherParticipants(state);
  if (others.length > 0) {
    const byPseudo = (pseudo: string | undefined) =>
      others.find((participant) => participant.pseudo === pseudo);
    return (
      byPseudo(current ?? undefined) ??
      byPseudo(
        mostRecent(
          state,
          recency,
          others.map((participant) => participant.pseudo),
        ),
      ) ??
      others.find((participant) => participant.online) ??
      others[0] ??
      null
    );
  }
  const restored = Object.keys(state.conversations);
  const pseudo =
    current !== null && restored.includes(current)
      ? current
      : (mostRecent(state, recency, restored) ?? restored[0]);
  return pseudo === undefined ? null : { pseudo, online: false };
}

/** Encoder reused for every length check. */
const UTF8 = new TextEncoder();

/**
 * Size of a message as the engine limits it: bytes of its UTF-8 encoding.
 *
 * @param text - Message text.
 * @returns Number of bytes.
 */
export function messageByteLength(text: string): number {
  return UTF8.encode(text).length;
}

/**
 * Tells whether a message timestamp can be shown as a date. A received
 * timestamp is chosen by the sender: it can be anything a number holds,
 * including values a `Date` refuses (beyond ±8.64e15 ms).
 *
 * @param timestamp - Unix milliseconds.
 * @returns Whether `new Date(timestamp)` is a valid date.
 */
export function isDisplayableTime(timestamp: number): boolean {
  return Number.isFinite(new Date(timestamp).getTime());
}

/**
 * Share of `MAX_MESSAGE_TEXT_BYTES` above which the composer shows a byte
 * counter: far enough from the limit for nobody to see it while chatting,
 * close enough to warn before a long paste is refused.
 */
export const MESSAGE_LIMIT_WARNING_RATIO = 0.8;
