/**
 * Public API of the fingerprint layer: the safety number two correspondents
 * compare to check that nobody stands between them.
 *
 * `computeSafetyNumber` derives 60 decimal digits from the two Ed25519
 * identity public keys, the same on both sides whatever the order of the
 * keys; `formatSafetyNumber` displays them as 12 groups of 5. The derivation
 * and its differences with the safety number of Signal are documented in
 * `fingerprint.ts`.
 *
 * Built on the public API of the primitives only; no DOM, no network, no
 * storage. The rest of the code base imports from this file only.
 *
 * @packageDocumentation
 */
export {
  SAFETY_NUMBER_DIGITS,
  SAFETY_NUMBER_GROUP_COUNT,
  SAFETY_NUMBER_GROUP_DIGITS,
  SAFETY_NUMBER_LABEL,
  computeSafetyNumber,
  formatSafetyNumber,
  type SafetyNumber,
} from './fingerprint.ts';
