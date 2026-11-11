/**
 * Acceptance scenarios of F1 (room and identity), played in real browsers:
 * key generation in the tab, two tabs seeing each other, a reloaded tab
 * keeping its identity, and a taken pseudo being refused both by the browser
 * lock (same browser) and by the relay (another browser).
 *
 * Also covers the edge cases around the join form: invalid pseudos, pseudos
 * named like object properties, invalid room links, and leaving a room.
 */
import {
  countStoredRecords,
  createRoom,
  enterRoom,
  expect,
  framesOf,
  joinRoom,
  messageTexts,
  readStoredIdentity,
  recordWire,
  selectPeer,
  sendMessage,
  submitPseudo,
  test,
} from './support/room.ts';
import { RelaySpy } from './support/relay-spy.ts';

/**
 * Frame types a tab may send before it has any conversation: registration,
 * plus the server view subscription the visible panel sends (it carries no key).
 */
const REGISTRATION_FRAME_TYPES = [
  'hello',
  'register',
  'auth',
  'prekeys.add',
  'serverview.subscribe',
];

/** Pseudo registered by the observing client, never played in a tab. */
const OBSERVER = 'Carol';

test.describe('F1.1 keys are generated in the tab and the relay only gets public keys', () => {
  test('the stored private keys never appear in any frame, the public keys match the relay', async ({
    newContext,
    baseURL,
  }) => {
    const page = await (await newContext()).newPage();
    const wire = recordWire(page);
    const roomId = await createRoom(page);
    await enterRoom(page, 'Alice');

    const identity = await readStoredIdentity(page, roomId, 'Alice');
    expect(identity, 'the identity is generated and stored in this tab').not.toBeNull();
    // Identity key, signed prekey and ten one-time prekeys.
    expect(identity?.privateKeys).toHaveLength(12);
    expect(new Set(identity?.privateKeys).size).toBe(12);

    const sent = wire.frames.filter((frame) => frame.direction === 'sent');
    expect(sent.length).toBeGreaterThan(0);
    for (const frame of sent) {
      expect(REGISTRATION_FRAME_TYPES).toContain(frame.json?.type);
    }
    const traffic = wire.frames.map((frame) => frame.text).join('\n');
    for (const privateKey of identity?.privateKeys ?? []) {
      expect(traffic.includes(privateKey), 'a private key left the tab').toBe(false);
    }
    expect(framesOf(wire, 'sent', 'register')[0]?.identityKey).toBe(identity?.identityPublic);

    // The relay's own tables hold the same public key and nothing private.
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      const snapshot = await spy.snapshot();
      const alice = snapshot.participants.find((participant) => participant.pseudo === 'Alice');
      expect(alice?.identityKey).toBe(identity?.identityPublic);
      expect(alice?.oneTimePrekeyCount).toBe(identity?.oneTimePrekeys);
      for (const privateKey of identity?.privateKeys ?? []) {
        expect(spy.rawTraffic().includes(privateKey)).toBe(false);
      }
    } finally {
      spy.close();
    }
  });
});

test.describe('F1.2 two tabs see each other', () => {
  test('a second tab of the same browser opened on the room link', async ({ newContext }) => {
    const context = await newContext();
    const alice = await context.newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');

    const bob = await context.newPage();
    await joinRoom(bob, roomId, 'Bob');

    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await expect(bob.getByText('Alice en ligne')).toBeVisible();
    await expect(bob.getByText('Vous êtes')).toBeVisible();
  });

  test('a second browser opened on the room link', async ({ newContext }) => {
    const alice = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');

    const bob = await (await newContext()).newPage();
    await joinRoom(bob, roomId, 'Bob');

    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await expect(bob.getByText('Alice en ligne')).toBeVisible();
  });
});

test.describe('F1.3 a reloaded tab keeps its pseudo, keys and history', () => {
  test('no new registration, same identity key, history still displayed', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const bobWire = recordWire(bob);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await sendMessage(alice, 'Bob', 'avant le rechargement');
    await expect(bob.getByText('avant le rechargement')).toBeVisible();
    await sendMessage(bob, 'Alice', 'réponse de Bob');
    await expect(alice.getByText('réponse de Bob')).toBeVisible();

    const keysBefore = await readStoredIdentity(bob, roomId, 'Bob');
    const framesBefore = bobWire.frames.length;
    const recordsBefore = await countStoredRecords(bob);

    await bob.reload();
    // No join form: the tab goes straight back into the room as Bob.
    await expect(bob.getByText('Vous êtes')).toBeVisible();
    await expect(bob.getByText('Qui êtes-vous dans cet onglet')).toHaveCount(0);
    await expect(bob.getByText('Alice en ligne')).toBeVisible();
    await expect(bob.getByRole('log', { name: 'Messages' })).toBeVisible();
    expect(await messageTexts(bob)).toEqual(['avant le rechargement', 'réponse de Bob']);

    const keysAfter = await readStoredIdentity(bob, roomId, 'Bob');
    expect(keysAfter).toEqual(keysBefore);
    expect(await countStoredRecords(bob)).toEqual(recordsBefore);

    const afterReload = { frames: bobWire.frames.slice(framesBefore) };
    expect(framesOf(afterReload, 'sent', 'register')).toHaveLength(0);
    expect(framesOf(afterReload, 'sent', 'auth')).toHaveLength(1);

    // Alice reloads too and the conversation carries on.
    await alice.reload();
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    expect(await messageTexts(alice)).toEqual(['avant le rechargement', 'réponse de Bob']);
    await sendMessage(alice, 'Bob', 'après le rechargement');
    await expect(bob.getByText('après le rechargement')).toBeVisible();
  });
});

test.describe('F1.4 a pseudo already taken is refused and nothing is replaced', () => {
  test('second tab of the same browser: the Web Lock refuses, the first tab stays online', async ({
    newContext,
    baseURL,
  }) => {
    const context = await newContext();
    const first = await context.newPage();
    const roomId = await createRoom(first);
    await enterRoom(first, 'Alice');
    const identityBefore = await readStoredIdentity(first, roomId, 'Alice');
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      const before = await spy.snapshot();

      const second = await context.newPage();
      const secondWire = recordWire(second);
      await second.goto(`/r/${roomId}`);
      await submitPseudo(second, 'Alice');

      await expect(second.getByRole('alert').filter({ hasText: 'est déjà utilisé' })).toContainText(
        'Alice',
      );
      await expect(second.getByRole('alert')).toContainText('Choisissez un autre pseudo');
      // Still on the join form: the tab did not enter the room.
      await expect(second.getByRole('button', { name: /^Entrer comme Alice/ })).toBeVisible();
      await expect(second.getByText('Vous êtes')).toHaveCount(0);

      // Nothing was replaced: same keys in the browser, same registration at the relay.
      expect(await readStoredIdentity(second, roomId, 'Alice')).toEqual(identityBefore);
      expect(framesOf(secondWire, 'sent', 'register')).toHaveLength(0);
      const after = await spy.snapshot();
      expect(after.participants.find((p) => p.pseudo === 'Alice')).toEqual(
        before.participants.find((p) => p.pseudo === 'Alice'),
      );

      // The first tab is still online and working.
      await expect(first.getByText('Connecté au relais.')).toBeAttached();
      await expect(first.getByText('Vous êtes')).toBeVisible();
      await expect(first.getByText('Session ouverte dans un autre onglet')).toHaveCount(0);

      // The refused tab can pick another pseudo.
      await enterRoom(second, 'Bob');
      await expect(first.getByRole('option', { name: 'Bob, en ligne' })).toBeAttached();
      await selectPeer(first, 'Bob');
      await sendMessage(first, 'Bob', 'toujours là');
      await expect(second.getByText('toujours là')).toBeVisible();
    } finally {
      spy.close();
    }
  });

  test('another browser: the relay refuses, the first tab stays online', async ({
    newContext,
    baseURL,
  }) => {
    const first = await (await newContext()).newPage();
    const roomId = await createRoom(first);
    await enterRoom(first, 'Alice');
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      const before = await spy.snapshot();
      const registered = before.participants.find((p) => p.pseudo === 'Alice');
      expect(registered).toBeDefined();

      const intruderContext = await newContext();
      const second = await intruderContext.newPage();
      const secondWire = recordWire(second);
      await second.goto(`/r/${roomId}`);
      await submitPseudo(second, 'Alice');

      await expect(second.getByRole('alert').filter({ hasText: 'est déjà utilisé' })).toContainText(
        'Alice',
      );
      await expect(second.getByRole('alert')).toContainText('Choisissez un autre pseudo');
      await expect(second.getByText('Vous êtes')).toHaveCount(0);
      // The relay answered, not only the browser: its refusal is on the wire.
      const refusals = secondWire.frames.filter(
        (frame) => frame.direction === 'received' && frame.json?.type === 'error',
      );
      // The relay refuses the other browser's proof: its key is not the one bound to "Alice".
      expect(refusals.map((frame) => frame.json?.code)).toEqual(['INVALID_CHALLENGE_SIGNATURE']);

      // The relay still holds Alice's original registration, byte for byte.
      const after = await spy.snapshot();
      expect(after.participants.find((p) => p.pseudo === 'Alice')).toEqual(registered);
      expect(after.participants).toHaveLength(2);

      // The first tab is untouched.
      await expect(first.getByText('Connecté au relais.')).toBeAttached();
      await expect(first.getByText('Session ouverte dans un autre onglet')).toHaveCount(0);
      await enterRoom(second, 'Bob');
      await expect(first.getByRole('option', { name: 'Bob, en ligne' })).toBeAttached();
      await selectPeer(first, 'Bob');
      await sendMessage(first, 'Bob', 'toujours en ligne');
      await expect(second.getByText('toujours en ligne')).toBeVisible();
    } finally {
      spy.close();
    }
  });
});

test.describe('F1 edge cases on the join form', () => {
  const invalidPseudos: readonly [string, string][] = [
    ['empty', ''],
    ['spaces only', '   '],
    ['accent', 'Élodie'],
    ['space inside', 'a b'],
    ['25 characters', 'x'.repeat(25)],
    ['markup', '<b>x</b>'],
    ['punctuation', 'Al!ce'],
  ];

  for (const [label, pseudo] of invalidPseudos) {
    test(`an invalid pseudo is explained and nothing is sent (${label})`, async ({
      newContext,
    }) => {
      const page = await (await newContext()).newPage();
      const wire = recordWire(page);
      await createRoom(page);
      await submitPseudo(page, pseudo);

      await expect(
        page.getByText(
          /Indiquez un pseudo|Ce pseudo contient un caractère refusé|Ce pseudo est trop long/,
        ),
      ).toBeVisible();
      await expect(page.getByText('Vous êtes')).toHaveCount(0);
      expect(wire.frames).toHaveLength(0);
    });
  }

  for (const pseudo of ['constructor', '__proto__']) {
    test(`a pseudo named ${pseudo} works like any other`, async ({ newContext }) => {
      const first = await (await newContext()).newPage();
      const roomId = await createRoom(first);
      await enterRoom(first, pseudo);
      await expect(first.getByText('Vous êtes')).toBeVisible();

      const other = await (await newContext()).newPage();
      await joinRoom(other, roomId, 'Bob');
      await expect(first.getByText('Bob en ligne')).toBeVisible();
      await sendMessage(first, 'Bob', 'bonjour');
      await expect(other.getByText('bonjour')).toBeVisible();
      await sendMessage(other, pseudo, 'réponse');
      await expect(first.getByText('réponse')).toBeVisible();

      await first.reload();
      await expect(first.getByText('Bob en ligne')).toBeVisible();
      expect(await messageTexts(first)).toEqual(['bonjour', 'réponse']);
    });
  }

  test('a room link with an invalid identifier shows a clear page', async ({ page }) => {
    for (const path of ['/r/abc', `/r/${'A'.repeat(21)}`, `/r/${'A'.repeat(23)}`]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'Lien de salle invalide' })).toBeVisible();
      await expect(
        page.getByRole('link', { name: 'Retour à l’accueil', exact: true }),
      ).toBeVisible();
    }
  });

  test('leaving the room erases this tab’s data and the other tab sees it go offline', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await sendMessage(alice, 'Bob', 'avant de partir');
    await expect(bob.getByText('avant de partir')).toBeVisible();
    expect((await countStoredRecords(alice)).identity).toBe(1);

    await alice.getByRole('button', { name: 'Plus d’options' }).click();
    await alice.getByRole('button', { name: 'Quitter la salle' }).click();
    await expect(alice.getByRole('heading', { name: 'Quitter la salle ?' })).toBeVisible();
    await alice.getByRole('button', { name: 'Quitter et effacer' }).click();

    await expect(alice).toHaveURL(new URL('/', baseURL).toString());
    expect(await countStoredRecords(alice)).toEqual({ identity: 0, sessions: 0, messages: 0 });
    expect(await readStoredIdentity(alice, roomId, 'Alice')).toBeNull();
    await expect(bob.getByText('Alice hors ligne')).toBeVisible();
  });
});

test.describe('F1 the presence of the correspondent in the header, at every width', () => {
  // Regression: from 640 to about 740 px, the tools of the header left too little room and the
  // presence was cut ("Vous êtes Alice ·" with neither dot nor "Bob en ligne").
  test('from 375 to 1440 px, both tabs read the whole presence of the other, never cut', async ({
    newContext,
  }) => {
    test.setTimeout(120_000);
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    for (const [page, other] of [
      [alice, 'Bob'],
      [bob, 'Alice'],
    ] as const) {
      for (const width of [375, 640, 700, 740, 768, 1023, 1024, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        const presence = page.locator('.room-who__presence');
        await expect(presence).toHaveText(`${other} en ligne`);
        const box = await presence.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const tools = document.querySelector('.topbar__tools')?.getBoundingClientRect();
          return {
            cut: node.scrollWidth > node.clientWidth + 1,
            width: rect.width,
            right: rect.right,
            toolsLeft: tools?.left ?? Infinity,
          };
        });
        expect(box.cut, `${other} at ${String(width)} px: the presence is cut`).toBe(false);
        expect(box.width, `${other} at ${String(width)} px: the presence is shown`).toBeGreaterThan(
          40,
        );
        expect(box.right, `${other} at ${String(width)} px: under the tools`).toBeLessThanOrEqual(
          box.toolsLeft,
        );
        await expect(presence).toBeInViewport({ ratio: 1 });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBe(0);
      }
    }
  });
});
