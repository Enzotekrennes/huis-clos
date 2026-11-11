/**
 * Acceptance scenarios of the "Data and privacy" page, played in real
 * browsers against the built app.
 *
 * The page is reached as a visitor reaches it (footer of the home page,
 * "More" menu of a room), at its own address, without opening a room. It
 * loads nothing from another origin and writes nothing to the browser. It
 * holds at every width from 375 px, is walked through with the keyboard, has
 * its headings in order, and says the same things in English without any
 * French left. The build of the specs sets no contact address, so the page
 * must show no contact line and no dead link.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';

import { capture } from './support/evidence.ts';
import { collectTexts, frenchIn, storeLanguageBeforeLoad } from './support/language.ts';
import { createRoom, enterRoom, expect, test } from './support/room.ts';

declare global {
  interface Window {
    /** Hands a policy violation of the page to the spec (exposed by the spec itself). */
    reportPolicyViolation?: (violation: string) => void;
  }
}

// A step that cannot be done fails after 15 s with its own message, not after the whole test timeout.
test.use({ actionTimeout: 15_000 });

/** Address of the page. */
const PAGE_PATH = '/donnees-et-confidentialite';

/** The two languages of the page. */
type Lang = 'fr' | 'en';

/** Title of the page in each language. */
const TITLES: Readonly<Record<Lang, string>> = {
  fr: 'Données et confidentialité',
  en: 'Data and privacy',
};

/** Titles of the sections, in reading order, in each language. */
const SECTIONS: Readonly<Record<Lang, readonly string[]>> = {
  fr: [
    'Qui est responsable',
    'Ce que le relais reçoit et garde',
    'Ce qui reste dans votre navigateur',
    'L’hébergeur',
    'Ce qui n’existe pas',
    'Pourquoi ces données',
    'Vos droits',
  ],
  en: [
    'Who is responsible',
    'What the relay receives and keeps',
    'What stays in your browser',
    'The host',
    'What does not exist',
    'Why this data',
    'Your rights',
  ],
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
 * Opens the page in a language and waits for its title.
 *
 * @param page - Tab to use.
 * @param language - Expected language.
 */
async function openPage(page: Page, language: Lang): Promise<void> {
  await page.goto(PAGE_PATH);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES[language]);
}

test.describe('the page is reached from the demo, at its own address, without a room', () => {
  test('the footer of the home page opens it; nothing is loaded from elsewhere, nothing is stored, no room is opened', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    const origins = new Set<string>();
    const paths: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      origins.add(url.origin);
      paths.push(url.pathname);
    });
    const sockets: string[] = [];
    page.on('websocket', (socket) => {
      sockets.push(socket.url());
    });
    const violations: string[] = [];
    await page.exposeFunction('reportPolicyViolation', (violation: string) => {
      violations.push(violation);
    });
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        window.reportPolicyViolation?.(`${event.violatedDirective} ${event.blockedURI}`);
      });
    });

    await page.goto('/');
    await page.getByRole('contentinfo').getByRole('link', { name: TITLES.fr }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
    const url = new URL(page.url());
    expect(url.pathname).toBe(PAGE_PATH);
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
    expect(await page.title()).toBe(`${TITLES.fr} · Huis clos`);

    // Every request went to the demo's own origin: fonts included, no third party.
    expect([...origins]).toEqual([new URL(baseURL ?? '').origin]);
    expect(paths.some((path) => path.endsWith('.woff2'))).toBe(true);
    expect(violations).toEqual([]);
    // Readable without a room: no socket, no API call, nothing written to the browser.
    expect(sockets).toEqual([]);
    expect(paths.filter((path) => path.startsWith('/ws/') || path.startsWith('/api/'))).toEqual([]);
    expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
    expect((await context.cookies()).length).toBe(0);
    await context.close();
  });

  test('the address works typed, with a trailing slash and after a reload', async ({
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
    await context.close();
  });

  test('from a room, the "More" menu leads to it at every width, and the way back returns to the room', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    const roomId = await createRoom(page);
    await enterRoom(page, 'Alice');
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 375, height: 812 },
    ]) {
      await page.setViewportSize(viewport);
      await page.getByRole('button', { name: 'Plus d’options' }).click();
      await page.getByRole('link', { name: TITLES.fr }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLES.fr);
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/r/${roomId}$`));
      await expect(page.getByText('Connecté au relais.')).toBeAttached();
    }
    // The page offers the way back to the demo.
    await page.goto(PAGE_PATH);
    await page.getByRole('link', { name: 'Retour à la démo' }).first().click();
    await expect(page.getByRole('button', { name: 'Créer une salle' })).toBeVisible();
    await context.close();
  });
});

test.describe('what the page says', () => {
  for (const language of ['fr', 'en'] as const) {
    test(`${language}: one main landmark, one level-1 heading, the sections in order, the article named by its title`, async ({
      browser,
      baseURL,
    }) => {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('article', { name: TITLES[language] })).toHaveCount(1);
      await expect(page.getByRole('heading', { level: 2 })).toHaveText([...SECTIONS[language]]);
      await expect(page.getByRole('heading', { level: 3 })).toHaveCount(0);
      await context.close();
    });
  }

  test('the warning is on the page in full, at every width, in French and in English', async ({
    browser,
    baseURL,
  }) => {
    for (const [language, text] of [
      ['fr', 'Projet pédagogique, non audité : ne l’utilisez pas pour des échanges sensibles.'],
      ['en', 'Educational project, not audited: do not use it for sensitive conversations.'],
    ] as const) {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await page.setViewportSize({ width: 375, height: 812 });
      await openPage(page, language);
      await expect(page.getByRole('main').getByText(text, { exact: true })).toBeVisible();
      await context.close();
    }
  });

  test('without a contact address in the build, there is no contact line and no dead link', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const main = page.getByRole('main');
    await expect(main.getByText(/^Contact/)).toHaveCount(0);
    await expect(main.getByText('Pour exercer ces droits, écrivez à l’auteur.')).toHaveCount(0);
    await expect(main.locator('a[href^="mailto:"]')).toHaveCount(0);
    // Every link of the page leads somewhere: the demo, or an https address of another site.
    const hrefs = await main
      .locator('a')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    for (const href of hrefs) {
      expect(href === '/' || href.startsWith('https://'), href).toBe(true);
    }
    await context.close();
  });

  test('each link to another site opens a new tab without referrer, and its name says so', async ({
    browser,
    baseURL,
  }) => {
    for (const [language, hint] of [
      ['fr', '(s’ouvre dans un nouvel onglet)'],
      ['en', '(opens in a new tab)'],
    ] as const) {
      const context = await reader(browser, baseURL, language);
      const page = await context.newPage();
      await openPage(page, language);
      const external = page.getByRole('main').locator('a[href^="https://"]');
      await expect(external).toHaveCount(2);
      for (const link of await external.all()) {
        await expect(link).toHaveAttribute('target', '_blank');
        await expect(link).toHaveAttribute('rel', 'noreferrer noopener');
        await expect(link).toHaveAccessibleName(new RegExp(` \\${hint.slice(0, -1)}\\)$`));
      }
      await context.close();
    }
  });

  test('in English, no French is left on the page', async ({ browser, baseURL }) => {
    const context = await reader(browser, baseURL, 'en');
    const page = await context.newPage();
    await openPage(page, 'en');
    expect(frenchIn(await collectTexts(page))).toEqual([]);
    await context.close();
  });
});

test.describe('widths and keyboard', () => {
  for (const [label, width, height] of [
    ['375 px', 375, 812],
    ['768 px', 768, 1024],
    ['1440 px', 1440, 900],
  ] as const) {
    for (const language of ['fr', 'en'] as const) {
      test(`${label}, ${language}: no horizontal scroll, nothing wider than the screen, a reading width`, async ({
        browser,
        baseURL,
      }) => {
        const context = await reader(browser, baseURL, language);
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        await openPage(page, language);
        const layout = await page.evaluate(() => {
          const viewport = document.documentElement.clientWidth;
          const wide = Array.from(document.querySelectorAll('main *, header *'))
            .filter((node) => node.getClientRects().length > 0)
            .filter((node) => node.getBoundingClientRect().right > viewport + 1)
            .map((node) => `${node.tagName.toLowerCase()}.${node.getAttribute('class') ?? ''}`);
          const paragraph = document.querySelector('main article p');
          const size =
            paragraph === null ? 0 : Number.parseFloat(getComputedStyle(paragraph).fontSize);
          return {
            scroll: document.documentElement.scrollWidth - viewport,
            wide: [...new Set(wide)].slice(0, 10),
            // Width of the text column, in characters of the body size (about 0.5 em each).
            column:
              (document.querySelector('main article')?.getBoundingClientRect().width ?? 0) / size,
          };
        });
        expect(layout.scroll).toBeLessThanOrEqual(0);
        expect(layout.wide).toEqual([]);
        // The column never grows past the reading width (68 ch ≈ 40 em at this size).
        expect(layout.column).toBeLessThanOrEqual(40);
        await capture(page, 'privacy', `privacy-${language}-${String(width)}`);
        await context.close();
      });
    }
  }

  test('keyboard only: the focus goes through every control in order, is always visible, never trapped', async ({
    browser,
    baseURL,
  }) => {
    const context = await reader(browser, baseURL);
    const page = await context.newPage();
    await openPage(page, 'fr');
    const seen: { name: string; visible: boolean; again: boolean }[] = [];
    for (let press = 0; press < 30; press += 1) {
      await page.keyboard.press('Tab');
      const state = await page.evaluate(() => {
        const node = document.activeElement;
        if (node === null || node === document.body) {
          return null;
        }
        const style = getComputedStyle(node);
        const again = node.hasAttribute('data-visited');
        node.setAttribute('data-visited', 'yes');
        const rect = node.getBoundingClientRect();
        return {
          name: (node.getAttribute('aria-label') ?? node.textContent)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 60),
          visible:
            (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) ||
            style.boxShadow !== 'none',
          again,
          onScreen: rect.bottom > 0 && rect.top < window.innerHeight,
        };
      });
      if (state === null || state.again) {
        break;
      }
      expect(state.onScreen, `focused "${state.name}" is scrolled into view`).toBe(true);
      seen.push(state);
    }
    // The link of the warning strip, the brand, the back link of the bar, the language (one stop
    // for the group, the arrow keys move inside it), then the page: back, two external links, back.
    expect(seen.map((entry) => entry.name)).toEqual([
      'Chat Control et le chiffrement de bout en bout',
      'Huis clos, retour à l’accueil',
      'Retour à la démo',
      'Français',
      'Retour à la démo',
      'politique de confidentialité (s’ouvre dans un nouvel onglet)',
      'CNIL (s’ouvre dans un nouvel onglet)',
      'Retour à la démo',
    ]);
    for (const entry of seen) {
      expect(entry.visible, `"${entry.name}" shows where the focus is`).toBe(true);
    }
    // Enter on the last back link returns to the demo.
    await page.getByRole('main').getByRole('link', { name: 'Retour à la démo' }).last().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Créer une salle' })).toBeVisible();
    await context.close();
  });
});
