/**
 * A shared route link opens the route. `/share/<id>` (what people send) redirects
 * to `/map?route=<id>`, which nothing read: visitors landed on the generic map.
 * Real API + real map; also checks the address gpx.studio fetches.
 */
import { test, expect, request } from '@playwright/test';
import { API_URL, BASE_URL, signIn } from '../support/session';

test('a shared route link shows the route and its GPX', async ({ page }) => {
  const api = await request.newContext();
  const uid = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const reg = await api.post(`${API_URL}/auth/register`, {
    data: { email: `test_${uid}@example.com`, password: 'testpassword123', username: `testuser_${uid}` },
  });
  expect(reg.status()).toBe(201);
  const { access_token: token } = await reg.json();
  const name = `Boucle partagée ${uid}`;
  const created = await api.post(`${API_URL}/routes`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      name, sport: 'gravel', visibility: 'unlisted',
      geometry_geojson: JSON.stringify({
        type: 'LineString', coordinates: [[4.83, 45.75, 180], [4.84, 45.76, 195], [4.85, 45.77, 210]],
      }),
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();

  // The visitor has no account.
  await page.goto(`${BASE_URL}/map?route=${id}`);
  await expect(page.getByTestId('shared-route-card')).toContainText(name, { timeout: 20_000 });
  // Framed on the route, not on the default view.
  await expect.poll(() => page.evaluate(() => {
    const m = (window as unknown as { __mapInstance?: { getCenter: () => { lng: number; lat: number } } }).__mapInstance;
    const c = m?.getCenter();
    return c ? Math.hypot(c.lng - 4.84, c.lat - 45.76) : 99;
  }), { timeout: 20_000 }).toBeLessThan(0.05);

  // The file the "gpx.studio" button hands over, fetched as gpx.studio does.
  const studio = new URL((await page.getByTestId('shared-route-gpx-studio').getAttribute('href'))!);
  const [file] = JSON.parse(studio.searchParams.get('files')!);
  const anonymous = await request.newContext();
  const gpx = await anonymous.get(file, { headers: { Origin: 'https://gpx.studio' } });
  expect(gpx.status()).toBe(200);
  expect(gpx.headers()['access-control-allow-origin']).toBe('*');
  expect(await gpx.text()).toContain('<ele>195');
});

test('its owner shares a private route from its card, on a small phone', async ({ page, browser }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const { uid, auth } = await signIn(page);
  const name = `Boucle privée ${uid}`;
  const created = await (await request.newContext()).post(`${API_URL}/routes`, {
    headers: auth,
    data: {
      name, sport: 'gravel', visibility: 'private',
      geometry_geojson: JSON.stringify({
        type: 'LineString', coordinates: [[4.83, 45.75, 180], [4.84, 45.76, 195], [4.85, 45.77, 210]],
      }),
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();

  await page.goto(`${BASE_URL}/map?route=${id}`);
  await expect(page.getByTestId('shared-route-private')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('shared-route-share').click();
  await expect(page.getByTestId('route-share-start')).toBeInViewport({ ratio: 0.99 });
  await page.getByTestId('route-share-start').click();
  const link = await page.getByTestId('route-share-url').inputValue();
  await expect(page.getByTestId('shared-route-private')).toHaveCount(0);

  const friend = await (await browser.newContext()).newPage();
  await friend.goto(link);
  await expect(friend.getByTestId('shared-route-card')).toContainText(name, { timeout: 20_000 });
  await expect(friend.getByTestId('shared-route-share')).toHaveCount(0);
  await friend.context().close();

  // Folded out, the card is as tall as the map: its cross was under the toolbar,
  // and went away with the title when the card scrolled.
  const card = page.getByTestId('shared-route-card');
  await card.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(page.getByTestId('shared-route-close')).toBeInViewport({ ratio: 0.99 });
  await page.getByTestId('shared-route-close').click();
  await expect(card).toHaveCount(0);
});
