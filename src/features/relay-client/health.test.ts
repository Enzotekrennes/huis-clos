/**
 * Tests of the diagnosis of an unreachable relay, on simulated answers of
 * the health check: where the check goes, what each answer establishes (the
 * quota is only said on a recognised signal), and the single check with its
 * timeout. No network and no real timer is involved.
 */
import { describe, expect, it, vi } from 'vitest';

import { HEALTH_BODY_SCAN_CHARS, HEALTH_TIMEOUT_MS } from './constants.ts';
import { classifyHealthResponse, diagnoseRelayOutage, relayHealthUrl } from './health.ts';
import { ManualClock } from './testing/fake-relay.ts';
import type { RelayHealthResponse, RelayOutageDiagnosis } from './types.ts';

/** Cloudflare's daily-limit error, as served to a client that does not ask for HTML. */
const CLOUDFLARE_1027_TEXT = 'error code: 1027';

/**
 * Simulated error page of Cloudflare's daily limit, reduced to a heading
 * that states the code. The markup of the real page is not documented.
 */
const CLOUDFLARE_1027_HTML = `<!DOCTYPE html>
<html lang="en-US">
<head><title>huis-clos.example | Cloudflare</title></head>
<body>
  <div id="cf-error-details">
    <h1>
      <span class="cf-error-type" data-translate="error">Error</span>
      <span class="cf-error-code">1027</span>
    </h1>
    <p>This website has been temporarily rate limited.</p>
  </div>
</body>
</html>`;

/** The page the Worker's static assets answer any unknown path with. */
const APP_SHELL_HTML = '<!doctype html><html><head><title>Huis clos</title></head></html>';

/**
 * Builds the answer of a simulated health check.
 *
 * @param status - HTTP status.
 * @param body - Body, as text.
 * @returns The answer.
 */
function answer(status: number, body: string): RelayHealthResponse {
  return { ok: status >= 200 && status < 300, text: () => Promise.resolve(body) };
}

/** Lets the promises of a check that already has its answer run to the verdict. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
}

describe('relayHealthUrl', () => {
  it('targets /api/health over HTTPS for a wss URL', () => {
    expect(relayHealthUrl('wss://huis-clos.example/ws/AAECAwQFBgcICQoLDA0ODw')).toBe(
      'https://huis-clos.example/api/health',
    );
  });

  it('targets /api/health over HTTP for a ws URL and keeps the port', () => {
    expect(relayHealthUrl('ws://localhost:5173/ws/AAECAwQFBgcICQoLDA0ODw?x=1#y')).toBe(
      'http://localhost:5173/api/health',
    );
  });

  it('throws on a URL that is not one', () => {
    expect(() => relayHealthUrl('not a url')).toThrow(TypeError);
  });
});

describe('classifyHealthResponse', () => {
  it.each([
    ['the Worker reports the quota, with 503', 503, '{"status":"quota-exceeded"}'],
    ['the Worker reports the quota, whatever the status', 200, '{"status":"quota-exceeded"}'],
    ['Cloudflare serves error 1027 as text, with 429', 429, CLOUDFLARE_1027_TEXT],
    ['Cloudflare serves error 1027 as text, with another error status', 503, 'Error 1027'],
    ['Cloudflare serves its error page 1027', 429, CLOUDFLARE_1027_HTML],
  ])('says the quota is reached when %s', (_label, status, body) => {
    expect(classifyHealthResponse(status >= 200 && status < 300, body)).toBe('quota-exceeded');
  });

  it.each([
    ['the Worker reports the relay unavailable', 503, '{"status":"unavailable"}'],
    ['the server answers 500', 500, 'Internal Server Error'],
    ['the server answers 500 with an empty body', 500, ''],
    ['a gateway answers 502 with its own page', 502, '<html><h1>502 Bad Gateway</h1></html>'],
    ['Cloudflare serves another error as text', 429, 'error code: 1015'],
    ['Cloudflare serves a Worker exception', 500, 'error code: 1101'],
    ['Cloudflare serves another error page', 520, CLOUDFLARE_1027_HTML.replace('1027', '1102')],
    ['the page only contains the number', 503, 'Ray ID: 1027abc, request 1027'],
    ['the code is part of a longer number', 429, 'error code: 10270'],
    ['an error names another code first', 500, 'error 500 after 1027 requests'],
    ['the error 1027 text comes with a success status', 200, CLOUDFLARE_1027_TEXT],
    ['the error 1027 page comes with a success status', 200, CLOUDFLARE_1027_HTML],
    ['the app shell is served in place of the Worker', 200, APP_SHELL_HTML],
    ['the "ok" body comes with an error status', 500, '{"status":"ok"}'],
    ['the status is not one the schema knows', 503, '{"status":"degraded"}'],
    ['the JSON is a bare string', 503, '"quota-exceeded"'],
    ['the JSON has no status', 200, '{}'],
    ['the quota is only mentioned in prose', 503, 'The daily quota may be exceeded'],
  ])('says the relay is unreachable, not the quota, when %s', (_label, status, body) => {
    expect(classifyHealthResponse(status >= 200 && status < 300, body)).toBe('relay-unreachable');
  });

  it('establishes nothing when the Worker reports the relay in service', () => {
    expect(classifyHealthResponse(true, '{"status":"ok"}')).toBe('unknown');
    expect(classifyHealthResponse(true, '{"status":"ok","region":"cdg"}')).toBe('unknown');
  });

  it('only searches the beginning of a large answer for the error page', () => {
    const padding = ' '.repeat(HEALTH_BODY_SCAN_CHARS);

    expect(classifyHealthResponse(false, `${padding}${CLOUDFLARE_1027_TEXT}`)).toBe(
      'relay-unreachable',
    );
    expect(
      classifyHealthResponse(
        false,
        `${padding.slice(CLOUDFLARE_1027_TEXT.length)}error code: 1027`,
      ),
    ).toBe('quota-exceeded');
  });
});

describe('diagnoseRelayOutage', () => {
  /**
   * Starts a check on a manual clock and records its verdicts.
   *
   * @param fetchHealth - Simulated health check.
   * @returns The clock, the verdicts received, the signals handed to the
   *   check and the function that cancels it.
   */
  function start(fetchHealth: (signal: AbortSignal) => Promise<RelayHealthResponse>) {
    const clock = new ManualClock();
    const verdicts: RelayOutageDiagnosis[] = [];
    const signals: AbortSignal[] = [];
    const cancel = diagnoseRelayOutage(
      (signal) => {
        signals.push(signal);
        return fetchHealth(signal);
      },
      clock,
      (verdict) => verdicts.push(verdict),
    );
    return { clock, verdicts, signals, cancel };
  }

  it('gives the verdict of the answer, once, and never synchronously', async () => {
    const { clock, verdicts } = start(() =>
      Promise.resolve(answer(503, '{"status":"quota-exceeded"}')),
    );
    expect(verdicts).toEqual([]);

    await flush();

    expect(verdicts).toEqual(['quota-exceeded']);
    // The timeout is cancelled with the verdict.
    expect(clock.pendingTimerCount()).toBe(0);
    clock.advance(HEALTH_TIMEOUT_MS);
    expect(verdicts).toEqual(['quota-exceeded']);
  });

  it.each([
    ['the request fails', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'the body cannot be read',
      () =>
        Promise.resolve({ ok: true, text: () => Promise.reject(new Error('Connection reset')) }),
    ],
    [
      'the check throws instead of rejecting',
      () => {
        throw new Error('Invalid URL');
      },
    ],
  ])('reports the relay unreachable when %s', async (_label, fetchHealth) => {
    const { verdicts } = start(fetchHealth);

    await flush();

    expect(verdicts).toEqual(['relay-unreachable']);
  });

  it('sends a single request', async () => {
    const fetchHealth = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    const { clock } = start(fetchHealth);

    await flush();
    clock.advance(10 * HEALTH_TIMEOUT_MS);
    await flush();

    expect(fetchHealth).toHaveBeenCalledTimes(1);
  });

  it('gives up after the timeout, aborts the request and ignores a late answer', async () => {
    let respond: (response: RelayHealthResponse) => void = () => undefined;
    const { clock, verdicts, signals } = start(
      () =>
        new Promise<RelayHealthResponse>((resolve) => {
          respond = resolve;
        }),
    );
    await flush();

    clock.advance(HEALTH_TIMEOUT_MS - 1);
    expect(verdicts).toEqual([]);
    expect(signals[0]?.aborted).toBe(false);

    clock.advance(1);
    expect(verdicts).toEqual(['relay-unreachable']);
    expect(signals[0]?.aborted).toBe(true);

    respond(answer(503, '{"status":"quota-exceeded"}'));
    await flush();
    expect(verdicts).toEqual(['relay-unreachable']);
  });

  it('counts a body that never ends in the timeout', async () => {
    const { clock, verdicts } = start(() =>
      Promise.resolve({ ok: false, text: () => new Promise<string>(() => undefined) }),
    );
    await flush();

    clock.advance(HEALTH_TIMEOUT_MS);

    expect(verdicts).toEqual(['relay-unreachable']);
  });

  it('gives no verdict once cancelled, and aborts the request', async () => {
    let respond: (response: RelayHealthResponse) => void = () => undefined;
    const { clock, verdicts, signals, cancel } = start(
      () =>
        new Promise<RelayHealthResponse>((resolve) => {
          respond = resolve;
        }),
    );

    cancel();
    respond(answer(503, '{"status":"quota-exceeded"}'));
    await flush();
    clock.advance(HEALTH_TIMEOUT_MS);

    expect(verdicts).toEqual([]);
    expect(signals[0]?.aborted).toBe(true);
    expect(clock.pendingTimerCount()).toBe(0);
  });
});
