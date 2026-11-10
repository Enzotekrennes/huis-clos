/**
 * Tests of the binary header encoding: fixed layout, round trip and strict
 * rejection of malformed input.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { asX25519PublicKey, bytesToHex, hexToBytes } from '../primitives/index.ts';

import {
  decodeHeader,
  encodeHeader,
  HEADER_LENGTH,
  MAX_MESSAGE_NUMBER,
  type MessageHeader,
} from './index.ts';
import { errorCodeOf } from './test-helpers.ts';

const KEY_HEX = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

const header: MessageHeader = {
  dhPublicKey: asX25519PublicKey(hexToBytes(KEY_HEX)),
  previousChainLength: 0x01020304,
  messageNumber: 7,
};

describe('encodeHeader', () => {
  it('lays out the key, then PN and N as big-endian 32-bit integers', () => {
    const encoded = encodeHeader(header);

    expect(encoded).toHaveLength(HEADER_LENGTH);
    expect(HEADER_LENGTH).toBe(40);
    expect(bytesToHex(encoded)).toBe(`${KEY_HEX}0102030400000007`);
  });

  it('is deterministic', () => {
    expect(encodeHeader(header)).toEqual(encodeHeader({ ...header }));
  });

  it('accepts the largest counters', () => {
    const encoded = encodeHeader({
      ...header,
      previousChainLength: MAX_MESSAGE_NUMBER,
      messageNumber: MAX_MESSAGE_NUMBER,
    });

    expect(bytesToHex(encoded.slice(32))).toBe('ffffffffffffffff');
  });

  it.each([
    ['a negative message number', { messageNumber: -1 }],
    ['a fractional message number', { messageNumber: 1.5 }],
    ['a message number above 32 bits', { messageNumber: MAX_MESSAGE_NUMBER + 1 }],
    ['a NaN previous chain length', { previousChainLength: Number.NaN }],
    ['a negative previous chain length', { previousChainLength: -3 }],
  ])('rejects %s', (_label, override) => {
    expect(errorCodeOf(() => encodeHeader({ ...header, ...override }))).toBe('INVALID_HEADER');
  });

  it('rejects a ratchet key of the wrong size', () => {
    // The brand is compile-time only; a short key can still reach the encoder at run time.
    const shortKey = header.dhPublicKey.slice(0, 31) as typeof header.dhPublicKey;

    expect(errorCodeOf(() => encodeHeader({ ...header, dhPublicKey: shortKey }))).toBe(
      'INVALID_HEADER',
    );
  });
});

describe('decodeHeader', () => {
  it('returns the encoded header', () => {
    expect(decodeHeader(encodeHeader(header))).toEqual(header);
  });

  it('reads a header located inside a larger buffer', () => {
    const envelope = new Uint8Array(HEADER_LENGTH + 10);
    envelope.set(encodeHeader(header), 5);

    expect(decodeHeader(envelope.subarray(5, 5 + HEADER_LENGTH))).toEqual(header);
  });

  it('copies the key out of the input', () => {
    const encoded = encodeHeader(header);
    const decoded = decodeHeader(encoded);
    encoded.fill(0xff);

    expect(bytesToHex(decoded.dhPublicKey)).toBe(KEY_HEX);
  });

  it.each([0, 39, 41])('rejects an input of %i bytes', (length) => {
    expect(errorCodeOf(() => decodeHeader(new Uint8Array(length)))).toBe('INVALID_HEADER');
  });
});
