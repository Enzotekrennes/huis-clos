/**
 * Public API of the key-theft simulation: an observable store that copies
 * the session state of the tab at the instant of the click and shows,
 * message by message, what an attacker holding that copy really manages to
 * decrypt, and the components that display it.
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
 * The React components display that state and compute nothing: the banner
 * at the top of the conversation (`KeyTheftBanner`), the marks the
 * simulation adds to the thread (`TheftTag`, `TheftNote`, `TheftSeparator`,
 * `RecoveryMark`) and the attacker's attempt step by step under a message
 * (`AttackerTraceDisclosure`). Their texts come from the app dictionaries
 * through `KeyTheftStrings`. The store and the types use no React.
 *
 * The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export {
  AttackerTraceDisclosure,
  type AttackerTraceDisclosureProps,
} from './AttackerTraceDisclosure.tsx';
export {
  KeyTheftBanner,
  type KeyTheftBannerProps,
  type KeyTheftStrings,
} from './KeyTheftBanner.tsx';
export { KeyTheftStore } from './store.ts';
export {
  RecoveryMark,
  TheftNote,
  TheftSeparator,
  TheftTag,
  type RecoveryMarkProps,
  type TheftSeparatorProps,
  type TheftVerdictProps,
} from './TheftMarks.tsx';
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
