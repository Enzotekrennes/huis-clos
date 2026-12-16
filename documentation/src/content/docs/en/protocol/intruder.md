---
title: The intruder
description: How the demo stages a relay that hands out the wrong keys, what the intruder can then read, and why safety numbers reveal it.
---

A relay that only forwards ciphertext cannot read messages. A relay that lies about **keys** can arrange for someone else to read them. The app stages exactly that, openly, so you can watch it and see what detects it.

## The scenario

A third tab enters the room with the **intruder** role and names the participant it impersonates, its **target**. From that moment the relay of that room is in **malicious mode**:

- when another participant asks for the key bundle or the identity key of the target, the relay answers with the intruder's, under the target's pseudo;
- envelopes other participants address to the target are delivered to the intruder instead. The target receives none of them.

So if Alice opens a conversation with Bob after an intruder took Bob as its target, she runs X3DH with the intruder's keys. Her messages go to the intruder, who decrypts them. Bob gets nothing.

In the interface the role is under **Advanced role: the intruder** on the entry form.

## It is announced, not hidden

This is a demonstration, not an attack on the visitors:

- every participant sees a banner saying that an intruder is in the room;
- the server view shows the mode, and reports every swapped bundle, every swapped identity key and every diverted envelope as it happens;
- the mode is written in the room's own tables.

## How it is built

The relay still holds no private key and decrypts nothing. The intruder is a participant like the others: the same page, the same engine, its own keys. Only two things differ.

1. **Its registration.** The `register` frame carries an optional field, `intruder: { target }`. The relay stores the role `intruder` on the participant and the target in the room row.
2. **One rule in the relay**, [`actualCounterpart`](/en/reference/shared/impersonation/functions/actualcounterpart/): when a participant names another, to get its keys or to send it an envelope, the relay uses the intruder in place of the target, for everyone but the intruder itself.

Consequences of that rule:

- The intruder's own requests are left alone. It gets the real bundle of its target and can write to it as an ordinary correspondent.
- An envelope keeps, in the table, the recipient its sender named. The diversion is decided at delivery, and only the participant an envelope is delivered to can acknowledge it.
- Envelopes that were already waiting for the target when the intruder registered are handed to the intruder. For a session opened before it arrived, it has no keys: its tab lists them as rejected envelopes.

Limits the relay enforces:

| Rule                                                                     | Refusal                    |
| ------------------------------------------------------------------------ | -------------------------- |
| A room has at most one intruder                                          | `INTRUDER_ALREADY_PRESENT` |
| The target must already be registered, and cannot be the intruder itself | `INVALID_INTRUDER_TARGET`  |
| A role, and a target, never change once registered                       | `ROLE_MISMATCH`            |
| The intruder counts among the three participants of a room               | `ROOM_FULL`                |

The mode cannot be switched off. It lasts until the room is purged.

## What reveals it

The safety numbers. Alice computes hers over her own key and the key she was given for Bob, which is the intruder's. Bob computes his over his own key and Alice's real one. The two numbers differ, and the intruder's numbers match nobody's.

What the target itself sends is not diverted. When Bob writes to Alice, his message opens a session under his real identity key, which replaces the one Alice had opened with the intruder's keys. Her conversation then shows that Bob's identity key changed; if she had marked it as verified without really comparing, it turns to "Key changed" with an alert, and the number she now sees is the genuine one. See [Safety numbers](/en/protocol/verification/).

## What this demo is not

It is not a transparent interception. A real attacker in this position would decrypt each message and re-encrypt it for the real recipient, so that both sides keep talking without noticing anything but the safety numbers. Here the intruder reads and the target receives nothing. This keeps the relay free of any private key and reuses the normal client unchanged, at the cost of a scenario that is easier to notice than a real one.
