/**
 * Helpers for the identity verification specs: entering a room as the
 * intruder, opening and reading the safety number panel, and re-deriving a
 * safety number outside the application from two identity public keys.
 *
 * Exposes `enterAsIntruder`, `openSafetyNumber`, `readSafetyNumber`,
 * `headerStatus` and `expectedSafetyDigits`. The derivation is written from
 * the specification in `src/protocol/fingerprint/fingerprint.ts` with Node's
 * own HKDF, so that a number shown by the page is checked against something
 * other than the code that produced it.
 */
import { hkdfSync } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import { expect, submitPseudo } from './room.ts';

/** Label of the derivation, as documented in the fingerprint module. */
const SAFETY_NUMBER_LABEL = 'HuisClos_SafetyNumber_v1';

/** Bytes derived for one safety number: 12 groups of 5 bytes. */
const DERIVED_BYTES = 60;

/** Bytes of one group, read as a big-endian integer. */
const BYTES_PER_GROUP = 5;

/** Digits of one group. */
const GROUP_DIGITS = 5;

/** Pseudo of the intruder in French (the interface fixes it per language). */
export const INTRUDER_FR = 'Intrus';

/**
 * Re-derives the safety number of two identity keys, as the module documents:
 * the keys in ascending byte order, HKDF-SHA-256 with an empty salt and the
 * versioned label, then each 5 bytes reduced modulo 100 000.
 *
 * @param first - One Ed25519 identity public key, 32 bytes.
 * @param second - The other one.
 * @returns The 60 decimal digits.
 */
export function expectedSafetyDigits(first: Buffer, second: Buffer): string {
  const [lower, higher] = Buffer.compare(first, second) <= 0 ? [first, second] : [second, first];
  const derived = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.concat([lower, higher]),
      Buffer.alloc(0),
      SAFETY_NUMBER_LABEL,
      DERIVED_BYTES,
    ),
  );
  let digits = '';
  for (let group = 0; group < DERIVED_BYTES / BYTES_PER_GROUP; group += 1) {
    const chunk = derived.subarray(group * BYTES_PER_GROUP, (group + 1) * BYTES_PER_GROUP);
    const value = BigInt(`0x${chunk.toString('hex')}`) % 10n ** BigInt(GROUP_DIGITS);
    digits += value.toString().padStart(GROUP_DIGITS, '0');
  }
  return digits;
}

/**
 * Enters the room as the intruder, impersonating a participant, and waits
 * until the tab is connected. Does not wait on a refusal: use
 * `submitIntruder` to see one.
 *
 * @param page - Tab showing the join form.
 * @param target - Pseudo of the participant to impersonate, by card name or as typed.
 */
export async function enterAsIntruder(page: Page, target: string): Promise<void> {
  await submitIntruder(page, target);
  await expect(page.getByText('Connecté au relais.')).toBeAttached();
  await expect(page.getByText('Qui êtes-vous dans cet onglet')).toHaveCount(0);
}

/**
 * Fills the intruder form and submits it, without waiting for the outcome.
 *
 * @param page - Tab showing the join form.
 * @param target - Pseudo of the participant to impersonate, by card name or as typed.
 */
export async function submitIntruder(page: Page, target: string): Promise<void> {
  const advanced = page.locator('details.join__advanced');
  if ((await advanced.getAttribute('open')) === null) {
    await advanced.locator('summary').click();
  }
  await advanced.locator('label', { hasText: 'Intrus' }).first().click();
  const cards = ['Alice', 'Bob'];
  if (cards.includes(target)) {
    await advanced.locator('label', { hasText: target }).first().click();
  } else {
    await advanced.locator('label', { hasText: 'Autre participant' }).click();
    await page.getByLabel('Pseudo de la cible').fill(target);
  }
  await page.getByRole('button', { name: /^Entrer/ }).click();
}

/**
 * Submits a plain pseudo, a re-export for symmetry with `submitIntruder`.
 *
 * @param page - Tab showing the join form.
 * @param pseudo - Pseudo to take.
 */
export async function submitMember(page: Page, pseudo: string): Promise<void> {
  await submitPseudo(page, pseudo);
}

/**
 * Locates the header button that shows the verification status and opens the panel.
 *
 * @param page - Tab showing a conversation, 640 px wide or more.
 * @returns The button.
 */
export function statusButton(page: Page): Locator {
  return page.locator('button.verify-status');
}

/**
 * Reads the status words of the header button.
 *
 * @param page - Tab showing a conversation.
 * @returns "Non vérifié", "Vérifié", "Clé changée" or "Discordant".
 */
export async function headerStatus(page: Page): Promise<string> {
  return (await statusButton(page).innerText()).replace(/\s+/g, ' ').trim();
}

/**
 * Opens the safety number panel from the header status and waits for it.
 *
 * @param page - Tab showing a conversation, 640 px wide or more.
 */
export async function openSafetyNumber(page: Page): Promise<void> {
  if ((await page.locator('.verify').count()) === 0) {
    await statusButton(page).click();
  }
  await expect(page.locator('.verify').first()).toBeVisible();
}

/** What the safety number panel displays. */
export interface SafetyRead {
  /** The status in words ("Non vérifié"). */
  readonly status: string;
  /** The 60 digits of the number shown, without spaces; `null` when none is shown. */
  readonly digits: string | null;
  /** The two numbers of the "key changed" block, previous then current. */
  readonly compared: { previous: string; current: string } | null;
  /** Whole text of the panel. */
  readonly text: string;
}

/**
 * Reads the open safety number panel, once it has settled: while no number is
 * shown and one is on its way (keys loading, the relay asked for the
 * correspondent's identity key), the panel is `aria-busy` and is not read.
 * Before a first message the number comes from a relay lookup, so a read right
 * after opening the panel would otherwise find "Asking the relay…" instead.
 *
 * @param page - Tab showing the panel.
 * @returns Its status, its number(s) and its text.
 */
export async function readSafetyNumber(page: Page): Promise<SafetyRead> {
  const panel = page.locator('.verify').first();
  await expect(panel).not.toHaveAttribute('aria-busy', 'true');
  return panel.evaluate((panel) => {
    const clean = (text: string | null | undefined): string =>
      (text ?? '').replace(/\s+/g, ' ').trim();
    const digitsOf = (node: Element | null | undefined): string | null =>
      node === null || node === undefined ? null : node.textContent.replace(/\D+/g, '');
    const items = Array.from(panel.querySelectorAll('.verify__compare-item'));
    const compared =
      items.length === 2
        ? {
            previous: digitsOf(items[0]?.querySelector('.safety-number')) ?? '',
            current: digitsOf(items[1]?.querySelector('.safety-number')) ?? '',
          }
        : null;
    return {
      status: clean(panel.querySelector('.verify__status')?.textContent),
      digits: compared === null ? digitsOf(panel.querySelector('.safety-number')) : null,
      compared,
      text: clean(panel.textContent),
    };
  });
}
