/**
 * Tests of the session state serialization: canonical round trip, resuming a
 * conversation from a deserialized state, and strict rejection of corrupted
 * or inconsistent input.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { bytesToHex } from '../primitives/index.ts';

import {
  deserializeState,
  DoubleRatchetError,
  MAX_SKIPPED_MESSAGE_KEYS,
  serializeState,
} from './index.ts';
import { createSession, errorCodeOf, receive, send, type TestSession } from './test-helpers.ts';

/**
 * Builds a session in mid-conversation: both chains exist on each side and
 * Bob holds one skipped key.
 *
 * @returns The session, with Alice's undelivered message.
 */
function conversationInProgress(): TestSession & { pending: ReturnType<typeof send> } {
  const session = createSession();
  const { alice, bob } = session;
  receive(bob, send(alice, 'a0').message);
  receive(alice, send(bob, 'b0').message);
  const pending = send(alice, 'a1');
  receive(bob, send(alice, 'a2').message);
  return { ...session, pending };
}

/**
 * Serializes Bob's mid-conversation state, applies a change to its JSON form
 * and serializes it again.
 *
 * @param change - Mutation applied to the parsed JSON object.
 * @returns The corrupted text.
 */
function corrupted(change: (json: Record<string, unknown>) => void): string {
  // The parsed value is the object written by serializeState two lines above.
  const json = JSON.parse(serializeState(conversationInProgress().bob.state)) as Record<
    string,
    unknown
  >;
  change(json);
  return JSON.stringify(json);
}

describe('serializeState / deserializeState', () => {
  it('round-trips a fresh initiator and a fresh responder state', () => {
    const { alice, bob } = createSession();

    for (const state of [alice.state, bob.state]) {
      const text = serializeState(state);
      expect(deserializeState(text)).toEqual(state);
      expect(serializeState(deserializeState(text))).toBe(text);
    }
    expect(JSON.parse(serializeState(bob.state))).toMatchObject({
      version: 1,
      dhRemotePublicKey: null,
      sendingChainKey: null,
      receivingChainKey: null,
      skippedMessageKeys: [],
    });
  });

  it('round-trips a state with both chains and a skipped key', () => {
    const { alice, bob } = conversationInProgress();

    expect(bob.state.skippedMessageKeys).toHaveLength(1);
    expect(deserializeState(serializeState(bob.state))).toEqual(bob.state);
    expect(deserializeState(serializeState(alice.state))).toEqual(alice.state);
  });

  it('writes every field as lowercase hex or a number', () => {
    const { bob } = conversationInProgress();
    const text = serializeState(bob.state);

    expect(text).toContain(`"dhSelfPrivateKey":"${bytesToHex(bob.state.dhSelf.privateKey)}"`);
    expect(text).toContain(`"rootKey":"${bytesToHex(bob.state.rootKey)}"`);
    expect(text).toContain('"receivingMessageNumber":2');
    expect(text).not.toMatch(/\s/);
  });

  it('lets the conversation continue from deserialized states', () => {
    const { alice, bob, pending } = conversationInProgress();
    alice.state = deserializeState(serializeState(alice.state));
    bob.state = deserializeState(serializeState(bob.state));

    expect(receive(bob, pending.message).text).toBe('a1');
    expect(receive(alice, send(bob, 'b1').message).text).toBe('b1');
    expect(receive(bob, send(alice, 'a3').message).text).toBe('a3');
    expect(receive(bob, send(alice, 'a4').message).text).toBe('a4');
  });

  it.each([
    ['text that is not JSON', '{"version":1,'],
    ['an empty text', ''],
    ['a JSON array', '[]'],
    ['a JSON null', 'null'],
  ])('rejects %s', (_label, text) => {
    expect(errorCodeOf(() => deserializeState(text))).toBe('INVALID_STATE');
  });

  it.each<[string, (json: Record<string, unknown>) => void]>([
    [
      'a missing field',
      (json) => {
        delete json.rootKey;
      },
    ],
    [
      'an unknown field',
      (json) => {
        json.extra = true;
      },
    ],
    [
      'another version',
      (json) => {
        json.version = 2;
      },
    ],
    [
      'a truncated key',
      (json) => {
        json.rootKey = String(json.rootKey).slice(2);
      },
    ],
    [
      'an uppercase hex key',
      (json) => {
        json.rootKey = `A${String(json.rootKey).slice(1)}`;
      },
    ],
    [
      'a key with a non-hex character',
      (json) => {
        json.rootKey = `zz${String(json.rootKey).slice(2)}`;
      },
    ],
    [
      'a negative counter',
      (json) => {
        json.sendingMessageNumber = -1;
      },
    ],
    [
      'a fractional counter',
      (json) => {
        json.receivingMessageNumber = 1.5;
      },
    ],
    [
      'a counter given as text',
      (json) => {
        json.previousSendingChainLength = '1';
      },
    ],
    [
      'a local public key that does not match the private key',
      (json) => {
        json.dhSelfPublicKey = json.dhRemotePublicKey;
      },
    ],
    [
      'a missing sending chain key while a peer key is known',
      (json) => {
        json.sendingChainKey = null;
      },
    ],
    [
      'a receiving chain without a peer key',
      (json) => {
        json.dhRemotePublicKey = null;
        json.sendingChainKey = null;
      },
    ],
    [
      'two skipped keys for the same message',
      (json) => {
        const skipped = json.skippedMessageKeys;
        if (!Array.isArray(skipped)) {
          throw new Error('Test setup failed.');
        }
        skipped.push(skipped[0]);
      },
    ],
    [
      'a skipped key with an unknown field',
      (json) => {
        json.skippedMessageKeys = [{ dhPublicKey: json.rootKey, messageNumber: 0, extra: 1 }];
      },
    ],
    [
      'more skipped keys than the session may hold',
      (json) => {
        json.skippedMessageKeys = Array.from(
          { length: MAX_SKIPPED_MESSAGE_KEYS + 1 },
          (_, messageNumber) => ({
            dhPublicKey: json.dhRemotePublicKey,
            messageNumber,
            messageKey: json.rootKey,
          }),
        );
      },
    ],
  ])('rejects %s', (_label, change) => {
    expect(errorCodeOf(() => deserializeState(corrupted(change)))).toBe('INVALID_STATE');
  });

  it('rejects a valid state that is not in canonical form', () => {
    const { bob } = conversationInProgress();
    const text = serializeState(bob.state);
    // Same content, re-serialized with indentation.
    const indented = JSON.stringify(JSON.parse(text), null, 2);

    expect(errorCodeOf(() => deserializeState(indented))).toBe('INVALID_STATE');
    expect(errorCodeOf(() => deserializeState(`${text} `))).toBe('INVALID_STATE');
  });

  it('does not leak key material in the error message', () => {
    const { bob } = conversationInProgress();
    const text = serializeState(bob.state).replace('"version":1', '"version":9');
    let caught: unknown;
    try {
      deserializeState(text);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DoubleRatchetError);
    if (!(caught instanceof DoubleRatchetError)) {
      throw new Error('Expected a DoubleRatchetError.');
    }
    expect(caught.message).toContain('version');
    expect(caught.message).not.toMatch(/[0-9a-f]{16}/);
  });
});
