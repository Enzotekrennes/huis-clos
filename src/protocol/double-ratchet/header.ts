/**
 * Message header of the Double Ratchet and its binary encoding.
 *
 * The header travels in the clear next to the ciphertext and is authenticated
 * as associated data. Encoding is fixed-size and deterministic, so one header
 * has exactly one byte representation:
 *
 * | Offset | Size | Field                                          |
 * |--------|------|------------------------------------------------|
 * | 0      | 32   | sender's ratchet public key (X25519)           |
 * | 32     | 4    | PN, previous chain length, unsigned big-endian |
 * | 36     | 4    | N, message number, unsigned big-endian         |
 *
 * Header encryption is not implemented.
 */
import { asX25519PublicKey, KEY_LENGTH, type X25519PublicKey } from '../primitives/index.ts';

import { MAX_MESSAGE_NUMBER } from './constants.ts';
import { DoubleRatchetError } from './errors.ts';

/** Size in bytes of one 32-bit counter field. */
const COUNTER_LENGTH = 4;

/** Offset of the PN field. */
const PREVIOUS_CHAIN_LENGTH_OFFSET = KEY_LENGTH;

/** Offset of the N field. */
const MESSAGE_NUMBER_OFFSET = KEY_LENGTH + COUNTER_LENGTH;

/** Size in bytes of an encoded header. */
export const HEADER_LENGTH = KEY_LENGTH + 2 * COUNTER_LENGTH;

/** Clear-text header attached to every message. */
export interface MessageHeader {
  /** Sender's current ratchet public key. */
  readonly dhPublicKey: X25519PublicKey;
  /** Number of messages in the sender's previous sending chain (PN), 0 to 2^32 - 1. */
  readonly previousChainLength: number;
  /** Number of the message in its sending chain (N), 0 to 2^32 - 1. */
  readonly messageNumber: number;
}

/**
 * Rejects a counter that does not fit an unsigned 32-bit field.
 *
 * @param value - Counter to check.
 * @param label - Field name for the error message.
 * @throws {DoubleRatchetError} `INVALID_HEADER` when it is not an integer from 0 to 2^32 - 1.
 */
function assertCounter(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_MESSAGE_NUMBER) {
    throw new DoubleRatchetError(
      'INVALID_HEADER',
      `Header field ${label} must be an integer between 0 and ${String(MAX_MESSAGE_NUMBER)}, got ${String(value)}.`,
    );
  }
}

/**
 * Encodes a header to its 40-byte wire form.
 *
 * @param header - Header to encode.
 * @returns A new 40-byte array laid out as described in the file header.
 * @throws {DoubleRatchetError} `INVALID_HEADER` when the ratchet key is not
 *   32 bytes or a counter is not an integer from 0 to 2^32 - 1.
 */
export function encodeHeader(header: MessageHeader): Uint8Array {
  if (header.dhPublicKey.length !== KEY_LENGTH) {
    throw new DoubleRatchetError(
      'INVALID_HEADER',
      `Header ratchet public key must be ${String(KEY_LENGTH)} bytes, got ${String(header.dhPublicKey.length)}.`,
    );
  }
  assertCounter(header.previousChainLength, 'PN (previous chain length)');
  assertCounter(header.messageNumber, 'N (message number)');
  const encoded = new Uint8Array(HEADER_LENGTH);
  encoded.set(header.dhPublicKey, 0);
  const view = new DataView(encoded.buffer);
  view.setUint32(PREVIOUS_CHAIN_LENGTH_OFFSET, header.previousChainLength);
  view.setUint32(MESSAGE_NUMBER_OFFSET, header.messageNumber);
  return encoded;
}

/**
 * Decodes a header from its wire form.
 *
 * @param bytes - Exactly 40 bytes, possibly attacker-chosen.
 * @returns The header; its key is a copy, independent of `bytes`. The key is
 *   not checked to be a valid curve point: decryption rejects an unusable key.
 * @throws {DoubleRatchetError} `INVALID_HEADER` when the input is not 40 bytes.
 */
export function decodeHeader(bytes: Uint8Array): MessageHeader {
  if (bytes.length !== HEADER_LENGTH) {
    throw new DoubleRatchetError(
      'INVALID_HEADER',
      `Encoded header must be ${String(HEADER_LENGTH)} bytes, got ${String(bytes.length)}. Check that the envelope was not truncated.`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    dhPublicKey: asX25519PublicKey(bytes.slice(0, KEY_LENGTH)),
    previousChainLength: view.getUint32(PREVIOUS_CHAIN_LENGTH_OFFSET),
    messageNumber: view.getUint32(MESSAGE_NUMBER_OFFSET),
  };
}
