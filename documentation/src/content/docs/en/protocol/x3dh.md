---
title: X3DH
description: How two tabs agree on a shared secret through the relay, even when one of them is offline, and what this implementation changes from the specification.
---

X3DH (Extended Triple Diffie-Hellman) lets Alice open a conversation with Bob while Bob is offline. Bob publishes public keys in advance; Alice combines them with her own keys and obtains a secret that Bob will be able to compute too, from the header of her first message.

The code is in `src/protocol/x3dh/`. It follows revision 1 of the [X3DH specification](https://signal.org/docs/specifications/x3dh/), with the deviations listed at the end of this page.

## What each tab publishes

When a tab enters a room, it generates its keys locally and sends the public halves to the relay.

| Key                    | Type    | Role                                                                                                      |
| ---------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| Identity key (IK)      | Ed25519 | Long-term key of the tab identity. Signs the signed prekey; converted to X25519 for two of the exchanges. |
| Signed prekey (SPK)    | X25519  | Published with its Ed25519 signature by the identity key, so the relay cannot replace it unnoticed.       |
| One-time prekeys (OPK) | X25519  | A stock of keys, each handed out once.                                                                    |

The private halves stay in the browser ([`RecipientPrivateKeys`](/en/reference/protocol/x3dh/interfaces/recipientprivatekeys/)); what is uploaded is [`PublishedKeys`](/en/reference/protocol/x3dh/interfaces/publishedkeys/). The two shapes are separate types so that private material cannot be sent by mistake.

In the app, the signed prekey always has the identifier 1 and is never rotated. A tab publishes 10 one-time prekeys and tops the stock back up to 10 when it falls under 5.

## Alice opens the session

Alice asks the relay for Bob's **prekey bundle**: his identity key, his signed prekey with its signature, and one one-time prekey, which the relay deletes as it serves it. When Bob's stock is empty the bundle carries none.

[`initiateX3dh`](/en/reference/protocol/x3dh/functions/initiatex3dh/) then runs these steps:

1. **Check the signature** of Bob's signed prekey with Bob's identity key. On failure nothing else runs: no key is drawn, no exchange is computed (`INVALID_PREKEY_SIGNATURE`).
2. **Draw an ephemeral key pair** EK_A (X25519).
3. **Compute the Diffie-Hellman exchanges**:

   | Exchange | Alice's private key                    | Bob's public key                               |
   | -------- | -------------------------------------- | ---------------------------------------------- |
   | DH1      | Identity key IK_A, converted to X25519 | Signed prekey SPK_B                            |
   | DH2      | Ephemeral key EK_A                     | Identity key IK_B, converted to X25519         |
   | DH3      | Ephemeral key EK_A                     | Signed prekey SPK_B                            |
   | DH4      | Ephemeral key EK_A                     | One-time prekey OPK_B, when the bundle has one |

4. **Derive the shared secret** SK, 32 bytes: HKDF-SHA-256 over a constant prefix of 32 bytes `0xFF` followed by DH1, DH2, DH3 and DH4 when present, with a salt of 32 zero bytes and the `info` string [`X3DH_INFO`](/en/reference/protocol/x3dh/variables/x3dh_info/).
5. **Build the associated data** AD: Alice's identity public key followed by Bob's, 64 bytes. The Double Ratchet authenticates every message against it.

Alice gets SK, AD and an [`InitialHeader`](/en/reference/protocol/x3dh/interfaces/initialheader/): her identity key, her ephemeral public key and the identifiers of the prekeys she used.

## Bob answers

Alice's first message carries the initial header in clear. [`respondX3dh`](/en/reference/protocol/x3dh/functions/respondx3dh/) computes the same exchanges from the other side, with Bob's private keys and the public keys of the header, and derives the same SK and AD.

It refuses a header that names a signed prekey Bob does not hold (`UNKNOWN_SIGNED_PREKEY`) or a one-time prekey he does not hold (`UNKNOWN_ONE_TIME_PREKEY`): never issued, or already used and deleted, which is what a replayed first message looks like.

A header is not authenticated by itself: anyone can produce one. What proves that the sender holds the keys it claims is that the first message decrypts under the resulting secret. The app therefore adopts a new session only if its first message decrypts, and deletes the private one-time prekey in the same local write as that message.

Until Bob has answered, each message Alice sends carries the initial header again, so any of them can open the session if the first one is lost.

## What the signature proves, and what it does not

A valid signature proves that the bundle is self-consistent: the signed prekey belongs to the identity key next to it. It does not prove whose identity key that is. A relay can serve a complete bundle of its own, correctly signed. Only the comparison of identity keys outside the relay detects that: see [Safety numbers](/en/protocol/verification/) and [The intruder](/en/protocol/intruder/).

## Two tabs open at the same time

If Alice and Bob each open a session before receiving the other's first message, both sides must end up on the same one. The rule: the session opened by the identity whose public key is the smaller byte string is kept. Both sides know both keys, so both reach the same answer. The message that opened the losing session is rejected by the winner (`SESSION_SUPERSEDED`), and messages the loser had encrypted in its own session are marked as failed.

## On the wire

In an envelope, the initial header takes 73 bytes: the sender's identity key (32), the ephemeral key (32), the identifier of the signed prekey (4), a flag telling whether a one-time prekey was used (1) and its identifier (4). The layout of a whole envelope is on the [Double Ratchet](/en/protocol/double-ratchet/#on-the-wire) page.

## Deviations from the specification

- **Ed25519 identity keys instead of XEdDSA.** The signed prekey is signed with Ed25519, and the identity key is converted to X25519 for DH1 and DH2. See [Primitives](/en/protocol/primitives/).
- **Raw key encoding.** `Encode(PK)` is the 32 raw bytes of the key, without the leading curve-type byte the specification recommends: the app uses a single curve.
- **Ephemeral secrets are kept for display.** The specification deletes the ephemeral private key and the Diffie-Hellman outputs once SK is computed. Here they are copied into the returned trace, which the interface shows in Teaching mode. The trace stays in the memory of the tab and is never persisted, but while it is there, the forward secrecy of the specification does not hold for that tab.
- **No first ciphertext in this module.** The module stops at SK, AD and the header. Encrypting the first message belongs to the Double Ratchet.
- **The signed prekey is never rotated.** A tab keeps the one it generated when it entered the room.

The prefix of 32 bytes `0xFF` exists in the specification for domain separation with XEdDSA. It is kept although XEdDSA is not used, to stay byte-compatible with the specified key derivation.
