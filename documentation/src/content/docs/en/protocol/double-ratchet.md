---
title: Double Ratchet
description: How every message gets its own key, how the keys are renewed at each change of speaker, and how lost, late and replayed messages are handled.
---

Once X3DH has given both tabs the same secret, the Double Ratchet takes over. It combines two mechanisms:

- a **symmetric ratchet**: each message advances a chain of keys by one step, and a step cannot be undone;
- a **Diffie-Hellman ratchet**: each change of speaker mixes a fresh key exchange into the chains.

The code is in `src/protocol/double-ratchet/`. It follows the pseudo-code of the [Double Ratchet specification](https://signal.org/docs/specifications/doubleratchet/), without header encryption.

## The session state

Each side keeps a [`RatchetState`](/en/reference/protocol/double-ratchet/interfaces/ratchetstate/):

| Field                                            | Specification name | Content                                           |
| ------------------------------------------------ | ------------------ | ------------------------------------------------- |
| `dhSelf`                                         | DHs                | Local ratchet key pair (X25519)                   |
| `dhRemotePublicKey`                              | DHr                | Ratchet public key of the correspondent           |
| `rootKey`                                        | RK                 | Root key                                          |
| `sendingChainKey`, `receivingChainKey`           | CKs, CKr           | Chain keys                                        |
| `sendingMessageNumber`, `receivingMessageNumber` | Ns, Nr             | Message counters of the current chains            |
| `previousSendingChainLength`                     | PN                 | Length of the previous sending chain              |
| `skippedMessageKeys`                             | MKSKIPPED          | Keys set aside for messages that have not arrived |

The state is never modified. [`encrypt`](/en/reference/protocol/double-ratchet/functions/encrypt/) and [`decrypt`](/en/reference/protocol/double-ratchet/functions/decrypt/) take a state and return a new one. A decryption that fails throws and returns nothing, so the caller simply keeps the state it had.

## Starting from X3DH

- The initiator ([`initInitiator`](/en/reference/protocol/double-ratchet/functions/initinitiator/)) draws its first ratchet key pair, computes a Diffie-Hellman exchange with the correspondent's **signed prekey**, which serves as their first ratchet key, and derives its first sending chain. It can encrypt at once.
- The responder ([`initResponder`](/en/reference/protocol/double-ratchet/functions/initresponder/)) starts with its signed prekey pair as ratchet key and the X3DH secret as root key. It cannot encrypt before it has decrypted a first message (`SENDING_CHAIN_NOT_READY`).

## The three derivations

| Name        | Input                           | Function                                     | Output                                     |
| ----------- | ------------------------------- | -------------------------------------------- | ------------------------------------------ |
| KDF_RK      | Root key, Diffie-Hellman output | HKDF-SHA-256, the root key as salt, 64 bytes | New root key, new chain key                |
| KDF_CK      | Chain key                       | HMAC-SHA-256 over `0x01` and over `0x02`     | Message key, next chain key                |
| Cipher keys | Message key                     | HKDF-SHA-256, zero salt, 56 bytes            | XChaCha20-Poly1305 key (32) and nonce (24) |

Each HKDF use has its own `info` label, so the same input never gives the same output in two places.

## Sending a message

1. KDF_CK turns the sending chain key into a message key and the next chain key. The state keeps only the next one.
2. The header is built: the local ratchet public key, PN and the message number N.
3. The message key gives the cipher key and the nonce.
4. The plaintext is encrypted. The associated data is the AD of X3DH followed by the 40 encoded bytes of the header, so the header and both identity keys are authenticated with the ciphertext.

Sending draws no randomness: new ratchet keys are generated when receiving.

## Receiving a message

[`decrypt`](/en/reference/protocol/double-ratchet/functions/decrypt/) looks at the header and takes one of three paths.

- **The key was set aside.** A key stored for this ratchet key and this message number is used and removed.
- **The header shows a new ratchet key.** This is the Diffie-Hellman ratchet step:
  1. the keys of the messages still missing in the previous chain (up to PN) are set aside;
  2. a Diffie-Hellman exchange between the local ratchet key and the new remote key goes through KDF_RK and gives the new receiving chain;
  3. a new local ratchet key pair is drawn;
  4. a second exchange, with the new pair, goes through KDF_RK and gives the next sending chain.
- **Same ratchet key.** The receiving chain advances to the message number, setting aside the keys of the messages it skips.

Then the message key decrypts the ciphertext. Nothing is committed if authentication fails.

## Lost, late and replayed messages

- **Out of order.** A message that arrives after a later one is decrypted with the key that was set aside for it.
- **Lost.** A key set aside for a message that never arrives stays in the state.
- **Bounds.** One message may force at most [`MAX_SKIP`](/en/reference/protocol/double-ratchet/variables/max_skip/) keys (1 000) to be skipped in one chain, otherwise it is refused (`TOO_MANY_SKIPPED_MESSAGES`): a forged header cannot trigger unbounded work. A session keeps at most [`MAX_SKIPPED_MESSAGE_KEYS`](/en/reference/protocol/double-ratchet/variables/max_skipped_message_keys/) keys (2 000), all chains together; beyond that the oldest are deleted first.
- **Replayed.** A message number already consumed in the current chain is refused before any derivation (`DUPLICATE_MESSAGE`). A replay from a closed chain fails authentication (`AUTHENTICATION_FAILED`).
- **Altered.** Any change to the ciphertext, the header or the associated data fails authentication. The message is discarded and the session keeps working.

These properties are covered by property-based tests (reordering, loss, replay, alteration) and by the published vectors.

## Why stolen keys stop working

A chain key gives the keys that follow it, never the ones before: a message key that was used and erased cannot be recomputed. And each Diffie-Hellman ratchet step depends on a private key drawn after the previous one. The [Key theft](/en/protocol/key-theft/) page shows both effects on a real copy of the state.

## On the wire

The header travels in clear, in 40 bytes: the ratchet public key (32), PN (4, unsigned big-endian) and N (4, unsigned big-endian). See [`encodeHeader`](/en/reference/protocol/double-ratchet/functions/encodeheader/).

What a tab hands to the relay is an **envelope payload**, a byte string in unpadded base64url:

| Size       | Field                                                 |
| ---------- | ----------------------------------------------------- |
| 1          | Format version                                        |
| 1          | Type: `0x01` initial, `0x02` normal                   |
| 73         | X3DH initial header, in initial messages only         |
| 40         | Double Ratchet header                                 |
| 16 or more | Ciphertext followed by its 16-byte authentication tag |

Everything in it is public: keys the relay already knows, counters and ciphertext.

The plaintext that is encrypted is itself structured: a version byte, the sending time (8 bytes, Unix milliseconds) and the text in UTF-8, at most 8 KiB. The sending time lets the recipient display messages in the order they were written when the network delivers them out of order. It is what the sender declares: the app never keeps a time more than five minutes ahead of the local clock ([`MAX_CLOCK_LEAD_MS`](/en/reference/features/conversation/variables/max_clock_lead_ms/)).

## Storing the state

[`serializeState`](/en/reference/protocol/double-ratchet/functions/serializestate/) writes a state as canonical JSON with hexadecimal byte fields: one state has exactly one text. [`deserializeState`](/en/reference/protocol/double-ratchet/functions/deserializestate/) refuses anything that is not in that exact form or is internally inconsistent. The text contains every secret of the session and stays in the browser.

## Deviations from the specification

- **No header encryption.** Headers are sent in clear and authenticated. The relay can therefore read, in each envelope, the sender's ratchet public key and the two counters.
- **XChaCha20-Poly1305** instead of the recommended AES-256-CBC with HMAC-SHA-256. See [Primitives](/en/protocol/primitives/).
- **Replays are named.** The specification's flow would derive a key and fail authentication; here a consumed message number is refused first, with a reason the interface can explain. The outcome is the same: the message is discarded and the state is unchanged.
- **Traces keep secrets in memory.** As for X3DH, each operation returns an educational trace that holds the keys it used. The interface keeps it in memory to display it; only its public part is stored.
