/**
 * Safety number of a conversation: 60 decimal digits derived from the two
 * Ed25519 identity public keys, which both correspondents compute on their
 * own device and compare out of band. Equal numbers mean both ends hold the
 * same two keys, hence that nobody substituted a key in between.
 *
 * Exposes `computeSafetyNumber`, `formatSafetyNumber`, the `SafetyNumber`
 * type and the constants of the format. Built on the primitives API only
 * (HKDF-SHA-256, byte concatenation); no primitive is implemented here, and
 * nothing here touches the DOM, the network or a store.
 *
 * Derivation:
 *
 * 1. the two 32-byte keys are put in ascending byte order, so the result
 *    does not depend on who computes it;
 * 2. `HKDF-SHA-256(input = lower || higher, salt = empty, info =
 *    SAFETY_NUMBER_LABEL, length = 60)` gives 60 bytes;
 * 3. each run of 5 bytes, read as a big-endian integer and reduced modulo
 *    100 000, gives one group of 5 digits; 12 groups make the number.
 *
 * HKDF is used as a hash with a built-in version label and an output of the
 * needed length: its inputs are public, nothing here is secret. Changing the
 * label changes every number, which is how a later version of the derivation
 * would be told apart from this one.
 *
 * Differences with the safety number of Signal, which this one imitates in
 * form only:
 *
 * - Signal hashes each party separately (version, identity key and a stable
 *   identifier of the account) and shows the two 30-digit halves side by
 *   side in sorted order. Here a single derivation covers both keys: there
 *   is no "my half", and a change of either key changes all 60 digits.
 * - Signal binds each half to the account identifier. Here only the keys go
 *   in: a pseudo is an ephemeral label the relay hands out, so the number
 *   says "these two keys", not "these two pseudos".
 * - Signal iterates SHA-512 5 200 times to make the search for a key with a
 *   look-alike number more expensive. Here the derivation runs once.
 * - Signal's identity keys are Curve25519 keys with a type byte; here they
 *   are the raw Ed25519 public keys the application publishes.
 *
 * The reduction modulo 100 000 of a 40-bit value is very slightly biased
 * (2^40 is not a multiple of 100 000), as in Signal: the first 27 776 values
 * of a group are about one part in ten million more likely than the others.
 * This does not help anyone forge a matching number.
 */
import { concatBytes, hkdfSha256, type Ed25519PublicKey } from '../primitives/index.ts';

/**
 * HKDF `info` of the derivation: an ASCII string that names this application
 * and the version of the safety number. Changing it changes every number,
 * hence the fixed vector of the tests.
 */
export const SAFETY_NUMBER_LABEL = 'HuisClos_SafetyNumber_v1';

/** Number of digits in one displayed group. */
export const SAFETY_NUMBER_GROUP_DIGITS = 5;

/** Number of groups in a safety number. */
export const SAFETY_NUMBER_GROUP_COUNT = 12;

/** Number of digits in a safety number: 12 groups of 5. */
export const SAFETY_NUMBER_DIGITS = SAFETY_NUMBER_GROUP_COUNT * SAFETY_NUMBER_GROUP_DIGITS;

/**
 * Number of derived bytes turned into one group: 40 bits, far more than the
 * 16.6 bits five decimal digits hold, so the reduction is almost unbiased.
 */
const BYTES_PER_GROUP = 5;

/** One more than the largest value of a group: groups are reduced modulo it. */
const GROUP_MODULUS = 10 ** SAFETY_NUMBER_GROUP_DIGITS;

/** Number of values one byte can take; base of the big-endian reading. */
const BYTE_RADIX = 256;

/** Safety number of a conversation, ready to compare and to display. */
export interface SafetyNumber {
  /** The 60 decimal digits, without separator; compare numbers on this field. */
  readonly digits: string;
  /** The same digits as 12 groups of 5, in order, for display. */
  readonly groups: readonly string[];
}

/**
 * Orders two keys as byte strings.
 *
 * @param first - One key.
 * @param second - Another key of the same length.
 * @returns A negative number when `first` sorts before `second`, a positive
 *   one when it sorts after, 0 when both hold the same bytes.
 */
function compareKeys(first: Ed25519PublicKey, second: Ed25519PublicKey): number {
  for (let index = 0; index < first.length; index += 1) {
    const difference = (first[index] ?? 0) - (second[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * Turns 5 derived bytes into one group of digits.
 *
 * @param bytes - Exactly `BYTES_PER_GROUP` bytes.
 * @returns Their big-endian value modulo 100 000, as 5 digits with leading zeros.
 */
function toGroup(bytes: Uint8Array): string {
  // 40 bits fit exactly in a double: no rounding, no big integer needed.
  let value = 0;
  for (const byte of bytes) {
    value = value * BYTE_RADIX + byte;
  }
  return String(value % GROUP_MODULUS).padStart(SAFETY_NUMBER_GROUP_DIGITS, '0');
}

/**
 * Computes the safety number of the conversation between two identities.
 *
 * The order of the arguments does not matter: each correspondent passes its
 * own key and the key it holds for the other, and both get the same number
 * exactly when they hold the same two keys.
 *
 * @param firstIdentityKey - Ed25519 identity public key of one correspondent.
 * @param secondIdentityKey - Ed25519 identity public key of the other one.
 * @returns The number: 60 digits, also split in 12 groups of 5. Identical
 *   inputs always give the same number.
 */
export function computeSafetyNumber(
  firstIdentityKey: Ed25519PublicKey,
  secondIdentityKey: Ed25519PublicKey,
): SafetyNumber {
  const [lower, higher] =
    compareKeys(firstIdentityKey, secondIdentityKey) <= 0
      ? [firstIdentityKey, secondIdentityKey]
      : [secondIdentityKey, firstIdentityKey];
  const derived = hkdfSha256({
    inputKeyMaterial: concatBytes(lower, higher),
    salt: new Uint8Array(0),
    info: new TextEncoder().encode(SAFETY_NUMBER_LABEL),
    length: SAFETY_NUMBER_GROUP_COUNT * BYTES_PER_GROUP,
  });
  const groups: string[] = [];
  for (let offset = 0; offset < derived.length; offset += BYTES_PER_GROUP) {
    groups.push(toGroup(derived.subarray(offset, offset + BYTES_PER_GROUP)));
  }
  return { digits: groups.join(''), groups };
}

/**
 * Formats a safety number for display or for reading aloud.
 *
 * @param safetyNumber - Number to format.
 * @returns The 12 groups separated by single spaces, e.g. `"01234 56789 …"`.
 */
export function formatSafetyNumber(safetyNumber: SafetyNumber): string {
  return safetyNumber.groups.join(' ');
}
