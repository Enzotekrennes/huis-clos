/**
 * Checks of the text heuristics the other specs rely on, without a browser.
 *
 * The French detector must still see French words, and must never take a
 * random value a screen shows (an abbreviated room identifier, an envelope
 * number, hexadecimal groups, a key, a safety number) for French. The
 * plaintext search and the word search must find what they look for and
 * must not match random bytes. A heuristic that can fail by chance makes a
 * spec fail by chance: these checks pin the cases that did.
 */
import { randomBytes } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { isFrench, withoutOpaqueTokens } from './support/language.ts';
import { holdsPlaintext, readableWords } from './support/room.ts';

/** Number of random identifiers tried against the detector. */
const RANDOM_TRIES = 20_000;

/**
 * Abbreviates a room identifier as the server view does: four characters,
 * an ellipsis, four characters.
 *
 * @returns A random abbreviated identifier, base64url.
 */
function randomShortRoomId(): string {
  const id = randomBytes(16).toString('base64url');
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

test.describe('the French detector', () => {
  for (const text of [
    'ou',
    'Ou alors',
    'la salle',
    'Vous êtes Alice',
    'pas encore',
    'Envoyé',
    'En attente du relais…',
    'il n’y en a pas…',
    'pour Bob',
    'relais… ou pas',
  ]) {
    test(`sees French in "${text}"`, () => {
      expect(isFrench(text)).toBe(true);
    });
  }

  for (const text of [
    'room c-oU…hbrg',
    'room ou-X…Ab_d',
    'room Ou_z…LA-q',
    '#dead',
    'delivered to Bob #b3f0',
    '7f3a 9b2c 0de1 aa00',
    '12345 67890 13579 24680',
    'OU',
    'You are Alice · Bob online',
    'Connection to the relay lost',
    'Français',
  ]) {
    test(`sees no French in "${text}"`, () => {
      expect(isFrench(text)).toBe(false);
    });
  }

  test('sees no French in a key, whatever its random characters', () => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const text = `identity ${randomBytes(32).toString('base64url')}`;
      expect(isFrench(text), text).toBe(false);
    }
  });

  test(`never takes a random abbreviated room identifier for French (${String(RANDOM_TRIES)} tries)`, () => {
    const french: string[] = [];
    for (let attempt = 0; attempt < RANDOM_TRIES; attempt += 1) {
      const text = `room ${randomShortRoomId()}`;
      if (isFrench(text)) {
        french.push(text);
      }
    }
    expect(french).toEqual([]);
  });
});

test.describe('the searches in values that hold random bytes', () => {
  const secret = 'Texte secret ZXQ-4821';

  test('a plaintext is found as text, in hexadecimal and in base64, in any string of a value', () => {
    const bytes = Buffer.from(secret, 'utf8');
    expect(holdsPlaintext({ a: [secret] }, secret)).toBe(true);
    expect(holdsPlaintext({ a: bytes.toString('hex') }, secret)).toBe(true);
    expect(holdsPlaintext({ a: bytes.toString('base64url') }, secret)).toBe(true);
    expect(holdsPlaintext([`xx${bytes.toString('base64').slice(1)}`], secret)).toBe(true);
  });

  test('a plaintext is not found in random keys and ciphertexts', () => {
    const value = Array.from({ length: 200 }, () => ({
      key: randomBytes(32).toString('base64url'),
      ciphertext: randomBytes(256).toString('base64url'),
      hex: randomBytes(64).toString('hex'),
    }));
    expect(holdsPlaintext(value, secret)).toBe(false);
  });

  test('a short plaintext is refused rather than searched for unsafely', () => {
    expect(() => holdsPlaintext('anything', 'ZXQ')).toThrow(/too short/);
  });

  test('the word search keeps names and words, and leaves random tokens out', () => {
    const key = randomBytes(32).toString('base64url');
    const words = readableWords({ theftState: key, kind: 'envelope.stored', note: `a ${key} b` });
    expect(words).toContain('theftState');
    expect(words).toContain('envelope.stored');
    expect(words).not.toContain(key);
    expect(withoutOpaqueTokens(`clé ${key} relais`)).toBe('clé   relais');
  });
});
