---
title: The protocol at a glance
description: The two phases of the protocol, X3DH then the Double Ratchet, who holds which key, and how this implementation differs from Signal.
---

Two people who have never talked agree on a secret through a server they do not trust, then use that secret to give every message a key of its own. The first step is **X3DH**, the second the **Double Ratchet**. Both come from the public specifications of the Signal protocol.

![Sequence diagram with three lanes, Alice's tab, the relay and Bob's tab. Key agreement: each tab publishes its public keys, the relay hands Bob's bundle to Alice, Alice computes up to four Diffie-Hellman exchanges and derives the shared secret SK, and her first message lets Bob compute the same SK. Messages: each message key comes from a chain key, the relay forwards header and ciphertext, and a new ratchet key in a header renews the root key and both chains.](../../../../../../docs/assets/protocol.svg)

## Three actors

| Actor       | Holds                                                 | Never holds                                       |
| ----------- | ----------------------------------------------------- | ------------------------------------------------- |
| Alice's tab | Her private keys, the session state, the plaintext    | Bob's private keys                                |
| Bob's tab   | His private keys, the session state, the plaintext    | Alice's private keys                              |
| The relay   | Public keys, encrypted envelopes waiting for delivery | Any private key, any shared secret, any plaintext |

## Two phases

1. **Key agreement (X3DH).** Each tab publishes public keys on the relay. To write to Bob, Alice fetches his keys, checks a signature, computes three or four Diffie-Hellman exchanges and derives a 32-byte shared secret. Her first message carries what Bob needs to compute the same secret, even if he was offline. See [X3DH](/en/protocol/x3dh/).
2. **Messages (Double Ratchet).** The shared secret seeds a chain of keys. Each message is encrypted with a key used once; each change of speaker mixes a fresh Diffie-Hellman exchange into the keys. See [Double Ratchet](/en/protocol/double-ratchet/).

Around them:

- [Primitives](/en/protocol/primitives/): the five cryptographic building blocks and why these ones.
- [What the relay sees](/en/protocol/relay-visibility/): the server side of the same exchange.
- [Safety numbers](/en/protocol/verification/): how two people check that the relay did not swap a key.
- [Key theft](/en/protocol/key-theft/): what a copy of the session state can and cannot read.
- [The intruder](/en/protocol/intruder/): a relay that hands out the wrong keys, on demand.

## Where the code is

The protocol is a TypeScript library under `src/protocol/`, in five layers. It is pure and synchronous: no DOM, no network, no storage. Each layer is used through its `index.ts`.

| Layer                 | Folder                         | Reference                                                         |
| --------------------- | ------------------------------ | ----------------------------------------------------------------- |
| Primitives            | `src/protocol/primitives/`     | [protocol/primitives](/en/reference/protocol/primitives/)         |
| X3DH                  | `src/protocol/x3dh/`           | [protocol/x3dh](/en/reference/protocol/x3dh/)                     |
| Double Ratchet        | `src/protocol/double-ratchet/` | [protocol/double-ratchet](/en/reference/protocol/double-ratchet/) |
| Safety number         | `src/protocol/fingerprint/`    | [protocol/fingerprint](/en/reference/protocol/fingerprint/)       |
| Stolen-state attacker | `src/protocol/attacker/`       | [protocol/attacker](/en/reference/protocol/attacker/)             |

Every operation of X3DH and of the Double Ratchet returns, with its result, an **educational trace**: the list of steps it executed with their inputs and outputs. The interface shows these traces in Teaching mode. A trace contains secrets and never leaves the tab.

## Test vectors

The primitives are checked against published vectors: RFC 7748 (X25519), RFC 8032 (Ed25519), RFC 5869 (HKDF), RFC 4231 (HMAC) and the CFRG draft of XChaCha20-Poly1305.

The Signal specifications publish no test vectors for X3DH or the Double Ratchet. The project therefore publishes its own, in `test-vectors/`: deterministic files produced from fixed seeds, replayed by the test suite, with a `README.md` that describes every field. They pin the behaviour of this implementation; they do not prove conformance to Signal.

## Differences with Signal

All deliberate, and each one explained on its page:

| Topic                    | Signal specification                      | Here                                                           |
| ------------------------ | ----------------------------------------- | -------------------------------------------------------------- |
| Identity key             | X25519 key that also signs, with XEdDSA   | Ed25519 key that signs, converted to X25519 for Diffie-Hellman |
| Encoding of a public key | A type byte, then the key                 | The 32 raw bytes                                               |
| Message encryption       | AES-256-CBC with HMAC-SHA-256 recommended | XChaCha20-Poly1305, key and nonce derived from the message key |
| Headers                  | Optional header encryption                | Headers in clear, authenticated                                |
| Ephemeral secrets        | Deleted once used                         | Copied into the educational trace, in memory                   |
| Signed prekey            | Rotated periodically                      | Never rotated                                                  |
| Safety number            | One half per party, 5 200 hash iterations | One derivation over both keys, computed once                   |
