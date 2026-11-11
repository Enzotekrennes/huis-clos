/**
 * Build-time settings of the page, read from Vite's `import.meta.env` and
 * validated once, when this module loads.
 *
 * Exposes `parseContactUrl` and `ENV`. One setting so far: `VITE_CONTACT_URL`,
 * the address where a visitor can reach the author of the demo, shown on the
 * "Data and privacy" page. It is optional: a local build or a test run has
 * none, and the page then leaves the contact line out. A value that is set
 * but is not an `https:` or `mailto:` address stops the page from loading,
 * with an error that names the setting, rather than publishing a broken link.
 * Like every `VITE_*` setting, the value is written into the public bundle:
 * never put a secret in it.
 */
import { z } from 'zod';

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
 * Schema of `VITE_CONTACT_URL`: absent and empty both mean "no contact";
 * anything else must be a contact address.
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
 * Reads the contact address from a raw build setting.
 *
 * @param raw - Value of `VITE_CONTACT_URL` as Vite provides it: a string, or
 *   `undefined` when the setting is not defined.
 * @returns The address, trimmed; `null` when the setting is absent or empty.
 * @throws {Error} When the setting is set to anything but an `https:` or
 *   `mailto:` address; the message names the setting and what to fix.
 */
export function parseContactUrl(raw: unknown): string | null {
  const result = contactUrlSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(
      `VITE_CONTACT_URL ${result.error.issues[0]?.message ?? 'is invalid'}: check the value given to the build (see .env.example).`,
    );
  }
  return result.data;
}

/** Validated build settings of the page. */
export const ENV = {
  /** Where to reach the author of the demo; `null` when the build has none. */
  contactUrl: parseContactUrl(import.meta.env.VITE_CONTACT_URL),
} as const;
