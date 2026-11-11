/**
 * Acceptance scenarios of F2 (encrypted conversation between two people),
 * played in real browsers against the real relay.
 *
 * Disorder, alteration and replay are provoked from outside the application,
 * by rewriting the frames the relay delivers to a tab. What the relay holds is
 * read through a separate client that subscribes to the server view. Cases
 * around the conversation (message size, keys, network cuts, narrow screens,
 * English) follow.
 */
import { randomUUID } from 'node:crypto';

import { controlRelayLink, interceptDeliveries, type DeliverFrame } from './support/network.ts';
import { RelaySpy } from './support/relay-spy.ts';
import {
  carriesPlaintext,
  composer,
  createRoom,
  enterRoom,
  expect,
  framesOf,
  holdsPlaintext,
  joinRoom,
  messages,
  messageTexts,
  type NewContext,
  parsePayload,
  recordWire,
  rejectedMessages,
  sendMessage,
  test,
  type WireLog,
} from './support/room.ts';
import type { Page } from '@playwright/test';

/** Pseudo registered by the observing client, never played in a tab. */
const OBSERVER = 'Carol';

/** Largest message the composer accepts, in UTF-8 bytes. */
const MAX_MESSAGE_BYTES = 8192;

/**
 * Collects the payloads a tab sent with `envelope.send`.
 *
 * @param wire - Recorded traffic of the tab.
 * @returns Payloads in sending order.
 */
function sentPayloads(wire: WireLog): string[] {
  return framesOf(wire, 'sent', 'envelope.send').map((frame) => String(frame.payload));
}

/**
 * Changes one character of a base64url text to a different valid one.
 *
 * @param text - Original text.
 * @param index - Position to change; must not be in the final character, whose
 *   low bits may be padding.
 * @returns The text with a different character at `index`.
 */
function alterAt(text: string, index: number): string {
  const original = text.charAt(index);
  return `${text.slice(0, index)}${original === 'A' ? 'B' : 'A'}${text.slice(index + 1)}`;
}

test.describe('F2.1 Bob registered then disconnected reads Alice’s messages when he returns', () => {
  test('two messages sent while Bob is offline are read in clear, in order', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await bob.close();
    await expect(alice.getByText('Bob hors ligne')).toBeVisible();

    await sendMessage(alice, 'Bob', 'Premier message, Bob est absent');
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
    await sendMessage(alice, 'Bob', 'Deuxième message, toujours absent');
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(2);

    const returning = await bobContext.newPage();
    const wire = recordWire(returning);
    await joinRoom(returning, roomId, 'Bob');
    await expect
      .poll(() => messageTexts(returning))
      .toEqual(['Premier message, Bob est absent', 'Deuxième message, toujours absent']);
    await expect(rejectedMessages(returning)).toHaveCount(0);
    // Bob came back with his stored keys: authenticated, not registered again.
    expect(framesOf(wire, 'sent', 'register')).toHaveLength(0);
    expect(framesOf(wire, 'sent', 'auth')).toHaveLength(1);
    await expect(returning.getByText('Alice en ligne')).toBeVisible();
  });
});

test.describe('F2.2 alternating messages are all decrypted and no key is reused', () => {
  test('each message differs on the wire, ratchet keys change with the turns', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const aliceWire = recordWire(alice);
    const bobWire = recordWire(bob);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();

    // Each text carries a marker long and odd enough that no piece of it can
    // be found by chance in the random bytes of the traffic.
    const script: readonly (readonly ['Alice' | 'Bob', string])[] = [
      ['Alice', 'pareil ZXQ-7301 deux fois'],
      ['Alice', 'pareil ZXQ-7301 deux fois'],
      ['Bob', 'réponse un KJW-5528'],
      ['Alice', 'suite trois MHV-9046'],
      ['Bob', 'réponse deux PLD-3317'],
      ['Bob', 'réponse trois GTN-6682'],
      ['Alice', 'fin de partie RBC-1195'],
    ];
    const shown: string[] = [];
    for (const [author, text] of script) {
      const [sender, receiver, peer] =
        author === 'Alice' ? [alice, bob, 'Bob'] : [bob, alice, 'Alice'];
      await sendMessage(sender, peer, text);
      shown.push(text);
      await expect.poll(() => messageTexts(receiver)).toEqual(shown);
    }
    // Both tabs display the whole conversation, in the order it happened.
    const everything = script.map(([, text]) => text);
    await expect.poll(() => messageTexts(alice)).toEqual(everything);
    await expect.poll(() => messageTexts(bob)).toEqual(everything);
    await expect(rejectedMessages(alice)).toHaveCount(0);
    await expect(rejectedMessages(bob)).toHaveCount(0);

    const fromAlice = sentPayloads(aliceWire).map(parsePayload);
    const fromBob = sentPayloads(bobWire).map(parsePayload);
    expect(fromAlice).toHaveLength(4);
    expect(fromBob).toHaveLength(3);
    const everyPayload = [...sentPayloads(aliceWire), ...sentPayloads(bobWire)];
    const all = [...fromAlice, ...fromBob];

    // The same text twice never gives the same ciphertext.
    expect(fromAlice[0]?.ciphertext).not.toBe(fromAlice[1]?.ciphertext);
    // No two messages share a ciphertext, a whole payload or a (ratchet key, number) pair.
    expect(new Set(all.map((part) => part.ciphertext)).size).toBe(all.length);
    expect(new Set(everyPayload).size).toBe(everyPayload.length);
    expect(
      new Set(all.map((part) => `${part.ratchetKey}/${String(part.messageNumber)}`)).size,
    ).toBe(all.length);
    // Within a turn the chain advances by one and the ratchet key stays; each
    // change of speaker brings a new ratchet key. Script turns: Alice (2), Bob (1),
    // Alice (1), Bob (2), Alice (1).
    const keys = {
      alice: fromAlice.map((part) => part.ratchetKey),
      bob: fromBob.map((part) => part.ratchetKey),
    };
    expect(keys.alice[0]).toBe(keys.alice[1]);
    expect(fromAlice.slice(0, 2).map((part) => part.messageNumber)).toEqual([0, 1]);
    expect(keys.bob[1]).toBe(keys.bob[2]);
    expect(fromBob.slice(1).map((part) => part.messageNumber)).toEqual([0, 1]);
    const turnKeys = [keys.alice[0], keys.bob[0], keys.alice[2], keys.bob[1], keys.alice[3]];
    expect(new Set(turnKeys).size, 'a ratchet key was reused across turns').toBe(turnKeys.length);

    // No plaintext on the wire: not a piece of any message, as text or
    // encoded inside a frame, in either direction of either tab.
    for (const [, text] of script) {
      for (const wire of [aliceWire, bobWire]) {
        expect(carriesPlaintext(wire, text), `"${text}" travelled in clear`).toBe(false);
      }
    }
  });

  test('the search for a plaintext on the wire finds one, whatever its encoding', () => {
    const secret = 'réponse deux PLD-3317';
    const noise = Buffer.from(crypto.getRandomValues(new Uint8Array(40)));
    const hidden = Buffer.concat([noise, Buffer.from(secret, 'utf8'), noise]);
    /**
     * Builds the traffic of a tab that sent one frame.
     *
     * @param frame - JSON object of the frame.
     * @returns The recorded traffic.
     */
    const wireOf = (frame: Record<string, unknown>): WireLog => ({
      frames: [{ direction: 'sent', text: JSON.stringify(frame), json: frame }],
    });

    // The control the scenario above relies on: each way a text could leak.
    expect(carriesPlaintext(wireOf({ type: 'x', note: secret }), secret)).toBe(true);
    expect(carriesPlaintext(wireOf({ payload: hidden.toString('base64url') }), secret)).toBe(true);
    expect(carriesPlaintext(wireOf({ payload: hidden.toString('base64') }), secret)).toBe(true);
    expect(carriesPlaintext(wireOf({ payload: hidden.toString('hex') }), secret)).toBe(true);
    expect(
      carriesPlaintext(
        wireOf({ nested: [{ deep: hidden.toString('base64url').slice(3) }] }),
        secret,
      ),
    ).toBe(true);
    // Half of the message is a leak too.
    expect(carriesPlaintext(wireOf({ note: secret.slice(0, 14) }), secret)).toBe(true);
    // Random bytes alone are not one.
    expect(carriesPlaintext(wireOf({ payload: noise.toString('base64url') }), secret)).toBe(false);
    // A text too short to be told from chance is refused, not searched for.
    expect(() => carriesPlaintext(wireOf({}), 'fin')).toThrow('too short');
  });
});

test.describe('F2.3 messages delivered out of order are displayed in the right order', () => {
  const permutations: readonly [string, readonly number[]][] = [
    ['third, first, second', [2, 0, 1]],
    ['third, second, first', [2, 1, 0]],
    ['second, third, first', [1, 2, 0]],
  ];

  for (const [label, order] of permutations) {
    test(`delivered as ${label}`, async ({ newContext }) => {
      const alice = await (await newContext()).newPage();
      const bobContext = await newContext();
      const bob = await bobContext.newPage();
      const roomId = await createRoom(alice);
      await enterRoom(alice, 'Alice');
      await joinRoom(bob, roomId, 'Bob');
      await bob.close();
      await expect(alice.getByText('Bob hors ligne')).toBeVisible();
      for (const [index, text] of ['un', 'deux', 'trois'].entries()) {
        await sendMessage(alice, 'Bob', text);
        await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(index + 1);
      }

      const returning = await bobContext.newPage();
      await interceptDeliveries(returning, 3, (held) =>
        order
          .map((index) => held[index])
          .filter((frame): frame is DeliverFrame => frame !== undefined),
      );
      await joinRoom(returning, roomId, 'Bob');

      await expect.poll(() => messageTexts(returning)).toEqual(['un', 'deux', 'trois']);
      await expect(rejectedMessages(returning)).toHaveCount(0);
      // Still in order after a reload, and the conversation goes on both ways.
      await returning.reload();
      await expect(returning.getByText('Alice en ligne')).toBeVisible();
      expect(await messageTexts(returning)).toEqual(['un', 'deux', 'trois']);
      await sendMessage(alice, 'Bob', 'quatre');
      await expect.poll(() => messageTexts(returning)).toEqual(['un', 'deux', 'trois', 'quatre']);
      await sendMessage(returning, 'Alice', 'retour');
      await expect(alice.getByText('retour')).toBeVisible();
    });
  }
});

test.describe('F2.4 an altered or replayed envelope is rejected visibly and the session goes on', () => {
  /**
   * Plays Alice sending three messages to an offline Bob, whose tab then
   * receives them through the given interference, and checks that the
   * conversation still works both ways afterwards.
   *
   * @param newContext - Fixture opening an isolated browser context.
   * @param release - Interference applied to the three deliveries.
   * @param expectation - Checks run on Bob's tab once the deliveries arrived.
   */
  async function playWithInterference(
    newContext: NewContext,
    release: (held: readonly DeliverFrame[]) => DeliverFrame[],
    expectation: (bob: Page) => Promise<void>,
  ): Promise<void> {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await bob.close();
    await expect(alice.getByText('Bob hors ligne')).toBeVisible();
    for (const [index, text] of ['un', 'deux', 'trois'].entries()) {
      await sendMessage(alice, 'Bob', text);
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(index + 1);
    }
    const returning = await bobContext.newPage();
    await interceptDeliveries(returning, 3, release);
    await joinRoom(returning, roomId, 'Bob');
    await expectation(returning);

    // The session still works in both directions.
    await sendMessage(alice, 'Bob', 'quatre');
    await expect(messages(returning).getByText('quatre')).toBeVisible();
    await sendMessage(returning, 'Alice', 'retour');
    await expect(alice.getByText('retour')).toBeVisible();
  }

  test('a ciphertext altered in transit is rejected as tampered', async ({ newContext }) => {
    await playWithInterference(
      newContext,
      ([first, second, third]) => {
        if (first === undefined || second === undefined || third === undefined) {
          throw new Error('Three deliveries were expected.');
        }
        return [
          first,
          { ...second, payload: alterAt(second.payload, second.payload.length - 3) },
          third,
        ];
      },
      async (bob) => {
        await expect.poll(() => messageTexts(bob)).toEqual(['un', 'trois']);
        const rejected = rejectedMessages(bob);
        await expect(rejected).toHaveCount(1);
        await expect(rejected).toContainText('authentification invalide, le message a été altéré');
        await expect(rejected).toContainText('La session continue');
        // A rejection never shows any text.
        await expect(rejected).not.toContainText('deux');
      },
    );
  });

  test('a ratchet header altered in transit is rejected', async ({ newContext }) => {
    await playWithInterference(
      newContext,
      ([first, second, third]) => {
        if (first === undefined || second === undefined || third === undefined) {
          throw new Error('Three deliveries were expected.');
        }
        // Character 110 lies inside the 40-byte Double Ratchet header of an initial message.
        return [first, { ...second, payload: alterAt(second.payload, 110) }, third];
      },
      async (bob) => {
        await expect.poll(() => messageTexts(bob)).toEqual(['un', 'trois']);
        const rejected = rejectedMessages(bob);
        await expect(rejected).toHaveCount(1);
        await expect(rejected).toContainText('Message rejeté');
      },
    );
  });

  test('an envelope repeated under a new identifier is rejected as a replay', async ({
    newContext,
  }) => {
    await playWithInterference(
      newContext,
      ([first, second, third]) => {
        if (first === undefined || second === undefined || third === undefined) {
          throw new Error('Three deliveries were expected.');
        }
        return [
          first,
          second,
          third,
          { ...second, id: randomUUID() },
          { ...first, id: randomUUID() },
        ];
      },
      async (bob) => {
        await expect.poll(() => messageTexts(bob)).toEqual(['un', 'deux', 'trois']);
        const rejected = rejectedMessages(bob);
        await expect(rejected).toHaveCount(2);
        for (const item of await rejected.all()) {
          await expect(item).toContainText('ce second exemplaire n’est pas déchiffré');
          await expect(item).toContainText('La session continue');
        }
        // The replayed texts are not displayed a second time.
        expect(await messageTexts(bob)).toEqual(['un', 'deux', 'trois']);
      },
    );
  });

  test('the same delivery repeated with the same identifier shows nothing twice', async ({
    newContext,
  }) => {
    await playWithInterference(
      newContext,
      ([first, second, third]) => {
        if (first === undefined || second === undefined || third === undefined) {
          throw new Error('Three deliveries were expected.');
        }
        return [first, second, second, third, third];
      },
      async (bob) => {
        await expect.poll(() => messageTexts(bob)).toEqual(['un', 'deux', 'trois']);
        await bob.waitForTimeout(500);
        expect(await messageTexts(bob)).toEqual(['un', 'deux', 'trois']);
      },
    );
  });
});

test.describe('F2.5 a delivered and acknowledged message is gone from the relay', () => {
  const SECRET = 'Texte secret ZXQ-4821';

  test('a message waits as an opaque envelope, then disappears once Bob acknowledges it', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await bob.close();
    await expect(alice.getByText('Bob hors ligne')).toBeVisible();
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      await sendMessage(alice, 'Bob', SECRET);
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
      await sendMessage(alice, 'Bob', `${SECRET} bis`);
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(2);

      const waiting = await spy.snapshot();
      expect(waiting.envelopeTotal).toBe(2);
      expect(waiting.envelopes.map((envelope) => [envelope.sender, envelope.recipient])).toEqual([
        ['Alice', 'Bob'],
        ['Alice', 'Bob'],
      ]);
      for (const envelope of waiting.envelopes) {
        expect(envelope.payloadBytes).toBeGreaterThan(SECRET.length);
        // The preview is opaque bytes: no fragment of the text, as text or base64url.
        const decoded = Buffer.from(envelope.payloadPreview, 'base64url').toString('latin1');
        expect(decoded.includes('secret')).toBe(false);
        expect(envelope.payloadPreview.includes(Buffer.from('secret').toString('base64url'))).toBe(
          false,
        );
      }
      // Searched as 12-byte pieces of the text, plain or encoded: a few characters could match
      // the random keys and ciphertexts of the snapshot and the traffic by chance.
      expect(holdsPlaintext(waiting, SECRET)).toBe(false);
      expect(holdsPlaintext(JSON.parse(spy.rawTraffic()), SECRET)).toBe(false);
      const stored = spy.journal().filter((frame) => frame.event.kind === 'envelope.stored');
      expect(stored).toHaveLength(2);

      // Bob returns: the envelopes are delivered, read, acknowledged and deleted.
      const returning = await bobContext.newPage();
      await joinRoom(returning, roomId, 'Bob');
      await expect.poll(() => messageTexts(returning)).toEqual([SECRET, `${SECRET} bis`]);
      await expect
        .poll(async () => (await spy.snapshot()).envelopeTotal, {
          message: 'envelopes still stored',
        })
        .toBe(0);
      const after = await spy.snapshot();
      expect(after.envelopes).toEqual([]);
      expect(after.envelopesTruncated).toBe(false);

      const journal = spy.journal().map((frame) => frame.event);
      const storedIds = journal.flatMap((event) =>
        event.kind === 'envelope.stored' ? [event.envelope.id] : [],
      );
      const acknowledgedIds = journal.flatMap((event) =>
        event.kind === 'envelope.acknowledged' ? [event.id] : [],
      );
      expect(acknowledgedIds.sort()).toEqual([...storedIds].sort());
      expect(holdsPlaintext(JSON.parse(spy.rawTraffic()), SECRET)).toBe(false);
    } finally {
      spy.close();
    }
  });

  test('with both tabs online the envelope is stored, delivered and deleted at once', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      await sendMessage(alice, 'Bob', SECRET);
      await expect(bob.getByText(SECRET)).toBeVisible();
      await expect
        .poll(async () => (await spy.snapshot()).envelopeTotal, { message: 'envelope not deleted' })
        .toBe(0);
      const kinds = spy.journal().map((frame) => frame.event.kind);
      expect(kinds).toContain('envelope.stored');
      expect(kinds.indexOf('envelope.stored')).toBeLessThan(kinds.indexOf('envelope.delivered'));
      expect(kinds.indexOf('envelope.delivered')).toBeLessThan(
        kinds.indexOf('envelope.acknowledged'),
      );
      expect(holdsPlaintext(JSON.parse(spy.rawTraffic()), SECRET)).toBe(false);
    } finally {
      spy.close();
    }
  });
});

test.describe('F2 edge cases of the composer', () => {
  test('an empty or blank message is not sent', async ({ newContext }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const wire = recordWire(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();

    const field = composer(alice, 'Bob');
    await field.press('Enter');
    await alice.getByRole('button', { name: 'Envoyer' }).click();
    await field.fill('   ');
    await field.press('Enter');
    await field.fill('\n\n');
    await alice.getByRole('button', { name: 'Envoyer' }).click();

    await alice.waitForTimeout(500);
    expect(framesOf(wire, 'sent', 'envelope.send')).toHaveLength(0);
    await expect(messages(alice)).toHaveCount(0);
  });

  test('Shift+Enter adds a line, Enter sends, line breaks survive', async ({ newContext }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');

    const field = composer(alice, 'Bob');
    await field.fill('ligne un');
    await field.press('Shift+Enter');
    await field.pressSequentially('ligne deux');
    await expect(field).toHaveValue('ligne un\nligne deux');
    await expect(messages(alice)).toHaveCount(0);
    await field.press('Enter');
    await expect.poll(() => messageTexts(bob)).toEqual(['ligne un\nligne deux']);
    await expect(field).toHaveValue('');
  });

  test('8 192 bytes go through, one more is refused with its size', async ({ newContext }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const wire = recordWire(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');

    const exact = 'a'.repeat(MAX_MESSAGE_BYTES);
    await sendMessage(alice, 'Bob', exact);
    await expect.poll(() => messageTexts(bob)).toEqual([exact]);

    const field = composer(alice, 'Bob');
    await field.fill('a'.repeat(MAX_MESSAGE_BYTES + 1));
    await expect(alice.getByRole('alert').filter({ hasText: 'Message trop long' })).toContainText(
      '8 193',
    );
    await field.press('Enter');
    await alice.waitForTimeout(500);
    expect(framesOf(wire, 'sent', 'envelope.send')).toHaveLength(1);
    // The limit counts bytes, not characters: 4 097 accented letters are 8 194 bytes.
    await field.fill('é'.repeat(MAX_MESSAGE_BYTES / 2 + 1));
    await expect(alice.getByRole('alert').filter({ hasText: 'Message trop long' })).toBeVisible();
    await field.fill('é'.repeat(MAX_MESSAGE_BYTES / 2));
    await expect(alice.getByRole('alert').filter({ hasText: 'Message trop long' })).toHaveCount(0);
    await field.press('Enter');
    await expect.poll(() => messageTexts(bob)).toEqual([exact, 'é'.repeat(MAX_MESSAGE_BYTES / 2)]);
    // The biggest message still fits one relay frame.
    for (const payload of sentPayloads(wire)) {
      expect(Buffer.byteLength(JSON.stringify({ type: 'envelope.send', payload }))).toBeLessThan(
        16 * 1024,
      );
    }
  });

  test('markup and special characters are displayed as text, not interpreted', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    const dialogs: string[] = [];
    bob.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });

    const text = '<img src=x onerror=alert(1)> <b>gras</b> {{7*7}} ${x} "q" \'s\' & 🔐 مرحبا';
    await sendMessage(alice, 'Bob', text);
    await expect.poll(() => messageTexts(bob)).toEqual([text]);
    await expect(bob.getByRole('log', { name: 'Messages' }).locator('img, b')).toHaveCount(0);
    expect(dialogs).toEqual([]);
  });
});

test.describe('F2 the relay link is cut and restored', () => {
  test('a first message cannot start while the relay is unreachable, and keeps its draft', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const link = await controlRelayLink(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();

    link.cut();
    await expect(alice.getByText('Connexion au relais perdue').first()).toBeVisible();
    await sendMessage(alice, 'Bob', 'premier message pendant la coupure');
    await expect(alice.getByRole('alert')).toContainText('Relais injoignable');
    await expect(composer(alice, 'Bob')).toHaveValue('premier message pendant la coupure');
    await expect(messages(alice)).toHaveCount(0);

    link.restore();
    // Online again: the hidden status region announces it once the relay accepted the tab.
    await expect(alice.getByText('Connecté au relais.')).toBeAttached({ timeout: 30_000 });
    await composer(alice, 'Bob').press('Enter');
    await expect.poll(() => messageTexts(bob)).toEqual(['premier message pendant la coupure']);
  });

  test('a message written during the cut leaves once reconnected, exactly once', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const link = await controlRelayLink(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await sendMessage(alice, 'Bob', 'avant la coupure');
    await expect.poll(() => messageTexts(bob)).toEqual(['avant la coupure']);

    link.cut();
    await expect(alice.getByText('Connexion au relais perdue').first()).toBeVisible();
    await sendMessage(alice, 'Bob', 'pendant la coupure');
    await expect(alice.getByText('En attente du relais')).toBeVisible();

    // Reload while the message is still waiting: it must survive.
    await alice.reload();
    await expect(alice.getByText('En attente du relais')).toBeVisible();
    expect(await messageTexts(alice)).toEqual(['avant la coupure', 'pendant la coupure']);

    link.restore();
    await expect
      .poll(() => messageTexts(bob), { timeout: 30_000 })
      .toEqual(['avant la coupure', 'pendant la coupure']);
    await expect(alice.getByText('En attente du relais')).toHaveCount(0);
    await expect(rejectedMessages(bob)).toHaveCount(0);
  });
});

test.describe('F2 narrow screens and English', () => {
  test('375 px: no horizontal scroll with the longest message, composer reachable', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    await alice.setViewportSize({ width: 375, height: 812 });
    await bob.setViewportSize({ width: 375, height: 812 });
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');

    await sendMessage(alice, 'Bob', 'a'.repeat(MAX_MESSAGE_BYTES));
    await expect.poll(() => messageTexts(bob)).toHaveLength(1);
    for (const page of [alice, bob]) {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    }
    await expect(composer(bob, 'Alice')).toBeInViewport();
    await expect(bob.getByRole('button', { name: 'Envoyer' })).toBeInViewport();
  });

  test('1440 px: the conversation is laid out and usable', async ({ newContext }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    await alice.setViewportSize({ width: 1440, height: 900 });
    await bob.setViewportSize({ width: 1440, height: 900 });
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await sendMessage(alice, 'Bob', 'bonjour en grand écran');
    await expect(bob.getByText('bonjour en grand écran')).toBeInViewport();
    for (const page of [alice, bob]) {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    }
  });

  test('the whole flow works in English and the choice survives a reload', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    await alice.goto('/');
    await alice.getByRole('radio', { name: 'English' }).check({ force: true });
    await expect(alice.locator('html')).toHaveAttribute('lang', 'en');
    await alice.getByRole('button', { name: 'Create a room' }).click();
    const roomId = new URL(alice.url()).pathname.split('/').pop() ?? '';
    await alice.locator('.join__choices label', { hasText: 'Alice' }).click();
    await alice.getByRole('button', { name: 'Enter as Alice' }).click();
    await expect(alice.getByText('Connected to the relay.')).toBeAttached();

    await bob.goto(`/r/${roomId}`);
    await bob.getByRole('radio', { name: 'English' }).check({ force: true });
    await bob.locator('.join__choices label', { hasText: 'Bob' }).click();
    await bob.getByRole('button', { name: 'Enter as Bob' }).click();
    await expect(alice.getByText('Bob online')).toBeVisible();

    await alice.getByRole('textbox', { name: 'Message to Bob' }).fill('hello in English');
    await alice.getByRole('textbox', { name: 'Message to Bob' }).press('Enter');
    await expect(bob.getByText('hello in English')).toBeVisible();
    await expect(alice.getByText('Sent', { exact: true })).toBeVisible();

    await bob.reload();
    await expect(bob.locator('html')).toHaveAttribute('lang', 'en');
    await expect(bob.getByText('Alice online')).toBeVisible();
    await expect(bob.getByText('hello in English')).toBeVisible();
  });
});
