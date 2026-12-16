/**
 * Public API of the identity verification: an observable store that shows,
 * for each correspondent of the tab, the safety number to compare and where
 * the conversation stands, and the components that display it.
 *
 * `VerificationStore` takes the conversation engine of the tab. Its state
 * lists every correspondent with its safety number (60 digits in 12 groups,
 * from the identity key of the session, or before any session from the key
 * the relay announces once `lookUpIdentityKey` asked for it), its status
 * (`unverified`, `verified`, or `key-changed` when a confirmed key was
 * replaced) and, in that last case, the number that had been confirmed.
 * `markVerified` and `markUnverified` record the visitor's decision, which
 * the engine stores with the session.
 *
 * The React components are presentation only: `SafetyNumberPanel` shows the
 * number, the status and the actions of one correspondent (`PanelNotice`
 * names the notice it can carry), and `VerificationBadge` the compact status
 * of a conversation, which `displayOf` derives from the store's status and
 * the visitor's "they differ" report (`VerificationDisplay`). Their texts
 * come from the app dictionaries through `VerificationStrings`. The store and
 * the types use no React.
 *
 * The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export {
  SafetyNumberPanel,
  type PanelNotice,
  type SafetyNumberPanelProps,
  type VerificationStrings,
} from './SafetyNumberPanel.tsx';
export { VerificationStore } from './store.ts';
export {
  VerificationBadge,
  displayOf,
  type VerificationBadgeProps,
  type VerificationDisplay,
} from './VerificationBadge.tsx';
export type {
  CorrespondentVerification,
  IdentityKeyLookup,
  IdentityKeyLookupOutcome,
  IdentityKeySource,
  VerificationSource,
  VerificationState,
  VerificationStatus,
} from './types.ts';
