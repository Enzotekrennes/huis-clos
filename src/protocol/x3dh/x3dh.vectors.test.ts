/**
 * Published X3DH test vectors: generation and replay.
 *
 * The first test builds the vectors from fixed seeds and compares them with
 * `test-vectors/x3dh.json`; run
 * `npx vitest run src/protocol/x3dh/x3dh.vectors.test.ts -u` to rewrite the
 * file after a deliberate protocol change. The other tests read the published
 * file and replay each vector from its private keys alone, as an independent
 * implementation would.
 *
 * The X3DH specification publishes no official vectors, so these are the
 * project's own. Every key in the file is a test key.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import publishedVectors from '../../../test-vectors/x3dh.json';
import {
  asEd25519PrivateKey,
  asEd25519PublicKey,
  asX25519PrivateKey,
  asX25519PublicKey,
  bytesToHex,
  ed25519PrivateKeyToX25519,
  ed25519PublicKeyFromPrivate,
  ed25519PublicKeyToX25519,
  generateEd25519KeyPair,
  hexToBytes,
  x25519PublicKeyFromPrivate,
  type Ed25519KeyPair,
  type X25519KeyPair,
} from '../primitives/index.ts';
import {
  generateRecipientKeys,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
  X3DH_INFO,
  type PrekeyBundle,
  type RecipientPrivateKeys,
  type X3dhTrace,
  type X3dhValueName,
} from './index.ts';
import { bundleFrom, deterministicRandom, traceBytes } from './test-support.ts';

/** Location of the published file, relative to this test file. */
const PUBLISHED_FILE = '../../../test-vectors/x3dh.json';

/** The two cases of the specification: with and without a one-time prekey. */
const VECTOR_CASES = [
  { name: 'with-one-time-prekey', withOneTimePrekey: true },
  { name: 'without-one-time-prekey', withOneTimePrekey: false },
] as const;

/**
 * Reads a value of a trace as hexadecimal.
 *
 * @param trace - Trace to search.
 * @param name - Stable identifier of the value.
 * @returns The value in lowercase hex, or `null` when the trace has no such value.
 */
function traceHex(trace: X3dhTrace, name: X3dhValueName): string | null {
  const bytes = traceBytes(trace, name);
  return bytes === undefined ? null : bytesToHex(bytes);
}

/**
 * Rebuilds an Ed25519 key pair from its private key alone.
 *
 * @param privateKeyHex - 32-byte private key (seed), in hex.
 * @returns The private key and the public key recomputed from it.
 */
function ed25519KeyPairOf(privateKeyHex: string): Ed25519KeyPair {
  const privateKey = asEd25519PrivateKey(hexToBytes(privateKeyHex));
  return { privateKey, publicKey: ed25519PublicKeyFromPrivate(privateKey) };
}

/**
 * Rebuilds an X25519 key pair from its private key alone.
 *
 * @param privateKeyHex - 32-byte private key, in hex.
 * @returns The private key and the public key recomputed from it.
 */
function x25519KeyPairOf(privateKeyHex: string): X25519KeyPair {
  const privateKey = asX25519PrivateKey(hexToBytes(privateKeyHex));
  return { privateKey, publicKey: x25519PublicKeyFromPrivate(privateKey) };
}

/**
 * Runs one full agreement from fixed seeds and lays out every input,
 * intermediate value and output.
 *
 * @param name - Name of the vector; also seeds its keys.
 * @param withOneTimePrekey - Whether the bundle carries a one-time prekey.
 * @returns The vector, with byte strings in lowercase hex.
 */
function buildVector(name: string, withOneTimePrekey: boolean): object {
  const alice = generateEd25519KeyPair(deterministicRandom(`${name}/alice-identity`));
  const bob = generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 1,
    oneTimePrekeyCount: 1,
    random: deterministicRandom(`${name}/bob`),
  });
  const bundle = bundleFrom(toPublishedKeys(bob), withOneTimePrekey);
  const initiated = initiateX3dh({
    identityKeyPair: alice,
    bundle,
    random: deterministicRandom(`${name}/alice-ephemeral`),
  });
  const responded = respondX3dh({ privateKeys: bob, initialHeader: initiated.initialHeader });
  const [oneTimePrekey] = bob.oneTimePrekeys;

  return {
    name,
    alice: {
      identityKey: {
        privateKey: bytesToHex(alice.privateKey),
        publicKey: bytesToHex(alice.publicKey),
        dhPrivateKey: traceHex(initiated.trace, 'IK_A.dh-private'),
        dhPublicKey: traceHex(responded.trace, 'IK_A.dh-public'),
      },
      ephemeralKey: {
        privateKey: traceHex(initiated.trace, 'EK_A.private'),
        publicKey: bytesToHex(initiated.initialHeader.ephemeralKey),
      },
    },
    bob: {
      identityKey: {
        privateKey: bytesToHex(bob.identityKeyPair.privateKey),
        publicKey: bytesToHex(bob.identityKeyPair.publicKey),
        dhPrivateKey: traceHex(responded.trace, 'IK_B.dh-private'),
        dhPublicKey: traceHex(initiated.trace, 'IK_B.dh-public'),
      },
      signedPrekey: {
        id: bob.signedPrekey.id,
        privateKey: bytesToHex(bob.signedPrekey.keyPair.privateKey),
        publicKey: bytesToHex(bob.signedPrekey.keyPair.publicKey),
        signature: bytesToHex(bob.signedPrekey.signature),
      },
      oneTimePrekey:
        withOneTimePrekey && oneTimePrekey !== undefined
          ? {
              id: oneTimePrekey.id,
              privateKey: bytesToHex(oneTimePrekey.keyPair.privateKey),
              publicKey: bytesToHex(oneTimePrekey.keyPair.publicKey),
            }
          : null,
    },
    initialHeader: {
      identityKey: bytesToHex(initiated.initialHeader.identityKey),
      ephemeralKey: bytesToHex(initiated.initialHeader.ephemeralKey),
      signedPrekeyId: initiated.initialHeader.signedPrekeyId,
      oneTimePrekeyId: initiated.initialHeader.oneTimePrekeyId,
    },
    intermediate: {
      dh1: traceHex(initiated.trace, 'DH1'),
      dh2: traceHex(initiated.trace, 'DH2'),
      dh3: traceHex(initiated.trace, 'DH3'),
      dh4: traceHex(initiated.trace, 'DH4'),
      keyMaterial: traceHex(initiated.trace, 'key-material'),
    },
    sharedSecret: bytesToHex(initiated.sharedSecret),
    associatedData: bytesToHex(initiated.associatedData),
  };
}

/**
 * Builds the whole published document.
 *
 * @returns The file content: JSON with two-space indentation and a final newline.
 */
function buildVectorFile(): string {
  const document = {
    description:
      'Deterministic X3DH test vectors of the Huis clos protocol library. The X3DH specification publishes none; these are produced by this implementation from fixed seeds.',
    warning:
      'TEST KEYS ONLY. Every private key in this file is public by definition. Never use any of them outside tests.',
    generatedBy: 'src/protocol/x3dh/x3dh.vectors.test.ts',
    encoding: 'Every byte string is lowercase hexadecimal.',
    parameters: {
      curve: 'X25519',
      hash: 'SHA-256',
      info: X3DH_INFO,
      identityKeys:
        'Ed25519 (RFC 8032); converted to X25519 (dhPrivateKey, dhPublicKey) for DH1 and DH2',
      prekeySignature: 'Ed25519 signature of Encode(SPK_B) by IK_B',
      encode: 'Encode(PK) = the 32 raw bytes of the public key',
      dh1: 'DH(IK_A, SPK_B)',
      dh2: 'DH(EK_A, IK_B)',
      dh3: 'DH(EK_A, SPK_B)',
      dh4: 'DH(EK_A, OPK_B), only with a one-time prekey',
      keyMaterial: '32 bytes 0xFF || DH1 || DH2 || DH3 [|| DH4]',
      sharedSecret:
        'HKDF-SHA-256(ikm = keyMaterial, salt = 32 zero bytes, info = ASCII bytes of info, length = 32)',
      associatedData: 'Encode(IK_A) || Encode(IK_B), with the Ed25519 public keys',
    },
    vectors: VECTOR_CASES.map(({ name, withOneTimePrekey }) =>
      buildVector(name, withOneTimePrekey),
    ),
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

describe('published X3DH vectors', () => {
  it('match the vectors generated from the fixed seeds', async () => {
    await expect(buildVectorFile()).toMatchFileSnapshot(PUBLISHED_FILE);
  });

  it('say that the keys are test keys and cover both cases', () => {
    expect(publishedVectors.warning).toContain('TEST KEYS ONLY');
    expect(publishedVectors.vectors.map(({ name }) => name)).toEqual(
      VECTOR_CASES.map(({ name }) => name),
    );
    expect(publishedVectors.vectors.map(({ bob }) => bob.oneTimePrekey !== null)).toEqual([
      true,
      false,
    ]);
  });

  it.each(publishedVectors.vectors)('replay from the private keys: $name', (vector) => {
    const { alice, bob, initialHeader, intermediate } = vector;
    // Key pairs are rebuilt from the private keys alone; the public keys of
    // the file are then checked against them.
    const aliceIdentity = ed25519KeyPairOf(alice.identityKey.privateKey);
    const bobKeys: RecipientPrivateKeys = {
      identityKeyPair: ed25519KeyPairOf(bob.identityKey.privateKey),
      signedPrekey: {
        id: bob.signedPrekey.id,
        keyPair: x25519KeyPairOf(bob.signedPrekey.privateKey),
        signature: hexToBytes(bob.signedPrekey.signature),
      },
      oneTimePrekeys:
        bob.oneTimePrekey === null
          ? []
          : [
              {
                id: bob.oneTimePrekey.id,
                keyPair: x25519KeyPairOf(bob.oneTimePrekey.privateKey),
              },
            ],
    };
    const bundle: PrekeyBundle = {
      identityKey: asEd25519PublicKey(hexToBytes(bob.identityKey.publicKey)),
      signedPrekey: {
        id: bob.signedPrekey.id,
        publicKey: asX25519PublicKey(hexToBytes(bob.signedPrekey.publicKey)),
        signature: hexToBytes(bob.signedPrekey.signature),
      },
      oneTimePrekey:
        bob.oneTimePrekey === null
          ? null
          : {
              id: bob.oneTimePrekey.id,
              publicKey: asX25519PublicKey(hexToBytes(bob.oneTimePrekey.publicKey)),
            },
    };

    const initiated = initiateX3dh({
      identityKeyPair: aliceIdentity,
      bundle,
      random: () => hexToBytes(alice.ephemeralKey.privateKey),
    });
    const responded = respondX3dh({ privateKeys: bobKeys, initialHeader: initiated.initialHeader });

    expect(bytesToHex(aliceIdentity.publicKey)).toBe(alice.identityKey.publicKey);
    expect(bytesToHex(ed25519PrivateKeyToX25519(aliceIdentity.privateKey))).toBe(
      alice.identityKey.dhPrivateKey,
    );
    expect(bytesToHex(ed25519PublicKeyToX25519(aliceIdentity.publicKey))).toBe(
      alice.identityKey.dhPublicKey,
    );
    expect(bytesToHex(toPublishedKeys(bobKeys).identityKey)).toBe(bob.identityKey.publicKey);
    expect(bytesToHex(ed25519PrivateKeyToX25519(bobKeys.identityKeyPair.privateKey))).toBe(
      bob.identityKey.dhPrivateKey,
    );
    expect(bytesToHex(ed25519PublicKeyToX25519(bobKeys.identityKeyPair.publicKey))).toBe(
      bob.identityKey.dhPublicKey,
    );
    expect(bytesToHex(bobKeys.signedPrekey.keyPair.publicKey)).toBe(bob.signedPrekey.publicKey);
    expect(bobKeys.oneTimePrekeys.map(({ keyPair }) => bytesToHex(keyPair.publicKey))).toEqual(
      bob.oneTimePrekey === null ? [] : [bob.oneTimePrekey.publicKey],
    );

    expect({
      identityKey: bytesToHex(initiated.initialHeader.identityKey),
      ephemeralKey: bytesToHex(initiated.initialHeader.ephemeralKey),
      signedPrekeyId: initiated.initialHeader.signedPrekeyId,
      oneTimePrekeyId: initiated.initialHeader.oneTimePrekeyId,
    }).toEqual(initialHeader);
    expect(initialHeader.ephemeralKey).toBe(alice.ephemeralKey.publicKey);

    for (const trace of [initiated.trace, responded.trace]) {
      expect({
        dh1: traceHex(trace, 'DH1'),
        dh2: traceHex(trace, 'DH2'),
        dh3: traceHex(trace, 'DH3'),
        dh4: traceHex(trace, 'DH4'),
        keyMaterial: traceHex(trace, 'key-material'),
      }).toEqual(intermediate);
    }
    expect(bytesToHex(initiated.sharedSecret)).toBe(vector.sharedSecret);
    expect(bytesToHex(responded.sharedSecret)).toBe(vector.sharedSecret);
    expect(bytesToHex(initiated.associatedData)).toBe(vector.associatedData);
    expect(bytesToHex(responded.associatedData)).toBe(vector.associatedData);
    expect(vector.associatedData).toBe(alice.identityKey.publicKey + bob.identityKey.publicKey);
  });
});
