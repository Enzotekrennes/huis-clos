/**
 * The FR | EN selector: a group of two native radio buttons.
 *
 * Exposes `LanguageToggle`, its props and `LanguageToggleStrings`. Controlled:
 * the caller owns the language (see `LanguageProvider`). Each option shows
 * its short code and is announced by the language's own name, marked with
 * its `lang` so screen readers pronounce "Français" and "English" correctly
 * whatever the interface language. Carries no styling of its own.
 */
import { LANGUAGES } from './language.ts';
import type { Language } from './language.ts';

/** Texts of the selector, in the interface language. */
export interface LanguageToggleStrings {
  /** Accessible name of the group ("Langue de l’interface"). */
  readonly legend: string;
  /** Short code drawn on each option ("FR", "EN"). */
  readonly codes: Readonly<Record<Language, string>>;
  /** Name of each language in that language ("Français", "English"), read by screen readers. */
  readonly names: Readonly<Record<Language, string>>;
}

/** Props of `LanguageToggle`. */
export interface LanguageToggleProps {
  /** Language shown. */
  readonly value: Language;
  /** Called with the language the visitor selects. */
  readonly onChange: (language: Language) => void;
  /** Interface texts. */
  readonly strings: LanguageToggleStrings;
}

/** `name` shared by the radios; unique in the page. */
const RADIO_NAME = 'interface-language';

/**
 * Renders the selector: a legend, then one radio button per language. Native
 * radios give the keyboard behaviour for free (Tab enters the group, arrow
 * keys move the selection).
 *
 * @returns The `<fieldset>` element.
 */
export function LanguageToggle({ value, onChange, strings }: LanguageToggleProps) {
  return (
    <fieldset>
      <legend>{strings.legend}</legend>
      {LANGUAGES.map((language) => (
        <label key={language}>
          <input
            type="radio"
            name={RADIO_NAME}
            value={language}
            checked={language === value}
            aria-label={strings.names[language]}
            lang={language}
            onChange={() => {
              onChange(language);
            }}
          />
          <span aria-hidden="true">{strings.codes[language]}</span>
        </label>
      ))}
    </fieldset>
  );
}
