/**
 * Public API of the stolen-state attacker, the model behind the "simulate a
 * key theft" scenario.
 *
 * `stealState` builds a passive attacker from a copy of one peer's serialized
 * Double Ratchet state; `tryToRead` has it really try to decrypt one observed
 * message and returns the next attacker, the outcome (plaintext, or a typed
 * reason) and an educational trace. Whether a message is readable is always
 * the result of that execution, never of a rule.
 *
 * Built on the public APIs of the primitives and of the Double Ratchet only;
 * no DOM, no network, no storage. The rest of the code base imports from this
 * file only.
 *
 * @packageDocumentation
 */
export { stealState, tryToRead } from './attacker.ts';
export type {
  AttackerOutcomeStep,
  AttackerTrace,
  AttackerTraceStep,
  HeldMessageKeyStep,
  StolenSendingChainStep,
  VictimCopyDecryptStep,
} from './trace.ts';
export type {
  ObservedDirection,
  ObservedMessage,
  ObservedPeriod,
  ReadAttempt,
  ReadOutcome,
  StolenStateAttacker,
  UnreadableReason,
} from './types.ts';
