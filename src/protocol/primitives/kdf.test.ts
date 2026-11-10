/**
 * Tests of HKDF-SHA-256 against RFC 5869 and of HMAC-SHA-256 against RFC 4231.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { bytesToHex, hexToBytes, hkdfSha256, hmacSha256 } from './index.ts';

// RFC 5869 appendix A, test cases 1 to 3, all with SHA-256
// (https://www.rfc-editor.org/rfc/rfc5869#appendix-A).
const RFC5869_VECTORS = [
  {
    name: 'A.1 basic test case',
    inputKeyMaterial: '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b',
    salt: '000102030405060708090a0b0c',
    info: 'f0f1f2f3f4f5f6f7f8f9',
    length: 42,
    output:
      '3cb25f25faacd57a90434f64d0362f2a' +
      '2d2d0a90cf1a5a4c5db02d56ecc4c5bf' +
      '34007208d5b887185865',
  },
  {
    name: 'A.2 longer inputs and outputs',
    inputKeyMaterial:
      '000102030405060708090a0b0c0d0e0f' +
      '101112131415161718191a1b1c1d1e1f' +
      '202122232425262728292a2b2c2d2e2f' +
      '303132333435363738393a3b3c3d3e3f' +
      '404142434445464748494a4b4c4d4e4f',
    salt:
      '606162636465666768696a6b6c6d6e6f' +
      '707172737475767778797a7b7c7d7e7f' +
      '808182838485868788898a8b8c8d8e8f' +
      '909192939495969798999a9b9c9d9e9f' +
      'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf',
    info:
      'b0b1b2b3b4b5b6b7b8b9babbbcbdbebf' +
      'c0c1c2c3c4c5c6c7c8c9cacbcccdcecf' +
      'd0d1d2d3d4d5d6d7d8d9dadbdcdddedf' +
      'e0e1e2e3e4e5e6e7e8e9eaebecedeeef' +
      'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff',
    length: 82,
    output:
      'b11e398dc80327a1c8e7f78c596a4934' +
      '4f012eda2d4efad8a050cc4c19afa97c' +
      '59045a99cac7827271cb41c65e590e09' +
      'da3275600c2f09b8367793a9aca3db71' +
      'cc30c58179ec3e87c14c01d5c1f3434f' +
      '1d87',
  },
  {
    name: 'A.3 zero-length salt and info',
    inputKeyMaterial: '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b',
    salt: '',
    info: '',
    length: 42,
    output:
      '8da4e775a563c18f715f802a063c5a31' +
      'b8a11f5c5ee1879ec3454e5f3c738d2d' +
      '9d201395faa4b61a96c8',
  },
];

// RFC 4231 §4.2 (test case 1) and §4.3 (test case 2), HMAC-SHA-256 rows
// (https://www.rfc-editor.org/rfc/rfc4231#section-4.2).
const RFC4231_VECTORS = [
  {
    name: '4.2 test case 1',
    key: '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b',
    data: '4869205468657265',
    mac: 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
  },
  {
    name: '4.3 test case 2, key shorter than the output',
    key: '4a656665',
    data: '7768617420646f2079612077616e7420666f72206e6f7468696e673f',
    mac: '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  },
];

describe('hkdfSha256', () => {
  it.each(RFC5869_VECTORS)(
    'matches RFC 5869 $name',
    ({ inputKeyMaterial, salt, info, length, output }) => {
      const derived = hkdfSha256({
        inputKeyMaterial: hexToBytes(inputKeyMaterial),
        salt: hexToBytes(salt),
        info: hexToBytes(info),
        length,
      });

      expect(bytesToHex(derived)).toBe(output);
    },
  );

  it('separates outputs by info', () => {
    const base = { inputKeyMaterial: new Uint8Array(32).fill(7), salt: new Uint8Array(32) };

    const first = hkdfSha256({ ...base, info: hexToBytes('01'), length: 32 });
    const second = hkdfSha256({ ...base, info: hexToBytes('02'), length: 32 });

    expect(bytesToHex(first)).not.toBe(bytesToHex(second));
  });

  it.each([0, -1, 1.5, Number.NaN, 8161])('rejects the output length %s', (length) => {
    const derive = (): Uint8Array =>
      hkdfSha256({
        inputKeyMaterial: new Uint8Array(32),
        salt: new Uint8Array(0),
        info: new Uint8Array(0),
        length,
      });

    expect(derive).toThrow(expect.objectContaining({ code: 'INVALID_LENGTH' }));
  });

  it('accepts the largest output length of RFC 5869', () => {
    const derived = hkdfSha256({
      inputKeyMaterial: new Uint8Array(32),
      salt: new Uint8Array(0),
      info: new Uint8Array(0),
      length: 8160,
    });

    expect(derived).toHaveLength(8160);
  });
});

describe('hmacSha256', () => {
  it.each(RFC4231_VECTORS)('matches RFC 4231 $name', ({ key, data, mac }) => {
    expect(bytesToHex(hmacSha256(hexToBytes(key), hexToBytes(data)))).toBe(mac);
  });

  it('changes with the key and with the message', () => {
    const key = new Uint8Array(32).fill(1);
    const message = hexToBytes('01');
    const reference = bytesToHex(hmacSha256(key, message));

    expect(bytesToHex(hmacSha256(new Uint8Array(32).fill(2), message))).not.toBe(reference);
    expect(bytesToHex(hmacSha256(key, hexToBytes('02')))).not.toBe(reference);
  });
});
