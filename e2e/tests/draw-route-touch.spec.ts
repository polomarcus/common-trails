/** Drawing a route on a phone: a tap adds a point, a swipe moves the map and adds none. */
import { readFileSync } from 'node:fs';
import { test, expect, devices, type Page } from '@playwright/test';
import { atRest, distance, onScreen, openTracer } from '../support/planner';

const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use(phone);

async function tap(page: Page, column: number, row: number) {
  const at = await onScreen(page, column, row);
  await page.touchscreen.tap(at.x, at.y);
}

/** Playwright has a tap but no swipe. */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const browser = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
    browser.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', [from]);
  for (let i = 1; i <= 6; i++) await send('touchMove', [{ x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 }]);
  await send('touchEnd', []);
}

test('drawing with a finger, down to the GPX', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openTracer(page, '1', 'lat=42.915&lon=4.04&zoom=10.4');
  // The page cuts what overflows: a button out of the screen cannot be reached at all.
  for (const id of ['map-layers-btn', 'map-draw-btn', 'map-import-btn']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });

  await page.getByTestId('planner-sport-route').tap();
  await tap(page, 0, 0);
  await expect(page.getByTestId('planner-point')).toHaveCount(1, { timeout: 20_000 }); // the worker reads its file first
  await tap(page, 5, 0);
  await expect(distance(page)).toHaveText(/^(9|10)\.\d km$/, { timeout: 20_000 });

  await atRest(page);
  const before = await onScreen(page, 0, 0);
  await swipe(page, { x: 300, y: 260 }, { x: 200, y: 220 });
  await expect.poll(async () => before.x - (await onScreen(page, 0, 0)).x).toBeGreaterThan(50);
  await expect(page.getByTestId('planner-point')).toHaveCount(2);

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="planner-gpx"]:visible').first().tap()]);
  expect(readFileSync(await download.path(), 'utf8').match(/<trkpt /g)!.length).toBeGreaterThan(100);
  expect(errors).toEqual([]);
});
