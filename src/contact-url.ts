/**
 * The contact address of the demo (`VITE_CONTACT_URL`): its schema and the
 * two readings of it, one where it may be absent, one where it is required.
 *
 * Exposes `parseContactUrl`, `requireContactUrl` and `CONTACT_URL_SETTING`.
 * Pure functions with no access to the environment, so that the page
 * (`src/env.ts`), the build (`vite.config.ts`) and the deployment check
 * (`scripts/check-deploy-env.ts`) apply one and the same rule.
 */
import { z } from 'zod';

/** Name of the build setting that holds the contact address. */
export const CONTACT_URL_SETTING = 'VITE_CONTACT_URL';

/** Protocols a contact address may use: a web page over TLS, or an email address. */
const CONTACT_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'mailto:']);

/**
 * Tells whether a text is an absolute address with an accepted protocol and
 * something after it.
 *
 * @param value - Candidate address.
 * @returns `true` for `https://…` with a host, or `mailto:…` with a recipient.
 */
function isContactAddress(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  if (!CONTACT_PROTOCOLS.has(url.protocol)) {
    return false;
  }
  return url.protocol === 'mailto:' ? url.pathname.length > 0 : url.hostname.length > 0;
}

/**
 * Schema of the setting: absent and empty both mean "no contact"; anything
 * else must be a contact address.
 */
const contactUrlSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === undefined || value === '' ? null : value))
  .refine((value) => value === null || isContactAddress(value), {
    message: 'must be an https: or mailto: address',
  });

/**
 * Reads the contact address from a raw setting, which may be absent.
 *
 * @param raw - Value of the setting: a string, or `undefined` when it is not
 *   defined.
 * @returns The address, trimmed; `null` when the setting is absent or empty.
 * @throws {Error} When the setting is set to anything but an `https:` or
 *   `mailto:` address; the message names the setting and what to fix.
 */
export function parseContactUrl(raw: unknown): string | null {
  const result = contactUrlSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(
      `${CONTACT_URL_SETTING} ${result.error.issues[0]?.message ?? 'is invalid'}: check the value given to the build (see .env.example).`,
    );
  }
  return result.data;
}

/**
 * Reads the contact address where it must be present: a public deployment
 * has to tell visitors how to reach the author (GDPR, article 13).
 *
 * @param raw - Value of the setting.
 * @returns The address, trimmed.
 * @throws {Error} When the setting is absent or empty, or invalid as for
 *   `parseContactUrl`; the message says what to set.
 */
export function requireContactUrl(raw: unknown): string {
  const contact = parseContactUrl(raw);
  if (contact === null) {
    throw new Error(
      `${CONTACT_URL_SETTING} is not set: a public deployment must show how to reach the author on the "Data and privacy" page. Set it to an https: or mailto: address (see .env.example).`,
    );
  }
  return contact;
}
