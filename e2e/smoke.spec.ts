/**
 * Smoke test of the built app: the page is served and the Worker answers on
 * the same origin.
 */
import { expect, test } from '@playwright/test';

test('the home page shows the project name and its warning', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('link', { name: /^Huis clos/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('Projet pédagogique, non audité', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});

test('the health check answers through the Worker', async ({ request }) => {
  const response = await request.get('/api/health');

  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
