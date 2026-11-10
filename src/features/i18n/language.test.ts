/**
 * Unit tests of the interface languages: the default of a first visit and
 * the guard that validates a language code.
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_LANGUAGE, isLanguage, LANGUAGES } from './language.ts';

describe('DEFAULT_LANGUAGE', () => {
  it('is French, one of the interface languages', () => {
    expect(DEFAULT_LANGUAGE).toBe('fr');
    expect(LANGUAGES).toContain(DEFAULT_LANGUAGE);
  });
});

describe('isLanguage', () => {
  it('accepts exactly the two interface languages', () => {
    expect(isLanguage('fr')).toBe(true);
    expect(isLanguage('en')).toBe(true);
  });

  it.each([['FR'], ['en-US'], ['de'], [''], [null], [undefined], [1]])('rejects %j', (value) => {
    expect(isLanguage(value)).toBe(false);
  });
});
