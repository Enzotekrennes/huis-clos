/**
 * Recognition of the error a Durable Object operation fails with once a free
 * daily quota of the account is used up (requests, duration, rows read or
 * rows written).
 *
 * Exposes `isQuotaError`, used by the Worker around its calls to the relay
 * and by the relay around its own storage operations. Nothing here answers a
 * request: each caller translates the error for its own channel.
 *
 * Cloudflare documents that such operations "fail with an error" and that
 * the limits reset at 00:00 UTC, but not the text or the type of that error.
 * The wording matched here is therefore an assumption. When it is wrong the
 * error is handled as any other failure and the visitor reads a generic
 * "relay unreachable" message, never a wrong "quota reached".
 */

/**
 * Fragments an error message must both contain, in any case, to be read as
 * an exhausted free quota. The wording assumed is of the form "Exceeded
 * allowed … in Durable Objects free tier." (not confirmed by the
 * documentation); asking for both fragments keeps an ordinary failure
 * (storage full, overload, code error) out.
 */
const QUOTA_ERROR_FRAGMENTS = ['exceeded', 'free tier'] as const;

/**
 * Tells whether an error means that a free daily quota is used up.
 *
 * @param error - Value caught around a Durable Object call or a storage
 *   operation.
 * @returns `true` only for an `Error` whose message contains every fragment
 *   of `QUOTA_ERROR_FRAGMENTS`; `false` for anything else.
 */
export function isQuotaError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return QUOTA_ERROR_FRAGMENTS.every((fragment) => message.includes(fragment));
}
