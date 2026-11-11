/**
 * Acceptance scenarios of F8 (the Chat Control page), played in real browsers.
 *
 * The page is judged as a reader meets it: the link from the main screen, the
 * clean address, the diagram (where the message is in clear, where a scan
 * would sit, read from the geometry of the drawing), the sources (every call
 * leads to an entry, the 29 entries are those of `docs/chat-control-faits.md`
 * read as plain text, every external link is well formed and sends no
 * referrer), the dates (each one found on the page is in the sheet), and the
 * language. The editorial substance is not judged: only what is dated or
 * legal and has no source, and what the sheet contradicts.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';

import { EN } from './support/english.ts';
import { capture } from './support/evidence.ts';
import { datesIn, readFactSheet } from './support/chat-control-facts.ts';
import { collectTexts, frenchIn, storeLanguageBeforeLoad } from './support/language.ts';
import { createRoom, enterRoom, expect, test } from './support/room.ts';

// A step that cannot be done fails after 15 s with its own message, not after the whole test timeout.
test.use({ actionTimeout: 15_000 });

/** Address of the page. */
const PAGE_PATH = '/pourquoi-chat-control';

/** The two languages of the page. */
type Lang = 'fr' | 'en';

/** Title of the page in each language, as the app gives it. */
const TITLES: Readonly<Record<Lang, string>> = {
  fr: 'Chat Control et le chiffrement de bout en bout',
  en: EN.chatControlTitle,
};

/**
 * Opens a context for a reader, optionally already in English.
 *
 * @param browser - Playwright browser.
 * @param baseURL - App origin.
 * @param language - Language stored before the first load; none leaves a first visit.
 * @returns The context; the caller closes it.
 */
async function reader(
  browser: Browser,
  baseURL: string | undefined,
  language?: Lang,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'fr-FR',
  });
  if (language !== undefined) {
    await storeLanguageBeforeLoad(context, language);
  }
  return context;
}

/**
 * Picks a language with the selector.
 *
 * @param page - Any screen.
 * @param language - Language to choose.
 */
async function chooseLanguage(page: Page, language: Lang): Promise<void> {
  await page.locator(`.language-switch label:has(input[value="${language}"])`).click();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

/**
 * Opens the page in a language and waits for its title.
 *
 * @param page - Tab to use.
 * @param language - Expected language.
 */
async function openPage(page: Page, language: Lang): Promise<void> {
  await page.goto(PAGE_PATH);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES[language]);
}

test.describe('F8.1 from the main screen to a page with a clean address, no room needed', () => {
  test('the link of the home page opens /pourquoi-chat-control, without room, socket, key or storage', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    const requests: string[] = [];
    page.on('request', (request) => {
      requests.push(new URL(request.url()).pathname);
    });
    const sockets: string[] = [];
    page.on('websocket', (socket) => {
      sockets.push(socket.url());
    });
    await page.goto('/');
    await page.getByRole('link', { name: TITLES.fr }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    // A clean address: the path alone, no query, no fragment, no identifier.
    const url = new URL(page.url());
    expect(url.pathname).toBe(PAGE_PATH);
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
    expect(page.url()).toBe(new URL(PAGE_PATH, baseURL).href);
    expect(await page.title()).toBe(`${TITLES.fr} · Huis clos`);
    await capture(page, 'f8', 'f8-1-page-1440');
    // Readable without a room: nothing created, nothing opened, no API called.
    expect(sockets).toEqual([]);
    expect(requests.filter((path) => path.startsWith('/ws/') || path.startsWith('/api/'))).toEqual(
      [],
    );
    expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
    await expect(page.getByText('Alice').first()).toBeVisible();
    await context.close();
  });

  test('the address works when typed or shared: new browser, trailing slash, reload, other language', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    for (const path of [PAGE_PATH, `${PAGE_PATH}/`]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    }
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    // The old wording of the address is not a page.
    await page.goto('/chat-control');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page introuvable');
    await context.close();
  });

  test('every link to the page leads there: home, conversation strip, "More" menu on a narrow screen', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    const roomId = await createRoom(page);
    await enterRoom(page, 'Alice');
    // From 1024 px the strip of the conversation carries the link.
    await page.getByRole('link', { name: TITLES.fr }).first().click();
    await expect(page).toHaveURL(new RegExp(`${PAGE_PATH}$`));
    await page.goBack();
    // Back button: the room is there again, connected, still as Alice.
    await expect(page).toHaveURL(new RegExp(`/r/${roomId}$`));
    await expect(page.getByText('Connecté au relais.')).toBeAttached();
    await expect(page.getByText('Vous êtes')).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await page.goBack();
    // On a narrow screen the link moves into the "More" menu.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: 'Plus d’options' }).click();
    await page.getByRole('link', { name: TITLES.fr }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await capture(page, 'f8', 'f8-1-page-375');
    // The page offers the way back to the demo.
    await page.getByRole('link', { name: 'Retour à la démo' }).first().click();
    await expect(page.getByRole('button', { name: 'Créer une salle' })).toBeVisible();
    await context.close();
  });

  test('a reload in the middle of the page keeps the page, a back from the page returns to the home', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('link', { name: TITLES.fr }).click();
    await page.getByRole('heading', { level: 2, name: 'Sources' }).scrollIntoViewIfNeeded();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Créer une salle' })).toBeVisible();
    await context.close();
  });
});

test.describe('F8 a link to a source or a section of the page', () => {
  // Regression of B-F8-1: opened cold or reloaded, an address with a fragment such as `#source-7`
  // did not scroll to its target, because the page is drawn after the browser looked for it.
  test('opened cold, an address with a fragment lands on its source', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await page.goto(`${PAGE_PATH}#source-7`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await page.waitForTimeout(1_000);
    await expect(page.locator('#source-7')).toBeInViewport({ timeout: 2_000 });
    // Reloaded, it lands there again; a section works the same way, in English too.
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await page.reload();
    await expect(page.locator('#source-7')).toBeInViewport({ timeout: 2_000 });
    await context.close();
    const english = await reader(browser, baseURL, 'en');
    const englishPage = await english.newPage();
    await englishPage.goto(`${PAGE_PATH}#etat-des-textes`);
    await expect(englishPage.getByRole('heading', { level: 1 })).toHaveText(TITLES.en);
    await expect(englishPage.locator('#etat-des-textes')).toBeInViewport({ timeout: 2_000 });
    await english.close();
  });

  test('with reduced motion asked, the landing on the fragment is immediate, never animated', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'fr-FR',
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    // Every scroll position the page goes through, from the very first frame.
    await page.addInitScript(() => {
      const seen: number[] = [];
      (window as unknown as { scrollTrail: number[] }).scrollTrail = seen;
      window.addEventListener('scroll', () => {
        seen.push(window.scrollY);
      });
    });
    await page.goto(`${PAGE_PATH}#source-12`);
    await expect(page.locator('#source-12')).toBeInViewport({ timeout: 2_000 });
    const trail = await page.evaluate(
      () => (window as unknown as { scrollTrail: number[] }).scrollTrail,
    );
    const final = await page.evaluate(() => window.scrollY);
    expect(final).toBeGreaterThan(0);
    // A smooth scroll would leave intermediate positions between 0 and the target.
    expect(trail.filter((position) => position > 0 && position < final * 0.9)).toEqual([]);
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
    ).not.toBe('smooth');
    await context.close();
  });

  test('reloaded after a click on a call, the address keeps its fragment; the page itself still opens', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    await page.locator('sup.cc-call a').nth(5).click();
    await expect(page).toHaveURL(/#source-\d+$/);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await expect(page).toHaveURL(/#source-\d+$/);
    await context.close();
  });
});

test.describe('F8.2 the diagram: where the message is in clear, where a scan would sit', () => {
  /** Geometry of the visible drawing, read from its SVG elements. */
  interface Shape {
    readonly text: string;
    readonly kind: string;
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  }

  /**
   * Reads the boxes and frames of the drawing that is shown.
   *
   * @param page - Tab on the page.
   * @returns The frames (devices and relay) and the boxes, with their text and position on screen.
   */
  async function readDrawing(
    page: Page,
  ): Promise<{ frames: Shape[]; nodes: Shape[]; relayText: string }> {
    return page.evaluate(() => {
      const drawing = Array.from(document.querySelectorAll('svg[role="img"]')).find(
        (node) => node.getClientRects().length > 0,
      );
      if (drawing === undefined) {
        throw new Error('No drawing is shown.');
      }
      const box = (element: Element): { x: number; y: number; w: number; h: number } => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      };
      const clean = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();
      const frames = Array.from(drawing.querySelectorAll('rect.pd__frame')).map((rect) => ({
        text: clean(rect.parentElement?.querySelector('.pd__title')?.textContent ?? ''),
        kind: rect.classList.contains('pd__frame--relay') ? 'relay' : 'device',
        ...box(rect),
      }));
      const nodes = Array.from(drawing.querySelectorAll('rect.pd__node')).map((rect) => ({
        text: clean(rect.parentElement?.querySelector('text')?.textContent ?? ''),
        kind:
          Array.from(rect.classList)
            .find((name) => name.startsWith('pd__node--'))
            ?.slice('pd__node--'.length) ?? '',
        ...box(rect),
      }));
      const relayText = Array.from(drawing.querySelectorAll('.pd__mono'))
        .map((node) => clean(node.textContent))
        .join(' | ');
      return { frames, nodes, relayText };
    });
  }

  /**
   * Tells whether a box lies inside a frame.
   *
   * @param inner - Box.
   * @param outer - Frame.
   * @returns Whether `inner` is fully inside `outer`.
   */
  function inside(inner: Shape, outer: Shape): boolean {
    return (
      inner.x >= outer.x - 1 &&
      inner.y >= outer.y - 1 &&
      inner.x + inner.w <= outer.x + outer.w + 1 &&
      inner.y + inner.h <= outer.y + outer.h + 1
    );
  }

  for (const [label, width, height, vertical] of [
    ['1440 px, horizontal drawing', 1440, 900, false],
    ['375 px, vertical drawing', 375, 812, true],
  ] as const) {
    for (const language of ['fr', 'en'] as const) {
      test(`${label}, ${language}: the clear text is on both devices, the scan sits between the clear text and the encryption (and after the decryption), the relay sees no clear text`, async ({
        browser,
        baseURL,
      }) => {
        const context = await reader(browser, baseURL, language);
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        await openPage(page, language);
        const figure = page.locator('figure.pd-figure');
        await figure.scrollIntoViewIfNeeded();
        await capture(page, 'f8', `f8-2-diagram-${language}-${String(width)}`);
        const { frames, nodes, relayText } = await readDrawing(page);

        const device = frames.filter((frame) => frame.kind === 'device');
        const relay = frames.find((frame) => frame.kind === 'relay');
        expect(device, 'two devices').toHaveLength(2);
        expect(relay, 'one relay').toBeDefined();
        const [alice, bob] = [...device].sort((a, b) => (vertical ? a.y - b.y : a.x - b.x));
        expect(alice?.text).toBe(language === 'fr' ? 'Appareil d’Alice' : STRINGS_EN_DIAGRAM.alice);
        expect(bob?.text).toBe(language === 'fr' ? 'Appareil de Bob' : STRINGS_EN_DIAGRAM.bob);
        if (alice === undefined || bob === undefined || relay === undefined) {
          return;
        }
        // The relay is between the two devices.
        const along = (shape: Shape): number => (vertical ? shape.y : shape.x);
        expect(along(alice)).toBeLessThan(along(relay));
        expect(along(relay)).toBeLessThan(along(bob));

        const clear = nodes.filter((node) => node.kind === 'clear');
        const scans = nodes.filter((node) => node.kind === 'scan');
        const crypto = nodes.filter((node) => node.kind === 'crypto');
        expect(clear, 'a box of clear text on each device').toHaveLength(2);
        expect(scans, 'a scan on each device: before encryption, after decryption').toHaveLength(2);
        expect(crypto, 'encryption and decryption').toHaveLength(2);
        // Every clear and scan box is on a device, none in the relay; the relay holds no clear box.
        for (const node of [...clear, ...scans]) {
          expect(inside(node, relay), `"${node.text}" is not in the relay`).toBe(false);
          expect(inside(node, alice) || inside(node, bob), `"${node.text}" is on a device`).toBe(
            true,
          );
        }
        const aliceClear = clear.find((node) => inside(node, alice));
        const bobClear = clear.find((node) => inside(node, bob));
        expect(aliceClear, 'clear text on Alice').toBeDefined();
        expect(bobClear, 'clear text on Bob').toBeDefined();
        // On Alice's device the scan lies between the clear text and the encryption.
        const aliceScan = scans.find((node) => inside(node, alice));
        const aliceCrypto = crypto.find((node) => inside(node, alice));
        expect(aliceScan, 'a scan on Alice').toBeDefined();
        expect(aliceCrypto, 'encryption on Alice').toBeDefined();
        if (aliceClear && aliceScan && aliceCrypto) {
          const [a, b, c] = [aliceClear, aliceScan, aliceCrypto].map(
            (node) => node.y + node.h / 2,
          ) as [number, number, number];
          // Both layouts stack the boxes of a device vertically, the clear text first.
          expect(a).toBeLessThan(b);
          expect(b).toBeLessThan(c);
        }
        // On Bob's device the scan comes after the decryption, which comes before the clear text.
        const bobScan = scans.find((node) => inside(node, bob));
        const bobCrypto = crypto.find((node) => inside(node, bob));
        expect(bobScan, 'a scan on Bob').toBeDefined();
        expect(bobCrypto, 'decryption on Bob').toBeDefined();
        if (bobClear && bobScan && bobCrypto) {
          const centre = (node: Shape): number => node.y + node.h / 2;
          // Bob's column is read from the bottom: encryption side at the bottom, the arrows up.
          expect(Math.sign(centre(bobCrypto) - centre(bobScan))).toBe(
            Math.sign(centre(bobCrypto) - centre(bobClear)),
          );
          expect(Math.abs(centre(bobScan) - centre(bobCrypto))).toBeLessThan(
            Math.abs(centre(bobClear) - centre(bobCrypto)),
          );
        }
        // The relay says it sees no clear text and no private key.
        expect(relayText).toMatch(language === 'fr' ? /aucun texte en clair/ : /no clear text/i);
        // No horizontal scroll.
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
        await context.close();
      });
    }
  }

  test('from 320 to 1440 px: the drawing fits the screen and no label of it is drawn under 11 px', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    for (const [width, height] of [
      [320, 640],
      [360, 740],
      [375, 812],
      [414, 896],
      [480, 800],
      [639, 900],
      [640, 900],
      [767, 1024],
      [768, 1024],
      [900, 1024],
      [1023, 768],
      [1024, 768],
      [1280, 800],
      [1440, 900],
    ] as const) {
      const context = await reader(browser, baseURL);
      const page = await context.newPage();
      await page.setViewportSize({ width, height });
      await openPage(page, 'fr');
      const sizes = await page.evaluate(() => {
        const drawing = Array.from(document.querySelectorAll('svg[role="img"]')).find(
          (node) => node.getClientRects().length > 0,
        ) as SVGSVGElement | undefined;
        if (drawing === undefined) {
          return null;
        }
        const rect = drawing.getBoundingClientRect();
        const scale = rect.width / drawing.viewBox.baseVal.width;
        const texts = Array.from(drawing.querySelectorAll('text')).map((text) => ({
          text: text.textContent.replace(/\s+/g, ' ').trim(),
          px: Number.parseFloat(getComputedStyle(text).fontSize) * scale,
        }));
        return { width: rect.width, left: rect.left, right: rect.right, texts };
      });
      expect(sizes, `${String(width)} px: a drawing is shown`).not.toBeNull();
      expect(sizes?.left).toBeGreaterThanOrEqual(0);
      expect(sizes?.right).toBeLessThanOrEqual(width + 1);
      // Effective size on screen of the smallest label of the drawing: 11 px or more at every width
      // (regression of the 9.2 px labels at 768 px and 9.6 px at 320 px).
      const smallest = Math.min(...(sizes?.texts.map((entry) => entry.px) ?? [0]));
      expect(
        smallest,
        `${String(width)} px: smallest label is ${smallest.toFixed(1)} px`,
      ).toBeGreaterThanOrEqual(11);
      test.info().annotations.push({
        type: 'smallest label',
        description: `${String(width)} px: ${smallest.toFixed(1)} px on screen`,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        `${String(width)} px: no horizontal scroll`,
      ).toBeLessThanOrEqual(0);
      if (width === 320 || width === 768) {
        await page.locator('figure.pd-figure').scrollIntoViewIfNeeded();
        await capture(page, 'f8', `f8-diagram-${String(width)}`);
      }
      await context.close();
    }
  });

  test('the drawing has an accessible name and a description; only one drawing is in the accessibility tree; the long description follows in text', async ({
    browser,
    baseURL,
  }) => {
    for (const language of ['fr', 'en'] as const) {
      for (const [width, height] of [
        [1440, 900],
        [375, 812],
      ] as const) {
        const context = await reader(browser, baseURL, language);
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        await openPage(page, language);
        const images = page.locator('figure.pd-figure').getByRole('img');
        await expect(images, `${language} ${String(width)} px`).toHaveCount(1);
        const info = await images.evaluate((node) => {
          const byId = (attribute: string): string =>
            (node.getAttribute(attribute) ?? '')
              .split(' ')
              .map((id) => document.getElementById(id)?.textContent ?? '')
              .join(' ')
              .trim();
          return { name: byId('aria-labelledby'), description: byId('aria-describedby') };
        });
        expect(info.name.length).toBeGreaterThan(20);
        expect(info.description.length).toBeGreaterThan(60);
        // Playwright's accessible name is the same as the title of the drawing.
        await expect(page.getByRole('img', { name: info.name })).toHaveCount(1);
        await expect(images).toHaveAccessibleDescription(info.description);
        // The text description is on the page, for whoever does not see the drawing.
        await expect(page.locator('figcaption')).toBeVisible();
        expect((await page.locator('figcaption').innerText()).length).toBeGreaterThan(100);
        if (language === 'en') {
          expect(
            frenchIn([
              { where: 'svg', text: info.name },
              { where: 'svg', text: info.description },
            ]),
          ).toEqual([]);
        }
        await context.close();
      }
    }
  });
});

/** English labels of the diagram's two devices, read from the app's dictionary of the English page. */
const STRINGS_EN_DIAGRAM = { alice: 'Alice’s device', bob: 'Bob’s device' } as const;

test.describe('F8.3 every dated or legal statement has a source, and the date of the check is given', () => {
  for (const language of ['fr', 'en'] as const) {
    test(`${language}: each paragraph, list item and position that states a date, a text of law or a procedure carries a source call; the check date is shown`, async ({
      browser,
      baseURL,
    }) => {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      // The date of verification, visible, in the header of the article.
      await expect(page.locator('.cc-article__meta time')).toBeVisible();
      await expect(page.locator('.cc-article__meta time')).toHaveAttribute(
        'datetime',
        '2026-11-11',
      );
      await expect(page.locator('.cc-article__meta')).toContainText(
        language === 'fr' ? '11 novembre 2026' : '11 November 2026',
      );
      // And the sources say when each was consulted or published.
      const entries = await page
        .locator('.cc-sources__list > li')
        .evaluateAll((items) => items.map((item) => item.textContent.replace(/\s+/g, ' ').trim()));
      expect(entries).toHaveLength(29);
      for (const entry of entries) {
        expect(entry, entry).toMatch(
          language === 'fr'
            ? /\b\d{1,2} \p{L}+ \d{4}|non datée, consultée le \d{1,2} \p{L}+ \d{4}/u
            : /\b\d{1,2} \p{L}+ \d{4}|undated, consulted on \d{1,2} \p{L}+ \d{4}/u,
        );
      }

      /* Statement markers: a year, a day and month, a text of law, a procedure, a legal body or act. */
      const claim =
        language === 'fr'
          ? /\b(19|20)\d{2}\b|\b\d{1,2}(er)?\s+(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\b|règlement|directive|COM\(|article|Charte|trilogue|mandat|injonction/i
          : /\b(19|20)\d{2}\b|\b\d{1,2}\s+(January|February|March|April|May|June|July|August|September|October|November|December)\b|regulation|directive|COM\(|article|Charter|trilogue|mandate|detection order/i;
      // Every paragraph, list item and position of the article that states a date, a text of law or a
      // procedure must hold at least one source call.
      const unsourced = await page.evaluate((pattern) => {
        const marker = new RegExp(pattern, 'i');
        const containers = Array.from(
          document.querySelectorAll(
            '.cc-article__lede, .cc-article__section > p, .cc-article__section > .cc-list > li, .cc-position',
          ),
        );
        return containers
          .filter((container) => container.querySelector('sup.cc-call a') === null)
          .map((container) => container.textContent.replace(/\s+/g, ' ').trim())
          .filter((text) => marker.test(text));
      }, claim.source);
      expect(unsourced, `${language}: dated or legal sentences with no source call`).toEqual([]);
      await context.close();
    });
  }

  test('each position names its author, its date and a source; the list of sources states what kind each is', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const positions = page.locator('.cc-position');
    expect(await positions.count()).toBe(8);
    for (const position of await positions.all()) {
      await expect(position.locator('.cc-position__who span').nth(0)).not.toBeEmpty();
      await expect(position.locator('.cc-position__date')).toContainText(/\d{4}/);
      await expect(position.locator('sup.cc-call a').first()).toBeVisible();
    }
    // The page says whose words these are.
    await expect(
      page.getByText('Elles sont rapportées, pas reprises à notre compte.'),
    ).toBeVisible();
    await context.close();
  });
});

test.describe('F8 the sources: every call leads to an entry, the 29 sources are those of the sheet', () => {
  test('each call of a source is a link to an entry of the list, and the link scrolls to it', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const entries = await page
      .locator('.cc-sources__list > li')
      .evaluateAll((items) =>
        items.map((item) => ({ id: item.id, value: item.getAttribute('value') })),
      );
    expect(entries).toHaveLength(29);
    expect(new Set(entries.map((entry) => entry.id)).size, 'identifiers are unique').toBe(29);
    expect(entries.map((entry) => entry.value)).toEqual(
      Array.from({ length: 29 }, (_, index) => String(index + 1)),
    );
    const calls = await page.locator('sup.cc-call a').evaluateAll((links) =>
      links.map((link) => ({
        href: link.getAttribute('href') ?? '',
        text: link.textContent.trim(),
        label: link.getAttribute('aria-label') ?? '',
      })),
    );
    expect(calls.length).toBeGreaterThan(40);
    const ids = new Set(entries.map((entry) => entry.id));
    for (const call of calls) {
      expect(call.href, `call ${call.text}`).toMatch(/^#source-\d+$/);
      expect(ids.has(call.href.slice(1)), `call ${call.text} leads to an entry`).toBe(true);
      // The number shown is the number of the entry it leads to; the name says "source N".
      expect(call.href).toBe(`#source-${call.text}`);
      expect(call.label).toBe(`source ${call.text}`);
    }
    const cited = new Set(calls.map((call) => Number(call.text)));
    const never = Array.from({ length: 29 }, (_, index) => index + 1).filter((n) => !cited.has(n));
    expect(never, 'sources listed but never called').toEqual([]);

    // Following a call lands on its entry, which is then on screen.
    const first = page.locator('sup.cc-call a').first();
    const target = (await first.getAttribute('href')) ?? '';
    await first.click();
    await expect(page).toHaveURL(new RegExp(`${PAGE_PATH}${target}$`));
    await expect(page.locator(target)).toBeInViewport();
    // The browser's back button undoes it and stays on the page.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${PAGE_PATH}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await context.close();
  });

  test('the 29 entries are the 29 sources of the fact sheet: same number, same address, same kind, same date', async ({
    browser,
    baseURL,
  }) => {
    const sheet = readFactSheet();
    expect(sheet.sources, 'control: the sheet lists 29 sources').toHaveLength(29);
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const rendered = await page.locator('.cc-sources__list > li').evaluateAll((items) =>
      items.map((item) => ({
        number: Number(item.getAttribute('value')),
        href: item.querySelector('a')?.getAttribute('href') ?? '',
        text: item.textContent.replace(/\s+/g, ' ').trim(),
        title: (item.querySelector('cite')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      })),
    );
    const kindWords: Record<string, string> = {
      Primaire: 'source primaire',
      Plaidoyer: 'plaidoyer',
      Secondaire: 'source secondaire',
    };
    const months = [
      'janvier',
      'février',
      'mars',
      'avril',
      'mai',
      'juin',
      'juillet',
      'août',
      'septembre',
      'octobre',
      'novembre',
      'décembre',
    ];
    for (const source of sheet.sources) {
      const entry = rendered.find((item) => item.number === source.number);
      expect(entry, `source ${String(source.number)} is on the page`).toBeDefined();
      expect(entry?.href, `source ${String(source.number)}: address`).toBe(source.url);
      expect(entry?.text, `source ${String(source.number)}: kind`).toContain(
        kindWords[source.kind],
      );
      // The title is the one of the sheet, quoted.
      expect(source.line, `source ${String(source.number)}: title`).toContain(
        (entry?.title ?? '').replace(/^«\s*|\s*»$/g, '').slice(0, 40),
      );
      if (source.date === null) {
        expect(entry?.text, `source ${String(source.number)}: undated`).toContain('non datée');
      } else {
        const [year, month, day] = source.date.split('-').map(Number) as [number, number, number];
        expect(entry?.text, `source ${String(source.number)}: date`).toContain(
          `${String(day)}${day === 1 ? 'er' : ''} ${months[month - 1] ?? ''} ${String(year)}`,
        );
      }
    }
    expect(rendered.map((entry) => entry.number)).toEqual(
      sheet.sources.map((source) => source.number),
    );
    await context.close();
  });

  for (const language of ['fr', 'en'] as const) {
    test(`${language}: every external link is well formed, opens in a new tab with rel noreferrer noopener, and has a name that says so`, async ({
      browser,
      baseURL,
    }) => {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      const links = await page.locator('a[href^="http"], a[target], a[rel]').evaluateAll((nodes) =>
        nodes.map((node) => ({
          href: node.getAttribute('href') ?? '',
          rel: node.getAttribute('rel') ?? '',
          target: node.getAttribute('target') ?? '',
          text: node.textContent.replace(/\s+/g, ' ').trim(),
        })),
      );
      expect(links).toHaveLength(29);
      const sheet = readFactSheet();
      expect(links.map((link) => link.href)).toEqual(sheet.sources.map((source) => source.url));
      for (const link of links) {
        const url = new URL(link.href);
        expect(url.protocol, link.href).toBe('https:');
        expect(url.hostname, link.href).toMatch(/\./);
        expect(link.href, 'no space or control character').not.toMatch(/[\s<>"]/);
        expect(url.username + url.password, 'no credentials in the address').toBe('');
        expect(url.search, `no tracking parameter in ${link.href}`).not.toMatch(
          /utm_|fbclid|gclid|ref=/i,
        );
        expect(link.target, link.href).toBe('_blank');
        expect(link.rel.split(/\s+/).sort(), link.href).toEqual(['noopener', 'noreferrer']);
        expect(link.text, link.href).toContain(url.hostname);
        expect(link.text, link.href).toContain(language === 'fr' ? 'nouvel onglet' : 'new tab');
      }
      // Internal links carry no target: they stay in the app.
      const internal = await page
        .locator('a:not([href^="http"])')
        .evaluateAll(
          (nodes) => nodes.filter((node) => node.getAttribute('target') !== null).length,
        );
      expect(internal).toBe(0);
      await context.close();
    });
  }

  test('following an external link sends no referrer and leaves the opener behind (two links, answered by a stub, nothing leaves the machine)', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const referers: (string | undefined)[] = [];
    await context.route(
      /^https:\/\/(eur-lex\.europa\.eu|www\.europarl\.europa\.eu)\//,
      async (route) => {
        referers.push(route.request().headers().referer);
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>stub</title><p>stub</p>',
        });
      },
    );
    const page = await context.newPage();
    await openPage(page, 'fr');
    for (const host of ['eur-lex.europa.eu', 'www.europarl.europa.eu']) {
      const link = page.locator(`.cc-sources__list a[href*="${host}"]`).first();
      await link.scrollIntoViewIfNeeded();
      const popupPromise = context.waitForEvent('page');
      await link.click();
      const popup = await popupPromise;
      await popup.waitForLoadState();
      expect(await popup.evaluate(() => document.referrer), host).toBe('');
      expect(await popup.evaluate(() => window.opener === null), host).toBe(true);
      await popup.close();
    }
    expect(referers.length).toBe(2);
    expect(referers.every((value) => value === undefined)).toBe(true);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await context.close();
  });
});

test.describe('F8 the titles of the sources are read in their own language', () => {
  /** Titles written in French, by source number; 26 is German; the others are English. */
  const FRENCH_TITLES = [2, 3, 8, 15];
  /** English titles opening with French words, and those words. */
  const FRENCH_LEADS: Readonly<Record<number, string>> = {
    11: 'Note de la présidence',
    13: 'Note de la présidence',
    17: 'Document de travail',
  };

  for (const language of ['fr', 'en'] as const) {
    test(`${language}: every title in another language than the page carries the right lang, and only those`, async ({
      browser,
      baseURL,
    }) => {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      const titles = await page.locator('.cc-sources__list > li').evaluateAll((items) =>
        items.map((item) => {
          const cite = item.querySelector('cite');
          const lead = cite?.querySelector('span[lang]') ?? null;
          return {
            number: Number(item.getAttribute('value')),
            lang: cite?.getAttribute('lang') ?? null,
            heard: cite?.closest('[lang]')?.getAttribute('lang') ?? null,
            lead:
              lead === null ? null : { text: lead.textContent, lang: lead.getAttribute('lang') },
          };
        }),
      );
      expect(titles).toHaveLength(29);
      for (const title of titles) {
        const own = FRENCH_TITLES.includes(title.number) ? 'fr' : title.number === 26 ? 'de' : 'en';
        expect(title.heard, `source ${String(title.number)}: language heard`).toBe(own);
        expect(title.lang, `source ${String(title.number)}: lang only when it differs`).toBe(
          own === language ? null : own,
        );
        const lead = FRENCH_LEADS[title.number];
        expect(title.lead, `source ${String(title.number)}: opening words`).toEqual(
          lead === undefined ? null : { text: lead, lang: 'fr' },
        );
      }
      // On the English page, the seven titles the tester found in French are all marked as French.
      if (language === 'en') {
        const frenchMarked = titles.filter(
          (title) => title.lang === 'fr' || title.lead?.lang === 'fr',
        );
        expect(frenchMarked.map((title) => title.number)).toEqual([2, 3, 8, 11, 13, 15, 17]);
      }
      await context.close();
    });
  }
});

test.describe('F8 the text does not contradict the fact sheet', () => {
  for (const language of ['fr', 'en'] as const) {
    test(`${language}: every date written on the page is a date of the sheet; the retired wordings are absent`, async ({
      browser,
      baseURL,
    }) => {
      const sheet = readFactSheet();
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      // The wording check leaves the list of sources out: titles are quoted as published.
      const body = (await page.locator('.cc-article__header, .cc-article__section').allInnerTexts())
        .join(' ')
        .replace(/\s+/g, ' ');
      const known = sheet.dates;
      const unknown = datesIn(text).filter(
        (date) =>
          !known.some(
            (fact) =>
              fact.day === date.day &&
              fact.month === date.month &&
              (date.year === null || fact.year === null || fact.year === date.year),
          ),
      );
      expect(unknown, 'dates on the page that the sheet does not contain').toEqual([]);
      // Those with a year must match a sheet date with the same year when the sheet gives one.
      for (const date of datesIn(text)) {
        if (date.year !== null) {
          const same = known.filter((fact) => fact.day === date.day && fact.month === date.month);
          expect(
            same.some((fact) => fact.year === date.year || fact.year === null),
            `${String(date.day)}/${String(date.month)}/${String(date.year)} is in the sheet`,
          ).toBe(true);
        }
      }
      // What the sheet corrected: the brief's wording must not come back.
      const forbidden =
        language === 'fr'
          ? [/relanc/i, /trilogue final/i, /échec/i, /dérogation relancée/i]
          : [/relaunch/i, /final trilogue/i, /\bfail(ed|ure)\b/i, /revived/i];
      for (const pattern of forbidden) {
        expect(body, `retired wording ${String(pattern)}`).not.toMatch(pattern);
      }
      await context.close();
    });
  }

  test('the key facts of the sheet are on the page, with the same figures', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ').replace(/ /g, ' ');
    for (const fact of [
      '2026/1881',
      '3 avril 2028',
      '31 juillet',
      '28 juillet 2026',
      'COM(2022) 209',
      '2022/0155(COD)',
      '11 mai 2022',
      '22 novembre 2023',
      '26 novembre 2025',
      '26 mars',
      '29 juin 2026',
      '29 septembre',
      '3 et 13 novembre 2026',
      '23 juillet',
      '9 juillet 2026',
      '807 signataires de 37 pays',
      '12 octobre 2025',
      'article 1er, paragraphes 2 et 3',
      'Chat Control 1.0',
      'Chat Control 2.0',
    ]) {
      expect(text, fact).toContain(fact);
    }
    await context.close();
  });
});

test.describe('F8.4 the language: text and diagram follow the choice, and the choice follows the visitor', () => {
  test('choose English on the home page, follow the link: the page and its diagram are in English; back to French from the page', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await page.goto('/');
    await chooseLanguage(page, 'en');
    await page.getByRole('link', { name: TITLES.en }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.en);
    const english = await page.locator('main').innerText();
    await capture(page, 'f8', 'f8-4-english');
    const texts = await collectTexts(page, { skip: 'cite' });
    expect(frenchIn(texts), 'French left on the English page').toEqual([]);
    // The diagram's own words.
    const diagramEnglish =
      (await page.locator('figure.pd-figure svg:visible').first().textContent()) ?? '';
    expect(diagramEnglish.length).toBeGreaterThan(40);
    expect(diagramEnglish).toMatch(/Alice/);

    // Change the language on the page itself: the text and the diagram switch at once.
    await chooseLanguage(page, 'fr');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    const french = await page.locator('main').innerText();
    expect(french).not.toBe(english);
    const diagramFrench =
      (await page.locator('figure.pd-figure svg:visible').first().textContent()) ?? '';
    expect(diagramFrench).not.toBe(diagramEnglish);
    expect(diagramFrench).toMatch(/Appareil d’Alice/);
    // The same page, reloaded and reached again from the home page, keeps the choice.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    await chooseLanguage(page, 'en');
    await page.getByRole('link', { name: 'Back to the demo' }).first().click();
    await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible();
    await page.getByRole('link', { name: TITLES.en }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.en);
    // Back and forward keep the language.
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.en);
    expect(await page.title()).toBe(EN.titles.chatControl);
    await context.close();
  });

  test('the English page says the same things: same sections, same number of sources and calls', async ({
    browser,
    baseURL,
  }) => {
    const shape = async (
      language: Lang,
    ): Promise<{ sections: string[]; calls: string[][]; positions: number; list: number }> => {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      const result = {
        sections: await page
          .locator('.cc-article__section')
          .evaluateAll((nodes) => nodes.map((node) => node.id)),
        calls: await page
          .locator('p, li')
          .evaluateAll((nodes) =>
            nodes
              .filter((node) => node.querySelector('sup.cc-call') !== null)
              .map((node) =>
                Array.from(node.querySelectorAll('sup.cc-call a')).map((link) => link.textContent),
              ),
          ),
        positions: await page.locator('.cc-position').count(),
        list: await page.locator('.cc-sources__list > li').count(),
      };
      await context.close();
      return result;
    };
    const fr = await shape('fr');
    const en = await shape('en');
    expect(en.sections).toEqual(fr.sections);
    expect(en.positions).toBe(fr.positions);
    expect(en.list).toBe(fr.list);
    expect(en.calls, 'the same sources are called in the same order').toEqual(fr.calls);
  });
});

test.describe('F8 edge cases: widths, keyboard, odd values', () => {
  for (const [label, width, height] of [
    ['320 px', 320, 640],
    ['375 px', 375, 812],
    ['768 px', 768, 1024],
    ['1024 px', 1024, 768],
    ['1440 px', 1440, 900],
  ] as const) {
    for (const language of ['fr', 'en'] as const) {
      test(`${label}, ${language}: no horizontal scroll, nothing wider than the screen`, async ({
        browser,
        baseURL,
      }) => {
        const context = await reader(browser, baseURL, language);
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        await openPage(page, language);
        const overflow = await page.evaluate(() => {
          const viewport = document.documentElement.clientWidth;
          const wide = Array.from(document.querySelectorAll('main *, header *'))
            .filter((node) => node.getClientRects().length > 0)
            .filter((node) => node.getBoundingClientRect().right > viewport + 1)
            .map((node) => `${node.tagName.toLowerCase()}.${node.getAttribute('class') ?? ''}`);
          return {
            scroll: document.documentElement.scrollWidth - viewport,
            wide: [...new Set(wide)].slice(0, 10),
          };
        });
        expect(overflow.scroll).toBeLessThanOrEqual(0);
        expect(overflow.wide).toEqual([]);
        if (language === 'fr') {
          await capture(page, 'f8', `f8-layout-${String(width)}`);
        }
        await context.close();
      });
    }
  }

  test('keyboard only: the focus goes through the controls in a logical order, is always visible, and a call opens its source', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const seen: { tag: string; name: string; visible: boolean; again: boolean }[] = [];
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      const state = await page.evaluate(() => {
        const node = document.activeElement;
        if (node === null || node === document.body) {
          return null;
        }
        const style = getComputedStyle(node);
        const again = node.hasAttribute('data-visited');
        node.setAttribute('data-visited', 'yes');
        const outline = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
        const shadow = style.boxShadow !== 'none';
        const rect = node.getBoundingClientRect();
        return {
          tag: node.tagName.toLowerCase(),
          name: (node.getAttribute('aria-label') ?? node.textContent)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 50),
          visible: outline || shadow,
          again,
          onScreen: rect.bottom > 0 && rect.top < window.innerHeight,
        };
      });
      if (state === null) {
        break;
      }
      expect(state.onScreen, `focused "${state.name}" is scrolled into view`).toBe(true);
      seen.push(state);
    }
    expect(seen.length, 'the focus moved').toBeGreaterThan(10);
    // The order starts with the brand and the way back, then the language, then the article.
    expect(seen[0]?.name).toContain('Huis clos');
    expect(seen.some((entry) => entry.name.includes('Retour à la démo'))).toBe(true);
    for (const entry of seen) {
      expect(entry.visible, `"${entry.name}" shows where the focus is`).toBe(true);
    }
    // No trap: the same element never takes the focus twice while tabbing forward.
    expect(seen.filter((entry) => entry.again).map((entry) => entry.name)).toEqual([]);
    // A call reached by Tab and opened with Enter lands on its source.
    const call = page.locator('sup.cc-call a').first();
    await call.focus();
    const href = (await call.getAttribute('href')) ?? '';
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.locator(href)).toBeInViewport();
    await context.close();
  });

  test('keyboard only: the language selector works with the arrow keys on the page, and the page follows', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    await page.locator('.language-switch input[value="fr"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.en);
    await context.close();
  });

  test('the warning is on the page, in French and in English', async ({ browser, baseURL }) => {
    for (const [language, text] of [
      ['fr', /Projet pédagogique, non audité/],
      ['en', /Educational project, not audited/],
    ] as const) {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      await expect(page.getByText(text).first()).toBeVisible();
      await context.close();
    }
  });

  test('structure: one main landmark, one level-1 heading, headings in order, the article named by its title', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('article', { name: TITLES.fr })).toHaveCount(1);
    const levels = await page
      .locator('h1, h2, h3')
      .evaluateAll((nodes) => nodes.map((node) => Number(node.tagName.slice(1))));
    for (let index = 1; index < levels.length; index += 1) {
      expect(
        (levels[index] ?? 0) - (levels[index - 1] ?? 0),
        'no heading level is skipped',
      ).toBeLessThanOrEqual(1);
    }
    await context.close();
  });
});
