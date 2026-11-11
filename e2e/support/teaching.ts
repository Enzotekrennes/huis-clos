/**
 * Helpers for the teaching mode specs: switching the mode on, reading back
 * what a message's disclosure and the session opening card display, comparing
 * those values with the bytes seen on the wire, and searching traffic for
 * secrets.
 *
 * Exposes `setTeaching`, `readTrace`, `readSessionOpening`, `readTurnMarkers`
 * and the wire helpers `hexOfBase64Url` and `wireCarriesBytes`. Everything is
 * read from the rendered page, as a visitor sees it; nothing reaches into the
 * application's memory.
 */
import type { Locator, Page } from '@playwright/test';

import { expect, type WireLog } from './room.ts';

/** One encrypted or derived value shown in a disclosure. */
export interface TraceValue {
  /** Name of the value, as displayed ("Clé de chaîne d’envoi n°0"). */
  readonly label: string;
  /** Where the value lives, as displayed ("Secret · reste dans l’onglet"). */
  readonly location: string;
  /** Lowercase hexadecimal value without spaces; `null` when shown as erased. */
  readonly hex: string | null;
  /** Text shown in place of an erased secret, `null` when the value is shown. */
  readonly erasedText: string | null;
}

/** The header block of a disclosure. */
export interface TraceHeader {
  /** Where the header lives, as displayed. */
  readonly location: string;
  /** Ratchet public key (`dh`), hexadecimal without spaces; `null` when erased. */
  readonly dh: string | null;
  /** Length of the previous chain (`pn`). */
  readonly pn: string;
  /** Number of the message in its chain (`n`). */
  readonly n: string;
}

/** What a message's disclosure displays. */
export interface TraceRead {
  /** Summary line ("Comment ce message a été chiffré"). */
  readonly summary: string;
  /** Whether the disclosure is open. */
  readonly open: boolean;
  /** Explanation paragraphs. */
  readonly explanations: string[];
  /** Chain key (or skipped key) and ciphertext, in display order. */
  readonly values: TraceValue[];
  /** The header block, `null` when the disclosure has none. */
  readonly header: TraceHeader | null;
  /** Whole text content of the disclosure, for absence checks. */
  readonly text: string;
}

/** One Diffie-Hellman exchange or the shared key of an X3DH card. */
export interface OpeningStep {
  /** `DH1` to `DH4`, or `SK`. */
  readonly step: string;
  /** Displayed name of the value. */
  readonly label: string;
  /** Hexadecimal value without spaces; `null` when erased or absent. */
  readonly hex: string | null;
}

/** What a session opening card displays. */
export interface OpeningRead {
  /** The pill ("Session ouverte avec Bob · X3DH · 14:02"). */
  readonly pill: string;
  /** Whether the detail is open; `null` when the card has no detail (mode off). */
  readonly open: boolean | null;
  /** Explanation paragraphs of the detail. */
  readonly explanations: string[];
  /** The line saying the signature was checked, `null` when absent. */
  readonly signatureLine: string | null;
  /** The exchanges, in order. */
  readonly exchanges: OpeningStep[];
  /** The shared key row, `null` when absent. */
  readonly sharedKey: OpeningStep | null;
  /** Whole text content of the card. */
  readonly text: string;
}

/**
 * Switches the teaching mode of a tab on or off through its switch, opening
 * the "More" menu first when the switch lives there (under 640 px).
 *
 * @param page - Tab showing a conversation.
 * @param on - Wanted state.
 */
export async function setTeaching(page: Page, on: boolean): Promise<void> {
  const toggle = page.getByRole('switch', { name: 'Pédagogie' });
  const menu = page.getByRole('button', { name: 'Plus d’options' });
  const inMenu = !(await toggle.isVisible());
  /** Opens the menu when the switch lives in it, and returns whether it is open. */
  const reveal = async (): Promise<void> => {
    if (inMenu && (await menu.getAttribute('aria-expanded')) !== 'true') {
      await menu.click();
    }
    await expect(toggle).toBeVisible();
  };
  await reveal();
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) {
    await toggle.click();
  }
  // The menu may close by itself after a choice: open it again to read the state.
  await reveal();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
  if (inMenu && (await menu.getAttribute('aria-expanded')) === 'true') {
    await menu.click();
  }
}

/**
 * Reads the disclosure under one message of the thread.
 *
 * @param entry - Locator of one `.message` element.
 * @returns What the disclosure displays.
 */
export async function readTrace(entry: Locator): Promise<TraceRead> {
  return entry
    .locator('details.trace')
    .first()
    .evaluate((details: HTMLDetailsElement) => {
      const clean = (text: string | null | undefined): string =>
        (text ?? '').replace(/\s+/g, ' ').trim();
      const hexOf = (block: Element): string | null => {
        const long = block.querySelector('details.cipher-value__long > p.cipher-value__bytes');
        const source =
          long ?? block.querySelector('p.cipher-value__bytes > span[aria-hidden="true"]');
        return source === null ? null : source.textContent.replace(/\s+/g, '');
      };
      const values: TraceValue[] = [];
      let header: TraceHeader | null = null;
      for (const block of Array.from(details.querySelectorAll('.cipher-value'))) {
        const location = clean(block.querySelector('.location-tag')?.textContent);
        const fields = block.querySelector('dl.trace__fields');
        if (fields !== null) {
          const [dh, pn, n] = Array.from(fields.querySelectorAll('dd')).map((cell) =>
            clean(cell.textContent),
          );
          const erased = (dh ?? '') !== '' && !/^[0-9a-f ]+$/.test(dh ?? '');
          header = {
            location,
            dh: erased ? null : (dh ?? '').replace(/ /g, ''),
            pn: pn ?? '',
            n: n ?? '',
          };
          continue;
        }
        const erasedText = block.querySelector('.cipher-value__erased');
        values.push({
          label: clean(block.querySelector('.cipher-value__label')?.textContent),
          location,
          hex: erasedText === null ? hexOf(block) : null,
          erasedText: erasedText === null ? null : clean(erasedText.textContent),
        });
      }
      return {
        summary: clean(details.querySelector('summary')?.textContent),
        open: details.open,
        explanations: Array.from(details.querySelectorAll('.trace__explain')).map((node) =>
          clean(node.textContent),
        ),
        values,
        header,
        text: clean(details.textContent),
      };
    });
}

/**
 * Reads the session opening card at a position among the cards of the thread.
 *
 * @param page - Tab showing a conversation.
 * @param index - Zero-based position among the session opening cards.
 * @returns What the card displays.
 */
export async function readSessionOpening(page: Page, index = 0): Promise<OpeningRead> {
  const card = page.locator('.session-opening').nth(index);
  await expect(card).toBeAttached();
  return card.evaluate((root: HTMLElement) => {
    const clean = (text: string | null | undefined): string =>
      (text ?? '').replace(/\s+/g, ' ').trim();
    const details = root.querySelector('details.trace');
    const stepOf = (item: Element): OpeningStep => {
      const block = item.querySelector('.cipher-value');
      const long = block?.querySelector('details.cipher-value__long > p.cipher-value__bytes');
      const source =
        long ?? block?.querySelector('p.cipher-value__bytes > span[aria-hidden="true"]') ?? null;
      return {
        step: clean(item.querySelector('.session-opening__step')?.textContent),
        label: clean(block?.querySelector('.cipher-value__label')?.textContent),
        hex: source === null ? null : source.textContent.replace(/\s+/g, ''),
      };
    };
    const items = Array.from(root.querySelectorAll('ol.session-opening__steps > li')).map(stepOf);
    return {
      pill: clean(root.querySelector('.session-opening__pill')?.textContent),
      open: details === null ? null : (details as HTMLDetailsElement).open,
      explanations: Array.from(root.querySelectorAll('.trace__explain')).map((node) =>
        clean(node.textContent),
      ),
      signatureLine: (() => {
        const line = root.querySelector('.session-opening__check');
        return line === null ? null : clean(line.textContent);
      })(),
      exchanges: items.filter((item) => item.step !== 'SK'),
      sharedKey: items.find((item) => item.step === 'SK') ?? null,
      text: clean(root.textContent),
    };
  });
}

/**
 * Reads the Diffie-Hellman ratchet turn markers of the thread, in order.
 *
 * @param page - Tab showing a conversation.
 * @returns Title and explanation of each marker.
 */
export async function readTurnMarkers(
  page: Page,
): Promise<{ title: string; explanation: string }[]> {
  return page.locator('.ratchet-turn').evaluateAll((markers) =>
    markers.map((marker) => ({
      title: (marker.querySelector('.ratchet-turn__title')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
      explanation: (marker.querySelector('.ratchet-turn__explain')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
    })),
  );
}

/**
 * Converts a base64url text to lowercase hexadecimal.
 *
 * @param text - Unpadded base64url text.
 * @returns The bytes in hexadecimal.
 */
export function hexOfBase64Url(text: string): string {
  return Buffer.from(text, 'base64url').toString('hex');
}

/**
 * Collects every string of a JSON value, property names included.
 *
 * @param value - Parsed JSON.
 * @returns The strings found at any depth.
 */
function jsonStrings(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(jsonStrings);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([name, child]) => [name, ...jsonStrings(child)]);
  }
  return [];
}

/**
 * Tells whether any of the strings carries a secret, as hexadecimal text or as
 * raw bytes inside a base64 or base64url string at any alignment.
 *
 * @param texts - Strings to search.
 * @param secretHex - The secret, in hexadecimal; at least 16 bytes, so that
 *   random data cannot hold it by chance.
 * @returns `true` when one string holds the secret.
 * @throws {Error} When the secret is too short to be searched for safely.
 */
export function stringsCarryBytes(texts: readonly string[], secretHex: string): boolean {
  if (secretHex.length < 32 || !/^[0-9a-f]+$/.test(secretHex)) {
    throw new Error('A secret searched for needs at least 16 bytes of hexadecimal.');
  }
  const secret = Buffer.from(secretHex, 'hex');
  return texts.some((text) => {
    if (text.toLowerCase().includes(secretHex)) {
      return true;
    }
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) {
      return false;
    }
    for (let skip = 0; skip < 4; skip += 1) {
      if (Buffer.from(text.slice(skip), 'base64').includes(secret)) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Tells whether recorded traffic carries a secret.
 *
 * @param log - Recorded traffic of a tab.
 * @param secretHex - The secret, in hexadecimal; at least 16 bytes.
 * @returns `true` when any frame holds the secret, whole or inside a string.
 * @throws {Error} When the secret is too short to be searched for safely.
 */
export function wireCarriesBytes(log: WireLog, secretHex: string): boolean {
  return log.frames.some(
    (frame) =>
      stringsCarryBytes([frame.text], secretHex) ||
      stringsCarryBytes(jsonStrings(frame.json), secretHex),
  );
}

/** Everything the tab stored in its key store, flattened to searchable values. */
export interface KeystoreDump {
  /** Every string found in any record, at any depth. */
  readonly strings: string[];
  /** Every byte array found in any record, in hexadecimal. */
  readonly bytes: string[];
  /** Number of records read, per object store. */
  readonly records: Record<string, number>;
}

/**
 * Reads every record of every object store of the tab's key store and
 * flattens it to its strings and byte arrays, to search for secrets.
 *
 * @param page - Any tab of the browser context that holds the key store.
 * @returns The flattened content.
 */
export async function dumpKeystore(page: Page): Promise<KeystoreDump> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('huis-clos.keystore');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('IndexedDB refused to open'));
      };
    });
    const strings: string[] = [];
    const bytes: string[] = [];
    const records: Record<string, number> = {};
    const toHex = (view: Uint8Array): string =>
      Array.from(view, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const walk = (value: unknown): void => {
      if (typeof value === 'string') {
        strings.push(value);
      } else if (value instanceof Uint8Array) {
        bytes.push(toHex(value));
      } else if (value instanceof ArrayBuffer) {
        bytes.push(toHex(new Uint8Array(value)));
      } else if (Array.isArray(value)) {
        value.forEach(walk);
      } else if (value instanceof Map) {
        value.forEach((child, key) => {
          walk(key);
          walk(child);
        });
      } else if (typeof value === 'object' && value !== null) {
        for (const [name, child] of Object.entries(value)) {
          strings.push(name);
          walk(child);
        }
      }
    };
    for (const name of Array.from(database.objectStoreNames)) {
      const all = await new Promise<unknown[]>((resolve) => {
        const request = database.transaction(name).objectStore(name).getAll();
        request.onsuccess = () => {
          resolve(request.result as unknown[]);
        };
      });
      records[name] = all.length;
      all.forEach(walk);
    }
    database.close();
    return { strings, bytes, records };
  });
}

/**
 * Tells whether a key store dump holds a secret anywhere, as a byte array, as
 * hexadecimal text or encoded in a string.
 *
 * @param dump - Result of `dumpKeystore`.
 * @param secretHex - The secret, in hexadecimal; at least 16 bytes.
 * @returns `true` when the secret is found.
 */
export function keystoreHolds(dump: KeystoreDump, secretHex: string): boolean {
  return (
    dump.bytes.some((hex) => hex.includes(secretHex)) || stringsCarryBytes(dump.strings, secretHex)
  );
}
