/** The two pages a first visitor sees, signed out. */
import { test, expect } from '@playwright/test';

test('the home page offers the map, one way to contribute, and signing in', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('CHEMINS COMMUNS').first()).toBeVisible();
  await expect(page.getByTestId('go-to-map')).toBeVisible();
  await expect(page.getByTestId('email-login-submit')).toBeVisible();
  // Files are sent from /strava only: the home page once had two forms of its own.
  await expect(page.getByTestId('go-to-contribute')).toHaveAttribute('href', '/strava');
  await expect(page.locator('input[type=file]')).toHaveCount(0);
});

test('the map shows its controls', async ({ page }) => {
  await page.goto('/map/');
  await page.getByTestId('map-layers-btn').click({ timeout: 30_000 });
  await expect(page.getByTestId('toggle-heatmap')).toBeVisible();
  await page.getByTestId('toggle-more-layers').click();
  await expect(page.getByTestId('toggle-hillshade')).toBeVisible();
  await page.locator('body').click({ position: { x: 0, y: 0 } });
  await expect(page.getByTestId('toggle-explore-mode')).toBeVisible();
  await expect(page.getByTestId('map-import-btn')).toBeVisible();
});
