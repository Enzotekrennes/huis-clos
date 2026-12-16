---
title: What the relay sees
description: What the server stores and forwards, what it can never read, what metadata it still learns, and how the server view proves it.
---

The relay is not trusted with content. It is needed all the same: it publishes public keys and keeps a message until its recipient comes back. This page lists what passes through it.

## What it stores

One SQLite database per room, with four tables (see [The relay](/en/relay/#tables) for the columns):

| Table              | Content                                                                                   | Deleted when                            |
| ------------------ | ----------------------------------------------------------------------------------------- | --------------------------------------- |
| `participants`     | Pseudo, role, identity public key, signed prekey with its signature, time of registration | The room is purged                      |
| `one_time_prekeys` | Unused one-time public prekeys                                                            | The key is served to a correspondent    |
| `envelopes`        | Sender, recipient, opaque payload, time of arrival                                        | The recipient acknowledges the envelope |
| `room_meta`        | Creation time, last activity, target of the intruder if any                               | The room is purged                      |

An acknowledged envelope leaves no trace: the relay deletes the row and does not even remember its identifier. Everything else goes with the room, 24 hours after its last activity.

## What it never receives

- A private key, of any kind.
- The shared secret of X3DH, a root key, a chain key or a message key.
- The text of a message. A test replays a conversation and asserts that what the relay sends to the server view never contains the plaintext, nor any key but the published public keys.

The relay never decodes an envelope payload: it stores the text it was given and forwards it unchanged.

## What it still learns

End-to-end encryption hides content, not metadata. The relay knows:

- the pseudos of a room and when each one registered;
- who is connected right now;
- who writes to whom, when, and how large each envelope is;
- the header of each message, which is in clear: the sender's ratchet public key and two counters.

The pseudo is whatever the visitor typed. The app's "Data and privacy" page advises one that does not identify them.

## Network addresses and logs

The code of the relay never reads or records an IP address. The hosting platform, which carries the connections, necessarily processes them.

The Worker writes structured log lines made of event names, error codes, error class names and counts. It never logs a pseudo, a key, a payload, a room identifier or a network address. The platform's automatic log of each request is switched off, because the address of a room (`/ws/<roomId>`) is what gives access to it. See [Operations](/en/operations/#logs).

## The server view shows the real thing

The **Server view** panel of the app is not a simulation. A connection that subscribes to it gets:

1. a **snapshot** read from the tables at that instant: the room row, every participant with its public keys and the identifiers of its unused one-time prekeys, and the pending envelopes;
2. then one **event** for each thing the relay does: a registration, a bundle served, an envelope stored, delivered, acknowledged and deleted, a connection opened or closed, the purge of the room.

Each event is built from the values the action wrote or deleted. Events are sent to subscribers, never stored. They carry a sequence number per connection, so the page detects a missed event and asks for a fresh snapshot.

Two bounds keep a snapshot inside one frame: it lists at most the 20 most recent pending envelopes, with their real total, and shows the first 256 base64url characters of each payload, with its real size. The panel abbreviates further for display.

The server view is open to every authenticated participant of the room, the intruder included. This is part of the demonstration, and the reason the "Data and privacy" page tells visitors that other participants see their pseudo, public keys and pending envelopes.

## What a malicious relay could do

Nothing above stops the relay from lying about keys. It can hand Alice a bundle that is not Bob's. X3DH does not detect it; comparing [safety numbers](/en/protocol/verification/) does. The app lets you watch this happen: see [The intruder](/en/protocol/intruder/).

The relay can also drop, delay, reorder or replay envelopes. The Double Ratchet tolerates loss and reordering and rejects replays; it cannot make a dropped message arrive.
