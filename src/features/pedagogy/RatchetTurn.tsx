/**
 * Thin marker in the thread where the Diffie-Hellman ratchet turned: a new
 * key pair was drawn and mixed into the root key, so the following messages
 * use keys the previous ones cannot compute.
 *
 * Exposes `RatchetTurn` and its props. Shown in teaching mode only, before
 * the message that turned the ratchet (see `ratchetTurnOf`).
 */
import type { PedagogyStrings } from './strings.ts';

/** Props of `RatchetTurn`. */
export interface RatchetTurnProps {
  /** Pseudo of the one whose turn it is. */
  readonly who: string;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * Renders the marker and its one-sentence explanation.
 *
 * @returns The separator.
 */
export function RatchetTurn({ who, strings }: RatchetTurnProps) {
  return (
    // Not live: switching the teaching mode on must not read every marker.
    <div className="ratchet-turn" aria-live="off">
      <p className="ratchet-turn__title">{strings.turn.title(who)}</p>
      <p className="ratchet-turn__explain">{strings.turn.explain}</p>
    </div>
  );
}
