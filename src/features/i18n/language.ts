/**
 * The interface languages and the one a first visit starts in.
 *
 * Exposes `Language`, `LANGUAGES`, `DEFAULT_LANGUAGE` and `isLanguage`. Pure:
 * reads nothing from the browser. The browser's own language is deliberately
 * ignored: a first visit is always in French, and only an explicit choice of
 * the visitor (kept by `storage.ts`) switches to English.
 */

/** Languages the interface is written in, as BCP 47 primary subtags. */
export const LANGUAGES = ['fr', 'en'] as const;

/** An interface language. */
export type Language = (typeof LANGUAGES)[number];

/**
 * Language of a first visit, whatever the browser asks for: the demo extends
 * a French-speaking video, so French is its reference language.
 */
export const DEFAULT_LANGUAGE: Language = 'fr';

/**
 * Tells whether a value is one of the interface languages.
 *
 * @param value - Anything, typically a value read back from storage.
 * @returns True for exactly `'fr'` or `'en'`.
 */
export function isLanguage(value: unknown): value is Language {
  return LANGUAGES.some((language) => language === value);
}
