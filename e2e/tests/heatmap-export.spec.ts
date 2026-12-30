/**
 * Taking the common heatmap away (Calques → Exporter): files built in advance, behind the
 * ODbL box, for people with an account. The map itself is open to all
 * (map-login-gate.spec.ts).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { API_URL } from '../support/session';

test('the downloads open with the ODbL box, and a click saves the file', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('user_id', 'e2e-export-member');
    localStorage.setItem('cc_beta_dismissed', '1');
    localStorage.setItem('cc_beta_footer_dismissed', '1');
  });
  await page.goto('/map?lat=43.612&lon=3.875&zoom=13');
  await page.getByTestId('map-layers-btn').click({ timeout: 15_000 });
  await page.getByTestId('open-export-heatmap-modal').click();
  await expect(page.getByTestId('export-heatmap-modal').getByTestId('calque-copy-url')).toBeVisible();

  const pmtiles = page.getByTestId('export-download-pmtiles');
  const geojsonl = page.getByTestId('export-download-geojsonl');
  for (const link of [pmtiles, geojsonl]) {
    await expect(link).toHaveAttribute('aria-disabled', 'true');
    await expect(link).not.toHaveAttribute('href');
  }
  await page.getByTestId('export-odbl-checkbox').check();
  await expect(geojsonl).toHaveAttribute('href', /\/export\/heatmap\.geojsonl$/);

  // Without a bucket the server sends to its own copy of the file: the fixture.
  const [download] = await Promise.all([page.waitForEvent('download'), pmtiles.click()]);
  const fixture = readFileSync(path.resolve(__dirname, '../fixtures/heatmap-display.pmtiles'));
  expect(readFileSync(await download.path()).equals(fixture)).toBe(true);
});

test('the exports built on demand are gone', async ({ request }) => {
  for (const format of ['geojson', 'mbtiles', 'gpx', 'kml']) {
    const gone = await request.get(`${API_URL}/export/heatmap.${format}?bbox=4.80,45.72,4.90,45.78`, { maxRedirects: 0 });
    expect(gone.status(), format).toBe(404);
  }
});
