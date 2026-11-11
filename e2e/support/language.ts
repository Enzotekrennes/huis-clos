/**
 * Language checks for the end-to-end specs: reads every text a visitor can
 * read or hear on a screen (visible text, open disclosures, accessible names,
 * placeholders, titles, the title and description of drawings) and looks for
 * French in it, so a screen shown in English can be proved to have none left.
 *
 * Exposes `collectTexts`, `frenchIn`, `FRENCH_LABEL_OF_THE_SELECTOR` and
 * `NUMBER_TROUBLE`. Everything is read from the rendered page. The French
 * detector is deliberately simple (accented letters and common French
 * function words) and tuned to produce no false positive on the English
 * texts of the application.
 */
import type { BrowserContext, Page } from '@playwright/test';

/** Key under which the interface keeps the visitor's choice of language in `localStorage`. */
export const LANGUAGE_STORAGE_KEY = 'huis-clos.language';

/**
 * Makes every page of a context start with a language already chosen, as
 * after an earlier visit.
 *
 * @param context - Browser context, before it loads any page.
 * @param language - `fr` or `en`.
 */
export async function storeLanguageBeforeLoad(
  context: BrowserContext,
  language: 'fr' | 'en',
): Promise<void> {
  await context.addInitScript(
    ({ key, value }: { key: string; value: string }) => {
      window.localStorage.setItem(key, value);
    },
    { key: LANGUAGE_STORAGE_KEY, value: language },
  );
}

/**
 * The language selector names each language in that language, by design:
 * "Français" stays in French on an English screen.
 */
export const FRENCH_LABEL_OF_THE_SELECTOR = 'Français';

/** Words that must never appear on screen as a duration or a count: broken numbers. */
export const NUMBER_TROUBLE = /\bNaN\b|\bInfinity\b|∞|\bundefined\b|\[object|\bnull\b/;

/**
 * Accented letters of French, and French function words that English does
 * not use, tested on whole words.
 */
const FRENCH_MARKERS =
  /[éèêëàâçùûôîïœ]|\b(?:le|la|les|des|une|vous|votre|vos|pour|avec|dans|sont|pas|aux|qui|que|cette|ces|sur|est|du|ne|ou|où|nous|notre|dont|mais|sans|chez|entre|leur|leurs|être|sera|peut|fait)\b/i;

/** Long opaque tokens (keys, ciphertexts, hexadecimal) that could hold a word between two hyphens. */
const OPAQUE_TOKEN = /[A-Za-z0-9_+/=-]{20,}/g;

/** One piece of text and where it was found. */
export interface FoundText {
  /** Where it was read: `text`, `aria-label`, `title`, `placeholder`, `alt`, `svg`. */
  readonly where: string;
  /** The text, white space collapsed. */
  readonly text: string;
}

/**
 * Reads everything a visitor reads or hears on the current screen.
 *
 * @param page - Tab to read.
 * @param options - Options of the reading.
 * @param options.skip - CSS selector of elements left out (text typed by the
 *   visitor, titles of sources that are quoted in their original language).
 * @returns The texts found, each line of visible text and each accessible name.
 * @remarks Opens every `<details>` of the page first, so that what a
 *   disclosure hides is read too. This changes the page for the rest of the
 *   test.
 */
export async function collectTexts(
  page: Page,
  options: { readonly skip?: string } = {},
): Promise<FoundText[]> {
  await page.evaluate(() => {
    for (const details of Array.from(document.querySelectorAll('details'))) {
      details.open = true;
    }
  });
  return page.evaluate((skip) => {
    const clean = (text: string | null | undefined): string =>
      (text ?? '').replace(/\s+/g, ' ').trim();
    const skipped = (node: Element): boolean => skip !== null && node.closest(skip) !== null;
    const found: { where: string; text: string }[] = [];

    // Visible text, node by node, in the live document so the layout decides what is shown.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent === null || skipped(parent)) {
        continue;
      }
      const tag = parent.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript') {
        continue;
      }
      const style = getComputedStyle(parent);
      const hiddenByCss = style.display === 'none' || style.visibility === 'hidden';
      const inHiddenAncestor = parent.closest('[hidden], [aria-hidden="true"]') !== null;
      if (hiddenByCss || (inHiddenAncestor && !parent.closest('svg'))) {
        continue;
      }
      // An element inside a `display: none` ancestor has no box; a drawing's title and
      // description have none of their own and follow their drawing.
      const boxed = tag === 'title' || tag === 'desc' ? (parent.closest('svg') ?? parent) : parent;
      if (boxed.getClientRects().length === 0) {
        continue;
      }
      const text = clean(node.textContent);
      if (text !== '') {
        found.push({ where: tag === 'title' || tag === 'desc' ? 'svg' : 'text', text });
      }
    }
    for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
      for (const element of Array.from(document.querySelectorAll(`[${attribute}]`))) {
        if (skipped(element) || element.getClientRects().length === 0) {
          continue;
        }
        const text = clean(element.getAttribute(attribute));
        if (text !== '') {
          found.push({ where: attribute, text });
        }
      }
    }
    return found;
  }, options.skip ?? null);
}

/**
 * Finds the texts that are in French.
 *
 * @param texts - Result of `collectTexts`.
 * @returns The texts that hold an accented French letter or a French
 *   function word, without the selector's own "Français" and without opaque
 *   tokens (keys, ciphertexts).
 */
export function frenchIn(texts: readonly FoundText[]): string[] {
  const hits: string[] = [];
  for (const { where, text } of texts) {
    const prose = text.replaceAll(FRENCH_LABEL_OF_THE_SELECTOR, '').replace(OPAQUE_TOKEN, ' ');
    if (FRENCH_MARKERS.test(prose)) {
      hits.push(`[${where}] ${text}`);
    }
  }
  return [...new Set(hits)];
}
