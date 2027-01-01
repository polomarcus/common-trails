/**
 * Drawing a route on /map. The network is `e2e/fixtures/trace-network.bin`: invented
 * rides at sea, one road every 2 km (`backend/scripts/make_trace_network_fixture.py`
 * describes it).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { BASE_URL } from './session';

const NETWORK = readFileSync(path.resolve(__dirname, '../fixtures/trace-network.bin'));

/** (column, row) of the invented grid → [lon, lat]. */
const place = (column: number, row: number): [number, number] => [
  3.98 + (column * 2000) / (111_195 * Math.cos((42.94 * Math.PI) / 180)), 42.895 + (row * 2000) / 111_195];

type MapWindow = { __mapInstance?: {
  project: (p: [number, number]) => { x: number; y: number }; getCanvas: () => HTMLCanvasElement; getLayer: (id: string) => unknown } };

/** The outside services: a hill whose top is halfway, and no answer about the ground. */
export async function invent(page: Page) {
  const context = page.context();
  await context.route('**/heatmap-display.json*', (route) => route.fulfill({ json: { network_url: '/trace-network.bin' } }));
  await context.route('**/trace-network.bin', (route) => route.fulfill({ body: NETWORK, contentType: 'application/octet-stream' }));
  await context.route('https://tiles.openfreemap.org/**', (route) => route.abort());
  await context.route('https://data.geopf.fr/altimetrie/**', (route) => {
    const count = route.request().postDataJSON().lon.split('|').length;
    return route.fulfill({ json: { elevations: Array.from({ length: count }, (_, i) => 200 - Math.abs(i / count - 0.5) * 200) } });
  });
}

/** Shown in the panel, or in its header on a phone. */
export const distance = (page: Page) => page.locator('[data-testid="planner-distance"]:visible');

/**
 * After a reload. Safari applies the panel's own style once every stylesheet of the page
 * has loaded: until then the figures show twice, in the panel and in its header, and
 * `toHaveText` fails at once on two elements instead of waiting.
 */
export const styled = (page: Page) => expect(distance(page)).toHaveCount(1, { timeout: 20_000 });

export async function openTracer(page: Page, routeId = '1', view = 'lat=42.94&lon=4.02&zoom=11') {
  await invent(page);
  await page.goto(`${BASE_URL}/map?tracer=${routeId}&${view}`);
  await expect(page.getByTestId('planner')).toBeVisible({ timeout: 20_000 });
  // The layers of the drawing are on the map: it now listens to clicks.
  await expect.poll(() => page.evaluate(() => !!(window as unknown as MapWindow).__mapInstance?.getLayer('planner-line')), { timeout: 20_000 }).toBe(true);
}

/** Where a place of the grid is on the screen. */
export const onScreen = (page: Page, column: number, row: number) => page.evaluate((p) => {
  const map = (window as unknown as MapWindow).__mapInstance!;
  const box = map.getCanvas().getBoundingClientRect();
  const { x, y } = map.project(p);
  return { x: box.x + x, y: box.y + y };
}, place(column, row));

/** The map moves by itself once, to show the first way whole: wait until two looks agree. */
export async function atRest(page: Page) {
  let last = '';
  await expect.poll(async () => {
    const now = JSON.stringify(await onScreen(page, 0, 0));
    const still = now === last;
    last = now;
    return still;
  }, { intervals: [200] }).toBe(true);
}
