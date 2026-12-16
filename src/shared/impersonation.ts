/**
 * The one rule of a room's malicious mode: whose keys are served, and who an
 * envelope is delivered to, while an intruder impersonates a participant.
 *
 * Exposes the `Impersonation` type and `actualCounterpart`. The relay applies
 * the rule to key bundles, identity keys and envelopes; the simulated relay
 * of the engine tests applies the same function, so both behave alike.
 * Nothing here reads a table or sends a frame.
 *
 * @packageDocumentation
 */

/** Malicious mode of a room: which pseudo stands in for which. */
export interface Impersonation {
  /** Pseudo registered with the role `intruder`. */
  readonly intruder: string;
  /** Pseudo of the participant the intruder impersonates. */
  readonly target: string;
}

/**
 * Tells which participant the relay really uses when one participant names
 * another, to get its keys or to send it an envelope.
 *
 * Without malicious mode it is the participant that was named. With it, the
 * intruder takes the place of its target for everyone but the intruder
 * itself: the intruder that names its target deals with the real one.
 *
 * @param requester - Pseudo of the participant that asks or sends.
 * @param named - Pseudo it names: the owner of the keys it asks for, or the
 *   recipient of its envelope.
 * @param impersonation - Malicious mode of the room, `null` when it is off.
 * @returns `named`, or the intruder when `named` is its target and
 *   `requester` is someone else.
 */
export function actualCounterpart(
  requester: string,
  named: string,
  impersonation: Impersonation | null,
): string {
  if (
    impersonation !== null &&
    named === impersonation.target &&
    requester !== impersonation.intruder
  ) {
    return impersonation.intruder;
  }
  return named;
}
