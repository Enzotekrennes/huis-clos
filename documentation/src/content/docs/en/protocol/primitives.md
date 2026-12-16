---
title: Primitives
description: The cryptographic building blocks the protocol uses, the library that provides them, and the reasons behind each choice.
---

Nothing cryptographic is home-made. The lowest layer, `src/protocol/primitives/`, is a set of thin, typed, synchronous wrappers over the [noble](https://paulmillr.com/noble/) libraries (`@noble/curves`, `@noble/hashes`, `@noble/ciphers`). Outside this layer, one shipped file imports noble directly: the relay (`worker/room-relay.ts`), which verifies Ed25519 signatures with `@noble/curves`.

## What is used, and for what

| Need                     | Primitive               | Function                                                                                                                                                 | Used by                                               |
| ------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Diffie-Hellman           | X25519 (RFC 7748)       | [`x25519DiffieHellman`](/en/reference/protocol/primitives/functions/x25519diffiehellman/)                                                                | X3DH, the Diffie-Hellman ratchet                      |
| Signature                | Ed25519 (RFC 8032)      | [`ed25519Sign`](/en/reference/protocol/primitives/functions/ed25519sign/), [`ed25519Verify`](/en/reference/protocol/primitives/functions/ed25519verify/) | Signed prekey, relay challenge                        |
| Key derivation           | HKDF-SHA-256 (RFC 5869) | [`hkdfSha256`](/en/reference/protocol/primitives/functions/hkdfsha256/)                                                                                  | Shared secret, root chain, cipher keys, safety number |
| Chain step               | HMAC-SHA-256 (RFC 2104) | [`hmacSha256`](/en/reference/protocol/primitives/functions/hmacsha256/)                                                                                  | Symmetric chains of the Double Ratchet                |
| Authenticated encryption | XChaCha20-Poly1305      | [`aeadEncrypt`](/en/reference/protocol/primitives/functions/aeadencrypt/), [`aeadDecrypt`](/en/reference/protocol/primitives/functions/aeaddecrypt/)     | Every message                                         |

Every key is 32 bytes. A signature is 64 bytes, an AEAD nonce 24 bytes, an AEAD tag 16 bytes.

## Why noble rather than WebCrypto

The browser's WebCrypto API was set aside for four reasons:

- it is asynchronous, while the protocol is written as pure synchronous functions that can be replayed byte for byte in test vectors;
- it has no XChaCha20-Poly1305;
- it has no conversion from Ed25519 to X25519;
- it steers towards non-extractable keys, while the demo must display the keys it uses.

libsodium was set aside because it ships a heavy WebAssembly build for the same service. The noble libraries are audited, synchronous, deterministic and contain no native code.

## One identity key for signing and for Diffie-Hellman

X3DH needs an identity key that both signs the signed prekey and takes part in Diffie-Hellman exchanges. Signal does this with XEdDSA, a signature scheme for X25519 keys. No retained library provides XEdDSA, and writing it would have meant a home-made primitive.

Here the identity key is an **Ed25519** key pair:

- it signs with plain Ed25519;
- for Diffie-Hellman, it is converted to the X25519 key of the same key pair with [`ed25519PublicKeyToX25519`](/en/reference/protocol/primitives/functions/ed25519publickeytox25519/) and [`ed25519PrivateKeyToX25519`](/en/reference/protocol/primitives/functions/ed25519privatekeytox25519/), two functions the library ships.

One key pair is therefore used for both purposes, as with XEdDSA, but through the map between the two forms of the curve instead of a dedicated signature scheme. The published form of the identity key, the one users compare, is the Ed25519 public key.

## Authenticated encryption in one call

The Double Ratchet specification recommends AES-256-CBC with HMAC-SHA-256. Here one call does both jobs: XChaCha20-Poly1305.

- The key (32 bytes) and the nonce (24 bytes) are both derived from the message key with HKDF, see [`deriveCipherKeys`](/en/reference/protocol/double-ratchet/functions/derivecipherkeys/).
- A message key encrypts exactly one message, so a nonce is never reused under a key.
- Decryption returns the plaintext of an authentic message or throws. It never returns bytes that failed authentication, and the error does not say which input was wrong.

## Guard rails in the wrappers

- **Typed keys.** An X25519 key, an Ed25519 key, a shared secret and a symmetric key are distinct TypeScript types, so one cannot be passed for another. The types exist at compile time only; the `as*` constructors check the size of bytes that come from storage or from the network.
- **Low-order points.** [`x25519DiffieHellman`](/en/reference/protocol/primitives/functions/x25519diffiehellman/) refuses a peer key of low order, which would give an all-zero shared secret whatever the private key (`WEAK_PUBLIC_KEY`).
- **Strict signatures.** [`ed25519Verify`](/en/reference/protocol/primitives/functions/ed25519verify/) applies the strict decoding rules of RFC 8032 and returns `false`, without throwing, on untrusted input of the wrong shape.
- **Constant-time comparison.** [`constantTimeEqual`](/en/reference/protocol/primitives/functions/constanttimeequal/) compares byte strings without stopping at the first difference.
- **Injectable randomness.** Key generation takes a [`RandomSource`](/en/reference/protocol/primitives/type-aliases/randomsource/). Production code uses the platform generator; tests and test vectors inject a deterministic source.
- **Errors without secrets.** Every failure is a [`PrimitiveError`](/en/reference/protocol/primitives/classes/primitiveerror/) with a stable code. Its message never contains key material, plaintext or the rejected bytes.

## How they are tested

Each primitive is checked against published vectors: RFC 7748 for X25519, RFC 8032 for Ed25519, RFC 5869 for HKDF, RFC 4231 for HMAC, and the CFRG draft for XChaCha20-Poly1305. The AEAD is also tested against alteration of the ciphertext, the nonce, the associated data and the key.
