/**
 * Browser entry point: mounts the React app into `#root` of `index.html`.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App.tsx';

/** Id of the mount node declared in `index.html`. */
const ROOT_ELEMENT_ID = 'root';

const rootElement = document.getElementById(ROOT_ELEMENT_ID);
if (!rootElement) {
  throw new Error(`Cannot start Huis clos: no element with id "${ROOT_ELEMENT_ID}" in index.html.`);
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
