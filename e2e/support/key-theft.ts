/**
 * Helpers for the key theft specs: opening the "More" menu, starting and
 * ending the simulation through the interface, reading back the mark of every
 * message and the banner counters, and snapshotting every place a page can
 * store something (IndexedDB, sessionStorage, localStorage) to prove that the
 * simulation writes nowhere.
 *
 * Exposes `openMenu`, `stealKey`, `readMarks`, `readCounts`, `snapshotStorage`
 * and the `TheftMark` and `StorageSnapshot` types. Everything is read from the
 * rendered page, as a visitor sees it.
 */
import type { Page } from '@playwright/test';

import { expect } from './room.ts';
import { dumpKeystore } from './teaching.ts';

/** Quotation marks and white space (non-breaking spaces included) around a recovered text. */
const QUOTE_EDGES = /^[«»\s]+|[«»\s]+$/g;

/** What the interface says about one message of the thread during a simulation. */
export interface TheftMark {
  /** Text of the bubble, or the rejection title for a rejected message. */
  readonly bubble: string;
  /** Who wrote it, from the CSS direction of the entry. */
  readonly direction: 'sent' | 'received';
  /** Whether the entry is a rejected envelope. */
  readonly rejected: boolean;
  /** Status carried by the class of the entry; `null` when the entry has no mark. */
  readonly status: 'readable' | 'unreadable' | 'not-evaluated' | null;
  /** Words of the tag in the meta line; `null` when there is none. */
  readonly tag: string | null;
  /** Whether the tag carries an icon next to its words. */
  readonly tagHasIcon: boolean;
  /** Sentence under the message; `null` when there is none. */
  readonly note: string | null;
  /** Text recovered by the attacker, without quotes; `null` unless the message is readable. */
  readonly recovered: string | null;
}

/** Counters of the simulation banner, in the order of its table. */
export interface TheftCounts {
  readonly before: {
    readonly readable: number;
    readonly unreadable: number;
    readonly notEvaluated: number;
  };
  readonly after: {
    readonly readable: number;
    readonly unreadable: number;
    readonly notEvaluated: number;
  };
}

/**
 * Opens the "More" menu of the room header, if it is closed.
 *
 * @param page - Tab showing a conversation.
 */
export async function openMenu(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Plus d’options' });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Starts the simulation through the menu and its confirmation dialog.
 *
 * @param page - Tab showing a conversation with a session.
 * @throws {Error} When the menu item is disabled, because Playwright cannot click it.
 */
export async function stealKey(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole('button', { name: 'Simuler un vol de clé' }).click();
  await page.getByRole('button', { name: 'Copier l’état et simuler' }).click();
  await expect(page.getByRole('region', { name: /^Vol de clé simulé à/ })).toBeVisible();
}

/**
 * Reads the marks of every message of the thread, oldest first.
 *
 * @param page - Tab showing a conversation.
 * @returns One entry per message, including rejected envelopes.
 */
export async function readMarks(page: Page): Promise<TheftMark[]> {
  return page
    .getByRole('log', { name: 'Messages' })
    .locator('.message')
    .evaluateAll(
      (entries, edges) => {
        const clean = (text: string | null | undefined): string =>
          (text ?? '').replace(/\s+/g, ' ').trim();
        const trim = new RegExp(edges.source, edges.flags);
        return entries.map((entry) => {
          const classes = Array.from(entry.classList);
          const statusClass = classes.find((name) => name.startsWith('message--theft-'));
          const status =
            statusClass === undefined ? null : statusClass.slice('message--theft-'.length);
          const tag = entry.querySelector('.theft-tag');
          const note = entry.querySelector('.theft-note');
          const recovered = entry.querySelector('.theft-note--readable');
          const label = recovered?.querySelector('.theft-note__label');
          const recoveredText =
            recovered === null
              ? null
              : clean(recovered.textContent)
                  .replace(clean(label?.textContent), '')
                  .replace(trim, '')
                  .trim();
          return {
            bubble: clean(entry.querySelector('.message__bubble')?.textContent),
            direction: classes.includes('message--sent') ? 'sent' : 'received',
            rejected: classes.includes('message--rejected'),
            status: status as TheftMark['status'],
            tag: tag === null ? null : clean(tag.textContent),
            tagHasIcon:
              tag?.querySelector('svg') !== null && tag?.querySelector('svg') !== undefined,
            note: note === null ? null : clean(note.textContent),
            recovered: recoveredText,
          } satisfies TheftMark;
        });
      },
      { source: QUOTE_EDGES.source, flags: QUOTE_EDGES.flags },
    );
}

/**
 * Reads the counters table of the simulation banner.
 *
 * @param page - Tab showing a conversation during a simulation.
 * @returns The counters before and after the theft.
 */
export async function readCounts(page: Page): Promise<TheftCounts> {
  const cells = await page
    .locator('.theft-counts tbody tr')
    .evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.querySelectorAll('td')).map((cell) =>
          Number(cell.textContent.replace(/\D/g, '')),
        ),
      ),
    );
  const [before, after] = cells;
  if (before?.length !== 3 || after?.length !== 3) {
    throw new Error(
      `The counters table does not have two rows of three cells: ${JSON.stringify(cells)}`,
    );
  }
  return {
    before: {
      readable: before[0] ?? NaN,
      unreadable: before[1] ?? NaN,
      notEvaluated: before[2] ?? NaN,
    },
    after: {
      readable: after[0] ?? NaN,
      unreadable: after[1] ?? NaN,
      notEvaluated: after[2] ?? NaN,
    },
  };
}

/** Everything a page of this origin can store, at one instant. */
export interface StorageSnapshot {
  /** Entries of `sessionStorage`. */
  readonly session: Record<string, string>;
  /** Entries of `localStorage`. */
  readonly local: Record<string, string>;
  /** Names of the IndexedDB databases of the origin. */
  readonly databases: string[];
  /** Records of each object store of the key store. */
  readonly records: Record<string, number>;
  /** Every string of every record of the key store. */
  readonly strings: string[];
  /** Every byte array of every record of the key store, in hexadecimal. */
  readonly bytes: string[];
}

/**
 * Captures what the page stores in the three places a browser offers.
 *
 * @param page - Tab to read; the page must have loaded the app.
 * @returns The snapshot; two snapshots taken with nothing happening in
 *   between are equal.
 */
export async function snapshotStorage(page: Page): Promise<StorageSnapshot> {
  const outside = await page.evaluate(async () => {
    const entries = (storage: Storage): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '').map(
          (key) => [key, storage.getItem(key) ?? ''],
        ),
      );
    const databases = (await indexedDB.databases()).map((database) => database.name ?? '');
    return {
      session: entries(sessionStorage),
      local: entries(localStorage),
      databases: databases.sort(),
    };
  });
  const keystore = await dumpKeystore(page);
  return {
    ...outside,
    records: keystore.records,
    strings: keystore.strings,
    bytes: keystore.bytes,
  };
}
