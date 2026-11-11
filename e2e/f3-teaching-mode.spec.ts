/**
 * Acceptance scenarios of F3 (teaching mode), played in real browsers against
 * the real relay.
 *
 * What the teaching mode displays is compared with what really travels: the
 * header and the ciphertext shown under a message must be the bytes of the
 * `envelope.send` frame the sender emitted and of the `envelope.deliver` frame
 * the recipient received, and the chain key shown by the sender must be the
 * one shown by the recipient. Secrets must never appear on the wire, and must
 * be gone from the key store after a reload. Disorder, alteration and replay
 * are provoked from outside, by rewriting the frames the relay delivers.
 */
import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { capture } from './support/evidence.ts';
import { controlRelayLink, interceptDeliveries, type DeliverFrame } from './support/network.ts';
import { RawPeer } from './support/raw-peer.ts';
import {
  closeAndWaitOffline,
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
  readStoredIdentity,
  recordWire,
  rejectedMessages,
  sendMessage,
  test,
  type WireLog,
} from './support/room.ts';
import { withoutOpaqueTokens } from './support/language.ts';
import {
  dumpKeystore,
  hexOfBase64Url,
  keystoreHolds,
  readSessionOpening,
  readTrace,
  readTurnMarkers,
  setTeaching,
  wireCarriesBytes,
  type TraceRead,
} from './support/teaching.ts';

/** Two tabs of one room, each with its recorded traffic. */
interface Duo {
  readonly roomId: string;
  readonly alice: Page;
  readonly bob: Page;
  readonly aliceWire: WireLog;
  readonly bobWire: WireLog;
}

/**
 * Opens a room with Alice and Bob online, optionally with the teaching mode
 * on in both tabs.
 *
 * @param newContext - Fixture opening an isolated browser context.
 * @param teaching - Whether to switch the teaching mode on in both tabs.
 * @returns The two tabs and their wire logs.
 */
async function openDuo(newContext: NewContext, teaching = true): Promise<Duo> {
  const alice = await (await newContext()).newPage();
  const bob = await (await newContext()).newPage();
  const aliceWire = recordWire(alice);
  const bobWire = recordWire(bob);
  const roomId = await createRoom(alice);
  await enterRoom(alice, 'Alice');
  await joinRoom(bob, roomId, 'Bob');
  await expect(alice.getByText('Bob en ligne')).toBeVisible();
  if (teaching) {
    await setTeaching(alice, true);
    await setTeaching(bob, true);
  }
  return { roomId, alice, bob, aliceWire, bobWire };
}

/** One line of the standard script: who writes what. */
type Line = readonly ['Alice' | 'Bob', string];

/**
 * Plays a script, waiting after each line until the recipient displays it.
 *
 * @param duo - The two tabs.
 * @param script - Lines, in order.
 */
async function play(duo: Pick<Duo, 'alice' | 'bob'>, script: readonly Line[]): Promise<void> {
  const shown: string[] = [];
  for (const [author, text] of script) {
    const [sender, receiver, peer] =
      author === 'Alice' ? [duo.alice, duo.bob, 'Bob'] : [duo.bob, duo.alice, 'Alice'];
    await sendMessage(sender, peer, text);
    shown.push(text);
    await expect.poll(() => messageTexts(receiver)).toEqual(shown);
  }
}

/** Texts of the standard script: two from Alice, one from Bob, one from Alice. */
const SCRIPT: readonly Line[] = [
  ['Alice', 'Bonjour Bob ZXQ-7301'],
  ['Alice', 'Deuxième message ZXQ-7302'],
  ['Bob', 'Réponse de Bob KJW-5528'],
  ['Alice', 'Suite MHV-9046'],
];

/**
 * Opens the disclosure under a message, if it is closed.
 *
 * @param page - Tab showing the thread.
 * @param index - Position of the message in the thread.
 */
async function expandTrace(page: Page, index: number): Promise<void> {
  const details = messages(page).nth(index).locator('details.trace').first();
  if ((await details.getAttribute('open')) === null) {
    await details.locator('> summary.trace__summary').click();
  }
  await expect(details).toHaveAttribute('open', '');
}

/**
 * Reads the chain key row of a trace, which comes first.
 *
 * @param trace - A message trace.
 * @returns Its chain key value; fails the test when there is none.
 */
function chainKeyOf(trace: TraceRead): NonNullable<TraceRead['values'][number]['hex']> {
  const hex = trace.values[0]?.hex;
  if (hex === null || hex === undefined) {
    throw new Error(`The trace shows no chain key: ${trace.text}`);
  }
  return hex;
}

/** Text of the tag of a secret value. */
const SECRET_TAG = 'Secret · reste dans l’onglet';

/** Text of the tag of a value the relay sees. */
const RELAY_TAG = 'Envoyé au relais';

test.describe('F3.1 each message shows its chain key, header, ciphertext and an explanation', () => {
  test('the values shown are the ones on the wire, the same at both ends, different each time', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await play(duo, SCRIPT);
    for (const index of SCRIPT.keys()) {
      await expandTrace(duo.alice, index);
      await expandTrace(duo.bob, index);
    }
    await capture(duo.alice, 'f3', 'f3-1-alice-traces-open');
    await capture(duo.bob, 'f3', 'f3-1-bob-traces-open');

    // What really travelled: the payloads Alice and Bob sent, and what Bob and Alice received.
    const sentByAlice = framesOf(duo.aliceWire, 'sent', 'envelope.send').map((frame) =>
      String(frame.payload),
    );
    const sentByBob = framesOf(duo.bobWire, 'sent', 'envelope.send').map((frame) =>
      String(frame.payload),
    );
    const deliveredToBob = framesOf(duo.bobWire, 'received', 'envelope.deliver').map((frame) =>
      String(frame.payload),
    );
    const deliveredToAlice = framesOf(duo.aliceWire, 'received', 'envelope.deliver').map((frame) =>
      String(frame.payload),
    );
    expect(sentByAlice).toHaveLength(3);
    expect(sentByBob).toHaveLength(1);
    // The relay forwards the very bytes it was given.
    expect(deliveredToBob).toEqual(sentByAlice);
    expect(deliveredToAlice).toEqual(sentByBob);
    const wirePayloads = [sentByAlice[0], sentByAlice[1], sentByBob[0], sentByAlice[2]];

    const chainKeys: string[] = [];
    for (const [index, [author]] of SCRIPT.entries()) {
      const payload = wirePayloads[index];
      if (payload === undefined) {
        throw new Error(`No payload for message ${String(index)}`);
      }
      const wire = parsePayload(payload);
      const [senderPage, receiverPage, sendVerb] =
        author === 'Alice'
          ? ([duo.alice, duo.bob, 'envoi'] as const)
          : ([duo.bob, duo.alice, 'envoi'] as const);
      const sent = await readTrace(messages(senderPage).nth(index));
      const received = await readTrace(messages(receiverPage).nth(index));

      // Header and ciphertext: those of the wire, on both sides, tagged as seen by the relay.
      for (const view of [sent, received]) {
        expect(view.header, `header of message ${String(index)}`).not.toBeNull();
        expect(view.header?.dh).toBe(hexOfBase64Url(wire.ratchetKey));
        expect(view.header?.pn).toBe(String(wire.previousChainLength));
        expect(view.header?.n).toBe(String(wire.messageNumber));
        expect(view.header?.location).toBe(RELAY_TAG);
        const ciphertext = view.values[1];
        expect(ciphertext?.hex).toBe(hexOfBase64Url(wire.ciphertext));
        expect(ciphertext?.location).toBe(RELAY_TAG);
        expect(ciphertext?.label).toBe(
          `Texte chiffré · XChaCha20-Poly1305 · ${String(Buffer.from(wire.ciphertext, 'base64url').length)} octets`,
        );
        // An explanation sentence is there, and the clear text is not in the trace.
        expect(view.explanations.length).toBeGreaterThan(0);
        expect(view.explanations.every((sentence) => sentence.length > 40)).toBe(true);
        expect(view.text).not.toContain(SCRIPT[index]?.[1] ?? '');
      }

      // Chain key: a secret of the tab, numbered as the header, identical at both ends.
      const senderKey = sent.values[0];
      const receiverKey = received.values[0];
      expect(senderKey?.label).toBe(`Clé de chaîne d’${sendVerb} n°${String(wire.messageNumber)}`);
      expect(receiverKey?.label).toBe(`Clé de chaîne de réception n°${String(wire.messageNumber)}`);
      expect(senderKey?.location).toBe(SECRET_TAG);
      expect(receiverKey?.location).toBe(SECRET_TAG);
      expect(senderKey?.hex).toMatch(/^[0-9a-f]{64}$/);
      expect(chainKeyOf(received), `chain key of message ${String(index)}`).toBe(chainKeyOf(sent));
      chainKeys.push(chainKeyOf(sent));
    }

    // No chain key serves for two messages (F2.2 reserve): the four keys differ.
    expect(new Set(chainKeys).size).toBe(SCRIPT.length);
    // And no secret ever left a tab.
    for (const key of chainKeys) {
      expect(wireCarriesBytes(duo.aliceWire, key), 'a chain key travelled (Alice)').toBe(false);
      expect(wireCarriesBytes(duo.bobWire, key), 'a chain key travelled (Bob)').toBe(false);
    }
  });

  test('numbers follow the ratchet: the chain advances within a turn and restarts at each turn', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await play(duo, SCRIPT);
    for (const index of SCRIPT.keys()) {
      await expandTrace(duo.alice, index);
    }
    const traces = await Promise.all(
      [0, 1, 2, 3].map((index) => readTrace(messages(duo.alice).nth(index))),
    );
    // Alice's view: sent n0, sent n1, received n0 (Bob's new chain), sent n0 pn2 (her new chain).
    expect(traces.map((trace) => trace.values[0]?.label)).toEqual([
      'Clé de chaîne d’envoi n°0',
      'Clé de chaîne d’envoi n°1',
      'Clé de chaîne de réception n°0',
      'Clé de chaîne d’envoi n°0',
    ]);
    expect(traces.map((trace) => [trace.header?.pn, trace.header?.n])).toEqual([
      ['0', '0'],
      ['0', '1'],
      ['0', '0'],
      ['2', '0'],
    ]);
    // The ratchet public key stays within a turn and changes at each turn.
    const dhs = traces.map((trace) => trace.header?.dh);
    expect(dhs[0]).toBe(dhs[1]);
    expect(new Set([dhs[0], dhs[2], dhs[3]]).size).toBe(3);
  });

  test('the same text sent twice and a longer conversation never reuse a key', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    const long: Line[] = [
      ['Alice', 'identique ZXQ-0001 x'],
      ['Alice', 'identique ZXQ-0001 x'],
      ['Bob', 'identique ZXQ-0001 x'],
      ['Bob', 'identique ZXQ-0001 x'],
      ['Alice', 'identique ZXQ-0001 x'],
      ['Bob', 'identique ZXQ-0001 x'],
      ['Alice', 'identique ZXQ-0001 x'],
      ['Alice', 'identique ZXQ-0001 x'],
      ['Alice', 'identique ZXQ-0001 x'],
      ['Bob', 'identique ZXQ-0001 x'],
    ];
    await play(duo, long);
    const keys: string[] = [];
    const ciphertexts: string[] = [];
    for (const index of long.keys()) {
      await expandTrace(duo.alice, index);
      const trace = await readTrace(messages(duo.alice).nth(index));
      keys.push(chainKeyOf(trace));
      ciphertexts.push(trace.values[1]?.hex ?? '');
    }
    expect(keys).toHaveLength(10);
    expect(new Set(keys).size, 'a chain key was displayed twice').toBe(10);
    expect(new Set(ciphertexts).size, 'a ciphertext was displayed twice').toBe(10);
    // Bob displays exactly the same keys, message by message.
    for (const [index, key] of keys.entries()) {
      await expandTrace(duo.bob, index);
      expect(chainKeyOf(await readTrace(messages(duo.bob).nth(index)))).toBe(key);
    }
  });

  test('a disclosure is one click away, opens on activation for the latest message, and the mode is off by default', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext, false);
    await play(duo, SCRIPT.slice(0, 2));
    // Mode off: nothing of the teaching mode shows, but the session card stays.
    await expect(duo.alice.locator('details.trace')).toHaveCount(0);
    await expect(duo.alice.locator('.session-opening__pill')).toBeVisible();
    await expect(duo.alice.getByText('Comment ce message a été chiffré')).toHaveCount(0);

    await setTeaching(duo.alice, true);
    // Switched on after the fact: the latest message and the session opening open by themselves.
    const traces = duo.alice.locator('details.trace');
    await expect(traces).toHaveCount(3);
    expect(
      await traces.evaluateAll((all) => all.map((node) => (node as HTMLDetailsElement).open)),
    ).toEqual([true, false, true]);
    await expect(
      messages(duo.alice)
        .nth(1)
        .locator('.cipher-value__label', { hasText: 'Clé de chaîne d’envoi n°1' }),
    ).toBeVisible();
    await expect(
      messages(duo.alice).nth(1).locator('.cipher-value__label', { hasText: 'En-tête' }),
    ).toBeVisible();
    await capture(duo.alice, 'f3', 'f3-1-activation-opens-latest');

    // Off again: everything disappears, the conversation itself is untouched.
    await setTeaching(duo.alice, false);
    await expect(duo.alice.locator('details.trace')).toHaveCount(0);
    expect(await messageTexts(duo.alice)).toEqual(SCRIPT.slice(0, 2).map(([, text]) => text));
    // The mode belongs to the tab: Bob never switched it on.
    await expect(duo.bob.locator('details.trace')).toHaveCount(0);
  });
});

test.describe('F3.2 the X3DH exchanges and the secret are detailed step by step', () => {
  test('four Diffie-Hellman outputs and the shared secret are listed, equal on both tabs, never sent', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await play(duo, SCRIPT.slice(0, 1));
    for (const page of [duo.alice, duo.bob]) {
      await page.locator('.session-opening details.trace > summary.trace__summary').click();
    }
    await capture(duo.alice, 'f3', 'f3-2-alice-x3dh');
    await capture(duo.bob, 'f3', 'f3-2-bob-x3dh');

    const aliceCard = await readSessionOpening(duo.alice);
    const bobCard = await readSessionOpening(duo.bob);
    expect(aliceCard.pill).toMatch(/^Session ouverte avec Bob · X3DH · \d{2}:\d{2}$/);
    expect(bobCard.pill).toMatch(/^Session ouverte avec Alice · X3DH · \d{2}:\d{2}$/);
    expect(aliceCard.open).toBe(true);
    expect(aliceCard.explanations[0]).toContain('4 échanges Diffie-Hellman');
    expect(bobCard.explanations[0]).toContain('4 échanges Diffie-Hellman');
    // The initiator checked the signature of the prekey; the recipient has nothing to check.
    expect(aliceCard.signatureLine).toBe(
      'Signature de la pré-clé de Bob vérifiée avec sa clé d’identité.',
    );
    expect(bobCard.signatureLine).toBeNull();

    const labels = [
      'identité Alice × pré-clé signée Bob',
      'éphémère Alice × identité Bob',
      'éphémère Alice × pré-clé signée Bob',
      'éphémère Alice × clé à usage unique Bob',
    ];
    for (const card of [aliceCard, bobCard]) {
      expect(card.exchanges.map((step) => step.step)).toEqual(['DH1', 'DH2', 'DH3', 'DH4']);
      expect(card.exchanges.map((step) => step.label)).toEqual(labels);
      for (const step of card.exchanges) {
        expect(step.hex).toMatch(/^[0-9a-f]{64}$/);
      }
      expect(card.sharedKey?.hex).toMatch(/^[0-9a-f]{64}$/);
      expect(card.sharedKey?.label).toBe('Secret partagé SK · HKDF(DH1 ‖ DH2 ‖ DH3 [‖ DH4])');
      // Four distinct exchanges, and a secret that is none of them.
      const values = [...card.exchanges.map((step) => step.hex), card.sharedKey?.hex];
      expect(new Set(values).size).toBe(5);
    }
    // Both sides computed the same values, each with its own private keys.
    expect(bobCard.exchanges.map((step) => step.hex)).toEqual(
      aliceCard.exchanges.map((step) => step.hex),
    );
    expect(bobCard.sharedKey?.hex).toBe(aliceCard.sharedKey?.hex);
    // The secret never circulated, nor did any exchange output.
    for (const hex of [
      ...aliceCard.exchanges.map((step) => step.hex ?? ''),
      aliceCard.sharedKey?.hex ?? '',
    ]) {
      expect(wireCarriesBytes(duo.aliceWire, hex)).toBe(false);
      expect(wireCarriesBytes(duo.bobWire, hex)).toBe(false);
    }
    // The card shows up once, before the message that opened the session.
    await expect(duo.alice.locator('.session-opening')).toHaveCount(1);
    await expect(duo.bob.locator('.session-opening')).toHaveCount(1);
  });

  test('with Bob offline, the session still opens and Bob later shows the same secret', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await closeAndWaitOffline(bob, alice, 'Bob');
    await setTeaching(alice, true);
    await sendMessage(alice, 'Bob', 'Pendant ton absence ZXQ-2201');
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
    await alice.locator('.session-opening details.trace > summary.trace__summary').click();
    const aliceCard = await readSessionOpening(alice);
    expect(aliceCard.exchanges).toHaveLength(4);

    const returning = await bobContext.newPage();
    await joinRoom(returning, roomId, 'Bob');
    await setTeaching(returning, true);
    await expect.poll(() => messageTexts(returning)).toEqual(['Pendant ton absence ZXQ-2201']);
    await returning.locator('.session-opening details.trace > summary.trace__summary').click();
    const bobCard = await readSessionOpening(returning);
    expect(bobCard.sharedKey?.hex).toBe(aliceCard.sharedKey?.hex);
    expect(bobCard.exchanges.map((step) => step.hex)).toEqual(
      aliceCard.exchanges.map((step) => step.hex),
    );
  });

  test('without a one-time prekey left, only three exchanges are listed and said', async ({
    newContext,
    baseURL,
  }) => {
    const alice = await (await newContext()).newPage();
    const bobContext = await newContext();
    const bob = await bobContext.newPage();
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    // Bob has 10 one-time prekeys on the relay: a raw client drains them all while he is away.
    await closeAndWaitOffline(bob, alice, 'Bob');
    const drained = await drainOneTimePrekeys(baseURL ?? '', roomId, 'Bob');
    expect(drained.served).toBeGreaterThanOrEqual(10);
    expect(drained.lastHadOneTimeKey).toBe(false);

    await setTeaching(alice, true);
    await sendMessage(alice, 'Bob', 'Sans clé à usage unique ZXQ-2202');
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
    await alice.locator('.session-opening details.trace > summary.trace__summary').click();
    const aliceCard = await readSessionOpening(alice);
    expect(aliceCard.exchanges.map((step) => step.step)).toEqual(['DH1', 'DH2', 'DH3']);
    expect(aliceCard.explanations[0]).toContain('3 échanges Diffie-Hellman');

    const returning = await bobContext.newPage();
    await joinRoom(returning, roomId, 'Bob');
    await setTeaching(returning, true);
    await expect.poll(() => messageTexts(returning)).toEqual(['Sans clé à usage unique ZXQ-2202']);
    await returning.locator('.session-opening details.trace > summary.trace__summary').click();
    const bobCard = await readSessionOpening(returning);
    expect(bobCard.exchanges.map((step) => step.step)).toEqual(['DH1', 'DH2', 'DH3']);
    expect(bobCard.sharedKey?.hex).toBe(aliceCard.sharedKey?.hex);
  });
});

/**
 * Asks the relay for the bundle of a pseudo until it has no one-time prekey
 * left to serve, from a raw client that is not a participant of the room.
 *
 * @param origin - Origin the app is served on.
 * @param roomId - Room to drain.
 * @param target - Pseudo whose one-time prekeys are consumed.
 * @returns How many bundles were served and whether the last one held a one-time prekey.
 * @remarks A bundle request needs an authenticated pseudo: the raw client
 *   registers as `Drain` for the time of the drain.
 */
async function drainOneTimePrekeys(
  origin: string,
  roomId: string,
  target: string,
): Promise<{ served: number; lastHadOneTimeKey: boolean }> {
  const peer = await RawPeer.join(origin, roomId, 'Drain');
  try {
    let served = 0;
    let lastHadOneTimeKey = true;
    while (lastHadOneTimeKey && served < 30) {
      const bundle = await peer.requestBundle(target);
      if (bundle === null) {
        throw new Error(`${target} is not registered in the room.`);
      }
      served += 1;
      lastHadOneTimeKey = bundle.oneTimePrekey !== null;
    }
    return { served, lastHadOneTimeKey };
  } finally {
    peer.close();
  }
}

/** Kinds of entries of the thread, in DOM order, reduced to what a visitor tells apart. */
type ThreadEntry = string;

/**
 * Lists the entries of the thread in display order: the session card, the
 * turn markers (with their title) and the messages (with their text).
 *
 * @param page - Tab showing a conversation.
 * @returns One short description per entry.
 */
async function threadOutline(page: Page): Promise<ThreadEntry[]> {
  return page.locator('.thread__log').evaluate((log) =>
    Array.from(log.children).map((child) => {
      const clean = (text: string | null | undefined): string =>
        (text ?? '').replace(/\s+/g, ' ').trim();
      if (child.classList.contains('session-opening')) {
        return 'x3dh';
      }
      if (child.classList.contains('ratchet-turn')) {
        return `turn: ${clean(child.querySelector('.ratchet-turn__title')?.textContent)}`;
      }
      if (child.classList.contains('message')) {
        return `message: ${clean(child.querySelector('.message__bubble')?.textContent)}`;
      }
      return `other: ${child.className}`;
    }),
  );
}

test.describe('F3.3 a change of speaker is marked and explained when the ratchet turns', () => {
  test('a marker with its explanation stands before each message that turns the ratchet, on both tabs', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    const script: readonly Line[] = [
      ['Alice', 'a1 ZXQ-3301'],
      ['Alice', 'a2 ZXQ-3302'],
      ['Bob', 'b1 KJW-3303'],
      ['Bob', 'b2 KJW-3304'],
      ['Alice', 'a3 ZXQ-3305'],
      ['Bob', 'b3 KJW-3306'],
    ];
    await play(duo, script);
    await capture(duo.alice, 'f3', 'f3-3-alice-turn-markers');
    await capture(duo.bob, 'f3', 'f3-3-bob-turn-markers');

    // The same story on both tabs: the opening, then a marker only where the speaker changes.
    const expected = [
      'x3dh',
      'message: a1 ZXQ-3301',
      'message: a2 ZXQ-3302',
      'turn: Nouvelles clés Diffie-Hellman : tour de Bob',
      'message: b1 KJW-3303',
      'message: b2 KJW-3304',
      'turn: Nouvelles clés Diffie-Hellman : tour d’Alice',
      'message: a3 ZXQ-3305',
      'turn: Nouvelles clés Diffie-Hellman : tour de Bob',
      'message: b3 KJW-3306',
    ];
    expect(await threadOutline(duo.alice)).toEqual(expected);
    expect(await threadOutline(duo.bob)).toEqual(expected);

    // Each marker explains the step.
    for (const page of [duo.alice, duo.bob]) {
      const markers = await readTurnMarkers(page);
      expect(markers).toHaveLength(3);
      for (const marker of markers) {
        expect(marker.explanation).toBe(
          'Une nouvelle paire de clés a été tirée et mélangée à la clé racine : les clés des messages suivants ne se calculent pas à partir des précédentes.',
        );
      }
    }

    // The message that turned the ratchet says so, from each side: Bob's first answer.
    for (const index of [2, 4, 5]) {
      await expandTrace(duo.alice, index);
      await expandTrace(duo.bob, index);
    }
    const aliceReceivesTurn = await readTrace(messages(duo.alice).nth(2));
    expect(aliceReceivesTurn.explanations[0]).toContain('Bob a changé de paire Diffie-Hellman');
    const bobSendsTurn = await readTrace(messages(duo.bob).nth(2));
    expect(bobSendsTurn.explanations[0]).toContain(
      'Alice a écrit avec une nouvelle clé de cliquet',
    );
    // The second message of a turn is an ordinary one.
    const noTurn = await readTrace(messages(duo.alice).nth(3));
    expect(noTurn.explanations[0]).toContain('La clé de chaîne de réception n°1');
    // Fresh ratchet public key at each turn, same inside a turn.
    const dh = async (page: Page, index: number): Promise<string | null | undefined> =>
      (await readTrace(messages(page).nth(index))).header?.dh;
    await expandTrace(duo.alice, 3);
    expect(await dh(duo.alice, 2)).toBe(await dh(duo.alice, 3));
    expect(await dh(duo.alice, 3)).not.toBe(await dh(duo.alice, 4));
    expect(await dh(duo.alice, 4)).not.toBe(await dh(duo.alice, 5));
  });

  test('without the teaching mode there is no marker at all', async ({ newContext }) => {
    const duo = await openDuo(newContext, false);
    await play(duo, SCRIPT);
    await expect(duo.alice.locator('.ratchet-turn')).toHaveCount(0);
    await expect(duo.bob.locator('.ratchet-turn')).toHaveCount(0);
    await setTeaching(duo.alice, true);
    await expect(duo.alice.locator('.ratchet-turn')).toHaveCount(2);
    await expect(duo.bob.locator('.ratchet-turn')).toHaveCount(0);
  });
});

/**
 * Changes one character of a base64url text to a different valid one.
 *
 * @param text - Original text.
 * @param index - Position to change, not the final character.
 * @returns The text with a different character at `index`.
 */
function alterAt(text: string, index: number): string {
  const original = text.charAt(index);
  return `${text.slice(0, index)}${original === 'A' ? 'B' : 'A'}${text.slice(index + 1)}`;
}

/** Marker of the message that the interference destroys: it must never be displayed. */
const DESTROYED = 'SECRET-DEUX-QWZ-5521';

/**
 * Plays Alice sending three messages to an offline Bob, whose tab (teaching
 * mode on) then receives them through the given interference.
 *
 * @param newContext - Fixture opening an isolated browser context.
 * @param release - Interference applied to the three deliveries.
 * @returns Bob's returning tab, and the context that holds his identity.
 */
async function bobReceivesThroughInterference(
  newContext: NewContext,
  release: (held: readonly DeliverFrame[]) => DeliverFrame[],
): Promise<{ bob: Page; alice: Page }> {
  const alice = await (await newContext()).newPage();
  const bobContext = await newContext();
  const first = await bobContext.newPage();
  const roomId = await createRoom(alice);
  await enterRoom(alice, 'Alice');
  await joinRoom(first, roomId, 'Bob');
  await closeAndWaitOffline(first, alice, 'Bob');
  for (const [index, text] of ['un ZXQ-4401', DESTROYED, 'trois ZXQ-4403'].entries()) {
    await sendMessage(alice, 'Bob', text);
    await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(index + 1);
  }
  const bob = await bobContext.newPage();
  await interceptDeliveries(bob, 3, release);
  await joinRoom(bob, roomId, 'Bob');
  await setTeaching(bob, true);
  return { bob, alice };
}

test.describe('F3.4 a rejected message explains why, without any plaintext', () => {
  test('an altered ciphertext: the trace says the message was tampered with and shows no text', async ({
    newContext,
  }) => {
    const { bob } = await bobReceivesThroughInterference(newContext, ([a, b, c]) => {
      if (a === undefined || b === undefined || c === undefined) {
        throw new Error('Three deliveries were expected.');
      }
      return [a, { ...b, payload: alterAt(b.payload, b.payload.length - 3) }, c];
    });
    await expect.poll(() => messageTexts(bob)).toEqual(['un ZXQ-4401', 'trois ZXQ-4403']);
    const rejected = rejectedMessages(bob);
    await expect(rejected).toHaveCount(1);
    await rejected.locator('details.trace > summary.trace__summary').click();
    await capture(bob, 'f3', 'f3-4-rejected-tampered-trace');

    const trace = await readTrace(rejected);
    expect(trace.summary).toBe('Pourquoi ce message a été rejeté');
    expect(trace.explanations).toEqual([
      'Ce message a été rejeté : authentification invalide, le message a été altéré. Aucun texte n’a été produit et l’état de la session n’a pas changé.',
    ]);
    // What the trace may show: the public header and ciphertext, as received.
    expect(trace.header?.location).toBe(RELAY_TAG);
    expect(trace.values.some((value) => value.label.startsWith('Texte chiffré'))).toBe(true);
    // The bubble of a rejected message holds the reason, not a text; nothing of the destroyed text is anywhere.
    await expect(rejected).toContainText('La session continue');
    expect(await rejected.locator('.message__bubble').innerText()).not.toContain('ZXQ');
    const page = await bob.content();
    expect(page).not.toContain(DESTROYED);
    expect(page).not.toContain('QWZ-5521');
    const keystore = await dumpKeystore(bob);
    // Searched as 12-byte pieces, plain or encoded, in every string and in the bytes: three
    // characters could turn up by chance in random keys.
    expect(holdsPlaintext([keystore, keystore.bytes.join('')], DESTROYED)).toBe(false);

    // After a reload the rejection and its reason stay; its secrets are said to be erased.
    await bob.reload();
    await expect(bob.getByText('Alice en ligne')).toBeVisible();
    await expect(rejectedMessages(bob)).toHaveCount(1);
    const after = await readTrace(rejectedMessages(bob));
    expect(after.summary).toBe('Pourquoi ce message a été rejeté');
    expect(after.explanations[0]).toContain('authentification invalide');
    expect(after.explanations.join(' ')).toContain(
      'les secrets de ce message (clés) ont été effacés',
    );
    expect(after.text).not.toContain('QWZ');
  });

  test('a replayed envelope: the trace says it was already received and shows no text', async ({
    newContext,
  }) => {
    const { bob } = await bobReceivesThroughInterference(newContext, ([a, b, c]) => {
      if (a === undefined || b === undefined || c === undefined) {
        throw new Error('Three deliveries were expected.');
      }
      return [a, b, c, { ...b, id: randomUUID() }];
    });
    await expect
      .poll(() => messageTexts(bob))
      .toEqual(['un ZXQ-4401', DESTROYED, 'trois ZXQ-4403']);
    const rejected = rejectedMessages(bob);
    await expect(rejected).toHaveCount(1);
    await expandTrace(bob, 3);
    const trace = await readTrace(rejected);
    expect(trace.summary).toBe('Pourquoi ce message a été rejeté');
    expect(trace.explanations[0]).toContain(
      'il avait déjà été reçu une fois : ce second exemplaire n’est pas déchiffré.',
    );
    expect(trace.explanations[0]).toContain('Aucun texte n’a été produit');
    // The first copy is displayed once; the rejected copy holds none of its text.
    expect(trace.text).not.toContain('QWZ');
    expect(await rejected.locator('.message__bubble').innerText()).not.toContain('QWZ');
    expect(await bob.getByText(DESTROYED).count()).toBe(1);
  });

  test('every rejection keeps the session alive and the trace of the later messages intact', async ({
    newContext,
  }) => {
    const { bob, alice } = await bobReceivesThroughInterference(newContext, ([a, b, c]) => {
      if (a === undefined || b === undefined || c === undefined) {
        throw new Error('Three deliveries were expected.');
      }
      return [a, { ...b, payload: alterAt(b.payload, 110) }, c];
    });
    await expect(rejectedMessages(bob)).toHaveCount(1);
    await sendMessage(alice, 'Bob', 'quatre ZXQ-4404');
    await expect(messages(bob).getByText('quatre ZXQ-4404')).toBeVisible();
    await expandTrace(bob, 3);
    const latest = await readTrace(messages(bob).nth(3));
    expect(latest.summary).toBe('Comment ce message a été déchiffré');
    expect(latest.values[0]?.label).toBe('Clé de chaîne de réception n°3');
  });
});

test.describe('F3 capricious network: hold, release in another order, lose one', () => {
  test('envelopes are held in the tab, released in another order and one is lost; Bob puts them back in order', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    const texts = {
      a: 'Alpha ZXQ-5101',
      b: 'Bravo ZXQ-5102',
      c: 'Charlie ZXQ-5103',
      d: 'Delta ZXQ-5104',
    };
    const hold = duo.alice.getByRole('switch', { name: 'Retenir mes envois' });
    await hold.click();
    await expect(hold).toHaveAttribute('aria-checked', 'true');
    await expect(duo.alice.getByText('Aucun envoi retenu')).toBeVisible();
    for (const [index, text] of [texts.a, texts.b, texts.c].entries()) {
      await sendMessage(duo.alice, 'Bob', text);
      await expect(duo.alice.locator('.capricious__item')).toHaveCount(index + 1);
    }

    // Held: listed in the order of writing, marked on the messages, and nothing left the tab.
    const items = duo.alice.locator('.capricious__item');
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText('Retenu n°1 · pour Bob');
    await expect(items.nth(1)).toContainText('Retenu n°2 · pour Bob');
    await expect(items.nth(2)).toContainText('Retenu n°3 · pour Bob');
    await expect(duo.alice.getByText('Retenu avant l’envoi')).toHaveCount(3);
    await capture(duo.alice, 'f3', 'f3-capricious-held');
    expect(framesOf(duo.aliceWire, 'sent', 'envelope.send')).toHaveLength(0);
    await duo.alice.waitForTimeout(500);
    await expect(messages(duo.bob)).toHaveCount(0);

    // Lose Bravo, release Charlie first, then Alpha.
    await items
      .filter({ hasText: texts.b })
      .getByRole('button', { name: /^Perdre/ })
      .click();
    await expect(items).toHaveCount(2);
    await items
      .filter({ hasText: texts.c })
      .getByRole('button', { name: /^Relâcher/ })
      .click();
    await expect.poll(() => messageTexts(duo.bob)).toEqual([texts.c]);
    await items
      .filter({ hasText: texts.a })
      .getByRole('button', { name: /^Relâcher/ })
      .click();
    // Bob shows them in the order they were written, not the order they arrived.
    await expect.poll(() => messageTexts(duo.bob)).toEqual([texts.a, texts.c]);
    await expect(items).toHaveCount(0);

    // The relay saw the envelopes in the released order: Charlie (n = 2) before Alpha (n = 0).
    const sent = framesOf(duo.aliceWire, 'sent', 'envelope.send').map((frame) =>
      parsePayload(String(frame.payload)),
    );
    expect(sent.map((part) => part.messageNumber)).toEqual([2, 0]);
    // On Alice's side: Alpha and Charlie sent, Bravo lost with its reason.
    await expect(duo.alice.getByText('Retenu avant l’envoi')).toHaveCount(0);
    const bravo = messages(duo.alice).filter({ hasText: texts.b });
    await expect(bravo).toContainText('Non envoyé');
    await expect(bravo).toContainText('l’enveloppe a été perdue en route.');
    // Bob never gets Bravo, and nothing is rejected.
    await expect(duo.bob.getByText(texts.b)).toHaveCount(0);
    await expect(rejectedMessages(duo.bob)).toHaveCount(0);
    // The session carries on: with the switch off, the next message arrives normally.
    await hold.click();
    await sendMessage(duo.alice, 'Bob', texts.d);
    await expect.poll(() => messageTexts(duo.bob)).toEqual([texts.a, texts.c, texts.d]);

    // The teaching mode tells what happened to the keys on Bob's side.
    for (const index of [0, 1, 2]) {
      await expandTrace(duo.bob, index);
    }
    await capture(duo.bob, 'f3', 'f3-capricious-bob-out-of-order');
    const alpha = await readTrace(messages(duo.bob).nth(0));
    const charlie = await readTrace(messages(duo.bob).nth(1));
    const delta = await readTrace(messages(duo.bob).nth(2));
    expect(charlie.explanations.join(' ')).toContain('2 clé(s) de message ont été mises de côté');
    expect(alpha.explanations[0]).toContain('Ce message est arrivé après un message plus récent');
    expect(alpha.explanations[0]).toContain('n°0');
    expect(alpha.values[0]?.label).toBe('Clé de message n°0 mise de côté');
    expect(alpha.values[0]?.location).toBe(SECRET_TAG);
    expect(alpha.values[0]?.hex).toMatch(/^[0-9a-f]{64}$/);
    expect(delta.values[0]?.label).toBe('Clé de chaîne de réception n°3');

    // Every key shown is different; the same chain keys at both ends, though Charlie crossed a gap.
    const aliceCharlie = await readTrace(messages(duo.alice).filter({ hasText: texts.c }));
    const aliceDelta = await readTrace(messages(duo.alice).filter({ hasText: texts.d }));
    const shown = [alpha.values[0]?.hex, chainKeyOf(charlie), chainKeyOf(delta)];
    expect(new Set(shown).size).toBe(3);
    expect(chainKeyOf(aliceCharlie)).toBe(chainKeyOf(charlie));
    expect(chainKeyOf(aliceDelta)).toBe(chainKeyOf(delta));
    expect(chainKeyOf(aliceCharlie)).not.toBe(chainKeyOf(aliceDelta));
  });

  test('a held message says its header and ciphertext have not left the tab, until it is released', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    const text = 'Encore retenu ZXQ-5105';
    await duo.alice.getByRole('switch', { name: 'Retenir mes envois' }).click();
    await sendMessage(duo.alice, 'Bob', text);
    await expect(duo.alice.locator('.capricious__item')).toHaveCount(1);
    const entry = messages(duo.alice).filter({ hasText: text });
    await expandTrace(duo.alice, (await messages(duo.alice).count()) - 1);
    const held = await readTrace(entry);
    expect(held.header?.location).toBe('Retenu · pas encore envoyé au relais');
    expect(held.values.at(-1)?.location).toBe('Retenu · pas encore envoyé au relais');
    expect(held.text).not.toContain(RELAY_TAG);
    // The chain key is a secret of the tab, held or not.
    expect(held.values[0]?.location).toBe(SECRET_TAG);
    await capture(duo.alice, 'f3', 'f3-capricious-held-location');
    expect(framesOf(duo.aliceWire, 'sent', 'envelope.send')).toHaveLength(0);

    await duo.alice.getByRole('button', { name: /^Relâcher/ }).click();
    await expect.poll(() => messageTexts(duo.bob)).toEqual([text]);
    const sent = await readTrace(entry);
    expect(sent.header?.location).toBe(RELAY_TAG);
    expect(sent.values.at(-1)?.location).toBe(RELAY_TAG);
  });

  test('turning the teaching mode off releases what is held, oldest first; the hold is only offered in teaching mode', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext, false);
    await expect(duo.alice.getByRole('switch', { name: 'Retenir mes envois' })).toHaveCount(0);
    await setTeaching(duo.alice, true);
    await duo.alice.getByRole('switch', { name: 'Retenir mes envois' }).click();
    await sendMessage(duo.alice, 'Bob', 'premier ZXQ-5201');
    await expect(duo.alice.locator('.capricious__item')).toHaveCount(1);
    await sendMessage(duo.alice, 'Bob', 'second ZXQ-5202');
    await expect(duo.alice.locator('.capricious__item')).toHaveCount(2);
    await setTeaching(duo.alice, false);
    await expect.poll(() => messageTexts(duo.bob)).toEqual(['premier ZXQ-5201', 'second ZXQ-5202']);
    const sent = framesOf(duo.aliceWire, 'sent', 'envelope.send').map(
      (frame) => parsePayload(String(frame.payload)).messageNumber,
    );
    expect(sent).toEqual([0, 1]);
  });
});

test.describe('F3 after a reload the secrets of the old messages are erased', () => {
  test('the traces announce it, and no displayed secret is left in IndexedDB', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await play(duo, SCRIPT);
    await duo.alice.locator('.session-opening details.trace > summary.trace__summary').click();
    for (const index of SCRIPT.keys()) {
      await expandTrace(duo.alice, index);
    }
    // Everything the tab displayed as a secret before the reload, and its public parts.
    const secrets: string[] = [];
    const headerKeys: (string | null | undefined)[] = [];
    const ciphertexts: (string | null | undefined)[] = [];
    for (const index of SCRIPT.keys()) {
      const trace = await readTrace(messages(duo.alice).nth(index));
      secrets.push(chainKeyOf(trace));
      headerKeys.push(trace.header?.dh);
      ciphertexts.push(trace.values[1]?.hex);
    }
    const opening = await readSessionOpening(duo.alice);
    for (const step of [...opening.exchanges, opening.sharedKey]) {
      secrets.push(step?.hex ?? '');
    }
    expect(secrets).toHaveLength(SCRIPT.length + 5);
    expect(secrets.every((hex) => /^[0-9a-f]{64}$/.test(hex))).toBe(true);

    await duo.alice.reload();
    await expect(duo.alice.getByText('Bob en ligne')).toBeVisible();
    // The mode is remembered for the tab; the thread comes back.
    await expect(duo.alice.getByRole('switch', { name: 'Pédagogie' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect.poll(() => messageTexts(duo.alice)).toEqual(SCRIPT.map(([, text]) => text));
    await duo.alice.locator('.session-opening details.trace > summary.trace__summary').click();
    for (const index of SCRIPT.keys()) {
      await expandTrace(duo.alice, index);
    }
    await capture(duo.alice, 'f3', 'f3-reload-secrets-erased');

    // The secrets are announced as erased, message by message and in the session card.
    for (const index of SCRIPT.keys()) {
      const trace = await readTrace(messages(duo.alice).nth(index));
      expect(trace.values[0]?.hex, `chain key of message ${String(index)}`).toBeNull();
      expect(trace.values[0]?.erasedText).toBe('Secret effacé au rechargement');
      expect(trace.explanations.join(' ')).toContain(
        'les secrets de ce message (clés) ont été effacés de cet onglet',
      );
      // The public part, the one the relay saw, is kept as it was.
      expect(trace.header?.dh).toBe(headerKeys[index]);
      expect(trace.values[1]?.hex).toBe(ciphertexts[index]);
      expect(trace.text).not.toContain(secrets[index] ?? 'x');
    }
    const reopened = await readSessionOpening(duo.alice);
    expect(reopened.explanations.join(' ')).toContain('ont été effacés de cet onglet');
    for (const step of [...reopened.exchanges, reopened.sharedKey]) {
      expect(step?.hex).toBeNull();
    }
    expect(reopened.text).toContain('Secret effacé au rechargement');

    // And they are not in IndexedDB. Controls first: the search finds stored bytes.
    const dump = await dumpKeystore(duo.alice);
    expect(dump.records).toEqual({ identity: 1, sessions: 1, messages: SCRIPT.length });
    const identity = await readStoredIdentity(duo.alice, duo.roomId, 'Alice');
    const identityPrivate = Buffer.from(identity?.privateKeys[0] ?? '', 'base64url').toString(
      'hex',
    );
    expect(keystoreHolds(dump, identityPrivate), 'control: the identity key is stored').toBe(true);
    expect(
      keystoreHolds(dump, ciphertexts[0] ?? ''),
      'control: the public ciphertext is stored',
    ).toBe(true);
    for (const secret of secrets) {
      expect(keystoreHolds(dump, secret), `a displayed secret is stored: ${secret}`).toBe(false);
    }
  });

  test('the receiving tab erases its secrets too, and the next message shows a fresh one', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    await play(duo, SCRIPT.slice(0, 3));
    for (const index of [0, 1, 2]) {
      await expandTrace(duo.bob, index);
    }
    const before = await Promise.all(
      [0, 1, 2].map(async (index) => chainKeyOf(await readTrace(messages(duo.bob).nth(index)))),
    );
    await duo.bob.reload();
    await expect(duo.bob.getByText('Alice en ligne')).toBeVisible();
    await expect.poll(() => messageTexts(duo.bob)).toHaveLength(3);
    for (const index of [0, 1, 2]) {
      await expandTrace(duo.bob, index);
      const trace = await readTrace(messages(duo.bob).nth(index));
      expect(trace.values[0]?.hex).toBeNull();
      expect(trace.values[0]?.erasedText).toBe('Secret effacé au rechargement');
    }
    const dump = await dumpKeystore(duo.bob);
    for (const secret of before) {
      expect(keystoreHolds(dump, secret)).toBe(false);
    }
    // The session survives the reload; the next message shows a secret again, a new one.
    await sendMessage(duo.alice, 'Bob', 'Après le rechargement MHV-9047');
    await expect(messages(duo.bob)).toHaveCount(4);
    await expandTrace(duo.bob, 3);
    const fresh = await readTrace(messages(duo.bob).nth(3));
    expect(fresh.values[0]?.hex).toMatch(/^[0-9a-f]{64}$/);
    expect(before).not.toContain(chainKeyOf(fresh));
  });
});

/**
 * Measures how far the page overflows horizontally.
 *
 * @param page - Tab to measure.
 * @returns Pixels of horizontal scroll beyond the viewport width; 0 when none.
 */
async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

/**
 * Finds the elements of the teaching mode that stick out of the viewport.
 *
 * @param page - Tab showing a conversation with open disclosures.
 * @returns A description of each trace element whose right edge is past the viewport.
 */
async function traceElementsOutside(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    for (const element of Array.from(
      document.querySelectorAll(
        '.trace, .trace__body, .cipher-value, .cipher-value__bytes, .trace__fields, .session-opening, .ratchet-turn, .capricious, .capricious__item',
      ),
    )) {
      const box = element.getBoundingClientRect();
      if (box.width > 0 && (box.right > width + 1 || box.left < -1)) {
        found.push(
          `${element.className} [${String(Math.round(box.left))}, ${String(Math.round(box.right))}] > ${String(width)}`,
        );
      }
    }
    return found;
  });
}

test.describe('F3 edge cases: widths, English, keyboard, odd pseudos, relay cut', () => {
  test('the copy button puts the whole value on the clipboard, and a long ciphertext opens in full', async ({
    newContext,
    baseURL,
  }) => {
    const duo = await openDuo(newContext);
    await duo.alice.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(baseURL ?? 'http://localhost').origin,
    });
    await play(duo, [
      ['Alice', `Un message assez long pour un texte chiffré coupé ${'x'.repeat(40)} ZXQ-6101`],
    ]);
    await expandTrace(duo.alice, 0);
    const trace = await readTrace(messages(duo.alice).nth(0));
    const entry = messages(duo.alice).nth(0);
    const copyKey = entry.getByRole('button', {
      name: /^Copier la valeur « Clé de chaîne d’envoi n°0 »$/,
    });
    await copyKey.click();
    await expect(entry.getByText('Valeur copiée.')).toBeAttached();
    expect(await duo.alice.evaluate(() => navigator.clipboard.readText())).toBe(chainKeyOf(trace));
    // The ciphertext is cut in the middle on screen, in full one click away, and copies whole.
    const cut = entry.locator('details.cipher-value__long');
    await expect(cut).toHaveCount(1);
    await expect(cut.locator('summary')).toContainText('…');
    await cut.locator('summary').click();
    const wire = parsePayload(String(framesOf(duo.aliceWire, 'sent', 'envelope.send')[0]?.payload));
    await expect(cut.locator('p.cipher-value__bytes')).toBeVisible();
    expect((await cut.locator('p.cipher-value__bytes').innerText()).replace(/\s+/g, '')).toBe(
      hexOfBase64Url(wire.ciphertext),
    );
    await entry.getByRole('button', { name: /^Copier la valeur « Texte chiffré/ }).click();
    expect(await duo.alice.evaluate(() => navigator.clipboard.readText())).toBe(
      hexOfBase64Url(wire.ciphertext),
    );
  });

  for (const [label, width, height] of [
    ['375 px', 375, 812],
    ['1440 px', 1440, 900],
  ] as const) {
    test(`${label}: traces, session card and capricious panel stay inside the screen`, async ({
      newContext,
    }) => {
      const alice = await (await newContext()).newPage();
      const bob = await (await newContext()).newPage();
      await alice.setViewportSize({ width, height });
      await bob.setViewportSize({ width, height });
      const roomId = await createRoom(alice);
      await enterRoom(alice, 'Alice');
      await joinRoom(bob, roomId, 'Bob');
      await expect(alice.getByText('Bob en ligne')).toBeAttached();
      await setTeaching(alice, true);
      await setTeaching(bob, true);
      // A message long enough to wrap, then the usual exchange.
      await play({ alice, bob }, [
        ['Alice', `Un très long message ${'mot '.repeat(60)}ZXQ-6001`],
        ['Bob', 'Réponse KJW-6002'],
        ['Alice', 'Suite MHV-6003'],
      ]);
      await alice.locator('.session-opening details.trace > summary.trace__summary').click();
      for (const index of [0, 1, 2]) {
        await expandTrace(alice, index);
      }
      // The capricious panel is part of the layout too.
      await expect(alice.getByRole('switch', { name: 'Retenir mes envois' })).toBeVisible();
      await alice.getByRole('switch', { name: 'Retenir mes envois' }).click();
      await sendMessage(alice, 'Bob', 'retenu ZXQ-6004');
      await expect(alice.locator('.capricious__item')).toHaveCount(1);

      for (const page of [alice, bob]) {
        expect(await horizontalOverflow(page)).toBe(0);
      }
      expect(await traceElementsOutside(alice)).toEqual([]);
      // Every disclosure is readable: its summary, key, header and ciphertext are on screen.
      await expect(messages(alice).nth(0).locator('.cipher-value__label').first()).toBeVisible();
      await capture(alice, 'f3', `f3-edge-${String(width)}px-alice`);
      // The composer stays reachable.
      await expect(composer(alice, 'Bob')).toBeVisible();
      await expect(alice.getByRole('button', { name: 'Envoyer' })).toBeVisible();
    });
  }

  test('English: every text of the teaching mode is translated, with the same values', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    await alice.goto('/');
    await alice.getByRole('radio', { name: 'English' }).check({ force: true });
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
    for (const page of [alice, bob]) {
      await page.getByRole('switch', { name: 'Teaching mode' }).click();
    }
    const send = async (page: Page, peer: string, text: string): Promise<void> => {
      const field = page.getByRole('textbox', { name: `Message to ${peer}` });
      await field.fill(text);
      await field.press('Enter');
    };
    await send(alice, 'Bob', 'one ZXQ-7001');
    await expect(bob.getByText('one ZXQ-7001')).toBeVisible();
    await send(bob, 'Alice', 'two KJW-7002');
    await expect(alice.getByText('two KJW-7002')).toBeVisible();
    await send(alice, 'Bob', 'three MHV-7003');
    await expect(bob.getByText('three MHV-7003')).toBeVisible();
    await alice.locator('.session-opening details.trace > summary.trace__summary').click();
    for (const index of [0, 1, 2]) {
      await expandTrace(alice, index);
    }
    await capture(alice, 'f3', 'f3-edge-english-alice');

    const first = await readTrace(messages(alice).nth(0));
    expect(first.summary).toBe('How this message was encrypted');
    expect(first.values[0]?.label).toBe('Sending chain key no. 0');
    expect(first.values[1]?.label).toMatch(/^Ciphertext · XChaCha20-Poly1305 · \d+ bytes$/);
    expect(first.explanations[0]).toContain('First message of the session');
    const second = await readTrace(messages(alice).nth(1));
    expect(second.summary).toBe('How this message was decrypted');
    expect(second.values[0]?.label).toBe('Receiving chain key no. 0');
    expect(second.explanations[0]).toContain('switched to a new Diffie-Hellman key pair');
    const card = await readSessionOpening(alice);
    expect(card.pill).toMatch(/^Session opened with Bob · X3DH · /);
    expect(card.exchanges.map((step) => step.label)).toEqual([
      'identity of Alice × signed prekey of Bob',
      'ephemeral of Alice × identity of Bob',
      'ephemeral of Alice × signed prekey of Bob',
      'ephemeral of Alice × one-time prekey of Bob',
    ]);
    expect(card.sharedKey?.label).toBe('Shared secret SK · HKDF(DH1 ‖ DH2 ‖ DH3 [‖ DH4])');
    expect((await readTurnMarkers(alice)).map((marker) => marker.title)).toEqual([
      'New Diffie-Hellman keys: turn of Bob',
      'New Diffie-Hellman keys: turn of Alice',
    ]);
    // Nothing of the teaching mode is left in French.
    const french =
      /\b(clés?|chiffré|déchiffré|octets|onglet|Envoyé au relais|Retenir|Réseau|Pédagogie|échanges|tour d[e’])/i;
    for (const text of await alice.locator('.thread__log, .capricious').allInnerTexts()) {
      expect(withoutOpaqueTokens(text)).not.toMatch(french);
    }
    await expect(alice.locator('.capricious')).toContainText('Capricious network');
    // The same bytes as in French: the tab shows the real values, whatever the language.
    const bobFirst = await readTrace(messages(bob).nth(0));
    expect(bobFirst.values[0]?.hex).toBe(first.values[0]?.hex);
    // A reload keeps English and the mode, and says the secrets were erased, in English.
    await alice.reload();
    await expect(alice.getByText('Bob online')).toBeVisible();
    await expandTrace(alice, 0);
    const erased = await readTrace(messages(alice).nth(0));
    expect(erased.values[0]?.erasedText).toBe('Secret erased on reload');
    expect(erased.explanations.join(' ')).toContain('The page was reloaded since');
  });

  test('keyboard only: switch the mode on, open the disclosures, hold and release an envelope', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext, false);
    const { alice } = duo;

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
    /**
     * Tells whether the focused element shows a visible focus indicator.
     *
     * @returns `true` when an outline or a shadow is drawn on it.
     */
    const focusIsVisible = async (): Promise<boolean> =>
      alice.evaluate(() => {
        const style = window.getComputedStyle(document.activeElement ?? document.body);
        return (
          (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) ||
          style.boxShadow !== 'none'
        );
      });

    await alice.locator('body').click({ position: { x: 5, y: 5 } });
    await tabTo('button[role="switch"]');
    expect(await alice.evaluate(() => document.activeElement?.textContent)).toContain('Pédagogie');
    expect(await focusIsVisible()).toBe(true);
    await alice.keyboard.press('Space');
    await expect(alice.getByRole('switch', { name: 'Pédagogie' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // Write with the keyboard, then reach the disclosure and open it with Enter.
    await tabTo('textarea');
    await alice.keyboard.type('Au clavier ZXQ-8001');
    await alice.keyboard.press('Enter');
    await expect(messages(alice)).toHaveCount(1);
    await expect(messages(duo.bob)).toHaveCount(1);
    await tabTo('details.trace > summary.trace__summary');
    expect(await focusIsVisible()).toBe(true);
    const opened = await alice.evaluate(
      () => (document.activeElement?.parentElement as HTMLDetailsElement | null)?.open,
    );
    await alice.keyboard.press('Enter');
    await expect
      .poll(() =>
        alice.evaluate(
          () => (document.activeElement?.parentElement as HTMLDetailsElement | null)?.open,
        ),
      )
      .toBe(!opened);

    // The capricious network by keyboard: hold, write, release.
    await alice.locator('textarea').focus();
    await alice.keyboard.press('Shift+Tab');
    await tabTo('button[role="switch"][aria-checked="false"]');
    expect(await alice.evaluate(() => document.activeElement?.textContent)).toContain(
      'Retenir mes envois',
    );
    await alice.keyboard.press('Enter');
    await tabTo('textarea');
    await alice.keyboard.type('Retenu au clavier ZXQ-8002');
    await alice.keyboard.press('Enter');
    await expect(alice.locator('.capricious__item')).toHaveCount(1);
    await expect(messages(duo.bob)).toHaveCount(1);
    await alice.locator('textarea').focus();
    // Backwards from the field: "Lose", then "Release".
    await alice.keyboard.press('Shift+Tab');
    expect(await alice.evaluate(() => document.activeElement?.textContent)).toContain('Perdre');
    await alice.keyboard.press('Shift+Tab');
    expect(await alice.evaluate(() => document.activeElement?.textContent)).toContain('Relâcher');
    expect(await focusIsVisible()).toBe(true);
    await alice.keyboard.press('Enter');
    await expect(messages(duo.bob)).toHaveCount(2);
    await expect
      .poll(() => messageTexts(duo.bob))
      .toEqual(['Au clavier ZXQ-8001', 'Retenu au clavier ZXQ-8002']);
  });

  test('pseudos named constructor and __proto__ work in the teaching mode', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const aliceErrors: string[] = [];
    const bobErrors: string[] = [];
    alice.on('pageerror', (error) => aliceErrors.push(error.message));
    bob.on('pageerror', (error) => bobErrors.push(error.message));
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'constructor');
    await joinRoom(bob, roomId, '__proto__');
    await expect(alice.getByText('__proto__ en ligne')).toBeVisible();
    await setTeaching(alice, true);
    await setTeaching(bob, true);
    const script: readonly (readonly [Page, string, Page, string])[] = [
      [alice, '__proto__', bob, 'un ZXQ-9001'],
      [bob, 'constructor', alice, 'deux KJW-9002'],
      [alice, '__proto__', bob, 'trois MHV-9003'],
    ];
    for (const [sender, peer, receiver, text] of script) {
      await sendMessage(sender, peer, text);
      await expect(messages(receiver).filter({ hasText: text })).toHaveCount(1);
    }
    await alice.locator('.session-opening details.trace > summary.trace__summary').click();
    await bob.locator('.session-opening details.trace > summary.trace__summary').click();
    const aliceCard = await readSessionOpening(alice);
    const bobCard = await readSessionOpening(bob);
    expect(aliceCard.pill).toContain('Session ouverte avec __proto__');
    expect(bobCard.pill).toContain('Session ouverte avec constructor');
    expect(aliceCard.exchanges[0]?.label).toBe('identité constructor × pré-clé signée __proto__');
    expect(bobCard.sharedKey?.hex).toBe(aliceCard.sharedKey?.hex);
    expect((await readTurnMarkers(alice)).map((marker) => marker.title)).toEqual([
      'Nouvelles clés Diffie-Hellman : tour de __proto__',
      'Nouvelles clés Diffie-Hellman : tour de constructor',
    ]);
    for (const index of [0, 1, 2]) {
      await expandTrace(alice, index);
      await expandTrace(bob, index);
      expect(chainKeyOf(await readTrace(messages(alice).nth(index)))).toBe(
        chainKeyOf(await readTrace(messages(bob).nth(index))),
      );
    }
    // The capricious panel names the odd pseudo, and a reload keeps everything.
    await alice.getByRole('switch', { name: 'Retenir mes envois' }).click();
    await sendMessage(alice, '__proto__', 'retenu ZXQ-9004');
    await expect(alice.locator('.capricious__item')).toContainText('pour __proto__');
    await alice.getByRole('switch', { name: 'Retenir mes envois' }).click();
    await expect.poll(() => messageTexts(bob)).toHaveLength(4);
    await alice.reload();
    await expect(alice.getByText('__proto__ en ligne')).toBeVisible();
    await expect.poll(() => messageTexts(alice)).toHaveLength(4);
    expect(aliceErrors).toEqual([]);
    expect(bobErrors).toEqual([]);
  });

  test('the relay is cut and restored: messages sent meanwhile arrive once, with consistent traces', async ({
    newContext,
  }) => {
    const duo = await openDuo(newContext);
    // Bob's link is the one under control: he goes offline, then comes back.
    const bobLink = await controlRelayLink(duo.bob);
    await duo.bob.reload();
    await expect(duo.bob.getByText('Alice en ligne')).toBeVisible();
    await play(duo, SCRIPT.slice(0, 1));
    bobLink.cut();
    await expect(duo.alice.getByText('Bob hors ligne')).toBeVisible();
    await sendMessage(duo.alice, 'Bob', 'Pendant la coupure ZXQ-9101');
    await expect(duo.alice.getByText('Envoyé', { exact: true })).toHaveCount(2);
    await sendMessage(duo.alice, 'Bob', 'Toujours coupé ZXQ-9102');
    await expect(duo.alice.getByText('Envoyé', { exact: true })).toHaveCount(3);
    bobLink.restore();
    await expect
      .poll(() => messageTexts(duo.bob), { timeout: 30_000 })
      .toHaveLength((await messageTexts(duo.alice)).length);
    const texts = await messageTexts(duo.alice);
    expect(await messageTexts(duo.bob)).toEqual(texts);
    for (const index of texts.keys()) {
      await expandTrace(duo.alice, index);
      await expandTrace(duo.bob, index);
    }
    const keys: string[] = [];
    for (const index of texts.keys()) {
      const sent = await readTrace(messages(duo.alice).nth(index));
      const received = await readTrace(messages(duo.bob).nth(index));
      expect(chainKeyOf(received)).toBe(chainKeyOf(sent));
      expect(received.values[1]?.hex).toBe(sent.values[1]?.hex);
      keys.push(chainKeyOf(sent));
    }
    expect(new Set(keys).size).toBe(texts.length);
    await expect(rejectedMessages(duo.bob)).toHaveCount(0);
    await capture(duo.bob, 'f3', 'f3-edge-relay-cut-bob');
  });
});
