/**
 * /strava signed out: what the page asks and why, one place to sign in, one place to give
 * files. The Strava part only explains how to get the archive.
 */
import { expect, test } from '@playwright/test';

test('/strava signed out: one sign-in form, one drop zone, and the Strava help', async ({ page }) => {
  await page.goto('/strava');
  await expect(page.getByTestId('strava-flow-strip')).toBeVisible();
  await expect(page.getByTestId('strava-gpx-upload')).toBeVisible();
  await expect(page.getByTestId('strava-signup-gate')).toBeVisible();
  await expect(page.getByTestId('email-login-form')).toHaveCount(1);
  // No box to tick before sending, only what giving means.
  await expect(page.getByTestId('hero-consent-note')).toBeVisible();
  await expect(page.getByTestId('strava-contribute-section').getByRole('checkbox')).toHaveCount(0);
  for (const id of ['archive-input', 'files-input', 'folder-input']) await expect(page.getByTestId(id)).toBeEnabled();

  const help = page.getByTestId('strava-archive-import');
  await expect(help).toBeHidden();
  await page.getByTestId('archive-strava-help').locator('summary').first().click();
  await expect(help).toBeVisible();
  await expect(page.getByTestId('archive-why')).toBeVisible();
  const steps = page.getByTestId('archive-steps');
  await expect(steps.locator('li')).toHaveCount(4);
  await expect(steps.locator('a[href="https://www.strava.com/athlete/delete_your_account"]')).toBeVisible();
  await expect(page.getByTestId('archive-help-link')).toHaveAttribute('href', /^https:\/\/support\.strava\.com\//);
  await expect(page.getByTestId('archive-export-link')).toHaveAttribute('href', /^https:\/\/www\.strava\.com\//);
  await expect(help.locator('input')).toHaveCount(0);
  // The Strava account is not connected any more.
  await expect(page.getByRole('button', { name: /Connecter Strava|Connect Strava/i })).toHaveCount(0);
});
