/**
 * Acceptance scenarios of F6 (key theft simulation), played in real browsers
 * against the real relay.
 *
 * The simulation is judged from outside: what a visitor reads on the marks of
 * the thread, what the tab stores, what it sends to the relay and what
 * survives a reload. The reference scenario of the journal (theft after a1,
 * a2 and b1, with a3 and b2 in transit) is replayed message by message with
 * the capricious network of the teaching mode, and every mark is compared
 * with the one the Double Ratchet theory gives. A text shown as recovered by
 * the attacker must be the text really written.
 */
import type { Page } from '@playwright/test';

import { capture } from './support/evidence.ts';
import {
  openMenu,
  readCounts,
  readMarks,
  snapshotStorage,
  stealKey,
  type TheftMark,
} from './support/key-theft.ts';
import {
  composer,
  createRoom,
  enterRoom,
  expect,
  framesOf,
  joinRoom,
  messages,
  messageTexts,
  type NewContext,
  readableWords,
  recordWire,
  rejectedMessages,
  sendMessage,
  submitPseudo,
  test,
  type WireLog,
} from './support/room.ts';
import { tamperDeliveries } from './support/tamper.ts';
import { setTeaching } from './support/teaching.ts';

// A step that cannot be done fails after 15 s with its own message, not after the whole test timeout.
test.use({ actionTimeout: 15_000 });

/** Two tabs of one room, each with its recorded traffic. */
interface Duo {
  readonly roomId: string;
  readonly alice: Page;
  readonly bob: Page;
  readonly aliceWire: WireLog;
  readonly bobWire: WireLog;
}

/**
 * Opens a room with the first pseudo and the second online.
 *
 * @param newContext - Fixture opening an isolated browser context.
 * @param names - Pseudos of the first and of the second tab.
 * @returns The two tabs and their wire logs.
 */
async function openDuo(
  newContext: NewContext,
  names: readonly [string, string] = ['Alice', 'Bob'],
): Promise<Duo> {
  const alice = await (await newContext()).newPage();
  const bob = await (await newContext()).newPage();
  const aliceWire = recordWire(alice);
  const bobWire = recordWire(bob);
  const roomId = await createRoom(alice);
  await enterRoom(alice, names[0]);
  await joinRoom(bob, roomId, names[1]);
  await expect(alice.getByText(`${names[1]} en ligne`)).toBeVisible();
  return { roomId, alice, bob, aliceWire, bobWire };
}

/**
 * Sends a message and waits until the recipient displays it.
 *
 * @param from - Sending tab.
 * @param fromPeer - Pseudo the sender talks to.
 * @param to - Receiving tab.
 * @param text - Message text.
 */
async function say(from: Page, fromPeer: string, to: Page, text: string): Promise<void> {
  await sendMessage(from, fromPeer, text);
  await expect(messages(to).filter({ hasText: text })).toHaveCount(1);
}

/**
 * Exchanges ten messages, five from each side, alternating.
 *
 * @param duo - The two tabs.
 * @param peers - Pseudo each tab talks to: Alice's tab to the first, Bob's tab to the second.
 * @returns The texts, in order.
 */
async function exchangeTen(
  duo: Duo,
  peers: readonly [string, string] = ['Bob', 'Alice'],
): Promise<string[]> {
  const texts: string[] = [];
  for (let round = 1; round <= 5; round += 1) {
    const first = `Alice ${String(round)} ZXQ-${String(4100 + round)}`;
    const second = `Bob ${String(round)} KJW-${String(5200 + round)}`;
    await say(duo.alice, peers[0], duo.bob, first);
    await say(duo.bob, peers[1], duo.alice, second);
    texts.push(first, second);
  }
  return texts;
}

/**
 * Finds the mark of the message that shows a text.
 *
 * @param marks - Marks read from a thread.
 * @param text - Text written in the message.
 * @returns The mark of the first entry whose bubble is that text.
 */
function markOf(marks: readonly TheftMark[], text: string): TheftMark {
  const found = marks.find((mark) => mark.bubble === text);
  if (found === undefined) {
    throw new Error(
      `No message shows "${text}": ${JSON.stringify(marks.map((mark) => mark.bubble))}`,
    );
  }
  return found;
}

/**
 * Turns the capricious network of a tab on, through the teaching mode.
 *
 * @param page - Tab showing a conversation.
 */
async function holdSends(page: Page): Promise<void> {
  await setTeaching(page, true);
  const hold = page.getByRole('switch', { name: 'Retenir mes envois' });
  if ((await hold.getAttribute('aria-checked')) !== 'true') {
    await hold.click();
  }
  await expect(hold).toHaveAttribute('aria-checked', 'true');
}

/**
 * Releases one retained envelope of a tab.
 *
 * @param page - Tab holding the envelope.
 * @param text - Text of the message in the envelope.
 */
async function release(page: Page, text: string): Promise<void> {
  const items = page.locator('.capricious__item').filter({ hasText: text });
  await items.getByRole('button', { name: /^Relâcher/ }).click();
  await expect(items).toHaveCount(0);
}

/**
 * Sends a message from a tab that holds its sends, and waits until the
 * envelope is listed as retained.
 *
 * @param page - Tab showing a conversation.
 * @param peer - Correspondent.
 * @param text - Message text.
 */
async function sayHeld(page: Page, peer: string, text: string): Promise<void> {
  await sendMessage(page, peer, text);
  await expect(page.locator('.capricious__item').filter({ hasText: text })).toHaveCount(1);
}

/** Words the tag of each reason carries after "Illisible :". */
const UNREADABLE_SHORT = {
  beforeTheft: 'antérieur au vol',
  renewedKeys: 'clés renouvelées',
} as const;

test.describe('F6.1 ten messages exchanged, then the theft: nothing earlier is readable', () => {
  for (const thief of ['Alice', 'Bob'] as const) {
    test(`${thief} simulates the theft: all ten earlier messages are unreadable, each with a reason`, async ({
      newContext,
    }) => {
      const duo = await openDuo(newContext);
      const texts = await exchangeTen(duo);
      const victim = thief === 'Alice' ? duo.alice : duo.bob;
      const other = thief === 'Alice' ? duo.bob : duo.alice;
      await expect(messages(victim)).toHaveCount(10);

      await stealKey(victim);
      await capture(victim, 'f6', `f6-1-ten-messages-${thief.toLowerCase()}`);

      const marks = await readMarks(victim);
      expect(marks).toHaveLength(10);
      for (const mark of marks) {
        expect(mark.status, `mark of "${mark.bubble}"`).toBe('unreadable');
        expect(mark.tag, mark.bubble).toMatch(/^Illisible : antérieur au vol$/);
        expect(mark.tagHasIcon, `the tag of "${mark.bubble}" has an icon`).toBe(true);
        expect(mark.recovered, mark.bubble).toBeNull();
        expect(mark.note, mark.bubble).toMatch(/^Sa clé avait déjà servi|^Toute sa chaîne de clés/);
      }
      expect(marks.map((mark) => mark.bubble)).toEqual(texts);

      // Nowhere does the page claim the attacker recovered something.
      await expect(victim.locator('.theft-note--readable')).toHaveCount(0);
      await expect(victim.getByText('Texte retrouvé par l’attaquant')).toHaveCount(0);
      await expect(victim.getByText('Lisible par l’attaquant')).toHaveCount(0);

      // The banner counts them the same way: ten unreadable before the theft, nothing after.
      expect(await readCounts(victim)).toEqual({
        before: { readable: 0, unreadable: 10, notEvaluated: 0 },
        after: { readable: 0, unreadable: 0, notEvaluated: 0 },
      });

      // The other tab is not a victim: no banner, no mark.
      await expect(other.locator('.theft-tag')).toHaveCount(0);
      await expect(other.locator('.theft-banner')).toHaveCount(0);
    });
  }
});

test.describe('F6.2 after the theft, messages with no answer from the correspondent are readable', () => {
  test('three messages by the victim are readable, with the very text written', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);

    const written = [
      'Après le vol un QWE-1',
      'Après le vol deux QWE-2',
      'Après le vol trois QWE-3',
    ];
    for (const text of written) {
      await say(duo.alice, 'Bob', duo.bob, text);
    }
    await capture(duo.alice, 'f6', 'f6-2-three-readable');

    const marks = await readMarks(duo.alice);
    expect(marks).toHaveLength(13);
    for (const text of written) {
      const mark = markOf(marks, text);
      expect(mark.status).toBe('readable');
      expect(mark.tag).toBe('Lisible par l’attaquant');
      expect(mark.tagHasIcon).toBe(true);
      // The attacker's text is the true text, character for character.
      expect(mark.recovered).toBe(text);
      expect(mark.note).toContain('Texte retrouvé par l’attaquant');
    }
    // The ten earlier ones are still unreadable.
    expect(marks.slice(0, 10).every((mark) => mark.status === 'unreadable')).toBe(true);
    expect(await readCounts(duo.alice)).toEqual({
      before: { readable: 0, unreadable: 10, notEvaluated: 0 },
      after: { readable: 3, unreadable: 0, notEvaluated: 0 },
    });
    // The real conversation went on: Bob read the three messages as usual.
    expect((await messageTexts(duo.bob)).slice(-3)).toEqual(written);
    await expect(rejectedMessages(duo.bob)).toHaveCount(0);
  });

  test('a theft taken from the receiving side reads the messages the victim receives', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    const incoming = 'De Bob après le vol RTY-9';
    await say(duo.bob, 'Alice', duo.alice, incoming);
    const mark = markOf(await readMarks(duo.alice), incoming);
    expect(mark.direction).toBe('received');
    expect(mark.status).toBe('readable');
    expect(mark.recovered).toBe(incoming);
  });
});

test.describe('F6.3 the reference scenario: the reading boundary, message by message', () => {
  /** The expected verdict of each message, derived from the Double Ratchet. */
  type Expected = { readonly text: string } & (
    { readonly status: 'readable' } | { readonly status: 'unreadable'; readonly short: string }
  );

  test('theft after a1, a2, b1 with a3 and b2 in transit: eleven messages, eleven exact verdicts', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    const a = (n: number): string => `msg a${String(n)}`;
    const b = (n: number): string => `msg b${String(n)}`;

    // a1, a2 and b1 are exchanged normally.
    await say(duo.alice, 'Bob', duo.bob, a(1));
    await say(duo.alice, 'Bob', duo.bob, a(2));
    await say(duo.bob, 'Alice', duo.alice, b(1));

    // a3 and b2 are written but retained: in transit when the state is copied.
    await holdSends(duo.alice);
    await holdSends(duo.bob);
    await sayHeld(duo.alice, 'Bob', a(3));
    await sayHeld(duo.bob, 'Alice', b(2));
    await stealKey(duo.alice);
    await capture(duo.alice, 'f6', 'f6-3-at-theft');

    // The thread shows what Alice's tab listed at the instant of the theft.
    const atTheft = await readMarks(duo.alice);
    expect(atTheft.map((mark) => mark.bubble)).toEqual([a(1), a(2), b(1), a(3)]);
    expect(atTheft.every((mark) => mark.status === 'unreadable')).toBe(true);

    await sayHeld(duo.alice, 'Bob', a(4)); // same sending chain as at the theft
    await release(duo.bob, b(2));
    await expect(messages(duo.alice).filter({ hasText: b(2) })).toHaveCount(1);
    await release(duo.alice, a(3)); // Bob sees Alice's current ratchet key and renews his own
    await expect(messages(duo.bob).filter({ hasText: a(3) })).toHaveCount(1);
    await release(duo.alice, a(4));
    await expect(messages(duo.bob).filter({ hasText: a(4) })).toHaveCount(1);
    await sayHeld(duo.bob, 'Alice', b(3)); // first message under Bob's new key
    await release(duo.bob, b(3)); // Alice then renews her ratchet key: the attacker cannot follow
    await expect(messages(duo.alice).filter({ hasText: b(3) })).toHaveCount(1);
    await sayHeld(duo.alice, 'Bob', a(5)); // first message under Alice's new key, still held
    await sayHeld(duo.bob, 'Alice', b(4)); // Bob has not received a5: still his previous chain
    await release(duo.alice, a(5)); // Bob renews his ratchet key against Alice's new one
    await expect(messages(duo.bob).filter({ hasText: a(5) })).toHaveCount(1);
    await release(duo.bob, b(4));
    await expect(messages(duo.alice).filter({ hasText: b(4) })).toHaveCount(1);
    await sayHeld(duo.bob, 'Alice', b(5));
    await release(duo.bob, b(5));
    await expect(messages(duo.alice).filter({ hasText: b(5) })).toHaveCount(1);
    await sayHeld(duo.alice, 'Bob', a(6));
    await capture(duo.alice, 'f6', 'f6-3-reference-scenario');

    const expected: Expected[] = [
      { text: a(1), status: 'unreadable', short: UNREADABLE_SHORT.beforeTheft },
      { text: a(2), status: 'unreadable', short: UNREADABLE_SHORT.beforeTheft },
      { text: b(1), status: 'unreadable', short: UNREADABLE_SHORT.beforeTheft },
      { text: a(3), status: 'unreadable', short: UNREADABLE_SHORT.beforeTheft },
      { text: b(2), status: 'readable' }, // in transit to Alice, its key was still derivable
      { text: a(4), status: 'readable' }, // Alice's sending chain at the theft
      { text: b(3), status: 'readable' }, // Bob's new chain, from the stolen ratchet private key
      { text: a(5), status: 'unreadable', short: UNREADABLE_SHORT.renewedKeys },
      { text: b(4), status: 'readable' }, // sent after a5, before Bob received it
      { text: b(5), status: 'unreadable', short: UNREADABLE_SHORT.renewedKeys },
      { text: a(6), status: 'unreadable', short: UNREADABLE_SHORT.renewedKeys },
    ];
    const marks = await readMarks(duo.alice);
    expect(marks).toHaveLength(expected.length);
    for (const want of expected) {
      const mark = markOf(marks, want.text);
      expect(mark.status, `${want.text}: status`).toBe(want.status);
      expect(mark.tagHasIcon, `${want.text}: icon`).toBe(true);
      if (want.status === 'readable') {
        expect(mark.tag, want.text).toBe('Lisible par l’attaquant');
        expect(mark.recovered, `${want.text}: recovered text is the true one`).toBe(want.text);
      } else {
        expect(mark.tag, want.text).toBe(`Illisible : ${want.short}`);
        expect(mark.recovered, `${want.text}: nothing recovered`).toBeNull();
      }
    }

    // The readable ones are exactly: the correspondent's message emitted in the meantime
    // (b4, sent before b's side received the new key) is readable, the later one is not.
    expect(await readCounts(duo.alice)).toEqual({
      before: { readable: 0, unreadable: 4, notEvaluated: 0 },
      after: { readable: 4, unreadable: 3, notEvaluated: 0 },
    });

    // The two healing moments are marked in the thread, before a5 and before b5.
    const victim = duo.alice.locator('.theft-recovery--victim');
    const peer = duo.alice.locator('.theft-recovery--peer');
    await expect(victim).toHaveCount(1);
    await expect(peer).toHaveCount(1);
    await expect(victim).toContainText('Vous émettez sous une nouvelle clé de cliquet');
    await expect(peer).toContainText('Bob a reçu votre nouvelle clé');
    const order = await duo.alice
      .getByRole('log', { name: 'Messages' })
      .locator('.message, .theft-recovery, .theft-separator')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          node.classList.contains('theft-recovery')
            ? node.classList.contains('theft-recovery--victim')
              ? 'RECOVERY-VICTIM'
              : 'RECOVERY-PEER'
            : node.classList.contains('theft-separator')
              ? 'SEPARATOR'
              : (node.querySelector('.message__bubble')?.textContent ?? ''),
        ),
      );
    expect(order.indexOf('RECOVERY-VICTIM')).toBe(order.indexOf(a(5)) - 1);
    expect(order.indexOf('RECOVERY-PEER')).toBe(order.indexOf(b(5)) - 1);
    expect(order.filter((entry) => entry === 'SEPARATOR')).toHaveLength(1);

    // The real conversation was not disturbed: Bob received the five Alice messages sent and read them.
    await expect(rejectedMessages(duo.alice)).toHaveCount(0);
    await expect(rejectedMessages(duo.bob)).toHaveCount(0);
  });

  test('scenario 3 without delay: once Alice emitted under a new ratchet key and Bob received it, both directions are unreadable', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    // Same chains as at the theft, or Bob's new chain derived from the stolen ratchet private key.
    await say(duo.bob, 'Alice', duo.alice, 'Bob même chaîne QWE-11');
    await say(duo.alice, 'Bob', duo.bob, 'Alice même chaîne QWE-12');
    await say(duo.bob, 'Alice', duo.alice, 'Bob nouvelle clé QWE-13');
    // Alice received Bob's new key after the theft: she renews her own. Bob receives that message.
    await say(duo.alice, 'Bob', duo.bob, 'Alice nouvelle clé QWE-14');
    // From here on, in both directions.
    await say(duo.bob, 'Alice', duo.alice, 'Bob suivant QWE-15');
    await say(duo.alice, 'Bob', duo.bob, 'Alice suivant QWE-16');
    await say(duo.bob, 'Alice', duo.alice, 'Bob encore QWE-17');
    await capture(duo.alice, 'f6', 'f6-3-both-directions');
    const marks = await readMarks(duo.alice);
    for (const text of [
      'Bob même chaîne QWE-11',
      'Alice même chaîne QWE-12',
      'Bob nouvelle clé QWE-13',
    ]) {
      expect(markOf(marks, text).status, text).toBe('readable');
      expect(markOf(marks, text).recovered, text).toBe(text);
    }
    for (const text of [
      'Alice nouvelle clé QWE-14',
      'Bob suivant QWE-15',
      'Alice suivant QWE-16',
      'Bob encore QWE-17',
    ]) {
      const mark = markOf(marks, text);
      expect(mark.status, text).toBe('unreadable');
      expect(mark.tag, text).toBe(`Illisible : ${UNREADABLE_SHORT.renewedKeys}`);
      expect(mark.recovered, text).toBeNull();
    }
    // Bob's own tab is not a victim: nothing marked there.
    await expect(duo.bob.locator('.theft-tag')).toHaveCount(0);
  });
});

test.describe('F6.4 without a session, the button is disabled and says why', () => {
  test('alone in the room: disabled with its reason, announced to assistive technology', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await openMenu(alice);
    const item = alice.getByRole('button', { name: 'Simuler un vol de clé' });
    await expect(item).toBeVisible();
    await expect(item).toBeDisabled();
    const reason = alice.getByText('Personne d’autre dans la salle');
    await expect(reason).toBeVisible();
    // The reason is tied to the control, not just placed near it.
    const describedBy = await item.getAttribute('aria-describedby');
    expect(describedBy).not.toBeNull();
    await expect(alice.locator(`[id="${describedBy ?? ''}"]`)).toHaveText(
      /Personne d’autre dans la salle/,
    );
    await capture(alice, 'f6', 'f6-4-disabled-alone');
    // No amount of clicking opens the confirmation.
    await item.click({ force: true });
    await expect(alice.getByRole('dialog')).toHaveCount(0);
    await expect(alice.locator('.theft-banner')).toHaveCount(0);
  });

  test('Bob is in the room but no message was exchanged: disabled, reason names Bob; enabled after the first message', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await openMenu(duo.alice);
    const item = duo.alice.getByRole('button', { name: 'Simuler un vol de clé' });
    await expect(item).toBeDisabled();
    await expect(duo.alice.getByText(/Aucune session ouverte avec Bob/)).toBeVisible();
    await capture(duo.alice, 'f6', 'f6-4-disabled-no-session');
    await duo.alice.keyboard.press('Escape');

    await say(duo.alice, 'Bob', duo.bob, 'Premier message GHJ-3301');
    // Both ends have a session now.
    await openMenu(duo.alice);
    await expect(item).toBeEnabled();
    await expect(duo.alice.getByText(/Aucune session ouverte/)).toHaveCount(0);
    await duo.alice.keyboard.press('Escape');
    await openMenu(duo.bob);
    await expect(duo.bob.getByRole('button', { name: 'Simuler un vol de clé' })).toBeEnabled();
  });
});

test.describe('F6 the marks are the result of a real attempt', () => {
  test('an envelope rejected after the theft is "not evaluated", never "unreadable"', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const tamper = await tamperDeliveries(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await say(alice, 'Bob', bob, 'Premier Alice ZXQ-1');
    await say(bob, 'Alice', alice, 'Premier Bob KJW-1');
    await stealKey(alice);

    // An altered envelope: rejected by the tab, kept apart by the simulation.
    tamper.alterNext();
    await sendMessage(bob, 'Alice', 'Message altéré KJW-2');
    await expect(rejectedMessages(alice)).toHaveCount(1);
    // A message that goes through afterwards is repeated by the network: the copy is rejected.
    tamper.repeatNext();
    await say(bob, 'Alice', alice, 'Message suivant KJW-3');
    await expect(rejectedMessages(alice)).toHaveCount(2);
    await capture(alice, 'f6', 'f6-not-evaluated');

    const marks = await readMarks(alice);
    const rejected = marks.filter((mark) => mark.rejected);
    expect(rejected).toHaveLength(2);
    for (const mark of rejected) {
      expect(mark.status).toBe('not-evaluated');
      expect(mark.tag).toBe('Non évalué');
      expect(mark.tagHasIcon).toBe(true);
      expect(mark.note).toMatch(/^Enveloppe rejetée par cet onglet/);
      expect(mark.tag).not.toMatch(/Illisible/);
    }
    // The delivered message after the altered one is read, and the counters keep the three apart.
    expect(markOf(marks, 'Message suivant KJW-3').status).toBe('readable');
    expect(await readCounts(alice)).toEqual({
      before: { readable: 0, unreadable: 2, notEvaluated: 0 },
      after: { readable: 1, unreadable: 0, notEvaluated: 2 },
    });
  });

  test('the attacker is offered nothing it should not have: a reply sent before the theft but delivered after is read from the copy, not by rule', async ({
    newContext,
  }) => {
    // b2 is already encrypted when the state is copied, yet it reaches Alice afterwards: a rule
    // "everything older than the theft is unreadable" would mark it so. The real attempt reads it.
    const duo = await openDuo(newContext);
    await say(duo.alice, 'Bob', duo.bob, 'avant un');
    await say(duo.bob, 'Alice', duo.alice, 'avant deux');
    await holdSends(duo.bob);
    await sayHeld(duo.bob, 'Alice', 'en transit');
    await stealKey(duo.alice);
    await release(duo.bob, 'en transit');
    await expect(messages(duo.alice).filter({ hasText: 'en transit' })).toHaveCount(1);
    const mark = markOf(await readMarks(duo.alice), 'en transit');
    expect(mark.status).toBe('readable');
    expect(mark.recovered).toBe('en transit');
    const earlier = await readMarks(duo.alice);
    expect(markOf(earlier, 'avant deux').status).toBe('unreadable');
  });
});

test.describe('F6 nothing of the simulation is stored or sent', () => {
  test('the three storages are identical before and after the theft; no request, no frame', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    const requests: string[] = [];
    duo.alice.on('request', (request) => {
      requests.push(`${request.method()} ${request.url()}`);
    });
    const aliceStart = duo.aliceWire.frames.length;
    const bobStart = duo.bobWire.frames.length;
    const before = await snapshotStorage(duo.alice);
    expect(
      before.records.messages,
      'control: the key store holds the conversation',
    ).toBeGreaterThan(0);

    await stealKey(duo.alice);
    // Let any stray timer, debounce or write queue run.
    await duo.alice.waitForTimeout(1_000);

    const after = await snapshotStorage(duo.alice);
    expect(after.session).toEqual(before.session);
    expect(after.local).toEqual(before.local);
    expect(after.databases).toEqual(before.databases);
    expect(after.records).toEqual(before.records);
    expect(after.strings).toEqual(before.strings);
    expect(after.bytes).toEqual(before.bytes);
    // Nothing left either tab because of the theft. What may still arrive is the relay's own
    // trailing journal event about the last acknowledgement of the exchange, sent to every
    // viewer of the server view.
    const sentByAlice = duo.aliceWire.frames
      .slice(aliceStart)
      .filter((frame) => frame.direction === 'sent');
    const sentByBob = duo.bobWire.frames
      .slice(bobStart)
      .filter((frame) => frame.direction === 'sent');
    expect(
      sentByAlice.map((frame) => frame.text),
      'no frame left Alice’s tab',
    ).toEqual([]);
    expect(
      sentByBob.map((frame) => frame.text),
      'no frame left Bob’s tab',
    ).toEqual([]);
    for (const wire of [duo.aliceWire, duo.bobWire]) {
      const start = wire === duo.aliceWire ? aliceStart : bobStart;
      for (const frame of wire.frames.slice(start)) {
        expect(frame.json?.type, `frame received: ${frame.text.slice(0, 80)}`).toBe(
          'serverview.event',
        );
        expect(readableWords(frame.json ?? frame.text)).not.toMatch(
          /theft|stolen|attacker|attaquant/i,
        );
      }
    }
    expect(requests, 'no HTTP request').toEqual([]);
  });

  test('after more messages, still no trace in any storage, and the frames sent are ordinary', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    const ordinaryShape = Object.keys(
      framesOf(duo.aliceWire, 'sent', 'envelope.send').at(-1) ?? {},
    ).sort();
    expect(ordinaryShape.length).toBeGreaterThan(0);
    const before = await snapshotStorage(duo.alice);
    await stealKey(duo.alice);
    await say(duo.alice, 'Bob', duo.bob, 'Après le vol QWE-21');
    await say(duo.bob, 'Alice', duo.alice, 'Réponse QWE-22');
    await say(duo.alice, 'Bob', duo.bob, 'Après encore QWE-23');
    const after = await snapshotStorage(duo.alice);

    // The same places, the same keys: only the conversation grew.
    expect(Object.keys(after.session)).toEqual(Object.keys(before.session));
    expect(after.local).toEqual(before.local);
    expect(after.databases).toEqual(before.databases);
    expect(Object.keys(after.records).sort()).toEqual(Object.keys(before.records).sort());
    expect(after.records.messages).toBe((before.records.messages ?? 0) + 3);
    expect(after.records.sessions).toBe(before.records.sessions);
    expect(after.records.identity).toBe(before.records.identity);
    // Storage names as they are, stored values without their random tokens (keys, room
    // identifier), in which a short word could turn up by chance.
    const everything = [
      readableWords(after.strings),
      readableWords(after.session),
      readableWords(after.local),
    ].join('\n');
    expect(everything).not.toMatch(/theft|vol de cl|stolen|attacker|attaquant|lisible|readable/i);

    // Every envelope Alice sent after the theft has the shape of the ones before it.
    const sentSince = framesOf(duo.aliceWire, 'sent', 'envelope.send').slice(-2);
    for (const frame of sentSince) {
      expect(Object.keys(frame).sort()).toEqual(ordinaryShape);
    }
    for (const frame of duo.aliceWire.frames) {
      expect(readableWords(frame.json ?? frame.text)).not.toMatch(
        /theft|stolen|attacker|attaquant/i,
      );
    }
  });

  test('a reload ends the simulation: no banner, no mark, the button is available again', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    await say(duo.alice, 'Bob', duo.bob, 'Après le vol QWE-31');
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(11);

    await duo.alice.reload();
    await expect(duo.alice.getByText('Connecté au relais.')).toBeAttached();
    await expect(messages(duo.alice)).toHaveCount(11);
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(0);
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(0);
    await expect(duo.alice.locator('.theft-separator')).toHaveCount(0);
    await expect(duo.alice.locator('[class*="message--theft-"]')).toHaveCount(0);
    await expect(duo.alice.getByText('Texte retrouvé par l’attaquant')).toHaveCount(0);
    await openMenu(duo.alice);
    await expect(duo.alice.getByRole('button', { name: 'Simuler un vol de clé' })).toBeEnabled();
    await expect(
      duo.alice.getByRole('button', { name: 'Terminer la simulation du vol' }),
    ).toHaveCount(0);
    await capture(duo.alice, 'f6', 'f6-after-reload');
    // The new session is untouched: a message written now is not marked.
    await duo.alice.keyboard.press('Escape');
    await say(duo.alice, 'Bob', duo.bob, 'Après le rechargement QWE-32');
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(0);
  });

  test('“Quitter la salle” ends the simulation: the room can be entered again without any mark', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    await openMenu(duo.alice);
    await duo.alice.getByRole('button', { name: 'Quitter la salle' }).click();
    await duo.alice.getByRole('button', { name: 'Quitter et effacer' }).click();
    await expect(duo.alice).toHaveURL(/\/$/);
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(0);

    // Back to the room with the browser's back button, then take the pseudo again.
    await duo.alice.goBack();
    await expect(duo.alice).toHaveURL(new RegExp(`/r/${duo.roomId}$`));
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(0);
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(0);
    // The erased identity cannot take the pseudo back (the relay binds it to the old key): another one.
    await submitPseudo(duo.alice, 'Carol');
    await expect(duo.alice.getByText('Connecté au relais.')).toBeAttached();
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(0);
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(0);
    await expect(messages(duo.alice)).toHaveCount(0);
  });

  test('"Terminer la simulation du vol" removes the marks; a new theft starts clean', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    await say(duo.alice, 'Bob', duo.bob, 'Pendant le vol QWE-41');
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(11);
    await duo.alice.getByRole('button', { name: 'Terminer la simulation du vol' }).click();
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(0);
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(0);
    await stealKey(duo.alice);
    // The second theft copies the state of now: every earlier message, the QWE-41 one included, is past.
    const marks = await readMarks(duo.alice);
    expect(marks).toHaveLength(11);
    expect(marks.every((mark) => mark.status === 'unreadable')).toBe(true);
  });
});

test.describe('F6 the status is not carried by colour alone', () => {
  test('each status has its icon and its words, and survives grayscale and forced colours', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    await say(duo.alice, 'Bob', duo.bob, 'Lisible QWE-51');
    const marks = await readMarks(duo.alice);
    const tags = new Set(marks.map((mark) => mark.tag));
    expect(tags).toEqual(new Set(['Illisible : antérieur au vol', 'Lisible par l’attaquant']));

    // Remove every colour: the page is still readable and the marks are still distinguishable.
    const cdp = await duo.alice.context().newCDPSession(duo.alice);
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' });
    await capture(duo.alice, 'f6', 'f6-grayscale');
    await duo.alice.emulateMedia({ forcedColors: 'active' });
    await capture(duo.alice, 'f6', 'f6-forced-colors');
    const readable = duo.alice.locator('.theft-tag--readable').first();
    const unreadable = duo.alice.locator('.theft-tag--unreadable').first();
    await expect(readable).toBeVisible();
    await expect(unreadable).toBeVisible();
    await expect(readable.locator('svg')).toBeVisible();
    await expect(unreadable.locator('svg')).toBeVisible();

    // The two statuses also differ by the shape of the rule beside the bubble, not only by hue.
    const edges = await duo.alice.evaluate(() => {
      const style = (selector: string): string[] => {
        const node = document.querySelector(selector);
        if (node === null) {
          return [];
        }
        const computed = getComputedStyle(node);
        const before = getComputedStyle(node, '::before');
        return [
          computed.borderLeftStyle,
          computed.borderTopStyle,
          computed.borderBottomStyle,
          computed.backgroundImage,
          before.backgroundImage,
          before.borderLeftStyle,
        ];
      };
      return {
        readable: style('.message--theft-readable .message__bubble'),
        unreadable: style('.message--theft-unreadable .message__bubble'),
      };
    });
    expect(JSON.stringify(edges.readable)).not.toBe(JSON.stringify(edges.unreadable));
  });
});

test.describe('F6 edge cases: widths, keyboard, odd pseudos, interruptions', () => {
  for (const [label, width, height] of [
    ['375 px', 375, 812],
    ['1440 px', 1440, 900],
  ] as const) {
    test(`${label}: banner, marks and the confirmation dialog stay inside the screen`, async ({
      newContext,
    }) => {
      const duo = await openDuo(newContext);
      await exchangeTen(duo);
      await duo.alice.setViewportSize({ width, height });
      await stealKey(duo.alice);
      await say(
        duo.alice,
        'Bob',
        duo.bob,
        'Un message très long pour vérifier la mise en page sans défilement horizontal ' +
          'abcdefghij'.repeat(12),
      );
      await capture(duo.alice, 'f6', `f6-layout-${String(width)}`);
      const overflow = await duo.alice.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        body: document.body.scrollWidth - document.documentElement.clientWidth,
      }));
      expect(overflow.page, 'page scrolls horizontally').toBeLessThanOrEqual(0);
      expect(overflow.body, 'body scrolls horizontally').toBeLessThanOrEqual(0);
      const outside = await duo.alice
        .locator('.theft-banner, .theft-tag, .theft-note, .theft-counts')
        .evaluateAll((nodes) =>
          nodes
            .filter(
              (node) =>
                node.getBoundingClientRect().right > document.documentElement.clientWidth + 1,
            )
            .map((node) => node.getAttribute('class') ?? ''),
        );
      expect(outside).toEqual([]);
      // The dialog at this width.
      await duo.alice.getByRole('button', { name: 'Terminer la simulation du vol' }).click();
      await openMenu(duo.alice);
      await duo.alice.getByRole('button', { name: 'Simuler un vol de clé' }).click();
      const dialog = duo.alice.getByRole('dialog');
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width + 1).toBe(true);
      await capture(duo.alice, 'f6', `f6-dialog-${String(width)}`);
      await duo.alice.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    });
  }

  test('keyboard only: menu, dialog, confirm, then end the simulation', async ({ newContext }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    const page = duo.alice;
    const toggle = page.getByRole('button', { name: 'Plus d’options' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // Tab through the menu until the theft item has focus.
    const item = page.getByRole('button', { name: 'Simuler un vol de clé' });
    for (let step = 0; step < 8; step += 1) {
      if (await item.evaluate((node) => node === document.activeElement)) {
        break;
      }
      await page.keyboard.press('Tab');
    }
    await expect(item).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Escape cancels and nothing starts.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.theft-banner')).toHaveCount(0);
    // The focus came back to a control of the page, not to the body.
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');

    await openMenu(page);
    await page.getByRole('button', { name: 'Simuler un vol de clé' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    const confirm = page.getByRole('button', { name: 'Copier l’état et simuler' });
    for (let step = 0; step < 6; step += 1) {
      if (await confirm.evaluate((node) => node === document.activeElement)) {
        break;
      }
      await page.keyboard.press('Tab');
    }
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.theft-banner')).toBeVisible();
    // The banner has its stop button, reachable and usable from the keyboard.
    const stop = page
      .locator('.theft-banner')
      .getByRole('button', { name: 'Terminer la simulation du vol' });
    await stop.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.theft-banner')).toHaveCount(0);
  });

  for (const peerName of ['constructor', '__proto__']) {
    test(`a correspondent named ${peerName}: the theft works like with any other pseudo`, async ({
      newContext,
    }) => {
      const duo = await openDuo(newContext, ['Alice', peerName]);
      await exchangeTen(duo, [peerName, 'Alice']);
      await stealKey(duo.alice);
      const marks = await readMarks(duo.alice);
      expect(marks).toHaveLength(10);
      expect(marks.every((mark) => mark.status === 'unreadable')).toBe(true);
      await say(duo.alice, peerName, duo.bob, 'Après le vol QWE-61');
      expect(markOf(await readMarks(duo.alice), 'Après le vol QWE-61').status).toBe('readable');
      // And from the side of the odd pseudo.
      await stealKey(duo.bob);
      await say(duo.bob, 'Alice', duo.alice, 'Vol côté étrange QWE-62');
      expect(markOf(await readMarks(duo.bob), 'Vol côté étrange QWE-62').status).toBe('readable');
    });
  }

  test('a double click on the confirmation steals once; a reload with the dialog open leaves nothing', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await openMenu(duo.alice);
    await duo.alice.getByRole('button', { name: 'Simuler un vol de clé' }).click();
    await duo.alice.reload();
    await expect(duo.alice.getByText('Connecté au relais.')).toBeAttached();
    await expect(duo.alice.getByRole('dialog')).toHaveCount(0);
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(0);

    await openMenu(duo.alice);
    await duo.alice.getByRole('button', { name: 'Simuler un vol de clé' }).click();
    await duo.alice.getByRole('button', { name: 'Copier l’état et simuler' }).dblclick();
    await expect(duo.alice.locator('.theft-banner')).toHaveCount(1);
    await expect(duo.alice.locator('.theft-separator')).toHaveCount(1);
    await expect(duo.alice.locator('.theft-tag')).toHaveCount(10);
    expect(await readCounts(duo.alice)).toEqual({
      before: { readable: 0, unreadable: 10, notEvaluated: 0 },
      after: { readable: 0, unreadable: 0, notEvaluated: 0 },
    });
  });

  test('browser back from the Chat Control page to the room: the simulation is either intact or gone, never half there', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await exchangeTen(duo);
    await stealKey(duo.alice);
    // Followed inside the app, as a visitor does: the page does not reload.
    await duo.alice.getByRole('link', { name: /Chat Control et le chiffrement/ }).click();
    await expect(duo.alice).toHaveURL(/\/pourquoi-chat-control$/);
    await expect(duo.alice.getByRole('heading', { level: 1 })).toBeVisible();
    await duo.alice.goBack();
    await expect(duo.alice).toHaveURL(new RegExp(`/r/${duo.roomId}$`));
    await expect(duo.alice.getByText('Connecté au relais.')).toBeAttached();
    const banner = await duo.alice.locator('.theft-banner').count();
    const tags = await duo.alice.locator('.theft-tag').count();
    // Coherent: a banner with ten marks, or neither.
    expect(
      (banner === 1 && tags === 10) || (banner === 0 && tags === 0),
      `banner ${String(banner)}, marks ${String(tags)}`,
    ).toBe(true);
    await capture(duo.alice, 'f6', 'f6-back-from-chat-control');
    // Whatever state, the conversation still works.
    await say(duo.alice, 'Bob', duo.bob, 'Après le retour QWE-71');
    await expect(composer(duo.alice, 'Bob')).toBeVisible();
  });
});
