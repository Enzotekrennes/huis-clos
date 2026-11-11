/**
 * Tests of the two wire formats of the conversation engine: the envelope
 * payload (deterministic encoding, strict decoding, size under the relay's
 * frame limit) and the encrypted plaintext (text and sending time).
 */
import { describe, expect, it } from 'vitest';

import { HEADER_LENGTH, type RatchetMessage } from '../../protocol/double-ratchet/index.ts';
import {
  AEAD_TAG_LENGTH,
  asEd25519PublicKey,
  asX25519PublicKey,
  base64UrlToBytes,
  bytesToBase64Url,
} from '../../protocol/primitives/index.ts';
import type { InitialHeader } from '../../protocol/x3dh/index.ts';
import { envelopeSendFrameSchema } from '../../shared/frames.ts';
import { MAX_FRAME_BYTES, MAX_PREKEY_ID } from '../../shared/limits.ts';
import { MAX_MESSAGE_TIMESTAMP_MS } from '../keystore/index.ts';
import {
  INITIAL_HEADER_LENGTH,
  MAX_MESSAGE_TEXT_BYTES,
  MAX_PAYLOAD_LENGTH,
  PLAINTEXT_PREFIX_LENGTH,
} from './constants.ts';
import {
  decodeInitialHeader,
  decodePayload,
  encodeInitialHeader,
  encodePayload,
} from './payload.ts';
import { decodePlaintext, encodePlaintext } from './plaintext.ts';
import { plaintextBytes } from './testing/scripted-peer.ts';

/**
 * Builds a byte string filled with one value.
 *
 * @param byteLength - Size in bytes.
 * @param fill - Value of every byte.
 * @returns The byte string.
 */
function filled(byteLength: number, fill: number): Uint8Array {
  return new Uint8Array(byteLength).fill(fill);
}

/** An initial header that used a one-time prekey. */
const INITIAL_HEADER: InitialHeader = {
  identityKey: asEd25519PublicKey(filled(32, 1)),
  ephemeralKey: asX25519PublicKey(filled(32, 2)),
  signedPrekeyId: 7,
  oneTimePrekeyId: MAX_PREKEY_ID,
};

/**
 * Builds a ratchet message with a ciphertext of a given size.
 *
 * @param ciphertextLength - Size of the ciphertext, tag included.
 * @returns The message.
 */
function ratchetMessage(ciphertextLength = 40): RatchetMessage {
  return {
    header: {
      dhPublicKey: asX25519PublicKey(filled(32, 3)),
      previousChainLength: 4,
      messageNumber: 5,
    },
    ciphertext: filled(ciphertextLength, 6),
  };
}

/**
 * Re-encodes a payload after changing its bytes.
 *
 * @param payload - Valid payload.
 * @param change - Edits the decoded bytes and returns the bytes to encode.
 * @returns The altered payload.
 */
function alter(payload: string, change: (bytes: Uint8Array) => Uint8Array): string {
  return bytesToBase64Url(change(base64UrlToBytes(payload)));
}

describe('envelope payload', () => {
  it('round-trips a normal message', () => {
    const message = ratchetMessage();

    expect(decodePayload(encodePayload({ kind: 'normal', message }))).toEqual({
      kind: 'normal',
      message,
    });
  });

  it('round-trips an initial message, with and without a one-time prekey', () => {
    const message = ratchetMessage();
    for (const initialHeader of [INITIAL_HEADER, { ...INITIAL_HEADER, oneTimePrekeyId: null }]) {
      expect(decodePayload(encodePayload({ kind: 'initial', initialHeader, message }))).toEqual({
        kind: 'initial',
        initialHeader,
        message,
      });
    }
  });

  it('is deterministic and laid out as documented', () => {
    const payload = { kind: 'initial', initialHeader: INITIAL_HEADER, message: ratchetMessage() };
    const first = encodePayload({ ...payload, kind: 'initial' });
    const bytes = base64UrlToBytes(first);

    expect(encodePayload({ ...payload, kind: 'initial' })).toBe(first);
    expect(bytes.length).toBe(2 + INITIAL_HEADER_LENGTH + HEADER_LENGTH + 40);
    expect([...bytes.subarray(0, 2)]).toEqual([1, 1]);
    expect(bytes.subarray(2, 2 + INITIAL_HEADER_LENGTH)).toEqual(
      encodeInitialHeader(INITIAL_HEADER),
    );
  });

  it('keeps the largest message under the frame limit of the relay', () => {
    const plaintext = encodePlaintext({ sentAt: 1, text: 'é'.repeat(MAX_MESSAGE_TEXT_BYTES / 2) });
    const payload = encodePayload({
      kind: 'initial',
      initialHeader: INITIAL_HEADER,
      message: ratchetMessage(plaintext.length + AEAD_TAG_LENGTH),
    });
    const frame = JSON.stringify({
      type: 'envelope.send',
      recipient: 'x'.repeat(24),
      payload,
      clientId: 'x'.repeat(64),
    });

    expect(payload.length).toBe(MAX_PAYLOAD_LENGTH);
    expect(new TextEncoder().encode(frame).length).toBeLessThan(MAX_FRAME_BYTES);
    expect(envelopeSendFrameSchema.safeParse(JSON.parse(frame)).success).toBe(true);
    expect(decodePayload(payload).message.ciphertext).toHaveLength(
      plaintext.length + AEAD_TAG_LENGTH,
    );
  });

  it.each([
    ['text that is not base64url', 'not base64url!'],
    ['a non-canonical encoding', 'AQJ'],
    ['an empty payload', ''],
    ['a payload longer than the limit', 'A'.repeat(MAX_PAYLOAD_LENGTH + 1)],
  ])('rejects %s', (_label, text) => {
    expect(() => decodePayload(text)).toThrow(expect.objectContaining({ code: 'INVALID_PAYLOAD' }));
  });

  it('rejects an unknown version, an unknown type and a truncated payload', () => {
    const normal = encodePayload({ kind: 'normal', message: ratchetMessage(AEAD_TAG_LENGTH) });
    const initial = encodePayload({
      kind: 'initial',
      initialHeader: INITIAL_HEADER,
      message: ratchetMessage(AEAD_TAG_LENGTH),
    });
    const altered = [
      alter(normal, (bytes) => bytes.fill(2, 0, 1)),
      alter(normal, (bytes) => bytes.fill(3, 1, 2)),
      alter(normal, (bytes) => bytes.subarray(0, bytes.length - 1)),
      alter(initial, (bytes) => bytes.subarray(0, bytes.length - 1)),
      // A normal message relabelled as initial is too short for both headers.
      alter(normal, (bytes) => bytes.fill(1, 1, 2)),
    ];

    for (const payload of altered) {
      expect(() => decodePayload(payload)).toThrow(
        expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
      );
    }
  });

  it('rejects an initial header whose one-time prekey fields disagree', () => {
    const encoded = encodeInitialHeader({ ...INITIAL_HEADER, oneTimePrekeyId: 9 });
    const flagOffset = INITIAL_HEADER_LENGTH - 5;

    expect(decodeInitialHeader(encoded).oneTimePrekeyId).toBe(9);
    expect(() => decodeInitialHeader(encoded.with(flagOffset, 0))).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
    );
    expect(() => decodeInitialHeader(encoded.with(flagOffset, 2))).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
    );
    expect(() => decodeInitialHeader(encoded.subarray(1))).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
    );
  });

  it('refuses to encode a prekey identifier that does not fit 32 bits', () => {
    expect(() =>
      encodeInitialHeader({ ...INITIAL_HEADER, signedPrekeyId: MAX_PREKEY_ID + 1 }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_PAYLOAD' }));
    expect(() => encodeInitialHeader({ ...INITIAL_HEADER, oneTimePrekeyId: -1 })).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
    );
  });
});

describe('message plaintext', () => {
  it('round-trips the text and the sending time', () => {
    const plaintext = { sentAt: 1_762_819_200_123, text: 'Ça marche — 你好 👋' };

    expect(decodePlaintext(encodePlaintext(plaintext))).toEqual(plaintext);
  });

  it('accepts a text of exactly the maximum size and refuses one byte more', () => {
    const longest = 'a'.repeat(MAX_MESSAGE_TEXT_BYTES);

    expect(encodePlaintext({ sentAt: 0, text: longest })).toHaveLength(
      PLAINTEXT_PREFIX_LENGTH + MAX_MESSAGE_TEXT_BYTES,
    );
    expect(() => encodePlaintext({ sentAt: 0, text: `${longest}a` })).toThrow(
      expect.objectContaining({ code: 'MESSAGE_TOO_LONG' }),
    );
    // The bound counts UTF-8 bytes, not characters.
    expect(() =>
      encodePlaintext({ sentAt: 0, text: 'é'.repeat(MAX_MESSAGE_TEXT_BYTES / 2 + 1) }),
    ).toThrow(expect.objectContaining({ code: 'MESSAGE_TOO_LONG' }));
  });

  it('refuses an empty text', () => {
    expect(() => encodePlaintext({ sentAt: 0, text: '' })).toThrow(
      expect.objectContaining({ code: 'EMPTY_MESSAGE' }),
    );
  });

  it('refuses to encode a sending time that is not a valid date', () => {
    for (const sentAt of [
      -1,
      1.5,
      Number.NaN,
      MAX_MESSAGE_TIMESTAMP_MS + 1,
      8.7e15,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => encodePlaintext({ sentAt, text: 'a' })).toThrow(
        expect.objectContaining({ code: 'INVALID_SENDING_TIME' }),
      );
    }
  });

  it('round-trips the last valid date and rejects a later one when decoding', () => {
    const lastDate = encodePlaintext({ sentAt: MAX_MESSAGE_TIMESTAMP_MS, text: 'a' });

    expect(decodePlaintext(lastDate).sentAt).toBe(MAX_MESSAGE_TIMESTAMP_MS);
    expect(new Date(decodePlaintext(lastDate).sentAt).toISOString()).toBe(
      '+275760-09-13T00:00:00.000Z',
    );
    // What a modified client can put in the 64-bit field, none a valid date.
    for (const sentAt of [
      BigInt(MAX_MESSAGE_TIMESTAMP_MS) + 1n,
      8_700_000_000_000_000n,
      BigInt(Number.MAX_SAFE_INTEGER),
      2n ** 64n - 1n,
    ]) {
      expect(() => decodePlaintext(plaintextBytes('a', sentAt))).toThrow(
        expect.objectContaining({ code: 'INVALID_PLAINTEXT' }),
      );
    }
  });

  it('rejects malformed decrypted bytes', () => {
    const valid = encodePlaintext({ sentAt: 5, text: 'abc' });
    const malformed = [
      valid.with(0, 2),
      valid.subarray(0, PLAINTEXT_PREFIX_LENGTH),
      valid.with(1, 0xff),
      Uint8Array.of(...valid.subarray(0, PLAINTEXT_PREFIX_LENGTH), 0xff),
      new Uint8Array(PLAINTEXT_PREFIX_LENGTH + MAX_MESSAGE_TEXT_BYTES + 1).fill(1, 0, 1),
    ];

    for (const bytes of malformed) {
      expect(() => decodePlaintext(bytes)).toThrow(
        expect.objectContaining({ code: 'INVALID_PLAINTEXT' }),
      );
    }
  });
});
