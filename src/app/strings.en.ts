/**
 * Every text shown by the interface, in English, grouped by the same
 * sections as the French dictionary.
 *
 * Exposes `STRINGS_EN`, typed as `AppStrings` so the compiler rejects a
 * missing or extra key against the French dictionary (`strings.fr.ts`).
 * Written as natural English rather than a word-for-word copy of the French.
 */
import type { LanguageToggleStrings } from '../features/i18n/index.ts';
import type { AppStrings } from './strings.fr.ts';

/** Texts of the language selector. */
const LANGUAGE: LanguageToggleStrings = {
  legend: 'Interface language',
  codes: { fr: 'FR', en: 'EN' },
  names: { fr: 'Français', en: 'English' },
};

/** The English dictionary. */
export const STRINGS_EN: AppStrings = {
  app: {
    name: 'Huis clos',
  },

  disclaimer: {
    text: 'Educational project, not audited: do not use it for sensitive conversations.',
  },

  language: LANGUAGE,
};
