/**
 * Published Double Ratchet test vectors: generation and replay.
 *
 * The first test builds the vectors from fixed seeds and compares them with
 * `test-vectors/double-ratchet.json`; run
 * `npx vitest run src/protocol/double-ratchet/double-ratchet.vectors.test.ts -u`
 * to rewrite the file after a deliberate protocol change. The other tests
 * read the published file, validate its shape, replay each conversation from
 * its secret inputs alone through the public API, and recompute every
 * intermediate value from the primitives, as an independent implementation
 * would.
 *
 * The Double Ratchet specification publishes no official vectors, so these
 * are the project's own. Every key in the file is a test key. The format is
 * described field by field in `test-vectors/README.md`.
 */
// @vitest-environment node
import { format, resolveConfig } from 'prettier';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import publishedVectors from '../../../test-vectors/double-ratchet.json';
import {
  aeadDecrypt,
  aeadEncrypt,
  asEd25519PrivateKey,
  asEd25519PublicKey,
  asSymmetricKey,
  asX25519PrivateKey,
  asX25519PublicKey,
  bytesToHex,
  ed25519PublicKeyFromPrivate,
  generateEd25519KeyPair,
  hexToBytes,
  hkdfSha256,
  hmacSha256,
  x25519DiffieHellman,
  x25519PublicKeyFromPrivate,
  type RandomSource,
  type SymmetricKey,
  type X25519KeyPair,
} from '../primitives/index.ts';
import {
  generateRecipientKeys,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
  X3DH_INFO,
} from '../x3dh/index.ts';
import { bundleFrom } from '../x3dh/test-support.ts';

import {
  CHAIN_KDF_MESSAGE_KEY_INPUT,
  CHAIN_KDF_NEXT_CHAIN_KEY_INPUT,
  MESSAGE_KDF_INFO,
  ROOT_KDF_INFO,
} from './constants.ts';
import {
  decodeHeader,
  decrypt,
  encrypt,
  initInitiator,
  initResponder,
  MAX_SKIP,
  serializeState,
  type DecryptResult,
  type EncryptResult,
  type RatchetMessage,
  type RatchetState,
  type RatchetTrace,
  type TraceStep,
} from './index.ts';
import { deterministicRandom, utf8 } from './test-helpers.ts';

/** Location of the published file, relative to this test file. */
const PUBLISHED_FILE = '../../../test-vectors/double-ratchet.json';

/** Location of the published file, relative to the project root, where the tests run. */
const PUBLISHED_FILE_FROM_ROOT = 'test-vectors/double-ratchet.json';

/** Lowercase hexadecimal byte string, possibly empty. */
const hexSchema = z.string().regex(/^(?:[0-9a-f]{2})*$/);

/** Lowercase hexadecimal encoding of exactly 32 bytes. */
const keySchema = z.string().regex(/^[0-9a-f]{64}$/);

const partySchema = z.enum(['alice', 'bob']);

const keyPairSchema = z.strictObject({ privateKey: keySchema, publicKey: keySchema });

const headerSchema = z.strictObject({
  dhPublicKey: keySchema,
  previousChainLength: z.int().min(0),
  messageNumber: z.int().min(0),
  encoded: hexSchema,
});

const rootKdfSchema = z.strictObject({
  dhOutput: keySchema,
  rootKeyBefore: keySchema,
  rootKeyAfter: keySchema,
  chainKey: keySchema,
});

const sendEventSchema = z.strictObject({
  type: z.literal('send'),
  party: partySchema,
  message: z.string(),
  plaintextUtf8: z.string(),
  plaintext: hexSchema,
  chainKeyBefore: keySchema,
  messageKey: keySchema,
  chainKeyAfter: keySchema,
  aeadKey: keySchema,
  nonce: hexSchema,
  header: headerSchema,
  associatedData: hexSchema,
  ciphertext: hexSchema,
});

const receiveEventSchema = z.strictObject({
  type: z.literal('receive'),
  party: partySchema,
  message: z.string(),
  dhRatchet: z
    .strictObject({
      remoteRatchetPublicKey: keySchema,
      receivingChain: rootKdfSchema,
      newRatchetKeyPair: keyPairSchema,
      sendingChain: rootKdfSchema,
    })
    .nullable(),
  skippedKeysStored: z.array(
    z.strictObject({
      ratchetPublicKey: keySchema,
      chainKeyBefore: keySchema,
      chainKeyAfter: keySchema,
      keys: z.array(z.strictObject({ messageNumber: z.int().min(0), messageKey: keySchema })),
    }),
  ),
  messageKeySource: z.enum(['receiving-chain', 'skipped-key']),
  chainKeyBefore: keySchema.nullable(),
  chainKeyAfter: keySchema.nullable(),
  messageKey: keySchema,
  aeadKey: keySchema,
  nonce: hexSchema,
  associatedData: hexSchema,
  plaintext: hexSchema,
});

const lostEventSchema = z.strictObject({ type: z.literal('lost'), message: z.string() });

const eventSchema = z.discriminatedUnion('type', [
  sendEventSchema,
  receiveEventSchema,
  lostEventSchema,
]);

const sessionSchema = z.strictObject({
  sharedKey: keySchema,
  associatedData: hexSchema,
  bobRatchetKeyPair: keyPairSchema,
  aliceRatchetPrivateKeys: z.array(keySchema).min(1),
  bobRatchetPrivateKeys: z.array(keySchema),
  aliceInitialization: z.strictObject({
    ratchetKeyPair: keyPairSchema,
    dhOutput: keySchema,
    rootKey: keySchema,
    sendingChainKey: keySchema,
  }),
});

const transcriptSchema = z.strictObject({
  session: sessionSchema,
  events: z.array(eventSchema),
  finalStates: z.strictObject({ alice: z.unknown(), bob: z.unknown() }),
});

const x3dhSchema = z.strictObject({
  alice: z.strictObject({ identityKey: keyPairSchema, ephemeralKey: keyPairSchema }),
  bob: z.strictObject({
    identityKey: keyPairSchema,
    signedPrekey: z.strictObject({
      id: z.int(),
      privateKey: keySchema,
      publicKey: keySchema,
      signature: hexSchema,
    }),
    oneTimePrekey: z.strictObject({ id: z.int(), privateKey: keySchema, publicKey: keySchema }),
  }),
  initialHeader: z.strictObject({
    identityKey: keySchema,
    ephemeralKey: keySchema,
    signedPrekeyId: z.int(),
    oneTimePrekeyId: z.int(),
  }),
  sharedSecret: keySchema,
  associatedData: hexSchema,
});

const vectorFileSchema = z.strictObject({
  description: z.string(),
  warning: z.string(),
  generatedBy: z.string(),
  encoding: z.string(),
  parameters: z.record(z.string(), z.union([z.string(), z.number()])),
  conversation: transcriptSchema.extend({ name: z.string(), covers: z.array(z.string()) }),
  endToEnd: transcriptSchema.extend({ name: z.string(), x3dh: x3dhSchema }),
});

type Party = z.infer<typeof partySchema>;
type SendEvent = z.infer<typeof sendEventSchema>;
type ReceiveEvent = z.infer<typeof receiveEventSchema>;
type VectorEvent = z.infer<typeof eventSchema>;
type Session = z.infer<typeof sessionSchema>;
type Transcript = z.infer<typeof transcriptSchema>;

/** One line of a conversation script. */
type ScriptStep =
  | { readonly do: 'send'; readonly from: Party; readonly message: string; readonly text: string }
  | { readonly do: 'receive'; readonly message: string }
  | { readonly do: 'lost'; readonly message: string };

/**
 * Writes a `send` script step.
 *
 * @param from - Sender.
 * @param message - Name of the message, e.g. `A1`.
 * @param text - Plaintext.
 * @returns The script step.
 */
function send(from: Party, message: string, text: string): ScriptStep {
  return { do: 'send', from, message, text };
}

/**
 * Writes a `receive` script step: the named message reaches its recipient.
 *
 * @param message - Name of a message sent earlier in the script.
 * @returns The script step.
 */
function receive(message: string): ScriptStep {
  return { do: 'receive', message };
}

/**
 * The scripted conversation. Message names start with the sender's initial.
 * Each block exercises one situation the vectors must cover.
 */
const CONVERSATION_SCRIPT: readonly ScriptStep[] = [
  // Several messages in a row, then the first reply.
  send('alice', 'A1', 'Hello Bob.'),
  send('alice', 'A2', 'Are you there?'),
  receive('A1'),
  receive('A2'),
  send('bob', 'B1', 'Yes, I am here.'),
  receive('B1'),
  // Alternation: one Diffie-Hellman ratchet step per change of direction.
  send('alice', 'A3', 'Good. One question.'),
  receive('A3'),
  send('bob', 'B2', 'Go ahead.'),
  receive('B2'),
  // Out of order inside one chain: A6 overtakes A5.
  send('alice', 'A4', 'Who holds the keys?'),
  send('alice', 'A5', 'Who sees the plaintext?'),
  send('alice', 'A6', 'Where could a scan take place?'),
  send('alice', 'A7', 'That makes three questions.'),
  receive('A4'),
  receive('A6'),
  receive('A5'),
  receive('A7'),
  // Out of order across a Diffie-Hellman ratchet step: B4 belongs to Bob's
  // previous chain and arrives after B5, the first message of his next one.
  send('bob', 'B3', 'We hold the keys.'),
  send('bob', 'B4', 'Only the two of us see the plaintext.'),
  receive('B3'),
  send('alice', 'A8', 'And the scan?'),
  receive('A8'),
  send('bob', 'B5', 'On the device, before encryption.'),
  receive('B5'),
  receive('B4'),
  // A lost message: A9 never arrives, its key stays in Bob's final state.
  send('alice', 'A9', 'This message is lost.'),
  send('alice', 'A10', 'Thank you.'),
  { do: 'lost', message: 'A9' },
  receive('A10'),
  send('bob', 'B6', 'You are welcome.'),
  receive('B6'),
];

/** The first message and its reply, played after a real X3DH agreement. */
const END_TO_END_SCRIPT: readonly ScriptStep[] = [
  send('alice', 'A1', 'First message after X3DH.'),
  receive('A1'),
  send('bob', 'B1', 'First reply.'),
  receive('B1'),
];

/**
 * Wraps a random source so that every value it yields is also logged.
 *
 * @param source - Source to wrap.
 * @param log - Receives each yielded value, in hex, in order.
 * @returns A source with the same output.
 */
function recordingRandom(source: RandomSource, log: string[]): RandomSource {
  return (byteLength) => {
    const bytes = source(byteLength);
    log.push(bytesToHex(bytes));
    return bytes;
  };
}

/**
 * Builds a random source that yields published values, one per call.
 *
 * @param values - Values to yield, in hex, in order.
 * @returns A source that throws when asked for more values than published.
 */
function publishedRandom(values: readonly string[]): RandomSource {
  let calls = 0;
  return () => {
    const value = values[calls];
    calls += 1;
    if (value === undefined) {
      throw new Error(
        `The vectors list ${String(values.length)} ratchet keys; one more was drawn.`,
      );
    }
    return hexToBytes(value);
  };
}

/**
 * Finds the steps of a trace that have a given identifier.
 *
 * @param trace - Trace to search.
 * @param name - Step identifier.
 * @returns The matching steps, in order, typed accordingly.
 */
function stepsOf<Name extends TraceStep['step']>(
  trace: RatchetTrace,
  name: Name,
): Extract<TraceStep, { step: Name }>[] {
  return trace.steps.filter(
    (step): step is Extract<TraceStep, { step: Name }> => step.step === name,
  );
}

/**
 * Returns the single step of a trace that has a given identifier.
 *
 * @param trace - Trace to search.
 * @param name - Step identifier.
 * @returns The step.
 * @throws {Error} When the trace has no such step.
 */
function stepOf<Name extends TraceStep['step']>(
  trace: RatchetTrace,
  name: Name,
): Extract<TraceStep, { step: Name }> {
  const [step] = stepsOf(trace, name);
  if (step === undefined) {
    throw new Error(`The trace has no ${name} step.`);
  }
  return step;
}

/**
 * Lays out an encryption as a `send` event.
 *
 * @param party - Sender.
 * @param message - Name of the message.
 * @param text - Plaintext.
 * @param result - Result of `encrypt`.
 * @returns The event, with byte strings in hex.
 */
function describeSend(
  party: Party,
  message: string,
  text: string,
  result: EncryptResult,
): SendEvent {
  const chain = stepOf(result.trace, 'chain-advance');
  const header = stepOf(result.trace, 'header');
  const cipherKeys = stepOf(result.trace, 'cipher-keys');
  const ciphertext = stepOf(result.trace, 'ciphertext');
  return {
    type: 'send',
    party,
    message,
    plaintextUtf8: text,
    plaintext: bytesToHex(utf8(text)),
    chainKeyBefore: chain.chainKeyBefore.hex,
    messageKey: chain.messageKey.hex,
    chainKeyAfter: chain.chainKeyAfter.hex,
    aeadKey: cipherKeys.aeadKey.hex,
    nonce: cipherKeys.nonce.hex,
    header: {
      dhPublicKey: header.dhPublicKey.hex,
      previousChainLength: header.previousChainLength,
      messageNumber: header.messageNumber,
      encoded: header.encoded.hex,
    },
    associatedData: ciphertext.associatedData.hex,
    ciphertext: ciphertext.ciphertext.hex,
  };
}

/**
 * Lays out the Diffie-Hellman ratchet step of a decryption, when there is one.
 *
 * @param trace - Trace of a successful `decrypt`.
 * @param newRatchetPrivateKey - Private key the receiver generated during the
 *   step, in hex.
 * @returns The `dhRatchet` field of a `receive` event, or `null` when the
 *   message stayed on the current ratchet keys.
 */
function describeDhRatchet(
  trace: RatchetTrace,
  newRatchetPrivateKey: string | undefined,
): ReceiveEvent['dhRatchet'] {
  const ratchet = stepOf(trace, 'dh-ratchet');
  const [receiving, sending] = stepsOf(trace, 'kdf-root');
  if (!ratchet.performed) {
    return null;
  }
  if (receiving === undefined || sending === undefined || newRatchetPrivateKey === undefined) {
    throw new Error('A Diffie-Hellman ratchet step must have two kdf-root steps and a new key.');
  }
  const [receivingChain, sendingChain] = [receiving, sending].map((step) => ({
    dhOutput: step.dhOutput.hex,
    rootKeyBefore: step.rootKeyBefore.hex,
    rootKeyAfter: step.rootKeyAfter.hex,
    chainKey: step.chainKey.hex,
  }));
  if (receivingChain === undefined || sendingChain === undefined) {
    throw new Error('Unreachable: both chains were just described.');
  }
  return {
    remoteRatchetPublicKey: ratchet.remotePublicKey.hex,
    receivingChain,
    newRatchetKeyPair: { privateKey: newRatchetPrivateKey, publicKey: ratchet.localPublicKey.hex },
    sendingChain,
  };
}

/**
 * Lays out a decryption as a `receive` event.
 *
 * @param party - Receiver.
 * @param message - Name of the message.
 * @param result - Result of `decrypt`.
 * @param newRatchetPrivateKey - Last ratchet private key the receiver drew,
 *   in hex; used only when the decryption performed a ratchet step.
 * @returns The event, with byte strings in hex.
 */
function describeReceive(
  party: Party,
  message: string,
  result: DecryptResult,
  newRatchetPrivateKey: string | undefined,
): ReceiveEvent {
  const { trace } = result;
  const [chain] = stepsOf(trace, 'chain-advance');
  const cipherKeys = stepOf(trace, 'cipher-keys');
  return {
    type: 'receive',
    party,
    message,
    dhRatchet: describeDhRatchet(trace, newRatchetPrivateKey),
    skippedKeysStored: stepsOf(trace, 'skipped-keys-stored').map((step) => ({
      ratchetPublicKey: step.ratchetPublicKey.hex,
      chainKeyBefore: step.chainKeyBefore.hex,
      chainKeyAfter: step.chainKeyAfter.hex,
      keys: step.keys.map((key) => ({
        messageNumber: key.messageNumber,
        messageKey: key.messageKey.hex,
      })),
    })),
    messageKeySource: chain === undefined ? 'skipped-key' : 'receiving-chain',
    chainKeyBefore: chain?.chainKeyBefore.hex ?? null,
    chainKeyAfter: chain?.chainKeyAfter.hex ?? null,
    messageKey: cipherKeys.messageKey.hex,
    aeadKey: cipherKeys.aeadKey.hex,
    nonce: cipherKeys.nonce.hex,
    associatedData: stepOf(trace, 'ciphertext').associatedData.hex,
    plaintext: bytesToHex(result.plaintext),
  };
}

/** Secret inputs of a conversation: what X3DH hands to the Double Ratchet. */
interface SessionInputs {
  readonly sharedKey: SymmetricKey;
  readonly associatedData: Uint8Array;
  readonly bobRatchetKeyPair: X25519KeyPair;
}

/**
 * Plays a script from fixed inputs and lays out every event.
 *
 * @param inputs - Shared key, associated data and Bob's initial ratchet key pair.
 * @param seed - Seed of the ratchet key pairs generated during the conversation.
 * @param script - Steps to play, in order.
 * @returns The session inputs, the events and both final states.
 */
function buildTranscript(
  inputs: SessionInputs,
  seed: string,
  script: readonly ScriptStep[],
): Transcript {
  const drawn: Record<Party, string[]> = { alice: [], bob: [] };
  const random: Record<Party, RandomSource> = {
    alice: recordingRandom(deterministicRandom(`${seed}/alice-ratchet-keys`), drawn.alice),
    bob: recordingRandom(deterministicRandom(`${seed}/bob-ratchet-keys`), drawn.bob),
  };
  const states: Record<Party, RatchetState> = {
    alice: initInitiator(inputs.sharedKey, inputs.bobRatchetKeyPair.publicKey, random.alice),
    bob: initResponder(inputs.sharedKey, inputs.bobRatchetKeyPair),
  };
  const initial = states.alice;
  const sent = new Map<string, { readonly to: Party; readonly message: RatchetMessage }>();

  const events = script.map((step): VectorEvent => {
    if (step.do === 'lost') {
      return { type: 'lost', message: step.message };
    }
    if (step.do === 'send') {
      const result = encrypt(states[step.from], utf8(step.text), inputs.associatedData);
      states[step.from] = result.state;
      sent.set(step.message, {
        to: step.from === 'alice' ? 'bob' : 'alice',
        message: result.message,
      });
      return describeSend(step.from, step.message, step.text, result);
    }
    const envelope = sent.get(step.message);
    if (envelope === undefined) {
      throw new Error(`The script receives ${step.message} before sending it.`);
    }
    const { to } = envelope;
    const result = decrypt(states[to], envelope.message, inputs.associatedData, random[to]);
    states[to] = result.state;
    return describeReceive(to, step.message, result, drawn[to].at(-1));
  });

  const [aliceFirstPrivateKey] = drawn.alice;
  if (aliceFirstPrivateKey === undefined || initial.sendingChainKey === null) {
    throw new Error('Unreachable: the initiator always starts with a ratchet key and a chain.');
  }
  return {
    session: {
      sharedKey: bytesToHex(inputs.sharedKey),
      associatedData: bytesToHex(inputs.associatedData),
      bobRatchetKeyPair: {
        privateKey: bytesToHex(inputs.bobRatchetKeyPair.privateKey),
        publicKey: bytesToHex(inputs.bobRatchetKeyPair.publicKey),
      },
      aliceRatchetPrivateKeys: drawn.alice,
      bobRatchetPrivateKeys: drawn.bob,
      aliceInitialization: {
        ratchetKeyPair: {
          privateKey: aliceFirstPrivateKey,
          publicKey: bytesToHex(initial.dhSelf.publicKey),
        },
        dhOutput: bytesToHex(
          x25519DiffieHellman(initial.dhSelf.privateKey, inputs.bobRatchetKeyPair.publicKey),
        ),
        rootKey: bytesToHex(initial.rootKey),
        sendingChainKey: bytesToHex(initial.sendingChainKey),
      },
    },
    events,
    finalStates: {
      alice: JSON.parse(serializeState(states.alice)) as unknown,
      bob: JSON.parse(serializeState(states.bob)) as unknown,
    },
  };
}

/**
 * Builds the scripted conversation from seeds, without X3DH: the shared key
 * and the associated data are arbitrary fixed bytes.
 *
 * @returns The `conversation` section of the published file.
 */
function buildConversation(): object {
  const seed = 'double-ratchet-vectors/conversation';
  const bobRatchetPrivateKey = asX25519PrivateKey(deterministicRandom(`${seed}/bob-prekey`)(32));
  const transcript = buildTranscript(
    {
      sharedKey: asSymmetricKey(deterministicRandom(`${seed}/shared-key`)(32)),
      associatedData: deterministicRandom(`${seed}/associated-data`)(64),
      bobRatchetKeyPair: {
        privateKey: bobRatchetPrivateKey,
        publicKey: x25519PublicKeyFromPrivate(bobRatchetPrivateKey),
      },
    },
    seed,
    CONVERSATION_SCRIPT,
  );
  return {
    name: 'scripted-conversation',
    covers: [
      'several messages in a row (A1, A2)',
      'alternation, one Diffie-Hellman ratchet step per change of direction (B1, A3, B2)',
      'out of order inside one chain (A6 before A5)',
      'out of order across a Diffie-Hellman ratchet step (B5 before B4)',
      'lost message (A9), whose key remains in the final state of bob',
    ],
    ...transcript,
  };
}

/**
 * Builds the end-to-end vector: a real X3DH agreement with a one-time
 * prekey, then the first message and its reply.
 *
 * @returns The `endToEnd` section of the published file.
 */
function buildEndToEnd(): object {
  const seed = 'double-ratchet-vectors/end-to-end';
  const alice = generateEd25519KeyPair(deterministicRandom(`${seed}/alice-identity`));
  const bob = generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 1,
    oneTimePrekeyCount: 1,
    random: deterministicRandom(`${seed}/bob-keys`),
  });
  const ephemeral: string[] = [];
  const initiated = initiateX3dh({
    identityKeyPair: alice,
    bundle: bundleFrom(toPublishedKeys(bob), true),
    random: recordingRandom(deterministicRandom(`${seed}/alice-ephemeral`), ephemeral),
  });
  const responded = respondX3dh({ privateKeys: bob, initialHeader: initiated.initialHeader });
  const [oneTimePrekey] = bob.oneTimePrekeys;
  const [ephemeralPrivateKey] = ephemeral;
  if (oneTimePrekey === undefined || ephemeralPrivateKey === undefined) {
    throw new Error('Unreachable: one one-time prekey and one ephemeral key were generated.');
  }
  const transcript = buildTranscript(
    {
      sharedKey: responded.sharedSecret,
      associatedData: responded.associatedData,
      bobRatchetKeyPair: bob.signedPrekey.keyPair,
    },
    seed,
    END_TO_END_SCRIPT,
  );
  return {
    name: 'x3dh-then-first-two-messages',
    x3dh: {
      alice: {
        identityKey: {
          privateKey: bytesToHex(alice.privateKey),
          publicKey: bytesToHex(alice.publicKey),
        },
        ephemeralKey: {
          privateKey: ephemeralPrivateKey,
          publicKey: bytesToHex(initiated.initialHeader.ephemeralKey),
        },
      },
      bob: {
        identityKey: {
          privateKey: bytesToHex(bob.identityKeyPair.privateKey),
          publicKey: bytesToHex(bob.identityKeyPair.publicKey),
        },
        signedPrekey: {
          id: bob.signedPrekey.id,
          privateKey: bytesToHex(bob.signedPrekey.keyPair.privateKey),
          publicKey: bytesToHex(bob.signedPrekey.keyPair.publicKey),
          signature: bytesToHex(bob.signedPrekey.signature),
        },
        oneTimePrekey: {
          id: oneTimePrekey.id,
          privateKey: bytesToHex(oneTimePrekey.keyPair.privateKey),
          publicKey: bytesToHex(oneTimePrekey.keyPair.publicKey),
        },
      },
      initialHeader: {
        identityKey: bytesToHex(initiated.initialHeader.identityKey),
        ephemeralKey: bytesToHex(initiated.initialHeader.ephemeralKey),
        signedPrekeyId: initiated.initialHeader.signedPrekeyId,
        oneTimePrekeyId: initiated.initialHeader.oneTimePrekeyId,
      },
      sharedSecret: bytesToHex(initiated.sharedSecret),
      associatedData: bytesToHex(initiated.associatedData),
    },
    ...transcript,
  };
}

/**
 * Builds the whole published document.
 *
 * @returns The file content, formatted with the project's Prettier
 *   configuration so that regenerating the file and `npm run format:check`
 *   never disagree.
 */
async function buildVectorFile(): Promise<string> {
  const ascii = new TextDecoder();
  const document = {
    description:
      'Deterministic Double Ratchet test vectors of the Huis clos protocol library. The Double Ratchet specification publishes none; these are produced by this implementation from fixed seeds. See README.md in this folder for the format.',
    warning:
      'TEST KEYS ONLY. Every private key, chain key and message key in this file is public by definition. Never use any of them outside tests.',
    generatedBy: 'src/protocol/double-ratchet/double-ratchet.vectors.test.ts',
    encoding: 'Every byte string is lowercase hexadecimal.',
    parameters: {
      dh: 'X25519 (RFC 7748)',
      kdfRootKey: `HKDF-SHA-256(ikm = DH output, salt = root key, info = ASCII "${ascii.decode(ROOT_KDF_INFO)}", length = 64) = new root key (32 bytes) || chain key (32 bytes)`,
      kdfChainKey:
        'message key = HMAC-SHA-256(key = chain key, data = 0x01); next chain key = HMAC-SHA-256(key = chain key, data = 0x02)',
      cipherKeys: `HKDF-SHA-256(ikm = message key, salt = 32 zero bytes, info = ASCII "${ascii.decode(MESSAGE_KDF_INFO)}", length = 56) = AEAD key (32 bytes) || nonce (24 bytes)`,
      aead: 'XChaCha20-Poly1305; ciphertext = encrypted bytes || 16-byte tag',
      associatedData: 'session associated data || encoded header',
      header:
        'ratchet public key (32 bytes) || PN, previous chain length (uint32 big-endian) || N, message number (uint32 big-endian); 40 bytes, sent in the clear',
      headerEncryption: 'none',
      maxSkip: MAX_SKIP,
      x3dhInfo: X3DH_INFO,
    },
    conversation: buildConversation(),
    endToEnd: buildEndToEnd(),
  };
  const options = await resolveConfig(PUBLISHED_FILE_FROM_ROOT);
  return format(JSON.stringify(document), { ...options, filepath: PUBLISHED_FILE_FROM_ROOT });
}

/**
 * Splits 64 HKDF output bytes into two 32-byte halves, in hex.
 *
 * @param inputKeyMaterial - HKDF input keying material, in hex.
 * @param salt - HKDF salt, in hex.
 * @returns The two halves of HKDF-SHA-256 with the root-key `info`.
 */
function rootKdf(inputKeyMaterial: string, salt: string): [string, string] {
  const output = bytesToHex(
    hkdfSha256({
      inputKeyMaterial: hexToBytes(inputKeyMaterial),
      salt: hexToBytes(salt),
      info: ROOT_KDF_INFO,
      length: 64,
    }),
  );
  return [output.slice(0, 64), output.slice(64)];
}

/**
 * Recomputes, from the primitives alone, the key schedule of one message:
 * KDF_CK when the message key comes from a chain, then the AEAD key and nonce.
 *
 * Fails the test when a published value does not follow from the published
 * inputs.
 *
 * @param event - Published `send` or `receive` event.
 */
function expectMessageKeySchedule(event: SendEvent | ReceiveEvent): void {
  if (event.chainKeyBefore !== null) {
    const chainKey = hexToBytes(event.chainKeyBefore);
    expect(bytesToHex(hmacSha256(chainKey, CHAIN_KDF_MESSAGE_KEY_INPUT))).toBe(event.messageKey);
    expect(bytesToHex(hmacSha256(chainKey, CHAIN_KDF_NEXT_CHAIN_KEY_INPUT))).toBe(
      event.chainKeyAfter,
    );
  }
  const cipherKeys = bytesToHex(
    hkdfSha256({
      inputKeyMaterial: hexToBytes(event.messageKey),
      salt: new Uint8Array(32),
      info: MESSAGE_KDF_INFO,
      length: 56,
    }),
  );
  expect(cipherKeys).toBe(event.aeadKey + event.nonce);
}

/**
 * Recomputes a published Diffie-Hellman ratchet step from the primitives.
 *
 * @param ratchet - Published `dhRatchet` of a `receive` event.
 * @param previousPrivateKey - Receiver's ratchet private key before the step, in hex.
 */
function expectDhRatchet(
  ratchet: NonNullable<ReceiveEvent['dhRatchet']>,
  previousPrivateKey: string,
): void {
  const remote = asX25519PublicKey(hexToBytes(ratchet.remoteRatchetPublicKey));
  const dh = (privateKey: string): string =>
    bytesToHex(x25519DiffieHellman(asX25519PrivateKey(hexToBytes(privateKey)), remote));
  const { receivingChain, sendingChain, newRatchetKeyPair } = ratchet;

  expect(dh(previousPrivateKey)).toBe(receivingChain.dhOutput);
  expect(rootKdf(receivingChain.dhOutput, receivingChain.rootKeyBefore)).toEqual([
    receivingChain.rootKeyAfter,
    receivingChain.chainKey,
  ]);
  expect(
    bytesToHex(
      x25519PublicKeyFromPrivate(asX25519PrivateKey(hexToBytes(newRatchetKeyPair.privateKey))),
    ),
  ).toBe(newRatchetKeyPair.publicKey);
  expect(dh(newRatchetKeyPair.privateKey)).toBe(sendingChain.dhOutput);
  expect(sendingChain.rootKeyBefore).toBe(receivingChain.rootKeyAfter);
  expect(rootKdf(sendingChain.dhOutput, sendingChain.rootKeyBefore)).toEqual([
    sendingChain.rootKeyAfter,
    sendingChain.chainKey,
  ]);
}

/**
 * Replays a published conversation from its secret inputs alone and checks
 * every published value twice: against the public API, and against a direct
 * computation from the primitives.
 *
 * @param transcript - Published session, events and final states.
 */
function expectReplay(transcript: Transcript): void {
  const { session, events, finalStates } = transcript;
  const sharedKey = asSymmetricKey(hexToBytes(session.sharedKey));
  const associatedData = hexToBytes(session.associatedData);
  const bobPrivateKey = asX25519PrivateKey(hexToBytes(session.bobRatchetKeyPair.privateKey));
  const bobRatchetKeyPair = {
    privateKey: bobPrivateKey,
    publicKey: x25519PublicKeyFromPrivate(bobPrivateKey),
  };
  expect(bytesToHex(bobRatchetKeyPair.publicKey)).toBe(session.bobRatchetKeyPair.publicKey);

  const random: Record<Party, RandomSource> = {
    alice: publishedRandom(session.aliceRatchetPrivateKeys),
    bob: publishedRandom(session.bobRatchetPrivateKeys),
  };
  const states: Record<Party, RatchetState> = {
    alice: initInitiator(sharedKey, bobRatchetKeyPair.publicKey, random.alice),
    bob: initResponder(sharedKey, bobRatchetKeyPair),
  };
  const currentPrivateKey: Record<Party, string> = {
    alice: session.aliceInitialization.ratchetKeyPair.privateKey,
    bob: session.bobRatchetKeyPair.privateKey,
  };

  expectInitialization(session, states.alice);

  const sent = new Map<string, SendEvent>();
  for (const event of events) {
    if (event.type === 'lost') {
      expect(sent.has(event.message)).toBe(true);
      continue;
    }
    expectMessageKeySchedule(event);
    if (event.type === 'send') {
      const result = encrypt(states[event.party], hexToBytes(event.plaintext), associatedData);
      states[event.party] = result.state;
      sent.set(event.message, event);

      expect(describeSend(event.party, event.message, event.plaintextUtf8, result)).toEqual(event);
      expectSendBytes(event, session);
      continue;
    }
    const origin = sent.get(event.message);
    if (origin === undefined) {
      throw new Error(`The vectors receive ${event.message} before sending it.`);
    }
    const message: RatchetMessage = {
      header: decodeHeader(hexToBytes(origin.header.encoded)),
      ciphertext: hexToBytes(origin.ciphertext),
    };
    const result = decrypt(states[event.party], message, associatedData, random[event.party]);
    states[event.party] = result.state;

    expect(event.plaintext).toBe(origin.plaintext);
    expect(event.messageKey).toBe(origin.messageKey);
    expect(
      describeReceive(
        event.party,
        event.message,
        result,
        event.dhRatchet?.newRatchetKeyPair.privateKey,
      ),
    ).toEqual(event);
    expect(
      bytesToHex(
        aeadDecrypt(
          asSymmetricKey(hexToBytes(event.aeadKey)),
          hexToBytes(event.nonce),
          hexToBytes(origin.ciphertext),
          hexToBytes(event.associatedData),
        ),
      ),
    ).toBe(event.plaintext);
    if (event.dhRatchet !== null) {
      expectDhRatchet(event.dhRatchet, currentPrivateKey[event.party]);
      currentPrivateKey[event.party] = event.dhRatchet.newRatchetKeyPair.privateKey;
    }
  }

  expect(serializeState(states.alice)).toBe(JSON.stringify(finalStates.alice));
  expect(serializeState(states.bob)).toBe(JSON.stringify(finalStates.bob));
}

/**
 * Checks the published initialization of the initiator against the API and
 * against a direct computation.
 *
 * @param session - Published session inputs.
 * @param alice - Initiator state rebuilt from them.
 */
function expectInitialization(session: Session, alice: RatchetState): void {
  const { aliceInitialization, bobRatchetKeyPair, sharedKey } = session;
  const dhOutput = bytesToHex(
    x25519DiffieHellman(
      asX25519PrivateKey(hexToBytes(aliceInitialization.ratchetKeyPair.privateKey)),
      asX25519PublicKey(hexToBytes(bobRatchetKeyPair.publicKey)),
    ),
  );

  expect(session.aliceRatchetPrivateKeys[0]).toBe(aliceInitialization.ratchetKeyPair.privateKey);
  expect(bytesToHex(alice.dhSelf.publicKey)).toBe(aliceInitialization.ratchetKeyPair.publicKey);
  expect(dhOutput).toBe(aliceInitialization.dhOutput);
  expect(rootKdf(dhOutput, sharedKey)).toEqual([
    aliceInitialization.rootKey,
    aliceInitialization.sendingChainKey,
  ]);
  expect(bytesToHex(alice.rootKey)).toBe(aliceInitialization.rootKey);
  expect(bytesToHex(alice.sendingChainKey ?? new Uint8Array(0))).toBe(
    aliceInitialization.sendingChainKey,
  );
}

/**
 * Recomputes the bytes of a published `send` event from the primitives: the
 * header encoding, the associated data and the ciphertext.
 *
 * @param event - Published `send` event.
 * @param session - Published session inputs.
 */
function expectSendBytes(event: SendEvent, session: Session): void {
  const { header } = event;
  const counter = (value: number): string => value.toString(16).padStart(8, '0');

  expect(header.encoded).toBe(
    header.dhPublicKey + counter(header.previousChainLength) + counter(header.messageNumber),
  );
  expect(event.associatedData).toBe(session.associatedData + header.encoded);
  expect(
    bytesToHex(
      aeadEncrypt(
        asSymmetricKey(hexToBytes(event.aeadKey)),
        hexToBytes(event.nonce),
        hexToBytes(event.plaintext),
        hexToBytes(event.associatedData),
      ),
    ),
  ).toBe(event.ciphertext);
  expect(new TextDecoder().decode(hexToBytes(event.plaintext))).toBe(event.plaintextUtf8);
}

/**
 * Reads and validates the published file. Called by each test rather than
 * once at collection, so that the generation test can still rewrite a file
 * whose format is outdated.
 *
 * @returns The typed content of `test-vectors/double-ratchet.json`.
 * @throws {z.ZodError} When the file does not have the documented shape.
 */
function readPublishedVectors(): z.infer<typeof vectorFileSchema> {
  return vectorFileSchema.parse(publishedVectors);
}

describe('published Double Ratchet vectors', () => {
  it('match the vectors generated from the fixed seeds', async () => {
    await expect(await buildVectorFile()).toMatchFileSnapshot(PUBLISHED_FILE);
  });

  it('say that the keys are test keys', () => {
    expect(readPublishedVectors().warning).toContain('TEST KEYS ONLY');
  });

  it('cover alternation, bursts, both kinds of reordering and a lost message', () => {
    const { events, finalStates } = readPublishedVectors().conversation;
    const receptions = events.filter((event) => event.type === 'receive');
    const received = receptions.map((event) => event.message);
    const lost = events.filter((event) => event.type === 'lost').map((event) => event.message);

    // Bursts and alternation: both peers perform several ratchet steps.
    expect(receptions.filter((event) => event.dhRatchet !== null).length).toBeGreaterThanOrEqual(6);
    // Reordering inside a chain: a key set aside without a ratchet step, used later.
    expect(
      receptions.some((event) => event.dhRatchet === null && event.skippedKeysStored.length > 0),
    ).toBe(true);
    // Reordering across a ratchet step: keys of the previous chain set aside
    // by the very message that triggers the step.
    expect(
      receptions.some(
        (event) =>
          event.dhRatchet !== null &&
          event.skippedKeysStored.some(
            (stored) => stored.ratchetPublicKey !== event.dhRatchet?.remoteRatchetPublicKey,
          ),
      ),
    ).toBe(true);
    expect(
      receptions.filter((event) => event.messageKeySource === 'skipped-key').length,
    ).toBeGreaterThanOrEqual(2);
    // The lost message is never received and its key is still held by Bob.
    expect(lost).toEqual(['A9']);
    expect(received).not.toContain('A9');
    expect(JSON.stringify(finalStates.bob)).toContain('"skippedMessageKeys":[{');
    expect(JSON.stringify(finalStates.alice)).toContain('"skippedMessageKeys":[]');
  });

  it('replay the scripted conversation from its secret inputs', () => {
    expectReplay(readPublishedVectors().conversation);
  });

  it('replay X3DH then the first two messages from the private keys', () => {
    const { endToEnd } = readPublishedVectors();
    const { x3dh, session, events } = endToEnd;
    const { alice, bob } = x3dh;
    const alicePrivateKey = asEd25519PrivateKey(hexToBytes(alice.identityKey.privateKey));
    const bobPrivateKey = asEd25519PrivateKey(hexToBytes(bob.identityKey.privateKey));
    const keyPairOf = (privateKeyHex: string): X25519KeyPair => {
      const privateKey = asX25519PrivateKey(hexToBytes(privateKeyHex));
      return { privateKey, publicKey: x25519PublicKeyFromPrivate(privateKey) };
    };

    const initiated = initiateX3dh({
      identityKeyPair: {
        privateKey: alicePrivateKey,
        publicKey: ed25519PublicKeyFromPrivate(alicePrivateKey),
      },
      bundle: {
        identityKey: asEd25519PublicKey(hexToBytes(bob.identityKey.publicKey)),
        signedPrekey: {
          id: bob.signedPrekey.id,
          publicKey: asX25519PublicKey(hexToBytes(bob.signedPrekey.publicKey)),
          signature: hexToBytes(bob.signedPrekey.signature),
        },
        oneTimePrekey: {
          id: bob.oneTimePrekey.id,
          publicKey: asX25519PublicKey(hexToBytes(bob.oneTimePrekey.publicKey)),
        },
      },
      random: publishedRandom([alice.ephemeralKey.privateKey]),
    });
    const responded = respondX3dh({
      privateKeys: {
        identityKeyPair: {
          privateKey: bobPrivateKey,
          publicKey: ed25519PublicKeyFromPrivate(bobPrivateKey),
        },
        signedPrekey: {
          id: bob.signedPrekey.id,
          keyPair: keyPairOf(bob.signedPrekey.privateKey),
          signature: hexToBytes(bob.signedPrekey.signature),
        },
        oneTimePrekeys: [
          { id: bob.oneTimePrekey.id, keyPair: keyPairOf(bob.oneTimePrekey.privateKey) },
        ],
      },
      initialHeader: initiated.initialHeader,
    });

    expect({
      identityKey: bytesToHex(initiated.initialHeader.identityKey),
      ephemeralKey: bytesToHex(initiated.initialHeader.ephemeralKey),
      signedPrekeyId: initiated.initialHeader.signedPrekeyId,
      oneTimePrekeyId: initiated.initialHeader.oneTimePrekeyId,
    }).toEqual(x3dh.initialHeader);
    expect(bytesToHex(initiated.sharedSecret)).toBe(x3dh.sharedSecret);
    expect(bytesToHex(responded.sharedSecret)).toBe(x3dh.sharedSecret);
    expect(bytesToHex(initiated.associatedData)).toBe(x3dh.associatedData);
    expect(bytesToHex(responded.associatedData)).toBe(x3dh.associatedData);
    // The Double Ratchet starts from exactly what X3DH produced: SK, AD and
    // Bob's signed prekey as his first ratchet key pair.
    expect(session.sharedKey).toBe(x3dh.sharedSecret);
    expect(session.associatedData).toBe(x3dh.associatedData);
    expect(session.bobRatchetKeyPair).toEqual({
      privateKey: bob.signedPrekey.privateKey,
      publicKey: bob.signedPrekey.publicKey,
    });
    expect(events.map((event) => `${event.type} ${event.message}`)).toEqual([
      'send A1',
      'receive A1',
      'send B1',
      'receive B1',
    ]);
    expectReplay(endToEnd);
  });
});
