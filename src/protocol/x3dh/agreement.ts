/**
 * The X3DH key agreement itself (specification §3.3 and §3.4): `initiateX3dh`
 * for the party that opens the conversation, `respondX3dh` for the party that
 * was offline. Both return the shared key SK, the associated data AD and an
 * educational trace of every step.
 *
 * Reference: https://signal.org/docs/specifications/x3dh/ (revision 1).
 *
 * Deviations from the specification, all deliberate:
 * - Identity keys are Ed25519 key pairs. The signed prekey is signed with
 *   Ed25519 (RFC 8032) instead of XEdDSA, and the identity key is converted to
 *   X25519 for DH1 and DH2. One key pair is therefore used for both signing
 *   and Diffie-Hellman, as with XEdDSA, but through the birational map between
 *   the two curve forms rather than through a dedicated signature scheme.
 * - `Encode(PK)` is the 32 raw key bytes (see `parameters.ts`).
 * - The specification has both parties delete the ephemeral private key and
 *   the Diffie-Hellman outputs once SK is computed. Here they are copied into
 *   the returned trace so the interface can display them. A caller that needs
 *   the forward secrecy of the specification must discard the trace and never
 *   persist it.
 * - The first ciphertext of the specification's initial message is not built
 *   here: this module stops at SK, AD and the header; encryption belongs to
 *   the Double Ratchet layer.
 *
 * Pure and synchronous: no storage, no network. Deleting a used one-time
 * prekey is the caller's job (see `respondX3dh`).
 */
import {
  asSymmetricKey,
  concatBytes,
  ED25519_SIGNATURE_LENGTH,
  ed25519PrivateKeyToX25519,
  ed25519PublicKeyToX25519,
  ed25519Verify,
  generateX25519KeyPair,
  hkdfSha256,
  KEY_LENGTH,
  PrimitiveError,
  SYMMETRIC_KEY_LENGTH,
  systemRandomSource,
  x25519DiffieHellman,
  type Ed25519KeyPair,
  type Ed25519PublicKey,
  type RandomSource,
  type SymmetricKey,
  type X25519PrivateKey,
  type X25519PublicKey,
} from '../primitives/index.ts';
import { X3dhError } from './errors.ts';
import { domainSeparationPrefix, encodePublicKey, hkdfSalt, infoBytes } from './parameters.ts';
import {
  traceValue,
  type DiffieHellmanStep,
  type DiffieHellmanStepKind,
  type X3dhTrace,
  type X3dhTraceStep,
  type X3dhValueName,
} from './trace.ts';
import type { InitialHeader, PrekeyBundle, PrekeyId, RecipientPrivateKeys } from './types.ts';
import { assertByteLength, assertPrekeyId } from './validation.ts';

/** Inputs of the initiator. */
export interface InitiateX3dhParams {
  /** Initiator's own Ed25519 identity key pair. */
  readonly identityKeyPair: Ed25519KeyPair;
  /** Recipient's prekey bundle, as received from the server (untrusted). */
  readonly bundle: PrekeyBundle;
  /**
   * Source of the 32 bytes of the ephemeral private key; defaults to the
   * platform generator. Inject a deterministic source only in tests and test vectors.
   */
  readonly random?: RandomSource;
}

/** What the initiator obtains. */
export interface InitiateX3dhResult {
  /** Shared key SK (32 bytes). Secret; seeds the Double Ratchet. */
  readonly sharedSecret: SymmetricKey;
  /** Associated data `Encode(IK_A) || Encode(IK_B)` (64 bytes). Not secret. */
  readonly associatedData: Uint8Array;
  /** Header to transmit to the recipient with the first message. Public values only. */
  readonly initialHeader: InitialHeader;
  /** Steps executed, for display. Contains secrets: never leaves the browser tab. */
  readonly trace: X3dhTrace;
}

/** Inputs of the recipient. */
export interface RespondX3dhParams {
  /** Recipient's local key material. */
  readonly privateKeys: RecipientPrivateKeys;
  /** Header received from the initiator (untrusted). */
  readonly initialHeader: InitialHeader;
}

/** What the recipient obtains. */
export interface RespondX3dhResult {
  /** Shared key SK (32 bytes). Secret; seeds the Double Ratchet. */
  readonly sharedSecret: SymmetricKey;
  /** Associated data `Encode(IK_A) || Encode(IK_B)` (64 bytes). Not secret. */
  readonly associatedData: Uint8Array;
  /**
   * Identifier of the one-time prekey this run consumed, or `null`. The caller
   * must delete that private key once the first message has decrypted.
   */
  readonly usedOneTimePrekeyId: PrekeyId | null;
  /** Steps executed, for display. Contains secrets: never leaves the browser tab. */
  readonly trace: X3dhTrace;
}

/** A private key about to enter a Diffie-Hellman, with its trace name. */
interface NamedPrivateKey {
  readonly name: X3dhValueName;
  readonly key: X25519PrivateKey;
}

/** A public key about to enter a Diffie-Hellman, with its trace name. */
interface NamedPublicKey {
  readonly name: X3dhValueName;
  readonly key: X25519PublicKey;
}

/** Trace name of the output of each Diffie-Hellman step. */
const DH_OUTPUT_NAMES = {
  dh1: 'DH1',
  dh2: 'DH2',
  dh3: 'DH3',
  dh4: 'DH4',
} as const satisfies Record<DiffieHellmanStepKind, X3dhValueName>;

/**
 * Runs one Diffie-Hellman of the agreement and records it.
 *
 * @param kind - Which exchange this is, numbered as in the specification.
 * @param local - Local private key and its trace name.
 * @param peer - Peer public key and its trace name; possibly attacker-chosen.
 * @returns The trace step; its `output` holds the shared secret, flagged secret.
 * @throws {X3dhError} `INVALID_PUBLIC_KEY` when the peer key is a low-order
 *   point; `INVALID_INPUT` when a key is not 32 bytes.
 */
function diffieHellmanStep(
  kind: DiffieHellmanStepKind,
  local: NamedPrivateKey,
  peer: NamedPublicKey,
): DiffieHellmanStep {
  try {
    const output = x25519DiffieHellman(local.key, peer.key);
    return {
      kind,
      inputs: [traceValue(local.name, local.key, true), traceValue(peer.name, peer.key, false)],
      output: traceValue(DH_OUTPUT_NAMES[kind], output, true),
    };
  } catch (cause) {
    if (cause instanceof PrimitiveError && cause.code === 'WEAK_PUBLIC_KEY') {
      throw new X3dhError(
        'INVALID_PUBLIC_KEY',
        `X3DH ${kind.toUpperCase()} refused: the public key ${peer.name} is a low-order point. Check where the peer keys come from.`,
        { cause },
      );
    }
    throw new X3dhError(
      'INVALID_INPUT',
      `X3DH ${kind.toUpperCase()} could not be computed between ${local.name} and ${peer.name}: a key is malformed. Check that both keys are 32 bytes.`,
      { cause },
    );
  }
}

/**
 * Converts a peer's Ed25519 identity public key to X25519 for Diffie-Hellman.
 *
 * @param identityKey - Peer identity key, possibly attacker-chosen.
 * @param owner - Whose key it is, for the error message.
 * @returns The X25519 public key of the same key pair.
 * @throws {X3dhError} `INVALID_PUBLIC_KEY` when the bytes are not a curve point.
 */
function identityKeyToDhPublicKey(identityKey: Ed25519PublicKey, owner: string): X25519PublicKey {
  try {
    return ed25519PublicKeyToX25519(identityKey);
  } catch (cause) {
    throw new X3dhError(
      'INVALID_PUBLIC_KEY',
      `X3DH cannot use the ${owner} identity key: the bytes are not a valid Ed25519 public key. Check where the key comes from.`,
      { cause },
    );
  }
}

/** SK, AD and the steps that produced them. */
interface DerivedSession {
  readonly sharedSecret: SymmetricKey;
  readonly associatedData: Uint8Array;
  readonly steps: readonly X3dhTraceStep[];
}

/**
 * Final part of the agreement, identical on both sides: concatenates the
 * Diffie-Hellman outputs behind `F`, derives SK with HKDF and builds AD.
 *
 * @param dhSteps - The three or four Diffie-Hellman steps, in order.
 * @param initiatorIdentityKey - IK_A, Ed25519 public key.
 * @param recipientIdentityKey - IK_B, Ed25519 public key.
 * @returns SK, AD and the `concatenation`, `hkdf-sk` and `associated-data` steps.
 */
function deriveSession(
  dhSteps: readonly DiffieHellmanStep[],
  initiatorIdentityKey: Ed25519PublicKey,
  recipientIdentityKey: Ed25519PublicKey,
): DerivedSession {
  const prefix = domainSeparationPrefix();
  const dhOutputs = dhSteps.map((step) => step.output);
  const keyMaterial = concatBytes(prefix, ...dhOutputs.map((output) => output.bytes));
  const salt = hkdfSalt();
  const info = infoBytes();
  const sharedSecret = asSymmetricKey(
    hkdfSha256({ inputKeyMaterial: keyMaterial, salt, info, length: SYMMETRIC_KEY_LENGTH }),
  );
  const associatedData = concatBytes(
    encodePublicKey(initiatorIdentityKey),
    encodePublicKey(recipientIdentityKey),
  );
  const keyMaterialValue = traceValue('key-material', keyMaterial, true);
  return {
    sharedSecret,
    associatedData,
    steps: [
      {
        kind: 'concatenation',
        inputs: [traceValue('F', prefix, false), ...dhOutputs],
        output: keyMaterialValue,
      },
      {
        kind: 'hkdf-sk',
        inputs: [
          keyMaterialValue,
          traceValue('salt', salt, false),
          traceValue('info', info, false),
        ],
        output: traceValue('SK', sharedSecret, true),
      },
      {
        kind: 'associated-data',
        inputs: [
          traceValue('IK_A.public', initiatorIdentityKey, false),
          traceValue('IK_B.public', recipientIdentityKey, false),
        ],
        output: traceValue('AD', associatedData, false),
      },
    ],
  };
}

/**
 * Checks the sizes and identifiers of a prekey bundle before any cryptography.
 *
 * @param bundle - Bundle received from the server.
 * @throws {X3dhError} `INVALID_INPUT` when a key, the signature or an
 *   identifier is malformed.
 */
function assertBundleShape(bundle: PrekeyBundle): void {
  assertByteLength(bundle.identityKey, KEY_LENGTH, 'bundle identity key');
  assertByteLength(bundle.signedPrekey.publicKey, KEY_LENGTH, 'bundle signed prekey');
  assertByteLength(
    bundle.signedPrekey.signature,
    ED25519_SIGNATURE_LENGTH,
    'bundle signed prekey signature',
  );
  assertPrekeyId(bundle.signedPrekey.id, 'bundle signed prekey id');
  if (bundle.oneTimePrekey !== null) {
    assertByteLength(bundle.oneTimePrekey.publicKey, KEY_LENGTH, 'bundle one-time prekey');
    assertPrekeyId(bundle.oneTimePrekey.id, 'bundle one-time prekey id');
  }
}

/**
 * Checks the sizes and identifiers of an initial header before any cryptography.
 *
 * @param header - Header received from the initiator.
 * @throws {X3dhError} `INVALID_INPUT` when a key or an identifier is malformed.
 */
function assertInitialHeaderShape(header: InitialHeader): void {
  assertByteLength(header.identityKey, KEY_LENGTH, 'initial header identity key');
  assertByteLength(header.ephemeralKey, KEY_LENGTH, 'initial header ephemeral key');
  assertPrekeyId(header.signedPrekeyId, 'initial header signed prekey id');
  if (header.oneTimePrekeyId !== null) {
    assertPrekeyId(header.oneTimePrekeyId, 'initial header one-time prekey id');
  }
}

/**
 * Initiator side of X3DH (specification §3.3): from a prekey bundle, derives
 * the shared key and the header that lets the recipient derive it too, even if
 * the recipient is offline.
 *
 * The bundle's signed prekey signature is verified first; on failure nothing
 * else runs: no ephemeral key is drawn and no Diffie-Hellman is computed.
 *
 * @param params - Own identity key pair, the recipient's bundle (with or
 *   without a one-time prekey) and the randomness for the ephemeral key.
 * @returns SK, AD, the initial header to send, and the trace
 *   (`signature-verification`, `dh1` to `dh3`, `dh4` when a one-time prekey was
 *   used, `concatenation`, `hkdf-sk`, `associated-data`).
 * @throws {X3dhError} `INVALID_INPUT` when a key, signature or identifier is malformed.
 * @throws {X3dhError} `INVALID_PREKEY_SIGNATURE` when the signed prekey is not
 *   signed by the bundle's identity key: the bundle was tampered with or mixes
 *   keys of two parties.
 * @throws {X3dhError} `INVALID_PUBLIC_KEY` when a bundle key is a low-order point.
 * @throws {PrimitiveError} `INVALID_LENGTH` when an injected random source
 *   does not return 32 bytes.
 * @remarks A valid signature only proves the bundle is self-consistent, not
 *   whose it is: a server can serve a complete bundle of its own. Only the
 *   out-of-band comparison of identity keys detects that (specification §4.1).
 */
export function initiateX3dh(params: InitiateX3dhParams): InitiateX3dhResult {
  const { identityKeyPair, bundle } = params;
  assertByteLength(identityKeyPair.privateKey, KEY_LENGTH, 'own identity private key');
  assertByteLength(identityKeyPair.publicKey, KEY_LENGTH, 'own identity public key');
  assertBundleShape(bundle);

  const { signedPrekey, oneTimePrekey } = bundle;
  const signatureIsValid = ed25519Verify(
    bundle.identityKey,
    encodePublicKey(signedPrekey.publicKey),
    signedPrekey.signature,
  );
  if (!signatureIsValid) {
    throw new X3dhError(
      'INVALID_PREKEY_SIGNATURE',
      'X3DH aborted: the signed prekey of the bundle is not signed by the identity key of the same bundle. The bundle was altered or assembled from different key owners; fetch it again and do not open the conversation.',
    );
  }
  const signatureStep: X3dhTraceStep = {
    kind: 'signature-verification',
    inputs: [
      traceValue('IK_B.public', bundle.identityKey, false),
      traceValue('SPK_B.public', signedPrekey.publicKey, false),
      traceValue('SPK_B.signature', signedPrekey.signature, false),
    ],
  };

  const ephemeralKeyPair = generateX25519KeyPair(params.random ?? systemRandomSource);
  const ownIdentity: NamedPrivateKey = {
    name: 'IK_A.dh-private',
    key: ed25519PrivateKeyToX25519(identityKeyPair.privateKey),
  };
  const ephemeral: NamedPrivateKey = { name: 'EK_A.private', key: ephemeralKeyPair.privateKey };
  const peerIdentity: NamedPublicKey = {
    name: 'IK_B.dh-public',
    key: identityKeyToDhPublicKey(bundle.identityKey, 'recipient'),
  };
  const peerSignedPrekey: NamedPublicKey = { name: 'SPK_B.public', key: signedPrekey.publicKey };

  const dhSteps = [
    diffieHellmanStep('dh1', ownIdentity, peerSignedPrekey),
    diffieHellmanStep('dh2', ephemeral, peerIdentity),
    diffieHellmanStep('dh3', ephemeral, peerSignedPrekey),
  ];
  if (oneTimePrekey !== null) {
    dhSteps.push(
      diffieHellmanStep('dh4', ephemeral, { name: 'OPK_B.public', key: oneTimePrekey.publicKey }),
    );
  }

  const session = deriveSession(dhSteps, identityKeyPair.publicKey, bundle.identityKey);
  return {
    sharedSecret: session.sharedSecret,
    associatedData: session.associatedData,
    initialHeader: {
      identityKey: identityKeyPair.publicKey,
      ephemeralKey: ephemeralKeyPair.publicKey,
      signedPrekeyId: signedPrekey.id,
      oneTimePrekeyId: oneTimePrekey === null ? null : oneTimePrekey.id,
    },
    trace: { role: 'initiator', steps: [signatureStep, ...dhSteps, ...session.steps] },
  };
}

/**
 * Recipient side of X3DH (specification §3.4): from the local private keys and
 * the initiator's header, derives the same shared key and associated data.
 *
 * @param params - Local key material and the received initial header.
 * @returns SK, AD, the identifier of the one-time prekey consumed (or `null`)
 *   and the trace (`dh1` to `dh3`, `dh4` when a one-time prekey was used,
 *   `concatenation`, `hkdf-sk`, `associated-data`).
 * @throws {X3dhError} `INVALID_INPUT` when a header key or identifier is malformed.
 * @throws {X3dhError} `UNKNOWN_SIGNED_PREKEY` when the header names a signed
 *   prekey other than the one held (e.g. it was rotated).
 * @throws {X3dhError} `UNKNOWN_ONE_TIME_PREKEY` when the header names a
 *   one-time prekey that is not held: never issued, or already used and
 *   deleted, which is what a replayed initial message looks like.
 * @throws {X3dhError} `INVALID_PUBLIC_KEY` when the initiator's identity key is
 *   not a curve point or a header key is a low-order point.
 * @remarks Nothing is stored or deleted here. The caller must, once the first
 *   message has decrypted under the returned key, delete the private one-time
 *   prekey `usedOneTimePrekeyId` so it can never be used again. A header is
 *   not authenticated by itself: anyone can produce one; the proof that the
 *   sender holds the keys is the successful decryption of the first message.
 */
export function respondX3dh(params: RespondX3dhParams): RespondX3dhResult {
  const { privateKeys, initialHeader } = params;
  assertInitialHeaderShape(initialHeader);
  assertByteLength(privateKeys.identityKeyPair.privateKey, KEY_LENGTH, 'own identity private key');

  const { signedPrekey } = privateKeys;
  if (initialHeader.signedPrekeyId !== signedPrekey.id) {
    throw new X3dhError(
      'UNKNOWN_SIGNED_PREKEY',
      `X3DH cannot answer: the initial header uses signed prekey ${String(initialHeader.signedPrekeyId)}, but the local one is ${String(signedPrekey.id)}. The sender used an outdated bundle and must fetch a new one.`,
    );
  }
  const { oneTimePrekeyId } = initialHeader;
  const oneTimePrekey =
    oneTimePrekeyId === null
      ? null
      : privateKeys.oneTimePrekeys.find((candidate) => candidate.id === oneTimePrekeyId);
  if (oneTimePrekey === undefined) {
    throw new X3dhError(
      'UNKNOWN_ONE_TIME_PREKEY',
      `X3DH cannot answer: the initial header uses one-time prekey ${String(oneTimePrekeyId)}, which is not held locally. It was never issued or was already used and deleted (possible replay).`,
    );
  }

  const ownIdentity: NamedPrivateKey = {
    name: 'IK_B.dh-private',
    key: ed25519PrivateKeyToX25519(privateKeys.identityKeyPair.privateKey),
  };
  const ownSignedPrekey: NamedPrivateKey = {
    name: 'SPK_B.private',
    key: signedPrekey.keyPair.privateKey,
  };
  const peerIdentity: NamedPublicKey = {
    name: 'IK_A.dh-public',
    key: identityKeyToDhPublicKey(initialHeader.identityKey, 'initiator'),
  };
  const peerEphemeral: NamedPublicKey = { name: 'EK_A.public', key: initialHeader.ephemeralKey };

  const dhSteps = [
    diffieHellmanStep('dh1', ownSignedPrekey, peerIdentity),
    diffieHellmanStep('dh2', ownIdentity, peerEphemeral),
    diffieHellmanStep('dh3', ownSignedPrekey, peerEphemeral),
  ];
  if (oneTimePrekey !== null) {
    dhSteps.push(
      diffieHellmanStep(
        'dh4',
        { name: 'OPK_B.private', key: oneTimePrekey.keyPair.privateKey },
        peerEphemeral,
      ),
    );
  }

  const session = deriveSession(
    dhSteps,
    initialHeader.identityKey,
    privateKeys.identityKeyPair.publicKey,
  );
  return {
    sharedSecret: session.sharedSecret,
    associatedData: session.associatedData,
    usedOneTimePrekeyId: oneTimePrekey === null ? null : oneTimePrekey.id,
    trace: { role: 'recipient', steps: [...dhSteps, ...session.steps] },
  };
}
