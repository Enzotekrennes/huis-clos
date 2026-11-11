/**
 * Pure helpers that turn the engine state and the visitor's input into what
 * the room screens display. No React, no protocol: they read the snapshot and
 * the shared formats, and decide nothing the engine already decides.
 *
 * Exposes `PSEUDO_SUGGESTIONS`, `validatePseudo`, `otherParticipants`,
 * `selectPeer`, `messageByteLength`, `isDisplayableTime` and
 * `MESSAGE_LIMIT_WARNING_RATIO`.
 */
import type { ConversationEngineState } from '../../features/conversation/index.ts';
import { PSEUDO_PATTERN } from '../../shared/limits.ts';

/** Pseudos offered as cards on the entry screen, in the order of the demo. */
export const PSEUDO_SUGGESTIONS = ['Alice', 'Bob'] as const;

/** Why a pseudo typed by the visitor cannot be used. */
export type PseudoProblem = 'empty' | 'invalid';

/**
 * Checks a pseudo against the format the relay accepts (`PSEUDO_PATTERN`).
 *
 * @param pseudo - Value typed by the visitor, already trimmed.
 * @returns `null` when it can be used; `empty` or `invalid` otherwise.
 */
export function validatePseudo(pseudo: string): PseudoProblem | null {
  if (pseudo === '') {
    return 'empty';
  }
  return PSEUDO_PATTERN.test(pseudo) ? null : 'invalid';
}

/** A correspondent the conversation screen can talk to, and whether they are connected. */
export interface SelectedPeer {
  /** Pseudo of the correspondent. */
  readonly pseudo: string;
  /** Whether the relay currently sees them connected. */
  readonly online: boolean;
}

/**
 * Every participant of the room but the local one, in the relay's order.
 *
 * @param state - Engine snapshot.
 * @returns The other participants with their presence; empty before the
 *   relay announces anyone.
 */
export function otherParticipants(state: ConversationEngineState): SelectedPeer[] {
  return state.participants
    .filter((participant) => !participant.isSelf)
    .map((participant) => ({ pseudo: participant.pseudo, online: participant.online }));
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
  recency: Readonly<Record<string, number>>,
  pseudo: string,
): readonly [number, number] {
  const last = state.conversations[pseudo]?.messages.at(-1);
  return [recency[pseudo] ?? -Infinity, last?.timestamp ?? -Infinity];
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
  recency: Readonly<Record<string, number>>,
  pseudos: readonly string[],
): string | undefined {
  let best: string | undefined;
  let bestRank: readonly [number, number] = [-Infinity, -Infinity];
  for (const pseudo of pseudos) {
    if ((state.conversations[pseudo]?.messages.length ?? 0) === 0) {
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
 * Picks the correspondent the conversation screen shows, in this order:
 * 1. the one the visitor chose in this tab, while they are still in the room;
 * 2. else the other participant whose conversation holds the most recent message;
 * 3. else the first other participant online;
 * 4. else the first other participant.
 * Before the relay announces the participants (just after a reload), the same
 * rules apply to the conversations restored from the key store, shown offline.
 *
 * @param state - Engine snapshot.
 * @param chosen - Pseudo the visitor picked in this tab, or `null`.
 * @param recency - Arrival order of the last live message, by pseudo.
 * @returns The correspondent, or `null` while nobody else is in the room.
 */
export function selectPeer(
  state: ConversationEngineState,
  chosen: string | null,
  recency: Readonly<Record<string, number>>,
): SelectedPeer | null {
  const others = otherParticipants(state);
  if (others.length > 0) {
    const byPseudo = (pseudo: string | undefined) =>
      others.find((participant) => participant.pseudo === pseudo);
    return (
      byPseudo(chosen ?? undefined) ??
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
    chosen !== null && restored.includes(chosen)
      ? chosen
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
