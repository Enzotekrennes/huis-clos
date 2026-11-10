/**
 * Smoke test of the built app: the page is served and the Worker answers on
 * the same origin.
 */
import { expect, test } from '@playwright/test';

test('the page shows the project name', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Huis clos');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});

test('the health check answers through the Worker', async ({ request }) => {
  const response = await request.get('/api/health');

  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
