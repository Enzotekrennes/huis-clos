/**
 * Tests of the symmetric derivations exposed by the public API of the Double
 * Ratchet (`kdfChainKey`, `deriveCipherKeys`): someone who holds a chain key,
 * and no session, derives exactly the keys `encrypt` used and can open the
 * messages of that chain, and of that chain only.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { aeadDecrypt, bytesToHex, concatBytes, PrimitiveError } from '../primitives/index.ts';

import { deriveCipherKeys, encodeHeader, kdfChainKey } from './index.ts';
import { ASSOCIATED_DATA, createSession, messageKeyOf, send, utf8 } from './test-helpers.ts';

describe('the symmetric derivations of the public API', () => {
  it('derive, from a sending chain key, the message keys encrypt uses', () => {
    const { alice } = createSession();
    let chainKey = alice.state.sendingChainKey;

    for (const text of ['one', 'two', 'three']) {
      if (chainKey === null) {
        throw new Error('The initiator has a sending chain from the start.');
      }
      const derived = kdfChainKey(chainKey);
      const { message, trace } = send(alice, text);

      expect(bytesToHex(derived.messageKey)).toBe(messageKeyOf(trace));
      expect(alice.state.sendingChainKey).toEqual(derived.chainKey);
      const { aeadKey, nonce } = deriveCipherKeys(derived.messageKey);
      const plaintext = aeadDecrypt(
        aeadKey,
        nonce,
        message.ciphertext,
        concatBytes(ASSOCIATED_DATA, encodeHeader(message.header)),
      );
      expect(plaintext).toEqual(utf8(text));
      chainKey = derived.chainKey;
    }
  });

  it('do not open a message with the key of another message of the chain', () => {
    const { alice } = createSession();
    const chainKey = alice.state.sendingChainKey;
    if (chainKey === null) {
      throw new Error('The initiator has a sending chain from the start.');
    }
    send(alice, 'one');
    const second = send(alice, 'two').message;

    const { aeadKey, nonce } = deriveCipherKeys(kdfChainKey(chainKey).messageKey);
    expect(() =>
      aeadDecrypt(
        aeadKey,
        nonce,
        second.ciphertext,
        concatBytes(ASSOCIATED_DATA, encodeHeader(second.header)),
      ),
    ).toThrow(PrimitiveError);
  });

  it('are deterministic and never return their input key', () => {
    const { alice } = createSession();
    const chainKey = alice.state.sendingChainKey;
    if (chainKey === null) {
      throw new Error('The initiator has a sending chain from the start.');
    }
    const first = kdfChainKey(chainKey);
    const again = kdfChainKey(chainKey);

    expect(again).toEqual(first);
    expect(deriveCipherKeys(first.messageKey)).toEqual(deriveCipherKeys(again.messageKey));
    const outputs = [first.chainKey, first.messageKey, deriveCipherKeys(first.messageKey).aeadKey];
    expect(new Set([bytesToHex(chainKey), ...outputs.map(bytesToHex)]).size).toBe(4);
  });
});
