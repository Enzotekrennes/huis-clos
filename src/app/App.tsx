/**
 * Root component of the app. For now it only loads the design tokens and
 * shows the project name: screens and routes are added on top of it.
 */
import '../styles/tokens.css';

/** Name of the project, shown as the page heading. */
const PROJECT_NAME = 'Huis clos';

/**
 * Root of the React tree.
 *
 * @returns The main landmark with the project name as its level-one heading.
 */
export function App() {
  return (
    <main>
      <h1>{PROJECT_NAME}</h1>
    </main>
  );
}
