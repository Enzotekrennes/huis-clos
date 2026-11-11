/**
 * Property tests of forward secrecy and post-compromise recovery, checked by
 * execution: an attacker copies one peer's session state at an arbitrary
 * instant, sees every message, and really tries to decrypt each one. The
 * attacker is the one the application ships (`src/protocol/attacker/`).
 *
 * The properties locate the exact boundary of what the attacker reads. With
 * the victim being the peer whose state is copied at instant t, a message is
 * unreadable in exactly four cases:
 *
 * - (a) the victim sent it before t;
 * - (b) the victim had already decrypted it before t;
 * - (c) the victim sent it under a ratchet key generated after t, i.e. from
 *   the first message it sends after decrypting, after t, a message that
 *   carries a ratchet key of its peer it had never seen;
 * - (d) the peer sent it after decrypting a message of kind (c).
 *
 * Everything else is read, in particular what the peer sends between (c) and
 * (d): the recovery of that direction waits for the peer's own ratchet step.
 *
 * Every property checks 1 000 generated scenarios from a fixed seed; the
 * scenarios are shared and executed once (see `ratchet.property.test.ts`).
 * Three scripted conversations at the end of the file pin the boundary on
 * named messages, including a theft before any message is exchanged.
 */
// @vitest-environment node
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';

import {
  stealState,
  tryToRead,
  type ObservedMessage as AttackerObservation,
  type StolenStateAttacker,
} from '../attacker/index.ts';
import { bytesToHex } from '../primitives/index.ts';

import {
  actions,
  applyAction,
  createNetwork,
  handOver,
  peerOf,
  scenarios,
  sendText,
  type Network,
  type PeerName,
  type Scenario,
  type WireMessage,
} from './adversarial-network.ts';
import { serializeState } from './index.ts';
import { deterministicRandom } from './test-helpers.ts';

/** Scenarios checked per property. */
const RUNS = 1000;

/** Fixed fast-check seed: the same scenarios are generated on every run. */
const SEED = 20_261_112;

/** Time allowed for one property, far above what it takes on a loaded machine. */
const PROPERTY_TIMEOUT_MS = 300_000;

/**
 * Largest number of generated actions around the theft. Lower than the
 * default: the attacker's failed attempts cost curve multiplications too.
 */
const MAX_GENERATED_ACTIONS = 10;

/** Run parameters shared by every property of this file. */
const PARAMETERS = { seed: SEED, numRuns: RUNS } as const;

/** A conversation with reordering and losses, a victim and the instant of the theft. */
interface TheftScenario {
  readonly conversation: Scenario;
  /** Peer whose state is copied. */
  readonly victim: PeerName;
  /** The state is copied after this many actions, modulo the number of actions plus one. */
  readonly theftAfter: number;
}

const theftScenarios: fc.Arbitrary<TheftScenario> = fc.record({
  conversation: scenarios([actions.lose], MAX_GENERATED_ACTIONS),
  victim: fc.constantFrom<PeerName>('alice', 'bob'),
  theftAfter: fc.nat({ max: 1000 }),
});

/** Why the attacker is expected to fail on a message; `null` when it must read it. */
type Protection =
  | 'sent-by-victim-before-theft'
  | 'decrypted-by-victim-before-theft'
  | 'sent-by-victim-under-new-ratchet-key'
  | 'sent-by-peer-after-its-ratchet-step'
  | null;

/**
 * Describes a message of the model network as the attacker observes it.
 *
 * @param wire - Message put on the network.
 * @param victim - Peer whose state was copied.
 * @param messagesBeforeTheft - Number of messages sent when the state was copied.
 * @returns The observation to hand to the attacker.
 */
function observationOf(
  wire: WireMessage,
  victim: PeerName,
  messagesBeforeTheft: number,
): AttackerObservation {
  return {
    direction: wire.to === victim ? 'to-victim' : 'from-victim',
    seen: wire.id < messagesBeforeTheft ? 'before-theft' : 'after-theft',
    message: wire.message,
  };
}

/** One message of the conversation, as the attacker experienced it. */
interface ObservedMessage {
  readonly wire: WireMessage;
  /** Why the message should be out of reach, from the timeline alone. */
  readonly protection: Protection;
  /** Whether the message was sent after the victim's first new ratchet key and still expected readable. */
  readonly inRecoveryGap: boolean;
  /** What the attacker obtained by actually decrypting; `null` when it failed. */
  readonly read: Uint8Array | null;
}

/**
 * Plays a scenario around a theft, then lets the attacker try every message
 * in sending order:
 *
 * 1. opening: one message each way, delivered at once, so that the victim
 *    has a past whatever the instant of the theft (thefts of a session that
 *    has not exchanged anything yet are covered by a scripted test below);
 * 2. the generated actions, the victim's state being copied after
 *    `theftAfter` of them;
 * 3. ending: the victim then the peer send a message that is delivered at
 *    once, which makes the victim renew its ratchet key; the victim sends
 *    under that new key; the peer sends once before receiving that message
 *    and once after. Whatever happened before, the ending contains a message
 *    the attacker reads and a protected message in each direction, and,
 *    unless both peers had already renewed their keys, a message of the peer
 *    still readable after the victim's new key.
 *
 * @param scenario - Conversation, victim and instant of the theft.
 * @returns Every message with its expected protection and the attacker's result.
 */
function observeTheft(scenario: TheftScenario): ObservedMessage[] {
  const { conversation, victim } = scenario;
  const peer = peerOf(victim);
  const network = createNetwork(conversation.session, conversation.ratchetSeed);
  handOver(network, sendText(network, 'alice', 'opening message from alice'), 'authentic');
  handOver(network, sendText(network, 'bob', 'opening message from bob'), 'authentic');
  const theftIndex = scenario.theftAfter % (conversation.actions.length + 1);
  conversation.actions.slice(0, theftIndex).forEach((action) => {
    applyAction(network, action);
  });

  const stolen = network.peers[victim].state;
  let attacker = stealState(
    serializeState(stolen),
    network.peers[victim].associatedData,
    deterministicRandom('stolen-state-attacker'),
  );
  const eventsBeforeTheft = network.events.length;
  const messagesBeforeTheft = network.wires.length;

  conversation.actions.slice(theftIndex).forEach((action) => {
    applyAction(network, action);
  });
  handOver(network, sendText(network, victim, 'ending: victim, delivered'), 'authentic');
  handOver(network, sendText(network, peer, 'ending: peer, delivered'), 'authentic');
  const renewed = sendText(network, victim, 'ending: victim under a new ratchet key');
  sendText(network, peer, 'ending: peer, before receiving the new ratchet key');
  handOver(network, renewed, 'authentic');
  sendText(network, peer, 'ending: peer, after receiving the new ratchet key');

  const timeline = timelineOf(
    network,
    victim,
    eventsBeforeTheft,
    messagesBeforeTheft,
    stolen.dhSelf.publicKey,
  );
  return network.wires.map((wire) => {
    const protection = timeline.protectionOf(wire);
    const attempt = tryToRead(attacker, observationOf(wire, victim, messagesBeforeTheft));
    attacker = attempt.attacker;
    return {
      wire,
      protection,
      inRecoveryGap: protection === null && timeline.isAfterVictimRenewal(wire),
      read: attempt.outcome.read ? attempt.outcome.plaintext : null,
    };
  });
}

/** Answers, from the order of events alone, whether a message should be protected. */
interface Timeline {
  protectionOf: (wire: WireMessage) => Protection;
  isAfterVictimRenewal: (wire: WireMessage) => boolean;
}

/**
 * Builds the expected protection of every message from the timeline of the
 * conversation, without any key derivation: who sent what before or after the
 * theft, and when each peer renewed its ratchet key.
 *
 * @param network - Finished conversation.
 * @param victim - Peer whose state was copied.
 * @param eventsBeforeTheft - Number of logged events when the state was copied.
 * @param messagesBeforeTheft - Number of messages sent when the state was copied.
 * @param stolenRatchetPublicKey - Ratchet public key the victim was sending
 *   under when its state was copied.
 * @returns The classification functions.
 */
function timelineOf(
  network: Network,
  victim: PeerName,
  eventsBeforeTheft: number,
  messagesBeforeTheft: number,
  stolenRatchetPublicKey: Uint8Array,
): Timeline {
  const stolenRatchetKey = bytesToHex(stolenRatchetPublicKey);
  const isUnderNewKey = (wire: WireMessage): boolean =>
    wire.from === victim &&
    wire.id >= messagesBeforeTheft &&
    bytesToHex(wire.message.header.dhPublicKey) !== stolenRatchetKey;

  const decryptedBeforeTheft = new Set<number>();
  const sentAtEvent = new Map<number, number>();
  let peerRenewedAtEvent = Number.POSITIVE_INFINITY;
  network.events.forEach((event, index) => {
    if (event.type === 'sent') {
      sentAtEvent.set(event.wire.id, index);
    }
    if (event.type !== 'attempt' || !event.outcome.ok) {
      return;
    }
    if (index < eventsBeforeTheft && event.wire.to === victim) {
      decryptedBeforeTheft.add(event.wire.id);
    }
    if (isUnderNewKey(event.wire)) {
      peerRenewedAtEvent = Math.min(peerRenewedAtEvent, index);
    }
  });
  const victimRenewedAtMessage =
    network.wires.find((wire) => isUnderNewKey(wire))?.id ?? Number.POSITIVE_INFINITY;

  return {
    protectionOf: (wire) => {
      if (wire.from === victim) {
        if (wire.id < messagesBeforeTheft) {
          return 'sent-by-victim-before-theft';
        }
        return wire.id >= victimRenewedAtMessage ? 'sent-by-victim-under-new-ratchet-key' : null;
      }
      if (decryptedBeforeTheft.has(wire.id)) {
        return 'decrypted-by-victim-before-theft';
      }
      return (sentAtEvent.get(wire.id) ?? 0) > peerRenewedAtEvent
        ? 'sent-by-peer-after-its-ratchet-step'
        : null;
    },
    isAfterVictimRenewal: (wire) => wire.id > victimRenewedAtMessage,
  };
}

/** Violations found in one scenario, by property; all empty when it is sound. */
interface Violations {
  /** (i) A message already decrypted or sent by the victim before the theft was read. */
  readonly past: string[];
  /** (ii) A message the stolen keys still cover was not read, or was read wrongly. */
  readonly reachable: string[];
  /** (iii) A message sent after a peer renewed its ratchet key was read. */
  readonly recovered: string[];
}

/** Number of executed scenarios in which each situation occurred. */
const coverage = {
  protectedPast: 0,
  readAfterTheft: 0,
  victimRecovered: 0,
  peerRecovered: 0,
  readInRecoveryGap: 0,
};

/** Analyses of the scenarios already executed, by scenario. */
const analyses = new Map<string, Violations>();

/**
 * Executes a theft scenario once and compares, message by message, what the
 * attacker decrypted with what the timeline says it may reach.
 *
 * @param scenario - Scenario to analyse.
 * @returns The violations by property.
 */
function analyse(scenario: TheftScenario): Violations {
  const key = JSON.stringify(scenario, (_name, value: unknown) =>
    value instanceof Uint8Array ? bytesToHex(value) : value,
  );
  const cached = analyses.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const violations: Violations = { past: [], reachable: [], recovered: [] };
  const seen = new Set<keyof typeof coverage>();
  for (const { wire, protection, inRecoveryGap, read } of observeTheft(scenario)) {
    const name = `message ${String(wire.id)} from ${wire.from}`;
    if (protection === null) {
      if (read === null) {
        violations.reachable.push(`${name}: not read although the stolen keys cover it`);
      } else if (bytesToHex(read) !== bytesToHex(wire.plaintext)) {
        violations.reachable.push(`${name}: read as something else than its plaintext`);
      }
      seen.add('readAfterTheft');
      if (inRecoveryGap) {
        seen.add('readInRecoveryGap');
      }
      continue;
    }
    const isPast = protection.endsWith('before-theft');
    if (read !== null) {
      violations[isPast ? 'past' : 'recovered'].push(`${name}: read despite ${protection}`);
    }
    if (isPast) {
      seen.add('protectedPast');
    } else {
      seen.add(wire.from === scenario.victim ? 'victimRecovered' : 'peerRecovered');
    }
  }
  for (const situation of seen) {
    coverage[situation] += 1;
  }
  analyses.set(key, violations);
  return violations;
}

describe('an attacker holding a copy of one session state', () => {
  afterAll(() => {
    // A property that never met its subject would pass for nothing. The
    // opening and the ending guarantee a protected past, a readable message
    // and a recovery in each direction in every scenario; the gap between
    // the two recoveries is missing when the generated part closed it already.
    expect(analyses.size).toBeGreaterThanOrEqual(RUNS);
    expect(coverage).toMatchObject({
      protectedPast: analyses.size,
      readAfterTheft: analyses.size,
      victimRecovered: analyses.size,
      peerRecovered: analyses.size,
    });
    expect(coverage.readInRecoveryGap).toBeGreaterThan(analyses.size / 2);
  });

  it(
    'reads no earlier message that the victim had already decrypted or sent (forward secrecy)',
    () => {
      fc.assert(
        fc.property(theftScenarios, (scenario) => {
          expect(analyse(scenario).past).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'reads every message the stolen keys still cover, as long as it can follow the ratchet',
    () => {
      fc.assert(
        fc.property(theftScenarios, (scenario) => {
          expect(analyse(scenario).reachable).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'reads nothing a peer sends after renewing its ratchet key (post-compromise recovery)',
    () => {
      fc.assert(
        fc.property(theftScenarios, (scenario) => {
          expect(analyse(scenario).recovered).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});

/** What a scripted conversation lets a test do, step by step. */
interface Script {
  /** Has a peer send a message named `name`, whose plaintext is that name. */
  send: (from: PeerName, name: string) => void;
  /** Delivers a named message to its receiver. */
  deliver: (name: string) => void;
  /** Copies the victim's state; from then on the attacker exists. */
  steal: (victim: PeerName) => void;
  /** Has the attacker try every message sent so far, in sending order. */
  readAll: () => string[];
}

/**
 * Starts a scripted conversation on a fixed session.
 *
 * @returns The script controls. `readAll` gives one line per message:
 *   `name: plaintext` when the attacker decrypted it, `name: unreadable` otherwise.
 * @throws {Error} From `deliver` when the name was never sent, and from
 *   `readAll` when nothing was stolen.
 */
function startScript(): Script {
  const network = createNetwork(1, 1);
  const sent = new Map<string, WireMessage>();
  let theft:
    { victim: PeerName; attacker: StolenStateAttacker; messagesBeforeTheft: number } | undefined;
  return {
    send: (from, name) => {
      sent.set(name, sendText(network, from, name));
    },
    deliver: (name) => {
      const wire = sent.get(name);
      if (wire === undefined) {
        throw new Error(`The script delivers ${name} before sending it.`);
      }
      handOver(network, wire, 'authentic');
    },
    steal: (victim) => {
      const { state, associatedData } = network.peers[victim];
      theft = {
        victim,
        attacker: stealState(
          serializeState(state),
          associatedData,
          deterministicRandom('stolen-state-attacker'),
        ),
        messagesBeforeTheft: network.wires.length,
      };
    },
    readAll: () => {
      if (theft === undefined) {
        throw new Error('The script reads before stealing a state.');
      }
      const { victim, messagesBeforeTheft } = theft;
      let { attacker } = theft;
      return [...sent].map(([name, wire]) => {
        const attempt = tryToRead(attacker, observationOf(wire, victim, messagesBeforeTheft));
        attacker = attempt.attacker;
        const { outcome } = attempt;
        return `${name}: ${outcome.read ? new TextDecoder().decode(outcome.plaintext) : 'unreadable'}`;
      });
    },
  };
}

describe('the reading boundary of a stolen state, on scripted conversations', () => {
  it('stops at the first message under a new ratchet key, in each direction', () => {
    const { send, deliver, steal, readAll } = startScript();

    // Before the theft: two messages each way are exchanged, then one message
    // of each peer is still in transit when Alice's state is copied.
    send('alice', 'a1');
    send('alice', 'a2');
    deliver('a1');
    deliver('a2');
    send('bob', 'b1');
    deliver('b1');
    send('alice', 'a3');
    send('bob', 'b2');
    steal('alice');
    send('alice', 'a4'); // same sending chain as at the theft
    deliver('a3'); // Bob sees Alice's current ratchet key and renews his own
    send('bob', 'b3'); // first message under Bob's new key
    deliver('b3'); // Alice renews her ratchet key: the attacker cannot follow
    send('alice', 'a5'); // first message under Alice's new key
    send('bob', 'b4'); // Bob has not received a5 yet: still his previous chain
    deliver('a5'); // Bob renews his ratchet key against Alice's new one
    send('bob', 'b5');
    send('alice', 'a6');

    expect(readAll()).toEqual([
      'a1: unreadable', // sent by the victim before the theft, previous chain
      'a2: unreadable',
      'b1: unreadable', // already decrypted by the victim
      'a3: unreadable', // sent by the victim before the theft, current chain
      'b2: b2', // in transit to the victim: its key is still in the stolen state
      'a4: a4', // victim's sending chain at the theft
      'b3: b3', // Bob's new chain is derived from the stolen ratchet private key
      'a5: unreadable', // victim's new ratchet key: first message out of reach
      'b4: b4', // sent after a5 but before Bob received it
      'b5: unreadable', // Bob's next ratchet key: this direction is out of reach too
      'a6: unreadable',
    ]);
  });

  it('follows the same rule when the initiator is robbed before any message', () => {
    const { send, deliver, steal, readAll } = startScript();

    steal('alice');
    send('alice', 'a1');
    send('alice', 'a2');
    deliver('a1');
    send('bob', 'b1'); // Bob's first ratchet key, derived against Alice's stolen one
    deliver('b1'); // Alice renews her ratchet key
    send('alice', 'a3');
    send('bob', 'b2'); // before receiving a3
    deliver('a3');
    send('bob', 'b3');

    expect(readAll()).toEqual([
      'a1: a1',
      'a2: a2',
      'b1: b1',
      'a3: unreadable',
      'b2: b2',
      'b3: unreadable',
    ]);
  });

  it('follows the same rule when the responder is robbed before any message', () => {
    const { send, deliver, steal, readAll } = startScript();

    steal('bob'); // Bob only holds the shared key and his signed prekey pair
    send('alice', 'a1');
    deliver('a1'); // Bob renews his ratchet key on his very first reception
    send('bob', 'b1');
    send('alice', 'a2'); // before receiving b1
    deliver('b1');
    send('alice', 'a3');

    expect(readAll()).toEqual(['a1: a1', 'b1: unreadable', 'a2: a2', 'a3: unreadable']);
  });
});
