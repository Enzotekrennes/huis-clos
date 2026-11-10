/**
 * Root component of the app. Loads the design tokens, holds the interface
 * language in a `LanguageProvider` and shows the frame common to every
 * screen: project name, educational warning and language selector, all read
 * from the dictionaries. Screens and routes are added on top of it.
 */
import '../styles/tokens.css';

import { LanguageProvider, LanguageToggle, useLanguage } from '../features/i18n/index.ts';
import { useStrings } from './strings.ts';

/**
 * Root of the React tree.
 *
 * @returns The app frame inside the language provider.
 */
export function App() {
  return (
    <LanguageProvider>
      <AppFrame />
    </LanguageProvider>
  );
}

/**
 * Renders the frame in the current interface language.
 *
 * @returns A header with the language selector, then the main landmark with
 *   the project name as its level-one heading and the educational warning.
 */
function AppFrame() {
  const strings = useStrings();
  const { language, setLanguage } = useLanguage();

  return (
    <>
      <header>
        <LanguageToggle value={language} onChange={setLanguage} strings={strings.language} />
      </header>
      <main>
        <h1>{strings.app.name}</h1>
        <p>{strings.disclaimer.text}</p>
      </main>
    </>
  );
}
