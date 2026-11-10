/**
 * Tests of the byte helpers, the branded constructors, the typed error and the
 * default random source.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  asEd25519PrivateKey,
  asEd25519PublicKey,
  asSharedSecret,
  asSymmetricKey,
  concatBytes,
  constantTimeEqual,
  PrimitiveError,
  systemRandomSource,
} from './index.ts';

describe('constantTimeEqual', () => {
  it('accepts identical content in distinct arrays', () => {
    expect(constantTimeEqual(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3))).toBe(true);
    expect(constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });

  it('rejects a difference in the first, middle or last byte', () => {
    const reference = Uint8Array.of(1, 2, 3);

    expect(constantTimeEqual(reference, Uint8Array.of(9, 2, 3))).toBe(false);
    expect(constantTimeEqual(reference, Uint8Array.of(1, 9, 3))).toBe(false);
    expect(constantTimeEqual(reference, Uint8Array.of(1, 2, 9))).toBe(false);
  });

  it('rejects different lengths, including a shared prefix', () => {
    expect(constantTimeEqual(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2))).toBe(false);
    expect(constantTimeEqual(new Uint8Array(0), Uint8Array.of(0))).toBe(false);
  });
});

describe('concatBytes', () => {
  it('joins parts in order without modifying them', () => {
    const first = Uint8Array.of(1, 2);
    const second = Uint8Array.of(3);

    expect(concatBytes(first, new Uint8Array(0), second)).toEqual(Uint8Array.of(1, 2, 3));
    expect(first).toEqual(Uint8Array.of(1, 2));
  });

  it('returns an empty array without parts', () => {
    expect(concatBytes()).toEqual(new Uint8Array(0));
  });
});

describe('branded constructors', () => {
  it('return the same 32 bytes, unchanged', () => {
    const bytes = new Uint8Array(32).fill(5);

    expect(asSymmetricKey(bytes)).toBe(bytes);
    expect(asSharedSecret(bytes)).toBe(bytes);
    expect(asEd25519PrivateKey(bytes)).toBe(bytes);
    expect(asEd25519PublicKey(bytes)).toBe(bytes);
  });

  it.each([
    ['asSymmetricKey', asSymmetricKey],
    ['asSharedSecret', asSharedSecret],
    ['asEd25519PrivateKey', asEd25519PrivateKey],
    ['asEd25519PublicKey', asEd25519PublicKey],
  ])('%s rejects sizes other than 32 bytes with an actionable error', (_name, constructor) => {
    for (const length of [0, 31, 33, 64]) {
      let thrown: unknown;
      try {
        constructor(new Uint8Array(length));
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(PrimitiveError);
      expect(thrown).toMatchObject({ code: 'INVALID_LENGTH', name: 'PrimitiveError' });
      expect((thrown as PrimitiveError).message).toContain(`got ${String(length)}`);
    }
  });
});

describe('systemRandomSource', () => {
  it('returns the requested number of bytes, different on each call', () => {
    const first = systemRandomSource(32);
    const second = systemRandomSource(32);

    expect(first).toHaveLength(32);
    expect(systemRandomSource(24)).toHaveLength(24);
    expect(constantTimeEqual(first, second)).toBe(false);
  });
});
