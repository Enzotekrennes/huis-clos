/**
 * Tests of Ed25519 against the RFC 8032 vectors, of signature rejection, and
 * of the Ed25519 to X25519 key conversion.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  asEd25519PrivateKey,
  asEd25519PublicKey,
  bytesToHex,
  ed25519PrivateKeyToX25519,
  ed25519PublicKeyFromPrivate,
  ed25519PublicKeyToX25519,
  ed25519Sign,
  ed25519Verify,
  generateEd25519KeyPair,
  generateX25519KeyPair,
  hexToBytes,
  PrimitiveError,
  x25519DiffieHellman,
} from './index.ts';

// RFC 8032 §7.1, "Test Vectors for Ed25519": TEST 1, TEST 2, TEST 3 and
// TEST SHA(abc) (https://www.rfc-editor.org/rfc/rfc8032#section-7.1).
const RFC8032_VECTORS = [
  {
    name: 'TEST 1',
    secretKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature:
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155' +
      '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    name: 'TEST 2',
    secretKey: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
    publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature:
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da' +
      '085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    name: 'TEST 3',
    secretKey: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
    publicKey: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature:
      '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac' +
      '18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
  {
    name: 'TEST SHA(abc)',
    secretKey: '833fe62409237b9d62ec77587520911e9a759cec1d19755b7da901b96dca3d42',
    publicKey: 'ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf',
    message:
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a' +
      '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    signature:
      'dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b589' +
      '09351fc9ac90b3ecfdfbc7c66431e0303dca179c138ac17ad9bef1177331a704',
  },
];

/**
 * Returns a copy of the bytes with the lowest bit of one byte inverted.
 *
 * @param bytes - Original value, left untouched.
 * @param index - Position of the byte to alter.
 * @returns The altered copy.
 */
function flipBit(bytes: Uint8Array, index: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 1;
  return copy;
}

describe('Ed25519 against RFC 8032 §7.1', () => {
  it.each(RFC8032_VECTORS)('$name: derives the public key', ({ secretKey, publicKey }) => {
    const keyPair = generateEd25519KeyPair(() => hexToBytes(secretKey));

    expect(bytesToHex(keyPair.privateKey)).toBe(secretKey);
    expect(bytesToHex(keyPair.publicKey)).toBe(publicKey);
  });

  it.each(RFC8032_VECTORS)(
    '$name: recomputes the public key from the private key',
    ({ secretKey, publicKey }) => {
      const derived = ed25519PublicKeyFromPrivate(asEd25519PrivateKey(hexToBytes(secretKey)));

      expect(bytesToHex(derived)).toBe(publicKey);
    },
  );

  it.each(RFC8032_VECTORS)('$name: produces the signature', ({ secretKey, message, signature }) => {
    const produced = ed25519Sign(asEd25519PrivateKey(hexToBytes(secretKey)), hexToBytes(message));

    expect(bytesToHex(produced)).toBe(signature);
  });

  it.each(RFC8032_VECTORS)('$name: accepts the signature', ({ publicKey, message, signature }) => {
    const valid = ed25519Verify(
      asEd25519PublicKey(hexToBytes(publicKey)),
      hexToBytes(message),
      hexToBytes(signature),
    );

    expect(valid).toBe(true);
  });
});

describe('ed25519Verify', () => {
  const message = hexToBytes('af82');
  const signer = generateEd25519KeyPair();
  const signature = ed25519Sign(signer.privateKey, message);

  it('accepts a signature made with a generated key pair', () => {
    expect(signature).toHaveLength(64);
    expect(ed25519Verify(signer.publicKey, message, signature)).toBe(true);
  });

  it('rejects an altered message', () => {
    expect(ed25519Verify(signer.publicKey, flipBit(message, 0), signature)).toBe(false);
  });

  it('rejects an altered signature', () => {
    expect(ed25519Verify(signer.publicKey, message, flipBit(signature, 0))).toBe(false);
    expect(ed25519Verify(signer.publicKey, message, flipBit(signature, 63))).toBe(false);
  });

  it('rejects the signature of another key', () => {
    const other = generateEd25519KeyPair();

    expect(ed25519Verify(other.publicKey, message, signature)).toBe(false);
  });

  it('returns false instead of throwing on a signature of the wrong size', () => {
    expect(ed25519Verify(signer.publicKey, message, signature.subarray(0, 63))).toBe(false);
    expect(ed25519Verify(signer.publicKey, message, new Uint8Array(0))).toBe(false);
  });

  it('returns false instead of throwing on a public key that is not a curve point', () => {
    const notAPoint = asEd25519PublicKey(hexToBytes(`02${'00'.repeat(31)}`));

    expect(ed25519Verify(notAPoint, message, signature)).toBe(false);
  });
});

describe('Ed25519 to X25519 conversion', () => {
  it('lets a converted identity key agree with an X25519 key, from both sides', () => {
    for (let round = 0; round < 8; round += 1) {
      const identity = generateEd25519KeyPair();
      const ephemeral = generateX25519KeyPair();

      const fromIdentity = x25519DiffieHellman(
        ed25519PrivateKeyToX25519(identity.privateKey),
        ephemeral.publicKey,
      );
      const fromEphemeral = x25519DiffieHellman(
        ephemeral.privateKey,
        ed25519PublicKeyToX25519(identity.publicKey),
      );

      expect(bytesToHex(fromIdentity)).toBe(bytesToHex(fromEphemeral));
    }
  });

  it('lets two converted identity keys agree with each other', () => {
    const alice = generateEd25519KeyPair();
    const bob = generateEd25519KeyPair();

    const aliceSide = x25519DiffieHellman(
      ed25519PrivateKeyToX25519(alice.privateKey),
      ed25519PublicKeyToX25519(bob.publicKey),
    );
    const bobSide = x25519DiffieHellman(
      ed25519PrivateKeyToX25519(bob.privateKey),
      ed25519PublicKeyToX25519(alice.publicKey),
    );

    expect(bytesToHex(aliceSide)).toBe(bytesToHex(bobSide));
  });

  it('rejects a public key that is not a curve point', () => {
    const notAPoint = asEd25519PublicKey(hexToBytes(`02${'00'.repeat(31)}`));

    expect(() => ed25519PublicKeyToX25519(notAPoint)).toThrow(PrimitiveError);
    expect(() => ed25519PublicKeyToX25519(notAPoint)).toThrow(
      expect.objectContaining({ code: 'INVALID_PUBLIC_KEY' }),
    );
  });
});
