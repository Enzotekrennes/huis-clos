/**
 * The Chat Control page (F8): its own address without any room, the diagram
 * that shows where the clear text is and where client-side scanning would
 * fit, a source and the checking date for the dated or legal statements,
 * external links without referrer, and text and diagram in both languages.
 */
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { CHAT_CONTROL_CONTENT, SOURCES } from '../../features/chat-control/index.ts';
import { LANGUAGE_STORAGE_KEY } from '../../features/i18n/index.ts';
import { App } from '../App.tsx';
import { STRINGS_EN } from '../strings.en.ts';
import { STRINGS_FR } from '../strings.fr.ts';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/pourquoi-chat-control');
});

describe.each([
  ['fr', STRINGS_FR, CHAT_CONTROL_CONTENT.fr],
  ['en', STRINGS_EN, CHAT_CONTROL_CONTENT.en],
] as const)('Chat Control page (%s)', (language, strings, content) => {
  beforeEach(() => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  });

  it('opens at its own address, without a room, with the warning strip and the checking date', () => {
    render(<App />);
    expect(
      screen.getByRole('heading', { level: 1, name: strings.chatControl.title }),
    ).toBeInTheDocument();
    expect(document.title).toBe(strings.documentTitle.chatControl);
    expect(document.body.textContent).toContain(strings.disclaimer.short);
    const checked = document.querySelector('time[datetime="2026-11-11"]');
    expect(checked).toHaveTextContent(content.checked);
    expect(document.body.textContent).toContain(content.evolving);
    // Back to the demo, at the top and at the bottom.
    expect(screen.getAllByRole('link', { name: content.back }).length).toBeGreaterThanOrEqual(2);
  });

  it('marks the language of each source title that is not the page language, and only those', () => {
    render(<App />);
    const titles = Array.from(document.querySelectorAll('.cc-sources__list > li cite'));
    expect(titles).toHaveLength(Object.keys(SOURCES).length);
    for (const [index, cite] of titles.entries()) {
      const source = Object.values(SOURCES)[index];
      if (source === undefined) {
        throw new Error('A title has no source.');
      }
      expect(cite).toHaveTextContent(source.title);
      // The language a reader hears: the closest `lang`, the page's by default.
      expect(cite.closest('[lang]')?.getAttribute('lang') ?? language).toBe(source.titleLanguage);
      expect(cite.hasAttribute('lang')).toBe(source.titleLanguage !== language);
      const lead = 'titleLead' in source ? source.titleLead : undefined;
      const marked = cite.querySelector('span[lang]');
      if (lead === undefined) {
        expect(marked).toBeNull();
      } else {
        expect(marked).toHaveTextContent(lead.text);
        expect(marked).toHaveAttribute('lang', lead.language);
      }
    }
    // A German title is marked on both pages; the French ones on the English page only.
    expect(document.querySelectorAll('cite[lang="de"]')).toHaveLength(1);
    expect(document.querySelectorAll('cite[lang="fr"]')).toHaveLength(language === 'fr' ? 0 : 4);
  });

  it('draws where the clear text is and where client-side scanning would fit, in real text', () => {
    render(<App />);
    const drawings = screen.getAllByRole('img', { name: content.diagram.title });
    // Horizontal and vertical layouts; CSS shows one of them.
    expect(drawings).toHaveLength(2);
    for (const drawing of drawings) {
      expect(drawing).toHaveAccessibleDescription(content.diagram.summary);
      const text = drawing.textContent;
      expect(text).toContain(content.diagram.plaintext);
      expect(text).toContain(content.diagram.scanBefore.join(''));
      expect(text).toContain(content.diagram.relay.nothing.join(''));
      expect(drawing.querySelector('.pd__node--scan')).not.toBeNull();
      // No inline style: a strict content security policy forbids it.
      expect(drawing.querySelector('[style]')).toBeNull();
    }
    expect(document.body.textContent).toContain(content.diagram.longDescription);
  });

  it('calls a listed source for every dated or legal statement, and opens sources without referrer', () => {
    render(<App />);
    const article = screen.getByRole('article');
    const calls = within(article).getAllByRole('link', { name: /^source \d+$/ });
    expect(calls.length).toBeGreaterThan(20);
    for (const call of calls) {
      const target = call.getAttribute('href') ?? '';
      expect(document.querySelector(target)).not.toBeNull();
    }
    const listed = article.querySelectorAll('.cc-sources__list > li');
    expect(listed).toHaveLength(Object.keys(SOURCES).length);
    for (const link of article.querySelectorAll('.cc-sources__list a')) {
      expect(link).toHaveAttribute('rel', 'noreferrer noopener');
      expect(link).toHaveAttribute('target', '_blank');
    }
    // Every paragraph that gives a year gives a source with it.
    for (const paragraph of article.querySelectorAll(
      '.cc-article__section p:not(.cc-position__who), .cc-list li',
    )) {
      if (/\b20\d\d\b/.test(paragraph.textContent)) {
        expect(paragraph.querySelector('.cc-call')).not.toBeNull();
      }
    }
  });
});

describe('links to the page', () => {
  it('are on the home page and carry the page title', () => {
    window.history.replaceState(null, '', '/');
    render(<App />);
    expect(
      screen.getAllByRole('link', { name: STRINGS_FR.chatControl.link }).length,
    ).toBeGreaterThan(0);
  });
});
