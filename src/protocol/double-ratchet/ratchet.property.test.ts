/**
 * Property tests of the Double Ratchet over sessions opened by a real X3DH
 * agreement: an adversarial network reorders, drops, replays and alters
 * messages, and the properties state what must hold whatever it does.
 *
 * Every property checks 1 000 generated scenarios from a fixed seed, so a
 * failure is reproducible: fast-check prints the seed, the path and the
 * shrunk scenario. The properties share one scenario generator and one seed,
 * hence the same 1 000 scenarios; each scenario is executed once and its
 * analysis is cached, because a scenario costs tens of curve multiplications.
 * The model lives in `adversarial-network.ts`.
 */
// @vitest-environment node
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';

import { bytesToHex, hmacSha256 } from '../primitives/index.ts';

import {
  actions,
  runScenario,
  scenarios,
  type AttemptKind,
  type Network,
  type NetworkEvent,
  type PeerName,
  type Scenario,
} from './adversarial-network.ts';
import {
  deserializeState,
  serializeState,
  type DoubleRatchetErrorCode,
  type RatchetState,
} from './index.ts';

/** Scenarios checked per property. */
const RUNS = 1000;

/** Fixed fast-check seed: the same scenarios are generated on every run. */
const SEED = 20_261_111;

/** Time allowed for one property, far above what it takes on a loaded machine. */
const PROPERTY_TIMEOUT_MS = 300_000;

/** Run parameters shared by every property of this file. */
const PARAMETERS = { seed: SEED, numRuns: RUNS } as const;

/** Scenarios mixing every action of the adversary. */
const anyScenario = scenarios([
  actions.lose,
  actions.replay,
  actions.tamper,
  actions.wrongAssociatedData,
]);

/** Error codes each attack may legitimately end with. */
const EXPECTED_REJECTIONS: Record<Exclude<AttemptKind, 'authentic'>, DoubleRatchetErrorCode[]> = {
  // A replay inside the current chain is recognized by its number; a replay
  // from a closed chain looks like a new ratchet key and fails authentication.
  replay: ['DUPLICATE_MESSAGE', 'AUTHENTICATION_FAILED'],
  // An altered header can also name an unusable key or an absurd counter.
  tamper: [
    'AUTHENTICATION_FAILED',
    'DUPLICATE_MESSAGE',
    'INVALID_HEADER',
    'TOO_MANY_SKIPPED_MESSAGES',
  ],
  'wrong-associated-data': ['AUTHENTICATION_FAILED'],
};

/** Violations found in one scenario, by the property they break; all empty when it is sound. */
interface Violations {
  /** A genuine message was rejected, decrypted to something else, or accepted twice. */
  readonly delivery: string[];
  /** The conversation did not survive: a message that was not dropped never got through. */
  readonly completion: string[];
  /** A replayed message was accepted, or rejected the wrong way. */
  readonly replay: string[];
  /** An altered message was accepted, or rejected the wrong way. */
  readonly tamper: string[];
  /** A wrong associated data was accepted, or rejected the wrong way. */
  readonly 'wrong-associated-data': string[];
  /** A message key served twice, or a used or replaced key stayed in a state. */
  readonly keys: string[];
}

/** What is kept of an executed scenario. */
interface Analysis {
  readonly violations: Violations;
  /** One line per event: what happened and a digest of both states after it. */
  readonly transcript: readonly string[];
}

/** Number of executed scenarios in which each situation occurred, to prove the properties were exercised. */
const coverage = {
  deliveredOutOfOrder: 0,
  deliveredAfterLoss: 0,
  replay: 0,
  tamper: 0,
  'wrong-associated-data': 0,
};

/**
 * Describes an event for a violation message.
 *
 * @param event - Event to describe.
 * @param index - Its position in the log.
 * @returns A short label such as `event 12 (attempt: replay of message 3)`.
 */
function label(event: NetworkEvent, index: number): string {
  const detail =
    event.type === 'attempt' ? `: ${event.kind} of message ${String(event.wire.id)}` : '';
  return `event ${String(index)} (${event.type}${detail})`;
}

/**
 * Checks every handing of a message to a receiver.
 *
 * - A genuine message decrypts to the exact plaintext, and at most once.
 * - A replayed or altered message, or a wrong associated data, is rejected
 *   with one of the expected typed errors and leaves the state untouched.
 *
 * @param network - Network after the scenario.
 * @param violations - Receives one sentence per broken rule.
 */
function checkAttempts(network: Network, violations: Violations): void {
  const seen = new Set<keyof typeof coverage>();
  const accepted = new Set<number>();
  const highestAccepted: Record<PeerName, number> = { alice: -1, bob: -1 };
  const lostBefore: Record<PeerName, boolean> = { alice: false, bob: false };
  network.events.forEach((event, index) => {
    if (event.type === 'lost') {
      lostBefore[event.wire.to] = true;
    }
    if (event.type !== 'attempt') {
      return;
    }
    const { kind, wire, outcome } = event;
    if (kind === 'authentic') {
      if (!outcome.ok) {
        violations.delivery.push(`${label(event, index)}: rejected with ${outcome.code}`);
        return;
      }
      if (bytesToHex(outcome.plaintext) !== bytesToHex(wire.plaintext)) {
        violations.delivery.push(`${label(event, index)}: plaintext differs from what was sent`);
      }
      if (accepted.has(wire.id)) {
        violations.delivery.push(`${label(event, index)}: accepted a second time`);
      }
      accepted.add(wire.id);
      if (wire.id < highestAccepted[wire.to]) {
        seen.add('deliveredOutOfOrder');
      }
      if (lostBefore[wire.to]) {
        seen.add('deliveredAfterLoss');
      }
      highestAccepted[wire.to] = Math.max(highestAccepted[wire.to], wire.id);
      return;
    }
    seen.add(kind);
    if (outcome.ok) {
      violations[kind].push(`${label(event, index)}: accepted instead of rejected`);
      return;
    }
    if (!EXPECTED_REJECTIONS[kind].some((code) => code === outcome.code)) {
      violations[kind].push(`${label(event, index)}: unexpected error code ${outcome.code}`);
    }
    if (!outcome.stateUnchanged) {
      violations[kind].push(`${label(event, index)}: the rejection changed the receiver's state`);
    }
  });
  for (const situation of seen) {
    coverage[situation] += 1;
  }
}

/**
 * Checks that the conversation survived the scenario: once it has settled,
 * every message that was not dropped has been decrypted, and the only refused
 * encryption is the responder's before its first reception.
 *
 * @param network - Network after the scenario.
 * @param violations - Receives one sentence per broken rule.
 */
function checkCompletion(network: Network, violations: Violations): void {
  for (const wire of network.wires) {
    if (wire.status === 'pending') {
      violations.completion.push(`message ${String(wire.id)} was never decrypted`);
    }
  }
  network.events.forEach((event, index) => {
    if (event.type !== 'send-refused') {
      return;
    }
    const expected = event.code === 'SENDING_CHAIN_NOT_READY' && event.from === 'bob';
    if (!expected || !event.stateUnchanged) {
      violations.completion.push(`${label(event, index)}: unexpected refusal ${event.code}`);
    }
  });
}

/**
 * Checks that message keys are single-use and that replaced secrets are gone.
 *
 * - No two messages were encrypted under the same message key.
 * - A receiver decrypts a message with the key its sender used.
 * - Once a peer has used a message key, or replaced a chain or root key, no
 *   later state of that peer contains it.
 *
 * @param network - Network after the scenario.
 * @param violations - Receives one sentence per broken rule.
 */
function checkKeys(network: Network, violations: Violations): void {
  const sendingKeys = new Set(network.wires.map((wire) => wire.messageKey));
  if (sendingKeys.size !== network.wires.length) {
    violations.keys.push('two messages were encrypted under the same message key');
  }
  const forgotten: Record<PeerName, string[]> = { alice: [], bob: [] };
  network.events.forEach((event, index) => {
    if (event.type === 'sent') {
      forgotten[event.wire.from].push(event.wire.messageKey, ...event.retiredSecrets);
    }
    if (event.type === 'attempt' && event.kind === 'authentic' && event.outcome.ok) {
      if (event.outcome.messageKey !== event.wire.messageKey) {
        violations.keys.push(
          `${label(event, index)}: decrypted with another key than the sender's`,
        );
      }
      forgotten[event.wire.to].push(event.outcome.messageKey, ...event.outcome.retiredSecrets);
    }
    for (const name of ['alice', 'bob'] as const) {
      const kept = forgotten[name].filter((secret) => event.statesAfter[name].includes(secret));
      if (kept.length > 0) {
        violations.keys.push(
          `${label(event, index)}: the state of ${name} still holds ${String(kept.length)} used or replaced key(s)`,
        );
      }
    }
  });
}

/**
 * Summarizes a finished scenario as text: per event, what happened, the
 * ciphertext put on the network and a digest of both states. Two runs with
 * equal transcripts sent the same bytes and went through the same states.
 *
 * @param network - Network after the scenario.
 * @returns One line per event.
 */
function transcriptOf(network: Network): string[] {
  const encoder = new TextEncoder();
  return network.events.map((event) => {
    const states = encoder.encode(`${event.statesAfter.alice}\n${event.statesAfter.bob}`);
    const digest = bytesToHex(hmacSha256(encoder.encode('transcript'), states)).slice(0, 16);
    if (event.type === 'sent') {
      return `sent ${String(event.wire.id)} ${bytesToHex(event.wire.message.ciphertext)} ${digest}`;
    }
    if (event.type === 'attempt') {
      const result = event.outcome.ok ? bytesToHex(event.outcome.plaintext) : event.outcome.code;
      return `${event.kind} ${String(event.wire.id)} ${result} ${digest}`;
    }
    return `${event.type} ${digest}`;
  });
}

/** Analyses of the scenarios already executed, by scenario. */
const analyses = new Map<string, Analysis>();

/**
 * Executes a scenario and checks every property on it, once: the properties
 * of this file ask for the same scenarios and each reads its own verdict.
 *
 * @param scenario - Scenario to analyse.
 * @returns The violations by property and the transcript of the run.
 */
function analyse(scenario: Scenario): Analysis {
  const key = JSON.stringify(scenario, (_name, value: unknown) =>
    value instanceof Uint8Array ? bytesToHex(value) : value,
  );
  const cached = analyses.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const network = runScenario(scenario);
  const violations: Violations = {
    delivery: [],
    completion: [],
    replay: [],
    tamper: [],
    'wrong-associated-data': [],
    keys: [],
  };
  checkAttempts(network, violations);
  checkCompletion(network, violations);
  checkKeys(network, violations);
  const analysis = { violations, transcript: transcriptOf(network) };
  analyses.set(key, analysis);
  return analysis;
}

/**
 * Reloads a state through its serialized form and checks the round trip.
 *
 * @param state - State to reload.
 * @returns The state read back from the serialized text.
 */
function reloaded(state: RatchetState): RatchetState {
  const text = serializeState(state);
  const restored = deserializeState(text);
  expect(restored).toEqual(state);
  expect(serializeState(restored)).toBe(text);
  return restored;
}

describe('Double Ratchet over an adversarial network', () => {
  afterAll(() => {
    // A property that never met its subject would pass for nothing: every
    // executed scenario must have contained each situation at least once.
    expect(analyses.size).toBeGreaterThanOrEqual(RUNS);
    expect(coverage).toEqual({
      deliveredOutOfOrder: analyses.size,
      deliveredAfterLoss: analyses.size,
      replay: analyses.size,
      tamper: analyses.size,
      'wrong-associated-data': analyses.size,
    });
  });

  it(
    'decrypts every delivered message to its exact plaintext, exactly once, whatever the order',
    () => {
      fc.assert(
        fc.property(anyScenario, (scenario) => {
          expect(analyse(scenario).violations.delivery).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'keeps the conversation going when messages are lost for good',
    () => {
      fc.assert(
        fc.property(anyScenario, (scenario) => {
          const { violations } = analyse(scenario);

          expect([...violations.delivery, ...violations.completion]).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it.each([
    ['a replayed message', 'replay'],
    ['a one-byte alteration of a header or ciphertext', 'tamper'],
    ['a wrong associated data', 'wrong-associated-data'],
  ] as const)(
    'rejects %s with a typed error, leaves the state unchanged and carries on',
    (_subject, attack) => {
      fc.assert(
        fc.property(anyScenario, (scenario) => {
          const { violations } = analyse(scenario);

          expect([...violations[attack], ...violations.completion]).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'never uses a message key twice and keeps no used or replaced key in a returned state',
    () => {
      fc.assert(
        fc.property(anyScenario, (scenario) => {
          expect(analyse(scenario).violations.keys).toEqual([]);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'survives serialization at any point: the reloaded state is equivalent and the conversation continues identically',
    () => {
      fc.assert(
        fc.property(anyScenario, fc.integer({ min: 1, max: 4 }), (scenario, reloadEvery) => {
          // Same scenario, but a peer reloads its state from its serialized
          // form before one operation out of `reloadEvery` (every operation
          // when 1). A reload costs a curve multiplication, hence the sampling.
          let operations = 0;
          const persisted = runScenario(scenario, (peer) => {
            operations += 1;
            if (operations % reloadEvery === 0) {
              peer.state = reloaded(peer.state);
            }
          });

          expect(transcriptOf(persisted)).toEqual(analyse(scenario).transcript);
          reloaded(persisted.peers.alice.state);
          reloaded(persisted.peers.bob.state);
        }),
        PARAMETERS,
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});
