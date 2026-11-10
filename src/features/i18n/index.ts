/**
 * Public API of the i18n feature: the interface languages, the persistence
 * of the visitor's choice, the provider and hook that hold the current
 * language, and the language selector. The dictionaries themselves live with
 * the app (`src/app/strings.*.ts`).
 *
 * Two languages only, French and English. A first visit is always in French;
 * the only value stored is the language the visitor chose, in `localStorage`.
 *
 * @packageDocumentation
 */
export { DEFAULT_LANGUAGE, isLanguage, LANGUAGES } from './language.ts';
export type { Language } from './language.ts';
export { LanguageProvider, useLanguage } from './LanguageProvider.tsx';
export type { LanguageProviderProps, LanguageState } from './LanguageProvider.tsx';
export { LanguageToggle } from './LanguageToggle.tsx';
export type { LanguageToggleProps, LanguageToggleStrings } from './LanguageToggle.tsx';
export {
  initialLanguage,
  LANGUAGE_STORAGE_KEY,
  readStoredLanguage,
  storeLanguage,
} from './storage.ts';
export type { LanguageStorage } from './storage.ts';
