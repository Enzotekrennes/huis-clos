/**
 * Component tests of the bilingual interface (scenario F7): French on a first
 * visit whatever the browser language, the FR | EN selector, the persistence
 * of an explicit choice, the tolerance to an invalid or unreachable storage,
 * and the `lang` attribute of `<html>`.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TAB_IDENTITY_STORAGE_KEY } from '../features/keystore/index.ts';
import { LANGUAGE_STORAGE_KEY, LanguageProvider } from '../features/i18n/index.ts';
import { App } from './App.tsx';
import { RoomScreen } from './room/RoomScreen.tsx';
import { fakeEngineFactory } from './room/test-support.ts';

/** The long warning of the home page in French, as the dictionary writes it. */
const DISCLAIMER_FR =
  'Le protocole suit le modèle de Signal (X3DH et Double Ratchet) avec des primitives reconnues, mais personne n’en a fait l’audit. Ne l’utilisez pas pour des échanges sensibles.';

/** The long warning of the home page in English. */
const DISCLAIMER_EN =
  'The protocol follows the Signal model (X3DH and Double Ratchet) with well-known primitives, but nobody has audited it. Do not use it for sensitive conversations.';

/** The one-line warning strip of the room screens in French, no-break space included. */
const STRIP_FR = 'Projet pédagogique, non audité : ne l’utilisez pas pour des échanges sensibles.';

/** The one-line warning strip of the room screens in English. */
const STRIP_EN = 'Educational project, not audited: do not use it for sensitive conversations.';

/** A valid room identifier. */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/**
 * Sets the browser language seen by the app.
 *
 * @param languages - `navigator.languages`, most preferred first; the first
 *   one is also `navigator.language`.
 */
function browserLanguages(...languages: string[]): void {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(languages[0] ?? '');
}

/**
 * Finds a text exactly as written, no-break spaces included.
 *
 * @param text - The expected text.
 * @returns The element showing it.
 * @throws {Error} When no element shows exactly this text.
 */
function getExactText(text: string): HTMLElement {
  return screen.getByText(text, { normalizer: (content) => content });
}

/**
 * Picks a language in the selector.
 *
 * @param name - Name of the language as announced ("Français", "English").
 */
function pickLanguage(name: 'Français' | 'English'): void {
  fireEvent.click(screen.getByRole('radio', { name }));
}

/**
 * Every key and value of `localStorage`.
 *
 * @returns The stored entries as a plain object.
 */
function storedEntries(): Record<string, string | null> {
  return Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, index) => {
      const key = localStorage.key(index) ?? '';
      return [key, localStorage.getItem(key)];
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.lang = 'fr';
});

describe('language on first load', () => {
  it('is French even when the browser asks for English', () => {
    browserLanguages('en-US', 'en');
    // Emptied so that the assertion below proves the provider sets the attribute.
    document.documentElement.lang = '';
    render(<App />);

    expect(navigator.language).toBe('en-US');
    expect(getExactText(DISCLAIMER_FR)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Français' })).toBeChecked();
    expect(document.documentElement.lang).toBe('fr');
  });

  it('writes nothing to storage until the visitor picks a language', () => {
    browserLanguages('en-US');
    render(<App />);

    expect(localStorage).toHaveLength(0);
  });

  it('follows a stored English choice', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    render(<App />);

    expect(getExactText(DISCLAIMER_EN)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
  });

  it.each([['de'], ['EN'], ['en-US'], ['']])('ignores the invalid stored value %j', (value) => {
    browserLanguages('en-US');
    localStorage.setItem(LANGUAGE_STORAGE_KEY, value);
    render(<App />);

    expect(getExactText(DISCLAIMER_FR)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('fr');
  });
});

describe('language switch', () => {
  it('is a labelled group of two languages', () => {
    render(<App />);

    expect(screen.getByRole('group', { name: 'Langue de l’interface' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio', { name: /^(Français|English)$/ })).toHaveLength(2);
  });

  it('translates the screen, sets <html lang> and saves the code only', () => {
    render(<App />);

    pickLanguage('English');

    expect(getExactText(DISCLAIMER_EN)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Interface language' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
    expect(document.documentElement.lang).toBe('en');
    expect(storedEntries()).toEqual({ [LANGUAGE_STORAGE_KEY]: 'en' });

    pickLanguage('Français');

    expect(getExactText(DISCLAIMER_FR)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('fr');
    expect(storedEntries()).toEqual({ [LANGUAGE_STORAGE_KEY]: 'fr' });
  });

  it('keeps the English choice after the app is mounted again', () => {
    const first = render(<App />);
    pickLanguage('English');
    first.unmount();
    document.documentElement.lang = 'fr';

    render(<App />);

    expect(getExactText(DISCLAIMER_EN)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
    expect(document.documentElement.lang).toBe('en');
  });

  it('can be operated from the keyboard', () => {
    render(<App />);
    const french = screen.getByRole('radio', { name: 'Français' });
    const english = screen.getByRole('radio', { name: 'English' });

    french.focus();
    expect(french).toHaveFocus();
    // jsdom does not move a radio selection on arrow keys; a browser turns
    // the arrow key into this focus + click on the next radio of the group.
    english.focus();
    fireEvent.click(english);

    expect(english).toHaveFocus();
    expect(english).toBeChecked();
    expect(document.documentElement.lang).toBe('en');
  });
});

describe('unavailable storage', () => {
  it('shows French when reading window.localStorage throws', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    render(<App />);

    expect(getExactText(DISCLAIMER_FR)).toBeInTheDocument();
  });

  it('shows French when every read of the storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    render(<App />);

    expect(getExactText(DISCLAIMER_FR)).toBeInTheDocument();
  });

  it('still switches language for the visit when the choice cannot be saved', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota', 'QuotaExceededError');
    });
    render(<App />);

    pickLanguage('English');

    expect(getExactText(DISCLAIMER_EN)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('warning in the conversation screen', () => {
  /**
   * Renders the conversation of a tab that already chose Alice.
   */
  function renderConversation(): void {
    const stored = JSON.stringify({ roomId: ROOM_ID, pseudo: 'Alice' });
    render(
      <LanguageProvider>
        <RoomScreen
          roomId={ROOM_ID}
          roomCreated={false}
          engineFactory={fakeEngineFactory().factory}
          tabStorage={{
            getItem: (key) => (key === TAB_IDENTITY_STORAGE_KEY ? stored : null),
            setItem: () => undefined,
            removeItem: () => undefined,
          }}
        />
      </LanguageProvider>,
    );
  }

  it('shows the full sentence in French, no-break space included', () => {
    renderConversation();
    expect(getExactText(STRIP_FR)).toBeInTheDocument();
  });

  it('shows the full sentence in English', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    renderConversation();
    expect(getExactText(STRIP_EN)).toBeInTheDocument();
  });
});
