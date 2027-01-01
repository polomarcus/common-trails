/**
 * "Mes itinéraires" on the server that serves both the pages and the API: /me/routes is
 * the address of one of each. Then the list itself: a real download, the bin, the way back.
 */
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { API_URL, signIn } from '../support/session';

test('my routes: opened by its address, a GPX downloaded, a route deleted and restored', async ({ page }) => {
  const { auth } = await signIn(page);
  const created = await page.request.post(`${API_URL}/routes`, {
    headers: auth,
    data: {
      name: 'Boucle à Sète / test', sport: 'gravel', visibility: 'private',
      geometry_geojson: JSON.stringify({ type: 'LineString', coordinates: [[4.83, 45.75, 180], [4.84, 45.76, 195], [4.85, 45.77, 210]] }),
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();

  const opened = await page.goto('/me/routes');
  expect(opened!.headers()['content-type']).toContain('text/html');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('route-card-gpx').click()]);
  expect(download.suggestedFilename()).toMatch(/\.gpx$/);
  expect(readFileSync(await download.path(), 'utf8')).toContain('<ele>195');

  const deletedAt = async () => {
    const mine = await (await page.request.get(`${API_URL}/me/routes?include_deleted=true`, { headers: auth })).json();
    return mine.find((route: { id: string }) => route.id === id)?.deleted_at;
  };
  await page.getByTestId('route-card-more').click();
  await page.getByTestId('route-card-delete').click();
  await expect(page.getByTestId('route-card-restore')).toBeVisible();
  expect(await deletedAt()).toBeTruthy();
  await page.getByTestId('route-card-restore').click();
  await expect(page.getByTestId('route-card-edit')).toBeVisible();
  expect(await deletedAt()).toBeNull();
});

test('an unknown address is a real 404', async ({ page }) => {
  const lost = await page.goto('/nowhere');
  expect(lost!.status()).toBe(404);
  await expect(page.getByText('404')).toBeVisible();
});
