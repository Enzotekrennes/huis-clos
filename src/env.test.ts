/**
 * Unit tests of the build settings: the contact address is optional, and a
 * value that is set must be an `https:` or `mailto:` address.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseContactUrl } from './env.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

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

describe('ENV', () => {
  it('has no contact when the build sets none', async () => {
    vi.stubEnv('VITE_CONTACT_URL', '');
    // A fresh module, so it reads the setting stubbed above.
    vi.resetModules();
    const { ENV } = await import('./env.ts');
    expect(ENV.contactUrl).toBeNull();
  });

  it('carries the contact address the build sets', async () => {
    vi.stubEnv('VITE_CONTACT_URL', 'mailto:contact@example.org');
    // A fresh module, so it reads the setting stubbed above.
    vi.resetModules();
    const { ENV } = await import('./env.ts');
    expect(ENV.contactUrl).toBe('mailto:contact@example.org');
  });
});
