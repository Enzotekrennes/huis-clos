/**
 * Tests of the validation library's configuration: once the module is
 * loaded, building and using an object schema no longer tries
 * `new Function`, which a strict Content Security Policy reports as a
 * violation. A control shows that the library does try without it, so the
 * first test cannot pass by accident.
 */
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Loads a fresh copy of the validation library, builds an object schema and
 * parses with it, while watching the `Function` constructor.
 *
 * @param jitless - Value of the library's `jitless` setting when the schema
 *   is built: `'configured'` loads `zod-config.ts` first, `false` turns the
 *   setting off.
 * @returns How many times `Function` was called, and what the schema parsed.
 */
async function buildAndParse(jitless: 'configured' | false): Promise<{
  functionCalls: number;
  parsed: unknown;
}> {
  // A fresh copy: the library decides once, when the first schema is built.
  vi.resetModules();
  if (jitless === 'configured') {
    await import('./zod-config.ts');
  }
  const { z } = await import('zod');
  if (jitless === false) {
    z.config({ jitless: false });
  }
  const probe = vi.spyOn(globalThis, 'Function');
  const parsed = z.object({ pseudo: z.string() }).parse({ pseudo: 'alice' });
  return { functionCalls: probe.mock.calls.length, parsed };
}

describe('zod-config', () => {
  it('turns the compilation of parsers off', async () => {
    vi.resetModules();
    await import('./zod-config.ts');
    const { z } = await import('zod');

    expect(z.config().jitless).toBe(true);
  });

  it('keeps the library from trying new Function, and validation still works', async () => {
    const outcome = await buildAndParse('configured');

    expect(outcome.functionCalls).toBe(0);
    expect(outcome.parsed).toEqual({ pseudo: 'alice' });
  });

  it('control: without it, the library does try new Function', async () => {
    const outcome = await buildAndParse(false);

    expect(outcome.functionCalls).toBeGreaterThan(0);
    expect(outcome.parsed).toEqual({ pseudo: 'alice' });
  });
});
