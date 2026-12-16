---
title: Key theft
description: What an attacker holding a copy of the session state can read, before and after the theft, and why the answer comes from real decryption attempts.
---

The Double Ratchet makes two promises about a stolen session state:

- **forward secrecy**: the keys of past messages were erased, so the thief cannot read what was exchanged before;
- **post-compromise recovery**: once both sides have renewed their ratchet keys, the thief is locked out again.

The app lets you check both on your own conversation, with **Simulate a key theft**.

## What is copied

At the click, the tab copies the serialized Double Ratchet state it holds for one correspondent: the root key, the chain keys, the private ratchet key, the message keys set aside for late messages. The copy goes to a simulated attacker that lives in the memory of the tab.

:::caution[A real theft gives more]
The simulation copies the session state only. Someone who actually steals the device also gets the identity keys and the plaintext history that the browser stores. See [Threat model and known limitations](/en/threat-model/).
:::

## The attacker

The attacker is **passive**. It sees every envelope on the network, before and after the theft, and tries to decrypt each one with what it stole. It never sends or alters anything.

Nothing is decided by a rule. A message counts as read only when an AEAD decryption by the attacker actually succeeded. The code is in `src/protocol/attacker/`:

- [`stealState`](/en/reference/protocol/attacker/functions/stealstate/) builds the attacker from the serialized state;
- [`tryToRead`](/en/reference/protocol/attacker/functions/trytoread/) has it try one message and returns the outcome with a step-by-step trace.

How the stolen state is used:

- **Messages addressed to the victim** are fed to the real `decrypt` on a copy of the stolen state, which advances exactly as the victim's would, Diffie-Hellman ratchet steps included.
- **Messages sent by the victim** under the ratchet key it had at the time of the theft are decrypted by deriving the stolen sending chain forward, as the victim's correspondent does.

Unlike a legitimate peer, the attacker erases nothing: it keeps every message key it derives.

## What you observe

Each message of the conversation gets a verdict, shown with a label and an icon.

| Message                                                        | Verdict    | Why                                                                                                                                      |
| -------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Exchanged before the theft                                     | Unreadable | Its key was used and erased before the copy (`MESSAGE_KEY_ERASED`), or its whole chain was already closed (`CHAIN_CLOSED_BEFORE_THEFT`). |
| Sent by the victim after the theft, under the same ratchet key | Readable   | The stolen sending chain key gives the keys that follow.                                                                                 |
| Received by the victim after the theft                         | Readable   | The copy holds the victim's ratchet private key and follows the correspondent's chains as the victim does.                               |
| Sent by the victim under a **new** ratchet key                 | Unreadable | That key pair was drawn after the theft; the copy does not hold it (`RATCHET_KEY_AFTER_THEFT`).                                          |
| Sent by the correspondent once they received that message      | Unreadable | Their new chain depends on the victim's new key. From here on the attacker reads nothing, in either direction.                           |

The interface marks the two messages at which the session heals: the first one the victim sends under a new ratchet key, and the first one the correspondent sends after receiving it. A message the correspondent sent in between is still readable.

Late messages matter too. A key that had been set aside before the theft is part of the stolen state: the message it was waiting for is readable when it finally arrives.

## What the verdicts mean exactly

| Verdict         | Meaning                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `readable`      | An AEAD decryption by the attacker succeeded and gave a text, which the interface shows.                                                        |
| `unreadable`    | The attacker really tried and failed, or none of the stolen keys applies. The reason is typed.                                                  |
| `not-evaluated` | There is nothing to try, for instance an envelope the engine had rejected and kept no bytes of. Counted apart, neither readable nor unreadable. |

Under a message, the attacker's attempt can be unfolded step by step: which stolen key it used, which derivations it ran, where it stopped.

## Limits of the simulation

- It lives in memory. Reloading the tab ends it, and nothing of it is stored or sent.
- It never touches the real session: it works on a copy.
- It applies the same bounds as a legitimate peer: a message more than `MAX_SKIP` messages ahead in its chain is not attempted until the ones in between were shown.
- If the session is replaced by a new one while the simulation runs, the simulation goes on against the copy of the old session, and the messages of the new one are unreadable for the attacker.
- A teaching trace displayed in the same tab still holds the old keys in memory. The theft simulation does not copy traces, only the session state.
