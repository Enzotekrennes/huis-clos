/**
 * The "Data and privacy" page: its own address without any room, the link
 * from the home page, the sections in order in both languages, external
 * links that open a new tab without referrer, and the contact line, present
 * only when the build sets a contact address.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { LANGUAGE_STORAGE_KEY, LanguageProvider } from '../../features/i18n/index.ts';
import { App } from '../App.tsx';
import { PRIVACY_PATH } from '../routing/routes.ts';
import { STRINGS_EN } from '../strings.en.ts';
import { STRINGS_FR } from '../strings.fr.ts';
import { contactText, PrivacyPage } from './PrivacyPage.tsx';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', PRIVACY_PATH);
});

describe.each([
  ['fr', STRINGS_FR],
  ['en', STRINGS_EN],
] as const)('Data and privacy page (%s)', (language, strings) => {
  const text = strings.privacy;

  beforeEach(() => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  });

  it('opens at its own address, without a room, with the warning and its sections in order', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: text.title })).toBeInTheDocument();
    expect(document.title).toBe(strings.documentTitle.privacy);
    expect(screen.getByRole('article', { name: text.title })).toBeInTheDocument();
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toEqual([
      text.controller.title,
      text.relay.title,
      text.browser.title,
      text.host.title,
      text.absent.title,
      text.purpose.title,
      text.rights.title,
    ]);
    // The full warning is part of the notice, at every width.
    const main = screen.getByRole('main');
    expect(main.textContent).toContain(strings.disclaimer.text);
    expect(main.textContent).toContain('Enzo Monnier');
    expect(
      within(main)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(text.relay.items);
    // Back to the demo, under the lead and at the end.
    expect(within(main).getAllByRole('link', { name: text.back })).toHaveLength(2);
  });

  it('opens every external link in a new tab, without referrer, and says so in its name', () => {
    render(<App />);
    const external = Array.from(
      screen.getByRole('main').querySelectorAll<HTMLAnchorElement>('a[href^="https:"]'),
    );
    // Addresses checked by hand; the CNIL has no stable English complaint page, so the English
    // page links to the English home of its site.
    expect(external.map((link) => link.getAttribute('href'))).toEqual([
      'https://www.cloudflare.com/privacypolicy/',
      language === 'fr' ? 'https://www.cnil.fr/fr/plaintes' : 'https://www.cnil.fr/en',
    ]);
    for (const link of external) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer noopener');
      expect(link).toHaveAccessibleName(new RegExp(`${escapeRegExp(text.opensNewTab)}$`));
    }
  });

  it('leaves the contact line out when the build sets no contact address', () => {
    render(
      <LanguageProvider>
        <PrivacyPage contactUrl={null} />
      </LanguageProvider>,
    );
    const main = screen.getByRole('main');
    expect(main.textContent).not.toContain(text.rights.contactLabel);
    expect(main.textContent).not.toContain(text.rights.contactIntro);
    expect(main.querySelector('a[href^="mailto:"]')).toBeNull();
    // The rest of the rights section is still there.
    expect(main.textContent).toContain(text.rights.title);
    expect(within(main).getByRole('link', { name: /^CNIL/ })).toBeInTheDocument();
  });

  it('shows an email contact as its address, in the same tab', () => {
    render(
      <LanguageProvider>
        <PrivacyPage contactUrl="mailto:contact@example.org" />
      </LanguageProvider>,
    );
    const main = screen.getByRole('main');
    expect(main.textContent).toContain(text.rights.contactIntro);
    const link = within(main).getByRole('link', { name: 'contact@example.org' });
    expect(link).toHaveAttribute('href', 'mailto:contact@example.org');
    expect(link).not.toHaveAttribute('target');
    expect(link.closest('p')?.textContent).toBe(`${text.rights.contactLabel} contact@example.org`);
  });

  it('shows a web contact as its host and path, in a new tab without referrer', () => {
    render(
      <LanguageProvider>
        <PrivacyPage contactUrl="https://example.org/contact/" />
      </LanguageProvider>,
    );
    const link = within(screen.getByRole('main')).getByRole('link', {
      // jsdom drops the space before the hidden hint; a browser keeps it (checked end to end).
      name: new RegExp(
        `^${escapeRegExp('example.org/contact')} ?${escapeRegExp(text.opensNewTab)}$`,
      ),
    });
    expect(link).toHaveAttribute('href', 'https://example.org/contact/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer noopener');
  });
});

describe('links to the page', () => {
  it('the footer of the home page leads to it, without reloading', () => {
    window.history.replaceState(null, '', '/');
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: STRINGS_FR.privacy.link }));
    expect(window.location.pathname).toBe(PRIVACY_PATH);
    expect(
      screen.getByRole('heading', { level: 1, name: STRINGS_FR.privacy.title }),
    ).toBeInTheDocument();
  });

  it('the home page still says there is no tracker and no account', () => {
    window.history.replaceState(null, '', '/');
    render(<App />);
    expect(screen.getByRole('contentinfo').textContent).toContain(STRINGS_FR.home.footer.privacy);
  });
});

describe('contactText', () => {
  it.each([
    ['mailto:contact@example.org', 'contact@example.org'],
    ['mailto:pr%C3%A9nom@example.org', 'prénom@example.org'],
    // A malformed escape is shown as written instead of breaking the page.
    ['mailto:a%E0%A4%A@example.org', 'a%E0%A4%A@example.org'],
    ['https://example.org/', 'example.org'],
    ['https://example.org/contact/', 'example.org/contact'],
    ['https://example.org/form?lang=fr', 'example.org/form?lang=fr'],
  ])('writes %j as %j', (url, expected) => {
    expect(contactText(url)).toBe(expected);
  });
});

/**
 * Escapes a text for use inside a regular expression.
 *
 * @param value - Literal text.
 * @returns The text with every special character escaped.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
