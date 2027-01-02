/**
 * Giving a ride from the browser: real files, real forms, real session, then the trace on
 * the map. vitest replaces the network, pytest the browser.
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { API_URL, gpxFixture, signIn } from '../support/session';

const sportsOf = async (page: Page, auth: Record<string, string>) => {
  const stored = await (await page.request.get(`${API_URL}/me/activities?limit=50`, { headers: auth })).json();
  return stored.features.map((f: { properties: { sport: string } }) => f.properties.sport).sort();
};

test('from the map menu to /strava: two GPX sent, then on the map and in the stats', async ({ page }) => {
  const { auth } = await signIn(page);
  await page.goto('/map');
  await page.getByTestId('map-import-btn').click({ timeout: 20_000 });
  await page.getByTestId('map-open-import').click();
  await page.getByTestId('import-goto-strava').click();
  await expect(page).toHaveURL(/\/strava$/, { timeout: 20_000 });
  await expect(page.getByTestId('hero-consent-note')).toBeVisible();

  await page.getByTestId('files-input').setInputFiles([gpxFixture('gravel_garrigue.gpx'), gpxFixture('test_route.gpx')]);
  // One of them says its sport, the other does not.
  const recap = page.getByTestId('upload-recap');
  await expect(recap).toContainText('1 fichier(s)');
  await recap.getByRole('button', { name: /Course/ }).click();
  await page.getByTestId('upload-recap-confirm').click();
  await expect(page.getByTestId('strava-gpx-msg')).toContainText('2 importées', { timeout: 20_000 });
  // The sport written in a file wins over the one picked for the others.
  expect(await sportsOf(page, auth)).toEqual(['gravel', 'running']);

  await page.goto('/map?lat=43.69&lon=3.85&zoom=13');
  await expect.poll(() => page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const map = (window as any).__mapInstance;
    return map?.getLayer('user-activities-line') ? map.queryRenderedFeatures({ layers: ['user-activities-line'] }).length : 0;
  }), { message: 'traces of the rider drawn', timeout: 20_000 }).toBeGreaterThan(0);

  await page.goto('/stats');
  await expect(page.getByText('Garrigue Gravel Loop').first()).toBeVisible();
});

test('"Route" picked for several files: the map asks about them, and the rider corrects them', async ({ page }) => {
  const { auth } = await signIn(page);
  await page.goto('/strava');
  // Neither file says what kind of ride it is ("cycling", and no type at all).
  await page.getByTestId('files-input').setInputFiles([gpxFixture('road_montpellier_palavas.gpx'), gpxFixture('test_route.gpx')]);
  const recap = page.getByTestId('upload-recap');
  await recap.getByTestId('recap-sport-road').click();
  await expect(recap).toContainText('Tu pourras les reclasser sur la carte');
  await page.getByTestId('upload-recap-confirm').click();
  await expect(page.getByTestId('strava-gpx-msg')).toContainText('2 importées', { timeout: 20_000 });
  expect(await sportsOf(page, auth)).toEqual(['road', 'road']);

  await page.goto('/map');
  await expect(page.getByTestId('default-sport-notice')).toContainText('2 sorties vélo', { timeout: 20_000 });
  await page.getByTestId('default-sport-open').click();
  await page.getByTestId('default-sport-select-all').click();
  await page.getByTestId('default-sport-sport').selectOption('mtb');
  await page.getByTestId('default-sport-apply').click();
  // The panel closes once the server has nothing left to ask; only then is the notice's absence real.
  await expect(page.getByTestId('default-sport-panel')).toHaveCount(0);
  await expect(page.getByTestId('default-sport-notice')).toHaveCount(0);
  expect(await sportsOf(page, auth)).toEqual(['mtb', 'mtb']);
});

test('a GPX dropped on the map is imported; another drag shows nothing', async ({ page }) => {
  const { auth } = await signIn(page);
  await page.goto('/map?lat=43.6&lon=3.87&zoom=12');
  await expect(page.getByTestId('map-import-btn')).toBeVisible({ timeout: 20_000 });
  const zone = page.getByTestId('map-drop-zone');
  const overlay = page.getByTestId('gpx-drop-overlay');

  // A marker or a selection dragged inside the page once covered the map with the overlay.
  const text = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData('text/plain', 'x'); return data; });
  await zone.dispatchEvent('dragover', { dataTransfer: text });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await overlay.count()).toBe(0);

  const ride = await page.evaluateHandle((gpx) => {
    const data = new DataTransfer();
    data.items.add(new File([gpx], 'sortie.gpx', { type: 'application/gpx+xml' }));
    return data;
  }, readFileSync(gpxFixture('mtb_pic_st_loup.gpx'), 'utf8'));
  await zone.dispatchEvent('dragover', { dataTransfer: ride });
  await expect(overlay).toBeVisible();
  await zone.dispatchEvent('drop', { dataTransfer: ride });
  await expect(overlay).toHaveCount(0);
  // Importing is agreeing to publish: the text is there before the button is used.
  await expect(page.getByTestId('gpx-drop-consent')).toContainText('ODbL');
  await page.getByTestId('gpx-drop-sport-road').click();
  const answer = page.waitForResponse((r) => r.url().endsWith('/gpx/upload'));
  await page.getByTestId('gpx-drop-import').click();
  expect((await answer).status()).toBe(202);
  // The file says "mountain biking": it wins over the sport picked.
  expect(await sportsOf(page, auth)).toEqual(['mtb']);
});

test('a trace is deleted from the map, for good', async ({ page }) => {
  const { auth } = await signIn(page);
  const sent = await page.request.post(`${API_URL}/gpx/upload`, {
    headers: auth,
    multipart: {
      file: { name: 'sortie.gpx', mimeType: 'application/gpx+xml', buffer: readFileSync(gpxFixture('gravel_garrigue.gpx')) },
      sport: 'gravel',
    },
  });
  expect(sent.status()).toBe(202);

  // The ride starts here: its line is under the centre of the map. (Read while no card
  // is open: an open card hides the other lines.)
  await page.goto('/map?lat=43.69&lon=3.85&zoom=13');
  const drawn = () => page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const map = (window as any).__mapInstance;
    return map?.getLayer('user-activities-line') ? map.queryRenderedFeatures({ layers: ['user-activities-line'] }).length : 0;
  });
  await expect.poll(drawn, { message: 'the trace is on the map', timeout: 20_000 }).toBeGreaterThan(0);
  await page.locator('.maplibregl-canvas').click();

  // « Annuler » deletes nothing.
  await page.getByTestId('activity-delete').click();
  await expect(page.getByTestId('activity-delete-confirm')).toContainText('définitif');
  await page.getByTestId('activity-delete-no').click();
  await expect(page.getByTestId('activity-delete-confirm')).toHaveCount(0);
  expect(await sportsOf(page, auth)).toEqual(['gravel']);

  await page.getByTestId('activity-delete').click();
  await page.getByTestId('activity-delete-yes').click();
  await expect(page.getByTestId('activity-deleted')).toBeVisible();
  await expect(page.getByTestId('activity-delete')).toHaveCount(0);
  await expect.poll(drawn, { message: 'the trace is off the map without a reload' }).toBe(0);
  expect(await sportsOf(page, auth)).toEqual([]);
});
