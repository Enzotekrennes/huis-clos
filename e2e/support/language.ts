/**
 * Language checks for the end-to-end specs: reads every text a visitor can
 * read or hear on a screen (visible text, open disclosures, accessible names,
 * placeholders, titles, the title and description of drawings) and looks for
 * French in it, so a screen shown in English can be proved to have none left.
 *
 * Exposes `collectTexts`, `frenchIn`, `isFrench`, `withoutOpaqueTokens`,
 * `FRENCH_LABEL_OF_THE_SELECTOR` and `NUMBER_TROUBLE`. Everything is read
 * from the rendered page. The French detector is deliberately simple
 * (accented letters and common French function words, compared with whole
 * tokens of prose) and tuned to produce no false positive on the English
 * texts of the application, nor on the random values a screen shows.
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

/** Accented letters of French. Random values (base64, hexadecimal, digits) never hold one. */
const FRENCH_LETTERS = /[éèêëàâçùûôîïœ]/i;

/** French function words that English does not use, compared with whole tokens. */
const FRENCH_WORDS: ReadonlySet<string> = new Set([
  'le',
  'la',
  'les',
  'des',
  'une',
  'vous',
  'votre',
  'vos',
  'pour',
  'avec',
  'dans',
  'sont',
  'pas',
  'aux',
  'qui',
  'que',
  'cette',
  'ces',
  'sur',
  'est',
  'du',
  'ne',
  'ou',
  'où',
  'nous',
  'notre',
  'dont',
  'mais',
  'sans',
  'chez',
  'entre',
  'leur',
  'leurs',
  'être',
  'sera',
  'peut',
  'fait',
]);

/**
 * What separates the words of a sentence: white space and punctuation. The
 * characters random values are written with stay inside a token: letters,
 * digits, `-`, `_`, `#` (envelope numbers) and an ellipsis between two
 * characters (an abbreviated identifier such as `c-oU…hbrg`). A piece of a
 * random value therefore never stands alone as a word.
 */
const WORD_SEPARATORS = /[\s.,;:!?()[\]{}«»"“”'’·›‹<>=+*|/\\]+/;

/** Ellipses at the ends of a token: "relais…" is the word "relais". */
const EDGE_ELLIPSES = /^…+|…+$/g;

/** Long opaque tokens (keys, ciphertexts, hexadecimal) that could hold a word between two hyphens. */
const OPAQUE_TOKEN = /[A-Za-z0-9_+/=-]{20,}/g;

/**
 * Removes the long opaque tokens of a text (keys, ciphertexts, identifiers
 * of 20 characters or more), so that a word search on what remains cannot
 * match random bytes.
 *
 * @param text - Text read on a screen or in a frame.
 * @returns The text with each opaque token replaced by a space.
 */
export function withoutOpaqueTokens(text: string): string {
  return text.replace(OPAQUE_TOKEN, ' ');
}

/**
 * Tells whether a token is a French function word written as prose writes
 * it: all lower case, or capitalised at the start of a sentence.
 *
 * @param token - One whole token, ellipses at its ends removed.
 * @returns `true` for `ou`, `Ou`, `vous`, `Vous`; `false` for `oU`, `OU` and
 *   for a token that only contains a word, such as `c-oU…hbrg`.
 */
function isFrenchWord(token: string): boolean {
  const lower = token.toLowerCase();
  if (!FRENCH_WORDS.has(lower)) {
    return false;
  }
  return token === lower || token === `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
}

/**
 * Tells whether a piece of text is French. Built so that random values shown
 * on a screen (abbreviated room or envelope identifiers, keys, ciphertexts,
 * safety numbers) can never be taken for French: they hold no accented
 * letter, the long ones are left out, and a short one is a single token that
 * equals no French word.
 *
 * @param text - Text found on a screen.
 * @returns `true` when it holds an accented French letter, or a French
 *   function word as a whole token of prose (see `isFrenchWord`), once the
 *   selector's own "Français" and the opaque tokens are left out.
 */
export function isFrench(text: string): boolean {
  const prose = withoutOpaqueTokens(text.replaceAll(FRENCH_LABEL_OF_THE_SELECTOR, ''));
  if (FRENCH_LETTERS.test(prose)) {
    return true;
  }
  return prose
    .split(WORD_SEPARATORS)
    .map((token) => token.replace(EDGE_ELLIPSES, ''))
    .some(isFrenchWord);
}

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
 * @returns The texts `isFrench` recognises, each prefixed with where it was
 *   read, without duplicates.
 */
export function frenchIn(texts: readonly FoundText[]): string[] {
  const hits = texts
    .filter(({ text }) => isFrench(text))
    .map(({ where, text }) => `[${where}] ${text}`);
  return [...new Set(hits)];
}
