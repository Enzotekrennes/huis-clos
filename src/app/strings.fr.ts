/**
 * Every text shown by the interface, in French, grouped by section of the
 * app: each screen or feature adds its own section next to the existing ones.
 *
 * Exposes `STRINGS_FR` and its type `AppStrings`, the shape the English
 * dictionary (`strings.en.ts`) must satisfy key for key. Texts that depend on
 * a value are functions of that value. French typography is written here:
 * a no-break space before `: ; ! ?` and inside guillemets, a typographic
 * apostrophe.
 */
import type { LanguageToggleStrings } from '../features/i18n/index.ts';

/** No-break space: French punctuation never starts a line on its own. */
const NBSP = ' ';

/** Texts of the language selector. */
const LANGUAGE: LanguageToggleStrings = {
  legend: 'Langue de l’interface',
  codes: { fr: 'FR', en: 'EN' },
  names: { fr: 'Français', en: 'English' },
};

/** The French dictionary. */
export const STRINGS_FR = {
  /** Identity of the app. */
  app: {
    /** Project name, shown as the page heading. */
    name: 'Huis clos',
  },

  /** Educational warning, shown on every screen. */
  disclaimer: {
    /** The warning itself. */
    text: `Projet pédagogique, non audité${NBSP}: ne l’utilisez pas pour des échanges sensibles.`,
  },

  /** Language selector. */
  language: LANGUAGE,
};

/** Shape every interface dictionary must have. */
export type AppStrings = typeof STRINGS_FR;
