/**
 * Screenshots kept as proof of what the specs observed.
 *
 * Exposes `capture`. Files go to `test-results/evidence/<feature>/<name>.png`,
 * a folder the repository already ignores; Playwright empties `test-results`
 * at the start of each run, so the evidence is the one of the latest run.
 */
import type { Page } from '@playwright/test';

/**
 * Takes a screenshot of the whole page and stores it as evidence.
 *
 * @param page - Tab to capture.
 * @param feature - Feature folder, for example `f3`.
 * @param name - File name without extension, kebab-case.
 * @remarks Writes one PNG file under `test-results/evidence/`.
 */
export async function capture(page: Page, feature: string, name: string): Promise<void> {
  await page.screenshot({
    path: `test-results/evidence/${feature}/${name}.png`,
    fullPage: false,
  });
}
