/**
 * Contract of the relay's health check, `GET /api/health`, shared by the
 * Worker that answers it and the client that reads it, with the facts about
 * the hosting platform's free daily quota both sides rely on.
 *
 * Exposes the path of the endpoint, the schema and type of its JSON body,
 * the Cloudflare error code of an exhausted daily request limit, and
 * `nextQuotaResetAt`. The body carries one stable status and nothing else:
 * no room, no count, no error detail.
 *
 * @packageDocumentation
 */
import { z } from 'zod';

/** Path of the health check on the origin that serves the relay. */
export const HEALTH_PATH = '/api/health';

/**
 * Status reported by the health check.
 *
 * - `ok`: the Worker runs and the relay (Durable Object) answered it.
 * - `quota-exceeded`: the relay refused to work because a free daily quota
 *   is used up; it comes back at the next daily reset.
 * - `unavailable`: the relay did not answer the Worker, for a reason the
 *   Worker could not identify.
 */
export const relayHealthStatusSchema = z.enum(['ok', 'quota-exceeded', 'unavailable']);

/**
 * JSON body of the health check. Unknown fields are tolerated, so the Worker
 * can grow without breaking an older page.
 */
export const relayHealthSchema = z.object({ status: relayHealthStatusSchema });

/** JSON body of the health check. */
export type RelayHealth = z.infer<typeof relayHealthSchema>;

/**
 * Code of the error page Cloudflare serves in place of the Worker once the
 * account has used its free daily requests ("Worker exceeded free tier daily
 * request limit"). The Worker does not run then, so this page is the only
 * signal a client gets.
 */
export const CLOUDFLARE_DAILY_LIMIT_ERROR_CODE = 1027;

/** Length of a day, in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Computes when the free daily quotas of the hosting platform start over:
 * the next 00:00 UTC.
 *
 * @param now - Current time, in Unix milliseconds.
 * @returns The first 00:00 UTC strictly after `now`, in Unix milliseconds.
 */
export function nextQuotaResetAt(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}
