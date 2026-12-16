---
title: Safety numbers
description: How two correspondents check that the relay gave each of them the other's real identity key, and what the three verification statuses mean.
---

X3DH proves that a key bundle is self-consistent. It does not prove whose it is: the relay chooses which bundle it serves. The only defence is for the two people to compare, outside the relay, the identity keys they hold for each other. A **safety number** makes that comparison practical.

## What it is

Sixty decimal digits, shown as 12 groups of 5. Each tab computes the number on its own, from two Ed25519 identity public keys: its own, and the one it holds for the correspondent.

- Both tabs hold the same two keys: both compute the same number.
- The relay gave one of them another key: the numbers differ.

## How it is computed

[`computeSafetyNumber`](/en/reference/protocol/fingerprint/functions/computesafetynumber/) does three things:

1. it puts the two 32-byte keys in ascending byte order, so the result does not depend on who computes it;
2. it derives 60 bytes with HKDF-SHA-256 over the two keys, with an empty salt and the label [`SAFETY_NUMBER_LABEL`](/en/reference/protocol/fingerprint/variables/safety_number_label/) as `info`;
3. it reads each run of 5 bytes as a big-endian integer, reduces it modulo 100 000 and writes the result as 5 digits.

HKDF is used here as a hash with a built-in label and an output of the needed length. Its inputs are public; nothing in this computation is secret.

## In the app

The verification panel of a conversation shows the number and two actions, **Identical: mark as verified** and **They differ**. Comparing is the visitors' job: side by side, by voice, or through any channel the relay does not control. A number the relay itself carried would prove nothing.

A conversation has one of three statuses:

| Status        | Label       | Meaning                                                                                      |
| ------------- | ----------- | -------------------------------------------------------------------------------------------- |
| `unverified`  | Unverified  | The number was never confirmed, or the confirmation was withdrawn.                           |
| `verified`    | Verified    | The visitor confirmed the number of the identity key the session holds now.                  |
| `key-changed` | Key changed | The visitor had confirmed a number, and the correspondent's identity key was replaced since. |

The statuses are told apart by an icon and a label, not by colour alone.

The decision is stored with the session, in the browser, together with the key it was made for. When a later session with the same pseudo arrives under another identity key, the status becomes "Key changed", an alert shows the number that had been verified next to the new one, and the status stays so across reloads until the new number is confirmed or the verification is withdrawn.

## Before the first message

A safety number needs the correspondent's identity key. With a session, the key is the one the session was opened with. Without one, the tab asks the relay which key it announces for that pseudo (`identity.request`), which costs the correspondent no one-time prekey. Two visitors can thus compare numbers before writing anything. Marking a conversation as verified is only possible once a session exists, because the mark is attached to the key of a session.

## What it detects

If the relay hands Alice a key that is not Bob's, Alice's number is computed over her key and the foreign key, and Bob's over his key and whatever key he was given for Alice. The two numbers cannot match: whoever sits in the middle would need Bob's private key to make them coincide. [The intruder](/en/protocol/intruder/) page plays this scenario for real.

## Differences with Signal's safety number

This number imitates Signal's in form only.

- **One derivation for both keys.** Signal hashes each party separately and shows two 30-digit halves side by side. Here there is no "my half": a change of either key changes all 60 digits.
- **Keys only.** Signal binds each half to an account identifier. Here a pseudo is an ephemeral label the relay hands out, so the number says "these two keys", not "these two pseudos".
- **A single pass.** Signal iterates SHA-512 5 200 times to make the search for a look-alike number more expensive. Here the derivation runs once.
- **Ed25519 keys.** The input is the raw Ed25519 public key the app publishes, not a Curve25519 key with a type byte.

The reduction modulo 100 000 of a 40-bit value is very slightly biased, as in Signal. It does not help anyone forge a matching number.
