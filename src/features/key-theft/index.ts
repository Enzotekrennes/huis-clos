/**
 * Public API of the key-theft simulation (data side): an observable store
 * that copies the session state of the tab at the instant of the click and
 * shows, message by message, what an attacker holding that copy really
 * manages to decrypt.
 *
 * `KeyTheftStore` takes the conversation engine of the tab; `canSteal(peer)`
 * tells whether a theft can be simulated, `steal(peer)` starts the simulation
 * (typed refusal without a session), `reset()` ends it, and it ends by itself
 * when the engine closes or shows no session any more with the correspondent.
 * Its state lists every entry of the conversation as `readable` (with the
 * text the attacker recovered), `unreadable` (with the typed reason of the
 * failed attempt) or `not-evaluated` (with the typed reason there is no
 * verdict to show), the instant of the theft, counters and the two messages
 * at which the session heals. Nothing is persisted and the real session is
 * never modified.
 *
 * No React and no component here; the panel that displays this state lives
 * beside it. The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export { KeyTheftStore } from './store.ts';
export type {
  KeyTheftCounts,
  KeyTheftMessage,
  KeyTheftNotEvaluatedReason,
  KeyTheftPeriodCounts,
  KeyTheftRecovery,
  KeyTheftSource,
  KeyTheftState,
  KeyTheftStoreOptions,
  KeyTheftUnreadableReason,
  KeyTheftVerdict,
  StealOutcome,
} from './types.ts';
