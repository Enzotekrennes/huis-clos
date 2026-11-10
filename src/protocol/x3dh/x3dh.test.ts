/**
 * Tests of the X3DH key agreement: both parties derive the same key, tampered
 * bundles and unknown prekeys are rejected, runs are reproducible with a fixed
 * random source, and the educational trace flags every secret.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  asEd25519PublicKey,
  asX25519PublicKey,
  bytesToHex,
  concatBytes,
  ed25519PrivateKeyToX25519,
  ed25519Verify,
  generateEd25519KeyPair,
  hexToBytes,
  hkdfSha256,
} from '../primitives/index.ts';
import {
  generateOneTimePrekeys,
  generateRecipientKeys,
  generateSignedPrekey,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
  X3DH_INFO,
  type PrekeyBundle,
  type RecipientPrivateKeys,
} from './index.ts';
import {
  bundleFrom,
  deterministicRandom,
  thrownCode,
  traceBytes,
  traceValues,
} from './test-support.ts';

/** Number of one-time prekeys in Bob's test key material. */
const ONE_TIME_PREKEY_COUNT = 3;

/**
 * Generates Bob's key material from a fixed seed.
 *
 * @param label - Seed of the random source; the default is Bob's usual keys.
 * @returns Private key material with three one-time prekeys numbered from 100.
 */
function recipientKeys(label = 'bob'): RecipientPrivateKeys {
  return generateRecipientKeys({
    signedPrekeyId: 7,
    firstOneTimePrekeyId: 100,
    oneTimePrekeyCount: ONE_TIME_PREKEY_COUNT,
    random: deterministicRandom(label),
  });
}

const alice = generateEd25519KeyPair(deterministicRandom('alice'));
const bob = recipientKeys();
const bobPublished = toPublishedKeys(bob);

describe('recipient key generation', () => {
  it('signs the encoded signed prekey with the identity key', () => {
    const { identityKey, signedPrekey } = bobPublished;

    expect(signedPrekey.id).toBe(7);
    expect(ed25519Verify(identityKey, signedPrekey.publicKey, signedPrekey.signature)).toBe(true);
  });

  it('numbers one-time prekeys consecutively and makes them all different', () => {
    const publicKeys = bobPublished.oneTimePrekeys.map(({ publicKey }) => bytesToHex(publicKey));

    expect(bobPublished.oneTimePrekeys.map(({ id }) => id)).toEqual([100, 101, 102]);
    expect(new Set(publicKeys).size).toBe(ONE_TIME_PREKEY_COUNT);
  });

  it('publishes no private key', () => {
    const privateKeys = [
      bob.identityKeyPair.privateKey,
      ed25519PrivateKeyToX25519(bob.identityKeyPair.privateKey),
      bob.signedPrekey.keyPair.privateKey,
      ...bob.oneTimePrekeys.map(({ keyPair }) => keyPair.privateKey),
    ].map(bytesToHex);
    const publishedBytes = [
      bobPublished.identityKey,
      bobPublished.signedPrekey.publicKey,
      bobPublished.signedPrekey.signature,
      ...bobPublished.oneTimePrekeys.map(({ publicKey }) => publicKey),
    ];
    const publishedHex = bytesToHex(concatBytes(...publishedBytes));

    expect(JSON.stringify(bobPublished)).not.toContain('privateKey');
    for (const privateKey of privateKeys) {
      expect(publishedHex).not.toContain(privateKey);
    }
  });

  it('accepts an empty batch of one-time prekeys', () => {
    expect(generateOneTimePrekeys(0, 0)).toEqual([]);
  });

  it.each([
    ['a negative count', () => generateOneTimePrekeys(0, -1)],
    ['a fractional count', () => generateOneTimePrekeys(0, 1.5)],
    ['a negative first identifier', () => generateOneTimePrekeys(-1, 2)],
    [
      'a fractional signed prekey identifier',
      () => generateSignedPrekey(alice.privateKey, 0.5, deterministicRandom('spk')),
    ],
  ])('rejects %s', (_name, action) => {
    expect(thrownCode(action)).toBe('INVALID_INPUT');
  });
});

describe('X3DH agreement', () => {
  it('gives both parties the same SK and AD with a one-time prekey', () => {
    const initiated = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, true),
    });
    const responded = respondX3dh({ privateKeys: bob, initialHeader: initiated.initialHeader });

    expect(initiated.sharedSecret).toHaveLength(32);
    expect(responded.sharedSecret).toEqual(initiated.sharedSecret);
    expect(responded.associatedData).toEqual(initiated.associatedData);
    expect(initiated.initialHeader.signedPrekeyId).toBe(7);
    expect(initiated.initialHeader.oneTimePrekeyId).toBe(100);
    expect(responded.usedOneTimePrekeyId).toBe(100);
  });

  it('gives both parties the same SK and AD without a one-time prekey', () => {
    const initiated = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, false),
    });
    const responded = respondX3dh({ privateKeys: bob, initialHeader: initiated.initialHeader });

    expect(responded.sharedSecret).toEqual(initiated.sharedSecret);
    expect(responded.associatedData).toEqual(initiated.associatedData);
    expect(initiated.initialHeader.oneTimePrekeyId).toBeNull();
    expect(responded.usedOneTimePrekeyId).toBeNull();
  });

  it('derives a different SK when the one-time prekey is left out', () => {
    const random = (): ReturnType<typeof deterministicRandom> => deterministicRandom('ephemeral');
    const withOneTime = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, true),
      random: random(),
    });
    const withoutOneTime = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, false),
      random: random(),
    });

    expect(bytesToHex(withOneTime.sharedSecret)).not.toBe(bytesToHex(withoutOneTime.sharedSecret));
  });

  it('derives a different SK for each session', () => {
    const bundle = bundleFrom(bobPublished, true);
    const first = initiateX3dh({ identityKeyPair: alice, bundle });
    const second = initiateX3dh({ identityKeyPair: alice, bundle });

    expect(bytesToHex(first.sharedSecret)).not.toBe(bytesToHex(second.sharedSecret));
    expect(bytesToHex(first.initialHeader.ephemeralKey)).not.toBe(
      bytesToHex(second.initialHeader.ephemeralKey),
    );
  });

  it('follows the KDF of the specification: HKDF-SHA-256 over F || DH1..DH4, zero salt', () => {
    const { sharedSecret, trace } = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, true),
    });
    const dhOutputs = (['DH1', 'DH2', 'DH3', 'DH4'] as const).map(
      (name) => traceBytes(trace, name) ?? new Uint8Array(0),
    );

    const expected = hkdfSha256({
      inputKeyMaterial: concatBytes(new Uint8Array(32).fill(0xff), ...dhOutputs),
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(X3DH_INFO),
      length: 32,
    });

    expect(dhOutputs.map((output) => output.length)).toEqual([32, 32, 32, 32]);
    expect(sharedSecret).toEqual(expected);
  });

  it('builds AD as the initiator identity key followed by the recipient identity key', () => {
    const { associatedData } = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, true),
    });

    expect(bytesToHex(associatedData)).toBe(
      bytesToHex(alice.publicKey) + bytesToHex(bobPublished.identityKey),
    );
  });

  it('is deterministic with a fixed random source', () => {
    const run = (): unknown => {
      const keys = recipientKeys('determinism');
      const initiated = initiateX3dh({
        identityKeyPair: alice,
        bundle: bundleFrom(toPublishedKeys(keys), true),
        random: deterministicRandom('ephemeral'),
      });
      const responded = respondX3dh({ privateKeys: keys, initialHeader: initiated.initialHeader });
      return { keys, initiated, responded };
    };

    expect(run()).toEqual(run());
  });
});

describe('initiator rejections', () => {
  const validBundle = bundleFrom(bobPublished, true);
  const mallory = toPublishedKeys(recipientKeys('mallory'));

  /**
   * Runs the initiator on a bundle and reports the error code and whether the
   * ephemeral key was drawn.
   *
   * @param bundle - Bundle to open a conversation with.
   * @returns The error code (or `undefined`) and the number of random draws.
   */
  function initiateWith(bundle: PrekeyBundle): { code: string | undefined; draws: number } {
    let draws = 0;
    const code = thrownCode(() =>
      initiateX3dh({
        identityKeyPair: alice,
        bundle,
        random: (byteLength) => {
          draws += 1;
          return new Uint8Array(byteLength).fill(1);
        },
      }),
    );
    return { code, draws };
  }

  it('rejects an altered prekey signature before computing anything', () => {
    const signature = Uint8Array.from(validBundle.signedPrekey.signature);
    signature[0] = (signature[0] ?? 0) ^ 1;

    const outcome = initiateWith({
      ...validBundle,
      signedPrekey: { ...validBundle.signedPrekey, signature },
    });

    expect(outcome).toEqual({ code: 'INVALID_PREKEY_SIGNATURE', draws: 0 });
  });

  it('rejects a bundle whose identity key was substituted', () => {
    const outcome = initiateWith({ ...validBundle, identityKey: mallory.identityKey });

    expect(outcome).toEqual({ code: 'INVALID_PREKEY_SIGNATURE', draws: 0 });
  });

  it('rejects a bundle whose signed prekey was substituted', () => {
    const outcome = initiateWith({
      ...validBundle,
      signedPrekey: {
        ...validBundle.signedPrekey,
        publicKey: mallory.signedPrekey.publicKey,
      },
    });

    expect(outcome).toEqual({ code: 'INVALID_PREKEY_SIGNATURE', draws: 0 });
  });

  it('rejects an identity key that is not a curve point', () => {
    const outcome = initiateWith({
      ...validBundle,
      identityKey: asEd25519PublicKey(hexToBytes(`02${'00'.repeat(31)}`)),
    });

    expect(outcome).toEqual({ code: 'INVALID_PREKEY_SIGNATURE', draws: 0 });
  });

  it('rejects a low-order one-time prekey', () => {
    const { code } = initiateWith({
      ...validBundle,
      oneTimePrekey: { id: 100, publicKey: asX25519PublicKey(new Uint8Array(32)) },
    });

    expect(code).toBe('INVALID_PUBLIC_KEY');
  });

  it.each<[string, PrekeyBundle]>([
    [
      'a 31-byte identity key',
      // The brand is bypassed on purpose: this is what an unchecked decoder could hand over.
      { ...validBundle, identityKey: new Uint8Array(31) as PrekeyBundle['identityKey'] },
    ],
    [
      'a 33-byte signed prekey',
      {
        ...validBundle,
        signedPrekey: {
          ...validBundle.signedPrekey,
          publicKey: new Uint8Array(33) as PrekeyBundle['signedPrekey']['publicKey'],
        },
      },
    ],
    [
      'a 63-byte signature',
      {
        ...validBundle,
        signedPrekey: {
          ...validBundle.signedPrekey,
          signature: validBundle.signedPrekey.signature.slice(0, 63),
        },
      },
    ],
    [
      'a 16-byte one-time prekey',
      {
        ...validBundle,
        oneTimePrekey: {
          id: 100,
          publicKey: new Uint8Array(16) as PrekeyBundle['signedPrekey']['publicKey'],
        },
      },
    ],
    [
      'a negative signed prekey identifier',
      { ...validBundle, signedPrekey: { ...validBundle.signedPrekey, id: -1 } },
    ],
    [
      'a fractional one-time prekey identifier',
      {
        ...validBundle,
        oneTimePrekey: { id: 1.5, publicKey: bobPublished.signedPrekey.publicKey },
      },
    ],
  ])('rejects a bundle with %s', (_name, bundle) => {
    expect(initiateWith(bundle)).toEqual({ code: 'INVALID_INPUT', draws: 0 });
  });
});

describe('recipient rejections', () => {
  const { initialHeader } = initiateX3dh({
    identityKeyPair: alice,
    bundle: bundleFrom(bobPublished, true),
  });

  it('rejects an unknown signed prekey identifier', () => {
    const code = thrownCode(() =>
      respondX3dh({ privateKeys: bob, initialHeader: { ...initialHeader, signedPrekeyId: 8 } }),
    );

    expect(code).toBe('UNKNOWN_SIGNED_PREKEY');
  });

  it('rejects an unknown one-time prekey identifier', () => {
    const code = thrownCode(() =>
      respondX3dh({ privateKeys: bob, initialHeader: { ...initialHeader, oneTimePrekeyId: 999 } }),
    );

    expect(code).toBe('UNKNOWN_ONE_TIME_PREKEY');
  });

  it('rejects a replayed header once the caller has deleted the one-time prekey', () => {
    const { usedOneTimePrekeyId } = respondX3dh({ privateKeys: bob, initialHeader });
    const afterDeletion: RecipientPrivateKeys = {
      ...bob,
      oneTimePrekeys: bob.oneTimePrekeys.filter(({ id }) => id !== usedOneTimePrekeyId),
    };

    const code = thrownCode(() => respondX3dh({ privateKeys: afterDeletion, initialHeader }));

    expect(code).toBe('UNKNOWN_ONE_TIME_PREKEY');
  });

  it.each([
    [
      'a 31-byte identity key',
      // The brand is bypassed on purpose: this is what an unchecked decoder could hand over.
      { ...initialHeader, identityKey: new Uint8Array(31) as typeof initialHeader.identityKey },
    ],
    [
      'a 33-byte ephemeral key',
      { ...initialHeader, ephemeralKey: new Uint8Array(33) as typeof initialHeader.ephemeralKey },
    ],
    ['a negative signed prekey identifier', { ...initialHeader, signedPrekeyId: -7 }],
    ['a non-integer one-time prekey identifier', { ...initialHeader, oneTimePrekeyId: Number.NaN }],
  ])('rejects a header with %s', (_name, header) => {
    expect(thrownCode(() => respondX3dh({ privateKeys: bob, initialHeader: header }))).toBe(
      'INVALID_INPUT',
    );
  });

  it.each([
    ['an identity key that is not a curve point', `02${'00'.repeat(31)}`],
    ['an identity key of order 2', `ec${'ff'.repeat(30)}7f`],
  ])('rejects a header with %s', (_name, identityKeyHex) => {
    const header = {
      ...initialHeader,
      identityKey: asEd25519PublicKey(hexToBytes(identityKeyHex)),
    };

    expect(thrownCode(() => respondX3dh({ privateKeys: bob, initialHeader: header }))).toBe(
      'INVALID_PUBLIC_KEY',
    );
  });

  it('rejects a header with a low-order ephemeral key', () => {
    const header = { ...initialHeader, ephemeralKey: asX25519PublicKey(new Uint8Array(32)) };

    expect(thrownCode(() => respondX3dh({ privateKeys: bob, initialHeader: header }))).toBe(
      'INVALID_PUBLIC_KEY',
    );
  });
});

describe('intermediary', () => {
  it('yields different associated data when another identity key is served', () => {
    const mallory = recipientKeys('mallory');
    const withBob = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, true),
    });
    const withMallory = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(toPublishedKeys(mallory), true),
    });
    const malloryView = respondX3dh({
      privateKeys: mallory,
      initialHeader: withMallory.initialHeader,
    });

    // Mallory's bundle is self-consistent, so the agreement succeeds with her...
    expect(malloryView.sharedSecret).toEqual(withMallory.sharedSecret);
    // ...and only the identity keys bound into AD reveal the substitution.
    expect(bytesToHex(withMallory.associatedData)).not.toBe(bytesToHex(withBob.associatedData));
  });

  it('gives Bob another key and other associated data when the initiator identity is swapped', () => {
    const mallory = generateEd25519KeyPair(deterministicRandom('mallory-identity'));
    const initiated = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, true),
    });

    const responded = respondX3dh({
      privateKeys: bob,
      initialHeader: { ...initiated.initialHeader, identityKey: mallory.publicKey },
    });

    expect(bytesToHex(responded.sharedSecret)).not.toBe(bytesToHex(initiated.sharedSecret));
    expect(bytesToHex(responded.associatedData)).not.toBe(bytesToHex(initiated.associatedData));
  });
});

describe('educational trace', () => {
  const ephemeralRandom = deterministicRandom('trace-ephemeral');
  const initiated = initiateX3dh({
    identityKeyPair: alice,
    bundle: bundleFrom(bobPublished, true),
    random: ephemeralRandom,
  });
  const responded = respondX3dh({ privateKeys: bob, initialHeader: initiated.initialHeader });

  it('lists the initiator steps in order, with DH4 only when a one-time prekey is used', () => {
    const withoutOneTime = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, false),
    });

    expect(initiated.trace.role).toBe('initiator');
    expect(initiated.trace.steps.map(({ kind }) => kind)).toEqual([
      'signature-verification',
      'dh1',
      'dh2',
      'dh3',
      'dh4',
      'concatenation',
      'hkdf-sk',
      'associated-data',
    ]);
    expect(withoutOneTime.trace.steps.map(({ kind }) => kind)).toEqual([
      'signature-verification',
      'dh1',
      'dh2',
      'dh3',
      'concatenation',
      'hkdf-sk',
      'associated-data',
    ]);
  });

  it('lists the recipient steps in order, without signature verification', () => {
    expect(responded.trace.role).toBe('recipient');
    expect(responded.trace.steps.map(({ kind }) => kind)).toEqual([
      'dh1',
      'dh2',
      'dh3',
      'dh4',
      'concatenation',
      'hkdf-sk',
      'associated-data',
    ]);
  });

  it('shows the same DH outputs, SK and AD on both sides', () => {
    for (const name of ['DH1', 'DH2', 'DH3', 'DH4', 'key-material', 'SK', 'AD'] as const) {
      expect(traceBytes(responded.trace, name)).toEqual(traceBytes(initiated.trace, name));
    }
    expect(traceBytes(initiated.trace, 'SK')).toEqual(initiated.sharedSecret);
    expect(traceBytes(initiated.trace, 'AD')).toEqual(initiated.associatedData);
  });

  it('flags private keys, DH outputs, key material and SK as secret, and nothing else', () => {
    const secretNames = [
      'IK_A.dh-private',
      'IK_B.dh-private',
      'SPK_B.private',
      'OPK_B.private',
      'EK_A.private',
      'DH1',
      'DH2',
      'DH3',
      'DH4',
      'key-material',
      'SK',
    ];
    const values = [...traceValues(initiated.trace), ...traceValues(responded.trace)];

    for (const value of values) {
      expect(`${value.name}:${String(value.secret)}`).toBe(
        `${value.name}:${String(secretNames.includes(value.name))}`,
      );
    }
    for (const name of secretNames) {
      expect(values.some((value) => value.name === name)).toBe(true);
    }
  });

  it('never exposes secret bytes in a value that is not flagged secret', () => {
    const ephemeralPrivateKey = deterministicRandom('trace-ephemeral')(32);
    const secrets = [
      alice.privateKey,
      ed25519PrivateKeyToX25519(alice.privateKey),
      ephemeralPrivateKey,
      bob.identityKeyPair.privateKey,
      ed25519PrivateKeyToX25519(bob.identityKeyPair.privateKey),
      bob.signedPrekey.keyPair.privateKey,
      ...bob.oneTimePrekeys.map(({ keyPair }) => keyPair.privateKey),
      initiated.sharedSecret,
      ...(['DH1', 'DH2', 'DH3', 'DH4'] as const).map(
        (name) => traceBytes(initiated.trace, name) ?? new Uint8Array(0),
      ),
    ].map(bytesToHex);
    const publicValues = [...traceValues(initiated.trace), ...traceValues(responded.trace)].filter(
      (value) => !value.secret,
    );

    expect(secrets.every((secret) => secret.length === 64)).toBe(true);
    expect(publicValues.length).toBeGreaterThan(0);
    for (const value of publicValues) {
      const hex = bytesToHex(value.bytes);
      for (const secret of secrets) {
        expect(hex).not.toContain(secret);
      }
    }
  });

  it('holds copies, so wiping a result does not alter the trace', () => {
    const { sharedSecret, trace } = initiateX3dh({
      identityKeyPair: alice,
      bundle: bundleFrom(bobPublished, false),
    });
    const before = bytesToHex(traceBytes(trace, 'SK') ?? new Uint8Array(0));

    sharedSecret.fill(0);

    expect(bytesToHex(traceBytes(trace, 'SK') ?? new Uint8Array(0))).toBe(before);
  });
});
