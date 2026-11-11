# Test vectors

Deterministic test vectors for the two protocols implemented in `src/protocol/`:

| File                  | Protocol                             | Generated and replayed by                                    |
| --------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `x3dh.json`           | X3DH key agreement                   | `src/protocol/x3dh/x3dh.vectors.test.ts`                     |
| `double-ratchet.json` | Double Ratchet, alone and after X3DH | `src/protocol/double-ratchet/double-ratchet.vectors.test.ts` |

> **Test keys only.** Every private key, chain key and message key in these files is public by
> definition. Never use any of them outside tests.

> **These are home-made vectors.** The Signal specifications of
> [X3DH](https://signal.org/docs/specifications/x3dh/) and of the
> [Double Ratchet](https://signal.org/docs/specifications/doubleratchet/) publish no official test
> vectors. The files are produced by this implementation from fixed seeds: they pin its behaviour
> and let a third party check an implementation of the **same parameters** (listed below). They do
> not prove conformance to Signal, and they will not match an implementation that follows Signal's
> own choices where this project departs from them (see [Differences with Signal](#differences-with-signal)).

The primitives themselves are checked against published vectors in `src/protocol/primitives/`:
RFC 7748 (X25519), RFC 8032 (Ed25519), RFC 5869 (HKDF), RFC 4231 (HMAC) and the CFRG draft of
XChaCha20-Poly1305.

## Conventions

- Every byte string is lowercase hexadecimal, without prefix or separator.
- `||` is byte concatenation.
- "Alice" opens the conversation (initiator); "Bob" was offline (recipient, responder).
- Integers are JSON numbers.

## Protocol parameters

### X3DH

| Parameter          | Value                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Curve              | X25519 (RFC 7748)                                                                           |
| Hash               | SHA-256                                                                                     |
| `info`             | ASCII `HuisClos_X3DH_X25519_SHA-256_v1`                                                     |
| Identity keys      | Ed25519 key pairs (RFC 8032), converted to X25519 for DH1 and DH2                           |
| Prekey signature   | Ed25519 signature of `Encode(SPK_B)` by `IK_B`                                              |
| `Encode(PK)`       | the 32 raw bytes of the public key, without a curve-type byte                               |
| DH1, DH2, DH3, DH4 | `DH(IK_A, SPK_B)`, `DH(EK_A, IK_B)`, `DH(EK_A, SPK_B)`, `DH(EK_A, OPK_B)` (DH4 is optional) |
| Key material       | 32 bytes `0xFF` `\|\|` DH1 `\|\|` DH2 `\|\|` DH3 [`\|\|` DH4]                               |
| Shared key SK      | HKDF-SHA-256(ikm = key material, salt = 32 zero bytes, info, length = 32)                   |
| Associated data AD | `Encode(IK_A) \|\| Encode(IK_B)`, with the Ed25519 public keys (64 bytes)                   |

### Double Ratchet

| Parameter            | Value                                                                                                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DH                   | X25519 (RFC 7748)                                                                                                                                          |
| KDF_RK               | HKDF-SHA-256(ikm = DH output, salt = root key, info = ASCII `huis-clos/double-ratchet/v1/root-key`, length = 64) = new root key (32) `\|\|` chain key (32) |
| KDF_CK               | message key = HMAC-SHA-256(key = chain key, data = `0x01`); next chain key = HMAC-SHA-256(key = chain key, data = `0x02`)                                  |
| AEAD key and nonce   | HKDF-SHA-256(ikm = message key, salt = 32 zero bytes, info = ASCII `huis-clos/double-ratchet/v1/message-keys`, length = 56) = key (32) `\|\|` nonce (24)   |
| AEAD                 | XChaCha20-Poly1305; ciphertext = encrypted bytes `\|\|` 16-byte tag                                                                                        |
| AEAD associated data | session associated data (the AD of X3DH) `\|\|` encoded header                                                                                             |
| Header encoding      | ratchet public key (32 bytes) `\|\|` PN (uint32, big-endian) `\|\|` N (uint32, big-endian): 40 bytes, sent in the clear                                    |
| Initial ratchet key  | Bob's first ratchet key pair is his signed prekey; Alice draws hers at initialization                                                                      |
| Initial root key     | SK of X3DH                                                                                                                                                 |
| MAX_SKIP             | 1000 messages per chain; at most 2000 skipped keys per session, oldest deleted first                                                                       |

## Differences with Signal

- **Identity keys (decision D4).** Signal signs prekeys with XEdDSA, which lets an X25519 identity
  key sign. Here the identity key is an Ed25519 key pair: it signs with plain Ed25519 (RFC 8032)
  and is converted to X25519 for the Diffie-Hellman exchanges. The associated data and the
  fingerprints use the Ed25519 public key.
- **Message encryption (decision D5).** The specification recommends AES-256-CBC with HMAC-SHA-256,
  both derived from the message key. Here one AEAD call does it: XChaCha20-Poly1305, with key and
  nonce derived from the message key by HKDF.
- **Headers (decision D6).** Headers travel in the clear and are authenticated as associated data.
  The header-encryption variant of the specification is not implemented.
- **`Encode(PK)`.** The 32 raw key bytes, without the leading curve-type byte the X3DH
  specification suggests.
- **Replays.** A message number already consumed in the current receiving chain is rejected before
  any key derivation (`DUPLICATE_MESSAGE`), where the specification's flow would fail authentication.
  The outcome is the same: the message is discarded and the state is unchanged.

## `x3dh.json`

Top-level fields: `description`, `warning`, `generatedBy`, `encoding`, `parameters` (the X3DH
table above, as text) and `vectors`, an array of two agreements: `with-one-time-prekey` and
`without-one-time-prekey`.

Each vector:

| Field                                            | Content                                                                                  |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `name`                                           | Name of the case                                                                         |
| `alice.identityKey.privateKey` / `publicKey`     | Alice's Ed25519 identity key pair (`IK_A`); the private key is the 32-byte seed          |
| `alice.identityKey.dhPrivateKey` / `dhPublicKey` | The same key pair converted to X25519, as used in DH1                                    |
| `alice.ephemeralKey`                             | Alice's ephemeral X25519 key pair (`EK_A`)                                               |
| `bob.identityKey`                                | Bob's identity key pair (`IK_B`), same four fields as Alice's                            |
| `bob.signedPrekey`                               | `id`, X25519 key pair (`SPK_B`) and `signature`, the Ed25519 signature of the public key |
| `bob.oneTimePrekey`                              | `id` and X25519 key pair (`OPK_B`), or `null` when the bundle has none                   |
| `initialHeader`                                  | What Alice sends: `identityKey`, `ephemeralKey`, `signedPrekeyId`, `oneTimePrekeyId`     |
| `intermediate.dh1` … `dh4`                       | Diffie-Hellman outputs; `dh4` is `null` without a one-time prekey                        |
| `intermediate.keyMaterial`                       | HKDF input: `0xFF` × 32 followed by the DH outputs                                       |
| `sharedSecret`                                   | SK, 32 bytes                                                                             |
| `associatedData`                                 | AD, 64 bytes                                                                             |

To check an implementation: rebuild every public key from its private key, verify the prekey
signature, run both sides and compare `intermediate`, `sharedSecret` and `associatedData`.

## `double-ratchet.json`

Top-level fields: `description`, `warning`, `generatedBy`, `encoding`, `parameters` (the Double
Ratchet table above, as text), and two conversations:

- `conversation`: a scripted exchange that starts from an arbitrary shared key and associated data
  (no X3DH). Its `covers` field lists the situations it goes through: several messages in a row,
  alternation, a message overtaken inside one chain, a message overtaken across a Diffie-Hellman
  ratchet step, and a lost message.
- `endToEnd`: a real X3DH agreement with a one-time prekey (`x3dh`, same fields as a vector of
  `x3dh.json` without `intermediate` and without the converted identity keys), followed by the
  first message and its reply. Its `session` starts from exactly what X3DH produced.

Both have the same three parts: `session`, `events`, `finalStates`.

### `session`: the secret inputs

| Field                                 | Content                                                                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `sharedKey`                           | Initial root key (SK of X3DH), 32 bytes                                                                                    |
| `associatedData`                      | Session associated data, prepended to every header in the AEAD (64 bytes)                                                  |
| `bobRatchetKeyPair`                   | Bob's initial ratchet key pair (his signed prekey)                                                                         |
| `aliceRatchetPrivateKeys`             | Every ratchet private key Alice generates, in order: the first at initialization, then one per Diffie-Hellman ratchet step |
| `bobRatchetPrivateKeys`               | Every ratchet private key Bob generates, in order: one per Diffie-Hellman ratchet step                                     |
| `aliceInitialization.ratchetKeyPair`  | Alice's first ratchet key pair                                                                                             |
| `aliceInitialization.dhOutput`        | `DH(Alice's first ratchet key, Bob's initial ratchet key)`                                                                 |
| `aliceInitialization.rootKey`         | Root key after initialization: first half of KDF_RK(`sharedKey`, `dhOutput`)                                               |
| `aliceInitialization.sendingChainKey` | Alice's first sending chain key: second half of the same KDF_RK                                                            |

These inputs are enough to replay the whole conversation: an implementation that draws its ratchet
private keys from the two lists, in order, must reproduce every event byte for byte.

### `events`: what happens, in order

Messages are named after their sender: `A1` is Alice's first message, `B3` Bob's third.

A `send` event is one encryption:

| Field                                           | Content                                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `type`                                          | `"send"`                                                                      |
| `party`                                         | Sender, `"alice"` or `"bob"`                                                  |
| `message`                                       | Name of the message                                                           |
| `plaintextUtf8`, `plaintext`                    | The clear text, as a string and as bytes                                      |
| `chainKeyBefore`, `messageKey`, `chainKeyAfter` | Sending chain key before, message key and chain key after (KDF_CK)            |
| `aeadKey`, `nonce`                              | XChaCha20-Poly1305 key and nonce derived from the message key                 |
| `header.dhPublicKey`                            | Sender's current ratchet public key                                           |
| `header.previousChainLength`                    | PN: number of messages in the sender's previous sending chain                 |
| `header.messageNumber`                          | N: number of the message in its sending chain, from 0                         |
| `header.encoded`                                | The 40 header bytes sent with the ciphertext                                  |
| `associatedData`                                | What the AEAD authenticates: session `associatedData` `\|\|` `header.encoded` |
| `ciphertext`                                    | Encrypted bytes followed by the 16-byte tag                                   |

A `receive` event is one decryption, by the other party, of the `send` event with the same
`message`. Events are listed in the order they happen, so a message received late appears late.

| Field                              | Content                                                                                                                                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                             | `"receive"`                                                                                                                                                                                                                                                             |
| `party`                            | Receiver                                                                                                                                                                                                                                                                |
| `message`                          | Name of the message                                                                                                                                                                                                                                                     |
| `dhRatchet`                        | `null` when the header carries the ratchet key already known; otherwise the Diffie-Hellman ratchet step this message triggers                                                                                                                                           |
| `dhRatchet.remoteRatchetPublicKey` | New ratchet public key of the sender, read from the header                                                                                                                                                                                                              |
| `dhRatchet.receivingChain`         | First KDF_RK: `dhOutput` = DH(receiver's current ratchet key, new remote key), `rootKeyBefore`, `rootKeyAfter`, `chainKey` (new receiving chain)                                                                                                                        |
| `dhRatchet.newRatchetKeyPair`      | Ratchet key pair the receiver generates                                                                                                                                                                                                                                 |
| `dhRatchet.sendingChain`           | Second KDF_RK: `dhOutput` = DH(new ratchet key, new remote key), `rootKeyBefore`, `rootKeyAfter`, `chainKey` (new sending chain)                                                                                                                                        |
| `skippedKeysStored`                | Keys set aside for messages that have not arrived, one entry per chain advanced: `ratchetPublicKey` of the chain, `chainKeyBefore`, `chainKeyAfter`, and `keys` (`messageNumber`, `messageKey`). An entry for the previous chain comes before the one for the new chain |
| `messageKeySource`                 | `"receiving-chain"` when the key is the next one of the chain, `"skipped-key"` when it was set aside earlier                                                                                                                                                            |
| `chainKeyBefore`, `chainKeyAfter`  | Receiving chain key right before and after deriving this message key; `null` for a skipped key                                                                                                                                                                          |
| `messageKey`, `aeadKey`, `nonce`   | Same values as in the matching `send` event                                                                                                                                                                                                                             |
| `associatedData`                   | Same value as in the matching `send` event                                                                                                                                                                                                                              |
| `plaintext`                        | Decrypted bytes                                                                                                                                                                                                                                                         |

A `lost` event (`type`, `message`) marks a message that is never delivered. It changes no state;
the key set aside for it stays in the receiver's final state.

### `finalStates`

`alice` and `bob`: the session state of each party after the last event, in the exact JSON form
`serializeState` produces (once the object is written without whitespace). Fields:
`version`, `dhSelfPrivateKey`, `dhSelfPublicKey`, `dhRemotePublicKey`, `rootKey`,
`sendingChainKey`, `receivingChainKey`, `sendingMessageNumber` (Ns), `receivingMessageNumber` (Nr),
`previousSendingChainLength` (PN) and `skippedMessageKeys` (`dhPublicKey`, `messageNumber`,
`messageKey`, oldest first).

## Replaying the vectors

```sh
npx vitest run src/protocol/x3dh/x3dh.vectors.test.ts src/protocol/double-ratchet/double-ratchet.vectors.test.ts
```

Each test file does three things:

1. regenerates the vectors from the fixed seeds and compares them with the published file;
2. reads the published file and replays it from its private inputs alone, through the public API;
3. for the Double Ratchet, recomputes every intermediate value (KDF_RK, KDF_CK, AEAD key and
   nonce, header bytes, ciphertext) directly from the primitives, without the ratchet code.

Changing any byte of a published file makes these tests fail.

## Regenerating the vectors

Only after a deliberate change of the protocol or of the file format:

```sh
npx vitest run src/protocol/x3dh/x3dh.vectors.test.ts -u
npx vitest run src/protocol/double-ratchet/double-ratchet.vectors.test.ts -u
```

The first test of each file rewrites the JSON file. Run the tests once more without `-u`: the
replay tests read the file at import time and must pass on the new content. Review the diff before
committing: a change in these files is a change of the protocol.
