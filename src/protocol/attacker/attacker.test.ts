/**
 * Tests of the stolen-state attacker on scripted conversations between two
 * real Double Ratchet sessions: the exact reading boundary around a theft
 * (what stays unreadable, what is read, and why), thefts before any message,
 * messages shown in any order and several times, the traces of the attempts,
 * and the guarantee that neither the stolen copy nor the real session is ever
 * modified.
 *
 * The same attacker is checked on 1 000 generated conversations by
 * `double-ratchet/state-theft.property.test.ts`.
 */
// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DoubleRatchetError,
  MAX_SKIP,
  serializeState,
  type RatchetMessage,
} from '../double-ratchet/index.ts';
import {
  ASSOCIATED_DATA,
  createSession,
  deterministicRandom,
  flipBit,
  receive,
  send,
  utf8,
  type Party,
} from '../double-ratchet/test-helpers.ts';
import { bytesToHex } from '../primitives/index.ts';

import {
  stealState,
  tryToRead,
  type AttackerTrace,
  type ObservedMessage,
  type ReadAttempt,
  type StolenStateAttacker,
} from './index.ts';

/** Orders of presentation checked by the order property. */
const ORDER_RUNS = 300;

/** Fixed fast-check seed: the same orders are generated on every run. */
const ORDER_SEED = 20_261_117;

/**
 * Largest number of attempts in one generated order: more than three times
 * the eleven messages of the reference conversation, so that most messages
 * come back several times within one order.
 */
const MAX_ATTEMPTS_PER_ORDER = 40;

/**
 * Time allowed for the order property, in milliseconds. Its failed attempts
 * cost curve multiplications: it takes a few seconds on an idle machine and
 * has exceeded the default five seconds on a busy one.
 */
const ORDER_TIMEOUT_MS = 60_000;

/** The two parties of a scripted conversation: Alice opens it. */
type PeerName = 'alice' | 'bob';

/** A message of a scripted conversation; its plaintext is its name. */
interface ScriptedMessage {
  readonly name: string;
  readonly from: PeerName;
  readonly message: RatchetMessage;
  /** Whether it was sent before the state was copied. */
  sentBeforeTheft: boolean;
}

/** What a scripted conversation lets a test do, step by step. */
interface Script {
  readonly peers: Readonly<Record<PeerName, Party>>;
  /** Has a peer send a message named `name`, whose plaintext is that name. */
  send: (from: PeerName, name: string) => void;
  /** Delivers a named message to its receiver. */
  deliver: (name: string) => void;
  /** Copies the victim's state and returns the attacker. */
  steal: (victim: PeerName) => StolenStateAttacker;
  /** Names of the messages sent so far, in sending order. */
  names: () => string[];
  /** Describes a named message as the attacker observes it. */
  observe: (name: string) => ObservedMessage;
}

/**
 * Starts a scripted conversation on a fixed session.
 *
 * @returns The script controls.
 * @throws {Error} From `deliver` and `observe` when the name was never sent,
 *   and from `observe` when nothing was stolen.
 */
function startScript(): Script {
  const session = createSession('attacker');
  const peers = { alice: session.alice, bob: session.bob };
  const sent = new Map<string, ScriptedMessage>();
  let victim: PeerName | undefined;
  const find = (name: string): ScriptedMessage => {
    const scripted = sent.get(name);
    if (scripted === undefined) {
      throw new Error(`The script uses ${name} before sending it.`);
    }
    return scripted;
  };
  return {
    peers,
    send: (from, name) => {
      const { message } = send(peers[from], name);
      sent.set(name, { name, from, message, sentBeforeTheft: victim === undefined });
    },
    deliver: (name) => {
      const scripted = find(name);
      receive(peers[scripted.from === 'alice' ? 'bob' : 'alice'], scripted.message);
    },
    steal: (name) => {
      victim = name;
      return stealState(
        serializeState(peers[name].state),
        ASSOCIATED_DATA,
        deterministicRandom('attacker/ratchet-keys'),
      );
    },
    names: () => [...sent.keys()],
    observe: (name) => {
      if (victim === undefined) {
        throw new Error('The script observes before stealing a state.');
      }
      const scripted = find(name);
      return {
        direction: scripted.from === victim ? 'from-victim' : 'to-victim',
        seen: scripted.sentBeforeTheft ? 'before-theft' : 'after-theft',
        message: scripted.message,
      };
    },
  };
}

/**
 * Summarizes an attempt on a named message.
 *
 * @param name - Name of the message.
 * @param attempt - Result of the attempt.
 * @returns `name: plaintext` when the attacker read it, `name: REASON` otherwise.
 */
function verdict(name: string, attempt: ReadAttempt): string {
  const { outcome } = attempt;
  return `${name}: ${outcome.read ? new TextDecoder().decode(outcome.plaintext) : outcome.reason}`;
}

/**
 * Has an attacker try the named messages in the given order.
 *
 * @param script - Conversation the messages belong to.
 * @param attacker - Attacker before the first attempt; not modified.
 * @param names - Messages to show, in order; a name may appear several times.
 * @returns One verdict per attempt and the attacker after the last one.
 */
function readInOrder(
  script: Script,
  attacker: StolenStateAttacker,
  names: readonly string[],
): { verdicts: string[]; attacker: StolenStateAttacker } {
  let current = attacker;
  const verdicts = names.map((name) => {
    const attempt = tryToRead(current, script.observe(name));
    current = attempt.attacker;
    return verdict(name, attempt);
  });
  return { verdicts, attacker: current };
}

/**
 * Plays the reference conversation of the reading boundary: Alice's state is
 * copied once a1, a2 and b1 were exchanged, while a3 and b2 are in transit.
 *
 * @returns The script and the attacker holding Alice's state.
 */
function playReferenceConversation(): { script: Script; attacker: StolenStateAttacker } {
  const script = startScript();
  const { send: say, deliver } = script;
  say('alice', 'a1');
  say('alice', 'a2');
  deliver('a1');
  deliver('a2');
  say('bob', 'b1');
  deliver('b1');
  say('alice', 'a3');
  say('bob', 'b2');
  const attacker = script.steal('alice');
  say('alice', 'a4'); // same sending chain as at the theft
  deliver('b2');
  deliver('a3'); // Bob sees Alice's current ratchet key and renews his own
  deliver('a4');
  say('bob', 'b3'); // first message under Bob's new key
  deliver('b3'); // Alice renews her ratchet key: the attacker cannot follow
  say('alice', 'a5'); // first message under Alice's new key
  say('bob', 'b4'); // Bob has not received a5 yet: still his previous chain
  deliver('a5'); // Bob renews his ratchet key against Alice's new one
  deliver('b4');
  say('bob', 'b5');
  say('alice', 'a6');
  return { script, attacker };
}

/** Verdict of every message of the reference conversation, by name. */
const REFERENCE_VERDICTS: Readonly<Record<string, string>> = {
  a1: 'a1: CHAIN_CLOSED_BEFORE_THEFT', // sent by the victim under its previous ratchet key
  a2: 'a2: CHAIN_CLOSED_BEFORE_THEFT',
  b1: 'b1: MESSAGE_KEY_ERASED', // already decrypted by the victim
  a3: 'a3: MESSAGE_KEY_ERASED', // sent by the victim before the theft, current chain
  b2: 'b2: b2', // in transit to the victim: its key is still derivable from the stolen state
  a4: 'a4: a4', // victim's sending chain at the theft
  b3: 'b3: b3', // Bob's new chain is derived from the stolen ratchet private key
  a5: 'a5: RATCHET_KEY_AFTER_THEFT', // victim's new ratchet key: first message out of reach
  b4: 'b4: b4', // sent after a5 but before Bob received it
  b5: 'b5: RATCHET_KEY_AFTER_THEFT', // Bob's next ratchet key: this direction is out of reach too
  a6: 'a6: RATCHET_KEY_AFTER_THEFT',
};

/**
 * Lists the step identifiers of an attempt, in order.
 *
 * @param trace - Trace of the attempt.
 * @returns One identifier per step.
 */
function stepNames(trace: AttackerTrace): string[] {
  return trace.steps.map((step) => step.step);
}

/**
 * Fingerprints everything an attacker holds, to detect any mutation.
 *
 * @param attacker - Attacker to describe.
 * @returns A text that changes whenever a field or a key changes.
 */
function fingerprint(attacker: StolenStateAttacker): string {
  return JSON.stringify({
    stolen: serializeState(attacker.stolen),
    receiving: serializeState(attacker.receiving),
    sendingChainKey:
      attacker.sendingChainKey === null ? null : bytesToHex(attacker.sendingChainKey),
    nextSendingNumber: attacker.nextSendingNumber,
    messageKeys: [...attacker.messageKeys].map(([id, key]) => [id, bytesToHex(key)]),
    associatedData: bytesToHex(attacker.associatedData),
  });
}

describe('the reading boundary of a stolen state', () => {
  it('leaves the past unreadable, reads on until each peer renews its ratchet key', () => {
    const { script, attacker } = playReferenceConversation();

    expect(readInOrder(script, attacker, script.names()).verdicts).toEqual([
      'a1: CHAIN_CLOSED_BEFORE_THEFT',
      'a2: CHAIN_CLOSED_BEFORE_THEFT',
      'b1: MESSAGE_KEY_ERASED',
      'a3: MESSAGE_KEY_ERASED',
      'b2: b2',
      'a4: a4',
      'b3: b3',
      'a5: RATCHET_KEY_AFTER_THEFT',
      'b4: b4',
      'b5: RATCHET_KEY_AFTER_THEFT',
      'a6: RATCHET_KEY_AFTER_THEFT',
    ]);
  });

  it('recovers exactly the bytes the sender encrypted', () => {
    const { script, attacker } = playReferenceConversation();
    let current = attacker;

    for (const name of ['b2', 'a4', 'b3', 'b4']) {
      const attempt = tryToRead(current, script.observe(name));
      current = attempt.attacker;
      expect(attempt.outcome).toEqual({ read: true, plaintext: utf8(name) });
    }
  });

  it('follows the same rule when the initiator is robbed before any message', () => {
    const script = startScript();
    const { send: say, deliver } = script;

    const attacker = script.steal('alice');
    say('alice', 'a1');
    say('alice', 'a2');
    deliver('a1');
    say('bob', 'b1'); // Bob's first ratchet key, derived against Alice's stolen one
    deliver('b1'); // Alice renews her ratchet key
    say('alice', 'a3');
    say('bob', 'b2'); // before receiving a3
    deliver('a3');
    say('bob', 'b3');

    expect(readInOrder(script, attacker, script.names()).verdicts).toEqual([
      'a1: a1',
      'a2: a2',
      'b1: b1',
      'a3: RATCHET_KEY_AFTER_THEFT',
      'b2: b2',
      'b3: RATCHET_KEY_AFTER_THEFT',
    ]);
  });

  it('follows the same rule when the responder is robbed before any message', () => {
    const script = startScript();
    const { send: say, deliver } = script;

    const attacker = script.steal('bob'); // Bob only holds the shared key and his prekey pair
    say('alice', 'a1');
    deliver('a1'); // Bob renews his ratchet key on his very first reception
    say('bob', 'b1');
    say('alice', 'a2'); // before receiving b1
    deliver('b1');
    say('alice', 'a3');

    expect(attacker.sendingChainKey).toBeNull();
    expect(readInOrder(script, attacker, script.names()).verdicts).toEqual([
      'a1: a1',
      'b1: RATCHET_KEY_AFTER_THEFT',
      'a2: a2',
      'a3: RATCHET_KEY_AFTER_THEFT',
    ]);
  });

  it('reads a late message whose key the victim had set aside before the theft', () => {
    const script = startScript();
    const { send: say, deliver } = script;
    say('alice', 'a1');
    deliver('a1');
    say('bob', 'b1'); // delayed by the network
    say('bob', 'b2');
    deliver('b2'); // Alice sets the key of b1 aside
    const attacker = script.steal('alice');

    expect(attacker.stolen.skippedMessageKeys).toHaveLength(1);
    expect(readInOrder(script, attacker, ['b1', 'b2', 'b1']).verdicts).toEqual([
      'b1: b1',
      'b2: MESSAGE_KEY_ERASED',
      'b1: b1',
    ]);
  });
});

describe('order and repetition of the attempts', () => {
  it('gives the same verdicts when the messages are shown in reverse order', () => {
    const { script, attacker } = playReferenceConversation();
    const names = script.names().reverse();

    expect(readInOrder(script, attacker, names).verdicts).toEqual(
      names.map((name) => REFERENCE_VERDICTS[name]),
    );
  });

  it(
    'gives the same verdict for a message in any order, however often it is shown',
    () => {
      const { script, attacker } = playReferenceConversation();
      const allNames = script.names();

      fc.assert(
        fc.property(
          fc.array(fc.constantFrom(...allNames), {
            minLength: 1,
            maxLength: MAX_ATTEMPTS_PER_ORDER,
          }),
          (names) => {
            expect(readInOrder(script, attacker, names).verdicts).toEqual(
              names.map((name) => REFERENCE_VERDICTS[name]),
            );
          },
        ),
        { seed: ORDER_SEED, numRuns: ORDER_RUNS },
      );
    },
    ORDER_TIMEOUT_MS,
  );

  it('reads the messages of the stolen sending chain shown out of order', () => {
    const script = startScript();
    const { send: say, deliver } = script;
    say('alice', 'a1');
    deliver('a1');
    say('bob', 'b1');
    deliver('b1');
    const attacker = script.steal('alice');
    say('alice', 'a2');
    say('alice', 'a3');
    say('alice', 'a4');

    const result = readInOrder(script, attacker, ['a4', 'a2', 'a3', 'a4']);

    expect(result.verdicts).toEqual(['a4: a4', 'a2: a2', 'a3: a3', 'a4: a4']);
    // One derivation per message of the chain, whatever the order.
    expect(result.attacker.nextSendingNumber).toBe(attacker.nextSendingNumber + 3);
    expect(result.attacker.messageKeys.size).toBe(3);
  });

  it('reads the messages to the victim shown out of order across a ratchet step', () => {
    const { script, attacker } = playReferenceConversation();

    // b4 and b3 belong to a chain the copy only reaches through a ratchet
    // step; b2 belongs to the chain that step closes.
    expect(readInOrder(script, attacker, ['b4', 'b2', 'b3', 'b5', 'b1']).verdicts).toEqual([
      'b4: b4',
      'b2: b2',
      'b3: b3',
      'b5: RATCHET_KEY_AFTER_THEFT',
      'b1: MESSAGE_KEY_ERASED',
    ]);
  });
});

describe('rejected attempts', () => {
  it('does not read an altered message, and still reads the authentic one', () => {
    const { script, attacker } = playReferenceConversation();
    const alter = (name: string): ObservedMessage => {
      const observed = script.observe(name);
      return {
        ...observed,
        message: { ...observed.message, ciphertext: flipBit(observed.message.ciphertext, 0) },
      };
    };

    for (const name of ['a4', 'b2']) {
      const altered = tryToRead(attacker, alter(name));
      expect(altered.outcome).toEqual({ read: false, reason: 'AUTHENTICATION_FAILED' });
      expect(verdict(name, tryToRead(altered.attacker, script.observe(name)))).toBe(
        `${name}: ${name}`,
      );
      // Also once the attacker holds the key of the authentic message.
      const { attacker: after } = tryToRead(attacker, script.observe(name));
      expect(tryToRead(after, alter(name)).outcome).toEqual({
        read: false,
        reason: 'AUTHENTICATION_FAILED',
      });
    }
  });

  it('does not read a message under other associated data', () => {
    const { script } = playReferenceConversation();
    const elsewhere = stealState(
      serializeState(script.peers.alice.state),
      utf8('another session'),
      deterministicRandom('attacker/ratchet-keys'),
    );

    expect(tryToRead(elsewhere, script.observe('a6')).outcome).toEqual({
      read: false,
      reason: 'MESSAGE_KEY_ERASED',
    });
    script.send('alice', 'a7');
    expect(tryToRead(elsewhere, script.observe('a7')).outcome).toEqual({
      read: false,
      reason: 'AUTHENTICATION_FAILED',
    });
  });

  it('refuses a malformed header and a header too far ahead in the stolen chain', () => {
    const { script, attacker } = playReferenceConversation();
    const a4 = script.observe('a4');
    const withNumber = (messageNumber: number): ObservedMessage => ({
      ...a4,
      message: { ...a4.message, header: { ...a4.message.header, messageNumber } },
    });

    const malformed = tryToRead(attacker, withNumber(-1));
    expect(malformed.outcome).toEqual({ read: false, reason: 'INVALID_HEADER' });
    expect(stepNames(malformed.trace)).toEqual(['attacker-outcome']);

    const tooFar = tryToRead(attacker, withNumber(a4.message.header.messageNumber + MAX_SKIP + 1));
    expect(tooFar.outcome).toEqual({ read: false, reason: 'TOO_MANY_SKIPPED_MESSAGES' });
    expect(tooFar.attacker).toBe(attacker);
  });

  it('refuses a text that is not a serialized session state', () => {
    expect(() => stealState('{"version":1}', ASSOCIATED_DATA)).toThrow(DoubleRatchetError);
    expect(() => stealState('not json', ASSOCIATED_DATA)).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE' }),
    );
  });

  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])(
    'refuses a state text carrying a field named %s, and inherits nothing from it',
    (name) => {
      const { script } = playReferenceConversation();
      const genuine = serializeState(script.peers.alice.state);
      const planted = '{"rootKey":"planted","planted":true}';
      // Written in the text itself: once parsed, the field is an entry of the
      // object, also when it is called `__proto__`.
      const text = genuine.replace('{', `{${JSON.stringify(name)}:${planted},`);
      const parsed: unknown = JSON.parse(text);
      expect(typeof parsed === 'object' && parsed !== null && Object.hasOwn(parsed, name)).toBe(
        true,
      );

      expect(() => stealState(text, ASSOCIATED_DATA)).toThrow(
        expect.objectContaining({ code: 'INVALID_STATE' }),
      );
      expect('planted' in {}).toBe(false);
      // The genuine text is still accepted, and reads as before.
      const attacker = stealState(genuine, ASSOCIATED_DATA);
      expect(serializeState(attacker.stolen)).toBe(genuine);
    },
  );
});

describe('what an attempt never modifies', () => {
  it('leaves the real session, the stolen text and every earlier attacker untouched', () => {
    const { script, attacker } = playReferenceConversation();
    const realSessions = [script.peers.alice.state, script.peers.bob.state].map(serializeState);
    const initialFingerprint = fingerprint(attacker);
    const stolenText = serializeState(attacker.stolen);

    let current = attacker;
    const history: { attacker: StolenStateAttacker; fingerprint: string }[] = [];
    for (const name of [...script.names(), ...script.names().reverse()]) {
      history.push({ attacker: current, fingerprint: fingerprint(current) });
      current = tryToRead(current, script.observe(name)).attacker;
    }

    expect(fingerprint(attacker)).toBe(initialFingerprint);
    for (const earlier of history) {
      expect(fingerprint(earlier.attacker)).toBe(earlier.fingerprint);
    }
    expect(serializeState(current.stolen)).toBe(stolenText);
    expect(fingerprint(current)).not.toBe(initialFingerprint);
    expect([script.peers.alice.state, script.peers.bob.state].map(serializeState)).toEqual(
      realSessions,
    );
    // The real session goes on, unaware of the copy.
    script.send('bob', 'b6');
    script.deliver('b6');
    expect(verdict('b6', tryToRead(current, script.observe('b6')))).toBe(
      'b6: RATCHET_KEY_AFTER_THEFT',
    );
  });

  it('holds its own copy of the associated data', () => {
    const script = startScript();
    const associatedData = Uint8Array.from(ASSOCIATED_DATA);
    const attacker = stealState(serializeState(script.peers.alice.state), associatedData);

    associatedData.fill(0);

    expect(attacker.associatedData).toEqual(ASSOCIATED_DATA);
  });

  it('returns the same attacker when an attempt taught it nothing', () => {
    const { script, attacker } = playReferenceConversation();

    for (const name of ['a1', 'b1', 'a3', 'a5', 'b5']) {
      expect(tryToRead(attacker, script.observe(name)).attacker).toBe(attacker);
    }
    const afterA4 = tryToRead(attacker, script.observe('a4')).attacker;
    expect(afterA4).not.toBe(attacker);
    expect(tryToRead(afterA4, script.observe('a4')).attacker).toBe(afterA4);
  });
});

describe('the trace of an attempt', () => {
  it('shows the stolen sending chain derived up to a message of the victim', () => {
    const { script, attacker } = playReferenceConversation();

    const { trace } = tryToRead(attacker, script.observe('a4'));

    expect(trace.direction).toBe('from-victim');
    expect(stepNames(trace)).toEqual([
      'header',
      'stolen-sending-chain',
      'chain-advance',
      'cipher-keys',
      'ciphertext',
      'attacker-outcome',
    ]);
    expect(trace.steps[1]).toMatchObject({
      sameChain: true,
      firstStolenMessageNumber: attacker.stolen.sendingMessageNumber,
      messageNumber: attacker.stolen.sendingMessageNumber,
    });
    expect(trace.steps[2]).toMatchObject({
      chain: 'sending',
      chainKeyBefore: { hex: bytesToHex(attacker.sendingChainKey ?? utf8('')), secret: true },
    });
    expect(trace.steps.at(-1)).toEqual({ step: 'attacker-outcome', read: true });
  });

  it('shows why a message of the victim is out of reach', () => {
    const { script, attacker } = playReferenceConversation();

    const erased = tryToRead(attacker, script.observe('a3')).trace;
    const renewed = tryToRead(attacker, script.observe('a5')).trace;

    expect(stepNames(erased)).toEqual(['header', 'stolen-sending-chain', 'attacker-outcome']);
    expect(erased.steps[1]).toMatchObject({
      sameChain: true,
      firstStolenMessageNumber: 1,
      messageNumber: 0,
    });
    expect(erased.steps.at(-1)).toEqual({
      step: 'attacker-outcome',
      read: false,
      reason: 'MESSAGE_KEY_ERASED',
    });
    expect(stepNames(renewed)).toEqual(['header', 'stolen-sending-chain', 'attacker-outcome']);
    expect(renewed.steps[1]).toMatchObject({ sameChain: false });
  });

  it('embeds the trace of the real decryption for a message to the victim', () => {
    const { script, attacker } = playReferenceConversation();

    const followed = tryToRead(attacker, script.observe('b3')).trace;
    const lost = tryToRead(attacker, script.observe('b5')).trace;

    expect(followed.direction).toBe('to-victim');
    expect(stepNames(followed)).toEqual(['header', 'victim-copy-decrypt', 'attacker-outcome']);
    const copyStep = followed.steps[1];
    if (copyStep?.step !== 'victim-copy-decrypt') {
      throw new Error('Expected the step of the copy.');
    }
    expect(copyStep.decrypted).toBe(true);
    // The copy follows Bob's new key with the stolen ratchet private key.
    expect(copyStep.ratchet.steps).toContainEqual(
      expect.objectContaining({
        step: 'dh-ratchet',
        performed: true,
        previousLocalPublicKey: {
          hex: bytesToHex(attacker.stolen.dhSelf.publicKey),
          secret: false,
        },
      }),
    );
    expect(lost.steps[1]).toMatchObject({ step: 'victim-copy-decrypt', decrypted: false });
    const lostCopyStep = lost.steps[1];
    if (lostCopyStep?.step !== 'victim-copy-decrypt') {
      throw new Error('Expected the step of the copy.');
    }
    expect(lostCopyStep.ratchet.steps.at(-1)).toEqual({
      step: 'rejected',
      reason: 'AUTHENTICATION_FAILED',
    });
  });

  it('shows the key kept from an earlier attempt', () => {
    const { script, attacker } = playReferenceConversation();
    const { attacker: afterB3 } = tryToRead(attacker, script.observe('b3'));

    const again = tryToRead(afterB3, script.observe('b3')).trace;

    expect(stepNames(again)).toEqual([
      'header',
      'held-message-key',
      'cipher-keys',
      'ciphertext',
      'attacker-outcome',
    ]);
    expect(again.steps[1]).toMatchObject({
      messageNumber: 0,
      messageKey: {
        hex: bytesToHex([...afterB3.messageKeys.values()][0] ?? utf8('')),
        secret: true,
      },
    });
  });

  it('holds keys flagged as secrets and never any plaintext', () => {
    const script = startScript();
    const { send: say, deliver } = script;
    const names = {
      past: 'a message the victim sent before the theft',
      sent: 'a message the victim sends after the theft',
      received: 'a message the victim receives after the theft',
    };
    say('alice', names.past);
    deliver(names.past);
    const attacker = script.steal('alice');
    say('alice', names.sent);
    say('bob', names.received);

    let current = attacker;
    const traces: AttackerTrace[] = [];
    const verdicts: string[] = [];
    for (const name of [...script.names(), ...script.names()]) {
      const attempt = tryToRead(current, script.observe(name));
      current = attempt.attacker;
      traces.push(attempt.trace);
      verdicts.push(verdict(name, attempt));
    }

    expect(verdicts.slice(0, 3)).toEqual([
      `${names.past}: MESSAGE_KEY_ERASED`,
      `${names.sent}: ${names.sent}`,
      `${names.received}: ${names.received}`,
    ]);
    const everything = JSON.stringify(traces);
    for (const name of script.names()) {
      expect(everything).not.toContain(bytesToHex(utf8(name)));
    }
    expect(everything).toContain(
      `{"hex":"${bytesToHex(attacker.sendingChainKey ?? utf8(''))}","secret":true}`,
    );
    expect(everything).toContain(
      `{"hex":"${bytesToHex(attacker.stolen.dhSelf.publicKey)}","secret":false}`,
    );
    expect(everything).not.toContain(bytesToHex(attacker.stolen.dhSelf.privateKey));
  });
});
