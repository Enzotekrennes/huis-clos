/**
 * Named constants of the Double Ratchet: limits on skipped message keys,
 * counter range and the HKDF context labels.
 *
 * Changing any value here changes the wire behaviour or the derived keys, so
 * two peers must run the same constants.
 */

/**
 * Largest gap, in messages of one receiving chain, that a single message may
 * force the receiver to skip (`MAX_SKIP` of the specification).
 *
 * Each skipped message costs one HMAC and one stored key, so the bound stops a
 * forged header from triggering unbounded work and storage. 1000 is the
 * example value of the specification; a two-person demo never loses that many
 * messages in a row.
 */
export const MAX_SKIP = 1000;

/**
 * Largest number of skipped message keys kept in a session, all chains
 * together. Beyond it the oldest keys are deleted first.
 *
 * A stored key is a liability: it can still decrypt a message an attacker may
 * have recorded. The bound is twice `MAX_SKIP` because one received message
 * can skip up to `MAX_SKIP` keys at the end of the previous chain and
 * `MAX_SKIP` more in the new one; this guarantees a message never evicts the
 * keys it has just stored.
 */
export const MAX_SKIPPED_MESSAGE_KEYS = 2 * MAX_SKIP;

/** Largest message number or chain length a header can carry (unsigned 32-bit field). */
export const MAX_MESSAGE_NUMBER = 0xffff_ffff;

/**
 * HKDF `info` of KDF_RK, which turns a Diffie-Hellman output into a new root
 * key and a chain key. Application-specific and distinct from every other
 * HKDF use, as the specification requires.
 */
export const ROOT_KDF_INFO = new TextEncoder().encode('huis-clos/double-ratchet/v1/root-key');

/**
 * HKDF `info` of the derivation that turns a message key into the AEAD key
 * and nonce. Distinct from {@link ROOT_KDF_INFO} for domain separation.
 */
export const MESSAGE_KDF_INFO = new TextEncoder().encode(
  'huis-clos/double-ratchet/v1/message-keys',
);

/** HMAC input that derives a message key from a chain key (recommended KDF_CK). */
export const CHAIN_KDF_MESSAGE_KEY_INPUT = Uint8Array.of(0x01);

/** HMAC input that derives the next chain key from a chain key (recommended KDF_CK). */
export const CHAIN_KDF_NEXT_CHAIN_KEY_INPUT = Uint8Array.of(0x02);
