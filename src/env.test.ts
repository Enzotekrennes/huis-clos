/**
 * Unit tests of the build settings of the page: the contact address the
 * build sets reaches `ENV`, and its absence leaves `ENV` without one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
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
