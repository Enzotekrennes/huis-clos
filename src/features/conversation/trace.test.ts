/**
 * Tests of the common trace shape and of the filter that removes secrets:
 * real X3DH and Double Ratchet traces are converted, then filtered, and no
 * secret byte may survive in what would be persisted.
 */
import { describe, expect, it } from 'vitest';

import {
  DoubleRatchetError,
  decrypt,
  encrypt,
  initInitiator,
  initResponder,
} from '../../protocol/double-ratchet/index.ts';
import { bytesToHex } from '../../protocol/primitives/index.ts';
import {
  generateRecipientKeys,
  initiateX3dh,
  respondX3dh,
  toPublishedKeys,
} from '../../protocol/x3dh/index.ts';
import { toStoredMessage } from './records.ts';
import {
  fromRatchetTrace,
  fromX3dhTrace,
  listSecretValues,
  toPublicMessageTrace,
  toPublicTrace,
  type MessageTrace,
  type OperationTrace,
} from './trace.ts';
import type { ConversationMessage } from './types.ts';

/**
 * Runs a real session opening and one message, and returns every trace.
 *
 * @returns The traces of both sides, the shared key and a rejected decryption.
 */
function runProtocol() {
  const alice = generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 1,
    oneTimePrekeyCount: 0,
  });
  const bob = generateRecipientKeys({
    signedPrekeyId: 1,
    firstOneTimePrekeyId: 1,
    oneTimePrekeyCount: 1,
  });
  const published = toPublishedKeys(bob);
  const initiated = initiateX3dh({
    identityKeyPair: alice.identityKeyPair,
    bundle: {
      identityKey: published.identityKey,
      signedPrekey: published.signedPrekey,
      oneTimePrekey: published.oneTimePrekeys[0] ?? null,
    },
  });
  const responded = respondX3dh({ privateKeys: bob, initialHeader: initiated.initialHeader });
  const sending = initInitiator(initiated.sharedSecret, published.signedPrekey.publicKey);
  const receiving = initResponder(responded.sharedSecret, bob.signedPrekey.keyPair);
  const plaintext = new TextEncoder().encode('secret text');
  const encrypted = encrypt(sending, plaintext, initiated.associatedData);
  const decrypted = decrypt(receiving, encrypted.message, responded.associatedData);

  let rejected: DoubleRatchetError | null = null;
  try {
    decrypt(decrypted.state, encrypted.message, responded.associatedData);
  } catch (cause) {
    rejected = cause instanceof DoubleRatchetError ? cause : null;
  }
  return { initiated, responded, encrypted, decrypted, rejected };
}

/**
 * Collects every value of a trace.
 *
 * @param trace - Trace to walk.
 * @returns Its values, all steps together.
 */
function valuesOf(trace: OperationTrace) {
  return trace.steps.flatMap((step) => step.values);
}

describe('common trace shape', () => {
  it('converts an X3DH trace step by step, values in hexadecimal', () => {
    const { initiated } = runProtocol();
    const trace = fromX3dhTrace(initiated.trace);

    expect(trace.operation).toBe('x3dh-initiator');
    expect(trace.secretsErased).toBe(false);
    expect(trace.steps.map((step) => step.kind)).toEqual(
      initiated.trace.steps.map((step) => step.kind),
    );
    expect(trace.steps.every((step) => step.protocol === 'x3dh')).toBe(true);
    const sharedKey = valuesOf(trace).find((value) => value.label === 'SK');
    expect(sharedKey).toEqual({
      label: 'SK',
      role: 'output',
      hex: bytesToHex(initiated.sharedSecret),
      secret: true,
    });
  });

  it('converts a Double Ratchet trace, byte strings as values and scalars as details', () => {
    const { encrypted, decrypted } = runProtocol();
    const sent = fromRatchetTrace(encrypted.trace);
    const received = fromRatchetTrace(decrypted.trace);

    expect(sent.operation).toBe('ratchet-encrypt');
    expect(received.operation).toBe('ratchet-decrypt');
    expect(sent.steps.map((step) => step.kind)).toEqual(
      encrypted.trace.steps.map((step) => step.step),
    );
    const advance = sent.steps.find((step) => step.kind === 'chain-advance');
    expect(advance?.details).toEqual({ chain: 'sending', messageNumber: 0 });
    expect(advance?.values.map((value) => value.label)).toEqual([
      'chainKeyBefore',
      'chainKeyAfter',
      'messageKey',
    ]);
    expect(advance?.values.every((value) => value.secret && value.role === 'value')).toBe(true);
    const ratchetStep = received.steps.find((step) => step.kind === 'dh-ratchet');
    expect(ratchetStep?.details.performed).toBe(true);
  });

  it('keeps the rejection reason of a failed decryption', () => {
    const { rejected } = runProtocol();
    expect(rejected?.trace).not.toBeNull();
    const trace = rejected?.trace ?? null;
    if (trace === null) {
      return;
    }

    expect(fromRatchetTrace(trace).steps.at(-1)).toMatchObject({
      kind: 'rejected',
      details: { reason: 'DUPLICATE_MESSAGE' },
    });
  });
});

describe('public trace', () => {
  it('removes every secret value and keeps steps, labels and public values', () => {
    const { initiated, encrypted } = runProtocol();
    for (const full of [fromX3dhTrace(initiated.trace), fromRatchetTrace(encrypted.trace)]) {
      const filtered = toPublicTrace(full);

      expect(filtered.secretsErased).toBe(true);
      expect(filtered.steps.map((step) => step.kind)).toEqual(full.steps.map((step) => step.kind));
      expect(valuesOf(filtered).map((value) => value.label)).toEqual(
        valuesOf(full).map((value) => value.label),
      );
      expect(valuesOf(full).some((value) => value.secret)).toBe(true);
      for (const [index, value] of valuesOf(full).entries()) {
        expect(valuesOf(filtered)[index]?.hex).toBe(value.secret ? null : value.hex);
      }
    }
  });

  it('leaves no secret byte in what a message persists', () => {
    const { initiated, encrypted } = runProtocol();
    const trace: MessageTrace = {
      payload: 'AQI',
      keyAgreement: fromX3dhTrace(initiated.trace),
      ratchet: fromRatchetTrace(encrypted.trace),
      secretsErased: false,
    };
    const secrets = listSecretValues(trace);
    const message: ConversationMessage = {
      id: 'message-1',
      peer: 'Bob',
      direction: 'sent',
      status: 'pending',
      text: 'secret text',
      timestamp: 1,
      rejection: null,
      failure: null,
      trace,
    };

    const persisted = JSON.stringify(toStoredMessage(message).publicTrace);

    expect(secrets.length).toBeGreaterThan(10);
    expect(secrets).toContain(bytesToHex(initiated.sharedSecret));
    for (const secret of secrets) {
      expect(persisted).not.toContain(secret);
    }
    expect(listSecretValues(toPublicMessageTrace(trace))).toEqual([]);
    // The public values are still there for the reloaded tab.
    expect(persisted).toContain(bytesToHex(encrypted.message.ciphertext));
  });

  it('filters again a trace that claims to be public but still holds a secret', () => {
    const { encrypted } = runProtocol();
    const leaking: MessageTrace = {
      payload: null,
      keyAgreement: null,
      ratchet: { ...fromRatchetTrace(encrypted.trace), secretsErased: true },
      secretsErased: true,
    };
    const message: ConversationMessage = {
      id: 'message-1',
      peer: 'Bob',
      direction: 'sent',
      status: 'pending',
      text: 'a',
      timestamp: 1,
      rejection: null,
      failure: null,
      trace: leaking,
    };

    // `toStoredMessage` filters again, so even a mislabelled trace is cleaned.
    expect(JSON.stringify(toStoredMessage(message).publicTrace)).not.toContain(
      listSecretValues({ ...leaking, ratchet: fromRatchetTrace(encrypted.trace) })[0],
    );
  });
});
