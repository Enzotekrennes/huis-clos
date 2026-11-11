/**
 * Security headers of the built app, read from outside as a browser gets
 * them: on the page (home, a room address, the Chat Control page), on a
 * static file, on the Worker's answers and on its refusals. Then the app is
 * played under that policy: home page, room creation, two tabs exchanging a
 * message over the room WebSocket, the fonts, without an error in the console
 * and without a violation of the Content Security Policy other than the one
 * documented below (`KNOWN_EVAL_PROBE`).
 *
 * The page gets its headers from `public/_headers`, which only the built app
 * serves: this is the one place where that file is checked for real.
 */
import type { APIResponse, Page } from '@playwright/test';

import { SECURITY_HEADERS } from '../src/shared/security-headers.ts';
import {
  createRoom,
  enterRoom,
  expect,
  joinRoom,
  messageTexts,
  sendMessage,
  test,
} from './support/room.ts';

/** A well-formed room identifier that no test room uses. */
const UNUSED_ROOM = 'c2VjdXJpdHloZWFkZXJzMQ';

/** Interface fonts the page must have loaded, with a weight each is shipped in. */
const INTERFACE_FONTS = [
  '400 1rem "Atkinson Hyperlegible Next"',
  '400 1rem "Atkinson Hyperlegible Mono"',
];

/**
 * The one violation the app is known to report, once per page load. When its
 * first object schema is built, the validation library (Zod) tries
 * `Function('')` to learn whether it may compile its parsers; the policy
 * refuses, the library catches the refusal and validates without compiling.
 * Nothing is loosened and nothing is written to the console, but the browser
 * still reports the attempt as a violation of `script-src`.
 *
 * It goes away when the app calls `z.config({ jitless: true })` before any
 * schema is built, which makes the library skip the attempt. This constant,
 * and the filter that uses it, must then be removed.
 */
const KNOWN_EVAL_PROBE = 'script-src eval';

/**
 * Reads the security headers a response carries.
 *
 * @param response - Response to inspect.
 * @returns The value of each header of `SECURITY_HEADERS`, by name;
 *   `undefined` for a header the response lacks.
 */
function securityHeadersOf(response: APIResponse): Record<string, string | undefined> {
  const headers = response.headers();
  return Object.fromEntries(
    Object.keys(SECURITY_HEADERS).map((name) => [name, headers[name.toLowerCase()]]),
  );
}

declare global {
  interface Window {
    /** Hands a policy violation of the page to the spec (see `recordProblems`). */
    reportPolicyViolation?: (violation: string) => void;
  }
}

/** What went wrong in a tab while it ran under the policy. */
interface PageProblems {
  /** Violations of the Content Security Policy, as `directive blocked-uri`. */
  readonly violations: string[];
  /** Errors written to the console, and uncaught exceptions. */
  readonly errors: string[];
}

/**
 * Starts recording the policy violations and the console errors of a tab.
 *
 * @param page - Tab to observe; call before it loads the app.
 * @returns A record that fills while the tab runs.
 */
async function recordProblems(page: Page): Promise<PageProblems> {
  const problems: PageProblems = { violations: [], errors: [] };
  await page.exposeFunction('reportPolicyViolation', (violation: string) => {
    problems.violations.push(violation);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      window.reportPolicyViolation?.(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => {
    problems.errors.push(error.message);
  });
  return problems;
}

test.describe('security headers of the responses', () => {
  for (const path of [
    '/',
    `/r/${UNUSED_ROOM}`,
    '/pourquoi-chat-control',
    '/une/adresse/inconnue',
  ]) {
    test(`the page served at ${path} carries them`, async ({ request }) => {
      const response = await request.get(path);

      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('text/html');
      expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
    });
  }

  test('a static file carries them, with the type it is used as', async ({ page, request }) => {
    await page.goto('/');
    const script = await page.locator('script[src]').first().getAttribute('src');
    const stylesheet = await page.locator('link[rel="stylesheet"]').first().getAttribute('href');

    const scriptResponse = await request.get(script ?? '');
    const stylesheetResponse = await request.get(stylesheet ?? '');

    expect(securityHeadersOf(scriptResponse)).toEqual(SECURITY_HEADERS);
    expect(scriptResponse.headers()['content-type']).toContain('text/javascript');
    expect(securityHeadersOf(stylesheetResponse)).toEqual(SECURITY_HEADERS);
    expect(stylesheetResponse.headers()['content-type']).toContain('text/css');
  });

  test('the health check carries them', async ({ request }) => {
    const response = await request.get('/api/health');

    expect(response.status()).toBe(200);
    expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  for (const [label, path, status] of [
    ['a malformed room identifier', '/ws/not-a-room', 400],
    ['a room request that is not a WebSocket upgrade', `/ws/${UNUSED_ROOM}`, 426],
    ['an unknown API path', '/api/unknown', 404],
  ] as const) {
    test(`the refusal of ${label} carries them`, async ({ request }) => {
      const response = await request.get(path);

      expect(response.status()).toBe(status);
      expect(securityHeadersOf(response)).toEqual(SECURITY_HEADERS);
    });
  }

  test('the headers file itself is not served', async ({ request }) => {
    const response = await request.get('/_headers');

    // The address falls back to the page, like any unknown one.
    expect(response.headers()['content-type']).toContain('text/html');
    expect(await response.text()).not.toContain('Content-Security-Policy:');
  });
});

test.describe('the app under its Content Security Policy', () => {
  test('home, room, WebSocket, messages and fonts work, with no violation but the known probe', async ({
    newContext,
  }) => {
    const alice = await (await newContext()).newPage();
    const bob = await (await newContext()).newPage();
    const aliceProblems = await recordProblems(alice);
    const bobProblems = await recordProblems(bob);

    const roomId = await createRoom(alice);
    await enterRoom(alice, 'Alice');
    await joinRoom(bob, roomId, 'Bob');
    await sendMessage(alice, 'Bob', 'Bonjour sous politique stricte');
    await expect.poll(() => messageTexts(bob)).toEqual(['Bonjour sous politique stricte']);
    await sendMessage(bob, 'Alice', 'Bien reçu');
    await expect
      .poll(() => messageTexts(alice))
      .toEqual(['Bonjour sous politique stricte', 'Bien reçu']);

    for (const page of [alice, bob]) {
      const fonts = await page.evaluate(async (families) => {
        await document.fonts.ready;
        return families.map((family) => document.fonts.check(family));
      }, INTERFACE_FONTS);
      expect(fonts).toEqual(INTERFACE_FONTS.map(() => true));
      // The built page holds no inline script and no inline style.
      expect(await page.locator('script:not([src])').count()).toBe(0);
      expect(await page.locator('style').count()).toBe(0);
      expect(await page.locator('[style]').count()).toBe(0);
    }
    for (const problems of [aliceProblems, bobProblems]) {
      expect(problems.errors).toEqual([]);
      expect(problems.violations.filter((violation) => violation !== KNOWN_EVAL_PROBE)).toEqual([]);
    }
  });

  test('the policy does refuse an inline script and an inline style', async ({ page }) => {
    const problems = await recordProblems(page);
    await page.goto('/');

    // Added through the DOM, as an injected markup would be.
    const outcome = await page.evaluate(() => {
      const script = document.createElement('script');
      script.textContent = 'window.inlineScriptRan = true;';
      document.head.append(script);
      const style = document.createElement('style');
      style.textContent = 'body { outline: 3px solid rgb(255, 0, 0); }';
      document.head.append(style);
      return {
        scriptRan: 'inlineScriptRan' in window,
        outline: getComputedStyle(document.body).outlineColor,
      };
    });

    expect(outcome.scriptRan).toBe(false);
    expect(outcome.outline).not.toBe('rgb(255, 0, 0)');
    await expect
      .poll(() => problems.violations.map((violation) => violation.split(' ')[0]))
      .toEqual(expect.arrayContaining(['script-src-elem', 'style-src-elem']));
  });
});
