/**
 * Tests that every place where a public key chosen by someone else enters
 * the protocol refuses the keys of low order.
 *
 * Curve25519 has eight points of order 1, 2, 4 or 8. A Diffie-Hellman with
 * one of them gives the same all-zero secret whatever the private key: a
 * relay or a correspondent that slipped one in would know the "shared"
 * secret without holding any key. The lists below are the known encodings of
 * those points, in both forms the protocol receives: X25519 (Montgomery
 * u-coordinate) for prekeys, ephemeral keys and ratchet keys, Ed25519
 * (compressed Edwards point) for identity keys.
 *
 * Entry points covered: the Diffie-Hellman primitive, X3DH on the
 * initiator's side (identity key, signed prekey and one-time prekey of the
 * bundle) and on the recipient's side (identity key and ephemeral key of the
 * initial header), and the Double Ratchet (peer ratchet key at
 * initialization and in a message header, which is where a DH ratchet step
 * starts).
 *
 * The curve library is used directly in two places, as a control: to show
 * that a forged signature would pass a laxer verification, so the refusal
 * observed is the protocol's own strictness.
 */
// @vitest-environment node
import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';

import { decrypt, initInitiator } from './double-ratchet/index.ts';
import {
  ASSOCIATED_DATA,
  createSession,
  deterministicRandom as ratchetRandom,
  errorCodeOf,
  receive,
  send,
} from './double-ratchet/test-helpers.ts';
import {
  asEd25519PublicKey,
  asX25519PublicKey,
  concatBytes,
  ed25519Sign,
  ed25519Verify,
  generateEd25519KeyPair,
  generateX25519KeyPair,
  hexToBytes,
  PrimitiveError,
  x25519DiffieHellman,
} from './primitives/index.ts';
import {
  encodePublicKey,
  generateRecipientKeys,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
  type PrekeyBundle,
} from './x3dh/index.ts';
import { bundleFrom, deterministicRandom, thrownCode } from './x3dh/test-support.ts';

/** Mask of the top bit of the last byte of a 32-byte little-endian value. */
const TOP_BIT = 0x80;

/**
 * The seven encodings of a low-order point as an X25519 public key, in
 * hexadecimal: the list published with Curve25519
 * (https://cr.yp.to/ecdh.html#validate), which is also the one libsodium
 * refuses. The last three are values at or above the field prime, which
 * RFC 7748 has implementations reduce to the first three points.
 */
const LOW_ORDER_X25519_POINTS: readonly (readonly [name: string, hex: string])[] = [
  ['u = 0 (order 4)', '00'.repeat(32)],
  ['u = 1 (order 1)', `01${'00'.repeat(31)}`],
  [
    'the first point of order 8',
    'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  ],
  [
    'the second point of order 8',
    '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  ],
  ['u = p - 1 (order 2)', `ec${'ff'.repeat(30)}7f`],
  ['u = p, which reduces to 0', `ed${'ff'.repeat(30)}7f`],
  ['u = p + 1, which reduces to 1', `ee${'ff'.repeat(30)}7f`],
];

/**
 * Every X25519 public key that decodes to a low-order point: each encoding
 * above, as it is and with the top bit set. RFC 7748 §5 ignores that bit, so
 * both forms are the same point and both must be refused.
 */
const LOW_ORDER_X25519_KEYS = LOW_ORDER_X25519_POINTS.flatMap(([name, hex]) => {
  const withTopBit = hexToBytes(hex);
  withTopBit[31] = (withTopBit[31] ?? 0) | TOP_BIT;
  return [
    { name, key: asX25519PublicKey(hexToBytes(hex)) },
    { name: `${name}, top bit set`, key: asX25519PublicKey(withTopBit) },
  ];
});

/**
 * Encodings of a low-order point as an Ed25519 public key, in hexadecimal:
 * the eight points in canonical form, then six non-canonical encodings of
 * the same points (a sign bit on a point whose x is 0, or a y at or above
 * the field prime) that a lax decoder accepts.
 */
const LOW_ORDER_ED25519_KEYS = (
  [
    ['the neutral element (order 1)', `01${'00'.repeat(31)}`],
    ['the point of order 2', `ec${'ff'.repeat(30)}7f`],
    ['a point of order 4', '00'.repeat(32)],
    ['the other point of order 4', `${'00'.repeat(31)}80`],
    ['a point of order 8', '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05'],
    [
      'a second point of order 8',
      '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
    ],
    [
      'a third point of order 8',
      'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
    ],
    [
      'a fourth point of order 8',
      'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
    ],
    ['the neutral element with the sign bit set', `01${'00'.repeat(30)}80`],
    ['the point of order 2 with the sign bit set', `ec${'ff'.repeat(31)}`],
    ['the neutral element as y = p + 1', `ee${'ff'.repeat(30)}7f`],
    ['the neutral element as y = p + 1 with the sign bit set', `ee${'ff'.repeat(31)}`],
    ['a point of order 4 as y = p', `ed${'ff'.repeat(30)}7f`],
    ['the other point of order 4 as y = p', `ed${'ff'.repeat(31)}`],
  ] as const
).map(([name, hex]) => ({ name, key: asEd25519PublicKey(hexToBytes(hex)) }));

/**
 * A signature that verifies for any message under any low-order public key
 * when the verification is the lax one (cofactored, ZIP-215): `R` is the
 * neutral element and `S` is zero, so both sides of the equation vanish.
 */
const FORGED_SIGNATURE = concatBytes(hexToBytes(`01${'00'.repeat(31)}`), new Uint8Array(32));

const alice = generateEd25519KeyPair(deterministicRandom('alice'));
const bob = generateRecipientKeys({
  signedPrekeyId: 7,
  firstOneTimePrekeyId: 100,
  oneTimePrekeyCount: 1,
  random: deterministicRandom('bob'),
});
const bobBundle = bundleFrom(toPublishedKeys(bob), true);

/**
 * Runs the initiator on a bundle.
 *
 * @param bundle - Bundle to open a conversation with.
 * @returns The `X3dhError` code (or `undefined`) and how many times
 *   randomness was drawn, which tells whether an ephemeral key was made.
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

describe('the lists of low-order keys', () => {
  it('hold fourteen distinct encodings each', () => {
    for (const keys of [LOW_ORDER_X25519_KEYS, LOW_ORDER_ED25519_KEYS]) {
      expect(new Set(keys.map(({ key }) => key.join(','))).size).toBe(14);
      expect(keys.every(({ key }) => key.length === 32)).toBe(true);
    }
  });
});

describe('X25519 Diffie-Hellman', () => {
  it.each(LOW_ORDER_X25519_KEYS)(
    'refuses $name rather than return an all-zero secret, whatever the private key',
    ({ key }) => {
      const privateKeys = [
        generateX25519KeyPair(deterministicRandom('first')).privateKey,
        generateX25519KeyPair(deterministicRandom('second')).privateKey,
        generateX25519KeyPair().privateKey,
      ];

      for (const privateKey of privateKeys) {
        let outcome: unknown;
        try {
          outcome = x25519DiffieHellman(privateKey, key);
        } catch (error) {
          outcome = error;
        }

        // No secret comes out, not even the all-zero one.
        expect(outcome).toBeInstanceOf(PrimitiveError);
        expect(outcome).toMatchObject({ code: 'WEAK_PUBLIC_KEY' });
      }
    },
  );

  it('still accepts an ordinary key, with a secret that is not all zeros', () => {
    const { privateKey } = generateX25519KeyPair(deterministicRandom('first'));
    const { publicKey } = generateX25519KeyPair(deterministicRandom('second'));

    const secret = x25519DiffieHellman(privateKey, publicKey);

    expect(secret).toHaveLength(32);
    expect(secret.some((byte) => byte !== 0)).toBe(true);
  });
});

describe('X3DH, initiator: keys of the bundle', () => {
  const mallory = generateEd25519KeyPair(deterministicRandom('mallory'));

  it.each(LOW_ORDER_X25519_KEYS)(
    'refuses a signed prekey that is $name, even duly signed by its owner',
    ({ key }) => {
      // Whoever owns the identity key can sign any prekey, a worthless one too.
      const signature = ed25519Sign(mallory.privateKey, encodePublicKey(key));
      expect(ed25519Verify(mallory.publicKey, encodePublicKey(key), signature)).toBe(true);

      const outcome = initiateWith({
        identityKey: mallory.publicKey,
        signedPrekey: { id: 1, publicKey: key, signature },
        oneTimePrekey: null,
      });

      expect(outcome.code).toBe('INVALID_PUBLIC_KEY');
    },
  );

  it.each(LOW_ORDER_X25519_KEYS)('refuses a one-time prekey that is $name', ({ key }) => {
    const outcome = initiateWith({ ...bobBundle, oneTimePrekey: { id: 100, publicKey: key } });

    expect(outcome.code).toBe('INVALID_PUBLIC_KEY');
  });

  it.each(LOW_ORDER_ED25519_KEYS)(
    'refuses an identity key that is $name, with a signature a lax verification accepts',
    ({ key }) => {
      const signedPrekey = bobBundle.signedPrekey.publicKey;
      // Control: the forgery is a real one for a verifier that is not strict.
      expect(
        ed25519.verify(FORGED_SIGNATURE, encodePublicKey(signedPrekey), key, { zip215: true }),
      ).toBe(true);

      const outcome = initiateWith({
        identityKey: key,
        signedPrekey: { id: 7, publicKey: signedPrekey, signature: FORGED_SIGNATURE },
        oneTimePrekey: null,
      });

      // Stopped at the signature: no ephemeral key, no Diffie-Hellman.
      expect(outcome).toEqual({ code: 'INVALID_PREKEY_SIGNATURE', draws: 0 });
    },
  );
});

describe('X3DH, recipient: keys of the initial header', () => {
  const { initialHeader } = initiateX3dh({ identityKeyPair: alice, bundle: bobBundle });
  const withoutOneTimePrekey = initiateX3dh({
    identityKeyPair: alice,
    bundle: { ...bobBundle, oneTimePrekey: null },
  }).initialHeader;

  it('accepts the genuine headers the cases below are derived from', () => {
    expect(thrownCode(() => respondX3dh({ privateKeys: bob, initialHeader }))).toBeUndefined();
    expect(
      thrownCode(() => respondX3dh({ privateKeys: bob, initialHeader: withoutOneTimePrekey })),
    ).toBeUndefined();
  });

  it.each(LOW_ORDER_X25519_KEYS)(
    'refuses an ephemeral key that is $name, with or without a one-time prekey',
    ({ key }) => {
      for (const header of [initialHeader, withoutOneTimePrekey]) {
        const code = thrownCode(() =>
          respondX3dh({ privateKeys: bob, initialHeader: { ...header, ephemeralKey: key } }),
        );

        expect(code).toBe('INVALID_PUBLIC_KEY');
      }
    },
  );

  it.each(LOW_ORDER_ED25519_KEYS)('refuses an identity key that is $name', ({ key }) => {
    const code = thrownCode(() =>
      respondX3dh({ privateKeys: bob, initialHeader: { ...initialHeader, identityKey: key } }),
    );

    expect(code).toBe('INVALID_PUBLIC_KEY');
  });
});

describe('Double Ratchet: peer ratchet keys', () => {
  it.each(LOW_ORDER_X25519_KEYS)(
    'refuses to start a session with a peer ratchet key that is $name',
    ({ key }) => {
      const { sharedKey } = createSession();

      expect(errorCodeOf(() => initInitiator(sharedKey, key, ratchetRandom('initiator')))).toBe(
        'INVALID_RATCHET_KEY',
      );
    },
  );

  it.each(LOW_ORDER_X25519_KEYS)(
    'refuses a DH ratchet step towards $name, and the session still takes the genuine message',
    ({ key }) => {
      const { alice: sender, bob: receiver } = createSession();
      // One round trip first, so the forged header asks for a ratchet step
      // on an established session, not for its very first one.
      receive(receiver, send(sender, 'a0').message);
      receive(sender, send(receiver, 'b0').message);
      const genuine = send(sender, 'a1');

      const code = errorCodeOf(() =>
        decrypt(
          receiver.state,
          { ...genuine.message, header: { ...genuine.message.header, dhPublicKey: key } },
          ASSOCIATED_DATA,
          receiver.random,
        ),
      );

      expect(code).toBe('INVALID_HEADER');
      expect(receive(receiver, genuine.message).text).toBe('a1');
    },
  );
});
