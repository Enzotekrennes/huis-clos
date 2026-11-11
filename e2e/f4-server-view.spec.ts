/**
 * Acceptance scenarios of F4 (server view), played in real browsers against
 * the real relay.
 *
 * What the panel shows is compared with what an independent client reads from
 * the relay: a raw WebSocket participant (`RelaySpy`, registered as Carol)
 * that subscribes to the same snapshot. The panel must also never display a
 * private key nor a piece of a plaintext. The three layouts (column, dock,
 * tabs) are checked at their boundaries, and the error state is provoked by
 * cutting the tab's link to the relay.
 */
import type { Page } from '@playwright/test';

import { capture } from './support/evidence.ts';
import { controlRelayLink } from './support/network.ts';
import { RelaySpy } from './support/relay-spy.ts';
import {
  carriesPlaintext,
  createRoom,
  enterRoom,
  expect,
  framesOf,
  joinRoom,
  messageTexts,
  readStoredIdentity,
  recordWire,
  sendMessage,
  test,
  type NewContext,
  type WireLog,
} from './support/room.ts';
import { withoutOpaqueTokens } from './support/language.ts';
import { readServerView, serverPanel, type PanelRead } from './support/server-view.ts';

/** Pseudo registered by the independent client. */
const OBSERVER = 'Carol';

/** Text of a message that must never reach the panel, even in pieces. */
const SECRET = 'Rendez-vous secret ZXQ-4821 derrière la gare';

/** Viewport of a desktop screen, where the panel is a column. */
const DESKTOP = { width: 1280, height: 900 } as const;

/**
 * Wraps texts as a recorded traffic, so that the plaintext search of the wire
 * helpers can be applied to what a page displays.
 *
 * @param texts - Strings to search in.
 * @returns A log with one received frame per text.
 */
function asLog(texts: readonly string[]): WireLog {
  return { frames: texts.map((text) => ({ direction: 'received', text, json: null })) };
}

/**
 * Tells whether a text holds any window of a plaintext, as clear text.
 *
 * @param text - Displayed text.
 * @param plaintext - Plaintext that must not appear.
 * @param window - Number of consecutive characters that count as a fragment.
 * @returns `true` when a fragment is found.
 */
function showsFragmentOf(text: string, plaintext: string, window = 7): boolean {
  for (let start = 0; start + window <= plaintext.length; start += 1) {
    if (text.includes(plaintext.slice(start, start + window))) {
      return true;
    }
  }
  return false;
}

/**
 * Lists every 43-character base64url token (the size of a public key) of a text.
 *
 * @param text - Text to scan.
 * @returns The distinct tokens found.
 */
function keyTokens(text: string): string[] {
  // Tags become spaces: the text of adjacent elements must not run together.
  return [...new Set(text.replace(/<[^>]*>/g, ' ').match(/[A-Za-z0-9_-]{43}/g) ?? [])];
}

test.describe('F4.1 the panel shows Alice’s public keys when she registers, and nothing else', () => {
  test('her own panel lists her identity key, signed prekey and stock, as the relay holds them', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const wire = recordWire(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await expect(serverPanel(alice)).toBeVisible();
    await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(1);

    const panel = await readServerView(alice);
    const stored = await readStoredIdentity(alice, roomId, 'Alice');
    expect(stored).not.toBeNull();
    expect(panel.title).toContain('Vue serveur');
    expect(panel.subtitle).toBe('Lu dans les tables du relais, en abrégé. Aucun message en clair.');
    expect(panel.participants).toHaveLength(1);
    const row = panel.participants[0];
    expect(row?.pseudo).toBe('Alice');
    expect(row?.role).toBeNull();
    // The key shown is the public key of the identity the tab generated.
    expect(row?.identityKey).toBe(stored?.identityPublic);
    expect(row?.signedPrekeyLabel).toBe('pré-clé signée n°1');
    expect(row?.stockLabel).toBe(
      `${String(stored?.oneTimePrekeys)} clés à usage unique en réserve`,
    );
    expect(panel.envelopes).toEqual([]);
    expect(panel.envelopesEmpty).toBe('Aucune enveloppe en attente.');
    await capture(alice, 'f4', 'f4-1-alice-registered');

    // The same as what an independent client reads from the relay's tables.
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      const snapshot = await spy.snapshot();
      const held = snapshot.participants.find((participant) => participant.pseudo === 'Alice');
      expect(held?.identityKey).toBe(row?.identityKey);
      expect(held?.signedPrekey.publicKey).toBe(row?.signedPrekeyKey);
      expect(`pré-clé signée n°${String(held?.signedPrekey.id)}`).toBe(row?.signedPrekeyLabel);
      expect(`${String(held?.oneTimePrekeyCount)} clés à usage unique en réserve`).toBe(
        row?.stockLabel,
      );
      expect(held?.role).toBe('member');

      // Carol, registered meanwhile, appears in the panel with her own public keys.
      await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(2);
      const after = await readServerView(alice);
      const carol = after.participants.find((participant) => participant.pseudo === OBSERVER);
      const carolHeld = snapshot.participants.find(
        (participant) => participant.pseudo === OBSERVER,
      );
      expect(carol?.identityKey).toBe(carolHeld?.identityKey);
      expect(carol?.signedPrekeyKey).toBe(carolHeld?.signedPrekey.publicKey);

      // Nothing else: every key-sized token of the panel is a public key the relay holds.
      const relayPublic = new Set(
        snapshot.participants.flatMap((participant) => [
          participant.identityKey,
          participant.signedPrekey.publicKey,
        ]),
      );
      for (const token of keyTokens(after.html)) {
        expect(relayPublic.has(token), `unexpected value in the panel: ${token}`).toBe(true);
      }
      // No private key of the tab is displayed, and none left the tab.
      for (const privateKey of stored?.privateKeys ?? []) {
        expect(after.html.includes(privateKey)).toBe(false);
        expect(JSON.stringify(wire.frames.map((frame) => frame.text)).includes(privateKey)).toBe(
          false,
        );
      }
      // The panel's own words: the journal tells the registration and the connections.
      expect(after.journal.map((line) => line.text)).toEqual(
        expect.arrayContaining([expect.stringContaining('Carol')]),
      );
    } finally {
      spy.close();
    }
  });

  test('Bob’s panel is open when Alice registers from another browser: her public keys appear live', async ({
    newContext,
    baseURL,
  }) => {
    const bob = await (await newContext()).newPage();
    const alice = await (await newContext()).newPage();
    await bob.setViewportSize(DESKTOP);
    const roomId = await createRoom(bob);
    await enterRoom(bob, 'Bob');
    await expect(serverPanel(bob).locator('.relay__row')).toHaveCount(1);
    expect((await readServerView(bob)).journalEmpty).not.toBeNull();

    await joinRoom(alice, roomId, 'Alice');
    await expect(serverPanel(bob).locator('.relay__row')).toHaveCount(2);
    const panel = await readServerView(bob);
    const stored = await readStoredIdentity(alice, roomId, 'Alice');
    const row = panel.participants.find((participant) => participant.pseudo === 'Alice');
    expect(row?.identityKey).toBe(stored?.identityPublic);
    expect(panel.journal.map((line) => line.text)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Alice connecté · inscription$/),
        expect.stringMatching(
          /^inscription Alice · identité, pré-clé signée, 10 clés à usage unique$/,
        ),
      ]),
    );
    // The private keys of Alice never appear in Bob's panel, nor anything but public keys.
    for (const privateKey of stored?.privateKeys ?? []) {
      expect(panel.html.includes(privateKey)).toBe(false);
    }
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      const snapshot = await spy.snapshot();
      const relayPublic = new Set(
        snapshot.participants.flatMap((participant) => [
          participant.identityKey,
          participant.signedPrekey.publicKey,
        ]),
      );
      const settled = await readServerView(bob);
      for (const token of keyTokens(settled.html)) {
        expect(relayPublic.has(token)).toBe(true);
      }
    } finally {
      spy.close();
    }
    await capture(bob, 'f4', 'f4-1-bob-sees-alice-register');
  });
});

/**
 * Reads the panel until its pending envelopes match a count.
 *
 * @param page - Tab showing the panel.
 * @param count - Expected number of pending envelopes.
 * @returns The panel once it shows that many.
 */
async function panelWithEnvelopes(page: Page, count: number): Promise<PanelRead> {
  await expect(serverPanel(page).locator('.relay__row--pending')).toHaveCount(count);
  return readServerView(page);
}

test.describe('F4.2 and F4.3 an envelope waits for an absent Bob, then disappears when he acknowledges it', () => {
  test('the envelope is shown opaque while pending, equal to the relay’s own table, and gone after the acknowledgement', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await bob.close();
    await expect(alice.getByText('Bob hors ligne')).toBeVisible();
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(0);
      expect((await readServerView(alice)).envelopesHeading).toBe('Enveloppes en attente (0)');

      await sendMessage(alice, 'Bob', SECRET);
      await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
      const waiting = await panelWithEnvelopes(alice, 1);
      await capture(alice, 'f4', 'f4-2-pending-envelope');
      expect(waiting.envelopesHeading).toBe('Enveloppes en attente (1)');
      expect(waiting.envelopesEmpty).toBeNull();
      const envelope = waiting.envelopes[0];
      expect(envelope?.route).toBe('Alice › Bob');

      // The panel shows what the relay's table holds, row for row.
      const snapshot = await spy.snapshot();
      expect(snapshot.envelopeTotal).toBe(1);
      const held = snapshot.envelopes[0];
      expect(envelope?.shortId).toBe(`#${String(held?.id.slice(0, 4))}`);
      expect(envelope?.size).toBe(`${String(held?.payloadBytes)} o`);
      expect(envelope?.preview).toBe(
        `${String(held?.payloadPreview)}${held?.payloadTruncated === true ? '…' : ''}`,
      );
      expect(held?.sender).toBe('Alice');
      expect(held?.recipient).toBe('Bob');
      // The time shown is the relay's clock for that envelope, in the visitor's time zone.
      expect(envelope?.time).toBe(
        new Date(held?.receivedAt ?? 0).toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      );

      // Opaque: no fragment of the text, as text or encoded, in the panel or in what the relay sent.
      const shown = [waiting.text, waiting.html, ...waiting.envelopes.map((row) => row.preview)];
      expect(showsFragmentOf(shown.join('\n'), SECRET)).toBe(false);
      expect(carriesPlaintext(asLog(shown), SECRET)).toBe(false);
      expect(showsFragmentOf(spy.rawTraffic(), SECRET)).toBe(false);
      // The snapshot holds random keys and ciphertext in base64: a search for a few characters of
      // the text could match them by chance. The search covers every string of the snapshot, as
      // text and decoded from hexadecimal or base64, for 12 consecutive bytes of the secret.
      expect(
        carriesPlaintext(
          { frames: [{ direction: 'received', text: JSON.stringify(snapshot), json: snapshot }] },
          SECRET,
        ),
      ).toBe(false);
      // The journal says the relay stored an envelope, by its size only.
      expect(waiting.journal.map((line) => line.text)).toContain(
        `enveloppe Alice › Bob ${String(held?.payloadBytes)} o`,
      );

      // A second message adds a second row, newest on top.
      await sendMessage(alice, 'Bob', `${SECRET} bis`);
      const two = await panelWithEnvelopes(alice, 2);
      expect(two.envelopesHeading).toBe('Enveloppes en attente (2)');
      const both = await spy.snapshot();
      expect(two.envelopes.map((row) => row.shortId)).toEqual(
        [...both.envelopes].reverse().map((row) => `#${row.id.slice(0, 4)}`),
      );

      // F4.3: Bob comes back and acknowledges; the rows leave the panel, and the relay table.
      const returning = await bobContext.newPage();
      await joinRoom(returning, roomId, 'Bob');
      await expect.poll(() => messageTexts(returning)).toEqual([SECRET, `${SECRET} bis`]);
      const gone = await panelWithEnvelopes(alice, 0);
      await capture(alice, 'f4', 'f4-3-envelope-gone-after-ack');
      expect(gone.envelopesHeading).toBe('Enveloppes en attente (0)');
      expect(gone.envelopesEmpty).toBe('Aucune enveloppe en attente.');
      expect((await spy.snapshot()).envelopeTotal).toBe(0);
      // The journal tells the delivery and the deletion of each, by identifier.
      const lines = gone.journal.map((line) => line.text);
      for (const row of two.envelopes) {
        expect(lines).toContain(`remise à Bob ${row.shortId}`);
        expect(lines).toContain(`accusé Bob ${row.shortId} · supprimée`);
      }
      // Still not one piece of the text anywhere in the panel.
      expect(showsFragmentOf(gone.text + gone.html, SECRET)).toBe(false);
    } finally {
      spy.close();
    }
  });

  test('with Bob online, the envelope shows up and disappears at once, from the journal only', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await sendMessage(alice, 'Bob', SECRET);
    await expect.poll(() => messageTexts(bob)).toEqual([SECRET]);
    const after = await panelWithEnvelopes(alice, 0);
    const lines = after.journal.map((line) => line.text);
    // Newest first: acknowledged, delivered, then stored, in that order from the top.
    const ack = lines.findIndex((line) => line.startsWith('accusé Bob'));
    const delivered = lines.findIndex((line) => line.startsWith('remise à Bob'));
    const stored = lines.findIndex((line) => line.startsWith('enveloppe Alice › Bob'));
    expect(ack).toBeGreaterThanOrEqual(0);
    expect(ack).toBeLessThan(delivered);
    expect(delivered).toBeLessThan(stored);
  });
});

test.describe('F4.4 an unreachable relay shows an error state with a way to try again', () => {
  test('the panel says the relay is unreachable, offers “Réessayer”, and recovers once the relay is back', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize(DESKTOP);
    const link = await controlRelayLink(alice);
    const wire = recordWire(alice);
    await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(1);

    link.cut();
    await expect(serverPanel(alice).locator('.relay__error')).toBeVisible();
    const failed = await readServerView(alice);
    await capture(alice, 'f4', 'f4-4-error-state');
    expect(failed.status).toBe(
      'Relais injoignable. La vue reviendra quand la connexion au relais sera rétablie.',
    );
    expect(failed.canRetry).toBe(true);
    // The last known state stays on screen and is said to be stale.
    expect(failed.text).toContain('Dernier état connu, en attente d’une vue à jour.');
    expect(failed.participants).toHaveLength(1);
    // The error is announced politely and the button is reachable by keyboard.
    await expect(serverPanel(alice).locator('.relay__error')).toHaveAttribute('role', 'status');
    const retry = serverPanel(alice).getByRole('button', { name: 'Réessayer' });
    await retry.focus();
    await expect(retry).toBeFocused();

    // Trying again while the relay is still cut changes nothing, and the button stays.
    const attemptsBefore = wire.frames.length;
    await retry.press('Enter');
    await alice.waitForTimeout(1500);
    await expect(serverPanel(alice).getByRole('button', { name: 'Réessayer' })).toBeVisible();
    expect(wire.frames.length).toBe(attemptsBefore);

    // The relay is back: one click and the view is fresh again.
    link.restore();
    await serverPanel(alice).getByRole('button', { name: 'Réessayer' }).click();
    // Fresh again: no error, and no "last known state" line either.
    await expect(serverPanel(alice)).not.toContainText('Dernier état connu', { timeout: 30_000 });
    await expect(serverPanel(alice).locator('.relay__error')).toHaveCount(0);
    await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(1);
    expect((await readServerView(alice)).canRetry).toBe(false);
    // A new snapshot really came from the relay after the reconnection.
    expect(framesOf(wire, 'received', 'serverview.snapshot').length).toBeGreaterThanOrEqual(2);
  });

  test('on a narrow screen the panel opened from its tab while the relay is cut shows the same error', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    await alice.setViewportSize({ width: 375, height: 812 });
    const link = await controlRelayLink(alice);
    await createRoom(alice);
    await enterRoom(alice, 'Alice');
    link.cut();
    await expect(alice.getByText('Connexion au relais perdue').first()).toBeVisible();
    await alice.getByRole('tab', { name: 'Vue serveur' }).click();
    await expect(serverPanel(alice).locator('.relay__error')).toBeVisible();
    const failed = await readServerView(alice);
    expect(failed.status).toContain('Relais injoignable');
    expect(failed.canRetry).toBe(true);
    await capture(alice, 'f4', 'f4-4-error-state-375px');
    link.restore();
    await serverPanel(alice).getByRole('button', { name: 'Réessayer' }).click();
    await expect(serverPanel(alice).locator('.relay__error')).toHaveCount(0, { timeout: 30_000 });
    await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(1);
  });
});

/** One measured box of the page. */
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
  /** Whether the element is hidden (attribute, display or visibility). */
  readonly hidden: boolean;
}

/** Where the main parts of the room screen stand. */
interface Layout {
  readonly relay: Box | null;
  readonly room: Box | null;
  readonly tabs: Box | null;
  readonly hasToggle: boolean;
  readonly overflow: number;
}

/**
 * Measures the room screen's main parts and its horizontal overflow.
 *
 * @param page - Tab showing a conversation.
 * @returns The boxes of the panel, of the conversation area and of the tab bar.
 */
async function layoutOf(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const boxOf = (selector: string): Box | null => {
      const element = document.querySelector(selector);
      if (element === null) {
        return null;
      }
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
        hidden:
          element.hasAttribute('hidden') ||
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          rect.width === 0,
      };
    };
    return {
      relay: boxOf('aside.relay'),
      room: boxOf('main.room-screen__room'),
      tabs: boxOf('.room-tabs'),
      hasToggle: document.querySelector('.relay__toggle') !== null,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

/**
 * Opens a room with Alice and Bob in it, a raw observer, and one envelope
 * waiting for Bob, so that the panel has rows of every kind to lay out.
 *
 * @param newContext - Fixture opening an isolated browser context.
 * @param baseURL - Origin the app is served on.
 * @param viewport - Size of Alice's tab.
 * @param viewport.width - Width in CSS pixels.
 * @param viewport.height - Height in CSS pixels.
 * @returns Alice's tab with its recorded traffic, and the observer to close.
 */
async function roomWithFullPanel(
  newContext: NewContext,
  baseURL: string | undefined,
  viewport: { width: number; height: number },
): Promise<{ alice: Page; wire: WireLog; spy: RelaySpy }> {
  const alice = await (await newContext()).newPage();
  const bobContext = await newContext();
  const bob = await bobContext.newPage();
  await alice.setViewportSize(viewport);
  const wire = recordWire(alice);
  const roomId = await createRoom(alice);
  await enterRoom(alice, 'Alice');
  await joinRoom(bob, roomId, 'Bob');
  await bob.close();
  await expect(alice.getByText('Bob hors ligne')).toBeAttached();
  const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
  await sendMessage(alice, 'Bob', 'Pour la mise en page ZXQ-4822');
  await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
  return { alice, wire, spy };
}

test.describe('F4 the three layouts: column from 1024 px, dock from 640 to 1023 px, tabs below 640 px', () => {
  for (const width of [1440, 1280, 1024]) {
    test(`${String(width)} px: a column to the right of the conversation, always open`, async ({
      newContext,
      baseURL,
    }) => {
      const { alice, spy } = await roomWithFullPanel(newContext, baseURL, { width, height: 800 });
      try {
        await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
        const layout = await layoutOf(alice);
        expect(layout.relay?.hidden).toBe(false);
        expect(layout.tabs).toBeNull();
        expect(layout.hasToggle).toBe(false);
        // Beside the conversation, not under it, and wide enough to read keys.
        expect(layout.relay?.x ?? 0).toBeGreaterThanOrEqual((layout.room?.right ?? 0) - 1);
        expect(layout.relay?.width ?? 0).toBeGreaterThanOrEqual(280);
        expect(layout.room?.width ?? 0).toBeGreaterThanOrEqual(400);
        expect(layout.overflow).toBe(0);
        await capture(alice, 'f4', `f4-layout-${String(width)}px-column`);
      } finally {
        spy.close();
      }
    });
  }

  for (const width of [1023, 800, 640]) {
    test(`${String(width)} px: a dock under the thread that folds and unfolds, and stops its subscription when folded`, async ({
      newContext,
      baseURL,
    }) => {
      const { alice, wire, spy } = await roomWithFullPanel(newContext, baseURL, {
        width,
        height: 900,
      });
      try {
        await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
        const open = await layoutOf(alice);
        expect(open.tabs).toBeNull();
        expect(open.hasToggle).toBe(true);
        expect(open.relay?.hidden).toBe(false);
        // Under the thread, over the whole width.
        expect(open.relay?.y ?? 0).toBeGreaterThanOrEqual((open.room?.bottom ?? 0) - 1);
        expect(open.relay?.width ?? 0).toBeGreaterThanOrEqual(width - 2);
        expect(open.overflow).toBe(0);
        await capture(alice, 'f4', `f4-layout-${String(width)}px-dock-open`);

        const toggle = serverPanel(alice).getByRole('button', { name: /Vue serveur/ });
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        const subscribed = framesOf(wire, 'sent', 'serverview.subscribe').length;
        const unsubscribed = framesOf(wire, 'sent', 'serverview.unsubscribe').length;
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(serverPanel(alice).locator('.relay__body')).toBeHidden();
        const folded = await layoutOf(alice);
        expect(folded.relay?.height ?? 0).toBeLessThan((open.relay?.height ?? 0) / 2);
        expect(folded.room?.height ?? 0).toBeGreaterThan(open.room?.height ?? 0);
        await expect
          .poll(() => framesOf(wire, 'sent', 'serverview.unsubscribe').length)
          .toBe(unsubscribed + 1);
        await capture(alice, 'f4', `f4-layout-${String(width)}px-dock-folded`);

        // Keyboard: the title is a button, Enter unfolds it, the view comes back fresh.
        await toggle.focus();
        await alice.keyboard.press('Enter');
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
        expect(framesOf(wire, 'sent', 'serverview.subscribe').length).toBe(subscribed + 1);
        expect((await layoutOf(alice)).overflow).toBe(0);
      } finally {
        spy.close();
      }
    });
  }

  for (const width of [639, 375]) {
    test(`${String(width)} px: two tabs, the panel only exists on its tab`, async ({
      newContext,
      baseURL,
    }) => {
      const { alice, wire, spy } = await roomWithFullPanel(newContext, baseURL, {
        width,
        height: 800,
      });
      try {
        const tablist = alice.getByRole('tablist', { name: 'Affichage' });
        await expect(tablist).toBeVisible();
        const conversation = alice.getByRole('tab', { name: 'Conversation' });
        const server = alice.getByRole('tab', { name: 'Vue serveur' });
        await expect(conversation).toHaveAttribute('aria-selected', 'true');
        await expect(server).toHaveAttribute('aria-selected', 'false');
        const before = await layoutOf(alice);
        expect(before.relay).toBeNull();
        expect(before.room?.hidden).toBe(false);
        expect(framesOf(wire, 'sent', 'serverview.subscribe')).toHaveLength(0);
        await capture(alice, 'f4', `f4-layout-${String(width)}px-tab-conversation`);

        await server.click();
        await expect(server).toHaveAttribute('aria-selected', 'true');
        await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
        const after = await layoutOf(alice);
        expect(after.relay?.hidden).toBe(false);
        expect(after.room?.hidden).toBe(true);
        expect(after.hasToggle).toBe(false);
        expect(after.overflow).toBe(0);
        expect(framesOf(wire, 'sent', 'serverview.subscribe').length).toBeGreaterThanOrEqual(1);
        // Every key of the panel stays inside the screen.
        const outside = await alice.evaluate(() => {
          const limit = document.documentElement.clientWidth;
          return Array.from(document.querySelectorAll('aside.relay *'))
            .filter((element) => element.getBoundingClientRect().right > limit + 1)
            .map((element) => element.className);
        });
        expect(outside).toEqual([]);
        await capture(alice, 'f4', `f4-layout-${String(width)}px-tab-server`);

        await conversation.click();
        await expect(conversation).toHaveAttribute('aria-selected', 'true');
        expect((await layoutOf(alice)).relay).toBeNull();
        await expect
          .poll(() => framesOf(wire, 'sent', 'serverview.unsubscribe').length)
          .toBeGreaterThanOrEqual(1);
      } finally {
        spy.close();
      }
    });
  }

  test('below 640 px the arrow keys move from one tab to the other', async ({
    newContext,
    baseURL,
  }) => {
    // Locks the tab pattern: the arrow keys move between the tabs, not only Enter and Space,
    // and the tab that is not chosen still points to a panel that exists.
    const { alice, spy } = await roomWithFullPanel(newContext, baseURL, {
      width: 375,
      height: 800,
    });
    try {
      const conversation = alice.getByRole('tab', { name: 'Conversation' });
      const server = alice.getByRole('tab', { name: 'Vue serveur' });
      // Only the chosen tab is in the Tab order; each tab controls a panel that exists.
      await expect(conversation).toHaveAttribute('tabindex', '0');
      await expect(server).toHaveAttribute('tabindex', '-1');
      for (const tab of [conversation, server]) {
        const panel = alice.locator(`#${(await tab.getAttribute('aria-controls')) ?? ''}`);
        await expect(panel).toHaveCount(1);
        await expect(panel).toHaveAttribute('role', 'tabpanel');
      }
      await conversation.focus();
      await alice.keyboard.press('ArrowRight');
      await expect(server).toHaveAttribute('aria-selected', 'true', { timeout: 2000 });
      await expect(server).toBeFocused();
      await expect(serverPanel(alice).locator('.relay__row').first()).toBeVisible();
      await alice.keyboard.press('ArrowLeft');
      await expect(conversation).toHaveAttribute('aria-selected', 'true');
      await expect(conversation).toBeFocused();
      await alice.keyboard.press('End');
      await expect(server).toHaveAttribute('aria-selected', 'true');
      await alice.keyboard.press('Home');
      await expect(conversation).toHaveAttribute('aria-selected', 'true');
      await expect(alice.getByRole('log', { name: 'Messages' })).toBeVisible();
    } finally {
      spy.close();
    }
  });

  test('below 640 px the tabs work with the keyboard alone', async ({ newContext, baseURL }) => {
    const { alice, spy } = await roomWithFullPanel(newContext, baseURL, {
      width: 375,
      height: 800,
    });
    try {
      const conversation = alice.getByRole('tab', { name: 'Conversation' });
      const server = alice.getByRole('tab', { name: 'Vue serveur' });
      await server.focus();
      await alice.keyboard.press('Enter');
      await expect(server).toHaveAttribute('aria-selected', 'true');
      await conversation.focus();
      await alice.keyboard.press('Space');
      await expect(conversation).toHaveAttribute('aria-selected', 'true');
      // The tab that is on screen is the one a click would have chosen.
      await expect(alice.getByRole('log', { name: 'Messages' })).toBeVisible();
    } finally {
      spy.close();
    }
  });
});

test.describe('F4 edge cases: English, odd pseudos, reload', () => {
  test('English: the panel, its states and its journal are translated', async ({ newContext }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    await alice.setViewportSize(DESKTOP);
    // The link is put under control before the tab opens its connection.
    const link = await controlRelayLink(alice);
    await alice.goto('/');
    await alice.getByRole('radio', { name: 'English' }).check({ force: true });
    await alice.getByRole('button', { name: 'Create a room' }).click();
    const roomId = new URL(alice.url()).pathname.split('/').pop() ?? '';
    await alice.locator('.join__choices label', { hasText: 'Alice' }).click();
    await alice.getByRole('button', { name: 'Enter as Alice' }).click();
    await expect(serverPanel(alice).locator('.relay__row')).toHaveCount(1);
    await bob.goto(`/r/${roomId}`);
    await bob.getByRole('radio', { name: 'English' }).check({ force: true });
    await bob.locator('.join__choices label', { hasText: 'Bob' }).click();
    await bob.getByRole('button', { name: 'Enter as Bob' }).click();
    await expect(alice.getByText('Bob online')).toBeVisible();
    await bob.close();
    await expect(alice.getByText('Bob offline')).toBeVisible();
    const field = alice.getByRole('textbox', { name: 'Message to Bob' });
    await field.fill('English envelope ZXQ-4823');
    await field.press('Enter');
    await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
    const panel = await readServerView(alice);
    await capture(alice, 'f4', 'f4-edge-english');
    expect(panel.title).toContain('Server view');
    expect(panel.subtitle).toBe('Read from the relay’s tables, abridged. No message in plaintext.');
    expect(panel.envelopesHeading).toBe('Pending envelopes (1)');
    expect(panel.participants[0]?.stockLabel).toBe('10 one-time prekeys in stock');
    expect(panel.participants[0]?.signedPrekeyLabel).toBe('signed prekey no. 1');
    expect(panel.journal.map((line) => line.text)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^envelope Alice › Bob \d+ B$/),
        expect.stringMatching(/^Bob disconnected$/),
      ]),
    );
    // The error state is translated too.
    link.cut();
    await expect(serverPanel(alice).locator('.relay__error')).toBeVisible();
    const failed = await readServerView(alice);
    expect(failed.status).toBe(
      'Relay unreachable. The view will come back once the connection to the relay is restored.',
    );
    await expect(serverPanel(alice).getByRole('button', { name: 'Try again' })).toBeVisible();
    // No French word is left in the panel.
    expect(withoutOpaqueTokens(failed.text)).not.toMatch(
      /\b(clés?|enveloppes?|relais|Vue serveur|Réessayer|trames?)\b/i,
    );
  });

  test('pseudos named constructor and __proto__ appear as rows and as a route, nothing breaks', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const errors: string[] = [];
    alice.on('pageerror', (error) => errors.push(error.message));
    await alice.setViewportSize(DESKTOP);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'constructor');
    await joinRoom(bob, roomId, '__proto__');
    await expect(alice.getByText('__proto__ en ligne')).toBeVisible();
    await bob.close();
    await expect(alice.getByText('__proto__ hors ligne')).toBeVisible();
    const spy = await RelaySpy.join(baseURL ?? '', roomId, OBSERVER);
    try {
      await sendMessage(alice, '__proto__', 'Pseudos piégés ZXQ-4824');
      await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
      const panel = await readServerView(alice);
      expect(panel.participants.map((row) => row.pseudo).sort()).toEqual(
        ['Carol', '__proto__', 'constructor'].sort(),
      );
      expect(panel.envelopes[0]?.route).toBe('constructor › __proto__');
      const snapshot = await spy.snapshot();
      for (const row of panel.participants) {
        const held = snapshot.participants.find((participant) => participant.pseudo === row.pseudo);
        expect(held?.identityKey).toBe(row.identityKey);
      }
      expect(panel.journal.map((line) => line.text)).toEqual(
        expect.arrayContaining([expect.stringContaining('__proto__ déconnecté')]),
      );
      expect(errors).toEqual([]);
    } finally {
      spy.close();
    }
  });

  test('a reload with an envelope pending shows it again, and the journal says it starts over', async ({
    newContext,
    baseURL,
  }) => {
    const { alice, spy } = await roomWithFullPanel(newContext, baseURL, DESKTOP);
    try {
      await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
      const before = await readServerView(alice);
      expect(before.journal.length).toBeGreaterThan(0);

      await alice.reload();
      await expect(serverPanel(alice).locator('.relay__row--pending')).toHaveCount(1);
      const after = await readServerView(alice);
      // The table content is the relay's, so it is the same envelope.
      expect(after.envelopes[0]?.shortId).toBe(before.envelopes[0]?.shortId);
      expect(after.envelopes[0]?.preview).toBe(before.envelopes[0]?.preview);
      expect(after.participants.map((row) => row.identityKey)).toEqual(
        before.participants.map((row) => row.identityKey),
      );
      // The journal only holds what happened since the panel reopened.
      expect(after.journal.some((line) => line.text.startsWith('enveloppe Alice › Bob'))).toBe(
        false,
      );
    } finally {
      spy.close();
    }
  });

  test('keys of the same length take the same number of lines, whatever hyphens they hold', async ({
    newContext,
    baseURL,
  }) => {
    // Regression: base64url keys broke at their "-", so the same kind of key took two or three
    // lines depending on the draw.
    for (const viewport of [
      { width: 375, height: 812 },
      { width: 768, height: 1024 },
      { width: 1440, height: 900 },
    ]) {
      const { alice, spy } = await roomWithFullPanel(newContext, baseURL, viewport);
      try {
        if (viewport.width < 640) {
          await alice.getByRole('tab', { name: 'Vue serveur' }).click();
        }
        await expect(
          serverPanel(alice).locator('.relay__row:not(.relay__row--pending)'),
        ).toHaveCount(3);
        const values = await serverPanel(alice)
          .locator('.relay__row:not(.relay__row--pending) .relay__value')
          .evaluateAll((nodes) =>
            nodes.map((node) => ({
              length: node.textContent.length,
              lines: Math.round(
                node.getBoundingClientRect().height /
                  Number.parseFloat(getComputedStyle(node).lineHeight),
              ),
              wordBreak: getComputedStyle(node).wordBreak,
            })),
          );
        expect(values.length).toBeGreaterThanOrEqual(6);
        const linesByLength = new Map<number, Set<number>>();
        for (const value of values) {
          expect(value.wordBreak).toBe('break-all');
          linesByLength.set(
            value.length,
            (linesByLength.get(value.length) ?? new Set()).add(value.lines),
          );
        }
        for (const [length, lines] of linesByLength) {
          expect(
            [...lines],
            `${String(viewport.width)} px, keys of ${String(length)} characters`,
          ).toHaveLength(1);
        }
      } finally {
        spy.close();
      }
    }
  });

  test('1440 px and 375 px: three participants and long keys never overflow the screen', async ({
    newContext,
    baseURL,
  }) => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 375, height: 812 },
    ]) {
      const { alice, spy } = await roomWithFullPanel(newContext, baseURL, viewport);
      try {
        if (viewport.width < 640) {
          await alice.getByRole('tab', { name: 'Vue serveur' }).click();
        }
        await expect(
          serverPanel(alice).locator('.relay__row:not(.relay__row--pending)'),
        ).toHaveCount(3);
        expect((await layoutOf(alice)).overflow).toBe(0);
      } finally {
        spy.close();
      }
    }
  });
});
