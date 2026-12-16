/**
 * Byte strings signed with the Ed25519 identity key towards the relay.
 *
 * Exposes `encodeChallengeMessage`, the message a client signs to prove it
 * holds the identity key of a pseudo, and `encodeSignedPrekeyMessage`, the
 * message the signed prekey signature covers. The client signs them and the
 * relay verifies them; neither side signs anything else with that key here.
 *
 * @packageDocumentation
 */

/**
 * Domain-separation prefix of the challenge message. The relay chooses the
 * nonce, so without a fixed prefix it could make a client sign arbitrary
 * bytes, such as a prekey of its own. A prefixed message is never 32 bytes
 * long, so it can never be mistaken for a signed prekey message.
 */
const CHALLENGE_DOMAIN = 'huis-clos/relay-auth/v1';

/**
 * Builds the message signed to answer a relay challenge.
 *
 * The room and the pseudo are bound into the message so a signature cannot be
 * replayed in another room or for another pseudo. Neither can contain a line
 * feed, which keeps the encoding unambiguous.
 *
 * @param roomId - Room identifier, in the `ROOM_ID_PATTERN` format.
 * @param pseudo - Pseudo being registered or authenticated.
 * @param nonce - Raw nonce received in the `challenge` frame.
 * @returns The UTF-8 bytes of `domain LF roomId LF pseudo LF` followed by the
 *   nonce.
 */
export function encodeChallengeMessage(
  roomId: string,
  pseudo: string,
  nonce: Uint8Array,
): Uint8Array {
  const prefix = new TextEncoder().encode(`${CHALLENGE_DOMAIN}\n${roomId}\n${pseudo}\n`);
  const message = new Uint8Array(prefix.length + nonce.length);
  message.set(prefix);
  message.set(nonce, prefix.length);
  return message;
}

/**
 * Builds the message covered by the signed prekey signature: the raw 32-byte
 * X25519 public key, as in the X3DH specification (`Sig(IK, Encode(SPK))`).
 *
 * @param signedPrekey - Raw X25519 public key of the signed prekey.
 * @returns The bytes to sign or verify.
 */
export function encodeSignedPrekeyMessage(signedPrekey: Uint8Array): Uint8Array {
  return signedPrekey;
}
