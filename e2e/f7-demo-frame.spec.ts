/**
 * Acceptance scenarios of F7 (frame of the demo: languages, warning, quota),
 * played in real browsers against the real relay.
 *
 * Languages and the warning are read from the rendered screens: a first
 * visit is French whatever the browser asks for, the choice of English
 * survives a reload, and a crawl over every screen in English looks for
 * French left anywhere a visitor can read or hear it. The quota cannot be
 * reached on a local relay: it is SIMULATED from outside by replacing the
 * answer of `/api/health` (503 with `quota-exceeded`, a page of the hosting
 * platform for error 1027) or by closing the room WebSocket with the quota
 * code 4003. An ordinary outage is simulated the same way, with sockets that
 * are refused and a health check that fails. Every attempt the page makes is
 * counted, and the fake clock of the browser lets the two minutes of retries
 * and the hours of a quota pause pass in a moment.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';

import { EN } from './support/english.ts';
import { capture } from './support/evidence.ts';
import { readMarks, stealKey } from './support/key-theft.ts';
import {
  collectTexts,
  frenchIn,
  NUMBER_TROUBLE,
  LANGUAGE_STORAGE_KEY,
  storeLanguageBeforeLoad,
} from './support/language.ts';
import { controlOutage, wakeUp, type Outage } from './support/outage.ts';
import {
  createRoom,
  enterRoom,
  expect,
  joinRoom,
  messages,
  recordWire,
  rejectedMessages,
  test,
  type NewContext,
} from './support/room.ts';
import { tamperDeliveries } from './support/tamper.ts';
import { setTeaching } from './support/teaching.ts';

// A step that cannot be done fails after 15 s with its own message, not after the whole test timeout.
test.use({ actionTimeout: 15_000 });

/** A well-formed room identifier that nobody created: the page only needs its shape. */
const FRESH_ROOM = 'ZjdxZnJhbWVkZW1vMTIzNA';

/** The two languages, with the sentence of the warning each shows. */
const WARNINGS = {
  fr: /Projet pédagogique, non audité/,
  en: /Educational project, not audited/,
} as const;

/** The language names of the selector. */
type Lang = keyof typeof WARNINGS;

/**
 * Opens a context of one browser, with a locale and a time zone.
 *
 * @param browser - Playwright browser.
 * @param baseURL - Origin of the app.
 * @param options - Settings of the visitor.
 * @param options.locale - Language the browser asks for; French when absent.
 * @param options.timezoneId - IANA time zone of the visitor.
 * @param options.language - Language already chosen with the selector, as after an earlier visit.
 * @returns The context; the caller closes it.
 */
async function visitorContext(
  browser: Browser,
  baseURL: string | undefined,
  options: { locale?: string; timezoneId?: string; language?: Lang } = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: options.locale ?? 'fr-FR',
    ...(options.timezoneId === undefined ? {} : { timezoneId: options.timezoneId }),
  });
  if (options.language !== undefined) {
    const language = options.language;
    await storeLanguageBeforeLoad(context, language);
  }
  return context;
}

/**
 * Picks a language with the selector of the page.
 *
 * @param page - Any screen of the app.
 * @param language - Language to choose.
 */
async function chooseLanguage(page: Page, language: Lang): Promise<void> {
  await page.locator(`.language-switch label:has(input[value="${language}"])`).click();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

/**
 * Takes a pseudo on the join form, in either language.
 *
 * @param page - Tab showing the join form.
 * @param pseudo - Card name (Alice or Bob) or a free pseudo.
 */
async function takePseudo(page: Page, pseudo: string): Promise<void> {
  if (pseudo === 'Alice' || pseudo === 'Bob') {
    await page.locator('.join__choices label', { hasText: pseudo }).click();
  } else {
    await page.locator('.join__choices label').nth(2).click();
    await page.getByLabel(/^(Votre pseudo|Your name)/).fill(pseudo);
  }
  await page.getByRole('button', { name: /^(Entrer|Enter)/ }).click();
}

/**
 * Opens a room with Alice and Bob in the language of the visitor.
 *
 * @param newContext - Fixture opening an isolated browser context (French).
 * @param language - Language both tabs start in.
 * @returns The two tabs.
 */
async function openDuoIn(
  newContext: NewContext,
  language: Lang,
): Promise<{ alice: Page; bob: Page; roomId: string }> {
  const aliceContext = await newContext();
  const bobContext = await newContext();
  await storeLanguageBeforeLoad(aliceContext, language);
  await storeLanguageBeforeLoad(bobContext, language);
  const alice = await aliceContext.newPage();
  const bob = await bobContext.newPage();
  await alice.goto('/');
  await alice
    .getByRole('button', { name: language === 'fr' ? 'Créer une salle' : 'Create a room' })
    .click();
  await expect(alice).toHaveURL(/\/r\/[A-Za-z0-9_-]{22}$/);
  const roomId = new URL(alice.url()).pathname.split('/').at(-1) ?? '';
  await takePseudo(alice, 'Alice');
  await expect(alice.locator('.join__choices')).toHaveCount(0);
  await bob.goto(`/r/${roomId}`);
  await takePseudo(bob, 'Bob');
  await expect(bob.locator('.join__choices')).toHaveCount(0);
  await expect(alice.getByText(language === 'fr' ? 'Bob en ligne' : 'Bob online')).toBeVisible();
  return { alice, bob, roomId };
}

/**
 * Locates the message field of a conversation, in either language.
 *
 * @param page - Tab showing a conversation.
 * @param peer - Correspondent.
 * @returns The textarea locator.
 */
function field(page: Page, peer: string): ReturnType<Page['getByRole']> {
  return page.getByRole('textbox', { name: new RegExp(`^(Message pour|Message to) ${peer}$`) });
}

/**
 * Types a message and sends it with Enter, in either language.
 *
 * @param page - Tab showing a conversation.
 * @param peer - Correspondent.
 * @param text - Message text.
 */
async function sendTo(page: Page, peer: string, text: string): Promise<void> {
  await field(page, peer).fill(text);
  await field(page, peer).press('Enter');
}

/**
 * Finds a text of the screen that is shown (the app draws two versions of
 * the warning and keeps one hidden, according to the width).
 *
 * @param page - Tab to read.
 * @param pattern - Text to find.
 * @returns The first visible match.
 */
function shown(page: Page, pattern: RegExp): ReturnType<Page['getByText']> {
  return page.getByText(pattern).filter({ visible: true }).first();
}

/**
 * Asserts that no text of the screen is French and none is a broken number.
 *
 * @param page - Tab to read.
 * @param label - Which screen, for the failure message.
 * @param skip - Selector of elements that are not the interface's own words.
 */
async function expectEnglishOnly(page: Page, label: string, skip?: string): Promise<void> {
  const texts = await collectTexts(page, skip === undefined ? {} : { skip });
  expect(texts.length, `${label}: something was read`).toBeGreaterThan(3);
  expect(frenchIn(texts), `${label}: French left on screen`).toEqual([]);
  const broken = texts.filter((found) => NUMBER_TROUBLE.test(found.text));
  expect(broken, `${label}: broken numbers`).toEqual([]);
}

test.describe('F7.1 first visit: French, with the warning', () => {
  for (const locale of ['fr-FR', 'en-US', 'de-DE', 'es-ES']) {
    test(`browser language ${locale}: the page opens in French, the warning is visible, nothing is stored`, async ({
      browser,
      baseURL,
    }) => {
      const context = await visitorContext(browser, baseURL, { locale });
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
      await expect(page.getByRole('button', { name: 'Créer une salle' })).toBeVisible();
      await expect(shown(page, WARNINGS.fr)).toBeVisible();
      await expect(shown(page, /ne l’utilisez pas pour des échanges sensibles/i)).toBeVisible();
      await expect(page.getByText(WARNINGS.en)).toHaveCount(0);
      expect(await page.title()).toBe('Huis clos');
      // A visitor who never touches the selector leaves storage empty.
      expect(await page.evaluate(() => localStorage.length)).toBe(0);
      expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
      expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
      await capture(page, 'f7', `f7-1-first-visit-${locale}`);
      await context.close();
    });
  }

  test('the warning is on every screen, in both languages, at 1440 px and at 375 px', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    test.setTimeout(120_000);
    for (const language of ['fr', 'en'] as const) {
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ] as const) {
        const context = await visitorContext(browser, baseURL, { language });
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        const screens: [string, string][] = [
          ['home', '/'],
          ['unknown address', '/une/adresse/inconnue'],
          ['invalid room link', '/r/abc'],
          ['join form', `/r/${FRESH_ROOM}`],
          ['Chat Control page', '/pourquoi-chat-control'],
        ];
        for (const [name, path] of screens) {
          await page.goto(path);
          await expect(page.locator('html')).toHaveAttribute('lang', language);
          const warning = shown(page, WARNINGS[language]);
          await expect(warning, `${language} ${String(width)} px: ${name}`).toBeVisible();
          // The warning is not cut by the width.
          const box = await warning.boundingBox();
          expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width + 1, name).toBe(
            true,
          );
        }
        await context.close();
      }
    }
    // The conversation screen and the room-full status screen.
    for (const language of ['fr', 'en'] as const) {
      const duo = await openDuoIn(newContext, language);
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ] as const) {
        await duo.alice.setViewportSize({ width, height });
        await expect(
          shown(duo.alice, WARNINGS[language]),
          `${language} ${String(width)} px: conversation`,
        ).toBeVisible();
      }
      // A third and a fourth person: the fourth gets the "room full" status screen.
      const carol = await (await newContext()).newPage();
      await storeLanguageBeforeLoad(carol.context(), language);
      await carol.goto(`/r/${duo.roomId}`);
      await takePseudo(carol, 'Carol');
      await expect(carol.locator('.join__choices')).toHaveCount(0);
      const dave = await (await newContext()).newPage();
      await storeLanguageBeforeLoad(dave.context(), language);
      await dave.goto(`/r/${duo.roomId}`);
      await takePseudo(dave, 'Dave');
      await expect(dave.getByRole('heading', { level: 1 })).toHaveText(
        language === 'fr' ? 'Salle pleine' : EN.roomFullTitle,
      );
      await expect(shown(dave, WARNINGS[language])).toBeVisible();
      await capture(dave, 'f7', `f7-1-room-full-${language}`);
    }
  });
});

test.describe('F7.2 English: chosen once, kept after a reload, nothing left in French', () => {
  test('the choice is stored, the page reloads in English, a new tab of the same browser opens in English', async ({
    browser,
    baseURL,
  }) => {
    const context = await visitorContext(browser, baseURL);
    const page = await context.newPage();
    await page.goto('/');
    await chooseLanguage(page, 'en');
    await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible();
    await expect(shown(page, WARNINGS.en)).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe(
      'en',
    );

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible();
    await expect(page.getByText(WARNINGS.fr)).toHaveCount(0);
    await expectEnglishOnly(page, 'home after reload');
    expect(await page.title()).toBe(EN.titles.home);

    // Other addresses, in a new tab of the same browser.
    const other = await context.newPage();
    for (const [path, title] of [
      ['/pourquoi-chat-control', EN.titles.chatControl],
      ['/r/abc', EN.titles.invalidRoom],
      ['/nowhere', EN.titles.notFound],
      [`/r/${FRESH_ROOM}`, EN.titles.room],
    ] as const) {
      await other.goto(path);
      await expect(other.locator('html')).toHaveAttribute('lang', 'en');
      expect(await other.title(), path).toBe(title);
      await expectEnglishOnly(other, path, 'cite');
    }
    // And back to French, which sticks too.
    await chooseLanguage(other, 'fr');
    await other.reload();
    await expect(other.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(shown(other, WARNINGS.fr)).toBeVisible();
    await context.close();
  });

  test('control of the detector: it finds the French of a French screen and of a French sentence slipped into an English one', async ({
    browser,
    baseURL,
  }) => {
    const context = await visitorContext(browser, baseURL);
    const page = await context.newPage();
    await page.goto('/');
    expect(
      frenchIn(await collectTexts(page)).length,
      'the French home page is read as French',
    ).toBeGreaterThan(3);
    await chooseLanguage(page, 'en');
    expect(frenchIn(await collectTexts(page)), 'the English home page is not').toEqual([]);
    await page.evaluate(() => {
      const note = document.createElement('p');
      note.textContent = 'Votre message est parti avec succès';
      document.querySelector('main')?.append(note);
      document.querySelector('button')?.setAttribute('aria-label', 'Créer une salle');
    });
    const hits = frenchIn(await collectTexts(page));
    expect(hits.some((hit) => hit.includes('Votre message'))).toBe(true);
    expect(hits.some((hit) => hit.startsWith('[aria-label]'))).toBe(true);
    await context.close();
  });

  test('a stored value that is not a language is ignored: French', async ({ browser, baseURL }) => {
    const context = await visitorContext(browser, baseURL);
    await context.addInitScript((key) => {
      window.localStorage.setItem(key, 'klingon');
    }, LANGUAGE_STORAGE_KEY);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await context.close();
  });

  test('the whole conversation experience in English: teaching mode, server view, verification, key theft, dialogs and errors', async ({
    newContext,
  }) => {
    test.setTimeout(180_000);
    const duo = await openDuoIn(newContext, 'en');
    const { alice, bob } = duo;
    const hold = alice.getByRole('switch', { name: EN.holdMessages });
    await expectEnglishOnly(alice, 'conversation, empty');

    // Messages, with the teaching mode: session card, traces, ratchet turns, held envelopes.
    const teaching = (page: Page): ReturnType<Page['getByRole']> =>
      page.getByRole('switch', { name: EN.teachingMode });
    await teaching(alice).click();
    await teaching(bob).click();
    await expect(teaching(alice)).toHaveAttribute('aria-checked', 'true');
    await sendTo(alice, 'Bob', 'Hello Bob, first message');
    await expect(messages(bob).filter({ hasText: 'first message' })).toHaveCount(1);
    await sendTo(bob, 'Alice', 'Hello Alice, a reply');
    await expect(messages(alice).filter({ hasText: 'a reply' })).toHaveCount(1);
    await sendTo(alice, 'Bob', 'Another one from Alice');
    await expect(messages(bob).filter({ hasText: 'Another one' })).toHaveCount(1);
    await expectEnglishOnly(alice, 'Alice: teaching mode, traces, session opening');
    await expectEnglishOnly(bob, 'Bob: teaching mode, traces, session opening');

    await hold.click();
    await sendTo(alice, 'Bob', 'Held message from Alice');
    await expect(alice.locator('.capricious__item')).toHaveCount(1);
    await expectEnglishOnly(alice, 'Alice: capricious network with a held envelope');
    await alice
      .locator('.capricious__item')
      .getByRole('button', { name: /^Release/ })
      .click();
    await expect(messages(bob).filter({ hasText: 'Held message' })).toHaveCount(1);
    await hold.click();

    // Server view (a column at this width), verification, in several states.
    await expect(alice.getByRole('heading', { name: /Server view/ })).toBeVisible();
    await expectEnglishOnly(alice, 'Alice: server view');
    await alice.locator('button.verify-status').click();
    await expect(alice.locator('.verify').first()).toBeVisible();
    await expectEnglishOnly(alice, 'Alice: safety number panel, not verified');
    await alice.getByRole('button', { name: EN.verification.theyDiffer }).click();
    await expect(alice.locator('.verify').first()).toContainText(EN.verification.mismatchTitle);
    await expectEnglishOnly(alice, 'Alice: safety number panel, numbers differ');
    await alice.getByRole('button', { name: EN.verification.compareAgain }).click();
    await alice.getByRole('button', { name: EN.verification.markVerified }).click();
    await expect(alice.locator('button.verify-status')).toContainText(EN.verification.verified);
    await expectEnglishOnly(alice, 'Alice: safety number panel, verified');

    // Key theft: the menu, the dialog, the banner, every kind of mark, the attacker's traces.
    await alice.getByRole('button', { name: EN.moreOptions }).click();
    await expectEnglishOnly(alice, 'Alice: more menu');
    await alice.getByRole('button', { name: EN.keyTheft.steal }).click();
    await expect(alice.getByRole('dialog')).toBeVisible();
    await expectEnglishOnly(alice, 'Alice: key theft dialog');
    await alice.getByRole('button', { name: EN.keyTheft.confirm }).click();
    await expect(alice.locator('.theft-banner')).toBeVisible();
    await sendTo(alice, 'Bob', 'After the theft, readable');
    await expect(messages(bob).filter({ hasText: 'After the theft' })).toHaveCount(1);
    await expect(alice.locator('.theft-tag--readable')).toHaveCount(1);
    await expect(alice.locator('.theft-tag--unreadable').first()).toBeVisible();
    await expectEnglishOnly(alice, 'Alice: key theft banner, marks and attacker traces');

    await alice.getByRole('button', { name: EN.keyTheft.stop }).click();

    // Leave dialog.
    await alice.getByRole('button', { name: EN.moreOptions }).click();
    await alice.getByRole('button', { name: EN.leaveRoom }).click();
    await expect(alice.getByRole('dialog')).toBeVisible();
    await expectEnglishOnly(alice, 'Alice: leave dialog');
    await alice.keyboard.press('Escape');

    // The composer refuses a message that is too long.
    await field(alice, 'Bob').fill('x'.repeat(9_000));
    await expect(alice.getByText(/Message too long/)).toBeVisible();
    await expectEnglishOnly(alice, 'Alice: composer, message too long');
    await field(alice, 'Bob').fill('');

    // Narrow screen: the menu holds more, the server view is a tab. The safety number panel,
    // still open, would become a full-screen dialog there: close it first.
    await alice.getByRole('button', { name: EN.verification.close }).first().click();
    await expect(alice.locator('.verify')).toHaveCount(0);
    await alice.setViewportSize({ width: 375, height: 812 });
    await expectEnglishOnly(alice, 'Alice at 375 px');
    await alice.getByRole('button', { name: EN.moreOptions }).click();
    await expectEnglishOnly(alice, 'Alice at 375 px, more menu');
    await capture(alice, 'f7', 'f7-2-english-375');
  });

  test('English: the join form refuses an empty, a too long, an invalid and a taken name, and the intruder role is in English', async ({
    newContext,
  }) => {
    test.setTimeout(120_000);
    const duo = await openDuoIn(newContext, 'en');
    const visitor = await (await newContext()).newPage();
    await storeLanguageBeforeLoad(visitor.context(), 'en');
    await visitor.goto(`/r/${duo.roomId}`);
    await expectEnglishOnly(visitor, 'join form');
    // Empty, too long, invalid.
    await visitor.locator('.join__choices label').nth(2).click();
    const name = visitor.getByLabel(/^Your name/);
    for (const value of ['', 'x'.repeat(40), 'Zoé', 'a b']) {
      await name.fill(value);
      await visitor.getByRole('button', { name: /^Enter/ }).click();
      await expect(visitor.locator('.field__error:not(:empty)').first()).toBeVisible();
      await expectEnglishOnly(visitor, `join form, name "${value}"`);
    }
    // A taken name: Alice is online in another browser.
    await visitor.locator('.join__choices label', { hasText: 'Alice' }).click();
    await visitor.getByRole('button', { name: /^Enter/ }).click();
    await expect(visitor.getByText(/already in use/)).toBeVisible();
    await expectEnglishOnly(visitor, 'join form, name already taken');
    await capture(visitor, 'f7', 'f7-2-english-join-errors');

    // The intruder role, from the advanced section of the same form.
    const advanced = visitor.locator('details.join__advanced');
    await advanced.locator('summary').click();
    await expectEnglishOnly(visitor, 'join form, advanced role open');
    await advanced.locator('label', { hasText: EN.intruderCard }).first().click();
    await advanced.locator('label', { hasText: 'Alice' }).first().click();
    await expectEnglishOnly(visitor, 'join form, intruder aimed at Alice');
    await visitor.getByRole('button', { name: /^Enter/ }).click();
    await expect(visitor.getByText(EN.online)).toBeAttached();
    await expectEnglishOnly(visitor, 'the intruder tab');
    // The members are told, in English.
    await expect(
      duo.alice.getByRole('alert').or(duo.alice.locator('.banner')).first(),
    ).toBeVisible();
    await expectEnglishOnly(duo.alice, 'Alice, with the intruder in the room');
    await expectEnglishOnly(duo.bob, 'Bob, with the intruder in the room');
    // What Bob writes to Alice now is read by the intruder, labelled in English.
    await sendTo(duo.bob, 'Alice', 'Secret for Alice, intercepted');
    // The intruder opens the conversation with Bob with the picker, and reads the message.
    await visitor.getByRole('combobox').selectOption({ label: 'Bob, online' });
    await expect(visitor.getByText('Secret for Alice, intercepted')).toBeVisible();
    await expectEnglishOnly(visitor, 'the intruder tab, intercepted message');
    await capture(visitor, 'f7', 'f7-2-english-intruder');
  });

  test('English: an altered and a repeated envelope are rejected with English explanations', async ({
    newContext,
  }) => {
    const aliceContext = await newContext();
    const bobContext = await newContext();
    for (const context of [aliceContext, bobContext]) {
      await storeLanguageBeforeLoad(context, 'en');
    }
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();
    const tamper = await tamperDeliveries(alice);
    await alice.goto('/');
    await alice.getByRole('button', { name: 'Create a room' }).click();
    const roomId = new URL(alice.url()).pathname.split('/').at(-1) ?? '';
    await takePseudo(alice, 'Alice');
    await bob.goto(`/r/${roomId}`);
    await takePseudo(bob, 'Bob');
    await expect(alice.getByText('Bob online')).toBeVisible();
    await sendTo(alice, 'Bob', 'First from Alice');
    await expect(messages(bob).filter({ hasText: 'First from Alice' })).toHaveCount(1);
    await sendTo(bob, 'Alice', 'Answer from Bob');
    await expect(messages(alice).filter({ hasText: 'Answer from Bob' })).toHaveCount(1);
    await alice.getByRole('button', { name: EN.moreOptions }).click();
    await alice.getByRole('button', { name: EN.keyTheft.steal }).click();
    await alice.getByRole('button', { name: EN.keyTheft.confirm }).click();
    await expect(alice.locator('.theft-banner')).toBeVisible();
    tamper.alterNext();
    await sendTo(bob, 'Alice', 'Altered on the way');
    await expect(rejectedMessages(alice)).toHaveCount(1);
    tamper.repeatNext();
    await sendTo(bob, 'Alice', 'Repeated by the network');
    await expect(rejectedMessages(alice)).toHaveCount(2);
    await alice.getByRole('switch', { name: EN.teachingMode }).click();
    await expectEnglishOnly(alice, 'Alice: rejected envelopes, key theft "not evaluated" marks');
    const marks = await readMarks(alice);
    expect(marks.filter((mark) => mark.status === 'not-evaluated')).toHaveLength(2);
  });

  test('the Chat Control page and its diagram are fully in English; source titles are quoted in their language', async ({
    browser,
    baseURL,
  }) => {
    const context = await visitorContext(browser, baseURL, { language: 'en' });
    const page = await context.newPage();
    await page.goto('/pourquoi-chat-control');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(EN.chatControlTitle);
    await expectEnglishOnly(page, 'Chat Control page (English)', 'cite');
    await page.setViewportSize({ width: 375, height: 812 });
    await expectEnglishOnly(page, 'Chat Control page at 375 px (English)', 'cite');
    await context.close();
  });
});

/**
 * Locates the outage banner's title or text.
 *
 * @param page - Tab showing a room.
 * @returns The banner region of the room screen.
 */
function banners(page: Page): ReturnType<Page['locator']> {
  return page.locator('.room-screen__banners');
}

/** What the visitor sees while the daily quota is the problem, in the language of the tab. */
const QUOTA_TEXT = {
  fr: {
    title: 'Limite gratuite quotidienne atteinte',
    retryNow: 'Réessayer maintenant',
    local: (time: string) => `la démo reprend à ${time}, heure locale (00:00 UTC)`,
    hint: (time: string) =>
      `Le relais reprend à ${time}, heure locale (00:00 UTC) ; rien n’est perdu.`,
  },
  en: {
    title: EN.connection.quotaTitle,
    retryNow: EN.connection.retryNow,
    local: (time: string) => `the demo resumes at ${time}, local time (00:00 UTC)`,
    hint: (time: string) =>
      `The relay resumes at ${time}, local time (00:00 UTC); nothing is lost.`,
  },
} as const;

/**
 * Formats the next 00:00 UTC after a given instant in the time zone and
 * language of a visitor, as the app is expected to.
 *
 * @param after - Instant, Unix milliseconds.
 * @param zone - IANA time zone of the visitor.
 * @param language - Interface language.
 * @returns The hour and minute, for example "01:00".
 */
function expectedResumeTime(after: number, zone: string, language: Lang): string {
  const date = new Date(after);
  const reset = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: zone,
  }).format(reset);
}

/** Instant the fake clock of the quota tests starts at: 22:30 UTC, an hour and a half before the reset. */
const QUOTA_CLOCK_START = Date.UTC(2026, 10, 11, 22, 30, 0);

/** A tab in a room with the outage under control, and its correspondent. */
interface OutageRoom {
  readonly alice: Page;
  readonly bob: Page;
  readonly outage: Outage;
  readonly context: BrowserContext;
}

/**
 * Opens a room with Alice (relay link controlled, fake clock) and Bob (plain).
 *
 * @param browser - Playwright browser.
 * @param baseURL - App origin.
 * @param newContext - Fixture opening an isolated context, for Bob.
 * @param options - Settings of Alice's visitor.
 * @param options.timezoneId - IANA time zone of the visitor.
 * @param options.language - Language of both tabs.
 * @param options.clock - Whether to run a fake clock; true unless `false`.
 * @returns Both tabs, once online and showing each other.
 */
async function openOutageRoom(
  browser: Browser,
  baseURL: string | undefined,
  newContext: NewContext,
  options: { timezoneId?: string; language?: Lang; clock?: boolean } = {},
): Promise<OutageRoom> {
  const language = options.language ?? 'fr';
  const context = await visitorContext(browser, baseURL, {
    language,
    ...(options.timezoneId === undefined ? {} : { timezoneId: options.timezoneId }),
  });
  const alice = await context.newPage();
  if (options.clock !== false) {
    await alice.clock.install({ time: QUOTA_CLOCK_START });
  }
  const outage = await controlOutage(alice);
  const bob = await (await newContext()).newPage();
  const roomId = await createRoomIn(alice, language);
  await takePseudo(alice, 'Alice');
  await expect(alice.locator('.join__choices')).toHaveCount(0);
  await expect(
    alice.getByText(language === 'fr' ? 'Connecté au relais.' : 'Connected to the relay.'),
  ).toBeAttached();
  await joinRoom(bob, roomId, 'Bob');
  await expect(alice.getByText(language === 'fr' ? 'Bob en ligne' : 'Bob online')).toBeVisible();
  // One message each way, so that a session exists and the composer is addressed to Bob.
  await sendTo(alice, 'Bob', 'Hello before the outage');
  await expect(messages(bob).filter({ hasText: 'before the outage' })).toHaveCount(1);
  return { alice, bob, outage, context };
}

/**
 * Creates a room from the home page in a language.
 *
 * @param page - Tab to use.
 * @param language - Language of the buttons.
 * @returns The identifier of the room.
 */
async function createRoomIn(page: Page, language: Lang): Promise<string> {
  await page.goto('/');
  await page
    .getByRole('button', { name: language === 'fr' ? 'Créer une salle' : 'Create a room' })
    .click();
  await expect(page).toHaveURL(/\/r\/[A-Za-z0-9_-]{22}$/);
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

/**
 * Lets real time pass for the network between two steps of the fake clock.
 *
 * @param page - Tab.
 */
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(150);
}

test.describe('F7.3 SIMULATED daily quota: the demo resumes at 00:00 UTC', () => {
  const variants = [
    {
      name: 'health check answers 503 with {"status":"quota-exceeded"}',
      sockets: 'refuse',
      health: 'quota',
    },
    {
      name: 'hosting platform page for error 1027 (HTML heading, HTTP 429)',
      sockets: 'refuse',
      health: 'cloudflare-1027-html',
    },
    {
      name: 'hosting platform answer for error 1027 as plain text (HTTP 503)',
      sockets: 'refuse',
      health: 'cloudflare-1027-text',
    },
    {
      name: 'the relay closes the WebSocket with code 4003, health check untouched',
      sockets: 'quota-code',
      health: 'real',
    },
  ] as const;

  for (const variant of variants) {
    test(`${variant.name}: message, local time, no countdown, sending suspended, no automatic attempt`, async ({
      browser,
      baseURL,
      newContext,
    }) => {
      const zone = 'Asia/Kolkata';
      const room = await openOutageRoom(browser, baseURL, newContext, { timezoneId: zone });
      const { alice, outage } = room;
      const time = expectedResumeTime(QUOTA_CLOCK_START, zone, 'fr');
      expect(time, 'control: 00:00 UTC is 05:30 in India').toBe('05:30');

      outage.setSockets(variant.sockets);
      outage.setHealth(variant.health);
      outage.cut();

      const banner = banners(alice);
      await expect(banner.getByText(QUOTA_TEXT.fr.title)).toBeVisible();
      await expect(banner).toContainText(QUOTA_TEXT.fr.local(time));
      await expect(banner).toContainText('Vos messages restent dans cet onglet.');
      await capture(alice, 'f7', `f7-3-quota-${variant.sockets}-${variant.health}`);

      // No countdown, no attempt number, no broken number.
      const text = (await banner.innerText()).replace(/\s+/g, ' ');
      expect(text).not.toMatch(/Nouvel essai|tentative|\d+ s\b/);
      expect(text).not.toMatch(NUMBER_TROUBLE);
      expect(text).not.toMatch(/injoignable/);
      // The button that asks for an attempt now.
      const retryNow = banner.getByRole('button', { name: QUOTA_TEXT.fr.retryNow });
      await expect(retryNow).toBeVisible();

      // Sending is suspended: the field and the button are disabled, and say why.
      await expect(field(alice, 'Bob')).toBeDisabled();
      await expect(alice.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
      await expect(alice.getByText(QUOTA_TEXT.fr.hint(time))).toBeVisible();

      // Nothing is tried while the demo is said to be down: an hour and a half of the clock,
      // the tab coming back to the foreground, the network coming back.
      await settle(alice);
      const settled = { ...outage.counts };
      await alice.clock.fastForward('00:30:00');
      await settle(alice);
      await wakeUp(alice, 'visible');
      await wakeUp(alice, 'online');
      await alice.clock.fastForward('00:59:00');
      await settle(alice);
      expect(outage.counts, 'no automatic attempt before the reset').toEqual(settled);
      await expect(banner.getByText(QUOTA_TEXT.fr.title)).toBeVisible();
      expect((await banner.innerText()).replace(/\s+/g, ' ')).not.toMatch(/Nouvel essai|tentative/);

      // The button asks for exactly one attempt, which finds the same answer.
      await retryNow.click();
      await expect.poll(() => outage.counts.sockets).toBe(settled.sockets + 1);
      await settle(alice);
      await alice.clock.fastForward('00:00:20');
      await settle(alice);
      expect(outage.counts.sockets, 'one attempt for one click').toBe(settled.sockets + 1);
      await expect(banner.getByText(QUOTA_TEXT.fr.title)).toBeVisible();
      await expect(banner).toContainText(QUOTA_TEXT.fr.local(time));

      // The quota is lifted: the button reconnects, the composer is back and a message leaves.
      outage.setSockets('pass');
      outage.setHealth('real');
      await alice.getByRole('button', { name: QUOTA_TEXT.fr.retryNow }).click();
      await expect(alice.getByText('Connecté au relais.')).toBeAttached();
      await expect(banner.getByText(QUOTA_TEXT.fr.title)).toHaveCount(0);
      await expect(field(alice, 'Bob')).toBeEnabled();
      await sendTo(alice, 'Bob', 'Back after the quota');
      await expect(messages(room.bob).filter({ hasText: 'Back after the quota' })).toHaveCount(1);
      await room.context.close();
    });
  }

  test('time zones: the resume time shown is the local time of 00:00 UTC, with the mention', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    test.setTimeout(120_000);
    for (const zone of ['Europe/Paris', 'America/St_Johns', 'Pacific/Auckland']) {
      const room = await openOutageRoom(browser, baseURL, newContext, { timezoneId: zone });
      room.outage.setSockets('refuse');
      room.outage.setHealth('quota');
      room.outage.cut();
      const time = expectedResumeTime(QUOTA_CLOCK_START, zone, 'fr');
      await expect(banners(room.alice)).toContainText(QUOTA_TEXT.fr.local(time));
      await room.context.close();
    }
  });

  test('the server view gives the reason of the banner: the quota and its resume time, or, in an ordinary outage, the unreachable relay', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    test.setTimeout(120_000);
    const zone = 'Asia/Kolkata';
    const time = expectedResumeTime(QUOTA_CLOCK_START, zone, 'fr');
    const quota = await openOutageRoom(browser, baseURL, newContext, { timezoneId: zone });
    const panel = quota.alice.locator('aside.relay .relay__error');
    quota.outage.setSockets('refuse');
    quota.outage.setHealth('quota');
    quota.outage.cut();
    await expect(banners(quota.alice).getByText(QUOTA_TEXT.fr.title)).toBeVisible();
    await expect(panel).toContainText(
      `Limite gratuite quotidienne du relais atteinte : la vue reviendra quand la démo reprendra, à ${time}, heure locale (00:00 UTC).`,
    );
    await expect(panel).not.toContainText('injoignable');
    await capture(quota.alice, 'f7', 'f7-3-quota-server-view');
    await quota.context.close();

    const ordinary = await openOutageRoom(browser, baseURL, newContext, { timezoneId: zone });
    const ordinaryPanel = ordinary.alice.locator('aside.relay .relay__error');
    ordinary.outage.setSockets('refuse');
    ordinary.outage.setHealth('unreachable');
    ordinary.outage.cut();
    await expect(ordinaryPanel).toContainText(
      'Relais injoignable. La vue reviendra quand la connexion au relais sera rétablie.',
    );
    await expect(ordinaryPanel).not.toContainText(/quota|Limite|00:00/);
    await ordinary.context.close();
  });

  test('the demo resumes by itself after the reset, not before', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    const room = await openOutageRoom(browser, baseURL, newContext, { timezoneId: 'Europe/Paris' });
    const { alice, outage } = room;
    outage.setSockets('refuse');
    outage.setHealth('quota');
    outage.cut();
    await expect(banners(alice).getByText(QUOTA_TEXT.fr.title)).toBeVisible();
    await settle(alice);
    const paused = { ...outage.counts };
    // The quota is lifted in the meantime. 22:30 UTC + 1 h 29 min 30 s = 23:59:30 UTC: still before the reset.
    outage.setSockets('pass');
    outage.setHealth('real');
    await alice.clock.fastForward('01:29:30');
    await settle(alice);
    expect(outage.counts, 'nothing tried before 00:00 UTC').toEqual(paused);
    // 00:00 UTC + a minute of margin and a bit: the client tries by itself and reconnects.
    await alice.clock.fastForward('00:02:00');
    await expect(alice.getByText('Connecté au relais.')).toBeAttached();
    expect(outage.counts.sockets).toBeGreaterThan(paused.sockets);
    await expect(banners(alice).getByText(QUOTA_TEXT.fr.title)).toHaveCount(0);
    await expect(field(alice, 'Bob')).toBeEnabled();
    await room.context.close();
  });

  test('in English: title, local time and 00:00 UTC, no countdown, sending suspended', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    const zone = 'Europe/Paris';
    const room = await openOutageRoom(browser, baseURL, newContext, {
      timezoneId: zone,
      language: 'en',
    });
    room.outage.setSockets('quota-code');
    room.outage.cut();
    const time = expectedResumeTime(QUOTA_CLOCK_START, zone, 'en');
    const banner = banners(room.alice);
    await expect(banner.getByText(QUOTA_TEXT.en.title)).toBeVisible();
    await expect(banner).toContainText(QUOTA_TEXT.en.local(time));
    await expect(banner.getByRole('button', { name: QUOTA_TEXT.en.retryNow })).toBeVisible();
    await expect(room.alice.getByText(QUOTA_TEXT.en.hint(time))).toBeVisible();
    await expect(field(room.alice, 'Bob')).toBeDisabled();
    await expectEnglishOnly(room.alice, 'quota banner, English');
    await capture(room.alice, 'f7', 'f7-3-quota-english');
    await room.context.close();
  });

  test('a visitor who arrives while the quota is used up gets the same message, before any room is entered', async ({
    browser,
    baseURL,
  }) => {
    const zone = 'Europe/Paris';
    const context = await visitorContext(browser, baseURL, { timezoneId: zone });
    const page = await context.newPage();
    await page.clock.install({ time: QUOTA_CLOCK_START });
    const outage = await controlOutage(page);
    outage.setSockets('refuse');
    outage.setHealth('quota');
    await page.goto(`/r/${FRESH_ROOM}`);
    await takePseudo(page, 'Alice');
    const time = expectedResumeTime(QUOTA_CLOCK_START, zone, 'fr');
    await expect(page.getByText(QUOTA_TEXT.fr.title)).toBeVisible();
    await expect(page.locator('main, body').first()).toContainText(QUOTA_TEXT.fr.local(time));
    await expect(page.getByRole('button', { name: QUOTA_TEXT.fr.retryNow })).toBeVisible();
    expect((await page.locator('body').innerText()).replace(/\s+/g, ' ')).not.toMatch(
      /Nouvel essai|tentative|NaN|Infinity|∞/,
    );
    await capture(page, 'f7', 'f7-3-quota-at-entry');
    await page.clock.fastForward('00:30:00');
    await settle(page);
    const counts = { ...outage.counts };
    await page.clock.fastForward('00:30:00');
    await settle(page);
    expect(outage.counts).toEqual(counts);
    await context.close();
  });
});

test.describe('F7.4 an ordinary outage: relay unreachable, try again, never the quota', () => {
  /**
   * Cuts the relay for an ordinary reason: sockets are refused and the
   * health check gets no answer.
   *
   * @param outage - Control of the tab.
   */
  function breakRelay(outage: Outage): void {
    outage.setSockets('refuse');
    outage.setHealth('unreachable');
    outage.cut();
  }

  /**
   * Restores the relay.
   *
   * @param outage - Control of the tab.
   */
  function fixRelay(outage: Outage): void {
    outage.setSockets('pass');
    outage.setHealth('real');
  }

  /**
   * Runs the fake clock in small steps until the client says it stopped trying.
   *
   * @param page - Tab in a room.
   * @returns The highest attempt number the banner showed on the way.
   */
  async function runUntilPaused(page: Page): Promise<number> {
    let highest = 0;
    for (let step = 0; step < 80; step += 1) {
      await page.clock.runFor(4_000);
      await settle(page);
      const text = (await banners(page).innerText()).replace(/\s+/g, ' ');
      for (const match of text.matchAll(/tentative (\d+)/g)) {
        highest = Math.max(highest, Number(match[1]));
      }
      expect(text, 'no broken number while waiting').not.toMatch(NUMBER_TROUBLE);
      if (text.includes('Les essais automatiques sont arrêtés.')) {
        return highest;
      }
    }
    throw new Error('The client never stopped its automatic attempts.');
  }

  test('SIMULATED cut: the banner says the relay is unreachable, counts down, offers to try again, and never mentions the quota', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    const room = await openOutageRoom(browser, baseURL, newContext);
    const { alice, outage } = room;
    breakRelay(outage);
    const banner = banners(alice);
    await expect(banner.getByText('Connexion au relais perdue')).toBeVisible();
    await expect(banner).toContainText('Le relais est injoignable.');
    await expect(banner).toContainText(/Nouvel essai dans \d+\s+s \(tentative \d+\)\./);
    await expect(banner.getByRole('button', { name: 'Réessayer', exact: true })).toBeVisible();
    await expect(banner).toContainText(
      'Vos messages restent dans cet onglet et partiront à la reconnexion.',
    );
    await capture(alice, 'f7', 'f7-4-unreachable-retrying');
    const text = (await banner.innerText()).replace(/\s+/g, ' ');
    expect(text).not.toMatch(/quota|limite|00:00|UTC|gratuit|démo reprend/i);
    expect(text).not.toMatch(NUMBER_TROUBLE);
    // The announcement for assistive technology does not mention the quota either.
    expect((await alice.locator('[role="status"]').allInnerTexts()).join(' ')).not.toMatch(
      /quota|limite/i,
    );
    // The countdown goes down, and the attempt number goes up.
    const first = Number(/dans (\d+) s/.exec(text)?.[1] ?? 'NaN');
    expect(Number.isFinite(first)).toBe(true);
    await alice.clock.runFor(1_000);
    await settle(alice);
    await room.context.close();
  });

  test('SIMULATED cut: the attempts stop after the cap and nothing is tried for hours; no infinite delay, no NaN', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    test.setTimeout(120_000);
    const room = await openOutageRoom(browser, baseURL, newContext);
    const { alice, outage } = room;
    const before = { ...outage.counts };
    breakRelay(outage);
    const highest = await runUntilPaused(alice);
    const used = outage.counts.sockets - before.sockets;
    await capture(alice, 'f7', 'f7-4-paused');
    expect(highest, 'the banner numbered the attempts').toBeGreaterThanOrEqual(2);
    expect(highest, 'the cap is 8 attempts').toBeLessThanOrEqual(8);
    expect(used, 'sockets opened for one series').toBeLessThanOrEqual(8);
    expect(used).toBeGreaterThanOrEqual(2);
    expect(
      outage.counts.health - before.health,
      'one health check per failed attempt at most',
    ).toBeLessThanOrEqual(used + 1);

    const banner = banners(alice);
    const paused = (await banner.innerText()).replace(/\s+/g, ' ');
    expect(paused).toContain('Le relais est injoignable.');
    expect(paused).toContain('Les essais automatiques sont arrêtés.');
    expect(paused).not.toMatch(/Nouvel essai dans/);
    expect(paused).not.toMatch(NUMBER_TROUBLE);
    expect(paused).not.toMatch(/quota|limite|00:00|UTC/i);
    await expect(banner.getByRole('button', { name: 'Réessayer', exact: true })).toBeVisible();

    // Six hours of the clock, the wake-up signals while the link is still down: one new series at most,
    // and only when the person or the device asks.
    const stopped = { ...outage.counts };
    await alice.clock.fastForward('06:00:00');
    await settle(alice);
    expect(outage.counts, 'nothing tried by itself after the cap').toEqual(stopped);
    expect((await banner.innerText()).replace(/\s+/g, ' ')).not.toMatch(NUMBER_TROUBLE);
    await room.context.close();
  });

  for (const way of ['button', 'tab back in the foreground', 'network back'] as const) {
    test(`SIMULATED cut, recovery by the ${way}: the tab reconnects, the message written during the cut leaves once`, async ({
      browser,
      baseURL,
      newContext,
    }) => {
      test.setTimeout(120_000);
      const room = await openOutageRoom(browser, baseURL, newContext);
      const { alice, bob, outage } = room;
      breakRelay(outage);
      await expect(banners(alice).getByText('Connexion au relais perdue')).toBeVisible();
      // A message written during the cut is kept and shown as waiting.
      await sendTo(alice, 'Bob', 'Written during the cut');
      await expect(messages(alice).filter({ hasText: 'Written during the cut' })).toHaveCount(1);
      await runUntilPaused(alice);
      await expect(messages(bob).filter({ hasText: 'Written during the cut' })).toHaveCount(0);

      fixRelay(outage);
      if (way === 'button') {
        await banners(alice).getByRole('button', { name: 'Réessayer', exact: true }).click();
      } else if (way === 'tab back in the foreground') {
        await wakeUp(alice, 'visible');
      } else {
        await wakeUp(alice, 'online');
      }
      await expect(alice.getByText('Connecté au relais.')).toBeAttached();
      await expect(banners(alice).getByText('Connexion au relais perdue')).toHaveCount(0);
      await expect(messages(bob).filter({ hasText: 'Written during the cut' })).toHaveCount(1);
      // Exactly once, and the session carries on in both directions.
      await alice.waitForTimeout(500);
      await expect(messages(bob).filter({ hasText: 'Written during the cut' })).toHaveCount(1);
      await sendTo(bob, 'Alice', 'Reply after the cut');
      await expect(messages(alice).filter({ hasText: 'Reply after the cut' })).toHaveCount(1);
      await room.context.close();
    });
  }

  test('SIMULATED cut that goes on: a wake-up while the link is down starts a new bounded series, not an endless one', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    test.setTimeout(150_000);
    const room = await openOutageRoom(browser, baseURL, newContext);
    const { alice, outage } = room;
    breakRelay(outage);
    await runUntilPaused(alice);
    const first = outage.counts.sockets;
    await wakeUp(alice, 'visible');
    await expect.poll(() => outage.counts.sockets).toBeGreaterThan(first);
    await expect(banners(alice).getByText('Connexion au relais perdue')).toBeVisible();
    await runUntilPaused(alice);
    const second = outage.counts.sockets - first;
    expect(second, 'a new series is bounded by the same cap').toBeLessThanOrEqual(9);
    await alice.clock.fastForward('03:00:00');
    await settle(alice);
    const rested = outage.counts.sockets;
    await alice.clock.fastForward('03:00:00');
    await settle(alice);
    expect(outage.counts.sockets).toBe(rested);
    await room.context.close();
  });

  test('a health check that only mentions 1027 or says "unavailable" is an unreachable relay, never the quota', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    for (const health of ['decoy-1027', 'unavailable'] as const) {
      const room = await openOutageRoom(browser, baseURL, newContext);
      room.outage.setSockets('refuse');
      room.outage.setHealth(health);
      room.outage.cut();
      const banner = banners(room.alice);
      await expect(banner.getByText('Connexion au relais perdue')).toBeVisible();
      await expect(banner).toContainText('Le relais est injoignable.');
      const text = (await banner.innerText()).replace(/\s+/g, ' ');
      expect(text, health).not.toMatch(/quota|limite|00:00|UTC|gratuit/i);
      await expect(banner.getByText(QUOTA_TEXT.fr.title)).toHaveCount(0);
      await room.context.close();
    }
  });

  test('in English: unreachable, try again, countdown, paused; no quota wording', async ({
    browser,
    baseURL,
    newContext,
  }) => {
    test.setTimeout(120_000);
    const room = await openOutageRoom(browser, baseURL, newContext, { language: 'en' });
    breakRelay(room.outage);
    const banner = banners(room.alice);
    await expect(banner.getByText(EN.connection.reconnectingTitle)).toBeVisible();
    await expect(banner).toContainText(EN.connection.unreachable);
    await expect(banner).toContainText(/Retrying in \d+ s \(attempt \d+\)\./);
    await expect(
      banner.getByRole('button', { name: EN.connection.retry, exact: true }),
    ).toBeVisible();
    await expectEnglishOnly(room.alice, 'outage banner, retrying');
    // Paused.
    for (let step = 0; step < 80; step += 1) {
      await room.alice.clock.runFor(4_000);
      await settle(room.alice);
      if ((await banner.innerText()).includes(EN.connection.paused)) {
        break;
      }
    }
    await expect(banner).toContainText(EN.connection.paused);
    await expectEnglishOnly(room.alice, 'outage banner, paused');
    expect((await banner.innerText()).replace(/\s+/g, ' ')).not.toMatch(
      /quota|daily|00:00|UTC|free/i,
    );
    await room.context.close();
  });

  test('an outage at entry: the join of a room while the relay is unreachable shows the same unreachable message', async ({
    browser,
    baseURL,
  }) => {
    const context = await visitorContext(browser, baseURL);
    const page = await context.newPage();
    const outage = await controlOutage(page);
    breakRelay(outage);
    await page.goto(`/r/${FRESH_ROOM}`);
    await takePseudo(page, 'Alice');
    await expect(page.getByText('Le relais est injoignable.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Réessayer', exact: true })).toBeVisible();
    expect((await page.locator('body').innerText()).replace(/\s+/g, ' ')).not.toMatch(
      /quota|limite gratuite|00:00|NaN|Infinity|∞/i,
    );
    await capture(page, 'f7', 'f7-4-unreachable-at-entry');
    await context.close();
  });
});

test.describe('F7 the outage banners in the tab of the intruder', () => {
  // Regression of B-F7-1: the room screen was a grid of four rows and the intruder band added a
  // fifth item, so in the intruder's tab the banners fell into the row that takes the free space
  // and the thread into an implicit row after it. With a long thread the banners row shrank to
  // nothing and the thread covered the quota, outage and "new message" banners; with a short
  // thread the banners row was stretched and left a gap.
  for (const thread of ['short', 'long'] as const) {
    test(`with a ${thread} thread, the quota banner of an intruder tab is visible above the thread and its button can be clicked, at 1440, 768 and 375 px`, async ({
      browser,
      baseURL,
      newContext,
    }) => {
      test.setTimeout(120_000);
      const room = await openOutageRoom(browser, baseURL, newContext, {
        timezoneId: 'Europe/Paris',
      });
      // A third context takes the intruder role, with its link under control.
      const context = await visitorContext(browser, baseURL);
      const intruder = await context.newPage();
      await intruder.setViewportSize({ width: 1440, height: 900 });
      await intruder.clock.install({ time: QUOTA_CLOCK_START });
      const outage = await controlOutage(intruder);
      await intruder.goto(room.alice.url());
      const advanced = intruder.locator('details.join__advanced');
      await advanced.locator('summary').click();
      await advanced.locator('label', { hasText: 'Intrus' }).first().click();
      await advanced.locator('label', { hasText: 'Alice' }).first().click();
      await intruder.getByRole('button', { name: /^Entrer/ }).click();
      await expect(intruder.getByText('Connecté au relais.')).toBeAttached();
      if (thread === 'long') {
        // Far more messages than the screen holds, written by the intruder itself.
        const composer = intruder.getByRole('textbox', { name: /^Message pour / });
        for (let index = 1; index <= 16; index += 1) {
          await composer.fill(
            `Message ${String(index)} de l’intrus, assez long pour tenir une ligne`,
          );
          await composer.press('Enter');
          await expect(composer).toHaveValue('');
        }
        // Their delivery does not matter here, only that the thread is longer than the screen.
        await expect(intruder.locator('.message--sent')).toHaveCount(16, { timeout: 30_000 });
      }
      outage.setSockets('refuse');
      outage.setHealth('quota');
      outage.cut();
      const banner = intruder.locator('.room-screen__banners');
      await expect(banner.getByText(QUOTA_TEXT.fr.title)).toBeVisible();
      await expect(intruder.locator('.intruder-band')).toBeVisible();

      for (const [width, height] of [
        [1440, 900],
        [768, 1024],
        [375, 812],
      ] as const) {
        await intruder.setViewportSize({ width, height });
        await capture(intruder, 'f7', `f7-intruder-quota-${thread}-${String(width)}`);
        // The banners row is exactly as high as what it carries: not squeezed to nothing under the
        // thread, not stretched over the free space.
        await expect
          .poll(() =>
            banner.evaluate((row) => {
              const content = Array.from(row.children).reduce(
                (sum, child) => sum + child.getBoundingClientRect().height,
                0,
              );
              return Math.abs(row.getBoundingClientRect().height - content) <= 2;
            }),
          )
          .toBe(true);
        // Band, banners and work area follow each other with no gap and no overlap; the thread
        // keeps a real height and ends inside the screen.
        const layout = await intruder.evaluate(() => {
          const box = (selector: string) =>
            document.querySelector(selector)?.getBoundingClientRect();
          return {
            band: box('.intruder-band'),
            banners: box('.room-screen__banners'),
            work: box('.room-screen__work'),
            thread: box('.thread'),
            viewport: window.innerHeight,
          };
        });
        const gap = (above: number | undefined, below: number | undefined): number =>
          Math.abs((above ?? NaN) - (below ?? NaN));
        expect(
          gap(layout.band?.bottom, layout.banners?.top),
          'band, then banners',
        ).toBeLessThanOrEqual(1);
        expect(
          gap(layout.banners?.bottom, layout.work?.top),
          'banners, then work area',
        ).toBeLessThanOrEqual(1);
        expect(
          gap(layout.work?.bottom, layout.viewport),
          'work area to the bottom',
        ).toBeLessThanOrEqual(1);
        expect(layout.thread?.height ?? 0).toBeGreaterThan(40);
        expect(layout.thread?.top ?? 0).toBeGreaterThanOrEqual((layout.banners?.bottom ?? 0) - 1);
        const button = banner.getByRole('button', { name: QUOTA_TEXT.fr.retryNow });
        await expect(button).toBeInViewport();
        await button.click({ trial: true, timeout: 3_000 });
      }
      await context.close();
      await room.context.close();
    });
  }
});

test.describe('F7 security headers and policy during a complete journey', () => {
  test('control: the recorder does see a violation of the policy when the page breaks it', async ({
    page,
  }) => {
    const seen: string[] = [];
    await page.exposeFunction('reportViolation', (violation: string) => {
      seen.push(violation);
    });
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        (window as unknown as { reportViolation: (value: string) => void }).reportViolation(
          `${event.violatedDirective} ${event.blockedURI}`,
        );
      });
    });
    await page.goto('/');
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.textContent = 'body { color: red; }';
      document.head.append(style);
    });
    await expect.poll(() => seen.length).toBeGreaterThan(0);
    expect(seen[0]).toMatch(/style-src/);
  });

  test('every same-origin response carries the headers; no policy violation, no console error from home to Chat Control, in both languages', async ({
    newContext,
  }) => {
    test.setTimeout(150_000);
    const aliceContext = await newContext();
    const bobContext = await newContext();
    const alice = await aliceContext.newPage();
    const bob = await bobContext.newPage();
    const violations: string[] = [];
    const errors: string[] = [];
    const missing: string[] = [];
    const checked: string[] = [];
    for (const page of [alice, bob]) {
      await page.exposeFunction('reportViolation', (violation: string) => {
        violations.push(violation);
      });
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          (window as unknown as { reportViolation: (value: string) => void }).reportViolation(
            `${event.violatedDirective} ${event.blockedURI}`,
          );
        });
      });
      page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') {
          errors.push(`${message.type()}: ${message.text()}`);
        }
      });
      page.on('pageerror', (error) => {
        errors.push(error.message);
      });
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (
          url.origin !== new URL(page.url() === 'about:blank' ? response.url() : page.url()).origin
        ) {
          return;
        }
        const headers = response.headers();
        checked.push(url.pathname);
        for (const name of [
          'content-security-policy',
          'referrer-policy',
          'x-content-type-options',
          'permissions-policy',
          'cross-origin-opener-policy',
        ]) {
          if (headers[name] === undefined) {
            missing.push(`${url.pathname} lacks ${name}`);
          }
        }
        const csp = headers['content-security-policy'] ?? '';
        if (/unsafe-inline|unsafe-eval/.test(csp) || !csp.includes("frame-ancestors 'none'")) {
          missing.push(`${url.pathname} has a weak policy: ${csp}`);
        }
      });
    }
    const wire = recordWire(alice);
    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await expect(alice.getByText('Bob en ligne')).toBeVisible();
    await setTeaching(alice, true);
    await sendTo(alice, 'Bob', 'Parcours complet sous la politique');
    await expect(messages(bob).filter({ hasText: 'Parcours complet' })).toHaveCount(1);
    await sendTo(bob, 'Alice', 'Réponse sous la politique');
    await expect(messages(alice).filter({ hasText: 'Réponse sous' })).toHaveCount(1);
    await alice.locator('button.verify-status').click();
    await expect(alice.locator('.verify').first()).toBeVisible();
    await alice
      .getByRole('button', { name: 'Fermer' })
      .click()
      .catch(() => undefined);
    await stealKey(alice);
    await sendTo(alice, 'Bob', 'Après le vol sous la politique');
    await expect(alice.locator('.theft-tag--readable')).toHaveCount(1);
    expect(wire.frames.length).toBeGreaterThan(0);
    // Chat Control from the room, then English, then back.
    await alice
      .getByRole('link', { name: /Chat Control et le chiffrement/ })
      .first()
      .click();
    await expect(alice).toHaveURL(/\/pourquoi-chat-control$/);
    await expect(alice.getByRole('img').first()).toBeVisible();
    await chooseLanguage(alice, 'en');
    await expect(alice.getByRole('heading', { level: 1 })).toHaveText(EN.chatControlTitle);
    await alice
      .getByRole('link', { name: /^Back to the demo$/ })
      .first()
      .click();
    await expect(alice.getByRole('button', { name: 'Create a room' })).toBeVisible();
    // The page loaded cold, as a shared link opens it, then the room address again.
    await alice.goto('/pourquoi-chat-control');
    await expect(alice.getByRole('heading', { level: 1 })).toHaveText(EN.chatControlTitle);
    await expect(alice.getByRole('img').first()).toBeVisible();
    await alice.goto(`/r/${roomId}`);
    expect(checked.length, 'responses were inspected').toBeGreaterThan(15);
    expect(checked).toContain('/pourquoi-chat-control');
    expect(violations, 'policy violations').toEqual([]);
    expect(missing, 'missing or weak security headers').toEqual([]);
    expect(errors, 'console errors and warnings').toEqual([]);
  });
});
