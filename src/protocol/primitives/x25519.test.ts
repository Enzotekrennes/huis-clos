/**
 * Tests of X25519 against the RFC 7748 vectors, plus key generation, public
 * key derivation and the rejection of low-order peer keys.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  asX25519PrivateKey,
  asX25519PublicKey,
  bytesToHex,
  generateX25519KeyPair,
  hexToBytes,
  PrimitiveError,
  x25519DiffieHellman,
  x25519PublicKeyFromPrivate,
} from './index.ts';

/**
 * Builds a random source that always returns the given bytes.
 *
 * @param hex - Bytes to return, as hexadecimal.
 * @returns A deterministic source for tests.
 */
function fixedRandom(hex: string): () => Uint8Array {
  return () => hexToBytes(hex);
}

/**
 * Runs a function and returns the code of the `PrimitiveError` it throws.
 *
 * @param action - Function expected to throw.
 * @returns The error code, or `undefined` when nothing or something else is thrown.
 */
function thrownCode(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof PrimitiveError ? error.code : undefined;
  }
  return undefined;
}

// RFC 7748 §5.2, "Test Vectors", X25519 (https://www.rfc-editor.org/rfc/rfc7748#section-5.2).
const RFC7748_FUNCTION_VECTORS = [
  {
    scalar: 'a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4',
    u: 'e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c',
    output: 'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552',
  },
  {
    scalar: '4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d',
    u: 'e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493',
    output: '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957',
  },
];

// RFC 7748 §6.1, "Curve25519", Diffie-Hellman test vector
// (https://www.rfc-editor.org/rfc/rfc7748#section-6.1).
const RFC7748_DH_VECTOR = {
  alicePrivate: '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
  alicePublic: '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
  bobPrivate: '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
  bobPublic: 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f',
  sharedSecret: '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742',
};

describe('x25519DiffieHellman', () => {
  it.each(RFC7748_FUNCTION_VECTORS)(
    'matches RFC 7748 §5.2 for scalar $scalar',
    ({ scalar, u, output }) => {
      const result = x25519DiffieHellman(
        asX25519PrivateKey(hexToBytes(scalar)),
        asX25519PublicKey(hexToBytes(u)),
      );

      expect(bytesToHex(result)).toBe(output);
    },
  );

  it('gives both parties the shared secret of RFC 7748 §6.1', () => {
    const alice = generateX25519KeyPair(fixedRandom(RFC7748_DH_VECTOR.alicePrivate));
    const bob = generateX25519KeyPair(fixedRandom(RFC7748_DH_VECTOR.bobPrivate));

    expect(bytesToHex(alice.publicKey)).toBe(RFC7748_DH_VECTOR.alicePublic);
    expect(bytesToHex(bob.publicKey)).toBe(RFC7748_DH_VECTOR.bobPublic);
    expect(bytesToHex(x25519DiffieHellman(alice.privateKey, bob.publicKey))).toBe(
      RFC7748_DH_VECTOR.sharedSecret,
    );
    expect(bytesToHex(x25519DiffieHellman(bob.privateKey, alice.publicKey))).toBe(
      RFC7748_DH_VECTOR.sharedSecret,
    );
  });

  it.each([
    ['the all-zero point', '00'.repeat(32)],
    ['the point of order 1', `01${'00'.repeat(31)}`],
  ])('rejects %s, which would give an all-zero secret', (_name, lowOrderPoint) => {
    const { privateKey } = generateX25519KeyPair();

    const code = thrownCode(() =>
      x25519DiffieHellman(privateKey, asX25519PublicKey(hexToBytes(lowOrderPoint))),
    );

    expect(code).toBe('WEAK_PUBLIC_KEY');
  });
});

describe('generateX25519KeyPair', () => {
  it('draws a different key pair on each call with the system source', () => {
    const first = generateX25519KeyPair();
    const second = generateX25519KeyPair();

    expect(first.privateKey).toHaveLength(32);
    expect(first.publicKey).toHaveLength(32);
    expect(bytesToHex(first.privateKey)).not.toBe(bytesToHex(second.privateKey));
  });

  it('is deterministic with an injected source', () => {
    const first = generateX25519KeyPair(fixedRandom(RFC7748_DH_VECTOR.alicePrivate));
    const second = generateX25519KeyPair(fixedRandom(RFC7748_DH_VECTOR.alicePrivate));

    expect(bytesToHex(first.privateKey)).toBe(RFC7748_DH_VECTOR.alicePrivate);
    expect(bytesToHex(second.publicKey)).toBe(bytesToHex(first.publicKey));
  });

  it('rejects a source that returns the wrong number of bytes', () => {
    expect(thrownCode(() => generateX25519KeyPair(() => new Uint8Array(16)))).toBe(
      'INVALID_LENGTH',
    );
  });
});

describe('x25519PublicKeyFromPrivate', () => {
  it.each([
    ['Alice', RFC7748_DH_VECTOR.alicePrivate, RFC7748_DH_VECTOR.alicePublic],
    ['Bob', RFC7748_DH_VECTOR.bobPrivate, RFC7748_DH_VECTOR.bobPublic],
  ])('gives the public key of %s in RFC 7748 §6.1', (_name, privateKey, publicKey) => {
    const derived = x25519PublicKeyFromPrivate(asX25519PrivateKey(hexToBytes(privateKey)));

    expect(bytesToHex(derived)).toBe(publicKey);
  });

  it('agrees with key generation on a random key pair', () => {
    const { privateKey, publicKey } = generateX25519KeyPair();

    expect(bytesToHex(x25519PublicKeyFromPrivate(privateKey))).toBe(bytesToHex(publicKey));
  });

  it('rejects a private key that is not 32 bytes', () => {
    // The brand is compile-time only: a short key can still arrive at run time.
    const shortKey = new Uint8Array(31) as Parameters<typeof x25519PublicKeyFromPrivate>[0];

    expect(thrownCode(() => x25519PublicKeyFromPrivate(shortKey))).toBe('INVALID_LENGTH');
  });
});

describe('X25519 key constructors', () => {
  it('reject keys that are not 32 bytes', () => {
    expect(thrownCode(() => asX25519PrivateKey(new Uint8Array(31)))).toBe('INVALID_LENGTH');
    expect(thrownCode(() => asX25519PublicKey(new Uint8Array(33)))).toBe('INVALID_LENGTH');
  });
});
