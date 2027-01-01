/**
 * A signed-in rider who opens the home page stays there: it once sent them to /map, and
 * they never saw it.
 */
import { test, expect } from '@playwright/test';
import { signIn } from '../support/session';

test('a signed-in rider stays on the home page', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Déconnexion' })).toBeVisible();
  // The map comes long after whatever the page does on opening.
  await page.waitForFunction(() => !!(window as unknown as { __heroMapInstance?: unknown }).__heroMapInstance, undefined, { timeout: 30_000 });
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.getByTestId('go-to-map')).toBeVisible();
  await expect(page.getByTestId('go-to-contribute')).toHaveAttribute('href', '/strava');
});
