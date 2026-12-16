---
title: Architecture
description: How the code is split into domains, the import rule that keeps them apart, the path of a message from one tab to the other, and what each side stores.
---

The project is one repository with two programs that are built and served together:

- a **page**: a React single-page app, built with Vite, that does all the cryptography in the browser;
- a **Worker**: a Cloudflare Worker that serves the page as static files and runs the relay, one Durable Object per room.

Both are TypeScript in strict mode. There is no server-side rendering, no account system and no database outside the Durable Objects.

## Folders

```
src/
  protocol/        Pure TypeScript: primitives, x3dh, double-ratchet, fingerprint, attacker
  shared/          What the page and the relay agree on: frame schemas, limits, security headers
  features/        One folder per domain of the page
    i18n/            Languages, provider, selector
    keystore/        IndexedDB: keys, sessions, history; the identity of a tab
    relay-client/    WebSocket transport, reconnection, outage diagnosis
    conversation/    The engine: sessions, sending, receiving
    pedagogy/        Teaching mode: views of the traces, capricious network
    server-view/     Store and panel of the server view
    verification/    Safety numbers and verification status
    key-theft/       Key-theft simulation
    chat-control/    Content of the Chat Control page
  components/ui/   Generic components, without business logic
  app/             Screens, routing, dictionaries (strings.fr.ts, strings.en.ts)
  styles/          Design tokens, fonts, global styles
worker/            index.ts (HTTP routes), room-relay.ts (the Durable Object)
test-vectors/      Published vectors of X3DH and the Double Ratchet
e2e/               Playwright journeys
scripts/           Deployment check, recording of the demo
```

## Who may import what

Dependencies point one way:

```
app  →  features  →  protocol
 │         │
 │         └────→  shared  ←────  worker
 └──→  components/ui
```

- **`protocol/`** depends on nothing of the project. It has no DOM, no network and no storage, and runs under Node as it does in the browser.
- **`shared/`** holds what both sides must agree on. Frame schemas are written once, with Zod, and validated on both ends.
- **`worker/`** imports `shared/` only. It never loads the protocol library or a feature: the relay verifies signatures and moves opaque payloads, nothing else.
- **`features/`** use the protocol and `shared/`. Each feature exposes a public API in its `index.ts`.
- **`app/`** assembles features into screens.

### The boundary rule

Inside `src/`, a feature is imported through its `index.ts`, never through one of its inner files. ESLint enforces it (`no-restricted-imports` in `eslint.config.js`), so `npm run lint` fails on a shortcut. If something is missing from an `index.ts`, the fix is to export it there.

Two details:

- A feature may hold a `testing/` folder of fixtures (a simulated relay, a test harness). Fixtures are left out of the `index.ts` on purpose and may only be imported by test files, so nothing test-only ends up in the bundle.
- The specs of `worker/` and `e2e/` are outside the rule: they run outside the app and import single files of a feature on purpose.

The layers of `protocol/` follow the same convention, each through its `index.ts`.

## One engine per tab

The centre of the page is the [`ConversationEngine`](/en/reference/features/conversation/classes/conversationengine/). It is everything one tab does as one identity, a pair `roomId/pseudo`, and it has no React in it. It ties three things together:

- the protocol (X3DH, Double Ratchet);
- the key store (IndexedDB);
- the relay client (WebSocket).

It publishes an immutable snapshot of its state on every change, which the interface renders. Every operation that reads or writes a session runs in one serial queue, so two messages never advance the same ratchet state at once.

The side features plug onto the engine without changing it: the verification store reads identity keys, the key-theft store reads the serialized session state, the server-view store uses the relay connection. The intruder is the same engine, started with one more option.

## The path of a message

Alice writes to Bob. Bob may be offline.

1. **Entering the room.** Each tab generates an identity key, a signed prekey and one-time prekeys. The private halves go to IndexedDB. The public halves go to the relay in a `register` frame, with the signature of the relay's challenge.
2. **Opening the session.** Alice's engine has no session with Bob: it sends `bundle.request`. The relay answers with Bob's bundle and deletes the one-time prekey it served. Alice checks the signature, runs X3DH and initializes the Double Ratchet.
3. **Encrypting.** The text and its sending time are encoded, encrypted with a message key and wrapped in an envelope payload, with the X3DH initial header for a first message.
4. **Storing, then sending.** The message is written to IndexedDB as `pending`, in the same transaction as the advanced session state. Only then is `envelope.send` sent. A message is encrypted exactly once: after a cut or a reload, the same envelope is sent again.
5. **Relaying.** The relay stores the envelope, answers `envelope.accepted`, and delivers it at once if Bob is connected. Otherwise it waits in the queue.
6. **Receiving.** Bob's engine opens the payload. For a first message it runs X3DH as recipient. It decrypts, then writes the new session state, the message and the deletion of the consumed one-time prekey in one transaction.
7. **Acknowledging.** Only after that write does Bob send `envelope.ack`. The relay deletes the envelope and keeps no trace of it.

An envelope that cannot be decrypted is recorded as rejected, without any plaintext, and acknowledged too, so the relay does not deliver it forever. The session is left untouched.

### Delivery is at least once

The relay delivers an unacknowledged envelope again after each reconnection. The engine recognises an envelope identifier it has already processed and only acknowledges it again.

In the other direction, a resend carries a client-chosen identifier. The relay recognises it only while the first copy still waits in its queue. Once that copy was delivered and acknowledged, the relay has forgotten it and stores the resend as a new envelope. The recipient's Double Ratchet refuses that second copy, which the conversation lists as a rejected envelope (`DUPLICATE_MESSAGE`) next to the message already read. This is the price of a relay that keeps nothing about a delivered message.

## What the browser stores

| Where                       | Key                               | Content                                                                                             | Lifetime                                           |
| --------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| IndexedDB, store `identity` | `roomId/pseudo`                   | Identity key pair, signed prekey pair, unused one-time prekey pairs                                 | Until "Leave the room" or the site data is cleared |
| IndexedDB, store `sessions` | `roomId/pseudo` and correspondent | Serialized Double Ratchet state, correspondent's identity key, associated data, verification status | Same                                               |
| IndexedDB, store `messages` | `roomId/pseudo` and correspondent | Plaintext history, delivery state, public part of each message trace                                | Same                                               |
| `sessionStorage`            | Per tab                           | The room and pseudo of the tab, whether Teaching mode is on, the target of an intruder tab          | Until the tab is closed                            |
| `localStorage`              | One entry                         | The chosen language, once the visitor has picked one                                                | Until cleared                                      |

Points worth knowing:

- **One database for the whole browser.** Records are told apart by their namespace `roomId/pseudo`, so two tabs of one browser never read each other's records.
- **Two tabs are two people.** The identity of a tab is in `sessionStorage`, which is per tab.
- **One tab per identity.** Tabs share IndexedDB, so the engine takes an exclusive lock named after its identity (Web Locks API) for as long as it runs. A second tab that picks the same pseudo in the same room is refused instead of taking the identity over.
- **Atomic writes.** A message and the session state that produced it are written together, or not at all.
- **Traces are not stored whole.** A teaching trace contains ephemeral keys, Diffie-Hellman outputs and message keys. Only its public part is persisted: header, ciphertext and step identifiers. After a reload, the trace of an older message says that its secrets were erased from the tab and that only its public part, the one the relay saw, was kept.
- **Leaving erases.** "Leave the room" deletes the keys, sessions and history of that identity in one transaction. The relay keeps the public keys until the room expires.

The private keys are readable in IndexedDB by design: the demo displays them. This is one of the reasons the project must not be used for sensitive conversations.

## Languages

The interface exists in French and English. A first visit is always in French, whatever the browser asks for; only an explicit choice switches to English. Every text lives in a typed dictionary (`src/app/strings.fr.ts`, `src/app/strings.en.ts`): the English one must match the French one key for key, so an incomplete dictionary does not compile.

## Security headers

The page ships with a strict Content Security Policy: everything is refused, then scripts, styles, fonts, connections and images are allowed from the page's own origin only. No directive carries `'unsafe-inline'` or `'unsafe-eval'`. The page is never displayed in a frame, sends no referrer, and denies the browser features it does not use.

The headers are defined once, in `src/shared/security-headers.ts`, and applied in three places: by the Worker on every response it builds, by `public/_headers` on the static files (a test keeps that file identical to the definition), and by the development server, which relaxes two directives for hot reloading only.
