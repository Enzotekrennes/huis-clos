/**
 * Unit tests of the Double Ratchet: alternating and one-sided exchanges,
 * out-of-order and lost messages, rejection of replayed or altered messages
 * with the state left untouched, limits on skipped keys, forward secrecy of
 * the returned states, determinism and educational traces.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { asX25519PublicKey, bytesToHex } from '../primitives/index.ts';

import {
  decrypt,
  DoubleRatchetError,
  encodeHeader,
  encrypt,
  initInitiator,
  MAX_MESSAGE_NUMBER,
  MAX_SKIP,
  MAX_SKIPPED_MESSAGE_KEYS,
  serializeState,
  type DoubleRatchetErrorCode,
  type RatchetMessage,
  type RatchetState,
  type RatchetTrace,
  type TraceValue,
} from './index.ts';
import {
  ASSOCIATED_DATA,
  createSession,
  deterministicRandom,
  errorCodeOf,
  flipBit,
  messageKeyOf,
  receive,
  send,
  stepNames,
  utf8,
  type Party,
} from './test-helpers.ts';

/**
 * Checks that a decryption is rejected with the expected code, that the
 * input state serializes to the same text before and after, and that the
 * error carries a trace ending with the rejection.
 *
 * @param receiver - Party whose state is used and must stay unchanged.
 * @param message - Message expected to be rejected.
 * @param code - Expected error code.
 * @param associatedData - Associated data supplied by the receiver.
 * @returns The error, for further assertions.
 */
function expectRejected(
  receiver: Party,
  message: RatchetMessage,
  code: DoubleRatchetErrorCode,
  associatedData: Uint8Array = ASSOCIATED_DATA,
): DoubleRatchetError {
  const before = serializeState(receiver.state);
  let caught: unknown;
  try {
    decrypt(receiver.state, message, associatedData, receiver.random);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DoubleRatchetError);
  if (!(caught instanceof DoubleRatchetError)) {
    throw new Error('Expected a DoubleRatchetError.');
  }
  expect(caught.code).toBe(code);
  expect(serializeState(receiver.state)).toBe(before);
  expect(caught.trace?.operation).toBe('decrypt');
  expect(caught.trace?.steps.at(-1)).toEqual({ step: 'rejected', reason: code });
  return caught;
}

/**
 * Collects every byte value of a trace with its secrecy flag.
 *
 * @param trace - Trace to walk.
 * @returns All `TraceValue` objects found at any depth.
 */
function traceValues(trace: RatchetTrace): TraceValue[] {
  const values: TraceValue[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node !== 'object' || node === null) {
      return;
    }
    if ('hex' in node && 'secret' in node) {
      // Narrowed by the two property checks above; a trace holds no other object with both.
      values.push(node as TraceValue);
      return;
    }
    Object.values(node).forEach(visit);
  };
  visit(trace);
  return values;
}

/**
 * Lists the keys an operation consumed and that must be gone from the state
 * it returned: the message key, every chain key it advanced past and every
 * root key it replaced.
 *
 * @param trace - Trace of a successful operation.
 * @returns Hex values that the next state must not contain.
 */
function consumedKeys(trace: RatchetTrace): string[] {
  const consumed: string[] = [];
  for (const step of trace.steps) {
    if (step.step === 'cipher-keys') {
      consumed.push(step.messageKey.hex, step.aeadKey.hex);
    } else if (step.step === 'chain-advance' || step.step === 'skipped-keys-stored') {
      consumed.push(step.chainKeyBefore.hex);
    } else if (step.step === 'kdf-root') {
      consumed.push(step.rootKeyBefore.hex, step.dhOutput.hex);
    }
  }
  return consumed;
}

describe('alternating conversation', () => {
  it('decrypts every message over several turns with a fresh key each time', () => {
    const { alice, bob } = createSession();
    const messageKeys: string[] = [];
    const ratchetKeysByTurn: string[] = [];

    for (let turn = 0; turn < 6; turn += 1) {
      const [sender, receiver] = turn % 2 === 0 ? [alice, bob] : [bob, alice];
      const text = `turn ${String(turn)}`;
      const sent = send(sender, text);
      const received = receive(receiver, sent.message);

      expect(received.text).toBe(text);
      expect(messageKeyOf(received.trace)).toBe(messageKeyOf(sent.trace));
      messageKeys.push(messageKeyOf(sent.trace));
      ratchetKeysByTurn.push(bytesToHex(sent.message.header.dhPublicKey));
    }

    expect(new Set(messageKeys).size).toBe(messageKeys.length);
    // A new ratchet public key at every change of speaker, never reused later.
    expect(new Set(ratchetKeysByTurn).size).toBe(ratchetKeysByTurn.length);
  });

  it('keeps the ratchet key and counts messages while one side keeps talking', () => {
    const { alice, bob } = createSession();

    const first = [send(alice, 'a0'), send(alice, 'a1'), send(alice, 'a2')];
    expect(first.map((sent) => sent.message.header.messageNumber)).toEqual([0, 1, 2]);
    expect(new Set(first.map((sent) => bytesToHex(sent.message.header.dhPublicKey))).size).toBe(1);
    expect(new Set(first.map((sent) => messageKeyOf(sent.trace))).size).toBe(3);
    expect(first.map((sent) => receive(bob, sent.message).text)).toEqual(['a0', 'a1', 'a2']);

    const replies = [send(bob, 'b0'), send(bob, 'b1')];
    expect(replies.map((sent) => sent.message.header)).toMatchObject([
      { previousChainLength: 0, messageNumber: 0 },
      { previousChainLength: 0, messageNumber: 1 },
    ]);
    expect(replies.map((sent) => receive(alice, sent.message).text)).toEqual(['b0', 'b1']);

    const next = send(alice, 'a3');
    expect(next.message.header).toMatchObject({ previousChainLength: 3, messageNumber: 0 });
    expect(bytesToHex(next.message.header.dhPublicKey)).not.toBe(
      bytesToHex(first[0]?.message.header.dhPublicKey ?? new Uint8Array()),
    );
    expect(receive(bob, next.message).text).toBe('a3');
  });

  it('refuses to let the responder send before it has received a message', () => {
    const { alice, bob } = createSession();

    expect(errorCodeOf(() => encrypt(bob.state, utf8('too early'), ASSOCIATED_DATA))).toBe(
      'SENDING_CHAIN_NOT_READY',
    );

    receive(bob, send(alice, 'hello').message);
    expect(receive(alice, send(bob, 'hi').message).text).toBe('hi');
  });
});

describe('out-of-order and lost messages', () => {
  it('decrypts messages of one chain delivered in any order', () => {
    const { alice, bob } = createSession();
    const [m0, m1, m2] = [send(alice, 'm0'), send(alice, 'm1'), send(alice, 'm2')];

    const late = receive(bob, m2.message);
    expect(late.text).toBe('m2');
    expect(bob.state.skippedMessageKeys.map((skipped) => skipped.messageNumber)).toEqual([0, 1]);
    expect(stepNames(late.trace)).toContain('skipped-keys-stored');

    const early = receive(bob, m0.message);
    expect(early.text).toBe('m0');
    expect(stepNames(early.trace)).toContain('skipped-key-used');
    expect(messageKeyOf(early.trace)).toBe(messageKeyOf(m0.trace));
    expect(bob.state.skippedMessageKeys).toHaveLength(1);

    expect(receive(bob, m1.message).text).toBe('m1');
    expect(bob.state.skippedMessageKeys).toHaveLength(0);
  });

  it('decrypts messages of a closed chain that arrive after a DH ratchet step', () => {
    const { alice, bob } = createSession();
    const [a0, a1, a2] = [send(alice, 'a0'), send(alice, 'a1'), send(alice, 'a2')];
    receive(bob, a0.message);
    receive(alice, send(bob, 'b0').message);
    const a3 = send(alice, 'a3');
    expect(a3.message.header).toMatchObject({ previousChainLength: 3, messageNumber: 0 });

    // a3 opens a new chain; PN tells Bob that a1 and a2 of the old one are still missing.
    const jumped = receive(bob, a3.message);
    expect(jumped.text).toBe('a3');
    expect(stepNames(jumped.trace)).toEqual([
      'header',
      'skipped-keys-stored',
      'dh-ratchet',
      'kdf-root',
      'kdf-root',
      'chain-advance',
      'cipher-keys',
      'ciphertext',
    ]);
    expect(bob.state.skippedMessageKeys.map((skipped) => skipped.messageNumber)).toEqual([1, 2]);

    expect(receive(bob, a2.message).text).toBe('a2');
    expect(receive(bob, a1.message).text).toBe('a1');
    expect(bob.state.skippedMessageKeys).toHaveLength(0);
    expect(receive(alice, send(bob, 'b1').message).text).toBe('b1');
  });

  it('keeps working when a message is lost for good', () => {
    const { alice, bob } = createSession();
    const m0 = send(alice, 'm0');
    send(alice, 'lost');
    const m2 = send(alice, 'm2');

    expect(receive(bob, m0.message).text).toBe('m0');
    expect(receive(bob, m2.message).text).toBe('m2');
    for (let turn = 0; turn < 4; turn += 1) {
      const [sender, receiver] = turn % 2 === 0 ? [bob, alice] : [alice, bob];
      expect(receive(receiver, send(sender, `after ${String(turn)}`).message).text).toBe(
        `after ${String(turn)}`,
      );
    }
    // The key of the lost message is the only one still set aside.
    expect(bob.state.skippedMessageKeys.map((skipped) => skipped.messageNumber)).toEqual([1]);
  });
});

describe('rejected messages leave the state unchanged', () => {
  it('rejects the replay of a message already read in the current chain', () => {
    const { alice, bob } = createSession();
    const m0 = send(alice, 'm0');
    receive(bob, m0.message);

    expectRejected(bob, m0.message, 'DUPLICATE_MESSAGE');
    expect(receive(bob, send(alice, 'm1').message).text).toBe('m1');
  });

  it('rejects the replay of a late message whose skipped key was consumed', () => {
    const { alice, bob } = createSession();
    const [m0, m1] = [send(alice, 'm0'), send(alice, 'm1')];
    receive(bob, m1.message);
    receive(bob, m0.message);

    expectRejected(bob, m0.message, 'DUPLICATE_MESSAGE');
    expectRejected(bob, m1.message, 'DUPLICATE_MESSAGE');
    expect(receive(bob, send(alice, 'm2').message).text).toBe('m2');
  });

  it('rejects the replay of a message from a chain closed by a DH ratchet step', () => {
    const { alice, bob } = createSession();
    const a0 = send(alice, 'a0');
    receive(bob, a0.message);
    receive(alice, send(bob, 'b0').message);
    receive(bob, send(alice, 'a1').message);

    expectRejected(bob, a0.message, 'AUTHENTICATION_FAILED');
    expect(receive(alice, send(bob, 'b1').message).text).toBe('b1');
    expect(receive(bob, send(alice, 'a2').message).text).toBe('a2');
  });

  it.each([
    [
      'a ciphertext bit',
      (message: RatchetMessage): RatchetMessage => ({
        ...message,
        ciphertext: flipBit(message.ciphertext, 0),
      }),
    ],
    [
      'the authentication tag',
      (message: RatchetMessage): RatchetMessage => ({
        ...message,
        ciphertext: flipBit(message.ciphertext, message.ciphertext.length - 1),
      }),
    ],
    [
      'the header message number',
      (message: RatchetMessage): RatchetMessage => ({
        ...message,
        header: { ...message.header, messageNumber: message.header.messageNumber + 1 },
      }),
    ],
    [
      'the header previous chain length',
      (message: RatchetMessage): RatchetMessage => ({
        ...message,
        header: {
          ...message.header,
          previousChainLength: message.header.previousChainLength + 1,
        },
      }),
    ],
    [
      'the header ratchet key',
      (message: RatchetMessage): RatchetMessage => ({
        ...message,
        header: {
          ...message.header,
          dhPublicKey: asX25519PublicKey(flipBit(message.header.dhPublicKey, 5)),
        },
      }),
    ],
  ])('rejects a message with %s altered, then accepts the original', (_label, alter) => {
    const { alice, bob } = createSession();
    receive(bob, send(alice, 'a0').message);
    receive(alice, send(bob, 'b0').message);
    const genuine = send(alice, 'a1');

    expectRejected(bob, alter(genuine.message), 'AUTHENTICATION_FAILED');
    expect(receive(bob, genuine.message).text).toBe('a1');
    expect(receive(alice, send(bob, 'b1').message).text).toBe('b1');
  });

  it('rejects a truncated ciphertext', () => {
    const { alice, bob } = createSession();
    const genuine = send(alice, 'a0');

    expectRejected(
      bob,
      { ...genuine.message, ciphertext: genuine.message.ciphertext.slice(0, 8) },
      'AUTHENTICATION_FAILED',
    );
    expect(receive(bob, genuine.message).text).toBe('a0');
  });

  it('rejects altered or different associated data', () => {
    const { alice, bob } = createSession();
    const genuine = send(alice, 'a0');

    expectRejected(bob, genuine.message, 'AUTHENTICATION_FAILED', flipBit(ASSOCIATED_DATA, 0));
    expectRejected(bob, genuine.message, 'AUTHENTICATION_FAILED', utf8('another session'));
    expectRejected(bob, genuine.message, 'AUTHENTICATION_FAILED', new Uint8Array());
    expect(receive(bob, genuine.message).text).toBe('a0');
  });

  it('rejects an altered late message and keeps its skipped key for the genuine one', () => {
    const { alice, bob } = createSession();
    const [m0, m1] = [send(alice, 'm0'), send(alice, 'm1')];
    receive(bob, m1.message);

    expectRejected(
      bob,
      { ...m0.message, ciphertext: flipBit(m0.message.ciphertext, 3) },
      'AUTHENTICATION_FAILED',
    );
    expect(bob.state.skippedMessageKeys).toHaveLength(1);
    expect(receive(bob, m0.message).text).toBe('m0');
  });

  it.each([
    ['a negative message number', { messageNumber: -1 }],
    ['a fractional previous chain length', { previousChainLength: 0.5 }],
    ['a message number above 32 bits', { messageNumber: MAX_MESSAGE_NUMBER + 1 }],
    ['a low-order ratchet key', { dhPublicKey: asX25519PublicKey(new Uint8Array(32)) }],
  ])('rejects a header with %s', (_label, override) => {
    const { alice, bob } = createSession();
    const genuine = send(alice, 'a0');

    expectRejected(
      bob,
      { ...genuine.message, header: { ...genuine.message.header, ...override } },
      'INVALID_HEADER',
    );
    expect(receive(bob, genuine.message).text).toBe('a0');
  });

  it('rejects a forged message under the key the initiator started with', () => {
    const { alice, bob, bobRatchetKeyPair } = createSession();
    const forged: RatchetMessage = {
      header: {
        dhPublicKey: bobRatchetKeyPair.publicKey,
        previousChainLength: 0,
        messageNumber: 0,
      },
      ciphertext: new Uint8Array(32),
    };

    expectRejected(alice, forged, 'INVALID_HEADER');
    receive(bob, send(alice, 'a0').message);
    expect(receive(alice, send(bob, 'b0').message).text).toBe('b0');
  });

  it('does not expose the plaintext or a new state in the error', () => {
    const { alice, bob } = createSession();
    const genuine = send(alice, 'top secret plaintext');
    const error = expectRejected(
      bob,
      { ...genuine.message, ciphertext: flipBit(genuine.message.ciphertext, 0) },
      'AUTHENTICATION_FAILED',
    );

    const dump = JSON.stringify(error.trace) + error.message;
    expect(dump).not.toContain(bytesToHex(utf8('top secret plaintext')));
    expect(dump).not.toContain('top secret plaintext');
    expect(stepNames(error.trace ?? { operation: 'decrypt', steps: [] })).toEqual([
      'header',
      'dh-ratchet',
      'kdf-root',
      'kdf-root',
      'chain-advance',
      'cipher-keys',
      'ciphertext',
      'rejected',
    ]);
  });
});

describe('limits on skipped message keys', () => {
  it('rejects a gap larger than MAX_SKIP and accepts a gap of exactly MAX_SKIP', () => {
    const { alice, bob } = createSession();
    const sent = Array.from({ length: MAX_SKIP + 2 }, (_, index) => send(alice, String(index)));
    const atLimit = sent[MAX_SKIP];
    const beyondLimit = sent[MAX_SKIP + 1];
    if (atLimit === undefined || beyondLimit === undefined) {
      throw new Error('Test setup failed.');
    }

    expectRejected(bob, beyondLimit.message, 'TOO_MANY_SKIPPED_MESSAGES');
    expect(bob.state.skippedMessageKeys).toHaveLength(0);

    expect(receive(bob, atLimit.message).text).toBe(String(MAX_SKIP));
    expect(bob.state.skippedMessageKeys).toHaveLength(MAX_SKIP);
    expect(receive(bob, beyondLimit.message).text).toBe(String(MAX_SKIP + 1));
    expect(receive(bob, sent[0]?.message ?? beyondLimit.message).text).toBe('0');
  });

  it('rejects a forged previous chain length larger than MAX_SKIP on a new ratchet key', () => {
    const { alice, bob } = createSession();
    receive(bob, send(alice, 'a0').message);
    receive(alice, send(bob, 'b0').message);
    const genuine = send(alice, 'a1');

    expectRejected(
      bob,
      {
        ...genuine.message,
        header: { ...genuine.message.header, previousChainLength: MAX_SKIP + 2 },
      },
      'TOO_MANY_SKIPPED_MESSAGES',
    );
    expect(receive(bob, genuine.message).text).toBe('a1');
  });

  it('never stores more than MAX_SKIPPED_MESSAGE_KEYS and deletes the oldest first', () => {
    const { alice, bob } = createSession();
    const total = MAX_SKIPPED_MESSAGE_KEYS + 5;
    const sent = Array.from({ length: total }, (_, index) => send(alice, String(index)));
    const messageAt = (index: number): RatchetMessage => {
      const found = sent[index];
      if (found === undefined) {
        throw new Error('Test setup failed.');
      }
      return found.message;
    };

    receive(bob, messageAt(MAX_SKIP));
    receive(bob, messageAt(2 * MAX_SKIP + 1));
    expect(bob.state.skippedMessageKeys).toHaveLength(MAX_SKIPPED_MESSAGE_KEYS);

    // Skipping two more messages pushes the two oldest keys (messages 0 and 1) out.
    const overflowing = receive(bob, messageAt(2 * MAX_SKIP + 4));
    expect(bob.state.skippedMessageKeys).toHaveLength(MAX_SKIPPED_MESSAGE_KEYS);
    expect(overflowing.trace.steps.find((step) => step.step === 'skipped-keys-evicted')).toEqual({
      step: 'skipped-keys-evicted',
      keys: [0, 1].map((messageNumber) => ({
        ratchetPublicKey: { hex: bytesToHex(messageAt(0).header.dhPublicKey), secret: false },
        messageNumber,
      })),
    });

    expectRejected(bob, messageAt(0), 'DUPLICATE_MESSAGE');
    expect(receive(bob, messageAt(2)).text).toBe('2');
    expect(receive(alice, send(bob, 'still alive').message).text).toBe('still alive');
  });
});

describe('forward secrecy of the returned states', () => {
  it('keeps no used message key and no outdated chain or root key in any state', () => {
    const { alice, bob } = createSession();
    // Per party: a key one side has moved past may still be current on the other side.
    const consumedBy = new Map<Party, string[]>([
      [alice, []],
      [bob, []],
    ]);
    const record = (party: Party, trace: RatchetTrace): void => {
      const consumed = consumedKeys(trace);
      consumedBy.get(party)?.push(...consumed);
      for (const key of consumed) {
        expect(serializeState(party.state)).not.toContain(key);
      }
    };
    const exchange = (sender: Party, receiver: Party, text: string): void => {
      const sent = send(sender, text);
      record(sender, sent.trace);
      record(receiver, receive(receiver, sent.message).trace);
    };

    exchange(alice, bob, 'a0');
    exchange(alice, bob, 'a1');
    exchange(bob, alice, 'b0');
    exchange(alice, bob, 'a2');
    exchange(bob, alice, 'b1');
    exchange(bob, alice, 'b2');

    // Out of order: the skipped key lives in the state until its message is read, then disappears.
    const late = send(alice, 'a3');
    record(alice, late.trace);
    const early = send(alice, 'a4');
    record(alice, early.trace);
    record(bob, receive(bob, early.message).trace);
    expect(serializeState(bob.state)).toContain(messageKeyOf(late.trace));
    record(bob, receive(bob, late.message).trace);
    expect(serializeState(bob.state)).not.toContain(messageKeyOf(late.trace));

    exchange(bob, alice, 'b3');
    exchange(alice, bob, 'a5');

    for (const [party, consumed] of consumedBy) {
      expect(consumed.length).toBeGreaterThan(20);
      const finalState = serializeState(party.state);
      for (const key of consumed) {
        expect(finalState).not.toContain(key);
      }
    }
  });

  it('never modifies the state object it was given', () => {
    const { alice, bob } = createSession();
    const aliceBefore = alice.state;
    const aliceText = serializeState(aliceBefore);
    const bobBefore = bob.state;
    const bobText = serializeState(bobBefore);

    const sent = send(alice, 'a0');
    receive(bob, sent.message);

    expect(alice.state).not.toBe(aliceBefore);
    expect(serializeState(aliceBefore)).toBe(aliceText);
    expect(bob.state).not.toBe(bobBefore);
    expect(serializeState(bobBefore)).toBe(bobText);
    // The old state still works: a stolen copy decrypts what was sent after the theft.
    expect(decrypt(bobBefore, sent.message, ASSOCIATED_DATA, bob.random).plaintext).toEqual(
      utf8('a0'),
    );
  });
});

describe('determinism', () => {
  /**
   * Plays a fixed conversation and records everything observable.
   *
   * @param seed - Seed of the session's randomness.
   * @returns Ciphertexts, headers and final states, as text.
   */
  function transcript(seed: string): string[] {
    const { alice, bob } = createSession(seed);
    const lines: string[] = [];
    const exchange = (sender: Party, receiver: Party, text: string): void => {
      const sent = send(sender, text);
      receive(receiver, sent.message);
      lines.push(
        bytesToHex(encodeHeader(sent.message.header)),
        bytesToHex(sent.message.ciphertext),
      );
    };
    exchange(alice, bob, 'a0');
    exchange(bob, alice, 'b0');
    exchange(alice, bob, 'a1');
    exchange(alice, bob, 'a2');
    exchange(bob, alice, 'b1');
    lines.push(serializeState(alice.state), serializeState(bob.state));
    return lines;
  }

  it('reproduces the same bytes from the same randomness', () => {
    expect(transcript('seed-1')).toEqual(transcript('seed-1'));
  });

  it('produces different bytes from different randomness', () => {
    const [first, second] = [transcript('seed-1'), transcript('seed-2')];

    expect(first.filter((line, index) => line === second[index])).toEqual([]);
  });

  it('draws randomness only when a DH ratchet step happens', () => {
    const { alice, bob } = createSession();
    let draws = 0;
    const counting = (byteLength: number): Uint8Array => {
      draws += 1;
      return bob.random(byteLength);
    };

    const first = decrypt(bob.state, send(alice, 'a0').message, ASSOCIATED_DATA, counting);
    expect(draws).toBe(1);
    decrypt(first.state, send(alice, 'a1').message, ASSOCIATED_DATA, counting);
    expect(draws).toBe(1);
  });
});

describe('initialization and sending limits', () => {
  it('rejects a low-order peer ratchet key at initialization', () => {
    const { sharedKey } = createSession();

    expect(
      errorCodeOf(() =>
        initInitiator(sharedKey, asX25519PublicKey(new Uint8Array(32)), deterministicRandom('x')),
      ),
    ).toBe('INVALID_RATCHET_KEY');
  });

  it('refuses to encrypt once the sending chain is exhausted', () => {
    const { alice } = createSession();
    const exhausted: RatchetState = { ...alice.state, sendingMessageNumber: MAX_MESSAGE_NUMBER };

    expect(errorCodeOf(() => encrypt(exhausted, utf8('one too many'), ASSOCIATED_DATA))).toBe(
      'CHAIN_EXHAUSTED',
    );
  });
});

describe('educational trace', () => {
  it('lists the steps of an encryption with the values of the message', () => {
    const { alice } = createSession();
    const before = alice.state;
    const sent = send(alice, 'a0');
    const encodedHeader = bytesToHex(encodeHeader(sent.message.header));

    expect(sent.trace.operation).toBe('encrypt');
    expect(stepNames(sent.trace)).toEqual([
      'dh-ratchet',
      'chain-advance',
      'header',
      'cipher-keys',
      'ciphertext',
    ]);
    expect(sent.trace.steps).toMatchObject([
      {
        performed: false,
        localPublicKey: { hex: bytesToHex(before.dhSelf.publicKey), secret: false },
      },
      {
        chain: 'sending',
        messageNumber: 0,
        chainKeyBefore: {
          hex: bytesToHex(before.sendingChainKey ?? new Uint8Array()),
          secret: true,
        },
        chainKeyAfter: {
          hex: bytesToHex(alice.state.sendingChainKey ?? new Uint8Array()),
          secret: true,
        },
        messageKey: { secret: true },
      },
      {
        dhPublicKey: { hex: bytesToHex(before.dhSelf.publicKey), secret: false },
        previousChainLength: 0,
        messageNumber: 0,
        encoded: { hex: encodedHeader, secret: false },
      },
      { aeadKey: { secret: true }, nonce: { secret: true } },
      {
        associatedData: { hex: bytesToHex(ASSOCIATED_DATA) + encodedHeader, secret: false },
        ciphertext: { hex: bytesToHex(sent.message.ciphertext), secret: false },
      },
    ]);
  });

  it('reports the DH ratchet step and both root derivations on a change of speaker', () => {
    const { alice, bob } = createSession();
    const bobKeyBefore = bytesToHex(bob.state.dhSelf.publicKey);
    const rootKeyBefore = bytesToHex(bob.state.rootKey);
    const sent = send(alice, 'a0');
    const received = receive(bob, sent.message);

    expect(received.trace.operation).toBe('decrypt');
    expect(stepNames(received.trace)).toEqual([
      'header',
      'dh-ratchet',
      'kdf-root',
      'kdf-root',
      'chain-advance',
      'cipher-keys',
      'ciphertext',
    ]);
    expect(received.trace.steps).toMatchObject([
      {},
      {
        performed: true,
        previousRemotePublicKey: null,
        remotePublicKey: { hex: bytesToHex(sent.message.header.dhPublicKey), secret: false },
        previousLocalPublicKey: { hex: bobKeyBefore, secret: false },
        localPublicKey: { hex: bytesToHex(bob.state.dhSelf.publicKey), secret: false },
        previousSendingChainLength: 0,
      },
      {
        chain: 'receiving',
        dhOutput: { secret: true },
        rootKeyBefore: { hex: rootKeyBefore, secret: true },
        rootKeyAfter: { secret: true },
        chainKey: { secret: true },
      },
      {
        chain: 'sending',
        rootKeyAfter: { hex: bytesToHex(bob.state.rootKey), secret: true },
        chainKey: { hex: bytesToHex(bob.state.sendingChainKey ?? new Uint8Array()), secret: true },
      },
      { chain: 'receiving', messageNumber: 0 },
      { messageKey: { hex: messageKeyOf(sent.trace), secret: true } },
      { ciphertext: { hex: bytesToHex(sent.message.ciphertext), secret: false } },
    ]);

    const second = receive(bob, send(alice, 'a1').message);
    expect(second.trace.steps[1]).toMatchObject({ step: 'dh-ratchet', performed: false });
    expect(stepNames(second.trace)).not.toContain('kdf-root');
  });

  it('flags as public only what travels to the relay, and holds no plaintext', () => {
    const { alice, bob } = createSession();
    const traces: RatchetTrace[] = [];
    const onTheWire = new Set<string>([bytesToHex(bob.state.dhSelf.publicKey)]);
    const exchange = (sender: Party, receiver: Party, text: string): void => {
      const sent = send(sender, text);
      const encodedHeader = bytesToHex(encodeHeader(sent.message.header));
      onTheWire.add(bytesToHex(sent.message.header.dhPublicKey));
      onTheWire.add(encodedHeader);
      onTheWire.add(bytesToHex(sent.message.ciphertext));
      onTheWire.add(bytesToHex(ASSOCIATED_DATA) + encodedHeader);
      const received = receive(receiver, sent.message);
      // The receiver's new ratchet key becomes public with its next message.
      onTheWire.add(bytesToHex(receiver.state.dhSelf.publicKey));
      traces.push(sent.trace, received.trace);
    };
    exchange(alice, bob, 'plaintext-one');
    exchange(bob, alice, 'plaintext-two');
    const [late, early] = [send(alice, 'plaintext-three'), send(alice, 'plaintext-four')];
    for (const sent of [late, early]) {
      const encodedHeader = bytesToHex(encodeHeader(sent.message.header));
      onTheWire.add(encodedHeader);
      onTheWire.add(bytesToHex(sent.message.ciphertext));
      onTheWire.add(bytesToHex(ASSOCIATED_DATA) + encodedHeader);
    }
    traces.push(late.trace, early.trace);
    traces.push(receive(bob, early.message).trace, receive(bob, late.message).trace);
    onTheWire.add(bytesToHex(bob.state.dhSelf.publicKey));

    const values = traces.flatMap(traceValues);
    expect(values.length).toBeGreaterThan(50);
    for (const value of values) {
      expect(value.secret).toBe(!onTheWire.has(value.hex));
    }
    const dump = JSON.stringify(traces);
    for (const text of ['plaintext-one', 'plaintext-two', 'plaintext-three', 'plaintext-four']) {
      expect(dump).not.toContain(text);
      expect(dump).not.toContain(bytesToHex(utf8(text)));
    }
  });

  it('is plain JSON data', () => {
    const { alice, bob } = createSession();
    const sent = send(alice, 'a0');
    const received = receive(bob, sent.message);

    // An untyped JSON round trip that loses nothing proves the trace is serializable as is.
    expect(JSON.parse(JSON.stringify(sent.trace))).toEqual(sent.trace);
    expect(JSON.parse(JSON.stringify(received.trace))).toEqual(received.trace);
  });
});
