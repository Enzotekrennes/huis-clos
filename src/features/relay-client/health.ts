/**
 * Diagnosis of a relay that cannot be reached: one health check, read with
 * caution.
 *
 * Exposes `relayHealthUrl` (where the check goes), `classifyHealthResponse`
 * (what an answer means) and `diagnoseRelayOutage` (one check with its
 * timeout). The rule that matters: `quota-exceeded` is only said on a
 * recognised signal, the Worker's own health body or Cloudflare's
 * daily-limit error page identified by its code; anything else, including
 * every doubt, is `relay-unreachable`. Nothing here retries.
 */
import {
  CLOUDFLARE_DAILY_LIMIT_ERROR_CODE,
  HEALTH_PATH,
  type RelayHealth,
  relayHealthSchema,
} from '../../shared/health.ts';
import { HEALTH_BODY_SCAN_CHARS, HEALTH_TIMEOUT_MS } from './constants.ts';
import type {
  RelayClock,
  RelayHealthFetch,
  RelayHealthResponse,
  RelayOutageDiagnosis,
} from './types.ts';

/**
 * How Cloudflare's daily-limit error page is recognised: the word "error",
 * then the code, with nothing in between but "code", a colon, white space or
 * markup. It matches the plain-text form `error code: 1027` and an HTML
 * heading such as `Error <span>1027</span>`, and not a page that merely
 * contains the number.
 *
 * Cloudflare documents that the error code appears in the body of its error
 * pages, not the exact wording: the two forms above are an assumption. A
 * page in another form is not recognised and reads as an unreachable relay.
 */
const CLOUDFLARE_DAILY_LIMIT_PAGE_PATTERN = new RegExp(
  String.raw`\berror(?:\s+code)?(?:\s|:|<[^>]*>)*${String(CLOUDFLARE_DAILY_LIMIT_ERROR_CODE)}\b`,
  'i',
);

/**
 * Builds the URL of the health check from the WebSocket URL of a room: same
 * host, HTTP in place of WebSocket, the health path.
 *
 * @param relayUrl - WebSocket URL of the room (`ws(s)://<host>/ws/<roomId>`).
 * @returns `https://<host>/api/health` for a `wss:` URL, `http://…`
 *   otherwise, without query or fragment.
 * @throws {TypeError} When `relayUrl` is not a valid URL.
 */
export function relayHealthUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  const scheme = url.protocol === 'wss:' ? 'https:' : 'http:';
  return `${scheme}//${url.host}${HEALTH_PATH}`;
}

/**
 * Reads a body as the JSON of the health check.
 *
 * @param body - Body of the answer.
 * @returns The validated health report, or `null` when the body is not JSON
 *   or does not match the shared schema.
 */
function parseHealthBody(body: string): RelayHealth | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Not JSON: an error page or something else, judged by the caller.
    return null;
  }
  const parsed = relayHealthSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/**
 * Tells what the answer to a health check establishes about an outage.
 *
 * @param ok - Whether the HTTP status of the answer is in the 200 to 299
 *   range.
 * @param body - Body of the answer, as text.
 * @returns `quota-exceeded` when the Worker's health body says so, or when
 *   the answer is an error (not `ok`) whose body is Cloudflare's daily-limit
 *   error page; `unknown` when the Worker reports the relay in service, since
 *   the failed connection is then unexplained; `relay-unreachable` for
 *   everything else: the Worker's `unavailable`, a server error, a page that
 *   is not recognised, a success that is not the health body.
 */
export function classifyHealthResponse(ok: boolean, body: string): RelayOutageDiagnosis {
  const health = parseHealthBody(body);
  if (health?.status === 'quota-exceeded') {
    return 'quota-exceeded';
  }
  if (health?.status === 'ok' && ok) {
    return 'unknown';
  }
  if (
    health === null &&
    !ok &&
    CLOUDFLARE_DAILY_LIMIT_PAGE_PATTERN.test(body.slice(0, HEALTH_BODY_SCAN_CHARS))
  ) {
    return 'quota-exceeded';
  }
  return 'relay-unreachable';
}

/**
 * Sends the health check and classifies its answer.
 *
 * @param fetchHealth - Sends the request.
 * @param signal - Aborts the request.
 * @returns The verdict of `classifyHealthResponse`.
 * @throws {Error} Whatever `fetchHealth` or the reading of the body rejects
 *   with.
 */
async function readHealth(
  fetchHealth: RelayHealthFetch,
  signal: AbortSignal,
): Promise<RelayOutageDiagnosis> {
  const response: RelayHealthResponse = await fetchHealth(signal);
  return classifyHealthResponse(response.ok, await response.text());
}

/**
 * Asks the health check, once, why the relay cannot be reached.
 *
 * @param fetchHealth - Sends the request.
 * @param clock - Timer of the timeout.
 * @param onVerdict - Called once with the verdict, never synchronously:
 *   `relay-unreachable` when the request fails, when its body cannot be
 *   read, or when no complete answer arrived within `HEALTH_TIMEOUT_MS`;
 *   the verdict of `classifyHealthResponse` otherwise. Not called after the
 *   check was cancelled.
 * @returns A function that cancels the check: the request is aborted and
 *   `onVerdict` is not called. Harmless once the verdict was given.
 * @remarks Sends one HTTP request; never a second one.
 */
export function diagnoseRelayOutage(
  fetchHealth: RelayHealthFetch,
  clock: RelayClock,
  onVerdict: (verdict: RelayOutageDiagnosis) => void,
): () => void {
  const controller = new AbortController();
  let settled = false;
  const cancelTimeout = clock.schedule(() => {
    controller.abort();
    settle('relay-unreachable');
  }, HEALTH_TIMEOUT_MS);
  const settle = (verdict: RelayOutageDiagnosis | null): void => {
    if (settled) {
      return;
    }
    settled = true;
    cancelTimeout();
    if (verdict !== null) {
      onVerdict(verdict);
    }
  };
  readHealth(fetchHealth, controller.signal).then(settle, () => {
    // No answer, or an answer that could not be read: for the visitor the
    // relay is unreachable, whatever the technical reason.
    settle('relay-unreachable');
  });
  return () => {
    controller.abort();
    settle(null);
  };
}
