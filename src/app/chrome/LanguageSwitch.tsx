/**
 * The FR | EN selector of every screen: the `LanguageToggle` of the i18n
 * feature, connected to the current language and dressed as a compact
 * segmented control.
 *
 * Exposes `LanguageSwitch`. The toggle stays a group of native radios, so Tab
 * enters the group and the arrow keys change the language; only its look is
 * added here (LanguageSwitch.css). Render it once per page: two copies would
 * share the radio `name` and fight over the checked state.
 */
import { LanguageToggle, useLanguage } from '../../features/i18n/index.ts';
import { useStrings } from '../strings.ts';
import './LanguageSwitch.css';

/**
 * Renders the selector in the current language.
 *
 * @returns The dressed selector.
 */
export function LanguageSwitch() {
  const strings = useStrings();
  const { language, setLanguage } = useLanguage();
  return (
    <div className="language-switch">
      <LanguageToggle value={language} onChange={setLanguage} strings={strings.language} />
    </div>
  );
}
