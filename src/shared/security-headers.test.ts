/**
 * Tests of the security headers: what the policy allows and refuses, and
 * that `public/_headers`, the copy the hosting platform applies to the
 * static files, says exactly what `SECURITY_HEADERS` says.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import headersFile from '../../public/_headers?raw';
import {
  CONTENT_SECURITY_POLICY,
  CONTENT_SECURITY_POLICY_DIRECTIVES,
  SECURITY_HEADERS,
  serializeContentSecurityPolicy,
} from './security-headers.ts';

/** Longest line the hosting platform accepts in `_headers`, in characters. */
const HEADERS_FILE_MAX_LINE_LENGTH = 2_000;

/** A rule of a `_headers` file: a URL pattern and the headers it sets. */
interface HeadersRule {
  pattern: string;
  headers: Record<string, string>;
}

/**
 * Reads a `_headers` file the way the hosting platform does: a line that is
 * not indented opens a rule with its URL pattern, the indented `Name: value`
 * lines that follow belong to it, `#` starts a comment.
 *
 * @param content - Text of the file.
 * @returns The rules, in file order.
 * @throws {Error} When a header line has no name, or comes before any rule.
 */
function parseHeadersFile(content: string): HeadersRule[] {
  const rules: HeadersRule[] = [];
  for (const line of content.split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      continue;
    }
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: {} });
      continue;
    }
    const rule = rules.at(-1);
    const separator = line.indexOf(':');
    if (rule === undefined || separator === -1) {
      throw new Error(`Unexpected line in _headers: ${line}`);
    }
    rule.headers[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return rules;
}

/**
 * Reads the sources of one directive of the policy.
 *
 * @param name - Directive name.
 * @returns Its sources; `undefined` when the policy has no such directive.
 */
function sourcesOf(name: string): string[] | undefined {
  return CONTENT_SECURITY_POLICY_DIRECTIVES.find((directive) => directive[0] === name)?.slice(1);
}

describe('Content Security Policy', () => {
  it('refuses everything by default', () => {
    expect(CONTENT_SECURITY_POLICY_DIRECTIVES[0]).toEqual(['default-src', "'none'"]);
  });

  it.each(['script-src', 'style-src', 'font-src', 'connect-src', 'img-src'])(
    'allows %s from the page origin only',
    (name) => {
      expect(sourcesOf(name)).toEqual(["'self'"]);
    },
  );

  it.each(['frame-ancestors', 'base-uri', 'form-action'])('allows no %s at all', (name) => {
    expect(sourcesOf(name)).toEqual(["'none'"]);
  });

  it('carries no unsafe keyword, no wildcard, no scheme and no other origin', () => {
    const sources = CONTENT_SECURITY_POLICY_DIRECTIVES.flatMap((directive) => directive.slice(1));

    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe/);
    expect(new Set(sources)).toEqual(new Set(["'self'", "'none'"]));
  });

  it('names each directive once', () => {
    const names = CONTENT_SECURITY_POLICY_DIRECTIVES.map((directive) => directive[0]);

    expect(new Set(names).size).toBe(names.length);
  });

  it('is serialised as directives separated by semicolons', () => {
    expect(
      serializeContentSecurityPolicy([
        ['default-src', "'none'"],
        ['script-src', "'self'", "'nonce-abc'"],
      ]),
    ).toBe("default-src 'none'; script-src 'self' 'nonce-abc'");
    expect(CONTENT_SECURITY_POLICY.split('; ')).toHaveLength(
      CONTENT_SECURITY_POLICY_DIRECTIVES.length,
    );
  });
});

describe('SECURITY_HEADERS', () => {
  it('holds the policy and the five headers that go with it', () => {
    expect(SECURITY_HEADERS).toMatchObject({
      'Content-Security-Policy': CONTENT_SECURITY_POLICY,
      // The room link is an access secret: it never leaves in a Referer.
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Opener-Policy': 'same-origin',
      // No other origin loads a response of this one as a subresource.
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    expect(Object.keys(SECURITY_HEADERS)).toHaveLength(6);
  });

  it('switches off features the page never uses, and leaves the clipboard alone', () => {
    const features = (SECURITY_HEADERS['Permissions-Policy'] ?? '').split(', ');

    expect(features).toContain('camera=()');
    expect(features).toContain('microphone=()');
    expect(features).toContain('geolocation=()');
    for (const feature of features) {
      expect(feature).toMatch(/^[a-z-]+=\(\)$/);
    }
    // The page copies the room link.
    expect(features.join(' ')).not.toMatch(/clipboard/);
  });
});

describe('public/_headers', () => {
  it('sets exactly the headers of SECURITY_HEADERS, on every path', () => {
    expect(parseHeadersFile(headersFile)).toEqual([{ pattern: '/*', headers: SECURITY_HEADERS }]);
  });

  it('keeps every line within what the hosting platform accepts', () => {
    for (const line of headersFile.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(HEADERS_FILE_MAX_LINE_LENGTH);
    }
  });
});
