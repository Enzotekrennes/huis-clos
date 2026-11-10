/**
 * Data model of X3DH: the recipient's private key material, what it publishes,
 * the prekey bundle an initiator fetches, and the initial header sent back.
 *
 * Private and public shapes are separate types on purpose: nothing typed
 * `RecipientPrivateKeys`, `SignedPrekeyPair` or `OneTimePrekeyPair` may leave
 * the browser; `PublishedKeys`, `PrekeyBundle` and `InitialHeader` hold public
 * values only. Wire formats are defined elsewhere.
 */
import type {
  Ed25519KeyPair,
  Ed25519PublicKey,
  X25519KeyPair,
  X25519PublicKey,
} from '../primitives/index.ts';

/**
 * Identifier of a prekey, unique among the prekeys of one recipient: a
 * non-negative safe integer chosen by the recipient. It only lets the initial
 * header say which prekey was used.
 */
export type PrekeyId = number;

/** Signed prekey with its private half (specification: SPK). Stays local. */
export interface SignedPrekeyPair {
  /** Identifier published with the key. */
  readonly id: PrekeyId;
  /** X25519 key pair. */
  readonly keyPair: X25519KeyPair;
  /** Ed25519 signature of `Encode(publicKey)` by the owner's identity key (64 bytes). */
  readonly signature: Uint8Array;
}

/** One-time prekey with its private half (specification: OPK). Stays local. */
export interface OneTimePrekeyPair {
  /** Identifier published with the key. */
  readonly id: PrekeyId;
  /** X25519 key pair. */
  readonly keyPair: X25519KeyPair;
}

/**
 * Everything a recipient keeps locally to answer initial messages. Contains
 * private keys: never send or log it.
 */
export interface RecipientPrivateKeys {
  /** Long-term Ed25519 identity key pair (specification: IK). */
  readonly identityKeyPair: Ed25519KeyPair;
  /** Current signed prekey. */
  readonly signedPrekey: SignedPrekeyPair;
  /** One-time prekeys not used yet; the caller removes each one after use. */
  readonly oneTimePrekeys: readonly OneTimePrekeyPair[];
}

/** Public half of a signed prekey, with its signature. */
export interface SignedPrekeyPublic {
  /** Identifier to echo in the initial header. */
  readonly id: PrekeyId;
  /** X25519 public key. */
  readonly publicKey: X25519PublicKey;
  /** Ed25519 signature of `Encode(publicKey)` by the owner's identity key (64 bytes). */
  readonly signature: Uint8Array;
}

/** Public half of a one-time prekey. */
export interface OneTimePrekeyPublic {
  /** Identifier to echo in the initial header. */
  readonly id: PrekeyId;
  /** X25519 public key. */
  readonly publicKey: X25519PublicKey;
}

/** What a recipient uploads to the server (specification §3.2). Public values only. */
export interface PublishedKeys {
  /** Ed25519 identity public key. */
  readonly identityKey: Ed25519PublicKey;
  /** Signed prekey and its signature. */
  readonly signedPrekey: SignedPrekeyPublic;
  /** Every one-time prekey on offer; the server hands each one out once. */
  readonly oneTimePrekeys: readonly OneTimePrekeyPublic[];
}

/**
 * Prekey bundle the server hands to an initiator (specification §3.3). Comes
 * from the network: treat every field as attacker-chosen.
 */
export interface PrekeyBundle {
  /** Recipient's Ed25519 identity public key. */
  readonly identityKey: Ed25519PublicKey;
  /** Recipient's signed prekey and its signature. */
  readonly signedPrekey: SignedPrekeyPublic;
  /** One of the recipient's one-time prekeys, or `null` when none is left. */
  readonly oneTimePrekey: OneTimePrekeyPublic | null;
}

/**
 * What the initiator transmits so the recipient can derive the same key
 * (specification §3.3, without the first ciphertext, which belongs to the
 * layer above). Public values only.
 */
export interface InitialHeader {
  /** Initiator's Ed25519 identity public key (IK_A). */
  readonly identityKey: Ed25519PublicKey;
  /** Initiator's ephemeral X25519 public key (EK_A). */
  readonly ephemeralKey: X25519PublicKey;
  /** Identifier of the recipient's signed prekey that was used. */
  readonly signedPrekeyId: PrekeyId;
  /** Identifier of the one-time prekey that was used, or `null` when the bundle had none. */
  readonly oneTimePrekeyId: PrekeyId | null;
}
