---
title: Design decisions
description: The choices that shaped the project, the options that were set aside, and the consequences each one has today.
---

Each entry says what was chosen, what was set aside, and why. Where a decision has a visible cost, the cost is stated.

## Scope and stack

### Everything is hand-written TypeScript

**Chosen:** custom TypeScript from the protocol to the relay. **Set aside:** automation platforms.
**Why:** the code of the protocol is the subject of the project. Nothing in it is an automation.

### A single-page app, without server rendering

**Chosen:** Vite and React, served as static files. **Set aside:** a framework with server rendering; plain HTML and JavaScript without a framework.
**Why:** there is no server-rendered page and no server data to load. Everything that matters happens in the browser.

### The noble libraries for every primitive

**Chosen:** `@noble/curves`, `@noble/hashes`, `@noble/ciphers`. **Set aside:** WebCrypto; libsodium.
**Why:** WebCrypto is asynchronous, has neither XChaCha20 nor the Ed25519 to X25519 conversion, and steers towards non-extractable keys, while the demo must display its keys. libsodium ships heavy WebAssembly for the same service. See [Primitives](/en/protocol/primitives/).

## Protocol

### An Ed25519 identity key, converted to X25519

**Chosen:** the identity key signs with Ed25519 and is converted to X25519 for Diffie-Hellman. **Set aside:** XEdDSA, as Signal does; two separate identity keys.
**Why:** XEdDSA exists in none of the retained libraries, and writing it would have been a home-made primitive. The conversion is a function the library provides.
**Cost:** a documented difference with Signal. Vectors and fingerprints of this project do not match an implementation that uses XEdDSA.

### XChaCha20-Poly1305, with key and nonce derived from the message key

**Chosen:** one AEAD call, key and nonce derived by HKDF; the associated data is the AD of X3DH followed by the header. **Set aside:** AES-GCM; the AES-CBC with HMAC of the specification.
**Why:** a single, readable call, and a 24-byte nonce.

### Message headers in clear

**Chosen:** headers are authenticated, not encrypted. **Set aside:** the header-encryption variant of the specification.
**Why:** out of scope for this version.
**Cost:** the relay reads the ratchet key and the counters of every message. See [What the relay sees](/en/protocol/relay-visibility/).

### Published, home-made test vectors

**Chosen:** RFC vectors for the primitives; deterministic vectors produced by this implementation, and published, for X3DH and the Double Ratchet. **Set aside:** official protocol vectors.
**Why:** the Signal specifications publish none.
**Cost:** the vectors pin this implementation; they do not prove conformance to Signal.

## Relay

### One Durable Object per room, and a random room identifier in the address

**Chosen:** a room is a 128-bit random identifier; each room has its own relay instance and database. **Set aside:** one global relay.
**Why:** visitors are isolated from each other, a purge is one deletion, and load is spread. The room link also serves to open the second tab.
**Cost:** the link is the access to the room. This is why the page sends no referrer and why the platform's per-request log is switched off.

### No accounts: a pseudo is bound to a key

**Chosen:** a pseudo belongs to the first identity key that registers it in the room, and every connection signs a challenge from the relay. **Set aside:** a free pseudo without proof.
**Why:** nobody can take over someone else's pseudo, and the visitor's journey gains no step.

### Delete on acknowledgement, purge after 24 hours

**Chosen:** an envelope is deleted when its recipient acknowledges it; a whole room is purged after 24 hours without activity. **Set aside:** keeping data.
**Why:** the relay keeps keys and ciphertext for delivery only, and storage stays within the free plan.

### The relay remembers nothing of a delivered envelope

**Chosen:** not even the identifier of an acknowledged envelope is kept. **Set aside:** remembering acknowledged identifiers until the purge, to deduplicate a resend.
**Why:** "deleted after delivery" must stay strictly true, since the server view shows it.
**Cost:** after a cut at the wrong moment, a resent message can be delivered twice. The Double Ratchet rejects the second copy, which the conversation shows as a duplicate.

### Only an authenticated connection keeps a room alive

**Chosen:** only an authenticated connection counts as activity, and a connection that does not authenticate within 30 seconds is closed. **Set aside:** letting any connection push the purge back.
**Why:** otherwise a dozen silent connections could hold a room and prevent its purge.
**Cost:** the deadline bounds how long such connections last, not how often they return.

### The purge does not depend on the alarm alone

**Chosen:** any entry into an expired room purges it before serving it, and an alarm that failed is scheduled again an hour later. **Set aside:** the alarm alone.
**Why:** an alarm lost while a quota was exhausted would have left the room in place indefinitely.
**Cost:** if the exhausted quota is the one of written rows, re-arming fails too; an expired room nobody returns to keeps its data, without ever serving it. A real guarantee would need a registry of rooms and a scheduled trigger.

### Minimal logs, no per-request log

**Chosen:** the Worker logs its own lines only: event names, error codes, counts. The platform's automatic per-request log and its traces are off, and uploaded versions get no preview address. **Set aside:** the platform defaults.
**Why:** a per-request log contains `/ws/<roomId>`, which is the access to a room.

## Demonstrations

### The server view reads the real tables

**Chosen:** the panel shows a snapshot read from the relay's database and the live stream of what the relay does. **Set aside:** a view simulated in the browser.
**Why:** the claim that the server only sees noise must be shown, not staged.

### The interception is a third participant and a relay that says it is malicious

**Chosen:** an intruder registers as a third participant; the relay, in an explicit malicious mode, serves the intruder's keys in place of its target's. **Set aside:** a relay that decrypts and re-encrypts itself; a text-only explanation.
**Why:** the normal client is reused unchanged, the relay still holds no private key, and the mismatch of safety numbers is real.
**Cost:** the intruder reads and the target receives nothing: this is not a transparent interception. The mode cannot be switched off before the room is purged. See [The intruder](/en/protocol/intruder/).

### The key theft is a real copy and real decryption attempts

**Chosen:** the simulation copies the actual session state, then really tries to decrypt each observed message. **Set aside:** marking messages by rule.
**Why:** what is displayed is an execution, not a claim. See [Key theft](/en/protocol/key-theft/).

### Teaching traces stay in memory

**Chosen:** the full trace of an operation lives in the memory of the tab; the browser database only receives its public part. **Set aside:** persisting the full trace.
**Why:** a trace holds ephemeral keys, Diffie-Hellman outputs, the shared secret and message keys. Storing it would cancel forward secrecy and falsify the key-theft simulation.
**Cost:** after a reload, the secrets of older messages can no longer be shown.

## Content of the app

### The Chat Control page follows primary sources

**Chosen:** the page explains a mechanism (what the 2022 proposal asked for, why a scan can only happen on the device, what that changes in the model the demo shows), then the state of the texts at the date of writing. Each dated or legal statement carries its source and the date it was checked. **Set aside:** the account first planned for the page, which the primary sources contradicted.
**Why:** the page is public, factual and signed.

### That page is reviewed by the author before going online

**Chosen:** the text is proofread by the author before any publication. **Set aside:** publishing it directly.
**Why:** same reason: public, dated content under a real name.
