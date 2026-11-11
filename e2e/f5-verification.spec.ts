/**
 * Acceptance scenarios of F5 (identity verification and the intruder), played
 * in real browsers against the real relay.
 *
 * The safety numbers shown by the pages are checked against a derivation
 * written from the documented format with Node's own HKDF, from the identity
 * keys read in each tab's IndexedDB. The intruder is a third browser tab that
 * enters the room with the advanced role; the new identity key of a verified
 * correspondent is provoked by a raw participant that opens a session under
 * another key. What the relay holds during the attack is read from the
 * snapshots its server view sends, recorded on the wire of every tab.
 */
import type { Page } from '@playwright/test';

import { capture } from './support/evidence.ts';
import { controlRelayLink } from './support/network.ts';
import { RawPeer } from './support/raw-peer.ts';
import { openSessionWithOtherIdentity } from './support/forged-session.ts';
import {
  carriesPlaintext,
  createRoom,
  enterRoom,
  expect,
  framesOf,
  joinRoom,
  messages,
  messageTexts,
  type NewContext,
  readableWords,
  readStoredIdentity,
  recordWire,
  selectPeer,
  sendMessage,
  test,
  type WireLog,
} from './support/room.ts';
import { readServerView, serverPanel } from './support/server-view.ts';
import { wireCarriesBytes } from './support/teaching.ts';
import {
  INTRUDER_FR,
  enterAsIntruder,
  expectedSafetyDigits,
  headerStatus,
  openSafetyNumber,
  readSafetyNumber,
  statusButton,
  submitIntruder,
} from './support/verification.ts';

/** Viewport where the safety number is a side panel. */
const DESKTOP = { width: 1280, height: 900 } as const;

/**
 * Reads the identity public key a tab stored, as bytes.
 *
 * @param page - Any tab of the browser context.
 * @param roomId - Room identifier.
 * @param pseudo - Pseudo of the identity.
 * @returns The 32-byte Ed25519 public key.
 * @throws {Error} When the tab stores no identity for that room and pseudo.
 */
async function identityKeyOf(page: Page, roomId: string, pseudo: string): Promise<Buffer> {
  const stored = await readStoredIdentity(page, roomId, pseudo);
  if (stored === null) {
    throw new Error(`No stored identity for ${pseudo}.`);
  }
  return Buffer.from(stored.identityPublic, 'base64url');
}

/**
 * Opens a room where Alice and Bob have exchanged a first message each way,
 * both at desktop size.
 *
 * @param newContext - Fixture opening an isolated browser context.
 * @returns The room and the two tabs.
 */
async function aliceAndBobTalking(newContext: NewContext): Promise<{
  roomId: string;
  alice: Page;
  bob: Page;
}> {
  const alice = await (await newContext()).newPage();
  const bob = await (await newContext()).newPage();
  await alice.setViewportSize(DESKTOP);
  await bob.setViewportSize(DESKTOP);
  const roomId = await createRoom(alice);
  await enterRoom(alice, 'Alice');
  await joinRoom(bob, roomId, 'Bob');
  await expect(alice.getByText('Bob en ligne')).toBeVisible();
  await sendMessage(alice, 'Bob', 'Bonjour Bob, vérifions nos numéros');
  await expect.poll(() => messageTexts(bob)).toHaveLength(1);
  await sendMessage(bob, 'Alice', 'Bonjour Alice');
  await expect.poll(() => messageTexts(alice)).toHaveLength(2);
  return { roomId, alice, bob };
}

test.describe('F5.1 in a normal conversation the safety number is identical on both sides and can be marked verified', () => {
  test('before any message the number can already be compared; after the first one it can be marked', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    await bob.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    expect(await headerStatus(alice)).toBe('Non vérifié');
    await openSafetyNumber(alice);
    await openSafetyNumber(bob);
    const first = await readSafetyNumber(alice);
    const second = await readSafetyNumber(bob);
    // No message yet: the number comes from the keys the relay announces, and already matches.
    expect(first.text).toContain('Aucun message n’a encore été échangé');
    expect(first.digits).toMatch(/^\d{60}$/);
    expect(second.digits).toBe(first.digits);
    expect(first.digits).toBe(
      expectedSafetyDigits(
        await identityKeyOf(alice, roomId, 'Alice'),
        await identityKeyOf(bob, roomId, 'Bob'),
      ),
    );
    // Marking waits for a session, and says why.
    const mark = alice.getByRole('button', { name: 'Identiques : marquer comme vérifié' });
    await expect(mark).toBeDisabled();
    await expect(alice.locator('.verify')).toContainText(
      'il sera possible après le premier message',
    );
    await capture(alice, 'f5', 'f5-1-preview-before-first-message');

    // The first message opens the session: the number stays the same, and marking is possible.
    await sendMessage(alice, 'Bob', 'Premier message, session ouverte');
    await expect.poll(() => messageTexts(bob)).toHaveLength(1);
    await expect(mark).toBeEnabled();
    expect((await readSafetyNumber(alice)).digits).toBe(first.digits);
    await expect(
      bob.getByRole('button', { name: 'Identiques : marquer comme vérifié' }),
    ).toBeEnabled();
    expect((await readSafetyNumber(bob)).digits).toBe(first.digits);
  });

  test('both sides display the same 60 digits, mark them verified, keep the status after a reload, and can withdraw it', async ({
    newContext,
  }) => {
    const { roomId, alice, bob } = await aliceAndBobTalking(newContext);
    await openSafetyNumber(alice);
    await openSafetyNumber(bob);
    const onAlice = await readSafetyNumber(alice);
    const onBob = await readSafetyNumber(bob);
    expect(onAlice.status).toBe('Non vérifié');
    expect(onAlice.digits).toMatch(/^\d{60}$/);
    expect(onBob.digits).toBe(onAlice.digits);
    // The number is the documented one for these two identity keys, computed outside the app.
    expect(onAlice.digits).toBe(
      expectedSafetyDigits(
        await identityKeyOf(alice, roomId, 'Alice'),
        await identityKeyOf(bob, roomId, 'Bob'),
      ),
    );
    // Shown as 12 groups of 5 digits, with an accessible name.
    await expect(alice.locator('.safety-number__group')).toHaveCount(12);
    await expect(alice.getByLabel('Numéro de sécurité, 12 groupes de 5 chiffres')).toBeVisible();
    await capture(alice, 'f5', 'f5-1-alice-number');
    await capture(bob, 'f5', 'f5-1-bob-number');

    for (const [page, peer] of [
      [alice, 'Bob'],
      [bob, 'Alice'],
    ] as const) {
      await page.getByRole('button', { name: 'Identiques : marquer comme vérifié' }).click();
      await expect(page.locator('.verify__status')).toContainText('Vérifié');
      expect(await headerStatus(page)).toBe('Vérifié');
      await expect(statusButton(page)).toHaveAttribute(
        'aria-label',
        new RegExp(
          String.raw`^Numéro de sécurité avec ${peer}\s:\sVérifié\. Ouvrir la comparaison$`,
        ),
      );
      await expect(page.locator('.verify')).toContainText('Si la clé d’identité');
    }
    await capture(alice, 'f5', 'f5-1-alice-verified');

    // The status survives a reload, with the same number.
    await alice.reload();
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    expect(await headerStatus(alice)).toBe('Vérifié');
    await openSafetyNumber(alice);
    expect((await readSafetyNumber(alice)).digits).toBe(onAlice.digits);
    // Withdrawing is possible, and brings the status back.
    await alice.getByRole('button', { name: 'Retirer la vérification' }).click();
    await expect(alice.locator('.verify__status')).toContainText('Non vérifié');
    expect(await headerStatus(alice)).toBe('Non vérifié');
    await expect(
      alice.getByRole('button', { name: 'Identiques : marquer comme vérifié' }),
    ).toBeEnabled();
    // Bob's own status is his: it did not move.
    expect(await headerStatus(bob)).toBe('Vérifié');
    // "They differ" is a visitor's report, stated with its explanation, and can be undone.
    await alice.getByRole('button', { name: 'Ils diffèrent' }).click();
    expect(await headerStatus(alice)).toBe('Discordant');
    await expect(alice.locator('.verify')).toContainText('Les deux numéros diffèrent');
    await alice.getByRole('button', { name: 'Comparer à nouveau' }).click();
    expect(await headerStatus(alice)).toBe('Non vérifié');
  });
});

test.describe('F5.4 when the identity key of a verified correspondent changes, the status falls back with an alert', () => {
  test('a verified conversation shows “Clé changée”, an alert, and the old and the new number', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    // Carol is a raw participant: she registers with a first identity key.
    const carol = await RawPeer.join(baseURL ?? '', roomId, 'Carol');
    try {
      await expect(alice.getByText('Carol en ligne')).toBeVisible();
      await sendMessage(alice, 'Carol', 'Bonjour Carol, nous nous connaissons');
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
      await openSafetyNumber(alice);
      const registeredKey = Buffer.from(carol.identityPublic, 'base64url');
      const aliceKey = await identityKeyOf(alice, roomId, 'Alice');
      const before = await readSafetyNumber(alice);
      expect(before.digits).toBe(expectedSafetyDigits(aliceKey, registeredKey));
      await alice.getByRole('button', { name: 'Identiques : marquer comme vérifié' }).click();
      await expect(alice.locator('.verify__status')).toContainText('Vérifié');
      expect(await headerStatus(alice)).toBe('Vérifié');
      await expect(alice.getByRole('alert')).toHaveCount(0);
      await capture(alice, 'f5', 'f5-4-verified-before-key-change');

      // Carol now opens a session with Alice under another identity key.
      const forged = await openSessionWithOtherIdentity(
        carol,
        'Alice',
        'Je reviens avec une autre clé',
      );
      await expect(alice.getByText('Je reviens avec une autre clé')).toBeVisible();

      // The status falls back, with an alert that says what happened and offers the comparison.
      await expect.poll(() => headerStatus(alice)).toBe('Clé changée');
      const alert = alice
        .getByRole('alert')
        .filter({ hasText: 'La clé d’identité de Carol a changé' });
      await expect(alert).toBeVisible();
      await expect(alert).toContainText('ne correspond plus à sa clé');
      await expect(alert.getByRole('button', { name: 'Comparer le nouveau numéro' })).toBeVisible();
      await capture(alice, 'f5', 'f5-4-key-changed-alert');
      await expect(statusButton(alice)).toHaveAttribute(
        'aria-label',
        /^Numéro de sécurité avec Carol\s:\sClé changée\. Ouvrir la comparaison$/,
      );

      // Both numbers are shown: the one that had been verified, and the new one.
      await alert.getByRole('button', { name: 'Comparer le nouveau numéro' }).click();
      await expect(alice.locator('.verify')).toContainText('La clé d’identité de Carol a changé');
      const changed = await readSafetyNumber(alice);
      expect(changed.status).toContain('Clé changée');
      expect(changed.compared?.previous).toBe(before.digits);
      expect(changed.compared?.current).toBe(
        expectedSafetyDigits(aliceKey, Buffer.from(forged.identityPublic, 'base64url')),
      );
      expect(changed.compared?.current).not.toBe(changed.compared?.previous);
      await expect(alice.locator('.verify__steps li')).toHaveCount(3);
      await expect(alice.getByText('Numéro vérifié auparavant')).toBeVisible();
      await expect(alice.getByText('Nouveau numéro', { exact: true })).toBeVisible();
      await capture(alice, 'f5', 'f5-4-key-changed-panel');

      // It stays so across a reload (until the visitor decides), and marking is not automatic.
      await alice.reload();
      await expect.poll(() => headerStatus(alice)).toBe('Clé changée');
      await expect(alice.getByRole('alert').filter({ hasText: 'a changé' })).toBeVisible();

      // The visitor decides: mark the new number, and the alert goes away.
      await openSafetyNumber(alice);
      await alice
        .getByRole('button', { name: 'Identiques : marquer le nouveau numéro comme vérifié' })
        .click();
      await expect.poll(() => headerStatus(alice)).toBe('Vérifié');
      await expect(alice.getByRole('alert').filter({ hasText: 'a changé' })).toHaveCount(0);
      expect((await readSafetyNumber(alice)).digits).toBe(changed.compared?.current);
    } finally {
      carol.close();
    }
  });

  test('withdrawing the verification of a changed key, or saying the numbers differ, are both possible', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    const carol = await RawPeer.join(baseURL ?? '', roomId, 'Carol');
    try {
      await expect(alice.getByText('Carol en ligne')).toBeVisible();
      await sendMessage(alice, 'Carol', 'Bonjour Carol');
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
      await openSafetyNumber(alice);
      await alice.getByRole('button', { name: 'Identiques : marquer comme vérifié' }).click();
      await expect.poll(() => headerStatus(alice)).toBe('Vérifié');
      await openSessionWithOtherIdentity(carol, 'Alice', 'Autre clé numéro un');
      await expect.poll(() => headerStatus(alice)).toBe('Clé changée');
      await alice.getByRole('button', { name: 'Ils diffèrent' }).click();
      expect(await headerStatus(alice)).toBe('Discordant');
      await expect(alice.locator('.verify')).toContainText(
        'N’envoyez plus rien dans cette conversation',
      );
      await alice.getByRole('button', { name: 'Comparer à nouveau' }).click();
      expect(await headerStatus(alice)).toBe('Clé changée');
      await alice.getByRole('button', { name: 'Retirer la vérification' }).click();
      await expect.poll(() => headerStatus(alice)).toBe('Non vérifié');
      await expect(alice.getByRole('alert').filter({ hasText: 'a changé' })).toHaveCount(0);
    } finally {
      carol.close();
    }
  });

  test('a key that changes for a conversation never verified raises no alert', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    const carol = await RawPeer.join(baseURL ?? '', roomId, 'Carol');
    try {
      await expect(alice.getByText('Carol en ligne')).toBeVisible();
      await sendMessage(alice, 'Carol', 'Bonjour Carol');
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
      await openSessionWithOtherIdentity(carol, 'Alice', 'Autre clé, jamais vérifiée');
      await expect(alice.getByText('Autre clé, jamais vérifiée')).toBeVisible();
      expect(await headerStatus(alice)).toBe('Non vérifié');
      await expect(alice.getByRole('alert')).toHaveCount(0);
    } finally {
      carol.close();
    }
  });
});

/** Signature of a status badge that does not depend on colour: its words and its icon shape. */
interface BadgeSignature {
  /** Words of the status. */
  readonly words: string;
  /** Markup of the icon, which differs from one status to another. */
  readonly icon: string;
  /** Style of the border, a third cue. */
  readonly border: string;
}

/**
 * Reads what tells a status badge apart without its colour.
 *
 * @param page - Tab showing a conversation, 640 px wide or more.
 * @returns The words, the icon markup and the border style of the header badge.
 */
async function badgeSignature(page: Page): Promise<BadgeSignature> {
  return page.locator('button.verify-status .verify-badge').evaluate((badge) => {
    const style = window.getComputedStyle(badge);
    return {
      words: (badge.querySelector('span')?.textContent ?? '').trim(),
      icon: badge.querySelector('svg')?.innerHTML ?? '',
      border: `${style.borderTopStyle} ${style.borderTopWidth}`,
    };
  });
}

test.describe('F5 the four statuses do not rest on colour alone', () => {
  test('each status has its own words and its own icon, in the header and in the panel', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    const carol = await RawPeer.join(baseURL ?? '', roomId, 'Carol');
    try {
      await expect(alice.getByText('Carol en ligne')).toBeVisible();
      await sendMessage(alice, 'Carol', 'Bonjour Carol');
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
      const seen: Record<string, BadgeSignature> = {};
      seen.unverified = await badgeSignature(alice);
      await openSafetyNumber(alice);
      await alice.getByRole('button', { name: 'Ils diffèrent' }).click();
      seen.mismatch = await badgeSignature(alice);
      await alice.getByRole('button', { name: 'Comparer à nouveau' }).click();
      await alice.getByRole('button', { name: 'Identiques : marquer comme vérifié' }).click();
      await expect.poll(() => headerStatus(alice)).toBe('Vérifié');
      seen.verified = await badgeSignature(alice);
      await openSessionWithOtherIdentity(carol, 'Alice', 'Autre clé pour la comparaison');
      await expect.poll(() => headerStatus(alice)).toBe('Clé changée');
      seen['key-changed'] = await badgeSignature(alice);

      expect(Object.values(seen).map((badge) => badge.words)).toEqual([
        'Non vérifié',
        'Discordant',
        'Vérifié',
        'Clé changée',
      ]);
      // Four different words, four different icons: colour is never the only cue.
      expect(new Set(Object.values(seen).map((badge) => badge.words)).size).toBe(4);
      expect(new Set(Object.values(seen).map((badge) => badge.icon)).size).toBe(4);
      for (const badge of Object.values(seen)) {
        expect(badge.icon.length).toBeGreaterThan(0);
      }
      // The panel repeats the status with the same words and an icon of its own.
      const panelIcon = await alice.locator('.verify__status .verify-badge svg').innerHTML();
      expect(panelIcon).toBe(seen['key-changed'].icon);
      // Seen in greyscale, the status can still be read: the words are on screen.
      await alice.emulateMedia({ forcedColors: 'active' });
      await expect(alice.locator('.verify__status')).toContainText('Clé changée');
      await capture(alice, 'f5', 'f5-statuses-forced-colors');
    } finally {
      carol.close();
    }
  });
});

/** Three tabs of one room: two members and the intruder, with their traffic. */
interface Trio {
  readonly roomId: string;
  readonly alice: Page;
  readonly bob: Page;
  readonly mallory: Page;
  readonly wires: { readonly alice: WireLog; readonly bob: WireLog; readonly mallory: WireLog };
}

/**
 * Opens a room with Alice and Bob online, then lets a third tab enter as the
 * intruder impersonating Bob, and waits until the members are told.
 *
 * @param newContext - Fixture opening an isolated browser context.
 * @param viewport - Size of the three tabs.
 * @param viewport.width - Width in CSS pixels.
 * @param viewport.height - Height in CSS pixels.
 * @returns The room, the three tabs and their recorded traffic.
 */
async function roomWithIntruder(
  newContext: NewContext,
  viewport: { width: number; height: number } = DESKTOP,
): Promise<Trio> {
  const alice = await (await newContext()).newPage();
  const bob = await (await newContext()).newPage();
  const mallory = await (await newContext()).newPage();
  for (const page of [alice, bob, mallory]) {
    await page.setViewportSize(viewport);
  }
  const wires = { alice: recordWire(alice), bob: recordWire(bob), mallory: recordWire(mallory) };
  const roomId = await createRoom(alice);
  await enterRoom(alice, 'Alice');
  await joinRoom(bob, roomId, 'Bob');
  await expect(alice.getByText('Bob en ligne')).toBeVisible();
  await mallory.goto(`/r/${roomId}`);
  await enterAsIntruder(mallory, 'Bob');
  await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
  await expect(bob.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
  return { roomId, alice, bob, mallory, wires };
}

/**
 * Collects every private key of a tab's identity, as hexadecimal.
 *
 * @param page - Tab of the browser context.
 * @param roomId - Room identifier.
 * @param pseudo - Pseudo of the identity.
 * @returns The identity, signed prekey and one-time prekey private keys.
 */
async function privateKeysOf(page: Page, roomId: string, pseudo: string): Promise<string[]> {
  const stored = await readStoredIdentity(page, roomId, pseudo);
  return (stored?.privateKeys ?? []).map((key) => Buffer.from(key, 'base64url').toString('hex'));
}

/**
 * Reads the digits of the safety number a tab shows for its correspondent.
 *
 * @param page - Tab showing a conversation, desktop size.
 * @returns The 60 digits.
 */
async function shownDigits(page: Page): Promise<string> {
  await openSafetyNumber(page);
  const read = await readSafetyNumber(page);
  if (read.digits === null) {
    throw new Error(`No number shown: ${read.text}`);
  }
  return read.digits;
}

test.describe('F5.2 with the intruder in the room before the conversation opens, the numbers differ and the interface says why', () => {
  test('Alice and Bob see two different numbers; each is the right one for the keys that tab received', async ({
    newContext,
  }) => {
    const { roomId, alice, bob, mallory } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Pour Bob, croit Alice ZXQ-5301');
    await expect(messages(mallory)).toHaveCount(1);

    const onAlice = await shownDigits(alice);
    const onBob = await shownDigits(bob);
    const onMallory = await shownDigits(mallory);
    await capture(alice, 'f5', 'f5-2-alice-number-with-intruder');
    await capture(bob, 'f5', 'f5-2-bob-number');
    expect(onAlice).not.toBe(onBob);

    // Re-derived outside the app from the identity keys stored in each tab.
    const keyAlice = await identityKeyOf(alice, roomId, 'Alice');
    const keyBob = await identityKeyOf(bob, roomId, 'Bob');
    const keyMallory = await identityKeyOf(mallory, roomId, INTRUDER_FR);
    expect(onBob).toBe(expectedSafetyDigits(keyAlice, keyBob));
    // Alice holds the intruder's key as if it were Bob's: her number is the one she shares with the intruder.
    expect(onAlice).toBe(expectedSafetyDigits(keyAlice, keyMallory));
    expect(onMallory).toBe(onAlice);

    // The visitor compares, says "they differ", and the interface explains why.
    await alice.getByRole('button', { name: 'Ils diffèrent' }).click();
    expect(await headerStatus(alice)).toBe('Discordant');
    await expect(alice.locator('.verify')).toContainText('Les deux numéros diffèrent');
    await expect(alice.locator('.verify')).toContainText(
      'La clé reçue pour Bob n’est pas la sienne : un intermédiaire a pu la substituer.',
    );
    await alice.locator('.verify__why summary').click();
    await expect(alice.locator('.verify__why')).toContainText(
      'Si le relais a remis à l’un de vous la clé d’un tiers, les deux calculs ne portent plus sur les mêmes clés et les numéros diffèrent.',
    );
    await capture(alice, 'f5', 'f5-2-alice-says-they-differ');
    // The interface itself already names the cause, before any comparison.
    await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
    await expect(
      alice.getByText('C’est la démonstration annoncée, pas une attaque cachée'),
    ).toBeVisible();
    // The "Compare the numbers" shortcut of the announcement leads to the panel.
    await alice.getByRole('button', { name: 'Fermer' }).click();
    await alice.getByRole('button', { name: 'Comparer les numéros' }).click();
    await expect(alice.locator('.verify')).toBeVisible();
  });

  test('the numbers already differ before the first message, from the keys the relay announces', async ({
    newContext,
  }) => {
    const { roomId, alice, bob } = await roomWithIntruder(newContext);
    const onAlice = await shownDigits(alice);
    const onBob = await shownDigits(bob);
    expect(onAlice).not.toBe(onBob);
    expect((await readSafetyNumber(alice)).text).toContain('Aucun message n’a encore été échangé');
    expect(onBob).toBe(
      expectedSafetyDigits(
        await identityKeyOf(alice, roomId, 'Alice'),
        await identityKeyOf(bob, roomId, 'Bob'),
      ),
    );
  });

  test('a reload keeps the divergence and the announcement; the visitor’s report is not kept', async ({
    newContext,
  }) => {
    const { alice, bob, mallory } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Avant le rechargement ZXQ-5302');
    await expect(messages(mallory)).toHaveCount(1);
    const before = await shownDigits(alice);
    await alice.getByRole('button', { name: 'Ils diffèrent' }).click();
    expect(await headerStatus(alice)).toBe('Discordant');
    await alice.reload();
    await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
    expect(await shownDigits(alice)).toBe(before);
    expect(await shownDigits(alice)).not.toBe(await shownDigits(bob));
    // Said in words: the report "they differ" is a visitor's action, forgotten with the page.
    expect(await headerStatus(alice)).toBe('Non vérifié');
  });
});

test.describe('F5.3 in a session with the intruder, Alice writes, the intruder reads, Bob receives nothing', () => {
  test('the intruder’s tab shows the message, tagged as intercepted; Bob’s tab and wire hold nothing', async ({
    newContext,
  }) => {
    const { roomId, alice, bob, mallory, wires } = await roomWithIntruder(newContext);
    const secret = 'Rendez-vous à minuit ZXQ-5303 derrière la gare';
    await sendMessage(alice, 'Bob', secret);
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
    await expect(messages(mallory)).toHaveCount(1);
    await capture(mallory, 'f5', 'f5-3-intruder-reads');
    await capture(bob, 'f5', 'f5-3-bob-receives-nothing');

    // The intruder reads it, from Alice, with the mark that it was meant for Bob.
    expect(await messageTexts(mallory)).toEqual([secret]);
    const intercepted = messages(mallory).first();
    await expect(intercepted).toContainText('Alice');
    await expect(intercepted).toContainText('Intercepté, destiné à Bob');
    await expect(mallory.locator('.intruder-band')).toContainText('Vous êtes l’intrus');
    await expect(mallory.locator('.intruder-band')).toContainText('destinés à Bob');

    // Bob receives nothing, not even a rejection, and nothing was delivered to his connection.
    await bob.waitForTimeout(1500);
    await expect(messages(bob)).toHaveCount(0);
    await expect(bob.locator('.message--rejected')).toHaveCount(0);
    expect(framesOf(wires.bob, 'received', 'envelope.deliver')).toHaveLength(0);
    expect(await bob.locator('body').innerText()).not.toContain('ZXQ-5303');
    // The relay delivered it to the intruder, once, then forgot it.
    const toMallory = framesOf(wires.mallory, 'received', 'envelope.deliver');
    expect(toMallory).toHaveLength(1);
    expect(toMallory[0]?.sender).toBe('Alice');
    expect(carriesPlaintext(wires.mallory, secret)).toBe(false);
    expect(carriesPlaintext(wires.bob, secret)).toBe(false);
    expect(carriesPlaintext(wires.alice, secret)).toBe(false);
    // A second and a third message follow the same road.
    await sendMessage(alice, 'Bob', 'Deuxième message ZXQ-5304');
    await sendMessage(alice, 'Bob', 'Troisième message ZXQ-5305');
    await expect.poll(() => messageTexts(mallory)).toHaveLength(3);
    await expect(messages(bob)).toHaveCount(0);
    expect(framesOf(wires.bob, 'received', 'envelope.deliver')).toHaveLength(0);
    expect(roomId).toHaveLength(22);
  });

  test('the target is cut off: even a reply from Bob finds no session, and Bob’s own tab is only told through the announcement', async ({
    newContext,
  }) => {
    const { alice, bob, mallory } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Pour Bob ZXQ-5306');
    await expect(messages(mallory)).toHaveCount(1);
    // Bob writes to Alice: that direction is not diverted (the intruder only takes what is sent to Bob).
    await sendMessage(bob, 'Alice', 'Bob écrit à Alice ZXQ-5307');
    await expect(alice.getByText('Bob écrit à Alice ZXQ-5307')).toBeVisible();
    await expect(messages(mallory)).toHaveCount(1);
    // The announcement is what Bob has: it is there, and it says what the relay is doing.
    await expect(bob.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
  });

  test('reloading the intruder’s tab keeps its role, its messages and the interception tag', async ({
    newContext,
  }) => {
    const { alice, mallory } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Avant le rechargement ZXQ-5308');
    await expect(messages(mallory)).toHaveCount(1);
    await mallory.reload();
    await expect(mallory.locator('.intruder-band')).toContainText('Vous êtes l’intrus');
    await expect(messages(mallory)).toHaveCount(1);
    await expect(messages(mallory).first()).toContainText('Intercepté, destiné à Bob');
    await sendMessage(alice, 'Bob', 'Après le rechargement ZXQ-5309');
    await expect.poll(() => messageTexts(mallory)).toHaveLength(2);
  });
});

test.describe('F5 during the attack the relay holds no private key, and the malicious mode is announced', () => {
  test('no private key of any tab is on any wire, and the relay’s own snapshot lists public values only', async ({
    newContext,
  }) => {
    const { roomId, alice, bob, mallory, wires } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Pendant l’attaque ZXQ-5310');
    await expect(messages(mallory)).toHaveCount(1);
    // A fresh snapshot of the relay's tables, taken while the attack is on, from the intruder's own tab.
    await mallory.reload();
    await expect(serverPanel(mallory).locator('.relay__row')).toHaveCount(3);

    const identities = {
      Alice: { page: alice, pseudo: 'Alice' },
      Bob: { page: bob, pseudo: 'Bob' },
      Intrus: { page: mallory, pseudo: INTRUDER_FR },
    } as const;
    const everyPrivateKey: string[] = [];
    for (const { page, pseudo } of Object.values(identities)) {
      const keys = await privateKeysOf(page, roomId, pseudo);
      expect(keys.length).toBeGreaterThan(10);
      everyPrivateKey.push(...keys);
    }
    // Control: the search does find a public key that did travel.
    const alicePublic = (await identityKeyOf(alice, roomId, 'Alice')).toString('hex');
    expect(wireCarriesBytes(wires.mallory, alicePublic)).toBe(true);
    for (const [name, wire] of Object.entries(wires)) {
      for (const key of everyPrivateKey) {
        expect(wireCarriesBytes(wire, key), `a private key travelled on ${name}'s wire`).toBe(
          false,
        );
      }
    }

    // What the relay says it holds: three rows, public values, the intruder named, the target named.
    const snapshots = framesOf(wires.mallory, 'received', 'serverview.snapshot');
    const latest = snapshots.at(-1);
    expect(latest).toBeDefined();
    const raw = JSON.stringify(latest);
    // Field names and words only: a short word could turn up by chance in the random keys.
    expect(readableWords(latest)).not.toMatch(/private|secret|seed|^sk$/im);
    const room = latest?.room as { impersonationTarget?: string | null } | undefined;
    expect(room?.impersonationTarget).toBe('Bob');
    const participants = latest?.participants as {
      pseudo: string;
      role: string;
      identityKey: string;
    }[];
    expect(participants.map((row) => [row.pseudo, row.role]).sort()).toEqual(
      [
        ['Alice', 'member'],
        ['Bob', 'member'],
        [INTRUDER_FR, 'intruder'],
      ].sort(),
    );
    const publicKeys = new Set(
      participants.flatMap((row) => [
        row.identityKey,
        (row as unknown as { signedPrekey: { publicKey: string } }).signedPrekey.publicKey,
      ]),
    );
    // Every value the size of a key is a public key; signatures are twice as long and are not keys.
    const quoted = [...raw.matchAll(/"([A-Za-z0-9_-]+)"/g)].map((match) => match[1] ?? '');
    const keySized = quoted.filter((value) => value.length === 43);
    expect(keySized.length).toBeGreaterThanOrEqual(6);
    for (const token of keySized) {
      expect(
        publicKeys.has(token),
        `unexpected key-sized value in the relay snapshot: ${token}`,
      ).toBe(true);
    }
    // And what the panel shows is the same: the three rows, no secret.
    const panel = await readServerView(mallory);
    expect(panel.participants.map((row) => row.pseudo).sort()).toEqual(
      ['Alice', 'Bob', INTRUDER_FR].sort(),
    );
    for (const key of everyPrivateKey) {
      expect(panel.html.includes(Buffer.from(key, 'hex').toString('base64url'))).toBe(false);
    }
  });

  test('the malicious mode is announced to the members and written in every server view', async ({
    newContext,
  }) => {
    const { alice, bob, mallory } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Annonce ZXQ-5311');
    await expect(messages(mallory)).toHaveCount(1);
    const malicious =
      'Mode malveillant : le relais sert les clés de l’intrus à la place de celles de Bob et lui détourne les enveloppes qui lui sont destinées.';
    for (const page of [alice, bob, mallory]) {
      await expect(serverPanel(page).locator('.relay__malicious')).toContainText(malicious);
      expect((await readServerView(page)).malicious).toBe(malicious);
    }
    // The intruder is tagged as such among the participants.
    const panel = await readServerView(bob);
    expect(panel.participants.find((row) => row.pseudo === INTRUDER_FR)?.role).toBe('intrus');
    expect(panel.participants.find((row) => row.pseudo === 'Alice')?.role).toBeNull();
    // The journal of the members, open before the intruder came, tells the whole story.
    const lines = (await readServerView(alice)).journal.map((line) => line.text);
    expect(lines).toEqual(
      expect.arrayContaining([
        'inscription Intrus · rôle intrus',
        'mode malveillant · Intrus se fait passer pour Bob',
        'lot de Bob remis à Alice · clé n°1 supprimée · remplacé par le lot d’Intrus',
        expect.stringMatching(/^remise à Intrus #[0-9a-f]{4} · détournée, destinée à Bob$/),
        expect.stringMatching(/^accusé Intrus #[0-9a-f]{4} · supprimée$/),
      ]),
    );
    // The members' banner is a permanent, explicit warning, and can be hidden by the visitor.
    for (const page of [alice, bob]) {
      const banner = page.locator('.banner', { hasText: 'Un intrus est dans la salle' });
      await expect(banner).toContainText('pas une attaque cachée');
    }
    await capture(alice, 'f5', 'f5-malicious-mode-announced');
    await alice.getByRole('button', { name: 'Masquer' }).click();
    await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toHaveCount(0);
    // The server view still says it, so hiding the banner hides nothing.
    await expect(serverPanel(alice).locator('.relay__malicious')).toContainText('Mode malveillant');
    await expect(bob.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
  });

  test('an intruder driven by a raw client is exempt from its own diversion and named in the views', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    const mallory = await RawPeer.join(baseURL ?? '', roomId, INTRUDER_FR, {
      intruderTarget: 'Bob',
    });
    try {
      await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
      await expect(bob.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
      // The intruder's own request for Bob's bundle is not diverted: it gets Bob's real keys.
      const realBob = await mallory.requestBundle('Bob');
      expect(realBob?.identityKey).toBe(
        (await identityKeyOf(bob, roomId, 'Bob')).toString('base64url'),
      );
      const aliceView = await readServerView(alice);
      expect(aliceView.malicious).toContain('Mode malveillant');
      expect(aliceView.participants.find((row) => row.pseudo === INTRUDER_FR)?.role).toBe('intrus');
    } finally {
      mallory.close();
    }
  });
});

test.describe('F5 refusals: absent target, second intruder, intruder aimed at itself', () => {
  test('an absent target is refused with a clear message, nothing is registered, and a present target then works', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const mallory = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await mallory.goto(`/r/${roomId}`);
    await submitIntruder(mallory, 'Bob');
    const alert = mallory
      .getByRole('alert')
      .filter({ hasText: 'n’est pas inscrit dans cette salle' });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(
      '« Bob » n’est pas inscrit dans cette salle : la cible doit y être entrée avant l’intrus. Choisissez un participant présent.',
    );
    await capture(mallory, 'f5', 'f5-refusal-absent-target');
    // Still on the entry form, with the intruder card chosen, so the visitor can fix it.
    await expect(mallory.getByText('Qui êtes-vous dans cet onglet')).toBeVisible();
    await expect(mallory.getByRole('radio', { name: /Intrus/ }).first()).toBeChecked();
    // Nothing happened in the room: no intruder, no malicious mode, Alice is told nothing.
    await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(1);
    await expect(serverPanel(alice).locator('.relay__malicious')).toHaveCount(0);
    await expect(alice.getByText('Un intrus est dans la salle')).toHaveCount(0);

    // A present target is accepted from the same form.
    await submitIntruder(mallory, 'Alice');
    await expect(mallory.getByText('Connecté au relais.')).toBeAttached();
    await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
    await expect(serverPanel(alice).locator('.relay__malicious')).toContainText('celles d’Alice');
  });

  test('the relay refuses an absent target and a second intruder with their own codes', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await expect(
      RawPeer.join(baseURL ?? '', roomId, 'Raw1', { intruderTarget: 'Nobody' }),
    ).rejects.toThrow('INVALID_INTRUDER_TARGET');
    const first = await RawPeer.join(baseURL ?? '', roomId, 'Raw2', { intruderTarget: 'Alice' });
    try {
      await expect(
        RawPeer.join(baseURL ?? '', roomId, 'Raw3', { intruderTarget: 'Alice' }),
      ).rejects.toThrow('INTRUDER_ALREADY_PRESENT');
    } finally {
      first.close();
    }
  });

  test('a second intruder is refused with a message that says the room already has one (English tab, whose intruder has another pseudo)', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const first = await (await newContext()).newPage();
    const second = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await first.goto(`/r/${roomId}`);
    await enterAsIntruder(first, 'Alice');
    await second.goto('/');
    await second.getByRole('radio', { name: 'English' }).check({ force: true });
    await second.goto(`/r/${roomId}`);
    await second.locator('details.join__advanced summary').click();
    await second.locator('details.join__advanced label', { hasText: 'Intruder' }).first().click();
    await second.locator('details.join__advanced label', { hasText: 'Alice' }).first().click();
    await second.getByRole('button', { name: /^Enter as/ }).click();
    const alert = second.getByRole('alert').filter({ hasText: 'already has its intruder' });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(
      'This room already has its intruder: there can be only one. Enter as a participant.',
    );
    await capture(second, 'f5', 'f5-refusal-second-intruder-en');
  });

  test('a second intruder in the same language is refused for its pseudo being taken: the message must say why', async ({
    newContext,
  }) => {
    // The pseudo of the intruder is fixed, so "choose another pseudo" cannot be followed: the
    // refusal says that the room already has its intruder, and never asks for another pseudo.
    const alice = await (await newContext()).newPage();
    const first = await (await newContext()).newPage();
    const second = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await first.goto(`/r/${roomId}`);
    await enterAsIntruder(first, 'Alice');
    await second.goto(`/r/${roomId}`);
    await submitIntruder(second, 'Alice');
    const alert = second.getByRole('alert').filter({ hasText: 'déjà son intrus' });
    await expect(alert).toBeVisible({ timeout: 3000 });
    await expect(alert).toHaveText(
      'Cette salle a déjà son intrus : il ne peut y en avoir qu’un. Entrez comme participant.',
    );
    await expect(second.getByText(/Choisissez un autre pseudo/)).toHaveCount(0);
  });

  test('an intruder aimed at its own pseudo is refused with a message about the target, not about characters', async ({
    newContext,
  }) => {
    // The refusal speaks of the target, never of an invalid character in the pseudo.
    const alice = await (await newContext()).newPage();
    const mallory = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await mallory.goto(`/r/${roomId}`);
    await submitIntruder(mallory, INTRUDER_FR);
    await expect(
      mallory.getByText(
        'L’intrus ne peut pas se viser lui-même : choisissez un participant déjà entré dans la salle.',
      ),
    ).toBeVisible();
    await expect(mallory.getByText(/caractère refusé/)).toHaveCount(0);
  });
});

test.describe('F5 edge cases: odd pseudos, English, narrow screens, keyboard, relay cut', () => {
  test('a message from the intruder can be opened from the banner that announces it, and says what it is', async ({
    newContext,
  }) => {
    // The banner "New message from Intrus" offers "Show the conversation", and that button must
    // show the intruder's conversation, not an empty screen. The intruder writes under its own name, Intrus, never as Bob: the relay
    // does not rewrite senders (D10). Its reply in the session Alice opened believing it was
    // Bob's cannot be read by Alice (no session with Intrus), and her tab says so; a message it
    // writes in a session of its own, to Bob, is read in clear.
    const { alice, bob, mallory } = await roomWithIntruder(newContext);
    await sendMessage(alice, 'Bob', 'Pour Bob ZXQ-5404');
    await expect(messages(mallory)).toHaveCount(1);
    await sendMessage(mallory, 'Alice', 'Je suis le vrai Bob ZXQ-5405');
    await expect(alice.getByText('Nouveau message de Intrus')).toBeVisible();
    await alice.getByRole('button', { name: 'Afficher la conversation' }).click();
    // Shown under the intruder's own name, never as Bob's, with the reason it cannot be read.
    await expect(alice.getByRole('heading', { level: 1 })).toHaveText('Conversation avec Intrus');
    await expect(alice.getByRole('textbox', { name: 'Message pour Intrus' })).toBeFocused();
    await expect(messages(alice)).toHaveCount(1);
    await expect(messages(alice).first()).toContainText(
      'Message rejeté : aucune session n’existe avec cet expéditeur.',
    );
    await expect(alice.getByText('Je suis le vrai Bob ZXQ-5405')).toHaveCount(0);
    await expect(alice.getByText('Nouveau message de Intrus')).toHaveCount(0);
    // Back to Bob from the picker, which now offers the intruder too.
    await selectPeer(alice, 'Bob');
    await expect(alice.getByText('Pour Bob ZXQ-5404')).toBeVisible();

    await selectPeer(mallory, 'Bob');
    await sendMessage(mallory, 'Bob', 'Bonjour Bob, ici Intrus ZXQ-5406');
    await expect(bob.getByText('Nouveau message de Intrus')).toBeVisible();
    await bob.getByRole('button', { name: 'Afficher la conversation' }).click();
    await expect(bob.getByText('Bonjour Bob, ici Intrus ZXQ-5406')).toBeVisible({ timeout: 3000 });
    await expect(bob.getByRole('textbox', { name: 'Message pour Intrus' })).toBeFocused();
    await capture(bob, 'f5', 'f5-intruder-message-opened');
  });

  test('375 px, intruder tab cut from the relay: the correspondent picker reads in full ("Alice, présence inconnue")', async ({
    newContext,
  }) => {
    // Regression: next to the brand and the menu, the picker had about 135 px and cut its label.
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const mallory = await (await newContext()).newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    const link = await controlRelayLink(mallory);
    await mallory.goto(`/r/${roomId}`);
    await enterAsIntruder(mallory, 'Bob');
    await mallory.setViewportSize({ width: 375, height: 812 });
    link.cut();
    await expect(mallory.getByText('Connexion au relais perdue').first()).toBeVisible();
    const picker = mallory.getByRole('combobox', { name: 'Correspondant' });
    await picker.selectOption({ label: 'Alice, présence inconnue' });
    await expect(picker.locator('option:checked')).toHaveText('Alice, présence inconnue');
    await capture(mallory, 'f5', 'f5-intruder-picker-375');
    const fit = await picker.evaluate((select: HTMLSelectElement) => {
      // The same select, free of the header, takes the width of its widest option.
      const free = select.cloneNode(true) as HTMLSelectElement;
      free.classList.add('room-who__picker');
      document.body.append(free);
      const natural = free.getBoundingClientRect().width;
      free.remove();
      const rect = select.getBoundingClientRect();
      const clip = select.parentElement?.getBoundingClientRect();
      return {
        natural,
        width: rect.width,
        right: rect.right,
        clipRight: clip?.right ?? Infinity,
        viewport: document.documentElement.clientWidth,
      };
    });
    expect(fit.width, 'the picker keeps its natural width').toBeGreaterThanOrEqual(fit.natural - 1);
    expect(fit.right, 'nothing of it is clipped').toBeLessThanOrEqual(fit.clipRight + 1);
    expect(fit.right, 'inside the screen').toBeLessThanOrEqual(fit.viewport);
    // The menu and the brand stay on the first line, reachable.
    await expect(mallory.getByRole('button', { name: 'Plus d’options' })).toBeInViewport();
    link.restore();
  });

  test('pseudos named constructor and __proto__, with the intruder aimed at __proto__', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const mallory = await (await newContext()).newPage();
    const errors: string[] = [];
    for (const page of [alice, bob, mallory]) {
      await page.setViewportSize(DESKTOP);
      page.on('pageerror', (error) => errors.push(error.message));
    }
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'constructor');
    await joinRoom(bob, roomId, '__proto__');
    await expect(alice.getByText('__proto__ en ligne')).toBeVisible();
    await mallory.goto(`/r/${roomId}`);
    await enterAsIntruder(mallory, '__proto__');
    await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();
    await sendMessage(alice, '__proto__', 'Au pseudo piégé ZXQ-5401');
    await expect(messages(mallory)).toHaveCount(1);
    await expect(messages(mallory).first()).toContainText('Intercepté, destiné à __proto__');
    await expect(mallory.locator('.intruder-band')).toContainText('destinés à __proto__');
    await expect(messages(bob)).toHaveCount(0);

    const onAlice = await shownDigits(alice);
    const onBob = await shownDigits(bob);
    expect(onAlice).not.toBe(onBob);
    expect(onBob).toBe(
      expectedSafetyDigits(
        await identityKeyOf(alice, roomId, 'constructor'),
        await identityKeyOf(bob, roomId, '__proto__'),
      ),
    );
    expect(onAlice).toBe(
      expectedSafetyDigits(
        await identityKeyOf(alice, roomId, 'constructor'),
        await identityKeyOf(mallory, roomId, INTRUDER_FR),
      ),
    );
    await expect(serverPanel(bob).locator('.relay__malicious')).toContainText(
      'celles de __proto__',
    );
    expect(errors).toEqual([]);
  });

  test('English: statuses, announcement, intruder band and the refusal explanations are translated', async ({
    newContext,
  }) => {
    const pages: Page[] = [];
    const enter = async (index: number, pseudo: string, advanced: string | null): Promise<void> => {
      const page = await (await newContext()).newPage();
      pages[index] = page;
      await page.setViewportSize(DESKTOP);
      if (index === 0) {
        await page.goto('/');
        await page.getByRole('radio', { name: 'English' }).check({ force: true });
        await page.getByRole('button', { name: 'Create a room' }).click();
      } else {
        await pages[0]?.waitForURL(/\/r\//);
        await page.goto('/');
        await page.getByRole('radio', { name: 'English' }).check({ force: true });
        await page.goto(new URL(pages[0]?.url() ?? '').pathname);
      }
      if (advanced === null) {
        await page.locator('.join__choices label', { hasText: pseudo }).click();
        await page.getByRole('button', { name: `Enter as ${pseudo}` }).click();
      } else {
        await page.locator('details.join__advanced summary').click();
        await page.locator('details.join__advanced label', { hasText: 'Intruder' }).first().click();
        await page.locator('details.join__advanced label', { hasText: advanced }).first().click();
        await page.getByRole('button', { name: 'Enter as Intruder' }).click();
      }
      await expect(page.getByText('Connected to the relay.')).toBeAttached();
    };
    await enter(0, 'Alice', null);
    await enter(1, 'Bob', null);
    await enter(2, 'Intruder', 'Bob');
    const [alice, bob, mallory] = pages;
    if (alice === undefined || bob === undefined || mallory === undefined) {
      throw new Error('Three tabs were expected.');
    }
    await expect(alice.getByText('An intruder is in the room: Intruder')).toBeVisible();
    await expect(mallory.locator('.intruder-band')).toContainText('You are the intruder');
    const field = alice.getByRole('textbox', { name: 'Message to Bob' });
    await field.fill('English interception ZXQ-5402');
    await field.press('Enter');
    await expect(messages(mallory)).toHaveCount(1);
    await expect(messages(mallory).first()).toContainText('Intercepted, meant for Bob');
    await expect(serverPanel(alice).locator('.relay__malicious')).toContainText(
      "Malicious mode: the relay serves the intruder's keys instead of those of Bob",
    );

    expect(await headerStatus(alice)).toBe('Not verified');
    await openSafetyNumber(alice);
    await alice.getByRole('button', { name: 'They differ' }).click();
    expect(await headerStatus(alice)).toBe('Mismatch');
    await expect(alice.locator('.verify')).toContainText('The two numbers differ');
    await alice.locator('.verify__why summary').click();
    await expect(alice.locator('.verify__why')).toContainText(
      "If the relay handed one of you a third party's key",
    );
    await capture(alice, 'f5', 'f5-edge-english-mismatch');
    // No French is left in the verification panel.
    expect((await readSafetyNumber(alice)).text).not.toMatch(/\b(clé|numéro|diffèrent|vérifié)\b/i);
  });

  test('800 px and 375 px: the safety number opens as a full-screen dialog that fits, closes with Escape and gives the focus back', async ({
    newContext,
    baseURL,
  }) => {
    for (const viewport of [
      { width: 800, height: 900 },
      { width: 375, height: 812 },
    ]) {
      const alice = await (await newContext()).newPage();
      await alice.setViewportSize(viewport);
      const roomId = await createRoom(alice);
      await enterRoom(alice, 'Alice');
      const carol = await RawPeer.join(baseURL ?? '', roomId, 'Carol');
      try {
        await expect(alice.getByText('Carol en ligne')).toBeAttached();
        await sendMessage(alice, 'Carol', 'Petit écran');
        await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
        const narrow = viewport.width < 640;
        const opener = narrow
          ? alice.getByRole('button', { name: 'Plus d’options' })
          : statusButton(alice);
        await opener.click();
        if (narrow) {
          await alice.getByRole('button', { name: /^Numéro de sécurité avec Carol/ }).click();
        }
        const dialog = alice.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAccessibleName('Numéro de sécurité avec Carol');
        const read = await readSafetyNumber(alice);
        expect(read.digits).toMatch(/^\d{60}$/);
        // The number fits: four groups a row, nothing past the screen edge.
        const rows = await alice.locator('.safety-number__group').evaluateAll((groups) => ({
          tops: new Set(groups.map((group) => Math.round(group.getBoundingClientRect().top))).size,
          right: Math.max(...groups.map((group) => group.getBoundingClientRect().right)),
        }));
        expect(rows.right).toBeLessThanOrEqual(viewport.width);
        if (narrow) {
          expect(rows.tops).toBe(3);
        }
        expect(
          await alice.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBe(0);
        await capture(alice, 'f5', `f5-edge-${String(viewport.width)}px-dialog`);

        // Marking works from the dialog, and the status words are on screen.
        await alice.getByRole('button', { name: 'Identiques : marquer comme vérifié' }).click();
        await expect(alice.locator('.verify__status')).toContainText('Vérifié');
        // Escape closes; the focus returns to what opened it.
        await alice.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(opener).toBeFocused();
        if (!narrow) {
          expect(await headerStatus(alice)).toBe('Vérifié');
        } else {
          await opener.click();
          await expect(
            alice.getByRole('button', { name: /^Numéro de sécurité avec Carol\s:\sVérifié/ }),
          ).toBeVisible();
          // Close the menu again: it would cover the alert below.
          await alice.keyboard.press('Escape');
          await expect(opener).toHaveAttribute('aria-expanded', 'false');
        }

        // Key changed at this width: both numbers fit, the alert is readable.
        await openSessionWithOtherIdentity(carol, 'Alice', 'Autre clé petit écran');
        await expect(
          alice.getByRole('alert').filter({ hasText: 'La clé d’identité de Carol a changé' }),
        ).toBeVisible();
        await capture(alice, 'f5', `f5-edge-${String(viewport.width)}px-key-changed`);
        expect(
          await alice.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBe(0);
        await alice.getByRole('button', { name: 'Comparer le nouveau numéro' }).click();
        const compared = await readSafetyNumber(alice);
        expect(compared.compared?.previous).toMatch(/^\d{60}$/);
        expect(compared.compared?.current).toMatch(/^\d{60}$/);
        const farthest = await alice
          .locator('.verify__compare .safety-number__group')
          .evaluateAll((groups) =>
            Math.max(...groups.map((group) => group.getBoundingClientRect().right)),
          );
        expect(farthest).toBeLessThanOrEqual(viewport.width);
      } finally {
        carol.close();
      }
    }
  });

  test('keyboard only: open the safety number, mark it verified, close it, and find the focus where it was', async ({
    newContext,
  }) => {
    const { alice } = await aliceAndBobTalking(newContext);
    /**
     * Presses Tab until the focused element matches a selector.
     *
     * @param selector - CSS selector of the wanted element.
     * @param limit - Most Tab presses.
     */
    const tabTo = async (selector: string, limit = 60): Promise<void> => {
      for (let step = 0; step < limit; step += 1) {
        await alice.keyboard.press('Tab');
        if (
          await alice.evaluate((css) => document.activeElement?.matches(css) ?? false, selector)
        ) {
          return;
        }
      }
      throw new Error(`The keyboard never reached ${selector}`);
    };
    await alice.locator('body').click({ position: { x: 5, y: 5 } });
    await tabTo('button.verify-status');
    expect(
      await alice.evaluate(() => {
        const style = window.getComputedStyle(document.activeElement ?? document.body);
        return style.outlineStyle !== 'none' || style.boxShadow !== 'none';
      }),
    ).toBe(true);
    await alice.keyboard.press('Enter');
    await expect(alice.locator('.verify')).toBeVisible();
    await tabTo('.verify__actions button');
    expect(await alice.evaluate(() => document.activeElement?.textContent)).toMatch(
      /Identiques\s:\smarquer comme vérifié/,
    );
    await alice.keyboard.press('Enter');
    await expect.poll(() => headerStatus(alice)).toBe('Vérifié');
    // The focus did not fall to the page: it moved to the new status, which is read first.
    expect(await alice.evaluate(() => document.activeElement?.closest('.verify') !== null)).toBe(
      true,
    );
    // Backwards to the close button at the top of the panel.
    for (let step = 0; step < 10; step += 1) {
      await alice.keyboard.press('Shift+Tab');
      if (
        await alice.evaluate(() => document.activeElement?.matches('.verify-side__head button'))
      ) {
        break;
      }
    }
    expect(await alice.evaluate(() => document.activeElement?.textContent)).toBe('Fermer');
    await alice.keyboard.press('Enter');
    await expect(alice.locator('.verify')).toHaveCount(0);
    await expect(statusButton(alice)).toBeFocused();
  });

  test('the intruder’s tab is cut and restored: the message written meanwhile reaches it, and Bob still gets nothing', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const mallory = await (await newContext()).newPage();
    for (const page of [alice, bob, mallory]) {
      await page.setViewportSize(DESKTOP);
    }
    const link = await controlRelayLink(mallory);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await mallory.goto(`/r/${roomId}`);
    await enterAsIntruder(mallory, 'Bob');
    await expect(alice.getByText('Un intrus est dans la salle : Intrus')).toBeVisible();

    link.cut();
    await expect(mallory.getByText('Connexion au relais perdue').first()).toBeVisible();
    await sendMessage(alice, 'Bob', 'Pendant la coupure de l’intrus ZXQ-5403');
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
    await alice.waitForTimeout(1500);
    // The envelope waits at the relay; Bob, online, is not served it.
    await expect(messages(bob)).toHaveCount(0);
    await expect(serverPanel(bob).locator('.relay__row--pending')).toHaveCount(1);
    link.restore();
    await expect
      .poll(() => messageTexts(mallory), { timeout: 30_000 })
      .toEqual(['Pendant la coupure de l’intrus ZXQ-5403']);
    await expect(messages(mallory).first()).toContainText('Intercepté, destiné à Bob');
    await expect(messages(bob)).toHaveCount(0);
    await expect(serverPanel(bob).locator('.relay__row--pending')).toHaveCount(0);
  });
});
