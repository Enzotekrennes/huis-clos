/**
 * Model used by the property tests of the protocol: two peers whose sessions
 * come from a real X3DH agreement, and a network controlled by an adversary
 * that can delay, reorder, drop, replay and alter messages.
 *
 * Exposes the session setup (`createNetwork`), the adversary's actions
 * (`applyAction`, `sendText`, `handOver`, `runScenario`), the log of what
 * happened (`NetworkEvent`) and the fast-check arbitraries that generate
 * scenarios. The model only records outcomes; the property tests decide what
 * is acceptable.
 *
 * Test-only: nothing here is exported by the public API, and the random
 * sources are predictable by design.
 */
import fc from 'fast-check';

import { generateEd25519KeyPair, type RandomSource } from '../primitives/index.ts';
import {
  generateRecipientKeys,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
} from '../x3dh/index.ts';
import { bundleFrom } from '../x3dh/test-support.ts';

import {
  decodeHeader,
  decrypt,
  DoubleRatchetError,
  encodeHeader,
  encrypt,
  initInitiator,
  initResponder,
  serializeState,
  type RatchetMessage,
  type RatchetState,
  type RatchetTrace,
} from './index.ts';
import { deterministicRandom, messageKeyOf } from './test-helpers.ts';

/** The two parties of a conversation: Alice opens it, Bob was offline. */
export type PeerName = 'alice' | 'bob';

/** One side of the conversation; `state` is replaced after each successful operation. */
export interface Peer {
  state: RatchetState;
  /** Source of this peer's new ratchet key pairs. */
  readonly random: RandomSource;
  /** Associated data this peer obtained from X3DH. */
  readonly associatedData: Uint8Array;
}

/** A message put on the network by its genuine sender. */
export interface WireMessage {
  /** Position in sending order, both directions together, from 0. */
  readonly id: number;
  readonly from: PeerName;
  readonly to: PeerName;
  /** Header and ciphertext exactly as sent. */
  readonly message: RatchetMessage;
  /** What the sender encrypted. */
  readonly plaintext: Uint8Array;
  /** Message key the sender used, in hex, read from its trace. */
  readonly messageKey: string;
  /** `pending` until the adversary delivers it unaltered or drops it for good. */
  status: 'pending' | 'delivered' | 'lost';
}

/** What the adversary can do, one step at a time. `pick` selects a message modulo the candidates. */
export type NetworkAction =
  | { readonly type: 'send'; readonly from: PeerName; readonly plaintext: Uint8Array }
  | { readonly type: 'deliver'; readonly to: PeerName; readonly pick: number }
  | { readonly type: 'lose'; readonly to: PeerName; readonly pick: number }
  | { readonly type: 'replay'; readonly to: PeerName; readonly pick: number }
  | {
      readonly type: 'tamper';
      readonly to: PeerName;
      readonly pick: number;
      /** Which part of the envelope gets one byte altered. */
      readonly part: 'header' | 'ciphertext';
      /** Position of the altered byte, modulo the length of the part. */
      readonly offset: number;
      /** Non-zero value XORed into the byte, 1 to 255. */
      readonly mask: number;
    }
  | {
      readonly type: 'wrong-associated-data';
      readonly to: PeerName;
      readonly pick: number;
      /** Position of the altered byte of the associated data, modulo its length. */
      readonly offset: number;
      /** Non-zero value XORed into the byte, 1 to 255. */
      readonly mask: number;
    };

/** Why a message was handed to a receiver: as sent, or as one of the attacks. */
export type AttemptKind = 'authentic' | 'replay' | 'tamper' | 'wrong-associated-data';

/** Result of handing one message to a receiver. */
export type AttemptOutcome =
  | {
      readonly ok: true;
      readonly plaintext: Uint8Array;
      /** Message key the receiver used, in hex. */
      readonly messageKey: string;
      /** Chain and root keys the operation replaced, in hex. */
      readonly retiredSecrets: readonly string[];
    }
  | {
      readonly ok: false;
      /** `DoubleRatchetError` code, or `UNTYPED_ERROR` for any other failure. */
      readonly code: string;
      /** Whether the receiver's state serializes to the same text as before the call. */
      readonly stateUnchanged: boolean;
    };

/** What one adversary step did. */
export type NetworkStep =
  | {
      readonly type: 'sent';
      readonly wire: WireMessage;
      /** Chain key the encryption replaced, in hex. */
      readonly retiredSecrets: readonly string[];
    }
  | {
      /** The sender could not encrypt (the responder before its first reception). */
      readonly type: 'send-refused';
      readonly from: PeerName;
      readonly code: string;
      readonly stateUnchanged: boolean;
    }
  | { readonly type: 'lost'; readonly wire: WireMessage }
  | {
      readonly type: 'attempt';
      readonly kind: AttemptKind;
      readonly wire: WireMessage;
      readonly outcome: AttemptOutcome;
    }
  /** The action had no candidate message (nothing pending, nothing delivered yet). */
  | { readonly type: 'nothing-to-do' };

/** A step together with both serialized session states right after it. */
export type NetworkEvent = NetworkStep & {
  readonly statesAfter: Readonly<Record<PeerName, string>>;
};

/** Two peers, every message sent so far and the log of the adversary's steps. */
export interface Network {
  readonly peers: Readonly<Record<PeerName, Peer>>;
  /** Messages in sending order; `wires[id].id === id`. */
  readonly wires: WireMessage[];
  readonly events: NetworkEvent[];
  /**
   * Called with the peer about to encrypt or decrypt, before every operation.
   * Lets a test replace the peer's state, e.g. by a copy reloaded from storage.
   */
  beforeOperation?: (peer: Peer) => void;
}

/** Both freshly initialized sessions of one conversation, before any message. */
interface OpenedSession {
  readonly alice: { readonly state: RatchetState; readonly associatedData: Uint8Array };
  readonly bob: { readonly state: RatchetState; readonly associatedData: Uint8Array };
}

/**
 * Number of distinct X3DH agreements the scenarios start from.
 *
 * One agreement costs about a dozen curve multiplications, more than a whole
 * scenario, so the property tests draw their starting point from a small pool
 * computed once. Everything after it (ratchet keys, messages, attacks) is
 * generated per scenario.
 */
export const SESSION_POOL_SIZE = 32;

/** Sessions of the pool already opened, by index. States are immutable, so they are shared. */
const openedSessions = new Map<number, OpenedSession>();

/**
 * Opens a conversation the way the application does: Bob publishes keys,
 * Alice runs X3DH on his bundle, Bob answers from the initial header, and
 * each side seeds its Double Ratchet with its own X3DH result.
 *
 * @param index - Selects every key of the agreement and Alice's first
 *   ratchet key. Odd indexes use a one-time prekey, even indexes do not.
 * @returns Both initial states and the associated data each side derived.
 */
function openSession(index: number): OpenedSession {
  const label = `property/session-${String(index)}`;
  const aliceIdentity = generateEd25519KeyPair(deterministicRandom(`${label}/alice-identity`));
  const bobKeys = generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 1,
    oneTimePrekeyCount: 1,
    random: deterministicRandom(`${label}/bob-keys`),
  });
  const bundle = bundleFrom(toPublishedKeys(bobKeys), index % 2 === 1);
  const initiated = initiateX3dh({
    identityKeyPair: aliceIdentity,
    bundle,
    random: deterministicRandom(`${label}/alice-ephemeral`),
  });
  const responded = respondX3dh({ privateKeys: bobKeys, initialHeader: initiated.initialHeader });
  return {
    alice: {
      state: initInitiator(
        initiated.sharedSecret,
        bundle.signedPrekey.publicKey,
        deterministicRandom(`${label}/alice-first-ratchet-key`),
      ),
      associatedData: initiated.associatedData,
    },
    bob: {
      state: initResponder(responded.sharedSecret, bobKeys.signedPrekey.keyPair),
      associatedData: responded.associatedData,
    },
  };
}

/**
 * Creates the two peers of a scenario from a session of the pool.
 *
 * @param sessionIndex - Which X3DH agreement to start from, taken modulo
 *   `SESSION_POOL_SIZE`.
 * @param ratchetSeed - Selects every ratchet key generated during the
 *   scenario; with the same two arguments a scenario replays byte for byte.
 * @returns A network with no message yet.
 */
export function createNetwork(sessionIndex: number, ratchetSeed: number): Network {
  const index = sessionIndex % SESSION_POOL_SIZE;
  let session = openedSessions.get(index);
  if (session === undefined) {
    session = openSession(index);
    openedSessions.set(index, session);
  }
  const label = `property/ratchet-${String(ratchetSeed)}`;
  return {
    peers: {
      alice: { ...session.alice, random: deterministicRandom(`${label}/alice`) },
      bob: { ...session.bob, random: deterministicRandom(`${label}/bob`) },
    },
    wires: [],
    events: [],
  };
}

/**
 * Names the other party.
 *
 * @param name - One peer.
 * @returns The peer it talks to.
 */
export function peerOf(name: PeerName): PeerName {
  return name === 'alice' ? 'bob' : 'alice';
}

/**
 * Lists the chain and root keys an operation replaced, from its trace. A
 * state returned afterwards must not contain any of them.
 *
 * @param trace - Trace of a successful `encrypt` or `decrypt`.
 * @returns The replaced keys, in hex.
 */
function retiredSecretsOf(trace: RatchetTrace): string[] {
  return trace.steps.flatMap((step) => {
    if (step.step === 'chain-advance' || step.step === 'skipped-keys-stored') {
      return [step.chainKeyBefore.hex];
    }
    return step.step === 'kdf-root' ? [step.rootKeyBefore.hex] : [];
  });
}

/**
 * Returns a copy of the bytes with one byte XORed with a mask.
 *
 * @param bytes - Original value, left untouched; must not be empty.
 * @param offset - Position of the byte, taken modulo the length.
 * @param mask - Value XORed into the byte; non-zero to guarantee a change.
 * @returns The altered copy.
 */
function alterByte(bytes: Uint8Array, offset: number, mask: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  const index = offset % copy.length;
  copy[index] = (copy[index] ?? 0) ^ mask;
  return copy;
}

/**
 * Appends a step to the log with a snapshot of both states.
 *
 * @param network - Network whose log grows.
 * @param step - What just happened.
 */
function record(network: Network, step: NetworkStep): void {
  network.events.push({
    ...step,
    statesAfter: {
      alice: serializeState(network.peers.alice.state),
      bob: serializeState(network.peers.bob.state),
    },
  });
}

/**
 * Picks one message among those addressed to a peer that have a given status.
 *
 * @param network - Network to search.
 * @param to - Receiver of the candidates.
 * @param status - Status the candidates must have.
 * @param pick - Arbitrary number; the choice is `pick` modulo the candidates.
 * @returns The chosen message, or `undefined` when there is no candidate.
 */
function pickWire(
  network: Network,
  to: PeerName,
  status: WireMessage['status'],
  pick: number,
): WireMessage | undefined {
  const candidates = network.wires.filter((wire) => wire.to === to && wire.status === status);
  return candidates[pick % Math.max(1, candidates.length)];
}

/**
 * Has a peer encrypt a message and puts it on the network.
 *
 * @param network - Network that receives the message.
 * @param from - Sender.
 * @param plaintext - Bytes to encrypt.
 * @remarks Commits the sender's new state, or logs `send-refused` when the
 *   sender cannot encrypt yet.
 */
function send(network: Network, from: PeerName, plaintext: Uint8Array): void {
  const sender = network.peers[from];
  network.beforeOperation?.(sender);
  const before = serializeState(sender.state);
  try {
    const result = encrypt(sender.state, plaintext, sender.associatedData);
    sender.state = result.state;
    const wire: WireMessage = {
      id: network.wires.length,
      from,
      to: peerOf(from),
      message: result.message,
      plaintext,
      messageKey: messageKeyOf(result.trace),
      status: 'pending',
    };
    network.wires.push(wire);
    record(network, { type: 'sent', wire, retiredSecrets: retiredSecretsOf(result.trace) });
  } catch (error) {
    record(network, {
      type: 'send-refused',
      from,
      code: error instanceof DoubleRatchetError ? error.code : 'UNTYPED_ERROR',
      stateUnchanged: serializeState(sender.state) === before,
    });
  }
}

/**
 * Hands a message to its receiver and logs the outcome.
 *
 * @param network - Network whose receiver decrypts.
 * @param kind - Whether this is the genuine delivery or one of the attacks.
 * @param wire - Genuine message the attempt derives from.
 * @param message - What the receiver actually gets: `wire.message` or an altered copy.
 * @param associatedData - Associated data the receiver supplies.
 * @remarks Commits the receiver's new state only for a successful genuine
 *   delivery, which also marks the message `delivered`.
 */
function attempt(
  network: Network,
  kind: AttemptKind,
  wire: WireMessage,
  message: RatchetMessage,
  associatedData: Uint8Array,
): void {
  const receiver = network.peers[wire.to];
  network.beforeOperation?.(receiver);
  const before = serializeState(receiver.state);
  let outcome: AttemptOutcome;
  try {
    const result = decrypt(receiver.state, message, associatedData, receiver.random);
    outcome = {
      ok: true,
      plaintext: result.plaintext,
      messageKey: messageKeyOf(result.trace),
      retiredSecrets: retiredSecretsOf(result.trace),
    };
    if (kind === 'authentic') {
      receiver.state = result.state;
      wire.status = 'delivered';
    }
  } catch (error) {
    outcome = {
      ok: false,
      code: error instanceof DoubleRatchetError ? error.code : 'UNTYPED_ERROR',
      // Compared on the very object that was passed in, to catch a mutation in place.
      stateUnchanged: serializeState(receiver.state) === before,
    };
  }
  record(network, { type: 'attempt', kind, wire, outcome });
}

/**
 * Builds the altered copy of a message for an alteration attack.
 *
 * @param message - Genuine message, left untouched.
 * @param action - Which part, byte and mask to alter.
 * @returns A message that differs from the genuine one by exactly one byte of
 *   its encoded header or of its ciphertext.
 */
function tamperedCopy(
  message: RatchetMessage,
  action: Pick<Finale, 'part' | 'offset' | 'mask'>,
): RatchetMessage {
  if (action.part === 'ciphertext') {
    return {
      header: message.header,
      ciphertext: alterByte(message.ciphertext, action.offset, action.mask),
    };
  }
  const header = decodeHeader(alterByte(encodeHeader(message.header), action.offset, action.mask));
  return { header, ciphertext: message.ciphertext };
}

/**
 * Executes one adversary action and appends exactly one event to the log.
 *
 * @param network - Network to act on; peers, messages and log are updated.
 * @param action - Action to execute. An action without a candidate message is
 *   logged as `nothing-to-do`.
 */
export function applyAction(network: Network, action: NetworkAction): void {
  if (action.type === 'send') {
    send(network, action.from, action.plaintext);
    return;
  }
  const wire = pickWire(
    network,
    action.to,
    action.type === 'replay' ? 'delivered' : 'pending',
    action.pick,
  );
  if (wire === undefined) {
    record(network, { type: 'nothing-to-do' });
    return;
  }
  const { associatedData } = network.peers[wire.to];
  switch (action.type) {
    case 'deliver':
      attempt(network, 'authentic', wire, wire.message, associatedData);
      return;
    case 'lose':
      wire.status = 'lost';
      record(network, { type: 'lost', wire });
      return;
    case 'replay':
      attempt(network, 'replay', wire, wire.message, associatedData);
      return;
    case 'tamper':
      attempt(network, 'tamper', wire, tamperedCopy(wire.message, action), associatedData);
      return;
    case 'wrong-associated-data':
      attempt(
        network,
        'wrong-associated-data',
        wire,
        wire.message,
        alterByte(associatedData, action.offset, action.mask),
      );
  }
}

/** Parameters of the attacks that end every scenario (see {@link settle}). */
export interface Finale {
  /** Part of the envelope altered by the final alteration. */
  readonly part: 'header' | 'ciphertext';
  /** Position of the byte altered in that part, modulo its length. */
  readonly offset: number;
  /** Non-zero value XORed into that byte, 1 to 255. */
  readonly mask: number;
  /** Position of the byte altered in the associated data, modulo its length. */
  readonly associatedDataOffset: number;
  /** Non-zero value XORed into that byte, 1 to 255. */
  readonly associatedDataMask: number;
}

/**
 * Sends one message and returns it.
 *
 * @param network - Network that receives the message.
 * @param from - Sender, who must be able to encrypt.
 * @param text - Plaintext.
 * @returns The message put on the network.
 * @throws {Error} When the sender could not encrypt; the scenario is then
 *   already broken and its log says why.
 */
export function sendText(network: Network, from: PeerName, text: string): WireMessage {
  const count = network.wires.length;
  send(network, from, new TextEncoder().encode(text));
  const wire = network.wires[count];
  if (wire === undefined) {
    throw new Error(`The model expected ${from} to be able to send "${text}".`);
  }
  return wire;
}

/**
 * Hands a genuine, unaltered message to its receiver.
 *
 * @param network - Network whose receiver decrypts.
 * @param wire - Message to deliver or to replay.
 * @param kind - `authentic` for a first delivery, `replay` for a repeated one.
 */
export function handOver(network: Network, wire: WireMessage, kind: 'authentic' | 'replay'): void {
  attempt(network, kind, wire, wire.message, network.peers[wire.to].associatedData);
}

/**
 * Ends a scenario and makes sure it met every situation the properties are
 * about, whatever the generated actions did:
 *
 * 1. every message still pending is delivered, latest first (the worst
 *    reordering);
 * 2. Alice sends one closing message, delivered at once, after which Bob can
 *    send even if he had received nothing;
 * 3. Bob sends four messages; the second is lost for good, the third is
 *    delivered first, the first is then altered, presented with a wrong
 *    associated data and finally delivered late; two delivered messages are
 *    replayed, and the fourth is delivered.
 *
 * Steps 2 and 3 prove that both directions still work. The attacks of step 3
 * come after a delivery in the same receiving chain of Alice, so they cost no
 * curve multiplication unless the alteration hits the ratchet key of the header.
 *
 * @param network - Network to settle; every step is appended to the log.
 * @param finale - Byte positions and masks of the final alteration and of
 *   the final wrong associated data.
 */
export function settle(network: Network, finale: Finale): void {
  const pending = network.wires.filter((wire) => wire.status === 'pending');
  for (const wire of pending.reverse()) {
    handOver(network, wire, 'authentic');
  }
  handOver(network, sendText(network, 'alice', 'closing message from alice'), 'authentic');

  const first = sendText(network, 'bob', 'first final message');
  const second = sendText(network, 'bob', 'second final message');
  const third = sendText(network, 'bob', 'third final message');
  const fourth = sendText(network, 'bob', 'fourth final message');
  const { associatedData } = network.peers.alice;
  second.status = 'lost';
  record(network, { type: 'lost', wire: second });
  handOver(network, third, 'authentic');
  attempt(network, 'tamper', first, tamperedCopy(first.message, finale), associatedData);
  attempt(
    network,
    'wrong-associated-data',
    first,
    first.message,
    alterByte(associatedData, finale.associatedDataOffset, finale.associatedDataMask),
  );
  handOver(network, first, 'authentic');
  handOver(network, third, 'replay');
  handOver(network, first, 'replay');
  handOver(network, fourth, 'authentic');
}

/** Largest number of generated adversary actions in one scenario, unless a test asks otherwise. */
const DEFAULT_MAX_ACTIONS = 16;

/** Largest generated plaintext, in bytes; the empty message is included. */
const MAX_PLAINTEXT_LENGTH = 40;

const peerName = fc.constantFrom<PeerName>('alice', 'bob');
const pick = fc.nat({ max: 1000 });
const offset = fc.nat({ max: 1000 });
const mask = fc.integer({ min: 1, max: 255 });
const part = fc.constantFrom('header' as const, 'ciphertext' as const);

/** Generators of each adversary action, to combine with {@link scenarios}. */
export const actions = {
  send: fc.record({
    type: fc.constant('send' as const),
    from: peerName,
    plaintext: fc.uint8Array({ maxLength: MAX_PLAINTEXT_LENGTH }),
  }),
  deliver: fc.record({ type: fc.constant('deliver' as const), to: peerName, pick }),
  lose: fc.record({ type: fc.constant('lose' as const), to: peerName, pick }),
  replay: fc.record({ type: fc.constant('replay' as const), to: peerName, pick }),
  tamper: fc.record({
    type: fc.constant('tamper' as const),
    to: peerName,
    pick,
    part,
    offset,
    mask,
  }),
  wrongAssociatedData: fc.record({
    type: fc.constant('wrong-associated-data' as const),
    to: peerName,
    pick,
    offset,
    mask,
  }),
} satisfies Record<string, fc.Arbitrary<NetworkAction>>;

/** Everything that defines one generated scenario. */
export interface Scenario {
  /** Index of the starting session in the pool. */
  readonly session: number;
  /** Seed of the ratchet keys generated during the scenario. */
  readonly ratchetSeed: number;
  /** Adversary actions, in order. */
  readonly actions: readonly NetworkAction[];
  /** Parameters of the attacks that end the scenario. */
  readonly finale: Finale;
}

/**
 * Generates scenarios: a starting session, a ratchet seed, a sequence of
 * adversary actions and the parameters of the final attacks. Sending and
 * delivering outweigh each attack so that conversations progress, change
 * direction and pile up messages to reorder.
 *
 * @param attacks - Generators of the adversary-only actions to mix in; empty
 *   for a network that only delays and reorders.
 * @param maxActions - Largest number of generated actions.
 * @returns An arbitrary of scenarios of 1 to `maxActions` generated actions.
 */
export function scenarios(
  attacks: readonly fc.Arbitrary<NetworkAction>[],
  maxActions = DEFAULT_MAX_ACTIONS,
): fc.Arbitrary<Scenario> {
  return fc.record({
    session: fc.nat({ max: SESSION_POOL_SIZE - 1 }),
    ratchetSeed: fc.nat({ max: 0xffff_ffff }),
    actions: fc.array(
      fc.oneof(
        { weight: 5, arbitrary: actions.send },
        { weight: 4, arbitrary: actions.deliver },
        ...attacks.map((arbitrary) => ({ weight: 1, arbitrary })),
      ),
      { minLength: 1, maxLength: maxActions },
    ),
    finale: fc.record({
      part,
      offset,
      mask,
      associatedDataOffset: offset,
      associatedDataMask: mask,
    }),
  });
}

/**
 * Runs a scenario to its end: the generated actions, then {@link settle}.
 *
 * @param scenario - Scenario to run.
 * @param beforeOperation - Optional hook installed on the network (see
 *   `Network.beforeOperation`).
 * @returns The network after the scenario, with its complete log.
 */
export function runScenario(scenario: Scenario, beforeOperation?: (peer: Peer) => void): Network {
  const network = createNetwork(scenario.session, scenario.ratchetSeed);
  if (beforeOperation !== undefined) {
    network.beforeOperation = beforeOperation;
  }
  for (const action of scenario.actions) {
    applyAction(network, action);
  }
  settle(network, scenario.finale);
  return network;
}
