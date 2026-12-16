---
title: Threat model and known limitations
description: What the project protects against, what it does not, the limits that are known and accepted, and what has not been verified yet.
---

:::danger[Not audited]
No independent review of the cryptography or of the code has taken place. The project is a teaching aid. Do not rely on it to protect anything.
:::

## What is protected, against whom

| Adversary                                      | What it can do                                   | What stops it                                                                                                                                               |
| ---------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The relay, or anyone who reads its database    | Read public keys, envelopes and metadata         | It never holds a private key or a shared secret, so it cannot decrypt an envelope.                                                                          |
| The relay, altering or replaying envelopes     | Change, reorder, drop or replay what it forwards | Every message is authenticated with its header; an altered or replayed envelope is rejected and the session keeps working. A dropped message stays dropped. |
| The relay, lying about keys                    | Serve a bundle that is not the correspondent's   | Nothing in the protocol. Only a comparison of [safety numbers](/en/protocol/verification/) outside the relay detects it.                                    |
| Someone who copies a session state             | Read what the copied keys still cover            | Keys of past messages were erased; the session heals once both sides have renewed their ratchet keys. See [Key theft](/en/protocol/key-theft/).             |
| Another website, through the visitor's browser | Open a WebSocket to the relay                    | The `Origin` check refuses it; the Content Security Policy keeps foreign scripts out of the page.                                                           |
| Someone who wants another's pseudo             | Register or reconnect under that pseudo          | The pseudo is bound to an identity key; each connection signs a challenge.                                                                                  |
| An abusive client                              | Flood a room or the relay                        | Limits per frame, per connection and per room slow it down. They do not make the free quotas unreachable.                                                   |

## What is not protected

### The device

- **Private keys are readable in the browser.** They are stored in IndexedDB as plain bytes, because the demo displays them. Anything that can read the site's storage can read them: another person at the same browser profile, an extension, malware.
- **The plaintext history is stored too**, next to the keys.
- **Nothing expires locally.** Keys, sessions and history stay until "Leave the room" or until the site data is cleared. The "Room expired" screen offers a new room, not the erasure of what the browser still holds for the old one.
- **Teaching mode keeps secrets in memory.** To display them, the tab keeps a copy of the secrets of the session and of its messages until the page is reloaded. While they are there, the forward secrecy of the specification does not hold for that tab.
- **The key-theft simulation understates a real theft.** It copies the session state only. A stolen device also gives the identity keys and the history.

### Metadata

- The relay sees who is in a room, who is online, who writes to whom, when, and the size of each envelope.
- Message headers are in clear: the ratchet public key and two counters.
- The hosting platform processes network addresses. The relay's Durable Objects are not pinned to a jurisdiction.
- Every participant of a room, the intruder included, can open the server view and read the pseudos, public keys and pending envelopes of the room.

### Identity

- There are no accounts. A pseudo means "the first key that registered this name in this room", nothing more.
- Without a comparison of safety numbers, the relay can impersonate anyone.
- The safety number is computed in a single pass, without the thousands of hash iterations Signal uses to make look-alike numbers expensive to search for.

### Protocol

- **The signed prekey is never rotated.** A tab keeps the same one for as long as its identity lives.
- **Replay of a first message without a one-time prekey.** A first message built from a bundle that had no one-time prekey can be replayed: nothing on the recipient's side is consumed by it. A relay can force that case by serving bundles without a one-time prekey, then replay such a message later; the recipient would adopt the stale session in place of the current one. The specification names this weakness; this project has no countermeasure.
- **Two tabs on one identity.** The lock that keeps two tabs of a browser from running the same identity relies on the Web Locks API. When the browser has no such API, or refuses to serve the lock, nothing protects the identity: two tabs could encrypt from the same state, hence with the same key and nonce.
- **Headers are not encrypted**, and the differences with Signal listed on [The protocol at a glance](/en/protocol/overview/#differences-with-signal) all apply.

### Availability

- Anyone can create rooms, and a refused request still counts against the daily quotas of the platform. The limits slow abuse down; they do not prevent the demo from being pushed to its daily limit.
- Connections that never authenticate are closed after 30 seconds, but can come back as fast as the per-room limit allows.
- A message whose `envelope.send` gets no answer within 10 seconds is sent again, and again after each further timeout, without a growing delay and without a cap, for as long as the connection stays up.
- If the quota of written rows is exhausted, an expired room nobody returns to keeps its data until a later alarm succeeds. It is never served in the meantime.
- The recognition of an exhausted quota rests on the wording of an error the platform does not document. When the guess is wrong, the visitor reads "relay unreachable" instead of "daily limit reached".

### The interception demo

The intruder is not a transparent interception: it reads, and its target receives nothing. A real attacker would re-encrypt for the target. The demo shows how a key substitution is detected, not how discreet one can be.

## Not verified yet

The project has not been deployed publicly at the time of writing. These points could only be checked on a live deployment, or were left outside the reviews:

- the security headers actually served on the public address, including on the fallback to `index.html` for `/r/<roomId>`;
- the real form of the platform's quota errors, and the behaviour of alarms and of the purge while a quota is exhausted;
- whether `connect-src 'self'` covers `wss:` in every browser, Safari in particular;
- what the hosting platform itself retains: backups of the tables, metadata attached to logs;
- the internal behaviour of the cryptographic library on all-zero and low-order keys, beyond what the project's own tests cover;
- a dependency audit (`npm audit`) and a search of the git history for secrets.

## Known code debt

None of these changes what the app does; they are listed so that nobody discovers them by surprise.

- `src/features/conversation/engine.ts` and `worker/room-relay.ts` are each about 2 000 lines, and `src/app/room/ConversationScreen.tsx` about 750. They are candidates for splitting.
- Base64url encoding exists in two places, `src/shared/base64url.ts` and the primitives layer.
- Some names are exported for the tests only, such as `localOpeningWins` and `formatSafetyNumber`.
- The end-to-end tests use fixed waits to prove that something does not happen, and many selectors match text by substring.
