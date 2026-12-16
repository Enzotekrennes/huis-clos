---
title: Overview
description: What this educational end-to-end encrypted web messenger does, who it is for, and where to start reading.
banner:
  content: 'Educational project, not audited: do not use it for sensitive conversations.'
---

:::danger[Educational project, not audited]
This project exists to be read, run and understood. Nobody has audited it, it departs from the Signal protocol on purpose in several places, and it keeps private keys readable in the browser so that it can display them. Do not use it for sensitive conversations. The [threat model and known limitations](/en/threat-model/) say exactly what it does not protect.
:::

## What it is

A minimal web messenger with end-to-end encryption, built on the model of the Signal protocol:

- **X3DH** opens a session with someone who may be offline;
- the **Double Ratchet** gives every message its own key;
- a **relay** passes the messages along and only ever stores public keys and ciphertext.

Two browser tabs play Alice and Bob. Each tab generates its keys locally, encrypts before sending and decrypts after receiving. The relay is a Cloudflare Worker with one Durable Object per room; it holds no private key and cannot read a message.

![Two tabs side by side, Alice's and Bob's, each with the server view docked under the conversation: Alice writes, the server view lists an encrypted envelope, Bob reads the message and answers.](../../../../../docs/assets/demo.gif)

The recording shows the interface in French, its default language. A switch in the header turns it to English.

## Who it is for

- Developers and students who want to see how end-to-end encryption works, message by message, on real code rather than on a diagram.
- Readers of the code: the protocol is a small TypeScript library without any dependency on the DOM or the network, with published test vectors.

It is not a product, and not a library to reuse in one.

## What you can do in the app

1. Create a room and open its link in a second tab: one tab is Alice, the other Bob.
2. Write to someone who is offline: the session opens without them.
3. Turn on **Teaching mode** to see, under each message, the chain key, the header, the ciphertext and one sentence that explains them.
4. Open the **Server view** to read what the relay holds, read from its own tables.
5. Compare **safety numbers**, then let a third tab take the **intruder** role with a relay that announces it has turned malicious.
6. **Simulate a key theft** and see which messages a copy of the session state can read.

The app also has two pages of context, one on client-side scanning proposals ("Chat Control and end-to-end encryption") and one on the data it handles ("Data and privacy").

## Where to go next

| You want to…                 | Read                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------- |
| Run the app and its tests    | [Getting started](/en/getting-started/)                                           |
| Understand the cryptography  | [The protocol at a glance](/en/protocol/overview/), then the pages that follow it |
| Know what the server can see | [What the relay sees](/en/protocol/relay-visibility/)                             |
| Find your way in the code    | [Architecture](/en/architecture/) and [The relay](/en/relay/)                     |
| Know why a choice was made   | [Design decisions](/en/decisions/)                                                |
| Know what is not protected   | [Threat model and known limitations](/en/threat-model/)                           |
| Put it online                | [Deployment](/en/deployment/) and [Operations](/en/operations/)                   |
| Look up a function or a type | [API reference](/en/reference/)                                                   |

## Licence

MIT. Author: Enzo Monnier.
