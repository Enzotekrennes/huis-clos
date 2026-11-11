/**
 * Reads the fact sheet of the Chat Control page (`docs/chat-control-faits.md`)
 * so that the rendered page can be compared with it: the numbered sources and
 * the dates the sheet mentions.
 *
 * Exposes `readFactSheet`, `monthNumber` and the `FactSheetSource` type. The
 * sheet is parsed as the plain text it is; nothing of the application is
 * imported, so the comparison is between two independent writings.
 */
import { readFileSync } from 'node:fs';

/** Path of the fact sheet, from the repository root where the specs run. */
const FACT_SHEET_PATH = 'docs/chat-control-faits.md';

/** One numbered source of the sheet. */
export interface FactSheetSource {
  /** Number in the sheet and on the page. */
  readonly number: number;
  /** Address between angle brackets. */
  readonly url: string;
  /** Kind named at the end of the entry: Primaire, Plaidoyer or Secondaire. */
  readonly kind: 'Primaire' | 'Plaidoyer' | 'Secondaire';
  /** ISO date of the entry when it has one, `null` when "Non datée". */
  readonly date: string | null;
  /** The whole line of the entry. */
  readonly line: string;
}

/** A day, with its month and, when the text gave it, its year. */
export interface MentionedDate {
  readonly day: number;
  readonly month: number;
  readonly year: number | null;
}

/** Month names of both languages, to their number (1 to 12). */
const MONTHS: Readonly<Record<string, number>> = {
  janvier: 1,
  février: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  août: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  décembre: 12,
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

/**
 * Turns a month name into its number.
 *
 * @param name - French or English month name, any case.
 * @returns 1 to 12, or `undefined` for a word that is not a month.
 */
export function monthNumber(name: string): number | undefined {
  return MONTHS[name.toLowerCase()];
}

/** Matches "11 novembre 2026", "1er avril", "3 April 2028": day, month name, optional year. */
const DATE_MENTION = /\b(\d{1,2})(?:er)?\s+([A-Za-zéèêûôîàç]+)(?:\s+(\d{4}))?/g;

/**
 * Finds the dates written in a text, as day, month and year.
 *
 * @param text - French or English text.
 * @returns Every "day month [year]" found, in order.
 */
export function datesIn(text: string): MentionedDate[] {
  const found: MentionedDate[] = [];
  for (const match of text.matchAll(DATE_MENTION)) {
    const month = monthNumber(match[2] ?? '');
    if (month !== undefined) {
      found.push({
        day: Number(match[1]),
        month,
        year: match[3] === undefined ? null : Number(match[3]),
      });
    }
  }
  return found;
}

/**
 * Reads the sheet: its sources, and every date it writes in words.
 *
 * @returns The 29 sources in number order, the dates mentioned anywhere in the
 *   sheet (French words and ISO form), and the sheet's whole text.
 */
export function readFactSheet(): {
  readonly sources: FactSheetSource[];
  readonly dates: MentionedDate[];
  readonly text: string;
} {
  const text = readFileSync(FACT_SHEET_PATH, 'utf8');
  const sources: FactSheetSource[] = [];
  const listStart = text.indexOf('## Sources');
  const listEnd = text.indexOf('## À revérifier');
  for (const line of text.slice(listStart, listEnd).split('\n')) {
    const entry = /^(\d+)\. (.*)$/.exec(line);
    if (entry === null) {
      continue;
    }
    const url = /<(https?:\/\/[^>]+)>/.exec(line)?.[1];
    const kind = /\.\s*(Primaire|Plaidoyer|Secondaire)\.\s*$/.exec(line)?.[1];
    if (url === undefined || kind === undefined) {
      throw new Error(`Source line not understood: ${line}`);
    }
    // The date sits between the title and the address: "… ». 2026-08-04. <https…".
    const iso = /(\d{4}-\d{2}-\d{2})(?:[^<]*)<https?:/.exec(line)?.[1] ?? null;
    sources.push({
      number: Number(entry[1]),
      url,
      kind: kind as FactSheetSource['kind'],
      date: iso,
      line,
    });
  }
  const dates = datesIn(text);
  for (const iso of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    dates.push({ day: Number(iso[3]), month: Number(iso[2]), year: Number(iso[1]) });
  }
  return { sources, dates, text };
}
