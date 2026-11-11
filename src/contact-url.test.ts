/**
 * Unit tests of the contact address rule: optional for the page and the
 * build, required for a deployment, and an https: or mailto: address
 * whenever it is set.
 */
import { describe, expect, it } from 'vitest';

import { parseContactUrl, requireContactUrl } from './contact-url.ts';

describe('parseContactUrl', () => {
  it.each([undefined, '', '   '])('reads %j as no contact', (raw) => {
    expect(parseContactUrl(raw)).toBeNull();
  });

  it.each([
    ['https://example.org/contact', 'https://example.org/contact'],
    ['mailto:contact@example.org', 'mailto:contact@example.org'],
    ['  https://example.org/  ', 'https://example.org/'],
  ])('accepts %j', (raw, expected) => {
    expect(parseContactUrl(raw)).toBe(expected);
  });

  it.each([
    'http://example.org/contact',
    'javascript:alert(1)',
    'ftp://example.org',
    'contact@example.org',
    'example.org/contact',
    'mailto:',
    'https://',
  ])('refuses %j with an error that names the setting', (raw) => {
    expect(() => parseContactUrl(raw)).toThrow(/^VITE_CONTACT_URL must be an https: or mailto:/);
  });

  it('refuses a value that is not text', () => {
    expect(() => parseContactUrl(42)).toThrow(/^VITE_CONTACT_URL/);
  });
});

describe('requireContactUrl', () => {
  it('returns a valid address', () => {
    expect(requireContactUrl(' mailto:contact@example.org ')).toBe('mailto:contact@example.org');
  });

  it.each([undefined, '', '  '])('refuses %j: a deployment needs a contact', (raw) => {
    expect(() => requireContactUrl(raw)).toThrow(/^VITE_CONTACT_URL is not set/);
  });

  it('refuses an invalid address as the build does', () => {
    expect(() => requireContactUrl('http://example.org')).toThrow(
      /^VITE_CONTACT_URL must be an https: or mailto:/,
    );
  });
});
