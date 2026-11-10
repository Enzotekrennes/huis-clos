/**
 * Unit tests of the base64url codec used for the binary fields of frames.
 */
import { describe, expect, it } from 'vitest';

import { decodeBase64Url, encodeBase64Url } from './base64url.ts';

describe('encodeBase64Url', () => {
  it('encodes the RFC 4648 test vectors without padding', () => {
    const encode = (text: string) => encodeBase64Url(new TextEncoder().encode(text));

    expect(encode('')).toBe('');
    expect(encode('f')).toBe('Zg');
    expect(encode('fo')).toBe('Zm8');
    expect(encode('foo')).toBe('Zm9v');
    expect(encode('foobar')).toBe('Zm9vYmFy');
  });

  it('uses the URL-safe alphabet', () => {
    expect(encodeBase64Url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_');
  });
});

describe('decodeBase64Url', () => {
  it('round-trips every byte value', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);

    expect(decodeBase64Url(encodeBase64Url(bytes))).toEqual(bytes);
  });

  it('rejects characters outside the alphabet, padding included', () => {
    expect(decodeBase64Url('Zm9v+A')).toBeNull();
    expect(decodeBase64Url('Zm9v/A')).toBeNull();
    expect(decodeBase64Url('Zg==')).toBeNull();
    expect(decodeBase64Url('Zm 9v')).toBeNull();
  });

  it('rejects an impossible length', () => {
    expect(decodeBase64Url('Zm9vY')).toBeNull();
  });

  it('rejects a non-canonical encoding of the same bytes', () => {
    // 'Zg' and 'Zh' both decode to "f" in a lenient decoder; only 'Zg' is canonical.
    expect(decodeBase64Url('Zh')).toBeNull();
  });
});
