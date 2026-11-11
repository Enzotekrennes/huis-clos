/**
 * Public API of the identity verification (data side): an observable store
 * that shows, for each correspondent of the tab, the safety number to
 * compare and where the conversation stands.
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
 * No React and no component here; the panel that displays this state lives
 * beside it. The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export { VerificationStore } from './store.ts';
export type {
  CorrespondentVerification,
  IdentityKeyLookup,
  IdentityKeyLookupOutcome,
  IdentityKeySource,
  VerificationSource,
  VerificationState,
  VerificationStatus,
} from './types.ts';
