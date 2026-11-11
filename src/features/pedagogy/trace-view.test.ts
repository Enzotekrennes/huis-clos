/**
 * Tests of the trace views on real traces: two real conversation engines
 * (real X3DH, Double Ratchet and key store) talking through the simulated
 * relay of the engine's test fixtures. Nothing here builds a trace by hand,
 * so a change in the engine's trace format breaks these tests.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  conversation,
  createRoom,
  messageWithText,
  openAliceAndBob,
  settle,
  stopBuiltEngines,
} from '../conversation/testing/harness.ts';
import { ratchetTurnOf, viewMessageTrace, viewSessionOpening } from './trace-view.ts';

afterEach(stopBuiltEngines);

/** Hexadecimal length of a 32-byte key. */
const KEY_HEX_LENGTH = 64;

/** Bytes of the AEAD tag that follows every ciphertext. */
const TAG_BYTES = 16;

describe('session opening', () => {
  it('shows the same shared key on both sides, with the steps of each role', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'Salut');
    await settle(alice, bob);

    const sent = viewSessionOpening(messageWithText(alice, 'Bob', 'Salut'));
    const received = viewSessionOpening(messageWithText(bob, 'Alice', 'Salut'));

    expect(sent).toMatchObject({ role: 'initiator', signatureChecked: true, secretsErased: false });
    expect(received).toMatchObject({ role: 'recipient', signatureChecked: false });
    expect(sent?.exchanges.map((exchange) => exchange.kind)).toEqual(['dh1', 'dh2', 'dh3', 'dh4']);
    expect(sent?.sharedKey?.hex).toHaveLength(KEY_HEX_LENGTH);
    expect(sent?.sharedKey).toEqual(received?.sharedKey);
    expect(sent?.sharedKey?.secret).toBe(true);
    for (const [index, exchange] of (sent?.exchanges ?? []).entries()) {
      expect(exchange.output).toEqual(received?.exchanges[index]?.output);
    }
  });

  it('is absent from a message that did not open the session', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'un');
    await alice.engine.sendMessage('Bob', 'deux');
    await settle(alice, bob);

    expect(viewSessionOpening(messageWithText(alice, 'Bob', 'deux'))).toBeNull();
  });
});

describe('message traces', () => {
  it('shows key, header and ciphertext of a sent and a received message', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'un');
    await alice.engine.sendMessage('Bob', 'deux');
    await settle(alice, bob);

    const sent = viewMessageTrace(messageWithText(alice, 'Bob', 'deux'));
    const received = viewMessageTrace(messageWithText(bob, 'Alice', 'deux'));

    expect(sent).toMatchObject({
      operation: 'encrypt',
      key: { kind: 'chain', chain: 'sending', messageNumber: 1 },
      header: { previousChainLength: 0, messageNumber: 1 },
      opensSession: false,
      secretsErased: false,
    });
    expect(received).toMatchObject({
      operation: 'decrypt',
      key: { kind: 'chain', chain: 'receiving', messageNumber: 1 },
    });
    // Both sides used the same chain key and saw the same bytes on the wire.
    expect(sent.key).toMatchObject({ chainKey: { secret: true } });
    expect(received.key?.kind === 'chain' ? received.key.chainKey.hex : null).toBe(
      sent.key?.kind === 'chain' ? sent.key.chainKey.hex : undefined,
    );
    expect(received.ciphertext).toEqual(sent.ciphertext);
    expect(sent.ciphertext?.secret).toBe(false);
    expect((sent.ciphertext?.hex?.length ?? 0) / 2).toBe(
      new TextEncoder().encode('deux').length + 9 + TAG_BYTES,
    );
    expect(sent.header?.ratchetKey).toEqual(received.header?.ratchetKey);
  });

  it('marks the turns of the Diffie-Hellman ratchet', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'question');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'réponse');
    await settle(alice, bob);
    await bob.engine.sendMessage('Alice', 'suite');
    await settle(alice, bob);

    // The opening message is not a turn: its keys come from X3DH.
    expect(ratchetTurnOf(messageWithText(alice, 'Bob', 'question'))).toBeNull();
    expect(ratchetTurnOf(messageWithText(bob, 'Alice', 'question'))).toBeNull();
    expect(ratchetTurnOf(messageWithText(bob, 'Alice', 'réponse'))).toBe('self');
    expect(ratchetTurnOf(messageWithText(alice, 'Bob', 'réponse'))).toBe('peer');
    expect(viewMessageTrace(messageWithText(alice, 'Bob', 'réponse')).ratchetStep).toBe(true);
    expect(ratchetTurnOf(messageWithText(alice, 'Bob', 'suite'))).toBeNull();
  });

  it('shows keys set aside and used for messages released out of order', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    alice.engine.setCapriciousNetwork(true);
    const ids = [
      await alice.engine.sendMessage('Bob', 'un'),
      await alice.engine.sendMessage('Bob', 'deux'),
      await alice.engine.sendMessage('Bob', 'trois'),
    ];
    for (const index of [2, 0, 1]) {
      alice.engine.releaseHeldEnvelope(ids[index] ?? '');
      await settle(alice, bob);
    }

    const late = viewMessageTrace(messageWithText(bob, 'Alice', 'trois'));
    const first = viewMessageTrace(messageWithText(bob, 'Alice', 'un'));

    expect(conversation(bob, 'Alice').messages.map((message) => message.text)).toEqual([
      'un',
      'deux',
      'trois',
    ]);
    expect(late.skippedKeysStored).toBe(2);
    expect(first.key).toMatchObject({ kind: 'skipped', messageNumber: 0 });
  });

  it('keeps only the public part after a reload', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'avant');
    await settle(alice, bob);
    await alice.engine.stop();

    const reloaded = await room.open('Alice', { reload: alice });
    await settle(reloaded, bob);
    const view = viewMessageTrace(messageWithText(reloaded, 'Bob', 'avant'));
    const opening = viewSessionOpening(messageWithText(reloaded, 'Bob', 'avant'));

    expect(view.secretsErased).toBe(true);
    expect(view.key?.kind === 'chain' ? view.key.chainKey.hex : 'missing').toBeNull();
    expect(view.header?.ratchetKey.hex).toHaveLength(KEY_HEX_LENGTH);
    expect(view.ciphertext?.hex).not.toBeNull();
    expect(opening?.secretsErased).toBe(true);
    expect(opening?.sharedKey?.hex).toBeNull();
  });
});
