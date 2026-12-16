/**
 * Checks that the French guides mirror the English ones: same files, and in
 * each file the same sequence of heading levels, so that a French page can
 * be compared with its English source section by section.
 *
 * Run with `npm run check:translations`. The generated API reference
 * (`reference/`) is left out: it exists in English only. Prints one line per
 * difference and exits with code 1 when there is any; prints a summary and
 * exits with code 0 otherwise. Reads files only.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

/** Folder that holds one sub-folder of pages per language. */
const DOCS_ROOT = path.join(import.meta.dirname, '..', 'src', 'content', 'docs');

/** Language the pages are written in first. */
const SOURCE_LANGUAGE = 'en';

/** Language that must mirror the source. */
const TRANSLATION_LANGUAGE = 'fr';

/** Folder of generated pages, never translated. */
const GENERATED_DIRECTORY = 'reference';

/** A fenced code block, whose `#` lines are not headings. */
const CODE_FENCE_PATTERN = /^(```|~~~)/;

/** A Markdown heading: one to six `#`, then a space. */
const HEADING_PATTERN = /^(#{1,6}) /;

/**
 * Lists the hand-written pages of one language.
 *
 * @param {string} language - Language folder under `DOCS_ROOT`.
 * @returns {Promise<string[]>} Paths relative to the language folder, with
 *   forward slashes, sorted; empty when the folder does not exist.
 */
async function listPages(language) {
  const root = path.join(DOCS_ROOT, language);
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .map((page) => page.split(path.sep).join('/'))
    .filter((page) => !page.startsWith(`${GENERATED_DIRECTORY}/`))
    .sort();
}

/**
 * Reads the outline of a page: the level of each heading, in order.
 *
 * @param {string} language - Language folder under `DOCS_ROOT`.
 * @param {string} page - Path of the page relative to that folder.
 * @returns {Promise<string>} Heading levels joined by spaces, e.g. `"2 3 3 2"`.
 */
async function outlineOf(language, page) {
  const text = await readFile(path.join(DOCS_ROOT, language, page), 'utf8');
  const levels = [];
  let inCode = false;
  for (const line of text.split(/\r?\n/)) {
    if (CODE_FENCE_PATTERN.test(line.trimStart())) {
      inCode = !inCode;
      continue;
    }
    const heading = inCode ? null : HEADING_PATTERN.exec(line);
    if (heading?.[1] !== undefined) {
      levels.push(heading[1].length);
    }
  }
  return levels.join(' ');
}

const sourcePages = await listPages(SOURCE_LANGUAGE);
const translatedPages = new Set(await listPages(TRANSLATION_LANGUAGE));
const problems = [];

for (const page of sourcePages) {
  if (!translatedPages.delete(page)) {
    problems.push(
      `Not translated: ${SOURCE_LANGUAGE}/${page} has no ${TRANSLATION_LANGUAGE}/${page}`,
    );
    continue;
  }
  const [source, translation] = await Promise.all([
    outlineOf(SOURCE_LANGUAGE, page),
    outlineOf(TRANSLATION_LANGUAGE, page),
  ]);
  if (source !== translation) {
    problems.push(
      `Different outline: ${page} has headings [${source}] in ${SOURCE_LANGUAGE} and [${translation}] in ${TRANSLATION_LANGUAGE}`,
    );
  }
}
for (const page of translatedPages) {
  problems.push(`No source: ${TRANSLATION_LANGUAGE}/${page} has no ${SOURCE_LANGUAGE}/${page}`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  console.error(
    `${String(problems.length)} difference(s) between ${SOURCE_LANGUAGE} and ${TRANSLATION_LANGUAGE}.`,
  );
  process.exitCode = 1;
} else {
  console.info(
    `${String(sourcePages.length)} page(s) in ${SOURCE_LANGUAGE}, each with its ${TRANSLATION_LANGUAGE} translation and the same outline.`,
  );
}
