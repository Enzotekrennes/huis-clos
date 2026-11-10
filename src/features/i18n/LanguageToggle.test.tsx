/**
 * Component tests of the language selector: its accessible names, the option
 * it reports, and its use from the keyboard.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Language } from './language.ts';
import { LanguageToggle } from './LanguageToggle.tsx';
import type { LanguageToggleStrings } from './LanguageToggle.tsx';

/** Texts of the selector used throughout these tests. */
const STRINGS: LanguageToggleStrings = {
  legend: 'Langue de l’interface',
  codes: { fr: 'FR', en: 'EN' },
  names: { fr: 'Français', en: 'English' },
};

/**
 * Renders the selector with a spy as its change handler.
 *
 * @param value - Language shown as selected.
 * @returns The spy called with each language picked.
 */
function renderToggle(value: Language) {
  const onChange = vi.fn<(language: Language) => void>();
  render(<LanguageToggle value={value} onChange={onChange} strings={STRINGS} />);
  return onChange;
}

describe('LanguageToggle', () => {
  it('is a named group of one radio per language, the current one checked', () => {
    renderToggle('fr');

    expect(screen.getByRole('group', { name: 'Langue de l’interface' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Français' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'English' })).not.toBeChecked();
  });

  it('marks each language name with its own lang and shows its short code', () => {
    renderToggle('fr');

    expect(screen.getByRole('radio', { name: 'Français' })).toHaveAttribute('lang', 'fr');
    expect(screen.getByRole('radio', { name: 'English' })).toHaveAttribute('lang', 'en');
    expect(screen.getByText('FR')).toBeInTheDocument();
    expect(screen.getByText('EN')).toBeInTheDocument();
  });

  it('reports the language picked', () => {
    const onChange = renderToggle('fr');

    fireEvent.click(screen.getByRole('radio', { name: 'English' }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith('en');
  });

  it('is reachable from the keyboard: native radios of one group, none out of the tab order', () => {
    renderToggle('en');

    const radios = screen.getAllByRole<HTMLInputElement>('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio.tagName).toBe('INPUT');
      expect(radio.type).toBe('radio');
      expect(radio.name).toBe(radios[0]?.name);
      expect(radio).toBeEnabled();
      expect(radio).not.toHaveAttribute('tabindex');
    }
    const checked = screen.getByRole('radio', { name: 'English' });
    checked.focus();
    expect(checked).toHaveFocus();
  });
});
